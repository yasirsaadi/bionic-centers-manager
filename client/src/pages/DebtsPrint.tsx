// **ورقةُ المديونيات** (§4.kf) — `/accounting/debts/print?branchId=&from=&to=`. تقرأ نقطةَ التبويب نفسَها، فالورقةُ ما على الشاشة.
// مجموعةٌ لكلّ فرعٍ بمجموعها، والصفوفُ تُقسَّم على صفحات A4 بالقياس ورأسِ جدولٍ مكرَّر. ووحدةُ التقطيع `tbody`: رأسُ الفرع مع أوّل
// مريضٍ فيه ومجموعُه مع آخرهم، فلا يقف أحدُهما وحده في صفحة.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { usePrintAction } from "@/hooks/use-print-action";
import { apiRequest } from "@/lib/queryClient";
import { formatDateIraq, getTodayIraq } from "@/lib/utils";
import { formatNumber } from "@shared/digits";
import { intakeHeader } from "@shared/intake_sheet";
import { packRowsIntoPages } from "@shared/print_pages";
import {
  DEBTS_REPORT_API, SESSIONS_UNKNOWN_NOTE, debtFileNote, debtsPeriodText, debtsQuery, dmy, unattendedText, type DebtBranchGroup, type DebtRow, type DebtsReport,
} from "@shared/debts_report";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

interface Unit { g: DebtBranchGroup; r: DebtRow; n: number; first: boolean; last: boolean }

//  ارتفاعُ الصفحة الذي يدخل A4 وLetter معاً (Letter ٢٧٩ ملم) ناقصاً هامشَي `@page` — درسُ الفاتورة (§4.ke التكملة ٢).
const PAGE_MAX_MM = 279 - 16 - 3;
const Num = ({ n }: { n: number }) => <bdi dir="ltr">{formatNumber(n)}</bdi>;

