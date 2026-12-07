// **مَن يصحّح الدفعة، وكيف** (§4.hh التكملة ٤ — ترحيل ٢٠٨، «مفتاحٌ واحد») — قاعدةٌ واحدة يقرؤها الخادمُ (`PATCH`/`DELETE /api/payments/:id`
// و`/session-info`) والواجهةُ (أزرارُ سجلّ المدفوعات ونافذتاه)، فلا يظهر زرٌّ يردّه الخادم ولا يُخفى ما يفتحه.
//
//  • **المسؤولُ العام** ⟵ يطبّق مباشرةً (`direct`) — تعديلاً وحذفاً. **ولا أحدَ غيرُه يطبّق مباشرةً** (طلبُ المالك ٢٠٢٦-١١-٢٩:
//    «نبقي خيار التعديل هو نفسه حذف واعطيه لمن اريد لكن يبقى باعتمادي حصرا»).
//  • **«طلب تصحيح المدفوعات وتكلفة الأقسام (بموافقة المسؤول)»** (`canRequestPaymentCorrection`) ⟵ **كلُّ ما يغيّره طلبٌ** (`request_all`):
//    المبلغُ والتاريخُ والوسمُ والمجّانيُّ والملاحظةُ وعددُ الجلسات **والحذف** — ولا يُطبَّق شيءٌ قبل اعتماد المسؤول العام.
//    **ولا يعمل بلا «عرض المدفوعات»** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩): مَن لا يرى الدفعاتِ لا يطلب تصحيحَها.
//  • **«تعديل المدفوعات» و«حذف المدفوعات»** (`can_edit_payments` · `can_delete_payments`) **تقاعدا** — خرجا من نافذة المستخدم ولا يمنحان شيئاً
//    في أيّ موضع (لا «المحميُّ طلبٌ والملاحظةُ مباشرة» بعد اليوم). والعمودان باقيان في القاعدة تاريخاً لا يُقرأ منحاً، وترحيلُ ٢٠٨
//    أشعل المفتاحَ الواحد لكلّ مَن حمل أحدَهما (فالمديرُ يعدّل ويحذف كما كان — طلباً).
//  • **وتكلفةُ القسم** («التكلفة» في بطاقة القسم — §4.hh التكملة ٣، ترحيل ٢٠٧): المسؤولُ وحده ⟵ مباشرةً، و«تعديل مرضى» أو المفتاحُ
//    ⟵ **طلبٌ يعتمده المسؤول** (`caseCostEditMode` — §4.jh، ٢٠٢٦-١٢-٠٧؛ وكان «تعديل مرضى» مباشراً قبله) — والقسمُ المُباع بابُه «تصحيح سعر البيع» للجميع (§4.gh) فيُردّ الطلبُ كما يُردّ القلم.

import { toEnglishDigits } from "./digits";
import { isManagerApprovalTarget, managerApprovalLines } from "./manager_approval";

export type PaymentEditMode = "direct" | "request_all";
export type PaymentDeleteMode = "direct" | "request";

type SessionLike = {
  isAdmin?: unknown;
  permissions?: {
    canViewPayments?: unknown;
    canRequestPaymentCorrection?: unknown;
  } | null;
} | null | undefined;

/** حاملُ «طلب تصحيح المدفوعات» **ومعه «عرض المدفوعات»** — والمسؤولُ لا يطلب ولو حمله (يصحّح مباشرةً). */
export function canRequestPaymentCorrection(s: SessionLike): boolean {
  return s?.isAdmin !== true && s?.permissions?.canRequestPaymentCorrection === true && s?.permissions?.canViewPayments === true;
}

/** كيف يعدّل هذا الحسابُ الدفعة — أو `null` لا يعدّلها. المسؤولُ مباشرةً، والمفتاحُ الواحد طلباً لكلّ حقل، ولا ثالثَ (§4.hh التكملة ٤). */
export function paymentEditMode(s: SessionLike): PaymentEditMode | null {
  if (s?.isAdmin === true) return "direct";
  if (canRequestPaymentCorrection(s)) return "request_all";
  return null;
}

export type CaseCostEditMode = "direct" | "request";

type CaseCostSessionLike = SessionLike & { permissions?: { canEditPatients?: unknown } | null };

