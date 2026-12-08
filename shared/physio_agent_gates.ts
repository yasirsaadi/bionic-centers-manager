// **البوّاباتُ الحتمية بعد Opus** (§4.ha — قرارُ المالك: «بوّاباتٌ حتمية في الشيفرة بعد النموذج») — دالّةٌ صرفة بلا قاعدة بيانات.
//
// النموذجُ يقترح، والشيفرةُ تحكم: الجهازُ الممنوعُ بالمعاينة أو بقرار المعتمِد يُحذف بسببه، وغيرُ المتوفّر في الفرع يُحذف، وفي وضع المكتبة
// **الخطّةُ تُبنى من البروتوكول نفسِه** (`buildLibraryPlan` — مراحلُه وتمارينُه وإعداداتُ أجهزته)، وما يختاره النموذجُ داخلَ حدوده وحدها
// (العددُ حتى سقفه بالتمديد المكتوب، والدقائقُ والتواترُ لا فوقه، وأجهزتُه وحدها، والتمارينُ بطاقاتٌ معتمَدة بأرقامها). والبرنامجُ ليس في
// الكتالوج ⟵ يُحذف، والقيمةُ الاحتياطية خارجَ نطاق الشركة أو بلا مصدرٍ فُتح ⟵ **تُحذف ولا تُقصّ**. وكلُّ حذفٍ أو قصٍّ سطرٌ في السجلّ يراه المعتمِد.
import { applyExerciseDose, type StructuredDoseFields } from "./physio_exercise_dose";
import { snapLineKey, variantOf } from "./physio_device_variant"; // §4.is
import { toEnglishDigits } from "./digits";
import { staleChangeReasonAr, staleCleanupApplies, stripStaleVisitPhases } from "./physio_stale_visits"; // §4.iv
import { btlModelById, btlModelsFor, unitAr, type BtlModel } from "./btl_devices";
import { AGE_GROUPS, PROTOCOL_CATEGORIES, TOTAL_SESSIONS_MAX, doseError, normalizeDose, type CentreUse } from "./physio_protocols";
import { BODY_REGIONS, EXERCISE_KINDS } from "./physio_exercises";
import { EXERCISE_DEVICE_CODE } from "./physio_plans";
import { visitSpan } from "./physio_plan_schedule";
import { WEIGHT_BEARING_DEVICES } from "./physio_constraint_gate";
import { arDigits, normalizeSourceUrl, protocolSessionCeiling, type AgentSource, type LibraryProtocolDraft, type PlanMeasure, type ProposedCard,
  type SubmittedPlan, mergePlanAlerts } from "./physio_agent";
import { findAuthoredLeaks, type IdentifierSet } from "./physio_agent_privacy";
import { examCautionInputsMissing, examCautionSafetyMissing, examHrInputsUnknown, examGateInputsMissing, examGroupConfirmed, examRuleset, examV2MissingLabel, isExamV2, libraryProtocolGroupIssue, onsetTextConflict, protocolGroupMismatchAlert, protocolScopeExtraForbidden, protocolsOfExam } from "./physio_exam_v2";
import { textSafetyConflictsOf } from "./physio_exam_text_safety";

// ══ السياق ══════════════════════════════════════════════════════════════════════════════════════════════
/**
 * §4.ix — **تنبيهُ البروتوكول غيرِ المعتمَد** أوّلَ الخطّة: مسوّدةُ المكتبة، أو بروتوكولٌ حفظه Bionic AI من خطّةٍ «خارج المكتبة» سابقة (`origin = 'opus'`).
 */
export const protocolUnapprovedAlert = (origin: string | null | undefined): string => origin === "opus"
  ? "البروتوكولُ اقترحه Bionic AI من حالةٍ سابقة ولم يعتمده المشرفُ بعد — راجِعه قبل الاعتماد"
  : "البروتوكولُ مسوّدةٌ لم يعتمدها المشرفُ بعد — راجِعه قبل الاعتماد";
/**
 * §4.ix (المراجعة) — **التنبيهُ يتبع حالَ البروتوكول الآن**: يُكتب في اللقطة وقتَ الكتابة (فلا تتغيّر بصمتُها)، ويسقط عند العرض والطباعة حين يكون
 * البروتوكولُ قد اعتُمد بعدها — فلا تقول ورقةٌ مطبوعة «لم يعتمدها المشرف» عن بروتوكولٍ معتمَد. والتنبيهاتُ الأخرى كما هي.
 */
export function liveProtocolAlerts(alerts: readonly string[] | null | undefined, protocolStatus: string | null | undefined): string[] {
  const list = Array.isArray(alerts) ? alerts.slice() : [];
  if (protocolStatus !== "approved") return list;
  const stale = new Set([protocolUnapprovedAlert("opus"), protocolUnapprovedAlert("library")]);
  return list.filter((a) => !stale.has(a));
}
export interface GateProtocolDevice {
  deviceCode: string; centreUse: CentreUse; evidence: string; minutes: number | null; everyDays: number | null; times: number | null;
  params: Record<string, string>;
  /** نصُّ المعاملات كما تنسخه الخطّةُ من البروتوكول (`planLineFromProtocol`) — سطرُ الإعدادات ثمّ الوصف. */
  parameters: string | null; parametersEn: string | null; note: string | null; noteEn: string | null;
  /** §4.is — استعمالُ الجهاز (ترحيل ٢٣٣): سطرٌ لكلّ استعمال؛ غائبٌ = السطرُ الوحيد. */
  variantKey?: string; variantAr?: string | null; variantEn?: string | null;
}
export interface GatePhaseExercise {
  exerciseId: number; sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
  doseNote: string | null; doseNoteEn: string | null; note: string | null; noteEn: string | null;
}
export interface GatePhase {
  position: number; nameAr: string; nameEn: string; sessionFrom: number | null; sessionTo: number | null;
  timeframe: string | null; timeframeEn: string | null; goals: string | null; goalsEn: string | null; education: string | null; educationEn: string | null;
  progressCriteria: string | null; progressCriteriaEn: string | null; notes: string | null; notesEn: string | null;
  exercises: GatePhaseExercise[];
}
export interface GateProtocol {
  id: number; code: string; status: string; origin: string; isArchived: boolean;
  /** §4.ix (المراجعة) — **مسوّدةُ Bionic AI لحالةٍ بعد عملية**: عملياتُ معاينة خطّتها المصدر (`postOpProcedures`). غائبٌ ⟵ لا شيء. */
  sourcePostOp?: readonly string[];
  totalSessions: number | null; maxTotalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null;
  devices: GateProtocolDevice[]; phases: GatePhase[];
}
export interface GateExercise { archived: boolean; status: string; kind: string; region: string }
export interface GateForbidden { deviceCode: string; reasonAr: string; source: "exam" | "approver" }
export interface GateContext {
  agentGate: { allowed: boolean; code: string; reason: string };
  forbidden: readonly GateForbidden[];
  knownDeviceCodes: ReadonlySet<string>;
  branchAvailable: ReadonlySet<string>;
  protocol: GateProtocol | null;
  exercises: ReadonlyMap<number, GateExercise>;
  fetchedUrls: ReadonlySet<string>;
  searchedUrls: ReadonlySet<string>;
  libraryIds: ReadonlySet<number>;
  ids: IdentifierSet;
  /** جولاتُ الكاتب انتهت ⟵ بعضُ ما كان «راجِع» يصير حذفاً. */
  final: boolean;
  at?: string;
  /** §4.hd — **معاينةُ الإصدار الثالث** (المخزَّنة): تأكيدُ المجموعة ومدخلاتُ البوّابات والحذر بوّاباتٌ مانعة. وغائبٌ للثانية. */
  examConfirm?: ExamConfirmInput | null;
  /** **احتياطاتٌ إلزامية من المعاينة** (`examPrecautions`) — تُكتب في الخطّة حتماً (لكلّ خطّة، أو حين يبقى جهازُها فيها). */
  examPrecautions?: readonly { key: string; deviceCode: string | null; ar: string; en: string }[];
  /** مفاتيحُ قيود المعاينة الصريحة — لما يُعدّ جهازاً مسموحاً في «الأجهزةُ إلزامية» (`allowedPlanDevices`). */
  constraintKeys?: readonly string[];
  /** §4.ix (المراجعة) — العملياتُ التي تسجّلها معاينةُ هذا المريض نفسُها (`postOpProcedures(…, null)`). */
  examPostOp?: readonly string[];
}

/** §4.hd — **معاينةُ الإصدار الثالث للبوّابات**: المخزَّنةُ، ونصوصُها الحرّة وأجوبةُ أسئلة Bionic AI النصّية (لتنبيهات النصّ ضدّ ورقة السلامة). */
export interface ExamConfirmInput { exam: unknown; texts?: readonly (string | null | undefined)[];
  /** §4.iz — بروتوكولاتٌ بلا مجموعة طابقها التشخيص (القائمةُ القصيرة للوظيفة، أو بروتوكولُ الخطّة في تعديلها): تصحّ على أيّ مجموعةٍ ومع «غير ذلك». */
  acceptedProtocolCodes?: readonly string[];
  /** §4.jl — يومُ بغداد لموانع حالة البروتوكول حين تختلف مجموعةُ المعاينة (`protocolScopeExtraForbidden`). */
  today?: string }
/** رموزُ ما يلزم الفاحصَ أن يكمله في المعاينة — بها يُعرف أنّ الوظيفةَ تنتهي `exam_confirmation_needed` لا «بوّاباتٌ مانعة». */
export const EXAM_CONFIRM_CODES: ReadonlySet<string> = new Set([
  "exam_group_unconfirmed", "exam_gate_inputs_missing", "exam_caution_inputs_missing", "library_protocol_group_other", "library_protocol_outside_group",
  "exam_text_safety_conflict", "exam_caution_safety_missing",
]);
export interface ExamConfirmIssue { code: string; target: string | null; reasonAr: string; keys: string[]; /** §4.iw — تنبيهٌ قصير أوّلَ الخطّة (لما لا يمنع). */ alertAr?: string;
  /** §4.jl — أجهزةٌ تمنعها حالةُ البروتوكول زيادةً على المعاينة: تُضمّ إلى الممنوع في البوّابة فتُحذف من الخطّة. */
  forbidden?: { deviceCode: string; reasonAr: string }[] }
/**
 * §4.iw — **ما كان يُسأل صار تنبيهاً** (قرارُ المالك ٢٠٢٦-١٢-٠٥: «بسّط لا تصعّب»): المجموعةُ غيرُ المؤكَّدة، ومدخلاتُ الموانع، ومدخلاتُ الحذر،
 * وبدايةُ الأعراض المتناقضة — لا تمنع الخطّةَ ولا اعتمادَها ولا تعديلَها، وتُكتب سطراً قصيراً أوّلَ الخطّة. والأمانُ لا ينقص: الموانعُ تحسب
 * المجهولَ بأسوأ قيمه (`forbiddenDevices` · `worstCaseExtra`) والمجموعةُ غيرُ المؤكَّدة باتّحاد موانع المجموعات، والبدايةُ المجهولة حادّة.
 * **وما يبقى مانعاً**: تناقضُ النصّ وورقةِ السلامة، وبروتوكولُ مجموعةٍ لمعاينة «غير ذلك» أو من غير مجموعتها المؤكَّدة (خطأُ كاتبٍ يُصلحه، لا سؤال —
 * ومسوّدةُ Bionic AI لا مجموعةَ لها فلا تُمنع بها، D3)،
 * والعلاماتُ الحمراء الطارئة والمجهولة الخطيرة والمعلَّقة (`agentGateFor` — بوّابةٌ لا سؤال).
 */
