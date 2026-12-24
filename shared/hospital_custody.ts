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

export const custodySettlementNote = (id: number, from: string, to: string, received: number, share: number, refundShare = 0) =>
  `تسوية مع المستشفى رقم ${id} (${from} إلى ${to}) — المستلم ${received.toLocaleString("en-US")} + نسبة المستشفى ${share.toLocaleString("en-US")}`
  + (refundShare > 0 ? ` + مستحقّ الاسترجاع ${refundShare.toLocaleString("en-US")}` : "");
export const custodyShareNote = (id: number, from: string, to: string) =>
  `نسبة مستشفى العين — خصمها المستشفى في التسوية رقم ${id} (${from} إلى ${to})`;

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// **مستحقّ على المستشفى عن الاسترجاع** (طلبُ المالك ٢٠٢٦-١٢-٠٦، ترحيل ٢٤٠): الاسترجاعُ يخرج من قاصة المركز ١٠٠٪،
// ونسبةُ المستشفى منه دَينٌ عليه — لكلّ استرجاعٍ معتمَدٍ بـ«يُطالَب المستشفى بنسبته» من يوم بدء الذمّة، استرجاعاً استرجاعاً.
// ويُحصَّل في التسوية بخانةٍ ثالثة تدخل قاصةَ المركز وتنقص المستحقّ؛ والباقي يبقى للتسوية التالية.

export const CUSTODY_REFUND_OWED_LABEL = "مستحقّ على المستشفى عن الاسترجاع";
export const CUSTODY_REFUND_FIELD_LABEL = "٣- مستحقّ الاسترجاع المستلم من المستشفى (يدخل قاصة المركز)";

