// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl): نقاطُ صاحب الجلسة وحده.
// `GET /api/push/public-key` · `POST /api/push/subscribe` · `POST /api/push/unsubscribe` — والأخيران مستثنيان من إشارة الجميع (جهازُه وحده).
import type { Express, RequestHandler } from "express";
import { getSession } from "../sessions_module/permissions";
import { parsePushSubscription, isAllowedPushEndpoint } from "@shared/web_push";
import { deviceKind, getVapidKeys, removeSubscription, saveSubscription } from "./push";

/** ما يقوله الجهازُ حين لا يُربط (التكملة ٢ — ٢٠٢٦-١٢-٣٠): أسبابٌ معروفة وحدها، فلا يُكتب في السجلّ نصٌّ من خارج. */
export const PUSH_DIAG_REASONS = ["lost-restored", "lost-needs-tap", "not-granted", "no-registration"] as const;
const PERMISSIONS = ["granted", "denied", "default", "unsupported"];

function ownerId(req: any): number | null {
  const uid = Number(getSession(req)?.userId);
  return Number.isInteger(uid) && uid > 0 ? uid : null;
}

export function registerWebPushRoutes(app: Express, isAuthenticated: RequestHandler) {
  app.get("/api/push/public-key", isAuthenticated, async (_req, res) => {
    try { res.json({ publicKey: (await getVapidKeys()).publicKey }); } catch { res.status(503).json({ message: "خدمة إشعارات الهاتف غير جاهزة" }); }
  });

  app.post("/api/push/subscribe", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    const parsed = parsePushSubscription(req.body);
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    try {
      await saveSubscription(uid, parsed, req.get("user-agent") ?? null);
      //  §4.hu — لا يرسل «الوارد المباشر» هنا: هذه النقطةُ تُستدعى مع كلّ فتحٍ للتطبيق (`syncPushOnLoad`)، والإشعارُ لمبلغٍ يدخل وحده (طلبُ المالك ٢٠٢٦-١٢-٠٦).
      res.json({ ok: true });
    } catch { res.status(500).json({ message: "تعذّر تفعيل إشعارات الهاتف" }); }
  });

  //  التكملة ٢ (٢٠٢٦-١٢-٣٠ — تكرّر انطفاءُ إشعارات آيفون المالك): الجهازُ يبلّغ حين يجد اشتراكه قد زال، فيبقى في سجلّ Render
  //  **متى وبأيّ إذن** — بلا عنوان الجهاز ولا شيءٍ يكتبه غيرُ الشيفرة. سطرٌ لا يغيّر شيئاً.
  app.post("/api/push/diag", isAuthenticated, (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    const reason = String(req.body?.reason ?? "");
    const permission = String(req.body?.permission ?? "");
    if (!(PUSH_DIAG_REASONS as readonly string[]).includes(reason) || !PERMISSIONS.includes(permission)) return res.status(400).json({ message: "بيانات غير صالحة" });
    console.warn(`[web-push] device not linked reason=${reason} permission=${permission} user=${uid} device=${deviceKind(req.get("user-agent") ?? null)}`);
    res.json({ ok: true });
  });

  app.post("/api/push/unsubscribe", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    const endpoint = req.body?.endpoint;
    if (!isAllowedPushEndpoint(endpoint)) return res.status(400).json({ message: "بيانات غير صالحة" });
    try { res.json({ ok: true, removed: await removeSubscription(uid, endpoint) }); } catch { res.status(500).json({ message: "تعذّر إيقاف إشعارات الهاتف" }); }
  });
}