/**
 * **كيف يعدّل هذا الحسابُ تكلفةَ القسم** (قلمُ «التكلفة» — `PATCH /api/patients/:id/cases/:caseId`، §4.hh التكملة ٣) — أو `null` لا يعدّلها.
 * المسؤولُ و«تعديل مرضى» ⟵ `direct` كما كان (المفتاحُ يحكم لا الدور — قرارُ المالك ٢٠٢٦-٠٩-٣٠)؛ وحاملُ «طلب تصحيح المدفوعات وتكلفة الأقسام» ومعه
 * «عرض المدفوعات» بلا «تعديل مرضى» ⟵ `request`: يكتب الرقمَ كما يكتبه المسؤول، ويُحفظ طلباً لا يُطبَّق قبل اعتماده.
 */
export function caseCostEditMode(s: CaseCostSessionLike): CaseCostEditMode | null {
  //  **المسؤولُ وحده مباشرةً** (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧: «عدّل مديرُ الفرع الكلفةَ ولم يأتني اعتماد؛ أريد اعتماداً قبل أن يُنفَّذ
  //  أيُّ تغيير»): «تعديل مرضى» صار يطلب كالمفتاح — لا يُطبَّق شيءٌ قبل اعتماد المسؤول.
  if (s?.isAdmin === true) return "direct";
  if (s?.permissions?.canEditPatients === true || canRequestPaymentCorrection(s)) return "request";
  return null;
}

/** كيف يحذف هذا الحسابُ الدفعة — أو `null` لا يحذفها. المفتاحُ نفسُه الذي يعدّل (§4.hh التكملة ٤ — «التعديل هو نفسه حذف»). */
export function paymentDeleteMode(s: SessionLike): PaymentDeleteMode | null {
  if (s?.isAdmin === true) return "direct";
  if (canRequestPaymentCorrection(s)) return "request";
  return null;
}

// ══ ما تغيّر — مقروءاً، للمسؤول في «طلبات التصحيح» وفي تلغرام، وللطالب في «طلباتي» ═════════════════════════

/**
 * **المفتاحُ يُعطى لكلّ شخصٍ بعينه** (قرارُ المالك «اعطيه لمن اريد»، §4.hh التكملة ٥): تبديلُ أدوار
 * الحساب في نافذة المستخدم يعيد بقيّةَ الصلاحيات إلى قالب أدوارها، **وهذا المفتاحُ لا يُطفأ به** —
 * يبقى كما أعطاه المسؤول، ويُشعَل وحدَه حين يُضاف دورُ «مدير فرع» (قالبُه يحمله). فلا يُطفئه إضافةُ
 * «محاسب» لموظّفة استقبالٍ أُعطيته، ولا إزالةُ دورٍ آخر.
 */
export function paymentCorrectionSwitchAfterRoleToggle(prevOn: boolean, role: string, checked: boolean): boolean {
  return prevOn === true || (checked && role === "branch_manager");
}

export const PAYMENT_CORRECTION_FIELD_LABELS: Record<string, string> = {
  amount: "المبلغ",
  date: "التاريخ المالي",
  paymentTreatmentType: "نوع العلاج",
  isFreeSessions: "جلسات مجانية",
  notes: "الملاحظات",
  sessionCount: "عدد الجلسات",
  giftSplit: "منها مهداة",
};

/** ترتيبُ الحقول في العرض ثابتٌ ومقروء — لا ترتيبَ مفاتيح JSON. */
export const PAYMENT_CORRECTION_FIELD_ORDER = ["amount", "date", "paymentTreatmentType", "isFreeSessions", "notes", "sessionCount", "giftSplit"] as const;

const latin = (s: string) => toEnglishDigits(s);