export const EXAM_ALERT_ONLY_CODES: ReadonlySet<string> = new Set([
  "exam_group_unconfirmed", "exam_gate_inputs_missing", "exam_caution_inputs_missing", "exam_onset_unconfirmed", "exam_hr_inputs_unknown",
  //  §4.jl — مجموعةُ المعاينة لا تطابق بروتوكولَ المكتبة: تنبيهٌ، وموانعُ حالة البروتوكول تُطبَّق (`forbidden` في البند).
  "library_protocol_group_other", "library_protocol_outside_group",
]);
/** تنبيهاتُ الخطّة من المعاينة — بترتيب `examConfirmIssues`، بلا تكرار. */
export function examConfirmAlerts(issues: readonly ExamConfirmIssue[]): string[] {
  const out: string[] = [];
  for (const i of issues) if (i.alertAr && EXAM_ALERT_ONLY_CODES.has(i.code) && !out.includes(i.alertAr)) out.push(i.alertAr);
  return out;
}
/** بندُ `exam_caution_safety_missing` بخاناته — مصدرٌ واحد للبوّابة ولفحص ما قبل «خارج المكتبة» (`oolCautionSafetyIssue`). */
function cautionSafetyIssueOf(keys: string[], group: unknown): ExamConfirmIssue {
  return { code: "exam_caution_safety_missing", target: keys.join(","),
    reasonAr: `${GATE_REASONS.exam_caution_safety_missing}: ${keys.map((k) => examV2MissingLabel(k, group as any)).join("، ")}`, keys };
}
/**
 * **تقريرُ وكيل كروم (D2)** — «خارج المكتبة» وبروتوكولاتُ الشدّة العالية (`HIGH_INTENSITY_PROTOCOLS`) تلزمها مدخلاتُ الشدّة (حاصراتُ بيتا والرجفانُ
 * والوزن — `examCautionSafetyMissing`)، ولا يملكها الكاتب: خانةُ معاينة يكملها الفاحص. فتُفحص **قبل** أيّ محادثةٍ يُعرف طريقُها إليهما — لحظةَ
 * «لا بروتوكولَ يناسب» قبل محادثة «خارج المكتبة»، وعند طلب تعديل خطّةٍ نمطُها وبروتوكولُها مقفولان (`amend`) — بالبند نفسِه الذي تمنع به البوّابةُ
 * بعد الكتابة، لا بعد دقائق من البحث. والأجهزةُ لا تدخل (الإبرُ تُزال بالكتابة). `null` حين لا ينقص شيء (أو ليست معاينةَ الإصدار الثالث).
 */
export function intensityInputsIssue(exam: unknown, plan: { protocolCode: string | null; outOfLibrary: boolean }): ExamConfirmIssue | null {
  if (!isExamV2(exam) || examRuleset(exam) !== "v3") return null;
  const hard = examCautionSafetyMissing(exam, { deviceCodes: [], protocolCode: plan.outOfLibrary ? null : plan.protocolCode, outOfLibrary: plan.outOfLibrary });
  return hard.length ? cautionSafetyIssueOf(hard, (exam as any)?.core?.group) : null;
}
/**
 * **ما يمنع خطّةً على معاينة الإصدار الثالث** — قاعدةٌ واحدة لكتابة Bionic AI (`applyPlanGates`) ولتعديل الخطّة بعد اعتمادها (`applyEditGates`):
 * المجموعةُ وحالتُها، ومدخلاتُ الموانع، ومدخلاتُ سلامة التمرين بأجهزة الخطّة وبروتوكولها (و«خارج المكتبة» مدخلاتُ الشدّة كلُّها)،
 * وبروتوكولُ المكتبة من مجموعة المعاينة وحالتِها، والنصُّ الحرّ الذي يخالف ورقةَ السلامة ولم يؤكّده الفاحص.
 */
export function examConfirmIssues(c: ExamConfirmInput, plan: { deviceCodes: readonly string[]; library: boolean; protocolCode: string | null }): ExamConfirmIssue[] {
  const a = c.exam;
  if (!isExamV2(a) || examRuleset(a) !== "v3") return [];
  const g = (a as any)?.core?.group;
  const out: ExamConfirmIssue[] = [];
  const names = (keys: string[]) => keys.map((k) => examV2MissingLabel(k, g)).join("، ");
  if (!examGroupConfirmed(a)) out.push({ code: "exam_group_unconfirmed", target: "core.group", reasonAr: GATE_REASONS.exam_group_unconfirmed, keys: ["core.group", "module.condition"],
    alertAr: "التشخيص لم يُؤكَّد في المعاينة — تأكّد أنّ البروتوكول يناسبه" });
  //  §4.iw — بدايةُ الأعراض «غير معروف» والنصُّ يذكر مدّة: كانت تُسأل، وصارت تنبيهاً (والمجهولةُ حادّةٌ في الموانع).
  if (onsetTextConflict(a, c.texts ?? [])) out.push({ code: "exam_onset_unconfirmed", target: "core.onsetKind", reasonAr: GATE_REASONS.exam_onset_unconfirmed, keys: ["core.onsetKind"],
    alertAr: "بداية الأعراض غير مؤكّدة — عوملت الحالة حادّة احتياطاً" });
  const gi = examGateInputsMissing(a);
  if (gi.length) out.push({ code: "exam_gate_inputs_missing", target: gi.join(","), reasonAr: `${GATE_REASONS.exam_gate_inputs_missing}: ${names(gi)}`, keys: gi,
    alertAr: `لم يُسجَّل: ${names(gi)} — مُنع ما يتأثّر به احتياطاً` });
  const planIn = { deviceCodes: plan.deviceCodes, protocolCode: plan.library ? plan.protocolCode : null, outOfLibrary: !plan.library };
  //  §4.iw (المراجعة) — **ما لا تقرؤه الموانع يبقى مانعاً**: كبتُ المناعة مع الإبر (والمجهولُ أسوؤه: لا إبر)، وحاصراتُ بيتا والرجفانُ والوزنُ
  //  للشدّة العالية و«خارج المكتبة». والباقي (السكّريّ والاعتلالُ والصيامُ…) تنبيهٌ قصير.
  const hard = examCautionSafetyMissing(a, planIn);
  if (hard.length) out.push(cautionSafetyIssueOf(hard, g));
  const cm = examCautionInputsMissing(a, planIn).filter((k) => !hard.includes(k));
  if (cm.length) out.push({ code: "exam_caution_inputs_missing", target: cm.join(","), reasonAr: `${GATE_REASONS.exam_caution_inputs_missing}: ${names(cm)}`, keys: cm,
    alertAr: `تأكّد قبل الجلسة الأولى من: ${names(cm)}` });
  const hr = examHrInputsUnknown(a, planIn);
  if (hr.length) out.push({ code: "exam_hr_inputs_unknown", target: hr.join(","), reasonAr: `${GATE_REASONS.exam_hr_inputs_unknown}: ${names(hr)}`, keys: hr,
    alertAr: `${names(hr)}: غير معروف — الشدّة بمقياس الجهد لا بالنبض` });
  //  §4.hd (المراجعة) — بروتوكولُ مكتبةٍ من غير مجموعة المعاينة وحالتِها (أو على «غير ذلك») يُسقط موانعَ الحالة (الروبوتُ للجلطة وحدها…) — مانعٌ لا ملاحظة.
  //  D3 — **لبروتوكول المجموعة وحده** (`libraryProtocolGroupIssue`): مسوّدةُ Bionic AI لا مجموعةَ لها فتصحّ على أيّ مجموعةٍ ومع «غير ذلك».
  //  §4.iz — والإعفاءُ لما طابقه التشخيص وحده (`acceptedProtocolCodes`).
  const groupIssue = plan.library ? libraryProtocolGroupIssue(a, plan.protocolCode, (code) => (c.acceptedProtocolCodes ?? []).includes(code)) : null;
  //  §4.jl — **تنبيهٌ لا مانع** (واقعةُ ٣٣٦٨: «باركنسون» على «غير ذلك»): موانعُ حالة البروتوكول تُضمّ إلى الممنوع (`forbidden`) فلا يسقط شيء.
  if (groupIssue) {
    const forbidden = protocolScopeExtraForbidden(a, plan.protocolCode, c.today ?? new Date().toISOString().slice(0, 10));
    const alertAr = protocolGroupMismatchAlert(a, plan.protocolCode) ?? undefined;
    if (groupIssue === "library_protocol_group_other") out.push({ code: groupIssue, target: "core.group", reasonAr: GATE_REASONS.library_protocol_group_other, keys: ["core.group"], alertAr, forbidden });
    else out.push({ code: groupIssue, target: `protocol:${plan.protocolCode}`,
      reasonAr: `${GATE_REASONS.library_protocol_outside_group} (${protocolsOfExam(a).join("، ")})`, keys: ["core.group", "module.condition"], alertAr, forbidden });
  }
  const hits = textSafetyConflictsOf(a, c.texts ?? []);
  if (hits.length) {
    out.push({ code: "exam_text_safety_conflict", target: hits.map((h) => h.key).join(","),
      reasonAr: `${GATE_REASONS.exam_text_safety_conflict}: ${hits.map((h) => `${h.labelAr} («${h.term}»)`).join("، ")} — صحّح ورقةَ السلامة أو أكّدها في المعاينة`,
      keys: hits.map((h) => h.key) });
  }
  return out;
}

// ══ السجلّ ══════════════════════════════════════════════════════════════════════════════════════════════
export type GateKind = "blocking" | "removed" | "clamped" | "info" | "warning";
export interface GateLogEntry { code: string; kind: GateKind; target: string | null; reasonAr: string; before?: unknown; after?: unknown; at?: string }

/**
 * §4.ia — **الجرعةُ الفردية للجهاز الدوريّ** (طلبُ المالك بعد التجربة ٢٩): التباعدُ من البروتوكول دائماً — فترةُ التعافي لا تقصر ولا تُخترع —
 * وعددُ المرّات ما كُتب للمريض إن كان بين ١ وعدد البروتوكول، وإلّا عددُ البروتوكول. والجهازُ غيرُ الدوريّ في البروتوكول لا يصير دوريّاً.
 */
export function individualSchedule(d: { everyDays: number | null; times: number | null }, line: { everyDays: number | null; times: number | null }):
  { everyDays: number | null; times: number | null; entry: Omit<GateLogEntry, "target"> | null } {
  if (!line.everyDays) {
    const entry = d.everyDays !== null || d.times !== null
      ? { code: "schedule_from_protocol", kind: "info" as const, reasonAr: GATE_REASONS.schedule_from_protocol, before: { everyDays: d.everyDays, times: d.times }, after: { everyDays: null, times: null } }
      : null;
    return { everyDays: null, times: null, entry };
  }
  const own = d.times !== null && Number.isInteger(d.times) && d.times >= 1 && line.times !== null && d.times <= line.times;
  const times = own ? d.times : line.times;
  const changed = d.everyDays !== line.everyDays || (d.times !== null && !own);
  const entry = changed
    ? { code: "schedule_from_protocol", kind: "info" as const, reasonAr: GATE_REASONS.schedule_from_protocol, before: { everyDays: d.everyDays, times: d.times }, after: { everyDays: line.everyDays, times } }
    : own && d.times !== line.times
      ? { code: "individual_times", kind: "info" as const, reasonAr: `${GATE_REASONS.individual_times} (${d.times} من ${line.times})`, before: line.times, after: d.times }
      : null;
  return { everyDays: line.everyDays, times, entry };
}

/**
 * **الأجهزةُ إلزاميةٌ في كلّ خطّة Bionic AI** — قاعدةُ سليم ٢٠٢٦-١٢-٠٣: «لكلّ المرضى بدون استثناء يجب تضمين الأجهزة حتى ولو كان الأثرُ بلاسيبو».
 * الجهازُ المسموح: معروفٌ في التطبيق، متوفّرٌ في فرع المريض، غيرُ ممنوعٍ بالمعاينة ولا بقرار المعتمِد، وليس «التمرين»؛ وفي وضع المكتبة سطرٌ
 * في البروتوكول ليس «لا يُستخدم» (ذاك قرارُ سليم في بروتوكوله — لسلامةٍ غالباً، فلا يُفرض). قاعدةٌ واحدة لكتابة Bionic AI (`applyPlanGates`)
 * ولكلّ نسخةٍ بعدها (`applyEditGates`).
 */
export interface AllowedDeviceContext {
  knownDeviceCodes: ReadonlySet<string>; branchAvailable: ReadonlySet<string>; forbidden: readonly { deviceCode: string }[];
  protocol: { devices: readonly { deviceCode: string; centreUse: CentreUse; evidence?: string | null }[] } | null;
  /** **قيودُ المعاينة الصريحة** (§4.hx): جهازٌ يخالفها مخالفةً لا تُرفع إلّا بإزالته (الروبوتُ مع «بلا تحميل» أو «لمسٌ فقط») ليس مسموحاً —
   *  وإلّا حُجب الاعتمادُ بالطريقين: بقاؤه يخالف القيد، وإزالتُه تترك الخطّةَ بلا جهاز (مراجعةُ الفرع المستقلّة). */
  constraintKeys?: readonly string[];
}
/** §4.ir — **الإرشاداتُ ضدّه روتينياً** (`not_recommended`). */
export const isAgainstEvidence = (e: string | null | undefined): boolean => e === "not_recommended";
/**
 * §4.ir — **الأجهزةُ المسموحة بترتيب الدليل** (قرارُ سليم ١): في وضع المكتبة سطورُ البروتوكول المسموحة قسمان — ما يسنده الدليل
 * («موصى به» و«اختياريّ») وما الإرشاداتُ ضدّه («غيرُ موصى به») الذي لا يُستعمل إلّا ملاذاً أخيراً. وخارجَ المكتبة كلُّها مفضَّلة
 * (وغيرُ الموصى به يُحذف هناك أصلاً).
 */
