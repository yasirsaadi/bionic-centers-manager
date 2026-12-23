import { countPhrase, type CountForms } from "./staff_greeting";
// **استرجاعُ مبلغٍ لمريض — طلبٌ يعتمده المسؤول** (قرارُ المالك ٢٠٢٦-١١-٠٥، §4.fz): «اجعل في لوحة التحكم خياراً أضيفه لمن أريد فيصير قادراً
// على الاسترجاع — باعتمادي طبعاً»، و«الأفضل أن نجعل آليةَ استرجاعٍ كاملة … ولتكن عالمية».
//
// والآليةُ كما في أيّ محاسبة: **الاسترجاعُ حركةٌ مستقلّةٌ بسندها** — الدفعةُ الأصلية لا تُعدَّل ولا تُحذف، والمسترجَعُ صفٌّ سالبٌ في يوم
// الاعتماد بقيده (`recordRefundPaymentTx` — الكاتبُ الواحد للردّ)، وسندٌ مرقّمٌ يُطبع ويوقّعه المريض. ولا يُسترجَع أكثرُ من صافي ما دُفع للحالة.
// **وفي ذي قار** يقرّر المسؤولُ في كلّ استرجاع: أيُخصم من نسبة مستشفى العين (`shared/hospital_ratio.ts`).

export type RefundStatus = "pending" | "approved" | "rejected";
export const REFUND_STATUS_LABELS: Record<RefundStatus, string> = {
  pending: "بانتظار اعتماد المسؤول",
  approved: "اعتُمد واستُرجع",
  rejected: "رُفض",
};

export const REFUND_REASONS = [
  { value: "stopped_treatment", label: "أوقف العلاج" },
  { value: "device_not_made", label: "جهاز لم يُصنع" },
  { value: "overpaid", label: "دفع زائد أو خطأ في الدفع" },
  { value: "other", label: "غير ذلك" },
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number]["value"];
export function refundReasonOf(raw: unknown): RefundReason | null {
  return REFUND_REASONS.some((r) => r.value === raw) ? (raw as RefundReason) : null;
}
export function refundReasonLabel(v: string | null | undefined): string {
  return REFUND_REASONS.find((r) => r.value === v)?.label ?? "—";
}

/** التفصيلُ إلزاميّ — ما الذي يُستردّ ولماذا. */
export const REFUND_DETAIL_MIN = 3;
export const REFUND_DETAIL_MAX = 500;
export const REFUND_DETAIL_ERROR = "اكتب تفصيل الاسترجاع — ما الذي يُستردّ ولماذا";
export const REFUND_EXCEEDS_ERROR = "المبلغ أكبر من صافي ما دفعه المريض لهذه الحالة";

/** أقسامُ الحالة كما تُكتب في `patient_cases.case_type`، وتسمياتُها. */
export const REFUND_CASE_LABELS: Record<string, string> = {
  prosthetic: "أطراف صناعية",
  medical_support: "مساند",
  physiotherapy: "علاج طبيعي",
};

/**
 * مَن يطلب: حاملُ المفتاح («طلب استرجاع مبلغ لمريض» في نافذة المستخدم). **والمسؤولُ يسترجع مباشرةً** — طلبُه يُعتمد في الحال.
 */
export function canRequestRefund(s: { isAdmin?: unknown; permissions?: { canRequestRefund?: unknown } | null } | null | undefined): boolean {
  return s?.isAdmin === true || s?.permissions?.canRequestRefund === true;
}

/** رقمُ السند كما يُطبع — رقمُ الطلب نفسُه، فلا عدّادَ ثانٍ يتسابق. */
export function refundVoucherNo(id: number): string {
  return String(id);
}

/**
 * **أتنقص كلفةُ الحالة بالمبلغ نفسِه؟** — الاقتراحُ الذي يراه المسؤولُ مختاراً عند الاعتماد، وله أن يغيّره:
 * أوقف العلاجَ أو لم يُصنع جهازُه ⟵ نعم (ما لم يُقدَّم لا يُطالَب به، وإلّا صار المريضُ «مديناً» بما استُرجع)؛
 * ودفعٌ زائد ⟵ لا (الكلفةُ صحيحة والزائدُ يُردّ). و«غير ذلك» ⟵ لا، والمسؤولُ يقرّر.
 */
export function defaultReduceCost(reason: string | null | undefined): boolean {
  return reason === "stopped_treatment" || reason === "device_not_made";
}

