import { PHYSIO_PACKAGE_HINT, physioPackageHintApplies } from "@shared/patient_refunds";
import { useForm } from "react-hook-form";
import { PatientVisibleBadge } from "@/components/patient/PatientVisibleBadge";
import { zodResolver } from "@hookform/resolvers/zod";
import { insertPaymentSchema } from "@shared/schema";
import { useAddPayment } from "@/hooks/use-patients";
import { QiCardPaymentField, emptyQiChoice, qiChoicePayload, type QiChoice } from "@/components/QiCardPaymentField";
import { useTranslation } from "@/i18n/LanguageContext";
import { useToast } from "@/hooks/use-toast";
import {
  DeviceEpisodeSelect, useDeviceEpisodes, UNALLOCATED,
} from "./DeviceEpisodeSelect";
import { deviceServiceOfPaymentType } from "@shared/device_attribution";
import {
  paymentAttribution, showsTreatmentTypes, PAYMENT_CASE_QUESTION,
  CASE_PAYMENT_TAG, CASE_LABEL, isAutoPricedPhysiotherapyAmount,
  type DeviceCaseType,
} from "@/components/payment_attribution";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Button } from "@/components/ui/button";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PlusCircle, Loader2, Calendar, Plus, X } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { useBranchSession } from "@/components/BranchGate";
import { useQueryClient } from "@tanstack/react-query";
import { InstallmentFields, emptyInstallmentDraft, draftToPayload, type InstallmentDraft } from "@/components/installments/InstallmentParts";
import { z } from "zod";
import { PHYSIO_TREATMENT_PRICES } from "@shared/pricing";
import { physioGiftAllowed, physioGiftRowsBlocked, physioPaidCount } from "@shared/physio_gift_entry";
import { PhysioGiftInput, PhysioGiftSummary } from "@/components/PhysioGiftFields";
import { NewServiceModal } from "@/components/NewServiceModal";
import { useQuery } from "@tanstack/react-query";
import { formatMoney } from "@shared/digits";
import {
  RESTORE_MODE_LABEL, countText as sessionsCountText, restoreAmountWarning, restoreExplainText, restoreHintText, type RestorableDeletedPayment,
} from "@shared/payment_restore_sessions";
import {
  SETTLE_PHYSIO_TAG, SETTLE_MODE_LABEL, BUY_SESSIONS_LABEL, caseRemaining, settleAmountError,
} from "@shared/payment_settle";

/** بطاقةُ قسمٍ كما يردّها `/api/patients/:id/cases` — `remaining` لمن يرى الدفعات وحده. */
interface CaseMoneyRow { id: number; caseType: string; cost?: number | null; paid?: number; remaining?: number; hasBalance?: boolean }
const CASE_NAME: Record<string, string> = { prosthetic: "أطراف صناعية", medical_support: "مساند طبية", physiotherapy: "علاج طبيعي" };

interface PaymentModalProps {
  patientId: number;
  branchId: number;
  /** إجماليُّ كلفة المريض — لنافذة «إضافة خدمة جديدة» التي يفتحها «شراء جلسات جديدة». */
  currentTotalCost?: number;
  isPhysiotherapy?: boolean;
  // When the patient also carries these case types, offer them in the
  // treatment-type dropdown so a returning patient paying a prosthetics /
  // medical-support balance is tagged to the right case.
  isAmputee?: boolean;
  isMedicalSupport?: boolean;
}

interface TreatmentEntry {
  treatmentType: string;
  /** العددُ الكلّيّ — مدفوعٌ ومهدى معاً (§4.ht). */
  sessionCount: number;
  cost: number;
  /** «منها مهداة» (§4.ht) — لمَن يملك «اعتماد الخصم» وحده. */
  giftCount?: number;
}

const formSchema = insertPaymentSchema.extend({
  amount: z.coerce.number().min(0, "المبلغ يجب أن يكون 0 أو أكبر"),
  date: z.string().optional().nullable(),
  sessionCount: z.preprocess((val) => {
    if (val === "" || val === null || val === undefined) return null;
    return Number(val);
  }, z.number().nullable().optional()),
});

