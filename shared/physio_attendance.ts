// «جلسات العلاج الطبيعي للمرضى» (§4.kh — طلبُ المالك ٢٠٢٦-١٢-٢٦): المرضى بأيّ عدد جلساتٍ وفي أيّ فرعٍ وأيّ فترة — متى باشر كلٌّ منهم
// وكم جلسةً أخذ، وكم انقطعوا بعد كلّ عددٍ وكم استمرّوا.
//
// قاعدةٌ واحدة للخادم والمساعد والشاشة والورقة وExcel. **الجلسةُ ما حُضر فعلاً** لا ما اشتُري ولا ما أُهدي، و**المنقطعُ** بتعريف
// `physio-dropouts` القائم نفسِه (§4.fs): آخرُ جلسةٍ قبل ٣٠ يوماً فأكثر وخطّتُه لم تُغلق بقرار الأخصائيّ. والمدّةُ تُغيَّر من الشاشة.
import { countPhrase } from "./staff_greeting";
import { normalizeSearchText } from "./patient_search";

export const ATTENDANCE_API = "/api/reports/physio-attendance";
export const ATTENDANCE_PATH = "/reports/physio-attendance";
export const ATTENDANCE_PRINT_PATH = "/reports/physio-attendance/print";
export const ATTENDANCE_TITLE = "جلسات مرضى العلاج الطبيعي";
export const ATTENDANCE_DEFAULT_INACTIVE_DAYS = 30;
export const ATTENDANCE_MAX_SESSIONS = 1000;

export type AttendanceStatus = "continuing" | "stopped" | "finished";
export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  continuing: "مستمرّ",
  stopped: "منقطع",
  finished: "أنهى العلاج",
};

/** `start`: مَن باشر (أوّلُ جلسةٍ له) في الفترة، وعددُ جلساته كلُّها. `attended`: مَن حضر جلسةً في الفترة، والعددُ ما حضره فيها. */
export type AttendanceBasis = "start" | "attended";
export const ATTENDANCE_SORTS = ["start", "sessions", "last", "name", "branch", "status"] as const;
export type AttendanceSort = (typeof ATTENDANCE_SORTS)[number];
export const ATTENDANCE_SORT_LABELS: Record<AttendanceSort, string> = {
  start: "تاريخ المباشرة", sessions: "عدد الجلسات", last: "آخر جلسة", name: "الاسم", branch: "الفرع", status: "الحالة",
};

export interface AttendanceQuery {
  /** فارغةٌ = كلُّ الفروع المسموحة. */
  branchIds: number[];
  from: string | null;
  to: string | null;
  basis: AttendanceBasis;
  minSessions: number | null;
  maxSessions: number | null;
  status: AttendanceStatus | "all";
  inactiveDays: number;
  sort: AttendanceSort;
  dir: "asc" | "desc";
}

