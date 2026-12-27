// **ورقةُ «جلسات مرضى العلاج الطبيعي»** (§4.kh) — تقرأ نقطةَ الشاشة باستعلام الرابط نفسِه، فالورقةُ ما على الشاشة بترتيبه.
// الملخّصُ وجدولُ «بعد كم جلسة» ثمّ المرضى، مقسَّمةً على صفحات A4 بالقياس (كورقة المديونيات §4.kf). وزرُّ الطباعة يحفظ PDF كذلك.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { usePrintAction } from "@/hooks/use-print-action";
import { useReportPages } from "@/hooks/use-report-pages";
import { fetchAttendance, queryFromLocation } from "@/lib/physio_attendance_view";
import { REPORT_PRINT_CSS } from "@/lib/report_print_css";
import { intakeHeader } from "@shared/intake_sheet";
import {
  ATTENDANCE_API, ATTENDANCE_PATH, ATTENDANCE_STATUS_LABELS, ATTENDANCE_TITLE, attendanceDmy, attendanceSearch,
  type AttendanceReport, type AttendanceRow, type RetentionRow,
} from "@shared/physio_attendance";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

//  جدولُ «بعد كم جلسة» يبقى في الصفحة الأولى: عمودان بجانب بعضهما، وما فوق الأربعين صفّاً يُجمع في صفٍّ أخير.
const RETENTION_MAX = 40;
const Day = ({ d }: { d: string }) => <bdi dir="ltr">{attendanceDmy(d)}</bdi>;

function foldRetention(rows: RetentionRow[]): (RetentionRow & { more?: boolean })[] {
  if (rows.length <= RETENTION_MAX) return rows;
  const head = rows.slice(0, RETENTION_MAX - 1), tail = rows.slice(RETENTION_MAX - 1);
  const sum = (f: (r: RetentionRow) => number) => tail.reduce((n, r) => n + f(r), 0);
  return [...head, { n: tail[0].n, reached: tail[0].reached, exact: sum((r) => r.exact), stopped: sum((r) => r.stopped), continuing: sum((r) => r.continuing), finished: sum((r) => r.finished), beyond: 0, more: true }];
}