function getTodayDate(): string {
  const today = new Date();
  const baghdadOffset = 3 * 60 * 60 * 1000;
  const baghdadNow = new Date(today.getTime() + baghdadOffset);
  const year = baghdadNow.getUTCFullYear();
  const month = String(baghdadNow.getUTCMonth() + 1).padStart(2, '0');
  const day = String(baghdadNow.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const TREATMENT_TYPE_OPTIONS: { value: string; labelKey?: string; label?: string }[] = [
  { value: "استشارة طبية", labelKey: "medicalConsultation" as const },
  { value: "روبوت", labelKey: "robot" as const },
  { value: "تمارين تأهيلية", labelKey: "rehabExercises" as const },
  { value: "أجهزة علاج طبيعي", labelKey: "physioDevices" as const },
  { value: "تمارين CP للأطفال", labelKey: "cpChildExercises" as const },
  { value: "أبر صينية", labelKey: "acupuncture" as const },
];

// Prosthetics / medical-support payment types: a single balance, entered
// manually, with NO per-session pricing or session count.
const AMPUTEE_TYPE = { value: "أطراف صناعية", label: "أطراف صناعية" };
const SUPPORT_TYPE = { value: "مساند طبية", label: "مساند طبية" };
// Types that take a MANUAL amount (no auto pricing) and have no sessions.
const MANUAL_AMOUNT_TYPES = new Set<string>([AMPUTEE_TYPE.value, SUPPORT_TYPE.value]);
// Types with no session-count input at all.
const NON_SESSION_TYPES = new Set<string>(["استشارة طبية", AMPUTEE_TYPE.value, SUPPORT_TYPE.value]);

//  **جدولُ الأسعار مصدرٌ واحد** (`@shared/pricing`) — نسخةٌ محلّية هنا كانت تُنسى حين يُضاف نوع (§4.ft).
const TREATMENT_PRICES: Record<string, number> = PHYSIO_TREATMENT_PRICES;

export function PaymentModal({ patientId, branchId, currentTotalCost = 0, isPhysiotherapy, isAmputee, isMedicalSupport }: PaymentModalProps) {
  const [open, setOpen] = useState(false);

  // Physio types (from i18n) plus أطراف/مساند when the patient carries those
  // case types — so a returning patient can pay a prosthetics/support balance
  // and have it tagged correctly.
  const treatmentOptions = [
    // Physio types only for physiotherapy patients.
    ...(isPhysiotherapy !== false ? TREATMENT_TYPE_OPTIONS : []),
    // أطراف / مساند are ALWAYS offered (owner's choice): a returning patient
    // may pay a prosthetics/support balance regardless of which case flags are
    // currently set on their record, so the staff can always tag it correctly.
    AMPUTEE_TYPE,
    SUPPORT_TYPE,
  ];
  // ══ **لا يُسأل عمّا هو معروف** ═══════════════════════════════════════
  //  مريضُ أطرافٍ كان يُفتَح له «نوع العلاج» بالروبوت والتمارين والأبر —
  //  وجوابُه معروفٌ قبل السؤال. وثمنُ السؤال الزائد خطأٌ متكرّر: بندٌ يُختار
  //  بالعادة فتُوسَم دفعةُ أطرافٍ «تمارين»، ويذهب المال إلى قسمٍ ليس قسمَه.
  //
  //  والقاعدةُ في `payment_attribution` وحدها كي تُختبَر. **والعلاجُ الطبيعي
  //  لا يُمَسّ**: جلساتُه وأسعارُها منطقٌ حقيقيّ لا سؤالٌ زائد.
  const { data: caseRows = [] } = useQuery<CaseMoneyRow[]>({
    queryKey: ["/api/patients/:id", patientId, "cases"],
    enabled: open,
    queryFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/cases`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });
  //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **قسمُ جهازٍ قائمٌ عليه دين يُسأل عنه ولو لم يحمل الملفُّ علَمَه**: مريضُ علاجٍ طبيعيّ وحده (علمُه وحده) له قسمُ أطرافٍ
  //  أو مساند من أمر تصنيعٍ أو دفعةٍ موسومة — كانت النافذةُ تحصره في العلاج الطبيعيّ (السداد أو «إضافة خدمة») فلا يُسدَّد دينُ جهازه منها.
  //  ومَن لا يرى المدفوعات يصله `hasBalance` وحده (مراجعةُ Codex على #816).
  const owesOn = (t: string) => caseRows.some((c) => c.caseType === t
    && ((typeof c.remaining === "number" && caseRemaining(c.cost, c.paid) > 0) || c.hasBalance === true));
  const attribution = paymentAttribution({ isPhysiotherapy,
    isAmputee: isAmputee || owesOn("prosthetic"), isMedicalSupport: isMedicalSupport || owesOn("medical_support") });
  //  حين يُسأل السؤالُ الحقيقي، جوابُ الموظّف يُحفَظ هنا.
  const [askedCase, setAskedCase] = useState<string>("");
  //  الحالةُ الفعّالة: المستنتَجةُ تلقائياً، أو التي أجاب بها.
  const resolvedCase: DeviceCaseType | "physiotherapy" | null =
    attribution.mode === "auto" ? attribution.caseType
      : attribution.mode === "physio" ? "physiotherapy"
        : attribution.mode === "ask" && askedCase ? (askedCase as any) : null;

  // With أطراف/مساند always present, the treatment-type picker always shows and
  // a type is required on every payment (keeps every payment tagged).
  //  **إلّا حين تكون الحالةُ معروفة** — فتُوسَم بلا قائمة.
  //  ══ **«سداد من المتبقي»** (طلبُ المالك ٢٠٢٦-١١-٣٠، `shared/payment_settle.ts`) ══════════════════════════════════
  //  النافذةُ تقول المتبقي على كلّ قسم أوّلاً، ولمريض العلاج الطبيعيّ الذي عليه دين: المبلغُ يكتبه الموظّف ويُطرح منه
  //  بلا نوع جلسةٍ ولا عدد، ولا يتجاوز المتبقي (والخادمُ يعيد الفحص تحت القفل). و«شراء جلسات جديدة» يبقى كما كان.
  const moneyRows = caseRows.filter((c) => typeof c.remaining === "number");
  const physioCase = moneyRows.find((c) => c.caseType === "physiotherapy") ?? null;
  const physioRemaining = physioCase ? caseRemaining(physioCase.cost, physioCase.paid) : 0;
  const canSettle = resolvedCase === "physiotherapy" && physioCase != null && physioRemaining > 0;
  //  الافتراضُ حين عليه دين: السداد (هذا ما يحدث عند الشبّاك غالباً). `null` = لم يختر الموظّف بعد.
  //  عليه دين ⟵ السداد؛ والشراءُ بابُه «إضافة خدمة جديدة» (أدناه).
  const settleMode = canSettle;
  //  ══ **«إعادة جلسات الدفعة المحذوفة»** (§4.jx — طلبُ المالك ٢٠٢٦-١٢-١٧) ══════════════════════════════════════════════
  //  متبقٍّ سببُه حذفُ صفّ جلساتٍ مدفوعة ليس ديناً: الاختيارُ الأوّل (افتراضاً) يُطرح من المتبقي كالسداد ويعيد جلساتِ المحذوفة بنوعها
  //  وعددها (يقرؤهما الخادم من لقطة الحذف)، و«سداد من المتبقي» بلا جلسات يبقى اختياراً.
  const restorableQ = useQuery<RestorableDeletedPayment[]>({
    queryKey: ["/api/patients/:id", patientId, "restorable-deleted-sessions", physioCase?.id ?? null],
    enabled: open && canSettle && physioCase != null,
    queryFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/restorable-deleted-sessions?caseId=${physioCase!.id}`, { credentials: "include" });
      //  الفشلُ خطأٌ ظاهر لا قائمةٌ فارغة (مراجعةُ PR 950): الفارغةُ تعني «لا محذوف»، والفشلُ يعني «لا نعرف».
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
  });
  const restorable = restorableQ.data ?? [];
  //  **ما دامت الأهليّةُ مجهولة** (التحميلُ أو الفشل) لا يُحفظ سدادٌ صامتٌ بلا إعادة: الموظّفُ يختار صراحةً «متابعة بلا إعادة
  //  جلسات» أو ينتظر/يعيد المحاولة — تنبيهٌ واختيارٌ لا منع (قاعدةُ المالك).
  const restoreUnknown: "loading" | "error" | null = !canSettle || restorableQ.data !== undefined ? null
    : restorableQ.isError ? "error" : "loading";
  const [noRestoreAck, setNoRestoreAck] = useState(false);
  //  `undefined` = الافتراض (أحدثُ محذوفة) · `null` = «سداد من المتبقي» بلا جلسات · رقمٌ = المحذوفةُ المختارة.
  const [restorePick, setRestorePick] = useState<number | null | undefined>(undefined);
  const restoreTarget: RestorableDeletedPayment | null = !settleMode || restorable.length === 0 ? null
    : restorePick === null ? null
      : restorable.find((r) => r.paymentId === restorePick) ?? restorable[0];
  //  ══ **«شراء جلسات جديدة» بابُه «إضافة خدمة جديدة»** (قرارُ المالك ٢٠٢٦-١١-٣٠) ══════════════════════════════════════════
  //  الشراءُ يرفع كلفةَ القسم بسعر الجلسات ثمّ يُدفع؛ و«تسجيل دفعة» يسدّد ما بقي وحده — فمريضٌ دفع كلَّ ما عليه كان يختار جلسةً هنا
  //  فيردّه الخادم («لا مبلغ متبقٍّ»). فلمريض العلاج الطبيعيّ (قسمُه معروفٌ بمتبقّيه) لا قائمةَ جلسات في هذه النافذة: زرُّ الشراء يفتح
  //  «إضافة خدمة جديدة» على «جلسات علاج إضافية»، والهديّةُ هناك («مجاني»). ومَن لا يملك «إضافة مرضى» يُقال له ذلك.
  const physioBuyRedirect = resolvedCase === "physiotherapy" && physioCase != null;
  const [serviceOpen, setServiceOpen] = useState(false);

  const showTreatmentSection = !settleMode && !physioBuyRedirect && treatmentOptions.length > 0
    && (showsTreatmentTypes(attribution) || resolvedCase === "physiotherapy");
  const [treatmentEntries, setTreatmentEntries] = useState<TreatmentEntry[]>([{ treatmentType: "", sessionCount: 0, cost: 0 }]);
  /** الجهاز الذي تخصّه الدفعة — فارغٌ حتى يختار الموظّف. */
  const [deviceTarget, setDeviceTarget] = useState<string>("");

  // خدمةُ الجهاز التي تمثّلها بنود هذه الدفعة، إن كانت دفعة جهاز أصلاً.
  const deviceService = (() => {
    //  **الحالةُ المحسومة تسبق استنتاجَ الوسم**: حين لا تُعرَض قائمةُ الأنواع
    //  لا يوجد نصٌّ يُستنتَج منه شيء — والخدمةُ معروفةٌ أصلاً.
    if (resolvedCase === "prosthetic" || resolvedCase === "medical_support") {
      return resolvedCase;
    }
    if (resolvedCase === "physiotherapy") return null;
    const tags = treatmentEntries.map((e) => e.treatmentType).filter(Boolean).join("، ");
    const svc = deviceServiceOfPaymentType(tags);
    return svc === "prosthetic" || svc === "medical_support" ? svc : null;
  })();
  // ما يقبل المال: جهازٌ قيد التصنيع أو مسلَّم. وما لم يُبَع بعد لا يُدفَع له.
  const { options: deviceOptions, hasOptions: needsDeviceChoice } = useDeviceEpisodes(
    patientId, deviceService, ["in_manufacturing", "delivered"],
  );
  const [manualCostOverride, setManualCostOverride] = useState(false);
  //  «هذا المريض أقساط» (§4.ea) — الخطّةُ تُرسَل مع الدفعة وتُفتح في معاملتها نفسِها.
  const [installment, setInstallment] = useState<InstallmentDraft>(emptyInstallmentDraft);
  //  «الدفع كي كارت» (§4.je) — الافتراضُ نقد.
  const [qiChoice, setQiChoice] = useState<QiChoice>(emptyQiChoice);
  const queryClient = useQueryClient();
  const { mutate, isPending } = useAddPayment();
  const { toast } = useToast();
  const { t } = useTranslation();
  const dir = t.dir;
  const branchSession = useBranchSession();
  const isAdmin = branchSession?.isAdmin || false;
  //  الجلسةُ المجّانية بمفتاح «اعتماد الخصم» لا بالدور (قرارُ المالك ٢٠٢٦-٠٩-٣٠) — كالخادم.
  const canEnterZeroSessions = isAdmin || (branchSession as any)?.permissions?.canApproveDiscount === true;
  //  «إضافة خدمة جديدة» بصلاحية «إضافة مرضى» — بوّابةُ الخادم نفسُها (`/api/patients/:id/new-service`).
  const mayAddService = isAdmin || (branchSession as any)?.permissions?.canAddPatients === true;
  //  يُغلق بمسحه كاملاً (المبلغُ والتاريخُ والأقساط) — كإغلاق النافذة باليد (الفحصُ الشامل ٢٠٢٦-١٢-٠١).
  const openBuySessions = () => { handleOpenChange(false); setServiceOpen(true); };
  
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      patientId: patientId,
      branchId: branchId,
      amount: "" as any,
      notes: "",
      paymentTreatmentType: "",
      sessionCount: "" as any,
      date: getTodayDate(),
    },
  });

  //  مراجعةُ Codex على #808 — **تبدّلُ القسم أو الطريقة يبدأ المبلغَ والبنودَ من الصفر**: مريضٌ له جهازٌ وعلاجٌ طبيعيّ، كُتب مبلغُ الجهاز ثمّ اختير
  //  «علاج طبيعي» فدخلت النافذةُ السدادَ افتراضاً — فكان مبلغُ الجهاز يُحفظ سداداً بلا جلسات. فكلُّ تبدّلٍ في (القسم، الطريقة) يمسحهما.
  const modeKey = `${resolvedCase ?? ""}|${settleMode ? "settle" : "other"}`;
  const lastModeKey = useRef(modeKey);
  useEffect(() => {
    if (lastModeKey.current === modeKey) return;
    lastModeKey.current = modeKey;
    form.setValue("amount", "" as any);
    setManualCostOverride(false);
    setTreatmentEntries([{ treatmentType: "", sessionCount: 0, cost: 0 }]);
  }, [modeKey]);

  useEffect(() => {
    if (!showTreatmentSection) return;
    if (manualCostOverride) return;

    const updatedEntries = treatmentEntries.map(entry => {
      if (!entry.treatmentType) return { ...entry, cost: 0 };
      // أطراف / مساند: manual amount, no sessions — leave the cost alone.
      if (MANUAL_AMOUNT_TYPES.has(entry.treatmentType)) return { ...entry, sessionCount: 0 };
      const price = TREATMENT_PRICES[entry.treatmentType];
      if (price === undefined) return entry;
      if (entry.treatmentType === "استشارة طبية") {
        return { ...entry, sessionCount: 0, cost: 0 };
      }
      //  **الكلفةُ للمدفوع وحده** (§4.ht): «منها مهداة» بلا مبلغ.
      return { ...entry, cost: price * physioPaidCount(entry) };
    });

    const hasChanged = updatedEntries.some((e, i) => e.cost !== treatmentEntries[i].cost || e.sessionCount !== treatmentEntries[i].sessionCount);
    if (hasChanged) {
      setTreatmentEntries(updatedEntries);
    }

    const allTypes = updatedEntries.map(e => e.treatmentType).filter(Boolean).join("، ");
    form.setValue("paymentTreatmentType", allTypes);

    // For a prosthetics / medical-support balance the staff types the amount
    // themselves; never auto-compute or zero it out. No sessions either.
    const hasManualType = updatedEntries.some(e => MANUAL_AMOUNT_TYPES.has(e.treatmentType));
    if (hasManualType) {
      form.setValue("sessionCount", 0 as any);
      return;
    }

    const totalCost = updatedEntries.reduce((sum, e) => sum + e.cost, 0);
    form.setValue("amount", totalCost);

    const totalSessions = updatedEntries.reduce((sum, e) => sum + (e.sessionCount || 0), 0);
    form.setValue("sessionCount", totalSessions as any);
  }, [treatmentEntries, isPhysiotherapy, form, manualCostOverride]);

  // Whether any selected entry is a manual-amount (أطراف/مساند) type — used to
  // keep the amount field editable and hide session inputs.
  const hasManualType = treatmentEntries.some(e => MANUAL_AMOUNT_TYPES.has(e.treatmentType));
  //  **«منها مهداة» أكثرُ من الكلّيّ يمنع الحفظ** (§4.ht).
  const giftBlocked = showTreatmentSection && physioGiftRowsBlocked(treatmentEntries);

  //  ══ **قفلُ المبلغ يتبع دفعةَ اليوم لا تاريخَ المريض كلَّه** ═══════════
  //  مريضٌ يحمل علاجاً طبيعياً **و**أطرافاً معاً كان يُقفَل حقلُ المبلغ في
  //  دفعة أطرافه لمجرّد أنّ العلم المرَضيّ isPhysiotherapy=true على ملفّه —
  //  فتظهر الكتابةُ بصرياً بلا أن يظهر رقم (حادثة إنتاج). والقاعدةُ في
  //  `payment_attribution` وحدها كي تُختبَر ولا تتكرّر هنا.
  const amountIsAutoPricedPhysio = !settleMode && isAutoPricedPhysiotherapyAmount(resolvedCase, hasManualType);

  function onSubmit(values: z.infer<typeof formSchema>) {
    //  غموضٌ حقيقيّ بلا جواب: يُسأل ولا يُخمَّن.
    if (attribution.mode === "ask" && !askedCase) {
      toast({ title: PAYMENT_CASE_QUESTION, variant: "destructive" });
      return;
    }
    if (showTreatmentSection) {
      const hasEmptyType = treatmentEntries.some(e => !e.treatmentType);
      if (hasEmptyType) {
        toast({
          title: t.modals.treatmentTypeRequired,
          variant: "destructive",
        });
        return;
      }
    }
    
    let submissionDate = values.date;
    if (submissionDate) {
      const now = new Date();
      const baghdadOffset = 3 * 60 * 60 * 1000;
      const baghdadNow = new Date(now.getTime() + baghdadOffset);
      const hours = String(baghdadNow.getUTCHours()).padStart(2, '0');
      const minutes = String(baghdadNow.getUTCMinutes()).padStart(2, '0');
      const seconds = String(baghdadNow.getUTCSeconds()).padStart(2, '0');
      submissionDate = `${submissionDate}T${hours}:${minutes}:${seconds}`;
    }
    
    const typedEntries = treatmentEntries.filter(e => e.treatmentType);
    //  **السطرُ سطران للحفظ** (§4.ht): المدفوعُ بكلفته، والمهدى بندٌ `isFree` بلا كلفة — صفُّ هديةٍ يعرفه العدّادُ والاسترجاع.
    const validEntries = typedEntries.flatMap((e) => {
      const { giftCount: _g, ...base } = e;
      const gift = physioGiftAllowed(e.treatmentType) ? Math.min(Math.max(0, Math.floor(Number(e.giftCount) || 0)), e.sessionCount || 0) : 0;
      if (gift <= 0) return [base];
      const paid = (e.sessionCount || 0) - gift;
      //  **سعرُ المدفوع من الجدول بعدده** — لا كلفةُ السطر كلِّه (مبلغٌ يدويٌّ سابق كان يحمّل الهديةَ مالاً).
      const price = TREATMENT_PRICES[e.treatmentType];
      const paidCost = price !== undefined ? price * paid : Math.round((e.cost || 0) * paid / Math.max(1, e.sessionCount || 0));
      return [
        ...(paid > 0 ? [{ ...base, sessionCount: paid, cost: paidCost }] : []),
        { treatmentType: e.treatmentType, sessionCount: gift, cost: 0, isFree: true as const },
      ];
    });
    //  **الوسمُ من الحالة حين لا تُعرَض القائمة** — فكلُّ دفعةٍ تبقى موسومة
    //  كما كانت، والفرقُ أن الوسم صار مشتقّاً لا مختاراً بالعادة.
    const autoTag = resolvedCase === "prosthetic" || resolvedCase === "medical_support"
      ? CASE_PAYMENT_TAG[resolvedCase] : null;
    const paymentTreatmentType = showTreatmentSection
      ? (validEntries.map(e => e.treatmentType).filter(Boolean).join("، ") || null)
      : autoTag;
    const sessionCount = showTreatmentSection ? validEntries.reduce((sum, e) => sum + (e.sessionCount || 0), 0) || null : null;

    // أطراف/مساند بمبلغ يدوي: كلفة الإدخال = 0 والمبلغ الحقيقي في `amount`.
    // نُرسله كدفعة واحدة (بدون treatmentEntries) فيأخذ الخادم المبلغ اليدوي
    // مباشرة مع وسم النوع — بدل حلقة الإدخالات التي تتجاهل المبلغ اليدوي.
    const sendEntries = showTreatmentSection && !hasManualType;

    // هويةُ الجهاز: إمّا حلقةٌ بعينها وإمّا إقرارٌ صريح بأنها رصيدٌ قديم.
    // والخادم يعيد فرض القاعدة نفسها، فهذا تيسيرٌ لا حراسة.
    const deviceIdentity: Record<string, unknown> = {};
    if (deviceService && needsDeviceChoice) {
      if (deviceTarget === UNALLOCATED) deviceIdentity.unallocatedDeviceBalance = true;
      else if (deviceTarget) deviceIdentity.deviceEpisodeId = Number(deviceTarget);
    }

    if (installment.enabled && !(installment.monthlyAmount > 0)) {
      toast({ title: "اكتب القسط الشهري", variant: "destructive" });
      return;
    }
    const qi = qiChoicePayload(qiChoice);
    if (!qi.ok) { toast({ title: qi.error, variant: "destructive" }); return; }

    const afterSuccess = () => {
      setOpen(false);
      form.reset();
      setTreatmentEntries([{ treatmentType: "", sessionCount: 0, cost: 0 }]);
      setManualCostOverride(false);
      setDeviceTarget(""); setAskedCase("");
      if (installment.enabled) queryClient.invalidateQueries({ queryKey: ["/api/installments"] });
      setInstallment(emptyInstallmentDraft());
      setQiChoice(emptyQiChoice());
      setRestorePick(undefined);
      setNoRestoreAck(false);
    };
    if (settleMode && physioCase) {
      const err = settleAmountError(values.amount, physioRemaining, (n) => formatMoney(n));
      if (err) { toast({ title: err, variant: "destructive" }); return; }
      if (restoreUnknown && !noRestoreAck) {
        toast({ title: restoreUnknown === "loading"
          ? "انتظر حتى ينتهي التحقّق من الدفعات المحذوفة، أو اختر «متابعة بلا إعادة جلسات»."
          : "تعذّر التحقّق من الدفعات المحذوفة — أعد المحاولة، أو اختر «متابعة بلا إعادة جلسات».", variant: "destructive" });
        return;
      }
      mutate({
        ...values,
        date: submissionDate,
        paymentTreatmentType: SETTLE_PHYSIO_TAG,
        sessionCount: null,
        settleCaseId: physioCase.id,
        ...(restoreTarget ? { restoresPaymentId: restoreTarget.paymentId } : {}),
        ...qi.body,
        ...(installment.enabled ? { installmentPlan: draftToPayload(installment) } : {}),
      } as any, { onSuccess: afterSuccess });
      return;
    }

    mutate({
      ...values,
      date: submissionDate,
      paymentTreatmentType,
      sessionCount,
      ...deviceIdentity,
      treatmentEntries: sendEntries ? validEntries : undefined,
      ...qi.body,
      ...(installment.enabled ? { installmentPlan: draftToPayload(installment) } : {}),
    } as any, { onSuccess: afterSuccess });
  }

  const handleOpenChange = (isOpen: boolean) => {
    setOpen(isOpen);
    if (!isOpen) {
      setTreatmentEntries([{ treatmentType: "", sessionCount: 0, cost: 0 }]);
      setManualCostOverride(false);
      setDeviceTarget("");
      setInstallment(emptyInstallmentDraft());
      setQiChoice(emptyQiChoice());
      setRestorePick(undefined);
      setNoRestoreAck(false);
      form.reset();
    }
  };
  //  قسمُ هذه الدفعة — للأقساط: جهازٌ محسوم، أو علاجٌ طبيعيّ (محسومٌ أو ببنوده).
  const installmentCase: string | null = deviceService
    ?? (resolvedCase === "physiotherapy" || (showTreatmentSection && treatmentEntries.some((e) => e.treatmentType)) ? "physiotherapy" : null);
  const watchedAmount = Number(form.watch("amount")) || 0;
  const settleError = settleMode && watchedAmount > 0 ? settleAmountError(watchedAmount, physioRemaining, (n) => formatMoney(n)) : null;
  //  **تنبيهُ البكج** (§4.hs): المسؤولُ وحده يكتب المبلغ بيده هنا — فإن نزل تحت قيمة الجلسات المدفوعة بسعرها الثابت فلعلّه بكجٌ يُسجَّل هديةً.
  const paidFixedValue = showTreatmentSection && !hasManualType && !settleMode
    ? treatmentEntries.filter((e) => e.treatmentType && TREATMENT_PRICES[e.treatmentType] !== undefined)
      .reduce((s, e) => s + TREATMENT_PRICES[e.treatmentType] * physioPaidCount(e), 0)
    : 0;
  const showPackageHint = isAdmin && manualCostOverride && physioPackageHintApplies(watchedAmount, paidFixedValue);

  return (
    <>
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button className="gap-2 bg-primary hover:bg-primary/90 text-white shadow-lg shadow-primary/20">
          <PlusCircle className="w-4 h-4" />
          {t.modals.registerNewPayment}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[425px] font-body" dir={dir}>
        <DialogHeader>
          <DialogTitle className="font-display text-xl text-primary">{t.modals.registerPayment}</DialogTitle>
        </DialogHeader>
        
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6 mt-4">
            <FormField
              control={form.control}
              name="date"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-2">
                    <Calendar className="w-4 h-4" />
                    {t.modals.paymentDate}
                  </FormLabel>
                  <DatePickerIraq 
                    value={field.value || getTodayDate()}
                    onChange={field.onChange}
                    data-testid="input-payment-date"
                  />
                  <FormMessage />
                </FormItem>
              )}
            />

            {/*  المتبقي على كلّ قسم — أوّلَ ما تُفتح النافذة (طلبُ المالك ٢٠٢٦-١١-٣٠). */}
            {moneyRows.length > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-sm space-y-1" data-testid="block-payment-remaining">
                <div className="font-semibold text-amber-900">المتبقي على المريض</div>
                {moneyRows.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2" data-testid={`text-payment-remaining-${c.caseType}`}>
                    <span>{CASE_NAME[c.caseType] ?? c.caseType}</span>
                    <b className="font-mono" dir="ltr">{formatMoney(caseRemaining(c.cost, c.paid))}</b>
                  </div>
                ))}
              </div>
            )}

            {/*  ══ **الحالةُ المعروفة تُقال ولا تُسأل** ═══════════════════════
                مريضُ أطرافٍ يرى سطراً يقول «هذه الدفعة على حساب: أطراف
                صناعية» بدل قائمةٍ يختار منها ما يعرفه النظام أصلاً. */}
            {attribution.mode === "auto" && (
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm"
                data-testid="text-payment-case-auto">
                <span className="text-muted-foreground">هذه الدفعة على حساب: </span>
                <b>{CASE_LABEL[attribution.caseType]}</b>
              </div>
            )}

            {/*  ══ **وحين يكون السؤالُ حقيقياً يُطرَح بصيغته الصحيحة** ═══════
                «هذه الدفعة تخص أي حالة؟» — لا «نوع العلاج»، وبحالات المريض
                وحدها لا بقائمة النظام كلّها. */}
            {attribution.mode === "ask" && (
              <div className="space-y-2" data-testid="block-payment-case-ask">
                <FormLabel>{PAYMENT_CASE_QUESTION} <span className="text-red-500">*</span></FormLabel>
                <Select value={askedCase} onValueChange={setAskedCase}>
                  <SelectTrigger data-testid="select-payment-case">
                    <SelectValue placeholder="اختر الحالة" />
                  </SelectTrigger>
                  <SelectContent>
                    {attribution.choices.map((c) => (
                      <SelectItem key={c.caseType} value={c.caseType}>{c.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {physioBuyRedirect && (
              <div className="space-y-2" data-testid="block-payment-mode">
                {canSettle && restorable.length > 0 ? (
                  <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 space-y-2" data-testid="block-restore-deleted">
                    {restorable.map((r) => (
                      <p key={r.paymentId} className="text-xs leading-relaxed" data-testid={`text-restore-explain-${r.paymentId}`}>
                        {restoreExplainText(r, (n) => formatMoney(n))}
                      </p>
                    ))}
                    {restorable.map((r) => (
                      <label key={r.paymentId} className="flex items-start gap-2 cursor-pointer">
                        <input type="radio" name="restore-pick" className="mt-1"
                          checked={restoreTarget?.paymentId === r.paymentId}
                          onChange={() => setRestorePick(r.paymentId)} data-testid={`radio-restore-${r.paymentId}`} />
                        <span><b>{RESTORE_MODE_LABEL}</b>{restorable.length > 1 ? ` (${sessionsCountText(r.sessionCount)} — ${r.treatmentType})` : ""}
                          <span className="block text-xs text-amber-900">{restoreHintText(r)}</span></span>
                      </label>
                    ))}
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input type="radio" name="restore-pick" className="mt-1"
                        checked={restoreTarget == null} onChange={() => setRestorePick(null)} data-testid="radio-restore-none" />
                      <span><b>{SETTLE_MODE_LABEL}</b>
                        <span className="block text-xs text-muted-foreground">بلا جلسات — المبلغ يُطرح من المتبقي على العلاج الطبيعي.</span></span>
                    </label>
                  </div>
                ) : canSettle && restoreUnknown ? (
                  <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 space-y-2" data-testid="block-restore-unknown">
                    <p className="text-xs leading-relaxed" data-testid={`text-restore-${restoreUnknown}`}>
                      {restoreUnknown === "loading"
                        ? "جارٍ التحقّق: هل حُذفت دفعةٌ تحمل جلساتٍ لهذا المريض؟ إن وُجدت فالدفعةُ تعيد جلساتها بدل «سداد من المتبقي»."
                        : "تعذّر التحقّق من دفعاتٍ محذوفة تحمل جلسات. إن كان المتبقي سببُه حذفَ صفّ جلسات، فالسدادُ بلا إعادةٍ لا يعيد الجلسات."}
                    </p>
                    {restoreUnknown === "error" && (
                      <Button type="button" variant="outline" size="sm" onClick={() => restorableQ.refetch()} data-testid="button-restore-retry">
                        أعد المحاولة
                      </Button>
                    )}
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input type="checkbox" className="mt-1" checked={noRestoreAck}
                        onChange={(e) => {
                          // الاختيارُ يُحفظ في حالة الإعادة نفسِها: إن وصل الجوابُ بعده بدفعةٍ محذوفة
                          // يبقى «بلا إعادة جلسات» مختاراً ولا يعود الافتراضُ (الأحدث) فيُرسَل.
                          setNoRestoreAck(e.target.checked);
                          setRestorePick(e.target.checked ? null : undefined);
                        }} data-testid="checkbox-restore-skip" />
                      <span><b>متابعة بلا إعادة جلسات</b>
                        <span className="block text-xs text-amber-900">{SETTLE_MODE_LABEL} — المبلغ يُطرح من المتبقي بلا جلسات.</span></span>
                    </label>
                  </div>
                ) : canSettle ? (
                  <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    <b>{SETTLE_MODE_LABEL}</b>
                    <span className="text-muted-foreground"> — المبلغ يُطرح من المتبقي على العلاج الطبيعي.</span>
                  </div>
                ) : (
                  <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-testid="text-payment-no-remaining">
                    لا مبلغ متبقٍّ على العلاج الطبيعي — لشراء جلسات جديدة استعمل الزرّ أدناه.
                  </div>
                )}
                <Button type="button" variant="outline" className="w-full h-auto py-2 whitespace-normal leading-snug gap-2"
                  disabled={!mayAddService} onClick={openBuySessions} data-testid="button-payment-mode-buy">
                  <Plus className="w-4 h-4" />
                  {BUY_SESSIONS_LABEL} — من «إضافة خدمة جديدة»
                </Button>
                {!mayAddService && (
                  <p className="text-xs text-muted-foreground" data-testid="text-buy-needs-permission">
                    شراء الجلسات يحتاج صلاحية «إضافة مرضى» — اطلبه من الاستعلامات أو المسؤول.
                  </p>
                )}
              </div>
            )}

            {showTreatmentSection && (
              <div className="space-y-3">
                <FormLabel>{t.modals.treatmentType} <span className="text-red-500">*</span></FormLabel>
                {treatmentEntries.map((entry, index) => (
                  <div key={index} className="border border-border/60 rounded-lg p-3 space-y-3 bg-slate-50/50" data-testid={`payment-treatment-entry-${index}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="flex-1 min-w-[140px]">
                        <Select
                          value={entry.treatmentType}
                          onValueChange={(val) => {
                            const updated = [...treatmentEntries];
                            updated[index] = { ...updated[index], treatmentType: val, sessionCount: NON_SESSION_TYPES.has(val) ? 0 : updated[index].sessionCount, giftCount: 0, cost: 0 };
                            setTreatmentEntries(updated);
                            // Manual types (أطراف/مساند): fully hand the amount to
                            // the staff — the auto-pricing effect backs off entirely
                            // so it can never zero/overwrite the typed amount. The
                            // type tag is still computed at submit from the entries.
                            // Physio types resume auto-pricing (override = false).
                            setManualCostOverride(MANUAL_AMOUNT_TYPES.has(val));
                            //  مراجعةُ Codex على #811 — **نوعٌ بمبلغٍ يدويّ يبدأ بخانةٍ فارغة**: مبلغُ العلاج الطبيعيّ المحسوب (أو مبلغُ قسمٍ آخر)
                            //  كان يبقى حين يُختار «أطراف صناعية» أو «مساند طبية» فيُحفظ على قسمٍ ليس قسمَه. والأنواعُ المسعّرة تُحسب من جديد.
                            if (MANUAL_AMOUNT_TYPES.has(val)) form.setValue("amount", "" as any);
                          }}
                        >
                          <SelectTrigger data-testid={`select-payment-treatment-type-${index}`}>
                            <SelectValue placeholder={t.modals.selectTreatmentType} />
                          </SelectTrigger>
                          <SelectContent>
                            {treatmentOptions.map((option) => (
                              <SelectItem key={option.value} value={option.value}>
                                {(option as any).label ?? (t.modals as any)[(option as any).labelKey]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      {entry.treatmentType && !NON_SESSION_TYPES.has(entry.treatmentType) && (
                        <div className="w-[80px]">
                          <Input
                            type="number"
                            className="text-left font-mono" 
                            placeholder={t.modals.sessionCount}
                            data-testid={`input-payment-session-count-${index}`}
                            value={entry.sessionCount === 0 ? "0" : entry.sessionCount || ""}
                            min={canEnterZeroSessions ? 0 : 1}
                            onChange={(e) => {
                              const minVal = canEnterZeroSessions ? 0 : 1;
                              const val = Math.max(minVal, Number(e.target.value) || 0);
                              const updated = [...treatmentEntries];
                              updated[index] = { ...updated[index], sessionCount: val };
                              setTreatmentEntries(updated);
                            }}
                          />
                        </div>
                      )}

                      {canEnterZeroSessions && !NON_SESSION_TYPES.has(entry.treatmentType) && !MANUAL_AMOUNT_TYPES.has(entry.treatmentType) && (
                        <PhysioGiftInput row={entry} testId={`input-payment-gift-count-${index}`}
                          onChange={(gift) => {
                            const updated = [...treatmentEntries];
                            updated[index] = { ...updated[index], giftCount: gift };
                            setTreatmentEntries(updated);
                            //  **الهديةُ تعيد التسعير** — مبلغٌ كتبه المسؤولُ قبلها لا يبقى سعراً للجلسات المهداة (المراجعةُ المستقلّة).
                            setManualCostOverride(false);
                          }} />
                      )}

                      {!MANUAL_AMOUNT_TYPES.has(entry.treatmentType) && (
                        <div className="text-sm font-mono text-muted-foreground">
                          {entry.cost.toLocaleString("en-US")}
                        </div>
                      )}

                      {treatmentEntries.length > 1 && isAdmin && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => {
                            setTreatmentEntries(treatmentEntries.filter((_, i) => i !== index));
                            setManualCostOverride(false);
                          }}
                          data-testid={`button-remove-payment-treatment-${index}`}
                        >
                          <X className="w-4 h-4 text-destructive" />
                        </Button>
                      )}
                    </div>
                    <PhysioGiftSummary row={entry} price={TREATMENT_PRICES[entry.treatmentType]} testId={`payment-gift-summary-${index}`} />
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setTreatmentEntries([...treatmentEntries, { treatmentType: "", sessionCount: 0, cost: 0 }])}
                    className="gap-2"
                    data-testid="button-add-payment-treatment-entry"
                  >
                    <Plus className="w-4 h-4" />
                    {t.modals.addTreatmentType}
                  </Button>
                </div>
              </div>
            )}

            {/* أيّ جهازٍ تخصّ هذه الدفعة؟ يظهر فقط حين يملك المريض أكثر من
                احتمال — ومريضُ الإرث بلا أجهزة مسجَّلة لا يُسأل أصلاً. */}
            {deviceService && needsDeviceChoice && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                <DeviceEpisodeSelect
                  label="الجهاز الذي تخصّه الدفعة"
                  options={deviceOptions}
                  value={deviceTarget}
                  onChange={setDeviceTarget}
                  unallocatedLabel="رصيد جهاز قديم / غير مخصَّص"
                  testId="select-payment-device"
                />
                <p className="text-xs text-muted-foreground mt-1.5">
                  للمريض أكثر من جهاز من هذا النوع — حدّد أيّهما تخصّ الدفعة.
                </p>
              </div>
            )}

            {!(physioBuyRedirect && !canSettle) && (<>
            <FormField
              control={form.control}
              name="amount"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t.modals.paidAmount} <PatientVisibleBadge className="ms-2" /></FormLabel>
                  <FormControl>
                    <MoneyInput
                      className={`${!isAdmin && amountIsAutoPricedPhysio ? "bg-muted" : ""}`}
                      placeholder={t.modals.enterAmount}
                      data-testid="input-payment-amount"
                      readOnly={!isAdmin && amountIsAutoPricedPhysio}
                      value={field.value === 0 ? "" : field.value}
                      onValueChange={(n) => {
                        field.onChange(n);
                        if (isAdmin) {
                          setManualCostOverride(true);
                        }
                      }}
                    />
                  </FormControl>
                  {showPackageHint && (
                    <p className="rounded-md border border-sky-400 bg-sky-50 px-2 py-1.5 text-xs text-sky-900" data-testid="payment-package-hint">
                      {PHYSIO_PACKAGE_HINT}
                    </p>
                  )}
                  {settleMode && (
                    <p className={`text-xs ${settleError ? "text-destructive font-medium" : "text-muted-foreground"}`} data-testid="text-settle-hint">
                      {settleError ?? (restoreTarget
                        ? `يُطرح من المتبقي على العلاج الطبيعي — الحدّ الأعلى ${formatMoney(physioRemaining)}، وتعود ${sessionsCountText(restoreTarget.sessionCount)} (${restoreTarget.treatmentType}).`
                        : `يُطرح من المتبقي على العلاج الطبيعي — الحدّ الأعلى ${formatMoney(physioRemaining)}، ولا تُضاف جلسات.`)}
                    </p>
                  )}
                  {restoreTarget && !settleError && restoreAmountWarning(watchedAmount, restoreTarget, (n) => formatMoney(n)) && (
                    <p className="rounded-md border border-amber-400 bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="text-restore-amount-warning">
                      {restoreAmountWarning(watchedAmount, restoreTarget, (n) => formatMoney(n))}
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t.modals.notes}</FormLabel>
                  <FormControl>
                    <Input {...field} value={field.value || ""} placeholder={t.modals.notesPlaceholder} dir="auto" style={{ unicodeBidi: "plaintext" }} data-testid="input-payment-notes" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <QiCardPaymentField value={qiChoice} onChange={setQiChoice} testIdPrefix="payment-qi-card" disabled={!(watchedAmount > 0)} />

            <InstallmentFields patientId={patientId} caseType={installmentCase} amount={watchedAmount}
              draft={installment} onChange={setInstallment} />

            <Button type="submit" className="w-full h-11 text-base font-semibold" disabled={isPending || giftBlocked}>
              {isPending ? (
                <>
                  <Loader2 className="ml-2 h-4 w-4 animate-spin" />
                  {t.modals.saving}
                </>
              ) : (
                t.modals.savePayment
              )}
            </Button>
            </>)}
          </form>
        </Form>
      </DialogContent>
    </Dialog>
    {serviceOpen && (
      <NewServiceModal patientId={patientId} branchId={branchId} currentTotalCost={currentTotalCost}
        open onOpenChange={(o) => { if (!o) setServiceOpen(false); }} initialServiceType="additional_therapy" hideTrigger />
    )}
    </>
  );
}
