// **«تكلفة Bionic AI»** (§4.he — C5 وC6، للمسؤول وحده): مجموعُ الدورة الشهرية بتوقيت بغداد (تبدأ يومَ يضبطه المالك، الافتراضُ ٤ — التكملة ٢) والحدُّ الشهريّ الذي يضعه المالك (افتراضُه ١٨٠ دولاراً — بلوغُه يردّ بدءَ
// وظيفةٍ جديدة لغيره)، وعددُ الوظائف ومتوسّطُ الخطّة المكتملة، وصفٌّ لكلّ وظيفة (التاريخ · النوع · الحال · رمزُ الملفّ · الدولار · الرموز · البحث)؛
// و**«أعِد التجربة بالإعدادات الحالية»**: تجربةٌ على المعاينة نفسِها بلا خطّةٍ ولا نسخةٍ ولا كتابةٍ ولا تنبيه، ونتيجتُها جنباً إلى جنب مع الأصل.
// الأرقامُ من الخادم (`cost_usd` يُجمع بعد كلّ جولة — والمنتهيةُ قبل النشر تقديرٌ معلَّم «≈»). والأسعارُ في `shared/ai_pricing.ts`.
import { durationText } from "@/lib/duration_minutes";
import { toEnglishDigits } from "@shared/digits";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, ChevronLeft, Coins, FlaskConical, RefreshCw, Timer, Zap } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { evalPrintHref } from "@/components/physio/EvalDetails";
import { cn, formatDateIraq, formatTimeIraq } from "@/lib/utils";
import { JOB_ERROR_TEXTS, JOB_STATUS_LABELS, isActiveJobStatus, jobOutcomeLabel, type JobStatus } from "@shared/physio_agent";
import { V2_DEVICE_NAMES } from "@shared/physio_exam_v2";
import { AI_COST_KEY, draftFetch, kTokens, shiftMonth, usd } from "@/lib/exam_draft";
import { AGENT_PATH_AR, FAST_PATH_TARGET_MS, LATENCY_MIN_FOR_MEDIAN, LATENCY_MIN_FOR_P95, type AgentPath, type LatencyStats } from "@shared/physio_fast_path";

interface CostRow {
  jobId: number; at: string; kind: string; trigger: string; status: JobStatus; errorCode: string | null; patientCode: string | null; patientId?: number | null; patientName?: string | null;
  examId: number | null; draftId: number | null; baseJobId: number | null; usd: number; estimated: boolean;
  /** §4.hz — المسارُ السريع (تجربةٌ وحدها) وزمنُ الوظيفة من طلبها إلى نهايتها. */ fastPath?: boolean; durationMs?: number | null;
  /** §4.ix — الطريق: «من المكتبة مباشرةً» أم «بحثٌ أعمق» (`agentPathOf`). */ path?: AgentPath | null;
  /** §4.iy — قُبلت بالبوّابات الحتمية وحدها بقصد («البروتوكول أوّلاً»). */ reviewSkipped?: boolean;
  /** أجزاءُ الزمن: المعالجةُ (نداءاتُ النموذج وخطواتُ الخادم) هي «المدّة»، والطابورُ وانتظارُ أجوبة الفاحص بخطٍّ أصغر. */
  processingMs?: number | null; queueMs?: number | null; waitingMs?: number | null;
  /** ما انتهت إليه (`plan` · `new_finding` · `questions` · `declined` · `failed` · `cancelled`) — والجاريةُ `null`. */
  outcome: string | null;
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number }; web: { searches: number; fetches: number }; turns: number;
}
interface CostReport { providerBlock?: { code: string; reason: string; since: string; until: string } | null; month: string; cycleDay: number; cycleStart: string; cycleEnd: string; currentCycle: string; capUsd: number; totalUsd: number; jobs: number; finishedPlans: number; avgPerPlanUsd: number | null; capReached: boolean; rows: CostRow[] }
interface Outcome { outcome: string; textAr?: string | null; questions?: (string | null)[]; code?: string | null;
  plan?: { mode: string | null; protocolId: number | null; protocolTitleAr?: string | null; protocolCode?: string | null; totalSessions: number | null; sessionsPerWeek: number | null; devices: string[] } | null }
interface CompareItem { jobId: number; kind: string; status: JobStatus; at: string; examId: number | null; sameExamContent: boolean | null; outcome: Outcome;
  usd: number; estimated: boolean; tokens: CostRow["tokens"]; web: CostRow["web"]; turns: number }

