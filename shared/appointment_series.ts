// **مواعيدُ البكج تلقائياً** (قراراتُ المالك ٢٠٢٦-١٢-٠٣): حين تُسجَّل جلساتُ علاجٍ طبيعيّ يُقترح جدولٌ بمواعيدها، والموظّفُ يصادق أو يغيّر.
//   • النمط: يومياً · يوماً بعد يوم · ثلاثاً في الأسبوع · مقسّماً (أوّلُ عددٍ يومياً والباقي يوماً بعد يوم — مثالُ المالك: ٧ يومياً ثمّ يوماً بعد يوم).
//   • **الجمعة تُتخطّى** دائماً.
//   • الكلُّ — المدفوعُ والمهدى — **مفروزاً**: المدفوعُ أوّلاً ثمّ المهدى (يُستهلك المدفوعُ قبل المهدى — قرارُ البوابة).
// قاعدةٌ واحدة للنافذة وللخادم.
import { sessionsPhrase } from "./physio_paid_gift";

export const SERIES_PATTERNS = ["daily", "alternate", "three_weekly", "split"] as const;
export type SeriesPattern = (typeof SERIES_PATTERNS)[number];
export const SERIES_PATTERN_LABELS: Record<SeriesPattern, string> = {
  daily: "يومياً",
  alternate: "يوماً بعد يوم",
  three_weekly: "ثلاثة أيّام في الأسبوع",
  split: "مقسّم: أوّلها يومياً والباقي يوماً بعد يوم",
};
export const isSeriesPattern = (v: unknown): v is SeriesPattern => (SERIES_PATTERNS as readonly unknown[]).includes(v);

/** ترويسةُ «رتّب مواعيد هذه الجلسات» بعد تسجيلها. */
export const SESSION_SERIES_HEADER = "X-Session-Series";

/** أكثرُ ما يُرتَّب في مرّةٍ واحدة. */
export const SERIES_MAX = 60;

export type SessionPay = "paid" | "gift";
export const SESSION_PAY_LABELS: Record<SessionPay, string> = { paid: "مدفوعة", gift: "مهداة من الدكتور ياسر" };
export const isSessionPay = (v: unknown): v is SessionPay => v === "paid" || v === "gift";

const FRIDAY = 5;
const toUtc = (ymd: string): Date => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromUtc = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (ymd: string, n: number): string => { const d = toUtc(ymd); d.setUTCDate(d.getUTCDate() + n); return fromUtc(d); };
export const weekdayOf = (ymd: string): number => toUtc(ymd).getUTCDay();
/** الجمعة ⟵ السبت. */
const skipFriday = (ymd: string): string => (weekdayOf(ymd) === FRIDAY ? addDays(ymd, 1) : ymd);

export interface SeriesInput { startYmd: string; count: number; pattern: SeriesPattern; dailyFirst?: number }

/** أيّامُ المواعيد بترتيبها — `count` يوماً بلا جمعة. */
export function seriesDays(input: SeriesInput): string[] {
  const count = Math.max(0, Math.min(SERIES_MAX, Math.floor(Number(input.count) || 0)));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startYmd) || count === 0) return [];
  const out: string[] = [];
  let day = skipFriday(input.startYmd);
  if (input.pattern === "three_weekly") {
    //  السبت والإثنين والأربعاء، أو الأحد والثلاثاء والخميس — بحسب يوم البداية.
    const set = [6, 1, 3].includes(weekdayOf(day)) ? new Set([6, 1, 3]) : new Set([0, 2, 4]);
    while (out.length < count) {
      if (set.has(weekdayOf(day))) out.push(day);
      day = addDays(day, 1);
    }
    return out;
  }
  const firstDaily = input.pattern === "daily" ? count
    : input.pattern === "split" ? Math.max(0, Math.min(count, Math.floor(Number(input.dailyFirst) || 0))) : 0;
  out.push(day);
  while (out.length < count) {
    day = skipFriday(addDays(day, out.length < firstDaily ? 1 : 2));
    out.push(day);
  }
  return out;
}

