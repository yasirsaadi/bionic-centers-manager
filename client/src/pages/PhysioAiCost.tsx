// **«تكلفة Bionic AI»** (§4.he — C5 وC6، للمسؤول وحده): مجموعُ الشهر بتوقيت بغداد والحدُّ الشهريّ الذي يضعه المالك (افتراضُه ١٨٠ دولاراً — بلوغُه يردّ بدءَ
// وظيفةٍ جديدة لغيره)، وعددُ الوظائف ومتوسّطُ الخطّة المكتملة، وصفٌّ لكلّ وظيفة (التاريخ · النوع · الحال · رمزُ الملفّ · الدولار · الرموز · البحث)؛
// و**«أعِد التجربة بالإعدادات الحالية»**: تجربةٌ على المعاينة نفسِها بلا خطّةٍ ولا نسخةٍ ولا كتابةٍ ولا تنبيه، ونتيجتُها جنباً إلى جنب مع الأصل.
// الأرقامُ من الخادم (`cost_usd` يُجمع بعد كلّ جولة — والمنتهيةُ قبل النشر تقديرٌ معلَّم «≈»). والأسعارُ في `shared/ai_pricing.ts`.
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, ChevronLeft, Coins, FlaskConical, RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { cn, formatDateIraq, formatTimeIraq } from "@/lib/utils";
import { JOB_ERROR_TEXTS, JOB_STATUS_LABELS, isActiveJobStatus, type JobStatus } from "@shared/physio_agent";
import { V2_DEVICE_NAMES } from "@shared/physio_exam_v2";
import { AI_COST_KEY, baghdadMonthNow, draftFetch, kTokens, shiftMonth, usd } from "@/lib/exam_draft";

interface CostRow {
  jobId: number; at: string; kind: string; trigger: string; status: JobStatus; errorCode: string | null; patientCode: string | null;
  examId: number | null; draftId: number | null; baseJobId: number | null; usd: number; estimated: boolean;
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number }; web: { searches: number; fetches: number }; turns: number;
}
interface CostReport { month: string; capUsd: number; totalUsd: number; jobs: number; finishedPlans: number; avgPerPlanUsd: number | null; capReached: boolean; rows: CostRow[] }
interface Outcome { outcome: string; textAr?: string | null; questions?: (string | null)[]; code?: string | null;
  plan?: { mode: string | null; protocolId: number | null; protocolTitleAr?: string | null; protocolCode?: string | null; totalSessions: number | null; sessionsPerWeek: number | null; devices: string[] } | null }
interface CompareItem { jobId: number; kind: string; status: JobStatus; at: string; examId: number | null; sameExamContent: boolean | null; outcome: Outcome;
  usd: number; estimated: boolean; tokens: CostRow["tokens"]; web: CostRow["web"]; turns: number }

const MONTHS_AR = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
const monthLabel = (m: string) => { const [y, mm] = m.split("-").map(Number); return `${MONTHS_AR[mm - 1]} ${y}`; };
const KIND_AR: Record<string, string> = { write: "كتابة خطّة", revise: "تعديل", eval: "تجربة" };
const TRIGGER_AR: Record<string, string> = {
  draft: "من الاستمارة", draft_adopted: "تبنّي اقتراح الاستمارة (بلا نموذج)", manual: "من بطاقة المعاينة", exam_signed: "بعد التوقيع",
  red_flag_approved: "بعد اعتماد العلامة", exam_revised: "بعد تعديل المعاينة", reconcile: "المصالِح", approver_return: "أعِده إلى Bionic AI",
  approver_request: "طلبُ تعديل", eval: "تجربة الإعدادات",
};
const OUTCOME_AR: Record<string, string> = { plan: "خطّة", declined: "رفض أن يكتب", new_finding: "وجد ما لم تسجّله المعاينة", questions: "سأل أسئلة", failed: "أخفق" };

