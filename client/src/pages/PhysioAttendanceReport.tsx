// «جلسات مرضى العلاج الطبيعي» (§4.kh — طلبُ المالك ٢٠٢٦-١٢-٢٦): تُفتح من جواب المساعد باختياره نفسِه، وتُغيَّر من هنا.
// الأرقامُ كلُّها من الخادم (`GET /api/reports/physio-attendance`)، والاختيارُ في الرابط فالورقةُ والشاشةُ واحد.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowDown, ArrowUp, FileSpreadsheet, Printer } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import { useBranchSession } from "@/components/BranchGate";
import { BranchChip } from "@/components/BranchChip";
import { openPrintPage } from "@/components/intake/DeviceSheetsBox";
import { cn, getTodayIraq } from "@/lib/utils";
import { exportAttendanceExcel, fetchAttendance, queryFromLocation } from "@/lib/physio_attendance_view";
import type { Branch } from "@shared/schema";
import { sortBranchesForDisplay } from "@shared/branch_order";
import {
  ATTENDANCE_API, ATTENDANCE_PATH, ATTENDANCE_PRINT_PATH, ATTENDANCE_SORT_LABELS, ATTENDANCE_SORTS, ATTENDANCE_STATUS_LABELS, ATTENDANCE_TITLE,
  attendanceDmy, attendanceSearch, parseAttendanceQuery, type AttendanceQuery, type AttendanceReport, type AttendanceRow, type AttendanceSort, type AttendanceStatus,
} from "@shared/physio_attendance";

export const STATUS_TONE: Record<AttendanceStatus, string> = {
  continuing: "bg-emerald-50 text-emerald-700 border-emerald-200",
  stopped: "bg-rose-50 text-rose-700 border-rose-200",
  finished: "bg-sky-50 text-sky-700 border-sky-200",
};
const StatusChip = ({ s }: { s: AttendanceStatus }) => <span className={cn("text-xs font-bold rounded-full border px-2 py-0.5 whitespace-nowrap", STATUS_TONE[s])}>{ATTENDANCE_STATUS_LABELS[s]}</span>;
const Day = ({ d }: { d: string }) => <bdi dir="ltr" className="tabular-nums whitespace-nowrap">{attendanceDmy(d)}</bdi>;
const boughtText = (r: AttendanceRow) => r.purchased === null ? "—" : `${r.purchased}${r.remaining > 0 ? ` (بقي ${r.remaining})` : ""}`;

const monthStart = (d: string) => `${d.slice(0, 8)}01`;
const prevMonth = (d: string) => {
  const x = new Date(`${monthStart(d)}T00:00:00Z`);
  x.setUTCDate(0);
  const end = x.toISOString().slice(0, 10);
  return { from: monthStart(end), to: end };
};

/** خانةُ رقمٍ تُحفظ عند الخروج منها أو بـEnter — كي لا يُعاد الحسابُ مع كلّ حرف. */
function NumberField({ value, onCommit, placeholder, testId, className }: { value: number | null; onCommit: (n: string) => void; placeholder: string; testId: string; className?: string }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => setText(value === null ? "" : String(value)), [value]);
  const commit = () => { if (text !== (value === null ? "" : String(value))) onCommit(text); };
  return <Input inputMode="numeric" value={text} placeholder={placeholder} data-testid={testId} className={cn("w-20 text-center", className)}
    onChange={(e) => setText(e.target.value.replace(/[^0-9٠-٩]/g, ""))} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />;
}

