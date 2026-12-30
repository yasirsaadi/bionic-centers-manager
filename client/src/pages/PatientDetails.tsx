import { useOldCaseCost, errorFromBody } from "@/components/OldCaseCostDialog";
import type { OldCaseCostInput } from "@shared/old_case_cost";
import { useSupervisorRequests } from "@/hooks/use-supervisor-requests";
import { PHYSIO_RETIRED_TREATMENT_TYPES, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11 } from "@shared/pricing";
import { physioRefundPrices } from "@shared/patient_refunds";
import { physioGiftAllowed, physioGiftError } from "@shared/physio_gift_entry";
import { PhysioGiftInput, PhysioGiftSummary } from "@/components/PhysioGiftFields";
import { TrialSocketBanner } from "@/components/trial/TrialSocketPieces";
import { injuryDateDisplay } from "@shared/intake_sheet";
import { freeDeviceRows, sheetVisitPaidLine } from "@shared/intake_sheet_view";
import { attachPaymentsToVisits, visitDevicesFromSheets } from "@shared/visit_payments";
import { openPatientRecordPrint, useIntakeSheets } from "@/components/intake/DeviceSheetsBox";
import { compressImageForUpload } from "@/lib/compress_image";
import { AdministrativeReversalDialog } from "@/components/AdministrativeReversalDialog";
import { usePatient, useUploadDocument, useDeleteVisit, useDeletePayment, useDeleteDocument, useUpdateVisit } from "@/hooks/use-patients";
import { useTranslation } from "@/i18n/LanguageContext";
import { useBranchSession } from "@/components/BranchGate";
import { canCompleteComponentSale } from "@shared/component_sale";
import { usePermissions } from "@/hooks/usePermissions";
import { DeletePatientDialog } from "@/components/DeletePatientDialog";
import { PatientBranchAccessDialog, usePatientBranchAccess }
  from "@/components/PatientBranchAccessDialog";
