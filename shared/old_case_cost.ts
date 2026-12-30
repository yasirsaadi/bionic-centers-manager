// **كلفةُ القسم القديم بعد نقل دفعةٍ منه** (§4.kl — طلبُ المالك ٢٠٢٦-١٢-٣٠): «حين انقل مبلغ من مكان لمكان يجب ان يتم تصفير القديم او سؤالي».
//
// تغييرُ «نوع العلاج» ينقل المدفوعَ إلى القسم الجديد وتبقى كلفةُ القديم، فيظهر عليه متبقٍّ لم يكن. ولا يعرف التطبيقُ أهو دينٌ حقيقيّ
// (خدمةٌ أُخذت ودُفع ثمنُها خطأً من غيرها) أم خدمةٌ لم تكن أصلاً — فيُسأل مَن يطبّق النقل، ولا يُصفَّر شيءٌ بصمت.
//
// الخادمُ يطبّق النقلَ في معاملته ثمّ يقيس ما بقي؛ فإن زاد المتبقّي على القديم ولا جوابَ معه ارتدّت المعاملةُ كلُّها بـ٤٠٩ وأرقامِ السؤال،
// والشاشةُ تعيد الإرسال بالجواب.
import { caseCostCaseLabel } from "./payment_correction_access";
import { formatMoney } from "./digits";

export const OLD_CASE_COST_QUESTION = "old_case_cost_question";

/** `clear`: الكلفةُ = ما بقي مدفوعاً فيه (صفرٌ إن لم يبقَ شيء) · `lower`: يعود المتبقّي كما كان قبل النقل · `keep`: لا تُمسّ. */
export type OldCaseCostAction = "clear" | "lower" | "keep";

/** `"ask"` = اسألني إن بقي شيء · والجوابُ يحمل الكلفةَ المختارة و`seen` (بصمةُ الأرقام التي رآها صاحبُه)، فإن اختلفت عند التطبيق يُسأل من
 *  جديد — «صفّر» كلفتُها صفرٌ دائماً فلا تكشف وحدَها كلفةً زادها غيرُه والنافذةُ مفتوحة. وبلا الحقل ⟵ السلوكُ القديم. */
export type OldCaseCostInput = "ask" | { action: OldCaseCostAction; cost: number; seen: string };

/** بصمةُ ما عُرض: القسمُ وكلفتُه ومدفوعُه ومتبقّيه قبل النقل. */
export function oldCaseCostStamp(q: { caseId: number; cost: number; paid: number; remainingBefore: number }): string {
  return [q.caseId, q.cost, q.paid, q.remainingBefore].join(":");
}

export interface OldCaseCostOption { action: OldCaseCostAction; cost: number; remaining: number }

export interface OldCaseCostQuestion {
  caseId: number;
  caseType: string;
  newCaseType: string | null;
  /** المبلغُ الذي خرج من القسم القديم. */
  moved: number;
  cost: number;
  paid: number;
  remaining: number;
  remainingBefore: number;
  /** زياراتٌ مسجّلة على القسم القديم — قرينةٌ أنّ الخدمةَ أُخذت. */
  visits: number;
  /** لماذا لا تُعدَّل كلفتُه من هنا (قسمٌ مُباع · ينتظر قرارَ البيع · معتمِدٌ بالتفويض) — فلا يبقى إلّا `keep`. */
  blocked: string | null;
  options: OldCaseCostOption[];
}

/** الخياراتُ — أو `null` حين لم يزد النقلُ متبقّي القديم فلا سؤال. */
export function oldCaseCostOptions(p: {
  costBefore: number; paidBefore: number; costNow: number; paidNow: number; blocked: boolean;
}): OldCaseCostOption[] | null {
  const debtBefore = Math.max(0, p.costBefore - p.paidBefore);
  const remaining = p.costNow - p.paidNow;
  if (remaining <= debtBefore) return null;
  const out: OldCaseCostOption[] = [];
  if (!p.blocked) {
    //  **على القسم دينٌ قبل النقل ⟵ إبقاؤه أوّلاً** (الزرُّ البارز): التصفيرُ كان يمحو ديناً حقيقيّاً بالضغطة الأقرب.
    if (debtBefore > 0) out.push({ action: "lower", cost: p.paidNow + debtBefore, remaining: debtBefore });
    const floor = Math.max(0, p.paidNow);
    out.push({ action: "clear", cost: floor, remaining: floor - p.paidNow });
  }
  out.push({ action: "keep", cost: p.costNow, remaining });
  return out.filter((o) => o.cost >= 0);
}

export function parseOldCaseCostInput(raw: unknown): OldCaseCostInput | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === "ask") return "ask";
  const a = (raw as any)?.action, c = (raw as any)?.cost, seen = (raw as any)?.seen;
  if ((a === "clear" || a === "lower" || a === "keep") && typeof c === "number" && Number.isFinite(c) && typeof seen === "string") return { action: a, cost: c, seen };
  return "ask";
}

const money = (n: number) => formatMoney(n);

export function oldCaseCostQuestionText(q: OldCaseCostQuestion): string {
  const old = caseCostCaseLabel(q.caseType);
  return `نُقل ${money(q.moved)} من قسم ${old}${q.newCaseType ? ` إلى قسم ${caseCostCaseLabel(q.newCaseType)}` : ""}، وكلفةُ قسم ${old} ما زالت ${money(q.cost)}`
    + ` والمدفوعُ فيه بعد النقل ${money(q.paid)}، فسيظهر عليه متبقٍّ ${money(q.remaining)}.`;
}

export function oldCaseCostOptionText(q: OldCaseCostQuestion, o: OldCaseCostOption): { title: string; hint: string } {
  const old = caseCostCaseLabel(q.caseType);
  if (o.action === "clear") {
    return o.cost === 0
      ? { title: `صفّر كلفة قسم ${old}`, hint: "المبلغُ أُدخل هنا خطأً ولا خدمةَ عليه في هذا القسم — لا يبقى عليه دين" }
      : { title: `اجعل كلفة قسم ${old} ${money(o.cost)}`, hint: "بقدر ما بقي مدفوعاً فيه — لا يبقى عليه دين" };
  }
  if (o.action === "lower") {
    return { title: `أنقص كلفة قسم ${old} إلى ${money(o.cost)}`, hint: `يعود المتبقّي كما كان قبل النقل: ${money(o.remaining)}` };
  }
  return { title: `اترك كلفة قسم ${old} كما هي`, hint: `المتبقّي ${money(o.remaining)} دينٌ حقيقيّ على المريض` };
}
