// **ورقةُ «المرضى الجدد»** (§4.kj) — تقرأ نقطةَ الشاشة باستعلام الرابط نفسِه، فالورقةُ ما على الشاشة بترتيبه، مقسَّمةً على صفحات A4 بالقياس.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { usePrintAction } from "@/hooks/use-print-action";
import { useReportPages } from "@/hooks/use-report-pages";
import { departmentNames, fetchNewPatients, newPatientsFromLocation, startLines } from "@/lib/new_patients_view";
import { REPORT_PRINT_CSS } from "@/lib/report_print_css";
import { formatNumber } from "@shared/digits";
import { intakeHeader } from "@shared/intake_sheet";
import { sourceDetailsText, sourceText, type SourceCounts } from "@shared/patient_source";
import { attendanceDmy } from "@shared/physio_attendance";
import {
  NEW_PATIENT_DEPARTMENTS, NEW_PATIENTS_API, NEW_PATIENTS_PATH, NEW_PATIENTS_TITLE, SHIFT_LABELS, paidOverText, newPatientsFilterText, newPatientsSearch, timeText,
  type NewPatientRow, type NewPatientsReport,
} from "@shared/new_patients";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

const Day = ({ d }: { d: string }) => <bdi dir="ltr">{attendanceDmy(d)}</bdi>;

/** ترويسةُ الورقة الأولى محدودة: ما زاد على 14 مصدراً يُجمع في سطرٍ فلا يفيض عن الصفحة. */
const MAX_SOURCES = 14;
export function sourcesForPaper(list: SourceCounts[]): SourceCounts[] {
  if (list.length <= MAX_SOURCES) return list;
  const rest = list.slice(MAX_SOURCES - 1), sum = (k: "total" | "started") => rest.reduce((n, s) => n + s[k], 0);
  return [...list.slice(0, MAX_SOURCES - 1), { source: `مصادر أخرى (${rest.length})`, total: sum("total"), started: sum("started"),
    paidMore: rest.some((s) => s.paidMore === null) ? null : rest.reduce((n, s) => n + s.paidMore!, 0), details: [] }];
}