export default function PhysioAttendancePrint() {
  const query = queryFromLocation(window.location.search);
  const search = attendanceSearch(query);
  const q = useQuery<AttendanceReport>({ queryKey: [ATTENDANCE_API, "print", search], queryFn: () => fetchAttendance(query) });
  const data = q.data;
  const rows = useMemo(() => data?.rows ?? [], [data]);

  const { counts, measureRef, zoom } = useReportPages(rows, Boolean(data));
  const printer = usePrintAction({
    ready: Boolean(data && counts),
    collect: () => Array.from(document.querySelectorAll<HTMLElement>(".pa-pages .pa-page")),
    fileName: `physio-sessions-${data?.asOf ?? ""}.pdf`,
    fitOnePage: true,
  });
  const goBack = () => {
    if (window.opener && !window.opener.closed) { window.close(); return; }
    if (window.history.length > 1) window.history.back(); else navigate(`${ATTENDANCE_PATH}${search}`);
  };

  const names = data ? Array.from(new Set(data.byBranch.map((b) => b.branchName))) : [];
  const h = intakeHeader(names.length === 1 ? names[0] : null);
  const attended = query.basis === "attended" && Boolean(query.from || query.to);
  const ret = foldRetention(data?.retention ?? []);
  const half = Math.ceil(ret.length / 2);

  const retTable = (list: typeof ret) => (
    <table className="pa-ret"><thead><tr><th>جلسات</th><th>بلغوه</th><th>انقطعوا عنده</th><th>مستمرّون عنده</th><th>أنهوا عنده</th><th>أكملوا بعده</th></tr></thead>
      <tbody>{list.map((r) => <tr key={r.n}><td><b>{r.more ? `${r.n} فأكثر` : r.n}</b></td><td>{r.reached}</td><td className="st">{r.stopped}</td><td>{r.continuing}</td><td>{r.finished}</td><td>{r.beyond}</td></tr>)}</tbody></table>
  );
  const page = (chunk: AttendanceRow[], from: number, pi: number, total: number, key: string, cls = "") => (
    <section className={`pa-page ${cls}`} key={key} data-testid={cls ? undefined : "attendance-page"}>
      <div className="pa-head">
        <div className="pa-center"><div className="n">{h.centerName}</div>{h.city && <div className="c">{h.city}</div>}</div>
        <img src={h.brand === "warith" ? warithLogo : bionicLogo} alt="" className="pa-logo" />
      </div>
      {pi === 0 && data && (
        <>
          <h1 className="pa-title">{ATTENDANCE_TITLE}</h1>
          <p className="pa-sub"><b>{data.title}</b> — كما هي يوم <Day d={data.asOf} /></p>
          <div className="pa-sum">
            <div>المرضى <b>{data.counts.total}</b></div><div className="go">مستمرّون <b>{data.counts.continuing}</b></div>
            <div className="st">منقطعون <b>{data.counts.stopped}</b></div><div className="fi">أنهوا العلاج <b>{data.counts.finished}</b></div>
            {data.byBranch.length > 1 && data.byBranch.map((b) => <div key={b.branchId ?? 0}>{b.branchName} <b>{b.total}</b></div>)}
          </div>
          <p className="pa-rule">{data.rule}</p>
          {ret.length > 0 && <>
            <h2 className="pa-h2">بعد كم جلسة انقطعوا وكم استمرّوا ({data.cohort.total} مريض في هذا الفرع والفترة)</h2>
            <div className="pa-rets">{retTable(ret.length > 8 ? ret.slice(0, half) : ret)}{ret.length > 8 && retTable(ret.slice(half))}</div>
          </>}
        </>
      )}
      {rows.length === 0 ? <p className="pa-empty">لا مرضى بهذا الاختيار.</p> : (
        <table className="pa-table">
          <colgroup><col style={{ width: "4%" }} /><col style={{ width: "28%" }} /><col style={{ width: "21%" }} /><col style={{ width: "12%" }} /><col style={{ width: "9%" }} /><col style={{ width: "12%" }} /><col style={{ width: "14%" }} /></colgroup>
          <thead><tr><th>#</th><th>المريض</th><th>الفرع</th><th>باشر</th><th>{attended ? "في الفترة" : "الجلسات"}</th><th>آخر جلسة</th><th>الحالة</th></tr></thead>
          <tbody>{chunk.map((r, i) => (
            <tr key={r.patientId}>
              <td className="num">{from + i + 1}</td>
              <td><span className="name">{r.name}</span> <bdi dir="ltr" className="sub">{r.patientCode}</bdi></td>
              <td>{r.branchName}</td><td><Day d={r.firstDay} /></td>
              <td><b className="ses">{r.sessions}</b>{attended && r.totalSessions !== r.sessions && <span className="sub"> من {r.totalSessions}</span>}</td>
              <td><Day d={r.lastDay} /></td>
              <td className={r.status}>{ATTENDANCE_STATUS_LABELS[r.status]}{r.status === "stopped" && r.remaining > 0 && <span className="sub"> بقي {r.remaining}</span>}</td>
            </tr>))}</tbody>
        </table>
      )}
      <div className="pa-foot">صفحة {pi + 1} من {total}</div>
    </section>
  );

  let at = 0;
  return (
    <div dir="rtl" className="pa-root min-h-screen bg-slate-100">
      <style>{REPORT_PRINT_CSS}</style>
      <div className="no-print sticky top-0 z-10 bg-white border-b px-3 pb-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }}>
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" className="h-9 gap-1" onClick={goBack} data-testid="button-attendance-back"><ArrowRight className="w-4 h-4" /> رجوع</Button>
          <Button size="sm" className="h-9 gap-1" onClick={printer.run} disabled={printer.disabled} data-testid="button-attendance-print">
            {printer.preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
      </div>
      {q.isLoading ? <p className="p-8 text-center text-muted-foreground">جارٍ التحميل…</p>
        : q.isError || !data ? <p className="p-8 text-center text-destructive" data-testid="attendance-print-error">{(q.error as Error)?.message ?? "تعذّر فتح التقرير."}</p>
        : (
          <>
            {!counts && rows.length > 0 && (
              <div className="pa-measure" aria-hidden="true" ref={measureRef}>
                <div className="pa-mm" />{page(rows, 0, 0, 99, "m-first", "pa-m-first")}{page([], 0, 1, 99, "m-rest", "pa-m-rest")}
              </div>
            )}
            <div className="pa-pages" data-print-zoom style={{ zoom }}>
              {(counts ?? []).map((n, pi) => { const from = at; at += n; return page(rows.slice(from, from + n), from, pi, counts!.length, String(pi)); })}
            </div>
          </>
        )}
    </div>
  );
}
