import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { RefreshCcw } from "lucide-react";
import { AddCaseTypeModal } from "./AddCaseTypeModal";
import { NewServiceModal } from "./NewServiceModal";
import { NewDeviceEpisodeModal } from "./NewDeviceEpisodeModal";
import { NoExamOperationDialog } from "./NoExamOperationDialog";
import { ReturnToPurchaseDialog } from "./ReturnToPurchaseDialog";
import { DeviceFollowupVisitDialog } from "./DeviceFollowupVisitDialog";
import { ReturnToPurchaseRoutingChoice } from "./ReturnToPurchaseRoutingChoice";
import { TrialReturnDialog, TrialReturnRoutingChoice, useTrialAwaiting, type TrialOrder } from "./trial/TrialSocketPieces";
import { MoldReturnDialog, MoldReturnRoutingChoice, useMoldReturnOrders, type MoldOrder } from "./mold/MoldReturnPieces";
import { SocketRemakeDialog, SocketRemakeRoutingChoice, useSocketRemakeOrders } from "./mold/SocketRemakePieces";
import {
  launcherOptions, resumableNoExamSales, inManufacturingFullDeviceEpisodes, GROUP_LABELS,
  type LauncherGroup, type LauncherOption, type PatientEpisodeSummary,
  type ServiceFlow,
} from "./patient_service_launcher_logic";
import {
  saveDeviceFlowResume, takeDeviceFlowResume, clearDeviceFlowResume, sessionResumeStore,
} from "./device_flow_resume";
import {
  RECEPTION_ROUTING_QUESTION, receptionRoutingGroups, takeReceptionRoutingPending, returnToPurchaseVisible,
  receptionCrossExamChoices, crossExamActingBranch, crossExamAdminMustChoose,
} from "./reception_routing";
import { useBranchSession } from "./BranchGate";
import { usePatientBranchAccess } from "./PatientBranchAccessDialog";
import { canCompleteComponentSale } from "@shared/component_sale";

// موزِّع خدمات المريض — **بابان لا أكثر**.
//
// ══ البابان ═════════════════════════════════════════════════════════════
// **«ما سبب حضور المريض اليوم؟»** — كلُّ عمليات الأطراف والمساند: معاينة،
//   بيعُ جزء، صيانة. يُفتَح تلقائياً مرّةً بعد التسجيل، ومن زرّ رأس صفحة
//   المريض، ومن رابطٍ داخل «إضافة خدمة جديدة».
// **«إضافة خدمة جديدة»** — ما يُضاف إلى الملفّ نفسِه: فتحُ خيط اختصاصٍ لم
//   يُفتَح بعد، وجلساتٌ إضافية، واستشارة، وخدمةٌ أخرى.
//
// وكانت القائمةُ الثانية تحمل ستّةَ أبوابٍ موازيةٍ للأولى (جهازٌ جديد،
// صيانة، بيعٌ بلا معاينة — لكلّ قسم)، ونافذةُ الزيارة تحمل بابَ صيانةٍ
// سابعاً. فصار للعملية الواحدة أربعةُ مداخل بسلوكٍ مختلف، ويختار الموظّفُ
// بالعادة لا بالمعنى. **فبقي بابٌ واحد لعمليات الأجهزة.**
//
// **ولم يُحذف في الخلفية حرف**: النقاط القائمة كما هي بحدودها وتحقّقاتها —
// الشاشةُ توقّفت عن تكرارها فحسب.
//
// ══ ولا منطق عمل هنا ════════════════════════════════════════════════════
// هذا الملفّ **لا ينادي نقطة نهاية واحدة**: لا `fetch` ولا `apiRequest`
// ولا `useMutation`. يختار المستخدم فتُفتح النافذة المسؤولة، وهي التي
// تنادي كما كانت تنادي دائماً. وقرار التوزيع نفسه في
// `patient_service_launcher_logic.ts` — خالصاً ومُختبَراً.

