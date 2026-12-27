// «المرضى الجدد» (§4.kj — طلبُ المالك ٢٠٢٦-١٢-٢٧ «أضف الجدول»): سطرٌ لكلّ مريضٍ سُجّل في الفترة — هل باشر، وكم دفع، وساعةُ تسجيله — ليُطابَق
// بكشف الموظّفات بالأسماء. قاعدةٌ واحدة للخادم والمساعد والشاشة والورقة وExcel. المجموعةُ مجموعةُ «كم مريض جديد» عند المساعد بحرفها (§4.ki).
//
// **«باشر» لا يعتمد على الدفع**، ويُقال لكلّ قسمٍ وحده: العلاجُ الطبيعيّ بأوّل جلسةٍ حُضرت (تعريفُ §4.kh)، والأطرافُ والمساند ببيعٍ أو أمر عملٍ قائم.
import { sourceBreakdown, type PatientSource, type SourceCounts } from "./patient_source";
import { attendanceDmy, sessionsPhrase } from "./physio_attendance";

export const NEW_PATIENTS_API = "/api/reports/new-patients";
export const NEW_PATIENTS_PATH = "/reports/new-patients";
export const NEW_PATIENTS_PRINT_PATH = "/reports/new-patients/print";
export const NEW_PATIENTS_TITLE = "المرضى الجدد";
/** ثلاثُ سنوات — حدُّ أداة المساعد نفسُه. */
export const NEW_PATIENTS_MAX_DAYS = 1100;

export const NEW_PATIENT_DEPARTMENTS = { physiotherapy: "علاج طبيعي", prosthetic: "أطراف صناعية", medical_support: "مساند طبية" } as const;
export type NewPatientDepartment = keyof typeof NEW_PATIENT_DEPARTMENTS;
const DEPARTMENTS = Object.keys(NEW_PATIENT_DEPARTMENTS) as NewPatientDepartment[];

