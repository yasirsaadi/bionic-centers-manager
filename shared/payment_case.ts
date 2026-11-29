// **قسمُ الدفعة — قاعدةٌ واحدة للبطاقة والسجلّ والتصحيح والاسترجاع** (طلبُ المالك ٢٠٢٦-١١-٢٩، §4.hh):
// «حين يتم تصحيح مبلغ مدفوع من أي موضع يجب أن يتصلح ببقية المواضع كي لا يظهر خلل في الحسابات».
//
//   • **الدفعةُ تُحسب على القسم ⟺ `case_id` يشير إليه** (`paymentCountsOnCase`) — هذا ما تجمعه بطاقةُ القسم («المدفوع/المتبقّي»)،
//     وما يقرؤه الاسترجاعُ (المالُ والجلسات) وخطّةُ الأقساط. فلا يُعرض في سجلّ قسمٍ صفٌّ لا تعدّه بطاقتُه.
//   • **و«بلا قسم»** (`isUnattributedPayment`): `case_id` فارغ، أو يشير إلى قسم مريضٍ آخر — لا تعدّه أيُّ بطاقة. يُعرض وحده بتحذير،
//     ومجموعُه (`unattributedPaid`) يقوله الخادم، وتصحيحُ الدفعة يعيد نسبتَها إلى قسمها (`server/payments/case_home.ts`).
//   • **وأيُّ قسمٍ هو قسمُ الدفعة** (`resolveCaseIdFrom`) — القاعدةُ التي كانت داخل `storage.resolveCaseId` بحرفها، مستخرجةً كي يقرأها
//     تبنّي الصفوف بلا قسم حين يُفتح قسمٌ لاحقاً — ومعها النوعُ الذي يقوله الوسمُ نفسُه (`caseTypeOfPaymentTag`) فلا يُخمَّن عبر الأنواع.

export type CaseType = "prosthetic" | "medical_support" | "physiotherapy";

export const UNATTRIBUTED_CASE_LABEL = "بلا قسم";

/** نصُّ التحذير قرب بطاقات الأقسام — المبلغُ يُكتب بأرقامٍ إنكليزية (§4.hg) بيد المُنادي. */
export function unattributedPaymentsWarning(amountText: string, count: number, isAdmin: boolean): string {
  const n = count === 1 ? "دفعةٌ واحدة" : count === 2 ? "دفعتان" : `${count} دفعات`;
  return `${n} بلا قسم مجموعها ${amountText} — لا تُحسب في «المدفوع» ولا «المتبقّي» لأيّ قسم. تظهر في «سجل المدفوعات» تحت «${UNATTRIBUTED_CASE_LABEL}»، `
    + (isAdmin
      ? "و«انسبها إلى قسمها» (أو تصحيحُ مالها) يعيدها إلى قسم وسمها إن كان للمريض — وإلّا تبقى حتى يُفتح قسمُها فيتبنّاها."
      : "والمسؤولُ يعيدها إلى قسمها من هناك.");
}

/** هل تُحسب هذه الدفعةُ على هذا القسم؟ — **قاعدةُ بطاقة القسم**، ولا غيرها. */
export function paymentCountsOnCase(p: { caseId?: number | null }, caseId: number): boolean {
  return p.caseId != null && p.caseId === caseId;
}

/** دفعةٌ لا تعدّها أيُّ بطاقةٍ من بطاقات المريض: بلا قسم، أو على قسمٍ ليس من أقسامه. */
export function isUnattributedPayment(p: { caseId?: number | null }, patientCaseIds: ReadonlySet<number> | readonly number[]): boolean {
  if (p.caseId == null) return true;
  const ids = patientCaseIds instanceof Set ? patientCaseIds : new Set(patientCaseIds as readonly number[]);
  return !ids.has(p.caseId);
}

/** مجموعُ «بلا قسم» وعددُها. */
export function unattributedTotals(
  payments: readonly { caseId?: number | null; amount?: number | null }[],
  patientCaseIds: readonly number[],
): { amount: number; count: number } {
  const ids = new Set(patientCaseIds);
  let amount = 0, count = 0;
  for (const p of payments) {
    if (!isUnattributedPayment(p, ids)) continue;
    amount += Number(p.amount ?? 0);
    count += 1;
  }
  return { amount, count };
}

/**
 * **النوعُ الذي يقوله وسمُ الدفعة نفسُه** — بقاعدة `resolveCaseIdFrom` حرفاً (الاحتواءُ لا المساواة: «روبوت، أطراف صناعية» طرف):
 * «أطراف صناعية» ⟵ طرف · «مساند طبية» ⟵ مسند · أيُّ وسمٍ آخر ⟵ علاجٌ طبيعيّ · **والفارغُ لا نوعَ له** (`null`).
 */
export function caseTypeOfPaymentTag(tag: string | null | undefined): CaseType | null {
  const t = String(tag ?? "").trim();
  if (!t) return null;
  if (t.includes("أطراف صناعية")) return "prosthetic";
  if (t.includes("مساند طبية")) return "medical_support";
  return "physiotherapy";
}

/**
 * **أيُّ قسمٍ يسدّده الصفّ** — قاعدةُ `storage.resolveCaseId` كما كانت بحرفها (لا قاعدةَ ثانية): الطرفُ ثمّ المسندُ بالاحتواء،
 * ثمّ العلاجُ الطبيعيّ لما له وسمٌ أو نوعُ علاج، وإلّا «القسمُ الأوّل» بالترتيب (طرف ⟵ مسند ⟵ علاج طبيعي).
 */