/** يومُ بغداد `YYYY-MM-DD` من لحظةٍ مخزَّنة — بأرقامٍ إنكليزية (§4.hg). */
function baghdadYmd(v: unknown): string {
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return latin(String(v));
  return new Date(d.getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** قيمةُ الحقل نصّاً — المبلغُ بفواصله الإنكليزية و«د.ع»، والتاريخُ يومُ بغداد، والعَلَمُ نعم/لا، والفراغُ «—». */
export function paymentCorrectionValueText(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  switch (field) {
    case "amount": {
      const n = Number(latin(String(value)));
      return Number.isFinite(n) ? `${n.toLocaleString("en-US")} د.ع` : latin(String(value));
    }
    case "date": return baghdadYmd(value);
    case "isFreeSessions": return value === true || value === "true" ? "نعم" : "لا";
    //  «منها مهداة» على التعديل (§4.ht التكملة ٣): صفُّ هديةٍ جديد بجانب الدفعة — بلا مبلغ.
    case "giftSplit": {
      const n = Number(latin(String(value)));
      return Number.isFinite(n) && n > 0 ? `${n} جلسة هدية (صفٌّ جديد بلا مبلغ)` : "—";
    }
    default: return latin(String(value));
  }
}

/** الحقولُ المطلوب تغييرُها بترتيبها — ما في `requestedPatch` وحده. */
export function paymentCorrectionPatchKeys(patch: Record<string, unknown> | null | undefined): string[] {
  if (!patch) return [];
  return PAYMENT_CORRECTION_FIELD_ORDER.filter((k) => Object.prototype.hasOwnProperty.call(patch, k));
}

/**
 * **سطورُ «قبل ← بعد»** لطلبٍ واحد: لكلّ حقلٍ تغيّر سطرٌ بقيمته قبل الطلب (اللقطة) وبعده (المطلوب)؛ وللحذف سطرٌ يقول ما يُحذف
 * (المبلغ واليوم والوسم). والسهمُ «←» كبقيّة رسائل الطلبات (§4.ce): القديمُ يميناً والجديدُ يساراً في السطر العربيّ.
 */
export function paymentCorrectionChangeLines(
  action: string,
  before: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): string[] {
  const b = before ?? {};
  if (action === "delete") {
    const parts = [
      `${PAYMENT_CORRECTION_FIELD_LABELS.amount} ${paymentCorrectionValueText("amount", b.amount)}`,
      `بتاريخ ${paymentCorrectionValueText("date", b.date)}`,
      b.paymentTreatmentType ? `${PAYMENT_CORRECTION_FIELD_LABELS.paymentTreatmentType} ${paymentCorrectionValueText("paymentTreatmentType", b.paymentTreatmentType)}` : "",
    ].filter(Boolean);
    return [`حذفُ الدفعة: ${parts.join(" · ")}`];
  }
  return paymentCorrectionPatchKeys(patch).map((k) =>
    `${PAYMENT_CORRECTION_FIELD_LABELS[k] ?? k}: ${paymentCorrectionValueText(k, b[k])} ← ${paymentCorrectionValueText(k, (patch as any)[k])}`);
}

// ══ طلبُ تعديل تكلفة القسم (§4.hh التكملة ٣ — ترحيل ٢٠٧) — ما تغيّر مقروءاً ═════════════════════════════════════════

/** نوعُ الهدف في `financial_correction_requests` — الدفعةُ (٠٧١) وتكلفةُ القسم (٢٠٧). */
export type CorrectionTargetType = "payment" | "case_cost" | "sale_price" | "operation_reversal";

export const CASE_COST_CASE_TYPE_LABELS: Record<string, string> = {
  prosthetic: "أطراف صناعية",
  medical_support: "مساند طبية",
  physiotherapy: "علاج طبيعي",
};

export const caseCostCaseLabel = (caseType: unknown): string =>
  CASE_COST_CASE_TYPE_LABELS[String(caseType ?? "")] ?? (caseType ? String(caseType) : "القسم");

/**
 * **سطورُ «قبل ← بعد» لطلب تعديل التكلفة** — من لقطة الطلب (`cost` · `totalCost` · `caseType`) والمطلوب (`cost`): تكلفةُ القسم، وإجماليُّ حساب
 * المريض بعدها (الإجماليُّ يتحرّك بالفرق نفسِه كما يحرّكه القلم — `storage.updateCaseCost`). مصدرٌ واحد لتلغرام والصفحة و«طلباتي».
 */
export function caseCostChangeLines(
  before: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): string[] {
  const b = before ?? {};
  const from = Number(latin(String(b.cost ?? 0))) || 0;
  const to = Number(latin(String((patch ?? {} as any).cost ?? from))) || 0;
  const lines = [`تكلفة قسم ${caseCostCaseLabel(b.caseType)}: ${paymentCorrectionValueText("amount", from)} ← ${paymentCorrectionValueText("amount", to)}`];
  if (b.totalCost !== undefined && b.totalCost !== null && b.totalCost !== "") {
    const total = Number(latin(String(b.totalCost))) || 0;
    lines.push(`إجمالي حساب المريض: ${paymentCorrectionValueText("amount", total)} ← ${paymentCorrectionValueText("amount", total + (to - from))}`);
  }
  return lines;
}

/** سطورُ «قبل ← بعد» لأيّ طلبٍ في الطابور بنوع هدفه — الدفعةُ أو تكلفةُ القسم. */
export function correctionChangeLines(
  targetType: unknown,
  action: string,
  before: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): string[] {
  if (isManagerApprovalTarget(targetType)) return managerApprovalLines(targetType, before, patch);
  return targetType === "case_cost" ? caseCostChangeLines(before, patch) : paymentCorrectionChangeLines(action, before, patch);
}