export default function NewPatientsPrint() {
  const query = newPatientsFromLocation(window.location.search);
  const search = newPatientsSearch(query);
  const q = useQuery<NewPatientsReport>({ queryKey: [NEW_PATIENTS_API, "print", search], queryFn: () => fetchNewPatients(query) });
  const data = q.data;
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const { counts, measureRef, zoom } = useReportPages(rows, Boolean(data));
  const printer = usePrintAction({
    ready: Boolean(data && counts),
    collect: () => Array.from(document.querySelectorAll<HTMLElement>(".pa-pages .pa-page")),
    fileName: `new-patients-${query.from}_${query.to}.pdf`,
    fitOnePage: true,
  });
  const goBack = () => {
    if (window.opener && !window.opener.closed) { window.close(); return; }
    if (window.history.length > 1) window.history.back(); else navigate(`${NEW_PATIENTS_PATH}${search}`);
  };

  const names = data ? data.byBranch.map((b) => b.branchName) : [];
  const h = intakeHeader(names.length === 1 ? names[0] : null);
  const filter = newPatientsFilterText(query);
  const money = data?.seesMoney === true;
  const widths = money ? [4, 21, 14, 12, 12, 11, 16, 10] : [4, 24, 16, 13, 13, 12, 18];

  const page = (chunk: NewPatientRow[], from: number, pi: number, total: number, key: string, cls = "") => (
    <section className={`pa-page ${cls}`} key={key} data-testid={cls ? undefined : "new-patients-page"}>
      <div className="pa-head">
        <div className="pa-center"><div className="n">{h.centerName}</div>{h.city && <div className="c">{h.city}</div>}</div>
        <img src={h.brand === "warith" ? warithLogo : bionicLogo} alt="" className="pa-logo" />
      </div>
      {pi === 0 && data && (
        <>
          <h1 className="pa-title">{NEW_PATIENTS_TITLE}</h1>
          <p className="pa-sub"><b>{data.title}</b> — كما هي يوم <Day d={data.asOf} /></p>
          <div className="pa-sum">
            <div>المرضى الجدد <b>{data.counts.total}</b></div><div className="go">باشروا <b>{data.counts.started}</b></div><div className="st">لم يباشروا <b>{data.counts.notStarted}</b></div>
            {(["morning", "evening"] as const).map((s) => <div key={s}>{SHIFT_LABELS[s]} <b>{data.counts.byShift[s].total}</b> باشر منهم {data.counts.byShift[s].started}</div>)}
            {data.counts.byDepartment.map((d) => <div key={d.department}>{NEW_PATIENT_DEPARTMENTS[d.department]} <b>{d.total}</b> باشر منهم {d.started}</div>)}
            {money && <div>مجموع ما دفعه المعروضون (د.ع) <b>{formatNumber(data.paidSum ?? 0)}</b></div>}
          </div>
          {data.bySource.length > 0 && <table className="pa-table pa-extra" data-testid="new-patients-print-sources">
            <colgroup><col style={{ width: money ? "46%" : "60%" }} /><col /><col />{money && <col style={{ width: "24%" }} />}</colgroup>
            <thead><tr><th>المصدر</th><th>المرضى الجدد</th><th>باشروا</th>{money && <th>{paidOverText(query.paidOver)}</th>}</tr></thead>
            <tbody>{sourcesForPaper(data.bySource).map((s) => <tr key={s.source}><td><b>{s.source}</b> <span className="sub">{sourceDetailsText(s)}</span></td><td>{s.total}</td><td>{s.started}</td>{money && <td>{s.paidMore}</td>}</tr>)}
              <tr><td><b>المجموع</b></td><td><b>{data.counts.total}</b></td><td><b>{data.counts.started}</b></td>{money && <td><b>{data.counts.paidMore}</b></td>}</tr></tbody>
          </table>}
          <p className="pa-rule">{data.rule}</p>
          {filter && <p className="pa-sub"><b>المعروض: {filter} ({rows.length})</b></p>}
        </>
      )}
      {rows.length === 0 ? <p className="pa-empty">لا مرضى بهذا الاختيار.</p> : (
        <table className="pa-table">
          <colgroup>{widths.map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup>
          <thead><tr><th>#</th><th>المريض</th><th>الفرع</th><th>التسجيل</th><th>القسم</th><th>المصدر</th><th>باشر؟</th>{money && <th>دفع (د.ع)</th>}</tr></thead>
          <tbody>{chunk.map((r, i) => (
            <tr key={r.patientId}>
              <td className="num">{from + i + 1}</td>
              <td><span className="name">{r.name}</span> <bdi dir="ltr" className="sub">{r.patientCode}</bdi></td>
              <td>{r.branchName}</td>
              <td><Day d={r.registeredDay} /><br /><span className="sub">{timeText(r.registeredTime)} {SHIFT_LABELS[r.shift]}</span></td>
              <td>{departmentNames(r)}</td>
              <td>{sourceText(r)}</td>
              <td><b className={r.started ? "continuing" : "stopped"}>{r.started ? "باشر" : "لم يباشر"}</b>{startLines(r).map((l) => <div key={l} className="sub">{l}</div>)}</td>
              {money && <td><b>{formatNumber(r.paid ?? 0)}</b>{r.paidSessions ? <div className="sub">جلسات مدفوعة: {r.paidSessions}</div> : null}</td>}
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
          <Button size="sm" variant="outline" className="h-9 gap-1" onClick={goBack} data-testid="button-new-patients-back"><ArrowRight className="w-4 h-4" /> رجوع</Button>
          <Button size="sm" className="h-9 gap-1" onClick={printer.run} disabled={printer.disabled} data-testid="button-new-patients-print">
            {printer.preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
      </div>
      {q.isLoading ? <p className="p-8 text-center text-muted-foreground">جارٍ التحميل…</p>
        : q.isError || !data ? <p className="p-8 text-center text-destructive" data-testid="new-patients-print-error">{(q.error as Error)?.message ?? "تعذّر فتح التقرير."}</p>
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