export function resolveCaseIdFrom(
  cases: readonly { id: number; caseType: string }[],
  opts: { tag?: string | null; treatmentType?: string | null },
): number | null {
  if (cases.length === 0) return null;
  const byType = (t: string) => cases.find((c) => c.caseType === t)?.id ?? null;
  const order: Record<string, number> = { prosthetic: 1, medical_support: 2, physiotherapy: 3 };
  const primary = [...cases].sort((a, b) => (order[a.caseType] ?? 9) - (order[b.caseType] ?? 9))[0]?.id ?? null;
  const tag = opts.tag ?? "";
  if (tag.includes("أطراف صناعية")) return byType("prosthetic") ?? primary;
  if (tag.includes("مساند طبية")) return byType("medical_support") ?? primary;
  if (opts.treatmentType || tag) { const ph = byType("physiotherapy"); if (ph) return ph; }
  return primary;
}

const CASE_TYPE_LABELS: Record<CaseType, string> = {
  prosthetic: "الأطراف الصناعية",
  medical_support: "المساند الطبية",
  physiotherapy: "العلاج الطبيعي",
};

/**
 * **قسمُ الدفعة «بلا قسم» من أقسام صاحبها القائمة — بلا تخمينٍ عبر الأنواع** (§4.hh): الوسمُ يقول نوعاً ⟵ قسمُ ذلك النوع إن كان،
 * وإلّا لا قسم (`null`) — لا «القسمُ الأوّل» كما يفعل `resolveCaseIdFrom` للصفّ الجديد؛ والفارغُ (لا نوعَ له) ⟵ القسمُ الوحيد، وإلّا لا قسم.
 *
 * قاعدةٌ واحدة لبابين: **التبنّي** حين يُفتح قسمٌ (`caseAdoptsPayment`) و**إعادةُ النسبة** في تصحيح الدفعة و«انسبها إلى قسمها»
 * (`server/payments/case_home.ts`). ولا تُنشئ قسماً ولا تحرّك كلفة: ما لا قسمَ له بوسمه يبقى «بلا قسم» ظاهراً حتى يُفتح قسمُه.
 */
export function homeCaseIdForPayment(
  cases: readonly { id: number; caseType: string }[],
  tag: string | null | undefined,
): number | null {
  const t = caseTypeOfPaymentTag(tag);
  if (t !== null) return cases.find((c) => c.caseType === t)?.id ?? null;
  return cases.length === 1 ? cases[0].id : null;
}

/** لماذا لا قسمَ للدفعة — نصٌّ عربيّ لمن طلب نسبتها («انسبها إلى قسمها»). */
export function noHomeCaseReason(cases: readonly { caseType: string }[], tag: string | null | undefined): string {
  if (cases.length === 0) return "لا قسمَ لهذا المريض تُنسب إليه الدفعة — افتح قسمَه أوّلاً («إضافة خدمة جديدة») ثمّ أعد المحاولة";
  const t = caseTypeOfPaymentTag(tag);
  if (t !== null) {
    const label = CASE_TYPE_LABELS[t];
    return `وسمُ الدفعة «${String(tag ?? "").trim()}» يقول قسمَ ${label}، ولا قسمَ ${label} لهذا المريض — افتحه أوّلاً («إضافة خدمة جديدة») أو صحّح وسمَ الدفعة، ثمّ أعد المحاولة. لا تُنسب الدفعةُ إلى قسمٍ من نوعٍ آخر`;
  }
  return "الدفعةُ بلا وسمٍ يقول قسمَها وللمريض أكثرُ من قسم — صحّح وسمَها (تعديل الدفعة) فتُنسب إلى قسم وسمها";
}

/**
 * **يتبنّى القسمُ الجديد هذه الدفعةَ بلا قسم؟** — بقاعدة إعادة النسبة نفسِها (`homeCaseIdForPayment`) **ولا تخمينَ عبر الأنواع**:
 * الوسمُ يقول نوعاً فيُتبنّى بقسم نوعه وحده؛ والفارغُ (لا نوعَ له) لا يُتبنّى إلّا وقسمُ المريض الوحيدُ هو هذا.
 */
export function caseAdoptsPayment(
  cases: readonly { id: number; caseType: string }[],
  newCase: { id: number; caseType: string },
  tag: string | null | undefined,
): boolean {
  return homeCaseIdForPayment(cases, tag) === newCase.id;
}

/**
 * **ونوعُ الزيارة بلا قسم** — بقاعدة المزامنة للزيارات (`syncPatientCases`): جهازُها إن كانت على جهاز، ثمّ كلمةُ الملاحظة
 * («أطراف» · «مساند»)، ثمّ نوعُ العلاج ⟵ علاجٌ طبيعيّ، وإلّا لا نوع. وتُتبنّى بقسم نوعها، أو بالقسم الوحيد حين لا نوعَ لها.
 */
export function caseTypeOfVisit(v: { deviceServiceType?: string | null; notes?: string | null; treatmentType?: string | null }): CaseType | null {
  if (v.deviceServiceType === "prosthetic" || v.deviceServiceType === "medical_support") return v.deviceServiceType;
  const notes = String(v.notes ?? "");
  if (notes.includes("أطراف")) return "prosthetic";
  if (notes.includes("مساند")) return "medical_support";
  if (String(v.treatmentType ?? "").trim()) return "physiotherapy";
  return null;
}

export function caseAdoptsVisit(
  cases: readonly { id: number; caseType: string }[],
  newCase: { id: number; caseType: string },
  v: { deviceServiceType?: string | null; notes?: string | null; treatmentType?: string | null },
): boolean {
  const t = caseTypeOfVisit(v);
  return t === null ? cases.length === 1 && cases[0].id === newCase.id : t === newCase.caseType;
}
