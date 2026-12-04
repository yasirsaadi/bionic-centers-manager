import { useEffect, useRef, useState } from "react";
import { V1_NO_AI_NOTICE } from "@/lib/ai_access";
import { useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Stethoscope, Lock, Plus, Printer, FilePlus2, Clock, Pencil, History, CheckCircle2, Trash2, ShieldAlert, Send } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NEW_EXAM_REQUEST_LABEL, type NewExamRequestDepartment } from "@shared/new_exam_request";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { formatDateIraq, formatTimeIraq } from "@/lib/utils";
import {
  EXAM_CANCEL_OPERATION_EXISTS,
  SPECIALTY_COLORS,
  isMedicalSpecialty,
  specialtyLabel,
  type MedicalSpecialty,
} from "@shared/medical";
import { NewExamDialog } from "./NewExamDialog";
import { examNarrativeRows, isSheetExamType } from "@shared/exam_sheet";
import { readStoredAssessment, type Lang, type PhysioInitialAssessment } from "@shared/physio_initial_assessment";
import { InitialAssessmentSheet } from "@/components/physio/InitialAssessmentSheet";
import { ExamV2Form } from "@/components/physio/ExamV2Form";
import { RedFlagReviewBox } from "@/components/physio/RedFlagReviewBox";
import { ExamAttachments } from "@/components/physio/ExamAttachments";
import { OpusPanel } from "@/components/physio/OpusPanel";
import type { OpusJobSummary } from "@/lib/opus_agent";
import {
  anyAssessmentEnglishText, anyAssessmentGapsText, anyAssessmentSummaryAr, assessmentFormLabel, initialHideFor, isExamV2, redFlagsOf,
  type AgentGate, type RedFlagReviewSummary,
} from "@shared/physio_exam_v2";
import { baghdadTodayYmd } from "@shared/visit_date";
import { openIntakeSheetPrint } from "@/components/intake/DeviceSheetsBox";
import { useBranchSession } from "@/components/BranchGate";
import { AdministrativeReversalDialog } from "@/components/AdministrativeReversalDialog";
import { buildAmputationSite, deviceSpecsForSpecialty, type InjuryEntry } from "@shared/case_fields";
import { LIMB_SPEC_KEYS, limbSpecView } from "@shared/limb_specs";
import { hasRole } from "@shared/user_roles";
import { AiAssistedBadge } from "@/components/physio/AiAssistedBadge";
import { aiAssistedOf, draftFetch, draftJobStatusLabel, draftKey, type DraftState } from "@/lib/exam_draft";
import { opusPost } from "@/lib/opus_agent";

// Render the signed decision as label/value lines, using the very same field
// definitions the form wrote it with, so nothing can drift out of sync.
function prescriptionLines(exam: Exam): { label: string; value: string }[] {
  const rx = exam.prescription;
  if (!rx || typeof rx !== "object") return [];
  const out: { label: string; value: string }[] = [];

  // The amputation decision leads: it is what defines the limb. Rendered from
  // the same composer that writes the patient column, so the exam shows
  // exactly the string the rest of the app carries.
  if (exam.caseType === "prosthetic" && typeof rx.amputationType === "string" && rx.amputationType) {
    const site = buildAmputationSite(rx);
    if (site) out.push({ label: "موقع البتر", value: site });
  }
  //  **خاناتُ الطرف بحسب البتر** (§4.de) — ولمبتور الطرفين المختلفين «يمين: … · يسار: …»؛ وما سواها كما كُتب.
  if (exam.caseType === "prosthetic") {
    const view = limbSpecView(rx, buildAmputationSite(rx));
    if (view.mode === "identical") {
      out.push(view.slots.length > 2
        ? { label: "الأطراف", value: "متماثلة — مواصفاتٌ واحدة لها كلّها" }
        : { label: "الطرفان", value: "متماثلان — مواصفاتٌ واحدة للطرفين" });
    }
    if (view.notMadeSlots.length) out.push({ label: "لا يُصنع في هذا الطلب", value: view.notMadeSlots.map((s) => s.title).join("، ") });
    for (const r of view.rows) if (r.value) out.push({ label: r.label, value: r.value });
  }
  for (const f of deviceSpecsForSpecialty(exam.caseType)) {
    if (exam.caseType === "prosthetic" && LIMB_SPEC_KEYS.includes(f.key)) continue;
    if (typeof rx[f.key] === "string" && rx[f.key].trim()) out.push({ label: f.label, value: rx[f.key] });
  }
  if (typeof rx.injurySide === "string" && rx.injurySide.trim()) {
    out.push({ label: "جهة الإصابة", value: rx.injurySide });
  }
  if (typeof rx.diseaseType === "string" && rx.diseaseType.trim()) {
    out.push({ label: "التشخيص / نوع المرض", value: rx.diseaseType });
  }
  if (Array.isArray(rx.injuries)) {
    const list = (rx.injuries as InjuryEntry[])
      .filter((i) => i && (i.type || i.area))
      .map((i) => [i.type, i.area, i.side].filter(Boolean).join(" — "));
    if (list.length) out.push({ label: "الإصابات", value: list.join("، ") });
  }
  if (typeof exam.deviceCost === "number") {
    // Proposed, not booked: the amount enters the accounts only when reception
    // confirms it in تخصيص.
    out.push({ label: "الكلفة المقترحة", value: `${exam.deviceCost.toLocaleString("en-US")} د.ع` });
  }
  if (exam.proposedExpertName) {
    out.push({ label: "الخبير المقترح", value: exam.proposedExpertName });
  }
  if (Array.isArray(rx.treatments)) {
    const list = (rx.treatments as any[])
      .filter((t) => t?.treatmentType)
      .map((t) => (t.sessionCount ? `${t.treatmentType} (${t.sessionCount} جلسة)` : t.treatmentType));
    if (list.length) out.push({ label: "العلاج الموصوف", value: list.join("، ") });
  }
  return out;
}

interface Addendum {
  id: number;
  doctorName: string;
  body: string;
  signedAt: string;
}

interface Revision {
  id: number;
  version: number;
  doctorName: string | null;
  chiefComplaint: string | null;
  clinicalFindings: string | null;
  diagnosis: string | null;
  plan: string | null;
  notes: string | null;
  prescription?: Record<string, any> | null;
  /** التقييمُ الأوّليّ كما كان في هذه النسخة (ترحيل ١٢١). */
  assessment?: Record<string, any> | null;
  deviceCost?: number | null;
  editedByName: string | null;
  editedAt: string;
}

