// **خطّةُ العلاج الطبيعي للمريض** (§4.cm) — صفحةٌ واحدة للقراءة والتعديل والاعتماد والإسناد والطباعة.
//   /physio/plans/:id          — الخطّة (و`?edit=1` تفتحها للتعديل بعد الإنشاء مباشرةً)
//   /physio/plans              — الاعتماداتُ (للمسؤول والمشرف العام) · المسندةُ إليّ
// كلُّ قرار صلاحيةٍ من الخادم (`canWrite`/`canApprove`)؛ والصفحةُ تُظهر الأزرارَ بحسبه وبحسب الحالة.
import { protocolTitleBoth } from "@shared/medical_terms_en";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useRoute, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OpusProposalView } from "@/components/physio/OpusProposalView";
import { DetailsToggle, PlanAlerts, PlanShortSheet, planPrintHref, usePlanView } from "@/components/physio/PlanViewPanel";
import { OpusVersionBadge, OpusVersionHistory } from "@/components/physio/OpusVersions";
import { OpusRevisionStrip, RequestOpusAmendDialog } from "@/components/physio/OpusAmend";
import { OpusPlanEditor } from "@/components/physio/OpusPlanEditor";
import { OpusQuickEdit } from "@/components/physio/OpusQuickEdit";
import { AssignedToYouBanner, AssignPartsDialog, holdersOf, OpusAssignmentCard, SubstituteRequestDialog, useAssignmentRefresh, type AssignmentView } from "@/components/physio/OpusAssignment";
import { PartVersionNotices } from "@/components/physio/PartVersionNotice";
import { AI_BRAND } from "@shared/ai_brand";
import { isOpusAwaiting } from "@shared/physio_agent";
import { ArrowDown, ArrowRight, ArrowUp, CheckCircle2, ClipboardList, Eye, Home, Pencil, Play, Printer, RefreshCcw, ShieldAlert, Sparkles, Trash2, Undo2, UserPlus, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { moveItem } from "@/lib/utils";
import { LangToggle, useProtocolLang } from "@/components/physio/PhysioLang";
import { useBranchSession } from "@/components/BranchGate";
import { usePermissions } from "@/hooks/usePermissions";
import { ChangePlanTypeDialog, DeletePlanDialog, PLAN_STATUS_TONE } from "@/components/physio/PhysioPlansSection";
import { DeviationsList, ExecuteSessionDialog, PlanSessionsHistory } from "@/components/physio/ExecuteSession";
import { DueAssessmentsList } from "@/components/physio/PlanProgress";
import { SuggestionSummary, type Suggestion } from "@/components/physio/PlanSuggestion";
import { PlanProgress } from "@/components/physio/PlanProgress";
import { LatestAssessmentBox } from "@/components/physio/LatestAssessment";
import { ProtocolPhasesSection, type Phase } from "@/components/physio/ProtocolPhases";
import { DiffBadge, DiffFields, PlanDiffBox, RemovedList, type ProtocolDiffView } from "@/components/physio/PlanDiff";
import { PlanMeasuresSection } from "@/components/physio/ProtocolMeasures";
import { diffAt } from "@shared/physio_plan_diff";
import { parallelReasonError } from "@shared/physio_plan_guards";
import type { MeasureDef } from "@shared/physio_assessments";
import { localizedText, type ProtocolLang } from "@shared/physio_protocols";
import { isScheduled, scheduleLabel } from "@shared/physio_device_settings";
import {
  PLAN_REVIEW_LABELS, PLAN_REVIEW_LABELS_EN, PLAN_STATUS_LABELS, PLAN_STATUS_LABELS_EN, UNAPPROVED_PROTOCOL_BADGE, canApproveFrom, canApprovePlans,
  canReturnFrom, canReviewFrom, canSelfActivate, canWritePlans, isPlanClosed, type PlanStatus,
} from "@shared/physio_plans";
import { lineKeyOf } from "@shared/physio_plans";
import { deviceLineName } from "@shared/physio_device_variant";
import { BranchChip } from "@/components/BranchChip";

interface PlanDevice {
  deviceId: number; minutes: number | null; parameters: string | null; parametersEn: string | null; note: string | null; noteEn: string | null;
  code?: string; nameAr?: string; nameEn?: string; availableInBranch?: boolean;
  //  ترحيل ١٢٢ — أساسيٌّ في كلّ جلسة أو مساعدٌ بالتناوب.
  centreUse?: "core" | "adjunct";
  //  §4.dn — الموعدُ الدوريّ (كلّ كم يوماً وكم مرّة): يُخرج البندَ من «كلّ جلسة» ومن التناوب.
  everyDays?: number | null; times?: number | null;
  //  §4.is — استعمالُ الجهاز (ترحيل ٢٣٣): السطرُ يُعرف بـ`lineKeyOf` (الرقمُ للسطر الوحيد).
  variantKey?: string; variantAr?: string | null; variantEn?: string | null;
}
interface Plan {
  id: number; patientId: number; branchId: number; branchName: string | null; status: PlanStatus;
  titleAr: string; titleEn: string | null;
  goals: string | null; goalsEn: string | null; exercises: string | null; exercisesEn: string | null;
  precautions: string | null; precautionsEn: string | null; notes: string | null; notesEn: string | null;
  sessionsPerWeek: number | null; durationWeeks: number | null; sessionMinutes: number | null;
  /** ترحيل ١٢٣ (§4.dd) — عددُ جلسات هذا المريض، والأسابيعُ مشتقّةٌ منه. */
  totalSessions?: number | null;
  /** نسخةُ المريض من مراحل البروتوكول وتمارينها — يعدّلها الأخصائيّ ولا يمسّ البروتوكول. */
  phases?: Phase[];
  /** الأجهزةُ المساعدة التي يقترحها البروتوكول، بإعداداتها الأولى — يؤشّر منها الأخصائيُّ لمريضه. */
  protocolAdjuncts?: PlanDevice[];
  returnNote: string | null; stopReason: string | null; decidedByName: string | null; decidedAt: string | null;
  createdByName: string | null; createdAt: string; updatedByName: string | null; updatedAt: string;
  patient: { id: number; name: string; code: string | null; age: string | null } | null;
  protocol: { id: number; titleAr: string; titleEn: string; status: string; code: string } | null;
  devices: PlanDevice[]; assignees: { userId: number; name: string; role: string }[];
  /** دورُ المساعد في الجلسة القادمة (ترحيل ١٢٢). */
  rotation?: { sessionsSoFar: number; turnDeviceId: number | null; turnKey?: string | null };
  canWrite: boolean; canApprove: boolean; canDelete: boolean; canExecute?: boolean; canCancelSessions?: boolean;
  aiSuggestion?: Suggestion | null;
  graduatedAt?: string | null; graduatedByName?: string | null;
  reviewStatus?: "awaiting" | "reviewed" | null; reviewedByName?: string | null; reviewedAt?: string | null;
  /** §4.do — مقاييسُ هذه الخطّة (لها إن عُدّلت لمريضها)، وما تختلف به عن بروتوكولها كما هو الآن. */
  measures?: MeasureDef[]; measuresOwn?: boolean; protocolDiff?: ProtocolDiffView | null;
  /** §4.dq — إعداداتُ جهازٍ ناقصة في البروتوكول: لمن يبدؤها أو يعتمدها (والمشرفُ يملؤها). */
  /** §4.ha — مَن كتبها: يدويّاً أم «اقترح خطّة» أم Opus. */
  origin?: "manual" | "suggest" | "opus" | null;
  /** §4.ds — ورقةُ تمارين البيت: من خطّةٍ بدأت، وإرسالُها عبر تلغرام لفريق العلاج في فرعها لمريضٍ مربوط. */
  homeSheet?: { allowed: boolean; telegramRetired?: boolean; botEnabled: boolean; telegramRecipients: number; canSend: boolean; canPrint?: boolean; blockedReason?: string | null };
  /** §4.hi (الثغرةُ ١) — خطّةٌ يدوية والمريضُ له خطّةُ Bionic AI معتمَدة: تقف بلا سماحٍ مكتوب، أو سماحُها ومَن كتبه. */
  parallelOpus?: ParallelOpusView | null;
  /** §4.hb — خطّةُ Opus بعد الاعتماد: النسخةُ النافذة، ومَن يعدّلها، والطلبُ الجاري، والممنوعُ الآن. */
  opusVersion?: number | null; versionCount?: number; versionsVirtual?: boolean; executionVersion?: number | null;
  canOpusEdit?: boolean; canOpusAmend?: boolean; editLocked?: "opus_versioned" | null;
  /** §4.iw — تنبيهاتُ النسخة النافذة القصيرة (بدل أسئلة Bionic AI). */ opusAlerts?: string[];
  opusRevision?: { jobId: number; scope: "return" | "amend" | null; status: string; stage: string | null; note?: string | null } | null;
  pendingProposal?: { jobId: number; baseVersion: number } | null;
  forbiddenNow?: { deviceCode: string; nameAr: string; reasonAr: string }[];
  newerExamSinceVersion?: boolean;
  /** §4.hc — خطّةُ Bionic AI المعتمَدة: إسنادُ كلّ جزء والبدلاءُ ومَن يسجّل الآن؛ ومَن يوقفها أو يخرّجها (قرارُ المالك D). */
  assignment?: AssignmentView | null; canClose?: boolean;
  /** §4.hj التكملة ٢ — الاستقبالُ: يعرض الخطّةَ ويطبعها وحدهما (الخادمُ يردّ غيرَ ذلك ٤٠٣). */ printOnly?: boolean;
}

export interface ParallelOpusView {
  opusPlanId: number | null; opusTitleAr: string | null; blocked: boolean; blockedText: string | null; canPermit: boolean;
  permit: { at: string; byName: string | null; reason: string | null; opusPlanId: number | null; byMigration: boolean } | null;
}

/** **ورقةُ تمارين البيت** (§4.ds) — على الحاسوب في تبويبٍ جديد، وعلى الهاتف والتطبيق المثبَّت في مكانها (كـ`openPhysioSheetPrint`). */
function openHomeSheet(planId: number, go: (to: string) => void) {
  const url = `/physio-home-sheet/print?plan=${planId}`;
  const mq = (q: string) => typeof window.matchMedia === "function" && window.matchMedia(q).matches;
  const inPlace = mq("(display-mode: standalone)") || (navigator as any).standalone === true || mq("(pointer: coarse)") || mq("(max-width: 767px)");
  if (inPlace) go(url);
  else window.open(url, "_blank");
}
interface Matrix { devices: { id: number; code: string; nameAr: string; nameEn: string }[]; available: string[] }

const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};
const fmt = (iso: string | null, lang: ProtocolLang) =>
  iso ? new Date(iso).toLocaleDateString(lang === "en" ? "en-GB" : "ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" }) : "—";