export function allowedPlanDeviceTiers(ctx: AllowedDeviceContext, library: boolean): { preferred: string[]; against: string[] } {
  const forbidden = new Set(ctx.forbidden.map((f) => f.deviceCode));
  const noLoad = (ctx.constraintKeys ?? []).some((k) => k === "non_weight_bearing" || k === "touch_weight_bearing");
  const ok = (code: string) => code !== EXERCISE_DEVICE_CODE && ctx.knownDeviceCodes.has(code) && ctx.branchAvailable.has(code) && !forbidden.has(code)
    && !(noLoad && WEIGHT_BEARING_DEVICES.has(code));
  if (!library) return { preferred: Array.from(ctx.branchAvailable).filter(ok).sort(), against: [] };
  const lines = ctx.protocol ? ctx.protocol.devices.filter((l) => l.centreUse !== "not_used" && ok(l.deviceCode)) : [];
  //  §4.is × §4.ir — الدليلُ على **السطر** (استعمالُ الجهاز)، والطبقتان برمز الجهاز: جهازٌ له استعمالٌ يسنده الدليل مفضَّل ولو كان له
  //  استعمالٌ آخر ضدّه، ولا يتكرّر الرمزُ لاستعمالين.
  const preferred = Array.from(new Set(lines.filter((l) => !isAgainstEvidence(l.evidence)).map((l) => l.deviceCode)));
  const pref = new Set(preferred);
  return { preferred, against: Array.from(new Set(lines.filter((l) => isAgainstEvidence(l.evidence) && !pref.has(l.deviceCode)).map((l) => l.deviceCode))) };
}
/** **الأجهزةُ إلزامية** — المسموحُ الذي يُطلب: ما يسنده الدليل، فإن لم يبقَ منه شيءٌ فما الإرشاداتُ ضدّه (الجهازُ يبقى إلزامياً — §4.ir). */
export function allowedPlanDevices(ctx: AllowedDeviceContext, library: boolean): string[] {
  const t = allowedPlanDeviceTiers(ctx, library);
  return t.preferred.length ? t.preferred : t.against;
}
/** أجهزةُ الخطّة سوى «التمرين». */
export const planDeviceCount = (devices: readonly { deviceCode: string }[]): number => devices.filter((d) => d.deviceCode !== EXERCISE_DEVICE_CODE).length;

export const GATE_REASONS: Record<string, string> = {
  no_device: "تنبيه: لا جهازَ في الخطّة — قاعدةُ المركز أن تتضمّن كلُّ خطّةٍ أجهزةً لكلّ مريض، ولو كان أثرُها ضعيفاً، ما دام جهازٌ مسموحٌ متوفّراً (والاعتمادُ ممكنٌ مع ذلك)",
  no_device_allowed: "لا جهازَ في الخطّة لأنّ كلَّ جهازٍ ممنوعٌ بالمعاينة أو غيرُ متوفّرٍ في الفرع أو «لا يُستخدم» في البروتوكول",
  individual_times: "عددُ مرّاتٍ فرديّ للمريض أقلُّ من البروتوكول — والتباعدُ كما هو",
  exam_precaution_added: "احتياطٌ إلزاميّ من المعاينة كُتب في الخطّة",
  gate_closed: "بوّابةُ الوكيل مغلقة",
  unknown_device: "جهازٌ غيرُ موجود في التطبيق",
  duplicate_device: "جهازٌ مكرّر",
  forbidden: "ممنوع",
  unavailable_in_branch: "غيرُ متوفّرٍ في فرع المريض",
  not_in_protocol: "ليس في البروتوكول",
  not_used: "«لا يُستخدم» في البروتوكول",
  use_clamped: "مساعدٌ في البروتوكول — لا يصير أساسيّاً",
  not_recommended: "غيرُ موصى به في الدليل",
  no_core_device: "لم يبقَ جهازٌ أساسيّ",
  minutes_clamped: "دقائقُ الجهاز فوق الحدّ",
  schedule_from_protocol: "الموعدُ الدوريّ من البروتوكول",
  schedule_invalid: "موعدٌ دوريٌّ غيرُ صالح",
  btl_model_required: "اختر موديلَ الجهاز (شعاعيّ أو مركّز)",
  btl_model_missing: "بلا موديلٍ للجهاز — حُذف السطر",
  btl_model_filled: "الموديلُ الوحيد للجهاز",
  btl_model_forced_null: "جهازٌ بلا موديلٍ في الكتالوج",
  program_stripped: "برنامجٌ غيرُ مسجَّل في الكتالوج",
  param_unknown: "قيمةٌ لا تعرفها الشركةُ لهذا الموديل",
  param_unit_mismatch: "وحدةٌ لا تطابق الموديل",
  param_out_of_range: "خارجَ نطاق الشركة المصنّعة — حُذفت ولم تُقصّ",
  param_cross_rule: "قيدُ الجهاز المتبادل",
  param_unsourced: "قيمةٌ بلا مصدرٍ فُتح",
  param_differs_from_protocol: "تخالف قيمةَ البروتوكول المكتوبة",
  evidence_from_protocol: "درجةُ الدليل من البروتوكول",
  sessions_clamped: "عددُ الجلسات خارجَ حدود البروتوكول",
  spw_clamped: "جلساتُ الأسبوع خارجَ الحدّ",
  session_minutes_clamped: "دقائقُ الجلسة خارجَ الحدّ",
  dose_invalid: "الجرعةُ غيرُ صالحة",
  dose_missing: "عددُ الجلسات غائب",
  phase_ranges_fixed: "نطاقاتُ المراحل أُعيد حسابُها",
  starting_phase_clamped: "مرحلةُ البدء خارجَ المراحل",
  exercise_missing: "تمرينٌ غيرُ موجود في المكتبة",
  exercise_archived: "تمرينٌ مؤرشف",
  exercise_dose_unmatched: "قرارُ جرعةٍ لتمرينٍ ليس في هذه المرحلة — تُجوهل",
  exercise_dose_clamped: "جرعةُ التمرين خارجَ الحدّ",
  exercise_not_in_protocol: "تبديلٌ لا يطابق مرحلةَ البروتوكول",
  exercise_draft_substitute: "البديلُ بطاقةٌ غيرُ معتمَدة",
  exercise_draft: "بطاقةُ البروتوكول مسوّدةٌ لم تُعتمد",
  exercise_changed: "تبديلُ تمرين",
  protocol_device_omitted: "جهازٌ في البروتوكول لم يختره Bionic AI",
  source_not_fetched: "مصدرٌ لم يفتحه Bionic AI",
  sources_missing: "خطّةٌ خارج المكتبة بلا مصادر",
  source_dropped: "مصدرٌ لم يظهر في البحث",
  protocol_missing: "البروتوكولُ غيرُ موجود أو مؤرشف",
  protocol_archived: "البروتوكولُ مؤرشف",
  protocol_unapproved: "البروتوكولُ مسوّدةٌ لم يعتمدها المشرفُ بعد",
  protocol_postop_unrecorded: "هذا البروتوكولُ اقترحه Bionic AI لحالةٍ بعد عملية، ومعاينةُ المريض لا تسجّل العمليةَ فلا تُطبَّق قيودُها الافتراضية — اختر بروتوكولَ المكتبة لما بعد العملية أو اكتب الخطّةَ خارجَ المكتبة",
  measure_dropped: "مقياسٌ غيرُ صالح",
  measures_from_protocol: "مقاييسُ البروتوكول تحكم",
  card_enum_invalid: "نوعُ البطاقة أو منطقتُها خارجَ القائمة",
  protocol_enum_invalid: "فئةُ البروتوكول أو فئتُه العمرية خارجَ القائمة",
  alternative_unknown: "بديلٌ ليس في المكتبة",
  generic_text_identifier: "في نصّ البروتوكول العامّ ما يشبه هويّةَ المريض",
  empty_plan: "لا أجهزةَ ولا تمارين",
  exam_group_unconfirmed: "مجموعةُ التشخيص وحالتُها لم يؤكّدهما الفاحص",
  exam_gate_inputs_missing: "خانةٌ في المعاينة تحتاجها موانعُ هذه الحالة",
  exam_caution_inputs_missing: "خانةٌ تحتاجها سلامةُ التمرين لم تُسجَّل",
  exam_caution_safety_missing: "لم يُسجَّل في المعاينة ما تحتاجه سلامةُ هذه الخطّة (الإبر الجافّة أو الشدّة العالية) — احذف ما يحتاجه أو سجّله في المعاينة",
  exam_hr_inputs_unknown: "غير معروف — يُعامَل بالأسوأ: الشدّةُ بمقياس الجهد لا بالنبض",
  exam_onset_unconfirmed: "بدايةُ الأعراض «غير معروف» والنصُّ يذكر مدّة — عوملت حادّة",
  library_protocol_group_other: "مجموعةُ التشخيص في المعاينة «غير ذلك» — اختير بروتوكولُ المكتبة بحسب التشخيص وطُبّقت موانعُ حالته",
  library_protocol_outside_group: "بروتوكولُ المكتبة ليس من مجموعة المعاينة وحالتِها — اختير بحسب التشخيص وطُبّقت موانعُ حالته",
  exam_text_safety_conflict: "في النصّ ما يخالف ورقةَ السلامة",
  device_minutes_from_plan: "مدّةُ الجهاز في الإعدادات من دقائق الخطّة",
  stale_visit_reference: "نصٌّ منسوخ من البروتوكول يذكر زيارةً بعد آخر زيارة في الخطّة",
  //  §4.ir — قرارُ سليم ٢: أجهزةُ المركز تعمل ببرامجها الداخلية وتختار إعداداتِها — فلا «لا يجد المعالجُ ما يضبط» (تقاعد `no_settings`).
  internal_program: "يعمل على البرنامج الداخليّ للجهاز — يختار الجهازُ إعداداتِه تلقائياً",
  //  §4.ir — قرارُ سليم ١: ترتيبُ الأجهزة بالدليل، وما الإرشاداتُ ضدّه ملاذٌ أخير.
  against_evidence_device: "الإرشاداتُ ضدّه روتينياً — يُستعمل فقط إن لم يبقَ جهازٌ مسموحٌ يسنده الدليل، وفي الخطّة جهازٌ يسنده",
  against_device_preferred_exists: "في الخطّة جهازٌ الإرشاداتُ ضدّه وجهازٌ يسنده الدليلُ مسموحٌ لم يُختر ولم يُذكر سببُ تركه — اختر ما يسنده الدليل أو اكتب سببَ تركه في الأجهزة المحذوفة",
  against_device_only: "جهازٌ الإرشاداتُ ضدّه وحده — كلُّ جهازٍ يسنده الدليلُ تُرك بسببٍ مكتوب",
  against_evidence_kept: "جهازٌ الإرشاداتُ ضدّه بقي كما في النسخة السابقة — يُراجَع",
  //  §4.ir — قرارُ سليم ٦: إسقاطُ هدفٍ من أهداف المرحلة.
  goal_dropped: "هدفٌ من أهداف المرحلة أُسقط لهذا المريض",
  goal_not_in_protocol: "ليس عبارةً كاملة من أهداف هذه المرحلة بحرفها — لم يُسقط شيء",
  goal_reason_missing: "إسقاطُ هدفٍ بلا سببٍ خاصّ بالمريض — لم يُسقط",
  goal_drop_all: "لا تُسقط أهدافُ المرحلة كلُّها — يبقى هدفٌ واحد على الأقلّ",
  goal_safety_clause_kept: "عبارةُ توقّفٍ أو سلامةٍ أو إحالة ليست هدفاً يُسقط — بقيت",
};

