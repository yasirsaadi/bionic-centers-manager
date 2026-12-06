// **قاصةُ ذمّة المستشفى — ذي قار** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jd).
//
// الواقع: وارد الناصرية لا يصل المركزَ يومياً — يذهب إلى قاصة ذمّةٍ في مستشفى العين، وكلَّ اثنين يتحاسب منتظر (المحاسب) مع المستشفى
// على أيّامٍ يحدّدها (السبت إلى الخميس غالباً) فيعطوننا الحسابَ ناقصاً حصّتهم. فقرّر المالك:
//  • **قاصةٌ جديدة «قاصة ذمة المستشفى»** لكلّ دفترٍ في ذي قار (العلاج الطبيعي والأطراف معاً — «دفتر الأطراف أيضاً مشمول»).
//  • **زرّ «نهاية الوارد»** للمحاسب والمسؤول ومدير الفرع: يكتب مبلغاً **لا يتجاوز وارد ذلك اليوم** ويضغط «إرسال إلى قاصة ذمة المستشفى»،
//    فينقص من قاصة المركز ويزيد في قاصة الذمّة.
//  • **زرّ «تسوية مع المستشفى»** في قاصة الذمّة: يكتب رقمين — ما يدخل قاصة المركز (إيراد المركز) وما يذهب نسبةً للمستشفى — ويؤشّر
//    الأيّام التي تحاسب عليها بالتواريخ، ويضغط «إرسال إلى قاصة المركز». **والنسبةُ المختلفة عن المتّفق عليها لا تُمنع** — تنبيهٌ أحمر بسببه.
//  • **ويتوقّف العزلُ التلقائيّ اليوميّ لنسبة المستشفى** من يوم البدء — منتظر يخصمها كلَّ اثنين عند التسوية.
//
// كيف تُكتب (بلا مصدرٍ جديدٍ للمال):
//  • الإرسالُ سطرٌ في جدول الدفتر `custody_out` (صادرٌ من قاصة المركز، ليس مصروفاً).
//  • التسويةُ صفٌّ في `hospital_custody_settlements`، ومعه في معاملةٍ واحدة: سطرُ `custody_return` (واردٌ إلى قاصة المركز بمجموع الرقمين)،
//    ومصروفُ «نسبة المستشفى» بالرقم الثاني (فيدخل المحاسبةَ والأرباح كأيّ مصروف، والقاصةُ تزيد بالرقم الأوّل وحده)،
//    وتسليمٌ معتمَد لمربّع «نسبة مستشفى العين» بالمبلغ نفسِه — فالحصّةُ تظهر فيه ولا تبقى معلّقةً تنتظر تسليماً أخذه المستشفى أصلاً.

/** أوّلُ يومٍ لقاصة الذمّة وآخرُ يومٍ للعزل التلقائيّ قبله — سبتُ أسبوع المستشفى الحاليّ. */
export const HOSPITAL_CUSTODY_START_DEFAULT = "2026-12-05";
/** وفي الاختبار وحده يُقدَّم يومُ البدء (`HOSPITAL_CUSTODY_START_TEST`) — لا يُقرأ في الإنتاج ولا في المتصفّح. */
const TEST_START = typeof process !== "undefined" && process.env?.NODE_ENV !== "production" ? process.env?.HOSPITAL_CUSTODY_START_TEST : undefined;
export const HOSPITAL_CUSTODY_START = TEST_START && /^\d{4}-\d{2}-\d{2}$/.test(TEST_START) ? TEST_START : HOSPITAL_CUSTODY_START_DEFAULT;

export const CUSTODY_BOX_LABEL = "قاصة ذمة المستشفى";
export const CUSTODY_SEND_LABEL = "نهاية الوارد — إرسال إلى قاصة ذمة المستشفى";
export const CUSTODY_SETTLE_LABEL = "تسوية مع المستشفى — إرسال إلى قاصة المركز";
/** وسمُ مصروف حصّة المستشفى من التسوية — في `expenses.subcategory`، فلا يمسّه مطابِقُ العزل التلقائيّ. */
export const CUSTODY_SHARE_SUBCATEGORY = "custody_settlement";
/** تساهلُ التقريب في النسبة قبل التنبيه الأحمر — المستشفى يقرّب إلى الألف. */
export const CUSTODY_PCT_TOLERANCE = 1000;

