// **«نزّل التطبيق للمريض»** بعد الشراء (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ٢) — على نسق `payments/big_payment_notice.ts`:
// كاتبُ كلّ شراءٍ (بيعُ جهازٍ بأمر أو جاهزاً، صيانةٌ بلا معاينة، تسعيرُ جلسات، خدمةٌ جديدة بجلسات، دفعةٌ بجلساتٍ مدفوعة) يسجّل المريضَ هنا
// في سياق الطلب، **وعند الردّ الناجح وحده** (٢xx، وليس `{duplicate:true}`) يُفحص المريضُ لحظتَها: مؤهَّلٌ وبلا جهازٍ نشِط ⟵ الترويسةُ
// `X-Portal-Invite: <رقم المريض>`. والكودُ لا يمرّ في ترويسة أبداً: النافذةُ تجلبه من `GET /api/patients/:id/portal`.
// ومعاملةٌ تراجعت لا تُعلَن (الردُّ خطأ)، وخارجَ طلبٍ (كرون) لا شيء.
import { AsyncLocalStorage } from "async_hooks";
import type { Request, Response, NextFunction } from "express";
import { PORTAL_INVITE_HEADER } from "@shared/patient_portal";
import { isPortalEligibleTx, withPortalEligibilityLock } from "./eligibility";
import { hasActiveDevice } from "./store";

const store = new AsyncLocalStorage<{ ids: number[] }>();

// ══ إذنُ النافذة لمن حفظ الشراء ══════════════════════════════════════════════════════════════════════════════
//  مَن يبيع قد لا يكون من حرّاس ملفّ المريض (المحاسبُ يبيع الجزء بلا «عرض المرضى» — §4.go)، فكانت النافذةُ تجلب ٤٠٣ وتسقط صامتة.
//  فالترويسةُ تكتب معها إذناً قصيراً **لهذا الموظّف وهذا المريض** يقرؤه `GET /api/patients/:id/portal` وحده. (في ذاكرة النسخة —
//  كالإشارة الحيّة؛ والنافذةُ تُفتح في الثواني التالية للردّ.)
export const INVITE_GRANT_MS = 30 * 60_000;
const grants = new Map<string, number>();
const grantKey = (userId: number, patientId: number) => `${userId}:${patientId}`;
export function grantInviteView(userId: unknown, patientId: number, now = Date.now()): void {
  const u = Number(userId);
  if (!Number.isInteger(u) || u <= 0) return;
  for (const [k, exp] of Array.from(grants.entries())) if (exp <= now) grants.delete(k);
  grants.set(grantKey(u, patientId), now + INVITE_GRANT_MS);
}
export function hasInviteGrant(userId: unknown, patientId: number, now = Date.now()): boolean {
  const u = Number(userId);
  if (!Number.isInteger(u) || u <= 0) return false;
  const exp = grants.get(grantKey(u, patientId));
  return exp != null && exp > now;
}

export function notePortalInvite(patientId: unknown): void {
  const s = store.getStore();
  const id = Number(patientId);
  if (s && Number.isInteger(id) && id > 0 && !s.ids.includes(id)) s.ids.push(id);
}

/** أيُّ المرضى المسجَّلين يُعلَن له — المؤهَّلُ بلا جهازٍ نشِط، الأوّلُ وحده. */
export async function portalInviteFor(ids: readonly number[]): Promise<number | null> {
  for (const id of ids) {
    //  تحت قفل الأهليّة نفسِه الذي يُخرج الجهاز (`revokeIfStillIneligible`) — فلا يرى جهازاً سيُخرَج بعد قليل (مراجعةُ Codex على #875).
    const invite = await withPortalEligibilityLock(id, async (tx) => (await isPortalEligibleTx(tx, id)) && !(await hasActiveDevice(id, tx)));
    if (invite) return id;
  }
  return null;
}

export function portalInviteMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ctx = { ids: [] as number[] };
  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (!ctx.ids.length || res.statusCode < 200 || res.statusCode >= 300 || res.headersSent || body?.duplicate === true) return origJson(body);
    //  الفحصُ بعد التزام المعاملة (الردُّ يُكتب بعدها) — ولا يُسقط الردَّ أبداً.
    portalInviteFor(ctx.ids)
      .then((id) => {
        if (id != null && !res.headersSent) {
          res.setHeader(PORTAL_INVITE_HEADER, String(id));
          grantInviteView((req.session as any)?.branchSession?.userId, id);
        }
      })
      .catch(() => console.error("[portal] invite check failed"))
      .finally(() => origJson(body));
    return res;
  }) as any;
  store.run(ctx, () => next());
}
