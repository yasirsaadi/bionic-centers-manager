import { toEnglishDigits } from "@shared/digits";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAmputationSite, parseInjuries } from "@shared/case_fields";
import { requestedItemLabel, requestedItemsOf } from "@shared/prosthetic_parts";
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Stethoscope, Lock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { EXAM_FIELDS, SPECIALTY_LABELS, type ExamFieldKey, type MedicalSpecialty } from "@shared/medical";
import { useDoctorGrant } from "./useDoctorGrant";
import { api } from "@shared/routes";
import { PrescriptionFields, type PrescriptionValue } from "./PrescriptionFields";
import {
  resolveExamEpisodeChoice,
  isDeviceSpecialty,
  type AwaitingEpisodeOption,
} from "./exam_episode_choice";
import { ExamSheetForm, sheetValuesFrom, type ExamSheetValues } from "./ExamSheetForm";
import { PhysioExamSheetForm } from "./PhysioExamSheetForm";
import {
  EXAM_SHEET_TEXT_KEY, examSheetTextOf, isPhysioSheetExamType, isSheetExamType, physioSheetNotesOf, prepareSheetEdit,
} from "@shared/exam_sheet";
import {
  assessmentGaps, assessmentGapsText,
  emptyInitialAssessment, parseInitialAssessment, readStoredAssessment, type Lang, type PhysioInitialAssessment,
} from "@shared/physio_initial_assessment";
import {
  agentGateFor, anyAssessmentGapsText, emergencyGateReason, emergencyHits, examUnknownSet, examV2AgeConflict, examV2Missing, examV2MissingLabel, examV2MissingToSign, isExamV2, parseExamV2, pickV1, redFlagsOf, upgradeV1ToV3, V1_CARRIED_CORE_KEYS, withCurrentSheetRev,
  type AgentGate, type PhysioExamV2, type RedFlagReviewSummary,
} from "@shared/physio_exam_v2";
import { ExamV2Form } from "@/components/physio/ExamV2Form";
import { BionicAiGate } from "@/components/physio/BionicAiGate";
import { aiAllowed, requestAiAccess, withdrawAiAccess } from "@/lib/ai_access";
import { arDigits } from "@shared/physio_exercises";
import { RedFlagReviewBox } from "@/components/physio/RedFlagReviewBox";
import { baghdadTodayYmd } from "@shared/visit_date";
import { formatTimeIraq } from "@/lib/utils";
import { DraftAiCard, askedFieldsOf } from "@/components/physio/DraftAiCard";
import { examRoot, focusExamField, keepMarksAfterEdit, revealFirstMissing, unionMarks, valueAtKey } from "@/lib/exam_missing";
import { AiAttachments } from "@/components/physio/AiAttachments";
import { compressImageForUpload } from "@/lib/compress_image";
import { isActiveJobStatus } from "@shared/physio_agent";
import {
  OPEN_DRAFTS_KEY, draftFetch, draftJobStatusLabel, draftKey, signOutcomeLine, signedAgentToast, type DraftState, type DraftView,
} from "@/lib/exam_draft";
import { opusPost } from "@/lib/opus_agent";

/**
 * **ما يُملأ من الملفّ في نواة الاستمارة الثانية** (§4.gz — نقدُ التصميم §ج.١٦: «العمرُ والجهةُ في الملفّ يُملآن ويُؤكَّدان»):
 * العمرُ والوزنُ والطولُ وتاريخُ الإصابة (أو «منذ الولادة / غير معروف») والجهةُ من الإصابات. ما لا يُقرأ يُترك للفاحص.
 */
function v2Prefill(sheet: Record<string, unknown> | null, injuriesJson: string | null): { core: Record<string, any>; keys: string[] } {
  const core: Record<string, any> = {};
  const n = (v: unknown, min: number, max: number) => {
    const x = Number(String(v ?? "").replace(/[\u0660-\u066C\u06F0-\u06F9]/g, (c) => toEnglishDigits(c)).trim());
    return Number.isFinite(x) && x >= min && x <= max && String(v ?? "").trim() !== "" ? x : null;
  };
  const age = n(sheet?.age, 0, 120);
  if (age !== null) core.ageYears = Math.floor(age);
  const w = n(sheet?.weight, 1, 300);
  if (w !== null) core.weightKg = Math.round(w * 10) / 10;
  const h = n(sheet?.height, 30, 230);
  if (h !== null) core.heightCm = Math.round(h);
  const date = typeof sheet?.injuryDate === "string" ? sheet.injuryDate.slice(0, 10) : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) { core.onsetKind = "date"; core.onsetDate = date; }
  else if (sheet?.injuryDateStatus === "congenital" || sheet?.injuryDateStatus === "unknown") core.onsetKind = sheet.injuryDateStatus;
  const sides = new Set(parseInjuries(injuriesJson).map((r) => r.side).filter(Boolean));
  const side = sides.has("كلاهما") || (sides.has("يمين") && sides.has("يسار")) ? "both" : sides.has("يمين") ? "right" : sides.has("يسار") ? "left" : null;
  if (side) core.side = side;
  return { core, keys: Object.keys(core) };
}

/** ما سجّله الاستقبالُ سريرياً عند التسجيل — يصل من باب المعاينة نفسِها. */
interface RegistrationClinical {
  amputationSite: string | null;
  supportType: string | null;
  injurySide: string | null;
  diseaseType: string | null;
  injuries: string | null;
  injuryType: string | null;
  injuryArea: string | null;
}

export interface ExamToEdit {
  id: number;
  caseType: string;
  prescription?: Record<string, any> | null;
  /** الجهازُ الذي فُحص — به تُطابَق المتابعةُ حين يحمل المريضُ أكثر من جهاز. */
  deviceEpisodeId?: number | null;
  /** «المطلوب» لذلك الجهاز — تفتح عليه الاستمارةُ عند التنقيح (§4.cq، ٢ب). */
  deviceRequestedItem?: string | null;
  /** أجزاءُ الطلب الإضافيّة لذلك الجهاز (§4.ct). */
  deviceExtraComponents?: string[] | null;
  chiefComplaint: string | null;
  clinicalFindings: string | null;
  diagnosis: string | null;
  plan: string | null;
  notes: string | null;
  version?: number;
  /** التقييمُ الأوّليّ المختوم (§4.da) — تفتح عليه الاستمارةُ عند التنقيح. */
  assessment?: Record<string, any> | null;
}

const EMPTY_FORM: Record<ExamFieldKey, string> = {
  chiefComplaint: "",
  clinicalFindings: "",
  diagnosis: "",
  plan: "",
  notes: "",
};

/**
 * Signing a new exam, standalone.
 *
 * Deliberately decoupled from the patient page: a doctor working through a
 * worklist should be able to open a patient, document, and move on without
 * navigating into a full patient file first. It needs nothing but a patientId,
 * so the registry row, the worklist row and the patient page all open the same
 * dialog.
 *
 * ══ **طبّيةٌ محضة — بلا أيّ مسؤولية تجارية** ═════════════════════════════════
 * الطبيبُ يشخّص ويصف ويوقّع، ولا يرى سعراً ولا يختار خبيراً ولا يسجّل قرارَ
 * شراء من هذه النافذة. تلك كلُّها من عمل الاستعلامات — بطاقةُ المريض
 * (`PostExamDecisionCard.tsx`) ونقطةُ `/api/followups/:id/commercial` تبقيان
 * البابَ الوحيد لأيّ تفصيلٍ تجاريّ. هذه النافذةُ لا تعرف عن ذلك النظام
 * شيئاً، ولا ترسل له حرفاً واحداً.
 *
 * **وذلك البابُ لم يُغلَق على الطبيب — بقاءٌ انتقاليٌّ لا تصميمٌ نهائيّ.**
 * هذه المرحلةُ (٢٠٢٦-٠٨-٢٨) لم تمسّ سير عمل ما بعد المعاينة أصلاً، فطبيبٌ
 * نادى `/commercial` مباشرةً — لا من هنا — وكان طبيبَ هذه المعاينة بعينها
 * ما زال تقنياً يُمنَح ملكيةَ الحقل (`asDoctor`). **والهدفُ النهائيّ: لا
 * دورَ تجارياً للطبيب إطلاقاً** — الاستعلاماتُ وحدها تملك الخبيرَ والسعرَ
 * الأصليّ ومقدارَ الخصم وإتمامَ الشراء و«لم يشترِ»، ومرحلةُ تبسيط مبيعات
 * الاستعلامات القادمة ستُقيِّد أو تُزيل قدرةَ `asDoctor` من ذلك الباب
 * نفسِه. راجع القسم 4.h في CLAUDE.md.
 */
/** جهازٌ منتظرٌ المعاينةَ كما تُرجعه `GET /api/medical/patients/:id/exams`. */

export function describeAwaitingEpisode(e: AwaitingEpisodeOption): string {
  const base = `جهاز #${e.sequenceNumber} · ${requestedItemLabel(e.requestedItem, e.caseType, e.extraComponents)}`;
  return e.reviewKind === "return_to_purchase" ? `${base} · عاد للشراء` : base;
}

