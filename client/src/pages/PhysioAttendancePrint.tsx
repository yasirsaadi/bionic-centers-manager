// **ورقةُ «جلسات مرضى العلاج الطبيعي»** (§4.kh) — تقرأ نقطةَ الشاشة باستعلام الرابط نفسِه، فالورقةُ ما على الشاشة بترتيبه.
// الملخّصُ وجدولُ «بعد كم جلسة» ثمّ المرضى، مقسَّمةً على صفحات A4 بالقياس (كورقة المديونيات §4.kf). وزرُّ الطباعة يحفظ PDF كذلك.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { usePrintAction } from "@/hooks/use-print-action";
import { fetchAttendance, queryFromLocation } from "@/lib/physio_attendance_view";
import { intakeHeader } from "@shared/intake_sheet";
import { packRowsIntoPages } from "@shared/print_pages";
import {
  ATTENDANCE_API, ATTENDANCE_PATH, ATTENDANCE_STATUS_LABELS, ATTENDANCE_TITLE, attendanceDmy, attendanceSearch,
  type AttendanceReport, type AttendanceRow, type RetentionRow,
} from "@shared/physio_attendance";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

//  ارتفاعُ الصفحة الذي يدخل A4 وLetter معاً ناقصاً هامشَي `@page` (§4.ke التكملة ٢).
const PAGE_MAX_MM = 279 - 16 - 3;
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

  const [plan, setPlan] = useState<{ rows: AttendanceRow[]; counts: number[] } | null>(null);
  const counts = plan && plan.rows === rows ? plan.counts : null;
  const measureRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (counts || !data) return;
    if (rows.length === 0) { setPlan({ rows, counts: [0] }); return; }
    let cancelled = false;
    void document.fonts.ready.then(() => {
      const root = measureRef.current;
      if (cancelled || !root) return;
      const h = (sel: string) => root.querySelector<HTMLElement>(sel)!.getBoundingClientRect().height;
      const max = h(".pa-mm") / 100 * PAGE_MAX_MM;
      const heights = Array.from(root.querySelectorAll(".pa-m-first .pa-table tbody tr")).map((el) => el.getBoundingClientRect().height);
      const fixed = h(".pa-m-first") - heights.reduce((a, b) => a + b, 0);
      setPlan({ rows, counts: packRowsIntoPages(heights, { first: max - fixed, rest: max - h(".pa-m-rest"), tail: 0 }) });
    });
    return () => { cancelled = true; };
  }, [counts, data, rows]);

  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(Math.min(1, (window.innerWidth - 16) / ((210 * 96) / 25.4)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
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
      <style>{PA_CSS}</style>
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

const PA_CSS = `
@page { size: A4 portrait; margin: 8mm; }
.pa-pages { padding:12px 0 40px; }
.pa-page { width:210mm; min-height:276mm; box-sizing:border-box; padding:8mm 9mm 6mm; margin:0 auto 12px; background:#fff; box-shadow:0 1px 6px rgba(31,42,46,.18);
  display:flex; flex-direction:column; gap:3mm; font-size:11.5px; line-height:1.5; color:#1f2937; }
.pa-head { display:grid; grid-template-columns:1fr auto; align-items:center; border-bottom:2px solid #0f766e; padding-bottom:2mm; }
.pa-center { font-weight:700; color:#0f766e; } .pa-center .n { font-size:15px; } .pa-center .c { font-size:12px; }
.pa-logo { height:15mm; width:15mm; object-fit:contain; }
.pa-title { font-size:19px; font-weight:800; margin:0; } .pa-sub { font-size:12px; color:#334155; margin:0; } .pa-h2 { font-size:13px; font-weight:800; margin:0; }
.pa-sum { display:flex; flex-wrap:wrap; gap:2mm; } .pa-sum div { border:1px solid #d5e3e1; border-radius:7px; padding:1.5mm 3mm; background:#f4faf9; font-size:11px; }
.pa-sum b { display:block; font-size:16px; } .pa-sum .go b, .pa-table .continuing { color:#047857; } .pa-sum .st b, .pa-table .stopped, .pa-ret .st { color:#b42318; } .pa-sum .fi b, .pa-table .finished { color:#0369a1; }
.pa-rule { margin:0; font-size:10.5px; color:#475569; }
.pa-rets { display:flex; gap:4mm; align-items:flex-start; } .pa-ret { flex:1; border-collapse:collapse; font-size:10px; }
.pa-ret th { background:#e6f2f0; padding:.8mm 1mm; font-weight:700; text-align:center; } .pa-ret td { border-bottom:1px solid #e3e8f1; padding:.5mm 1mm; text-align:center; } .pa-ret .st { font-weight:800; }
.pa-table { width:100%; border-collapse:collapse; table-layout:fixed; } .pa-table td { overflow-wrap:anywhere; border-bottom:1px solid #e3e8f1; padding:1.1mm 1.5mm; vertical-align:top; }
.pa-table th { background:#0f766e; color:#fff; font-weight:700; padding:1.6mm 1.5mm; text-align:right; font-size:11px; }
.pa-table .num { text-align:center; color:#64748b; } .pa-table .name { font-weight:700; } .pa-table .sub { color:#64748b; font-size:9.5px; font-weight:400; } .pa-table .ses { font-size:13px; }
.pa-table .continuing, .pa-table .stopped, .pa-table .finished { font-weight:700; }
.pa-empty { text-align:center; color:#475569; padding:10mm 0; } .pa-foot { margin-top:auto; text-align:center; font-size:10px; color:#64748b; }
.pa-measure { position:absolute; left:-10000px; top:0; visibility:hidden; pointer-events:none; } .pa-measure .pa-page { min-height:auto; margin:0; }
.pa-mm { height:100mm; width:1px; }
@media print {
  html, body { background:#fff !important; } .no-print, .pa-measure { display:none !important; }
  .pa-root { background:#fff !important; min-height:0; } .pa-pages { padding:0; zoom:1 !important; }
  .pa-page { box-shadow:none; margin:0; width:auto; padding:0 1mm; min-height:auto; page-break-after:always; } .pa-page:last-child { page-break-after:auto; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}
`;
