// **سقفُ المتأخّرين لخبراء الأطراف والمساند** (§4.jt — قراراتُ المالك ٢٠٢٦-١٢-١٧).
//
// قولُ المالك: «من يعبر ٥ متأخرين بعذر أو بدون لا يمكن إضافة مريض جديد له إلّا باعتماد منّي، بحيث يظهر أمام اسمه أنّ لديه كذا مريض
// متأخر … وعند أخصائيّ الأطراف يظهر زرّ بجانب المتأخرين يتيح له إخراج الحالة من عدّاد الخمسة مع ذكر السبب بالتفصيل، ولا ينفذ إلّا بعد
// أن يأتيني لأعتمده … فيبقى بحاله وتذكيره ومدّته لكن يُستثنى من العدّاد».
//
//  · **العدّاد** — أوامرُ الخبير غيرُ المكتملة وغيرُ الملغاة التي فات موعدُ تسليمها (بعذرٍ أو بدونه) — تعريفُ «متأخرة» في اللوحة
//    والتنبيهات نفسُه — **في كلّ فروعه معاً** («احسب للخبير بغضّ النظر عن عدد الفروع»)، إلّا ما اعتمد المالكُ إخراجَه.
//  · **الحدّ** — خمسة. مَن عنده ستّةٌ فأكثر يُسند إليه المريضُ الجديد باعتماد المالك («١- صح»).
//  · **لا منع** (قاعدةُ «التنبيه بدل الحظر»): البيعُ والدفعةُ يُحفظان، والأمرُ وحده ينتظر — والخبيرُ لا يراه قبل الاعتماد. وعند الرفض
//    يختار المالكُ الخبيرَ البديل.
//  · **الحالةُ المستثناة** تبقى خارج العدّاد حتى تُسلَّم أو يُلغى أمرُها، وكلَّ أسبوعٍ تظهر لمدير فرعها في نافذةٍ تقف وسط الشاشة حتى
//    يؤشّر «سأحلّ الأمر» على كلٍّ منها ثمّ «استمرار».

export const LATE_CAP_LIMIT = 5;

/** فوق الحدّ — الإسنادُ يحتاج اعتمادَ المالك. */
export function overLateCap(lateCount: number): boolean {
  return Number.isFinite(lateCount) && lateCount > LATE_CAP_LIMIT;
}

/** أيّامُ بين نافذتَي المدير للحالة نفسِها. */
export const LATE_EXCLUSION_ACK_DAYS = 7;

/** أقلُّ طولٍ للسبب «بالتفصيل». */
export const LATE_EXCLUSION_REASON_MIN = 15;
export const LATE_EXCLUSION_REASON_MAX = 1000;

export function cleanExclusionReason(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  if (t.length < LATE_EXCLUSION_REASON_MIN) return null;
  return t.slice(0, LATE_EXCLUSION_REASON_MAX);
}

export const LATE_EXCLUSION_REASON_ERROR =
  `اكتب السبب بالتفصيل (${LATE_EXCLUSION_REASON_MIN} حرفاً على الأقل) — لماذا تأخّر المريض ومتى يُتوقّع حلّه`;

export type LateCapKind = "assign" | "exclude";
export type LateCapStatus = "pending" | "approved" | "rejected" | "lapsed";

export const LATE_CAP_KIND_LABELS: Record<LateCapKind, string> = {
  assign: "إسناد مريض لخبير فوق حدّ المتأخرين",
  exclude: "إخراج حالة متأخرة من عدّاد الخبير",
};

export const LATE_CAP_STATUS_LABELS: Record<LateCapStatus, string> = {
  pending: "بانتظار اعتماد د. ياسر",
  approved: "اعتُمد",
  rejected: "رُفض",
  lapsed: "سقط — الأمر سُلِّم أو أُلغي أو تغيّر خبيره",
};

/** ما يظهر بجانب اسم الخبير في كلّ قائمة اختيار. */
export function expertCapLabel(e: { displayName: string; lateCount?: number | null }): string {
  const n = Number(e.lateCount ?? 0);
  if (!Number.isFinite(n) || n <= 0) return e.displayName;
  return overLateCap(n)
    ? `${e.displayName} — متأخرون: ${n} (يحتاج اعتماد د. ياسر)`
    : `${e.displayName} — متأخرون: ${n}`;
}

/** نصُّ التنبيه تحت القائمة حين يُختار خبيرٌ فوق الحدّ. */
export function overCapNotice(name: string, lateCount: number): string {
  return `عند ${name} ${lateCount} مرضى متأخرين (الحدّ ${LATE_CAP_LIMIT}). يُحفظ كلّ شيء الآن، لكنّ أمر التصنيع لا يصل ${name} `
    + "حتى يعتمده د. ياسر — وإن رفض يختار د. ياسر خبيراً آخر.";
}

// ══ ترويسةُ «أُرسل للاعتماد» — من أيّ بابٍ أُسند فيه خبيرٌ فوق الحدّ ══════════════════════════════
export const LATE_CAP_HELD_HEADER = "X-Late-Cap-Held";

export interface LateCapHeldNotice {
  orderId: number;
  expertName: string;
  lateCount: number;
}

export function encodeLateCapHeld(list: LateCapHeldNotice[]): string {
  return encodeURIComponent(JSON.stringify(list));
}

export function decodeLateCapHeld(raw: string | null | undefined): LateCapHeldNotice[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(decodeURIComponent(raw));
    if (!Array.isArray(v)) return [];
    return v.filter((n: any): n is LateCapHeldNotice =>
      n && Number.isInteger(n.orderId) && typeof n.expertName === "string" && Number.isFinite(n.lateCount));
  } catch {
    return [];
  }
}

export function lateCapHeldText(n: LateCapHeldNotice): string {
  return `عند ${n.expertName} ${n.lateCount} مرضى متأخرين — أُرسل الإسناد إلى د. ياسر للاعتماد. `
    + `حُفظ كلّ شيء، وأمر التصنيع رقم ${n.orderId} يصل ${n.expertName} بعد الاعتماد.`;
}

// ══ نافذةُ مدير الفرع الأسبوعية ═══════════════════════════════════════════════════════════════
/** هل حان أن تُعرض الحالةُ المستثناة على هذا المدير؟ — أسبوعٌ بعد الاعتماد، ثمّ أسبوعٌ بعد كلّ إشارةٍ منه. */
export function exclusionAckDue(p: { approvedAt: Date | string; lastAckAt: Date | string | null }, now: Date = new Date()): boolean {
  const from = new Date(p.lastAckAt ?? p.approvedAt).getTime();
  if (!Number.isFinite(from)) return false;
  return now.getTime() - from >= LATE_EXCLUSION_ACK_DAYS * 86_400_000;
}

/** أسطرُ الخطّ الزمني للأمر — في صفحة الأمر والمراجعة اليومية. */
export const LATE_CAP_HISTORY_LABELS: Record<string, string> = {
  late_cap_hold: "إسناد فوق حدّ المتأخرين — بانتظار اعتماد د. ياسر",
  late_cap_approved: "اعتماد الإسناد فوق حدّ المتأخرين",
  late_cap_rejected: "رفض الإسناد فوق الحدّ — خبير بديل",
  late_exclusion_request: "طلب إخراج من عدّاد المتأخرين",
  late_exclusion_approved: "إخراج من عدّاد المتأخرين باعتماد د. ياسر",
  late_exclusion_rejected: "رفض إخراج الحالة من عدّاد المتأخرين",
};
