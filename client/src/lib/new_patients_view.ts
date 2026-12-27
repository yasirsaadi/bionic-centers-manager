// ما تتشاركه شاشةُ «المرضى الجدد» وورقتُها (§4.kj): القراءةُ من الرابط ومن نقطةٍ واحدة، وأعمدةُ Excel.
import { getTodayIraq } from "@/lib/utils";
import {
  NEW_PATIENT_DEPARTMENTS, NEW_PATIENTS_API, SHIFT_LABELS, departmentStartText, paidOverText, newPatientsFilterText, newPatientsSearch, parseNewPatientsQuery, timeText,
  type NewPatientRow, type NewPatientsQuery, type NewPatientsReport,
} from "@shared/new_patients";
import { sourceDetailsText, sourceText } from "@shared/patient_source";
import { attendanceDmy } from "@shared/physio_attendance";

/** الرابطُ المعطوب لا يُسقط الصفحة: يُفتح بهذا الشهر. */
export function newPatientsFromLocation(search: string): NewPatientsQuery {
  const today = getTodayIraq();
  const q = parseNewPatientsQuery(Object.fromEntries(new URLSearchParams(search)), today);
  return "error" in q ? (parseNewPatientsQuery({}, today) as NewPatientsQuery) : q;
}

export async function fetchNewPatients(q: NewPatientsQuery): Promise<NewPatientsReport> {
  const res = await fetch(`${NEW_PATIENTS_API}${newPatientsSearch(q)}`, { credentials: "include" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.message || "تعذّر تحميل المرضى الجدد");
  return j;
}

/** تفصيلُ المباشرة سطراً لكلّ قسم — واسمُ القسم معه حين يكون للمريض أكثرُ من قسم. */
export const startLines = (r: NewPatientRow): string[] =>
  r.departments.map((d) => `${r.departments.length > 1 ? `${NEW_PATIENT_DEPARTMENTS[d.department]}: ` : ""}${departmentStartText(d)}`);
export const departmentNames = (r: NewPatientRow) => r.departments.map((d) => NEW_PATIENT_DEPARTMENTS[d.department]).join(" + ") || "بلا قسم";

export async function exportNewPatientsExcel(r: NewPatientsReport) {
  const XLSX = await import("xlsx");
  const c = r.counts, filter = newPatientsFilterText(r.query);
  const head = ["#", "المريض", "الرمز", "الفرع", "تاريخ التسجيل", "ساعة التسجيل", "الوقت", "القسم", "المصدر", "باشر", "تفصيل المباشرة", ...(r.seesMoney ? ["جلسات مدفوعة", "دفع (د.ع)"] : [])];
  const body = r.rows.map((x, i) => [i + 1, x.name, x.patientCode, x.branchName ?? "", attendanceDmy(x.registeredDay), timeText(x.registeredTime), SHIFT_LABELS[x.shift],
    departmentNames(x), sourceText(x), x.started ? "نعم" : "لا", startLines(x).join(" | "), ...(r.seesMoney ? [x.paidSessions ?? 0, x.paid ?? 0] : [])]);
  const sheet = XLSX.utils.aoa_to_sheet([
    [r.title],
    [`المرضى الجدد ${c.total} · باشروا ${c.started} · لم يباشروا ${c.notStarted}`],
    [`صباحي ${c.byShift.morning.total} باشر منهم ${c.byShift.morning.started} · مسائي ${c.byShift.evening.total} باشر منهم ${c.byShift.evening.started}`],
    [filter ? `المعروض: ${filter} (${r.rows.length})` : ""],
    [r.rule], [],
    ["المصدر", "المرضى الجدد", "باشروا", ...(r.seesMoney ? [paidOverText(r.query.paidOver)] : []), "التفصيل"],
    ...r.bySource.map((s) => [s.source, s.total, s.started, ...(r.seesMoney ? [s.paidMore ?? 0] : []), sourceDetailsText(s)]),
    ["المجموع", c.total, c.started, ...(r.seesMoney ? [c.paidMore ?? 0] : [])], [],
    head, ...body,
    ...(r.seesMoney ? [[], ["المجموع", ...Array(head.length - 2).fill(""), r.paidSum ?? 0]] : []),
  ]);
  sheet["!cols"] = head.map((h) => ({ wch: h === "المريض" ? 28 : h === "تفصيل المباشرة" ? 44 : h === "الفرع" || h === "القسم" || h === "المصدر" ? 24 : 14 }));
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.utils.book_append_sheet(wb, sheet, "المرضى الجدد");
  XLSX.writeFile(wb, `new-patients-${r.query.from}_${r.query.to}.xlsx`);
}
