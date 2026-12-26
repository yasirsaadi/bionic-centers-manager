// ما تتشاركه شاشةُ «جلسات مرضى العلاج الطبيعي» وورقتُها (§4.kh): القراءةُ من الرابط ومن نقطةٍ واحدة، وأعمدةُ Excel.
import {
  ATTENDANCE_API, ATTENDANCE_STATUS_LABELS, attendanceSearch, parseAttendanceQuery, DEFAULT_ATTENDANCE_QUERY,
  type AttendanceQuery, type AttendanceReport,
} from "@shared/physio_attendance";

/** الرابطُ المعطوب لا يُسقط الصفحة: يُفتح بالافتراض. */
export function queryFromLocation(search: string): AttendanceQuery {
  const q = parseAttendanceQuery(Object.fromEntries(new URLSearchParams(search)));
  return "error" in q ? { ...DEFAULT_ATTENDANCE_QUERY } : q;
}

export async function fetchAttendance(q: AttendanceQuery): Promise<AttendanceReport> {
  const res = await fetch(`${ATTENDANCE_API}${attendanceSearch(q)}`, { credentials: "include" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.message || "تعذّر تحميل التقرير");
  return j;
}

export async function exportAttendanceExcel(r: AttendanceReport) {
  const XLSX = await import("xlsx");
  const period = r.query.basis === "attended" && Boolean(r.query.from || r.query.to);
  const head = ["#", "المريض", "الرمز", "الفرع", "تاريخ المباشرة", ...(period ? ["جلساته في الفترة", "كل جلساته"] : ["عدد الجلسات"]), "آخر جلسة", "مضى (يوم)", "اشترى", "بقي له", "الحالة"];
  const body = r.rows.map((x, i) => [i + 1, x.name, x.patientCode, x.branchName ?? "", x.firstDay, ...(period ? [x.sessions, x.totalSessions] : [x.sessions]),
    x.lastDay, x.daysSinceLast, x.purchased ?? "", x.remaining, ATTENDANCE_STATUS_LABELS[x.status]]);
  const list = XLSX.utils.aoa_to_sheet([[r.title], [`المرضى ${r.counts.total} · مستمرّون ${r.counts.continuing} · منقطعون ${r.counts.stopped} · أنهوا العلاج ${r.counts.finished}`], [r.rule], [], head, ...body]);
  list["!cols"] = head.map((h) => ({ wch: h === "المريض" ? 28 : h === "الفرع" ? 24 : 13 }));
  const ret = XLSX.utils.aoa_to_sheet([["بعد كم جلسة", "بلغوا هذا العدد", "توقّفوا عنده: منقطع", "عنده: مستمرّ", "عنده: أنهى العلاج", "أكملوا بعده"],
    ...r.retention.map((x) => [x.n, x.reached, x.stopped, x.continuing, x.finished, x.beyond])]);
  ret["!cols"] = Array.from({ length: 6 }, () => ({ wch: 20 }));
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.utils.book_append_sheet(wb, list, "المرضى");
  XLSX.utils.book_append_sheet(wb, ret, "بعد كم جلسة");
  XLSX.writeFile(wb, `physio-sessions-${r.asOf}.xlsx`);
}