/** نسبةُ المستشفى من استرجاعٍ واحد — بالتقريب نفسِه لنسبة الدفتر. */
export function refundHospitalShare(amount: number, pct: number | null): number {
  if (!pct || !Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round((amount * pct) / 100);
}

export interface RefundOwedItem { refundId: number; day: string; patientId: number; patientName: string; patientCode: string; amount: number; share: number }

/**
 * **ما بقي على المستشفى استرجاعاً استرجاعاً** — ما حُصّل يُطفئ الأقدمَ أوّلاً، فيبقى ظاهراً اسمُ كلِّ مريضٍ لم تُحصَّل نسبتُه كاملةً
 * وما بقي منها. والمجموعُ = مجموعُ النسب − ما حُصّل (ولا يقلّ عن صفر).
 */
export function refundOwed(items: RefundOwedItem[], collected: number) {
  const sorted = [...items].sort((a, b) => a.day.localeCompare(b.day) || a.refundId - b.refundId);
  const owedTotal = sorted.reduce((t, i) => t + i.share, 0);
  let left = Math.max(0, collected);
  const open: (RefundOwedItem & { remaining: number })[] = [];
  for (const i of sorted) {
    const paid = Math.min(left, i.share);
    left -= paid;
    if (i.share - paid > 0) open.push({ ...i, remaining: i.share - paid });
  }
  return { owedTotal, collected, outstanding: Math.max(0, owedTotal - collected), open };
}

export const refundShareExceeds = (outstanding: number) =>
  `مستحقّ الاسترجاع المكتوب أكبر ممّا بقي على المستشفى (${outstanding.toLocaleString("en-US")})`;

//  ══ يومُ الاسترجاع (قرارُ المالك ٢٠٢٦-١٢-٢٤، §4.jd التكملة ٣) ═══════════════════════════════════════
//  الاسترجاعُ في ذي قار يُحصر بيوم الاثنين — يومِ التحاسب مع المستشفى. في غيره **تنبيهٌ أصفر لا منع**.
export const REFUND_WEEKDAY = 1; // الاثنين (getUTCDay)

/** يومُ الأسبوع لتاريخ «YYYY-MM-DD» — ٠ الأحد … ١ الاثنين. */
export function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/** اليومُ بتوقيت بغداد (UTC+3 ثابتة). */
export function baghdadToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

/** نصُّ التنبيه الأصفر إن لم يكن اليومُ الاثنين — وإلّا null. */
export function refundDayWarning(day: string): string | null {
  return weekdayOf(day) === REFUND_WEEKDAY ? null
    : "اليوم ليس الاثنين — الاسترجاع في ذي قار يُحصر بيوم الاثنين بعد التحاسب مع المستشفى. يمكنك المتابعة إن كان ضرورياً.";
}

//  ══ طلبُ تغيير رقمٍ في الذمّة (قرارُ المالك ٢٠٢٦-١٢-٢٤، §4.jd التكملة ٤، ترحيل 251) ════════════════════════════
//  المحاسبُ يطلب بسبب، ويرى أثرَ التغيير ثمّ «فهمت»، فيعتمده مديرُ الفرع ثمّ المسؤول — ولا يتغيّر رقمٌ قبل الاعتمادين.
//  وطلبُ مدير الفرع (أو فرعٌ لا مديرَ فيه غيرُ الطالب) يكفيه المسؤول. والمسؤولُ نفسُه يغيّر مباشرةً بالسبب نفسِه.
/** `late_send`: «نهاية الوارد» ليومٍ فات (§4.jd التكملة ٥) — لا سطرَ قبله، فالهدفُ اليومُ نفسُه رقماً `yyyymmdd`. */
export type CustodyChangeTarget = "send" | "settlement" | "late_send";
/** اليومُ رقماً للهدف — طلبٌ مفتوحٌ واحد لكلّ يومٍ ودفتر. */
export const lateSendTargetId = (day: string) => Number(day.replace(/-/g, ""));
export const lateSendDayOf = (id: number) => { const s = String(id); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`; };
export type CustodyChangeStage = "manager" | "admin" | "approved" | "rejected";
export interface SendNumbers { amount: number }
export interface SettlementNumbers { received: number; share: number; refundShare: number }
export const CUSTODY_CHANGE_REASON_MIN = 5;

export const CUSTODY_CHANGE_STAGE_LABELS: Record<CustodyChangeStage, string> = {
  manager: "بانتظار اعتماد مدير الفرع",
  admin: "بانتظار اعتماد المسؤول",
  approved: "اعتُمد ونُفّذ",
  rejected: "رُفض",
};

const fmt = (n: number) => n.toLocaleString("en-US");
const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : "0");

/** «قبل ← بعد» لكلّ رقمٍ تغيّر — للبطاقة والإشعار وسجلّ التدقيق. */
export function custodyChangeLines(type: CustodyChangeTarget, before: any, after: any): string[] {
  if (type === "late_send") return [`«نهاية الوارد» ليوم ${String(after.day).split("-").reverse().join("/")}: ${fmt(after.amount)}`];
  if (type === "send") return [`مبلغ «نهاية الوارد»: ${fmt(before.amount)} ← ${fmt(after.amount)}`];
  const out: string[] = [];
  if (before.received !== after.received) out.push(`يدخل قاصة المركز: ${fmt(before.received)} ← ${fmt(after.received)}`);
  if (before.share !== after.share) out.push(`نسبة المستشفى: ${fmt(before.share)} ← ${fmt(after.share)}`);
  if (before.refundShare !== after.refundShare) out.push(`مستحقّ الاسترجاع: ${fmt(before.refundShare)} ← ${fmt(after.refundShare)}`);
  return out;
}

/** **التنبيهُ قبل «فهمت»**: ما يتغيّر في القاصتين وفي مربّع المستحقّ — بالأرقام. */
export function custodyChangeImpact(type: CustodyChangeTarget, before: any, after: any, day: string): string[] {
  const d = day.split("-").reverse().join("/");
  if (type === "late_send") {
    return [
      `يومٌ فات: قاصة المركز ${signed(-after.amount)} وقاصة ذمة المستشفى ${signed(after.amount)} — من يوم ${d} فما بعد.`,
      "تتغيّر أرصدةُ الدفتر لكلّ الأيّام بعده، والأرقامُ المطبوعة لتلك الأيّام لا تطابق بعدها.",
    ];
  }
  if (type === "send") {
    const delta = after.amount - before.amount;
    return [
      `قاصة المركز ${signed(-delta)} وقاصة ذمة المستشفى ${signed(delta)} — من يوم ${d} فما بعد.`,
      "تتغيّر أرصدةُ الدفتر لكلّ الأيّام بعده، وما سُوّي مع المستشفى لا يتغيّر.",
    ];
  }
  const dr = after.received - before.received, ds = after.share - before.share, df = after.refundShare - before.refundShare;
  const out = [`قاصة المركز ${signed(dr + df)} وقاصة ذمة المستشفى ${signed(-(dr + ds))} — من يوم التسوية ${d} فما بعد.`];
  if (ds) out.push(`مصروف نسبة المستشفى في الدفتر ${signed(ds)}.`);
  if (df) out.push(`«مستحقّ على المستشفى عن الاسترجاع» ${signed(-df)}.`);
  out.push("تُكتب التسوية من جديد بالأرقام الجديدة ونفسِ الأيّام، ويبقى أثرُ القديمة في السجلّ.");
  return out;
}

export const CUSTODY_CHANGE_NOTICE = "لا يتغيّر أيُّ رقم قبل اعتماد مدير الفرع ثمّ المسؤول.";