// ══ الخطّةُ بعد البناء والبوّابات ══════════════════════════════════════════════════════════════════════
export interface BtlLine {
  modelId: string; modelNameEn: string; modelNameAr?: string; program: string | null;
  fallback: { key: string; labelEn: string; labelAr?: string; value: number; unit: string; source: string }[];
  flags: string[];
}
export interface BuiltDevice {
  deviceCode: string; use: "core" | "adjunct"; minutes: number | null; everyDays: number | null; times: number | null;
  parameters: string | null; parametersEn: string | null; note: string | null; noteEn: string | null;
  evidence: string | null; reasonAr: string; reasonEn: string; btl: BtlLine | null;
  /** إعداداتُ البروتوكول المكتوبة لهذا الجهاز (تُعرض للمعتمِد بجانب القيم الاحتياطية). */
  protocolParams: Record<string, string>;
  /** §4.ia — الجرعةُ المرجعية في البروتوكول (التباعدُ والمرّات)؛ و`everyDays`/`times` الجرعةُ الفردية المنفَّذة. */
  protocolEveryDays?: number | null; protocolTimes?: number | null;
  afterBlock?: boolean | null; reassessAr?: string | null;
  /** نطاقُ الاستعمال بالزيارات (التجربة ٣١) — كما كتبه الكاتب، والجدولُ يفحصه ولا يصحّحه. */
  visitsFrom?: number | null; visitsTo?: number | null;
  /** §4.is — استعمالُ الجهاز من سطر البروتوكول. */
  variantKey?: string; variantAr?: string | null; variantEn?: string | null;
}
export interface BuiltPhaseExercise extends StructuredDoseFields {
  exerciseId: number | null; proposedKey: string | null; sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
  doseNote: string | null; doseNoteEn: string | null; note: string | null; noteEn: string | null;
}
export interface BuiltPhase {
  position: number; nameAr: string; nameEn: string; sessionFrom: number | null; sessionTo: number | null;
  timeframe: string | null; timeframeEn: string | null; goals: string | null; goalsEn: string | null; education: string | null; educationEn: string | null;
  progressCriteria: string | null; progressCriteriaEn: string | null; notes: string | null; notesEn: string | null;
  exercises: BuiltPhaseExercise[];
}
export interface GatedPlan {
  mode: SubmittedPlan["mode"]; protocolId: number | null; track: SubmittedPlan["track"]; startingPhase: number;
  totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null;
  phases: BuiltPhase[]; devices: BuiltDevice[];
  removed: { deviceCode: string; reasonAr: string; by: "gate" | "model"; code: string | null }[];
  exerciseChanges: { phase: number; fromExerciseId: number | null; toExerciseId: number | null; reasonAr: string }[];
  proposedCards: ProposedCard[]; libraryProtocol: LibraryProtocolDraft | null;
  precautionsAr: string | null; precautionsEn: string | null; stopRulesAr: string | null; stopRulesEn: string | null;
  homeProgramAr: string | null; homeProgramEn: string | null; goalsAr: string | null; goalsEn: string | null;
  rationaleAr: string | null; rationaleEn: string | null;
  measures: PlanMeasure[]; alternatives: SubmittedPlan["alternatives"]; assumptions: string[]; sources: AgentSource[];
  phaseNotes: SubmittedPlan["phaseNotes"];
  /** §4.ir — أهدافُ المراحل التي أُسقطت بسببها (غائبٌ في الخطط الأقدم). */
  droppedGoals?: DroppedGoal[];
  /** §4.iw — تنبيهاتٌ قصيرة أوّلَ الخطّة (الخادمُ ثمّ الكاتب) — غائبٌ بلا تنبيه وفي الخطط الأقدم. */
  alerts?: string[];
}
export interface GateResult { plan: GatedPlan; log: GateLogEntry[]; blocking: GateLogEntry[] }

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** **نطاقاتُ المراحل بنسبة العدد الجديد** — متّصلةٌ من ١ إلى العدد، ولكلّ مرحلةٍ جلسةٌ على الأقلّ ما أمكن. */
export function rescalePhaseRanges<T extends { sessionFrom: number | null; sessionTo: number | null }>(phases: T[], fromTotal: number | null, toTotal: number): T[] {
  if (!phases.length) return phases;
  const n = phases.length;
  const ends: number[] = [];
  const base = fromTotal && fromTotal > 0 ? fromTotal : null;
  const allRanged = base !== null && phases.every((p) => p.sessionTo !== null && p.sessionTo! >= 1);
  for (let i = 0; i < n; i++) {
    const raw = allRanged ? Math.round((phases[i].sessionTo! * toTotal) / base!) : Math.round(((i + 1) * toTotal) / n);
    ends.push(i === n - 1 ? toTotal : raw);
  }
  let prev = 0;
  return phases.map((p, i) => {
    const minEnd = Math.min(toTotal, prev + 1);
    const maxEnd = toTotal - (n - 1 - i);
    const end = i === n - 1 ? toTotal : clampInt(ends[i], Math.min(minEnd, maxEnd), Math.max(minEnd, maxEnd));
    const from = Math.min(prev + 1, toTotal);
    prev = Math.max(prev, end);
    return { ...p, sessionFrom: from, sessionTo: Math.max(from, end) };
  });
}

// ══ §4.ir — إسقاطُ أهداف المرحلة (قرارُ سليم ٦) ══════════════════════════════════════════════════════════════
export interface DroppedGoal { phase: number; goalAr: string; goalEn: string | null; reasonAr: string; reasonEn: string | null; by: "opus" | "approver" }
//  الأهدافُ نصٌّ واحد لكلّ مرحلة بعباراتٍ تفصلها «؛» أو «;» أو سطرٌ أو «•».
const GOAL_SEP = /(\s*(?:[؛;\n]|•)\s*)/;
const normClause = (t: string) => toEnglishDigits(t).replace(/[\u064B-\u0652\u0670\u0640]/g, "").replace(/[.،,:\s]+$/, "").replace(/\s+/g, " ").trim().toLowerCase();
/** عباراتُ الأهداف كما كُتبت (بلا فواصلها). */
export function goalClauses(text: string | null | undefined): string[] {
  return String(text ?? "").split(GOAL_SEP).filter((_, i) => i % 2 === 0).map((x) => x.trim()).filter(Boolean);
}
/** النصُّ بلا العبارة (بفاصلها) — أو `null` إن لم تكن فيه عبارةً كاملة. */
function withoutClause(text: string, clause: string): string | null {
  const parts = text.split(GOAL_SEP);
  const target = normClause(clause);
  if (!target) return null;
  const k = parts.findIndex((p, i) => i % 2 === 0 && normClause(p) === target);
  if (k < 0) return null;
  if (k > 0) parts.splice(k - 1, 2); else parts.splice(0, Math.min(2, parts.length));
  return parts.join("").replace(/^\s*(?:[؛;\n]|•)\s*/, "").trim();
}
//  ما يقول «توقّف/أحِل/ممنوع/تجنّب…» قاعدةُ سلامةٍ لا هدف — لا يُسقط أبداً.
const SAFETY_CLAUSE = /توقف|اوقف|أوقف|ايقاف|إيقاف|احال|أحال|إحال|احل\s|أحل\s|علام(?:ة|ات) (?:حمراء|الخطر)|خطر|ممنوع|يمنع|منع\s|تجنب|حذر|لا ي|لا ت|\bstop|\brefer|red.?flag|contraindicat|\bavoid|\bnever\b|\bdo not\b|\bdon'?t\b|caution|warning|precaution|\bforbid|\bdanger/i;
export const isSafetyClause = (t: string): boolean => SAFETY_CLAUSE.test(normClause(t));
/**
 * **إسقاطُ أهداف المرحلة** — قاعدةٌ واحدة لكتابة Bionic AI (`buildLibraryPlan`) ولتعديله بعد الاعتماد (`snapshotFromAmendDelta`): تمسّ `goals`
 * و`goalsEn` وحدهما، والعبارةُ كاملةٌ بحرفها من أهداف المرحلة الآن، وسببٌ ثلاثةُ أحرفٍ على الأقلّ، ولا تُسقط عبارةُ توقّفٍ أو سلامة، ولا آخرُ
 * هدفٍ في المرحلة. وما لا يطابق سطرٌ في السجلّ ولا يتغيّر شيء.
 */
export function applyGoalDrops<P extends { position: number; goals: string | null; goalsEn: string | null }>(phases: P[],
  drops: SubmittedPlan["droppedGoals"], add?: (e: Omit<GateLogEntry, "at">) => void, by: DroppedGoal["by"] = "opus"): DroppedGoal[] {
  const out: DroppedGoal[] = [];
  for (const d of drops ?? []) {
    const target = `phase:${d.phase}`;
    const refuse = (code: string) => add?.({ code, kind: "info", target, reasonAr: GATE_REASONS[code], before: d });
    const ph = phases.find((p) => p.position === d.phase);
    const rest = ph?.goals ? withoutClause(ph.goals, d.goalAr) : null;
    if (!ph || rest === null) { refuse("goal_not_in_protocol"); continue; }
    if (isSafetyClause(d.goalAr)) { refuse("goal_safety_clause_kept"); continue; }
    if ((d.reasonAr ?? "").trim().length < 3) { refuse("goal_reason_missing"); continue; }
    if (!goalClauses(rest).length) { refuse("goal_drop_all"); continue; }
    const clause = goalClauses(ph.goals).find((c) => normClause(c) === normClause(d.goalAr)) ?? d.goalAr;
    ph.goals = rest;
    let goalEn: string | null = null;
    if (d.goalEn && ph.goalsEn) {
      const restEn = withoutClause(ph.goalsEn, d.goalEn);
      if (restEn !== null && goalClauses(restEn).length) {
        goalEn = goalClauses(ph.goalsEn).find((c) => normClause(c) === normClause(d.goalEn!)) ?? d.goalEn;
        ph.goalsEn = restEn;
      }
    }
    out.push({ phase: d.phase, goalAr: clause, goalEn, reasonAr: d.reasonAr.trim(), reasonEn: d.reasonEn, by });
    add?.({ code: "goal_dropped", kind: "info", target, reasonAr: `${GATE_REASONS.goal_dropped}: «${clause}» — ${d.reasonAr.trim()}`, before: clause });
  }
  return out;
}

/**
 * **خطّةُ المكتبة تُبنى من البروتوكول** — مراحلُه وتمارينُها بجرعتها، وإعداداتُ أجهزته المكتوبة، كما ينسخها «خطة جديدة»؛ والنموذجُ يختار داخلها:
 * التبديلُ والحذفُ والإضافةُ بأرقام بطاقاتٍ **معتمَدة** في مرحلتها، وملاحظاتُ المراحل ملاحظاتٌ لا نصوص. وما لا يطابق ⟵ سطرٌ في السجلّ ويُتجاهل.
 */
