// **حذفُ صفّ دفعةٍ يحمل جلسات — تنبيهٌ لا منع** (طلبُ المالك ٢٠٢٦-١٢-١٧، واقعةُ جهاد محمد — §4.jv):
// «إضافة خدمة جديدة» بلا مبلغٍ مقبوض تكتب صفَّ الجلسات المدفوعة بصفر دينار، فظنّه الموظّفُ صفّاً خاطئاً وطلب حذفَه،
// واعتُمد الطلب — فسقطت الجلسات من عدّاد المريض وبقيت كلفةُ القسم، ثمّ سُجّل المبلغُ «سداداً من المتبقي» بلا جلسات.
// فالنافذتان (حذفُ الدفعة · اعتمادُ طلب حذفها) تقولان ذلك قبل الضغط. والقاعدةُ هنا وحدها.

export interface SessionCarryingPayment {
  sessionCount?: unknown;
  isFreeSessions?: unknown;
  paymentTreatmentType?: unknown;
}

/** عددُ الجلسات التي يحملها الصفّ (صحيحٌ موجب) أو صفر. */
export function sessionsCarried(p: SessionCarryingPayment | null | undefined): number {
  const n = Math.floor(Number(p?.sessionCount));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * نصُّ التنبيه الأصفر أو `null` إن لم يحمل الصفُّ جلسات. الأرقامُ إنكليزية.
 * - المدفوعةُ: حذفُها يُسقط الجلسات وتبقى الكلفة فيظهر متبقٍّ — ولتسجيل المبلغ «تسجيل دفعة» ويبقى الصفّ.
 * - الهديةُ: حذفُها يُسقط الجلسات المهداة وحدها (كلفتُها صفر).
 */
export function deleteSessionsWarning(p: SessionCarryingPayment | null | undefined): string | null {
  const n = sessionsCarried(p);
  if (n === 0) return null;
  const type = typeof p?.paymentTreatmentType === "string" && p.paymentTreatmentType.trim()
    ? ` (${p.paymentTreatmentType.trim()})` : "";
  const count = `${n} ${n === 1 ? "جلسة" : n === 2 ? "جلستين" : n <= 10 ? "جلسات" : "جلسة"}`;
  if (p?.isFreeSessions === true) {
    return `هذا الصفّ يحمل ${count} هدية${type}. حذفُه يُسقطها من عدّاد جلسات المريض.`;
  }
  return `هذا الصفّ يحمل ${count}${type}. حذفُه يُسقط هذه الجلسات من عدّاد المريض، وتبقى كلفةُ القسم كما هي فيظهر مبلغٌ متبقٍّ عليه.`
    + ` إن كان الغرضُ تسجيلَ المبلغ الذي دفعه المريض فلا تحذف هذا الصفّ: سجّل المبلغ من «تسجيل دفعة» واتركه.`;
}