interface LatencyGroup { env: "deployed" | "local"; envAr: string; mode: "fast" | "matched" | "matched_reviewed" | "full"; simulated: boolean; modelLabel: string; total: LatencyStats; processing: LatencyStats;
  outcomes: Record<string, number>; exits: Record<string, number>; verdictAr?: string;
  recent?: { jobId: number; at: string; ms: number | null; outcome: string; code: string | null; patientName?: string | null }[];
  breakdown?: { writerModel: LatencyStats; writerFirstToken: LatencyStats; reviewModel: LatencyStats; gates: LatencyStats; server: LatencyStats } | null }
/** §4.ib — الوسيطُ بالثواني، و«—» دون حدّ العيّنة. */
const medSec = (s: LatencyStats): string => durationText(s.medianMs);
interface LatencyReport { targetMs: number; groups: LatencyGroup[]; unlabeled: number; window: number }

/** **زمنُ الخطّة** (§4.hz): لكلّ بيئةٍ ومسارٍ ونموذج سطرٌ مستقلّ — لا يُخلط المنشورُ بالمحلّيّ ولا Opus بالمزيّف، ولا وسيطَ ولا مئينَ دون عيّنته. */
function LatencyCard() {
  const q = useQuery<LatencyReport>({ queryKey: ["/api/physio/fast-path/latency"], queryFn: () => draftFetch<LatencyReport>("/api/physio/fast-path/latency", "GET") });
  const r = q.data;
  return (
    <Card className="p-3 space-y-2 min-w-0" data-testid="ai-latency">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm flex items-center gap-1.5"><Timer className="w-4 h-4 text-sky-700" /> زمنُ الخطّة — المسارُ السريع والكامل</b>
        <span className="rounded-full bg-amber-100 text-amber-900 px-2 py-0.5 text-[11px] font-semibold" data-testid="ai-latency-test-mode">وضعُ الاختبار</span>
      </div>
      <p className="m-0 text-xs text-slate-700">
        المسارُ السريع لخشونة الركبة وألمِ أسفل الظهر غير النوعيّ وحدهما: كاتبٌ واحد بلا بحثٍ ولا أسئلة على بروتوكول المكتبة، والبوّاباتُ الحتمية هي المراجع.
        <b> تجربةٌ لا تكتب خطّةً لمريض</b>، وحدودُ الأهلية تحتاج تحقّقَ سليم السريريّ قبل أيّ استعمال. الهدفُ <b>{durationText(r?.targetMs ?? FAST_PATH_TARGET_MS)}</b> للخطّة.
      </p>
      {!r ? <p className="m-0 text-xs text-muted-foreground">جارٍ التحميل…</p> : r.groups.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground" data-testid="ai-latency-empty">لا قياس بعد — اضغط «تجربة المسار السريع» على وظيفةٍ لمعاينة خشونة ركبة أو ألم ظهر، و«أعِد التجربة» للمقارنة بالكامل.</p>
      ) : (
        <ul className="m-0 p-0 list-none space-y-1.5" data-testid="ai-latency-table">
          {r.groups.map((g) => {
            const exits = Object.values(g.exits).reduce((a, b) => a + b, 0);
            const M = ({ label, v, unit }: { label: string; v: string | number; unit?: string }) => (
              <span className="whitespace-nowrap">{label} <b dir="auto">{v}</b>{unit ? ` ${unit}` : ""}</span>
            );
            const sec = (ms: number | null) => durationText(ms);
            return (
              <li key={`${g.env}-${g.mode}-${g.simulated}-${g.modelLabel}`} className={cn("rounded-md border px-2.5 py-1.5 min-w-0", g.simulated ? "border-slate-200 bg-slate-50 text-slate-600" : "border-sky-200 bg-sky-50/50")}
                data-testid={`ai-latency-${g.env}-${g.mode}${g.simulated ? "-sim" : ""}`}>
                <div className="text-xs font-semibold">{g.mode === "fast" ? "المسارُ السريع" : g.mode === "matched" ? "من المكتبة مباشرةً — بلا مراجعٍ ثانٍ" : g.mode === "matched_reviewed" ? "من المكتبة مباشرةً — مع المراجع الثاني" : "المسارُ الكامل"} — {g.envAr}{g.modelLabel ? ` · ${g.modelLabel}` : ""}{g.simulated ? " · نموذجٌ مزيّف لا يمثّل زمنَ Bionic AI الحقيقيّ" : ""}</div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                  <M label="خطط" v={g.total.n} />
                  <M label="الوسيط" v={sec(g.total.medianMs)} />
                  <M label="المئين 95" v={sec(g.total.p95Ms)} />
                  <M label="ضمن الهدف" v={g.total.n ? `${g.total.withinTarget}/${g.total.n}` : "—"} />
                  <M label="خروج" v={exits || "—"} />
                </div>
                {/*  §4.hz — **زمنُ كلّ تجربة وحدها** ثمّ **الحكمُ الإحصائيّ** في سطرٍ منفصل: تجربةٌ تحت الدقيقة لا تقول إنّ المسارَ يحقّق الهدف. */}
                {g.recent && g.recent.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1 text-[11px]" data-testid={`ai-latency-recent-${g.env}-${g.mode}${g.simulated ? "-sim" : ""}`}>
                    <span className="text-slate-600">كلُّ تجربة:</span>
                    {g.recent.map((t) => {
                      const cls = cn("rounded px-1.5 py-0.5 border", t.ms == null ? "border-slate-200 text-slate-500"
                        : t.ms <= 60_000 ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900");
                      const body = <>{t.patientName ? <span>{t.patientName} </span> : null}<span dir="ltr">#{t.jobId}</span> {t.ms == null ? (t.code ? (JOB_ERROR_TEXTS[t.code] ?? t.code).slice(0, 40) : t.outcome) : <b>{durationText(t.ms)}</b>}</>;
                      //  §4.hz التكملة ٤ — التجربةُ التي انتهت بخطّة تُفتح كاملةً للقراءة بوسم «تجربة — لا تُنفّذ».
                      return t.outcome === "plan" ? (
                        <a key={t.jobId} href={evalPrintHref(t.jobId)} target="_blank" rel="noopener noreferrer" className={cn(cls, "underline-offset-2 hover:underline")}
                          data-testid={`ai-latency-open-${t.jobId}`} title="اعرض المقترح كاملاً">{body} <span className="font-semibold">· اعرض المقترح</span></a>
                      ) : <span key={t.jobId} className={cls}>{body}</span>;
                    })}
                  </div>
                )}
                {g.breakdown && (
                  //  §4.ib — وسيطُ أجزاء الزمن للخطط التي حُفظ تفصيلُها (بعد الترحيل 223).
                  <div className="mt-1 text-[11px] text-slate-700" data-testid={`ai-latency-breakdown-${g.env}-${g.mode}${g.simulated ? "-sim" : ""}`}>
                    وسيطُ الأجزاء: الكاتب <b>{medSec(g.breakdown.writerModel)}</b> (أوّلُ رمز <b>{medSec(g.breakdown.writerFirstToken)}</b>) · المراجعةُ والتدقيق <b>{medSec(g.breakdown.reviewModel)}</b> · البوّابات <b>{medSec(g.breakdown.gates)}</b> · خطواتُ الخادم كلُّها <b>{medSec(g.breakdown.server)}</b>
                  </div>
                )}
                <div className="text-[11px] font-semibold text-slate-800 mt-1" data-testid={`ai-latency-verdict-${g.env}-${g.mode}${g.simulated ? "-sim" : ""}`}>
                  الحكم: {g.verdictAr ?? g.total.noteAr ?? ""}</div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="m-0 text-[11px] text-slate-600">الزمنُ من الطلب إلى النهاية لخطّةٍ اكتملت وحدها (الخروجُ يُعدّ ولا يدخل الزمن). لا وسيطَ دون {LATENCY_MIN_FOR_MEDIAN} خطط ولا مئينَ 95 دون {LATENCY_MIN_FOR_P95}.
        {r?.unlabeled ? ` وتجاربُ قبل هذا القياس بلا وسم بيئة: ${r.unlabeled} — لا تدخل رقماً.` : ""}</p>
    </Card>
  );
}

const MONTHS_AR = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
/** **الدورةُ بيومَيها** («٤ تشرين الثاني – ٣ كانون الأول ٢٠٢٦») — `end` أوّلُ يومٍ من الدورة التالية فيُعرض اليومُ قبله. */
const dayParts = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return { y, m, dd }; };
function cycleLabel(start: string, endExclusive: string): string {
  const a = dayParts(start);
  const e = new Date(Date.UTC(dayParts(endExclusive).y, dayParts(endExclusive).m - 1, dayParts(endExclusive).dd - 1));
  const b = { y: e.getUTCFullYear(), m: e.getUTCMonth() + 1, dd: e.getUTCDate() };
  const left = `${a.dd} ${MONTHS_AR[a.m - 1]}${a.y !== b.y ? ` ${a.y}` : ""}`;
  return `${left} – ${b.dd} ${MONTHS_AR[b.m - 1]} ${b.y}`;
}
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
function CompareDialog({ jobId, onClose, patientName }: { jobId: number | null; onClose: () => void; patientName?: string | null }) {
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
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-10"><FlaskConical className="w-5 h-5 text-violet-700" /> الأصلُ والتجارب بالإعدادات الحالية{patientName ? <span className="text-sm font-normal text-slate-700" data-testid="eval-compare-patient">— {patientName}</span> : null}</DialogTitle>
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
  //  `null` = الدورةُ الحاليّة (يحسبها الخادمُ بيوم البداية المضبوط)؛ والسهمان يتنقّلان بين الدورات بشهر بدايتها.
  const [month, setMonth] = useState<string | null>(null);
  const [capInput, setCapInput] = useState("");
  const [dayInput, setDayInput] = useState("");
  const initialCompare = useMemo(() => {
    if (typeof window === "undefined") return null;
    const n = Number(new URLSearchParams(window.location.search).get("compare"));
    return Number.isInteger(n) && n > 0 ? n : null;
  }, []);
  const [compareId, setCompareId] = useState<number | null>(initialCompare);
  const q = useQuery<CostReport>({ queryKey: AI_COST_KEY(month), queryFn: () => draftFetch<CostReport>(AI_COST_KEY(month)[0], "GET"), enabled: Boolean(session?.isAdmin) });
  useEffect(() => {
    if (q.data && capInput === "") setCapInput(String(q.data.capUsd));
    if (q.data && dayInput === "") setDayInput(String(q.data.cycleDay));
  }, [q.data]);
  const toLatin = (v: string) => v.replace(/[\u0660-\u066C\u06F0-\u06F9]/g, (c) => toEnglishDigits(c));
  const saveDay = useMutation({
    mutationFn: () => draftFetch<{ day: number }>("/api/physio/ai-cost/cycle-day", "PUT", { day: Number(toLatin(dayInput.trim())) }),
    //  اليومُ يغيّر حدودَ كلّ دورة ⟵ العودةُ إلى الحاليّة بحدودها الجديدة.
    onSuccess: (r) => { setDayInput(String(r.day)); setMonth(null); qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0] ?? "").startsWith("/api/physio/ai-cost") });
      toast({ title: "حُفظ يومُ بداية الدورة", description: `تبدأ الدورةُ يومَ ${r.day} من كلّ شهر` }); },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  const saveCap = useMutation({
    mutationFn: () => draftFetch<{ capUsd: number }>("/api/physio/ai-cost/cap", "PUT", { capUsd: Number(capInput.replace(/[\u0660-\u066C\u06F0-\u06F9]/g, (c) => toEnglishDigits(c))) }),
    onSuccess: (r) => { setCapInput(String(r.capUsd)); qc.invalidateQueries({ queryKey: AI_COST_KEY(month) }); toast({ title: "حُفظ الحدّ الشهريّ", description: usd(r.capUsd) }); },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  const evalRun = useMutation({
    mutationFn: (v: { jobId: number; fast: boolean }) => draftFetch<{ job: { id: number } }>(`/api/physio/opus-jobs/${v.jobId}/eval`, "POST", v.fast ? { fast: true } : {}),
    onSuccess: (r, v) => { qc.invalidateQueries({ queryKey: AI_COST_KEY(month) }); qc.invalidateQueries({ queryKey: ["/api/physio/fast-path/latency"] });
      toast({ title: v.fast ? "بدأت تجربةُ المسار السريع" : "بدأت التجربة", description: "لا خطّةَ ولا كتابة — النتيجةُ هنا حين تنتهي." }); setCompareId(r.job.id ?? v.jobId); },
    //  غيرُ المؤهَّل للمسار السريع: الخادمُ يقول أسبابَه كلَّها.
    onError: (e: any) => toast({ title: "لم تبدأ التجربة", description: e.message, variant: "destructive" }),
  });

  if (!session?.isAdmin) return <Card className="p-4 text-sm text-muted-foreground m-4" data-testid="ai-cost-admin-only">للمسؤول وحده.</Card>;
  const r = q.data;
  const pct = r ? Math.min(100, Math.round((r.totalUsd / Math.max(r.capUsd, 0.01)) * 100)) : 0;
  const shown = r?.month ?? month;
  const isCurrent = !r || r.month === r.currentCycle;
  return (
    <div className="space-y-4 max-w-5xl mx-auto" dir="rtl" data-testid="page-ai-cost">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold flex items-center gap-2"><Coins className="w-5 h-5 text-amber-600" /> تكلفة Bionic AI</h1>
        <div className="flex items-center gap-1" data-testid="ai-cost-month">
          <Button size="icon" variant="outline" className="h-8 w-8" disabled={!shown} onClick={() => shown && setMonth(shiftMonth(shown, -1))} aria-label="الدورة السابقة"><ChevronRight className="w-4 h-4" /></Button>
          <span className="text-sm font-semibold min-w-[11rem] text-center" data-testid="ai-cost-cycle-label">{r ? cycleLabel(r.cycleStart, r.cycleEnd) : "…"}</span>
          <Button size="icon" variant="outline" className="h-8 w-8" disabled={isCurrent || !shown} onClick={() => shown && setMonth(shiftMonth(shown, 1))} aria-label="الدورة التالية"><ChevronLeft className="w-4 h-4" /></Button>
        </div>
      </div>

      {q.isLoading || !r ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Card className="p-3 col-span-2 md:col-span-1" data-testid="ai-cost-total">
              <div className="text-xs text-slate-600">مجموع الدورة</div>
              <div className="text-2xl font-bold" dir="ltr">{usd(r.totalUsd)}</div>
              <div className="mt-1 h-2 rounded bg-slate-100 overflow-hidden"><div className={cn("h-full", pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-emerald-600")} style={{ width: `${pct}%` }} /></div>
              <div className="text-[11px] text-slate-600 mt-0.5">{pct}% من الحدّ {usd(r.capUsd)}</div>
            </Card>
            <Card className="p-3"><div className="text-xs text-slate-600">الوظائف</div><div className="text-2xl font-bold">{r.jobs}</div></Card>
            <Card className="p-3"><div className="text-xs text-slate-600">خططٌ اكتملت</div><div className="text-2xl font-bold">{r.finishedPlans}</div></Card>
            <Card className="p-3"><div className="text-xs text-slate-600">متوسّط الخطّة</div><div className="text-2xl font-bold" dir="ltr">{usd(r.avgPerPlanUsd)}</div></Card>
            <p className="m-0 col-span-full text-[11px] text-slate-600" data-testid="ai-cost-plan-note">«خططٌ اكتملت»: خططٌ كتبها Bionic AI في هذه الدورة، كلٌّ مرّةً واحدة (ولو حُذفت بعدُ) — واقتراحُ الاستمارة لا يُعدّ حتى يُوقَّع فيصير خطّة، واقتراحُ الاستمارة وتبنّيه خطّةٌ واحدة، وتعديلُ خطّةٍ قائمة («أعِده» والتعديل) ليس خطّةً جديدة. و«متوسّط الخطّة»: كلُّ ما أُنفق لأجلها (الاستمارةُ والأسئلةُ والمحاولاتُ و«أعِده» والتعديل) — بلا التجارب.</p>
          </div>
          {r.providerBlock && (
            <p role="alert" className="m-0 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900" data-testid="ai-cost-provider-block">
              {r.providerBlock.reason} — <b>لا تبدأ وظيفةٌ تلقائية</b> حتى {formatDateIraq(r.providerBlock.until)} {formatTimeIraq(r.providerBlock.until)} أو أوّلِ جولةٍ تنجح بعد رفع الحدّ (اضغط «أعِد المحاولة» أو «أعِد التجربة»).
            </p>
          )}
          {r.capReached && (
            <p role="alert" className="m-0 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900" data-testid="ai-cost-cap-reached">
              بلغت كلفةُ Bionic AI في هذه الدورة الحدَّ — لا يبدأ غيرُك وظيفةً جديدة حتى بداية الدورة التالية (يوم {r.cycleDay}) أو ترفع الحدّ. وأنت تبدأ.
            </p>
          )}
          <Card className="p-3 flex flex-wrap items-end gap-2" data-testid="ai-cost-cap">
            <div className="flex flex-col gap-1">
              <label className="text-sm font-semibold" htmlFor="ai-cap">الحدُّ الشهريّ (دولار)</label>
              <Input id="ai-cap" className="w-32" dir="ltr" inputMode="decimal" value={capInput} onChange={(e) => setCapInput(e.target.value)} data-testid="input-ai-cap" />
            </div>
            <Button size="sm" disabled={saveCap.isPending} onClick={() => saveCap.mutate()} data-testid="button-save-ai-cap">حفظ الحدّ</Button>
            <div className="flex items-end gap-2 ms-0 md:ms-4" data-testid="ai-cost-cycle-day">
              <div className="flex flex-col gap-1">
                <label className="text-sm font-semibold" htmlFor="ai-cycle-day">يوم بداية الدورة</label>
                <Input id="ai-cycle-day" className="w-20" dir="ltr" inputMode="numeric" value={dayInput} onChange={(e) => setDayInput(e.target.value)} data-testid="input-ai-cycle-day" />
              </div>
              <Button size="sm" variant="outline" disabled={saveDay.isPending} onClick={() => saveDay.mutate()} data-testid="button-save-ai-cycle-day">حفظ اليوم</Button>
            </div>
            <p className="m-0 text-xs text-slate-600 basis-full">الدورةُ تبدأ هذا اليوم من كلّ شهر (1–28) في منتصف ليل بغداد — اجعله يومَ تجدّد رصيد Anthropic. الحدُّ ومجموعُ الدورة والتنبيهُ تُحسب بها، وتغييرُ اليوم يعيد حسابَ كلّ دورةٍ بدقّة (الكلفةُ محفوظةٌ لكلّ يوم).</p>
            <p className="m-0 text-xs text-slate-600 basis-full">عند بلوغ الحدّ: لا يبدأ غيرُك وظيفةً جديدة، وتصلك رسالةٌ عند 80% و100% مرّةً في الدورة. والرصيدُ المدفوع مقدّماً في حساب Anthropic شيءٌ آخر — نفادُه يوقف Bionic AI لكلّ أحد.</p>
          </Card>

          <LatencyCard />
          <div className="space-y-2" data-testid="ai-cost-rows">
            {r.rows.length === 0 && <Card className="p-4 text-sm text-muted-foreground">لا وظائفَ في هذه الدورة.</Card>}
            {r.rows.map((x) => {
              const canEval = x.kind !== "eval" && (x.examId !== null || x.draftId !== null) && !isActiveJobStatus(x.status);
              return (
                <Card key={x.jobId} className={cn("p-3 min-w-0 flex flex-col md:flex-row md:items-center gap-2 md:gap-4", x.kind === "eval" && "border-violet-300 bg-violet-50/40")} data-testid={`ai-cost-row-${x.jobId}`}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <b dir="ltr">#{x.jobId}</b>
                      <span className="font-semibold">{KIND_AR[x.kind] ?? x.kind}</span>
                      {x.fastPath && <span className="rounded-full bg-sky-100 text-sky-900 px-2 py-0.5 text-[11px] font-semibold inline-flex items-center gap-0.5" data-testid={`ai-cost-fast-${x.jobId}`}>
                        <Zap className="w-3 h-3" /> مسارٌ سريع</span>}
                      {x.path && x.path !== "fast" && <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", x.path === "matched" ? "bg-emerald-100 text-emerald-900"
                        : x.path === "out_of_library" ? "bg-orange-100 text-orange-900" : "bg-slate-100 text-slate-800")} data-testid={`ai-cost-path-${x.jobId}`} data-path={x.path}>
                        {AGENT_PATH_AR[x.path]}</span>}
                      {x.reviewSkipped && <span className="rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 px-2 py-0.5 text-[11px]" data-testid={`ai-cost-review-skipped-${x.jobId}`}>
                        بلا مراجعٍ ثانٍ — البوّاباتُ وحدها</span>}
                      <span className="text-xs text-slate-600">{TRIGGER_AR[x.trigger] ?? x.trigger}</span>
                      {(() => {
                        //  العنوانُ بما انتهت إليه الوظيفة لا بحالتها في الطابور — التجربةُ تنتهي «نجحت» ولو وجدت ما لم تسجّله المعاينة.
                        const l = jobOutcomeLabel(x);
                        return (
                          <span className={cn("rounded-full px-2 py-0.5 text-[11px]", l.tone === "good" ? "bg-emerald-100 text-emerald-800" : l.tone === "bad" ? "bg-red-100 text-red-800"
                            : l.tone === "warn" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700")} data-testid={`ai-cost-outcome-${x.jobId}`} data-outcome={x.outcome ?? ""}>
                            {l.text}</span>
                        );
                      })()}
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap gap-x-3">
                      <span>{formatDateIraq(x.at)} {formatTimeIraq(x.at)}</span>
                      {x.patientName && x.patientId ? (
                        <Link href={`/patients/${x.patientId}`} className="font-semibold text-slate-800 hover:underline" data-testid={`ai-cost-patient-${x.jobId}`}>{x.patientName}</Link>
                      ) : null}
                      {x.patientCode && <span className="text-slate-500" dir="ltr">{x.patientCode}</span>}
                      {x.processingMs != null ? (
                        <span data-testid={`ai-cost-duration-${x.jobId}`}>المدّة <b>{durationText(x.processingMs)}</b>
                          {(x.queueMs ?? 0) >= 1000 || (x.waitingMs ?? 0) >= 1000 ? (
                            <span className="text-[11px] text-slate-500" data-testid={`ai-cost-duration-parts-${x.jobId}`}>
                              {" "}({[(x.queueMs ?? 0) >= 1000 ? `الطابور ${durationText(x.queueMs!)}` : null,
                                (x.waitingMs ?? 0) >= 1000 ? `انتظار الأجوبة ${durationText(x.waitingMs!)}` : null].filter(Boolean).join(" · ")})</span>
                          ) : null}
                          {/* ما انتظره الطبيبُ فعلاً (من الطلب إلى النهاية) — يشمل العودةَ إلى الطابور بعد الجواب، فلا يختفي في الأجزاء. */}
                          {x.durationMs != null && (
                            <span className="text-[11px] text-slate-500" data-testid={`ai-cost-duration-total-${x.jobId}`}>{" "}· الإجمالي منذ الطلب {durationText(x.durationMs)}</span>
                          )}
                        </span>
                      ) : x.durationMs != null && <span data-testid={`ai-cost-duration-${x.jobId}`}>المدّة من الطلب <b>{durationText(x.durationMs)}</b></span>}
                      {x.errorCode && x.errorCode !== x.outcome && <span className="text-red-800">{JOB_ERROR_TEXTS[x.errorCode] ?? x.errorCode}</span>}
                    </div>
                  </div>
                  <div className="md:w-56 shrink-0"><CostLine x={x} /></div>
                  <div className="flex flex-wrap gap-1 md:w-48 shrink-0">
                    {canEval && (
                      <Button size="sm" variant="outline" className="h-8 text-xs gap-1 border-violet-300 text-violet-800" disabled={evalRun.isPending}
                        onClick={() => evalRun.mutate({ jobId: x.jobId, fast: false })} data-testid={`button-eval-${x.jobId}`}>
                        <FlaskConical className="w-3.5 h-3.5" /> أعِد التجربة بالإعدادات الحالية</Button>
                    )}
                    {canEval && (
                      <Button size="sm" variant="outline" className="h-8 text-xs gap-1 border-sky-300 text-sky-800" disabled={evalRun.isPending}
                        onClick={() => evalRun.mutate({ jobId: x.jobId, fast: true })} data-testid={`button-eval-fast-${x.jobId}`}>
                        <Zap className="w-3.5 h-3.5" /> تجربة المسار السريع</Button>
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
          <p className="text-[11px] text-slate-500">«≈» تقديرٌ لوظيفةٍ انتهت قبل حفظ الكلفة بعد كلّ جولة. والأسعار: إدخال 4 · إخراج 20 · قراءةُ المخزَّن 0.20 · كتابتُه 5 (5 دقائق) أو 8 (ساعة) دولارات لكلّ مليون رمز، والبحثُ 10 لكلّ ألف. <Link href="/physio/approvals" className="underline">اعتمادات العلاج الطبيعي</Link></p>
        </>
      )}
      {/*  طلبُ المالك ٢٠٢٦-١٢-٠٤ — اسمُ المريض في رأس المقارنة (من صفّ الوظيفة أو تجربتها). */}
      <CompareDialog jobId={compareId} onClose={() => setCompareId(null)}
        patientName={q.data?.rows.find((y) => y.jobId === compareId || y.baseJobId === compareId)?.patientName ?? null} />
    </div>
  );
}