export function buildLibraryPlan(protocol: GateProtocol, s: SubmittedPlan, exercises: ReadonlyMap<number, GateExercise>, total: number, log: GateLogEntry[], at?: string,
  sessionsPerWeek?: number | null): {
  phases: BuiltPhase[]; changes: GatedPlan["exerciseChanges"]; droppedGoals: DroppedGoal[];
} {
  const add = (e: Omit<GateLogEntry, "at">) => log.push({ ...e, ...(at ? { at } : {}) });
  const phases: BuiltPhase[] = protocol.phases.slice().sort((a, b) => a.position - b.position).map((p, i) => ({
    position: i + 1, nameAr: p.nameAr, nameEn: p.nameEn, sessionFrom: p.sessionFrom, sessionTo: p.sessionTo,
    timeframe: p.timeframe, timeframeEn: p.timeframeEn, goals: p.goals, goalsEn: p.goalsEn, education: p.education, educationEn: p.educationEn,
    progressCriteria: p.progressCriteria, progressCriteriaEn: p.progressCriteriaEn, notes: p.notes, notesEn: p.notesEn,
    exercises: p.exercises.map((x) => ({ exerciseId: x.exerciseId, proposedKey: null, sets: x.sets, reps: x.reps, holdSeconds: x.holdSeconds,
      restSeconds: x.restSeconds, doseNote: x.doseNote, doseNoteEn: x.doseNoteEn, note: x.note, noteEn: x.noteEn })),
  }));
  for (const ph of phases) for (const x of ph.exercises) {
    const ex = x.exerciseId !== null ? exercises.get(x.exerciseId) : undefined;
    if (ex && ex.status !== "approved") add({ code: "exercise_draft", kind: "info", target: `exercise:${x.exerciseId}`, reasonAr: GATE_REASONS.exercise_draft });
  }
  const changes: GatedPlan["exerciseChanges"] = [];
  for (const c of s.exerciseChanges) {
    const ph = phases.find((p) => p.position === c.phase);
    const target = `phase:${c.phase}:${c.fromExerciseId ?? "+"}→${c.toExerciseId ?? "−"}`;
    const ignore = (code: string) => add({ code, kind: "info", target, reasonAr: GATE_REASONS[code], before: c });
    if (!ph || (c.fromExerciseId === null && c.toExerciseId === null)) { ignore("exercise_not_in_protocol"); continue; }
    const idx = c.fromExerciseId === null ? -1 : ph.exercises.findIndex((x) => x.exerciseId === c.fromExerciseId);
    if (c.fromExerciseId !== null && idx < 0) { ignore("exercise_not_in_protocol"); continue; }
    if (c.toExerciseId !== null) {
      const to = exercises.get(c.toExerciseId);
      if (!to || to.archived) { ignore("exercise_missing"); continue; }
      if (to.status !== "approved") { ignore("exercise_draft_substitute"); continue; }
      if (ph.exercises.some((x) => x.exerciseId === c.toExerciseId)) { ignore("exercise_not_in_protocol"); continue; }
    }
    if (idx >= 0 && c.toExerciseId !== null) {
      ph.exercises[idx] = { ...ph.exercises[idx], exerciseId: c.toExerciseId, note: c.reasonAr || ph.exercises[idx].note };
    } else if (idx >= 0) {
      ph.exercises.splice(idx, 1);
    } else {
      const card = exercises.get(c.toExerciseId!);
      void card;
      ph.exercises.push({ exerciseId: c.toExerciseId, proposedKey: null, sets: null, reps: null, holdSeconds: null, restSeconds: null,
        doseNote: null, doseNoteEn: null, note: c.reasonAr || null, noteEn: null });
    }
    changes.push(c);
    add({ code: "exercise_changed", kind: "info", target, reasonAr: c.reasonAr || GATE_REASONS.exercise_changed });
  }
  //  G12g — §4.ir: أهدافُ المرحلة التي لا تنطبق على المريض تُسقط بعبارتها وسببها — والمعاييرُ والتثقيفُ والملاحظاتُ وقواعدُ التوقّف لا تُمسّ.
  const droppedGoals = applyGoalDrops(phases, s.droppedGoals, add);
  for (const n of s.phaseNotes) {
    const ph = phases.find((p) => p.position === n.phase);
    if (!ph) continue;
    ph.notes = [ph.notes, `Bionic AI: ${n.noteAr}`].filter(Boolean).join("\n");
    if (n.noteEn) ph.notesEn = [ph.notesEn, `Bionic AI: ${n.noteEn}`].filter(Boolean).join("\n");
  }
  const rescaled = protocol.totalSessions && protocol.totalSessions !== total ? rescalePhaseRanges(phases, protocol.totalSessions, total) : phases;
  //  تقريرُ وكيل المتصفّح (الحالة ٢): توقيتُ المرحلة نصٌّ كُتب لعدد البروتوكول وتواتره — فإن اختلف أحدُهما يُحسب من نطاق المرحلة الجديد وتواتر الخطّة.
  const spw = sessionsPerWeek ?? protocol.sessionsPerWeek ?? null;
  const changed = (protocol.totalSessions != null && protocol.totalSessions !== total)
    || (spw != null && protocol.sessionsPerWeek != null && spw !== protocol.sessionsPerWeek);
  //  ونصُّ البروتوكول لا يُمحى أبداً (مراجعةُ التحقّق): المحسوبُ قبله، وبروتوكولاتُ الكتل لا يُحسب لها أسبوعٌ خطّيّ (`restampPhaseTimeframes`).
  return { phases: changed ? restampPhaseTimeframes(rescaled, spw) : rescaled, changes, droppedGoals };
}

//  السطرُ المحسوب بصيغته في أوّل النصّ (بعزله أو بلاه) — يُنزع ليبقى نصُّ البروتوكول وحده ثمّ يُحسب من جديد.
const COMPUTED_TF = {
  ar: /^الزيارات [\u2066\u2069\d–-]+ ≈ .+? بمعدّل \d+ في الأسبوع(?: — |$)/,
  en: /^Visits [\u2066\u2069\d–-]+ ≈ .+? at \d+\/week(?: — |$)/,
} as const;
/** نصُّ البروتوكول في توقيت المرحلة بلا السطر المحسوب. */
export function protocolTimeframePart(t: string | null | undefined, lang: "ar" | "en"): string | null {
  const s = String(t ?? "").replace(COMPUTED_TF[lang], "").trim();
  return s || null;
}
/**
 * **مراحلُ بالكتل أو بأسابيع ما بعد العملية** (الكفّةُ المدوّرة ١٧٨ والرباطُ الصليبيّ ١٥٩): الزياراتُ غيرُ متّصلة بالأسابيع — بينها فتراتٌ منزلية
 * وإذنُ الجرّاح — فلا يصحّ لها «الزيارات ٧–١٢ ≈ الأسبوع ٢»، ونصُّ البروتوكول يبقى وحده.
 */
export function phasesAreBlocks(phases: readonly { timeframe: string | null; timeframeEn: string | null }[]): boolean {
  return phases.some((p) => {
    const ar = stripMarks(protocolTimeframePart(p.timeframe, "ar") ?? ""), en = protocolTimeframePart(p.timeframeEn, "en") ?? "";
    if (/كتل/.test(ar) || /\bblocks?\b/i.test(en)) return true;
    const week = /[اأ]سبوع|[اأ]سابيع/.test(ar) || /\bweeks?\b/i.test(en);
    const postOp = /بعد العملي|الجراح/.test(ar) || /post-?op|after (?:the )?(?:surgery|operation)|surgeon/i.test(en);
    return week && postOp;
  });
}
/** **توقيتُ المرحلة من نطاقها وتواتر الخطّة** — المحسوبُ ثمّ نصُّ البروتوكول («… — نحو الأسبوع الأوّل»)، ولمراحل الكتل نصُّ البروتوكول وحده.
 *  تُستدعى في البناء وفي كلّ تعديلٍ يغيّر النطاقاتِ أو التواتر. */
export function restampPhaseTimeframes<T extends { sessionFrom: number | null; sessionTo: number | null; timeframe: string | null; timeframeEn: string | null }>(
  phases: T[], perWeek: number | null): T[] {
  const blocks = phasesAreBlocks(phases);
  return phases.map((ph) => {
    const oa = protocolTimeframePart(ph.timeframe, "ar"), oe = protocolTimeframePart(ph.timeframeEn, "en");
    if (blocks) return { ...ph, timeframe: oa, timeframeEn: oe };
    const join = (c: string | null, o: string | null) => [c, o].filter(Boolean).join(" — ") || null;
    return { ...ph, timeframe: join(phaseTimeframeText(ph.sessionFrom, ph.sessionTo, perWeek, "ar"), oa),
      timeframeEn: join(phaseTimeframeText(ph.sessionFrom, ph.sessionTo, perWeek, "en"), oe) };
  });
}

/** «الزيارات 1–6 ≈ الأسبوعان 1–2 بمعدّل 5 في الأسبوع» — من نطاق المرحلة وتواتر الخطّة، أو `null` (الواجهةُ تشتقّه). */
export function phaseTimeframeText(from: number | null, to: number | null, perWeek: number | null, lang: "ar" | "en"): string | null {
  if (!from || !to || !perWeek || perWeek < 1 || to < from) return null;
  const wa = Math.ceil(from / perWeek), wb = Math.ceil(to / perWeek);
  if (lang === "en") return `Visits ${from}–${to} ≈ ${wa === wb ? `week ${wa}` : `weeks ${wa}–${wb}`} at ${perWeek}/week`;
  const weeks = wa === wb ? `الأسبوع ${wa}` : `${wb - wa === 1 ? "الأسبوعان" : "الأسابيع"} ${visitSpan(wa, wb)}`;
  return `الزيارات ${visitSpan(from, to)} ≈ ${weeks} بمعدّل ${perWeek} في الأسبوع`;
}

// ══ إشارةٌ إلى زيارةٍ بعد آخر الخطّة (تقريرُ وكيل المتصفّح، الحالتان ٥ و١٠ — ثمّ إعادةُ الاختبار §4.iv) ══════════════════════════════
//  كانت تنبيهاً لا منعاً؛ وطُبع «وفي الجلسة ٢٤: تمديد…» في خطّة كتفٍ من ١٦ زيارة. فصارت الجملةُ تُحذف من نصّ المرحلة (`shared/physio_stale_visits.ts`)
//  حين يقصُر العددُ عن البروتوكول، ويُكتب مكان قاعدة التمديد سطرٌ محسوب — والأصلُ باقٍ في البروتوكول.
export { staleVisitNumbers } from "./physio_stale_visits";
const stripMarks = (t: string) => toEnglishDigits(t).replace(/[\u064B-\u0652\u0670\u0640]/g, "");
/** **نصٌّ منسوخ يذكر زيارةً بعد آخر الخطّة** — يُحذف من المرحلة ويُسجَّل لكلّ مرحلةٍ وخانة (`clamped`). */
export function stripStaleVisitReferences(phases: BuiltPhase[], total: number | null): { phases: BuiltPhase[]; entries: Omit<GateLogEntry, "at">[] } {
  if (!total || total < 1) return { phases, entries: [] };
  const r = stripStaleVisitPhases(phases, total);
  return { phases: r.phases, entries: r.changes.map((c) => ({ code: "stale_visit_reference", kind: "clamped" as const, target: `phase:${c.position}`,
    reasonAr: `${GATE_REASONS.stale_visit_reference}: ${staleChangeReasonAr(c, total)}`, before: c.before, after: c.after })) };
}

/**
 * **مدّةُ الجهاز واحدة** (تقريرُ وكيل المتصفّح، الحالة ٣ — التحفيزُ ١٥ دقيقة في الجدول و٢٠ في الإعدادات): خانةُ «المدّة» في إعدادات البروتوكول
 * تُكتب بدقائق الخطّة حين تختلف، ومعها ما كانت عليه (`from`) ليُسجَّل. بلا خانةٍ أو بلا دقائق ⟵ كما هي.
 */
export function paramsAtPlanMinutes(params: Record<string, string> | null | undefined, minutes: number | null): { params: Record<string, string>; from: string | null } {
  const p = { ...(params ?? {}) };
  const cur = typeof p.durationMin === "string" ? p.durationMin.trim() : "";
  if (minutes == null || !cur) return { params: p, from: null };
  const r = protocolNumberRange(cur);
  //  رقمٌ أو مدىً صرف وحده يُكتب بالدقائق — «حسب التحمّل» و«١٠ لكلّ منطقة» معناهما غيرُ رقم الخطّة فيبقيان كما كُتبا (مراجعةُ التحقّق).
  if (!r || (r.lo === minutes && r.hi === minutes)) return { params: p, from: null };
  p.durationMin = String(minutes);
  return { params: p, from: cur };
}

/** سطرُ BTL مكتوباً بجانب معاملات الجهاز في الخطّة. */
export function btlLineText(b: BtlLine | null, lang: "ar" | "en"): string | null {
  if (!b) return null;
  //  النصُّ العربيّ يقرؤه المعالجُ في الجلسة: أسماءُ القيم ووحداتُها بالعربية وأرقامٌ هنديّة؛ واسمُ الموديل اسمُ منتَج.
  if (lang === "ar") {
    const model = btlModelById(b.modelId);
    const vals = b.fallback.map((f) => `${f.labelAr ?? model?.params.find((p) => p.key === f.key)?.labelAr ?? f.labelEn} ${arDigits(f.value)} ${unitAr(f.unit)}`).join("، ");
    return `الجهاز: ${b.modelNameAr ?? model?.nameAr ?? b.modelNameEn} · البرنامج: ${b.program ?? "—"}${vals ? ` · القيم الاحتياطية: ${vals}` : ""}`;
  }
  const vals = b.fallback.map((f) => `${f.labelEn} ${f.value} ${f.unit}`).join(", ");
  return `BTL: ${b.modelNameEn} · program: ${b.program ?? "—"}${vals ? ` · fallback: ${vals}` : ""}`;
}

/** خانةُ البروتوكول لمفتاح BTL — مفاتيحُ `DEVICE_REQUIRED_SETTINGS` حيث تتطابق. */
export const BTL_TO_PROTOCOL_KEY: Record<string, string> = {
  pressure_bar: "pressureBar", energy_flux_mj_mm2: "energyMj", frequency_hz: "frequencyHz", shocks: "impulses",
};
/**
 * **القيمةُ المكتوبة في البروتوكول رقماً أو مدى** («0.20–0.35» · «≈0.1» · «4») — **ولا رقمَ يُنتزع من نصٍّ مختلط** (تقريرُ وكيل المتصفّح ٢٠٢٦-١١-٣٠):
 * «أعلى ضغطٍ يتحمّله المريض… ولا يزيد عن 0.35 في الفوكس» في خانة الضغط كان يُقرأ «0.35 بار» — والـ0.35 حدُّ طاقة. النصُّ بالكلمات يبقى للمعالج يقرؤه،
 * والقيمةُ الاحتياطية بلا مصدرٍ مفتوح تُحذف.
 */
