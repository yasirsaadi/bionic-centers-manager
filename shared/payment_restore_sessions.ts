// **إعادةُ جلسات دفعةٍ حُذفت — الدفعةُ بعد الحذف ليست «سداد دين»** (طلبُ المالك ٢٠٢٦-١٢-١٧، تتمّةُ واقعة جهاد محمد — §4.jx):
// «مستقبلاً إذا تكرّرت هذه الحالة وحذف سليم أو غيره، فحين يرجع يضيف لا يُضاف سداد دين، لازم يُضاف تسديد، لأنّه لا شيء يذكر أنّه دين».
// حذفُ صفّ الجلسات المدفوعة يُسقط الجلسات ويُبقي الكلفة، فيظهر متبقٍّ ليس ديناً حقيقيّاً؛ ونافذةُ الدفعة كانت تفرض عليه «سداد من
// المتبقي» بلا جلسات. فصار للنافذة اختيارٌ أوّل: «إعادة جلسات الدفعة المحذوفة» — المبلغُ يُطرح من المتبقي كالسداد (لا كلفةَ جديدة)،
// والصفُّ يُكتب بنوع جلسات المحذوفة وعددها كما كانا (من لقطة سطر التدقيق في الخادم، لا من العميل)، مربوطاً بها فلا تُعاد مرّتين.
// والقاعدةُ هنا وحدها: الخادمُ يقرأ بها لقطةَ الحذف، والنافذةُ تكتب بها نصوصَها.

/** نافذةُ البحث عن الحذف: ما حُذف قبل أكثر من ٦٠ يوماً لا يُعرض. */
export const RESTORE_WINDOW_DAYS = 60;

export const RESTORE_MODE_LABEL = "إعادة جلسات الدفعة المحذوفة";

export interface RestorableDeletedPayment {
  /** معرّفُ الدفعة المحذوفة — يُرسَل `restoresPaymentId`. */
  paymentId: number;
  treatmentType: string;
  sessionCount: number;
  amount: number;
  /** تاريخُ الدفعة المحذوفة (ISO) أو `null`. */
  date: string | null;
  /** لحظةُ الحذف (ISO). */
  deletedAt: string;
  deletedBy: string | null;
  reason: string | null;
}

/**
 * صفُّ الدفعة المحذوفة من لقطة `audit_log.old_values` أو `null` إن لم يصلح للإعادة:
 * للمريض نفسِه وعلى القسم نفسِه، بجلساتٍ مدفوعة (لا هدية) ونوعٍ مكتوب.
 */
export function parseDeletedSessionSnapshot(
  oldValues: unknown, patientId: number, caseId: number,
): Pick<RestorableDeletedPayment, "treatmentType" | "sessionCount" | "amount" | "date"> | null {
  let v: any = oldValues;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== "object") return null;
  if (Number(v.patientId) !== patientId || Number(v.caseId) !== caseId) return null;
  if (v.isFreeSessions === true) return null;
  const n = Math.floor(Number(v.sessionCount));
  if (!Number.isFinite(n) || n <= 0) return null;
  const type = typeof v.paymentTreatmentType === "string" ? v.paymentTreatmentType.trim() : "";
  if (!type) return null;
  const amount = Math.max(0, Math.round(Number(v.amount) || 0));
  const date = v.date ? String(v.date) : null;
  return { treatmentType: type, sessionCount: n, amount, date };
}

export function countText(n: number): string {
  return `${n} ${n === 1 ? "جلسة" : n === 2 ? "جلستين" : n <= 10 ? "جلسات" : "جلسة"}`;
}

/** سطرُ الشرح فوق الاختيار. الأرقامُ إنكليزية، والمبلغُ بالمنسِّق المعطى. */
export function restoreExplainText(r: RestorableDeletedPayment, fmt: (n: number) => string = String): string {
  //  يومُ بغداد (+3) بصيغة التطبيق يوم/شهر/سنة.
  const t = Date.parse(r.deletedAt);
  const ymd = Number.isFinite(t) ? new Date(t + 3 * 3600 * 1000).toISOString().slice(0, 10) : r.deletedAt.slice(0, 10);
  const [y, m, d] = ymd.split("-");
  const day = `${d}/${m}/${y}`;
  return `حُذفت يوم ${day} دفعةٌ تحمل ${countText(r.sessionCount)} (${r.treatmentType}) بمبلغ ${fmt(r.amount)}`
    + (r.deletedBy ? ` — حذفها ${r.deletedBy}` : "")
    + (r.reason ? ` — السبب: «${r.reason}»` : "")
    + `. المتبقي الظاهر سببُه هذا الحذف، لا دينٌ على المريض.`;
}

/** تنبيهٌ أصفر حين يختلف المبلغُ المكتوب عن مبلغ المحذوفة — لا منع (قاعدةُ المالك). */
export function restoreAmountWarning(amount: number, r: RestorableDeletedPayment, fmt: (n: number) => string = String): string | null {
  const a = Math.round(Number(amount) || 0);
  if (a <= 0 || a === r.amount) return null;
  return `المبلغ (${fmt(a)}) يختلف عن مبلغ الدفعة المحذوفة (${fmt(r.amount)}) — الجلسات تعود كاملة (${countText(r.sessionCount)}). تأكّد قبل الحفظ.`;
}

/** نصُّ ما سيُحفظ تحت المبلغ. */
export function restoreHintText(r: RestorableDeletedPayment): string {
  return `تُسجَّل دفعةً عاديةً بـ${countText(r.sessionCount)} (${r.treatmentType}) وتُطرح من المتبقي — لا تُضاف كلفةٌ جديدة.`;
}

export const RESTORE_NOT_AVAILABLE_ERROR =
  "جلسات هذه الدفعة المحذوفة أُعيدت من قبل، أو لم تعد قابلةً للإعادة — حدّث الصفحة.";