export const DEFAULT_ATTENDANCE_QUERY: AttendanceQuery = {
  branchIds: [], from: null, to: null, basis: "start", minSessions: null, maxSessions: null, status: "all",
  inactiveDays: ATTENDANCE_DEFAULT_INACTIVE_DAYS, sort: "start", dir: "desc",
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (s: string) => {
  if (!YMD.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const blank = (v: unknown) => v === undefined || v === null || v === "";

/** قراءةُ الاستعلام من الرابط أو من المساعد — خالصة. خطأٌ ⟵ نصٌّ عربيّ يُردّ. */
export function parseAttendanceQuery(q: Record<string, unknown>): AttendanceQuery | { error: string } {
  const out: AttendanceQuery = { ...DEFAULT_ATTENDANCE_QUERY, branchIds: [] };
  if (!blank(q.branchId)) {
    const ids = String(q.branchId).split(",").map((x) => Number(x));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) return { error: "معرف الفرع غير صالح" };
    out.branchIds = Array.from(new Set(ids)).sort((a, b) => a - b);
  }
  for (const k of ["from", "to"] as const) {
    if (blank(q[k])) continue;
    if (!realDay(String(q[k]))) return { error: "التاريخ غير صحيح — يُكتب بصيغة YYYY-MM-DD" };
    out[k] = String(q[k]);
  }
  if (out.from && out.to && out.from > out.to) return { error: "تاريخُ البداية بعد تاريخ النهاية" };
  for (const k of ["minSessions", "maxSessions"] as const) {
    if (blank(q[k])) continue;
    const n = Number(q[k]);
    if (!Number.isInteger(n) || n < 1 || n > ATTENDANCE_MAX_SESSIONS) return { error: `عدد الجلسات بين 1 و${ATTENDANCE_MAX_SESSIONS}` };
    out[k] = n;
  }
  if (out.minSessions && out.maxSessions && out.minSessions > out.maxSessions) return { error: "أقلُّ عدد جلساتٍ أكبرُ من أكثره" };
  if (!blank(q.inactiveDays)) {
    const n = Number(q.inactiveDays);
    if (!Number.isInteger(n) || n < 7 || n > 730) return { error: "أيام الانقطاع بين 7 و730" };
    out.inactiveDays = n;
  }
  const pick = <T extends string>(k: string, allowed: readonly T[], def: T): T | null =>
    blank(q[k]) ? def : (allowed as readonly string[]).includes(String(q[k])) ? (String(q[k]) as T) : null;
  const basis = pick("basis", ["start", "attended"] as const, "start");
  const status = pick("status", ["all", "continuing", "stopped", "finished"] as const, "all");
  const sort = pick("sort", ATTENDANCE_SORTS, "start");
  const dir = pick("dir", ["asc", "desc"] as const, "desc");
  if (!basis || !status || !sort || !dir) return { error: "خيارٌ غير معروف في التقرير" };
  return { ...out, basis, status, sort, dir };
}

/** الرابطُ من الاختيار — ما خالف الافتراضَ وحده، فالشاشةُ والورقةُ والمساعدُ يفتحون الشيءَ نفسَه. */
export function attendanceSearch(q: AttendanceQuery): string {
  const p = new URLSearchParams();
  if (q.branchIds.length) p.set("branchId", q.branchIds.join(","));
  const d = DEFAULT_ATTENDANCE_QUERY;
  for (const k of ["from", "to", "basis", "minSessions", "maxSessions", "status", "inactiveDays", "sort", "dir"] as const) {
    if (q[k] !== null && q[k] !== d[k]) p.set(k, String(q[k]));
  }
  const s = p.toString().replace(/%2C/g, ",");
  return s ? `?${s}` : "";
}

export interface AttendanceRow {
  patientId: number;
  patientCode: string;
  name: string;
  branchId: number | null;
  branchName: string | null;
  /** العددُ الذي يُرشَّح ويُعرض: كلُّ جلساته، أو ما حضره في الفترة مع `attended`. */
  sessions: number;
  totalSessions: number;
  firstDay: string;
  lastDay: string;
  daysSinceLast: number;
  /** `null` = لا يُعرف من الملفّ كم اشترى. */
  purchased: number | null;
  remaining: number;
  status: AttendanceStatus;
}
export type StatusCounts = { total: number } & Record<AttendanceStatus, number>;
/** صفُّ «بعد كم جلسة»: من بلغ العددَ، ومَن توقّف عنده بالضبط وحالُه، ومَن أكمل بعده. */
export interface RetentionRow { n: number; reached: number; exact: number; stopped: number; continuing: number; finished: number; beyond: number }

export interface AttendanceReport {
  asOf: string;
  query: AttendanceQuery;
  scopeText: string;
  title: string;
  rule: string;
  /** المعروضُ بعد كلّ المرشّحات. */
  counts: StatusCounts;
  /** كلُّ مرضى الفترة والفرع قبل ترشيح العدد والحالة — منه جدولُ «بعد كم جلسة». */
  cohort: StatusCounts;
  sessionsSum: number;
  /** من المنقطعين المعروضين: أكملوا كلَّ ما اشتروه · بقيت لهم جلساتٌ مشتراة لم يحضروها. */
  stoppedCompletedPurchased: number;
  stoppedWithRemaining: number;
  byBranch: ({ branchId: number | null; branchName: string } & StatusCounts)[];
  retention: RetentionRow[];
  rows: AttendanceRow[];
}

export function countStatuses(rows: Pick<AttendanceRow, "status">[]): StatusCounts {
  const c: StatusCounts = { total: rows.length, continuing: 0, stopped: 0, finished: 0 };
  for (const r of rows) c[r.status] += 1;
  return c;
}

/** «بعد كم جلسة» على كلّ جلسات المريض منذ باشر — صفٌّ لكلّ عددٍ توقّف عنده أحد. */
export function retentionOf(rows: Pick<AttendanceRow, "status" | "totalSessions">[]): RetentionRow[] {
  const ns = Array.from(new Set(rows.map((r) => r.totalSessions))).sort((a, b) => a - b);
  return ns.map((n) => {
    const at = countStatuses(rows.filter((r) => r.totalSessions === n));
    const reached = rows.filter((r) => r.totalSessions >= n).length;
    return { n, reached, exact: at.total, stopped: at.stopped, continuing: at.continuing, finished: at.finished, beyond: reached - at.total };
  });
}

/** صفُّ عددٍ بعينه ولو لم يتوقّف عنده أحد — من الصفوف نفسِها. */
export function retentionAt(retention: RetentionRow[], n: number): RetentionRow {
  const reached = retention.filter((x) => x.n >= n).reduce((sum, x) => sum + x.exact, 0);
  return retention.find((x) => x.n === n) ?? { n, reached, exact: 0, stopped: 0, continuing: 0, finished: 0, beyond: reached };
}

const STATUS_RANK: Record<AttendanceStatus, number> = { continuing: 0, stopped: 1, finished: 2 };
export function sortAttendance(rows: AttendanceRow[], sort: AttendanceSort, dir: "asc" | "desc", branchRank: (r: AttendanceRow) => number): AttendanceRow[] {
  const text = (a: string, b: string) => a.localeCompare(b, "ar");
  const by: Record<AttendanceSort, (a: AttendanceRow, b: AttendanceRow) => number> = {
    start: (a, b) => text(a.firstDay, b.firstDay),
    sessions: (a, b) => a.sessions - b.sessions,
    last: (a, b) => text(a.lastDay, b.lastDay),
    name: (a, b) => text(a.name, b.name),
    branch: (a, b) => branchRank(a) - branchRank(b) || (a.branchId ?? 0) - (b.branchId ?? 0),
    status: (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status],
  };
  const s = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => s * by[sort](a, b) || b.sessions - a.sessions || text(a.name, b.name) || a.patientId - b.patientId);
}

export const attendanceDmy = (d: string) => d.split("-").reverse().join("/");
export const sessionsPhrase = (n: number) => countPhrase(n, { one: "جلسة واحدة", two: "جلستان", few: "جلسات", many: "جلسة", other: "جلسة" });
export const patientsPhrase = (n: number) => n === 0 ? "لا أحد" : countPhrase(n, { one: "مريض واحد", two: "مريضان", few: "مرضى", many: "مريضاً", other: "مريض" });

export function sessionsRangeText(q: Pick<AttendanceQuery, "minSessions" | "maxSessions">): string {
  const { minSessions: a, maxSessions: b } = q;
  if (a && b) return a === b ? `${sessionsPhrase(a)} بالضبط` : `من ${a} إلى ${b} جلسات`;
  if (a) return a === 1 ? "أيّ عدد جلسات" : `${sessionsPhrase(a)} فأكثر`;
  return b ? `${sessionsPhrase(b)} فأقلّ` : "أيّ عدد جلسات";
}
export function periodText(q: Pick<AttendanceQuery, "from" | "to" | "basis">): string {
  const verb = q.basis === "attended" ? "حضروا" : "باشروا";
  if (q.from && q.to) return q.from === q.to ? `${verb} يوم ${attendanceDmy(q.from)}` : `${verb} من ${attendanceDmy(q.from)} إلى ${attendanceDmy(q.to)}`;
  if (q.from) return `${verb} من ${attendanceDmy(q.from)} حتى اليوم`;
  if (q.to) return `${verb} حتى ${attendanceDmy(q.to)}`;
  return "كل الفترات";
}
export function attendanceHeadline(q: AttendanceQuery, scopeText: string): string {
  const st = q.status === "all" ? "" : ` · ${{ continuing: "المستمرّون", stopped: "المنقطعون", finished: "من أنهوا العلاج" }[q.status]}`;
  return `${scopeText} · ${periodText(q)} · ${sessionsRangeText(q)}${st}`;
}
/** التعريفُ — يُعرض بجانب النتيجة دائماً ويقوله المساعد. */
export function attendanceRule(q: Pick<AttendanceQuery, "inactiveDays" | "basis" | "from" | "to">): string {
  const counted = q.basis === "attended" && (q.from || q.to) ? "والعددُ المعروض ما حضره في الفترة" : "والعددُ كلُّ جلساته منذ باشر";
  return `الجلسةُ ما حضره المريض فعلاً لا ما اشتراه، ${counted}. المنقطع: مضى على آخر جلسةٍ له ${q.inactiveDays} يوماً فأكثر ولم يُنهِ الأخصائيُّ خطّتَه. `
    + `المستمرّ: حضر خلال آخر ${q.inactiveDays} يوماً. أنهى العلاج: أغلق الأخصائيُّ خطّتَه (تخرّج أو إيقاف).`;
}

/** **«بغداد» تعني فرعَيها معاً**: العلاجُ الطبيعي كان في «بغداد» ثمّ انتقل إلى مركزها (§4.gq) والجلساتُ القديمة باقيةٌ في الأوّل. */
export function matchBranchesByName<T extends { id: number; name: string }>(branches: T[], name: string): T[] {
  const norm = (s: string) => normalizeSearchText(s);
  let needle = norm(name);
  if (!needle) return [];
  const hit = (n: string) => branches.filter((b) => norm(b.name).includes(n));
  const direct = hit(needle);
  const short = needle.replace(/^(مركز|فرع)\s+/, "");
  //  «مركز بغداد» و«فرع بغداد» كلامٌ عن المدينة؛ و«مركز بغداد للعلاج الطبيعي» اسمُ المركز بعينه.
  if (short !== needle && short) { const all = hit(short); if (all.length) return all; }
  return direct;
}

/** بطاقةُ التقرير تحت جواب المساعد — ما يُفتح ويُحفظ ويُطبع. لا تُرسَل إلى النموذج. */
export interface AiReportCard {
  title: string;
  subtitle: string;
  lines: { label: string; value: string }[];
  path: string;
  printPath: string;
}