/** المدفوعُ أوّلاً ثمّ المهدى — بطول `count`، وما زاد عليهما «مدفوعة» لا تُقال (النافذةُ لا تسمح به). */
export function seriesPayOrder(count: number, paid: number, gift: number): SessionPay[] {
  const out: SessionPay[] = [];
  for (let i = 0; i < count; i++) out.push(i < paid ? "paid" : i < paid + gift ? "gift" : "paid");
  return out;
}

export interface PhysioQueue {
  caseId: number; caseBranchId: number | null; caseClosed: boolean;
  paidRemaining: number; giftRemaining: number;
  /** المواعيدُ القادمة التي تنتظر جلساتٍ باقية، بترتيب الزمن، وفرزُ كلٍّ منها بالقاعدة. */
  queue: { id: number; current: string | null; pay: SessionPay | null; scheduledAt: string; branchId: number; patientNote: string | null }[];
}

/** الباقي بلا موعد: المدفوعُ الباقي بعد ما أخذه الطابور، ثمّ المهدى — والمغلقُ لا يُرتَّب له شيء. */
export function toScheduleOf(q: PhysioQueue): { paid: number; gift: number } {
  if (q.caseClosed) return { paid: 0, gift: 0 };
  const n = q.queue.length;
  return { paid: Math.max(0, q.paidRemaining - n), gift: Math.max(0, q.giftRemaining - Math.max(0, n - q.paidRemaining)) };
}

/** ما يُعاد ترتيبُه («تعديل ترتيب المواعيد» — طلبُ المالك ٢٠٢٦-١٢-٠٣): الطابورُ كلُّه يُبنى من جديد فيتّسع للباقي كلِّه. */
export function rescheduleCapacityOf(q: PhysioQueue): { paid: number; gift: number } {
  if (q.caseClosed) return { paid: 0, gift: 0 };
  return { paid: Math.max(0, q.paidRemaining), gift: Math.max(0, q.giftRemaining) };
}

/** أيُّ نمطٍ يولّد هذه الأيّامَ نفسَها من أوّلها — لتُفتح نافذةُ «تعديل الترتيب» على نمط الجدول القائم، و`null` إن عُدّل يدوياً. */
export function detectSeriesPattern(days: readonly string[]): { pattern: SeriesPattern; dailyFirst: number } | null {
  const n = days.length;
  if (n === 0) return null;
  const same = (input: SeriesInput) => { const d = seriesDays(input); return d.length === n && d.every((x, i) => x === days[i]); };
  const start = days[0];
  for (const pattern of ["alternate", "daily", "three_weekly"] as const) if (same({ startYmd: start, count: n, pattern })) return { pattern, dailyFirst: 7 };
  //  من الأكبر: «٧ يومياً» و«٦ يومياً» قد يولّدان الأيّامَ نفسَها حين تقع الجمعة بينهما — والأكبرُ أقربُ لما اختاره الموظّف.
  for (let k = n - 1; k >= 2; k--) if (same({ startYmd: start, count: n, pattern: "split", dailyFirst: k })) return { pattern: "split", dailyFirst: k };
  return null;
}

export interface SeriesParams { start: string; time: string; pattern: SeriesPattern | null; dailyFirst: number; count: number }
export interface SeriesRow { date: string; time: string }

/**
 * **الجدولُ بعد تغيير إعدادٍ واحد** (النافذة — المراجعةُ المستقلّة): يُحسب عند التغيير لا بأثرٍ يتبع الحالة، فالبذرُ لا يُمحى ولا يُعاد مرّتين.
 *   • نمطٌ مختار وتغيّرت البدايةُ أو النمطُ أو العددُ أو «أوّل N» ⟵ يُولَّد الجدولُ من جديد بالساعة.
 *   • الساعةُ وحدها ⟵ تُطبَّق على كلّ سطر (الأيّامُ وتعديلُها اليدويّ كما هي).
 *   • بلا نمط (جدولٌ قائم عُدّل يدوياً): البدايةُ تُزيح كلَّ السطور بالفرق نفسِه (والجمعةُ تُتخطّى للسبت)، والعددُ يقصّ الآخرَ أو يمدّه يوماً بعد يوم.
 */
