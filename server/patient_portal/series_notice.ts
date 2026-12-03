// **«رتّب مواعيد هذه الجلسات»** بعد تسجيل جلسات علاجٍ طبيعيّ (مواعيدُ البكج تلقائياً — قراراتُ المالك ٢٠٢٦-١٢-٠٣) — على نسق `invite_notice.ts`:
// الكاتبُ الوحيد لكلّ دفعة (`storage.insertPaymentRow`) و«الكلفة والجلسات» يسجّلان المريضَ هنا في سياق الطلب حين تدخل جلساتُ علاجٍ طبيعيّ
// (مدفوعةً أو مهداة)، **وعند الردّ الناجح وحده** (٢xx) تُكتب الترويسةُ `X-Session-Series: <رقم المريض>` فتفتح الواجهةُ نافذةَ الجدول المقترح.
// ولا يُحفظ موعدٌ واحد بلا مصادقة الموظّف. ومعاملةٌ تراجعت لا تُعلَن، وخارجَ طلبٍ لا شيء.
import { AsyncLocalStorage } from "async_hooks";
import type { Request, Response, NextFunction } from "express";
import { SESSION_SERIES_HEADER } from "@shared/appointment_series";

const store = new AsyncLocalStorage<{ ids: number[] }>();

export function noteSessionSeries(patientId: unknown): void {
  const s = store.getStore();
  const id = Number(patientId);
  if (s && Number.isInteger(id) && id > 0 && !s.ids.includes(id)) s.ids.push(id);
}

export function sessionSeriesMiddleware(_req: Request, res: Response, next: NextFunction): void {
  const ctx = { ids: [] as number[] };
  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (ctx.ids.length && res.statusCode >= 200 && res.statusCode < 300 && !res.headersSent && body?.duplicate !== true) {
      res.setHeader(SESSION_SERIES_HEADER, String(ctx.ids[0]));
    }
    return origJson(body);
  }) as any;
  store.run(ctx, () => next());
}