// ══ **جلساتُ العلاج الطبيعي المُرجَعة** (ترحيل ١٩٣ — واقعةُ كرار ناصر ٢٠٢٦-١١-٠٧) ══════════════════════════════════════════════════
// استرجاعُ قسم العلاج الطبيعي يسأل «كم جلسةً تُرجَع من كلّ نوع» — صفرٌ مقبولٌ (دفعٌ زائد)، والحدُّ الباقي غيرُ المحضور لكلّ نوع ناقصاً
// المعلَّقَ في طلباتٍ أخرى. والاعتمادُ يطرحها من العدّاد: على صفّ الاسترجاع (`payments.returned_sessions`) أو من الخطّة لصاحبها.
export interface ReturnedSessions {
  treatmentType: string; sessionCount: number;
  /** منها جلساتٌ مُهداة أُلغيت مع الاسترجاع (§4.hs) — داخلَ `sessionCount` فالعدّادُ يُطرح بالمجموع، والسطرُ يقولها منفصلة. */
  giftCut?: number;
  /** ومن الملغى ما كان باقياً من قبل آخر تجديد — فلا يُطرح من جلسات التجديد في استرجاعٍ لاحق. */
  olderGifts?: number;
  /** ومن المُرجَع ما كان مدفوعاً باقياً من قبل آخر تجديد (§4.hs التكملة ٧). */
  olderPaid?: number;
  /** وثمنُه الذي دُفع له — فيُطرح من البكجات القديمة بسعرها لا بسعر التجديد. */
  olderPaidValue?: number;
}
export const REFUND_SESSIONS_REQUIRED_ERROR = "اكتب كم جلسةً تُرجَع من كلّ نوع — صفرٌ إن لم تُرجَع جلسة";

/** يقرأ المُرسَل: مصفوفةٌ بأنواعٍ مكتوبة وأعدادٍ صحيحة غير سالبة، والصفرُ يُحذف — و`null` لغير المصفوفة. */
export function parseReturnedSessions(raw: unknown): ReturnedSessions[] | null {
  if (!Array.isArray(raw)) return null;
  const by = new Map<string, number>();
  for (const x of raw) {
    const t = String((x as any)?.treatmentType ?? "").trim();
    const n = Number((x as any)?.sessionCount);
    if (!t || !Number.isInteger(n) || n < 0 || n > 1000) return null;
    if (n > 0) by.set(t, (by.get(t) ?? 0) + n);
  }
  return Array.from(by, ([treatmentType, sessionCount]) => ({ treatmentType, sessionCount }));
}

export function returnedSessionsTotal(list: readonly ReturnedSessions[] | null | undefined): number {
  return (list ?? []).reduce((s, x) => s + (Number(x?.sessionCount) || 0), 0);
}

const sessionsWord = (n: number) => (n === 1 ? "جلسة" : "جلسات");
/** «٩ جلسات أجهزة علاج طبيعي · ٢ إبر صينية» — للبطاقة والسند وسجلّ التدقيق، والهديةُ الملغاة منفصلة: «٤ جلسات … (وأُلغيت ١٠ مُهداة)». */
export function returnedSessionsLine(list: readonly ReturnedSessions[] | null | undefined): string {
  const parts = (list ?? []).filter((x) => x.sessionCount > 0).map((x) => {
    const cut = Math.max(0, Math.min(x.sessionCount, Math.floor(Number(x.giftCut) || 0)));
    const paid = x.sessionCount - cut;
    if (cut === 0) return `${paid} ${sessionsWord(paid)} ${x.treatmentType}`;
    return paid > 0 ? `${paid} ${sessionsWord(paid)} ${x.treatmentType} (وأُلغيت ${cut} مُهداة)` : `أُلغيت ${cut} ${sessionsWord(cut)} ${x.treatmentType} مُهداة`;
  });
  return parts.length ? parts.join(" · ") : "لا جلسات";
}

