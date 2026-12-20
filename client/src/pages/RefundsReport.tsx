// «المسترجع للمرضى» (§4.kd — طلبُ المالك ٢٠٢٦-١٢-٢٠): كلُّ مبلغٍ رُدّ لمريضٍ بالفترة والفرع، مصنَّفاً بالتاريخ ومجموعُ كلّ يومٍ والكلّ.
// الأسطرُ والمجاميعُ من الخادم (`GET /api/reports/patient-refunds`) — لا حسابَ هنا؛ وExcel من الأسطر نفسِها.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Undo2, FileSpreadsheet } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import { useBranchSession } from "@/components/BranchGate";
import { BranchChip } from "@/components/BranchChip";
import { formatTimeIraq, getTodayIraq, cn } from "@/lib/utils";
import type { Branch } from "@shared/schema";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { REFUND_CASE_LABELS } from "@shared/patient_refunds";
import {
  REFUNDS_REPORT_API, REFUNDS_REPORT_TITLE, REFUND_SOURCE_LABELS, refundsRangeError,
  type RefundReport, type RefundReportRow,
} from "@shared/refunds_report";

const money = (n: number) => `${(n || 0).toLocaleString("en-US")} د.ع`;
const WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const dayLabel = (ymd: string) => `${WEEKDAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()]} ${ymd.split("-").reverse().join("/")}`;
const monthStart = (ymd: string) => `${ymd.slice(0, 8)}01`;
const prevMonth = (ymd: string) => {
  const d = new Date(`${monthStart(ymd)}T00:00:00Z`);
  d.setUTCDate(0);
  const end = d.toISOString().slice(0, 10);
  return { from: monthStart(end), to: end };
};

const SOURCE_TONE: Record<string, string> = {
  request: "bg-rose-50 text-rose-700",
  reversal: "bg-amber-50 text-amber-700",
  other: "bg-slate-100 text-slate-600",
};

function RefundLine({ r, showBranch }: { r: RefundReportRow; showBranch: boolean }) {
  return (
    <div className="flex flex-col md:flex-row md:items-start gap-1 md:gap-3 px-3 py-2.5 border-t first:border-t-0" data-testid={`refund-row-${r.paymentId}`}>
      <div className="flex-1 min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <a href={`/patients/${r.patientId}`} className="font-bold text-slate-900 hover:underline" data-testid="refund-row-name">{r.patientName ?? "—"}</a>
          {r.patientCode && <span className="text-xs text-muted-foreground">{r.patientCode}</span>}
          {r.caseType && <span className="text-xs rounded-full px-2 py-0.5 bg-teal-50 text-teal-700">{REFUND_CASE_LABELS[r.caseType] ?? r.caseType}</span>}
          <span className={cn("text-xs font-bold rounded-full px-2 py-0.5", SOURCE_TONE[r.source])}>
            {REFUND_SOURCE_LABELS[r.source]}{r.requestId ? ` · سند ${r.requestId}` : ""}
          </span>
          {showBranch && r.branchName && <BranchChip name={r.branchName} />}
        </div>
        <div className="text-sm text-slate-700 break-words">
          {r.reason ? <b>{r.reason}: </b> : null}{r.detail || "—"}
        </div>
        <div className="text-xs text-muted-foreground">
          {[r.at ? formatTimeIraq(r.at) : null, r.requestedBy ? `طلبه ${r.requestedBy}` : null, r.decidedBy ? `اعتمده ${r.decidedBy}` : null]
            .filter(Boolean).join(" · ")}
        </div>
      </div>
      <b className="text-rose-700 tabular-nums text-base md:text-lg whitespace-nowrap" data-testid="refund-row-amount">{money(r.amount)}</b>
    </div>
  );
}