/** لا ورديةَ على ملفّ المريض، فالتقسيمُ من ساعة التسجيل — وحدُّه حدُّ وردية الزيارة التلقائيّ (الرابعة عصراً). */
export const EVENING_FROM_HOUR = 16;
export type RegistrationShift = "morning" | "evening";
export const SHIFT_LABELS: Record<RegistrationShift, string> = { morning: "صباحي", evening: "مسائي" };
export const shiftOfTime = (hhmm: string): RegistrationShift => (Number(hhmm.slice(0, 2)) >= EVENING_FROM_HOUR ? "evening" : "morning");
export const timeText = (hhmm: string) => {
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 || 12}:${hhmm.slice(3, 5)} ${h < 12 ? "ص" : "م"}`;
};

/** «دفع لأكثر من 3 جلسات» — مثالُ سليم؛ ويُغيَّر من الجدول. و**أكثرُ من 3 أربعٌ فما فوق**. */
export const PAID_OVER_DEFAULT = 3;
export const PAID_OVER_MAX = 200;
export const paidOverText = (n: number) => (n === 0 ? "دفعوا لجلسة فأكثر" : `دفعوا لأكثر من ${n === 1 ? "جلسة" : n === 2 ? "جلستين" : n <= 10 ? `${n} جلسات` : `${n} جلسة`}`);

export const NEW_PATIENT_SORTS = ["registered", "name", "branch", "started", "paid"] as const;
export type NewPatientSort = (typeof NEW_PATIENT_SORTS)[number];
export const NEW_PATIENT_SORT_LABELS: Record<NewPatientSort, string> = {
  registered: "وقت التسجيل", name: "الاسم", branch: "الفرع", started: "المباشرة", paid: "المدفوع",
};

export interface NewPatientsQuery {
  /** فارغةٌ = كلُّ الفروع المسموحة. */
  branchIds: number[];
  from: string;
  to: string;
  department: NewPatientDepartment | "all";
  started: "all" | "yes" | "no";
  shift: "all" | RegistrationShift;
  sort: NewPatientSort;
  dir: "asc" | "desc";
  paidOver: number;
}
const DEFAULTS = { department: "all", started: "all", shift: "all", sort: "registered", dir: "asc" } as const;

const realDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const blank = (v: unknown) => v === undefined || v === null || v === "";

/** بلا فترة: من أوّل شهر `today` إليه. */
export function parseNewPatientsQuery(q: Record<string, unknown>, today: string): NewPatientsQuery | { error: string } {
  const from = blank(q.from) ? `${(blank(q.to) ? today : String(q.to)).slice(0, 8)}01` : String(q.from);
  const to = blank(q.to) ? (from > today ? from : today) : String(q.to);
  if (!realDay(from) || !realDay(to)) return { error: "التاريخ غير صحيح — يُكتب بصيغة YYYY-MM-DD" };
  if (from > to) return { error: "تاريخُ البداية بعد تاريخ النهاية" };
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= NEW_PATIENTS_MAX_DAYS) return { error: "الفترةُ أطولُ من ثلاث سنوات — اختر فترةً أقصر" };
  let branchIds: number[] = [];
  if (!blank(q.branchId)) {
    branchIds = Array.from(new Set(String(q.branchId).split(",").map(Number))).sort((a, b) => a - b);
    if (branchIds.some((n) => !Number.isInteger(n) || n <= 0)) return { error: "معرف الفرع غير صالح" };
  }
  const pick = <T extends string>(k: keyof typeof DEFAULTS, allowed: readonly T[]): T | null =>
    blank(q[k]) ? (DEFAULTS[k] as T) : (allowed as readonly string[]).includes(String(q[k])) ? (String(q[k]) as T) : null;
  const department = pick("department", ["all", ...DEPARTMENTS]);
  const started = pick("started", ["all", "yes", "no"]);
  const shift = pick("shift", ["all", "morning", "evening"]);
  const sort = pick("sort", NEW_PATIENT_SORTS);
  const dir = pick("dir", ["asc", "desc"]);
  if (!department || !started || !shift || !sort || !dir) return { error: "خيارٌ غير معروف في التقرير" };
  const paidOver = blank(q.paidOver) ? PAID_OVER_DEFAULT : Number(q.paidOver);
  if (!Number.isInteger(paidOver) || paidOver < 0 || paidOver > PAID_OVER_MAX) return { error: "عددُ الجلسات غير صحيح" };
  return { branchIds, from, to, department, started, shift, sort, dir, paidOver };
}

/** الفترةُ مكتوبةٌ دائماً فلا يتبدّل الرابطُ المحفوظ مع الشهر، وغيرُها ما خالف الافتراضَ وحده. */
export function newPatientsSearch(q: NewPatientsQuery): string {
  const p = new URLSearchParams();
  if (q.branchIds.length) p.set("branchId", q.branchIds.join(","));
  p.set("from", q.from);
  p.set("to", q.to);
  for (const k of ["department", "started", "shift", "sort", "dir"] as const) if (q[k] !== DEFAULTS[k]) p.set(k, q[k]);
  if (q.paidOver !== PAID_OVER_DEFAULT) p.set("paidOver", String(q.paidOver));
  return `?${p.toString().replace(/%2C/g, ",")}`;
}

/** حالُ القسم الواحد في ملفّ المريض. */
export interface DepartmentStart {
  department: NewPatientDepartment;
  started: boolean;
  /** يومُ أوّل جلسةٍ أو أوّل بيعٍ أو أمر عمل (بغداد) — `null` لم يباشر أو لا يومَ مسجَّلاً له. */
  day: string | null;
  /** العلاجُ الطبيعيّ وحده: ما حضره حتى الآن، وما سُجّل له من جلسات (`null` لا يُعرف). */
  sessions: number;
  purchased: number | null;
  /** أمرُ صيانةٍ وحده بلا شراء جهازٍ أو جزء. */
  maintenanceOnly: boolean;
}
export interface NewPatientRow extends PatientSource {
  patientId: number;
  patientCode: string;
  name: string;
  branchId: number | null;
  branchName: string | null;
  registeredDay: string;
  registeredTime: string;
  shift: RegistrationShift;
  /** أقسامُ الملفّ (أو القسمُ المختار وحده) — فارغةٌ لملفٍّ بلا قسم. */
  departments: DepartmentStart[];
  started: boolean;
  startedDay: string | null;
  /** صافي ما دفعه في كلّ الأقسام حتى الآن — `null` لمن لا يملك «عرض المدفوعات». */
  paid: number | null;
  /** جلساتُ العلاج الطبيعي التي غطّاها ما دفعه (بلا المهداة) — `null` بلا «عرض المدفوعات». */
  paidSessions: number | null;
}
export interface StartCount { total: number; started: number }

export interface NewPatientsReport {
  asOf: string;
  query: NewPatientsQuery;
  scopeText: string;
  title: string;
  rule: string;
  seesMoney: boolean;
  /** كلُّ مرضى الفترة والفرع والقسم — قبل ترشيح «باشر» والوقت. */
  counts: StartCount & {
    notStarted: number;
    boughtNotAttended: number;
    /** باشروا وصافي ما دفعوه صفر — `null` بلا «عرض المدفوعات». */
    startedUnpaid: number | null;
    /** دفعوا لأكثر من `query.paidOver` جلسة. */
    paidMore: number | null;
    byShift: Record<RegistrationShift, StartCount>;
    byDepartment: ({ department: NewPatientDepartment } & StartCount)[];
  };
  /** أعدادُ `counts` نفسُها بمصدر المريض — ومجموعُ كلّ عمودٍ هو العددُ أعلاه. */
  bySource: SourceCounts[];
  byBranch: ({ branchId: number | null; branchName: string } & StartCount)[];
  /** مجموعُ «دفع» في الصفوف المعروضة. */
  paidSum: number | null;
  rows: NewPatientRow[];
}

export const boughtNotAttended = (d: DepartmentStart) => d.department === "physiotherapy" && !d.started && (d.purchased ?? 0) > 0;

/** ما يُكتب تحت «باشر» لكلّ قسم — واحدٌ في الشاشة والورقة وExcel. */
export function departmentStartText(d: DepartmentStart): string {
  const on = d.day ? ` ${attendanceDmy(d.day)}` : "";
  if (d.department === "physiotherapy") {
    if (d.started) return `أوّل جلسة${on} · حضر ${sessionsPhrase(d.sessions).replace("جلستان", "جلستين")}`;
    return boughtNotAttended(d) ? `سُجّلت له ${sessionsPhrase(d.purchased!)} ولم يحضر` : "لم يحضر أيّ جلسة";
  }
  if (!d.started) return "لم يشترِ";
  return `${d.maintenanceOnly ? "صيانة" : "اشترى"}${on}`;
}

export function countStarts(rows: Pick<NewPatientRow, "started">[]): StartCount {
  return { total: rows.length, started: rows.filter((r) => r.started).length };
}

/** الأعدادُ من الصفوف نفسِها — فلا يختلف المجموعُ عن الأسماء. */
export const newPatientSources = (rows: NewPatientRow[], paidOver: number) => sourceBreakdown(rows, paidOver);
export function newPatientCounts(rows: NewPatientRow[], paidOver: number): NewPatientsReport["counts"] {
  const c = countStarts(rows);
  return {
    ...c,
    notStarted: c.total - c.started,
    boughtNotAttended: rows.filter((r) => !r.started && r.departments.some(boughtNotAttended)).length,
    startedUnpaid: rows.some((r) => r.paid === null) ? null : rows.filter((r) => r.started && r.paid! <= 0).length,
    paidMore: rows.some((r) => r.paidSessions === null) ? null : rows.filter((r) => r.paidSessions! > paidOver).length,
    byShift: { morning: countStarts(rows.filter((r) => r.shift === "morning")), evening: countStarts(rows.filter((r) => r.shift === "evening")) },
    byDepartment: DEPARTMENTS.map((department) => {
      const of = rows.flatMap((r) => r.departments.filter((d) => d.department === department));
      return { department, ...countStarts(of) };
    }).filter((d) => d.total > 0),
  };
}

export function sortNewPatients(rows: NewPatientRow[], sort: NewPatientSort, dir: "asc" | "desc", branchRank: (r: NewPatientRow) => number): NewPatientRow[] {
  const text = (a: string, b: string) => a.localeCompare(b, "ar");
  const at = (r: NewPatientRow) => `${r.registeredDay} ${r.registeredTime}`;
  const by: Record<NewPatientSort, (a: NewPatientRow, b: NewPatientRow) => number> = {
    registered: (a, b) => text(at(a), at(b)),
    name: (a, b) => text(a.name, b.name),
    branch: (a, b) => branchRank(a) - branchRank(b) || (a.branchId ?? 0) - (b.branchId ?? 0),
    started: (a, b) => Number(a.started) - Number(b.started),
    paid: (a, b) => (a.paid ?? 0) - (b.paid ?? 0),
  };
  const s = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => s * by[sort](a, b) || text(at(a), at(b)) || a.patientId - b.patientId);
}

export function newPatientsHeadline(q: NewPatientsQuery, scopeText: string): string {
  const period = q.from === q.to ? `سُجّلوا يوم ${attendanceDmy(q.from)}` : `سُجّلوا من ${attendanceDmy(q.from)} إلى ${attendanceDmy(q.to)}`;
  return [scopeText, period, ...(q.department === "all" ? [] : [NEW_PATIENT_DEPARTMENTS[q.department]])].join(" · ");
}
/** ما رُشّح من القائمة — فارغٌ حين تُعرض كلُّها. */
export function newPatientsFilterText(q: Pick<NewPatientsQuery, "started" | "shift">): string {
  return [q.started === "yes" ? "من باشروا وحدهم" : q.started === "no" ? "من لم يباشروا وحدهم" : "", q.shift === "all" ? "" : `المسجَّلون ${q.shift === "morning" ? "قبل" : "من"} الرابعة عصراً`]
    .filter(Boolean).join(" · ");
}

export const NEW_PATIENTS_RULE = "المريض الجديد: سُجّل ملفّه في الفترة بفرع التسجيل وليس في المحذوفات. "
  + "باشر: في العلاج الطبيعي حضر جلسةً واحدة فأكثر، وفي الأطراف والمساند سُجّل له شراءٌ أو أمرُ عمل — ولو لم يدفع شيئاً. "
  + "المباشرة والمدفوع حتى اليوم لا حتى نهاية الفترة. صباحي ومسائي من ساعة تسجيل الملفّ (المسائي من الرابعة عصراً)، لا من الوردية. "
  + "المصدر: «الجهة المحوِّل منها» في استمارة التسجيل، والأطباء مجموعون في سطرٍ واحد. "
  + "الجلسات المدفوعة: جلسات علاج طبيعي غطّاها ما دفعه المريض، بلا المهداة.";