function OutcomeView({ o }: { o: Outcome }) {
  return (
    <div className="text-sm space-y-1" data-testid="eval-outcome" data-outcome={o.outcome}>
      <div className="font-bold">{OUTCOME_AR[o.outcome] ?? JOB_STATUS_LABELS[o.outcome as JobStatus] ?? o.outcome}</div>
      {o.textAr && <p className="m-0 text-xs text-slate-800" dir="auto">{o.textAr}</p>}
      {o.questions && o.questions.length > 0 && <ul className="m-0 ps-4 list-disc text-xs">{o.questions.filter(Boolean).map((q, i) => <li key={i} dir="auto">{q}</li>)}</ul>}
      {o.code && <p className="m-0 text-xs text-red-800">{JOB_ERROR_TEXTS[o.code] ?? o.code}</p>}
      {o.plan && (
        <div className="text-xs space-y-0.5">
          <div><span className="text-slate-600">البروتوكول: </span><b dir="auto">{o.plan.mode === "out_of_library" ? "خارج المكتبة" : o.plan.protocolTitleAr ?? (o.plan.protocolId ? `#${o.plan.protocolId}` : "—")}</b></div>
          {o.plan.totalSessions !== null && <div><span className="text-slate-600">الجرعة: </span><b>{o.plan.totalSessions} جلسة{o.plan.sessionsPerWeek ? ` × ${o.plan.sessionsPerWeek} في الأسبوع` : ""}</b></div>}
          {o.plan.devices.length > 0 && <div><span className="text-slate-600">الأجهزة: </span>{o.plan.devices.map((d) => V2_DEVICE_NAMES[d] ?? d).join("، ")}</div>}
        </div>
      )}
    </div>
  );
}
function CostLine({ x }: { x: Pick<CompareItem, "usd" | "estimated" | "tokens" | "web" | "turns"> }) {
  return (
    <div className="text-xs text-slate-700 space-y-0.5">
      <div><b className="text-base text-slate-900" dir="ltr">{x.estimated ? "≈" : ""}{usd(x.usd)}</b></div>
      <div dir="ltr" className="text-left">in {kTokens(x.tokens.in)} · out {kTokens(x.tokens.out)} · cache {kTokens(x.tokens.cacheRead)}/{kTokens(x.tokens.cacheWrite)}</div>
      <div>بحث {x.web.searches} · صفحات {x.web.fetches} · جولات {x.turns}</div>
    </div>
  );
}