export function protocolNumberRange(s: string | undefined): { lo: number; hi: number } | null {
  if (typeof s !== "string") return null;
  const t = toEnglishDigits(s).replace(/٫/g, ".").trim();
  const m = t.match(/^[≈~]?\s*(\d+(?:\.\d+)?)(?:\s*[–—-]\s*(\d+(?:\.\d+)?))?$/);
  if (!m) return null;
  const a = Number(m[1]); const b = m[2] !== undefined ? Number(m[2]) : a;
  return Number.isFinite(a) && Number.isFinite(b) ? { lo: Math.min(a, b), hi: Math.max(a, b) } : null;
}

function gateBtl(d: { deviceCode: string; btlModelId: string | null; program: string | null; fallback: SubmittedPlan["devices"][number]["fallback"] },
  protocolLine: GateProtocolDevice | null, ctx: GateContext, add: (e: Omit<GateLogEntry, "at">) => void): { btl: BtlLine | null; drop: boolean } {
  const models = btlModelsFor(d.deviceCode);
  const target = `device:${d.deviceCode}`;
  if (!models.length) {
    if (d.btlModelId || d.program || d.fallback.length) add({ code: "btl_model_forced_null", kind: "info", target, reasonAr: GATE_REASONS.btl_model_forced_null, before: d.btlModelId });
    return { btl: null, drop: false };
  }
  let model: BtlModel | null = btlModelById(d.btlModelId);
  if (model && model.deviceCode !== d.deviceCode) model = null;
  if (!model) {
    if (models.length === 1) {
      model = models[0];
      if (d.btlModelId) add({ code: "btl_model_filled", kind: "info", target, reasonAr: GATE_REASONS.btl_model_filled, before: d.btlModelId, after: model.id });
    } else if (ctx.final) {
      add({ code: "btl_model_missing", kind: "removed", target, reasonAr: GATE_REASONS.btl_model_missing, before: d.btlModelId });
      return { btl: null, drop: true };
    } else {
      add({ code: "btl_model_required", kind: "blocking", target, reasonAr: `${GATE_REASONS.btl_model_required}: ${models.map((m) => m.nameAr).join(" أو ")}`, before: d.btlModelId });
      return { btl: null, drop: false };
    }
  }
  let program = d.program;
  if (program && !model.programs.includes(program)) {
    add({ code: "program_stripped", kind: "removed", target, reasonAr: GATE_REASONS.program_stripped, before: program });
    program = null;
  }
  const flags: string[] = [];
  const kept: BtlLine["fallback"] = [];
  for (const f of d.fallback) {
    const p = model.params.find((x) => x.key === f.key);
    const t = `${target}:${f.key}`;
    if (!p) { add({ code: "param_unknown", kind: "removed", target: t, reasonAr: GATE_REASONS.param_unknown, before: f }); continue; }
    if (f.unit && f.unit.toLowerCase().replace(/[²\s]/g, "2") !== p.unit.toLowerCase().replace(/[²\s]/g, "2")) {
      add({ code: "param_unit_mismatch", kind: "removed", target: t, reasonAr: `${GATE_REASONS.param_unit_mismatch} (${unitAr(p.unit)})`, before: f }); continue;
    }
    if (f.value < p.min || f.value > p.max) {
      add({ code: "param_out_of_range", kind: "removed", target: t, reasonAr: `${GATE_REASONS.param_out_of_range} (${arDigits(p.min)}–${arDigits(p.max)} ${unitAr(p.unit)})`, before: f }); continue;
    }
    //  G9b — المصدر: «protocol» حين كتب البروتوكولُ القيمةَ نفسَها، أو رابطٌ فُتح؛ وإلّا تُحذف.
    if (f.source === "protocol") {
      const pk = BTL_TO_PROTOCOL_KEY[f.key];
      const written = protocolLine && pk ? protocolNumberRange(protocolLine.params[pk]) : null;
      if (written === null) { add({ code: "param_unsourced", kind: "removed", target: t, reasonAr: `${GATE_REASONS.param_unsourced} — البروتوكولُ لم يكتبها رقماً`, before: f }); continue; }
      if (f.value < written.lo || f.value > written.hi) {
        const shown = written.lo === written.hi ? arDigits(written.lo) : `${arDigits(written.lo)}–${arDigits(written.hi)}`;
        add({ code: "param_differs_from_protocol", kind: "warning", target: t, reasonAr: `${GATE_REASONS.param_differs_from_protocol} (${shown})`, before: f, after: written.lo });
        flags.push(`param_differs_from_protocol:${f.key}`);
      }
    } else if (!f.source || !ctx.fetchedUrls.has(normalizeSourceUrl(f.source))) {
      add({ code: "param_unsourced", kind: "removed", target: t, reasonAr: GATE_REASONS.param_unsourced, before: f }); continue;
    }
    kept.push({ key: p.key, labelEn: p.labelEn, labelAr: p.labelAr, value: f.value, unit: p.unit, source: f.source });
  }
  for (const r of model.crossRules) {
    const w = kept.find((k) => k.key === r.whenKey);
    const li = kept.findIndex((k) => k.key === r.limitKey);
    if (w && li >= 0 && w.value > r.whenAbove && kept[li].value > r.max) {
      add({ code: "param_cross_rule", kind: "removed", target: `${target}:${r.limitKey}`, reasonAr: `${GATE_REASONS.param_cross_rule}: ${r.textAr}`, before: kept[li] });
      kept.splice(li, 1);
    }
  }
  return { btl: { modelId: model.id, modelNameEn: model.nameEn, modelNameAr: model.nameAr, program, fallback: kept, flags }, drop: false };
}

