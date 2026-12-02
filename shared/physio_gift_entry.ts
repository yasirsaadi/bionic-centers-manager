/**
 * **«منها مهداة» — العددُ الكلّيّ ثمّ كم منه هدية** (طلبُ المالك ٢٠٢٦-١٢-٠٢، §4.ht).
 *
 * الموظّفُ يكتب في سطر النوع عددَ الجلسات الكلّيّ (١٤) ثمّ «منها مهداة» (٤)، فيرى تحته «للمريض 10 جلسات مدفوعة × 35,000 = 350,000
 * و4 جلسات هدية من الدكتور ياسر». **والحفظُ كما كان سطرين**: سطرٌ مدفوع بعدده وسعره، وسطرٌ «مجاني» (`isFree`) بالهدية — فالعدّادُ
 * يزيد بالأربعَ عشرة كلِّها، والاسترجاعُ يعرف الهديةَ باسمها فيُلغيها ولا يُرجع مالَها (§4.hs). وهذه القاعدةُ الواحدة للأبواب الثلاثة
 * (`PhysioPricingDialog` · `NewServiceModal` · `PaymentModal`) والخادم.
 */
import { PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_TREATMENT_PRICES } from "./pricing";

/** سطرٌ كما يكتبه الموظّف: النوعُ والعددُ الكلّيّ وكم منه مهدى. */
export interface PhysioGiftRow {
  treatmentType: string;
  /** العددُ الكلّيّ — مدفوعٌ ومهدى معاً. */
  sessionCount: number;
  /** «منها مهداة» — صفرٌ أو فراغٌ = لا هدية. */
  giftCount?: number;
}

const n0 = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));

/**
 * **الهديةُ لجلسات العلاج الطبيعي وحدها**: لا في الاستشارة (زيارةٌ واحدة لا جلسات، ولا تدخل العدّاد)، ولا في «أطراف صناعية» و«مساند طبية»
 * (مبلغٌ بلا جلسات في «إضافة دفعة» — هديةٌ باقيةٌ من نوعٍ سابق كانت تمنع الحفظ بلا خانةٍ تُصحَّح، المراجعةُ المستقلّة).
 */
export function physioGiftAllowed(treatmentType: string): boolean {
  const t = String(treatmentType ?? "").trim();
  return Boolean(t) && t !== "استشارة طبية" && PHYSIO_KNOWN_TREATMENT_PRICES[t] !== undefined;
}

/** المدفوعُ من السطر: الكلّيّ ناقصاً الهدية، ولا ينزل تحت الصفر. */
export function physioPaidCount(row: PhysioGiftRow): number {
  return Math.max(0, n0(row.sessionCount) - (physioGiftAllowed(row.treatmentType) ? n0(row.giftCount) : 0));
}

/** خطأُ السطر بنصّه، أو `null`: الهديةُ أكثرُ من الكلّيّ تُمنع. */
export function physioGiftError(row: PhysioGiftRow): string | null {
  if (!physioGiftAllowed(row.treatmentType)) return null;
  const total = n0(row.sessionCount);
  const gift = n0(row.giftCount);
  if (gift > total) return `المهداة (${gift}) أكثر من العدد الكلّي (${total}) — صحّحها`;
  return null;
}

/** أيُّ سطرٍ فيه خطأ؟ للأزرار: لا حفظ حتى يُصحَّح. */
export function physioGiftRowsBlocked(rows: readonly PhysioGiftRow[]): boolean {
  return rows.some((r) => physioGiftError(r) != null);
}

/** أفي الأسطر هديةٌ أصلاً؟ */
export function physioGiftTotal(rows: readonly PhysioGiftRow[]): number {
  return rows.reduce((s, r) => s + (physioGiftAllowed(r.treatmentType) ? Math.min(n0(r.giftCount), n0(r.sessionCount)) : 0), 0);
}

/**
 * **السطرُ سطران للحفظ**: المدفوعُ (إن كان فيه شيء) ثمّ المُهدى (`isFree`) — بالنوع نفسِه وبلا `giftCount`. وما لا هديةَ فيه يمرّ
 * كما هو. `extra` يبني بقيّةَ حقول كلّ باب (الكلفةُ مثلاً) من النوع والعدد والمجّانية.
 */
export function expandPhysioGiftRows<E extends { treatmentType: string; sessionCount: number; isFree?: boolean }>(
  rows: readonly PhysioGiftRow[],
  build: (r: { treatmentType: string; sessionCount: number; isFree: boolean }) => E,
): E[] {
  const out: E[] = [];
  for (const r of rows) {
    const total = n0(r.sessionCount);
    const gift = physioGiftAllowed(r.treatmentType) ? Math.min(n0(r.giftCount), total) : 0;
    const paid = total - gift;
    if (paid > 0 || gift === 0) out.push(build({ treatmentType: r.treatmentType, sessionCount: paid, isFree: false }));
    if (gift > 0) out.push(build({ treatmentType: r.treatmentType, sessionCount: gift, isFree: true }));
  }
  return out;
}

const fmt = (v: number) => Math.round(v).toLocaleString("en-US");
/** «جلسة واحدة · جلستين · 3 جلسات · 11 جلسة». */
export function sessionsWord(k: number): string {
  if (k === 1) return "جلسة واحدة";
  if (k === 2) return "جلستين";
  if (k >= 3 && k <= 10) return `${k} جلسات`;
  return `${k} جلسة`;
}

/**
 * **السطرُ تحت الخانتين** حين فيه هدية: «للمريض 10 جلسات مدفوعة × 35,000 = 350,000» و«و4 جلسات هدية من الدكتور ياسر — بلا مبلغ،
 * ولا تُسترجع». و`null` بلا هدية (يبقى عرضُ الكلفة المعتاد) أو بلا نوع. `price` سعرُ الجلسة الذي يعرضه الباب.
 */
export function physioGiftSummary(row: PhysioGiftRow, price?: number, amount?: number): { paid: string; gift: string } | null {
  if (!physioGiftAllowed(row.treatmentType) || physioGiftError(row)) return null;
  const gift = n0(row.giftCount);
  if (gift <= 0) return null;
  const paid = physioPaidCount(row);
  const p = price ?? PHYSIO_TREATMENT_PRICES[row.treatmentType] ?? 0;
  //  **السطرُ بسعر الجلسة دائماً** (العشرُ ثمنُها ١٠ × ٣٥٬٠٠٠ = ٣٥٠٬٠٠٠ — قولُ المالك على واقعة وفاء)، **ومبلغُ الدفعة بجانبه حين يختلف**:
  //  في «تعديل الدفعة» قد تكون الدفعةُ جزءاً من الثمن (٢٧٥٬٠٠٠ والباقي ٧٥٬٠٠٠ في دفعةٍ أخرى)، فلا يُقسم مبلغُها على الجلسات ولا يحلّ محلَّ الثمن.
  const base = `للمريض ${sessionsWord(paid)} مدفوعة × ${fmt(p)} = ${fmt(paid * p)}`;
  const paidLine = amount !== undefined && p > 0 && Math.round(amount) !== paid * p
    ? `${base} — ومبلغ هذه الدفعة ${fmt(amount)}`
    : base;
  return {
    paid: paid > 0 ? paidLine : "لا جلسات مدفوعة في هذا السطر",
    gift: `و${sessionsWord(gift)} هدية من الدكتور ياسر — بلا مبلغ، ولا تُسترجع`,
  };
}