// ══ **العلاجُ الطبيعي: ما حضره يُخصم ممّا دفعه بالسعر الثابت، والهديةُ لا تُسترجع** (قرارُ المالك ٢٠٢٦-١٢-٠٢، §4.hs) ══════════════════════
// «سعرُ الجلسة ثابتٌ لا يتغيّر … والبكجاتُ هديةٌ مجانية من الدكتور ياسر: مريضٌ دفع ٧٠٠ ألف لعشرين جلسة وأُهدي عشراً ثمّ توقّف بعد ٢٣ —
// استنفد العشرين التي دفعها، فلا شيء له». فكلُّ جلسةٍ محضورة تُقيَّم **بالسعر الثابت لنوعها** وتُخصم ممّا دفعه، والباقي وحده يُسترجع —
// **منعٌ لا تنبيه** (كان تنبيهاً بقرار ٢٠٢٦-١١-١١، §4.gj، ونقضه المالك): فوقه يُردّ الطلبُ ويُردّ الاعتماد.
// والقاعدةُ بالمال لا بسطر «مجاني» وحده لأنّ الهديةَ تُسجَّل في ثلاثة أبواب: سطرٌ مجانيّ في الدفعة، وسطرٌ مجانيّ في «الكلفة والجلسات»
// (لا صفَّ دفعةٍ له)، وخصمٌ على السعر — والمالُ وحده يعرفها كلَّها.
export interface PhysioRefundSessionRow {
  treatmentType: string; bought: number; remaining: number; pending: number; available: number;
  /** المحضور — وما لم يُذكر صفر. */ done?: number;
  /** السعرُ الثابت لنوعه بفترة شرائه (`physioRefundPrices`) — `null` لنوعٍ لا سعرَ له. */ price?: number | null;
  /** قيمةُ المحضور بالسعر الثابت محسوبةً بدفعات الشراء (القديمُ بسعره والجديدُ بسعره) — وبدونها `done × price`. */ doneValue?: number;
  /** جلساتٌ مُهداة معروفة من سطر «مجاني» — يُلغى نوعُها آخراً. */ freeKnown?: number;
  /** دفعاتُ الشراء الباقية (غيرُ المحضورة ولا المُرجَعة) بأسعارها، الأحدثُ أوّلاً — وما زاد عليها بـ`price`. */ lots?: readonly { n: number; price: number }[];
  /** باقٍ من قبل آخر تجديد كلُّه. */ olderRemaining?: number;
  /** ومنه المُهدى — يُلغى مع الاسترجاع كغيره. */ olderGifts?: number;
  /** ومنه المدفوعُ الذي لم يُحضر — **يُسترجع** (§4.hs التكملة ٧)، وهو داخلَ `remaining`. */ olderPaid?: number;
  /** ما دُفع له. */ olderValue?: number;
  /** الباقي من آخر تجديدٍ الذي غطّاه مالُه — يُرجَع أوّلاً، ثمّ `olderPaid`، ثمّ ما بقي (هديةٌ أو دَين)؛ و`lots` بهذا الترتيب. */ renewalPaid?: number;
}
/** **آخرُ تجديد** (قرارُ المالك ٢٠٢٦-١٢-٢٣، §4.hs التكملة ٦): ما يُحسب عليه الاسترجاع — `server/patient_refunds/renewal.ts`. */
export interface PhysioRenewal {
  /** لكلّ نوعٍ جُدّد: يومُه وجلساتُه (`null` حين لا يقول السجلُّ العدد) والهديةُ منذه وما دُفع له وثمنُه. */
  items: { treatmentType: string; day: string; sessions: number | null; gifts: number; paid: number; cost: number }[];
  rows: PhysioRefundSessionRow[];
  /** ما دُفع لآخر شراءٍ من كلّ نوع. */ paid: number;
  /** ثمنُه. */ cost: number;
}
export interface PhysioRefundGuide {
  /** التجديداتُ التي حُسب عليها الحدّ — غائبةٌ حين لا تجديدَ فالحسابُ على القسم كلِّه. */ renewals?: PhysioRenewal["items"];
  /** صافي ما دفعه في القسم الآن. */ netPaid: number;
  /** الجلساتُ المحضورة كلُّها. */ done: number;
  /** قيمتُها بالسعر الثابت. */ consumedValue: number;
  /** ما يجوز استرجاعُه: صافي ما دفعه ناقصاً قيمةَ ما حضره، ولا ينزل تحت الصفر. */ refundable: number;
  /** المعلَّقُ في طلباتٍ أخرى على القسم. */ pendingMoney: number;
  /** ما يجوز استرجاعُه الآن بعد المعلَّق — **الحدّ**. */ available: number;
  /** الحدُّ نفسُه — اسمُه القديم في الواجهة والبطاقة. */ limit: number;
  /** سعرُ نوعٍ بلا سعرٍ ثابت: ما دفعه ÷ ما اشتراه — و`null` بلا مشترى. */ fallbackPrice: number | null;
  /** ما يُضاف إلى الحدّ من جلساتٍ دُفعت قبل آخر تجديد ولم تُحضر (داخلَ `refundable`). */ olderValue?: number;
  /** الدفعُ الزائد الحقيقيّ: صافي ما دفعه فوق كلفة القسم — يُسترجع بلا جلسات. */ overpay: number;
}

/** يومُ تبدّل الأسعار (§4.fu) — ما اشتُري قبله بأسعاره. */
export const PHYSIO_PRICE_SWITCH_DAY = "2026-11-01";
/**
 * **جدولُ السعر الثابت لقسمٍ بعينه**: أوّلُ دفعةٍ موجبة له قبل ٢٠٢٦-١١-٠١ ⟵ أسعارُ ما قبله (من دفع ٢٥ ألفاً للجلسة لا تُقيَّم جلستُه
 * بخمسةٍ وثلاثين فيُحرم ما بقي له)، وما بعده ⟵ الحاليّ؛ والنوعُ الذي لم يكن قبله يأخذ الحاليّ.
 */