export function NewExamDialog({
  patientId,
  patientName,
  open,
  onOpenChange,
  preferSpecialty,
  exam,
  onDone,
  deviceEpisodeId,
  deviceLabel,
}: {
  patientId: number;
  patientName?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Pre-selected specialty. Normally the one this patient is waiting on — which
   * IS what reception registered — so the doctor opens the form already showing
   * their colleague's determination, and changes it only if they disagree.
   */
  preferSpecialty?: string | null;
  /** Passed to REVISE an existing exam instead of signing a new one. */
  exam?: ExamToEdit | null;
  onDone?: () => void;
  /**
   * **الجهازُ الذي تُعاينه هذه المعاينةُ بعينه** (تدقيق ٢٠٢٦-٠٩-١٢).
   *
   * يصل من صفّ «معايناتي» جاهزاً. وحين يغيب (فتحٌ من صفحة المريض أو السجلّ)
   * تقرأ النافذةُ الأجهزةَ المنتظرة للاختصاص المختار: واحدةٌ تُنتقى
   * تلقائياً، وأكثرُ تُعرَض للاختيار الصريح — **ولا يُرسَل التوقيعُ بلا
   * هويّة حين توجد أكثر من واحدة**، فالخادم يردّه ٤٠٩ على أي حال.
   */
  deviceEpisodeId?: number | null;
  /** وصفُ الجهاز المُمرَّر — للعرض فقط. */
  deviceLabel?: string | null;
}) {
  const isEdit = !!exam;
  const { toast, dismiss: dismissToasts } = useToast();
  const queryClient = useQueryClient();
  const { specialties } = useDoctorGrant();

  const [specialty, setSpecialty] = useState<MedicalSpecialty | "">("");
  const [form, setForm] = useState<Record<ExamFieldKey, string>>({ ...EMPTY_FORM });
  const [rx, setRx] = useState<PrescriptionValue>({});
  const [prefilled, setPrefilled] = useState(false);
  //  اختيارُ الطبيب من المنتقي — يُصفَّر مع كلّ فتحٍ وكلّ تبديل اختصاص.
  const [episodeChoice, setEpisodeChoice] = useState<number | null>(null);

  // ══ الأجهزةُ المنتظرةُ المعاينةَ — حين لا يصل الجهازُ جاهزاً ═════════════
  //  نفسُ نقطة صفحة المريض ونفسُ مفتاح الذاكرة، فلا تُجلَب مرّتين.
  const fixedEpisode = deviceEpisodeId ?? null;

  // ══ **والجهازُ المُمرَّر يخصّ اختصاصَه هو — فإن بدّله الطبيبُ سقط** ══════
  //  كان منتقي الاختصاص **معطَّلاً** متى وصل جهازٌ بعينه: الطبيبُ يفتح صفَّ
  //  «معايناتي» فيجد حكمَ الاستعلامات مقفلاً عليه. ومَن يفحص المريضَ هو مَن
  //  يعرف أطرفاً يحتاج أم مسنداً — وتصحيحُ هذا **قرارٌ سريريّ** (§4.b:
  //  «تبديل النوع لا إضافته»)، فلا يجوز أن يُقفَل بحجّة هويّة جهاز.
  //
  //  **واختصاصُ الجهاز يُقرأ من `preferSpecialty` بدقّةٍ لا بتخمين**: صفُّ
  //  «معايناتي» يمرّر الاثنين من **الصفّ نفسِه** (صفٌّ واحد = حلقةٌ منتظرةٌ
  //  واحدة باختصاصها، §4.p)، والنافذةُ تُعاد تركيبُها لكلّ صفّ.
  //
  //  فمتى بقي الاختصاصُ كما أرسله الاستعلامات ⟶ **المسارُ كما كان بحرفه**.
  //
  //  ══ **ومتى بُدّل ⟶ يُصحَّح الطلبُ نفسُه، ولا تُسقَط هويّتُه** (٤.y) ══════
  //  كان التبديلُ يُسقط المعرّف، فيقع التوقيعُ «بلا معرّف» — وقاعدةُ التوافق
  //  «واحدةٌ منتظرة ⟵ هي» تلتقط عندئذٍ **طلباً مستقلّاً آخر** من النوع
  //  الجديد إن وُجد، فتُختَم معاينةٌ على جهازٍ لم ينظر فيه الطبيب ويُغلق
  //  طلبُه وتُولَد له متابعةُ شراء — بختمٍ (ترِكر ٠٢٨) لا يُصحَّح بعدها.
  //
  //  فيُرسَل **معرّفُ الطلب نفسِه** ومعه رايةُ التصحيح، والخادمُ ينقله إلى
  //  خيط الاختصاص الصحيح بمعرّفه ومطلوبه وفرعه وتاريخ انتظاره كما هي. وإن
  //  لم يعد صالحاً لحظةَ الحفظ ⟶ ٤٠٩ بصفر كتابة، **لا اختيارَ بديلٍ عنه**.
  //
  //  **والتصحيحُ بين اختصاصَي الأجهزة وحدهما**: العلاجُ الطبيعي بلا حلقات،
  //  فالتبديلُ إليه يُسقط الجهازَ حقّاً — وذاك ما تقوله العبارةُ الكهرمانية.
  const fixedEpisodeSpecialty = fixedEpisode === null ? null : (preferSpecialty ?? null);

  // ══ **القرارُ خالصٌ خارجَ المكوّن** (`exam_episode_choice.ts`) ═══════════
  //  أيُّ طلبٍ تُختَم عليه المعاينة، وأهو تصحيحُ نوعٍ أم توقيعٌ عاديّ — خطؤه
  //  يُختَم بترِكر ٠٢٨ فلا يُصحَّح، وقرارٌ داخل React لا يُختبَر إلّا بقراءة
  //  نصِّه (درسُ §4.u). فيُحسَم في دالّةٍ تُختبَر دخلاً وخرجاً.
  //  و`fixedActive` لا تعتمد على القائمة، فتُقرأ قبل جلبها لتقرّر أتُجلَب.
  const choiceInput = {
    isEdit,
    specialty: specialty || null,
    fixedEpisodeId: fixedEpisode,
    fixedEpisodeSpecialty,
    //  **مرساةُ التصحيح**: الاختصاصُ الذي فُتحت به النافذة — تمرّره الأبوابُ
    //  الثلاثة. ومتى بدّله الطبيبُ صار طلبُ التصحيح يُطلَب من أجهزته هو.
    openedSpecialty: preferSpecialty ?? null,
    choice: episodeChoice,
  };
  const fixedActive = resolveExamEpisodeChoice({ ...choiceInput, awaiting: [] }).fixedActive;

  const { data: examsData, isLoading: examsLoading } = useQuery<{
    awaitingEpisodes?: AwaitingEpisodeOption[];
    registration?: RegistrationClinical | null;
    sheet?: Record<string, unknown> | null;
  }>({
    queryKey: [`/api/medical/patients/${patientId}/exams`],
    //  **تُجلَب لكلّ معاينةٍ جديدة** — ولو وصل الجهازُ جاهزاً من «معايناتي»:
    //  منها يُقرأ ما سجّله الاستقبالُ فتفتح النافذةُ عليه (أدناه). والقائمةُ
    //  لا تغيّر قرارَ الجهاز المُمرَّر (`resolveExamEpisodeChoice` لا يقرؤها
    //  حين يكون هو المقصود)، ولا يُنتظَر تحميلُها للحفظ في ذلك المسار.
    enabled: open && !isEdit,
  });

  const awaiting = examsData?.awaitingEpisodes ?? [];
  const choice = useMemo(
    () => resolveExamEpisodeChoice({ ...choiceInput, awaiting }),
    [isEdit, specialty, fixedEpisode, fixedEpisodeSpecialty, preferSpecialty, examsData, episodeChoice],
  );

  const resolvedEpisode = choice.episodeId;
  const retypeRequested = choice.retype;
  const episodeOptions = choice.options;
  const needsEpisodeChoice = choice.needsChoice;
  const fixedEpisodeDropped = choice.dropped;
  const activeFixedEpisode = choice.fixedActive ? fixedEpisode : null;
  //  سطرُ التصحيح — من البابين: صفٌّ مُمرَّرٌ بُدّل اختصاصُه، أو طلبٌ من القائمة.
  const fixedEpisodeRetype = retypeRequested && choice.fixedActive;
  const listRetype = retypeRequested && choice.fromList;
  //  ولا يُرسَل التوقيعُ قبل أن تُعرَف الأجهزةُ المنتظرة (اختصاصُ جهاز بلا
  //  جهازٍ مُمرَّر): ضغطةٌ سريعة كانت تُرسَل بلا معرّفٍ قبل وصول القائمة.
  const candidatesLoading = !isEdit && !choice.fixedActive
    && isDeviceSpecialty(specialty) && examsLoading;

  useEffect(() => { setEpisodeChoice(null); }, [open, specialty]);

  // ══ مفتاحُ تطابقِ الإنشاء (migration 074) ═══════════════════════════════
  //  رمزٌ واحد ثابت لكلّ فتحةِ نموذجٍ جديدة — لا لكلّ ضغطةِ حفظ. `useRef` لا
  //  `useState` عمداً: لا يستحقّ إعادةَ رسم، وقيمتُه يجب أن تبقى **هي هي**
  //  عبر كل محاولةٍ/إعادةٍ لنفس الحفظ المنطقيّ حتى لو نجحت ثم أُعيد إرسالها
  //  (تبويبان، إعادةُ إرسالٍ شبكيّة). يولَّد من جديد فقط حين يُفتَح النموذجُ
  //  فعلاً لمعاينةٍ جديدة — الأثرُ التالي مباشرةً.
  const newExamIdempotencyKeyRef = useRef<string>("");

  // ══ دورةُ حياة المفتاح — بمعزلٍ عمداً عن أثر إعادة الضبط تحت (تصحيحٌ لاحق)
  //  ══════════════════════════════════════════════════════════════════════
  //  كان توليدُ المفتاح يعيش داخل أثر إعادة الضبط الأعرض، فاعتمادياتُه
  //  الأعرض (`preferSpecialty`، `specialties.join(",")`) تُعيد توليد مفتاحٍ
  //  **جديد** لمجرّد إعادة رسمٍ أو تغيّر ترشيحٍ بينما النافذةُ **لا تزال
  //  مفتوحة** — فتفقد إعادةُ محاولةٍ لنفس الحفظ مفتاحَها الثابت. هذا الأثرُ
  //  وحده مسؤولٌ عن دورة حياة المفتاح، باعتماديةٍ واحدة `[open, isEdit]`:
  //  يتجدّد **فقط** حين يتحوّل `open` من `false` إلى `true` فعلياً لمعاينةٍ
  //  جديدة (`!isEdit`) — لا حين تتغيّر أيُّ حالةٍ أخرى بينما يبقى مفتوحاً:
  //  إعادةُ رسمٍ، تبديلُ الاختصاص، تغيّرُ `preferSpecialty`، تحديثُ استعلامٍ
  //  (`patientRow`)، إعادةُ محاولة، أو تكرارُ الإرسال — كلُّها تُبقيه كما هو.
  //  وإغلاقٌ ثمّ فتحٌ لاحقٌ لمعاينةٍ جديدة فعلاً (`open` يعود `false` ثمّ
  //  `true`) يولّد مفتاحاً آخر. والتعديلُ (`isEdit`) لا يرسل المفتاح أصلاً
  //  (الشرطُ عند بناء جسم الحفظ أدناه) — بصرف النظر عمّا يحمله المرجع.
  useEffect(() => {
    if (open && !isEdit) newExamIdempotencyKeyRef.current = crypto.randomUUID();
  }, [open, isEdit]);

  //  ══ **سؤالُ القسم السابق** (البند ١ — قرارُ المالك ٢٠٢٦-٠٩-٢٧) ══════════
  //  حين يختار الطبيبُ قسماً غيرَ الذي سجّله الاستعلامات، وعلى القسم السابق طلبُ جهازٍ
  //  ينتظر معاينته، يردّ الخادمُ ٤٠٩ **بصفر كتابة** فتسأله النافذة: أكان تسجيلُه خطأً؟
  //  ثمّ يُعاد الإرسالُ بجوابه. والجوابُ يخصّ هذا الاختصاصَ في هذه الفتحة وحدها.
  const [crossPrompt, setCrossPrompt] =
    useState<{ dropLabel: string; message: string; episodeIds: number[] } | null>(null);
  const crossDecisionRef = useRef<"retire" | "keep" | null>(null);
  /** **ما ينقص استمارة العلاج الطبيعي** — يُقال بعد الحفظ تنبيهاً لا منعاً (قرارُ المالك ٢٠٢٦-١٠-١٠). */
  const physioGapsRef = useRef<string | null>(null);
  //  **الطلباتُ التي عُرضت عليه بعينها** — تُعاد مع الجواب، فطلبٌ تبدّل بعد السؤال يُسأل عنه من جديد.
  const crossEpisodeIdsRef = useRef<number[]>([]);
  useEffect(() => {
    crossDecisionRef.current = null;
    crossEpisodeIdsRef.current = [];
    setCrossPrompt(null);
  }, [open, specialty]);

  // What reception already recorded (physiotherapy diagnosis, injuries,
  // amputation site, support type, injured side) so the doctor completes or
  // corrects it instead of retyping — purely clinical, nothing commercial.
  //
  // ══ **من باب المعاينة نفسِها لا من ملفّ المريض** (٢٠٢٦-٠٩-٢٤) ═══════════
  //  كان يُقرأ من `GET /api/patients/:id`، وذلك البابُ يردّ طبيباً لا يحمل
  //  «عرض المرضى» (٤٠٣)، وطبيباً يعمل في فرعين والمريضُ في غير فرع جلسته
  //  (٤٠٤) — **وكان الردُّ يُبتلَع** فتفتح المعاينةُ فارغةً من نوع البتر ونوع
  //  المسند وجهة الإصابة (شكوى المالك، مُعادٌ حيّاً). وباب المعاينة يصله كلُّ
  //  مَن تصله قائمةُ الطبيب — بنطاقها نفسِه.
  const patientRow = examsData?.registration ?? null;

  // ══ **الأطرافُ والمساند تُعايَن على «استمارة المراجع» نفسِها** (§4.cq — المرحلةُ الثانية ب) ══════════════
  //  قرارُ المالك: «نفسُ الورقة تماماً التي ملأها الاستعلامات، وحقلٌ واحد اسمُه المعاينة الطبية». فالنصُّ خانةٌ واحدة
  //  (`diagnosis`)، وحقولُ الاستعلامات يعدّلها الطبيبُ ويُدقَّق التعديلُ في الخادم باسمه، و«المطلوب» يُصحَّح قبل البيع.
  //  والعلاجُ الطبيعيُّ كما كان. **والتنقيحُ يقرأ الاستمارةَ من البابِ نفسِه** — بقراءةٍ مستقلّة بالمفتاح نفسِه.
  const sheetMode = isSheetExamType(specialty);
  //  ══ **والعلاجُ الطبيعيُّ على استمارته** (§4.da، قرارُ المالك ٢٠٢٦-١٠-٠٩): حقولُ الاستعلامات و«سبب المراجعة» والإصابات، ثمّ التقييمُ
  //  الأوّليّ كاملاً بهيئة الورقتين الأصليتين، ثمّ «قرار الفاحص» (التشخيص · العلاج الموصوف · ملاحظات الفاحص). ══
  const physioMode = isPhysioSheetExamType(specialty);
  const onSheetForm = sheetMode || physioMode;
  const { data: editSheetData } = useQuery<{ sheet?: Record<string, unknown> | null }>({
    queryKey: [`/api/medical/patients/${patientId}/exams`],
    enabled: open && isEdit && onSheetForm,
  });
  const sheetSource = (isEdit ? editSheetData?.sheet : examsData?.sheet) ?? null;
  const [sheetVals, setSheetVals] = useState<ExamSheetValues | null>(null);
  const [sheetMissing, setSheetMissing] = useState<string[]>([]);
  //  «المطلوب» الذي اختاره الطبيبُ — `null` = كما أرسله الاستعلامات.
  const [requestedOverride, setRequestedOverride] = useState<string[] | null>(null);
  //  **التقييمُ الأوّليّ** ولغتُه (الإنجليزيةُ أوّلاً كالأصل) والناقصُ منه.
  const [assessment, setAssessment] = useState<PhysioInitialAssessment>(() => emptyInitialAssessment());
  const [assessLang, setAssessLang] = useState<Lang>("en");
  const [assessMissing, setAssessMissing] = useState<string[]>([]);
  const dxPrefilledRef = useRef(false);
  //  **المعاينةُ الجديدة على الاستمارة الإلزامية `BC-PT-02`** (قرارُ المالك ٢٠٢٦-١١-٢٧، §4.gz)؛ والتنقيحُ على استمارته كما خُزّنت —
  //  القديمةُ (`BC-PT-01` أو بلا تقييم) تُنقَّح بالأولى بلا إلزام كما كانت.
  const [v2Prefilled, setV2Prefilled] = useState<string[]>([]);
  const v2PrefillDoneRef = useRef(false);
  //  **خطوةُ «أرسل للاعتماد» بعد الحفظ** (مراجعةُ المرحلة الأولى — كالنموذج: الملاحظةُ والزرُّ تحت اللافتة داخل المعاينة): رقمُ المعاينة المحفوظة.
  const [rfStep, setRfStep] = useState<{ examId: number; assessment: unknown } | null>(null);
  //  §4.hd — «لا شيء ممّا يلي» في العلامات الحمراء: إقرارُ الفاحص بضغطةٍ يُرسَل مع الحفظ فيُسجَّل في سطر التدقيق.
  const redFlagsBulkNoRef = useRef(false);
  //  §4.hd (المراجعة) — **نسخةٌ أحدث ظهرت أثناء التعديل** (جوابٌ لـ Bionic AI أو زميل): تعديلُ الفاحص يُدمج فوقها ويُحفظ بنسختها، لا يُرمى.
  const [baseOverride, setBaseOverride] = useState<{ version: number; assessment: unknown } | null>(null);
  //  وتبديلُ معاينةٍ من اختصاصٍ آخر إلى العلاج الطبيعي يُملأ من الملفّ كالجديدة.
  const v2Fresh = !isEdit || exam?.caseType !== "physiotherapy";
  //  §4.hf — ما كُتب في ورقة السلامة قبل «إغلاق قسم Bionic AI» — يعود إن فُتح القسمُ ثانيةً في النافذة نفسِها.
  const aiStashRef = useRef<PhysioExamV2 | null>(null);
  const legacyLoadRef = useRef(false);
  const assessIsV2 = isExamV2(assessment);
  const today = baghdadTodayYmd();

  // ══ **مسوّدةُ المعاينة وBionic AI داخلها** (§4.he، ترحيل ٢٠٢) ══════════════════════════════════════════════════════════
  //  معاينةُ علاجٍ طبيعيّ جديدة على الإصدار الثالث تُحفظ مسوّدةً تلقائياً (بعد ثانيةٍ ونصف من آخر تعديل)، فيخرج الفاحصُ ويعود من ملفّ المريض أو «معايناتي»
  //  فيجدها كما تركها — ومعها ما عمله Bionic AI إن طلبه بزرّه. **والخادمُ لا يعيد المحتوى**: الشاشةُ لا تستبدل حالَها بما حُفظ (فمجموعةٌ أُلغيت تبقى ملغاة)،
  //  وتُقرأ المسوّدةُ في الاستمارة مرّةً واحدة عند الفتح. ومَن لا يعمل على المسوّدات (٤٠٣) يرى الاستمارةَ كما كانت بلا حفظٍ ولا زرّ.
  const draftCapable = open && !isEdit && specialty === "physiotherapy";
  const draftQ = useQuery<DraftState>({
    queryKey: draftKey(patientId),
    queryFn: () => draftFetch<DraftState>(`/api/physio/patients/${patientId}/exam-draft`, "GET"),
    enabled: draftCapable,
    retry: false,
    //  المراجعة — **العودةُ تقرأ المسوّدةَ من الخادم لا من الذاكرة**: ملفُّ المريض يشارك هذا المفتاح، والذاكرةُ قد تحمل نسخةً أقدم ممّا حُفظ بعدها.
    staleTime: 0,
    refetchOnMount: "always",
  });
  const draftOn = draftCapable && draftQ.isSuccess;
  //  رقمُ المسوّدة ونسختُها كما حفظتها **هذه** الشاشة — وبها يُحفظ التالي ويُوقَّع.
  const draftRef = useRef<{ id: number; version: number } | null>(null);
  const draftLoadedRef = useRef(false);
  const lastSavedRef = useRef<string>("");
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveState, setSaveState] = useState<{ kind: "idle" | "saving" | "saved" | "error"; at?: string; error?: string }>({ kind: "idle" });
  //  نسخةٌ أحدث من جهازٍ آخر — لا يُكتب فوقها بصمت؛ يختار الفاحص.
  const [draftConflict, setDraftConflict] = useState<{ currentVersion: number; draft: DraftView | null } | null>(null);
  const [resumedFrom, setResumedFrom] = useState<DraftView | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [draftReload, setDraftReload] = useState(0);
  //  لمس الفاحصُ الاستمارة (كتب أو ضغط) — لا ما ملأه الملفّ عند الفتح.
  const [touched, setTouched] = useState(false);
  //  المراجعة — حالُ التعارض في مرجعٍ (الحفظُ والتوقيعُ يقرآنه بعد الانتظار، لا من لقطة العرض)، وسببُ آخر حفظٍ فشل.
  const draftConflictRef = useRef(false);
  const flushFailRef = useRef<"conflict" | "closed" | "network" | null>(null);
  //  المراجعة — **ما على الاستمارة قبل أوّل لمسة** (ما ملأه الملفّ): المسوّدةُ تُنشأ حين يختلف المحتوى عنه، لا بضغطة تبويبٍ أو طيّ.
  const baselineRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  useEffect(() => {
    if (!open) return;
    draftConflictRef.current = false; flushFailRef.current = null; baselineRef.current = null; dirtyRef.current = false;
    draftRef.current = null; draftLoadedRef.current = false; lastSavedRef.current = "";
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSaveState({ kind: "idle" }); setDraftConflict(null); setResumedFrom(null); setTouched(false);
  }, [open, exam?.id]);
  useEffect(() => {
    if (!open) return;
    setSheetVals(null);
    setSheetMissing([]);
    setRequestedOverride(null);
    //  **وتنقيحٌ يبدّل معاينةَ اختصاصٍ آخر إلى العلاج الطبيعي معاينةٌ جديدة** — على الثانية بإلزامها كالخادم (مراجعةُ المرحلة الأولى).
    //  §4.hf — **المعاينةُ الجديدة بالاستمارة الأولى القديمة** (`BC-PT-01`، بلا إلزام — قرارُ المالك ٢٠٢٦-١١-٢٩)، وورقةُ السلامة في قسم Bionic AI
    //  وحده حين يُفتح بزرّه؛ والتنقيحُ على إصدارها المخزَّن كما هو.
    //  والثالثةُ بإصدار ورقة السلامة الحاليّ (`withCurrentSheetRev`): التنقيحُ يُظهر خاناتِها الجديدة إلزاميةً كما يختمها الخادم.
    setAssessment(exam && exam.caseType === "physiotherapy" ? (withCurrentSheetRev(readStoredAssessment(exam.assessment)) ?? emptyInitialAssessment()) : emptyInitialAssessment());
    aiStashRef.current = null;
    redFlagsBulkNoRef.current = false;
    setBaseOverride(null);
    setAssessMissing([]);
    setV2Prefilled([]);
    setRfStep(null);
    v2PrefillDoneRef.current = false;
    dxPrefilledRef.current = false;
  }, [open, exam?.id]);
  //  **تنقيحُ معاينة علاجٍ طبيعيّ قديمة على الاستمارة**: «التشخيص» في خانته، والشكوى والفحصُ والخطّةُ والملاحظاتُ تُجمَع في «ملاحظات
  //  الفاحص» بعناوينها — لا يضيع حرف، والنسخةُ القديمة محفوظةٌ في السجلّ.
  useEffect(() => {
    if (!open || !physioMode) return;
    setForm((f) => {
      if (!f.chiefComplaint && !f.clinicalFindings && !f.plan) return f;
      return { ...EMPTY_FORM, diagnosis: f.diagnosis, notes: physioSheetNotesOf(f) };
    });
  }, [open, physioMode, form.chiefComplaint, form.clinicalFindings, form.plan]);
  //  **«المعاينة الطبية» هي `form.diagnosis`** — وعلى الاستمارة تُجمَع فيها الخاناتُ الأخرى بعناوينها (معاينةٌ قديمة تُنقَّح، أو
  //  نصٌّ كُتب قبل التبديل إلى طرفٍ أو مسند) وتُفرَّغ هي — فالجسمُ المرسَل واحدٌ لا يتغيّر شكلُه، ولا يضيع حرف.
  useEffect(() => {
    if (!open || !sheetMode) return;
    setForm((f) => {
      const text = examSheetTextOf(specialty, f);
      return text === f.diagnosis && !f.chiefComplaint && !f.clinicalFindings && !f.plan && !f.notes
        ? f : { ...EMPTY_FORM, [EXAM_SHEET_TEXT_KEY]: text };
    });
  }, [open, sheetMode, form.chiefComplaint, form.clinicalFindings, form.plan, form.notes]);
  useEffect(() => {
    if (open && sheetSource && sheetVals === null) setSheetVals(sheetValuesFrom(sheetSource));
  }, [open, sheetSource, sheetVals]);
  //  نواةُ الثانية تُملأ من الملفّ مرّةً واحدة لكلّ معاينةٍ جديدة — ولا تعود إن عدّلها الفاحص.
  useEffect(() => {
    //  §4.hf — **لا تُملأ النواةُ إلّا حين يُفتح قسمُ Bionic AI** (الأولى بلا نواة).
    if (!open || !v2Fresh || !physioMode || !assessIsV2 || v2PrefillDoneRef.current || (!isEdit && examsLoading)) return;
    if (!sheetSource && !patientRow) return;
    v2PrefillDoneRef.current = true;
    const { core, keys } = v2Prefill(sheetSource, patientRow?.injuries ?? null);
    if (!keys.length) return;
    //  ما كتبه الفاحصُ قبل وصول الملفّ يغلب — والملفُّ يملأ الفارغَ وحده.
    const filled = (v: unknown) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0);
    setAssessment((a) => (isExamV2(a)
      ? { ...a, core: { ...a.core, ...Object.fromEntries(Object.entries(core).filter(([k]) => !filled(a.core[k]))) } } : a));
    setV2Prefilled((p) => Array.from(new Set([...p, ...keys])));
  }, [open, v2Fresh, isEdit, physioMode, sheetSource, patientRow, examsLoading, assessIsV2]);
  //  **«المطلوب» قائمةً** (§4.ct): الكاملُ وحده أو الأجزاءُ كلُّها — من عمودَي الحلقة.
  const awaitingPick = !isEdit && resolvedEpisode !== null ? awaiting.find((e) => e.id === resolvedEpisode) : undefined;
  const baseRequestedItems: string[] | null = isEdit
    ? (exam?.deviceRequestedItem ? requestedItemsOf(exam.deviceRequestedItem, exam.deviceExtraComponents) : null)
    : (awaitingPick ? requestedItemsOf(awaitingPick.requestedItem, awaitingPick.extraComponents) : null);
  useEffect(() => { setRequestedOverride(null); }, [resolvedEpisode]);
  const requestedItems = requestedOverride ?? baseRequestedItems;

  // Reset on every open so a dismissed draft never leaks into the next patient —
  // these records are permanent once signed, so a stale field is a real hazard.
  useEffect(() => {
    if (!open) return;
    if (exam) {
      setForm({
        chiefComplaint: exam.chiefComplaint ?? "",
        clinicalFindings: exam.clinicalFindings ?? "",
        diagnosis: exam.diagnosis ?? "",
        plan: exam.plan ?? "",
        notes: exam.notes ?? "",
      });
      setRx((exam.prescription ?? {}) as PrescriptionValue);
      setSpecialty(exam.caseType as MedicalSpecialty);
      return;
    }
    setForm({ ...EMPTY_FORM });
    setRx({});
    setPrefilled(false);
    //  §4.he — تفريغٌ بعد قراءة المسوّدة (تبدّلت قائمةُ الاختصاصات والنافذةُ مفتوحة) لا يُحفظ فوقها فارغاً: تُقرأ ثانيةً.
    if (draftLoadedRef.current) { draftLoadedRef.current = false; lastSavedRef.current = ""; setDraftReload((n) => n + 1); }
    // مفتاحُ التطابق **لا** يُولَّد هنا — هذا الأثرُ يُعاد تشغيلُه بتغيّر
    // `preferSpecialty`/`specialties` بينما النافذةُ لا تزال مفتوحة، وذاك
    // بالضبط ما لا يجوز أن يُنتج مفتاحاً جديداً. أثرُ دورة الحياة أعلاه
    // (`[open, isEdit]` وحدهما) هو المسؤول الوحيد عن توليده.
    const wanted =
      preferSpecialty && specialties.includes(preferSpecialty as MedicalSpecialty)
        ? (preferSpecialty as MedicalSpecialty)
        : specialties.length === 1
          ? specialties[0]
          : "";
    setSpecialty(wanted);
  }, [open, exam?.id, preferSpecialty, specialties.join(",")]);

  // Physiotherapy prefill: the diagnosis and the injuries are SHARED fields —
  // reception records them at registration (injuries; diagnosis on legacy
  // files), and the doctor's prescription writes the same patient columns
  // back. Starting the form blank made the doctor retype (or lose) what was
  // already on file, so the form opens carrying reception's values for the
  // doctor to complete or correct. Only fields the doctor hasn't touched are
  // filled, and once both are present the effect converges to a no-op.
  // Runs ONCE per opened physiotherapy form. The `prefilled` latch matters:
  // without it the effect re-fired on every keystroke and refilled a field the
  // doctor had deliberately cleared, so the form fought back.
  useEffect(() => {
    if (!open || isEdit || specialty !== "physiotherapy" || !patientRow || prefilled) return;

    const patch: PrescriptionValue = {};
    const hasDisease = typeof rx.diseaseType === "string" && rx.diseaseType.trim().length > 0;
    const hasInjuries = Array.isArray(rx.injuries) && rx.injuries.some((r: any) => r && (r.type || r.area));
    if (!hasDisease && patientRow.diseaseType) patch.diseaseType = patientRow.diseaseType;
    if (!hasInjuries) {
      let rows = parseInjuries(patientRow.injuries);
      if (rows.length === 0 && (patientRow.injuryType || patientRow.injuryArea)) {
        // Legacy files predate the injuries JSON: rebuild rows from the two
        // joined strings the old form kept in sync.
        const types = String(patientRow.injuryType || "").split("، ").filter(Boolean);
        const areas = String(patientRow.injuryArea || "").split("، ").filter(Boolean);
        const n = Math.max(types.length, areas.length);
        rows = Array.from({ length: n }, (_, i) => ({ type: types[i] ?? "", area: areas[i] ?? "", side: "" }));
      }
      if (rows.length > 0) patch.injuries = rows;
    }
    if (Object.keys(patch).length === 0) return;
    setRx((prev) => ({ ...prev, ...patch }));
    setPrefilled(true);
  }, [open, isEdit, specialty, patientRow, prefilled]);

  // Prosthetic prefill, same contract as the physiotherapy one above: reception
  // now records the amputation at registration (owner, 2026-07-31), so the exam
  // opens carrying it instead of making the doctor re-enter what is on file.
  // The doctor stays free to change every part of it — the exam is what signs
  // the record. Only runs when the doctor hasn't already touched the builder,
  // and an unparseable legacy site simply leaves the form blank.
  useEffect(() => {
    if (!open || isEdit || specialty !== "prosthetic" || !patientRow || prefilled) return;
    if (rx.amputationType) return;

    const parts = parseAmputationSite(patientRow.amputationSite);
    if (!parts.amputationType) return;
    setRx((prev) => ({ ...prev, ...parts }));
    setPrefilled(true);
  }, [open, isEdit, specialty, patientRow, prefilled, rx.amputationType]);

  // Medical-support prefill — the same contract as the two above (owner,
  // 2026-08-06): reception records the support type and the injured side at
  // registration, so the exam opens carrying them rather than blank, and the
  // doctor is free to change either. Only fields the doctor hasn't touched.
  useEffect(() => {
    if (!open || isEdit || specialty !== "medical_support" || !patientRow || prefilled) return;

    const patch: PrescriptionValue = {};
    const has = (v: unknown) => typeof v === "string" && v.trim().length > 0;
    if (!has(rx.supportType) && has(patientRow.supportType)) patch.supportType = patientRow.supportType;
    if (!has(rx.injurySide) && has(patientRow.injurySide)) patch.injurySide = patientRow.injurySide;
    if (Object.keys(patch).length === 0) return;
    setRx((prev) => ({ ...prev, ...patch }));
    setPrefilled(true);
  }, [open, isEdit, specialty, patientRow, prefilled, rx.supportType, rx.injurySide]);

  //  «التشخيص» على الاستمارة يفتح على ما في الملفّ (تسجيلٌ قديمٌ كتبه الاستقبال) — مرّةً واحدة، فلا يعود إن محاه الفاحص.
  useEffect(() => {
    if (!open || isEdit || !physioMode || dxPrefilledRef.current) return;
    const dx = typeof rx.diseaseType === "string" ? rx.diseaseType.trim() : "";
    if (!dx) return;
    dxPrefilledRef.current = true;
    setForm((f) => (f.diagnosis.trim() ? f : { ...f, diagnosis: dx }));
  }, [open, isEdit, physioMode, rx.diseaseType]);

  // ══ المسوّدة: المحتوى، والقراءةُ عند الفتح، والحفظُ التلقائيّ ═══════════════════════════════════════════════════════════
  //  المحتوى = جسمُ التوقيع نفسُه (بلا مفتاح التطابق) ومعه لغةُ الورقة — فالمسوّدةُ تُوقَّع كما تُرى.
  //  المراجعة — أجوبةُ Bionic AI المكتوبة في البطاقة تُحفظ مع المسوّدة (خارجَ بصمة المحتوى: `draftSubjectOf` يقرأ التقييمَ والنصوصَ وحدها).
  const [aiAnswerDrafts, setAiAnswerDrafts] = useState<Record<string, string>>({});
  useEffect(() => { if (open) setAiAnswerDrafts({}); }, [open, exam?.id]);
  const draftPayload = useMemo(() => ({
    caseType: "physiotherapy", ...form, prescription: rx, assessment,
    ...(sheetVals && sheetSource ? { sheet: sheetVals } : {}),
    ui: { lang: assessLang },
    ...(Object.keys(aiAnswerDrafts).length ? { aiAnswerDrafts } : {}),
    //  §4.hf (التكملة) — ورقةُ السلامة حين يُغلق القسم (أو مسوّدةٌ قديمة فُتحت بالأولى) تبقى في المسوّدة جانباً وتعود إن فُتح — خارجَ ما يُوقَّع.
    ...(!isExamV2(assessment) && aiStashRef.current ? { aiStash: aiStashRef.current } : {}),
  }), [form, rx, assessment, sheetVals, sheetSource, assessLang, aiAnswerDrafts]);
  const payloadStr = JSON.stringify(draftPayload);
  //  مسوّدةٌ قائمة ⟵ تُقرأ في الاستمارة مرّةً واحدة (ولا تُقرأ ثانيةً مع كلّ إشارةٍ حيّة: ما على الشاشة يغلب).
  useEffect(() => {
    if (!draftOn || draftLoadedRef.current || !draftQ.data || draftQ.isFetching) return;
    draftLoadedRef.current = true;
    const d = draftQ.data.draft;
    if (!d) return;
    const pl = d.payload ?? {};
    draftRef.current = { id: d.id, version: draftRef.current?.id === d.id ? Math.max(d.version, draftRef.current.version) : d.version };
    setForm({ chiefComplaint: pl.chiefComplaint ?? "", clinicalFindings: pl.clinicalFindings ?? "", diagnosis: pl.diagnosis ?? "", plan: pl.plan ?? "", notes: pl.notes ?? "" });
    if (pl.prescription && typeof pl.prescription === "object") setRx(pl.prescription as PrescriptionValue);
    //  §4.hf — المسوّدةُ بالأولى (بلا Bionic AI) أو بالثالثة (فُتح قسمُه).
    //  §4.hf (التكملة — واقعةُ أمير سداد صباح): **مسوّدةٌ كُتبت قبل الاستمارة الأولى** (الثالثةُ بلا `carriesV1`، أو الثانية) ولم يعمل عليها Bionic AI
    //  تُفتح بالأولى وقسمُه مغلق — لا يُفتح القسمُ بإلزامه لمن لم يضغط زرَّه (قرارُ المالك «أ»)؛ وما كُتب في ورقة السلامة محفوظٌ يعود إن فُتح القسم.
    const legacyV2 = isExamV2(pl.assessment) && (pl.assessment as any).carriesV1 !== true && !draftQ.data.job;
    const plV2 = isExamV2(pl.assessment) && !legacyV2;
    //  والمحفوظُ يتبع ما يُرى: تُحفظ الأولى ومعها ورقةُ السلامة جانباً (`aiStash`) — فلا يضيع ما كُتب فيها، ولا تُوقَّع معاينةٌ ومسوّدتُها بغير محتواها.
    legacyLoadRef.current = legacyV2;
    if (legacyV2) { aiStashRef.current = pl.assessment as PhysioExamV2; setAssessment(pickV1(pl.assessment)); }
    else if (plV2) setAssessment(withCurrentSheetRev(pl.assessment) as PhysioInitialAssessment);
    else {
      //  مراجعةُ Codex على #787 — مسوّدةٌ بالأولى ومعها ورقةُ السلامة جانباً: **تُقرأ الاثنتان معاً** (كانت الأولى تُترك فتعود خاناتُها فارغة).
      if (pl.aiStash && isExamV2(pl.aiStash)) aiStashRef.current = pl.aiStash as PhysioExamV2;
      if (pl.assessment && typeof pl.assessment === "object" && !Array.isArray(pl.assessment)) setAssessment(readStoredAssessment(pl.assessment) ?? emptyInitialAssessment());
    }
    if (pl.sheet && typeof pl.sheet === "object") setSheetVals(pl.sheet as ExamSheetValues);
    if (pl.ui?.lang === "ar" || pl.ui?.lang === "en") setAssessLang(pl.ui.lang);
    if (pl.aiAnswerDrafts && typeof pl.aiAnswerDrafts === "object" && !Array.isArray(pl.aiAnswerDrafts)) {
      setAiAnswerDrafts(Object.fromEntries(Object.entries(pl.aiAnswerDrafts as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string>);
    }
    //  الملفُّ لا يملأ فوق ما في المسوّدة.
    v2PrefillDoneRef.current = plV2; dxPrefilledRef.current = true; setPrefilled(true);
    setResumedFrom(d);
  }, [draftOn, draftQ.data, draftQ.isFetching, draftReload]);
  //  بعد القراءة: ما حُفظ هو ما على الشاشة (فلا يُحفظ مرّةً بلا تعديل).
  useEffect(() => {
    if (draftOn && draftLoadedRef.current && resumedFrom && !lastSavedRef.current) lastSavedRef.current = legacyLoadRef.current ? "legacy-v3" : payloadStr;
  }, [draftOn, resumedFrom, payloadStr]);
  //  **متى تُنشأ المسوّدة**: أوّلُ ما يكتبه الفاحصُ نفسُه (تشخيصٌ أو علامةٌ حمراء) — لا ما ملأه الملفّ عند الفتح.
  //  والمراجعة: **ما لمسه وغيّر** — المحتوى غيرُ ما كان قبل أوّل لمسة (والملءُ من الملفّ يحرّك الخطَّ ما لم يكتب الفاحصُ بعد).
  if (touched && !dirtyRef.current && baselineRef.current !== null && payloadStr !== baselineRef.current) dirtyRef.current = true;
  const worthDraft = dirtyRef.current;
  const markTouched = () => {
    if (baselineRef.current === null) baselineRef.current = payloadStrRef.current;
    //  §4.hf (التكملة) — **لا تُحدَّث الحالةُ في التقاط الضغطة نفسِها**: كان أوّلُ مربّعِ اختيارٍ يُضغط في الاستمارة لا يُعلَّم (الإعادةُ قبل `onChange`
    //  تُرجع المربّعَ المتحكَّمَ فيه إلى قيمته) — فيظنّ الفاحصُ أنّه ملأ ما لم يُملأ. يُؤجَّل إلى ما بعد الحدث (الخطُّ الأساس التُقط أعلاه).
    if (!touched) setTimeout(() => setTouched(true), 0);
  };
  const saveDraftNow = (force = false): Promise<{ id: number; version: number } | null> => {
    const run = async () => {
      if (draftConflictRef.current) { flushFailRef.current = "conflict"; return null; }
      if (!draftOn) return draftRef.current;
      flushFailRef.current = null;
      const body = payloadStrRef.current;
      if (!draftRef.current && !force && !worthDraftRef.current) return null;
      if (draftRef.current && body === lastSavedRef.current) return draftRef.current;
      setSaveState({ kind: "saving" });
      try {
        if (!draftRef.current) {
          try {
            const r = await draftFetch<DraftState>(`/api/physio/patients/${patientId}/exam-draft`, "POST", { payload: JSON.parse(body) });
            draftRef.current = { id: r.draft!.id, version: r.draft!.version };
            queryClient.setQueryData<DraftState>(draftKey(patientId), r);
          } catch (e: any) {
            //  سباقُ إنشاءين (زميلٌ بدأ معاينةَ المريض نفسِه الآن): نأخذ رقمَها ونحفظ ما على الشاشة فوقها — ويُقال ذلك.
            if (e?.code !== "draft_exists" || !e?.body?.draft) throw e;
            draftRef.current = { id: e.body.draft.id, version: e.body.draft.version };
            toast({ title: "للمريض معاينةٌ لم تُوقَّع", description: `بدأها ${e.body.draft.authorName} — حُفظ ما كتبتَه فوقها.` });
            const r2 = await draftFetch<{ version: number }>(`/api/physio/exam-drafts/${draftRef.current.id}`, "PUT", { baseVersion: draftRef.current.version, payload: JSON.parse(body) });
            draftRef.current = { ...draftRef.current, version: r2.version };
            queryClient.setQueryData<DraftState>(draftKey(patientId), (old) => (old ? { ...old, draft: { ...e.body.draft, payload: JSON.parse(body), version: r2.version } } : old));
          }
          queryClient.invalidateQueries({ queryKey: OPEN_DRAFTS_KEY });
        } else {
          const r = await draftFetch<{ version: number }>(`/api/physio/exam-drafts/${draftRef.current.id}`, "PUT", { baseVersion: draftRef.current.version, payload: JSON.parse(body) });
          draftRef.current = { ...draftRef.current, version: r.version };
          //  المراجعة — الذاكرةُ تحمل ما حُفظ الآن بنسخته (ملفُّ المريض والعودةُ يقرآنها).
          const savedId = draftRef.current.id;
          queryClient.setQueryData<DraftState>(draftKey(patientId), (old) => (old?.draft && old.draft.id === savedId
            ? { ...old, draft: { ...old.draft, payload: JSON.parse(body), version: r.version } } : old));
        }
        lastSavedRef.current = body;
        setSaveState({ kind: "saved", at: new Date().toISOString() });
        return draftRef.current;
      } catch (e: any) {
        if (e?.code === "draft_version_changed") {
          draftConflictRef.current = true; flushFailRef.current = "conflict";
          setDraftConflict({ currentVersion: Number(e.body?.currentVersion), draft: e.body?.draft ?? null });
          setSaveState({ kind: "error", error: "عُدّلت من جهازٍ آخر" });
          return null;
        }
        if (e?.code === "draft_closed") {
          flushFailRef.current = "closed";
          setSaveState({ kind: "error", error: e.message });
          toast({ title: e.body?.status === "signed" ? "وُقّعت هذه المعاينة من جهازٍ آخر" : "أُغلقت هذه المسوّدة", description: e.message, variant: "destructive" });
          queryClient.invalidateQueries({ queryKey: [`/api/medical/patients/${patientId}/exams`] });
          queryClient.invalidateQueries({ queryKey: draftKey(patientId) });
          onOpenChange(false);
          return null;
        }
        flushFailRef.current = "network";
        setSaveState({ kind: "error", error: e instanceof TypeError || !e?.message || /[A-Za-z]{4,}/.test(String(e.message)) ? "تعذّر الاتصال بالخادم" : e.message });
        return null;
      }
    };
    //  حفظٌ واحد في كلّ لحظة، بالترتيب (فلا يتسابق حفظان على نسخةٍ واحدة).
    const next = saveChainRef.current.then(run, run);
    saveChainRef.current = next.catch(() => null);
    return next;
  };
  const payloadStrRef = useRef(payloadStr); payloadStrRef.current = payloadStr;
  const worthDraftRef = useRef(worthDraft); worthDraftRef.current = worthDraft;
  const flushDraft = async (force = false) => {
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    return saveDraftNow(force);
  };
  useEffect(() => {
    if (!draftOn || !draftLoadedRef.current || draftConflict) return;
    if (payloadStr === lastSavedRef.current) return;
    if (!draftRef.current && !worthDraft) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { saveTimerRef.current = null; void saveDraftNow(); }, 1500);
    return () => { if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; } };
  }, [draftOn, payloadStr, worthDraft, draftConflict]);
  //  الخروجُ من الاستمارة يحفظ ما لم يُحفظ بعد (والمسوّدةُ تنتظره في ملفّ المريض).
  //  المراجعة — **لا تُغلق قبل أن يُحفظ**: الإخفاقُ يُبقي الاستمارةَ مفتوحة بخطئه، ومعه خيارٌ صريح «أغلق دون حفظ».
  const [closeFailed, setCloseFailed] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => { if (open) setCloseFailed(null); }, [open]);
  const closeWithDraft = async () => {
    if (closing) return;
    if (draftOn && (draftRef.current || worthDraftRef.current) && payloadStrRef.current !== lastSavedRef.current) {
      setClosing(true);
      const d = await flushDraft().finally(() => setClosing(false));
      if (!d) {
        //  أُغلقت المسوّدةُ من مكانٍ آخر: الحفظُ أغلق النافذةَ وقال السبب.
        if (flushFailRef.current === "closed") return;
        const why = flushFailRef.current === "conflict" ? "عُدّلت المعاينة من جهازٍ آخر — اختر النسخة في أعلى الاستمارة" : "تعذّر الاتصال بالخادم";
        setCloseFailed(why);
        toast({ title: "لم تُحفظ آخرُ تعديلاتك", description: `${why}. الاستمارةُ مفتوحة — أعد المحاولة، أو اختر «أغلق دون حفظ».`, variant: "destructive" });
        return;
      }
      toast({ title: "حُفظت المعاينة مسوّدةً", description: "تكملها من ملفّ المريض «متابعة المعاينة» أو من «معايناتي»." });
    } else if (draftOn && draftRef.current) {
      toast({ title: "المعاينة محفوظة مسوّدةً", description: "تكملها من ملفّ المريض «متابعة المعاينة» أو من «معايناتي»." });
    }
    onOpenChange(false);
  };
  const closeWithoutSaving = () => {
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    setCloseFailed(null);
    onOpenChange(false);
  };
  const resolveConflict = (mine: boolean) => {
    const c = draftConflict;
    if (!c) return;
    draftConflictRef.current = false;
    if (mine) {
      draftRef.current = draftRef.current ? { ...draftRef.current, version: c.currentVersion } : null;
      setDraftConflict(null);
      setTimeout(() => void saveDraftNow(), 0);
      return;
    }
    //  نسختُهم: تُقرأ في الاستمارة كما حفظوها.
    const d = c.draft;
    setDraftConflict(null);
    if (!d) return;
    draftLoadedRef.current = false;
    lastSavedRef.current = "";
    queryClient.setQueryData<DraftState>(draftKey(patientId), (old) => (old ? { ...old, draft: d } : old));
  };
  const refreshDraft = () => {
    queryClient.invalidateQueries({ queryKey: draftKey(patientId) });
    queryClient.invalidateQueries({ queryKey: OPEN_DRAFTS_KEY });
  };
  const aiErr = (e: any) => {
    if (e?.code === "draft_version_changed") draftConflictRef.current = true;
    if (e?.code === "draft_version_changed") setDraftConflict({ currentVersion: Number(e.body?.currentVersion), draft: e.body?.draft ?? null });
    const missing = Array.isArray(e?.body?.missingLabels) ? `: ${e.body.missingLabels.slice(0, 5).join("، ")}` : "";
    //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — **ما ينقص يُعلَّم بالأحمر ويُنزَل إليه**، لا رسالةٌ وحدها (`draft_incomplete` و`answer_incomplete_fields` يحملان المفاتيح).
    if (Array.isArray(e?.body?.missing) && e.body.missing.length) markMissing(e.body.missing.filter((k: unknown): k is string => typeof k === "string"));
    toast({ title: "Bionic AI", description: `${e?.message ?? "تعذّر الطلب"}${missing}${Array.isArray(e?.body?.missing) && e.body.missing.length ? " — مُعلَّمةٌ بالأحمر في الاستمارة" : ""}`, variant: "destructive" });
    refreshDraft();
  };
  /** الإلزاميُّ الناقص قبل Bionic AI — بقاعدة الخادم نفسِها (`parseExamV2`): يُعلَّم ويُنزَل إليه ولا يُرسَل طلبٌ يُردّ. */
  //  **بقاعدة بوّابة الخادم حرفاً** (`examV2Missing` على الاستمارة — `agentGateFor`)، لا أشدَّ منها: قيمةٌ غيرُ صالحة يحكم فيها الخادمُ والتوقيع.
  const aiPrecheck = (): boolean => {
    if (!isExamV2(assessment)) return true;
    //  §4.iv (طلبُ المالك ٢٠٢٦-١٢-٠٥) — **العلامةُ الطارئة قبل الإلزام**: نصُّ الإحالة لا «ينقص ٢٤» — ولا خطّةَ علاجية لها (البوّابةُ في الخادم كذلك).
    const emergency = emergencyHits(assessment);
    if (emergency.length) {
      toast({ title: "علامةٌ طارئة — لا خطّة علاجية", description: emergencyGateReason(emergency), variant: "destructive" });
      return false;
    }
    const missing = examV2Missing(assessment, form.diagnosis);
    if (!missing.length) return true;
    markMissing(missing);
    toast({ title: "أكمل قبل Bionic AI", description: missingToast(missing, (assessment as PhysioExamV2).core?.group), variant: "destructive" });
    return false;
  };
  const startAi = async () => {
    if (!aiPrecheck()) return;
    setAiBusy(true);
    try {
      const d = await flushDraft(true);
      if (!d) throw Object.assign(new Error("تعذّر حفظ الاستمارة قبل Bionic AI — حاول ثانيةً"), { code: null });
      await opusPost(`/api/physio/exam-drafts/${d.id}/opus`, { baseVersion: d.version });
      toast({ title: "بدأ Bionic AI", description: "يعمل في الخادم — يسألك هنا إن احتاج. تستطيع إغلاق الاستمارة والعودة إليها." });
      refreshDraft();
    } catch (e: any) { aiErr(e); } finally { setAiBusy(false); }
  };
  const continueAi = async (answers: { id: string; answer: string }[]) => {
    if (!aiPrecheck()) return;
    setAiBusy(true);
    try {
      const d = await flushDraft(true);
      if (!d) throw Object.assign(new Error("تعذّر حفظ الاستمارة — حاول ثانيةً"), { code: null });
      await opusPost(`/api/physio/exam-drafts/${d.id}/opus/continue`, { baseVersion: d.version, answers });
      toast({ title: "أُرسلت الأجوبة — يكمل Bionic AI" });
      refreshDraft();
    } catch (e: any) { aiErr(e); } finally { setAiBusy(false); }
  };
  //  §4.im — **مرفقاتٌ لـ Bionic AI**: تُحفظ المسوّدةُ أوّلاً (تُنشأ إن لم تكن)، والصورةُ تُضغط في المتصفّح كمستندات المريض.
  const uploadAttachment = async (file: File, kind: string) => {
    setAiBusy(true);
    try {
      const d = await flushDraft(true);
      if (!d) throw Object.assign(new Error("تعذّر حفظ الاستمارة قبل الرفع — حاول ثانيةً"), { code: null });
      const fd = new FormData();
      fd.append("file", await compressImageForUpload(file));
      fd.append("kind", kind);
      const res = await fetch(`/api/physio/exam-drafts/${d.id}/attachments`, { method: "POST", credentials: "include", body: fd });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw Object.assign(new Error(json?.error || "تعذّر رفع الملفّ"), { code: json?.code ?? null, body: json });
      toast({ title: "أُرفق الملفّ", description: "يقرؤه Bionic AI مع المعاينة، وحُفظ في مستندات المريض." });
      refreshDraft();
    } catch (e: any) { aiErr(e); } finally { setAiBusy(false); }
  };
  const removeAttachment = async (attId: number) => {
    const id = draftRef.current?.id ?? draftQ.data?.draft?.id;
    if (!id) return;
    setAiBusy(true);
    try { await opusPost(`/api/physio/exam-drafts/${id}/attachments/${attId}/remove`, {}); toast({ title: "أُزيل المرفق من المعاينة", description: "يبقى في مستندات المريض." }); refreshDraft(); }
    catch (e: any) { aiErr(e); } finally { setAiBusy(false); }
  };
  const cancelAi = async (jobId: number) => {
    setAiBusy(true);
    try { await opusPost(`/api/physio/opus-jobs/${jobId}/cancel`, {}); toast({ title: "أُوقف Bionic AI — الاستمارةُ كما هي" }); refreshDraft(); }
    catch (e: any) { aiErr(e); } finally { setAiBusy(false); }
  };
  const discardDraft = async () => {
    const id = draftRef.current?.id ?? draftQ.data?.draft?.id;
    if (!id) return;
    try {
      await opusPost(`/api/physio/exam-drafts/${id}/discard`, {});
      toast({ title: "تُجوهلت المسوّدة", description: "افتح «معاينة جديدة» لتبدأ من جديد." });
      refreshDraft();
      draftRef.current = null; lastSavedRef.current = payloadStr;
      onOpenChange(false);
    } catch (e: any) { aiErr(e); }
  };
  //  ينقل إلى الخانة بمفتاحها — وخانةُ الوحدة قبل اختيار المجموعة لا تُرسم بعد: يُنزَل إلى «مجموعة التشخيص» ويُقال ذلك (كان يرجع صامتاً).
  const jumpToField = (key: string) => {
    void focusExamField(key).then((r) => {
      if (r === "group") toast({ title: "اختر مجموعة التشخيص أوّلاً", description: "هذه الخانةُ تظهر في الاستمارة بعد اختيار المجموعة." });
    });
  };
  /** **يعلّم الناقصَ بالأحمر وينزل إلى أوّله** — مع ما بقي معلَّماً قبله (لا يمحوه). */
  //  `focus` — الخانةُ التي ضُغط اسمُها تحديداً (لا أوّلُ أحمر في الشاشة)؛ وبلاها أوّلُ أحمر ظاهر، وإن لم يُرسم شيءٌ منها بعد (خانةُ وحدةٍ قبل اختيار المجموعة)
  //  فالقفزُ إلى أوّلها يقول «اختر مجموعة التشخيص أوّلاً» ولا يرجع صامتاً.
  const markMissing = (keys: readonly string[], focus?: string) => {
    if (!keys.length) return;
    setAssessMissing((m) => unionMarks(m, keys));
    setTimeout(() => {
      if (focus) { jumpToField(focus); return; }
      void revealFirstMissing(examRoot()).then((ok) => { if (!ok) jumpToField(keys[0]); });
    }, 50);
  };
  const draftState = draftOn ? draftQ.data : undefined;
  const askedKeys = askedFieldsOf(draftState);
  //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — **توقّف Bionic AI يطلب خاناتٍ** (`exam_confirmation_needed`): تُعلَّم بالأحمر حين تُفتح الاستمارة (والزرُّ في بطاقته ينزل إليها).
  const failedFieldsSig = draftState?.job?.status === "failed" ? `${draftState.job.id}:${(draftState.job.errorFields ?? []).join(",")}` : "";
  //  ما زال فارغاً ولم يُعلَّم «غير معروف» وحده — ما مُلئ بعد توقّفه لا يُعاد أحمر.
  const stillOpenFields = (keys: readonly string[]) => {
    const unk = examUnknownSet(assessment);
    return keys.filter((k) => !unk.has(k) && (k === "core.group" ? !(assessment as PhysioExamV2)?.core?.group : (() => { const v = valueAtKey(assessment, k); return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0); })()));
  };
  useEffect(() => {
    if (!open) return;
    const f = draftState?.job?.status === "failed" ? stillOpenFields(draftState.job.errorFields ?? []) : [];
    if (f.length) setAssessMissing((m) => unionMarks(m, f));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failedFieldsSig, open]);

  // ══ §4.hf — **زرُّ Bionic AI في آخر الاستمارة وقسمُه تحته** ═══════════════════════════════════════════════════════════
  //  الاستمارةُ الأولى كما كانت، وفي آخرها «استعن بـ Bionic AI لكتابة الخطة العلاجية»: مَن يحقّ له يفتح القسمَ (فتصير المسوّدةُ الثالثة وتحمل الأولى كاملةً)،
  //  وغيرُه يطلب اعتمادَ المسؤول لهذه المسوّدة. والقسمُ يُغلق قبل أيّ وظيفة وحده (بعدها لا تُوقَّع بالأولى — ٤٠٩ `draft_ai_changed`).
  const aiOpen = physioMode && !isEdit && assessIsV2;
  const aiGateShown = physioMode && !isEdit && draftOn && Boolean(draftState?.canEdit || !draftState?.draft);
  const aiAccess = draftState?.aiAccess;
  const aiCanClose = aiOpen && !draftState?.job;
  //  §4.hf (المراجعة) — القسمُ يبقى مفتوحاً ولو استُعمل الاعتماد: وظيفتُه تكمل بأجوبته (`continues`) أو اقترحت فيُتبنّى بالتوقيع.
  const aiKeepOpen = aiOpen && Boolean(draftState?.job && (aiAccess?.continues || draftState.job.status === "succeeded"));
  //  إغلاقُ القسم يمحو ورقة السلامة من المسوّدة — يُسأل قبله؛ والتوقيعُ بلا Bionic AI وطلبُه معلَّقٌ أو معتمَد يُسقطه — يُسأل قبله.
  const [aiCloseAsk, setAiCloseAsk] = useState(false);
  //  §4.hf (التكملة) — «وقّع بلا Bionic AI» من نافذة الناقص: يُغلق القسمَ ثمّ يوقّع بالأولى حين تصل الحالةُ الجديدة.
  const [aiIncompleteAsk, setAiIncompleteAsk] = useState<{ count: number; error: string | null } | null>(null);
  const signAfterCloseRef = useRef(false);
  //  «أكمل الخانات» وحده ينزل إلى أوّل ناقص بعد إغلاق النافذة (لا «أغلق القسم ووقّع» — يفتح لوحةَ المفاتيح والحفظُ جارٍ).
  const fillAfterCloseRef = useRef(false);
  const [aiLapseAsk, setAiLapseAsk] = useState(false);
  const aiLapseOkRef = useRef(false);
  const openAiSection = () => {
    markTouched();
    const stash = aiStashRef.current;
    const { form: _f, version: _v, ...v1Fields } = pickV1(assessment) as unknown as Record<string, unknown>;
    const next = withCurrentSheetRev((stash ? { ...stash, ...v1Fields, carriesV1: true } : upgradeV1ToV3(assessment)) as PhysioExamV2);
    setAssessment(next as unknown as PhysioInitialAssessment);
    //  ما ملأته الأولى في الورقة يُعلَّم «من الاستمارة» ليؤكّده الفاحص (لا يُكتب مرّتين فيتناقض).
    if (!stash) {
      const carried = V1_CARRIED_CORE_KEYS.filter((k) => next.core?.[k] !== null && next.core?.[k] !== undefined);
      if (carried.length) setV2Prefilled((p) => Array.from(new Set([...p, ...carried])));
    }
    setAssessMissing([]);
    setTimeout(() => document.querySelector('[role="dialog"] [data-testid="exam-ai-section"]')?.scrollIntoView({ block: "start", behavior: "smooth" }), 80);
  };
  const closeAiSection = () => {
    if (!aiCanClose) return;
    setAiCloseAsk(false);
    markTouched();
    aiStashRef.current = assessment as PhysioExamV2;
    setAssessment(pickV1(assessment));
    setAssessMissing([]);
    redFlagsBulkNoRef.current = false;
  };
  useEffect(() => {
    if (!signAfterCloseRef.current || aiOpen) return;
    signAfterCloseRef.current = false;
    //  اختار التوقيعَ بلا Bionic AI صراحةً — فلا تُسأل ثانيةً عن إسقاط الطلب.
    aiLapseOkRef.current = true;
    submitRef.current?.();
  }, [aiOpen, assessment]);
  const requestAi = async (note: string) => {
    try {
      const d = await flushDraft(true);
      if (!d) throw Object.assign(new Error("تعذّر حفظ الاستمارة قبل طلب الاعتماد — حاول ثانيةً"), { code: null });
      await requestAiAccess({ draftId: d.id }, note);
      toast({ title: "أُرسل طلبُ الاعتماد إلى المسؤول", description: "تستطيع الخروج والعودة — حين يعتمده يُفتح قسمُ Bionic AI في هذه المعاينة." });
    } catch (e: any) {
      toast({ title: "Bionic AI", description: e?.message ?? "تعذّر الطلب", variant: "destructive" });
    } finally { refreshDraft(); }
  };
  const withdrawAi = async (id: number) => {
    try { await withdrawAiAccess(id); toast({ title: "سُحب الطلب" }); }
    catch (e: any) { toast({ title: "Bionic AI", description: e?.message ?? "تعذّر السحب", variant: "destructive" }); }
    finally { refreshDraft(); }
  };
  const aiGapsText = aiOpen ? anyAssessmentGapsText(assessment, form.diagnosis) : null;

  const save = useMutation({
    mutationFn: async () => {
      //  §4.he — التوقيعُ من المسوّدة: يُحفظ ما لم يُحفظ ثمّ يُرسَل رقمُها ونسختُها (فلا يُوقَّع فوق تعديلٍ من جهازٍ آخر).
      //  المراجعة (مانع) — **الحفظُ فشل ⟵ لا توقيع**: بلا رقمٍ ونسخةٍ طازجين كان الجسمُ يُرسَل بلا المسوّدة فيسلك الخادمُ الطريقَ القديم ويُغلقها
      //  «حلّ محلَّها» (ومع `draft_closed` تُغلق النافذةُ والتوقيعُ ماضٍ). والحكمُ بما أعاده الحفظُ نفسُه ومرجعِ التعارض، لا بحال العرض.
      const draftMode = Boolean(draftOn && !isEdit && (draftRef.current || draftQ.data?.draft || worthDraftRef.current || draftConflictRef.current));
      let fromDraft: { id: number; version: number } | null = null;
      if (draftMode) {
        fromDraft = await flushDraft(true);
        if (!fromDraft || draftConflictRef.current) {
          const why = flushFailRef.current;
          throw Object.assign(new Error(why === "conflict" ? "عُدّلت المعاينة من جهازٍ آخر — اختر النسخة أوّلاً؛ لم يُوقَّع شيء"
            : why === "closed" ? "أُغلقت مسوّدةُ هذه المعاينة؛ لم يُوقَّع شيء"
            : "تعذّر حفظ المسوّدة؛ لم يُوقَّع شيء — تحقّق من الاتصال ثمّ وقّع ثانيةً"),
          { code: why === "conflict" ? "draft_version_changed" : why === "closed" ? "draft_flush_closed" : "draft_flush_failed" });
        }
      }
      const res = await fetch(
        isEdit ? `/api/medical/exams/${exam!.id}` : `/api/medical/patients/${patientId}/exams`,
        {
          method: isEdit ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          //  ══ **بلا حقلٍ تجاريّ واحد** ═══════════════════════════════════
          //  لا سعرَ، لا خصمَ، لا خبيرَ، لا قرارَ شراء. الحمولةُ سريريةٌ محضة
          //  — والخادمُ يتجاهل أيَّ شيءٍ تجاريّ يصله على هذه النقطة أصلاً،
          //  فهذا ليس اعتماداً على حسن نية الشاشة وحدها.
          body: JSON.stringify({
            caseType: specialty,
            ...form,
            prescription: rx,
            // إلزاميٌّ على الإنشاء وحده — التعديل (PATCH) لا يقرأه أصلاً.
            ...(isEdit ? {} : { idempotencyKey: newExamIdempotencyKeyRef.current }),
            //  §4.hd — **النسخةُ التي فُتح عليها التعديل**: أجوبةُ Bionic AI تكتب في المعاينة نسخاً، فلا يمحوها تعديلٌ فُتح قبلها (٤٠٩).
            ...(isEdit && (baseOverride?.version ?? exam?.version) ? { baseVersion: baseOverride?.version ?? exam!.version } : {}),
            ...(physioMode && redFlagsBulkNoRef.current ? { redFlagsBulkNo: true } : {}),
            ...(fromDraft ? { draftId: fromDraft.id, draftVersion: fromDraft.version } : {}),
            //  **هويّةُ الجهاز** — تصل الخادمَ حين تُعرَف، ويحكم هو تحت القفل.
            ...(isEdit || resolvedEpisode === null ? {} : { deviceEpisodeId: resolvedEpisode }),
            //  **التقييمُ الأوّليّ** (§4.da) — سريريٌّ محض، يُفحَص في الخادم ويُختَم مع المعاينة.
            ...(physioMode ? { assessment } : {}),
            //  **وما عدّله من حقول الاستعلامات على الاستمارة** (§4.cq، ٢ب) — إداريٌّ لا تجاريّ: الخادمُ يقارنه بالملفّ
            //  فيكتب ما تغيّر وحده ويدقّقه باسم الطبيب، و«المطلوب» قبل المال والتصنيع وحدهما.
            ...(onSheetForm && sheetVals && sheetSource ? { sheet: sheetVals } : {}),
            ...(sheetMode && specialty === "prosthetic" && requestedOverride && requestedOverride.length > 0
              && requestedOverride.join(",") !== (baseRequestedItems ?? []).join(",")
              ? { requestedItems: requestedOverride } : {}),
            //  **ونيّةُ تصحيح النوع صريحة** (٤.y): بلا هذه الراية يبقى معرّفُ
            //  خيطٍ آخر بائتاً ٤٠٩ كما كان — فلا تتغيّر دلالةُ أيّ طلبٍ آخر.
            ...(retypeRequested ? { retypeDeviceEpisode: true } : {}),
            ...(crossDecisionRef.current
              ? { crossRetireDecision: crossDecisionRef.current, crossRetireEpisodeIds: crossEpisodeIdsRef.current }
              : {}),
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const err: any = new Error(body?.error || "تعذّر حفظ المعاينة");
        err.code = body?.code ?? null;
        err.dropLabel = body?.dropLabel ?? null;
        err.episodeIds = Array.isArray(body?.episodeIds) ? body.episodeIds : [];
        err.missing = Array.isArray(body?.missing) ? body.missing : [];
        err.status = res.status;
        throw err;
      }
      return res.json();
    },
    onSuccess: (saved: any) => {
      queryClient.invalidateQueries({ queryKey: [`/api/medical/patients/${patientId}/exams`] });
      queryClient.invalidateQueries({ queryKey: ["/api/medical/pending"] });
      // The patient just left the doctor's queue — refresh it wherever it shows.
      queryClient.invalidateQueries({ queryKey: ["/api/medical/worklist"] });
      // The prescription just rewrote the patient's case details.
      queryClient.invalidateQueries({ queryKey: ["/api/patients/:id", patientId, "cases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients/registry"] });
      // The prescription also rewrites the PATIENT row itself (isAmputee /
      // isMedicalSupport), and those flags gate the manufacturing card and the
      // «تخصيص» service type. Without this the page keeps rendering the
      // pre-decision shape until a manual reload.
      queryClient.invalidateQueries({ queryKey: [api.patients.get.path, patientId] });
      queryClient.invalidateQueries({ queryKey: [api.patients.list.path] });
      // Signing an exam can open a fresh sale follow-up awaiting reception's
      // commercial completion (device specialties, first order) or move the
      // device episode from «بانتظار الفحص» to «تم الفحص» — so reception's
      // patient card and the episode list must not sit on stale data until a
      // manual refresh.
      queryClient.invalidateQueries({ queryKey: [`/api/followups/patient/${patientId}`] });
      queryClient.invalidateQueries({ queryKey: [`/api/patients/${patientId}/device-episodes`] });
      //  §4.he — المسوّدةُ وُقّعت: تخرج من «متابعة المعاينة» و«معايناتي».
      if (saved?.draft) { draftRef.current = null; lastSavedRef.current = payloadStr; refreshDraft(); }
      //  **علامةٌ حمراء** (§4.gz) ⟵ النافذةُ لا تُغلق: خطوةُ «أرسل للاعتماد» بملاحظة الفاحص تحت الإجراء العاجل — لا تُنسى الخطوة.
      const withFlags = redFlagsOf(saved?.assessment).length > 0 && Number.isFinite(Number(saved?.id));
      if (withFlags) setRfStep({ examId: Number(saved.id), assessment: saved.assessment });
      else onOpenChange(false);
      toast({
        title: isEdit ? "حُفظ التعديل والنسخة السابقة محفوظة" : "حُفظت المعاينة ووُقّعت باسمك",
        // The server could not retire the superseded case (it already carries a
        // work order or tagged payments) — the doctor has to know both are open.
        description: [saved?.draft ? signedAgentToast(saved.agent, saved.agentReason) : null,
          saved?.switchNote, saved?.sheetNote, physioGapsRef.current && `تنبيه — ${physioGapsRef.current}، ويمكنك إكمالها بتعديل المعاينة متى شئت`]
          .filter(Boolean).join(" — ") || undefined,
      });
      if (!withFlags) onDone?.();
    },
    onError: (err: any) => {
      //  §4.he — أخطاءُ التوقيع من المسوّدة: نسخةٌ أحدث من جهازٍ آخر، أو ضُغط زرُّ Bionic AI أثناء التوقيع، أو أُغلقت المسوّدة.
      if (err?.code === "draft_version_changed") {
        refreshDraft();
        toast({ title: "عُدّلت المعاينة من جهازٍ آخر", description: "اختر النسخة في أعلى الاستمارة ثمّ وقّع ثانيةً — لم يُحفظ شيء.", variant: "destructive" });
        return;
      }
      if (err?.code === "draft_ai_changed") {
        refreshDraft();
        toast({ title: "طُلب Bionic AI أثناء التوقيع", description: "لم تُحفظ المعاينة — راجع حالَ Bionic AI أسفل الاستمارة ثمّ وقّع ثانيةً.", variant: "destructive" });
        return;
      }
      if (err?.code === "draft_flush_failed") {
        toast({ title: "لم يُوقَّع شيء", description: err.message, variant: "destructive" });
        return;
      }
      //  الحفظُ نفسُه أغلق النافذةَ وقال إنّ المسوّدة أُغلقت — يُقال إنّ التوقيعَ لم يقع.
      if (err?.code === "draft_flush_closed") {
        toast({ title: "لم يُوقَّع شيء", description: err.message, variant: "destructive" });
        return;
      }
      if (err?.code === "open_draft_exists") {
        refreshDraft();
        toast({ title: "لك مسوّدةٌ لم تُوقَّع لهذا المريض", description: err.message, variant: "destructive" });
        return;
      }
      if (err?.code === "draft_closed" || err?.code === "draft_invalid") {
        refreshDraft();
        toast({ title: "أُغلقت مسوّدةُ هذه المعاينة", description: err.message, variant: "destructive" });
        onOpenChange(false);
        return;
      }
      //  §4.hd — عُدّلت المعاينةُ بعد فتح النافذة (جوابٌ لـ Bionic AI أو تعديلٌ آخر): لا يُحفظ فوقها — تُغلق وتُفتح على النسخة الجديدة.
      if (err?.code === "exam_version_changed" || err?.code === "base_version_required") {
        queryClient.invalidateQueries({ queryKey: [`/api/medical/patients/${patientId}/exams`] });
        //  المراجعة: يُجلب الأحدث ويُدمج فوقه ما غيّره الفاحصُ هنا (أجوبةُ Bionic AI تملأ فارغاً فلا تكاد تتعارض)، ثمّ يحفظ ثانيةً بنسخته.
        void (async () => {
          try {
            const r = await fetch(`/api/medical/patients/${patientId}/exams`, { credentials: "include" });
            const list = await r.json();
            const fresh = (Array.isArray(list?.exams) ? list.exams : Array.isArray(list) ? list : []).find((x: any) => x.id === exam?.id);
            if (!fresh || !Number.isInteger(fresh.version)) throw new Error("no fresh exam");
            const opened = readStoredAssessment((baseOverride?.assessment ?? exam?.assessment) as any);
            const latest = readStoredAssessment(fresh.assessment);
            const merged = mergeExamEdit(opened, assessment, latest);
            setAssessment(merged.value as PhysioInitialAssessment);
            setBaseOverride({ version: fresh.version, assessment: fresh.assessment });
            toast({ title: "عُدّلت المعاينة بعد فتحها — دُمج تعديلُك مع الأحدث",
              description: `${merged.added.length ? `أُضيف إليها: ${merged.added.slice(0, 4).join("، ")}${merged.added.length > 4 ? "، …" : ""} — ` : ""}راجع ثمّ اضغط «حفظ» ثانيةً (النسخة ${arDigits(fresh.version)}).` });
          } catch {
            toast({ title: "عُدّلت المعاينة بعد فتحها", description: "أغلق النافذة وافتح «تعديل» من جديد ليظهر الأحدث، ثمّ أعد تعديلك.", variant: "destructive" });
          }
        })();
        return;
      }
      if (err?.code === "cross_retire_decision_required") {
        //  سؤالٌ جديد يُبطل جواباً سابقاً — فالطلباتُ تبدّلت منذ أجاب.
        crossDecisionRef.current = null;
        setCrossPrompt({ dropLabel: err.dropLabel || "القسم السابق", message: err.message, episodeIds: err.episodeIds });
        return;
      }
      //  ══ هويّةُ الجهاز تغيّرت تحت أيدينا ═══════════════════════════════
      //  التباسٌ (فُتح طلبٌ ثانٍ بعد فتح النافذة) أو بياتٌ (وقّعه زميلٌ، أو
      //  أُلغي): تُحدَّث قائمةُ الأجهزة والطابورُ فيرى الطبيبُ الحالَ الجديد
      //  ويختار صراحةً — لا إعادةُ إرسالٍ عمياء.
      if (err?.code === "device_episode_ambiguous" || err?.code === "device_episode_stale") {
        setEpisodeChoice(null);
        queryClient.invalidateQueries({ queryKey: [`/api/medical/patients/${patientId}/exams`] });
        queryClient.invalidateQueries({ queryKey: ["/api/medical/worklist"] });
      }
      if (Array.isArray(err?.missing) && err.missing.length) {
        //  الثانيةُ تسمّي «التشخيص» بين خاناتها (`assessment_incomplete`) — فيُعلَّم في بطاقة النواة.
        if (err.code === "assessment_incomplete" || (err.code === "assessment_invalid" && (isExamV2(assessment) || !err.missing.includes("diagnosis")))) setAssessMissing(err.missing);
        else setSheetMissing(err.missing);
        scrollToFirstMissing();
      }
      //  الناقصُ الكثير لا يُسرد في رسالةٍ تغطّي الشاشة — يُعدّ، وكلُّ خانةٍ معلَّمةٌ بالأحمر.
      toast({ title: "خطأ", description: err.code === "assessment_incomplete" && err.missing?.length > 3 ? missingToast(err.missing.length) : err.message, variant: "destructive" });
      //  جهازٌ مُمرَّرٌ من صفّ القائمة لم يعد ينتظر: النافذةُ لا تملك بديلاً —
      //  تُغلَق ليعيد الطبيبُ الفتحَ من القائمة المحدَّثة، لا زرُّ حفظٍ يفشل ثانيةً.
      //
      //  **وبالهويّة الفعّالة لا المُمرَّرة**: مَن بدّل الاختصاصَ يحلّ جهازَه
      //  من القائمة كأيّ فتحةٍ من صفحة المريض — فله بديلٌ فعلاً، وإغلاقُ
      //  النافذة عليه يرمي معاينةً كتبها للتوّ.
      if (err?.code === "device_episode_stale" && activeFixedEpisode !== null) onOpenChange(false);
    },
  });

  // A prescription alone is a real clinical decision, so it counts as content
  // just as the narrative does — the server applies the same rule.
  const hasNarrative = Object.values(form).some((v) => v.trim().length > 0);
  const hasPrescription = Object.entries(rx).some(([, v]) =>
    Array.isArray(v)
      ? v.some((row: any) => row && Object.values(row).some((x) => x !== "" && x !== 0))
      : typeof v === "string" && v.trim().length > 0,
  );
  const hasContent = hasNarrative || hasPrescription;

  //  **إلى أوّل خانةٍ ناقصة** — على الهاتف ستّون خانة، والرسالةُ وحدها لا تدلّ (مراجعةُ المرحلة الأولى).
  //  §4.hf (التكملة — واقعةُ أمير سداد صباح): **إلى خانةٍ ظاهرة**، وقسمُ Bionic AI أوّلاً حين يكون مفتوحاً (ورقةُ الاستمارة الأولى فوقه تُعلَّم بالمفتاح نفسِه
  //  — «الإحساس» — فكانت الشاشةُ تنزل إلى «تقييم الألم» أعلاه لا إلى الخانة الناقصة في القسم)، والمطويُّ (`<details>`) يُفتح قبل النزول.
  const scrollToFirstMissing = () => {
    //  بعد أن تُرسم العلاماتُ الجديدة — ثمّ أوّلُ خانةٍ ظاهرة (يُفتح المطويُّ فوقها)، في نافذة المعاينة لا في نافذة تأكيدٍ فوقها (`examRoot`).
    setTimeout(() => { void revealFirstMissing(examRoot()); }, 50);
  };
  //  المراجعة: الأسماءُ لا العددُ وحده — أوّلُ أربعةٍ منها ثمّ «…».
  const missingToast = (keys: string[], group?: unknown) => {
    const flags = keys.filter((k) => k.startsWith("redFlags.")).length;
    const names = keys.filter((k) => !k.startsWith("redFlags.")).map((k) => examV2MissingLabel(k, group));
    const list = [...names.slice(0, 4), ...(names.length > 4 ? ["…"] : []), ...(flags ? [`${arDigits(flags)} من العلامات الحمراء`] : [])];
    return `ينقص (${arDigits(keys.length)}): ${list.join("، ")} — مُعلَّمةٌ بالأحمر`;
  };
  //  **ونهايةُ خطوة «أرسل للاعتماد»** — بعد الإرسال أو القرار أو «لاحقاً».
  const finishRfStep = () => { setRfStep(null); onOpenChange(false); onDone?.(); };
  const { data: rfData } = useQuery<{ exams?: { id: number; doctorId?: number | null; redFlagReview?: RedFlagReviewSummary | null; agentGate?: AgentGate | null }[];
    userId?: number | null; canApproveRedFlags?: boolean }>({
    queryKey: [`/api/medical/patients/${patientId}/exams`],
    enabled: open && rfStep !== null,
  });
  const rfRow = rfStep ? rfData?.exams?.find((e) => e.id === rfStep.examId) ?? null : null;

  //  **الاستمارةُ تُفحَص قبل الإرسال بقاعدة الخادم نفسِها** — فلا يُفرَّغ إلزاميٌّ ولا تُكتب قيمةٌ غير صالحة.
  const submit = () => {
    //  §4.hf (المراجعة) — **طلبُ Bionic AI معلَّقٌ أو معتمَد والقسمُ مغلق**: التوقيعُ الآن بالأولى يُسقطه ولا يُستعان به بعده لهذه المعاينة — يُسأل أوّلاً.
    if (physioMode && !isEdit && !aiOpen && !aiLapseOkRef.current && (aiAccess?.verdict === "pending" || aiAccess?.verdict === "approved")) {
      setAiLapseAsk(true);
      return;
    }
    aiLapseOkRef.current = false;
    if (onSheetForm && sheetVals && sheetSource) {
      const chk = prepareSheetEdit(sheetSource, sheetVals);
      if (chk.missing.length) {
        setSheetMissing(chk.missing);
        toast({ title: "تحقّق من الاستمارة", description: chk.message ?? undefined, variant: "destructive" });
        return;
      }
    }
    //  **التقييمُ بقاعدة الخادم نفسِها** — ومعاينةٌ قديمة بلا تقييم تُنقَّح بلا تقييم ما دام فارغاً (القاعدةُ في الخادم كذلك).
    //  **ولا خانةَ إلزامية** (قرارُ المالك ٢٠٢٦-١٠-١٠): القيمةُ غيرُ الصالحة وحدها تمنع، والناقصُ تنبيهٌ يُقال بعد الحفظ.
    physioGapsRef.current = null;
    //  **الثانيةُ إلزامية** (§4.gz): قيمةٌ غيرُ صالحة أو إلزاميٌّ ناقص ⟵ لا إرسال، والناقصُ يُعلَّم ويُسمّى — بقاعدة الخادم نفسِها.
    if (physioMode && isExamV2(assessment)) {
      const r = parseExamV2(assessment, { today, diagnosis: form.diagnosis });
      if (!r.ok || r.missing.length) {
        setAssessMissing(r.missing);
        scrollToFirstMissing();
        //  §4.hf (التكملة) — **القسمُ مفتوحٌ ولم يعمل Bionic AI بعد**: إلزامُه لمن يستعين به وحده، فيُسأل الفاحصُ صراحةً — يكمل الخانات، أو يغلق القسمَ
        //  ويوقّع بالاستمارة الأولى بلا إلزام بضغطةٍ واحدة (كانت الأخصائيّةُ تُعاد إلى الخانات مرّةً بعد مرّة ولا ترى الطريقَ إلى التوقيع بلاه).
        //  والنافذةُ تقول الناقصَ بنفسها — فلا رسالةٌ فوقها تغطّي زرّيها على الهاتف.
        //  الرسالةُ لا تغطّي زرَّي النافذة (على الهاتف كانت تحجب «أكمل الخانات» فلا يبقى إلّا الأحمر).
        if (aiCanClose) { dismissToasts(); setAiIncompleteAsk({ count: r.ok ? r.missing.length : 1, error: r.ok ? null : r.error }); }
        else toast({ title: "المعاينة إلزامية — أكمل الخانات المعلَّمة", description: r.ok ? missingToast(r.missing, r.value.core?.group) : r.error, variant: "destructive" });
        return;
      }
      //  **والعمرُ يطابق الورقة** حين يغيّر الفرقُ سؤالَ سلامة — بقاعدة الخادم نفسِها (`examV2AgeConflict`).
      const ageBad = examV2AgeConflict(r.value.core?.ageYears, sheetVals?.age ?? sheetSource?.age ?? null);
      if (ageBad) {
        setAssessMissing(["core.ageYears"]);
        scrollToFirstMissing();
        toast({ title: "تحقّق من العمر", description: ageBad, variant: "destructive" });
        return;
      }
    } else if (physioMode) {
      const oldWithout = isEdit && !readStoredAssessment(exam?.assessment);
      const r = parseInitialAssessment(assessment);
      const empty = JSON.stringify(assessment) === JSON.stringify(emptyInitialAssessment());
      if (!r.ok && !(oldWithout && empty)) {
        setAssessMissing(r.missing);
        toast({ title: "تحقّق من التقييم الأوّلي", description: r.error, variant: "destructive" });
        return;
      }
      physioGapsRef.current = assessmentGapsText(assessmentGaps(r.ok ? r.value : null, form.diagnosis));
    }
    setSheetMissing([]);
    setAssessMissing([]);
    save.mutate();
  };

  const submitRef = useRef<(() => void) | null>(null);
  submitRef.current = submit;

  const answerCross = (decision: "retire" | "keep") => {
    crossDecisionRef.current = decision;
    crossEpisodeIdsRef.current = crossPrompt?.episodeIds ?? [];
    setCrossPrompt(null);
    save.mutate();
  };

  return (
    <>
    <AlertDialog open={aiLapseAsk} onOpenChange={(o) => { if (!o) setAiLapseAsk(false); }}>
      <AlertDialogContent dir="rtl" data-testid="dialog-exam-ai-lapse">
        <AlertDialogHeader>
          <AlertDialogTitle>{aiAccess?.verdict === "approved" ? "طلبُ Bionic AI معتمَد" : "طلبُ Bionic AI بانتظار الاعتماد"}</AlertDialogTitle>
          <AlertDialogDescription>
            التوقيعُ الآن بلا Bionic AI يُسقط الطلب، ولا يُستعان به بعده لهذه المعاينة.
            {aiAccess?.verdict === "approved" ? " اضغط «استعن بـ Bionic AI لكتابة الخطة العلاجية» أوّلاً ليُفتح القسم." : " تستطيع الخروج والعودة حين يعتمده المسؤول."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel data-testid="button-exam-ai-lapse-back">رجوع</AlertDialogCancel>
          <AlertDialogAction className="bg-red-700 hover:bg-red-800" data-testid="button-exam-ai-lapse-sign"
            onClick={() => { setAiLapseAsk(false); aiLapseOkRef.current = true; submit(); }}>
            وقّع بلا Bionic AI
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={aiIncompleteAsk !== null} onOpenChange={(o) => { if (!o) setAiIncompleteAsk(null); }}>
      <AlertDialogContent dir="rtl" data-testid="dialog-exam-ai-incomplete" onCloseAutoFocus={(e) => { e.preventDefault(); if (fillAfterCloseRef.current) { fillAfterCloseRef.current = false; scrollToFirstMissing(); } }}>
        <AlertDialogHeader>
          <AlertDialogTitle>قسمُ Bionic AI مفتوح — خاناتُه ناقصة</AlertDialogTitle>
          <AlertDialogDescription>
            {aiIncompleteAsk?.error
              ? <>قيمةٌ تحتاج تصحيحاً في قسم Bionic AI: {aiIncompleteAsk.error}.</>
              : <>ينقص {arDigits(aiIncompleteAsk?.count ?? 0)} من خانات قسم Bionic AI (ورقة السلامة والعلامات الحمراء والتشخيص) — وهي إلزاميةٌ لمن يستعين به وحده.</>}
            أكملها لتستعين بـ Bionic AI، أو أغلق القسمَ ووقّع المعاينةَ بالاستمارة كما هي بلا أيّ خانةٍ إلزامية (ما كتبتَه في الاستمارة أعلاه يبقى).
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel data-testid="button-exam-ai-incomplete-fill" onClick={() => { fillAfterCloseRef.current = true; }}>أكمل الخانات</AlertDialogCancel>
          <AlertDialogAction className="bg-red-600 hover:bg-red-700 text-white" data-testid="button-exam-ai-incomplete-sign"
            onClick={() => { setAiIncompleteAsk(null); signAfterCloseRef.current = true; closeAiSection(); }}>
            أغلق القسم ووقّع بلا Bionic AI
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={aiCloseAsk} onOpenChange={(o) => { if (!o) setAiCloseAsk(false); }}>
      <AlertDialogContent dir="rtl" data-testid="dialog-exam-ai-close">
        <AlertDialogHeader>
          <AlertDialogTitle>إغلاقُ قسم Bionic AI</AlertDialogTitle>
          <AlertDialogDescription>
            ستُمحى أجوبةُ ورقة السلامة والتشخيصُ المكتوب فيها من المسوّدة (ما كتبتَه في الاستمارة أعلاه يبقى). وتوقّع المعاينةَ بلا Bionic AI.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel data-testid="button-exam-ai-close-back">رجوع</AlertDialogCancel>
          <AlertDialogAction data-testid="button-exam-ai-close-confirm" onClick={closeAiSection}>أغلق القسم</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={crossPrompt !== null} onOpenChange={(o) => { if (!o) setCrossPrompt(null); }}>
      <AlertDialogContent dir="rtl" data-testid="dialog-cross-retire">
        <AlertDialogHeader>
          <AlertDialogTitle>هل كان تسجيلُ «{crossPrompt?.dropLabel}» خطأً؟</AlertDialogTitle>
          <AlertDialogDescription>
            على ملف المريض طلبُ {crossPrompt?.dropLabel} ينتظر معاينته. إن كان تسجيلُه خطأً من الاستعلامات
            يُلغى هذا القسم وطلبُه، وإن كان المريضُ يحتاج القسمين يبقيان معاً ويبقى الطلبُ ينتظر طبيبَه.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel>رجوع</AlertDialogCancel>
          <Button variant="outline" onClick={() => answerCross("keep")} data-testid="button-cross-keep">
            لا، المريض يحتاج القسمين
          </Button>
          <AlertDialogAction onClick={() => answerCross("retire")} data-testid="button-cross-retire">
            نعم، ألغِه
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open={open} onOpenChange={(o) => { if (!o && rfStep !== null) finishRfStep(); else if (!o) closeWithDraft(); else onOpenChange(o); }}>
      {/*  §4.hf — عمودُ الشبكة لا يتّسع لأعرض محتوى (جدولُ الوظائف في الأولى كان يمدّه ٢١ نقطة على الهاتف فينزاح المحتوى). */}
      <DialogContent className={`${onSheetForm ? "sm:max-w-4xl overflow-x-hidden grid-cols-[minmax(0,1fr)]" : "sm:max-w-[620px]"} max-h-[92vh] overflow-y-auto`} dir="rtl" data-exam-dialog="1">
        {rfStep !== null ? (
          //  ══ **«أرسل للاعتماد» داخل المعاينة** — المعاينةُ حُفظت، والإجراءُ العاجل لا ينتظر؛ هنا الملاحظةُ والإرسال ══
          <>
            <DialogHeader>
              <DialogTitle className="text-red-800 flex items-center gap-2 pr-10" data-testid="exam-rf-step-title">حُفظت المعاينة — فيها علامةٌ حمراء</DialogTitle>
              <p className="text-sm text-muted-foreground text-right">
                {emergencyHits(rfStep.assessment).length > 0
                  ? "علامةٌ طارئة: أحِل المريضَ الآن ووثّق الإحالةَ هنا — لا خطّةَ علاجية لهذه المعاينة."
                  : "نفّذ الإجراءَ العاجل الآن ولا تنتظر. ولا يكتب Bionic AI خطّةً قبل أن يعتمدها المسؤول أو المشرف العام بملاحظته."}
              </p>
            </DialogHeader>
            <div data-testid="exam-rf-step">
              {rfData ? (
                <RedFlagReviewBox examId={rfStep.examId} patientId={patientId} assessment={rfStep.assessment}
                  review={rfRow?.redFlagReview ?? null}
                  gate={rfRow?.agentGate ?? agentGateFor({ assessment: rfStep.assessment, diagnosis: form.diagnosis, cancelled: false, review: rfRow?.redFlagReview ?? null })}
                  examinerId={rfRow?.doctorId ?? null}
                  isAuthor={rfRow ? rfRow.doctorId != null && rfRow.doctorId === rfData.userId : !isEdit}
                  canApprove={Boolean(rfData.canApproveRedFlags)} onDone={finishRfStep} />
              ) : <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>}
            </div>
            <DialogFooter className="gap-2 mt-2">
              <Button variant="outline" onClick={finishRfStep} data-testid="button-rf-step-later">لاحقاً — من بطاقة المعاينة</Button>
            </DialogFooter>
          </>
        ) : (
        <>
        <DialogHeader>
          <DialogTitle className="text-primary flex items-center gap-2">
            <Stethoscope className="w-5 h-5" />
            {isEdit ? `تعديل المعاينة${exam?.version ? ` — النسخة ${exam.version}` : ""}` : "معاينة طبية جديدة"}
          </DialogTitle>
          {patientName && (
            <p className="text-sm text-muted-foreground text-right">{patientName}</p>
          )}
          {/*  §4.he — حالُ Bionic AI في رأس الاستمارة (الطويلة): ضغطةٌ تنزل إلى بطاقته. */}
          {draftOn && aiOpen && draftState?.job && (
            <button type="button" className="self-start inline-flex items-center gap-1 rounded-full border border-violet-300 bg-violet-50 px-2.5 py-0.5 text-xs text-violet-900"
              onClick={() => document.querySelector('[role="dialog"] [data-testid="draft-ai-card"]')?.scrollIntoView({ block: "start", behavior: "smooth" })}
              data-testid="exam-ai-status-chip">
              Bionic AI: {draftJobStatusLabel(draftState.job)}{draftState.stale ? " · عدّلتَ بعده" : ""} ↓
            </button>
          )}
        </DialogHeader>

        <div className="space-y-3 mt-2"
          onChangeCapture={markTouched}
          onClickCapture={(e) => { if ((e.target as HTMLElement).closest?.("button, input, select, textarea, label")) markTouched(); }}>
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-900 flex gap-2">
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {isEdit
                ? "سيُحفظ النصّ الحالي كنسخة سابقة يمكن الاطّلاع عليها، ولن يُمحى. لا شيء يضيع."
                : "تُحفظ المعاينة موقّعة باسمك. يمكنك تعديلها لاحقاً، وكل نسخة سابقة تبقى محفوظة ومرئية."}
            </span>
          </div>

          {/* ══ §4.he — المسوّدة: مِن أين تُكمل، ونسخةٌ أحدث من جهازٍ آخر، وحالُ الحفظ ══ */}
          {draftOn && resumedFrom && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 flex flex-wrap items-center gap-2" data-testid="exam-draft-resumed">
              <span className="min-w-0 flex-1">تُكمل معاينةً لم تُوقَّع بدأها <b>{resumedFrom.authorName}</b> — آخرُ حفظ {formatTimeIraq(resumedFrom.updatedAt)}.</span>
              {draftQ.data?.canDiscard && (
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-slate-700" onClick={() => void discardDraft()} data-testid="button-exam-draft-discard">
                  تجاهلها وابدأ من جديد
                </Button>
              )}
            </div>
          )}
          {draftOn && draftConflict && (
            <div role="alert" className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs text-amber-950 flex flex-col gap-2" data-testid="exam-draft-conflict">
              <span>عُدّلت هذه المعاينة من جهازٍ آخر بعد أن فتحتَها{draftConflict.draft?.authorName ? ` (بدأها ${draftConflict.draft.authorName})` : ""} — توقّف الحفظُ التلقائيّ حتى تختار:</span>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" className="h-7 text-xs" onClick={() => resolveConflict(true)} data-testid="button-draft-keep-mine">احفظ ما على شاشتي فوقها</Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => resolveConflict(false)} data-testid="button-draft-take-theirs">اعرض النسخةَ الأحدث</Button>
              </div>
            </div>
          )}

          {/*  على الاستمارة يُختار القسمُ من سطر «نوع الإصابة» — والمنتقي يبقى لمَن يحمل العلاجَ الطبيعيَّ أيضاً. */}
          {(!sheetMode || specialties.some((sp) => !isSheetExamType(sp))) && (
          <div className="space-y-2">
            <Label>الاختصاص</Label>
            {/*  **مفتوحٌ دائماً** — ولو وصل جهازٌ بعينه: مَن يفحص المريض هو مَن
                يحدّد اختصاصَه، وتبديلُه يُسقط هويّةَ الجهاز القديم بدل أن
                يُرسلها فتُردّ ٤٠٩. */}
            <Select value={specialty} onValueChange={(v) => setSpecialty(v as MedicalSpecialty)}>
              <SelectTrigger className="bg-white" data-testid="select-exam-specialty">
                <SelectValue placeholder="اختر الاختصاص" />
              </SelectTrigger>
              <SelectContent>
                {specialties.map((s) => (
                  <SelectItem key={s} value={s}>
                    {SPECIALTY_LABELS[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          )}

          {/* ══ أيُّ جهازٍ تُعاين؟ — بهويّته، لا بالتخمين ═══════════════════ */}
          {!isEdit && activeFixedEpisode !== null && deviceLabel && (
            <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2"
              data-testid="note-exam-device-fixed">
              الجهاز: {deviceLabel}
            </p>
          )}
          {/*  بُدّل الاختصاصُ فسقط الجهازُ المُمرَّر — يُقال صراحةً لا يختفي صامتاً.
               **وتقتصر العبارةُ على الربط**: مصيرُ الطلب القديم ليس واحداً —
               خيطٌ وحيدٌ يُسحَب بمنطق التبديل القائم (§4.b) فيُلغى طلبُه
               وتُحذَف حلقتُه السقالية، ومريضٌ يحمل الخيطين يبقى طلبُه معلَّقاً.
               فوعدٌ بأحد المصيرين يكذب في نصف الحالات. */}
          {/*  بُدّل الاختصاصُ على طلبٍ بعينه — **يُصحَّح هو** ولا يُختار غيرُه.
               ويُقال صراحةً كي لا يظنّ الطبيبُ أنه فتح طلباً ثانياً. */}
          {(fixedEpisodeRetype || (listRetype && resolvedEpisode !== null)) && (
            <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2"
              data-testid="note-exam-device-retyped">
              غيّرتَ الاختصاص — المقصود طلب الجهاز نفسه
              {fixedEpisodeRetype
                ? (deviceLabel ? ` (${deviceLabel})` : "")
                : ` (${describeAwaitingEpisode(
                  episodeOptions.find((c) => c.id === resolvedEpisode) ?? episodeOptions[0])})`}
              ، ولن تُربَط هذه المعاينة بأي طلب جهاز آخر.
            </p>
          )}
          {fixedEpisodeDropped && (
            <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2"
              data-testid="note-exam-device-dropped">
              غيّرتَ الاختصاص، فلن تُربَط هذه المعاينة بطلب الجهاز الذي أرسله الاستعلامات
              {deviceLabel ? ` (${deviceLabel})` : ""}.
            </p>
          )}
          {!isEdit && activeFixedEpisode === null && !listRetype && episodeOptions.length === 1 && (
            <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2"
              data-testid="note-exam-device-single">
              الجهاز: {describeAwaitingEpisode(episodeOptions[0])}
            </p>
          )}
          {!isEdit && activeFixedEpisode === null && episodeOptions.length > 1 && (
            <div className="space-y-2">
              <Label>الجهاز المقصود <span className="text-red-500">*</span></Label>
              <Select
                value={episodeChoice === null ? "" : String(episodeChoice)}
                onValueChange={(v) => setEpisodeChoice(Number(v))}
              >
                <SelectTrigger className="bg-white" data-testid="select-exam-device">
                  <SelectValue placeholder="لهذا المريض أكثر من طلب جهاز بانتظار المعاينة — اختر الجهاز" />
                </SelectTrigger>
                <SelectContent>
                  {episodeOptions.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{describeAwaitingEpisode(c)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                لا يُوقَّع بلا تحديد: المعاينةُ تُختَم على جهازٍ بعينه ولا تُنقَل بعدها.
              </p>
            </div>
          )}

          {sheetMode && (sheetVals || (!isEdit && !examsLoading) || (isEdit && editSheetData)
            ? (
              <ExamSheetForm
                specialty={specialty as "prosthetic" | "medical_support"}
                onSpecialty={setSpecialty}
                deviceSpecialties={specialties.filter(isSheetExamType)}
                branchName={(sheetSource?.branchName as string | null) ?? null}
                registeredAt={sheetSource?.registeredAt ? String(sheetSource.registeredAt) : null}
                sheet={sheetVals ?? sheetValuesFrom(null)}
                onSheet={(v) => { setSheetVals(v); setSheetMissing([]); }}
                rx={rx}
                onRx={setRx}
                text={form[EXAM_SHEET_TEXT_KEY]}
                onText={(v) => setForm((p) => ({ ...p, [EXAM_SHEET_TEXT_KEY]: v }))}
                requestedItems={requestedItems}
                onRequestedItems={setRequestedOverride}
                missing={sheetMissing}
              />
            )
            : <p className="text-sm text-muted-foreground" data-testid="exam-sheet-loading">جارٍ تحميل الاستمارة…</p>)}
          {physioMode && (sheetVals || (!isEdit && !examsLoading) || (isEdit && editSheetData)
            ? (
              <PhysioExamSheetForm
                branchName={(sheetSource?.branchName as string | null) ?? null}
                registeredAt={sheetSource?.registeredAt ? String(sheetSource.registeredAt) : null}
                sheet={sheetVals ?? sheetValuesFrom(null)}
                onSheet={(v) => { setSheetVals(v); setSheetMissing([]); }}
                rx={rx}
                onRx={setRx}
                diagnosis={form.diagnosis}
                onDiagnosis={(v) => {
                  setForm((p) => ({ ...p, diagnosis: v }));
                  //  على الاستمارة «التشخيص» هو تشخيصُ الحالة على الملفّ أيضاً (`diseaseType` في الوصفة) — خانةٌ واحدة لا اثنتان.
                  setRx((r) => ({ ...r, diseaseType: v }));
                  setSheetMissing((m) => m.filter((k) => k !== "diagnosis"));
                }}
                notes={form.notes}
                onNotes={(v) => setForm((p) => ({ ...p, notes: v }))}
                assessment={assessment}
                onAssessment={(v) => { setAssessMissing((m) => keepMarksAfterEdit(m, assessment, v, isExamV2(v) ? examV2MissingToSign(v, form.diagnosis) : null, isExamV2(v) ? examUnknownSet(v) : undefined)); setAssessment(v); }}
                lang={assessLang}
                onLang={setAssessLang}
                missing={sheetMissing}
                assessMissing={assessMissing}
                today={today}
                prefilled={v2Prefilled}
                onRedFlagsBulkNo={(stillAccurate = true) => { redFlagsBulkNoRef.current = stillAccurate; }}
                asked={askedKeys}
                aiSeparate={aiOpen}
              />
            )
            : physioMode && <p className="text-sm text-muted-foreground" data-testid="exam-sheet-loading">جارٍ تحميل الاستمارة…</p>)}
          {specialty && !sheetMode && !physioMode && (
            <PrescriptionFields caseType={specialty} value={rx} onChange={setRx} />
          )}

          {prefilled && specialty === "physiotherapy" && !physioMode && (
            <p className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-lg px-3 py-2" data-testid="note-rx-prefilled">
              التشخيص والإصابات أعلاه مملوءة مما سجّله الاستعلامات — أكمل وعدّل ما يلزم، وما توقّعه هو المعتمد على ملف المريض.
            </p>
          )}

          {!sheetMode && !physioMode && EXAM_FIELDS.map((f) => (
            <div key={f.key} className="space-y-2">
              <Label htmlFor={`exam-${f.key}`}>{f.label}</Label>
              <Textarea
                id={`exam-${f.key}`}
                rows={f.key === "notes" ? 2 : 3}
                placeholder={f.placeholder}
                value={form[f.key]}
                onChange={(e) => setForm((p) => ({ ...p, [f.key]: e.target.value }))}
                data-testid={`input-exam-${f.key}`}
              />
            </div>
          ))}
        </div>

        {/* ══ §4.hf — آخرُ الاستمارة: زرُّ Bionic AI وحده (والاستمارةُ فوقه بهيئتها القديمة بلا شيءٍ منه) ══ */}
        {aiGateShown && (
          <div className="mt-3" data-testid="exam-ai-gate">
            <BionicAiGate access={aiAccess} opened={aiOpen} keepOpen={aiKeepOpen} onOpen={openAiSection} onRequest={requestAi} onWithdraw={withdrawAi}
              busy={aiBusy || save.isPending} testIdPrefix="exam-ai-gate"
              hint="يفتح تحته ما يحتاجه Bionic AI ليقيّم الحالة ويكتب الخطة: التشخيص وورقة السلامة والعلامات الحمراء — إلزاميةٌ حين تستعين به وحده." />
          </div>
        )}
        {aiOpen && (
          <section dir="rtl" className="mt-3 rounded-xl border-2 border-violet-300 bg-white p-2 md:p-3 flex flex-col gap-3 min-w-0" data-testid="exam-ai-section">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold text-violet-900">Bionic AI — التشخيص وورقة السلامة</span>
              {aiCanClose && (
                <Button type="button" size="sm" variant="destructive" className="h-9 px-3 text-sm font-bold bg-red-600 hover:bg-red-700 text-white shadow-sm"
                  onClick={() => setAiCloseAsk(true)} disabled={aiBusy || save.isPending}
                  data-testid="button-exam-ai-close">إغلاق القسم — أوقّع بلا Bionic AI</Button>
              )}
            </div>
            <p className="m-0 text-xs text-slate-600">ما كتبتَه في الاستمارة أعلاه يبقى كما هو ويُقرأ معه. وخاناتُ هذا القسم إلزاميةٌ قبل «حفظ وتوقيع» ما دام مفتوحاً.</p>
            {!aiAllowed(aiAccess) && !aiKeepOpen && aiAccess && (
              <p className="m-0 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900" data-testid="exam-ai-no-access">
                لم يعد لك استعمالُ Bionic AI بلا اعتماد — اطلبه من الزرّ أعلاه، أو أغلق القسمَ ووقّع بلاه.
              </p>
            )}
            <div className="rounded-lg border border-slate-300 bg-slate-50 p-2 md:p-3 min-w-0">
              <ExamV2Form value={assessment as PhysioExamV2} onChange={(v) => { setAssessMissing((m) => keepMarksAfterEdit(m, assessment, v, examV2MissingToSign(v, form.diagnosis), examUnknownSet(v))); setAssessment(v); }}
                diagnosis={form.diagnosis}
                onDiagnosis={(v) => { setForm((p) => ({ ...p, diagnosis: v })); setRx((r) => ({ ...r, diseaseType: v })); setSheetMissing((m) => m.filter((k) => k !== "diagnosis")); if (v.trim()) setAssessMissing((m) => m.filter((k) => k !== "diagnosis")); }}
                missing={[...assessMissing, ...(sheetMissing.includes("diagnosis") ? ["diagnosis"] : [])]} today={today} prefilled={v2Prefilled} testIdPrefix="pt-v2"
                onRedFlagsBulkNo={(stillAccurate = true) => { redFlagsBulkNoRef.current = stillAccurate; }}
                diagnosisStarter={sheetVals?.presentingComplaint ?? null} asked={askedKeys}
                safetyTexts={[form.chiefComplaint, form.clinicalFindings, form.notes, ...(draftState?.job?.qa ?? []).flatMap((r) => r.answers.map((x) => x.answer))]} />
            </div>
            {aiGapsText && (
              <div className="m-0 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800" data-testid="exam-ai-gaps">
                <span className="min-w-0">إلزاميّ قبل الحفظ — {aiGapsText}.</span>
                <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 border-red-400 bg-white text-red-800 hover:bg-red-100" data-testid="button-exam-ai-gaps-go"
                  onClick={() => { if (isExamV2(assessment)) markMissing(parseExamV2(assessment, { today, diagnosis: form.diagnosis }).missing); }}>
                  اذهب إلى الناقص
                </Button>
              </div>
            )}
            {(Boolean(draftState?.canEdit || !draftState?.draft) && aiAllowed(aiAccess)) || (draftState?.attachments?.length ?? 0) > 0 ? (
              <AiAttachments items={draftState?.attachments ?? []} busy={aiBusy || save.isPending}
                lockedReason={draftState?.job && isActiveJobStatus(draftState.job.status) && draftState.job.status !== "needs_answers" ? "Bionic AI يعمل الآن — أوقفه أو انتظر حتى ينتهي ثمّ غيّر المرفقات."
                  : !(Boolean(draftState?.canEdit || !draftState?.draft) && aiAllowed(aiAccess)) ? "تغييرُ المرفقات لمن يستعمل Bionic AI في هذه المعاينة." : null}
                onUpload={uploadAttachment} onRemove={removeAttachment} />
            ) : null}
            <div data-testid="exam-draft-ai">
              <DraftAiCard state={draftState} assessment={assessment as PhysioExamV2} busy={aiBusy || save.isPending}
                mayStart={Boolean(draftState?.canEdit || !draftState?.draft) && aiAllowed(aiAccess)}
                onStart={() => void startAi()} onContinue={(a) => void continueAi(a)} onCancel={(id) => void cancelAi(id)} onJumpTo={jumpToField} onMarkMissing={markMissing}
                answers={aiAnswerDrafts} onAnswersChange={setAiAnswerDrafts}
                onToggleUnknown={(k) => { setAssessMissing((m) => m.filter((x) => x !== k)); setAssessment((cur) => {
                  const a0 = cur as PhysioExamV2;
                  const list = Array.isArray(a0.unknownFields) ? a0.unknownFields : [];
                  return { ...a0, unknownFields: list.includes(k) ? list.filter((x) => x !== k) : [...list, k] } as PhysioInitialAssessment;
                }); }} />
            </div>
            <p className="m-0 rounded-md bg-slate-50 border border-slate-200 px-3 py-1.5 text-xs text-slate-800" data-testid="exam-sign-outcome">
              <b>«حفظ وتوقيع»:</b> {signOutcomeLine(draftState, redFlagsOf(assessment).length > 0, emergencyHits(assessment).length > 0)}
            </p>
          </section>
        )}
        {draftOn && physioMode && !isEdit && (
          <span className="mt-2 block text-[11px] text-slate-500" data-testid="exam-draft-save-state" data-kind={saveState.kind}>
            {saveState.kind === "saving" ? "يحفظ المسوّدة…"
              : saveState.kind === "saved" ? `حُفظت مسوّدةً تلقائياً ${formatTimeIraq(saveState.at!)} — تستطيع الخروج والعودة`
                : saveState.kind === "error" ? `لم تُحفظ المسوّدة: ${saveState.error}`
                  : draftRef.current ? "محفوظةٌ مسوّدة — تستطيع الخروج والعودة" : "تُحفظ مسوّدةً تلقائياً حين تبدأ الكتابة"}
          </span>
        )}

        <DialogFooter className="gap-2 mt-4">
          {closeFailed && (
            <div role="alert" className="w-full rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900 flex flex-wrap items-center gap-2" data-testid="exam-draft-close-failed">
              <span>لم تُحفظ آخرُ تعديلاتك: {closeFailed}.</span>
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-red-800" onClick={closeWithoutSaving} data-testid="button-exam-close-without-saving">أغلق دون حفظ</Button>
            </div>
          )}
          <Button variant="outline" onClick={() => void closeWithDraft()} disabled={closing} data-testid="button-close-medical-exam">
            {draftOn && (draftRef.current || worthDraft) ? "خروج — تُحفظ مسوّدةً" : "إلغاء"}
          </Button>
          <Button
            onClick={submit}
            disabled={!specialty || !(hasContent || physioMode) || save.isPending || needsEpisodeChoice || candidatesLoading}
            data-testid="button-save-medical-exam"
          >
            {save.isPending ? "جارٍ الحفظ…" : isEdit ? "حفظ التعديل" : "حفظ وتوقيع"}
          </Button>
        </DialogFooter>
        </>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}

/**
 * §4.hd (المراجعة) — **دمجُ تعديل الفاحص فوق نسخةٍ أحدث**: ما غيّره في النافذة (عن النسخة التي فُتحت) يُكتب فوق الأحدث، وما لم يمسّه يبقى كما في الأحدث
 * (ومنه ما أضافته أجوبةُ Bionic AI). يعيد الدمجَ وأسماءَ ما أُضيف في الأحدث ولم يمسّه الفاحص.
 */
export function mergeExamEdit(opened: unknown, mine: unknown, latest: unknown): { value: unknown; added: string[] } {
  if (!latest || typeof latest !== "object") return { value: mine, added: [] };
  const o = (opened ?? {}) as Record<string, any>; const m = (mine ?? {}) as Record<string, any>; const l = latest as Record<string, any>;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const out: Record<string, any> = { ...l };
  const added: string[] = [];
  for (const part of ["core", "module", "redFlags"] as const) {
    const res: Record<string, any> = { ...(l[part] ?? {}) };
    const keys = new Set([...Object.keys(o[part] ?? {}), ...Object.keys(m[part] ?? {}), ...Object.keys(l[part] ?? {})]);
    keys.forEach((k) => {
      if (!same(o[part]?.[k], m[part]?.[k])) res[k] = m[part]?.[k];
      else if (!same(o[part]?.[k], l[part]?.[k])) added.push(part === "redFlags" ? "علامةٌ حمراء" : examV2MissingLabel(`${part}.${k}`, l.core?.group));
    });
    out[part] = res;
  }
  for (const k of Object.keys(m)) {
    if (k === "core" || k === "module" || k === "redFlags" || k === "fieldSources") continue;
    if (!same(o[k], m[k])) out[k] = m[k];
  }
  return { value: out, added: Array.from(new Set(added)) };
}