/** **البوّاباتُ كلُّها بترتيبها** (G0–G14 في §4.ha). `blocking` غيرُ فارغ ⟵ «راجِع» في الجولات، وفشلُ الوظيفة في النهائيّ. */
export function applyPlanGates(s: SubmittedPlan, ctx: GateContext): GateResult {
  const log: GateLogEntry[] = [];
  const add = (e: Omit<GateLogEntry, "at">) => log.push({ ...e, ...(ctx.at ? { at: ctx.at } : {}) });
  const library = s.mode === "library";
  const pr = library ? ctx.protocol : null;
  const plan: GatedPlan = {
    mode: s.mode, protocolId: library ? s.protocolId : null, track: s.track, startingPhase: s.startingPhase,
    totalSessions: null, sessionsPerWeek: null, sessionMinutes: null, phases: [], devices: [], removed: [], exerciseChanges: [],
    proposedCards: library ? [] : s.proposedCards, libraryProtocol: library ? null : s.libraryProtocol,
    precautionsAr: s.precautionsAr, precautionsEn: s.precautionsEn, stopRulesAr: s.stopRulesAr, stopRulesEn: s.stopRulesEn,
    homeProgramAr: s.homeProgramAr, homeProgramEn: s.homeProgramEn, goalsAr: s.goalsAr, goalsEn: s.goalsEn,
    rationaleAr: s.rationaleAr, rationaleEn: s.rationaleEn, measures: [], alternatives: [], assumptions: s.assumptions, sources: [],
    phaseNotes: s.phaseNotes,
  };
  const done = (): GateResult => ({ plan, log, blocking: log.filter((e) => e.kind === "blocking") });

  //  G0 — البوّابة.
  if (!ctx.agentGate.allowed) { add({ code: "gate_closed", kind: "blocking", target: null, reasonAr: `${GATE_REASONS.gate_closed}: ${ctx.agentGate.reason}` }); return done(); }
  let examAlerts: string[] = [];
  let scopeForbidden: GateForbidden[] = [];
  //  G0b — §4.hd: معاينةُ الإصدار الثالث — لا خطّةَ على مجموعةٍ لم تُؤكَّد أو مدخلٍ للموانع أو لسلامة التمرين لم يُسجَّل (الكاتبُ يُردّ قبلها؛ وهذه احتياط).
  if (ctx.examConfirm) {
    const issues = examConfirmIssues(ctx.examConfirm, { deviceCodes: s.devices.map((d) => d.deviceCode), library, protocolCode: library ? pr?.code ?? null : null });
    //  §4.iw — ما كان يُسأل تنبيهٌ لا مانع، والباقي مانعٌ كما كان.
    for (const i of issues) add({ code: i.code, kind: EXAM_ALERT_ONLY_CODES.has(i.code) ? "warning" : "blocking", target: i.target, reasonAr: i.reasonAr });
    examAlerts = examConfirmAlerts(issues);
    scopeForbidden = issues.flatMap((i) => (i.forbidden ?? []).map((f) => ({ ...f, source: "exam" as const })));
  }
  //  G13c — §4.ix: **خطّةٌ على بروتوكولٍ لم يعتمده المشرف** (مسوّدةُ المكتبة، أو ما حفظه Bionic AI من حالةٍ سابقة) تُكتب وتُعتمد كما كانت
  //  لمسوّدات المكتبة — **وتحمل تنبيهاً أوّلَها** (الخادمُ أوّلاً) وسطراً في سجلّ البوّابات، فلا تُقرأ كأنّها على بروتوكولٍ معتمَد.
  const protoAlerts: string[] = [];
  if (library && pr && pr.id === s.protocolId && !pr.isArchived && pr.status !== "approved") {
    const text = protocolUnapprovedAlert(pr.origin);
    //  قرارُ التبسيط (§4.iw): مسوّداتُ المكتبة الأصلية أكثرُ الأربعة والأربعين ما دام سليم لم يعتمدها — فتنبيهُها أوّلَ كلّ خطّةٍ ضجيج؛
    //  يبقى سطراً في سجلّ البوّابات، والتنبيهُ الظاهر لما اقترحه Bionic AI وحده.
    if (pr.origin === "opus") protoAlerts.push(text);
    add({ code: "protocol_unapproved", kind: "warning", target: `protocol:${pr.id}`, reasonAr: text });
  }
  //  §4.iw — **تنبيهاتُ الخطّة**: الخادمُ أوّلاً ثمّ الكاتب، بلا تكرار (والمفتاحُ غائبٌ بلا تنبيه — فبصمةُ ما قبلها كما هي).
  { const al = mergePlanAlerts(protoAlerts, examAlerts, s.alertsAr); if (al.length) plan.alerts = al; }
  //  G13b — بروتوكولُ المكتبة موجودٌ حيٌّ (والمسوّدةُ — ومنها مسوّداتُ Bionic AI منذ §4.ix — تمرّ بتنبيه G13c).
  if (library && (!pr || pr.id !== s.protocolId)) {
    add({ code: "protocol_missing", kind: "blocking", target: `protocol:${s.protocolId}`, reasonAr: GATE_REASONS.protocol_missing });
    return done();
  }
  //  §4.jk — المؤرشفُ موجود: يُعاد إلى الكاتب في جولاته، وفي الأخيرة تنبيهٌ لا منع (قاعدةُ المالك «التنبيه بدل الحظر»).
  if (library && pr?.isArchived) add({ code: "protocol_archived", kind: ctx.final ? "warning" : "blocking", target: `protocol:${pr!.id}`, reasonAr: GATE_REASONS.protocol_archived });
  //  G13g — §4.ix (المراجعة): **مسوّدةُ Bionic AI لحالةٍ بعد عملية** على مريضٍ لا تسجّل معاينتُه العمليةَ نفسَها: القيودُ الافتراضية بعد العملية تُعرف
  //  برمز بروتوكول المكتبة (`PROTOCOL_PROCEDURE`) ورمزُ المسوّدة `opus-<id>` ليس منها — فلا تُكتب خطّةٌ عليها تسقط عنها تلك القيودُ بصمت.
  if (library && pr && pr.origin === "opus" && pr.sourcePostOp?.length
    && pr.sourcePostOp.some((p) => !(ctx.examPostOp ?? []).includes(p))) {
    add({ code: "protocol_postop_unrecorded", kind: "blocking", target: `protocol:${pr.id}`, reasonAr: GATE_REASONS.protocol_postop_unrecorded });
    return done();
  }

  // ── الجرعة (G10 · G10b · G10c) ──
  const ceiling = pr ? protocolSessionCeiling(pr) : TOTAL_SESSIONS_MAX;
  let total = s.dose.totalSessions;
  if (total === null) total = pr ? pr.totalSessions : (s.phases.length ? Math.max(0, ...s.phases.map((p) => p.sessionTo ?? 0)) || null : null);
  if (total === null) add({ code: "dose_missing", kind: "blocking", target: "dose.total_sessions", reasonAr: GATE_REASONS.dose_missing });
  else if (total < 1 || total > ceiling) {
    const t = clampInt(total, 1, ceiling);
    add({ code: "sessions_clamped", kind: "clamped", target: "dose.total_sessions", reasonAr: `${GATE_REASONS.sessions_clamped} (1–${arDigits(ceiling)})`, before: total, after: t });
    total = t;
  }
  const spwMax = pr?.sessionsPerWeek ? Math.min(7, pr.sessionsPerWeek) : 7;
  let spw = s.dose.sessionsPerWeek ?? pr?.sessionsPerWeek ?? null;
  if (spw !== null && (spw < 1 || spw > spwMax)) {
    const v = clampInt(spw, 1, spwMax);
    add({ code: "spw_clamped", kind: "clamped", target: "dose.sessions_per_week", reasonAr: `${GATE_REASONS.spw_clamped} (1–${arDigits(spwMax)})`, before: spw, after: v });
    spw = v;
  }
  const minMax = pr?.sessionMinutes ? Math.min(90, pr.sessionMinutes) : 90;
  let minutes = s.dose.sessionMinutes ?? pr?.sessionMinutes ?? null;
  if (minutes !== null && (minutes < 10 || minutes > minMax)) {
    const v = clampInt(minutes, Math.min(10, minMax), minMax);
    add({ code: "session_minutes_clamped", kind: "clamped", target: "dose.session_minutes", reasonAr: `${GATE_REASONS.session_minutes_clamped} (10–${arDigits(minMax)})`, before: minutes, after: v });
    minutes = v;
  }
  const dose = normalizeDose({ sessionsPerWeek: spw, durationWeeks: null, totalSessions: total });
  const de = doseError(dose);
  if (de) add({ code: "dose_invalid", kind: "blocking", target: "dose", reasonAr: de });
  plan.totalSessions = total; plan.sessionsPerWeek = spw; plan.sessionMinutes = minutes;

  // ── المراحلُ والتمارين ──
  if (library && pr) {
    const built = buildLibraryPlan(pr, s, ctx.exercises, total ?? pr.totalSessions ?? 1, log, ctx.at, spw);
    plan.phases = built.phases; plan.exerciseChanges = built.changes;
    if (built.droppedGoals.length) plan.droppedGoals = built.droppedGoals;
    //  نصٌّ منسوخ يذكر زيارةً بعد آخر الخطّة — حين قصُر العددُ عن البروتوكول وحده (تمديدُ البروتوكول بعد آخر زياراته مقصود): يُحذف (§4.iv).
    if (staleCleanupApplies(total, pr.totalSessions)) {
      const st = stripStaleVisitReferences(plan.phases, total);
      plan.phases = st.phases;
      for (const e of st.entries) add(e);
    }
    if (s.measures.length) add({ code: "measures_from_protocol", kind: "info", target: "measures", reasonAr: GATE_REASONS.measures_from_protocol });
  } else {
    plan.phases = s.phases.map((p, i) => ({
      position: i + 1, nameAr: p.nameAr || `المرحلة ${arDigits(i + 1)}`, nameEn: p.nameEn || `Phase ${i + 1}`, sessionFrom: p.sessionFrom, sessionTo: p.sessionTo,
      timeframe: null, timeframeEn: null, goals: p.goalsAr, goalsEn: p.goalsEn, education: p.educationAr, educationEn: p.educationEn,
      progressCriteria: p.progressAr, progressCriteriaEn: p.progressEn, notes: null, notesEn: null,
      exercises: p.exercises.flatMap((x): BuiltPhaseExercise[] => {
        if (x.exerciseId !== null) {
          const ex = ctx.exercises.get(x.exerciseId);
          if (!ex) { add({ code: "exercise_missing", kind: "removed", target: `exercise:${x.exerciseId}`, reasonAr: GATE_REASONS.exercise_missing }); return []; }
          if (ex.archived) { add({ code: "exercise_archived", kind: "removed", target: `exercise:${x.exerciseId}`, reasonAr: GATE_REASONS.exercise_archived }); return []; }
        }
        return [{ exerciseId: x.exerciseId, proposedKey: x.proposedKey, sets: x.sets, reps: x.reps, holdSeconds: x.holdSeconds, restSeconds: x.restSeconds,
          doseNote: x.doseNoteAr, doseNoteEn: x.doseNoteEn, note: x.whyEn, noteEn: x.whyEn }];
      }),
    }));
    //  G11 — نطاقاتُ المراحل متّصلةٌ من ١ إلى العدد.
    if (total !== null && plan.phases.length) {
      let ok = plan.phases[0].sessionFrom === 1 && plan.phases[plan.phases.length - 1].sessionTo === total;
      for (let i = 0; ok && i < plan.phases.length; i++) {
        const p = plan.phases[i];
        if (p.sessionFrom === null || p.sessionTo === null || p.sessionTo < p.sessionFrom) ok = false;
        else if (i > 0 && p.sessionFrom !== (plan.phases[i - 1].sessionTo ?? 0) + 1) ok = false;
      }
      if (!ok) {
        plan.phases = rescalePhaseRanges(plan.phases.map((p) => ({ ...p, sessionFrom: null, sessionTo: null })), null, total);
        add({ code: "phase_ranges_fixed", kind: "clamped", target: "phases", reasonAr: GATE_REASONS.phase_ranges_fixed });
      }
    }
    //  G13c — المقاييس.
    const seenM = new Set<string>();
    for (const m of s.measures) {
      if (!m.code || !m.nameAr || !m.nameEn || !Number.isFinite(m.min) || !Number.isFinite(m.max) || m.min >= m.max || seenM.has(m.code) || plan.measures.length >= 10) {
        add({ code: "measure_dropped", kind: "removed", target: `measure:${m.code}`, reasonAr: GATE_REASONS.measure_dropped, before: m }); continue;
      }
      seenM.add(m.code); plan.measures.push(m);
    }
  }
  //  G12d — §4.ib **قرارُ جرعة كلّ تمرين** (المركزُ والبيتُ منفصلان): يُطبَّق على تمرين المرحلة بعينه، ونصُّ الجرعة القديم يُمحى؛
  //  وقرارٌ لتمرينٍ ليس في المرحلة يُسجَّل ويُتجاهل (لا يُنسب إلى غيره).
  for (const d of s.exerciseDoses ?? []) {
    const ph = plan.phases.find((p) => p.position === d.phase);
    const x = ph?.exercises.find((e) => (d.exerciseId !== null ? e.exerciseId === d.exerciseId : Boolean(d.proposedKey) && e.proposedKey === d.proposedKey));
    if (!x) { add({ code: "exercise_dose_unmatched", kind: "removed", target: `exercise:${d.phase}:${d.exerciseId ?? d.proposedKey}`, reasonAr: GATE_REASONS.exercise_dose_unmatched, before: d }); continue; }
    applyExerciseDose(x, d);
  }
  //  G12c — جرعةُ التمرين بحدود قيود القاعدة.
  for (const ph of plan.phases) for (const x of ph.exercises) {
    const before = { sets: x.sets, reps: x.reps, holdSeconds: x.holdSeconds, restSeconds: x.restSeconds };
    if (x.sets !== null) x.sets = clampInt(x.sets, 1, 10);
    if (x.reps !== null) x.reps = clampInt(x.reps, 1, 100);
    if (x.holdSeconds !== null) x.holdSeconds = x.holdSeconds <= 0 ? null : clampInt(x.holdSeconds, 1, 600);
    if (x.restSeconds !== null) x.restSeconds = clampInt(x.restSeconds, 0, 600);
    const after = { sets: x.sets, reps: x.reps, holdSeconds: x.holdSeconds, restSeconds: x.restSeconds };
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      add({ code: "exercise_dose_clamped", kind: "clamped", target: `exercise:${x.exerciseId ?? x.proposedKey}`, reasonAr: GATE_REASONS.exercise_dose_clamped, before, after });
    }
  }
  //  G11b — مرحلةُ البدء.
  const nPh = Math.max(1, plan.phases.length);
  if (plan.startingPhase < 1 || plan.startingPhase > nPh) {
    const v = clampInt(plan.startingPhase, 1, nPh);
    add({ code: "starting_phase_clamped", kind: "clamped", target: "starting_phase", reasonAr: GATE_REASONS.starting_phase_clamped, before: plan.startingPhase, after: v });
    plan.startingPhase = v;
  }

  // ── الأجهزة (G1–G9b) ──
  for (const r of s.removedDevices) plan.removed.push({ deviceCode: r.deviceCode, reasonAr: r.reasonAr, by: "model", code: null });
  const forbidden = new Map<string, GateForbidden[]>();
  for (const f of [...ctx.forbidden, ...scopeForbidden]) forbidden.set(f.deviceCode, [...(forbidden.get(f.deviceCode) ?? []), f]);
  const seen = new Set<string>();
  const drop = (code: string, deviceCode: string, reasonAr: string) => {
    add({ code, kind: "removed", target: `device:${deviceCode}`, reasonAr });
    plan.removed.push({ deviceCode, reasonAr, by: "gate", code });
  };
  for (const d of s.devices) {
    //  §4.is — المكرّرُ **السطرُ** نفسُه (الجهازُ باستعماله): استعمالان للتحفيز ليسا تكراراً.
    const lk = snapLineKey(d);
    if (!ctx.knownDeviceCodes.has(d.deviceCode)) { drop("unknown_device", d.deviceCode, GATE_REASONS.unknown_device); continue; }
    if (seen.has(lk)) { drop("duplicate_device", d.deviceCode, GATE_REASONS.duplicate_device); continue; }
    seen.add(lk);
    const fb = forbidden.get(d.deviceCode);
    if (fb) {
      const byApprover = fb.some((f) => f.source === "approver");
      drop("forbidden", d.deviceCode, `${byApprover && !fb.some((f) => f.source === "exam") ? "ممنوعٌ بقرار المعتمِد" : "ممنوعٌ بالمعاينة"}: ${fb.map((f) => f.reasonAr).join("؛ ")}`);
      continue;
    }
    if (!ctx.branchAvailable.has(d.deviceCode)) { drop("unavailable_in_branch", d.deviceCode, GATE_REASONS.unavailable_in_branch); continue; }
    let line: GateProtocolDevice | null = null;
    let use = d.use;
    if (library && pr) {
      line = pr.devices.find((l) => snapLineKey(l) === lk) ?? null;
      //  §4.is — جهازٌ فُصل في البروتوكول إلى استعمالات ولم يُسمَّ استعمالُه.
      if (!line && !variantOf(d.variantKey) && pr.devices.some((l) => l.deviceCode === d.deviceCode)) {
        drop("not_in_protocol", d.deviceCode, `${GATE_REASONS.not_in_protocol} — للجهاز في البروتوكول أكثرُ من استعمال، فيُسمّى استعمالُه (variant_key)`); continue;
      }
      if (!line) { drop("not_in_protocol", d.deviceCode, GATE_REASONS.not_in_protocol); continue; }
      if (line.centreUse === "not_used") { drop("not_used", d.deviceCode, GATE_REASONS.not_used); continue; }
      if (line.centreUse === "adjunct" && use === "core") {
        add({ code: "use_clamped", kind: "clamped", target: `device:${d.deviceCode}`, reasonAr: GATE_REASONS.use_clamped, before: "core", after: "adjunct" });
        use = "adjunct";
      }
      if (d.evidence && d.evidence !== line.evidence) {
        add({ code: "evidence_from_protocol", kind: "info", target: `device:${d.deviceCode}`, reasonAr: GATE_REASONS.evidence_from_protocol, before: d.evidence, after: line.evidence });
      }
    } else if (d.evidence === "not_recommended") { drop("not_recommended", d.deviceCode, GATE_REASONS.not_recommended); continue; }
    //  G5 — الدقائق.
    const minCap = Math.min(line?.minutes ?? 60, minutes ?? 60);
    let dm = d.minutes;
    if (dm !== null && (dm < 1 || dm > minCap)) {
      const v = clampInt(dm, 1, minCap);
      add({ code: "minutes_clamped", kind: "clamped", target: `device:${d.deviceCode}`, reasonAr: `${GATE_REASONS.minutes_clamped} (1–${arDigits(minCap)})`, before: dm, after: v });
      dm = v;
    }
    if (dm === null && line?.minutes) dm = Math.min(line.minutes, minCap);
    //  G6 — الموعدُ الدوريّ.
    let everyDays = d.everyDays; let times = d.times;
    if (line) {
      //  §4.ia — **الجرعةُ الفردية داخل المرجعية**: التباعدُ من البروتوكول (فترةُ التعافي لا تُخترع ولا تقصر)، وعددُ المرّات للمريض لا يزيد عليه.
      const ind = individualSchedule({ everyDays, times }, line);
      if (ind.entry) add({ ...ind.entry, target: `device:${d.deviceCode}` });
      everyDays = ind.everyDays; times = ind.times;
    } else {
      const okE = everyDays === null || (everyDays >= 1 && everyDays <= 60);
      const okT = times === null || (times >= 1 && times <= 30 && everyDays !== null);
      if (!okE || !okT) { add({ code: "schedule_invalid", kind: "clamped", target: `device:${d.deviceCode}`, reasonAr: GATE_REASONS.schedule_invalid, before: { everyDays, times } }); everyDays = null; times = null; }
    }
    //  G7–G9b — موديلُ BTL وبرنامجُه وقيمُه.
    const b = gateBtl(d, line, ctx, add);
    if (b.drop) { plan.removed.push({ deviceCode: d.deviceCode, reasonAr: GATE_REASONS.btl_model_missing, by: "gate", code: "btl_model_missing" }); continue; }
    //  المدّةُ في الإعدادات بدقائق الخطّة — لا ١٥ في الجدول و٢٠ في الإعدادات.
    const pm = paramsAtPlanMinutes(line?.params, dm);
    if (pm.from !== null) add({ code: "device_minutes_from_plan", kind: "info", target: `device:${d.deviceCode}`,
      reasonAr: `المدّة عُدّلت من ${pm.from} إلى ${dm}`, before: pm.from, after: dm });
    plan.devices.push({
      deviceCode: d.deviceCode, use, minutes: dm, everyDays, times,
      parameters: [line?.parameters, btlLineText(b.btl, "ar")].filter(Boolean).join("\n") || null,
      parametersEn: [line?.parametersEn, btlLineText(b.btl, "en")].filter(Boolean).join("\n") || null,
      note: [line?.note, d.reasonAr].filter(Boolean).join("\n") || null, noteEn: [line?.noteEn, d.reasonEn].filter(Boolean).join("\n") || null,
      evidence: line ? line.evidence : d.evidence, reasonAr: d.reasonAr, reasonEn: d.reasonEn, btl: b.btl, protocolParams: pm.params,
      protocolEveryDays: line?.everyDays ?? null, protocolTimes: line?.times ?? null, afterBlock: d.afterBlock ?? null, reassessAr: d.reassessAr ?? null,
      visitsFrom: d.visitsFrom ?? null, visitsTo: d.visitsTo ?? null,
      ...(variantOf(d.variantKey) ? { variantKey: variantOf(d.variantKey), variantAr: line?.variantAr ?? null, variantEn: line?.variantEn ?? null } : {}),
    });
    //  G9c — §4.ir (قرارُ سليم ٢): **جهازٌ بلا إعداداتٍ مكتوبة يعمل ببرنامجه الداخليّ** — سطرُ علمٍ للمعتمِد، لا تنبيهٌ ولا منعٌ ولا حذف
    //  (كان «لا يجد المعالجُ ما يضبط» تنبيهاً). ولا قيمةَ تُخترع.
    const modelHasParams = b.btl ? (btlModelById(b.btl.modelId)?.params.length ?? 0) > 0 : false;
    const protoHasSettings = Boolean(line && (line.parameters?.trim() || Object.values(line.params ?? {}).some((v) => String(v ?? "").trim())));
    if (modelHasParams && !b.btl!.program && b.btl!.fallback.length === 0 && !protoHasSettings) {
      add({ code: "internal_program", kind: "info", target: `device:${d.deviceCode}`, reasonAr: GATE_REASONS.internal_program });
    }
  }
  if (library && pr) {
    for (const l of pr.devices) {
      if (l.centreUse !== "not_used" && !seen.has(snapLineKey(l)) && !s.removedDevices.some((r) => r.deviceCode === l.deviceCode)) {
        add({ code: "protocol_device_omitted", kind: "info", target: `device:${snapLineKey(l)}`, reasonAr: GATE_REASONS.protocol_device_omitted });
      }
    }
    //  G14c — §4.ir (قرارُ سليم ١): **الأجهزةُ بترتيب الدليل** — ما الإرشاداتُ ضدّه لا يُستعمل بجانب جهازٍ يسنده الدليل (يُحذف)، ووحده مانعٌ ما دام
    //  جهازٌ مسموحٌ يسنده الدليل لم يُختر ولم يُذكر سببُ تركه، وإلّا تنبيهٌ للمعتمِد. والأجهزةُ تبقى إلزامية (G14b).
    const againstIn = plan.devices.filter((d) => d.deviceCode !== EXERCISE_DEVICE_CODE && isAgainstEvidence(d.evidence));
    if (againstIn.length) {
      if (plan.devices.some((d) => d.deviceCode !== EXERCISE_DEVICE_CODE && !isAgainstEvidence(d.evidence))) {
        //  §4.is — بالسطر: استعمالٌ ضدّه الدليلُ يُحذف ولا يأخذ معه استعمالاً آخر للجهاز نفسِه يسنده الدليل.
        const gone = new Set(againstIn.map(snapLineKey));
        plan.devices = plan.devices.filter((d) => !gone.has(snapLineKey(d)));
        for (const d of againstIn) drop("against_evidence_device", d.deviceCode, GATE_REASONS.against_evidence_device);
      } else {
        const tiers = allowedPlanDeviceTiers(ctx, true);
        const explained = (code: string) => plan.removed.some((r) => r.deviceCode === code && r.reasonAr.trim().length >= 3);
        const unexplained = tiers.preferred.filter((c) => !explained(c));
        if (unexplained.length) add({ code: "against_device_preferred_exists", kind: ctx.final ? "warning" : "blocking", target: "devices", reasonAr: GATE_REASONS.against_device_preferred_exists, after: unexplained });
        else if (tiers.preferred.length) add({ code: "against_device_only", kind: "warning", target: "devices", reasonAr: GATE_REASONS.against_device_only, after: tiers.preferred });
      }
    }
    //  G4e — بلا جهازٍ أساسيّ: تنبيهٌ لا منع.
    if (!plan.devices.some((d) => d.use === "core")) add({ code: "no_core_device", kind: "warning", target: "devices", reasonAr: GATE_REASONS.no_core_device });
  }

  // ── المصادر (G13 · G13a) ──
  const inFetched = (u: string) => ctx.fetchedUrls.has(normalizeSourceUrl(u));
  if (library) {
    for (const src of s.sources) {
      if (src.url && (inFetched(src.url) || ctx.searchedUrls.has(normalizeSourceUrl(src.url)))) plan.sources.push(src);
      else add({ code: "source_dropped", kind: "removed", target: src.url || src.title, reasonAr: GATE_REASONS.source_dropped });
    }
  } else {
    if (!s.sources.length) add({ code: "sources_missing", kind: ctx.final ? "warning" : "blocking", target: "sources", reasonAr: GATE_REASONS.sources_missing });
    for (const src of s.sources) {
      if (!src.url || !inFetched(src.url)) add({ code: "source_not_fetched", kind: "blocking", target: src.url || src.title, reasonAr: GATE_REASONS.source_not_fetched });
      else plan.sources.push(src);
    }
    for (const c of s.proposedCards) {
      if (!c.sourceUrl || !inFetched(c.sourceUrl)) add({ code: "source_not_fetched", kind: "blocking", target: `card:${c.key}`, reasonAr: GATE_REASONS.source_not_fetched });
      //  G13d — قوائمُ النوع والمنطقة (قيودُ ١١٨ و١٨١).
      if (!(EXERCISE_KINDS as readonly string[]).includes(c.kind) || !(BODY_REGIONS as readonly string[]).includes(c.region)) {
        add({ code: "card_enum_invalid", kind: "blocking", target: `card:${c.key}`, reasonAr: `${GATE_REASONS.card_enum_invalid} (${c.kind}/${c.region})` });
      }
    }
    const lp = s.libraryProtocol;
    if (lp && (!(PROTOCOL_CATEGORIES as readonly string[]).includes(lp.category) || !(AGE_GROUPS as readonly string[]).includes(lp.ageGroup))) {
      add({ code: "protocol_enum_invalid", kind: "blocking", target: "library_protocol", reasonAr: `${GATE_REASONS.protocol_enum_invalid} (${lp.category}/${lp.ageGroup})` });
    }
    //  G13f — نصُّ البروتوكول العامّ والبطاقات لا يحمل هويّةَ المريض.
    const generic = [lp ? Object.values(lp).filter((v) => typeof v === "string").join("\n") : "",
      ...s.proposedCards.map((c) => [c.nameAr, c.nameEn, c.purposeEn, c.stepsAr, c.stepsEn, c.stopIfAr, c.stopIfEn].filter(Boolean).join("\n"))].join("\n");
    if (findAuthoredLeaks(generic, ctx.ids).length) add({ code: "generic_text_identifier", kind: "blocking", target: "library_protocol", reasonAr: GATE_REASONS.generic_text_identifier });
  }
  //  G13e — البدائلُ من المكتبة.
  for (const a of s.alternatives) {
    if (ctx.libraryIds.has(a.protocolId)) plan.alternatives.push(a);
    else add({ code: "alternative_unknown", kind: "removed", target: `protocol:${a.protocolId}`, reasonAr: GATE_REASONS.alternative_unknown });
  }
  //  G14 — خطّةٌ بلا جهازٍ ولا تمرين.
  const exerciseCount = plan.phases.reduce((n, p) => n + p.exercises.length, 0);
  if (!plan.devices.length && !exerciseCount) add({ code: "empty_plan", kind: "blocking", target: null, reasonAr: GATE_REASONS.empty_plan });
  //  G14b — **الأجهزةُ مطلوبة** (قاعدةُ سليم ٢٠٢٦-١٢-٠٣): «راجِع» للكاتب في جولاته ما دام جهازٌ مسموح، وإلّا سطرٌ يقول لماذا.
  //  §4.jj — **تنبيهٌ لا منع** (قرارُ المالك ٢٠٢٦-١٢-٠٨ «نبّهني فقط»): بعد آخر جولة وعند الحفظ تنبيهٌ — لا تفشل الوظيفة بلا جهاز.
  if (planDeviceCount(plan.devices) === 0) {
    const allowed = allowedPlanDevices(ctx, library);
    if (allowed.length) add({ code: "no_device", kind: ctx.final ? "warning" : "blocking", target: "devices", reasonAr: GATE_REASONS.no_device, after: allowed });
    else add({ code: "no_device_allowed", kind: "warning", target: "devices", reasonAr: GATE_REASONS.no_device_allowed });
  }
  //  G15 — **الاحتياطاتُ الإلزامية من المعاينة** (تقريرُ وكيل المتصفّح، قرارُ المالك ٢٠٢٦-١١-٣٠): تُكتب في الخطّة حتماً ولا يملك الكاتبُ حذفَها،
  //  والخاصّةُ بجهازٍ حين يبقى فيها. ولا تتكرّر إن كتبها الكاتبُ نفسُه.
  const kept = new Set(plan.devices.map((d) => d.deviceCode));
  for (const pr0 of ctx.examPrecautions ?? []) {
    if (pr0.deviceCode && !kept.has(pr0.deviceCode)) continue;
    if (!(plan.precautionsAr ?? "").includes(pr0.ar)) plan.precautionsAr = [plan.precautionsAr, pr0.ar].filter(Boolean).join("\n");
    if (!(plan.precautionsEn ?? "").includes(pr0.en)) plan.precautionsEn = [plan.precautionsEn, pr0.en].filter(Boolean).join("\n");
    add({ code: "exam_precaution_added", kind: "info", target: pr0.deviceCode ? `device:${pr0.deviceCode}` : null, reasonAr: GATE_REASONS.exam_precaution_added });
  }
  return done();
}

/** الأجهزةُ الممنوعة كما تُعطى للبوّابة وللنموذج: المعاينةُ ثمّ ما أضافه المعتمِد. */
export function mergeForbidden(exam: readonly { deviceCode: string; reasonAr: string }[], approver: readonly { deviceCode: string; reasonAr: string }[]): GateForbidden[] {
  return [...exam.map((f) => ({ ...f, source: "exam" as const })), ...approver.map((f) => ({ ...f, source: "approver" as const }))];
}