interface PatientServiceLauncherProps {
  patient: {
    id: number;
    branchId: number;
    totalCost?: number | null;
    isAmputee?: boolean | null;
    isPhysiotherapy?: boolean | null;
    isMedicalSupport?: boolean | null;
    //  تُمرَّر إلى «إضافة نوع حالة» فتسأل عمّا ينقص وحده — والمكتوبُ على
    //  الملفّ لا يُسأل عنه ثانيةً.
    age?: string | null;
    height?: string | null;
    weight?: string | null;
  };
  /**
   * فتحُ مُوجِّه «سبب الحضور» **من خارج المكوّن** — زرُّ رأس صفحة المريض.
   *
   * ونفسُ نمط `VisitModal` و`NewServiceModal` حرفاً: بلا هذه الخاصّية يبقى
   * الفتحُ الداخليّ (بعد التسجيل، ومن الرابط داخل «إضافة خدمة جديدة»)
   * عاملاً كما هو. **ولا نسخةَ ثانية من الحوار تُبنى في الصفحة** — الحوارُ
   * هذا بعينه، وحالتُه واحدة.
   */
  routingOpen?: boolean;
  onRoutingOpenChange?: (open: boolean) => void;
  /**
   * **بيعُ الجزء وحده** (§4.go — قرارُ المالك ٢٠٢٦-١١-١٧): مَن يبيع (`canCompleteComponentSale` — «إضافة مدفوعات») بلا «إضافة مرضى»،
   * كالمحاسب، يرى زرّاً واحداً «شراء جزء من طرف صناعي» — لا «إضافة خدمة جديدة» ولا «سبب الحضور»، فتلك تفتح أقساماً ومعاينات.
   */
  saleOnly?: boolean;
}

//  ترتيبُ الأقسام الثلاثة على الشاشة — **ولا رابعَ بعدها**.
const GROUP_ORDER: LauncherGroup[] = ["prosthetic", "medical_support", "physiotherapy"];

