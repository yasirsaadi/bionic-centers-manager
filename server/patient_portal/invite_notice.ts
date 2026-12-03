// **«نزّل التطبيق للمريض»** بعد الشراء (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ٢) — على نسق `payments/big_payment_notice.ts`:
// كاتبُ كلّ شراءٍ (بيعُ جهازٍ بأمر أو جاهزاً، صيانةٌ بلا معاينة، تسعيرُ جلسات، خدمةٌ جديدة بجلسات، دفعةٌ بجلساتٍ مدفوعة) يسجّل المريضَ هنا
// في سياق الطلب، **وعند الردّ الناجح وحده** (٢xx، وليس `{duplicate:true}`) يُفحص المريضُ لحظتَها: مؤهَّلٌ وبلا جهازٍ نشِط ⟵ الترويسةُ
// `X-Portal-Invite: <رقم المريض>`. والكودُ لا يمرّ في ترويسة أبداً: النافذةُ تجلبه من `GET /api/patients/:id/portal`.
// ومعاملةٌ تراجعت لا تُعلَن (الردُّ خطأ)، وخارجَ طلبٍ (كرون) لا شيء.
import { AsyncLocalStorage } from "async_hooks";
import type { Request, Response, NextFunction } from "express";
import { PORTAL_INVITE_HEADER } from "@shared/patient_portal";
import { isPortalEligibleTx } from "./eligibility";
import { hasActiveDevice } from "./store";

const store = new AsyncLocalStorage<{ ids: number[] }>();

export function notePortalInvite(patientId: unknown): void {
  const s = store.getStore();
  const id = Number(patientId);
  if (s && Number.isInteger(id) && id > 0 && !s.ids.includes(id)) s.ids.push(id);
}

/** أيُّ المرضى المسجَّلين يُعلَن له — المؤهَّلُ بلا جهازٍ نشِط، الأوّلُ وحده. */
export async function portalInviteFor(ids: readonly number[]): Promise<number | null> {
  for (const id of ids) {
    if ((await isPortalEligibleTx(null, id)) && !(await hasActiveDevice(id))) return id;
  }
  return null;
}

export function portalInviteMiddleware(_req: Request, res: Response, next: NextFunction): void {
  const ctx = { ids: [] as number[] };
  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (!ctx.ids.length || res.statusCode < 200 || res.statusCode >= 300 || res.headersSent || body?.duplicate === true) return origJson(body);
    //  الفحصُ بعد التزام المعاملة (الردُّ يُكتب بعدها) — ولا يُسقط الردَّ أبداً.
    portalInviteFor(ctx.ids)
      .then((id) => { if (id != null && !res.headersSent) res.setHeader(PORTAL_INVITE_HEADER, String(id)); })
      .catch(() => console.error("[portal] invite check failed"))
      .finally(() => origJson(body));
    return res;
  }) as any;
  store.run(ctx, () => next());
}