const T = {
  ar: {
    back: "ملف المريض", patient: "المريض", branch: "الفرع", protocol: "البروتوكول", dose: "الجرعة", goals: "الأهداف", devices: "الأجهزة",
    device: "الجهاز", minutes: "الدقائق", params: "المعاملات", note: "ملاحظة", exercises: "التمارين والبرنامج المنزلي",
    precautions: "الموانع والاحتياطات", notes: "ملاحظات الأخصائي لهذا المريض", assignees: "المنفّذون", noAssignees: "لم يُسنَد إلى أحد بعد.",
    noDevices: "لا أجهزة في الخطّة.", notAvail: "غير متوفّر في فرع الخطّة", perWeek: "جلسات/أسبوع", weeks: "أسابيع", perSession: "دقيقة/جلسة",
    total: "جلسة", phases: "البرنامج على مراحل — لهذا المريض",
    wroteBy: "كتبها", approvedBy: "اعتمدها", returned: "أُعيدت بملاحظة", stopped: "أُوقفت", fallback: "لم تُكتب العربيةُ بعد — المعروضُ الإنكليزية",
    signature: "توقيع الأخصائي", approval: "الاعتماد", sessions: "الجلسات المنفّذة",
  },
  en: {
    back: "Patient file", patient: "Patient", branch: "Branch", protocol: "Protocol", dose: "Dose", goals: "Goals", devices: "Devices",
    device: "Device", minutes: "Minutes", params: "Parameters", note: "Note", exercises: "Exercises & home programme",
    precautions: "Contraindications & precautions", notes: "Specialist notes for this patient", assignees: "Executed by", noAssignees: "Not assigned yet.",
    noDevices: "No devices in this plan.", notAvail: "Not available in the plan's branch", perWeek: "sessions/week", weeks: "weeks", perSession: "min/session",
    total: "sessions", phases: "Programme by phase — for this patient",
    wroteBy: "Written by", approvedBy: "Approved by", returned: "Returned with a note", stopped: "Stopped", fallback: "English not written yet — Arabic shown",
    signature: "Specialist signature", approval: "Approval", sessions: "Executed sessions",
  },
} as const;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="print:shadow-none print:border-0"><CardContent className="p-4 print:p-0 print:pb-3">
      <h3 className="font-bold text-sm mb-2">{title}</h3>{children}
    </CardContent></Card>
  );
}
function TextBlock({ row, field, lang }: { row: any; field: string; lang: ProtocolLang }) {
  const t = localizedText(row, field, lang);
  if (!t.text) return <p className="text-sm text-muted-foreground">—</p>;
  return (
    <div>
      {t.fallback && <p className="text-[11px] text-amber-700 mb-1 print:hidden">{T[lang].fallback}</p>}
      <p className="text-sm whitespace-pre-wrap" dir={t.fallback ? (lang === "en" ? "rtl" : "ltr") : undefined}>{t.text}</p>
    </div>
  );
}

