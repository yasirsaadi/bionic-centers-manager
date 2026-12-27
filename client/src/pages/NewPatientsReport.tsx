// «المرضى الجدد» (§4.kj — طلبُ المالك ٢٠٢٦-١٢-٢٧): سطرٌ لكلّ مريض — هل باشر، وكم دفع، وساعةُ تسجيله — ليُطابَق بكشف الموظّفات بالأسماء.
// الأرقامُ كلُّها من الخادم (`GET /api/reports/new-patients`)، والاختيارُ في الرابط فالشاشةُ والورقةُ والمساعدُ يفتحون الشيءَ نفسَه.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, FileSpreadsheet, Printer, UserRoundCheck } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import { useBranchSession } from "@/components/BranchGate";
import { BranchChip } from "@/components/BranchChip";
import { openPrintPage } from "@/components/intake/DeviceSheetsBox";
import { cn, getTodayIraq } from "@/lib/utils";
import { departmentNames, exportNewPatientsExcel, fetchNewPatients, newPatientsFromLocation, startLines } from "@/lib/new_patients_view";
import type { Branch } from "@shared/schema";
import { formatNumber } from "@shared/digits";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { sourceDetailsText, sourceText } from "@shared/patient_source";
import { attendanceDmy, sessionsPhrase } from "@shared/physio_attendance";
import {
  NEW_PATIENT_DEPARTMENTS, NEW_PATIENT_SORT_LABELS, NEW_PATIENT_SORTS, NEW_PATIENTS_API, NEW_PATIENTS_PATH, NEW_PATIENTS_PRINT_PATH, NEW_PATIENTS_TITLE,
  SHIFT_LABELS, paidOverText, newPatientsFilterText, newPatientsSearch, parseNewPatientsQuery, timeText,
  type NewPatientRow, type NewPatientsQuery, type NewPatientSort, type NewPatientsReport as Report,
} from "@shared/new_patients";

