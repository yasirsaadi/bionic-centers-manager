// **الفاتورةُ تتبع ملفَّ المريض** (قرارُ المالك ٢٠٢٦-١٢-٢٢ «نعم، تتبع ملفّ المريض» — §4.ke التكملة).
//
// كلُّ دفعةٍ تُسجَّل في الملفّ بعد إصدار الفاتورة تُحسب في «المدفوع» عليها، وحذفُها أو استرجاعُها يُنقصه. والحسابُ يُعاد من أوّله كلَّ مرّة
// (لا يتراكم)، فالنتيجةُ نفسُها مهما تكرّر. `paidAmount` = الأساس (ما طُبّق يوم الإنشاء أو قُبض عليها) + `filePaid` (ما جاء من الملفّ).
//
//   • **الدفعةُ تُحسب مرّةً واحدة**: الأقدمُ من الفواتير أوّلاً، وما زاد عن متبقّيها إلى التي بعدها.
//   • **ودفعةُ قسمٍ على فاتورة قسمه**: فاتورةُ الأطراف لا يسدّدها شراءُ جلسات. والفاتورةُ بإجمالي الكلفة (`followAll`) أو بلا قسمٍ واحد تأخذ من الكلّ.
//   • **والسقف**: مجموعُ ما على الفواتير لا يتجاوز ما في الملفّ — فلا يُعدّ المالُ مرّتين.
import { caseTypeOfPaymentTag, type CaseType } from "./payment_case";

export type FollowInvoice = {
  id: number; total: number; paidAmount: number; filePaid: number; status: string | null;
  /** آخرُ دفعةٍ كانت قبل الفاتورة — ما بعدها وحدَه يتبعها. `null` = لا تتبع. */
  followAfterPaymentId: number | null;
  followAll: boolean;
  department: CaseType | null;
};
export type FollowPayment = { id: number; amount: number; invoiceId: number | null; caseType: string | null; tag: string | null };

const DEPARTMENT: Record<string, CaseType> = {
  prosthetic: "prosthetic", "طرف صناعي": "prosthetic", "أطراف صناعية": "prosthetic",
  medical_support: "medical_support", "مسند طبي": "medical_support", "مساند طبية": "medical_support",
  physiotherapy: "physiotherapy", "علاج طبيعي": "physiotherapy",
};

/** قسمُ الفاتورة من بنودها — واحدٌ لكلّ البنود، وإلّا `null`. */
export function invoiceDepartment(serviceTypes: readonly (string | null | undefined)[]): CaseType | null {
  const found = new Set(serviceTypes.map((s) => DEPARTMENT[String(s ?? "").trim()] ?? null));
  return found.size === 1 ? Array.from(found)[0] : null;
}

/** ما يجب أن يكون `filePaid` لكلّ فاتورة. */
export function followTargets(invoices: readonly FollowInvoice[], payments: readonly FollowPayment[]): Map<number, number> {
  const target = new Map<number, number>();
  const base = (i: FollowInvoice) => Math.max(0, i.paidAmount - i.filePaid);
  const live = invoices.filter((i) => i.followAfterPaymentId != null && i.status !== "cancelled").sort((a, b) => a.id - b.id);
  for (const i of invoices) if (i.followAfterPaymentId != null) target.set(i.id, 0);
  if (live.length === 0) return target;

  //  قسمُ الدفعة: حالتُها، وإلّا وسمُها — قاعدةٌ واحدة للتوزيع وللاسترجاع.
  const typeOf = (p: FollowPayment) => p.caseType ?? caseTypeOfPaymentTag(p.tag);
  const accepts = (i: FollowInvoice, p: FollowPayment) => {
    if (p.id <= i.followAfterPaymentId!) return false;
    if (i.followAll || !i.department) return true;
    const type = typeOf(p);
    return type == null || type === i.department;
  };
  //  الاسترجاعُ (صفٌّ سالب) يُنقص أحدثَ دفعةٍ من قسمه قبله.
  const file = payments.filter((p) => p.invoiceId == null).sort((a, b) => a.id - b.id);
  const left: { p: FollowPayment; amount: number }[] = [];
  for (const p of file) {
    if (p.amount > 0) { left.push({ p, amount: p.amount }); continue; }
    let back = -p.amount;
    for (let k = left.length - 1; k >= 0 && back > 0; k--) {
      const type = typeOf(p), paidType = typeOf(left[k].p);
      if (type && paidType && type !== paidType) continue;
      const cut = Math.min(back, left[k].amount);
      left[k].amount -= cut;
      back -= cut;
    }
  }
  let room = Math.max(0, payments.reduce((s, p) => s + p.amount, 0) - invoices.reduce((s, i) => s + base(i), 0));
  for (const row of left) {
    for (const i of live) {
      if (row.amount <= 0 || room <= 0) break;
      if (!accepts(i, row.p)) continue;
      const take = Math.min(row.amount, room, Math.max(0, i.total - base(i) - target.get(i.id)!));
      if (take <= 0) continue;
      target.set(i.id, target.get(i.id)! + take);
      row.amount -= take;
      room -= take;
    }
  }
  return target;
}

export function invoiceStatusFor(paid: number, total: number): "pending" | "partial" | "paid" {
  return paid <= 0 ? "pending" : paid >= total ? "paid" : "partial";
}