export function physioRefundPrices(firstPaidDay: string | null | undefined,
  current: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>): Record<string, number> {
  return firstPaidDay && firstPaidDay < PHYSIO_PRICE_SWITCH_DAY ? { ...current, ...before } : { ...current };
}

export function physioRefundGuide(netPaid: number, rows: readonly PhysioRefundSessionRow[] | null | undefined,
  /** المعلَّقُ في طلباتٍ أخرى — يُطرح من الحدّ عند الطلب، وصفرٌ عند الاعتماد (كلُّ اعتمادٍ يُنقص الصافيَ فيُفحص الذي بعده عليه). */
  pendingMoney = 0,
  /** كلفةُ القسم — ما فوقها من الصافي دفعٌ زائد يُسترجع بلا جلسات؛ و`null` لا دفعَ زائداً. */
  caseCost: number | null = null): PhysioRefundGuide {
  const list = rows ?? [];
  const net = Math.max(0, Number(netPaid) || 0);
  const bought = list.reduce((s, r) => s + Math.max(0, Number(r.bought) || 0), 0);
  const fallbackPrice = bought > 0 ? Math.round(net / bought) : null;
  let done = 0;
  let consumedValue = 0;
  for (const r of list) {
    const d = Math.max(0, Math.floor(Number(r.done) || 0));
    done += d;
    consumedValue += r.doneValue != null ? Math.max(0, Math.round(r.doneValue)) : d * (r.price != null && r.price > 0 ? r.price : (fallbackPrice ?? 0));
  }
  const refundable = Math.max(0, net - consumedValue);
  const pending = Math.max(0, Math.round(Number(pendingMoney) || 0));
  const available = Math.max(0, refundable - pending);
  const overpay = caseCost == null ? 0 : Math.max(0, net - Math.max(0, Number(caseCost) || 0));
  return { netPaid: net, done, consumedValue, refundable, pendingMoney: pending, available, limit: available, fallbackPrice, overpay };
}
/**
 * **الحدُّ على آخر تجديد** (قرارُ المالك ٢٠٢٦-١٢-٢٣): المدفوعُ ما دُفع للتجديد والمخصومُ ما حُضر بعده؛ وبلا تجديدٍ القسمُ كلُّه كما كان.
 */
export function physioRenewalGuide(renewal: PhysioRenewal | null | undefined, net: number, rows: readonly PhysioRefundSessionRow[] | null | undefined,
  pendingMoney: number, caseCost: number | null): PhysioRefundGuide {
  if (!renewal) return physioRefundGuide(net, rows, pendingMoney, caseCost);
  const g = physioRefundGuide(renewal.paid, rows, pendingMoney, renewal.cost);
  //  **ولا دفعَ زائداً للتجديد فوق دفع القسم الزائد الحقيقيّ** — فتوزيعُ المال على الشراءات لا يفتح مالاً بلا جلساتٍ مهما كان السجلّ.
  const real = caseCost == null ? 0 : Math.max(0, (Number(net) || 0) - Math.max(0, Number(caseCost) || 0));
  //  **وما دُفع قبله ولم يُحضر يُسترجع معه** (التكملة ٧) — وينقص منه ما حُضر من التجديد بالدَّين ولم يُدفع، لا ما حُضر من هديته.
  const owed = Math.min(Math.max(0, g.consumedValue - g.netPaid), Math.max(0, renewal.cost - g.netPaid));
  const olderValue = Math.max(0, (rows ?? []).reduce((s, r) => s + Math.max(0, Number(r.olderValue) || 0), 0) - owed);
  const refundable = g.refundable + olderValue;
  const available = Math.max(0, refundable - g.pendingMoney);
  return { ...g, refundable, available, limit: available, olderValue, overpay: Math.min(g.overpay, real), renewals: renewal.items };
}
/** بكم فوق الحدّ. */
export function refundOverSessionsValue(amount: number, guide: PhysioRefundGuide): number {
  return Math.max(0, Math.round(Number(amount) || 0) - guide.available);
}
/** الأنواعُ التي طُلب إرجاعُ أكثرَ من الباقي منها — بالعدد المطلوب والباقي. */
export function sessionsOverRemaining(list: readonly ReturnedSessions[] | null | undefined,
  rows: readonly { treatmentType: string; available: number; pending?: number }[] | null | undefined): { treatmentType: string; asked: number; available: number; pending: number }[] {
  const out: { treatmentType: string; asked: number; available: number; pending: number }[] = [];
  for (const x of list ?? []) {
    const row = (rows ?? []).find((r) => r.treatmentType === x.treatmentType);
    const available = Math.max(0, Number(row?.available) || 0);
    if (x.sessionCount > available) out.push({ treatmentType: x.treatmentType, asked: x.sessionCount, available, pending: Math.max(0, Number(row?.pending) || 0) });
  }
  return out;
}
const priceOf = (rows: readonly PhysioRefundSessionRow[], t: string, g: PhysioRefundGuide) => {
  const p = rows.find((r) => r.treatmentType === t)?.price;
  return p != null && p > 0 ? p : (g.fallbackPrice ?? 0);
};
/**
 * **سعرُ كلّ جلسةٍ باقية** (مراجعتا Codex على #834 و#835): دفعاتُ الشراء الباقية بأسعارها الأحدثُ أوّلاً، ثمّ ما زاد عليها (هديةٌ
 * أو خطّة) بسعر النوع — والقيمةُ تُجمع جلسةً جلسة فلا يضيع دينارٌ بتقريب متوسّط. `count` يمدّ القائمةَ بسعر النوع لما فوق الباقي.
 */