interface Exam {
  id: number;
  caseType: string;
  prescription?: Record<string, any> | null;
  /** **التقييمُ الأوّليّ للعلاج الطبيعي** (§4.da) — مختومٌ مع المعاينة. */
  assessment?: Record<string, any> | null;
  deviceCost?: number | null;
  proposedExpertUserId?: number | null;
  proposedExpertName?: string | null;
  version?: number;
  doctorId?: number | null;
  editedByName?: string | null;
  editedAt?: string | null;
  revisions?: Revision[];
  doctorName: string;
  chiefComplaint: string | null;
  clinicalFindings: string | null;
  diagnosis: string | null;
  plan: string | null;
  notes: string | null;
  signedAt: string;
  addenda: Addendum[];
  /** **يقوله الخادم** — الشاشةُ لا تخمّن مَن يُلغي. */
  canCancel?: boolean;
  /** §4.hf (التكملة) — مَن يعدّلها بقاعدة الخادم: الموقِّعُ أو كاتبةُ مسوّدتها أو المديرُ المسؤول. */
  canEdit?: boolean;
  /** مَن كتب المعاينةَ في مسوّدتها (قد يختلف عن الموقِّع). */
  draftAuthorId?: number | null;
  draftAuthorName?: string | null;
  /**
   * متابعةُ هذه المعاينة — هويّةُ عمليةِ الجهاز التي يصحّحها المسؤول.
   *
   * `null` ⟶ معاينةٌ سريريةٌ بلا عمليةِ جهاز (علاجٌ طبيعي مثلاً)، فلا
   * يظهر عليها بابُ التصحيح الإداريّ إطلاقاً.
   */
  reversalFollowupId?: number | null;
  /** آخرُ طلب اعتمادٍ للعلامة الحمراء وبوّابةُ الوكيل (ترحيل ١٩٨، §4.gz) — للمعاينة الإلزامية وحدها. */
  redFlagReview?: RedFlagReviewSummary | null;
  agentGate?: AgentGate | null;
  /** حالُ وظيفة Opus لهذه المعاينة (§4.ha) — الحالةُ والمرحلةُ وحدهما. */
  opusJob?: OpusJobSummary | null;
}

interface ExamsResponse {
  exams: Exam[];
  pending: string[];
  canWriteMedicalExam: boolean;
  specialties: MedicalSpecialty[];
  /** Branch manager / admin — may revise anyone's exam. */
  canManageExams: boolean;
  userId: number | null;
  /** المسؤولُ والمشرفُ العام — يعتمدان العلامةَ الحمراء (§4.gz). */
  canApproveRedFlags?: boolean;
}


function accent(caseType: string) {
  return isMedicalSpecialty(caseType)
    ? SPECIALTY_COLORS[caseType]
    : { badge: "bg-slate-100 text-slate-700 border-slate-200", dot: "bg-slate-400", ring: "border-slate-200" };
}

/**
 * The patient's clinical thread: every signed exam, newest first, one colour
 * per specialty so a patient treated by two departments reads as two stories
 * under one identity.
 *
 * Everyone sees this card. Only a doctor granted the matching specialty sees
 * the write controls, and nothing here can edit or delete an existing record —
 * corrections are appended as dated addenda.
 */