export function PatientServiceLauncher({
  patient, routingOpen: routingOpenProp, onRoutingOpenChange, saleOnly = false,
}: PatientServiceLauncherProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  /** مُوجِّهُ «ما سبب حضور المريض اليوم؟» — بحالةٍ داخلية ما لم تُدَر من الخارج. */
  const [routingOpenSelf, setRoutingOpenSelf] = useState(false);
  const routingControlled = routingOpenProp !== undefined;
  const routingOpen = routingControlled ? routingOpenProp : routingOpenSelf;
  const setRoutingOpen = (v: boolean) => {
    if (!routingControlled) setRoutingOpenSelf(v);
    onRoutingOpenChange?.(v);
  };
  /** المسار المفتوح الآن — واحدٌ لا أكثر. */
  const [rawFlow, setFlow] = useState<ServiceFlow | null>(null);
  /**
   * **وضعُ «البيع وحده» يحكم المسارَ لا الزرَّ وحده** (§4.go — مراجعةُ Codex على #740): استئنافٌ محفوظٌ في هذا المتصفّح
   * (مستخدمٌ آخر على الجهاز نفسِه) كان يفتح «جهاز جديد» للمحاسب. فلا يُركَّب في هذا الوضع إلّا بيعُ الجزء.
   */
  const flow = saleOnly && rawFlow && !(rawFlow.kind === "no_exam_operation" && rawFlow.initialKind === "device_sale")
    ? null : rawFlow;
  const [, setLocation] = useLocation();
  /** الجزءُ المستأنَف بعد العودة من «تعديل مريض» — يُملأ من التخزين لا غير. */
  const [resumeItem, setResumeItem] = useState<string>("");

  // ══ **العودةُ من «تعديل مريض» تُستأنف حيث تُرك المسار** ═════════════════
  //  حفظُ التعديل يغيّر المسار، فتُفكَّك الصفحةُ والموزِّعُ والنافذةُ معاً.
  //  فاللقطةُ في `sessionStorage` لا في `useState` — وتُقرأ مرّةً واحدة عند
  //  التركيب ثمّ تُمسَح، فلا تلاحق الموظّفَ نافذةٌ في كلّ تحميل.
  //
  //  **والقسمُ وما طُلب وحدهما** يُستأنفان: مسارُ النافذة `"exam"` ثابتٌ
  //  فلا شيءَ فيه يُحفَظ ولا يُستعاد.
  useEffect(() => {
    //  ولا يُستهلَك الاستئنافُ في وضع «البيع وحده» — يبقى لصاحبه.
    if (saleOnly) return;
    const resume = takeDeviceFlowResume(sessionResumeStore(), patient.id);
    if (!resume) return;
    setResumeItem(resume.requestedItem);
    setFlow({ kind: "device_episode", serviceType: resume.serviceType });
  }, [patient.id, saleOnly]);

  //  ══ **جلسةُ الفرع — لتصفية خيار «صيانة» وحده** (المرحلة الثالثة) ═════
  //  `canCompleteMaintenance` تُفحَص هنا لإخفاء الزرّ عمّن سيردّه الخادمُ —
  //  والخادمُ يبقى الحارسَ الأخير على أيّ حال، فغيابُ الجلسة هنا يُخفي
  //  الخيارَ احتياطاً لا افتراضَ صلاحية.
  const branchSession = useBranchSession();

  //  أقسامُ الأجهزة التي يملكها المريض — **كلُّها**، بلا تفضيلٍ صامت
  //  للأطراف. وفارغةٌ لمريض العلاج الطبيعي وحده، فلا مُوجِّه له إطلاقاً.
  const routingSections = saleOnly ? [] : receptionRoutingGroups(patient, branchSession);
  //  **وفتحُ القسم الآخر** (§4.gv — قرارُ المالك ٢٠٢٦-١١-٢٢): «معاينة علاج طبيعي» لمريض الجهاز، و«معاينة أطراف صناعية» و«معاينة مساند
  //  طبية» لمريض العلاج الطبيعيّ وحده — فمريضُ العلاج الطبيعيّ صار له «سبب حضور» بها. والمفتاحُ مفتاحُ قائمة الفروع العامّة، فلا طلبَ ثانٍ.
  const { data: branchList } = useQuery<{ id: number; name: string; temporarilyClosed?: boolean | null; offersPhysio?: boolean }[]>({
    queryKey: ["/api/branches"], enabled: !saleOnly,
  });
  //  **وفروعُ الملفّ** — فرعُ المسؤول المختار يُحسب إن وصل الملفَّ بإتاحة، كما يحسمه الخادم (`resolveActingBranchId`)؛ مفتاحُ رأس الملفّ.
  const { data: branchAccess } = usePatientBranchAccess(Number(patient.id), !saleOnly);
  const sharedBranchIds = (branchAccess?.access ?? []).map((a) => Number(a.branchId));
  const crossChoices = saleOnly ? [] : receptionCrossExamChoices(patient, {
    branches: branchList, actingBranchId: crossExamActingBranch(branchSession, patient, sharedBranchIds),
    mayRequest: Boolean(branchSession?.isAdmin) || branchSession?.permissions?.canAddPatients === true,
    adminMustChoose: crossExamAdminMustChoose(branchSession, patient, sharedBranchIds),
  });
  const hasRouting = routingSections.length > 0 || crossChoices.length > 0;

  // ══ **المُوجِّهُ يُفتَح مرّةً واحدة بعد التسجيل مباشرةً** ═════════════════
  //  العلمُ في `sessionStorage`، ونفسُ نمط الاستئناف أعلاه: القراءةُ تمسح
  //  دائماً، فتحديثُ الصفحة أو فتحُ مريضٍ آخر بعده لا يعيد فتحه.
  //  (لأقسام الأجهزة وحدها — فتحُ القسم الآخر خيارٌ لا يُفرض بعد التسجيل.)
  const hasDeviceRouting = routingSections.length > 0;
  useEffect(() => {
    if (!hasDeviceRouting) return;
    const pending = takeReceptionRoutingPending(sessionResumeStore(), patient.id);
    if (pending) setRoutingOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient.id, hasDeviceRouting]);

  // حلقات المريض — تُقرأ لاستئناف بيعٍ بلا معاينة بقي ناقصاً. والخادم يبقى
  // صاحب القرار: يردّ 409 على السباق مهما قالت الواجهة.
  const { data: episodeData } = useQuery<{ episodes: PatientEpisodeSummary[] }>({
    queryKey: [`/api/patients/${patient.id}/device-episodes`],
    enabled: Boolean(patient.isAmputee || patient.isMedicalSupport),
  });

  //  **أهليّةُ «عاد للشراء» لكلّ قسم** — المفتاحُ نفسُه الذي تقرؤه نافذتُها، فلا طلبَ ثانٍ حين تُفتح.
  const eligibleQ = useQuery<{ rows: { serviceType: string }[] }>({
    queryKey: [`/api/followups/patient/${patient.id}/return-to-purchase-eligible`],
    enabled: routingOpen,
  });
  const returnQ = { rows: eligibleQ.data?.rows ?? null, isLoading: eligibleQ.isLoading, isError: eligibleQ.isError };

  //  **قالبٌ اختباريٌّ ينتظر النهائي** (§4.bz) — أوّلُ خيارٍ في قسمه؛ والمفتاحُ مفتاحُ بطاقة التصنيع، فلا طلبَ ثانٍ.
  const trialOrders = useTrialAwaiting(patient.id, routingOpen);
  const [trialReturnFor, setTrialReturnFor] = useState<TrialOrder | null>(null);
  //  **«عاد لأخذ القالب»** (§4.cl) — أمرٌ قائمٌ لم يبلغ القالب؛ من قائمة الأوامر نفسِها.
  const moldOrders = useMoldReturnOrders(patient.id, routingOpen);
  const [moldReturnFor, setMoldReturnFor] = useState<MoldOrder | null>(null);
  //  «إعادة قالب» (§4.jq) — من قائمة الأوامر نفسِها، بلا طلبٍ ثانٍ.
  const remakeOrders = useSocketRemakeOrders(patient.id, routingOpen);
  const [remakeOpen, setRemakeOpen] = useState(false);

  //  **وبيعُ الجزء لصاحب مفتاحه وحده** — القاعدةُ نفسُها التي تُظهره في «سبب الحضور» (`receptionRoutingChoices`).
  const options = launcherOptions({ ...patient, maySellComponent: canCompleteComponentSale(branchSession) });
  const partSaleOption = options.find((o) => o.id === "part_sale") ?? null;
  //  **تنبيهٌ لا وضع** (§4.gm): «استشارة» و«خدمة أخرى» لمريضٍ بلا علاجٍ طبيعيّ تفتحان قسمَه — فتقوله النافذةُ بالأحمر قبل الحفظ.
  //  ووضعُ الجلسات في النافذة يبقى من نوع الخدمة وحده (حارسُ «لا علمَ يقرّر وضعاً» في `test:service-launcher`).
  const newServiceOpensPhysio = !patient.isPhysiotherapy;

  /** فتحُ مسارٍ — من القائمة الكاملة أو من مُوجِّه «سبب الحضور»، سيّان. */
  function chooseFlow(newFlow: ServiceFlow) {
    // تُغلَق نوافذُ الاختيار أوّلاً ثم تُفتح نافذة المسار: نافذتان فوق
    // بعضهما تتنازعان حبس التركيز فتبقى الثانية غير قابلة للكتابة.
    setPickerOpen(false);
    setRoutingOpen(false);
    //  اختيارٌ جديد بيدِ الموظّف ⟶ لا استئنافَ قديمٌ يملأ القائمة.
    setResumeItem("");
    setFlow(newFlow);
  }

  function choose(option: LauncherOption) {
    chooseFlow(option.flow);
  }

  function closeFlow(open: boolean) {
    if (open) return;
    setFlow(null);
    setResumeItem("");
    //  إغلاقٌ بيدِ الموظّف قرارٌ صريح — فلا تُفتح النافذةُ عليه ثانيةً
    //  بلقطةٍ بقيت من محاولةٍ سابقة.
    //  ووضعُ «البيع وحده» لم يقرأ اللقطةَ ولا يكتبها — فلا يمحو ما ليس له
    //  (مراجعةُ Codex على #741).
    if (!saleOnly) clearDeviceFlowResume(sessionResumeStore());
  }

  /**
   * **«تغيير سبب الحضور»** — من نافذة «جهاز جديد».
   *
   * تُغلق النافذةَ **بنفس منطق الإغلاق العاديّ** (بلا فتح ولا إلغاء أيّ
   * حلقة — لا نداءَ شبكةٍ هنا إطلاقاً) ثمّ تعيد فتح المُوجِّه نفسَه.
   */
  function changeReceptionRoutingReason() {
    closeFlow(false);
    setRoutingOpen(true);
  }

  /**
   * **نقصُ الملفّ ⟶ شاشةُ التعديل القائمة، والاختيارُ محفوظ.**
   *
   * ولا شاشةَ تعديلٍ ثانية تُخترَع: المسارُ `/patients/:id/edit` نفسُه الذي
   * يفتحه زرُّ «تعديل» في رأس الصفحة — بفرعه إن جاء الموظّفُ من فرع، فحفظُ
   * التعديل يعيده إلى `/patients/:id` حيث يُستأنَف الطلب.
   */
  function editPatientAndResume(
    serviceType: "prosthetic" | "medical_support", requestedItem: string,
  ) {
    saveDeviceFlowResume(sessionResumeStore(), {
      patientId: patient.id, serviceType, requestedItem,
    });
    setFlow(null);
    const branch = typeof window === "undefined"
      ? null : new URLSearchParams(window.location.search).get("branch");
    setLocation(`/patients/${patient.id}/edit${branch ? `?branch=${branch}` : ""}`);
  }

  //  ══ **بيعٌ بلا معاينة بقي ناقصاً — يُستأنَف هو بعينه** ═════════════════
  //  حلقةٌ `awaiting_exam` بمسار `no_exam` تعني عمليةً فُتحت ولم تُكمَل:
  //  بلا سعرٍ ولا خبيرٍ ولا أمر تصنيع. فتُفتَح النافذةُ **عليها** فتُكمِلها،
  //  ولا تُنشأ ثانيةٌ فوقها. والمطلوبُ يُقرأ من صفّها لا يُخمَّن.
  //
  //  **وقد تزيد عن واحدة** (ترحيل ٠٧٣: عملياتٌ متوازية مستقلّة صارت ممكنة
  //  على الخيط الواحد) — فتُمرَّر القائمةُ كاملةً ولا يُختار منها هنا واحدٌ
  //  عن الموظّف. `NoExamOperationDialog` تحسم الواحدةَ ضمناً وتُلزم اختياراً
  //  صريحاً حين تتعدّد.
  const saleResumeCandidates = flow?.kind === "no_exam_operation"
    && flow.initialKind === "device_sale"
    ? resumableNoExamSales(episodeData?.episodes, flow.serviceType)
    : [];

  //  ══ **أطرافٌ كاملة قيد التصنيع — مُرشَّحون لسؤال الإلحاق الصريح** ═══════
  //  تُحسَب لكلّ مسار «بلا معاينة» للأطراف (لا للمساند — لا أجزاءَ لها)،
  //  بصرف النظر عن نوع العملية المحسوم سلفاً: الموظّفُ قد يختار «بيع جزء»
  //  بنفسه من محدِّد النافذة الداخليّ حتى حين لم يُفتَح الحوارُ على ذلك
  //  الاختيار تحديداً. **والقرارُ يبقى للموظّف** — هذه القائمةُ تُعرَض
  //  فيُسأل، ولا يُختار عنه واحدٌ ضمناً حين تزيد عن مُرشَّح (ترحيل ٠٧٣:
  //  عملياتٌ متوازية مستقلّة صارت ممكنة، فقد يملك المريض أكثر من طرفٍ
  //  كاملٍ قيد التصنيع معاً) — `NoExamOperationDialog` تُلزم اختياراً
  //  صريحاً حينها.
  const attachCandidates = flow?.kind === "no_exam_operation" && flow.serviceType === "prosthetic"
    ? inManufacturingFullDeviceEpisodes(episodeData?.episodes, flow.serviceType)
    : [];

  return (
    <>
      {/*  ══ **«ما سبب حضور المريض اليوم؟»** ═══════════════════════════════
          بابُ عمليات الأجهزة الوحيد. يُفتَح تلقائياً مرّةً بعد تسجيل مريض
          أطرافٍ أو مسانِد جديد، ومن زرّ رأس الصفحة، ومن الرابط داخل «إضافة
          خدمة جديدة» — **وكلُّها تفتح هذا الحوار بعينه**، لا نسخةً ثانية. */}
      {hasRouting && (
        <Dialog open={routingOpen} onOpenChange={setRoutingOpen}>
          {/*  **لا يُغلَق بالنقر خارجه ولا بمفتاح الخروج** (واقعةُ سامان): إغلاقٌ بالسهو كان يترك القسمَ بلا طلب.
              زرُّ الإغلاق باقٍ لإغلاقٍ مقصود — والشريطُ الأحمر في الصفحة يذكّر به حتى يُختار السبب. */}
          <DialogContent className="sm:max-w-[480px]" dir="rtl"
            onInteractOutside={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => e.preventDefault()}>
            <DialogHeader>
              <DialogTitle className="text-xl text-primary">
                {RECEPTION_ROUTING_QUESTION}
              </DialogTitle>
            </DialogHeader>
            {/*  **وصاحبُ القسمين يرى قسميه معاً مجموعَين** — ولا يُخمَّن له
                قسمٌ ولا يُعرَض أحدُهما وحده. وصاحبُ قسمٍ واحد يرى خياراته
                الثلاثة مباشرةً بلا عنوانٍ زائد لا يفصل شيئاً. */}
            <div className="grid gap-4 mt-2">
              {routingSections.map((section) => (
                <div key={section.serviceType} className="grid gap-2">
                  {routingSections.length > 1 && (
                    <h4 className="text-xs font-semibold text-muted-foreground"
                      data-testid={`reception-routing-group-${section.serviceType}`}>
                      {section.label}
                    </h4>
                  )}
                  {/*  **عاد للشراء** — أوّلاً دائماً في قسمه (تصحيحٌ لاحق،
                      ٢٠٢٦-٠٩-٠٨: زرٌّ بسيطٌ لا يستطلع أهليّةً ليقرّر وجودَه
                      بعد اليوم — الأهليّةُ الفعلية داخل الحوار الذي يفتحه).
                      ملفٌّ مستقلٌّ (راجع تعليق الملفّ) فيبقى هذا المكوّنُ
                      وموزِّعُ المنطق خالصَين بلا شبكة. */}
                  {trialOrders.filter((o) => o.serviceType === section.serviceType).map((o) => (
                    <TrialReturnRoutingChoice key={o.id} order={o}
                      onChoose={() => { setRoutingOpen(false); setTrialReturnFor(o); }} />
                  ))}
                  {moldOrders.filter((o) => o.serviceType === section.serviceType).map((o) => (
                    <MoldReturnRoutingChoice key={`mold-${o.id}`} order={o}
                      onChoose={() => { setRoutingOpen(false); setMoldReturnFor(o); }} />
                  ))}
                  {section.serviceType === "prosthetic" && remakeOrders.length > 0 && (
                    <SocketRemakeRoutingChoice onChoose={() => { setRoutingOpen(false); setRemakeOpen(true); }} />
                  )}
                  {returnToPurchaseVisible(returnQ, section.serviceType) && (
                    <ReturnToPurchaseRoutingChoice
                      serviceType={section.serviceType}
                      onChoose={() => chooseFlow({ kind: "return_to_purchase", serviceType: section.serviceType })}
                    />
                  )}
                  {section.choices.map((choice) => (
                    <button
                      key={choice.id}
                      type="button"
                      onClick={() => chooseFlow(choice.flow)}
                      data-testid={`reception-routing-${section.serviceType}-${choice.id}`}
                      className="w-full text-right rounded-lg border px-3 py-2.5 transition-colors
                        hover:bg-slate-50 hover:border-primary/40"
                    >
                      <div className="text-sm font-medium">{choice.label}</div>
                      {choice.hint && (
                        <div className="text-[11px] text-muted-foreground mt-0.5" data-testid={`reception-routing-hint-${section.serviceType}-${choice.id}`}>
                          {choice.hint}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              ))}
              {/*  ══ **قسمٌ جديد** (§4.gv) — ورقةُ «طلب معاينة جديدة» نفسُها بوضع الفتح، و«يُرسَل إلى» حين يذهب إلى فرعٍ آخر. ══ */}
              {crossChoices.length > 0 && (
                <div className="grid gap-2" data-testid="reception-routing-cross">
                  {routingSections.length > 0 && (
                    <h4 className="text-xs font-semibold text-muted-foreground">قسمٌ جديد لهذا المريض</h4>
                  )}
                  {crossChoices.map((c) => (
                    <button key={c.dept} type="button"
                      onClick={() => { setRoutingOpen(false); setLocation(c.href); }}
                      data-testid={`reception-routing-cross-${c.dept}`}
                      className="w-full text-right rounded-lg border border-sky-300 bg-sky-50/60 px-3 py-2.5 transition-colors
                        hover:bg-sky-100 hover:border-sky-400">
                      <div className="text-sm font-medium text-sky-900">{c.label}</div>
                      {c.hint && (
                        <div className="text-[11px] text-sky-800 mt-0.5" data-testid={`reception-routing-cross-hint-${c.dept}`}>{c.hint}</div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      <TrialReturnDialog order={trialReturnFor} patientId={patient.id} onClose={() => setTrialReturnFor(null)} />
      <MoldReturnDialog order={moldReturnFor} patientId={patient.id} onClose={() => setMoldReturnFor(null)} />
      <SocketRemakeDialog open={remakeOpen} orders={remakeOrders} patientId={patient.id} onClose={() => setRemakeOpen(false)} />

      {/*  **بيعُ الجزء وحده** (§4.go) — الخيارُ نفسُه من القائمة بمساره بعينه، زرّاً واحداً لمن يبيع بلا «إضافة مرضى». */}
      {saleOnly ? (
        partSaleOption && (
          <Button variant="outline" className="gap-2 border-amber-300 text-amber-700 hover:bg-amber-50"
            onClick={() => choose(partSaleOption)} data-testid="button-part-sale-only">
            <RefreshCcw className="w-4 h-4" />
            {partSaleOption.label}
          </Button>
        )
      ) : (
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogTrigger asChild>
          <Button
            variant="outline"
            className="gap-2 border-amber-300 text-amber-700 hover:bg-amber-50"
            data-testid="button-new-service"
          >
            <RefreshCcw className="w-4 h-4" />
            إضافة خدمة جديدة
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-[560px]" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-xl text-primary">إضافة خدمة جديدة</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground -mt-2">
            اختر الخدمة، وتُفتح لك نافذتها المعتادة مباشرةً.
          </p>

          {/*  **وعملياتُ الأجهزة بابُها المُوجِّه** — رابطٌ يفتحه هو بعينه،
              لا قائمةً موازية تكرّر خياراته. */}
          {hasRouting && (
            <button
              type="button"
              onClick={() => { setPickerOpen(false); setRoutingOpen(true); }}
              data-testid="link-reception-routing"
              className="text-xs text-primary underline underline-offset-2 -mt-2 text-right w-fit"
            >
              {RECEPTION_ROUTING_QUESTION}
            </button>
          )}

          <div className="space-y-4 mt-2">
            {GROUP_ORDER.map((group) => {
              const groupOptions = options.filter((o) => o.group === group);
              if (groupOptions.length === 0) return null;
              return (
                <div key={group}>
                  <h4 className="text-xs font-semibold text-muted-foreground mb-2">
                    {GROUP_LABELS[group]}
                  </h4>
                  <div className="grid gap-2">
                    {groupOptions.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => choose(option)}
                        data-testid={`service-option-${option.id}`}
                        className="w-full text-right rounded-lg border px-3 py-2.5 transition-colors
                          hover:bg-slate-50 hover:border-primary/40"
                      >
                        <div className="text-sm font-medium">{option.label}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {option.description}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
      )}

      {/* المسارات القائمة — تُركَّب عند اختيارها وحدها، فلا نوافذ خاملة
          تستطلع الخادم ولا حالة قديمة تعلق من اختيارٍ سابق. */}
      {flow?.kind === "case_type" && (
        <AddCaseTypeModal
          patient={patient}
          open
          onOpenChange={closeFlow}
          initialCaseType={flow.caseType}
          hideTrigger
        />
      )}

      {flow?.kind === "new_service" && (
        <NewServiceModal
          patientId={patient.id}
          branchId={patient.branchId}
          currentTotalCost={patient.totalCost || 0}
          open
          onOpenChange={closeFlow}
          initialServiceType={flow.serviceType}
          hideTrigger
          opensPhysioCase={newServiceOpensPhysio}
          onUseDeviceRouting={hasRouting ? changeReceptionRoutingReason : undefined}
        />
      )}

      {flow?.kind === "device_episode" && (
        <NewDeviceEpisodeModal
          patientId={patient.id}
          serviceType={flow.serviceType}
          open
          onOpenChange={closeFlow}
          initialRequestedItem={resumeItem}
          onChangeReason={changeReceptionRoutingReason}
          onEditPatient={(requestedItem) =>
            editPatientAndResume(flow.serviceType, requestedItem)}
        />
      )}

      {/*  **بلا معاينة** (ترحيل ٠٦٧) — العملُ يُنجَز والمبلغُ ينتظر. */}
      {flow?.kind === "no_exam_operation" && (
        <NoExamOperationDialog
          patientId={patient.id}
          branchId={patient.branchId}
          serviceType={flow.serviceType}
          initialKind={flow.initialKind}
          resumeCandidates={saleResumeCandidates}
          attachCandidates={attachCandidates}
          open
          onOpenChange={closeFlow}
        />
      )}

      {/*  **متابعة أو تعديل على جهاز قائم** — زيارةٌ بتاريخها وطلبُ مراجعة (فصلُ الزرّين، ٢٠٢٦-٠٩-٣٠). */}
      {flow?.kind === "device_followup" && (
        <DeviceFollowupVisitDialog
          patientId={patient.id}
          branchId={patient.branchId}
          serviceType={flow.serviceType}
          open
          onOpenChange={closeFlow}
        />
      )}

      {/*  **تدريب على الجهاز** — النافذةُ نفسُها بلا مراجعة طبيب (§4.aw). */}
      {flow?.kind === "device_training" && (
        <DeviceFollowupVisitDialog
          patientId={patient.id}
          branchId={patient.branchId}
          serviceType={flow.serviceType}
          mode="training"
          open
          onOpenChange={closeFlow}
        />
      )}

      {/*  **عاد للشراء** (ترحيل ٠٧٢) — الحلقةُ نفسُها تعود لمعاينةٍ ثانية. */}
      {flow?.kind === "return_to_purchase" && (
        <ReturnToPurchaseDialog
          patientId={patient.id}
          serviceType={flow.serviceType}
          open
          onOpenChange={closeFlow}
        />
      )}
    </>
  );
}