/** **المقارنة جنباً إلى جنب** — الأصلُ ثمّ كلُّ تجربة. */
function CompareDialog({ jobId, onClose }: { jobId: number | null; onClose: () => void }) {
  const q = useQuery<{ original: CompareItem; evals: CompareItem[] }>({
    queryKey: [`/api/physio/opus-jobs/${jobId}/eval-compare`],
    queryFn: () => draftFetch(`/api/physio/opus-jobs/${jobId}/eval-compare`, "GET"),
    enabled: jobId !== null,
  });
  const items = q.data ? [q.data.original, ...q.data.evals] : [];
  return (
    <Dialog open={jobId !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-5xl max-h-[90vh] overflow-y-auto overflow-x-hidden" dir="rtl" data-testid="dialog-eval-compare">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-10"><FlaskConical className="w-5 h-5 text-violet-700" /> الأصلُ والتجارب بالإعدادات الحالية</DialogTitle>
        </DialogHeader>
        <p className="m-0 text-xs text-slate-600">التجربةُ لا تكتب خطّةً ولا نسخةً ولا شيئاً في المعاينة ولا تنبّه أحداً — وتُحسب في الكلفة.</p>
        {q.isLoading ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p> : (
          <div className={cn("grid gap-3 grid-cols-1", items.length > 1 && "md:grid-cols-2", items.length > 2 && "lg:grid-cols-3")}>
            {items.map((x, i) => (
              <Card key={x.jobId} className={cn("p-3 space-y-2 min-w-0", i === 0 ? "border-slate-300" : "border-violet-300 bg-violet-50/40")} data-testid={`eval-col-${x.jobId}`}>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <b className="text-sm">{i === 0 ? "الأصل" : `تجربة ${i}`} <span className="text-xs font-normal text-slate-500" dir="ltr">#{x.jobId}</span></b>
                  <span className="text-[11px] text-slate-600">{formatDateIraq(x.at)} {formatTimeIraq(x.at)}</span>
                </div>
                {isActiveJobStatus(x.status) ? <p className="m-0 text-sm text-violet-800" data-testid="eval-running">{JOB_STATUS_LABELS[x.status]}…</p> : <OutcomeView o={x.outcome} />}
                <CostLine x={x} />
                {i > 0 && x.sameExamContent === false && <p className="m-0 text-[11px] text-amber-800">تغيّرت المعاينةُ بعد الأصل — المقارنةُ ليست على المحتوى نفسِه.</p>}
              </Card>
            ))}
          </div>
        )}
        <div><Button size="sm" variant="outline" className="gap-1" onClick={() => q.refetch()} data-testid="button-eval-refresh"><RefreshCw className="w-4 h-4" /> تحديث</Button></div>
      </DialogContent>
    </Dialog>
  );
}

export default function PhysioAiCost() {
  const session = useBranchSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [month, setMonth] = useState(baghdadMonthNow());
  const [capInput, setCapInput] = useState("");
  const initialCompare = useMemo(() => {
    if (typeof window === "undefined") return null;
    const n = Number(new URLSearchParams(window.location.search).get("compare"));
    return Number.isInteger(n) && n > 0 ? n : null;
  }, []);
  const [compareId, setCompareId] = useState<number | null>(initialCompare);
  const q = useQuery<CostReport>({ queryKey: AI_COST_KEY(month), queryFn: () => draftFetch<CostReport>(`/api/physio/ai-cost?month=${month}`, "GET"), enabled: Boolean(session?.isAdmin) });
  useEffect(() => { if (q.data && capInput === "") setCapInput(String(q.data.capUsd)); }, [q.data]);
  const saveCap = useMutation({
    mutationFn: () => draftFetch<{ capUsd: number }>("/api/physio/ai-cost/cap", "PUT", { capUsd: Number(capInput.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace("٫", ".")) }),
    onSuccess: (r) => { setCapInput(String(r.capUsd)); qc.invalidateQueries({ queryKey: AI_COST_KEY(month) }); toast({ title: "حُفظ الحدّ الشهريّ", description: usd(r.capUsd) }); },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  const evalRun = useMutation({
    mutationFn: (jobId: number) => draftFetch<{ job: { id: number } }>(`/api/physio/opus-jobs/${jobId}/eval`, "POST", {}),
    onSuccess: (r, jobId) => { qc.invalidateQueries({ queryKey: AI_COST_KEY(month) }); toast({ title: "بدأت التجربة", description: "لا خطّةَ ولا كتابة — النتيجةُ هنا حين تنتهي." }); setCompareId(r.job.id ?? jobId); },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });

  if (!session?.isAdmin) return <Card className="p-4 text-sm text-muted-foreground m-4" data-testid="ai-cost-admin-only">للمسؤول وحده.</Card>;
  const r = q.data;
  const pct = r ? Math.min(100, Math.round((r.totalUsd / Math.max(r.capUsd, 0.01)) * 100)) : 0;
  const isCurrent = month === baghdadMonthNow();
  return (
    <div className="space-y-4 max-w-5xl mx-auto" dir="rtl" data-testid="page-ai-cost">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold flex items-center gap-2"><Coins className="w-5 h-5 text-amber-600" /> تكلفة Bionic AI</h1>
        <div className="flex items-center gap-1" data-testid="ai-cost-month">
          <Button size="icon" variant="outline" className="h-8 w-8" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="الشهر السابق"><ChevronRight className="w-4 h-4" /></Button>
          <span className="text-sm font-semibold min-w-[8.5rem] text-center">{monthLabel(month)}</span>
          <Button size="icon" variant="outline" className="h-8 w-8" disabled={isCurrent} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="الشهر التالي"><ChevronLeft className="w-4 h-4" /></Button>
        </div>
      </div>

      {q.isLoading || !r ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Card className="p-3 col-span-2 md:col-span-1" data-testid="ai-cost-total">
              <div className="text-xs text-slate-600">مجموع الشهر</div>
              <div className="text-2xl font-bold" dir="ltr">{usd(r.totalUsd)}</div>
              <div className="mt-1 h-2 rounded bg-slate-100 overflow-hidden"><div className={cn("h-full", pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-emerald-600")} style={{ width: `${pct}%` }} /></div>
              <div className="text-[11px] text-slate-600 mt-0.5">{pct}٪ من الحدّ {usd(r.capUsd)}</div>
            </Card>
            <Card className="p-3"><div className="text-xs text-slate-600">الوظائف</div><div className="text-2xl font-bold">{r.jobs}</div></Card>
            <Card className="p-3"><div className="text-xs text-slate-600">خططٌ اكتملت</div><div className="text-2xl font-bold">{r.finishedPlans}</div></Card>
            <Card className="p-3"><div className="text-xs text-slate-600">متوسّط الخطّة</div><div className="text-2xl font-bold" dir="ltr">{usd(r.avgPerPlanUsd)}</div></Card>
          </div>
          {r.capReached && (
            <p role="alert" className="m-0 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900" data-testid="ai-cost-cap-reached">
              بلغت كلفةُ Bionic AI هذا الشهر الحدَّ — لا يبدأ غيرُك وظيفةً جديدة حتى أوّل الشهر أو ترفع الحدّ. وأنت تبدأ.
            </p>
          )}
          <Card className="p-3 flex flex-wrap items-end gap-2" data-testid="ai-cost-cap">
            <div className="flex flex-col gap-1">
              <label className="text-sm font-semibold" htmlFor="ai-cap">الحدُّ الشهريّ (دولار)</label>
              <Input id="ai-cap" className="w-32" dir="ltr" inputMode="decimal" value={capInput} onChange={(e) => setCapInput(e.target.value)} data-testid="input-ai-cap" />
            </div>
            <Button size="sm" disabled={saveCap.isPending} onClick={() => saveCap.mutate()} data-testid="button-save-ai-cap">حفظ الحدّ</Button>
            <p className="m-0 text-xs text-slate-600 basis-full">عند بلوغه: لا يبدأ غيرُك وظيفةً جديدة، وتصلك رسالةٌ عند ٨٠٪ و١٠٠٪ مرّةً في الشهر. والرصيدُ المدفوع مقدّماً في حساب Anthropic شيءٌ آخر — نفادُه يوقف Bionic AI لكلّ أحد.</p>
          </Card>

          <div className="space-y-2" data-testid="ai-cost-rows">
            {r.rows.length === 0 && <Card className="p-4 text-sm text-muted-foreground">لا وظائفَ في هذا الشهر.</Card>}
            {r.rows.map((x) => {
              const canEval = x.kind !== "eval" && (x.examId !== null || x.draftId !== null) && !isActiveJobStatus(x.status);
              return (
                <Card key={x.jobId} className={cn("p-3 min-w-0 flex flex-col md:flex-row md:items-center gap-2 md:gap-4", x.kind === "eval" && "border-violet-300 bg-violet-50/40")} data-testid={`ai-cost-row-${x.jobId}`}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <b dir="ltr">#{x.jobId}</b>
                      <span className="font-semibold">{KIND_AR[x.kind] ?? x.kind}</span>
                      <span className="text-xs text-slate-600">{TRIGGER_AR[x.trigger] ?? x.trigger}</span>
                      <span className={cn("rounded-full px-2 py-0.5 text-[11px]", x.status === "succeeded" ? "bg-emerald-100 text-emerald-800" : x.status === "failed" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700")}>
                        {JOB_STATUS_LABELS[x.status] ?? x.status}</span>
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap gap-x-3">
                      <span>{formatDateIraq(x.at)} {formatTimeIraq(x.at)}</span>
                      {x.patientCode && <span>الملف <b dir="ltr">{x.patientCode}</b></span>}
                      {x.errorCode && <span className="text-red-800">{JOB_ERROR_TEXTS[x.errorCode] ?? x.errorCode}</span>}
                    </div>
                  </div>
                  <div className="md:w-56 shrink-0"><CostLine x={x} /></div>
                  <div className="flex flex-wrap gap-1 md:w-48 shrink-0">
                    {canEval && (
                      <Button size="sm" variant="outline" className="h-8 text-xs gap-1 border-violet-300 text-violet-800" disabled={evalRun.isPending}
                        onClick={() => evalRun.mutate(x.jobId)} data-testid={`button-eval-${x.jobId}`}>
                        <FlaskConical className="w-3.5 h-3.5" /> أعِد التجربة بالإعدادات الحالية</Button>
                    )}
                    {(x.kind === "eval" || r.rows.some((y) => y.baseJobId === x.jobId)) && (
                      <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setCompareId(x.kind === "eval" && x.baseJobId ? x.baseJobId : x.jobId)}
                        data-testid={`button-compare-${x.jobId}`}>قارِن</Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-500">«≈» تقديرٌ لوظيفةٍ انتهت قبل حفظ الكلفة بعد كلّ جولة. والأسعار: إدخال ٤ · إخراج ٢٠ · قراءةُ المخزَّن ٠٫٢٠ · كتابتُه ٥ (٥ دقائق) أو ٨ (ساعة) دولارات لكلّ مليون رمز، والبحثُ ١٠ لكلّ ألف. <Link href="/physio/approvals" className="underline">اعتمادات العلاج الطبيعي</Link></p>
        </>
      )}
      <CompareDialog jobId={compareId} onClose={() => setCompareId(null)} />
    </div>
  );
}