import { patientHeaderBranches } from "./patient_header_branches";
import { canTrashPatients } from "@shared/patient_trash";
import { PatientWorkOrderCard } from "@/components/manufacturing/PatientWorkOrderCard";
import { CaseDetailSections } from "@/components/patient/CaseDetailSections";
import { PatientCaseChips, PatientCasePanel, type CaseRow } from "@/components/patient/PatientCasesTabs";
import { PatientDepartmentBadges } from "@/components/PatientDepartmentBadges";
import { MoneyInput } from "@/components/ui/money-input";
import { PatientCodeBadge } from "@/components/PatientCodeBadge";
import { MergePatientDialog } from "@/components/MergePatientDialog";
import { SendToDoctorReviewDialog } from "@/components/medical/SendToDoctorReviewDialog";
import { canCreateReview } from "@shared/medical_review";
import { PatientMedicalExams } from "@/components/medical/PatientMedicalExams";
import { newExamDepartmentsOf } from "@shared/new_exam_request";
import { formatDateIraq, formatDateTimeIraq, formatTimeIraq, toEnglishDigits } from "@/lib/utils";
import { invalidatePatientData } from "@/lib/queryClient";
import { resolvePurchasedSessions } from "@shared/pricing";
import { pickPhysioSessions, perVisitSessionMode } from "./physio_sessions_source";
import { isNonSessionVisit, physioNoPurchaseNotice, physioRemainingDisplay, physioSessionRows } from "@shared/physio_sheet_view";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, useLocation, Link } from "wouter";
import { sharedPhoneLabel } from "@shared/shared_phone";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { deleteSessionsWarning } from "@shared/payment_delete_sessions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { 
  ArrowRight, 
  FileText, 
  Banknote, 
  Activity, 
  User, 
  Upload, 
  Download,
  Calendar,
  FileDown,
  Printer,
  ClipboardList,
  Pencil,
  Trash2,
  Building2,
  Share2,
  Phone,
  MapPin,
  AlertCircle,
  ArrowLeftRight,
  Plus,
  X,
  HelpCircle,
  AlertTriangle,
  Link2,
  Hourglass
} from "lucide-react";
import { PaymentModal } from "@/components/PaymentModal";
import { PatientRefundsBar } from "@/components/PatientRefund";
import { deviceOrdinalLabel } from "@shared/device_label";
import { UNATTRIBUTED_CASE_LABEL, unattributedPaymentsWarning, paymentCountsOnCase } from "@shared/payment_case";
import { formatMoney, sameText } from "@shared/digits";
import { paymentEditMode, paymentDeleteMode } from "@shared/payment_correction_access";
import { VisitModal } from "@/components/VisitModal";
import { EditVisitModal } from "@/components/EditVisitModal";
import { PatientServiceLauncher } from "@/components/PatientServiceLauncher";
import { RECEPTION_ROUTING_QUESTION, receptionCrossExamChoices, crossExamActingBranch } from "@/components/reception_routing";
import { PhysioPlanDialog } from "@/components/PhysioPlanDialog";
import { Input } from "@/components/ui/input";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import { useRef, useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import PatientCommunicationCard from "@/components/PatientCommunicationCard";
import { PatientPortalPanel } from "@/components/patient/PatientPortalPanel";
import { PostExamDecisionCard } from "@/components/PostExamDecisionCard";
import { PendingChargesCard } from "@/components/PendingChargesCard";
import { PendingDiscountBanner } from "@/components/PendingDiscountBanner";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import type { Branch, TreatmentPlan } from "@shared/schema";
import { PhysioPlansSection } from "@/components/physio/PhysioPlansSection";

/** الخططُ القديمة (`treatment_plans`) لا تُضاف منذ خطط العلاج الطبيعي الجديدة (§4.cm — قرارُ المالك ٢٠٢٦-١٠-٠٧)؛
 *  وتعديلُها وحذفُها للمسؤول والمشرف العام حصراً (طلبُه اللاحق في اليوم نفسِه). */
const LEGACY_PLANS_ADDABLE = false;
import { hasRole } from "@shared/user_roles";
import { PatientInvoicesBox } from "@/components/patient/PatientInvoicesBox";
import { InstallmentsBox } from "@/components/installments/InstallmentParts";
import { BranchChip } from "@/components/BranchChip";

const TREATMENT_TYPE_OPTIONS = [
  { value: "استشارة طبية", label: "استشارة طبية" },
  { value: "روبوت", label: "روبوت" },
  { value: "تمارين تأهيلية", label: "تمارين تأهيلية" },
  { value: "أجهزة علاج طبيعي", label: "أجهزة علاج طبيعي" },
  //  متقاعدٌ (§4.fx) — يظهر في تعديل دفعةٍ أو زيارةٍ قديمةٍ هو نوعُها وحدها (`optionsFor`).
  { value: "تمارين مع أجهزة", label: "تمارين مع أجهزة" },
  { value: "تمارين CP للأطفال", label: "تمارين CP للأطفال" },
  { value: "أبر صينية", label: "أبر صينية" },
];

// When EDITING a payment we must be able to (re)classify it into ANY service —
// including أطراف صناعية / مساند طبية — so a payment recorded under the wrong
// service (e.g. a طرف paid but tagged as physio) can be moved to its real case.
// Picking one of these tags makes the server create/attach the matching case.
const PAYMENT_TYPE_OPTIONS = [
  ...TREATMENT_TYPE_OPTIONS,
  { value: "أطراف صناعية", label: "أطراف صناعية" },
  { value: "مساند طبية", label: "مساند طبية" },
];

/**
 * قائمةُ التعديل: النوعُ المتقاعد لا يظهر إلّا إن كان نوعَ ما يُعدَّل (§4.fx).
 * **والوسمُ المخزَّن كاملاً خيارٌ أوّل** (§4.hh): وسمٌ مركّب («روبوت, تمارين تأهيلية» — وصل بفاصلةٍ لاتينية) أو قديمٌ ليس في القائمة كان
 * يُقصّ عند أوّل فاصلة («روبوت»)، فيصير تعديلُ ملاحظةٍ «تغييرَ نوع» يطلب سبباً ويُعيد وسمَ الدفعة، وتردّه نافذةُ الجلسات ٤٠٠.
 */
const optionsFor = (current: string | null | undefined) => {
  const base = PAYMENT_TYPE_OPTIONS.filter((o) => !PHYSIO_RETIRED_TREATMENT_TYPES.includes(o.value) || o.value === current);
  const cur = String(current ?? "").trim();
  return cur && !base.some((o) => o.value === cur) ? [{ value: cur, label: cur }, ...base] : base;
};

/** وسمُ الدفعة كما خُزّن — كاملاً بلا قصّ عند الفاصلة (§4.hh). */
const storedPaymentTag = (tag: string | null | undefined): string => String(tag ?? "").trim();

const injuryTypeOptions = [
  "التهاب اوتار", "وثي", "قطع اوتار", "تشنج عضلي", "إصابة عصب محيطي", "التهاب اعصاب سكري",
  "سوفان", "انزلاق ديسك", "انزلاق فقرات", "جنف", "جلطة دماغية", "نزف دماغي",
  "التهاب سحايا", "تصلب لويحي", "باركنسون", "غيلان باريه", "ضمور عضلي", "ضمور عصبي",
  "شلل دماغ", "شلل اطفال", "تأخر نفسي حركي", "اصابة حبل شوكي", "التهاب حبل شوكي",
  "شلل العصب الوجهي", "إصابة اربطة", "قطع جزئي في العضلات", "تبديل مفصل", "كسر",
  "ورم حميد", "ورم خبيث", "استئصال اورام", "حروق", "أخرى"
];

const injuryAreaOptions = [
  "الرأس", "الرقبة", "الصدر", "القطن", "العمود الفقري", "الكتف",
  "منطقة الظهر العلوية", "منطقة الظهر السفلية", "العضد", "المرفق", "الساعد", "المعصم",
  "الرسغ", "اليد", "الاصابع", "الحوض", "الورك", "الفخذ",
  "الركبة", "الساق", "الكاحل", "القدم", "اصابع القدم",
];

interface TreatmentInjuryEntry {
  type: string;
  area: string;
  side: string;
}

export default function PatientDetails() {
  const { t, dir } = useTranslation();
  const { id } = useParams();
  const [, setLocation] = useLocation();
  const searchString = window.location.search;
  const fromBranch = new URLSearchParams(searchString).get("branch");
  const backUrl = fromBranch ? `/patients?branch=${fromBranch}` : "/patients";
  const branchSession = useBranchSession();
  const permissions = usePermissions();
  //  ══ **مُوجِّهُ «سبب الحضور» يُفتَح من رأس الصفحة كذلك** ═══════════════
  //  الحالةُ هنا لأنّ الزرَّ في الرأس والحوارَ داخل الموزِّع أسفلَ الصفحة —
  //  فتُمرَّر إليه إدارةً بدل أن يُبنى حوارٌ ثانٍ بنسخةٍ ثانية من الخيارات.
  const [routingOpen, setRoutingOpen] = useState(false);
  //  **قسمُ جهازٍ لم يُحدَّد سببُ حضوره** — المفتاحُ مفتاحُ السجلّ نفسُه، وكلُّ نافذةٍ تفتح طلبَ جهازٍ تُبطله، فيختفي الشريطُ بالاختيار.
  const { data: medicalPending } = useQuery<{ unrouted?: Record<number, string[]> }>({
    queryKey: ["/api/medical/pending"],
    queryFn: async () => {
      const res = await fetch("/api/medical/pending", { credentials: "include" });
      if (!res.ok) return { pending: {}, decided: {} } as any;
      return res.json();
    },
  });
  const unroutedHere = medicalPending?.unrouted?.[Number(id)] ?? [];
  //  والتبويبُ صار مُداراً لسببٍ واحد: الموزِّعُ (وحوارُه) يعيش داخل تبويب
  //  «الزيارات»، وتبويبُ Radix غيرُ النشط **يُفكَّك**. فزرُّ الرأس يعيد
  //  التبويبَ إلى مكانه ثمّ يفتح الحوار — وإلّا ضُغط الزرُّ من «المدفوعات»
  //  فلا يظهر شيء. ولا حوارَ ثانٍ يُبنى لأجل ذلك.
  const [tab, setTab] = useState("visits");
  const isAdmin = branchSession?.isAdmin || false;
  //  §4.kk — المشرفُ العام في فرع علاجٍ طبيعيّ: أوامرُ المسؤول تظهر له وتصير طلباً يعتمده.
  const supervisorRequests = useSupervisorRequests();
  const mayDeleteDocuments = isAdmin || hasRole(branchSession, "branch_manager");
  // Branch managers should be able to perform "admin-style" actions
  // within their own branch (delete visit, edit visit, etc.). The
  // server already enforces branch isolation; the UI just needs to
  // expose the buttons.
  //  «تعديل تاريخ الإضافة» بمفتاح «تعديل مرضى» لا بالدور (قرارُ المالك ٢٠٢٦-٠٩-٣٠) — كالخادم.
  const mayEditCreatedAt = isAdmin || Boolean(permissions.canEditPatients);
  //  ══ **مَن يعدّل الدفعة وكيف** (§4.hh — `shared/payment_correction_access.ts`) — قاعدةُ الخادم نفسُها ══
  //  المسؤولُ مباشرةً · و«طلب تصحيح المدفوعات» ⟵ كلُّ ما يغيّره (والحذفُ) طلبٌ يعتمده المسؤول — ولا ثالثَ (§4.hh التكملة ٤).
  const paymentEdit = paymentEditMode({ isAdmin, permissions });
  const paymentDelete = paymentDeleteMode({ isAdmin, permissions });
  const paymentRequestsAll = paymentEdit === "request_all";
  const hasPaymentActions = Boolean(paymentEdit || paymentDelete);
  const { data: patient, isLoading } = usePatient(Number(id));
  //  **عمودُ «الجهاز» في جدول الدفعات يظهر لمريض الأجهزة وحده** — مريضُ
  //  العلاج الطبيعي لا حلقاتِ أجهزةٍ له، فعمودٌ كلُّه شرطاتٌ ضجيجٌ لا خبر.
  const hasDeviceService = Boolean(patient?.isAmputee || patient?.isMedicalSupport);
  //  ══ **الجهازُ المُهدى في سجلّ المدفوعات** (سؤالُ المالك ٢٠٢٦-١٠-٠٨ والتوصيةُ، §4.cq) — صفٌّ مقروء «مجاني» بسعره الأصليّ،
  //  من باب الاستمارة نفسِه. **لا دفعةَ تُخترَع ولا دينارَ يدخل مجموعاً**: المالُ لم يتحرّك، والسجلُّ يقول ذلك صراحةً.
  const { data: sheetsForPayments } = useIntakeSheets(Number(id), Boolean(patient && hasDeviceService && permissions.canViewPayments));
  const { mutate: uploadFile, isPending: isUploading } = useUploadDocument();
  const { mutate: deleteDocument } = useDeleteDocument();
  const { mutate: deleteVisit, isPending: isDeletingVisit } = useDeleteVisit();
  const { mutate: deletePayment, isPending: isDeletingPayment } = useDeletePayment();
  const [editingPlan, setEditingPlan] = useState(false);
  const [editingVisit, setEditingVisit] = useState<{ id: number; details: string | null; notes: string | null; treatmentType: string | null; sessionCount: number | null; cost: number | null; visitDate: string | null } | null>(null);
  const [editingPaymentSession, setEditingPaymentSession] = useState<{id: number, sessionCount: number | null, paymentTreatmentType: string | null} | null>(null);
  const [editSessionCount, setEditSessionCount] = useState<string>("");
  const [editTreatmentType, setEditTreatmentType] = useState<string>("");
  const [editingPayment, setEditingPayment] = useState<{id: number, amount: number, notes: string | null, sessionCount: number | null, paymentTreatmentType: string | null, date: string | null, isFreeSessions?: boolean | null} | null>(null);
  const [editPaymentDate, setEditPaymentDate] = useState<string>("");
  const [editPaymentAmount, setEditPaymentAmount] = useState<string>("");
  const [editPaymentNotes, setEditPaymentNotes] = useState<string>("");
  const [editPaymentSessionCount, setEditPaymentSessionCount] = useState<string>("");
  const [editPaymentTreatmentType, setEditPaymentTreatmentType] = useState<string>("");
  const [editPaymentFreeSessions, setEditPaymentFreeSessions] = useState(false);
  //  «منها مهداة» على التعديل (§4.ht التكملة ٣): كم من «عدد الجلسات» هدية — صفُّ هديةٍ جديد بجانب الدفعة.
  const [editPaymentGiftCount, setEditPaymentGiftCount] = useState(0);
  // سببُ تصحيحٍ ماليّ — يُطلَب فقط حين يمسّ الحفظُ حقلاً محمياً فعلاً
  // (تحكّمُ تصحيح الدفعات، القسم ب، 2026-08-29).
  const [editPaymentReason, setEditPaymentReason] = useState<string>("");
  // تأكيدُ حذف دفعة — بسببٍ إلزاميّ دائماً، محميٌّ كان الحذفُ أم مباشراً.
  const [deletingPayment, setDeletingPayment] = useState<{ id: number; deviceEpisodeId: number | null; sessionCount?: unknown; isFreeSessions?: unknown; paymentTreatmentType?: unknown } | null>(null);
  //  **«هل البيعُ نفسُه خطأ؟»** (قرارُ المالك ٢٠٢٦-١٢-٠٧، §4.jg التكملة): سؤالٌ إلزاميّ للمسؤول حين تُحذف دفعةُ بيع جهاز.
  //  «نعم» تحذف الدفعةَ ثمّ تفتح «تصحيح / إلغاء العملية» على جهازها، و«لا» تحذفها وحدها ويبقى البيعُ ديناً.
  const [saleIsWrong, setSaleIsWrong] = useState<"yes" | "no" | null>(null);
  const [reverseAfterDeleteEpisodeId, setReverseAfterDeleteEpisodeId] = useState<number | null>(null);
  const [deletePaymentReason, setDeletePaymentReason] = useState<string>("");

  // Independent cases (Phase 2, relocated): chips in the header + a full panel
  // per case. Each case is its own view (details / cost / visits / payments).
  // Key it UNDER the patient-detail key (["/api/patients/:id", id, "cases"]) so
  // it shares a prefix with the main patient query. EVERY payment/visit mutation
  // already invalidates ["/api/patients/:id", id] (the detail page depends on it),
  // so those invalidations now ALSO refresh these per-case paid/remaining/cost
  // cards — they can never again disagree with the payment list below. Otherwise a
  // payment re-tag moved money on the server but the cards stayed stale ("الجمع لا يتغير").
  const { data: patientCasesList = [] } = useQuery<CaseRow[]>({
    queryKey: ["/api/patients/:id", Number(id), "cases"],
    enabled: !!id,
    queryFn: async () => {
      const res = await fetch(`/api/patients/${id}/cases`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });
  // selectedCaseId: a case id, or null = «الكل» (all rows, no case filter).
  // "ALL" sentinel distinguishes the user explicitly picking الكل from the
  // initial not-yet-selected state (which auto-selects the first case).
  const ALL_CASES = -1;
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(null);
  useEffect(() => {
    if (patientCasesList.length > 0 && (selectedCaseId == null || (selectedCaseId !== ALL_CASES && !patientCasesList.some((c) => c.id === selectedCaseId)))) {
      setSelectedCaseId(patientCasesList[0].id);
    }
  }, [patientCasesList, selectedCaseId]);
  const selectedCase = selectedCaseId === ALL_CASES ? null : (patientCasesList.find((c) => c.id === selectedCaseId) || null);
  const CASE_SHORT_LABELS: Record<string, string> = { physiotherapy: "علاج", prosthetic: "أطراف", medical_support: "مساند" };
  // Human corrector for mis-attributed visits: moves a visit to another of the
  // SAME patient's cases (server re-validates ownership + audits).
  const moveVisitCase = useMutation({
    mutationFn: async ({ visitId, caseId }: { visitId: number; caseId: number }) => {
      const res = await fetch(`/api/visits/${visitId}/case`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ caseId }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "تعذّر النقل"); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/patients/:id", Number(id)] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
      toast({ title: "نُقلت الزيارة إلى الحالة الصحيحة" });
    },
    onError: (err: any) => toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });
  const [editCreatedAtOpen, setEditCreatedAtOpen] = useState(false);
  const [newCreatedAtDate, setNewCreatedAtDate] = useState<string>("");
  const [newCreatedAtTime, setNewCreatedAtTime] = useState<string>("");
  const [showTreatmentPlanDialog, setShowTreatmentPlanDialog] = useState(false);
  const [editingTreatmentPlan, setEditingTreatmentPlan] = useState<TreatmentPlan | null>(null);
  const [deletingTreatmentPlanId, setDeletingTreatmentPlanId] = useState<number | null>(null);
  const [tpInjuryEntries, setTpInjuryEntries] = useState<TreatmentInjuryEntry[]>([{ type: "", area: "", side: "" }]);
  const [treatmentPlanForm, setTreatmentPlanForm] = useState({
    diagnosis: "",
    injuryType: "",
    injuryLocation: "",
    diseaseHistory: "",
    mmtAssessment: "",
    spasticity: "",
    sensation: "",
    painLevel: "",
    adl: "",
    sessionCount: "",
    sessionFrequency: "",
    deviceType: "",
    goalType: "",
    notes: "",
  });
  const queryClient = useQueryClient();
  const { toast } = useToast();
  
  const { data: branches } = useQuery<Branch[]>({
    queryKey: ["/api/branches"],
    queryFn: async () => {
      const res = await fetch("/api/branches", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch branches");
      return res.json();
    },
  });
  
  const updateCreatedAtMutation = useMutation({
    mutationFn: async ({ patientId, createdAt }: { patientId: number; createdAt: string }) => {
      const res = await fetch(`/api/patients/${patientId}/created-at`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ createdAt }),
        credentials: "include",
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "فشل في تعديل التاريخ");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/patients", Number(id)] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
      setEditCreatedAtOpen(false);
      toast({
        title: t.patientDetails.changeFileDateSuccess,
      });
    },
    onError: (error: Error) => {
      toast({
        title: t.patientDetails.error,
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const { data: treatmentPlans = [], isLoading: isLoadingTreatmentPlans } = useQuery<TreatmentPlan[]>({
    queryKey: ["/api/patients", Number(id), "treatment-plans"],
    queryFn: async () => {
      const res = await fetch(`/api/patients/${id}/treatment-plans`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch treatment plans");
      return res.json();
    },
    enabled: !!patient?.isPhysiotherapy,
  });

  //  **الخطةُ حُفظت والملفُّ لم يتغيّر** (§4.ar البند ٨): إصاباتُ ملفّ المريض تُكتب بصلاحية «تعديل بيانات المرضى»
  //  وحدها، فمَن لا يملكها يُقال له ذلك لا يظنّ أن الملفَّ تحدّث.
  const warnInjuriesNotSynced = (result: any) => {
    if (result?.injuriesSynced === false) {
      toast({
        title: "حُفظت الخطة — ولم تتغيّر إصاباتُ ملفّ المريض",
        description: "تحديثُ إصابات الملفّ يحتاج صلاحية «تعديل بيانات المرضى». اطلبها من المسؤول أو من مدير الفرع.",
      });
    }
  };

  const createTreatmentPlanMutation = useMutation({
    mutationFn: async (data: Record<string, any>) => {
      const res = await fetch(`/api/patients/${id}/treatment-plans`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || t.patientDetails.failedToCreate);
      }
      return res.json();
    },
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/patients", Number(id), "treatment-plans"] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients", Number(id)] });
      setShowTreatmentPlanDialog(false);
      resetTreatmentPlanForm();
      warnInjuriesNotSynced(result);
      toast({ title: t.patientDetails.savedSuccess, description: t.patientDetails.planCreated });
    },
    onError: (error: Error) => {
      toast({ title: t.patientDetails.error, description: error.message, variant: "destructive" });
    },
  });

  const updateTreatmentPlanMutation = useMutation({
    mutationFn: async ({ planId, data }: { planId: number; data: Record<string, any> }) => {
      const res = await fetch(`/api/treatment-plans/${planId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || t.patientDetails.failedToUpdate);
      }
      return res.json();
    },
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/patients", Number(id), "treatment-plans"] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients", Number(id)] });
      setShowTreatmentPlanDialog(false);
      setEditingTreatmentPlan(null);
      resetTreatmentPlanForm();
      warnInjuriesNotSynced(result);
      toast({ title: t.patientDetails.updated, description: t.patientDetails.planUpdated });
    },
    onError: (error: Error) => {
      toast({ title: t.patientDetails.error, description: error.message, variant: "destructive" });
    },
  });

  const deleteTreatmentPlanMutation = useMutation({
    mutationFn: async (planId: number) => {
      const res = await fetch(`/api/treatment-plans/${planId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || t.patientDetails.failedToDelete);
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/patients", Number(id), "treatment-plans"] });
      setDeletingTreatmentPlanId(null);
      toast({ title: t.patientDetails.deleted, description: t.patientDetails.planDeleted });
    },
    onError: (error: Error) => {
      toast({ title: t.patientDetails.error, description: error.message, variant: "destructive" });
    },
  });

  const resetTreatmentPlanForm = () => {
    setTreatmentPlanForm({
      diagnosis: "", injuryType: "", injuryLocation: "", diseaseHistory: "",
      mmtAssessment: "", spasticity: "", sensation: "", painLevel: "",
      adl: "", sessionCount: "", sessionFrequency: "",
      deviceType: "", goalType: "", notes: "",
    });
    if (patient?.injuries) {
      try {
        const parsed = JSON.parse(patient.injuries);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTpInjuryEntries(parsed.map((e: any) => ({ type: e.type || "", area: e.area || "", side: e.side || "" })));
          return;
        }
      } catch {}
    }
    if (patient?.injuryType || patient?.injuryArea) {
      const types = patient.injuryType?.split(/، |, /).filter(Boolean) || [];
      const areas = patient.injuryArea?.split(/، |, /).filter(Boolean) || [];
      const maxLen = Math.max(types.length, areas.length, 1);
      const entries: TreatmentInjuryEntry[] = [];
      for (let i = 0; i < maxLen; i++) {
        entries.push({ type: types[i] || "", area: areas[i] || "", side: "" });
      }
      setTpInjuryEntries(entries);
      return;
    }
    setTpInjuryEntries([{ type: "", area: "", side: "" }]);
  };

  const openEditTreatmentPlan = (plan: TreatmentPlan) => {
    setEditingTreatmentPlan(plan);
    setTreatmentPlanForm({
      diagnosis: plan.diagnosis || "",
      injuryType: plan.injuryType || "",
      injuryLocation: plan.injuryLocation || "",
      diseaseHistory: plan.diseaseHistory || "",
      mmtAssessment: plan.mmtAssessment || "",
      spasticity: plan.spasticity || "",
      sensation: plan.sensation || "",
      painLevel: plan.painLevel || "",
      adl: plan.adl || "",
      sessionCount: plan.sessionCount ? String(plan.sessionCount) : "",
      sessionFrequency: plan.sessionFrequency || "",
      deviceType: plan.deviceType || "",
      goalType: plan.goalType || "",
      notes: plan.notes || "",
    });
    if (plan.injuryType) {
      try {
        const parsed = JSON.parse(plan.injuryType);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTpInjuryEntries(parsed.map((e: any) => ({ type: e.type || "", area: e.area || "", side: e.side || "" })));
          setShowTreatmentPlanDialog(true);
          return;
        }
      } catch {}
      setTpInjuryEntries([{ type: plan.injuryType, area: plan.injuryLocation || "", side: "" }]);
    } else if (patient?.injuries) {
      try {
        const parsed = JSON.parse(patient.injuries);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTpInjuryEntries(parsed.map((e: any) => ({ type: e.type || "", area: e.area || "", side: e.side || "" })));
          setShowTreatmentPlanDialog(true);
          return;
        }
      } catch {}
      setTpInjuryEntries([{ type: "", area: "", side: "" }]);
    } else {
      setTpInjuryEntries([{ type: "", area: "", side: "" }]);
    }
    setShowTreatmentPlanDialog(true);
  };

  const handleSaveTreatmentPlan = () => {
    const filteredInjuries = tpInjuryEntries.filter(e => e.type || e.area);
    const injuriesJson = JSON.stringify(filteredInjuries.length > 0 ? filteredInjuries : []);
    const data = {
      ...treatmentPlanForm,
      injuryType: injuriesJson,
      injuryLocation: filteredInjuries.map(e => e.area).filter(Boolean).join("، "),
      sessionCount: treatmentPlanForm.sessionCount ? Number(toEnglishDigits(treatmentPlanForm.sessionCount)) : null,
      painLevel: toEnglishDigits(treatmentPlanForm.painLevel),
      spasticity: toEnglishDigits(treatmentPlanForm.spasticity),
      sessionFrequency: toEnglishDigits(treatmentPlanForm.sessionFrequency),
      injuries: injuriesJson,
    };
    if (editingTreatmentPlan) {
      updateTreatmentPlanMutation.mutate({ planId: editingTreatmentPlan.id, data });
    } else {
      createTreatmentPlanMutation.mutate(data);
    }
  };

  const updatePaymentSession = useMutation({
    mutationFn: async (data: {paymentId: number, sessionCount: number | null, paymentTreatmentType: string | null}) => {
      const res = await fetch(`/api/payments/${data.paymentId}/session-info`, {
        method: "PATCH",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({ sessionCount: data.sessionCount, paymentTreatmentType: data.paymentTreatmentType }),
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any));
        throw new Error(err?.message || t.patientDetails.failedToUpdateSession);
      }
      return { pending: res.status === 202 };
    },
    onSuccess: ({ pending }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/patients/:id", Number(id)] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
      setEditingPaymentSession(null);
      //  «طلب تصحيح المدفوعات» (§4.hh): عددُ الجلسات طلبٌ لا تعديل — لا يوهم بأنه تغيّر.
      if (pending) toast({ title: "أُرسل طلبُ التصحيح", description: "أُرسل تعديلُ عدد الجلسات إلى المسؤول العام للاعتماد — لم تتغيّر الدفعة بعد" });
    },
    onError: (error: any) => toast({ title: "خطأ", description: error.message, variant: "destructive" }),
  });

  const openEditPaymentSession = (payment: { id: number, sessionCount: number | null, paymentTreatmentType: string | null }) => {
    setEditSessionCount(payment.sessionCount ? String(payment.sessionCount) : "");
    setEditTreatmentType(storedPaymentTag(payment.paymentTreatmentType));
    setEditingPaymentSession(payment);
  };

  // تعديلٌ مباشرٌ للملاحظات/عدد الجلسات، ومحميٌّ لغيرهما (تحكّمُ تصحيح
  // الدفعات، القسم ب، 2026-08-29): تغييرٌ محميّ يعود ٢٠٢ («طلبٌ معلَّق») لا
  // يُطبَّق فوراً — **ولا تحديثَ تفاؤليّاً** لبيانات الدفعة في تلك الحالة.
  const updatePaymentFull = useMutation({
    mutationFn: async (data: {paymentId: number, amount: number, notes: string | null, sessionCount: number | null, paymentTreatmentType: string | null, customDate?: string, isFreeSessions?: boolean, reason?: string, giftCount?: number, oldCaseCost?: OldCaseCostInput}) => {
      const res = await fetch(`/api/payments/${data.paymentId}`, {
        method: "PATCH",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          amount: data.amount, notes: data.notes, sessionCount: data.sessionCount,
          paymentTreatmentType: data.paymentTreatmentType, customDate: data.customDate,
          isFreeSessions: data.isFreeSessions, reason: data.reason,
          //  نُقلت الدفعةُ إلى قسمٍ آخر وبقيت كلفةُ القديم ⟵ يسأل الخادمُ قبل الحفظ (§4.kl).
          oldCaseCost: data.oldCaseCost ?? "ask",
          ...(data.giftCount && data.giftCount > 0 ? { giftCount: data.giftCount } : {}),
        }),
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any));
        throw errorFromBody(err, t.patientDetails.failedToUpdateSession);
      }
      return { pending: res.status === 202 };
    },
    //  ══ **٢٠٢ لا يوهم بأنّ المال تغيّر — والتطبيقُ الفوريّ يستحقّ الإبطالَ
    //  الكامل** (تحكّمُ الذاكرة، 2026-08-30) ═══════════════════════════════
    //  طلبُ التصحيح المعلَّق (٢٠٢) يبقى بلا أيّ إبطال — لم يتغيّر شيءٌ فعلاً
    //  حتى يعتمده المسؤول (كما كان). والتطبيقُ المباشر (المسؤولُ العام نفسُه)
    //  كان يُبطل مفتاحين فقط؛ `invalidatePatientData` تضيف السجلَّ وشارةَ
    //  المعاينات والمحاسبةَ — نفسُ الدالّة التي يستعملها كلُّ بابٍ ماليّ آخر.
    onSuccess: ({ pending }) => {
      oldCost.clear();
      setEditingPayment(null);
      if (pending) {
        //  لم يتغيّر المال — وتغيّر وسمُ الصفّ («بانتظار اعتماد المسؤول»، §4.hh) وقائمةُ «طلباتي»: هذان وحدهما يُجلبان.
        queryClient.invalidateQueries({ queryKey: ["/api/patients/:id", Number(id)] });
        queryClient.invalidateQueries({ queryKey: ["/api/payment-corrections/mine"] });
        toast({
          title: "أُرسل طلبُ التصحيح",
          description: "أُرسل تصحيحُ الدفعة إلى المسؤول العام للاعتماد — لم تتغيّر الدفعة بعد",
        });
        return;
      }
      invalidatePatientData(queryClient, Number(id));
      toast({ title: "تم الحفظ", description: "تم تصحيح الدفعة مباشرةً" });
    },
    onError: (error: any, vars) => {
      if (oldCost.caught(error, vars)) return;
      toast({ title: "خطأ", description: error.message, variant: "destructive" });
    },
  });

  const oldCost = useOldCaseCost<Parameters<typeof updatePaymentFull.mutate>[0]>(
    (vars, oldCaseCost) => updatePaymentFull.mutate({ ...vars, oldCaseCost }), updatePaymentFull.isPending);

  //  «انسبها إلى قسمها» (§4.hh) — للمسؤول العام: دفعةٌ «بلا قسم» تعود إلى قسمها فتعدّها بطاقتُه.
  const rehomePayment = useMutation({
    mutationFn: async (paymentId: number) => {
      const res = await fetch(`/api/payments/${paymentId}/rehome`, { method: "POST", credentials: "include" });
      const body = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(body?.message || "تعذّرت إعادةُ نسبة الدفعة");
      return body;
    },
    onSuccess: () => {
      invalidatePatientData(queryClient, Number(id));
      toast({ title: "تم", description: "نُسبت الدفعةُ إلى قسمها — وتحدّثت بطاقتُه" });
    },
    onError: (error: any) => toast({ title: "خطأ", description: error.message, variant: "destructive" }),
  });

  const openEditPayment = (payment: { id: number, amount: number, notes: string | null, sessionCount: number | null, paymentTreatmentType: string | null, date: string | null, isFreeSessions?: boolean | null }) => {
    setEditPaymentAmount(String(payment.amount));
    setEditPaymentNotes(payment.notes || "");
    setEditPaymentSessionCount(payment.sessionCount ? String(payment.sessionCount) : "");
    setEditPaymentTreatmentType(storedPaymentTag(payment.paymentTreatmentType));
    setEditPaymentFreeSessions(!!payment.isFreeSessions);
    setEditPaymentGiftCount(0);
    setEditPaymentReason("");
    if (payment.date) {
      const d = new Date(payment.date);
      const baghdadOffset = 3 * 60 * 60 * 1000;
      const baghdadDate = new Date(d.getTime() + baghdadOffset);
      setEditPaymentDate(baghdadDate.toISOString().split('T')[0]);
    } else {
      setEditPaymentDate("");
    }
    setEditingPayment(payment);
  };

  // هل يمسّ الحفظُ حقلاً محمياً فعلاً؟ (تحكّمُ تصحيح الدفعات، القسم ب) —
  // مقارنةٌ مطبَّعة بلقطة `editingPayment` الأصلية، نفسُ تصنيف الخادم
  // حرفياً (المبلغ · التاريخ الماليّ · نوع العلاج المدفوع · الجلسات
  // المجانية). الملاحظاتُ وعددُ الجلسات لا يدخلان هذه المقارنة أبداً.
  //  **الخانةُ لمن يمنح الهدية** (المسؤول أو «اعتماد الخصم» — كـ«إضافة دفعة»)، **لدفعةٍ غير مجانية بنوع علاجٍ طبيعيّ واحد**.
  //  **ودفعةٌ لها هديةٌ مسجّلة لا تُكتب لها ثانية** (ترحيل ٢١٧): عددُها المعروض مدفوعُها وحده، فـ«الكلّيّ» هنا كان يكتب هديةً فوق هدية.
  const editPaymentExistingGift = editingPayment
    ? ((patient?.payments ?? []) as any[]).find((p) => Number(p.giftOfPaymentId) === editingPayment.id) ?? null
    : null;
  const editPaymentGiftActive = Boolean(editingPayment) && Boolean(patient?.isPhysiotherapy) && !editPaymentFreeSessions && !editPaymentExistingGift
    && (isAdmin || permissions.canApproveDiscount === true) && physioGiftAllowed(editPaymentTreatmentType);
  const editPaymentGiftRow = {
    treatmentType: editPaymentTreatmentType,
    sessionCount: Math.max(0, Math.floor(Number(toEnglishDigits(editPaymentSessionCount || "")) || 0)),
    giftCount: editPaymentGiftActive ? editPaymentGiftCount : 0,
  };
  const editPaymentGiftBad = editPaymentGiftActive && editPaymentGiftCount > 0
    && (physioGiftError(editPaymentGiftRow) != null || editPaymentGiftCount >= editPaymentGiftRow.sessionCount);
  const paymentEditTouchesProtected = (() => {
    if (!editingPayment) return false;
    const nextAmount = editPaymentAmount === "" ? NaN : Math.round(Number(editPaymentAmount));
    if (Number.isFinite(nextAmount) && nextAmount !== (editingPayment.amount ?? 0)) return true;
    if (Boolean(editPaymentFreeSessions) !== Boolean(editingPayment.isFreeSessions)) return true;
    //  الوسمُ كاملاً وبأرقامه بمعناها — قاعدةُ `diffPaymentPatch` في الخادم (`sameText`، §4.hg · §4.hh).
    const nextTag = toEnglishDigits(editPaymentTreatmentType || "");
    const curTag = toEnglishDigits(storedPaymentTag(editingPayment.paymentTreatmentType));
    if (nextTag !== curTag) return true;
    if (editPaymentDate) {
      const origYmd = editingPayment.date
        ? (() => {
            const d = new Date(editingPayment.date as any);
            const baghdadOffset = 3 * 60 * 60 * 1000;
            return new Date(d.getTime() + baghdadOffset).toISOString().split("T")[0];
          })()
        : "";
      if (editPaymentDate !== origYmd) return true;
    }
    return false;
  })();
  //  **وفي «طلب تصحيح المدفوعات» كلُّ تغييرٍ طلب** (§4.hh): الملاحظةُ وعددُ الجلسات أيضاً — فالسببُ يُطلب لأيّ تغيير، وبلا تغييرٍ لا يُرسَل شيء.
  const paymentEditChangesAnything = (() => {
    if (!editingPayment) return false;
    if (paymentEditTouchesProtected) return true;
    if (!sameText(editPaymentNotes.trim() || null, (editingPayment.notes ?? "").trim() || null)) return true;
    if (patient?.isPhysiotherapy) {
      const n = editPaymentSessionCount.trim() === "" ? null : Number(toEnglishDigits(editPaymentSessionCount));
      if ((Number.isNaN(n as number) ? null : n) !== (editingPayment.sessionCount ?? null)) return true;
    }
    if (editPaymentGiftActive && editPaymentGiftCount > 0) return true;
    return false;
  })();
  const paymentEditNeedsReason = paymentRequestsAll ? paymentEditChangesAnything : paymentEditTouchesProtected;

  const fileInputRef = useRef<HTMLInputElement>(null);

  const getBranchName = (branchId: number) => {
    const name = branches?.find(b => b.id === branchId)?.name || "-";
    return (t.branches as Record<string, string>)[name] || name;
  };

  //  ══ **فروعُ الرأس** (ترحيل ٠٨٠) ════════════════════════════════════════
  //  الرأسُ كان يعرض فرعَ التسجيل وحده، فملفٌّ أُتيح لفرعٍ آخر لا يقول ذلك
  //  في أيّ مكانٍ يُقرأ بالمرور — ولا يعرفه إلّا مَن فتح نافذة الإتاحة.
  //
  //  **والمصدرُ النقطةُ القائمة بمفتاحها القائم** — لا مسارَ خادمٍ جديد،
  //  ولا حقلَ يُضاف إلى ملفّ المريض. وبالمفتاح نفسِه تُبطله نافذةُ الإتاحة
  //  عند المنح والسحب، **فيتحدّث الرأسُ معها بلا وصلٍ ثانٍ**. وحارسُ
  //  النقطة (`scopeReachesPatient`) هو حارسُ فتحِ هذه الصفحة نفسُه، فلا
  //  صلاحيةَ تتّسع: مَن يقرأ الملفَّ يقرأ فروعَه.
  //  ولا تُطلَب قبل أن يُعرَف أن الملفَّ موجودٌ ومقروء — فصفحةُ ٤٠٤ لا
  //  تُتبِع نفسَها بطلبٍ ثانٍ يفشل.
  const { data: branchAccess } = usePatientBranchAccess(Number(id), Boolean(id && patient));
  const headerBranches = patientHeaderBranches({
    //  فرعُ التسجيل من **صفّ المريض** لا من حمولة الإتاحة — هو مصدرُه، وهذه
    //  الصفحةُ تملكه أصلاً. فلو تأخّرت الإتاحةُ أو فشلت بقي السطرُ صحيحاً.
    homeBranchId: patient?.branchId ?? null,
    access: branchAccess?.access ?? [],
    branches: branches ?? [],
    translate: (name) => (t.branches as Record<string, string>)[name] || name,
  });

  const translateInjuryType = (type: string): string => {
    return (t.injuryTypes as Record<string, string>)[type] || type;
  };

  const translateInjuryArea = (area: string): string => {
    return (t.injuryAreas as Record<string, string>)[area] || area;
  };

  const translateInjurySide = (side: string): string => {
    return (t.injurySides as Record<string, string>)[side] || side;
  };

  const translateTreatmentType = (type: string | null | undefined): string => {
    if (!type) return "-";
    const map: Record<string, string> = {
      "استشارة طبية": t.patientDetails.treatmentTypeMedicalConsultation,
      "روبوت": t.patientDetails.treatmentTypeRobot,
      "تمارين تأهيلية": t.patientDetails.treatmentTypeRehab,
      "أجهزة علاج طبيعي": t.patientDetails.treatmentTypePhysioDevices,
      "جهاز علاج طبيعي": t.patientDetails.treatmentTypePhysioDevices,
      "تمارين مع أجهزة": t.patientDetails.treatmentTypeExercisesWithDevices,
      "تمارين CP للأطفال": t.patientDetails.treatmentTypeCpChildExercises,
    };
    return map[type] || type;
  };

  if (isLoading) return <div className="p-8"><Skeleton className="h-96 w-full rounded-3xl" /></div>;
  if (!patient) return <div className="p-8 text-center text-muted-foreground">{t.patientDetails.patientNotFound}</div>;

  // Case isolation: when a case is selected (chips), the visits tab shows that
  // case's rows PLUS any rows not yet attributed to a case (caseId null) — a
  // row must never vanish from every tab. «الكل» (ALL_CASES) shows all.
  //  ══ **والدفعاتُ بقاعدة البطاقة** (§4.hh — طلبُ المالك ٢٠٢٦-١١-٢٩) ══
  //  كانت دفعةٌ بلا قسم تظهر داخل كلّ قسمٍ ولا تعدّها بطاقتُه: تُصحَّح فيتغيّر السجلُّ ولا يتغيّر «المدفوع/المتبقّي». فدفعاتُ القسم
  //  ما يشير إليه `caseId` وحده (`paymentCountsOnCase`)، و«بلا قسم» مجموعةٌ وحدها في السجلّ بتحذيرٍ ومجموعٍ يقوله الخادم.
  const allVisits = patient.visits || [];
  const allPayments = patient.payments || [];
  //  ══ ملخّصُ جلساتٍ للمرضى القدامى — يعمل بلا `canViewPayments` (إصلاحٌ
  //  2026-09-03) ═══════════════════════════════════════════════════════════
  //  `patient.payments` تغيب عن مَن لا يملك `canViewPayments` (إصلاحٌ
  //  2026-09-02)، فيغيب معها عدّادُ جلسات العلاج الطبيعي القديم لمرضى بلا
  //  `physioPlan` مخزَّن — الدفعاتُ ذاكرتُهم الوحيدة (قسم «خطة الجلسات
  //  المشتراة» في CLAUDE.md). فيرسل الخادمُ بدلاً من الصفوف الخام
  //  `paymentSessionsSummary` — لقطةً غيرَ ماليّة (نوعٌ وعددٌ فقط، بلا مبلغٍ
  //  ولا تاريخ ولا معرّف). هذا مصدرُ بادج الرأس وبطاقة «ملخّص الجلسات»
  //  أدناه فقط؛ الجدولُ الزمنيُّ التفصيليّ (تبويب الزيارات) يبقى يعتمد
  //  `casePayments` كما كان — فارغاً لمن لا يملك الصلاحية، بلا رقمٍ مزيَّفٍ
  //  هناك أيضاً، إذ يحتاج تواريخَ حقيقية لا تصل هذا المستخدم أصلاً.
  //  **ولا رايةَ مجّانيّةٍ في الملخّص** (تصحيحُ ٢٠٢٦-٠٩-٢١): تمييزُ المُهدى
  //  عن المدفوع قرارٌ ماليّ، ومسارُ المحجوب عنه المالُ لا يحمله. فالعدّادُ
  //  الصحيح — الذي يرى الهديّةَ فوق الاشتقاق من الكلفة — يصل **محسوباً من
  //  الخادم** في `physioSessionsResolved` أدناه؛ وهذا الملخّصُ يبقى
  //  لمجموع بادج الرأس كما كان دائماً. ومَن يرى الدفعاتِ الخام يمرّر
  //  `isFree` منها كما هي.
  const legacyPaymentSessions: {
    treatmentType: string | null; sessionCount: number | null; isFree?: boolean | null;
    returned?: { treatmentType: string | null; sessionCount: number | null }[] | null;
  }[] =
    patient.payments
      ? patient.payments.map((p) => ({
          treatmentType: p.paymentTreatmentType ?? null, sessionCount: p.sessionCount ?? null,
          isFree: Boolean((p as any).isFreeSessions),
          returned: (p as any).returnedSessions ?? null,
        }))
      : ((patient as any).paymentSessionsSummary ?? []);
  const showAll = selectedCaseId == null || selectedCaseId === ALL_CASES;
  const caseVisits = showAll ? allVisits : allVisits.filter((v: any) => v.caseId === selectedCaseId || v.caseId == null);
  const casePayments = showAll ? allPayments : allPayments.filter((p: any) => selectedCaseId != null && paymentCountsOnCase(p, selectedCaseId));
  const freeRows = freeDeviceRows(sheetsForPayments?.sheets ?? [])
    .filter((r) => showAll || patientCasesList.find((c) => c.id === selectedCaseId)?.caseType === r.serviceType);
  //  ══ **ما دُفع في كلّ زيارة — سطرٌ خفيفٌ تحتها** (ملاحظةُ المالك ٢٠٢٦-١٠-٠٨، §4.cv): «عاد واشترى القالب، وتحتها خفيفاً أنه دفع
  //  مليوناً». بالقاعدة الواحدة التي تقرؤها ورقةُ الجهاز والطباعة (`attachPaymentsToVisits`)، ولمن تصله الدفعاتُ وحده. والدفعةُ في
  //  يومٍ بلا زيارة تبقى في «الدفعات» كما هي — هذا سجلُّ زيارات. ══
  const visitDeviceOf = visitDevicesFromSheets(sheetsForPayments?.sheets ?? []);
  const visitPaid = patient.payments
    ? attachPaymentsToVisits(
        caseVisits.map((v: any) => ({
          id: v.id, date: v.visitDate ? String(v.visitDate) : null,
          deviceEpisodeId: v.deviceEpisodeId ?? visitDeviceOf.get(v.id) ?? null, caseId: v.caseId ?? null,
        })),
        casePayments.map((p: any) => ({
          id: p.id, amount: Number(p.amount ?? 0), date: p.date ? String(p.date) : null,
          visitId: p.visitId ?? null, deviceEpisodeId: p.deviceEpisodeId ?? null, caseId: p.caseId ?? null,
        })),
      ).byVisit
    : new Map<number, { sum: number }>();
  //  ══ **عدّادُ الجلسات مصدرٌ واحد في الصفحة كلِّها** ══════════════════
  //  `patient.payments` تغيب عمّن لا يملك `canViewPayments`، فكلُّ حسابٍ
  //  محلّيٍّ من صفوفها يقرأ **صفراً** لذلك المستخدم: لا رايةَ مجّانيّةٍ ولا
  //  عدد. فكانت بطاقةُ الملخّص تعرض ١٦ (رقمُ الخادم) بينما يعرض تبويبُ
  //  الزيارات ١٠ للمريض نفسِه في الشاشة نفسِها.
  //
  //  فالقرارُ في مكانٍ واحد: **رقمُ الخادم متى غابت الصفوفُ الخام**، وإلّا
  //  الحسابُ المحلّيُّ من الصفوف كما كان بحرفه — بمدخلاته هو في كلّ موضع
  //  (بطاقةُ الملخّص تقرأ دفعاتِ المريض كلَّها، وتبويبُ الزيارات دفعاتِ
  //  الحالة المختارة)، فلا تتبدّل دلالةُ موضعٍ قائم.
  const serverResolvedSessions = (patient as any).physioSessionsResolved as
    ReturnType<typeof resolvePurchasedSessions> | undefined;
  const rawPaymentsRedacted = !patient.payments;
  const resolveSessionsFor = (
    caseCost: number,
    paymentSessions: { treatmentType: string | null; sessionCount: number | null; isFree?: boolean | null;
      returned?: { treatmentType: string | null; sessionCount: number | null }[] | null }[],
  ) =>
    pickPhysioSessions(serverResolvedSessions, rawPaymentsRedacted, () =>
      resolvePurchasedSessions({
        plan: (patient as any).physioPlan,
        treatmentTypeText: patient.treatmentType,
        caseCost,
        paymentSessions,
      }));
  const casePaymentSessions = (): { treatmentType: string | null; sessionCount: number | null; isFree?: boolean | null;
    returned?: { treatmentType: string | null; sessionCount: number | null }[] | null }[] =>
    (casePayments ?? []).map((p: any) => ({
      treatmentType: p.paymentTreatmentType ?? null, sessionCount: p.sessionCount ?? null,
      isFree: Boolean(p.isFreeSessions), returned: p.returnedSessions ?? null,
    }));
  // Sessions are a PHYSIOTHERAPY concept only (owner's rule): the remaining-
  // sessions counter must never appear for a prosthetic/support case — device
  // visits are not "sessions" and showing a decreasing number there confused
  // staff into thinking data was misplaced.
  const sessionsContext = !!patient.isPhysiotherapy && (showAll || selectedCase?.caseType === "physiotherapy");

  // Calculate totals
  const totalPaid = patient.payments?.reduce((sum, p) => sum + p.amount, 0) || 0;
  const remaining = (patient.totalCost || 0) - totalPaid;
  const progress = patient.totalCost ? Math.min((totalPaid / patient.totalCost) * 100, 100) : 0;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const formData = new FormData();
      //  الصورةُ تُضغط قبل الرفع — المستندُ يُحفظ في قاعدة البيانات (§4.cf).
      formData.append("file", await compressImageForUpload(e.target.files[0]));
      // You might want to add documentType select in a proper dialog, 
      // but for simplicity we default to 'report' or infer from backend logic
      formData.append("documentType", "report"); 
      
      uploadFile({ patientId: patient.id, formData });
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-8 page-transition pb-12">
      {/* Action Buttons - Print at top */}
      <div className="flex flex-wrap gap-3 items-center justify-end print:hidden">
        {(isAdmin || (supervisorRequests && patient.isPhysiotherapy)) && (
          <MergePatientDialog patientId={patient.id} patientName={patient.name} patientCreatedAt={patient.createdAt as any} />
        )}
        {permissions.canEditPatients && (
          <Link href={`/patients/${patient.id}/edit${fromBranch ? `?branch=${fromBranch}` : ""}`}>
            <Button variant="outline" className="gap-2" data-testid="button-edit-patient">
              <Pencil className="w-4 h-4" />
              {t.patientDetails.edit}
            </Button>
          </Link>
        )}
        {/*  ══ **الحذفُ صار سلّةً** (ترحيل ٠٦٨) ═════════════════════════
              والصلاحيةُ مفتاحُ «حذف المرضى» (`canDeletePatients`، §4.ar البند ٢٤)
              أو المسؤول. والنافذةُ تقرأ الأثرَ من الخادم قبل أن تعرض زرّاً.  */}
        {(canTrashPatients(branchSession as any) || (supervisorRequests && patient.isPhysiotherapy)) && (
          <DeletePatientDialog
            patientId={patient.id}
            patientName={patient.name}
            onDeleted={() => setLocation(backUrl)}
          />
        )}
        
        {/* ══ **إتاحةُ الملفّ لفرعٍ إضافيّ — بديلُ «نقل المريض»** (ترحيل ٠٨٠)
            كان الزرُّ القديم ينقل الملفَّ فيعيد كتابة فرع كلّ دفعةٍ وزيارةٍ
            وحالة. والبديلُ **يتيح** ولا ينقل: فرعُ التسجيل وحساباتُه كما
            هي، والفرعُ المضاف يرى الملفَّ كاملاً.
            **والصلاحيةُ للمسؤول العام وحده** — والخادمُ هو الحارس؛ ومَن لا
            يملكها يقرأ الحالةَ ولا يرى زرَّ الحفظ. */}
        <PatientBranchAccessDialog patientId={patient.id} />

        {mayEditCreatedAt && (
          <Dialog open={editCreatedAtOpen} onOpenChange={setEditCreatedAtOpen}>
            <DialogTrigger asChild>
              <Button
                variant="outline"
                className="gap-2"
                onClick={() => {
                  if (patient?.createdAt) {
                    //  بتوقيت بغداد كما تعرضه الصفحة — لا بتوقيت الجهاز.
                    const at = new Date(new Date(patient.createdAt).getTime() + 3 * 3_600_000).toISOString();
                    setNewCreatedAtDate(at.slice(0, 10));
                    setNewCreatedAtTime(at.slice(11, 16));
                  }
                }}
                data-testid="button-edit-created-at"
              >
                <Calendar className="w-4 h-4" />
                {t.patientDetails.changeFileDate}
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>{t.patientDetails.changeFileDate}</DialogTitle>
                <DialogDescription>
                  {t.patientDetails.changeFileDateDesc}
                </DialogDescription>
              </DialogHeader>
              <div className="py-4 space-y-4">
                <div>
                  <Label className="mb-2 block">{t.patientDetails.newDate}</Label>
                  <DatePickerIraq
                    value={newCreatedAtDate}
                    onChange={(val) => setNewCreatedAtDate(val)}
                    className="w-full"
                    data-testid="input-new-created-at-date"
                  />
                </div>
                <div>
                  <Label className="mb-2 block">{t.patientDetails.newTime}</Label>
                  <Input
                    type="time"
                    value={newCreatedAtTime}
                    onChange={(e) => setNewCreatedAtTime(e.target.value)}
                    className="w-full"
                    data-testid="input-new-created-at-time"
                  />
                </div>
              </div>
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={() => setEditCreatedAtOpen(false)}>
                  {t.common.cancel}
                </Button>
                <Button
                  onClick={() => {
                    if (patient && newCreatedAtDate) {
                      const time = newCreatedAtTime || "00:00";
                      //  الوقتُ المختار وقتُ بغداد — بلا منطقته يقرؤه الخادمُ بتوقيته فيُحفظ متقدّماً ثلاثَ ساعات.
                      const createdAt = `${newCreatedAtDate}T${time}:00+03:00`;
                      updateCreatedAtMutation.mutate({ patientId: patient.id, createdAt });
                    }
                  }}
                  disabled={!newCreatedAtDate || updateCreatedAtMutation.isPending}
                  data-testid="button-confirm-change-date"
                >
                  {updateCreatedAtMutation.isPending ? "..." : t.common.save}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
        
        {/*  **«طباعة السجلّ الكامل»** (§4.cv): بياناتُه وأجهزتُه وكلُّ زياراته وما دُفع فيها — ورقةٌ يأخذها المريضُ مرجعاً. */}
        <Button variant="outline" className="gap-2" onClick={() => openPatientRecordPrint(patient.id)} data-testid="button-print-full-record">
          <Printer className="w-4 h-4" />
          طباعة السجلّ الكامل
        </Button>
        <Button 
          variant="outline" 
          className="gap-2" 
          onClick={() => window.print()}
          data-testid="button-export-pdf"
        >
          <FileDown className="w-4 h-4" />
          {t.patientDetails.exportPdf}
        </Button>
      </div>

      {/* Header */}
      <div className="flex flex-col gap-4 md:gap-6">
        <div className="flex items-start gap-3 md:gap-4">
          <Button variant="ghost" onClick={() => setLocation(backUrl)} className="h-9 w-9 md:h-10 md:w-10 p-0 rounded-full border print:hidden shrink-0">
            <ArrowRight className="w-4 h-4 md:w-5 md:h-5 text-slate-500" />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 md:gap-3">
              <h1 className="text-xl md:text-3xl font-display font-bold text-slate-900">{patient.name}</h1>
              {/*  الهوية العلنية بجانب الاسم — هي ما يُقال ويُطبع ويُبحث به،
                  أمّا رقم الصفّ الداخلي فيبقى داخلياً. */}
              <PatientCodeBadge code={(patient as any).patientCode} />
              {/*  ══ **بابُ عمليات الأجهزة، بجوار الاسم** ═════════════════
                  السؤالُ الأول الذي يُطرَح على كل مريض أطرافٍ أو مساند —
                  فمكانُه حيث تقع العينُ أوّلاً، لا داخل تبويبٍ وقائمة.
                  **والحوارُ هو حوارُ الموزِّع بعينه** (`routingOpen` تُمرَّر
                  إليه أدناه)، لا نسخةٌ ثانية تنحرف عنه.
                  والبوّابةُ `canAddPatients` نفسُها بلا توسيع.
                  ويلتفّ تحت الاسم في الشاشات الصغيرة بحكم `flex-wrap`. */}
              {/*  **ومريضُ العلاج الطبيعيّ وحده** يرى الزرَّ حين يفتح له «سبب الحضور» قسماً آخر (§4.gv — `receptionCrossExamChoices`). */}
              {permissions.canAddPatients
                && (!!patient.isAmputee || !!patient.isMedicalSupport || receptionCrossExamChoices(patient, {
                  branches: branches as any, mayRequest: true,
                  actingBranchId: crossExamActingBranch(branchSession, patient, (branchAccess?.access ?? []).map((a) => Number(a.branchId))),
                }).length > 0) && (
                <Button
                  size="sm"
                  className="gap-1.5 h-8 print:hidden"
                  onClick={() => { setTab("visits"); setRoutingOpen(true); }}
                  data-testid="button-header-reception-routing"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  {RECEPTION_ROUTING_QUESTION}
                </Button>
              )}
            </div>
            {/*  ══ **لم يُحدَّد سببُ الحضور** (واقعةُ سامان خليل ابراهيم) ══════════
                أُغلقت النافذةُ بعد التسجيل بلا اختيار: لا طلبَ جهاز، فلا يراه الطبيب. يبقى الشريطُ حتى يُختار السبب. */}
            {unroutedHere.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 print:hidden"
                data-testid="banner-unrouted">
                <span className="font-semibold">لم يُحدَّد سبب حضور المريض</span>
                <span>— لن يظهر عند الطبيب ولا في أيّ قائمة حتى يُختار.</span>
                {permissions.canAddPatients && (
                  <Button size="sm" variant="destructive" className="h-7"
                    onClick={() => { setTab("visits"); setRoutingOpen(true); }}
                    data-testid="button-banner-reception-routing">
                    اختر الآن
                  </Button>
                )}
              </div>
            )}
            {/*  ══ **قالبٌ اختباريٌّ ينتظر النهائي** (§4.bz) — شريطٌ دائم، وسؤالُه في «سبب الحضور». */}
            <TrialSocketBanner patientId={patient.id}
              onAnswer={permissions.canAddPatients ? () => { setTab("visits"); setRoutingOpen(true); } : undefined} />
            <div className="flex flex-wrap gap-2 md:gap-3 mt-1 md:mt-2 text-xs md:text-sm text-muted-foreground">
              <span className="flex items-center gap-1"><User className="w-3 h-3 md:w-4 md:h-4" /> {t.patientDetails.age}: {patient.age}</span>
              {patient.phone && (
                <>
                  <span className="w-1 h-1 bg-slate-300 rounded-full self-center hidden md:block"></span>
                  <span className="flex items-center gap-1"><Phone className="w-3 h-3 md:w-4 md:h-4" /> {patient.phone}</span>
                  {/*  **الرقمُ المشترك** (§4.ef): «مشترك مع: أحمد (زوج)» على ملفّ القريب، و«يستعمله أيضاً» على ملفّ صاحب الرقم —
                      والاسمُ يفتح ملفَّه لمن يصله. ويظهر ما دام الرقمُ واحداً فعلاً (الخادمُ يقرّر). */}
                  {(patient as any).phoneSharedWith && (() => {
                    const w = (patient as any).phoneSharedWith;
                    const label = sharedPhoneLabel(w.name, w.relation);
                    return (
                      <span className="flex items-center gap-1 rounded-md bg-sky-50 text-sky-800 border border-sky-200 px-1.5 py-0.5 text-[11px] md:text-xs" data-testid="phone-shared-with">
                        {w.reachable ? <Link href={`/patients/${w.id}`} className="underline underline-offset-2">{label}</Link> : label}
                      </span>
                    );
                  })()}
                  {((patient as any).phoneSharedBy ?? []).length > 0 && (
                    <span className="flex items-center gap-1 rounded-md bg-sky-50 text-sky-800 border border-sky-200 px-1.5 py-0.5 text-[11px] md:text-xs" data-testid="phone-shared-by">
                      يستعمله أيضاً:{" "}
                      {((patient as any).phoneSharedBy as any[]).map((u, i) => (
                        <span key={u.id}>
                          {i > 0 && "، "}
                          {u.reachable ? <Link href={`/patients/${u.id}`} className="underline underline-offset-2">{u.name}</Link> : u.name}
                        </span>
                      ))}
                    </span>
                  )}
                </>
              )}
              <span className="w-1 h-1 bg-slate-300 rounded-full self-center hidden md:block"></span>
              <span className="hidden md:inline">{t.patientDetails.fileDate}: {formatDateIraq(patient.createdAt)} - {formatTimeIraq(patient.createdAt)}</span>
            </div>
            {(patient.address || (patient as any).governorate) && (
              <div className="flex items-center gap-1 mt-1 text-xs md:text-sm text-muted-foreground">
                <MapPin className="w-3 h-3 md:w-4 md:h-4" /> {[(patient as any).governorate, patient.address].filter(Boolean).join(" — ")}
              </div>
            )}
            {patient.referralSource && (
              <div className="flex items-center gap-1 mt-1 text-xs md:text-sm text-muted-foreground">
                <span className="font-medium">{t.patientDetails.referralSource}:</span> {patient.referralSource}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 md:gap-3 items-center">
          {/*  فرعُ التسجيل **مسمّىً صراحةً** — لا شارةَ فرعٍ عارية تُقرأ
              «الفرع» فيظنّها الموظّفُ فرعَ الزيارة الحالية. */}
          {headerBranches.home && (
            <Badge variant="outline" className="text-xs md:text-sm px-2 md:px-3 py-1 md:py-1.5 h-auto gap-1"
              data-testid="badge-home-branch">
              <Building2 className="w-3 h-3" />
              فرع التسجيل: <BranchChip name={branches?.find((b) => b.id === headerBranches.home!.id)?.name ?? headerBranches.home.label}>{headerBranches.home.label}</BranchChip>
            </Badge>
          )}
          {/*  **وكلُّ فرعٍ أُتيح له** — لا الأوّلُ وحده. ولا تظهر الشارةُ
              أصلاً حين لا إتاحة، فلا يُقرأ فراغٌ حالةً. */}
          {headerBranches.shared.length > 0 && (
            <Badge variant="outline"
              className="text-xs md:text-sm px-2 md:px-3 py-1 md:py-1.5 h-auto gap-1 bg-sky-50 text-sky-700 border-sky-200"
              data-testid="badge-shared-branches">
              <Share2 className="w-3 h-3" />
              متاح أيضاً: {headerBranches.shared.map((sb) => (
                <BranchChip key={sb.id} name={branches?.find((b) => b.id === sb.id)?.name ?? sb.label}>{sb.label}</BranchChip>
              ))}
            </Badge>
          )}
          {/* Case chips: one per specialty. Click → that case's page below.
              Falls back to the legacy single badge until cases are loaded. */}
          {patientCasesList.length > 0 ? (
            <PatientCaseChips cases={patientCasesList} selectedId={selectedCaseId} onSelect={setSelectedCaseId} />
          ) : (
            <PatientDepartmentBadges patient={patient} className="text-xs md:text-base px-2 md:px-4 py-1 md:py-1.5 h-auto" />
          )}
          {(() => {
            const totalSessions = Math.max(0, legacyPaymentSessions.reduce((sum, p) => sum + Math.max(0, p.sessionCount || 0)
              - (p.returned ?? []).reduce((r, x) => r + Math.max(0, Number(x?.sessionCount) || 0), 0), 0));
            if (totalSessions > 0) {
              return (
                <Badge variant="outline" className="text-xs md:text-sm px-2 md:px-3 py-1 md:py-1.5 h-auto gap-1 bg-blue-50 text-blue-700 border-blue-200">
                  <Activity className="w-3 h-3" />
                  {totalSessions} {t.patientDetails.session}
                </Badge>
              );
            }
            return null;
          })()}
        </div>
        {/*  **تطبيقُ المريض** (بوابةُ المريض): «كود دخول التطبيق» وأجهزتُه، والمواعيدُ بأزرار حالتها — الخادمُ يقرّر مَن يراها. */}
        <PatientPortalPanel patientId={patient.id} patientName={patient.name} />
      </div>

      {/* Selected case's header (finances + details). Its visits/payments show
          in the tabs below, filtered to this case — not duplicated here. */}
      {/* key: switching chips must remount the panel so an OPEN cost editor's
          draft can never be saved onto the newly-selected case. */}
      {selectedCase && <PatientCasePanel key={selectedCase.id} caseRow={selectedCase} patientId={patient.id} />}
      {/*  ══ **«بلا قسم» تُقال قرب البطاقات** (§4.hh) — مالٌ قُبض ولا تعدّه أيُّ بطاقة، فلا يُقرأ «المتبقّي» وكأنه الحقيقةُ كلُّها. ══ */}
      {Number((patient as any).unattributedPaymentsCount ?? 0) > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          data-testid="warning-unattributed-payments" role="alert">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{unattributedPaymentsWarning(
            formatMoney(Number((patient as any).unattributedPaid)),
            Number((patient as any).unattributedPaymentsCount ?? 0), Boolean(isAdmin))}</span>
        </div>
      )}

      {(patient.isAmputee || patient.isMedicalSupport) && (
        <div className="mb-6 space-y-3">
          <PatientWorkOrderCard patientId={patient.id} />
          {/*  «بدء التصنيع وإسناد خبير» خرج من هنا (§4.bp): الجهازُ الجديد بابُه
              «إضافة خدمة جديدة» ⟵ معاينة ⟵ «إتمام البيع»، والصيانةُ «بلا معاينة». */}
          {/*  بابُ الاستقبال إلى الطبيب — للأطراف والمساند وحدهما، ولمن يملك
              إرسالَه وحدَه (`canCreateReview` — نفسُ حارس الخادم). */}
          {canCreateReview(branchSession as any) && (
          <div className="flex flex-wrap gap-2 items-center">
            <SendToDoctorReviewDialog
              patientId={patient.id}
              services={[
                patient.isAmputee ? "prosthetic" as const : null,
                patient.isMedicalSupport ? "medical_support" as const : null,
              ].filter(Boolean) as ("prosthetic" | "medical_support")[]}
            />
          </div>
          )}
        </div>
      )}

      {/* The doctor's signed clinical thread — read-only for everyone except a
          doctor granted the matching specialty. */}
      <div className="mb-6">
        <PatientMedicalExams
          patientId={patient.id}
          patientName={patient.name}
          branchName={branches?.find((b) => b.id === patient.branchId)?.name ?? null}
          requestDepartments={newExamDepartmentsOf(patient)}
        />
      </div>

      {/*  وخصمٌ ينتظر الاعتماد يُقال **قبل** كلّ شيء: هو تفسيرُ سكونِ الملفّ
          (لا كلفة ولا تصنيع)، ولولاه لأعاد الموظّف الإدخال ظنّاً أن حفظه ضاع. */}
      <div className="mb-4">
        <PendingDiscountBanner patientId={patient.id} />
      </div>

      {/*  قرارُ المريض بعد المعاينة — تحت السجلّ السريري مباشرةً، فالقرار
          يُقرأ في سياق ما قرّره الطبيب. والبطاقة تختفي وحدها حين لا متابعة. */}
      <div className="mb-6">
        <PostExamDecisionCard patientId={patient.id} />
      </div>

      {/*  ومبالغُ «بلا معاينة» تُقال صراحةً: المعلَّقُ **ليس على حساب
          المريض بعد**، فلا يُظنّ مسجَّلاً ولا يُطالَب به مرّتين. والبطاقة
          تختفي وحدها حين لا صفَّ للمريض. */}
      <div className="mb-6">
        <PendingChargesCard patientId={patient.id} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

        {/* Left Column: Info & Stats */}
        <div className="space-y-6 lg:col-span-1">
          <Card className="p-6 rounded-2xl shadow-sm border-border/60 space-y-6">
            <h3 className="font-bold text-lg flex items-center gap-2 text-primary">
              <Activity className="w-5 h-5" />
              {t.patientDetails.medicalData}
            </h3>
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-4 pb-4 border-b border-dashed">
                <div>
                  <p className="text-muted-foreground mb-1">{t.patientDetails.weight}</p>
                  <p className="font-semibold text-lg">{patient.weight || "--"} {t.patientDetails.weightUnit}</p>
                </div>
                <div>
                  <p className="text-muted-foreground mb-1">{t.patientDetails.height}</p>
                  <p className="font-semibold text-lg">{patient.height || "--"} {t.patientDetails.heightUnit}</p>
                </div>
              </div>
              {(patient.injuryDate || (patient as any).injuryDateStatus || patient.injuryCause) && (
                <div className="grid grid-cols-2 gap-4 pb-4 border-b border-dashed">
                  {(patient.injuryDate || (patient as any).injuryDateStatus) && (
                    <div>
                      <p className="text-muted-foreground mb-1">{t.patientDetails.injuryDate}</p>
                      <p className="font-semibold text-base flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-muted-foreground" />
                        {/* أو «منذ الولادة» / «غير معروف» (ترحيل ١١٤) */}
                        {patient.injuryDate ? formatDateIraq(patient.injuryDate) : injuryDateDisplay(null, (patient as any).injuryDateStatus)}
                      </p>
                    </div>
                  )}
                  {patient.injuryCause && (
                    <div>
                      <p className="text-muted-foreground mb-1">{t.patientDetails.injuryCause}</p>
                      <p className="font-semibold text-base flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-muted-foreground" />
                        {patient.injuryCause}
                      </p>
                    </div>
                  )}
                </div>
              )}
              {/* أقسام الحالات منفصلة — كل حالة يحملها المريض تظهر بتفاصيلها الكاملة */}
              <CaseDetailSections
                patient={patient}
                t={t}
                translateInjurySide={translateInjurySide}
                translateInjuryType={translateInjuryType}
                translateInjuryArea={translateInjuryArea}
                translateTreatmentType={translateTreatmentType}
              />
              {patient.patientClassification && (
                <div className="pt-4 border-t border-dashed">
                  <p className="text-muted-foreground mb-1">{t.patientForm.patientClassification}</p>
                  <p className="text-slate-700">{patient.patientClassification === "new" ? t.patientForm.newPatient : t.patientForm.pastPatient}</p>
                </div>
              )}
              {patient.generalNotes && (
                <div className="pt-4 border-t border-dashed">
                  <p className="text-muted-foreground mb-1">{t.patientDetails.generalNotes}</p>
                  <p className="text-slate-700">{patient.generalNotes}</p>
                </div>
              )}
            </div>
          </Card>

          {patient.isPhysiotherapy && (() => {
            // Same rule as the counter below: the stored plan is the truth when
            // it exists (new flow), payments are the truth when it doesn't (old
            // flow). This card used to read payments only, so a priced patient
            // saw no session card at all.
            const physioCaseCost = patientCasesList.find((c) => c.caseType === "physiotherapy")?.cost ?? patient.totalCost ?? 0;
            //  `legacyPaymentSessions` — الدفعاتُ الخام حين تصل، وإلّا
            //  ملخّصُ الجلسات غيرُ الماليّ من الخادم (إصلاحٌ 2026-09-03).
            //
            //  **ومَن حُجب عنه المالُ يأخذ النتيجةَ محسوبةً من الخادم**
            //  (تصحيحُ ٢٠٢٦-٠٩-٢١): الهديّةُ لا تُميَّز في الردّ — تمييزُها
            //  تسريبٌ ماليّ — فلا سبيلَ لحسابها هنا. والخادمُ يحسبها
            //  بالدالّة نفسِها وبالمدخلات نفسِها.
            const purchased = resolveSessionsFor(physioCaseCost, legacyPaymentSessions);
            const sessionsByType = purchased.byType;
            const totalSessions = purchased.total;
            //  تقريرُ وكيل المتصفّح — «لم تُسجَّل جلسات» كانت تظهر وفي الملفّ جلسةٌ منفَّذة: العددُ المشترى هو الشرط، والنصُّ يذكر المنفَّذ.
            const physioCaseId = patientCasesList.find((c) => c.caseType === "physiotherapy")?.id ?? null;
            //  مراجعةُ الفرع — بقاعدة تبويب الزيارات نفسِها: زيارةُ القسم وزيارةٌ قديمة بلا قسم (`caseId` فارغ).
            const executedPhysio = (allVisits ?? []).filter((v: any) => (v.caseId == null || (physioCaseId != null && v.caseId === physioCaseId)) && !isNonSessionVisit(v)).length;
            const noPurchaseNotice = physioNoPurchaseNotice(totalSessions, executedPhysio);
            // The card now shows even at zero: a physiotherapy patient with no
            // recorded sessions is exactly the case that needs fixing, and
            // hiding the card hid the problem (and its remedy) from view.
            return (
              <Card className="p-6 rounded-2xl shadow-sm border-border/60 bg-slate-50/50">
                <h3 className="font-bold text-lg flex items-center gap-2 text-blue-600 mb-6">
                  <Activity className="w-5 h-5" />
                  {t.patientDetails.sessionSummary}
                  {permissions.canAddPatients && (
                    <Button
                      variant="ghost" size="sm"
                      className="mr-auto h-7 text-xs gap-1 text-blue-700 hover:bg-blue-50"
                      onClick={() => setEditingPlan(true)}
                      data-testid="button-edit-physio-plan"
                    >
                      <Pencil className="w-3.5 h-3.5" /> تعديل
                    </Button>
                  )}
                </h3>
                {noPurchaseNotice && (
                  <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4" data-testid="physio-no-purchase-notice">
                    {noPurchaseNotice}
                  </p>
                )}
                <div className="space-y-4">
                  <div className="flex justify-between items-end">
                    <span className="text-muted-foreground">{t.patientDetails.totalSessionsCount}</span>
                    <span className="font-bold text-xl text-blue-600">{totalSessions} {t.patientDetails.session}</span>
                  </div>
                  <div className="space-y-2 pt-2 border-t border-dashed">
                    {Object.entries(sessionsByType).map(([type, count]) => (
                      <div key={type} className="flex justify-between items-center">
                        <span className="inline-block bg-blue-50 text-blue-700 rounded px-2 py-0.5 text-sm">{translateTreatmentType(type)}</span>
                        <span className="font-semibold text-slate-700">{count} {t.patientDetails.session}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </Card>
            );
          })()}

          {/*  ══ `canViewPayments` — الملخّصُ الماليّ كاملاً محجوبٌ عمّن لا
              يملك عرضَ الدفعات (إصلاحٌ 2026-09-02) ═══════════════════════
              `patient.payments` غائبةٌ من الخادم لهذا المستخدم أصلاً
              (`GET /api/patients/:id`)، فـ`totalPaid`/`remaining`/`progress`
              أعلاه تُحسَب من مصفوفةٍ فارغة — «مدفوعٌ صفر، متبقٍّ كامل
              الكلفة» رقمٌ ماليٌّ كاذب لا حالةَ صلاحية. تبقى «التكلفة الكلية»
              وحدها — ليست دفعةً — لكن هذه البطاقةُ تمزجها بالمدفوع والمتبقي
              في تصميمٍ واحد متماسك، فتُحجَب معاً بدل تفكيكها. */}
          {permissions.canViewPayments && (
          <Card className="p-6 rounded-2xl shadow-sm border-border/60 bg-slate-50/50">
            <h3 className="font-bold text-lg flex items-center gap-2 text-emerald-600 mb-6">
              <Banknote className="w-5 h-5" />
              {t.patientDetails.financialSummary}
            </h3>
            
            <div className="space-y-4">
              <div className="flex justify-between items-end">
                <span className="text-muted-foreground">{t.patientDetails.treatmentCost}</span>
                <span className="font-bold text-xl">{patient.totalCost?.toLocaleString('ar-IQ-u-nu-latn')} {t.patientDetails.currency}</span>
              </div>
              
              <div className="w-full bg-slate-200 rounded-full h-3 overflow-hidden">
                <div 
                  className="bg-emerald-500 h-full rounded-full transition-all duration-1000" 
                  style={{ width: `${progress}%` }} 
                />
              </div>

              <div className="flex justify-between text-sm pt-2">
                <div>
                  <p className="text-muted-foreground">{t.patientDetails.paidAmount}</p>
                  <p className="font-bold text-emerald-600">{totalPaid.toLocaleString('ar-IQ-u-nu-latn')} {t.patientDetails.currency}</p>
                </div>
                {/*  ══ **الرصيدُ السالب يُقال رصيداً** (ترحيل ٠٦٤) ═══════════
                    بعد تصحيحٍ إداريّ يُعكَس فيه بيعٌ دُفع جزءٌ منه، يصير
                    المدفوعُ أكبرَ من المستحقّ. و«المتبقي: −٣٠٠,٠٠٠» بالأحمر
                    سطرٌ يقرأه الموظّف فيظنّ عطباً في الحساب. والحقيقةُ أبسط
                    وأنفع: **للمريض رصيدٌ يحتاج تسوية.** */}
                <div className="text-left" data-testid="box-patient-remaining">
                  {remaining < 0 ? (
                    <>
                      <p className="text-muted-foreground">رصيد للمريض</p>
                      <p className="font-bold text-emerald-600">
                        {Math.abs(remaining).toLocaleString('ar-IQ-u-nu-latn')} {t.patientDetails.currency}
                      </p>
                      <p className="text-[11px] text-muted-foreground">يحتاج تسوية مالية</p>
                    </>
                  ) : (
                    <>
                      <p className="text-muted-foreground">{t.patientDetails.remainingAmount}</p>
                      <p className="font-bold text-red-500">{remaining.toLocaleString('ar-IQ-u-nu-latn')} {t.patientDetails.currency}</p>
                    </>
                  )}
                </div>
              </div>

              {permissions.canAddPayments && (
              <div className="pt-4 border-t border-dashed">
                <PaymentModal patientId={patient.id} branchId={patient.branchId} currentTotalCost={patient.totalCost || 0} isPhysiotherapy={!!patient.isPhysiotherapy} isAmputee={!!patient.isAmputee} isMedicalSupport={!!patient.isMedicalSupport} />
              </div>
              )}
            </div>
          </Card>
          )}

          {/* خططُ الأقساط (§4.ea) — لمن يرى الدفعات؛ ولا تظهر إن لم تكن للمريض خطّة. */}
          {(isAdmin || (permissions.canViewPatients && permissions.canViewPayments)) && <InstallmentsBox patientId={patient.id} />}

          {/* نسخُ فواتيره (§4.ke التكملة ٣) — لمن يدير المحاسبة. */}
          {(isAdmin || permissions.canManageAccounting) && <PatientInvoicesBox patientId={patient.id} />}

          {/* قنوات تواصل المريض — الصلاحية يفرضها الخادم، والبطاقة تصمت
              بلا أزرار حين يردّ 403. */}
          <PatientCommunicationCard
            patientId={patient.id}
            enabled={(patient as any).whatsappNotificationsEnabled}
            hasPhone={Boolean((patient as any).phoneE164)}
            isAdmin={isAdmin}
          />
        </div>

        {/* Right Column: Tabs (Payments, Documents) */}
        <div className="lg:col-span-2">
          <Tabs value={tab} onValueChange={setTab} className="w-full">
            <TabsList className="w-full justify-start h-12 bg-white border border-border/60 p-1 rounded-xl mb-6 shadow-sm flex-wrap gap-1">
              <TabsTrigger value="visits" className="flex-1 max-w-[130px] data-[state=active]:bg-blue-600 data-[state=active]:text-white rounded-lg transition-all">
                {t.patientDetails.visitHistory}
              </TabsTrigger>
              {/*  وحاملُ مفتاح الاسترجاع يرى التبويب ليطلب (§4.fz) — بلا جدول الدفعات ما لم يملك عرضَها. */}
              {(permissions.canViewPayments || permissions.canRequestRefund) && (
              <TabsTrigger value="payments" className="flex-1 max-w-[130px] data-[state=active]:bg-primary data-[state=active]:text-white rounded-lg transition-all">
                {t.patientDetails.paymentHistory}
              </TabsTrigger>
              )}
              <TabsTrigger value="documents" className="flex-1 max-w-[130px] data-[state=active]:bg-primary data-[state=active]:text-white rounded-lg transition-all">
                {t.patientDetails.documents}
              </TabsTrigger>
              {patient.isPhysiotherapy && (
                <TabsTrigger value="treatment-plans" className="flex-1 max-w-[130px] data-[state=active]:bg-green-600 data-[state=active]:text-white rounded-lg transition-all" data-testid="tab-treatment-plans">
                  {t.patientDetails.treatmentPlans}
                </TabsTrigger>
              )}
            </TabsList>

            <TabsContent value="visits" className="space-y-4">
              {/*  **«طباعة سجلّ الزيارات» حيث يُبحث عنه** (المالك ٢٠٢٦-١٠-٠٨: «لم أجد زرّ طباعة الزيارات») — الورقةُ نفسُها التي يفتحها
                  «طباعة السجلّ الكامل» أعلى الصفحة (§4.cv)، ولكلّ مَن يرى الصفحة. */}
              <div className="flex justify-start print:hidden">
                <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => openPatientRecordPrint(patient.id)}
                  data-testid="button-print-visits">
                  <Printer className="w-4 h-4" /> طباعة سجلّ الزيارات
                </Button>
              </div>
              {/* زرّان لا ثلاثة: الزيارة كما كانت، وباب واحد لكل ما عداها.
                  «إضافة نوع حالة» لم يعد زرّاً مستقلّاً — صار خياراً داخل
                  الموزِّع باسمه الذي يعرفه الموظّف («أطراف صناعية»…) بدل
                  مصطلحٍ داخليّ لا يميّزه أحد عن «خدمة جديدة».
                  والبوّابة كما كانت: `canAddPatients` بلا توسيع. */}
              {/*  **ومَن يبيع بلا «إضافة مرضى»** (المحاسب — §4.go) يرى «شراء جزء» وحده لمريض الأطراف. */}
              {(permissions.canAddPatients || (patient.isAmputee && canCompleteComponentSale(branchSession))) && (
              <div className="flex justify-end gap-2 mb-4 flex-wrap">
                {/*  **جلساتُ العلاج الطبيعي وحدها** (فصلُ الزرّين ٢٠٢٦-٠٩-٣٠) — والأجهزةُ بابُها «ما سبب حضور المريض اليوم؟». */}
                {permissions.canAddPatients && patient.isPhysiotherapy && (
                  <VisitModal patientId={patient.id} branchId={patient.branchId} isPhysiotherapy={!!patient.isPhysiotherapy} isAmputee={!!patient.isAmputee} isMedicalSupport={!!patient.isMedicalSupport} />
                )}
                <PatientServiceLauncher
                  patient={patient}
                  routingOpen={routingOpen}
                  onRoutingOpenChange={setRoutingOpen}
                  saleOnly={!permissions.canAddPatients}
                />
              </div>
              )}

              {patient.isPhysiotherapy && (() => {
                // Purchased sessions come from the stored PLAN — what reception
                // priced (and what «جلسات علاج إضافية» added). Patients from the
                // old flow have no plan; for them the sessions really do live on
                // their payments, so that stays the fallback. Never both, or a
                // patient who was priced AND paid would read double.
                const physioCost = patientCasesList.find((c) => c.caseType === "physiotherapy")?.cost ?? patient.totalCost ?? 0;
                //  **المشترى ناقصاً المنفّذ لكلّ نوع — قاعدةٌ واحدة** (`physioSessionRows`) تقرؤها «استمارة العلاج الطبيعي» أيضاً (§4.da)،
                //  فلا يختلف رقمُ الورقة عن رقم هذا التبويب. («خدمة جديدة» و«استشارة طبية» ليستا جلسة.)
                const sessionRows = physioSessionRows(
                  resolveSessionsFor(physioCost, casePaymentSessions()).byType,
                  (caseVisits ?? []).map((v: any) => ({ treatmentType: v.treatmentType, details: v.details, notes: v.notes })),
                  t.patientDetails.unspecified,
                );

                if (sessionRows.length > 0) {
                  return (
                    <div className="flex flex-wrap gap-3 mb-4" data-testid="sessions-summary">
                      {sessionRows.map((row) => {
                        const { type, bought: paid, done: used, remaining: rem } = row;
                        //  تقريرُ وكيل المتصفّح — لا رقمَ سالب: «تجاوز المشترى بـ N»، و«مشتراة» لا «مدفوعة» (المشترى يشمل الهديّةَ وسعرَ الخطّة).
                        const shown = physioRemainingDisplay(row);
                        return (
                          <div key={type} className={`flex items-center gap-2 px-3 py-2 rounded-md border ${rem <= 0 ? "border-red-200 bg-red-50" : "border-emerald-200 bg-emerald-50"}`} data-testid={`summary-${type}`}>
                            <span className="text-sm font-medium text-slate-700">{translateTreatmentType(type)}:</span>
                            <span className={`font-bold text-sm ${rem <= 0 ? "text-red-600" : "text-emerald-600"}`}>{shown.text}</span>
                            {/* مراجعةُ الفرع — التسميةُ قبل رقمها وبفاصل «·» (كان «0 مشتراة - 1 مستخدمة» يُقرأ معكوساً في اتّجاه اليمين)، والتسميةُ بلغة الواجهة. */}
                            <span className="text-xs text-slate-500" dir="auto">({t.patientDetails.purchasedSessions}: <bdi>{paid}</bdi> · {t.patientDetails.usedSessions}: <bdi>{used}</bdi>)</span>
                          </div>
                        );
                      })}
                    </div>
                  );
                }
                return null;
              })()}

              <div className="overflow-x-auto rounded-md border border-slate-300">
                <table className="w-full text-sm" style={{ borderCollapse: "collapse" }}>
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700" style={{ width: sessionsContext ? "15%" : "20%" }}>{t.patientDetails.date}</th>
                      {sessionsContext && (
                        <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700" style={{ width: "17%" }}>{t.patientDetails.treatmentType}</th>
                      )}
                      <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700" style={{ width: sessionsContext ? "33%" : "50%" }}>{t.patientDetails.visitDetails}</th>
                      {sessionsContext && (
                        <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700" style={{ width: "18%" }}>{t.patientDetails.remainingSessions}</th>
                      )}
                      <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700" style={{ width: sessionsContext ? "17%" : "30%" }}>{t.common.actions}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {caseVisits?.length === 0 ? (
                      <tr><td colSpan={patient.isPhysiotherapy ? 5 : 3} className="border border-slate-300 p-8 text-center text-muted-foreground">
                        <ClipboardList className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                        {t.patientDetails.noVisits}
                      </td></tr>
                    ) : (
                      (() => {
                        const sessionsByType: Record<string, number> = {};
                        casePayments?.forEach((p) => {
                          const type = p.paymentTreatmentType || t.patientDetails.unspecified;
                          sessionsByType[type] = (sessionsByType[type] || 0) + (p.sessionCount || 0);
                        });
                        const remainingMap: Record<number, number> = {};
                        const visitCountByType: Record<string, number> = {};
                        const paidByType: Record<string, number> = {};
                        // With a stored plan the whole course is bought up front,
                        // so seed the credit and skip the payment walk entirely —
                        // otherwise every row would count down from zero.
                        const physioCostRows = patientCasesList.find((c) => c.caseType === "physiotherapy")?.cost ?? patient.totalCost ?? 0;
                        const purchasedRows = resolveSessionsFor(physioCostRows, casePaymentSessions());
                        // Anything but the old payment-by-payment flow means the
                        // whole course was bought up front: seed the credit and
                        // skip the chronological payment walk below.
                        //  ══ **ومَن حُجبت عنه الصفوفُ لا يُزرَع له مجموع** ══
                        //  (مراجعةُ Codex العاشرة) الزرعُ صادقٌ حين تكون
                        //  الدورةُ مشتراةً سلفاً فعلاً (خطةٌ أو نصٌّ أو
                        //  اشتقاقٌ من الكلفة). أمّا مريضُ المفرد — مصدرُه
                        //  الدفعاتُ — فزرعُ مجموعه **يُقدِّم شراءً لاحقاً على
                        //  زياراتٍ سبقته**، فيقرأ المحجوبُ عنه رقماً يخالف ما
                        //  يقرؤه المخوَّل. **فلا رقمَ يُعرَض له هنا**،
                        //  والمجموعُ الصحيح في بطاقة «ملخّص الجلسات» فوقه.
                        const visitMode = perVisitSessionMode(
                          purchasedRows.source, purchasedRows.total, rawPaymentsRedacted);
                        const usePlan = visitMode === "seed";
                        if (usePlan) Object.assign(paidByType, purchasedRows.byType);
                        const visitsOldestFirst = [...(caseVisits || [])].sort((a, b) => new Date(a.visitDate || 0).getTime() - new Date(b.visitDate || 0).getTime());
                        const paymentsSorted = usePlan ? [] : [...(casePayments || [])].sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());
                        let paymentIdx = 0;
                        visitsOldestFirst.forEach((v) => {
                          const isServiceVisit = v.details === "خدمة جديدة" || (v.notes && v.notes.startsWith("خدمة جديدة:"));
                          const isConsultation = v.treatmentType === "استشارة طبية";
                          const type = v.treatmentType || t.patientDetails.unspecified;
                          const visitTime = new Date(v.visitDate || 0).getTime();
                          while (paymentIdx < paymentsSorted.length) {
                            const pTime = new Date(paymentsSorted[paymentIdx].date || 0).getTime();
                            if (pTime <= visitTime) {
                              const pType = paymentsSorted[paymentIdx].paymentTreatmentType || t.patientDetails.unspecified;
                              paidByType[pType] = (paidByType[pType] || 0) + (paymentsSorted[paymentIdx].sessionCount || 0);
                              paymentIdx++;
                            } else {
                              break;
                            }
                          }
                          if (!isServiceVisit && !isConsultation) {
                            visitCountByType[type] = (visitCountByType[type] || 0) + 1;
                          }
                          if (visitMode === "hidden" || isConsultation || isServiceVisit || !v.treatmentType) {
                            remainingMap[v.id] = -999;
                          } else {
                            remainingMap[v.id] = (paidByType[type] || sessionsByType[type] || 0) - (visitCountByType[type] || 0);
                          }
                        });
                        return caseVisits?.map((visit) => {
                          const remaining = remainingMap[visit.id] ?? 0;
                          return (
                        <tr key={visit.id} className="hover:bg-slate-50">
                          <td className="border border-slate-300 px-3 py-2 text-center text-slate-600">
                            <div>{formatDateTimeIraq(visit.visitDate)}</div>
                            <div className="text-xs text-slate-400">{formatTimeIraq(visit.visitDate)}</div>
                            {/*  **فرعُ الزيارة لملفٍّ مشترك** (طلبُ المالك ٢٠٢٦-١٢-٠٦): الملفُّ مُتاحٌ لأكثر من فرع فيرى كلٌّ زياراتِ الآخر —
                                فتقول كلُّ زيارةٍ أين وقعت، كي لا تُقرأ جلسةُ الناصرية جلسةً في كربلاء. */}
                            {headerBranches.shared.length > 0 && visit.branchId != null && (
                              <div className="text-[11px] mt-0.5" data-testid={`visit-branch-${visit.id}`}>
                                <BranchChip name={branches?.find((b) => b.id === visit.branchId)?.name} size="xs">{getBranchName(visit.branchId)}</BranchChip>
                              </div>
                            )}
                          </td>
                          {sessionsContext && (
                            <td className="border border-slate-300 px-3 py-2 text-center text-slate-700">{translateTreatmentType(visit.treatmentType)}</td>
                          )}
                          <td className="border border-slate-300 px-3 py-2 text-center text-slate-600" dir="auto" style={{ unicodeBidi: "plaintext" }}>
                            {visit.details || visit.notes || "-"}
                            {visit.details && visit.notes && (
                              <div className="text-xs text-slate-400 mt-1" dir="auto" style={{ unicodeBidi: "plaintext" }}>{visit.notes}</div>
                            )}
                            {sheetVisitPaidLine({ paid: visitPaid.get(visit.id)?.sum ?? null }) && (
                              <div className={`text-xs mt-0.5 ${(visitPaid.get(visit.id)?.sum ?? 0) < 0 ? "text-red-600/80" : "text-emerald-700/80"}`}
                                data-testid={`visit-paid-${visit.id}`}>
                                {sheetVisitPaidLine({ paid: visitPaid.get(visit.id)?.sum ?? null })}
                              </div>
                            )}
                            {patientCasesList.length > 1 && (
                              (permissions.canEditVisits || isAdmin) ? (
                                <select
                                  className="mt-1 text-xs border border-slate-200 rounded px-1 py-0.5 bg-slate-50 text-slate-600"
                                  value={(visit as any).caseId ?? ""}
                                  onChange={(e) => { const v = Number(e.target.value); if (v) moveVisitCase.mutate({ visitId: visit.id, caseId: v }); }}
                                  data-testid={`visit-case-switch-${visit.id}`}
                                >
                                  {(visit as any).caseId == null && <option value="">بلا حالة</option>}
                                  {patientCasesList.map((c) => (
                                    <option key={c.id} value={c.id}>{CASE_SHORT_LABELS[c.caseType] ?? c.caseType}</option>
                                  ))}
                                </select>
                              ) : (
                                <div className="mt-1 text-[10px] text-slate-400">
                                  {CASE_SHORT_LABELS[patientCasesList.find((c) => c.id === (visit as any).caseId)?.caseType ?? ""] ?? "—"}
                                </div>
                              )
                            )}
                          </td>
                          {sessionsContext && (
                            <td className="border border-slate-300 px-3 py-2 text-center">
                              {remaining === -999 ? (
                                <span className="text-xs text-muted-foreground">-</span>
                              ) : (
                                <span className={`font-bold ${remaining <= 0 ? "text-red-600" : "text-emerald-600"}`} data-testid={`visit-remaining-${visit.id}`}>
                                  {/* §4.hq — لا رقمَ سالب في العمود: «تجاوز بـ N» (والحسابُ كما هو). */}
                                  {remaining < 0 ? `تجاوز بـ ${-remaining}` : remaining}
                                </span>
                              )}
                            </td>
                          )}
                          <td className="border border-slate-300 px-3 py-2 text-center">
                            <div className="flex gap-1 justify-center">
                              {(permissions.canEditVisits || isAdmin) && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="text-blue-500 hover:text-blue-700 hover:bg-blue-50"
                                onClick={() => setEditingVisit({ id: visit.id, details: visit.details, notes: visit.notes, treatmentType: visit.treatmentType, sessionCount: visit.sessionCount, cost: visit.cost, visitDate: visit.visitDate ? String(visit.visitDate) : null })}
                                data-testid={`button-edit-visit-${visit.id}`}
                              >
                                <Pencil className="w-4 h-4" />
                              </Button>
                              )}
                              {(permissions.canDeleteVisits || isAdmin || supervisorRequests) && (
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="text-red-500 hover:text-red-700 hover:bg-red-50"
                                      disabled={isDeletingVisit}
                                      data-testid={`button-delete-visit-${visit.id}`}
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>حذف الزيارة؟</AlertDialogTitle>
                                      <AlertDialogDescription>
                                        ستختفي هذه الزيارة من السجلّ التشغيلي (سجلّ الزيارات) فقط. كلفتُها وأيّ
                                        دفعةٍ مرتبطة بها تبقيان كما هما دون أيّ تغيير — لا تُحذفان ولا تُعدَّلان.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter className="gap-2">
                                      <AlertDialogCancel>إلغاء</AlertDialogCancel>
                                      <AlertDialogAction
                                        onClick={() => deleteVisit({ visitId: visit.id, patientId: patient.id })}
                                        className="bg-red-600 hover:bg-red-700"
                                        disabled={isDeletingVisit}
                                        data-testid={`confirm-delete-visit-${visit.id}`}
                                      >
                                        نعم، احذف
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              )}
                            </div>
                          </td>
                        </tr>
                          );
                        });
                      })()
                    )}
                  </tbody>
                </table>
              </div>
              
              {editingVisit && (
                <EditVisitModal
                  visit={editingVisit}
                  patientId={patient.id}
                  open={!!editingVisit}
                  onOpenChange={(open) => !open && setEditingVisit(null)}
                  // The "isAdmin" prop in the modal gates the date
                  // editor specifically. Treat anyone with the new
                  // canEditVisits permission as having that power
                  // too — that's the whole point of the new flag.
                  //  **والمفتاحُ وحده يحكم** (تدقيقُ لوحة الصلاحيات ٢٠٢٦-٠٩-٣٠): الخادمُ
                  //  (`PATCH /api/visits/:id`) لا يقبل الدورَ بديلاً عن `canEditVisits`.
                  isAdmin={isAdmin || permissions.canEditVisits}
                  isPhysiotherapy={patient.isPhysiotherapy || false}
                />
              )}
            </TabsContent>

            <TabsContent value="payments" className="space-y-4">
              {/*  `canViewPayments` — نفسُ حجب بطاقة «الملخّص الماليّ» أعلاه
                  (إصلاحٌ 2026-09-02). ولا مجرّدَ إخفاء تبويبٍ من الشريط:
                  التبويبُ نفسُه محروسٌ هنا أيضاً، فلا صفوفَ دفعاتٍ خامٍ
                  تصل مَن لا يملك عرضَها ولو صار `tab` القيمة «payments»
                  بطريقةٍ لا تمرّ بالنقر على تبويبٍ لم يعد ظاهراً. */}
              {!permissions.canViewPayments ? (
                <>
                {permissions.canRequestRefund && (
                  <PatientRefundsBar patientId={patient.id} patientName={patient.name ?? ""} canRequest isAdmin={false} />
                )}
                <div className="rounded-md border border-dashed border-slate-300 p-8 text-center text-muted-foreground">
                  ليس لديك صلاحية عرض الدفعات
                </div>
                </>
              ) : (
              <>
              {/*  «طلب استرجاع مبلغ لمريض» (§4.fz) — الزرُّ لحامل المفتاح والمسؤول، وطلباتُ استرجاعه بحالها وسندها. */}
              <PatientRefundsBar patientId={patient.id} patientName={patient.name ?? ""}
                canRequest={Boolean(isAdmin || permissions.canRequestRefund)} isAdmin={Boolean(isAdmin)} />
              <div className="overflow-x-auto rounded-md border border-slate-300">
                <table className="w-full text-sm" style={{ borderCollapse: "collapse" }}>
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">{t.patientDetails.amount}</th>
                      <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">{t.patientDetails.date}</th>
                      {/*  ══ **لأيّ جهازٍ هذه الدفعة** (٢٠٢٦-٠٩-٢٣) ═══════════
                          مريضٌ بجهازين كان يرى صفوفَ دفعاتٍ لا تدلّ على شيء،
                          فلا يعرف أيَّ عمليةٍ تخصّ ولا يتبيّن أثرَ نقلِ دفعةٍ
                          بين جهازين. والعبارةُ هي عينُها التي تحملها بطاقةُ
                          أمر التصنيع أعلاه — من `deviceOrdinalLabel` نفسِها،
                          فلا نصّان ينحرفان. ولا يظهر العمودُ لمريضٍ بلا
                          أجهزة، فلا عمودَ كلُّه شرطات. */}
                      {hasDeviceService && (
                        <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">الجهاز</th>
                      )}
                      {patient.isPhysiotherapy && (
                        <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">{t.patientDetails.treatmentType}</th>
                      )}
                      {patient.isPhysiotherapy && (
                        <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">{t.patientDetails.sessionCount}</th>
                      )}
                      <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">{t.patientDetails.notes}</th>
                      {hasPaymentActions && <th className="border border-slate-300 px-3 py-2 text-center font-bold text-slate-700">{t.common.actions}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {freeRows.map((r) => (
                      <tr key={`free-${r.episodeId}`} className="bg-emerald-50/40" data-testid={`row-free-device-${r.episodeId}`}>
                        <td className="border border-slate-300 px-3 py-2 text-center">
                          <Badge variant="secondary" className="text-xs bg-emerald-100 text-emerald-800">مجاني</Badge>
                          {r.originalPrice ? (
                            <div className="text-xs text-slate-500 mt-0.5">السعر الأصلي {r.originalPrice.toLocaleString("en-US")} {t.patientDetails.currency}</div>
                          ) : null}
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-center text-slate-600">
                          <div>{formatDateTimeIraq(r.date)}</div>
                        </td>
                        {hasDeviceService && (
                          <td className="border border-slate-300 px-3 py-2 text-center text-slate-600">{deviceOrdinalLabel(r.sequenceNumber) ?? "—"}</td>
                        )}
                        {patient.isPhysiotherapy && <td className="border border-slate-300 px-3 py-2 text-center text-slate-400">-</td>}
                        {patient.isPhysiotherapy && <td className="border border-slate-300 px-3 py-2 text-center text-slate-400">-</td>}
                        <td className="border border-slate-300 px-3 py-2 text-center text-slate-600">
                          {r.serviceType === "prosthetic" ? "طرف صناعي" : "مسند"} مُهدى — لم يُقبض مبلغ
                        </td>
                        {hasPaymentActions && <td className="border border-slate-300 px-3 py-2" />}
                      </tr>
                    ))}
                    {(() => {
                      //  ══ **قاعدةُ البطاقة في السجلّ أيضاً** (§4.hh — `shared/payment_case.ts`) ══
                      //  سجلُّ القسم يعرض ما تعدّه بطاقتُه وحده؛ و«بلا قسم» (لا تعدّه أيُّ بطاقة) مجموعةٌ وحدها في آخر السجلّ بتحذير —
                      //  ظاهرةٌ في كلّ قسمٍ وفي «الكل» فلا تختفي، ولا تُقرأ داخل قسمٍ لا يحسبها.
                      const attributedRows = (casePayments ?? []).filter((p: any) => !p.unattributed);
                      const unattributedRows = (allPayments ?? []).filter((p: any) => p.unattributed);
                      const colSpanAll = (patient.isPhysiotherapy ? 5 : 3) + (hasPaymentActions ? 1 : 0)
                        + (hasDeviceService ? 1 : 0);
                      const renderPaymentRow = (payment: any) => (
                        <tr key={payment.id} className={payment.unattributed ? "bg-amber-50/60 hover:bg-amber-50" : "hover:bg-slate-50"}
                          data-testid={payment.unattributed ? `row-unattributed-payment-${payment.id}` : undefined}>
                          <td className={`border border-slate-300 px-3 py-2 text-center font-bold ${payment.amount < 0 ? "text-rose-700 bg-rose-50" : "text-emerald-600"}`}>
                            {payment.amount.toLocaleString('ar-IQ-u-nu-latn')} {t.patientDetails.currency}
                            {payment.amount < 0 && <span className="block text-[11px] font-semibold">استرجاع</span>}
                            {(payment as any).isFreeSessions && (
                              <Badge variant="secondary" className="mr-1 text-xs" data-testid={`badge-free-session-${payment.id}`}>{t.modals.freeSessions}</Badge>
                            )}
                            {/*  **«بانتظار اعتماد المسؤول»** (§4.hh) — على الدفعة طلبُ تصحيحٍ لم يُقرَّر: لم يتغيّر شيءٌ فيها بعد. */}
                            {payment.pendingCorrection && (
                              <span className="mt-1 flex items-center justify-center gap-1 text-[11px] font-semibold text-amber-700"
                                title={`طلب ${payment.pendingCorrection.action === "delete" ? "حذف" : "تعديل"} #${payment.pendingCorrection.requestId}${payment.pendingCorrection.requestedByName ? ` من ${payment.pendingCorrection.requestedByName}` : ""}`}
                                data-testid={`badge-pending-correction-${payment.id}`}>
                                <Hourglass className="w-3 h-3 shrink-0" />
                                {payment.pendingCorrection.action === "delete" ? "طلبُ حذفٍ بانتظار اعتماد المسؤول" : "بانتظار اعتماد المسؤول"}
                              </span>
                            )}
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-center text-slate-600">
                            <div>{formatDateTimeIraq(payment.date)}</div>
                            <div className="text-xs text-slate-400">{formatTimeIraq(payment.date)}</div>
                          </td>
                          {hasDeviceService && (
                            <td className="border border-slate-300 px-3 py-2 text-center text-slate-600"
                              data-testid={`text-payment-device-${payment.id}`}>
                              {deviceOrdinalLabel((payment as any).deviceSequence)
                                ?? <span className="text-slate-400">—</span>}
                            </td>
                          )}
                          {patient.isPhysiotherapy && (
                            <td className="border border-slate-300 px-3 py-2 text-center" data-testid={`text-payment-treatment-${payment.id}`}>
                              {payment.paymentTreatmentType 
                                ? payment.paymentTreatmentType.split(",").map((tt: string, i: number) => (
                                    <span key={i} className="inline-block bg-blue-50 text-blue-700 rounded px-2 py-0.5 text-xs mx-0.5 mb-0.5">{translateTreatmentType(tt.trim())}</span>
                                  ))
                                : <span className="text-slate-400">-</span>
                              }
                            </td>
                          )}
                          {patient.isPhysiotherapy && (
                            <td className="border border-slate-300 px-3 py-2 text-center font-mono" data-testid={`text-payment-sessions-${payment.id}`}>
                              {payment.sessionCount ? payment.sessionCount : <span className="text-slate-400">-</span>}
                            </td>
                          )}
                          <td className="border border-slate-300 px-3 py-2 text-center text-slate-600" dir="auto" style={{ unicodeBidi: "plaintext" }}>{(payment as any).displayDescription || payment.notes || "-"}</td>
                          {hasPaymentActions && (
                            <td className="border border-slate-300 px-3 py-2 text-center">
                              {payment.amount < 0 && /^سند \d+/.test(payment.notes ?? "") ? (
                                <span className="text-[11px] text-slate-400" title="دفعةُ استرجاعٍ بسندها — لا تُعدَّل ولا تُحذف">—</span>
                              ) : (
                              <div className="flex gap-1 justify-center">
                                {/*  «انسبها إلى قسمها» — للمسؤول العامّ على صفٍّ «بلا قسم» (§4.hh): المبلغُ صحيح، فلا يحتاج تصحيحاً ليعود. */}
                                {(isAdmin || (supervisorRequests && patient.isPhysiotherapy)) && payment.unattributed && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="text-amber-600 hover:text-amber-800 hover:bg-amber-50"
                                  title="انسبها إلى قسمها"
                                  aria-label="انسبها إلى قسمها"
                                  onClick={() => rehomePayment.mutate(payment.id)}
                                  disabled={rehomePayment.isPending}
                                  data-testid={`button-rehome-payment-${payment.id}`}
                                >
                                  <Link2 className="w-4 h-4" />
                                </Button>
                                )}
                                {/*  و«طلب تصحيح المدفوعات» لا يقدّم طلباً ثانياً على دفعةٍ معلَّقة (الخادمُ يردّه ٤٠٩ بنصّه) — فالزرّان معطَّلان بسببهما. */}
                                {paymentEdit && (
                                <Button 
                                  variant="ghost" 
                                  size="icon" 
                                  className="text-blue-500 hover:text-blue-700 hover:bg-blue-50"
                                  onClick={() => openEditPayment({ id: payment.id, amount: payment.amount, notes: payment.notes, sessionCount: payment.sessionCount, paymentTreatmentType: payment.paymentTreatmentType, date: payment.date ? String(payment.date) : null, isFreeSessions: (payment as any).isFreeSessions })}
                                  disabled={paymentRequestsAll && Boolean(payment.pendingCorrection)}
                                  title={paymentRequestsAll && payment.pendingCorrection ? "على هذه الدفعة طلبٌ ينتظر اعتماد المسؤول — لا يُقدَّم طلبٌ ثانٍ حتى يُعتمد أو يُرفض" : undefined}
                                  data-testid={`button-edit-payment-${payment.id}`}
                                >
                                  <Pencil className="w-4 h-4" />
                                </Button>
                                )}
                                {paymentDelete && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="text-red-500 hover:text-red-700 hover:bg-red-50"
                                  onClick={() => { setDeletePaymentReason(""); setDeletingPayment({ id: payment.id, deviceEpisodeId: (payment as any).deviceEpisodeId ?? null, sessionCount: payment.sessionCount, isFreeSessions: (payment as any).isFreeSessions, paymentTreatmentType: payment.paymentTreatmentType }); }}
                                  disabled={isDeletingPayment || (paymentRequestsAll && Boolean(payment.pendingCorrection))}
                                  title={paymentRequestsAll && payment.pendingCorrection ? "على هذه الدفعة طلبٌ ينتظر اعتماد المسؤول — لا يُقدَّم طلبٌ ثانٍ حتى يُعتمد أو يُرفض" : undefined}
                                  data-testid={`button-delete-payment-${payment.id}`}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </Button>
                                )}
                              </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                      return (
                        <>
                          {attributedRows.length === 0 && (freeRows.length > 0 || unattributedRows.length > 0) ? null : attributedRows.length === 0 ? (
                            <tr><td colSpan={colSpanAll} className="border border-slate-300 p-8 text-center text-muted-foreground">{t.patientDetails.noPayments}</td></tr>
                          ) : attributedRows.map(renderPaymentRow)}
                          {unattributedRows.length > 0 && (
                            <>
                              <tr className="bg-amber-100/70" data-testid="row-unattributed-header">
                                <td colSpan={colSpanAll} className="border border-amber-300 px-3 py-2 text-right text-amber-900">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <AlertTriangle className="w-4 h-4 shrink-0" />
                                    <span className="font-bold">{UNATTRIBUTED_CASE_LABEL}</span>
                                    <span className="text-xs">
                                      لا تُحسب في «المدفوع» ولا «المتبقّي» لأيّ قسم
                                      {isAdmin ? " — «انسبها إلى قسمها» أو صحّحها فتعود إلى قسمها" : " — المسؤولُ يعيدها إلى قسمها"}
                                    </span>
                                  </div>
                                </td>
                              </tr>
                              {unattributedRows.map(renderPaymentRow)}
                            </>
                          )}
                        </>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
              </>
              )}
            </TabsContent>

            <TabsContent value="documents" className="space-y-6">
              <div className="flex justify-between items-center bg-blue-50 p-4 rounded-xl border border-blue-100">
                <div>
                  <h4 className="font-bold text-blue-900">{t.patientDetails.uploadNewDoc}</h4>
                  <p className="text-sm text-blue-700">{t.patientDetails.uploadDocDesc}</p>
                </div>
                <Button variant="outline" className="border-blue-200 hover:bg-white text-blue-700 gap-2" onClick={() => fileInputRef.current?.click()} disabled={isUploading}>
                  <Upload className="w-4 h-4" />
                  {isUploading ? t.patientDetails.uploading : t.patientDetails.chooseFile}
                </Button>
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  className="hidden" 
                  onChange={handleFileUpload} 
                  accept=".pdf,.jpg,.jpeg,.png,.webp"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {patient.documents?.length === 0 ? (
                  <div className="col-span-full py-12 text-center border-2 border-dashed border-slate-200 rounded-2xl">
                    <FileText className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                    <p className="text-slate-500">{t.patientDetails.noDocumentsAttached}</p>
                  </div>
                ) : (
                  patient.documents?.map((doc) => (
                    <div key={doc.id} className="flex items-center gap-4 p-4 rounded-xl border border-border/60 hover:border-primary/40 hover:shadow-md transition-all bg-white group">
                      <div className="w-12 h-12 bg-slate-100 rounded-lg flex items-center justify-center text-slate-500 group-hover:bg-primary/10 group-hover:text-primary transition-colors">
                        <FileText className="w-6 h-6" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-slate-800 break-words" title={doc.fileName}>{doc.fileName}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatDateTimeIraq(doc.uploadedAt)}
                        </p>
                        {doc.fileUrl.startsWith("/uploads/") && (
                          <p className="text-xs text-amber-700" data-testid={`doc-missing-${doc.id}`}>الملفّ غير متوفّر — أعد رفعه</p>
                        )}
                      </div>
                      <Button 
                        variant="ghost" 
                        size="icon" 
                        className="text-slate-400 hover:text-primary"
                        onClick={() => window.open(`/api/documents/${doc.id}/file`, '_blank')}
                        data-testid={`button-download-doc-${doc.id}`}
                        disabled={doc.fileUrl.startsWith("/uploads/")}
                        title={doc.fileUrl.startsWith("/uploads/") ? "الملفّ ضاع من قرص الخادم قبل نقل المستندات إلى قاعدة البيانات — أعد رفعه" : undefined}
                      >
                        <Download className="w-5 h-5" />
                      </Button>
                      {/*  الحذفُ للمسؤول ومدير الفرع — كحارس الخادم (`isAdminOrManager`) —
                          وبتأكيدٍ، فالمستندُ يُمحى ولا سلّةَ له. */}
                      {mayDeleteDocuments && (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-slate-400 hover:text-red-500"
                              data-testid={`button-delete-doc-${doc.id}`}
                            >
                              <Trash2 className="w-5 h-5" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>حذف المستند؟</AlertDialogTitle>
                              <AlertDialogDescription>
                                سيُحذف «{doc.fileName}» من ملف المريض نهائياً، ولا يمكن استعادته.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter className="gap-2">
                              <AlertDialogCancel>إلغاء</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => deleteDocument({ documentId: doc.id, patientId: patient.id })}
                                className="bg-red-600 hover:bg-red-700"
                                data-testid={`confirm-delete-doc-${doc.id}`}
                              >
                                نعم، احذف
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      )}
                    </div>
                  ))
                )}
              </div>
            </TabsContent>

            {patient.isPhysiotherapy && (
              <TabsContent value="treatment-plans" className="space-y-4">
                {/*  **خططُ العلاج الطبيعي الجديدة** (§4.cm) — من البروتوكول، وتُعتمَد. والقديمةُ تحتها للقراءة بقرار المالك. */}
                <PhysioPlansSection patientId={Number(id)} />
                {treatmentPlans.length > 0 && (
                  <h3 className="font-bold text-sm text-muted-foreground pt-2" data-testid="legacy-plans-title">خطط سابقة (للقراءة)</h3>
                )}
                {LEGACY_PLANS_ADDABLE && permissions.canManageTreatmentPlans && (
                  <div className="flex justify-end mb-4">
                    <Button
                      onClick={() => {
                        resetTreatmentPlanForm();
                        setEditingTreatmentPlan(null);
                        setShowTreatmentPlanDialog(true);
                      }}
                      data-testid="button-add-treatment-plan"
                    >
                      <ClipboardList className="w-4 h-4 ml-2" />
                      {t.patientDetails.addTreatmentPlan}
                    </Button>
                  </div>
                )}

                {isLoadingTreatmentPlans ? (
                  <div className="space-y-4">
                    <Skeleton className="h-32 w-full" />
                    <Skeleton className="h-32 w-full" />
                  </div>
                ) : treatmentPlans.length === 0 ? null : (
                  <div className="space-y-4">
                    {treatmentPlans.map((plan) => (
                      <Card key={plan.id} className="p-4 space-y-3" data-testid={`card-treatment-plan-${plan.id}`}>
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 flex-wrap">
                            {plan.therapistName && (
                              <Badge variant="secondary" data-testid={`text-therapist-${plan.id}`}>
                                {plan.therapistName}
                              </Badge>
                            )}
                            {plan.createdAt && (
                              <span className="text-xs text-muted-foreground" data-testid={`text-plan-date-${plan.id}`}>
                                {formatDateTimeIraq(plan.createdAt)}
                              </span>
                            )}
                            {plan.goalType && (
                              <Badge variant={plan.goalType === "short_term" ? "outline" : "default"} data-testid={`badge-goal-type-${plan.id}`}>
                                {plan.goalType === "short_term" ? t.treatmentPlan.shortTerm : t.treatmentPlan.longTerm}
                              </Badge>
                            )}
                          </div>
                          {(isAdmin || permissions.canSupervisePhysio) && (
                            <div className="flex items-center gap-1" style={{ visibility: "visible" }}>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => openEditTreatmentPlan(plan)}
                                data-testid={`button-edit-treatment-plan-${plan.id}`}
                              >
                                <Pencil className="w-4 h-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setDeletingTreatmentPlanId(plan.id)}
                                data-testid={`button-delete-treatment-plan-${plan.id}`}
                              >
                                <Trash2 className="w-4 h-4 text-destructive" />
                              </Button>
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                          {plan.diagnosis && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.diagnosis}:</span>
                              <p data-testid={`text-diagnosis-${plan.id}`}>{plan.diagnosis}</p>
                            </div>
                          )}
                          {plan.injuryType && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.injuryType}:</span>
                              <p data-testid={`text-injury-type-${plan.id}`}>{plan.injuryType}</p>
                            </div>
                          )}
                          {plan.injuryLocation && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.injuryArea}:</span>
                              <p data-testid={`text-injury-location-${plan.id}`}>{plan.injuryLocation}</p>
                            </div>
                          )}
                          {plan.diseaseHistory && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.diseaseHistory}:</span>
                              <p data-testid={`text-disease-history-${plan.id}`}>{plan.diseaseHistory}</p>
                            </div>
                          )}
                          {plan.mmtAssessment && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.mmtAssessment}:</span>
                              <p data-testid={`text-mmt-${plan.id}`}>{plan.mmtAssessment}</p>
                            </div>
                          )}
                          {plan.spasticity && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.spasticity}:</span>
                              <p data-testid={`text-spasticity-${plan.id}`}>{plan.spasticity}</p>
                            </div>
                          )}
                          {plan.sensation && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.sensation}:</span>
                              <p data-testid={`text-sensation-${plan.id}`}>{plan.sensation}</p>
                            </div>
                          )}
                          {plan.painLevel && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.painLevel}:</span>
                              <p data-testid={`text-pain-level-${plan.id}`}>{plan.painLevel}</p>
                            </div>
                          )}
                          {plan.adl && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.adl}:</span>
                              <p data-testid={`text-adl-${plan.id}`}>{plan.adl}</p>
                            </div>
                          )}
                          {plan.sessionCount && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.sessionCount}:</span>
                              <p data-testid={`text-session-count-${plan.id}`}>{plan.sessionCount}</p>
                            </div>
                          )}
                          {plan.sessionFrequency && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.sessionFrequency}:</span>
                              <p data-testid={`text-session-frequency-${plan.id}`}>{plan.sessionFrequency}</p>
                            </div>
                          )}
                          {plan.deviceType && (
                            <div>
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.deviceType}:</span>
                              <p data-testid={`text-device-type-${plan.id}`}>{plan.deviceType}</p>
                            </div>
                          )}
                          {plan.notes && (
                            <div className="md:col-span-2">
                              <span className="font-medium text-muted-foreground">{t.treatmentPlan.notes}:</span>
                              <p data-testid={`text-notes-${plan.id}`}>{plan.notes}</p>
                            </div>
                          )}
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </TabsContent>
            )}
          </Tabs>
        </div>
      </div>

      {/* Treatment Plan Dialog */}
      <Dialog open={showTreatmentPlanDialog} onOpenChange={(open) => {
        if (!open) {
          setShowTreatmentPlanDialog(false);
          setEditingTreatmentPlan(null);
          resetTreatmentPlanForm();
        }
      }}>
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto font-body" dir={dir}>
          <DialogHeader>
            <DialogTitle className="font-display text-xl text-primary">
              {editingTreatmentPlan ? t.treatmentPlan.edit : t.treatmentPlan.addNew}
            </DialogTitle>
            <DialogDescription>
              {editingTreatmentPlan ? t.treatmentPlan.editDesc : t.treatmentPlan.addNewDesc}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 mt-4">
            <div className="space-y-2">
              <Label htmlFor="tp-diagnosis">{t.treatmentPlan.diagnosis}</Label>
              <Textarea
                id="tp-diagnosis"
                value={treatmentPlanForm.diagnosis}
                onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, diagnosis: e.target.value }))}
                data-testid="input-tp-diagnosis"
              />
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <Label className="text-base">{t.treatmentPlan.injuries}</Label>
                <Button type="button" variant="outline" size="sm"
                  onClick={() => setTpInjuryEntries(prev => [...prev, { type: "", area: "", side: "" }])}
                  data-testid="button-tp-add-injury">
                  <Plus className="w-4 h-4 ml-1" />
                  {t.treatmentPlan.addInjury}
                </Button>
              </div>
              {tpInjuryEntries.map((entry, index) => (
                <div key={index} className="border rounded-lg p-3 bg-slate-50/50 space-y-3" data-testid={`tp-injury-entry-${index}`}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-sm font-medium text-muted-foreground">{t.treatmentPlan.injuryNum} {index + 1}</span>
                    {tpInjuryEntries.length > 1 && (
                      <Button type="button" size="icon" variant="ghost"
                        data-testid={`button-tp-remove-injury-${index}`}
                        onClick={() => setTpInjuryEntries(prev => prev.filter((_, i) => i !== index))}>
                        <X className="w-4 h-4" />
                      </Button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">{t.treatmentPlan.injuryType}</Label>
                      <Select value={entry.type}
                        onValueChange={(val) => setTpInjuryEntries(prev => prev.map((e, i) => i === index ? { ...e, type: val } : e))}>
                        <SelectTrigger className="bg-white" data-testid={`select-tp-injury-type-${index}`}>
                          <SelectValue placeholder={t.treatmentPlan.selectInjuryType} />
                        </SelectTrigger>
                        <SelectContent>
                          {injuryTypeOptions.map((opt) => (
                            <SelectItem key={opt} value={opt}>{translateInjuryType(opt)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t.treatmentPlan.injuryArea}</Label>
                      <Select value={entry.area}
                        onValueChange={(val) => setTpInjuryEntries(prev => prev.map((e, i) => i === index ? { ...e, area: val } : e))}>
                        <SelectTrigger className="bg-white" data-testid={`select-tp-injury-area-${index}`}>
                          <SelectValue placeholder={t.treatmentPlan.selectInjuryArea} />
                        </SelectTrigger>
                        <SelectContent>
                          {injuryAreaOptions.map((opt) => (
                            <SelectItem key={opt} value={opt}>{translateInjuryArea(opt)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t.treatmentPlan.injurySide}</Label>
                      <Select value={entry.side}
                        onValueChange={(val) => setTpInjuryEntries(prev => prev.map((e, i) => i === index ? { ...e, side: val } : e))}>
                        <SelectTrigger className="bg-white" data-testid={`select-tp-injury-side-${index}`}>
                          <SelectValue placeholder={t.treatmentPlan.optional} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="يمين">{t.treatmentPlan.right}</SelectItem>
                          <SelectItem value="يسار">{t.treatmentPlan.left}</SelectItem>
                          <SelectItem value="كلاهما">{t.treatmentPlan.both}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <Label htmlFor="tp-diseaseHistory">{t.treatmentPlan.diseaseHistory}</Label>
              <Input
                id="tp-diseaseHistory"
                value={treatmentPlanForm.diseaseHistory}
                onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, diseaseHistory: e.target.value }))}
                data-testid="input-tp-diseaseHistory"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tp-mmtAssessment">{t.treatmentPlan.mmtAssessment}</Label>
              <Textarea
                id="tp-mmtAssessment"
                value={treatmentPlanForm.mmtAssessment}
                onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, mmtAssessment: e.target.value }))}
                data-testid="input-tp-mmtAssessment"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label htmlFor="tp-spasticity">{t.treatmentPlan.spasticity}</Label>
                <Input
                  id="tp-spasticity"
                  value={treatmentPlanForm.spasticity}
                  onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, spasticity: e.target.value }))}
                  data-testid="input-tp-spasticity"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="tp-sensation">{t.treatmentPlan.sensation}</Label>
                <Input
                  id="tp-sensation"
                  value={treatmentPlanForm.sensation}
                  onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, sensation: e.target.value }))}
                  data-testid="input-tp-sensation"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="tp-painLevel">{t.treatmentPlan.painLevel}</Label>
                <Input
                  id="tp-painLevel"
                  value={treatmentPlanForm.painLevel}
                  onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, painLevel: e.target.value }))}
                  data-testid="input-tp-painLevel"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tp-adl">{t.treatmentPlan.adl}</Label>
              <Textarea
                id="tp-adl"
                value={treatmentPlanForm.adl}
                onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, adl: e.target.value }))}
                data-testid="input-tp-adl"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="tp-sessionCount">{t.treatmentPlan.sessionCount}</Label>
                <Input
                  id="tp-sessionCount"
                  type="number"
                  className="text-left font-mono"
                  value={treatmentPlanForm.sessionCount}
                  onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, sessionCount: e.target.value }))}
                  data-testid="input-tp-sessionCount"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="tp-sessionFrequency">{t.treatmentPlan.sessionFrequency}</Label>
                <Input
                  id="tp-sessionFrequency"
                  placeholder={t.treatmentPlan.sessionFrequencyPlaceholder}
                  value={treatmentPlanForm.sessionFrequency}
                  onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, sessionFrequency: e.target.value }))}
                  data-testid="input-tp-sessionFrequency"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="tp-deviceType">{t.treatmentPlan.deviceType}</Label>
                <Input
                  id="tp-deviceType"
                  value={treatmentPlanForm.deviceType}
                  onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, deviceType: e.target.value }))}
                  data-testid="input-tp-deviceType"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="tp-goalType">{t.treatmentPlan.goalType}</Label>
                <Select value={treatmentPlanForm.goalType} onValueChange={(value) => setTreatmentPlanForm(prev => ({ ...prev, goalType: value }))}>
                  <SelectTrigger data-testid="select-tp-goalType">
                    <SelectValue placeholder={t.treatmentPlan.selectGoalType} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="short_term">{t.treatmentPlan.shortTerm}</SelectItem>
                    <SelectItem value="long_term">{t.treatmentPlan.longTerm}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tp-notes">{t.treatmentPlan.notes}</Label>
              <Textarea
                id="tp-notes"
                value={treatmentPlanForm.notes}
                onChange={(e) => setTreatmentPlanForm(prev => ({ ...prev, notes: e.target.value }))}
                data-testid="input-tp-notes"
              />
            </div>
          </div>
          <DialogFooter className="gap-2 mt-4">
            <Button variant="outline" onClick={() => {
              setShowTreatmentPlanDialog(false);
              setEditingTreatmentPlan(null);
              resetTreatmentPlanForm();
            }} data-testid="button-cancel-treatment-plan">
              {t.treatmentPlan.cancel}
            </Button>
            <Button
              onClick={handleSaveTreatmentPlan}
              disabled={createTreatmentPlanMutation.isPending || updateTreatmentPlanMutation.isPending}
              data-testid="button-save-treatment-plan"
            >
              {(createTreatmentPlanMutation.isPending || updateTreatmentPlanMutation.isPending)
                ? t.treatmentPlan.saving
                : t.treatmentPlan.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Treatment Plan Confirmation */}
      <AlertDialog open={!!deletingTreatmentPlanId} onOpenChange={(open) => { if (!open) setDeletingTreatmentPlanId(null); }}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-600">
              <AlertCircle className="w-5 h-5" />
              {t.patientDetails.confirmDeletePlan}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t.patientDetails.confirmDeletePlanDesc}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel data-testid="button-cancel-delete-treatment-plan">{t.common.no}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deletingTreatmentPlanId && deleteTreatmentPlanMutation.mutate(deletingTreatmentPlanId)}
              disabled={deleteTreatmentPlanMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90 gap-2"
              data-testid="button-confirm-delete-treatment-plan"
            >
              {deleteTreatmentPlanMutation.isPending ? t.patientDetails.deleting : t.common.yes}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!editingPaymentSession} onOpenChange={(open) => { if (!open) setEditingPaymentSession(null); }}>
        <DialogContent className="sm:max-w-[425px] font-body" dir={dir}>
          <DialogHeader>
            <DialogTitle className="font-display text-xl text-primary">{t.patientDetails.editSessionData}</DialogTitle>
          </DialogHeader>
          <div className="space-y-6 mt-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">{t.patientDetails.treatmentType}</label>
              <Select value={editTreatmentType} onValueChange={setEditTreatmentType}>
                <SelectTrigger data-testid="select-edit-treatment-type">
                  <SelectValue placeholder={t.patientDetails.selectTreatmentType} />
                </SelectTrigger>
                <SelectContent>
                  {optionsFor(editTreatmentType).map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.value.split(/[،,]/).map((x) => translateTreatmentType(x.trim())).join("، ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {patient.isPhysiotherapy && (
              <div className="space-y-2">
                <label className="text-sm font-medium">{t.patientDetails.sessionCount}</label>
                <Input
                  type="number"
                  className="text-left font-mono"
                  placeholder={t.patientDetails.enterSessionCount}
                  value={editSessionCount}
                  onChange={(e) => setEditSessionCount(e.target.value)}
                  data-testid="input-edit-session-count"
                />
              </div>
            )}
          </div>
          <DialogFooter className="gap-2 mt-4">
            <Button variant="outline" onClick={() => setEditingPaymentSession(null)}>
              {t.common.cancel}
            </Button>
            <Button
              onClick={() => {
                if (editingPaymentSession) {
                  updatePaymentSession.mutate({
                    paymentId: editingPaymentSession.id,
                    sessionCount: patient.isPhysiotherapy ? (editSessionCount ? Number(editSessionCount) : null) : null,
                    paymentTreatmentType: editTreatmentType || null,
                  });
                }
              }}
              disabled={updatePaymentSession.isPending}
              data-testid="button-save-session-edit"
            >
              {updatePaymentSession.isPending ? t.patientDetails.saving : t.patientDetails.saveChanges}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!editingPayment} onOpenChange={(open) => { if (!open) setEditingPayment(null); }}>
        <DialogContent className="sm:max-w-[425px] font-body" dir={dir}>
          <DialogHeader>
            <DialogTitle className="font-display text-xl text-primary">{t.patientDetails.editPayment}</DialogTitle>
          </DialogHeader>
          <div className="space-y-6 mt-4">
            {/*  «طلب تصحيح المدفوعات» (§4.hh): يعدّل كالمسؤول، وكلُّ ما يغيّره طلبٌ — يُقال قبل أن يكتب. */}
            {paymentRequestsAll && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                data-testid="text-payment-request-only">
                <Hourglass className="w-4 h-4 shrink-0 mt-0.5" />
                <span>كلُّ ما تغيّره هنا يُرسَل طلباً إلى المسؤول العام — ولا تتغيّر الدفعة حتى يعتمده.</span>
              </div>
            )}
            {paymentEdit && (
              <div className="space-y-2">
                <label className="text-sm font-medium flex items-center gap-2">
                  <Calendar className="w-4 h-4" />
                  {t.modals.paymentDate}
                </label>
                <DatePickerIraq 
                  value={editPaymentDate}
                  onChange={(val) => setEditPaymentDate(val)}
                  data-testid="input-edit-payment-date"
                />
              </div>
            )}
            {(isAdmin || permissions.canApproveDiscount || paymentRequestsAll) && patient.isPhysiotherapy && (
              <div className="flex items-center gap-3 p-3 rounded-lg border border-dashed border-primary/30 bg-primary/5">
                <Checkbox 
                  id="editFreeSessions"
                  checked={editPaymentFreeSessions}
                  onCheckedChange={(checked) => {
                    setEditPaymentFreeSessions(!!checked);
                    if (checked) {
                      setEditPaymentAmount("0");
                    }
                  }}
                  data-testid="checkbox-edit-free-sessions"
                />
                <Label htmlFor="editFreeSessions" className="text-sm font-medium cursor-pointer">
                  {t.modals.freeSessions}
                </Label>
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium">{t.patientDetails.amountCurrency}</label>
              <MoneyInput
                className="text-left font-mono"
                placeholder={t.patientDetails.enterAmount}
                value={editPaymentAmount}
                onValueChange={(n) => setEditPaymentAmount(n ? String(n) : "")}
                readOnly={editPaymentFreeSessions}
                data-testid="input-edit-payment-amount"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">{t.patientDetails.treatmentType}</label>
              <Select value={editPaymentTreatmentType} onValueChange={(v) => { setEditPaymentTreatmentType(v); setEditPaymentGiftCount(0); }}>
                <SelectTrigger data-testid="select-edit-pay-treatment-type">
                  <SelectValue placeholder={t.patientDetails.selectTreatmentType} />
                </SelectTrigger>
                <SelectContent>
                  {optionsFor(editPaymentTreatmentType).map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.value.split(/[،,]/).map((x) => translateTreatmentType(x.trim())).join("، ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {patient.isPhysiotherapy && (
              <div className="space-y-2">
                <label className="text-sm font-medium">{editPaymentGiftActive ? "عدد الجلسات الكلّي" : t.patientDetails.sessionCount}</label>
                <Input 
                  type="number" 
                  className="text-left font-mono" 
                  placeholder={t.patientDetails.enterSessionCount}
                  value={editPaymentSessionCount}
                  onChange={(e) => setEditPaymentSessionCount(e.target.value)}
                  data-testid="input-edit-payment-session-count"
                />
                {editPaymentExistingGift && (
                  <p className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-md px-2 py-1.5" data-testid="edit-payment-existing-gift">
                    {`لهذه الدفعة هديةٌ مسجّلة: ${editPaymentExistingGift.sessionCount} جلسة (صفٌّ مستقلّ في الجدول) — العددُ هنا المدفوعُ وحده، وتعديلُ الهدية من صفّها`}
                  </p>
                )}
                {editPaymentGiftActive && (
                  <div className="flex flex-col gap-1.5" data-testid="edit-payment-gift">
                    <PhysioGiftInput row={editPaymentGiftRow} onChange={setEditPaymentGiftCount} testId="input-edit-payment-gift-count" />
                    {editPaymentGiftCount > 0 && editPaymentGiftCount >= editPaymentGiftRow.sessionCount && physioGiftError(editPaymentGiftRow) == null ? (
                      <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-2 py-1.5" data-testid="edit-payment-gift-summary-error">
                        الجلساتُ كلُّها مهداة والدفعةُ تحمل مبلغاً — اجعل المهداة أقلّ من العدد الكلّي، أو علِّم «جلسات مجانية»
                      </p>
                    ) : (
                      <PhysioGiftSummary row={editPaymentGiftRow} amount={Number(editPaymentAmount) || 0}
                        price={physioRefundPrices(editPaymentDate || null, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11)[editPaymentTreatmentType]}
                        testId="edit-payment-gift-summary" />
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium">{t.patientDetails.notes}</label>
              <Input
                className="text-right"
                placeholder={t.patientDetails.enterNotes}
                value={editPaymentNotes}
                onChange={(e) => setEditPaymentNotes(e.target.value)}
                data-testid="input-edit-payment-notes"
              />
            </div>
            {/* سببُ التصحيح — يظهر ويُلزَم فقط حين يمسّ الحفظُ حقلاً محمياً
                فعلاً (تحكّمُ تصحيح الدفعات، القسم ب). تعديلٌ للملاحظات أو
                عدد الجلسات وحدهما يبقى فورياً بلا هذا الحقل إطلاقاً. */}
            {paymentEditNeedsReason && (
              <div className="space-y-2 rounded-lg border border-dashed border-amber-400/60 bg-amber-50 p-3">
                <label className="text-sm font-medium flex items-center gap-1">
                  سبب التصحيح <span className="text-red-500">*</span>
                </label>
                <Textarea
                  className="text-right bg-white"
                  placeholder={paymentRequestsAll ? "اكتب سبب التصحيح — يقرؤه المسؤول قبل أن يعتمده" : "اكتب سبب تصحيح المبلغ/التاريخ/نوع العلاج/الجلسات المجانية"}
                  value={editPaymentReason}
                  onChange={(e) => setEditPaymentReason(e.target.value)}
                  data-testid="input-edit-payment-reason"
                />
                <p className="text-xs text-muted-foreground">
                  {isAdmin
                    ? "تعديلٌ لبياناتٍ محمية — سيُطبَّق مباشرةً بصفتك المسؤول العام."
                    : paymentRequestsAll
                      ? "سيُرسَل طلبُ تصحيحٍ إلى المسؤول العام للاعتماد، ولن تتغيّر الدفعة قبل ذلك."
                      : "تعديلٌ لبياناتٍ محمية — سيُرسَل طلبُ تصحيحٍ إلى المسؤول العام للاعتماد، ولن تتغيّر الدفعة قبل ذلك."}
                </p>
              </div>
            )}
          </div>
          <DialogFooter className="gap-2 mt-4">
            <Button variant="outline" onClick={() => setEditingPayment(null)}>
              {t.common.cancel}
            </Button>
            <Button
              onClick={() => {
                if (editingPayment) {
                  updatePaymentFull.mutate({
                    paymentId: editingPayment.id,
                    amount: editPaymentFreeSessions ? 0 : Number(editPaymentAmount),
                    notes: editPaymentNotes || null,
                    sessionCount: patient.isPhysiotherapy ? (editPaymentSessionCount ? Number(editPaymentSessionCount) : null) : null,
                    paymentTreatmentType: editPaymentTreatmentType || null,
                    customDate: editPaymentDate || undefined,
                    // بوليانٌ صريحٌ دائماً — `|| undefined` كان يُسقط
                    // `false` (حقيقةٌ لا غياب) فيبتلع الخادمُ الانتقال
                    // من مجّانيّ إلى غير مجّانيّ صامتاً (متابعةُ تحكّم
                    // تصحيح الدفعات، القسم ج، 2026-08-29).
                    isFreeSessions: editPaymentFreeSessions,
                    reason: paymentEditNeedsReason ? editPaymentReason : undefined,
                    giftCount: editPaymentGiftActive ? editPaymentGiftCount : 0,
                  } as any);
                }
              }}
              disabled={
                updatePaymentFull.isPending || !editPaymentAmount
                || (paymentEditNeedsReason && !editPaymentReason.trim())
                || (paymentRequestsAll && !paymentEditChangesAnything)
                || editPaymentGiftBad
              }
              data-testid="button-save-payment-edit"
            >
              {updatePaymentFull.isPending ? t.patientDetails.saving : paymentRequestsAll ? "إرسال طلب التصحيح" : t.patientDetails.saveChanges}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* تأكيدُ حذف دفعة — سببٌ إلزاميّ دائماً؛ حذفٌ مباشر للمسؤول العام،
          وطلبٌ معلَّق (٢٠٢) لغيره (تحكّمُ تصحيح الدفعات، القسم ب). */}
      <AlertDialog open={!!deletingPayment} onOpenChange={(open) => { if (!open) { setDeletingPayment(null); setSaleIsWrong(null); } }}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader>
            <AlertDialogTitle>{isAdmin ? "حذف الدفعة؟" : "إرسال طلب حذف الدفعة؟"}</AlertDialogTitle>
            <AlertDialogDescription>
              {isAdmin
                ? "سيُحذَف صفّ الدفعة فوراً ويُعكَس قيدُها المحاسبي. هذا حذفٌ مباشر بصفتك المسؤول العام."
                : "لن تُحذَف الدفعة الآن — سيُرسَل طلبٌ إلى المسؤول العام، ويبقى صفّ الدفعة كما هو حتى يُعتمد الطلب."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/*  ══ **دفعةُ بيع جهاز: حذفُها لا يلغي البيع** (واقعةُ زهراء أركان عباس — ٢٠٢٦-١٢-٠٧، §4.jg) — بيعٌ مكرَّر حُذفت دفعتاه
              فنزل «المدفوع» وبقيت كلفةُ الأجهزة الثلاثة، فظهر متبقٍّ. فالنافذةُ تقول ذلك قبل الحذف وتدلّ على البابِ الذي يلغي البيعَ ومالَه معاً. ══ */}
          {deletingPayment?.deviceEpisodeId != null && isAdmin && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 leading-6 space-y-2" data-testid="delete-payment-sale-question">
              <p className="font-semibold">هذه الدفعة مرتبطة ببيع جهاز. هل البيعُ نفسُه خطأ (مكرّر أو لم يحدث)؟</p>
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="radio" name="sale-is-wrong" className="mt-1.5" checked={saleIsWrong === "no"}
                  onChange={() => setSaleIsWrong("no")} data-testid="radio-sale-is-wrong-no" />
                <span>لا، البيعُ صحيح — احذف الدفعة وحدها، ويبقى الجهاز وكلفتُه فيظهر مبلغٌ متبقٍّ على المريض.</span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="radio" name="sale-is-wrong" className="mt-1.5" checked={saleIsWrong === "yes"}
                  onChange={() => setSaleIsWrong("yes")} data-testid="radio-sale-is-wrong-yes" />
                <span>نعم، البيعُ خطأ — احذف الدفعة ثمّ تُفتح نافذة «تصحيح / إلغاء العملية» لهذا الجهاز لإلغائه وإلغاء كلفته.</span>
              </label>
            </div>
          )}
          {deletingPayment?.deviceEpisodeId != null && !isAdmin && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 leading-6" data-testid="delete-payment-sale-warning">
              هذه الدفعة مرتبطة ببيع جهاز. حذفُها يُنقص «المدفوع» وحده، ويبقى الجهاز وكلفتُه على المريض فيظهر مبلغٌ متبقٍّ.
              إن كان البيعُ نفسُه مكرّراً أو خاطئاً فلا تحذف الدفعة، بل استعمل «تصحيح / إلغاء العملية» على بطاقة الجهاز: يلغي الجهازَ وكلفتَه ويردّ دفعتَه معاً.
            </div>
          )}
          {/*  ══ **صفٌّ يحمل جلسات** (واقعةُ جهاد محمد — §4.jv): حذفُه يُسقطها وتبقى الكلفة. تنبيهٌ لا منع. ══ */}
          {deleteSessionsWarning(deletingPayment) && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 leading-6" data-testid="delete-payment-sessions-warning">
              {deleteSessionsWarning(deletingPayment)}
            </div>
          )}
          <div className="space-y-2 py-2">
            <label className="text-sm font-medium flex items-center gap-1">
              سبب الحذف <span className="text-red-500">*</span>
            </label>
            <Textarea
              className="text-right"
              placeholder="اكتب سبب حذف هذه الدفعة"
              value={deletePaymentReason}
              onChange={(e) => setDeletePaymentReason(e.target.value)}
              data-testid="input-delete-payment-reason"
            />
          </div>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletingPayment) {
                  const episodeId = deletingPayment.deviceEpisodeId;
                  const thenReverse = isAdmin && episodeId != null && saleIsWrong === "yes";
                  deletePayment(
                    { paymentId: deletingPayment.id, patientId: patient.id, reason: deletePaymentReason },
                    thenReverse ? { onSuccess: () => setReverseAfterDeleteEpisodeId(episodeId) } : undefined,
                  );
                  setDeletingPayment(null);
                  setSaleIsWrong(null);
                }
              }}
              className="bg-red-600 hover:bg-red-700"
              disabled={isDeletingPayment || !deletePaymentReason.trim()
                || (isAdmin && deletingPayment?.deviceEpisodeId != null && saleIsWrong === null)}
              data-testid="confirm-delete-payment"
            >
              {isAdmin ? "نعم، احذف" : "إرسال الطلب"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/*  بعد حذف دفعةٍ قال المسؤولُ إنّ بيعَها خطأ: نافذةُ الإلغاء نفسُها على جهازها — البابُ المدقَّق الوحيد الذي يلغي الجهازَ وكلفتَه. */}
      <AdministrativeReversalDialog
        open={reverseAfterDeleteEpisodeId !== null}
        onOpenChange={(v) => { if (!v) setReverseAfterDeleteEpisodeId(null); }}
        patientId={patient.id}
        target={{ episodeId: reverseAfterDeleteEpisodeId }}
      />

      {oldCost.dialog}

      {/* Session-count correction — counts only, never money. */}
      <PhysioPlanDialog
        patient={patient ? { id: patient.id, name: patient.name, physioPlan: (patient as any).physioPlan } : null}
        open={editingPlan}
        onOpenChange={setEditingPlan}
      />
    </div>
  );
}
