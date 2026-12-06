// **مَن سجّل الدفعة** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ على «تفصيل الوارد المباشر»: «في ذي قار يظهر سجّله غير معروف»): أبوابٌ تكتب الدفعةَ
// ولا تكتب سطرَ تدقيقٍ `payment`/`create` («إضافة خدمة جديدة» تدقّق على المريض، و«الكلفة والجلسات» كذلك) — فلم يكن يُعرف كاتبُها.
// فالكاتبُ الوحيد لكلّ دفعة (`storage.insertPaymentRow`) يختم `payments.created_by` بموظّف الطلب الجاري من هنا، ولا شيء خارج طلب (كرون).
import { AsyncLocalStorage } from "async_hooks";
import type { Request, Response, NextFunction } from "express";

const store = new AsyncLocalStorage<{ req: Request }>();

/** موظّفُ الطلب الجاري — يُقرأ لحظةَ الكتابة (الجلسةُ قد تتغيّر داخل الطلب)، و`null` خارج طلبٍ أو بلا جلسة. */
export function currentPaymentActorId(): number | null {
  const ctx = store.getStore();
  const id = Number((ctx?.req.session as any)?.branchSession?.userId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function paymentActorMiddleware(req: Request, _res: Response, next: NextFunction): void {
  store.run({ req }, () => next());
}

/** جسمُ الطلب الجاري — لقراءة ما تختاره نافذةُ الدفع لكلّ صفٍّ تكتبه (بطاقةُ الكي كارت، §4.je). */
export function currentRequestBody(): any {
  return store.getStore()?.req.body ?? null;
}