export default function PhysioAttendanceReport() {
  const session = useBranchSession();
  const isAdmin = !!session?.isAdmin;
  const search = useSearch();
  const [, navigate] = useLocation();
  const today = getTodayIraq();
  const q = queryFromLocation(search);
  const [inputError, setInputError] = useState<string | null>(null);
  const change = (patch: Record<string, unknown>) => {
    const next = parseAttendanceQuery({ ...q, branchId: q.branchIds.join(","), ...patch });
    if ("error" in next) { setInputError(next.error); return; }
    setInputError(null);
    navigate(`${ATTENDANCE_PATH}${attendanceSearch(next)}`, { replace: true });
  };

  const { data: branches } = useQuery<Branch[]>({ queryKey: ["/api/branches"], enabled: isAdmin });
  const report = useQuery<AttendanceReport>({ queryKey: [ATTENDANCE_API, attendanceSearch(q)], queryFn: () => fetchAttendance(q), placeholderData: (p) => p });
  const data = report.data;

  const branchValue = q.branchIds.join(",") || "0";
  const sorted = sortBranchesForDisplay(branches ?? []);
  const baghdad = sorted.filter((b) => b.name.includes("بغداد")).map((b) => b.id).sort((a, b) => a - b);
  const options: [string, string][] = [["0", "كل الفروع"], ...(baghdad.length > 1 ? [[baghdad.join(","), "بغداد — الفرعان معاً"] as [string, string]] : []),
    ...sorted.map((b) => [String(b.id), b.name] as [string, string])];
  if (!options.some(([v]) => v === branchValue)) options.push([branchValue, sorted.filter((b) => q.branchIds.includes(b.id)).map((b) => b.name).join(" + ") || "الفرع المختار"]);

  const pm = prevMonth(today);
  const quick: [string, string | null, string | null][] = [
    ["كل الفترات", null, null], ["هذا الشهر", monthStart(today), today], ["الشهر الماضي", pm.from, pm.to], ["هذه السنة", `${today.slice(0, 4)}-01-01`, today],
  ];
  const attended = q.basis === "attended" && Boolean(q.from || q.to);
  const manyBranches = (data?.byBranch.length ?? 0) > 1;
  const chip = (on: boolean) => cn("text-sm rounded-full border px-3 py-1 transition-colors", on ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted");
  const sortBy = (s: AttendanceSort) => change(q.sort === s ? { dir: q.dir === "asc" ? "desc" : "asc" } : { sort: s, dir: s === "name" || s === "branch" || s === "status" ? "asc" : "desc" });
  const Th = ({ s, children }: { s?: AttendanceSort; children: React.ReactNode }) => (
    <th className="px-3 py-2 text-right font-bold whitespace-nowrap" aria-sort={s && q.sort === s ? (q.dir === "asc" ? "ascending" : "descending") : undefined}>
      {s ? <button type="button" className="inline-flex items-center gap-1 hover:text-primary" onClick={() => sortBy(s)} data-testid={`attendance-sort-${s}`}>
        {children}{q.sort === s && (q.dir === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />)}</button> : children}
    </th>
  );
  const totals: [string, number, string, AttendanceQuery["status"]][] = data ? [
    ["المرضى", data.counts.total, "text-slate-900", "all"], ["مستمرّون", data.counts.continuing, "text-emerald-700", "continuing"],
    ["منقطعون", data.counts.stopped, "text-rose-700", "stopped"], ["أنهوا العلاج", data.counts.finished, "text-sky-700", "finished"],
  ] : [];

  return (
    <div className="space-y-3" data-testid="page-physio-attendance">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-10 h-10 rounded-xl bg-teal-50 flex items-center justify-center"><Activity className="w-5 h-5 text-teal-700" /></div>
        <h1 className="text-xl md:text-2xl font-display font-bold text-slate-900" data-testid="text-page-title">{ATTENDANCE_TITLE}</h1>
        <div className="flex gap-2 w-full md:w-auto md:ms-auto">
          <Button className="flex-1 md:flex-none" onClick={() => openPrintPage(`${ATTENDANCE_PRINT_PATH}${attendanceSearch(q)}`)} disabled={!data?.rows.length} data-testid="attendance-print"><Printer className="w-4 h-4 me-1" />طباعة / حفظ PDF</Button>
          <Button className="flex-1 md:flex-none" variant="outline" onClick={() => data && exportAttendanceExcel(data)} disabled={!data?.rows.length} data-testid="attendance-excel"><FileSpreadsheet className="w-4 h-4 me-1" />حفظ Excel</Button>
        </div>
      </div>

      <Card className="p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {isAdmin ? (
            <Select value={branchValue} onValueChange={(v) => change({ branchId: v === "0" ? "" : v })}>
              <SelectTrigger className="w-full md:w-60" data-testid="attendance-branch"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          ) : session?.branchName ? <BranchChip name={session.branchName} /> : null}
          <span className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">عدد الجلسات من</span>
            <NumberField value={q.minSessions} placeholder="أيّ" testId="attendance-min" onCommit={(v) => change({ minSessions: v })} />
            <span className="text-muted-foreground">إلى</span>
            <NumberField value={q.maxSessions} placeholder="أيّ" testId="attendance-max" onCommit={(v) => change({ maxSessions: v })} />
          </span>
          <span className="flex items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">منقطع بعد</span>
            <NumberField value={q.inactiveDays} placeholder="30" testId="attendance-inactive" onCommit={(v) => change({ inactiveDays: v })} />
            <span className="text-muted-foreground">يوماً بلا جلسة</span>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex flex-wrap gap-1.5">
            <button type="button" className={chip(q.basis === "start")} onClick={() => change({ basis: "start" })} data-testid="attendance-basis-start">من باشروا في الفترة</button>
            <button type="button" className={chip(q.basis === "attended")} onClick={() => change({ basis: "attended" })} data-testid="attendance-basis-attended">من حضروا في الفترة</button>
          </span>
          <span className="flex items-center gap-1.5"><span className="text-sm text-muted-foreground w-6">من</span><DatePickerIraq value={q.from ?? ""} onChange={(v) => change({ from: v })} data-testid="attendance-from" /></span>
          <span className="flex items-center gap-1.5"><span className="text-sm text-muted-foreground w-6">إلى</span><DatePickerIraq value={q.to ?? ""} onChange={(v) => change({ to: v })} data-testid="attendance-to" /></span>
          <span className="flex flex-wrap gap-1.5">
            {quick.map(([l, f, t]) => <button key={l} type="button" className={chip(q.from === f && q.to === t)} onClick={() => change({ from: f ?? "", to: t ?? "" })} data-testid={`attendance-quick-${l}`}>{l}</button>)}
          </span>
        </div>
        {inputError && <p className="text-sm text-rose-700" data-testid="attendance-input-error">{inputError}</p>}
      </Card>

      {report.isLoading ? <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}</div>
        : report.isError ? <Card className="p-6 text-center text-rose-700" data-testid="attendance-error">{(report.error as Error)?.message}</Card>
        : data && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 rounded-xl border bg-card overflow-hidden" data-testid="attendance-totals">
              {totals.map(([l, n, tone, st]) => (
                <button key={st} type="button" onClick={() => change({ status: st })} data-testid={`attendance-total-${st}`}
                  className={cn("px-4 py-2 text-right border-s border-b md:border-b-0 hover:bg-muted/50", q.status === st && "bg-muted")}>
                  <b className={cn("block text-2xl tabular-nums", tone)}>{n}</b><span className="text-sm text-muted-foreground">{l}</span>
                </button>
              ))}
            </div>
            <p className="text-sm text-slate-600" data-testid="attendance-rule"><b>{data.title}.</b> {data.rule}</p>
            {data.counts.stopped > 0 && <p className="text-sm text-slate-600" data-testid="attendance-stopped-detail">من المنقطعين المعروضين: {data.stoppedCompletedPurchased} أكملوا كلَّ ما اشتروه، و{data.stoppedWithRemaining} بقيت لهم جلساتٌ مشتراة لم يحضروها.</p>}

            <details className="rounded-xl border bg-card" open={data.retention.length > 0 && data.retention.length <= 12} data-testid="attendance-retention">
              <summary className="cursor-pointer px-3 py-2 font-bold">بعد كم جلسة انقطعوا وكم استمرّوا <span className="text-sm font-normal text-muted-foreground">({data.cohort.total} مريض في هذا الفرع والفترة)</span></summary>
              <div className="overflow-x-auto border-t">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50"><tr>{["عدد الجلسات", "بلغوه", "انقطعوا عنده", "عنده وما زالوا يحضرون", "أنهوا العلاج عنده", "أكملوا بعده"].map((h) => <th key={h} className="px-3 py-2 text-right font-bold">{h}</th>)}</tr></thead>
                  <tbody>{data.retention.map((r) => (
                    <tr key={r.n} className="border-t tabular-nums" data-testid={`attendance-retention-${r.n}`}>
                      <td className="px-3 py-1.5 font-bold">{r.n}</td><td className="px-3 py-1.5">{r.reached}</td><td className="px-3 py-1.5 text-rose-700 font-bold">{r.stopped}</td>
                      <td className="px-3 py-1.5 text-emerald-700">{r.continuing}</td><td className="px-3 py-1.5 text-sky-700">{r.finished}</td><td className="px-3 py-1.5 font-bold">{r.beyond}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            </details>

            {manyBranches && (
              <div className="flex flex-wrap gap-2" data-testid="attendance-by-branch">
                {data.byBranch.map((b) => (
                  <div key={b.branchId ?? 0} className="rounded-lg border bg-card px-3 py-1.5 text-sm flex items-center gap-2">
                    <BranchChip name={b.branchName} /><b>{b.total}</b><span className="text-emerald-700">مستمرّ {b.continuing}</span><span className="text-rose-700">منقطع {b.stopped}</span>
                  </div>))}
              </div>
            )}

            {data.rows.length === 0 ? <Card className="p-6 text-center text-muted-foreground" data-testid="attendance-empty">لا مرضى بهذا الاختيار.</Card> : (
              <Card className="overflow-hidden">
                <div className="md:hidden flex items-center gap-2 p-2 border-b">
                  <span className="text-sm text-muted-foreground">الترتيب</span>
                  <Select value={q.sort} onValueChange={(v) => change({ sort: v })}>
                    <SelectTrigger className="flex-1" data-testid="attendance-sort-select"><SelectValue /></SelectTrigger>
                    <SelectContent>{ATTENDANCE_SORTS.map((s) => <SelectItem key={s} value={s}>{ATTENDANCE_SORT_LABELS[s]}</SelectItem>)}</SelectContent>
                  </Select>
                  <Button variant="outline" size="icon" aria-label="عكس الترتيب" onClick={() => change({ dir: q.dir === "asc" ? "desc" : "asc" })}>{q.dir === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />}</Button>
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm" data-testid="attendance-table">
                    <thead className="bg-muted/50"><tr>
                      <Th>#</Th><Th s="name">المريض</Th><Th s="branch">الفرع</Th><Th s="start">المباشرة</Th><Th s="sessions">{attended ? "جلساته في الفترة" : "الجلسات"}</Th>
                      {attended && <Th>كل جلساته</Th>}<Th s="last">آخر جلسة</Th><Th>مضى</Th><Th>اشترى</Th><Th s="status">الحالة</Th>
                    </tr></thead>
                    <tbody>{data.rows.map((r, i) => (
                      <tr key={r.patientId} className="border-t hover:bg-muted/30" data-testid={`attendance-row-${r.patientId}`}>
                        <td className="px-3 py-2 text-muted-foreground tabular-nums">{i + 1}</td>
                        <td className="px-3 py-2"><a href={`/patients/${r.patientId}`} className="font-bold hover:underline">{r.name}</a> <bdi dir="ltr" className="text-xs text-muted-foreground">{r.patientCode}</bdi></td>
                        <td className="px-3 py-2">{r.branchName && <BranchChip name={r.branchName} />}</td>
                        <td className="px-3 py-2"><Day d={r.firstDay} /></td>
                        <td className="px-3 py-2 font-bold text-base tabular-nums">{r.sessions}</td>
                        {attended && <td className="px-3 py-2 tabular-nums">{r.totalSessions}</td>}
                        <td className="px-3 py-2"><Day d={r.lastDay} /></td>
                        <td className="px-3 py-2 tabular-nums whitespace-nowrap">{r.daysSinceLast} يوم</td>
                        <td className="px-3 py-2 tabular-nums whitespace-nowrap">{boughtText(r)}</td>
                        <td className="px-3 py-2"><StatusChip s={r.status} /></td>
                      </tr>))}</tbody>
                  </table>
                </div>
                <div className="md:hidden divide-y">
                  {data.rows.map((r) => (
                    <div key={r.patientId} className="p-3 space-y-1.5">
                      <div className="flex items-start gap-2"><a href={`/patients/${r.patientId}`} className="font-bold flex-1 min-w-0">{r.name}</a><StatusChip s={r.status} /></div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><bdi dir="ltr">{r.patientCode}</bdi>{r.branchName && <BranchChip name={r.branchName} />}</div>
                      <div className="grid grid-cols-3 gap-2 text-sm">
                        <div><span className="block text-xs text-muted-foreground">باشر</span><Day d={r.firstDay} /></div>
                        <div><span className="block text-xs text-muted-foreground">{attended ? "جلساته في الفترة" : "الجلسات"}</span><b>{r.sessions}</b>{attended && r.totalSessions !== r.sessions ? ` من ${r.totalSessions}` : ""}</div>
                        <div><span className="block text-xs text-muted-foreground">آخر جلسة</span><Day d={r.lastDay} /></div>
                      </div>
                      {r.remaining > 0 && <div className="text-xs text-amber-700">بقي له {r.remaining} من {r.purchased} مشتراة</div>}
                    </div>))}
                </div>
              </Card>
            )}
          </>
        )}
    </div>
  );
}