export default function PhysioPlanPage() {
  const [, params] = useRoute("/physio/plans/:id");
  const id = Number(params?.id);
  const [location] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [lang, setLang] = useProtocolLang();
  const t = T[lang];
  const key = [`/api/physio/plans/${id}`];
  const q = useQuery<Plan>({ queryKey: key, queryFn: async () => (await apiRequest("GET", `/api/physio/plans/${id}`)).json(), retry: false });
  //  تقييماتُ الخطّة بمفتاح «التقدّم» نفسِه (`PlanProgress`) — طلبٌ واحد يُشارك؛ ليظهر «تقرير التقدّم» حين يوجد ما يُطبع.
  const progressQ = useQuery<{ assessments?: unknown[] }>({ queryKey: [`/api/physio/plans/${id}/assessments`],
    queryFn: async () => (await apiRequest("GET", `/api/physio/plans/${id}/assessments`)).json(),
    //  §4.hj التكملة ٢ — الاستقبالُ لا يفتح التقييمات (٤٠٣) — فلا طلبَ يفشل.
    enabled: Number.isFinite(id) && id > 0 && q.isSuccess && !q.data?.printOnly, retry: false });
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (q.data && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("edit") === "1"
      && q.data.canWrite && !isPlanClosed(q.data.status)) setEditing(true);
  }, [q.data?.id, location]);
  const [ask, setAsk] = useState<null | "return" | "stop">(null);
  //  §4.hi — «اسمح بخطّةٍ يدويةٍ موازية» بسببٍ مكتوب (المعتمِدُ وحده).
  const [permitOpen, setPermitOpen] = useState(false);
  const [permitReason, setPermitReason] = useState("");
  const [assignOpen, setAssignOpen] = useState(false);
  //  §4.hc — «إسناد» الأجزاء (المعتمِد) و«اطلب بديلاً».
  const [partsOpen, setPartsOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const viewerId = useBranchSession()?.userId ?? null;
  const refreshAssignment = useAssignmentRefresh();
  const search = useSearch();
  //  بعد الاعتماد أو تعديلٍ ترك جزءاً بلا إسناد: `?assign=1` تفتح «إسناد» مرّةً.
  useEffect(() => {
    if (q.data?.assignment?.canAssign && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("assign") === "1") {
      setPartsOpen(true);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [q.data?.id, Boolean(q.data?.assignment?.canAssign), location, search]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [typeOpen, setTypeOpen] = useState(false);
  const [execOpen, setExecOpen] = useState(false);
  //  §4.hb — خطّةُ Opus المعتمَدة: «تعديل الخطّة» (نسخةٌ جديدة) و«اطلب من Opus تعديلاً».
  //  §4.iw الجزء ٣ — «تعديل سريع» افتراضاً، و«التعديل الكامل» للمراحل والنصوص.
  const [opusEditing, setOpusEditing] = useState<false | "quick" | "full">(false);
  const [amendOpen, setAmendOpen] = useState(false);
  //  «تعديل» من بطاقة الاقتراح: بعد الاعتماد مباشرةً `?opusEdit=1` تفتح «تعديل سريع» مرّةً.
  useEffect(() => {
    if (q.data?.canOpusEdit && q.data?.opusVersion && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("opusEdit") === "1") {
      setOpusEditing("quick");
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [q.data?.id, Boolean(q.data?.canOpusEdit), q.data?.opusVersion, location, search]);
  //  «طباعة التقدّم» (§4.cp): تُخفى أقسامُ الخطّة في الطباعة ويظهر رأسُها وقسمُ التقدّم وحده، ثمّ تعود.
  const [printMode, setPrintMode] = useState<"plan" | "progress">("plan");
  //  §4.iw الجزء ٢ — **خطّةُ Bionic AI المعتمَدة مختصرةً أوّلاً** (قرارُ المالك ٢٠٢٦-١٢-٠٥): جهازاً جهازاً ثمّ التمارين ثمّ التنبيهات؛
  //  والتفصيلُ كلُّه (الجرعةُ والجدولُ والمراحلُ والنصوص) خلف «التفاصيل». ومَن لا تصله ورقةُ الخطّة يرى التفصيلَ كما كان.
  const [showDetails, setShowDetails] = useState(false);
  const opusShortQ = usePlanView({ planId: id, enabled: Boolean(q.data && q.data.origin === "opus" && q.data.editLocked === "opus_versioned"),
    refreshKey: q.data ? `${q.data.opusVersion ?? ""}` : null });
  useEffect(() => {
    const back = () => setPrintMode("plan");
    window.addEventListener("afterprint", back);
    return () => window.removeEventListener("afterprint", back);
  }, []);
  const printProgress = () => { setPrintMode("progress"); setTimeout(() => window.print(), 50); };
  const [, navigate] = useLocation();

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    if (q.data) qc.invalidateQueries({ queryKey: [`/api/patients/${q.data.patientId}/physio-plans`] });
    qc.invalidateQueries({ queryKey: ["/api/physio/plans"] });
  };
  const act = useMutation({
    mutationFn: async (p: { path: string; body?: any }) => (await apiRequest("POST", `/api/physio/plans/${id}/${p.path}`, p.body ?? {})).json(),
    onSuccess: (_d, p) => {
      toast(p.path === "activate"
        ? { title: "بدأت الخطّة", description: "نزلت في ملفّ المريض وتُنفَّذ الآن، ونُبّه المشرفُ ليطّلع عليها." }
        : p.path === "parallel-permit" ? { title: "سُمح بالخطّة الموازية", description: "السببُ مكتوبٌ على الخطّة وفي سجلّ التدقيق، ونُبّه كاتبُها." }
        : { title: "تم" });
      setAsk(null); setPermitOpen(false); setPermitReason(""); refresh();
    },
    onError: (e) => toast({ title: "خطأ", description: errText(e), variant: "destructive" }),
  });

  if (q.isLoading) return <div className="p-6 text-sm text-muted-foreground">جارٍ التحميل…</div>;
  if (q.isError || !q.data) return <div className="p-6 text-sm">الخطّة غير موجودة أو ليست لك. <Link href="/patients" className="text-primary underline">سجل المرضى</Link></div>;
  const plan = q.data;
  //  **خطّةُ Opus المنتظرة** (§4.ha ١١.٢): المعتمِدُ يقرؤها ويعتمدها من «الخطّة المقترحة» وحدها — لا أزرارَ الخطّة العادية قبل ذلك.
  if (plan.canApprove && isOpusAwaiting({ origin: plan.origin ?? null, status: plan.status })) {
    return (
      <div className="max-w-4xl mx-auto space-y-3" dir="rtl">
        <Link href={`/patients/${plan.patientId}`}>
          <Button variant="ghost" size="sm" className="gap-1"><ArrowRight className="w-4 h-4" /> {T.ar.back}</Button>
        </Link>
        {plan.patient && <div className="text-sm text-muted-foreground">المريض: <b className="text-foreground">{plan.patient.name}</b>{plan.branchName ? ` · ${plan.branchName}` : ""}</div>}
        <OpusProposalView planId={plan.id} />
      </div>
    );
  }
  const title = lang === "en" && plan.titleEn ? plan.titleEn : protocolTitleBoth(plan.titleAr, plan.titleEn);
  const statusLabel = (lang === "en" ? PLAN_STATUS_LABELS_EN : PLAN_STATUS_LABELS)[plan.status];
  //  §4.do — كاتبُ الخطّة يبدؤها بنفسه على أيّ بروتوكول، وتعديلُه لا يوقفها؛ والمشرفُ يُنبَّه ويراجع بعدها.
  const selfStart = plan.canWrite && !plan.canApprove && canSelfActivate(plan.status);
  //  **الفروقُ عن البروتوكول** (§4.do) — لكاتبي الخطط وللمشرف والمسؤول؛ والمنفّذُ ينفّذ المكتوبَ ولا تعنيه.
  const showDiff = (plan.canWrite || plan.canApprove) && Boolean(plan.protocolDiff);
  const diff = showDiff ? plan.protocolDiff!.diff : null;
  const removedDevices = (diff?.items ?? []).filter((i) => i.area === "device" && i.kind === "removed");
  //  §4.hb D5 — **خطّةُ Opus المعتمَدة تُعدَّل بنسخٍ مرقّمة وحدها** وبيد المعتمِد: أبوابُ التعديل العادية مخفيّة لكلّ أحد.
  const opusLocked = plan.editLocked === "opus_versioned";
  const isOpus = plan.origin === "opus";
  const canWrite = plan.canWrite && !opusLocked;
  const canDelete = plan.canDelete && (!isOpus || plan.canApprove);
  const opusCanEdit = Boolean(plan.canOpusEdit && plan.opusVersion);
  //  «اطلب من Bionic AI تعديلاً» للمعتمِد وحده (الأخصائيُّ يعدّل مباشرةً).
  const opusCanAmend = Boolean(plan.canOpusAmend && plan.opusVersion);
  const amendRunning = plan.opusRevision?.scope === "amend";
  //  §4.hi — يدويةٌ تقف بجانب خطّة Bionic AI نافذة: «بدء العلاج» و«اعتماد» معطّلان حتى يُسمح بها (والخادمُ يردّهما ٤٠٩).
  const parallelBlocked = Boolean(plan.parallelOpus?.blocked);
  //  §4.iw الجزء ٢ — المختصرةُ حين تصل (والتفصيلُ خلف «التفاصيل»)، وإلّا التفصيلُ كما كان.
  const opusShort = isOpus && opusLocked ? opusShortQ.data?.short ?? null : null;
  const detailsHidden = Boolean(opusShort) && !showDetails;
  const homeSheetLocked = plan.homeSheet?.allowed && (plan.phases?.length ?? 0) > 0 && plan.homeSheet.canPrint === false;

  return (
    <div className="max-w-4xl mx-auto space-y-3 print:p-0" dir={lang === "en" ? "ltr" : "rtl"}>
      <div className="flex items-center justify-between gap-2 flex-wrap print:hidden">
        <Link href={`/patients/${plan.patientId}`}>
          <Button variant="ghost" size="sm" className="gap-1"><ArrowRight className="w-4 h-4" /> {t.back}</Button>
        </Link>
        <div className="flex items-center gap-2 flex-wrap">
          <LangToggle lang={lang} onChange={setLang} />
          <Button variant="outline" size="sm" className="gap-1" onClick={() => window.print()} data-testid="button-print-plan">
            <Printer className="w-4 h-4" /> {lang === "en" ? "Print" : "طباعة"}
          </Button>
          {/*  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣: تقريرُ التقدّم بلا تقييمٍ واحد ورقةٌ فارغة — الزرُّ حين يُسجَّل أوّلُ تقييم (المفتاحُ نفسُه في «التقدّم»). */}
          {(progressQ.data?.assessments?.length ?? 0) > 0 && (
            <Button variant="outline" size="sm" className="gap-1" onClick={printProgress} data-testid="button-print-progress">
              <Printer className="w-4 h-4" /> {lang === "en" ? "Progress report" : "تقرير التقدّم"}
            </Button>
          )}
          {plan.homeSheet?.allowed && (plan.phases?.length ?? 0) > 0 && plan.homeSheet.canPrint !== false && (
            <Button variant="outline" size="sm" className="gap-1" onClick={() => openHomeSheet(plan.id, navigate)} data-testid="button-home-sheet">
              <Home className="w-4 h-4" /> {lang === "en" ? "Home exercise sheet" : "ورقة تمارين البيت"}
            </Button>
          )}
        </div>
      </div>

      {homeSheetLocked && (
        <p className="text-[11px] text-muted-foreground print:hidden" dir="rtl" data-testid="plan-home-sheet-locked">
          <Home className="w-3.5 h-3.5 inline-block me-1 align-[-2px]" />{plan.homeSheet!.blockedReason}
        </p>
      )}
      {isOpus && !opusShort && <PlanAlerts alerts={plan.opusAlerts} testId="plan-opus-alerts" />}
      <Card><CardContent className="p-4 space-y-2 print:p-0">
        <div className="flex items-center gap-2 flex-wrap">
          <ClipboardList className="w-5 h-5 text-green-700 print:hidden" />
          <h1 className="text-lg font-bold" data-testid="plan-title">{title}</h1>
          <Badge variant="outline" className={`${PLAN_STATUS_TONE[plan.status]} print:hidden`} data-testid="plan-status">{statusLabel}</Badge>
          {isOpus && <OpusVersionBadge version={plan.opusVersion ?? null} virtual={plan.versionsVirtual} />}
          {plan.aiSuggestion && (
            <Badge variant="outline" className="bg-violet-50 text-violet-800 border-violet-300 print:hidden" data-testid="plan-ai-badge">{lang === "en" ? "Suggested by the assistant" : "مقترحة بالمساعد"}</Badge>
          )}
          {plan.protocol && plan.protocol.status !== "approved" && (
            <Badge variant="outline" className="bg-yellow-50 text-yellow-800 border-yellow-300" data-testid="plan-unapproved-protocol">{lang === "en" ? "Protocol not yet approved" : UNAPPROVED_PROTOCOL_BADGE}</Badge>
          )}
        </div>
        <div className="text-sm grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
          <div><span className="text-muted-foreground">{t.patient}: </span>{plan.patient?.name ?? "—"} {plan.patient?.code ? `(${plan.patient.code})` : ""}{plan.patient?.age ? ` · ${plan.patient.age}` : ""}</div>
          <div><span className="text-muted-foreground">{t.branch}: </span>{plan.branchName ?? "—"}</div>
          {plan.protocol && (
            <div className="sm:col-span-2"><span className="text-muted-foreground">{t.protocol}: </span>
              {/*  §4.hj التكملة ٢ — الاستقبالُ لا يفتح المكتبة (٤٠٣) — فالاسمُ نصٌّ لا رابط. */}
              {plan.printOnly ? <span>{lang === "en" ? plan.protocol.titleEn : protocolTitleBoth(plan.protocol.titleAr, plan.protocol.titleEn)}</span> : (
              <Link href={`/physio/protocols/${plan.protocol.id}`} className="text-primary underline print:no-underline print:text-inherit">
                {lang === "en" ? plan.protocol.titleEn : protocolTitleBoth(plan.protocol.titleAr, plan.protocol.titleEn)}
              </Link>)}
            </div>
          )}
          <div className="text-xs text-muted-foreground sm:col-span-2">
            {t.wroteBy} {plan.createdByName ?? "—"} · {fmt(plan.createdAt, lang)}
            {plan.status === "approved" && plan.decidedByName ? ` · ${t.approvedBy} ${plan.decidedByName} · ${fmt(plan.decidedAt, lang)}` : ""}
          </div>
        </div>
        {plan.status === "approved" && plan.reviewStatus === "awaiting" && (
          <div className="rounded-md border border-sky-300 bg-sky-50 p-2 text-sm print:hidden" data-testid="plan-awaiting-review">
            <b>{(lang === "en" ? PLAN_REVIEW_LABELS_EN : PLAN_REVIEW_LABELS).awaiting}</b> — {lang === "en"
              ? "started or edited by a specialist; it is being executed."
              : "بدأها أو عدّلها الأخصائيّ، وهي تُنفَّذ — للاطّلاع والمراجعة."}
          </div>
        )}
        {plan.status === "approved" && plan.reviewStatus === "reviewed" && plan.reviewedByName && (
          <div className="text-xs text-emerald-800 print:hidden" data-testid="plan-reviewed">
            {(lang === "en" ? PLAN_REVIEW_LABELS_EN : PLAN_REVIEW_LABELS).reviewed}: {plan.reviewedByName}{plan.reviewedAt ? ` · ${fmt(plan.reviewedAt, lang)}` : ""}
          </div>
        )}
        {plan.status === "returned" && plan.returnNote && (
          <div className="rounded-md border border-orange-300 bg-orange-50 p-2 text-sm print:hidden" data-testid="plan-return-note">
            <b>{t.returned}</b> — {plan.decidedByName ?? ""}: {plan.returnNote}
          </div>
        )}
        {plan.status === "graduated" && (
          <div className="rounded-md border border-sky-300 bg-sky-50 p-2 text-sm" data-testid="plan-graduated">
            <b>{lang === "en" ? "Graduated" : "تخرّج"}</b> — {plan.graduatedByName ?? ""}{plan.graduatedAt ? ` · ${fmt(plan.graduatedAt, lang)}` : ""}
          </div>
        )}
        {plan.status === "stopped" && plan.stopReason && (
          <div className="rounded-md border bg-zinc-50 p-2 text-sm" data-testid="plan-stop-reason"><b>{t.stopped}</b>: {plan.stopReason}</div>
        )}
      </CardContent></Card>

      {isOpus && (plan.forbiddenNow?.length ?? 0) > 0 && (
        <div className="rounded-md border-2 border-red-400 bg-red-50 p-2 text-sm text-red-950 flex flex-wrap items-center gap-2 print:hidden" dir="rtl" data-testid="plan-forbidden-now">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span className="min-w-0 flex-1">معاينةٌ أحدث تمنع جهازاً في هذه الخطّة: {plan.forbiddenNow!.map((f) => `${f.nameAr} — ${f.reasonAr}`).join("؛ ")}. على المعتمِد أو أخصائيّ فرعها تعديلُ الخطّة — وحتى ذلك لا يُعلَّم في الجلسة «نُفّذ».</span>
          {opusCanEdit && !opusEditing && <Button size="sm" variant="outline" className="border-red-300 text-red-800" onClick={() => setOpusEditing("quick")} data-testid="button-forbidden-now-edit">تعديل الخطّة</Button>}
        </div>
      )}
      {plan.parallelOpus && <ParallelOpusBanner view={plan.parallelOpus} status={plan.status} onPermit={() => setPermitOpen(true)} />}
      {isOpus && plan.newerExamSinceVersion && (
        <p className="text-xs text-sky-900 rounded-md bg-sky-50 border border-sky-200 px-2 py-1 print:hidden" dir="rtl" data-testid="plan-newer-exam">
          وُقّعت للمريض معاينةٌ أحدث من التي بُنيت عليها النسخة السارية — {opusCanEdit ? "راجِعها، وعدّل الخطّة أو اطلب من Bionic AI تعديلاً إن غيّرت شيئاً." : "يراجعها المعتمِد."}
        </p>
      )}
      {isOpus && plan.assignment && plan.assignment.myUnseen.length > 0 && <AssignedToYouBanner planId={plan.id} unseen={plan.assignment.myUnseen} />}
      {/* §4.hj — «لديك نسخةٌ أحدث من المطبوعة»: لجزءٍ أحمله تغيّر منذ رأيتُه (وما لم أفتحه بعدُ يبذره فتحُه الآن — فلا لافتةَ تومض). */}
      {isOpus && plan.assignment && (
        <PartVersionNotices planId={plan.id} notices={(plan.assignment.versionNotices ?? []).filter((n) => !plan.assignment!.myUnseen.includes(n.part))}
          canPrint={plan.assignment.sheets ?? {}} onAcked={() => refreshAssignment(plan.id)} />
      )}
      {/*  §4.ir (قرارُ سليم ٢) — لافتةُ «ذكّر سليم بإعدادات الجهاز» (§4.dq) تقاعدت: الجهازُ يعمل ببرنامجه الداخليّ. */}
      {/*  الأزرارُ بحسب صلاحية السائل (من الخادم) وحالة الخطّة. */}
      {!editing && !opusEditing && (
        <div className="flex flex-wrap gap-2 print:hidden" data-testid="plan-actions">
          {/*  «تنفيذ جلسة» — أيُّ منفّذٍ من القسم في فرع الخطّة المعتمَدة (قرارُ المالك: المسنَدُ افتراضيٌّ لا حصر — §4.cn). */}
          {plan.canExecute && plan.status === "approved" && (
            <Button size="sm" className="gap-1 bg-emerald-600 hover:bg-emerald-700" onClick={() => setExecOpen(true)} data-testid="button-execute-plan">
              <Play className="w-4 h-4" /> تنفيذ جلسة
            </Button>
          )}
          {canWrite && !isPlanClosed(plan.status) && (
            <Button variant="outline" size="sm" className="gap-1" onClick={() => setEditing(true)} data-testid="button-edit-plan"><Pencil className="w-4 h-4" /> تعديل</Button>
          )}
          {/*  §4.hb — المعتمِدُ يعدّل خطّةَ Bionic AI بسببٍ إلزاميّ، أو يطلب من Bionic AI؛ وكلُّ حفظٍ نسخةٌ مرقّمة. */}
          {opusCanEdit && (
            <Button variant="outline" size="sm" className="gap-1" onClick={() => setOpusEditing("quick")} data-testid="button-opus-edit-plan"><Pencil className="w-4 h-4" /> تعديل الخطّة</Button>
          )}
          {opusCanAmend && (
            <Button size="sm" className="gap-1 bg-violet-700 hover:bg-violet-800" disabled={amendRunning} onClick={() => setAmendOpen(true)} data-testid="button-opus-amend">
              <Sparkles className="w-4 h-4" /> {amendRunning ? "Bionic AI يعدّلها الآن…" : "اطلب من Bionic AI تعديلاً"}
            </Button>
          )}
          {/*  §4.do — يبدؤها كاتبُها بنفسه على أيّ بروتوكول؛ والمشرفُ يُنبَّه ويراجعها بعدها. («إرسال للاعتماد» تقاعد من الشاشة.) */}
          {selfStart && (
            <Button size="sm" className="gap-1 bg-emerald-600 hover:bg-emerald-700" disabled={act.isPending || parallelBlocked}
              onClick={() => act.mutate({ path: "activate" })} data-testid="button-activate-plan">
              <CheckCircle2 className="w-4 h-4" /> بدء العلاج
            </Button>
          )}
          {plan.canApprove && canReviewFrom(plan.status, plan.reviewStatus) && (
            <Button size="sm" className="gap-1 bg-sky-600 hover:bg-sky-700" disabled={act.isPending}
              onClick={() => act.mutate({ path: "review" })} data-testid="button-review-plan">
              <Eye className="w-4 h-4" /> موافقة المشرف
            </Button>
          )}
          {plan.canApprove && canApproveFrom(plan.status) && (
            <Button size="sm" className="gap-1 bg-emerald-600 hover:bg-emerald-700" disabled={act.isPending || parallelBlocked}
              onClick={() => act.mutate({ path: "approve" })} data-testid="button-approve-plan">
              <CheckCircle2 className="w-4 h-4" /> اعتماد
            </Button>
          )}
          {plan.canApprove && canReturnFrom(plan.status) && (
            <Button size="sm" variant="outline" className="gap-1 border-orange-300 text-orange-800" onClick={() => setAsk("return")} data-testid="button-return-plan">
              <Undo2 className="w-4 h-4" /> إعادة بملاحظة
            </Button>
          )}
          {plan.canWrite && !isPlanClosed(plan.status) && !isOpus && (
            <Button size="sm" variant="outline" className="gap-1" onClick={() => setAssignOpen(true)} data-testid="button-assign-plan"><UserPlus className="w-4 h-4" /> الإسناد</Button>
          )}
          {/*  §4.hc — قرارُ المالك D: إيقافُ خطّة Bionic AI للأخصائيّ والمسؤول والمشرف العام وحدهم — `canClose` من الخادم. */}
          {(plan.canClose ?? plan.canWrite) && !isPlanClosed(plan.status) && (
            <Button size="sm" variant="ghost" className="gap-1 text-muted-foreground" onClick={() => setAsk("stop")} data-testid="button-stop-plan"><XCircle className="w-4 h-4" /> إيقاف الخطّة</Button>
          )}
          {/*  تغييرُ النوع والحذفُ لكاتب الخطّة: الأخصائيّ والمشرف العام والمسؤول (§4.eh). */}
          {canDelete && !opusLocked && !isPlanClosed(plan.status) && (
            <Button size="sm" variant="outline" className="gap-1" onClick={() => setTypeOpen(true)} data-testid="button-change-plan-type"><RefreshCcw className="w-4 h-4" /> تغيير نوع الخطّة</Button>
          )}
          {canDelete && (
            <Button size="sm" variant="ghost" className="gap-1 text-destructive" onClick={() => setDeleteOpen(true)} data-testid="button-delete-plan"><Trash2 className="w-4 h-4" /> حذف</Button>
          )}
        </div>
      )}
      {!editing && !opusEditing && isOpus && opusLocked && (
        <OpusRevisionStrip planId={plan.id} patientId={plan.patientId} approver={Boolean(plan.canApprove)} revising={Boolean(plan.opusRevision)}
          onEdit={opusCanEdit ? () => setOpusEditing("quick") : undefined} />
      )}
      {plan.printOnly && (
        <p className="text-[11px] text-muted-foreground print:hidden" dir="rtl" data-testid="plan-print-only">
          للعرض والطباعة — اطبع الخطّةَ وورقتَي الأجهزة والتمارين للكادر، وورقةَ تمارين البيت للمريض. لا يُعدَّل منها شيءٌ من هنا.
        </p>
      )}
      {!editing && !opusEditing && isOpus && opusLocked && !plan.canApprove && !plan.printOnly && (
        <p className="text-[11px] text-muted-foreground print:hidden" data-testid="plan-opus-readonly">
          خطّةٌ كتبها {AI_BRAND} — يعدّلها ويُسندها المسؤولُ أو المشرفُ العام، ويوقفها أو يخرّجها الأخصائيُّ أو أحدُهما. تنفّذ ما أُسند إليك منها كما هو.
        </p>
      )}
      {!editing && plan.aiSuggestion && <SuggestionSummary sg={plan.aiSuggestion} lang={lang} />}
      {!editing && selfStart && (
        <p className="text-[11px] text-muted-foreground print:hidden" data-testid="plan-start-hint">
          «بدء العلاج» يُنزلها في ملفّ المريض فتُنفَّذ في الحال — لا تنتظر اعتماداً، ويُنبَّه المشرفُ ليطّلع عليها.
        </p>
      )}
      {!editing && plan.status === "approved" && canWrite && !plan.canApprove && (
        <p className="text-[11px] text-muted-foreground print:hidden">تعديلُك يُبقيها تُنفَّذ، ويُنبَّه المشرفُ ليطّلع عليه.</p>
      )}
      {!editing && showDiff && <PlanDiffBox view={plan.protocolDiff} lang={lang}
        protocolTitle={lang === "en" ? plan.protocol?.titleEn ?? "" : plan.protocol?.titleAr ?? ""} />}
      {!editing && plan.canApprove && canReviewFrom(plan.status, plan.reviewStatus) && (
        <p className="text-[11px] text-muted-foreground print:hidden">
          «موافقة المشرف» أو عدّلها أو أوقفها أو غيّر نوعَها — وكاتبُها يُنبَّه بما تفعل.
        </p>
      )}

      {opusEditing === "quick" && opusCanEdit ? (
        <OpusQuickEdit planId={plan.id} patientId={plan.patientId} branchId={plan.branchId} opusVersion={plan.opusVersion!}
          onDone={() => { setOpusEditing(false); refresh(); }} onCancel={() => setOpusEditing(false)} onFull={() => setOpusEditing("full")} />
      ) : opusEditing && opusCanEdit ? (
        <OpusPlanEditor planId={plan.id} patientId={plan.patientId} branchId={plan.branchId} opusVersion={plan.opusVersion!}
          revisionRunning={Boolean(plan.opusRevision && plan.opusRevision.scope === "amend")} hasPendingProposal={Boolean(plan.pendingProposal)} canReviewConstraints={Boolean(plan.canOpusAmend)}
          sessionsDone={plan.rotation?.sessionsSoFar ?? 0} onDone={() => { setOpusEditing(false); refresh(); }} onCancel={() => setOpusEditing(false)} />
      ) : editing ? (
        <PlanEditor plan={plan} lang={lang} onDone={() => { setEditing(false); refresh(); }} onCancel={() => setEditing(false)} />
      ) : (
        <>
          {opusShort && (
            <Card className="print:shadow-none print:border-0"><CardContent className="p-4 print:p-0 space-y-2">
              <PlanShortSheet short={opusShort} testId="plan-short" />
              <div className="flex flex-wrap gap-2 items-center print:hidden">
                <DetailsToggle open={showDetails} onToggle={() => setShowDetails((v) => !v)} testId="plan-details-toggle" />
                <a href={planPrintHref({ planId: plan.id }, showDetails)} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  data-testid="plan-short-print">
                  <Printer className="w-3.5 h-3.5" /> {showDetails ? "طباعة الخطّة كاملةً" : "طباعة الخطّة المختصرة"}
                </a>
              </div>
            </CardContent></Card>
          )}
          {/*  §4.hc — **الإسناد** بأجزائه أوّلَ الخطّة: مَن ينفّذ ماذا، والبدلاء. */}
          {isOpus && plan.assignment && (
            <OpusAssignmentCard planId={plan.id} assignment={plan.assignment} viewerId={viewerId} closed={isPlanClosed(plan.status)}
              onAssign={() => setPartsOpen(true)} onSubstitute={() => setSubOpen(true)} />
          )}
          {/*  **ما بُنيت عليه الخطّة** (§4.da المرحلة ٤): التقييمُ الأوّليّ في آخر معاينة — سطرُه وبنودُ «خطة العلاج» التي أشّرها الفاحص. */}
          {!plan.printOnly && <div className="print:hidden"><LatestAssessmentBox patientId={plan.patientId} lang={lang} /></div>}
          {!plan.printOnly && <div className={printMode === "progress" ? "" : "print:hidden"}>
            <PlanProgress planId={plan.id} planStatus={plan.status} lang={lang} patientId={plan.patientId}
              modifyByApprover={opusLocked ? (opusCanEdit ? "me" : "other") : null}
              onModify={() => (opusLocked ? (opusCanEdit ? setOpusEditing("quick") : undefined) : setEditing(true))} />
          </div>}
          <div className={`space-y-3 ${printMode === "progress" ? "print:hidden" : ""} ${detailsHidden ? "hidden" : ""}`} data-testid="plan-details">
          <Section title={t.dose}>
            <div className="text-sm flex flex-wrap gap-4 items-center" data-testid="plan-dose">
              {plan.totalSessions ? <span><b>{plan.totalSessions}</b> {t.total}</span> : null}
              <span><b>{plan.sessionsPerWeek ?? "—"}</b> {t.perWeek}</span>
              <span><b>{plan.durationWeeks ?? "—"}</b> {t.weeks}</span>
              <span><b>{plan.sessionMinutes ?? "—"}</b> {t.perSession}</span>
              <DiffBadge item={diffAt(diff, "dose")} lang={lang} testId="plan-dose-diff" />
            </div>
            <DiffFields item={diffAt(diff, "dose")} lang={lang} />
          </Section>
          <Section title={t.goals}><TextDiff diff={diff} k="goals" lang={lang} /><TextBlock row={plan} field="goals" lang={lang} /></Section>
          <Section title={t.devices}>
            {plan.devices.length === 0 ? <p className="text-sm text-muted-foreground">{t.noDevices}</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="plan-devices">
                  <thead><tr className="text-muted-foreground text-xs border-b">
                    <th className="text-start py-1">{t.device}</th><th className="text-start py-1">{t.minutes}</th>
                    <th className="text-start py-1">{t.params}</th><th className="text-start py-1">{t.note}</th>
                  </tr></thead>
                  <tbody>
                    {plan.devices.map((d) => (
                      <tr key={lineKeyOf(d)} className={`border-b last:border-0 align-top ${diffAt(diff, `device:${lineKeyOf(d)}`) ? "bg-amber-50/30" : ""}`} data-testid={`plan-device-${lineKeyOf(d)}`}>
                        <td className="py-1.5">{lang === "en" ? deviceLineName(d.nameEn ?? "", d.variantEn ?? d.variantAr) : deviceLineName(d.nameAr ?? "", d.variantAr)}{" "}
                          <DiffBadge item={diffAt(diff, `device:${lineKeyOf(d)}`)} lang={lang} testId={`plan-device-diff-${lineKeyOf(d)}`} />
                          {diffAt(diff, `device:${lineKeyOf(d)}`)?.kind === "added" && (
                            <div className="text-[11px] text-emerald-800 print:hidden">{lang === "en" ? diffAt(diff, `device:${lineKeyOf(d)}`)?.noteEn : diffAt(diff, `device:${lineKeyOf(d)}`)?.noteAr}</div>
                          )}
                          <DiffFields item={diffAt(diff, `device:${lineKeyOf(d)}`)} lang={lang} testId={`plan-device-diff-fields-${lineKeyOf(d)}`} />
                          {/*  ترحيل ١٢٢ — أساسيٌّ في كلّ جلسة، أو مساعدٌ بالتناوب ومعه «دوره في الجلسة القادمة». */}
                          <div className="text-[11px] mt-0.5" data-testid={`plan-device-use-${lineKeyOf(d)}`}>
                            {isScheduled(d)
                              ? <span className="text-sky-800">{lang === "en" ? "Scheduled — " : "موعدٌ دوريّ — "}{scheduleLabel(d, lang)}</span>
                              : d.centreUse === "adjunct"
                              ? <span className="text-violet-800">{lang === "en" ? "Adjunct — rotates" : "مساعد — بالتناوب"}
                                  {(plan.rotation?.turnKey ?? String(plan.rotation?.turnDeviceId)) === lineKeyOf(d) && <b> · {lang === "en" ? "next session" : "دورُه الجلسة القادمة"}</b>}</span>
                              : <span className="text-sky-800">{lang === "en" ? "Core — every session" : "أساسيّ — كلَّ جلسة"}</span>}
                          </div>
                          {d.availableInBranch === false && <div className="text-[11px] text-red-700">{t.notAvail}</div>}</td>
                        <td className="py-1.5">{d.minutes ?? "—"}</td>
                        <td className="py-1.5 whitespace-pre-wrap">{localizedText(d, "parameters", lang).text ?? "—"}</td>
                        <td className="py-1.5 whitespace-pre-wrap">{localizedText(d, "note", lang).text ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <RemovedList items={removedDevices} lang={lang} testId="plan-devices-removed" />
          </Section>
          {/*  §4.do — مقاييسُ هذا المريض: تتبع البروتوكولَ حتى يعدّلها كاتبُ الخطّة لمريضه. */}
          <Card className="print:shadow-none print:border-0"><CardContent className="p-4 print:p-0 print:pb-3">
            <PlanMeasuresSection planId={plan.id} measures={plan.measures ?? []} own={Boolean(plan.measuresOwn)} hasProtocol={Boolean(plan.protocol)}
              canEdit={canWrite} closed={isPlanClosed(plan.status)} lang={lang} diff={diff} showDiff={showDiff}
              onSaved={() => { refresh(); qc.invalidateQueries({ queryKey: [`/api/physio/plans/${plan.id}/assessments`] }); }} />
          </CardContent></Card>
          {/*  ترحيل ١٢٣ (§4.dd) — نسخةُ المريض من مراحل البروتوكول: يعدّلها كاتبُ الخطّة بمرونة البروتوكول نفسِها، والبروتوكولُ لا يُمَسّ. */}
          {((plan.phases ?? []).length > 0 || (canWrite && !isPlanClosed(plan.status))) && (
            <Card className="print:shadow-none print:border-0"><CardContent className="p-4 print:p-0 print:pb-3">
              <ProtocolPhasesSection phases={plan.phases ?? []} canEdit={canWrite} isArchived={isPlanClosed(plan.status)} lang={lang}
                saveUrl={`/api/physio/plans/${plan.id}/phases`} onSaved={refresh} title={t.phases}
                currentSession={plan.status === "approved" && plan.rotation ? plan.rotation.sessionsSoFar + 1 : null} diff={diff}
                editNote="تعديلٌ لهذا المريض وحده — البروتوكولُ الأساسيّ لا يتغيّر. وتعديلُ خطّةٍ تُنفَّذ يُبقيها تُنفَّذ ويُنبَّه المشرف." />
              <PhaseRangeHint plan={plan} lang={lang} />
            </CardContent></Card>
          )}
          <Section title={t.exercises}><TextDiff diff={diff} k="exercises" lang={lang} /><TextBlock row={plan} field="exercises" lang={lang} /></Section>
          <Section title={t.precautions}><TextDiff diff={diff} k="precautions" lang={lang} /><TextBlock row={plan} field="precautions" lang={lang} /></Section>
          <Section title={t.notes}><TextBlock row={plan} field="notes" lang={lang} /></Section>
          {!(isOpus && plan.assignment) && (
            <Section title={t.assignees}>
              {plan.assignees.length === 0 ? <p className="text-sm text-muted-foreground">{t.noAssignees}</p>
                : <p className="text-sm">{plan.assignees.map((a) => a.name).join("، ")}</p>}
            </Section>
          )}
          {isOpus && opusLocked && !plan.printOnly && (
            <div className="print:hidden"><Section title={lang === "en" ? "Version history" : "سجلّ النسخ"}><OpusVersionHistory planId={plan.id} /></Section></div>
          )}
          {!plan.printOnly && <div className="print:hidden"><Section title={t.sessions}><PlanSessionsHistory planId={plan.id} /></Section></div>}
          <div className="hidden print:flex justify-between pt-8 text-sm">
            <div>{t.signature}: ____________</div>
            <div>{t.approval}: {plan.status === "approved" ? plan.decidedByName : "____________"}</div>
          </div>
          </div>
        </>
      )}

      <AskDialog kind={ask} pending={act.isPending} onClose={() => setAsk(null)}
        onSubmit={(text) => act.mutate(ask === "return" ? { path: "return", body: { note: text } } : { path: "stop", body: { reason: text } })} />
      <ChangePlanTypeDialog plan={typeOpen ? { id: plan.id, titleAr: plan.titleAr, protocolId: plan.protocol?.id ?? null } : null}
        onClose={() => setTypeOpen(false)} patientId={plan.patientId} onChanged={refresh} />
      <DeletePlanDialog plan={deleteOpen ? plan : null} onClose={() => setDeleteOpen(false)} patientId={plan.patientId}
        onDeleted={() => navigate(`/patients/${plan.patientId}`)} />
      <ExecuteSessionDialog planId={execOpen ? plan.id : null} onClose={() => setExecOpen(false)} />
      <Dialog open={permitOpen} onOpenChange={(v) => { if (!v) { setPermitOpen(false); setPermitReason(""); } }}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader><DialogTitle>اسمح بخطّةٍ يدويةٍ موازية</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground m-0">
            لهذا المريض خطّةُ {AI_BRAND} معتمَدة{plan.parallelOpus?.opusTitleAr ? ` («${plan.parallelOpus.opusTitleAr}»)` : ""}. بالسماح تبدأ هذه الخطّةُ وتُنفَّذ بجانبها،
            ويبقى السببُ مكتوباً عليها يراه كلُّ مَن يفتحها، وفي سجلّ التدقيق، ويُنبَّه كاتبُها.
          </p>
          <Textarea rows={3} value={permitReason} onChange={(e) => setPermitReason(e.target.value)} className="bg-white"
            placeholder={`مثال: المريضُ يأخذ جلساتِ الكتف هنا والركبةَ بخطّة ${AI_BRAND} — حالتان مختلفتان`} data-testid="input-parallel-reason" />
          {parallelReasonError(permitReason) && permitReason.trim().length > 0 && <p className="text-[11px] text-red-700 m-0">{parallelReasonError(permitReason)}</p>}
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setPermitOpen(false); setPermitReason(""); }}>إلغاء</Button>
            <Button disabled={act.isPending || Boolean(parallelReasonError(permitReason))} data-testid="button-parallel-permit-confirm"
              onClick={() => act.mutate({ path: "parallel-permit", body: { reason: permitReason.trim() } })}>اسمح بها</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {opusCanAmend && <RequestOpusAmendDialog planId={plan.id} patientId={plan.patientId} baseVersion={plan.opusVersion!} open={amendOpen} onClose={() => setAmendOpen(false)}
        hasPendingProposal={Boolean(plan.pendingProposal)} />}
      {plan.assignment && plan.assignment.canAssign && (
        <AssignPartsDialog planId={plan.id} branchName={plan.branchName} assignment={plan.assignment} open={partsOpen} onClose={() => setPartsOpen(false)} />
      )}
      {plan.assignment && (
        <SubstituteRequestDialog open={subOpen} onClose={() => setSubOpen(false)} planId={plan.id} approver={plan.assignment.canAssign}
          holders={holdersOf(plan.assignment)} viewerId={viewerId} />
      )}
      {assignOpen && <AssignDialog plan={plan} onClose={() => setAssignOpen(false)} onDone={() => { setAssignOpen(false); refresh(); }} />}
    </div>
  );
}

/** نصٌّ يختلف عن البروتوكول — علامةٌ فوقه ويُفتح ليُقارَن (§4.do). */
function TextDiff({ diff, k, lang }: { diff: ProtocolDiffView["diff"] | null; k: string; lang: ProtocolLang }) {
  const item = diffAt(diff, `text:${k}`);
  if (!item) return null;
  return (
    <div className="mb-1 print:hidden" data-testid={`plan-text-diff-${k}`}>
      <DiffBadge item={item} lang={lang} /> <DiffFields item={item} lang={lang} />
    </div>
  );
}

/** نطاقُ المراحل لا يطابق عددَ الجلسات (عدّل الأخصائيُّ العددَ لمريضه) — تنبيهٌ ليعدّل المراحلَ إن شاء، لا قيد. */
function PhaseRangeHint({ plan, lang }: { plan: Plan; lang: ProtocolLang }) {
  const ends = (plan.phases ?? []).map((p) => Number(p.sessionTo)).filter((n) => Number.isFinite(n) && n > 0);
  if (!plan.totalSessions || !ends.length) return null;
  const last = Math.max(...ends);
  if (last === plan.totalSessions) return null;
  return (
    <p className="text-xs text-amber-800 mt-2 print:hidden" data-testid="plan-phase-range-hint">
      {lang === "en"
        ? `The phases end at session ${last} while the plan has ${plan.totalSessions} sessions — edit the phase ranges if needed.`
        : `المراحلُ تنتهي عند الجلسة ${last} وعددُ جلسات الخطّة ${plan.totalSessions} — عدّل نطاقاتِ المراحل إن لزم.`}
    </p>
  );
}

function AskDialog({ kind, pending, onClose, onSubmit }: { kind: null | "return" | "stop"; pending: boolean; onClose: () => void; onSubmit: (t: string) => void }) {
  const [text, setText] = useState("");
  useEffect(() => { setText(""); }, [kind]);
  return (
    <Dialog open={kind !== null} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>{kind === "return" ? "إعادة الخطّة بملاحظة" : "إيقاف الخطّة"}</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">
          {kind === "return" ? "تعود الخطّةُ إلى كاتبها بملاحظتك ويصله تنبيه، فيعدّلها ويرسلها ثانيةً." : "تبقى الخطّةُ في الملفّ تاريخاً بسبب إيقافها، ولا تُنفَّذ بعده."}
        </p>
        <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} data-testid="input-plan-ask"
          placeholder={kind === "return" ? "مثال: خفّف شدّة التمارين وأضف تقييم الألم أسبوعياً" : "مثال: أنهى المريض البرنامج"} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={!text.trim() || pending} onClick={() => onSubmit(text.trim())} data-testid="button-plan-ask-confirm">
            {kind === "return" ? "إعادة" : "إيقاف"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AssignDialog({ plan, onClose, onDone }: { plan: Plan; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const c = useQuery<{ id: number; name: string; role: string }[]>({
    queryKey: [`/api/physio/plans/${plan.id}/assignee-candidates`],
    queryFn: async () => (await apiRequest("GET", `/api/physio/plans/${plan.id}/assignee-candidates`)).json(),
  });
  const [picked, setPicked] = useState<number[]>(plan.assignees.map((a) => a.userId));
  const m = useMutation({
    mutationFn: async () => (await apiRequest("PUT", `/api/physio/plans/${plan.id}/assignees`, { userIds: picked })).json(),
    onSuccess: () => { toast({ title: "تم" }); onDone(); },
    onError: (e) => toast({ title: "خطأ", description: errText(e), variant: "destructive" }),
  });
  const ROLE: Record<string, string> = { physio_specialist: "أخصائي", therapist: "معالج", physio_technician: "تقني", physio_trainer: "مدرب" };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>إسناد الخطّة</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">
          مَن ينفّذها من قسم العلاج الطبيعي في فرع {plan.branchName ?? "الخطّة"}. يصلهم تنبيهٌ حين تكون الخطّةُ معتمَدة.
        </p>
        <div className="space-y-2 max-h-[50vh] overflow-y-auto">
          {c.isLoading && <div className="text-sm text-muted-foreground">جارٍ التحميل…</div>}
          {c.data?.length === 0 && <div className="text-sm text-muted-foreground">لا حسابات علاج طبيعي في هذا الفرع.</div>}
          {c.data?.map((u) => (
            <label key={u.id} className="flex items-center gap-2 text-sm cursor-pointer" data-testid={`assignee-${u.id}`}>
              <Checkbox checked={picked.includes(u.id)}
                onCheckedChange={(v) => setPicked((p) => (v ? [...p, u.id] : p.filter((x) => x !== u.id)))} />
              {u.name} <span className="text-xs text-muted-foreground">({ROLE[u.role] ?? u.role})</span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={m.isPending} onClick={() => m.mutate()} data-testid="button-save-assignees">حفظ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ══ المحرّر — يكتب باللغة المختارة في الأعلى (حقول `<field>` أو `<field>En`)، والأجهزةُ المتوفّرة في فرع الخطّة وحدها ══════════════
function PlanEditor({ plan, lang, onDone, onCancel }: { plan: Plan; lang: ProtocolLang; onDone: () => void; onCancel: () => void }) {
  const { toast } = useToast();
  const [f, setF] = useState(() => ({ ...plan }));
  const [lines, setLines] = useState<PlanDevice[]>(() => plan.devices.map((d) => ({ ...d })));
  const matrix = useQuery<Matrix>({ queryKey: ["/api/physio/devices"], queryFn: async () => (await apiRequest("GET", "/api/physio/devices")).json() });
  const addable = useMemo(() => (matrix.data?.devices ?? [])
    .filter((d) => (matrix.data?.available ?? []).includes(`${d.id}:${plan.branchId}`) && !lines.some((l) => l.deviceId === d.id)),
  [matrix.data, lines, plan.branchId]);
  const en = lang === "en";
  const k = (field: string) => (en ? `${field}En` : field);
  const set = (field: string, v: string) => setF((p: any) => ({ ...p, [field]: v }));
  const num = (v: string) => (v === "" ? null : Number(v));
  const save = useMutation({
    mutationFn: async () => (await apiRequest("PUT", `/api/physio/plans/${plan.id}`, {
      titleAr: f.titleAr, titleEn: f.titleEn, goals: f.goals, goalsEn: f.goalsEn, exercises: f.exercises, exercisesEn: f.exercisesEn,
      precautions: f.precautions, precautionsEn: f.precautionsEn, notes: f.notes, notesEn: f.notesEn,
      sessionsPerWeek: f.sessionsPerWeek, durationWeeks: f.durationWeeks, sessionMinutes: f.sessionMinutes, totalSessions: f.totalSessions ?? null,
      devices: lines.map((l) => ({ deviceId: l.deviceId, ...(l.variantKey ? { variantKey: l.variantKey, variantAr: l.variantAr ?? null, variantEn: l.variantEn ?? null } : {}), minutes: l.minutes, parameters: l.parameters, parametersEn: l.parametersEn, note: l.note, noteEn: l.noteEn,
        centreUse: l.centreUse ?? "core", everyDays: l.everyDays ?? null, times: l.times ?? null })),
    })).json(),
    onSuccess: () => {
      toast({ title: "حُفظت الخطّة", description: plan.status === "approved" && !plan.canApprove ? "تبقى تُنفَّذ، ونُبّه المشرفُ ليطّلع على التعديل." : undefined });
      onDone();
    },
    onError: (e) => toast({ title: "خطأ", description: errText(e), variant: "destructive" }),
  });
  const area = (field: string, label: string, rows = 4) => (
    <div>
      <label className="text-sm font-medium">{label}</label>
      <Textarea rows={rows} value={(f as any)[k(field)] ?? ""} onChange={(e) => set(k(field), e.target.value)} dir={en ? "ltr" : "rtl"}
        className="mt-1 bg-white" data-testid={`input-plan-${field}`} />
    </div>
  );
  return (
    <Card><CardContent className="p-4 space-y-4" data-testid="plan-editor">
      <p className="text-xs text-muted-foreground">تكتب الآن باللغة {en ? "الإنكليزية" : "العربية"} — بدّلها من الزرّ في الأعلى لكتابة الأخرى.</p>
      <div className="grid sm:grid-cols-2 gap-3">
        <div><label className="text-sm font-medium">العنوان بالعربية</label>
          <Input value={f.titleAr ?? ""} onChange={(e) => set("titleAr", e.target.value)} className="mt-1 bg-white" data-testid="input-plan-titleAr" /></div>
        <div><label className="text-sm font-medium">Title (English)</label>
          <Input value={f.titleEn ?? ""} onChange={(e) => set("titleEn", e.target.value)} dir="ltr" className="mt-1 bg-white" /></div>
      </div>
      {/*  ترحيل ١٢٣ (§4.dd) — عددُ الجلسات أساسُ الجرعة لهذا المريض، والأسابيعُ تُشتقّ منه (٢٤ ÷ ٦ = ٤، و٢٤ ÷ ٥ ⟵ ٥). */}
      <div className="grid grid-cols-3 gap-3">
        {([["totalSessions", "عدد الجلسات"], ["sessionsPerWeek", "جلسات/أسبوع"], ["sessionMinutes", "دقيقة/جلسة"]] as const).map(([field, label]) => (
          <div key={field}><label className="text-sm font-medium">{label}</label>
            <Input type="number" value={(f as any)[field] ?? ""} onChange={(e) => setF((p: any) => ({ ...p, [field]: num(e.target.value) }))}
              className="mt-1 bg-white" data-testid={`input-plan-${field}`} /></div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground -mt-2" data-testid="plan-weeks-derived">
        {f.totalSessions && f.sessionsPerWeek
          ? `المدّة نحو ${Math.ceil(Number(f.totalSessions) / Number(f.sessionsPerWeek))} أسابيع — من العدد والتواتر.`
          : f.durationWeeks ? `المدّة ${f.durationWeeks} أسابيع.` : "اكتب عددَ الجلسات وجلساتِ الأسبوع."}
      </p>
      {area("goals", "الأهداف")}
      <AdjunctChecklist options={plan.protocolAdjuncts ?? []} lines={lines} setLines={setLines} lang={lang} />
      <div>
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium">الأجهزة (المتوفّرة في فرع الخطّة)</label>
        </div>
        <div className="space-y-2 mt-1">
          {lines.map((l, i) => (
            <div key={lineKeyOf(l)} className="rounded-md border p-2 space-y-2 bg-white" data-testid={`plan-line-${lineKeyOf(l)}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{en ? deviceLineName(l.nameEn ?? "", l.variantEn ?? l.variantAr) : deviceLineName(l.nameAr ?? "", l.variantAr)}</span>
                <div className="flex items-center gap-1">
                  {/*  §4.do — الترتيبُ لهذا المريض: يُحفظ بترتيب القائمة. */}
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={i === 0} aria-label="أعلى" data-testid={`plan-line-up-${lineKeyOf(l)}`}
                    onClick={() => setLines((p) => moveItem(p, i, -1))}><ArrowUp className="w-4 h-4" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={i === lines.length - 1} aria-label="أسفل" data-testid={`plan-line-down-${lineKeyOf(l)}`}
                    onClick={() => setLines((p) => moveItem(p, i, 1))}><ArrowDown className="w-4 h-4" /></Button>
                  {/*  ترحيل ١٢٢ — الأساسيُّ في كلّ جلسة، والمساعدُ يتناوب: جهازٌ مساعدٌ واحد في كلّ جلسة. */}
                  <select className="rounded-md border px-2 py-1 text-xs bg-white" value={l.centreUse ?? "core"} data-testid={`select-plan-use-${lineKeyOf(l)}`}
                    onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, centreUse: e.target.value as "core" | "adjunct" } : x)))}>
                    <option value="core">أساسيّ — كلَّ جلسة</option>
                    <option value="adjunct">مساعد — بالتناوب</option>
                  </select>
                  <Button variant="ghost" size="icon" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Trash2 className="w-4 h-4 text-destructive" /></Button>
                </div>
              </div>
              {/*  §4.dn — الموعدُ الدوريّ لهذا المريض: كلّ كم يوماً وكم مرّة (الموجاتُ الصادمة أسبوعياً). */}
              <div className="flex flex-wrap items-center gap-1 text-xs" data-testid={`plan-line-schedule-${lineKeyOf(l)}`}>
                <span className="text-muted-foreground">{en ? "Scheduled (optional): every" : "موعدٌ دوريّ (اختياري): كلّ"}</span>
                <Input inputMode="numeric" className="w-14 h-8" value={l.everyDays ?? ""} data-testid={`plan-line-everyDays-${lineKeyOf(l)}`}
                  onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, everyDays: num(e.target.value) } : x)))} />
                <span className="text-muted-foreground">{en ? "days, times" : "يوماً، عددُ المرّات"}</span>
                <Input inputMode="numeric" className="w-14 h-8" value={l.times ?? ""} data-testid={`plan-line-times-${lineKeyOf(l)}`}
                  onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, times: num(e.target.value) } : x)))} />
              </div>
              <div className="grid sm:grid-cols-3 gap-2">
                <Input type="number" placeholder="الدقائق" value={l.minutes ?? ""}
                  onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, minutes: num(e.target.value) } : x)))} />
                <Input placeholder={en ? "Parameters" : "المعاملات"} dir={en ? "ltr" : "rtl"} value={(en ? l.parametersEn : l.parameters) ?? ""}
                  onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, [en ? "parametersEn" : "parameters"]: e.target.value } : x)))} />
                <Input placeholder={en ? "Note" : "ملاحظة"} dir={en ? "ltr" : "rtl"} value={(en ? l.noteEn : l.note) ?? ""}
                  onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, [en ? "noteEn" : "note"]: e.target.value } : x)))} />
              </div>
            </div>
          ))}
          {addable.length > 0 && (
            <select className="w-full rounded-md border px-2 py-2 text-sm bg-white" value="" data-testid="select-plan-add-device"
              onChange={(e) => {
                const d = addable.find((x) => x.id === Number(e.target.value));
                if (d) setLines((p) => [...p, { deviceId: d.id, nameAr: d.nameAr, nameEn: d.nameEn, minutes: null, parameters: null, parametersEn: null, note: null, noteEn: null, centreUse: "core", everyDays: null, times: null }]);
              }}>
              <option value="">+ إضافة جهاز…</option>
              {addable.map((d) => <option key={d.id} value={d.id}>{en ? d.nameEn : d.nameAr}</option>)}
            </select>
          )}
        </div>
      </div>
      {area("exercises", "التمارين والبرنامج المنزلي", 5)}
      {area("precautions", "الموانع والاحتياطات")}
      {area("notes", "ملاحظات الأخصائي لهذا المريض", 3)}
      <div className="flex gap-2 justify-end">
        <Button variant="ghost" onClick={onCancel}>إلغاء</Button>
        <Button disabled={save.isPending || !String(f.titleAr ?? "").trim()} onClick={() => save.mutate()} data-testid="button-save-plan">
          {save.isPending ? "جارٍ الحفظ…" : "حفظ"}
        </Button>
      </div>
    </CardContent></Card>
  );
}

// ══ قائمة الخطط: الاعتماداتُ و«للمراجعة» والمسندةُ إليّ ═══════════════════════════════════════════════════════════
interface ListRow { id: number; titleAr: string; titleEn?: string | null; status: PlanStatus; branchName: string | null; patientId: number; patientName: string; patientCode: string | null; createdByName: string | null; submittedAt: string | null; updatedAt: string; protocolStatus: string | null; decidedByName?: string | null; decidedAt?: string | null; reviewStatus?: string | null }

/** صفحةُ `/physio/plans` — تبويبُ الاعتمادات للمسؤول والمشرف العام وحدهما (والخادمُ يحرسه). */
export function PhysioPlansPage() {
  const session = useBranchSession();
  const permissions = usePermissions();
  const s = session ? { ...session, permissions } as any : null;
  return <PhysioPlansList canApprove={canApprovePlans(s)} canWrite={canWritePlans(s)} />;
}

export function PhysioPlansList({ canApprove, canWrite = false }: { canApprove: boolean; canWrite?: boolean }) {
  //  `?tab=due` — رابطُ التنبيه الصباحيّ «مستحقّ التقييم» (§4.cp).
  const wantDue = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "due";
  const [tab, setTab] = useState<"pending" | "review" | "assigned" | "deviations" | "due">(wantDue && canWrite ? "due" : canApprove ? "pending" : "assigned");
  return (
    <div className="max-w-4xl mx-auto space-y-3" dir="rtl">
      <h1 className="text-xl font-bold flex items-center gap-2"><ClipboardList className="w-5 h-5 text-green-700" /> خطط العلاج الطبيعي</h1>
      <Tabs value={tab} onValueChange={(v) => setTab(v as any)}>
        <TabsList>
          {canApprove && <TabsTrigger value="pending" data-testid="tab-plans-pending">بانتظار الاعتماد</TabsTrigger>}
          {canApprove && <TabsTrigger value="review" data-testid="tab-plans-review">للمراجعة</TabsTrigger>}
          <TabsTrigger value="assigned" data-testid="tab-plans-assigned">المسندة إليّ</TabsTrigger>
          {canWrite && <TabsTrigger value="due" data-testid="tab-plans-due">مستحقّ التقييم</TabsTrigger>}
          {canWrite && <TabsTrigger value="deviations" data-testid="tab-plans-deviations">اختلافات التنفيذ</TabsTrigger>}
        </TabsList>
        {canApprove && <TabsContent value="pending"><PlansTable view="pending" /></TabsContent>}
        {canApprove && <TabsContent value="review"><PlansTable view="review" /></TabsContent>}
        <TabsContent value="assigned"><PlansTable view="assigned" /></TabsContent>
        {canWrite && <TabsContent value="due"><DueAssessmentsList /></TabsContent>}
        {canWrite && <TabsContent value="deviations"><DeviationsList /></TabsContent>}
      </Tabs>
    </div>
  );
}

function PlansTable({ view }: { view: "pending" | "review" | "assigned" }) {
  const q = useQuery<{ plans: ListRow[] }>({
    queryKey: ["/api/physio/plans", view],
    queryFn: async () => (await apiRequest("GET", `/api/physio/plans?view=${view}`)).json(),
  });
  if (q.isLoading) return <div className="text-sm text-muted-foreground p-3">جارٍ التحميل…</div>;
  const rows = q.data?.plans ?? [];
  if (!rows.length) return <Card className="p-4 text-sm text-muted-foreground mt-2">{view === "pending" ? "لا خطة تنتظر الاعتماد." : view === "review" ? "لا خطة جديدة تنتظر مراجعتك." : "لم تُسنَد إليك خطة بعد."}</Card>;
  return (
    <div className="space-y-2 mt-2">
      {rows.map((r) => (
        <Link key={r.id} href={`/physio/plans/${r.id}`} className="block rounded-lg border bg-white px-3 py-2.5 hover:border-primary/40 hover:bg-slate-50" data-testid={`plans-list-row-${r.id}`}>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-sm">{r.patientName}{r.patientCode ? ` (${r.patientCode})` : ""}</span>
              <span className="text-sm">— {protocolTitleBoth(r.titleAr, r.titleEn)}</span>
              <Badge variant="outline" className={PLAN_STATUS_TONE[r.status]}>{PLAN_STATUS_LABELS[r.status]}</Badge>
              {r.protocolStatus && r.protocolStatus !== "approved" && (
                <Badge variant="outline" className="bg-yellow-50 text-yellow-800 border-yellow-300">{UNAPPROVED_PROTOCOL_BADGE}</Badge>
              )}
            </div>
            <div className="text-[11px] text-muted-foreground mt-1">{r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · كتبها {r.createdByName ?? "—"}
              {view === "review" && r.decidedByName ? ` · بدأها ${r.decidedByName}${r.decidedAt ? ` في ${new Date(r.decidedAt).toLocaleDateString("ar-IQ-u-nu-latn", { month: "short", day: "numeric" })}` : ""}` : ""}</div>
        </Link>
      ))}
    </div>
  );
}

/**
 * **الأجهزةُ المساعدة لهذا المريض** (ترحيل ١٢٣، §4.dd — سليم: «الأجهزةُ على مريض مريض»): ما يقترحه البروتوكولُ مساعداً، بإعداداته الأولى،
 * **لا يُؤشَّر شيءٌ مسبقاً** — يختار الأخصائيُّ ما يناسب هذا المريض فيدخل الخطّةَ مساعداً بالتناوب، والتناوبُ بين المؤشَّر وحده.
 * جهازٌ أو اثنان أفضل: كلٌّ منهما يصل المريضَ مرّاتٍ تكفي ليؤثّر. ولا قيد — يجوز اختيارُ الكلّ أو لا شيء.
 */
function AdjunctChecklist({ options, lines, setLines, lang }: {
  options: PlanDevice[]; lines: PlanDevice[]; setLines: (fn: (p: PlanDevice[]) => PlanDevice[]) => void; lang: ProtocolLang;
}) {
  if (!options.length) return null;
  const en = lang === "en";
  const picked = options.filter((o) => lines.some((l) => lineKeyOf(l) === lineKeyOf(o)));
  return (
    <div className="rounded-md border border-violet-200 bg-violet-50/50 p-3 space-y-2" data-testid="plan-adjunct-checklist">
      <div className="text-sm font-medium">{en ? "Adjunct devices for this patient" : "الأجهزةُ المساعدة لهذا المريض"}</div>
      <p className="text-xs text-muted-foreground">
        {en ? "Suggested by the protocol with initial settings. Tick what suits this patient — one adjunct rotates per session among the ticked ones; one or two are best."
          : "يقترحها البروتوكولُ بإعداداتها الأولى. أشّر ما يناسب هذا المريض — يتناوب المؤشَّرُ وحده، جهازٌ مساعدٌ في كلّ جلسة؛ والأفضلُ جهازٌ أو اثنان."}
      </p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {options.map((o) => {
          const on = lines.some((l) => lineKeyOf(l) === lineKeyOf(o));
          return (
            <label key={lineKeyOf(o)} className={`flex items-start gap-2 rounded border bg-white p-2 cursor-pointer ${on ? "border-violet-400" : ""}`}
              data-testid={`plan-adjunct-${lineKeyOf(o)}`}>
              <Checkbox checked={on} className="mt-0.5"
                onCheckedChange={(v) => setLines((p) => (v ? [...p, { ...o, centreUse: "adjunct" }] : p.filter((l) => lineKeyOf(l) !== lineKeyOf(o))))} />
              <span className="min-w-0">
                <span className="text-sm font-medium">{en ? deviceLineName(o.nameEn ?? "", o.variantEn ?? o.variantAr) : deviceLineName(o.nameAr ?? "", o.variantAr)}</span>
                {o.minutes ? <span className="text-xs text-muted-foreground"> · {o.minutes} {en ? "min" : "د"}</span> : null}
                {isScheduled(o) ? <span className="text-xs text-sky-800"> · {scheduleLabel(o, lang)}</span> : null}
                {localizedText(o, "parameters", lang).text && (
                  <div className="text-[11px] text-muted-foreground whitespace-pre-wrap line-clamp-3">{localizedText(o, "parameters", lang).text}</div>
                )}
              </span>
            </label>
          );
        })}
      </div>
      {picked.length > 2 && (
        <p className="text-xs text-amber-800" data-testid="plan-adjunct-many">
          {en ? `${picked.length} adjuncts rotate — each reaches the patient about once every ${picked.length} sessions.`
            : `${picked.length} أجهزة مساعدة تتناوب — يصل كلٌّ منها المريضَ نحو مرّةٍ كلَّ ${picked.length} جلسات.`}
        </p>
      )}
    </div>
  );
}

/**
 * §4.hi (الثغرةُ ١) — **خطّةٌ يدوية والمريضُ له خطّةُ Bionic AI معتمَدة**: تقف («بدء العلاج» و«اعتماد» والتنفيذ) حتى تُوقَف تلك أو يسمح بها المعتمِدُ
 * بسببٍ مكتوب — فإن سُمح بها قال الشريطُ مَن ولماذا ومتى (والسماحُ باسم الترحيل لخطّةٍ كانت تُنفَّذ يومَ القاعدة).
 */
export function ParallelOpusBanner({ view, status, onPermit }: { view: ParallelOpusView; status: string; onPermit?: () => void }) {
  if (view.blocked) {
    return (
      <div className="rounded-md border-2 border-amber-400 bg-amber-50 p-2 text-sm text-amber-950 space-y-1.5 print:hidden" dir="rtl" data-testid="plan-parallel-blocked">
        <div className="flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="min-w-0 flex-1">{view.blockedText}.</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view.opusPlanId && (
            <Link href={`/physio/plans/${view.opusPlanId}`} className="text-xs text-amber-900 underline underline-offset-2" data-testid="link-parallel-opus">افتح خطّة {AI_BRAND}</Link>
          )}
          {view.canPermit && onPermit
            ? <Button size="sm" variant="outline" className="border-amber-400 text-amber-900" onClick={onPermit} data-testid="button-parallel-permit">اسمح بخطّةٍ موازية</Button>
            : <span className="text-[11px] text-amber-900" data-testid="text-parallel-who">
                {/* «والمسوّدةُ…» لما لم يبدأ وحده — المعتمَدةُ الواقفةُ ليست مسوّدة. */}
                يسمح بها المسؤولُ أو المشرفُ العام{status === "approved" ? " — وحتى ذلك لا تُنفَّذ جلساتُها." : " — والمسوّدةُ تُكتب وتُعدَّل كما هي."}
              </span>}
        </div>
      </div>
    );
  }
  if (!view.permit) return null;
  const at = new Date(view.permit.at).toLocaleDateString("ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" });
  return (
    <p className="text-xs rounded-md border border-slate-300 bg-slate-50 px-2 py-1 text-slate-800 print:hidden" dir="rtl" data-testid="plan-parallel-permit">
      موازيةٌ لخطّة {AI_BRAND}{view.opusPlanId ? "" : " (لم تعد نافذة)"} — سُمح بها: {view.permit.reason ?? "—"} · {view.permit.byName ?? "—"} · {at}
    </p>
  );
}
