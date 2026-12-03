// **هويّةُ المريض في البوابة — ملفُّ تعريفٍ لا جلسةُ موظّف** (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ٤).
//
//  • `bc_portal`: رمزٌ عشوائيّ (٣٢ بايتاً)، httpOnly، وآمنٌ في الإنتاج، وsameSite=lax، وسنةً كاملة. والقاعدةُ تحفظ بصمتَه (sha256) وحدها.
//  • كلُّ طلبٍ للبوابة: الجهازُ غيرُ مُخرَج ولا منتهٍ، وصاحبُه غيرُ محذوفٍ ومؤهَّل — وإلّا ٤٠١ ويُمحى الملفّ.
//  • والتجديدُ يتدحرج: مرّ يومٌ على آخر تجديد ⟵ سنةٌ جديدة من الآن، ويُعاد الملفّ.
//  • **ولا يمسّ `req.session`** — جلسةُ موظّفٍ على المتصفّح نفسِه تبقى كما هي، ولا تكفي للبوابة.
import type { Request, Response, NextFunction } from "express";
import { PORTAL_COOKIE, PORTAL_DEVICE_DAYS, PORTAL_REFRESH_AFTER_MS } from "@shared/patient_portal";
import { isPortalEligibleTx, withPortalEligibilityLock } from "./eligibility";
import { deviceByToken, portalNow, refreshDevice, revokeDeviceTx, touchDevice } from "./store";

export interface PortalAuth { deviceId: number; patientId: number }

export function readPortalToken(req: Request): string | null {
  const raw = String(req.headers.cookie ?? "");
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== PORTAL_COOKIE) continue;
    let v = part.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch { /* كما هو */ }
    return /^[A-Za-z0-9_-]{20,100}$/.test(v) ? v : null;
  }
  return null;
}

const secure = () => process.env.NODE_ENV === "production";

export function setPortalCookie(res: Response, token: string): void {
  res.cookie(PORTAL_COOKIE, token, {
    httpOnly: true, secure: secure(), sameSite: "lax", path: "/", maxAge: PORTAL_DEVICE_DAYS * 24 * 3600_000,
  });
}

export function clearPortalCookie(res: Response): void {
  res.clearCookie(PORTAL_COOKIE, { httpOnly: true, secure: secure(), sameSite: "lax", path: "/" });
}

/** فقدُ الأهليّة يمسح ملفَّ التعريف من الهاتف — فيُخرَج الجهازُ معه (واشتراكُ إشعاراته)، وإلّا بقي «نشطاً» لا يُستعمل
 *  فحجب تنبيهَ «نزّل التطبيق للمريض» إن اشترى ثانيةً وظهر للموظّف جهازاً قائماً (مراجعةُ Codex على #874).
 *  **والإخراجُ بعد إعادة الفحص تحت قفل الأهليّة** (مراجعةُ Codex على #875): شراءٌ التُزم بين الفحص الأوّل والإخراج يُبقي الجهاز. */
export async function revokeIfStillIneligible(deviceId: number, patientId: number): Promise<boolean> {
  return withPortalEligibilityLock(patientId, async (tx) => {
    if (await isPortalEligibleTx(tx, patientId)) return false;
    await revokeDeviceTx(tx, deviceId, null, "ineligible");
    return true;
  });
}

const TOUCH_EVERY_MS = 10 * 60_000;

/** يقرأ الجهاز ويفحصه — ويكتب ٤٠١ بنفسه عند الرفض. */
export async function requirePortalDevice(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const deny = () => { clearPortalCookie(res); res.status(401).json({ error: "portal_unauthorized", message: "سجّل الدخول من جديد" }); };
  try {
    const token = readPortalToken(req);
    if (!token) return deny();
    const d = await deviceByToken(token);
    const now = portalNow();
    if (!d || d.revokedAt || d.expiresAt.getTime() <= now.getTime()) return deny();
    if (!(await isPortalEligibleTx(null, d.patientId)) && (await revokeIfStillIneligible(d.id, d.patientId))) return deny();
    //  التجديدُ المتدحرج: الانتهاءُ يُحسب سنةً من آخر تجديد — فمرورُ يومٍ عليه يعني أنه أقلُّ من سنةٍ ناقصاً يوماً.
    const sinceRefresh = PORTAL_DEVICE_DAYS * 24 * 3600_000 - (d.expiresAt.getTime() - now.getTime());
    if (sinceRefresh >= PORTAL_REFRESH_AFTER_MS) {
      await refreshDevice(d.id, now);
      setPortalCookie(res, token);
    } else if (now.getTime() - d.lastUsedAt.getTime() >= TOUCH_EVERY_MS) {
      await touchDevice(d.id, now);
    }
    (req as any).portal = { deviceId: d.id, patientId: d.patientId } satisfies PortalAuth;
    next();
  } catch {
    console.error("[portal] auth failed");
    res.status(500).json({ error: "failed", message: "تعذّر الاتصال — حاول بعد قليل" });
  }
}

export const portalOf = (req: Request): PortalAuth => (req as any).portal as PortalAuth;