function sessionPrices(rows: readonly PhysioRefundSessionRow[], r: PhysioRefundSessionRow | undefined, t: string, g: PhysioRefundGuide, count: number): number[] {
  const p = priceOf(rows, t, g);
  const out: number[] = [];
  for (const lot of r?.lots ?? []) for (let i = 0; i < lot.n && out.length < count; i++) out.push(lot.price);
  while (out.length < count) out.push(p);
  return out;
}
/** قيمةُ `k` جلساتٍ تُرجَع من نوعٍ بعد ما عُلّق منه في طلباتٍ أخرى. */
function askedValueOf(rows: readonly PhysioRefundSessionRow[], t: string, k: number, g: PhysioRefundGuide): number {
  const r = rows.find((x) => x.treatmentType === t);
  const pend = Math.max(0, Math.floor(Number(r?.pending) || 0));
  const n = Math.max(0, Math.floor(k));
  return sessionPrices(rows, r, t, g, pend + n).slice(pend).reduce((s, v) => s + v, 0);
}

const SESSION_FORMS: CountForms = { one: "جلسة واحدة", two: "جلستين", few: "جلسات", many: "جلسة", other: "جلسة" };
/**
 * **نصُّ «استهلك ما دفعه» بلغة المالك** (طلبُه ٢٠٢٦-١٢-٠٢): «استهلك المريض ما دفعه 700,000 لـ 20 جلسة، والبقية (10 جلسات) مهداة من قبل
 * الدكتور ياسر لا تُسترجع، علماً أنه استهلك منها 3 جلسات». المدفوعُ: ما اشتراه ناقصاً سطورَ «مجاني» حين تُعرف، وإلّا ما يغطّيه المالُ بالسعر الثابت.
 * و`null` حين لا هديةَ تُقال (يبقى النصُّ العامّ).
 */
function consumedPaidText(rows: readonly PhysioRefundSessionRow[], guide: PhysioRefundGuide): string | null {
  const nOf = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
  const bought = rows.reduce((s, r) => s + nOf(r.bought), 0);
  if (bought <= 0) return null;
  const free = rows.reduce((s, r) => s + Math.min(nOf(r.bought), nOf(r.freeKnown)), 0);
  let paid: number;
  let used: number | null;
  if (free > 0) {
    //  **لكلّ نوعٍ وحده** (مراجعةُ Codex على #838): المدفوعُ من النوع يُحضَر قبل هديته، فجلساتُ الروبوت المُهداة لا تُغطّيها جلساتُ الأجهزة المدفوعة.
    paid = 0; used = 0;
    for (const r of rows) {
      const b = nOf(r.bought); const g = Math.min(b, nOf(r.freeKnown)); const p = b - g;
      paid += p; used += Math.max(0, Math.min(g, nOf(r.done) - p));
    }
  } else {
    const value = rows.reduce((s, r) => s + nOf(r.bought) * priceOf(rows, r.treatmentType, guide), 0);
    paid = value > 0 ? Math.min(bought, Math.floor(guide.netPaid / (value / bought))) : bought;
    //  بلا سطور «مجاني» لا يُعرف أيُّ نوعٍ هو المُهدى — فالمستهلَكُ منه يُقال لنوعٍ واحد وحده.
    const kinds = rows.filter((r) => nOf(r.bought) > 0).length;
    used = kinds === 1 ? Math.max(0, guide.done - paid) : null;
  }
  const gift = bought - paid;
  if (paid <= 0 || gift <= 0) return null;
  const u = used == null ? 0 : Math.min(gift, used);
  return `استهلك المريض ما دفعه${guide.renewals ? " لآخر تجديد" : ""} ${fmt(guide.netPaid)} لـ ${countPhrase(paid, SESSION_FORMS)}، والبقية (${countPhrase(gift, SESSION_FORMS)}) مهداة من قبل الدكتور ياسر لا تُسترجع`
    + (u > 0 ? `، علماً أنه استهلك منها ${countPhrase(u, SESSION_FORMS)}` : "");
}