export function applySeriesChange(rows: readonly SeriesRow[], prev: SeriesParams, next: SeriesParams): SeriesRow[] {
  const regen = () => seriesDays({ startYmd: next.start, count: next.count, pattern: next.pattern!, dailyFirst: next.dailyFirst }).map((date) => ({ date, time: next.time }));
  if (next.pattern != null) {
    if (next.pattern !== prev.pattern || next.start !== prev.start || next.count !== prev.count || (next.pattern === "split" && next.dailyFirst !== prev.dailyFirst)) return regen();
    if (next.time !== prev.time) return rows.map((r) => ({ ...r, time: next.time }));
    return rows.slice();
  }
  let out = rows.map((r) => ({ ...r }));
  if (next.start !== prev.start && /^\d{4}-\d{2}-\d{2}$/.test(next.start) && out.length) {
    const shift = Math.round((toUtc(next.start).getTime() - toUtc(out[0].date).getTime()) / 86_400_000);
    out = out.map((r) => ({ ...r, date: skipFriday(addDays(r.date, shift)) }));
  }
  if (next.time !== prev.time) out = out.map((r) => ({ ...r, time: next.time }));
  const count = Math.max(0, Math.min(SERIES_MAX, Math.floor(next.count) || 0));
  out = out.slice(0, count);
  while (out.length < count) {
    const last = out[out.length - 1];
    out.push({ date: last ? skipFriday(addDays(last.date, 2)) : skipFriday(next.start), time: next.time });
  }
  return out;
}

/** «موعدٌ واحد» · «موعدان» · «٥ مواعيد» · «١٤ موعداً» — للنافذة. */
export function appointmentsPhrase(n: number): string {
  const k = Math.max(0, Math.floor(Number(n) || 0));
  if (k === 1) return "موعدٌ واحد";
  if (k === 2) return "موعدان";
  if (k >= 3 && k <= 10) return `${k} مواعيد`;
  return `${k} موعداً`;
}

/** نصُّ الإشعار الواحد للبكج كلِّه (القرار ٤). */
export function seriesNoticeText(a: { firstName: string; count: number; paid: number; gift: number; first: { weekday: string; dm: string; time12: string }; last: { weekday: string; dm: string }; branchPhrase: string; rescheduled?: boolean }): string {
  const parts: string[] = [];
  if (a.paid > 0) parts.push(`${a.paid} مدفوعة`);
  if (a.gift > 0) parts.push(`${a.gift} مهداة من الدكتور ياسر`);
  const where = a.branchPhrase ? ` في ${a.branchPhrase}` : "";
  //  موعدٌ واحد: «أوّلها وآخرها» لا يُقال (مراجعةُ الفرع).
  if (a.count <= 1) {
    const kind = a.gift > 0 ? "مهداة من الدكتور ياسر" : "مدفوعة";
    const lead = a.rescheduled ? "أُعيد ترتيب مواعيد جلساتك: صار موعدُ جلسة علاج طبيعي" : "تمّ تحديد موعد جلسة علاج طبيعي";
    return `${lead} ${kind} لـ${a.firstName}${where} يوم ${a.first.weekday} ${a.first.dm} الساعة ${a.first.time12}. تجد الموعدَ في صفحة «المواعيد».`;
  }
  const split = parts.length ? ` (${parts.join(" و")})` : "";
  if (a.rescheduled) return `أُعيد ترتيب مواعيد ${sessionsPhrase(a.count)} علاج طبيعي لـ${a.firstName}${split}${where} — أوّلها يوم ${a.first.weekday} ${a.first.dm} الساعة ${a.first.time12}، وآخرها يوم ${a.last.weekday} ${a.last.dm}. المواعيدُ السابقة تغيّرت، وتجد الجديدةَ كلَّها في صفحة «المواعيد».`;
  return `تمّ تحديد مواعيد ${sessionsPhrase(a.count)} علاج طبيعي لـ${a.firstName}${split}${where} — أوّلها يوم ${a.first.weekday} ${a.first.dm} الساعة ${a.first.time12}، وآخرها يوم ${a.last.weekday} ${a.last.dm}. تجد المواعيدَ كلَّها في صفحة «المواعيد».`;
}