export function PatientMedicalExams({
  patientId,
  patientName,
  branchName,
  requestDepartments = [],
}: {
  patientId: number;
  patientName?: string | null;
  branchName?: string | null;
  /** أقسامُ الملفّ التي يُطلب لها «طلب معاينة جديدة» (§4.el) — من أعلام المريض (`newExamDepartmentsOf`). */
  requestDepartments?: NewExamRequestDepartment[];
}) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const [examOpen, setExamOpen] = useState(false);
  const [preferredSpecialty, setPreferredSpecialty] = useState<string | null>(null);
  const [addendumFor, setAddendumFor] = useState<Exam | null>(null);
  const [addendumBody, setAddendumBody] = useState("");
  const [editing, setEditing] = useState<Exam | null>(null);
  const [historyOf, setHistoryOf] = useState<Exam | null>(null);
  //  **«عرض التقييم الأوّلي»** — لكلّ مَن يرى المريض (المعالج والاستقبال…) بلغة الورقة أو بالعربية.
  const [assessView, setAssessView] = useState<{ a: PhysioInitialAssessment; title: string; diagnosis?: string } | null>(null);
  const [assessLang, setAssessLang] = useState<Lang>("en");
  const [cancelling, setCancelling] = useState<Exam | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  //  ══ **بابُ التصحيح الإداريّ الثالث** (ترحيل ٠٦٤) ═════════════════════
  //  المسؤولُ يقرأ الخطأ على بطاقة المعاينة أحياناً — «هذه معاينةُ مريضٍ
  //  آخر» — فلا يُطلَب منه أن يبحث عن الشاشة التي فيها الزرّ.
  //  **والحجبُ عرضٌ لا إذن**: الخادمُ يفحص الدورَ والفرعَ في كلّ نداء.
  const session = useBranchSession();
  const mayReverse = Boolean(session?.isAdmin) || hasRole(session, "branch_manager");
  //  ══ **«طلب معاينة جديدة» للاستعلامات** (§4.el) ══ صلاحيةُ التسجيل نفسُها («مثل صلاحيات التسجيل لاول مرة» — المالك)،
  //  والخادمُ يعيد فحصَها والفرعَ. يفتح ورقةَ القسم مملوءةً بالملفّ، ثمّ «إرسال للمعاينة».
  const mayRequest = (Boolean(session?.isAdmin) || session?.permissions?.canAddPatients === true) && requestDepartments.length > 0;
  const openRequest = (d: NewExamRequestDepartment) => setLocation(`/patients/${patientId}/new-exam?dept=${d}`);
  const [reversalFor, setReversalFor] = useState<number | null>(null);

  const queryKey = [`/api/medical/patients/${patientId}/exams`];

  const { data } = useQuery<ExamsResponse>({
    queryKey,
    enabled: !!patientId,
    queryFn: async () => {
      const res = await fetch(`/api/medical/patients/${patientId}/exams`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("تعذّر تحميل المعاينات");
      return res.json();
    },
  });

  const exams = data?.exams ?? [];
  const pending = data?.pending ?? [];
  const mySpecialties = data?.specialties ?? [];
  const isDoctor = Boolean(data?.canWriteMedicalExam) && mySpecialties.length > 0;
  //  ══ §4.he — **«متابعة المعاينة»**: معاينةُ علاجٍ طبيعيّ لم تُوقَّع (مسوّدة) — يكملها كاتبُها أو زميلُه من هنا، ومعها ما عمله Bionic AI ══
  const draftEligible = isDoctor && mySpecialties.includes("physiotherapy" as MedicalSpecialty);
  const draftQ = useQuery<DraftState>({
    queryKey: draftKey(patientId),
    queryFn: () => draftFetch<DraftState>(`/api/physio/patients/${patientId}/exam-draft`, "GET"),
    enabled: !!patientId && draftEligible,
    retry: false,
  });
  const openDraft = draftQ.data?.draft?.status === "open" ? draftQ.data.draft : null;
  //  رابطُ تلغرام (`?exam-draft=1`) يفتح الاستمارةَ على المسوّدة مرّةً واحدة.
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current || !openDraft || typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("exam-draft") !== "1") return;
    autoOpenedRef.current = true;
    setPreferredSpecialty("physiotherapy");
    setExamOpen(true);
  }, [openDraft]);
  //  §4.he (C6) — «أعِد التجربة بالإعدادات الحالية» للمسؤول: تجربةٌ بلا خطّةٍ ولا كتابة، والنتيجةُ في «تكلفة Bionic AI».
  const evalRun = useMutation({
    mutationFn: (v: { examId: number; fast: boolean }) => opusPost<{ job: { id: number } }>(`/api/physio/exams/${v.examId}/eval`, v.fast ? { fast: true } : {}),
    onSuccess: (r, v) => { toast({ title: v.fast ? "بدأت تجربةُ المسار السريع" : "بدأت التجربة", description: "لا تُكتب خطّةٌ ولا يُنبَّه أحد — النتيجةُ وزمنُها في «تكلفة Bionic AI»." });
      setLocation(`/physio/ai-cost?compare=${r.job.id}`); },
    //  §4.hz — غيرُ المؤهَّلة للمسار السريع تُردّ بأسبابها كلِّها قبل أيّ نداءٍ للنموذج.
    onError: (e: any) => toast({ title: "لم تبدأ التجربة", description: e.message, variant: "destructive" }),
  });
  // Mirrors the server rule exactly: the doctor who signed it, or the
  // responsible manager. A different doctor files an addendum instead.
  // A specialty is "decided" once a signed exam exists for it. Derived rather
  // than stored: the exam IS the decision, so a second source of truth could
  // only ever drift from it.
  const decided = Array.from(new Set(exams.map((e) => e.caseType)));
  const canEdit = (exam: Exam) =>
    typeof exam.canEdit === "boolean" ? exam.canEdit
      : Boolean(data?.canManageExams) || (exam.doctorId != null && data?.userId != null && exam.doctorId === data.userId);

  //  ══ إلغاءُ معاينة — **لا `confirm()` من المتصفّح** ═══════════════════
  //  نافذةٌ حقيقية تشرح ما يقع فعلاً وتطلب سبباً: الموظّفُ يضغط «حذف» وهو
  //  يظنّ أن السجلَّ يُمحى، فالنافذةُ هي المكانُ الوحيد الذي يصحّح فهمَه
  //  قبل الفعل — وسببُه يبقى في السجلّ لمن يقرأ بعد شهر.
  const cancelExam = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/medical/exams/${cancelling?.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      if (!res.ok) {
        //  نفسُ إديوم `NewExamDialog`: الجسمُ يُقرأ مرّةً واحدةً ويُحمَل
        //  رمزُه على الخطأ — فلا تُطابَق رسالةٌ عربيّة ليُعرَف ما جرى.
        const body = await res.json().catch(() => null);
        const err: any = new Error(body?.error || "تعذّر إلغاء المعاينة");
        err.code = body?.code ?? null;
        throw err;
      }
      return res.json();
    },
    onSuccess: (out: any) => {
      //  الإلغاءُ يحرّك أكثر من شاشة: السجلّ، وطابورَ الانتظار، وقائمةَ عمل
      //  الطبيب، وحلقةَ الجهاز ومتابعتَها — فتُبطَل كلُّها لا واحدة.
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ["/api/medical/pending"] });
      queryClient.invalidateQueries({ queryKey: ["/api/medical/worklist"] });
      queryClient.invalidateQueries({ queryKey: ["/api/medical-review/queue"] });
      queryClient.invalidateQueries({ queryKey: [`/api/patients/${patientId}/device-episodes`] });
      queryClient.invalidateQueries({ queryKey: [`/api/followups/patient/${patientId}`] });
      queryClient.invalidateQueries({ queryKey: [`/api/patients/${patientId}`] });
      setCancelling(null);
      setCancelReason("");
      //  **والرسالةُ تقول ما وقع فعلاً**: إرجاعُ طلب الجهاز أثرٌ يراه الموظّف
      //  في شاشةٍ أخرى، فيُقال هنا لا يُترك ليُكتشَف.
      toast({
        title: "أُلغيت المعاينة",
        description: out?.episodeReset != null
          ? "بقيت محفوظة في سجل التدقيق، وعاد طلب الجهاز إلى بانتظار المعاينة."
          : "بقيت محفوظة في سجل التدقيق.",
      });
    },
    onError: (e: any) => {
      //  ══ **رفضٌ له بابٌ آخر — يُفتَح، لا يُقال ويُترَك** ═══════════
      //  المعاينةُ بعد البيع أو التصنيع لا تُلغى من هنا — وهذا صحيحٌ ولم
      //  يتغيّر: إلغاءُ المعاينة لا يتراجع عن مالٍ ولا عن تصنيع. والبابُ
      //  الصحيح هو «تصحيح / إلغاء العملية»: وضعُ «إلغاء العملية بالكامل»
      //  يعكس البيعَ أوّلاً **ثمّ يسحب المعاينة بشاهدة ٠٦١ نفسِها**
      //  (`admin_reversal/store.ts` ⟶ `writeExamCancellation`) — فهو يؤدّي ما أراده
      //  الضاغطُ وزيادةً، بالترتيب الآمن.
      //
      //  وكان الموظّف يقرأ «ألغِ العملية من مسارها أولاً» ولا يُقال له أين
      //  ذلك المسار — والزرُّ إلى جانبِ زرّه على البطاقة نفسِها.
      //
      //  **والصلاحياتُ كما هي حرفاً**: `mayReverse` هي نفسُها التي تحكم
      //  ظهورَ الزرّ أعلاه. فطبيبٌ عاديّ (صاحبُ المعاينة غيرُ مدير) لا
      //  يُفتَح له شيءٌ ويبقى يقرأ الرسالةَ كما اليوم. **والحجبُ عرضٌ لا
      //  إذن**: نقطتا التصحيح تفحصان الدورَ والفرعَ في كلّ نداء كما كانتا.
      const target = cancelling?.reversalFollowupId ?? null;
      if (e?.code === EXAM_CANCEL_OPERATION_EXISTS && mayReverse && target !== null) {
        setCancelling(null);
        setCancelReason("");
        setReversalFor(target);
        toast({
          title: "لا تُلغى المعاينة بعد تنفيذ العملية",
          description:
            "فُتحت نافذة «تصحيح / إلغاء العملية» — منها تُراجع العملية ويُسحب"
            + " أثرُها قبل سحب المعاينة.",
        });
        return;
      }
      toast({ title: "تعذّر الإلغاء", description: e?.message, variant: "destructive" });
    },
  });

  const saveAddendum = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/medical/exams/${addendumFor?.id}/addenda`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ body: addendumBody }),
      });
      if (!res.ok) throw new Error((await res.json())?.error || "تعذّر حفظ الملحق");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      setAddendumFor(null);
      setAddendumBody("");
      toast({ title: "أُضيف الملحق إلى المعاينة" });
    },
    onError: (err: any) =>
      toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });

  // Official print sheet. Opened in its own window so the app's layout, sidebar
  // and colours never leak into a document that goes into a patient file.
  const printExam = (exam: Exam) => {
    //  **معاينةُ جهازٍ تُطبع استمارتَه مكتملة** (ملاحظاتُ المالك ٢٠٢٦-١٠-٠٨، §4.cq): «حين أضغط طباعة بعد الحسم تظهر الورقةُ تماماً
    //  بعد أن اكتملت معلوماتُها» — ورقةُ الاستعلامات والطبيب والمواصفات والمبلغ والمراجعات معاً. وما ليس جهازاً بعينه يُطبع كما كان.
    const episodeOfExam = (exam as any).deviceEpisodeId as number | null | undefined;
    if (isSheetExamType(exam.caseType) && episodeOfExam) {
      openIntakeSheetPrint(patientId, episodeOfExam);
      return;
    }
    //  **«المعاينة الطبية» باسمها** لمعاينة الأطراف والمساند على الاستمارة (§4.cq، ٢ب) — والقديمةُ بخاناتها كما كُتبت.
    const rows = examNarrativeRows(exam.caseType, exam as any)
      .map((f) => `<tr><th>${f.label}</th><td>${f.value.replace(/\n/g, "<br/>")}</td></tr>`)
      .join("");
    const addenda = exam.addenda
      .map(
        (a) =>
          `<div class="add"><b>ملحق — ${a.doctorName}</b> <span>${formatDateIraq(a.signedAt)} ${formatTimeIraq(a.signedAt)}</span><p>${a.body.replace(/\n/g, "<br/>")}</p></div>`,
      )
      .join("");

    const rxRows = prescriptionLines(exam)
      .map((l) => `<tr><th>${l.label}</th><td>${l.value}</td></tr>`)
      .join("");
    //  **التقييمُ الأوّليّ يُطبع مع معاينته** — لا يضيع منه سطر (§4.da).
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    //  والإلزاميّةُ (§4.gz) بكلّ خاناتها والعلاماتِ الحمراء بأجوبتها.
    const stored = readStoredAssessment(exam.assessment);
    const assessText = anyAssessmentEnglishText(stored, { today: baghdadTodayYmd() });
    const assessBlock = assessText
      ? `<h2 style="font-size:15px;margin:22px 0 8px">Physiotherapy Initial Assessment — التقييم الأوّلي</h2><div dir="ltr" style="font-size:13px;white-space:pre-wrap;border:1px solid #e5e7eb;border-radius:8px;padding:10px 14px">${esc(assessText)}</div><div style="font-size:11px;color:#666;margin-top:4px" dir="ltr">${assessmentFormLabel(stored)}</div>`
      : "";

    const win = window.open("", "_blank", "width=900,height=1000");
    if (!win) return;
    win.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8">
<title>معاينة طبية — ${patientName ?? ""}</title>
<style>
  body{font-family:'Segoe UI',Tahoma,sans-serif;padding:32px;color:#111;line-height:1.8}
  h1{font-size:20px;margin:0 0 4px}
  .sub{color:#555;font-size:13px;margin-bottom:18px}
  .meta{display:flex;gap:24px;flex-wrap:wrap;font-size:13px;background:#f6f8fa;padding:12px 16px;border-radius:10px;margin-bottom:18px}
  table{width:100%;border-collapse:collapse;font-size:14px}
  th{text-align:right;width:150px;vertical-align:top;padding:10px;background:#fafafa;border:1px solid #e5e7eb;font-weight:600}
  td{padding:10px;border:1px solid #e5e7eb}
  .add{margin-top:14px;padding:10px 14px;border-right:3px solid #999;background:#fbfbfb;font-size:13px}
  .add span{color:#666}
  .sign{margin-top:36px;display:flex;justify-content:space-between;font-size:13px}
  .sign div{border-top:1px solid #333;padding-top:6px;min-width:220px;text-align:center}
</style></head><body>
<h1>${branchName ? branchName + " — " : ""}معاينة طبية</h1>
<div class="sub">اختصاص: ${specialtyLabel(exam.caseType)}</div>
<div class="meta">
  <span><b>المريض:</b> ${patientName ?? "—"}</span>
  <span><b>الطبيب:</b> ${exam.doctorName}</span>
  <span><b>التاريخ:</b> ${formatDateIraq(exam.signedAt)} — ${formatTimeIraq(exam.signedAt)}</span>
</div>
<table>${rows}</table>
${rxRows ? `<h2 style="font-size:15px;margin:22px 0 8px">الوصفة</h2><table>${rxRows}</table>` : ""}
${assessBlock}
${addenda}
<div class="sign"><div>توقيع الطبيب: ${exam.doctorName}</div><div>ختم المركز</div></div>
</body></html>`);
    win.document.close();
    win.focus();
    win.print();
  };

  // Hide the card entirely only when there is nothing to show AND nothing the
  // viewer could do about it — otherwise the pending badges are the point.
  if (exams.length === 0 && pending.length === 0 && !isDoctor && !mayRequest) return null;
  const openDraftExam = () => { setPreferredSpecialty("physiotherapy"); setExamOpen(true); };
  //  العلاجُ الطبيعيّ لا يُطلب له وهو ينتظر — طلبُ الجهاز يتعدّد (لكلّ جهازٍ طلبُه).
  const requestWaiting = (d: NewExamRequestDepartment) => d === "physiotherapy" && pending.includes("physiotherapy");

  return (
    <>
      {/*  **النافذةُ نفسُها التي تفتحها البطاقتان الأخريان** — بهويّةِ
          المتابعة التي كتبها التوقيع، ولا نقطةَ تصحيحٍ ثانية. */}
      <AdministrativeReversalDialog
        open={reversalFor !== null}
        onOpenChange={(v) => { if (!v) setReversalFor(null); }}
        patientId={patientId}
        target={{ followupId: reversalFor }}
      />
      <Card className="p-4 rounded-2xl border-teal-300/60 bg-teal-50/40">
        <div className="flex items-start justify-between gap-3 mb-3 flex-wrap">
          <h3 className="font-bold text-sm flex items-center gap-2 text-teal-800">
            <Stethoscope className="w-4 h-4" /> معاينة الطبيب
            {exams.length > 0 && (
              <span className="text-xs font-normal text-muted-foreground">
                ({exams.length} معاينة)
              </span>
            )}
          </h3>

          <div className="flex flex-wrap items-center gap-2">
          {mayRequest && (requestDepartments.length === 1 ? (
            <>
              {/*  **سببُ التعطيل مكتوبٌ لا مخبّأٌ في تلميح** — التلميحُ لا يظهر على الهاتف والآيباد (سؤالُ المالك ٢٠٢٦-١٠-١٧). */}
              {requestWaiting(requestDepartments[0]) && (
                <span className="text-xs text-amber-800" data-testid="request-new-exam-waiting">
                  بانتظار معاينة العلاج الطبيعي في «معايناتي» — يُطلب غيرُها بعد توقيعها
                </span>
              )}
              <Button size="sm" variant="outline" className="h-8 border-teal-300 text-teal-800 bg-white"
                disabled={requestWaiting(requestDepartments[0])}
                onClick={() => openRequest(requestDepartments[0])} data-testid="button-request-new-exam">
                <Send className="w-4 h-4 ml-1" /> {NEW_EXAM_REQUEST_LABEL}
              </Button>
            </>
          ) : (
            <DropdownMenu dir="rtl">
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" className="h-8 border-teal-300 text-teal-800 bg-white" data-testid="button-request-new-exam">
                  <Send className="w-4 h-4 ml-1" /> {NEW_EXAM_REQUEST_LABEL}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">لأيّ قسم؟</DropdownMenuLabel>
                {requestDepartments.map((d) => (
                  <DropdownMenuItem key={d} disabled={requestWaiting(d)} onSelect={() => openRequest(d)} data-testid={`request-new-exam-${d}`}>
                    {specialtyLabel(d)}{requestWaiting(d) ? " — بانتظار المعاينة" : ""}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ))}
          {isDoctor && (
            <Button
              size="sm"
              className="h-8"
              onClick={() => {
                // Seed the specialty the doctor is most likely here for: one
                // that is waiting on them. The dialog falls back to their only
                // specialty when there is nothing pending.
                setPreferredSpecialty(
                  pending.find((p) => mySpecialties.includes(p as MedicalSpecialty)) ?? null,
                );
                setExamOpen(true);
              }}
              data-testid="button-new-medical-exam"
            >
              <Plus className="w-4 h-4 ml-1" /> معاينة جديدة
            </Button>
          )}
          </div>
        </div>

        {openDraft && (
          <div className="mb-3 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-xs text-sky-900 flex flex-wrap items-center gap-2" data-testid="exam-draft-banner">
            <span className="min-w-0 flex-1">
              معاينةُ علاجٍ طبيعيّ لم تُوقَّع بدأها <b>{openDraft.authorName}</b> — آخرُ حفظ {formatDateIraq(openDraft.updatedAt)} {formatTimeIraq(openDraft.updatedAt)}
              {draftQ.data?.job && <span className="block text-violet-800" data-testid="exam-draft-banner-ai">Bionic AI: {draftJobStatusLabel(draftQ.data.job)}</span>}
            </span>
            <Button size="sm" className="h-8" onClick={openDraftExam} data-testid="button-resume-exam-draft">متابعة المعاينة</Button>
          </div>
        )}
        {/* Which specialties the doctor has DECIDED — the positive counterpart to
            the pending badge, so the state reads as "settled" rather than merely
            "no longer nagging", and reception knows it may assign and collect. */}
        {decided.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-3">
            {decided.map((c) => (
              <Badge
                key={`decided-${c}`}
                variant="outline"
                className="bg-green-100 text-green-800 border-green-200 font-normal text-xs"
                data-testid={`badge-decided-${c}`}
              >
                <CheckCircle2 className="w-3 h-3 ml-1" />
                تم تحديد {specialtyLabel(c)}
              </Badge>
            ))}
          </div>
        )}

        {/* Who is still waiting, per specialty. */}
        {pending.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-3">
            {pending.map((p) => (
              <Badge
                key={p}
                variant="outline"
                className="bg-amber-100 text-amber-800 border-amber-200 font-normal text-xs"
                data-testid={`badge-pending-exam-${p}`}
              >
                <Clock className="w-3 h-3 ml-1" />
                بانتظار معاينة {specialtyLabel(p)}
              </Badge>
            ))}
          </div>
        )}

        {exams.length === 0 ? (
          <p className="text-xs text-muted-foreground">لا توجد معاينات بعد.</p>
        ) : (
          <div className="space-y-3">
            {exams.map((exam) => {
              const a = accent(exam.caseType);
              const canAppend =
                isDoctor && mySpecialties.includes(exam.caseType as MedicalSpecialty);
              return (
                <div
                  key={exam.id}
                  className={`rounded-xl border bg-white p-3 ${a.ring}`}
                  data-testid={`medical-exam-${exam.id}`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`w-2 h-2 rounded-full ${a.dot}`} />
                      <Badge variant="outline" className={`${a.badge} font-normal text-xs`}>
                        {specialtyLabel(exam.caseType)}
                      </Badge>
                      {exam.draftAuthorId != null && exam.draftAuthorId !== exam.doctorId && exam.draftAuthorName
                        ? <span className="text-xs font-semibold" data-testid={`exam-authors-${exam.id}`}>كتبَ المعاينة: {exam.draftAuthorName} · وقّعها: {exam.doctorName}</span>
                        : <span className="text-xs font-semibold">{exam.doctorName}</span>}
                      <span className="text-xs text-muted-foreground">
                        {formatDateIraq(exam.signedAt)} — {formatTimeIraq(exam.signedAt)}
                      </span>
                      <span
                        className="text-[10px] text-muted-foreground flex items-center gap-1"
                        title="سجلّ موقّع — كل نسخة سابقة محفوظة"
                      >
                        <Lock className="w-3 h-3" /> موقّعة
                      </span>
                      {exam.caseType === "physiotherapy" && <AiAssistedBadge assessment={exam.assessment} testId={`exam-ai-tag-${exam.id}`} />}
                      {(exam.version ?? 1) > 1 && (
                        <button
                          type="button"
                          onClick={() => setHistoryOf(exam)}
                          className="text-[10px] text-amber-800 bg-amber-100 border border-amber-200 rounded px-1.5 py-0.5 flex items-center gap-1 hover:bg-amber-200"
                          title="عرض النسخ السابقة"
                          data-testid={`button-exam-history-${exam.id}`}
                        >
                          <History className="w-3 h-3" />
                          النسخة {exam.version}
                          {exam.editedByName ? ` — عدّلها ${exam.editedByName}` : ""}
                        </button>
                      )}
                    </div>
                    {/*  **ينكسر سطراً على الهاتف** — أزرارُ المسؤول الأربعة كانت سطراً واحداً بعرض ٤١٤ نقطة على شاشةٍ عرضُها ٣٩٠،
                        فتنزلق صفحةُ المريض كلُّها يميناً ويساراً (ملاحظةُ المالك ٢٠٢٦-١٠-٠٨). */}
                    <div className="flex flex-wrap items-center gap-1 min-w-0">
                      {canAppend && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => {
                            setAddendumFor(exam);
                            setAddendumBody("");
                          }}
                          data-testid={`button-add-addendum-${exam.id}`}
                        >
                          <FilePlus2 className="w-3.5 h-3.5 ml-1" /> ملحق
                        </Button>
                      )}
                      {canEdit(exam) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => setEditing(exam)}
                          data-testid={`button-edit-exam-${exam.id}`}
                        >
                          <Pencil className="w-3.5 h-3.5 ml-1" /> تعديل
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs"
                        onClick={() => printExam(exam)}
                        data-testid={`button-print-exam-${exam.id}`}
                      >
                        <Printer className="w-3.5 h-3.5 ml-1" /> طباعة
                      </Button>
                      {session?.isAdmin && exam.caseType === "physiotherapy" && isExamV2(exam.assessment) && exam.opusJob && (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-violet-800" disabled={evalRun.isPending}
                          onClick={() => evalRun.mutate({ examId: exam.id, fast: false })} data-testid={`button-exam-eval-${exam.id}`}
                          title="تجربةٌ بلا خطّةٍ ولا كتابة — تُقارن بما كتبه أوّلاً">
                          أعِد التجربة بالإعدادات الحالية
                        </Button>
                      )}
                      {/*  §4.hz — المسارُ السريع تجربةٌ وحدها: على أيّ معاينةٍ إلزامية موقّعة (ولو لم يكتب لها Bionic AI شيئاً) — فتُقاس حالاتٌ اصطناعية بالنموذج الحقيقيّ. */}
                      {session?.isAdmin && exam.caseType === "physiotherapy" && isExamV2(exam.assessment) && (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-sky-800" disabled={evalRun.isPending}
                          onClick={() => evalRun.mutate({ examId: exam.id, fast: true })} data-testid={`button-exam-eval-fast-${exam.id}`}
                          title="تجربةُ المسار السريع — بلا خطّةٍ ولا كتابة، والزمنُ في «تكلفة Bionic AI»">
                          تجربة المسار السريع
                        </Button>
                      )}
                      {/*  **«حذف» في الشاشة = إلغاءٌ مؤرشف في القاعدة.**
                          الموظّفُ يفهم «حذف»، والنظامُ لا يمحو شيئاً: صفُّ
                          إلغاءٍ يُضاف فتخرج المعاينةُ من السجلّ الفعّال
                          ويبقى الأصلُ وتوقيعُه وملاحقُه كما هي. ولا يظهر
                          الزرُّ إلّا حين يقول الخادمُ إن هذا المستخدم يملكه. */}
                      {exam.canCancel && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs text-destructive hover:text-destructive"
                          onClick={() => { setCancelling(exam); setCancelReason(""); }}
                          data-testid={`button-cancel-exam-${exam.id}`}
                        >
                          <Trash2 className="w-3.5 h-3.5 ml-1" /> حذف
                        </Button>
                      )}
                      {/*  **تصحيحٌ إداريٌّ للعملية — لا سحبٌ للتوقيع.**
                          «حذف» أعلاه قرارٌ سريريّ لصاحب المعاينة؛ وهذا
                          قرارٌ إداريٌّ يعكس البيعَ والتصنيع. ولا يظهر إلّا
                          حين تكون لهذه المعاينة **عمليةُ جهازٍ فعلاً** —
                          فمعاينةُ علاجٍ طبيعي لا عمليةَ لها. */}
                      {mayReverse && exam.reversalFollowupId && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs text-amber-800 hover:text-amber-900"
                          onClick={() => setReversalFor(exam.reversalFollowupId ?? null)}
                          data-testid={`button-open-reversal-exam-${exam.id}`}
                        >
                          <ShieldAlert className="w-3.5 h-3.5 ml-1" /> تصحيح / إلغاء العملية
                        </Button>
                      )}
                    </div>
                  </div>

                  {readStoredAssessment(exam.assessment) && (
                    <div className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50/60 p-2 flex flex-wrap items-center gap-2" data-testid={`exam-assessment-${exam.id}`}>
                      <div className="text-xs flex-1 min-w-[12rem]">
                        <span className="font-bold text-emerald-900">{isExamV2(exam.assessment) ? "المعاينة الإلزامية: " : "التقييم الأوّلي: "}</span>
                        <span dir="auto">{anyAssessmentSummaryAr(readStoredAssessment(exam.assessment), { today: baghdadTodayYmd(), diagnosis: exam.diagnosis })}</span>
                        {/*  **ما نقص يبقى ظاهراً** — الأولى بلا إلزام (قرارُ المالك ٢٠٢٦-١٠-١٠)، والثانيةُ لا تُحفظ ناقصة (§4.gz). */}
                        {anyAssessmentGapsText(readStoredAssessment(exam.assessment), exam.diagnosis ?? "") && (
                          <div className="mt-1 text-[11px] text-amber-800" data-testid={`exam-assessment-gaps-${exam.id}`}>
                            تنبيه — {anyAssessmentGapsText(readStoredAssessment(exam.assessment), exam.diagnosis ?? "")}
                          </div>
                        )}
                      </div>
                      <Button size="sm" variant="outline" className="h-7 text-xs"
                        onClick={() => setAssessView({ a: readStoredAssessment(exam.assessment)!, title: `${exam.doctorName} — ${formatDateIraq(exam.signedAt)} ${formatTimeIraq(exam.signedAt)}`, diagnosis: exam.diagnosis ?? "" })}
                        data-testid={`button-view-assessment-${exam.id}`}>
                        {isExamV2(exam.assessment) ? "عرض المعاينة" : "عرض التقييم الأوّلي"}
                      </Button>
                    </div>
                  )}
                  {/*  **اعتمادُ العلامة الحمراء** (§4.gz) — لمعاينةٍ إلزامية فيها «نعم». */}
                  {/*  وطلبٌ معلَّقٌ أو مرفوضٌ يبقى ظاهراً ولو مُحيت العلاماتُ بعده — يوقف المعاينةَ حتى يقرّر معتمِد. */}
                  {isExamV2(exam.assessment) && (redFlagsOf(exam.assessment).length > 0
                    || exam.redFlagReview?.status === "pending" || exam.redFlagReview?.status === "rejected") && (
                    <RedFlagReviewBox examId={exam.id} patientId={patientId} assessment={exam.assessment}
                      review={exam.redFlagReview ?? null} gate={exam.agentGate ?? null} examinerId={exam.doctorId ?? null}
                      isAuthor={exam.doctorId != null && exam.doctorId === data?.userId} canApprove={Boolean(data?.canApproveRedFlags)} />
                  )}
                  {/*  **Bionic AI يكتب الخطّةَ من المعاينة** (§4.ha) — للمعاينة الإلزامية وحدها؛ والخادمُ يقول مَن يشغّل ومَن يرى. */}
                  {/*  §4.hf (المراجعة) — معاينةٌ وُقّعت بالأولى بلا Bionic AI: سطرٌ يقول كيف يُستعان (لا زرَّ على بطاقتها — لا ورقةَ سلامة). */}
                  {exam.caseType === "physiotherapy" && !isExamV2(exam.assessment) && aiAssistedOf(exam.assessment) === false && (
                    <p className="mb-2 text-xs text-slate-600 rounded-md border border-slate-200 bg-slate-50 px-2 py-1" data-testid={`opus-v1-${exam.id}`}>{V1_NO_AI_NOTICE}</p>
                  )}
                  {/*  §4.im التكملة — مرفقاتُ المعاينة بعد توقيعها: الأخصائيُّ يضيف وينتظر الاعتماد، والمسؤولُ والمشرفُ العام يضيفان ويعتمدان. */}
                  {exam.caseType === "physiotherapy" && <ExamAttachments examId={exam.id} />}
                  {exam.caseType === "physiotherapy" && isExamV2(exam.assessment) && (
                    <OpusPanel examId={exam.id} patientId={patientId} gate={exam.agentGate ?? null} summary={exam.opusJob ?? null} assessment={exam.assessment} />
                  )}
                  {prescriptionLines(exam).length > 0 && (
                    <div className="mb-2 rounded-lg border border-teal-200 bg-teal-50/60 p-2 space-y-1">
                      <div className="text-[11px] font-bold text-teal-900">الوصفة</div>
                      {prescriptionLines(exam).map((l) => (
                        <div key={l.label} className="text-xs flex gap-2">
                          <span className="text-muted-foreground shrink-0 min-w-[92px]">{l.label}:</span>
                          <span dir="auto" style={{ unicodeBidi: "plaintext" }}>{l.value}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    {examNarrativeRows(exam.caseType, exam as any).map(({ value, ...f }) => {
                      return (
                        <div key={f.key} className="text-sm flex gap-2" data-testid={`exam-text-${exam.id}-${f.key}`}>
                          <span className="text-muted-foreground shrink-0 min-w-[92px]">
                            {f.label}:
                          </span>
                          <span
                            className="whitespace-pre-wrap"
                            dir="auto"
                            style={{ unicodeBidi: "plaintext" }}
                          >
                            {value}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {exam.addenda.length > 0 && (
                    <div className="mt-3 space-y-2 border-t pt-2">
                      {exam.addenda.map((ad) => (
                        <div
                          key={ad.id}
                          className="text-xs bg-slate-50 border-r-2 border-slate-300 pr-2 py-1.5 rounded"
                        >
                          <div className="flex items-center gap-2 text-muted-foreground mb-0.5">
                            <span className="font-semibold text-slate-700">ملحق</span>
                            <span>{ad.doctorName}</span>
                            <span>
                              {formatDateIraq(ad.signedAt)} — {formatTimeIraq(ad.signedAt)}
                            </span>
                          </div>
                          <p
                            className="whitespace-pre-wrap"
                            dir="auto"
                            style={{ unicodeBidi: "plaintext" }}
                          >
                            {ad.body}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <NewExamDialog
        patientId={patientId}
        patientName={patientName}
        open={examOpen}
        onOpenChange={setExamOpen}
        preferSpecialty={preferredSpecialty}
        onDone={() => setPreferredSpecialty(null)}
      />

      {/* Same dialog, revising instead of signing. Keyed by exam id so switching
          between two exams re-hydrates the form instead of reusing stale state. */}
      {editing && (
        <NewExamDialog
          key={`edit-${editing.id}`}
          patientId={patientId}
          patientName={patientName}
          open={!!editing}
          onOpenChange={(o) => !o && setEditing(null)}
          exam={editing}
          onDone={() => setEditing(null)}
        />
      )}

      {/* ── التقييمُ الأوّليّ للقراءة (§4.da) ──────────────────────────────── */}
      <Dialog open={assessView !== null} onOpenChange={(o) => !o && setAssessView(null)}>
        <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto overflow-x-hidden" dir="rtl" data-testid="dialog-view-assessment">
          <DialogHeader>
            {/*  زرُّ الإغلاق في الزاوية اليمنى فعلاً (`right-4`) — فالحشوةُ يميناً لا بالجهة المنطقية. */}
            <DialogTitle className="text-primary flex flex-wrap items-center gap-2 pr-10">
              {assessView && isExamV2(assessView.a) ? "معاينة العلاج الطبيعي" : "التقييم الأوّلي للعلاج الطبيعي"}
              <span className="text-xs font-normal text-muted-foreground">{assessView?.title}</span>
            </DialogTitle>
          </DialogHeader>
          {assessView && isExamV2(assessView.a) && (
            <ExamV2Form value={assessView.a} diagnosis={assessView.diagnosis ?? ""} today={baghdadTodayYmd()} testIdPrefix="view-v2" />
          )}
          {/*  **زرُّ اللغة لأقسام الأولى وحدها** — فهو فوقها لا فوق بطاقات الثانية (وهي عربيةٌ وحدها). */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {assessView && isExamV2(assessView.a) && <h3 className="m-0 text-sm font-bold text-slate-800">أقسامُ التقييم الأوّلي</h3>}
            <div className="inline-flex rounded-md border overflow-hidden text-xs ms-auto" role="group" aria-label="لغة الاستمارة">
              {(["en", "ar"] as const).map((l) => (
                <button key={l} type="button" onClick={() => setAssessLang(l)} aria-pressed={assessLang === l}
                  className={assessLang === l ? "px-2.5 py-1 bg-slate-800 text-white" : "px-2.5 py-1 bg-white"} data-testid={`view-assess-lang-${l}`}>
                  {l === "en" ? "English" : "عربي"}
                </button>
              ))}
            </div>
          </div>
          {assessView && (
            <div className="border-2 border-slate-700 min-w-0">
              <InitialAssessmentSheet value={assessView.a} lang={assessLang} onset={assessView.a.onsetAtSigning} testIdPrefix="view-pt"
                hide={initialHideFor(assessView.a)} />
            </div>
          )}
          <p className="text-[11px] text-slate-500" dir="ltr">{assessmentFormLabel(assessView?.a ?? null)}</p>
        </DialogContent>
      </Dialog>

      {/* ── Version history ────────────────────────────────────────────── */}
      <Dialog open={!!historyOf} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent className="sm:max-w-[620px] max-h-[85vh] overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-primary flex items-center gap-2">
              <History className="w-5 h-5" /> النسخ السابقة للمعاينة
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 mt-2">
            <p className="text-xs text-muted-foreground">
              كل تعديل يحفظ النصّ الذي كان قبله. لا شيء يُمحى.
            </p>

            {(historyOf?.revisions ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">لا توجد نسخ سابقة.</p>
            ) : (
              (historyOf?.revisions ?? [])
                .slice()
                .sort((a, b) => b.version - a.version)
                .map((rev) => (
                  <div key={rev.id} className="rounded-xl border bg-slate-50 p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground mb-2">
                      <span className="font-bold text-slate-700">النسخة {rev.version}</span>
                      <span>كتبها {rev.doctorName ?? "—"}</span>
                      <span>
                        استُبدلت في {formatDateIraq(rev.editedAt)} — {formatTimeIraq(rev.editedAt)}
                      </span>
                      {rev.editedByName && <span>بواسطة {rev.editedByName}</span>}
                    </div>
                    <div className="space-y-1">
                      {examNarrativeRows((rev as any).caseType ?? historyOf?.caseType, rev as any).map(({ value, ...f }) => {
                        return (
                          <div key={f.key} className="flex gap-2">
                            <span className="text-muted-foreground shrink-0 min-w-[92px]">
                              {f.label}:
                            </span>
                            <span
                              className="whitespace-pre-wrap"
                              dir="auto"
                              style={{ unicodeBidi: "plaintext" }}
                            >
                              {value}
                            </span>
                          </div>
                        );
                      })}
                      {readStoredAssessment(rev.assessment) && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-muted-foreground shrink-0 min-w-[92px]">التقييم الأوّلي:</span>
                          <span className="text-xs" dir="auto">{anyAssessmentSummaryAr(readStoredAssessment(rev.assessment), { diagnosis: rev.diagnosis })}</span>
                          <Button size="sm" variant="ghost" className="h-6 text-xs px-2"
                            onClick={() => setAssessView({ a: readStoredAssessment(rev.assessment)!, title: `النسخة ${rev.version} — ${rev.doctorName ?? ""}`, diagnosis: rev.diagnosis ?? "" })}
                            data-testid={`button-view-assessment-rev-${rev.id}`}>عرض</Button>
                        </div>
                      )}
                      {rev.deviceCost != null && (
                        <div className="flex gap-2">
                          <span className="text-muted-foreground shrink-0 min-w-[92px]">الكلفة:</span>
                          <span>{rev.deviceCost.toLocaleString("en-US")} د.ع</span>
                        </div>
                      )}
                    </div>
                  </div>
                ))
            )}
          </div>

          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setHistoryOf(null)}>
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Addendum ───────────────────────────────────────────────────── */}
      <Dialog open={!!addendumFor} onOpenChange={(o) => !o && setAddendumFor(null)}>
        <DialogContent className="sm:max-w-[520px]" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-primary">إضافة ملحق للمعاينة</DialogTitle>
          </DialogHeader>

          <div className="space-y-3 mt-2">
            <p className="text-xs text-muted-foreground">
              المعاينة الأصلية تبقى كما هي. يُسجَّل الملحق باسمك وتاريخه أسفلها.
            </p>
            <Textarea
              rows={5}
              placeholder="نص التصحيح أو الإضافة"
              value={addendumBody}
              onChange={(e) => setAddendumBody(e.target.value)}
              data-testid="input-addendum-body"
            />
          </div>

          <DialogFooter className="gap-2 mt-4">
            <Button variant="outline" onClick={() => setAddendumFor(null)}>
              إلغاء
            </Button>
            <Button
              onClick={() => saveAddendum.mutate()}
              disabled={!addendumBody.trim() || saveAddendum.isPending}
              data-testid="button-save-addendum"
            >
              {saveAddendum.isPending ? "جارٍ الحفظ…" : "حفظ الملحق"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ══ إلغاءُ معاينة — العنوانُ يقول ما يقع، لا ما يظنّه الضاغط ══════ */}
      <Dialog
        open={!!cancelling}
        onOpenChange={(o) => { if (!o) { setCancelling(null); setCancelReason(""); } }}
      >
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-destructive">إلغاء المعاينة</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <p className="text-sm">
              ستختفي المعاينة من السجل الفعّال، لكنها ستبقى محفوظة في سجل التدقيق.
            </p>
            {cancelling && (
              <p className="text-xs text-muted-foreground">
                {specialtyLabel(cancelling.caseType)} — د. {cancelling.doctorName} ·{" "}
                {formatDateIraq(cancelling.signedAt)}
              </p>
            )}
            <div className="space-y-1.5">
              <Label className="text-sm">
                سبب الإلغاء <span className="text-destructive">*</span>
              </Label>
              <Input
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="مثال: أُدخلت للمريض الخطأ"
                data-testid="input-cancel-reason"
              />
              <p className="text-[11px] text-muted-foreground">
                أمثلة: أُدخلت للمريض الخطأ · الاختصاص غير صحيح · بيانات المعاينة
                غير صحيحة ويجب إعادة كتابتها.
              </p>
            </div>
          </div>
          <DialogFooter className="gap-2 mt-4">
            <Button
              variant="outline"
              onClick={() => { setCancelling(null); setCancelReason(""); }}
            >
              تراجع
            </Button>
            <Button
              variant="destructive"
              onClick={() => cancelExam.mutate()}
              disabled={!cancelReason.trim() || cancelExam.isPending}
              data-testid="button-confirm-cancel-exam"
            >
              {cancelExam.isPending ? "جارٍ الإلغاء…" : "إلغاء المعاينة"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