export default function RefundsReport() {
  const branchSession = useBranchSession();
  const isAdmin = !!branchSession?.isAdmin;
  const today = getTodayIraq();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [adminBranch, setAdminBranch] = useState<string>("0");

  const { data: branches } = useQuery<Branch[]>({ queryKey: ["/api/branches"], enabled: isAdmin });
  const rangeError = refundsRangeError(from, to);
  const branchId = isAdmin ? adminBranch : "0";
  const { data, isLoading, isError, error } = useQuery<RefundReport>({
    queryKey: [REFUNDS_REPORT_API, { from, to, branchId }],
    enabled: !rangeError,
    queryFn: async () => {
      const qs = new URLSearchParams({ from, to });
      if (branchId !== "0") qs.set("branchId", branchId);
      const res = await fetch(`${REFUNDS_REPORT_API}?${qs}`, { credentials: "include" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.message || "تعذّر تحميل المسترجع للمرضى");
      return j;
    },
  });

  const rows = data?.rows ?? [];
  const showBranch = isAdmin && branchId === "0";
  const days = useMemo(() => (data?.byDay ?? []).map((d) => ({ ...d, rows: rows.filter((r) => r.day === d.day) })), [data, rows]);
  const scopeName = isAdmin ? (branchId === "0" ? "كل الفروع" : sortBranchesForDisplay(branches ?? []).find((b) => String(b.id) === branchId)?.name ?? "")
    : (branchSession?.branchName ?? "");

  const setRange = (f: string, t: string) => { setFrom(f); setTo(t); };
  const pm = prevMonth(today);
  const quick: [string, string, string][] = [
    ["اليوم", today, today],
    ["هذا الشهر", monthStart(today), today],
    ["الشهر الماضي", pm.from, pm.to],
    ["هذه السنة", `${today.slice(0, 4)}-01-01`, today],
  ];

  const exportExcel = async () => {
    const XLSX = await import("xlsx");
    const head = ["التاريخ", "الساعة", "الفرع", "المريض", "الرمز", "القسم", "المصدر", "السبب والتفصيل", "طلبه", "اعتمده", "المبلغ"];
    const body = rows.map((r) => [
      r.day, r.at ? formatTimeIraq(r.at) : "", r.branchName ?? "", r.patientName ?? "", r.patientCode ?? "",
      r.caseType ? REFUND_CASE_LABELS[r.caseType] ?? r.caseType : "",
      `${REFUND_SOURCE_LABELS[r.source]}${r.requestId ? ` (سند ${r.requestId})` : ""}`,
      `${r.reason ? `${r.reason}: ` : ""}${r.detail}`, r.requestedBy ?? "", r.decidedBy ?? "", r.amount,
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body, [], ["المجموع", "", "", "", "", "", "", "", "", "", data?.total ?? 0]]), "المسترجع");
    XLSX.writeFile(wb, `refunds_${from}_${to}.xlsx`);
  };

  return (
    <div className="space-y-3" data-testid="page-refunds-report">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2">
          <div className="w-10 h-10 rounded-xl bg-rose-50 flex items-center justify-center"><Undo2 className="w-5 h-5 text-rose-700" /></div>
          <h1 className="text-xl md:text-2xl font-display font-bold text-slate-900" data-testid="text-page-title">{REFUNDS_REPORT_TITLE}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto md:ms-auto">
          {isAdmin ? (
            <Select value={adminBranch} onValueChange={setAdminBranch}>
              <SelectTrigger className="w-full md:w-48" data-testid="refunds-branch"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="0">كل الفروع</SelectItem>
                {sortBranchesForDisplay(branches ?? []).map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : branchSession?.branchName ? <BranchChip name={branchSession.branchName} /> : null}
          <span className="flex items-center gap-1.5">
            <span className="text-sm text-muted-foreground w-6">من</span>
            <DatePickerIraq value={from} onChange={setFrom} data-testid="refunds-from" />
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-sm text-muted-foreground w-6">إلى</span>
            <DatePickerIraq value={to} onChange={(v) => setTo(v > today ? today : v)} data-testid="refunds-to" />
          </span>
          <Button onClick={exportExcel} disabled={!rows.length} data-testid="refunds-excel"><FileSpreadsheet className="w-4 h-4 me-1" />Excel</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {quick.map(([l, f, t]) => (
          <button key={l} type="button" onClick={() => setRange(f, t)} data-testid={`refunds-quick-${l}`}
            className={cn("text-sm rounded-full border px-3 py-1 transition-colors",
              from === f && to === t ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted")}>{l}</button>
        ))}
      </div>

      {rangeError ? (
        <Card className="p-4 text-center text-rose-700" data-testid="refunds-range-error">{rangeError}</Card>
      ) : isLoading ? (
        <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}</div>
      ) : isError ? (
        <Card className="p-6 text-center text-rose-700">{(error as Error)?.message}</Card>
      ) : data && (
        <>
          <div className="flex flex-wrap rounded-xl border bg-card overflow-hidden" data-testid="refunds-totals">
            <div className="flex-1 min-w-[50%] md:min-w-[160px] px-4 py-2">
              <b className="block text-lg tabular-nums text-rose-700" data-testid="refunds-total">{money(data.total)}</b>
              <span className="text-xs text-muted-foreground">مجموع المسترجع · {scopeName}</span>
            </div>
            <div className="flex-1 min-w-[50%] md:min-w-[120px] px-4 py-2 border-s">
              <b className="block text-lg tabular-nums" data-testid="refunds-count">{data.count}</b>
              <span className="text-xs text-muted-foreground">عملية استرجاع</span>
            </div>
            {showBranch && data.byBranch.map((b) => (
              <div key={b.branchId} className="flex-1 min-w-[50%] md:min-w-[140px] px-4 py-2 border-s border-t md:border-t-0">
                <b className="block tabular-nums">{money(b.total)}</b>
                <span className="text-xs text-muted-foreground">{b.branchName} ({b.count})</span>
              </div>
            ))}
          </div>

          {rows.length === 0 ? (
            <Card className="p-6 text-center text-muted-foreground" data-testid="refunds-empty">لا يوجد مبلغٌ مسترجع في هذه الفترة.</Card>
          ) : days.map((d) => (
            <Card key={d.day} className="overflow-hidden" data-testid={`refunds-day-${d.day}`}>
              <div className="flex items-center gap-2 px-3 py-2 bg-muted/50 border-b">
                <b className="text-sm">{dayLabel(d.day)}</b>
                <span className="text-xs text-muted-foreground">{d.count} عملية</span>
                <b className="ms-auto text-sm text-rose-700 tabular-nums">{money(d.total)}</b>
              </div>
              {d.rows.map((r) => <RefundLine key={r.paymentId} r={r} showBranch={showBranch} />)}
            </Card>
          ))}
        </>
      )}
    </div>
  );
}