/** هل لهذا الفرع واليوم قاصةُ ذمّة؟ — فرعُ نسبة المستشفى (ذي قار) من يوم البدء. */
export function custodyApplies(cfg: { hospitalRatioPct: number | null } | null | undefined, day: string): boolean {
  return Boolean(cfg?.hospitalRatioPct) && day >= HOSPITAL_CUSTODY_START;
}

/** مربّعُ الذمّة: الباقي من أمس + ما أُرسل اليوم − ما سُوّي اليوم (المستلَم + النسبة). */
export function custodyBox(prev: number, sentToday: number, settledToday: number) {
  return { prev, sent: sentToday, settled: settledToday, remaining: prev + sentToday - settledToday };
}

/** ما بقي من وارد اليوم يُرسَل إلى الذمّة — لا أقلّ من صفر. */
export function custodySendable(dayIncome: number, sentToday: number): number {
  return Math.max(0, dayIncome - sentToday);
}

export function custodySendExceeds(available: number): string {
  return `المبلغ أكبر من وارد اليوم الذي لم يُرسَل بعد (${available.toLocaleString("en-US")})`;
}

/** هل يتداخل مدى أيّامٍ مع آخر؟ — الطرفان شاملان. */
export function rangesOverlap(a: { from: string; to: string }, b: { from: string; to: string }): boolean {
  return a.from <= b.to && b.from <= a.to;
}

export interface SettlementWarning { code: "pct" | "sent"; text: string }

/**
 * **التنبيهاتُ الحمراء للتسوية — لا تمنع** (قرارُ المالك): (١) النسبةُ ليست المتّفقَ عليها من مجموع الرقمين (بعد تساهل التقريب)،
 * (٢) مجموعُ الرقمين يختلف عمّا أُرسل إلى الذمّة في الأيّام المؤشَّرة. وكلٌّ بسببه مكتوباً.
 */
export function settlementWarnings(p: { received: number; share: number; pct: number | null; sentInRange: number }): SettlementWarning[] {
  const out: SettlementWarning[] = [];
  const total = p.received + p.share;
  const fmt = (n: number) => n.toLocaleString("en-US");
  if (p.pct && total > 0) {
    const expected = Math.round((total * p.pct) / 100);
    if (Math.abs(p.share - expected) > CUSTODY_PCT_TOLERANCE) {
      const actual = Math.round((p.share * 1000) / total) / 10;
      out.push({
        code: "pct",
        text: `نسبة المستشفى ${fmt(p.share)} تساوي ${actual}% من مجموع التسوية ${fmt(total)} — والمتّفق عليه ${p.pct}% أي ${fmt(expected)}`
          + ` (${p.share > expected ? "أكثر" : "أقلّ"} بـ ${fmt(Math.abs(p.share - expected))})`,
      });
    }
  }
  if (total !== p.sentInRange) {
    out.push({
      code: "sent",
      text: `مجموع التسوية ${fmt(total)} يختلف عمّا أُرسل إلى قاصة الذمّة في هذه الأيّام (${fmt(p.sentInRange)})`
        + ` — ${total > p.sentInRange ? "أكثر" : "أقلّ"} بـ ${fmt(Math.abs(total - p.sentInRange))}`,
    });
  }
  return out;
}

/** رقمٌ صحيحٌ غيرُ سالب (الصفرُ مقبول — تسويةٌ بلا نسبة، أو نسبةٌ بلا مستلَم). */
export function parseNonNegativeAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return 0;
  const n = typeof v === "string" ? Number(v.replace(/[,\s٬]/g, "")) : Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 10_000_000_000 ? n : null;
}

export const custodySettlementNote = (id: number, from: string, to: string, received: number, share: number) =>
  `تسوية مع المستشفى رقم ${id} (${from} إلى ${to}) — المستلم ${received.toLocaleString("en-US")} + نسبة المستشفى ${share.toLocaleString("en-US")}`;
export const custodyShareNote = (id: number, from: string, to: string) =>
  `نسبة مستشفى العين — خصمها المستشفى في التسوية رقم ${id} (${from} إلى ${to})`;