/**
 * **أسبابُ المنع** — نصٌّ واحد للنافذة والبطاقة والخادم، وفارغةٌ حين يجوز الطلب. ثلاثةٌ:
 *   • المبلغُ فوق ما يجوز استرجاعُه (صافي ما دفعه − قيمةُ ما حضره بالسعر الثابت − المعلَّق).
 *   • جلساتُ نوعٍ فوق الباقي منه.
 *   • قيمةُ الجلسات المُرجَعة بالسعر الثابت فوق ما يجوز استرجاعُه — الزائدُ جلساتٌ مُهداة.
 */
export function physioRefundErrors(amount: number, list: readonly ReturnedSessions[] | null | undefined,
  rows: readonly PhysioRefundSessionRow[] | null | undefined, guide: PhysioRefundGuide): string[] {
  const out: string[] = [];
  const all = rows ?? [];
  const a = Math.max(0, Math.round(Number(amount) || 0));
  const doneText = `${guide.done} ${guide.done === 1 ? "جلسة" : "جلسات"}`;
  const forRenewal = guide.renewals ? " لآخر تجديد" : "";
  if (a > guide.available) {
    out.push(guide.refundable <= 0
      ? consumedPaidText(all, guide) ?? `استهلك المريض ما دفعه${forRenewal}: دفع ${fmt(guide.netPaid)} وحضر${guide.renewals ? " بعده" : ""} ${doneText} قيمتها ${fmt(guide.consumedValue)} بالسعر الثابت — ما بقي له جلساتٌ مُهداة لا تُسترجع`
      : `أكثر ما يجوز استرجاعه ${fmt(guide.available)} (دفع ${fmt(guide.netPaid)}${forRenewal} − ${doneText} محضورة${guide.renewals ? " بعده" : ""} بالسعر الثابت ${fmt(guide.consumedValue)}`
        + (guide.consumedValue > guide.netPaid && guide.olderValue ? " فلا يبقى منه شيء" : "")
        + (guide.olderValue ? ` + ${fmt(guide.olderValue)} جلساتٌ دُفعت قبله ولم تُحضر` : "")
        + (guide.pendingMoney > 0 ? ` − ${fmt(guide.pendingMoney)} معلَّقة في طلبٍ آخر` : "") + `) والمطلوب ${fmt(a)}`);
  }
  for (const x of sessionsOverRemaining(list, all)) {
    out.push(`طُلب إرجاع ${x.asked} ${x.treatmentType} والباقي ${x.available}` + (x.pending > 0 ? ` (بعد ${x.pending} معلَّقة في طلبٍ آخر)` : ""));
  }
  const asked = (list ?? []).reduce((s, x) => s + askedValueOf(all, x.treatmentType, x.sessionCount, guide), 0);
  //  مَن يُرجع كلَّ ما بقي له من كلّ نوعٍ ذكره لا يأخذ هديةً — فلا يُمنع بالقيمة (خصمٌ حقيقيّ: دفع ٣٠٠ ألف لعشرٍ ويُرجعها كلَّها).
  const returnsAll = (list ?? []).length > 0 && (list ?? []).every((x) => x.sessionCount >= Math.max(0, Number(all.find((r) => r.treatmentType === x.treatmentType)?.available) || 0));
  if (asked > guide.available && !returnsAll) {
    out.push(`الجلسات المُرجَعة (${returnedSessionsLine(list)}) قيمتها ${fmt(asked)} بالسعر الثابت — أكثر ممّا يجوز استرجاعه ${fmt(guide.available)}، والزائد جلساتٌ مُهداة لا تُرجَع`);
  }
  //  **المالُ يقابله جلسات** (مراجعةُ §4.hs): ما فوق الدفع الزائد الحقيقيّ يُرجَع بجلساته — وإلّا استرجع المريضُ مالَه وبقيت جلساتُه كلُّها في العدّاد.
  const left = all.reduce((s, r) => s + Math.max(0, Number(r.available) || 0), 0);
  if (left > 0 && a > asked + guide.overpay) {
    out.push(`المبلغ ${fmt(a)} أكثر من قيمة الجلسات المُرجَعة بالسعر الثابت (${fmt(asked)}`
      + (guide.overpay > 0 ? ` + دفعٌ زائد ${fmt(guide.overpay)}` : "") + `) — اكتب كم جلسةً تُرجَع`);
  }
  return out;
}