const StartChip = ({ started }: { started: boolean }) => (
  <span className={cn("text-xs font-bold rounded-full border px-2 py-0.5 whitespace-nowrap", started ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-rose-50 text-rose-700 border-rose-200")}>
    {started ? "باشر" : "لم يباشر"}
  </span>
);
const Day = ({ d }: { d: string }) => <bdi dir="ltr" className="tabular-nums whitespace-nowrap">{attendanceDmy(d)}</bdi>;
const Time = ({ r }: { r: NewPatientRow }) => <span className="tabular-nums whitespace-nowrap">{timeText(r.registeredTime)}</span>;
const StartDetail = ({ r }: { r: NewPatientRow }) => <>{startLines(r).map((l) => <span key={l} className="block text-xs text-slate-600">{l}</span>)}</>;

const paidSessionsText = (r: NewPatientRow) => (r.paidSessions ? `غطّى ${sessionsPhrase(r.paidSessions).replace("جلستان", "جلستين")}` : null);

/** الأعدادُ الثلاثة بمصدر المريض (طلبُ سليم) — ومجموعُ كلّ عمودٍ هو العددُ في أعلى الصفحة. */
function SourceTable({ data, onPaidOver }: { data: Report; onPaidOver: (n: number) => void }) {
  const over = data.query.paidOver, options = Array.from(new Set([0, 1, 2, 3, 4, 5, 7, 9, 11, over])).sort((a, b) => a - b);
  const num = "px-2 md:px-3 py-1.5 text-center tabular-nums";
  return (
    <Card className="overflow-hidden">
      <table className="w-full text-sm" data-testid="new-patients-sources">
        <thead className="bg-muted/50"><tr>
          <th className="px-3 py-2 text-right font-bold">المصدر</th><th className="px-2 py-2 font-bold">المرضى الجدد</th><th className="px-2 py-2 font-bold">باشروا</th>
          {data.seesMoney && <th className="px-2 py-1.5 font-bold">
            <Select value={String(over)} onValueChange={(v) => onPaidOver(Number(v))}>
              <SelectTrigger className="h-auto min-h-9 w-full max-w-56 mx-auto font-bold text-center [&>span]:line-clamp-none [&>span]:whitespace-normal" aria-label="عدد الجلسات المدفوعة" data-testid="new-patients-paid-over"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map((n) => <SelectItem key={n} value={String(n)}>{paidOverText(n)}</SelectItem>)}</SelectContent>
            </Select>
          </th>}
        </tr></thead>
        <tbody>{data.bySource.map((s) => (
          <tr key={s.source} className="border-t" data-testid={`new-patients-source-${s.source}`}>
            <td className="px-3 py-1.5"><b>{s.source}</b>{s.details.length > 0 && <span className="block text-xs text-muted-foreground">{sourceDetailsText(s)}</span>}</td>
            <td className={cn(num, "font-bold")}>{s.total}</td><td className={cn(num, "font-bold text-emerald-700")}>{s.started}</td>
            {data.seesMoney && <td className={cn(num, "font-bold text-sky-700")}>{s.paidMore}</td>}
          </tr>))}</tbody>
        <tfoot><tr className="border-t bg-muted/50 font-bold" data-testid="new-patients-source-sum"><td className="px-3 py-1.5">المجموع</td><td className={num}>{data.counts.total}</td><td className={num}>{data.counts.started}</td>{data.seesMoney && <td className={num}>{data.counts.paidMore}</td>}</tr></tfoot>
      </table>
    </Card>
  );
}

const monthStart = (d: string) => `${d.slice(0, 8)}01`;
const prevMonth = (d: string) => {
  const x = new Date(`${monthStart(d)}T00:00:00Z`);
  x.setUTCDate(0);
  const end = x.toISOString().slice(0, 10);
  return { from: monthStart(end), to: end };
};

export default function NewPatientsReport() {
  const session = useBranchSession();
  const isAdmin = !!session?.isAdmin;
  const search = useSearch();
  const [, navigate] = useLocation();
  const today = getTodayIraq();
  const q = newPatientsFromLocation(search);
  const [inputError, setInputError] = useState<string | null>(null);
  const change = (patch: Record<string, unknown>) => {
    const next = parseNewPatientsQuery({ ...q, branchId: q.branchIds.join(","), ...patch }, today);
    if ("error" in next) { setInputError(next.error); return; }
    setInputError(null);
    navigate(`${NEW_PATIENTS_PATH}${newPatientsSearch(next)}`, { replace: true });
  };

  const { data: branches } = useQuery<Branch[]>({ queryKey: ["/api/branches"], enabled: isAdmin });
  const report = useQuery<Report>({ queryKey: [NEW_PATIENTS_API, newPatientsSearch(q)], queryFn: () => fetchNewPatients(q), placeholderData: (p) => p });
  const data = report.data;

  const branchValue = q.branchIds.join(",") || "0";
  const sorted = sortBranchesForDisplay(branches ?? []);
  const options: [string, string][] = [["0", "كل الفروع"], ...sorted.map((b) => [String(b.id), b.name] as [string, string])];
  if (!options.some(([v]) => v === branchValue)) options.push([branchValue, sorted.filter((b) => q.branchIds.includes(b.id)).map((b) => b.name).join(" + ") || "الفرع المختار"]);

  const pm = prevMonth(today);
  const quick: [string, string, string][] = [["اليوم", today, today], ["هذا الشهر", monthStart(today), today], ["الشهر الماضي", pm.from, pm.to]];
  const chip = (on: boolean) => cn("text-sm rounded-full border px-3 py-1 transition-colors", on ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted");
  const sortBy = (s: NewPatientSort) => change(q.sort === s ? { dir: q.dir === "asc" ? "desc" : "asc" } : { sort: s, dir: s === "started" || s === "paid" ? "desc" : "asc" });
  const Th = ({ s, children }: { s?: NewPatientSort; children: React.ReactNode }) => (
    <th className="px-3 py-2 text-right font-bold whitespace-nowrap" aria-sort={s && q.sort === s ? (q.dir === "asc" ? "ascending" : "descending") : undefined}>
      {s ? <button type="button" className="inline-flex items-center gap-1 hover:text-primary" onClick={() => sortBy(s)} data-testid={`new-patients-sort-${s}`}>
        {children}{q.sort === s && (q.dir === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />)}</button> : children}
    </th>
  );
  const totals: [string, number, string, NewPatientsQuery["started"]][] = data ? [
    ["المرضى الجدد", data.counts.total, "text-slate-900", "all"], ["باشروا", data.counts.started, "text-emerald-700", "yes"], ["لم يباشروا", data.counts.notStarted, "text-rose-700", "no"],
  ] : [];
  const filter = newPatientsFilterText(q);

  return (
    <div className="space-y-3" data-testid="page-new-patients">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-10 h-10 rounded-xl bg-sky-50 flex items-center justify-center"><UserRoundCheck className="w-5 h-5 text-sky-700" /></div>
        <h1 className="text-xl md:text-2xl font-display font-bold text-slate-900" data-testid="text-page-title">{NEW_PATIENTS_TITLE}</h1>
        <div className="flex gap-2 w-full md:w-auto md:ms-auto">
          <Button className="flex-1 md:flex-none" onClick={() => openPrintPage(`${NEW_PATIENTS_PRINT_PATH}${newPatientsSearch(q)}`)} disabled={!data?.rows.length} data-testid="new-patients-print"><Printer className="w-4 h-4 me-1" />طباعة / حفظ PDF</Button>
          <Button className="flex-1 md:flex-none" variant="outline" onClick={() => data && exportNewPatientsExcel(data)} disabled={!data?.rows.length} data-testid="new-patients-excel"><FileSpreadsheet className="w-4 h-4 me-1" />حفظ Excel</Button>
        </div>
      </div>

      <Card className="p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {isAdmin ? (
            <Select value={branchValue} onValueChange={(v) => change({ branchId: v === "0" ? "" : v })}>
              <SelectTrigger className="w-full md:w-60" data-testid="new-patients-branch"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          ) : session?.branchName ? <BranchChip name={session.branchName} /> : null}
          <span className="flex items-center gap-1.5"><span className="text-sm text-muted-foreground w-6">من</span><DatePickerIraq value={q.from} onChange={(v) => change({ from: v })} data-testid="new-patients-from" /></span>
          <span className="flex items-center gap-1.5"><span className="text-sm text-muted-foreground w-6">إلى</span><DatePickerIraq value={q.to} onChange={(v) => change({ to: v })} data-testid="new-patients-to" /></span>
          <span className="flex flex-wrap gap-1.5">
            {quick.map(([l, f, t]) => <button key={l} type="button" className={chip(q.from === f && q.to === t)} onClick={() => change({ from: f, to: t })} data-testid={`new-patients-quick-${l}`}>{l}</button>)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex flex-wrap gap-1.5">
            {(["all", "physiotherapy", "prosthetic", "medical_support"] as const).map((d) => (
              <button key={d} type="button" className={chip(q.department === d)} onClick={() => change({ department: d })} data-testid={`new-patients-department-${d}`}>{d === "all" ? "كل الأقسام" : NEW_PATIENT_DEPARTMENTS[d]}</button>))}
          </span>
          <span className="flex flex-wrap gap-1.5">
            {(["all", "morning", "evening"] as const).map((s) => (
              <button key={s} type="button" className={chip(q.shift === s)} onClick={() => change({ shift: s })} data-testid={`new-patients-shift-${s}`}>{s === "all" ? "كل الأوقات" : SHIFT_LABELS[s]}</button>))}
          </span>
        </div>
        {inputError && <p className="text-sm text-rose-700" data-testid="new-patients-input-error">{inputError}</p>}
      </Card>

      {report.isLoading ? <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}</div>
        : report.isError ? <Card className="p-6 text-center text-rose-700" data-testid="new-patients-error">{(report.error as Error)?.message}</Card>
        : data && (
          <>
            <div className="grid grid-cols-3 rounded-xl border bg-card overflow-hidden" data-testid="new-patients-totals">
              {totals.map(([l, n, tone, st]) => (
                <button key={st} type="button" onClick={() => change({ started: st })} data-testid={`new-patients-total-${st}`}
                  className={cn("px-3 md:px-4 py-2 text-right border-s first:border-s-0 hover:bg-muted/50", q.started === st && "bg-muted")}>
                  <b className={cn("block text-2xl tabular-nums", tone)}>{n}</b><span className="text-sm text-muted-foreground">{l}</span>
                </button>))}
            </div>
            <div className="flex flex-wrap gap-2 text-sm" data-testid="new-patients-breakdown">
              {(["morning", "evening"] as const).map((s) => (
                <span key={s} className="rounded-lg border bg-card px-3 py-1.5" data-testid={`new-patients-count-${s}`}>{SHIFT_LABELS[s]} <b>{data.counts.byShift[s].total}</b> · باشر منهم <b className="text-emerald-700">{data.counts.byShift[s].started}</b></span>))}
              {data.counts.byDepartment.map((d) => (
                <span key={d.department} className="rounded-lg border bg-card px-3 py-1.5" data-testid={`new-patients-count-${d.department}`}>{NEW_PATIENT_DEPARTMENTS[d.department]} <b>{d.total}</b> · باشر منهم <b className="text-emerald-700">{d.started}</b></span>))}
              {data.byBranch.length > 1 && data.byBranch.map((b) => (
                <span key={b.branchId ?? 0} className="rounded-lg border bg-card px-3 py-1.5 flex items-center gap-1.5"><BranchChip name={b.branchName} /><b>{b.total}</b> · باشر منهم <b className="text-emerald-700">{b.started}</b></span>))}
            </div>
            {data.counts.total > 0 && <SourceTable data={data} onPaidOver={(n) => change({ paidOver: n })} />}
            {(data.counts.startedUnpaid ?? 0) > 0 && <p className="text-sm text-slate-600" data-testid="new-patients-unpaid">ممّن باشروا: {data.counts.startedUnpaid} لم يدفعوا شيئاً بعد.</p>}
            {data.counts.boughtNotAttended > 0 && <p className="text-sm text-slate-600" data-testid="new-patients-bought">ممّن لم يباشروا: {data.counts.boughtNotAttended} سُجّلت لهم جلساتُ علاجٍ طبيعي ولم يحضروها بعد.</p>}
            <p className="text-sm text-slate-600" data-testid="new-patients-rule"><b>{data.title}.</b> {data.rule}</p>
            {filter && <p className="text-sm font-bold text-slate-700" data-testid="new-patients-filter">المعروض: {filter} ({data.rows.length})</p>}

            {data.rows.length === 0 ? <Card className="p-6 text-center text-muted-foreground" data-testid="new-patients-empty">لا مرضى بهذا الاختيار.</Card> : (
              <Card className="overflow-hidden">
                <div className="md:hidden flex items-center gap-2 p-2 border-b">
                  <span className="text-sm text-muted-foreground">الترتيب</span>
                  <Select value={q.sort} onValueChange={(v) => change({ sort: v })}>
                    <SelectTrigger className="flex-1" data-testid="new-patients-sort-select"><SelectValue /></SelectTrigger>
                    <SelectContent>{NEW_PATIENT_SORTS.filter((s) => s !== "paid" || data.seesMoney).map((s) => <SelectItem key={s} value={s}>{NEW_PATIENT_SORT_LABELS[s]}</SelectItem>)}</SelectContent>
                  </Select>
                  <Button variant="outline" size="icon" aria-label="عكس الترتيب" onClick={() => change({ dir: q.dir === "asc" ? "desc" : "asc" })}>{q.dir === "asc" ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />}</Button>
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm" data-testid="new-patients-table">
                    <thead className="bg-muted/50"><tr>
                      <Th>#</Th><Th s="name">المريض</Th><Th s="branch">الفرع</Th><Th s="registered">التسجيل</Th><Th>الساعة</Th><Th>القسم</Th><Th>المصدر</Th><Th s="started">باشر؟</Th>{data.seesMoney && <Th s="paid">دفع (د.ع)</Th>}
                    </tr></thead>
                    <tbody>{data.rows.map((r, i) => (
                      <tr key={r.patientId} className="border-t hover:bg-muted/30 align-top" data-testid={`new-patients-row-${r.patientId}`}>
                        <td className="px-3 py-2 text-muted-foreground tabular-nums">{i + 1}</td>
                        <td className="px-3 py-2"><a href={`/patients/${r.patientId}`} className="font-bold hover:underline">{r.name}</a> <bdi dir="ltr" className="text-xs text-muted-foreground">{r.patientCode}</bdi></td>
                        <td className="px-3 py-2">{r.branchName && <BranchChip name={r.branchName} />}</td>
                        <td className="px-3 py-2"><Day d={r.registeredDay} /></td>
                        <td className="px-3 py-2"><Time r={r} /> <span className="text-xs text-muted-foreground">{SHIFT_LABELS[r.shift]}</span></td>
                        <td className="px-3 py-2">{departmentNames(r)}</td>
                        <td className="px-3 py-2">{sourceText(r)}</td>
                        <td className="px-3 py-2"><StartChip started={r.started} /><StartDetail r={r} /></td>
                        {data.seesMoney && <td className="px-3 py-2 font-bold tabular-nums whitespace-nowrap">{formatNumber(r.paid ?? 0)}{paidSessionsText(r) && <span className="block text-xs font-normal text-slate-600">{paidSessionsText(r)}</span>}</td>}
                      </tr>))}</tbody>
                    {data.seesMoney && <tfoot><tr className="border-t bg-muted/50 font-bold"><td colSpan={8} className="px-3 py-2">مجموع ما دفعه المعروضون</td><td className="px-3 py-2 tabular-nums whitespace-nowrap" data-testid="new-patients-paid-sum">{formatNumber(data.paidSum ?? 0)}</td></tr></tfoot>}
                  </table>
                </div>
                <div className="md:hidden divide-y">
                  {data.rows.map((r) => (
                    <div key={r.patientId} className="p-3 space-y-1.5" data-testid={`new-patients-card-${r.patientId}`}>
                      <div className="flex items-start gap-2"><a href={`/patients/${r.patientId}`} className="font-bold flex-1 min-w-0">{r.name}</a><StartChip started={r.started} /></div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><bdi dir="ltr">{r.patientCode}</bdi>{r.branchName && <BranchChip name={r.branchName} />}<span>{departmentNames(r)}</span><span>المصدر: {sourceText(r)}</span></div>
                      <StartDetail r={r} />
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        <div><span className="block text-xs text-muted-foreground">سُجّل</span><Day d={r.registeredDay} /> <Time r={r} /></div>
                        {data.seesMoney && <div><span className="block text-xs text-muted-foreground">دفع (د.ع)</span><b className="tabular-nums">{formatNumber(r.paid ?? 0)}</b>{paidSessionsText(r) && <span className="block text-xs text-slate-600">{paidSessionsText(r)}</span>}</div>}
                      </div>
                    </div>))}
                  {data.seesMoney && <div className="p-3 flex justify-between font-bold bg-muted/50"><span>مجموع ما دفعه المعروضون</span><span className="tabular-nums">{formatNumber(data.paidSum ?? 0)}</span></div>}
                </div>
              </Card>
            )}
          </>
        )}
    </div>
  );
}