export default function DebtsPrint() {
  const params = new URLSearchParams(window.location.search);
  const query = debtsQuery({ branchId: params.get("branchId"), from: params.get("from") ?? "", to: params.get("to") ?? "" });
  const q = useQuery<DebtsReport>({
    queryKey: [DEBTS_REPORT_API, "print", query],
    queryFn: async () => (await apiRequest("GET", `${DEBTS_REPORT_API}${query}`)).json(),
  });
  const data = q.data;
  const units = useMemo<Unit[]>(() => (data?.groups ?? []).flatMap((g) =>
    g.rows.map((r, i) => ({ g, r, n: i + 1, first: i === 0, last: i === g.rows.length - 1 }))), [data]);

  //  القياسُ ثمّ التقطيع (كورقة §4.gc)، والخطّةُ مربوطةٌ بالصفوف التي قيست.
  const [plan, setPlan] = useState<{ units: Unit[]; counts: number[] } | null>(null);
  const counts = plan && plan.units === units ? plan.counts : null;
  const measureRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (counts || !data) return;
    if (units.length === 0) { setPlan({ units, counts: [0] }); return; }
    let cancelled = false;
    const run = () => {
      const root = measureRef.current;
      if (cancelled || !root) return;
      const h = (sel: string) => root.querySelector<HTMLElement>(sel)!.getBoundingClientRect().height;
      const max = h(".db-mm") / 100 * PAGE_MAX_MM;
      const heights = Array.from(root.querySelectorAll(".db-m-first tbody")).map((el) => el.getBoundingClientRect().height);
      const fixed = h(".db-m-first") - heights.reduce((a, b) => a + b, 0);
      setPlan({ units, counts: packRowsIntoPages(heights, { first: max - fixed, rest: max - h(".db-m-rest"), tail: 0 }) });
    };
    void document.fonts.ready.then(run);
    return () => { cancelled = true; };
  }, [counts, data, units]);

  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(Math.min(1, (window.innerWidth - 16) / ((210 * 96) / 25.4)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const today = getTodayIraq();
  const printer = usePrintAction({
    ready: Boolean(data && counts),
    collect: () => Array.from(document.querySelectorAll<HTMLElement>(".db-pages .db-page")),
    fileName: `debts-${today}.pdf`,
    fitOnePage: true,
  });
  const goBack = () => {
    if (window.opener && !window.opener.closed) { window.close(); return; }
    if (window.history.length > 1) window.history.back(); else navigate("/accounting");
  };

  const groups = (data?.groups ?? []).filter((g) => g.rows.length);
  const single = data?.branchId != null;
  const h = intakeHeader(data?.branchName ?? null);
  const diff = data?.filesTotal != null ? data.total - data.filesTotal : 0;

  const page = (chunk: Unit[], pi: number, total: number, key: string, cls = "") => (
    <section className={`db-page ${cls}`} key={key} data-testid={cls ? undefined : "debts-page"}>
      <div className="db-head">
        <div className="db-center"><div className="n">{h.centerName}</div>{h.city && <div className="c">{h.city}</div>}</div>
        <img src={h.brand === "warith" ? warithLogo : bionicLogo} alt="" className="db-logo" />
      </div>
      {pi === 0 && (
        <>
          <h1 className="db-title" data-testid={cls ? undefined : "debts-title"}>كشف المديونيات — {single ? data?.branchName ?? "" : "كل الفروع"}</h1>
          <p className="db-sub">{debtsPeriodText(data?.from ?? null, data?.to ?? null)} · المبالغ كما هي يوم <bdi dir="ltr">{dmy(today)}</bdi> بالدينار العراقي</p>
          <div className="db-sum">
            <div>إجمالي المديونيات <b data-testid={cls ? undefined : "debts-print-total"}><Num n={data?.total ?? 0} /></b></div>
            <div>عدد المرضى <b>{data?.patients ?? 0}</b></div>
            {!single && groups.map((g) => <div key={g.branchId}>{g.branchName} ({g.count}) <b><Num n={g.total} /></b></div>)}
          </div>
          {(data?.unattended.total ?? 0) > 0 && <p className="db-diff" data-testid={cls ? undefined : "debts-print-unattended"}>وخارجَ الديون جلساتُ علاجٍ طبيعي محدَّدة لم تُحضر: <Num n={data!.unattended.total} /> لـ {data!.unattended.patients} مريض.</p>}
          {diff !== 0 && <p className="db-diff">مجموعُ الدين في ملفّات المرضى <Num n={data!.filesTotal!} />، والفرقُ <Num n={diff} /> لمرضى عليهم دينٌ في فرعٍ ولهم رصيدٌ في فرعٍ آخر (ملاحظتُهم تحت أسمائهم).</p>}
        </>
      )}
      {units.length === 0 ? <p className="db-empty" data-testid="debts-print-empty">لا مديونيات في هذا الاختيار.</p> : (
        <table className="db-table">
          <colgroup><col style={{ width: "5%" }} /><col style={{ width: "33%" }} /><col style={{ width: "13%" }} /><col style={{ width: "13%" }} /><col style={{ width: "13%" }} /><col style={{ width: "11.5%" }} /><col style={{ width: "11.5%" }} /></colgroup>
          <thead><tr><th>#</th><th>المريض</th><th>الكلفة</th><th>المدفوع</th><th>الدين</th><th>بدأ الدين</th><th>آخر دفعة</th></tr></thead>
          {chunk.map(({ g, r, n, first, last }) => {
            const note = debtFileNote(r);
            return (
              <tbody key={`${g.branchId}-${r.patientId}`}>
                {first && !single && <tr className="grp"><td colSpan={7}>{g.branchName}</td></tr>}
                <tr>
                  <td className="num">{n}</td>
                  <td><div className="name">{r.patientName}</div><div className="sub"><bdi dir="ltr">{[r.patientCode, r.phone].filter(Boolean).join(" · ")}</bdi></div>{r.unattended > 0 && <div className="sub">{unattendedText(r)}</div>}{r.sessionsUnknown && <div className="sub">{SESSIONS_UNKNOWN_NOTE}</div>}{note && <div className="note">{note}</div>}</td>
                  <td><Num n={r.cost} /></td><td><Num n={r.paid} /></td><td className="rem"><Num n={r.remaining} /></td>
                  <td><bdi dir="ltr">{dmy(r.since)}</bdi></td>
                  <td>{r.lastPaymentDate ? <bdi dir="ltr">{formatDateIraq(r.lastPaymentDate)}</bdi> : "لم يدفع"}</td>
                </tr>
                {last && <tr className="tot"><td colSpan={4}>مجموع {g.branchName} — {g.count} مريض</td><td colSpan={3}><Num n={g.total} /></td></tr>}
              </tbody>
            );
          })}
        </table>
      )}
      <div className="db-foot">صفحة {pi + 1} من {total}</div>
    </section>
  );

  let at = 0;
  return (
    <div dir="rtl" className="db-root min-h-screen bg-slate-100">
      <style>{DB_CSS}</style>
      <div className="no-print sticky top-0 z-10 bg-white border-b px-3 pb-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }}>
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" className="h-9 gap-1" onClick={goBack} data-testid="button-debts-back"><ArrowRight className="w-4 h-4" /> رجوع</Button>
          <Button size="sm" className="h-9 gap-1" onClick={printer.run} disabled={printer.disabled} data-testid="button-debts-print">
            {printer.preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
      </div>
      {q.isLoading ? <p className="p-8 text-center text-muted-foreground">جارٍ التحميل…</p>
        : q.isError || !data ? <p className="p-8 text-center text-destructive" data-testid="debts-print-error">تعذّر فتح كشف المديونيات.</p>
        : (
          <>
            {!counts && units.length > 0 && (
              <div className="db-measure" aria-hidden="true" ref={measureRef}>
                <div className="db-mm" />
                {page(units, 0, 99, "m-first", "db-m-first")}
                {page([], 1, 99, "m-rest", "db-m-rest")}
              </div>
            )}
            <div className="db-pages" data-print-zoom style={{ zoom }}>
              {(counts ?? []).map((n, pi) => { const chunk = units.slice(at, at + n); at += n; return page(chunk, pi, counts!.length, String(pi)); })}
            </div>
          </>
        )}
    </div>
  );
}

const DB_CSS = `
@page { size: A4 portrait; margin: 8mm; }
.db-pages { padding:12px 0 40px; }
.db-page { width:210mm; min-height:276mm; box-sizing:border-box; padding:8mm 9mm 6mm; margin:0 auto 12px; background:#fff; box-shadow:0 1px 6px rgba(31,42,46,.18);
  display:flex; flex-direction:column; gap:3mm; font-size:11.5px; line-height:1.5; color:#1f2937; }
.db-head { display:grid; grid-template-columns:1fr auto; align-items:center; border-bottom:2px solid #1e3a8a; padding-bottom:2mm; }
.db-center { font-weight:700; color:#1e3a8a; } .db-center .n { font-size:15px; } .db-center .c { font-size:12px; }
.db-logo { height:15mm; width:15mm; object-fit:contain; }
.db-title { font-size:19px; font-weight:800; margin:0; } .db-sub { font-size:11.5px; color:#475569; margin:0; }
.db-sum { display:flex; flex-wrap:wrap; gap:2mm; } .db-sum div { border:1px solid #d5dcea; border-radius:7px; padding:1.5mm 3mm; background:#f6f8fc; font-size:11px; }
.db-sum b { display:block; font-size:15px; } .db-diff { margin:0; font-size:10.5px; color:#8a5a00; }
.db-table { width:100%; border-collapse:collapse; table-layout:fixed; } .db-table td { overflow-wrap:anywhere; border-bottom:1px solid #e3e8f1; padding:1.2mm 1.5mm; vertical-align:top; }
.db-table th { background:#1e3a8a; color:#fff; font-weight:700; padding:1.6mm 1.5mm; text-align:right; font-size:11px; }
.db-table .num { text-align:center; color:#64748b; } .db-table .name { font-weight:700; } .db-table .sub { color:#64748b; font-size:10px; }
.db-table .note { color:#8a5a00; font-size:10px; } .db-table .rem { font-weight:800; color:#b42318; }
.db-table .grp td { background:#e8edf7; font-weight:800; font-size:12.5px; } .db-table .tot td { background:#f6f8fc; font-weight:800; border-bottom:2px solid #1e3a8a; }
.db-empty { text-align:center; color:#475569; padding:10mm 0; } .db-foot { margin-top:auto; text-align:center; font-size:10px; color:#64748b; }
.db-measure { position:absolute; left:-10000px; top:0; visibility:hidden; pointer-events:none; } .db-measure .db-page { min-height:auto; margin:0; }
.db-mm { height:100mm; width:1px; }
@media print {
  html, body { background:#fff !important; } .no-print, .db-measure { display:none !important; }
  .db-root { background:#fff !important; min-height:0; } .db-pages { padding:0; zoom:1 !important; }
  .db-page { box-shadow:none; margin:0; width:auto; padding:0 1mm; min-height:auto; page-break-after:always; } .db-page:last-child { page-break-after:auto; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}
`;