/**
 * **الهديةُ تُلغى مع الاسترجاع** (قرارُ المالك ٢٠٢٦-١٢-٠٢): من كلّ أنواع القسم يبقى للمريض ما يغطّيه **ما بقي له بعد
 * الاسترجاع** بالسعر الثابت — والزائدُ جلساتٌ مُهداة تُلغى معه. `budget` = الصافي بعد الاسترجاع − قيمةُ ما حضره + الدَّينُ قبله
 * (الكلفةُ − الصافي): فلا تُلغى جلسةٌ اشتراها بالدَّين ولم يدفعها بعد، ولا يُبقي تركُ الكلفة بلا تخفيضٍ هديةً.
 * الناتجُ ما يُطرح من العدّاد: `sessionCount` المطلوبُ والملغى معاً، و`giftCut` الملغى منها.
 */
export function physioGiftCut(rows: readonly PhysioRefundSessionRow[] | null | undefined, list: readonly ReturnedSessions[] | null | undefined,
  budget: number, guide: PhysioRefundGuide): ReturnedSessions[] {
  const all = rows ?? [];
  //  الدفعُ الزائد بلا جلساتٍ لا يمسّ العدّاد — المريضُ يكمل وهديتُه باقية.
  if (!(list ?? []).some((x) => x.sessionCount > 0)) return [];
  const asked = new Map((list ?? []).map((x) => [x.treatmentType, Math.max(0, x.sessionCount)]));
  //  **كلُّ أنواع القسم** (مراجعةُ §4.hs) لا المذكورةُ وحدها — والمبلغُ الباقي يُبقي أوّلاً ما لا هديةَ معروفةً في نوعه ثمّ ما ذُكر.
  const order = all.filter((r) => Math.max(0, Number(r.remaining) || 0) > 0 || asked.has(r.treatmentType))
    .map((r, i) => ({ r, i }))
    .sort((x, y) => ((x.r.freeKnown ?? 0) > 0 ? 1 : 0) - ((y.r.freeKnown ?? 0) > 0 ? 1 : 0)
      || (asked.has(x.r.treatmentType) ? 0 : 1) - (asked.has(y.r.treatmentType) ? 0 : 1) || x.i - y.i);
  //  **المدفوعُ من قبل التجديد خارجَ الحساب** (التكملة ٧): المطلوبُ من مدفوع التجديد أوّلاً ثمّ منه **قبل هدية التجديد** (مراجعةُ Codex على #974)، وثمنُه ليس من مال التجديد فيُعاد إلى الميزانية.
  const olderOf = (r: PhysioRefundSessionRow) => Math.max(0, Math.floor(Number(r.olderPaid) || 0));
  const newRem = (r: PhysioRefundSessionRow) => Math.max(0, Math.floor(Number(r.remaining) || 0) - olderOf(r));
  const newPaid = (r: PhysioRefundSessionRow) => Math.min(newRem(r), Math.max(0, Math.floor(Number(r.renewalPaid ?? newRem(r)) || 0)));
  const olderAsked = (r: PhysioRefundSessionRow) => Math.min(olderOf(r), Math.max(0, (asked.get(r.treatmentType) ?? 0) - newPaid(r)));
  const olderCost = (r: PhysioRefundSessionRow) => sessionPrices(all, r, r.treatmentType, guide, newPaid(r) + olderAsked(r)).slice(newPaid(r)).reduce((x, v) => x + v, 0);
  const olderMoney = all.reduce((s, r) => s + olderCost(r), 0);
  let left = Math.max(0, Math.round((Number(budget) || 0) + Math.min(olderMoney, guide.olderValue ?? 0)));
  const out: ReturnedSessions[] = [];
  for (const { r } of order) {
    const rem = newRem(r); const old = olderAsked(r);
    const a = Math.min((asked.get(r.treatmentType) ?? 0) - old, rem);
    const rest = rem - a;
    //  ما بقي بعد المطلوب: الدفعاتُ الباقية بأسعارها ثمّ ما زاد عليها — يبقى منه ما يغطّيه المالُ الباقي، بالترتيب.
    const listed = sessionPrices(all, r, r.treatmentType, guide, rem + olderOf(r));
    const prices = [...listed.slice(0, newPaid(r)), ...listed.slice(newPaid(r) + olderOf(r))].slice(a);
    let keep = 0;
    while (keep < rest && (prices[keep] <= 0 || prices[keep] <= left)) { left -= Math.max(0, prices[keep]); keep++; }
    const cut = rest - keep;
    if (a + old + cut > 0) out.push({ treatmentType: r.treatmentType, sessionCount: a + old + cut, ...(cut > 0 ? { giftCut: cut } : {}), ...(old > 0 ? { olderPaid: old, olderPaidValue: olderCost(r) } : {}) });
  }
  //  **وما بقي من هدايا ما قبل التجديد يُلغى معها** — والمدفوعُ الباقي من قبله يبقى للمريض.
  for (const r of all) {
    const older = Math.max(0, Math.floor(Number(r.olderGifts) || 0));
    if (older <= 0) continue;
    const had = out.find((x) => x.treatmentType === r.treatmentType);
    if (had) { had.sessionCount += older; had.giftCut = (had.giftCut ?? 0) + older; had.olderGifts = older; }
    else out.push({ treatmentType: r.treatmentType, sessionCount: older, giftCut: older, olderGifts: older });
  }
  //  بترتيب ما أُرسل ثمّ الباقي — فالسطرُ يبدأ بما طلبه الموظّف.
  return out.sort((x, y) => (asked.has(x.treatmentType) ? 0 : 1) - (asked.has(y.treatmentType) ? 0 : 1));
}
const fmt = (n: number) => Math.round(Number(n) || 0).toLocaleString("en-US");

/**
 * **تنبيهُ البكج** (قرارُ المالك ٢٠٢٦-١٢-٠٢، §4.hs) — تنبيهٌ لا منع، حين ينزل سعرُ جلسات العلاج الطبيعي المدفوعة تحت سعرها الثابت:
 * البكجُ هديةٌ من الدكتور ياسر لا خصم، فيُسجَّل سطراً «مجاني» مستقلّاً بجانب الجلسات المدفوعة بسعرها.
 */
export const PHYSIO_PACKAGE_HINT = "هل هذا بكج (ادفع 10 واحصل على 4)؟ لا تسجّله خصماً: اكتب الجلسات المدفوعة بسعرها الثابت، وأضف الجلسات المهداة سطراً «مجاني» مستقلّاً. وإن كان خصماً حقيقياً فتابع.";
/** أينبغي التنبيه؟ مبلغُ الجلسات المدفوعة أقلُّ من قيمتها بالسعر الثابت. */
export function physioPackageHintApplies(paidAmount: number, fixedValue: number): boolean {
  const a = Number(paidAmount), v = Number(fixedValue);
  return Number.isFinite(a) && Number.isFinite(v) && v > 0 && a >= 0 && a < v;
}

/** الاقتراحُ في النافذة: المبلغ ÷ سعرِ النوع، مقرَّباً للأسفل، ولا يتجاوز الباقي. */
export function suggestReturnedSessions(amount: number, price: number | null | undefined, remaining: number): number {
  if (!price || price <= 0 || !(amount > 0)) return 0;
  return Math.max(0, Math.min(remaining, Math.floor(amount / price)));
}

// ══ **«استمارة استرداد مبلغ»** (ترحيل ١٩٥، §4.gi — طلبُ المالك ٢٠٢٦-١١-١١ بتصميمه) ══════════════════════════════════════════════
// نافذةُ الطلب بشكل الاستمارة الورقية، وتُطبع بعد الاعتماد ليوقّعها المريض أو وليُّ أمره. اسمُ المرافق ورقمُ الجنسية يُحفظان وغيرُ إلزاميَّين.
export const REFUND_COMPANION_MAX = 120;
export const REFUND_NATIONAL_ID_MAX = 40;
export const REFUND_FORM_FIELD_ERROR = "اسم المرافق أو رقم الجنسية أطول من المسموح";
/** نصٌّ اختياريّ: فارغٌ ⟵ `null`، وأطولُ من الحدّ ⟵ `undefined` (يُردّ). */
export function optionalFormText(raw: unknown, max: number): string | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return undefined;
  const t = raw.trim().replace(/\s+/g, " ");
  if (!t) return null;
  return t.length > max ? undefined : t;
}

/** **قبل الاعتماد لا طباعة** (قرارُ المالك): رسالةُ زرّ الطباعة لطلبٍ معلَّق. */
export const REFUND_PRINT_PENDING_MESSAGE = "تواصل مع الدكتور ياسر ليعتمد طلب الاسترجاع كي تتمكّن من طباعة الاستمارة.";

/** «نوع الاسترداد» في الاستمارة: علاجٌ طبيعي أم مساند وأطراف — من قسم الحالة. */
export function refundFormKind(caseType: string | null | undefined): "physio" | "devices" {
  return caseType === "physiotherapy" ? "physio" : "devices";
}

/** عاملُ تصغير «استمارة استرداد مبلغ» في طباعة المتصفّح (§4.gi — ملاحظة Codex على #732): ارتفاعُ الصفحة إلى عرضها، والصفحةُ ٢٩٤ × ٢١٠ مم على ورقةٍ بلا هامش (حشوتُها هامشُها)؛
 *  ما زاد يُصغَّر حتى يدخل ورقةً واحدة، وما دونه ١. النسبةُ لا تتغيّر بتكبير الشاشة على الهاتف. */
export const REFUND_PRINT_PAGE_RATIO = 294 / 210;
export function refundPrintFit(height: number, width: number): number {
  if (!(height > 0) || !(width > 0)) return 1;
  return Math.min(1, REFUND_PRINT_PAGE_RATIO / (height / width));
}
