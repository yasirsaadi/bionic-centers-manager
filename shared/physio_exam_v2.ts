// **معاينةُ العلاج الطبيعي الإلزامية — الاستمارة `BC-PT-02`** (§4.gz، قرارُ المالك ٢٠٢٦-١١-٢٧).
//
// قرارُ المالك: «المعاينةُ إلزاميةٌ منظَّمة» — وهو **ينقض** قرارَ ٢٠٢٦-١٠-١٠ («لا خانةَ إلزامية»، §4.da) **للاستمارة الجديدة وحدها**:
// ما خُزّن بالأولى (`BC-PT-01`) يبقى مقروءاً في كلّ مكان، وتنقيحُه يبقى كما كان بلا إلزام. والثانيةُ ثلاثُ بطاقات فوق أقسام الأولى:
//   ١. **النواة** — لكلّ مريض: مجموعةُ التشخيص (أربعَ عشرةَ مجموعة مغلقة) والتشخيصُ نصّاً والعمرُ والجهةُ وبدايةُ الأعراض والعمليةُ
//      والألمُ والتهيّجُ والإحساسُ والإبلاغُ عن الحرارة والمشيُ والمزروعُ والمعدنُ والحملُ والأدويةُ والأمراضُ… وكلُّ سؤالٍ بشرطه
//      (الحملُ للأنثى في سنّ الإنجاب، وسكّرُ الأساس لمريض الإنسولين، والمعدنُ حين عمليةٌ أو كسرٌ أو بتر — نقدُ التصميم §ج.١٨).
//   ٢. **وحدةُ المجموعة** — خاناتُها الإلزامية وحدها ما يقرّر المسارَ أو البوّابة (GMFCS · هون-ياهر · EDSS · AIS ومستواه · مستوى K ·
//      STarT Back · مرحلةُ ISL · كوب وريسر · DAS28 · هاوس-براكمان…)، والمقاييسُ الأخرى اختيارية (نقدُ التصميم §ج.٢٠).
//   ٣. **العلاماتُ الحمراء** — ثمانٍ عامّة لكلّ مريض (نقدُ التصميم §ج.١٩) وما يخصّ المجموعة؛ كلُّ سؤالٍ نعم/لا، و«لا شيء ممّا سبق» بضغطة.
// والأقسامُ المُعادة من الأولى بخاناتها نفسِها: الإحساسُ (إلزاميٌّ هنا) وقوةُ العضلات وأشورث والحالةُ الوظيفية.
//
// **ومصفوفةُ الموانع حتمية** (`forbiddenDevices`) بتصحيحات الناقد: حدُّ الضغط لكلّ بروتوكول لا بوّابةٌ عامّة في المعاينة (§أ.١ و§ج.١٧)،
// ولا قاعدةَ INR بلا مصدر (§أ.٣)، ومنعُ الروبوت بـFAC للجلطة وحدها (§أ.٥)، والصيامُ والصرعُ وكبتُ المناعة والوزنُ وحاصراتُ بيتا
// وتاريخُ البوتوكس خاناتٌ في النواة (§ب.٦–١٥). والمرجعُ الكامل: `exam_design.json` (تصميمُ المعاينة من البروتوكولات الأربعة والأربعين ونقدُه).
//
// هذا الملفُّ **المصدرُ الواحد**: الخادمُ يفحص به قبل أيّ كتابة، والشاشةُ تعرض به وتفحص قبل الإرسال، و«اقترح خطّة» يقرأ نصَّه الإنجليزي.
import { MOVEMENT_RESTRICTION_OPTIONS } from "./physio_constraint_gate";
import { SURGEON_ORDER_OPTIONS } from "./physio_postop_defaults";
import { toEnglishDigits } from "./digits";
import { otherGroupTextConflicts, TEXT_SAFETY_KEYS } from "./physio_exam_text_safety";
import {
  PT_FORM_CODE, PT_FORM_CODE_V2, PT_FORM_VERSION, PT_SENSATION, assessmentAsEnglishText, assessmentGaps, assessmentGapsText, assessmentSummaryAr,
  emptyInitialAssessment, parseInitialAssessment, sensationNeedsRegions, optLabel, type Opt, type PhysioInitialAssessment,
} from "./physio_initial_assessment";
import { arDigits } from "./physio_exercises";

export { PT_FORM_CODE_V2 };
export const PT_FORM_VERSION_V2 = 2;
/** **«تشخيصٌ حرّ + ورقةُ سلامةٍ قصيرة»** (§4.hd، طلبُ المالك ٢٠٢٦-١١-٢٨): الاستمارةُ نفسُها `BC-PT-02` بإصدارٍ ثالث — التشخيصُ نصٌّ حرٌّ إلزاميّ،
 *  وورقةُ السلامة (`V3_REQUIRED_CORE`) والعلاماتُ الحمراء الأربعون كلُّها إلزامية، وكلُّ ما عداها اختياريّ يسأل عنه Bionic AI. والمجهولُ أسوأُ قيمه
 *  في الموانع الحتمية (`forbiddenDevices`). والثانيةُ الموقَّعة تبقى بقواعدها كلِّها. */
export const PT_FORM_VERSION_V3 = 3;
export type ExamRuleset = "v2" | "v3";

const o = (code: string, en: string, ar: string): Opt => ({ code, en, ar });

export type V2Value = string | number | string[] | null;
export type V2Values = Record<string, V2Value>;
/** «نعم» · «لا» · **«غير معروف — لم يُفحص»** (الثالثةُ وحدها — طلبُ المالك ٢٠٢٦-١٢-٠٥، §4.iv): المجهولُ ليس «لا» أبداً ولا يصير «نعم» —
 *  لا طوارئَ ولا اعتمادَ منه، والأجهزةُ التي تمنعها العلامةُ تُمنع بسببه (`rulesOf`)، والطارئةُ وفي اليوم نفسه تمنع الخطّةَ حتى تُفحص (`agentGateFor`). */
export type RedFlagAnswer = "yes" | "no" | "unknown";
export const RED_FLAG_UNKNOWN = "unknown" as const;

/** **ما يُخزَّن مع المعاينة** — خاناتُ الأولى كلُّها (المُعادُ منها يُقرأ كما هو) وفوقها الثلاث. */
export interface PhysioExamV2 extends PhysioInitialAssessment {
  form: typeof PT_FORM_CODE_V2;
  version: typeof PT_FORM_VERSION_V2 | typeof PT_FORM_VERSION_V3;
  core: V2Values;
  module: V2Values;
  redFlags: Record<string, RedFlagAnswer>;
  /** §4.hd — **مَن كتب الخانةَ بجواب سؤالٍ لـ Bionic AI** (`core.x` · `module.x`). يكتبه الخادمُ وحده (لا يُقبل من العميل)، ويسقط حين يغيّر الفاحصُ الخانة. */
  fieldSources?: Record<string, ExamFieldSource>;
  /** §4.hd (المراجعة) — **ما أكّده الفاحصُ من تنبيهات النصّ الحرّ** (`textSafetyHitsOf`): مفاتيحُ ورقة السلامة التي قال فيها «الورقةُ صحيحة رغم ما في النصّ». للثالثة وحدها. */
  textSafetyAck?: string[];
  /** §4.hf — **كُتبت بالاستمارة الأولى ثمّ فُتح قسمُ Bionic AI فوقها**: أقسامُ الأولى كاملةٌ فيها («لا ينطبق» والألمُ وتاريخُ العملية) فتُعرض كلُّها. للثالثة وحدها. */
  carriesV1?: boolean;
  /** **ما قال فيه الفاحصُ «غير معروف / لم يُقَس»** جواباً لسؤال Bionic AI (تقريرُ وكيل المتصفّح — قرارُ المالك ٢٠٢٦-١١-٣٠): الخانةُ تبقى فارغة فتُعامَل بأسوأ قيمها
   *  في الموانع، ولا تُطلب ثانيةً قبل الخطّة، ويذكرها Bionic AI نقصاً في خطّته. للثالثة وحدها، وتسقط حين تُملأ الخانة (`canBeUnknown`). */
  unknownFields?: string[];
  /** **«غير معروف / لم يُقَس» لخانةٍ نصّية أو تاريخ في ورقة السلامة** (طلبُ المالك ٢٠٢٦-١٢-٠٥ — §4.iv): تاريخُ العملية وتاريخُ الحقنة وموضعُ الجرح
   *  والجهازُ المزروع بالتحديد والإحساسُ ومناطقُه. تبقى الخانةُ فارغةً وتُعدّ مُجابةً، وتُعامَل بأسوأ قيمها (`SHEET_UNKNOWN_FREE_KEYS`). للثالثة وحدها. */
  sheetUnknown?: string[];
  /** **إصدارُ ورقة السلامة** (مراجعةُ الفرع ٢٠٢٦-١١-٣٠): `2` — فيها «أين الجرح» و«موضعُه» و«جلطةٌ وريدية سابقة» إلزاميةً؛ و`3` (قرارُ المالك ٢٠٢٦-١٢-٠١
   *  بجواب سليم) — وفيها «إذنُ الطبيب المشرف بالعلاج بالضغط» بعد الجلطة. يختمه الخادمُ عند التوقيع والتنقيح من الاستمارة؛
   *  والغيابُ (معاينةٌ ثالثةٌ وُقّعت قبلها) لا يجعلها ناقصةً — وموانعُ المجهول تبقى (الضغطُ ممنوعٌ «لم يُسجَّل بعد» حتى تُكتب الجلطة). للثالثة وحدها. */
  sheetRev?: number;
}
/** إصدارُ ورقة السلامة الحاليّ — وخاناتُه الجديدة إلزاميةٌ فيه وحده. */
export const V3_SHEET_REV = 5;
/** خاناتُ ورقة السلامة الجديدة وأوّلُ إصدارٍ تُلزَم فيه — المعاينةُ الموقَّعة قبله لا تصير ناقصةً بها. */
const SHEET_KEY_REV: Readonly<Record<string, number>> = { skinLocation: 2, skinSite: 2, vteHistory: 2, vteClearance: 3, sensationInArea: 4, inflammationStage: 5 };
const sheetRevOf = (a: unknown): number => {
  const n = a && typeof a === "object" ? (a as any).sheetRev : null;
  return Number.isInteger(n) && n >= 2 && n <= V3_SHEET_REV ? n : 1;
};
export interface ExamFieldSource { by: number | null; byName: string | null; jobId: number; round: number; version: number; at: string }

/** **قواعدُ أيّ إصدار** — `version: 3` ⟵ v3، وغيرُه (والمخزَّنُ بلا إصدار) ⟵ v2. **ولا يقرأ `version` غيرُ هذه الدالّة في هذا الملفّ.** */
export const examRuleset = (a: unknown): ExamRuleset => (a && typeof a === "object" && (a as any).version === PT_FORM_VERSION_V3 ? "v3" : "v2");

/** قيمةُ «غير معروف / لم يُقَس» في جواب سؤال Bionic AI — لا تُكتب في الخانة أبداً، بل في `unknownFields`. */
export const EXAM_UNKNOWN_VALUE = "__unknown__";

export const isExamV2 = (a: unknown): a is PhysioExamV2 =>
  Boolean(a && typeof a === "object" && (a as any).form === PT_FORM_CODE_V2);

// ══ أنواعُ الخانات ═══════════════════════════════════════════════════════════════════════════════
export type V2Kind = "choice" | "multi" | "yesno" | "int" | "num" | "date" | "text";

export interface V2Ctx {
  core: V2Values;
  module: V2Values;
  group: string | null;
  condition: string | null;
  ageYears: number | null;
  sex: string | null;
  ruleset: ExamRuleset;
  /** إصدارُ ورقة السلامة (`sheetRev`) — ١ للقديمة. */
  sheetRev: number;
  /** الإحساسُ (خانةُ الأولى العُليا `sensation`) — يُظهر «هل نقصُ الإحساس داخل منطقة العلاج؟» (الإصدار ٤). */
  sensation?: string | null;
}

export interface V2Field {
  key: string;
  ar: string;
  en: string;
  kind: V2Kind;
  options?: readonly Opt[];
  /** في `multi`: الرمزُ أو الرموزُ التي لا تجتمع مع غيرها («لا شيء» و«غير معروف»). أوّلُها يغلب حين يُختار أكثرُ من واحد. */
  exclusive?: string | readonly string[];
  min?: number;
  max?: number;
  /** في `num`: الخطوة (EDSS بنصف درجة). */
  step?: number;
  unit?: string;
  unitEn?: string;
  /** إلزاميٌّ (حين يكون ظاهراً). */
  required?: boolean | ((c: V2Ctx) => boolean);
  /** يظهر ويُخزَّن حين يصدق — وإلّا يُمحى. */
  when?: (c: V2Ctx) => boolean;
  hint?: string;
  /** في `date`: لا يكون في المستقبل. */
  noFuture?: boolean;
}

export const V2_YES_NO: readonly Opt[] = [o("yes", "Yes", "نعم"), o("no", "No", "لا")];
/**
 * **«غير معروف — يُعامَل بالأسوأ» في ورقة السلامة** (قرارُ المالك ٢٠٢٦-١٢-٠٤ — تقريرُ وكيل المتصفّح): كان الفاحصُ يخترع قيمةً لخانةٍ لا يعرفها.
 * خيارٌ في الورقة نفسِها (كـ«جلطةٌ وريدية سابقة») يملأ الإلزام، والموانعُ تقرؤه بأسوأ قيمه (`SHEET_UNKNOWN_WORST`) — لا مسارَ `unknownFields`.
 */
export const SHEET_UNKNOWN = "unknown";
export const SHEET_UNKNOWN_OPT: Opt = o(SHEET_UNKNOWN, "Unknown — treated as worst case", "غير معروف — يُعامَل بالأسوأ");
/** رموزُ `exclusive` قائمةً. */
export const exclusiveCodes = (f: Pick<V2Field, "exclusive">): readonly string[] =>
  f.exclusive === undefined ? [] : typeof f.exclusive === "string" ? [f.exclusive] : f.exclusive;
const SIDES4: readonly Opt[] = [o("right", "Right", "يمين"), o("left", "Left", "يسار"), o("both", "Both sides", "الجانبان"), o("axial", "Axial (spine)", "محوريّ (العمود الفقري)")];
const grades = (list: string[]): Opt[] => list.map((g) => o(g, g, g));

// ══ المجموعاتُ الأربعَ عشرة وبروتوكولاتُها (exam_design.json · per_diagnosis_modules) ══════════════════════════════
export interface V2Condition { code: string; ar: string; en: string; protocols: readonly string[] }
export interface V2Module {
  group: string;
  ar: string;
  en: string;
  protocols: readonly string[];
  conditions?: readonly V2Condition[];
  fields: readonly V2Field[];
}

const isCond = (...codes: string[]) => (c: V2Ctx) => c.condition !== null && codes.includes(c.condition);
const num = (key: string, ar: string, en: string, min: number, max: number, extra: Partial<V2Field> = {}): V2Field =>
  ({ key, ar, en, kind: "num", min, max, ...extra });
const int = (key: string, ar: string, en: string, min: number, max: number, extra: Partial<V2Field> = {}): V2Field =>
  ({ key, ar, en, kind: "int", min, max, ...extra });
const yn = (key: string, ar: string, en: string, extra: Partial<V2Field> = {}): V2Field => ({ key, ar, en, kind: "yesno", options: V2_YES_NO, ...extra });
const ch = (key: string, ar: string, en: string, options: readonly Opt[], extra: Partial<V2Field> = {}): V2Field =>
  ({ key, ar, en, kind: "choice", options, ...extra });
const tx = (key: string, ar: string, en: string, extra: Partial<V2Field> = {}): V2Field => ({ key, ar, en, kind: "text", ...extra });
const dt = (key: string, ar: string, en: string, extra: Partial<V2Field> = {}): V2Field => ({ key, ar, en, kind: "date", noFuture: true, ...extra });
const REQ = { required: true } as const;

const SWELLING: readonly Opt[] = [o("0", "0 (none)", "0 (لا تورّم)"), o("trace", "Trace", "أثر"), o("1+", "1+", "1+"), o("2+", "2+", "2+"), o("3+", "3+", "3+")];

export const V2_MODULES: readonly V2Module[] = [
  {
    //  ترحيلات ١١٩ (المزمن) و١٢٤ (الحادّ) و١٤٥ (عِرق النسا) و١٥٣ (التضيّق).
    group: "lumbar", ar: "أسفل الظهر والجذر القطنيّ", en: "Low back & lumbar radicular",
    protocols: ["lbp-chronic-adult", "lbp-acute-adult", "lumbar-radiculopathy-adult", "lumbar-stenosis-geriatric"],
    conditions: [
      { code: "nonspecific", ar: "ألمُ ظهرٍ غير نوعيّ", en: "Non-specific low back pain (acute or chronic by onset)", protocols: ["lbp-acute-adult", "lbp-chronic-adult"] },
      { code: "radiculopathy", ar: "اعتلالُ جذرٍ قطنيّ / عِرق النسا", en: "Lumbar radiculopathy / sciatica", protocols: ["lumbar-radiculopathy-adult"] },
      { code: "stenosis", ar: "تضيّقُ القناة القطنية", en: "Lumbar spinal stenosis", protocols: ["lumbar-stenosis-geriatric"] },
    ],
    fields: [
      //  يفصل الحادَّ عن عِرق النسا (١٢٤ · ١٤٥).
      yn("belowKnee", "ألمٌ تحت الركبة مع خدرٍ أو ضعفٍ أو علامةٍ عصبية", "Pain below the knee with numbness, weakness or a neurological sign", REQ),
      //  يقرّر المسار (١١٩ · ١٢٤ · ١٤٥ — نقدُ التصميم §ج.٢٠).
      ch("startBack", "STarT Back", "STarT Back risk", [o("low", "Low", "منخفض"), o("medium", "Medium", "متوسّط"), o("high", "High", "عالٍ")], REQ),
      ch("directionPref", "الاتّجاه المفضَّل", "Directional preference", [o("extension", "Extension", "انبساط"), o("flexion", "Flexion", "انثناء"),
        o("lateral_shift", "Lateral shift", "انزياحٌ جانبيّ"), o("none", "None", "لا يوجد"), o("not_tested", "Not tested", "لم يُختبَر")], REQ),
      int("backPain", "ألمُ الظهر الآن", "Back pain now", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
      int("legPain", "ألمُ الساق الآن", "Leg pain now", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
      ch("centralization", "المركزة", "Centralization", [o("centralizes", "Centralizes", "مركزة"), o("unstable", "Unstable", "غير ثابتة"),
        o("peripheralizes", "Peripheralizes", "طرفنة"), o("no_effect", "No effect", "لا أثر")]),
      int("odi", "ODI", "Oswestry Disability Index", 0, 100, { unit: "%", unitEn: "%" }),
      int("slrDeg", "رفعُ الساق مستقيمة", "Straight leg raise", 0, 90, { unit: "°", unitEn: "°" }),
      ch("slrSide", "جهةُ رفع الساق الإيجابي", "SLR positive side", [o("negative", "Negative", "سلبيّ"), o("right", "Right", "يمين"), o("left", "Left", "يسار"), o("both", "Both", "الجهتان")]),
      int("sittingMin", "الجلوسُ المتّصل قبل اشتداد ألم الساق", "Continuous sitting before leg pain rises", 0, 600, { unit: "دقيقة", unitEn: "min" }),
      //  للتضيّق (١٥٣): العرجُ الوعائيّ ومسافةُ المشي.
      ch("footPulses", "نبضُ القدم", "Foot pulses", [o("normal", "Normal", "طبيعيّ"), o("reduced", "Reduced", "ضعيف"), o("absent", "Absent", "غائب")],
        { ...REQ, when: isCond("stenosis") }),
      int("walkToSymptomsM", "مسافةُ المشي حتى الأعراض", "Walking distance to symptoms", 0, 10000, { ...REQ, unit: "م", unitEn: "m", when: isCond("stenosis") }),
      ch("hipExam", "فحصُ الورك", "Hip examination", [o("normal", "Normal", "طبيعيّ"), o("abnormal", "Abnormal", "غير طبيعيّ")], { when: isCond("stenosis") }),
      //  قاعدةُ التقويم للحادّ (١٢٤ — Flynn): عددُ المعايير الخمسة.
      int("manipulationRule", "معاييرُ قاعدة التقويم المتوفّرة", "Manipulation clinical prediction rule criteria met", 0, 5, { unit: "من 5", unitEn: "of 5", when: isCond("nonspecific") }),
    ],
  },
  {
    //  ترحيلات ١٢٥ (الميكانيكيّ) و١٥١ (الجذريّ العنقيّ) و١٨٣ (الارتجاجية).
    group: "neck", ar: "الرقبة والجذر العنقيّ", en: "Neck & cervical radicular",
    protocols: ["neck-pain-mechanical-adult", "cervical-radiculopathy-adult", "whiplash-adult"],
    conditions: [
      { code: "mechanical", ar: "ألمُ رقبةٍ ميكانيكيّ", en: "Mechanical neck pain", protocols: ["neck-pain-mechanical-adult"] },
      { code: "radiculopathy", ar: "اعتلالُ جذرٍ عنقيّ", en: "Cervical radiculopathy", protocols: ["cervical-radiculopathy-adult"] },
      { code: "whiplash", ar: "رقبةٌ ارتجاجية بعد حادث", en: "Whiplash-associated disorder", protocols: ["whiplash-adult"] },
    ],
    fields: [
      int("neckPain", "ألمُ الرقبة الآن", "Neck pain now", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
      int("armPain", "ألمُ الذراع الآن", "Arm pain now", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
      //  فحصُ الشريان العنقيّ قبل أيّ علاجٍ يدويّ (١٢٥).
      ch("arterialScreen", "فحصُ الشريان العنقيّ قبل العلاج اليدويّ", "Cervical arterial screen before manual therapy",
        [o("negative", "Done — negative", "أُجري — سلبيّ"), o("positive", "Done — positive", "أُجري — إيجابيّ"), o("not_done", "Not done", "لم يُجرَ")], REQ),
      //  عنقودُ وينر يقرّر التشخيص (١٥١).
      int("wainner", "عنقودُ وينر (عددُ الإيجابي)", "Wainner cluster (positive tests)", 0, 4, { ...REQ, when: isCond("radiculopathy") }),
      //  درجةُ كيبك تقرّر مسارَ الارتجاجية (١٨٣).
      ch("quebecGrade", "درجةُ كيبك", "Quebec Task Force grade", grades(["0", "I", "II", "III", "IV"]), { ...REQ, when: isCond("whiplash") }),
      int("hyperarousal", "فرطُ الاستثارة (WhipPredict)", "Hyperarousal (WhipPredict)", 0, 15, { when: isCond("whiplash") }),
      yn("seatbelt", "كان يضع حزامَ الأمان", "Seat belt worn", { when: isCond("whiplash") }),
      int("rotationR", "دورانُ الرقبة يميناً", "Neck rotation right", 0, 90, { unit: "°", unitEn: "°" }),
      int("rotationL", "دورانُ الرقبة يساراً", "Neck rotation left", 0, 90, { unit: "°", unitEn: "°" }),
      int("cookMyelopathy", "عنقودُ اعتلال النخاع (كوك)", "Cook myelopathy cluster", 0, 5),
      int("ndi", "NDI", "Neck Disability Index", 0, 50),
      yn("headache", "صداعٌ عنقيّ المنشأ", "Cervicogenic headache"),
    ],
  },
  {
    //  ترحيلات ١٢٨ (تحت الأخرم) و١٤٩ (المتجمّد) و١٧٩ (التكلّسيّ) و١٧٨ (ما بعد إصلاح الكفّة).
    group: "shoulder", ar: "الكتف", en: "Shoulder",
    protocols: ["subacromial-pain-adult", "frozen-shoulder-adult", "calcific-shoulder-adult", "rotator-cuff-repair-adult"],
    conditions: [
      { code: "subacromial", ar: "ألمُ تحت الأخرم / اعتلالُ أوتار الكفّة", en: "Subacromial pain / rotator cuff tendinopathy", protocols: ["subacromial-pain-adult"] },
      { code: "frozen", ar: "الكتفُ المتجمّد", en: "Frozen shoulder", protocols: ["frozen-shoulder-adult"] },
      { code: "calcific", ar: "الكتفُ التكلّسيّ", en: "Calcific tendinopathy", protocols: ["calcific-shoulder-adult"] },
      { code: "cuff_repair", ar: "ما بعد إصلاح الكفّة المدوّرة", en: "After rotator cuff repair", protocols: ["rotator-cuff-repair-adult"] },
    ],
    fields: [
      //  الدورانُ الخارجيّ السلبيّ يفصل المتجمّد (١٤٩).
      int("passiveErAffected", "الدورانُ الخارجيّ السلبيّ — المصابة", "Passive external rotation — affected", 0, 120, { ...REQ, unit: "°", unitEn: "°" }),
      int("passiveErOther", "الدورانُ الخارجيّ السلبيّ — السليمة", "Passive external rotation — other side", 0, 120, { ...REQ, unit: "°", unitEn: "°" }),
      int("activeElevation", "الرفعُ الفاعل", "Active elevation", 0, 180, { ...REQ, unit: "°", unitEn: "°" }),
      int("nightPain", "ألمُ الليل", "Night pain", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
      int("passiveElevation", "الرفعُ السلبيّ", "Passive elevation", 0, 180, { unit: "°", unitEn: "°" }),
      int("spadi", "SPADI", "SPADI", 0, 100),
      int("michener", "عنقودُ ميشنر (عددُ الإيجابي)", "Michener cluster (positive tests)", 0, 5),
      yn("thyroid", "مرضٌ في الغدّة الدرقية", "Thyroid disease"),
      //  نوعُ غارتنر والنوبةُ الحادّة يقرّران المسار (١٧٩).
      ch("gartner", "نوعُ غارتنر", "Gärtner type", grades(["I", "II", "III"]), { ...REQ, when: isCond("calcific") }),
      yn("acuteAttack", "نوبةٌ حادّة الآن", "Acute calcific attack now", { ...REQ, when: isCond("calcific") }),
      num("depositMm", "حجمُ الترسّب", "Deposit size", 0, 60, { unit: "ملم", unitEn: "mm", when: isCond("calcific") }),
      //  حجمُ التمزّق وإصلاحُ تحت الكتف يقرّران القيودَ والموجاتِ الصادمة (١٧٨).
      ch("tearSize", "حجمُ التمزّق", "Tear size", [o("small", "Small", "صغير"), o("medium", "Medium", "متوسّط"), o("large", "Large", "كبير"), o("massive", "Massive", "هائل")],
        { ...REQ, when: isCond("cuff_repair") }),
      yn("subscapRepair", "أُصلح وترُ تحت الكتف", "Subscapularis repaired", { ...REQ, when: isCond("cuff_repair") }),
      ch("repairTrack", "المسار", "Rehabilitation track", [o("standard", "Standard", "عاديّ"), o("protected", "Protected", "محميّ")], { when: isCond("cuff_repair") }),
    ],
  },
  {
    //  ترحيلات ١٥٢ (مرفق التنس) و١٦١ (النفق الرسغي) و١٦٢ (كسر الكعبرة) و١٨٢ (خشونة اليد).
    group: "elbow_hand", ar: "المرفق والرسغ واليد", en: "Elbow, wrist & hand",
    protocols: ["lateral-elbow-adult", "carpal-tunnel-adult", "distal-radius-fracture-adult", "hand-oa-geriatric"],
    conditions: [
      { code: "lateral_elbow", ar: "مرفقُ التنس", en: "Lateral elbow tendinopathy", protocols: ["lateral-elbow-adult"] },
      { code: "carpal_tunnel", ar: "متلازمةُ النفق الرسغي", en: "Carpal tunnel syndrome", protocols: ["carpal-tunnel-adult"] },
      { code: "distal_radius", ar: "ما بعد كسر الكعبرة البعيد", en: "After distal radius fracture", protocols: ["distal-radius-fracture-adult"] },
      { code: "hand_oa", ar: "خشونةُ مفاصل اليد", en: "Hand osteoarthritis", protocols: ["hand-oa-geriatric"] },
    ],
    fields: [
      num("painFreeGripKg", "القبضةُ بلا ألم — المصابة", "Pain-free grip — affected", 0, 100, { ...REQ, unit: "كغم", unitEn: "kg", when: isCond("lateral_elbow") }),
      int("prtee", "PRTEE", "PRTEE", 0, 100, { when: isCond("lateral_elbow") }),
      ch("pinScreen", "فحصُ العصب بين العظمي الخلفيّ", "Posterior interosseous nerve screen", [o("normal", "Normal", "طبيعيّ"), o("abnormal", "Abnormal", "غير طبيعيّ")], { when: isCond("lateral_elbow") }),
      int("cts6", "CTS-6", "CTS-6", 0, 26, { ...REQ, when: isCond("carpal_tunnel") }),
      yn("thenarAtrophy", "ضمورُ عضلات الإبهام", "Thenar atrophy", { ...REQ, when: isCond("carpal_tunnel") }),
      int("nightWakings", "مرّاتُ الاستيقاظ في الأسبوع", "Night wakings per week", 0, 50, { when: isCond("carpal_tunnel") }),
      int("twoPointMm", "التمييزُ بين نقطتين", "Two-point discrimination", 0, 30, { unit: "ملم", unitEn: "mm", when: isCond("carpal_tunnel") }),
      ch("fixation", "طريقةُ علاج الكسر", "Fracture management", [o("cast", "Cast only", "جبسٌ فقط"), o("plate", "Plate", "صفيحة"),
        o("wires", "K-wires", "أسلاك"), o("external_fixator", "External fixator", "مثبّتٌ خارجيّ")], { ...REQ, when: isCond("distal_radius") }),
      yn("healingConfirmed", "أقرّ الطبيبُ الثباتَ أو الالتئام", "Stability / union confirmed by the doctor", { ...REQ, when: isCond("distal_radius") }),
      int("prwe", "PRWE", "PRWE", 0, 100, { when: isCond("distal_radius") }),
      ch("handOaSite", "الموضع", "Site", [o("thumb_base", "Thumb base", "قاعدةُ الإبهام"), o("fingers", "Fingers", "مفاصلُ الأصابع"), o("both", "Both", "الاثنان")],
        { ...REQ, when: isCond("hand_oa") }),
      yn("inflammatoryHandOa", "شكلٌ التهابيّ (تآكليّ)", "Inflammatory / erosive form", { ...REQ, when: isCond("hand_oa") }),
      int("fihoa", "FIHOA", "FIHOA", 0, 30, { when: isCond("hand_oa") }),
      num("gripMaxAffectedKg", "القبضةُ القصوى — المصابة", "Max grip — affected", 0, 100, { unit: "كغم", unitEn: "kg" }),
      num("gripMaxOtherKg", "القبضةُ القصوى — السليمة", "Max grip — other side", 0, 100, { unit: "كغم", unitEn: "kg" }),
      int("quickDash", "QuickDASH العربي", "QuickDASH (Arabic)", 0, 100),
    ],
  },
  {
    //  ترحيلات ١٢٦ (خشونة الركبة) و١٥٦ (خشونة الورك) و١٥٥ (الرضفة الفخذيّ).
    group: "hip_knee", ar: "خشونةُ الورك والركبة وألمُ الرضفة", en: "Hip & knee osteoarthritis, patellofemoral pain",
    protocols: ["knee-oa-geriatric", "hip-oa-geriatric", "patellofemoral-pain-adult"],
    conditions: [
      { code: "knee_oa", ar: "خشونةُ الركبة", en: "Knee osteoarthritis", protocols: ["knee-oa-geriatric"] },
      { code: "hip_oa", ar: "خشونةُ الورك", en: "Hip osteoarthritis", protocols: ["hip-oa-geriatric"] },
      { code: "patellofemoral", ar: "ألمُ الرضفة الفخذيّ", en: "Patellofemoral pain", protocols: ["patellofemoral-pain-adult"] },
    ],
    fields: [
      //  اختباراتُ الأداء (OARSI) أساسُ معايير الانتقال (١٢٦ · ١٥٦).
      int("sitToStand30", "الجلوسُ والقيام في 30 ثانية", "30-s chair stand", 0, 60, { ...REQ, unit: "مرّة", unitEn: "reps", when: isCond("knee_oa", "hip_oa") }),
      num("tugSec", "النهوضُ والمشي (TUG)", "Timed Up and Go", 0, 300, { unit: "ثانية", unitEn: "s" }),
      ch("swellingStroke", "التورّم بالمسح", "Stroke-test swelling", SWELLING),
      int("kneeFlexionDeg", "ثنيُ الركبة", "Knee flexion", 0, 160, { unit: "°", unitEn: "°" }),
      int("extensionDeficitDeg", "نقصُ البسط", "Extension deficit", 0, 60, { unit: "°", unitEn: "°" }),
      int("hipIrDeg", "دورانُ الورك الداخليّ", "Hip internal rotation", 0, 60, { unit: "°", unitEn: "°", when: isCond("hip_oa") }),
      ch("oaCompartment", "موضعُ الخشونة", "OA compartment", [o("medial", "Medial", "إنسيّ"), o("lateral", "Lateral", "وحشيّ"),
        o("patellofemoral", "Patellofemoral", "رضفيّ"), o("mixed", "Mixed", "مختلط")], { when: isCond("knee_oa") }),
      int("koosHoos", "KOOS / HOOS", "KOOS / HOOS", 0, 100, { when: isCond("knee_oa", "hip_oa") }),
      int("kujala", "كوجالا", "Kujala", 0, 100, { when: isCond("patellofemoral") }),
    ],
  },
  {
    //  ترحيلا ١٥٨ (الغضروف الهلاليّ) و١٥٩ (الرباط الصليبيّ).
    group: "sports_knee", ar: "إصاباتُ الركبة الرياضية", en: "Sports knee injuries",
    protocols: ["knee-meniscal-adult", "acl-reconstruction-adult"],
    conditions: [
      { code: "meniscal", ar: "إصابةُ الغضروف الهلاليّ", en: "Meniscal injury", protocols: ["knee-meniscal-adult"] },
      { code: "acl", ar: "الرباطُ الصليبيّ الأماميّ", en: "Anterior cruciate ligament", protocols: ["acl-reconstruction-adult"] },
    ],
    fields: [
      //  المساراتُ الأربعة للغضروف (١٥٨).
      ch("meniscalTrack", "مسارُ الغضروف", "Meniscal track", [o("degenerative", "Degenerative", "تنكّسيّ"), o("traumatic", "Traumatic (≤45 y)", "إصابيّ (45 فأقلّ)"),
        o("post_meniscectomy", "After partial meniscectomy", "بعد الاستئصال الجزئيّ"), o("post_repair", "After meniscal repair", "بعد الخياطة")],
        { ...REQ, when: isCond("meniscal") }),
      ch("aclStage", "قبل العملية أم بعدها", "Before or after reconstruction", [o("preop", "Before surgery", "قبل العملية"), o("postop", "After reconstruction", "بعد إعادة البناء")],
        { ...REQ, when: isCond("acl") }),
      //  قواعدُ الطُّعم وخياطةُ الغضروف (١٥٩).
      ch("graftType", "نوعُ الطُّعم", "Graft type", [o("bptb", "Patellar tendon (BTB)", "وترُ الرضفة"), o("hamstring", "Hamstring", "خلفُ الفخذ"),
        o("quadriceps", "Quadriceps", "الرباعية"), o("allograft", "Allograft", "طُعمٌ من متبرّع"), o("other", "Other", "غيره")],
        { ...REQ, when: (c) => c.condition === "acl" && c.module.aclStage === "postop" }),
      yn("concurrentMeniscalRepair", "خياطةُ غضروفٍ مع الرباط", "Concurrent meniscal repair", { ...REQ, when: (c) => c.condition === "acl" && c.module.aclStage === "postop" }),
      //  قاعدةُ التورّم ونقصُ البسط (١٥٨ · ١٥٩).
      ch("swellingStroke", "التورّم بالمسح", "Stroke-test swelling", SWELLING, REQ),
      int("extensionDeficitDeg", "نقصُ البسط مقارنةً بالجهة الأخرى", "Extension deficit vs other side", 0, 60, { ...REQ, unit: "°", unitEn: "°" }),
      yn("slrNoLag", "رفعُ الساق مستقيمة بلا تأخّر", "Straight leg raise without lag", REQ),
      int("kneeFlexionDeg", "ثنيُ الركبة", "Knee flexion", 0, 160, { unit: "°", unitEn: "°" }),
      int("quadStrengthPct", "قوّةُ الفخذ نسبةً إلى الأخرى", "Quadriceps strength vs other side", 0, 150, { unit: "%", unitEn: "%" }),
      int("ikdc", "IKDC", "IKDC", 0, 100),
      ch("sportLevel", "الرياضة", "Sport", [o("pivoting", "Pivoting", "بدوران"), o("non_pivoting", "Non-pivoting", "بلا دوران"), o("none", "None", "لا يمارس")]),
    ],
  },
  {
    //  ترحيلا ١٣٨ (استبدال الركبة) و١٤٠ (استبدال الورك).
    group: "joint_replacement", ar: "ما بعد استبدال المفاصل", en: "After joint replacement",
    protocols: ["tka-geriatric", "tha-geriatric"],
    conditions: [
      { code: "tka", ar: "ما بعد استبدال الركبة", en: "After total knee arthroplasty", protocols: ["tka-geriatric"] },
      { code: "tha", ar: "ما بعد استبدال الورك", en: "After total hip arthroplasty", protocols: ["tha-geriatric"] },
    ],
    fields: [
      ch("weightBearing", "التحميلُ المسموح", "Permitted weight bearing", [o("full", "Full", "كامل"), o("partial", "Partial", "جزئيّ"),
        o("touch", "Touch", "لمسٌ فقط"), o("non", "Non weight bearing", "لا تحميل")], REQ),
      //  القيودُ بحسب مدخل العملية (١٤٠).
      ch("thaApproach", "مدخلُ العملية", "Surgical approach", [o("posterior", "Posterior", "خلفيّ"), o("lateral", "Direct lateral", "وحشيّ مباشر"),
        o("anterolateral", "Anterolateral", "أماميّ وحشيّ"), o("anterior", "Direct anterior", "أماميّ مباشر"), o("unknown", "Unknown", "غير معروف")],
        { ...REQ, when: isCond("tha") }),
      //  معاييرُ الانتقال بثني الركبة (١٣٨ — Bade 2011).
      int("kneeFlexionDeg", "ثنيُ الركبة", "Knee flexion", 0, 160, { ...REQ, unit: "°", unitEn: "°", when: isCond("tka") }),
      int("extensionDeficitDeg", "نقصُ البسط", "Extension deficit", 0, 60, { ...REQ, unit: "°", unitEn: "°", when: isCond("tka") }),
      yn("extensorLag", "تأخّرُ الباسطة", "Extensor lag", { when: isCond("tka") }),
      num("tugSec", "النهوضُ والمشي (TUG)", "Timed Up and Go", 0, 300, { unit: "ثانية", unitEn: "s" }),
      int("sitToStand30", "الجلوسُ والقيام في 30 ثانية", "30-s chair stand", 0, 60, { unit: "مرّة", unitEn: "reps" }),
      yn("floorPrayer", "يصلّي على الأرض أو يستعمل المرحاضَ العربيّ", "Prays on the floor / uses a squat toilet"),
    ],
  },
  {
    //  ترحيلات ١٣٠ (التواء الكاحل) و١٤٣ (ألم الكعب) و١٨٠ (وتر العرقوب).
    group: "foot_ankle", ar: "القدم والكاحل", en: "Foot & ankle",
    protocols: ["ankle-sprain-adult", "plantar-heel-pain-adult", "achilles-tendinopathy-adult"],
    conditions: [
      { code: "ankle_sprain", ar: "التواءُ الكاحل", en: "Lateral ankle sprain", protocols: ["ankle-sprain-adult"] },
      { code: "plantar_heel", ar: "ألمُ الكعب الأخمصيّ", en: "Plantar heel pain", protocols: ["plantar-heel-pain-adult"] },
      { code: "achilles", ar: "اعتلالُ وتر العرقوب", en: "Achilles tendinopathy", protocols: ["achilles-tendinopathy-adult"] },
    ],
    fields: [
      ch("ottawa", "قواعدُ أوتاوا للكاحل", "Ottawa ankle rules", [o("negative", "Negative", "سلبية"), o("positive", "Positive", "إيجابية")], { ...REQ, when: isCond("ankle_sprain") }),
      ch("sprainGrade", "درجةُ الالتواء", "Sprain grade", grades(["I", "II", "III"]), { ...REQ, when: isCond("ankle_sprain") }),
      int("firstStepPain", "ألمُ الخطوة الأولى", "First-step pain", 0, 10, { ...REQ, unit: "/10", unitEn: "/10", when: isCond("plantar_heel") }),
      //  الارتكازيّ مسارٌ مستقلّ وبلا موجاتٍ صادمة، والتمزّقُ السابق مانعٌ لها (١٨٠ — نقدُ التصميم §ب.١٠).
      ch("tendonType", "نوعُ الاعتلال", "Tendinopathy type", [o("midportion", "Mid-portion", "منتصفُ الوتر"), o("insertional", "Insertional", "ارتكازيّ")],
        { ...REQ, when: isCond("achilles") }),
      yn("priorRupture", "تمزّقٌ سابق أو جراحةٌ في الوتر", "Previous rupture or tendon surgery", { ...REQ, when: isCond("achilles") }),
      int("visaA", "VISA-A", "VISA-A", 0, 100, { when: isCond("achilles") }),
      int("faamAdl", "FAAM-ADL", "FAAM-ADL", 0, 100),
      num("kneeToWallCm", "الركبةُ عن الحائط — المصابة", "Knee-to-wall — affected", 0, 30, { unit: "سم", unitEn: "cm" }),
      int("heelRaises", "رفعاتُ الكعب على ساقٍ واحدة — المصابة", "Single-leg heel raises — affected", 0, 100),
    ],
  },
  {
    //  ترحيلات ١٣٥ (المشي بالطرف) و١٣٦ (ما قبل الطرف) و١٣٧ (البتر العلويّ).
    group: "amputation", ar: "البتر", en: "Amputation",
    protocols: ["lower-limb-prosthetic-gait-adult", "lower-limb-preprosthetic-adult", "upper-limb-amputation-adult"],
    conditions: [
      { code: "lower_preprosthetic", ar: "طرفٌ سفليّ — قبل الطرف الصناعيّ", en: "Lower limb — pre-prosthetic", protocols: ["lower-limb-preprosthetic-adult"] },
      { code: "lower_prosthetic", ar: "طرفٌ سفليّ — المشي بالطرف الصناعيّ", en: "Lower limb — prosthetic gait", protocols: ["lower-limb-prosthetic-gait-adult"] },
      { code: "upper", ar: "طرفٌ علويّ", en: "Upper limb", protocols: ["upper-limb-amputation-adult"] },
    ],
    fields: [
      ch("lowerLevel", "مستوى البتر", "Amputation level", [o("partial_foot", "Partial foot", "قدمٌ جزئية"), o("transtibial", "Transtibial", "تحت الركبة"),
        o("knee_disarticulation", "Knee disarticulation", "خلال الركبة"), o("transfemoral", "Transfemoral", "فوق الركبة"), o("hip_disarticulation", "Hip disarticulation", "خلال الورك")],
        { ...REQ, when: isCond("lower_preprosthetic", "lower_prosthetic") }),
      ch("upperLevel", "مستوى البتر", "Amputation level", [o("partial_hand", "Partial hand", "يدٌ جزئية"), o("transradial", "Transradial", "تحت المرفق"),
        o("elbow_disarticulation", "Elbow disarticulation", "خلال المرفق"), o("transhumeral", "Transhumeral", "فوق المرفق"), o("shoulder", "Shoulder", "الكتف")],
        { ...REQ, when: isCond("upper") }),
      ch("cause", "سببُ البتر", "Cause", [o("trauma", "Trauma", "رضّيّ"), o("blast", "Blast", "انفجار"), o("vascular", "Vascular", "شريانيّ"),
        o("diabetic", "Diabetic", "سكّريّ"), o("tumour", "Tumour", "ورم"), o("congenital", "Congenital", "خلقيّ"), o("other", "Other", "غيره")], REQ),
      ch("stump", "حالُ الجذع", "Residual limb", [o("healed", "Healed", "ملتئم"), o("discharge", "Discharge", "إفراز"),
        o("neuroma", "Neuroma", "ورمٌ عصبيّ"), o("bony_prominence", "Bony prominence", "نتوءٌ عظميّ")], REQ),
      //  مستوى K يقرّر المسار (١٣٥ · ١٣٦ — نقدُ التصميم §ج.٢٠).
      ch("kLevel", "مستوى K", "K-level", grades(["K0", "K1", "K2", "K3", "K4"]), { ...REQ, when: isCond("lower_preprosthetic", "lower_prosthetic") }),
      ch("upperProsthesis", "نوعُ الطرف العلويّ", "Upper-limb prosthesis", [o("myoelectric", "Myoelectric", "عضليّ كهربائيّ"),
        o("body_powered", "Body-powered", "بالحمّالة"), o("none_yet", "None yet", "لم يُصنع بعد")], { ...REQ, when: isCond("upper") }),
      int("phantomPain", "ألمُ الطرف الشبح", "Phantom limb pain", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
      int("hipFlexionContractureDeg", "تقفّعُ ثني الورك", "Hip flexion contracture", 0, 90, { unit: "°", unitEn: "°", when: isCond("lower_preprosthetic", "lower_prosthetic") }),
      num("tugSec", "النهوضُ والمشي (TUG)", "Timed Up and Go", 0, 300, { unit: "ثانية", unitEn: "s", when: isCond("lower_prosthetic") }),
      ch("soundFoot", "القدمُ السليمة", "Sound foot", [o("normal", "Normal", "سليمة"), o("at_risk", "At risk", "في خطر")], { when: isCond("lower_preprosthetic", "lower_prosthetic") }),
    ],
  },
  {
    //  ترحيلات ١٢٩ و١٥٧ (الجلطة) و١٦٧ (الحبل الشوكي) و١٧٤ (باركنسون) و١٨٤ (التصلّب اللويحيّ) و١٦٣ (شلل الوجه).
    group: "neuro_adult", ar: "الأعصاب عند البالغين", en: "Adult neurology",
    protocols: ["stroke-subacute-adult", "stroke-chronic-adult", "sci-incomplete-adult", "parkinsons-geriatric", "multiple-sclerosis-adult", "bells-palsy-all"],
    conditions: [
      { code: "stroke", ar: "الجلطةُ الدماغية", en: "Stroke", protocols: ["stroke-subacute-adult", "stroke-chronic-adult"] },
      { code: "sci", ar: "إصابةُ الحبل الشوكي", en: "Spinal cord injury", protocols: ["sci-incomplete-adult"] },
      { code: "parkinsons", ar: "باركنسون", en: "Parkinson's disease", protocols: ["parkinsons-geriatric"] },
      { code: "ms", ar: "التصلّبُ اللويحيّ", en: "Multiple sclerosis", protocols: ["multiple-sclerosis-adult"] },
      { code: "bells", ar: "شللُ العصب الوجهيّ", en: "Facial nerve (Bell's) palsy", protocols: ["bells-palsy-all"] },
    ],
    fields: [
      ch("strokeType", "نوعُ الجلطة", "Stroke type", [o("ischemic", "Ischaemic", "إقفاريّة"), o("hemorrhagic", "Haemorrhagic", "نزفية"), o("unknown", "Unknown", "غير معروف")],
        { ...REQ, when: isCond("stroke") }),
      //  الإذنُ قبل الشدّة العالية (١٥٧).
      yn("doctorClearance", "أذن الطبيبُ بالجهد عالي الشدّة", "Doctor cleared high-intensity exercise", { ...REQ, when: isCond("stroke") }),
      yn("wristExt20", "بسطُ الرسغ 20° فأكثر والأصابع 10° فأكثر", "Wrist extension ≥20° and fingers ≥10°", { when: isCond("stroke") }),
      int("shoulderSubluxation", "خلعُ الكتف بعرض الأصابع", "Shoulder subluxation (finger widths)", 0, 5, { when: isCond("stroke") }),
      int("fuglMeyerArm", "فوغل-ماير للذراع", "Fugl-Meyer upper extremity", 0, 66, { when: isCond("stroke") }),
      //  المستوى ودرجةُ AIS يقرّران المسار (١٦٧).
      ch("sciLevel", "مستوى الإصابة", "Neurological level", grades([
        "C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11", "T12",
        "L1", "L2", "L3", "L4", "L5", "S1", "S2", "S3", "S4", "S5"]), { ...REQ, when: isCond("sci") }),
      ch("ais", "درجة AIS", "AIS grade", grades(["A", "B", "C", "D", "E"]), { ...REQ, when: isCond("sci") }),
      //  في T6 فما فوق: الضغطُ المعتاد أساسُ فرط المنعكس الذاتيّ (+٢٠) — نقدُ التصميم §أ.٢.
      int("usualSystolic", "الضغطُ الانقباضيّ المعتاد", "Usual systolic BP", 60, 200, { ...REQ, unit: "ملم زئبق", unitEn: "mmHg", when: (c) => c.condition === "sci" && sciAboveT6(c.module.sciLevel) }),
      ch("pressureUlcer", "قرحةُ ضغط", "Pressure injury", [o("none", "None", "لا يوجد"), o("1", "Stage 1", "المرحلة 1"), o("2", "Stage 2", "المرحلة 2"),
        o("3", "Stage 3", "المرحلة 3"), o("4", "Stage 4", "المرحلة 4")], { ...REQ, when: isCond("sci") }),
      int("scim", "SCIM", "SCIM", 0, 100, { when: isCond("sci") }),
      int("supineSystolic", "الضغطُ الانقباضيّ استلقاءً", "Supine systolic BP", 60, 260, { unit: "ملم زئبق", unitEn: "mmHg", when: isCond("sci", "parkinsons") }),
      int("standingSystolic", "الضغطُ الانقباضيّ وقوفاً", "Standing systolic BP", 60, 260, { unit: "ملم زئبق", unitEn: "mmHg", when: isCond("sci", "parkinsons") }),
      //  هون-ياهر وتوقيتُ الدواء (١٧٤).
      ch("hoehnYahr", "هون وياهر", "Hoehn & Yahr", grades(["1", "1.5", "2", "2.5", "3", "4", "5"]), { ...REQ, when: isCond("parkinsons") }),
      ch("medState", "حالُ الدواء وقتَ المعاينة", "Medication state at exam", [o("on", "ON", "في مفعوله"), o("off", "OFF", "خارج مفعوله")], { ...REQ, when: isCond("parkinsons") }),
      int("updrs3", "MDS-UPDRS III", "MDS-UPDRS part III", 0, 132, { when: isCond("parkinsons") }),
      yn("freezing", "تجمّدُ المشية", "Freezing of gait", { when: isCond("parkinsons") }),
      //  EDSS وحساسيةُ الحرارة (١٨٤).
      num("edss", "EDSS", "EDSS", 0, 10, { ...REQ, step: 0.5, when: isCond("ms") }),
      yn("heatSensitive", "تسوء أعراضُه بالحرارة", "Heat sensitive", { ...REQ, when: isCond("ms") }),
      dt("lastRelapseDate", "تاريخُ آخر انتكاسة", "Last relapse date", { when: isCond("ms") }),
      int("berg", "بيرغ", "Berg Balance Scale", 0, 56, { when: isCond("stroke", "parkinsons", "ms") }),
      num("walk10mSpeed", "سرعةُ المشي 10 أمتار", "10-m walk speed", 0, 3, { unit: "م/ث", unitEn: "m/s", when: isCond("stroke", "parkinsons", "ms", "sci") }),
      //  الكورتيزون خلال ٧٢ ساعة وهاوس-براكمان وإغلاقُ العين (١٦٣).
      yn("steroidWithin72h", "أخذ الكورتيزون خلال 72 ساعة", "Corticosteroid within 72 h", { ...REQ, when: isCond("bells") }),
      ch("houseBrackmann", "هاوس-براكمان", "House-Brackmann grade", grades(["I", "II", "III", "IV", "V", "VI"]), { ...REQ, when: isCond("bells") }),
      yn("eyeCloses", "تُغلَق العينُ تماماً", "Eye closes completely", { ...REQ, when: isCond("bells") }),
      int("sunnybrook", "سنيبروك", "Sunnybrook", 0, 100, { when: isCond("bells") }),
    ],
  },
  {
    //  ترحيلات ١٦٩ (الروماتويديّ) و١٧٣ (التهاب الفقار) و١٧٢ (الليفيّ).
    group: "rheum", ar: "الروماتيزم والألمُ المنتشر", en: "Rheumatic & widespread pain",
    protocols: ["rheumatoid-arthritis-adult", "axial-spa-adult", "fibromyalgia-adult"],
    conditions: [
      { code: "ra", ar: "التهابُ المفاصل الروماتويدي", en: "Rheumatoid arthritis", protocols: ["rheumatoid-arthritis-adult"] },
      { code: "axspa", ar: "التهابُ الفقار المحوريّ", en: "Axial spondyloarthritis", protocols: ["axial-spa-adult"] },
      { code: "fibromyalgia", ar: "الألمُ العضليّ الليفيّ", en: "Fibromyalgia", protocols: ["fibromyalgia-adult"] },
    ],
    fields: [
      //  نطاقاتُ الشدّة بـDAS28 (١٦٩).
      num("das28", "DAS28", "DAS28", 0, 10, { ...REQ, step: 0.01, when: isCond("ra") }),
      int("swollenJoints", "المفاصلُ المتورّمة من 28", "Swollen joints /28", 0, 28, { when: isCond("ra") }),
      num("basdai", "BASDAI", "BASDAI", 0, 10, { ...REQ, step: 0.1, when: isCond("axspa") }),
      //  العمودُ الملتحم يمنع الشدَّ والتقويم (١٧٣).
      yn("fusedSpine", "قطعٌ ملتحمة في العمود", "Fused spinal segments", { ...REQ, when: isCond("axspa") }),
      num("asdas", "ASDAS", "ASDAS", 0, 10, { step: 0.1, when: isCond("axspa") }),
      //  التشخيصُ بيد الطبيب (١٧٢).
      yn("doctorConfirmedFm", "أكّد الطبيبُ التشخيصَ والتحاليل", "Diagnosis and blood tests confirmed by a doctor", { ...REQ, when: isCond("fibromyalgia") }),
      int("fiqr", "FIQR", "FIQR", 0, 100, { when: isCond("fibromyalgia") }),
      int("fatigue", "الإعياء", "Fatigue", 0, 10, { unit: "/10", unitEn: "/10" }),
      yn("cardiacScreen", "فُحص القلبُ قبل الشدّة العالية", "Cardiac screen before high intensity"),
    ],
  },
  {
    //  ترحيل ١٦٨ (هشاشة العظام والوقاية من السقوط).
    group: "osteo_falls", ar: "الهشاشةُ والسقوط عند الكبار", en: "Osteoporosis & falls (older adults)",
    protocols: ["osteoporosis-falls-geriatric"],
    fields: [
      //  الأسئلةُ الثلاثة (Montero-Odasso 2022 في ١٦٨).
      yn("fell", "سقط في السنة الماضية", "Fell in the past year", REQ),
      yn("unsteady", "يشعر بعدم الثبات", "Feels unsteady", REQ),
      yn("worried", "يخاف السقوط", "Worried about falling", REQ),
      ch("riskLevel", "تصنيفُ الخطر", "Falls risk", [o("low", "Low", "منخفض"), o("intermediate", "Intermediate", "متوسّط"), o("high", "High", "عالٍ")], REQ),
      ch("boneStatus", "حالُ العظم", "Bone status", [o("no_fracture", "No fracture", "بلا كسر"), o("vertebral_fracture", "After vertebral fracture / kyphosis", "بعد كسر فقرة أو حدبة"),
        o("hip_fracture", "After hip fracture", "بعد كسر ورك")], REQ),
      yn("fallRiskMeds", "أدويةٌ تزيد خطر السقوط", "Falls-risk medicines", REQ),
      num("tugSec", "النهوضُ والمشي (TUG)", "Timed Up and Go", 0, 300, { unit: "ثانية", unitEn: "s" }),
      int("berg", "بيرغ", "Berg Balance Scale", 0, 56),
      int("sitToStand30", "الجلوسُ والقيام في 30 ثانية", "30-s chair stand", 0, 60, { unit: "مرّة", unitEn: "reps" }),
      num("gaitSpeed", "سرعةُ المشي", "Gait speed", 0, 3, { unit: "م/ث", unitEn: "m/s" }),
      int("fesI", "FES-I", "FES-I", 16, 64),
      num("heightLossCm", "نقصُ الطول", "Height loss", 0, 30, { unit: "سم", unitEn: "cm" }),
    ],
  },
  {
    //  ترحيلات ١٦٦ (الشلل الدماغيّ) و١٧٥ (الصعر) و١٧٦ (شلل الضفيرة) و١٧٧ (المفاصل اليفعية) و١٧٠ (الجنف).
    group: "pediatric", ar: "الأطفال", en: "Paediatrics",
    protocols: ["cerebral-palsy-pediatric", "torticollis-cmt-pediatric", "brachial-plexus-birth-pediatric", "jia-pediatric", "scoliosis-ais-pediatric"],
    conditions: [
      { code: "cp", ar: "الشللُ الدماغيّ", en: "Cerebral palsy", protocols: ["cerebral-palsy-pediatric"] },
      { code: "cmt", ar: "الصعرُ الخلقيّ العضليّ", en: "Congenital muscular torticollis", protocols: ["torticollis-cmt-pediatric"] },
      { code: "bpbp", ar: "شللُ الضفيرة العضدية الولاديّ", en: "Brachial plexus birth palsy", protocols: ["brachial-plexus-birth-pediatric"] },
      { code: "jia", ar: "التهابُ المفاصل اليفعيّ", en: "Juvenile idiopathic arthritis", protocols: ["jia-pediatric"] },
      { code: "ais", ar: "الجنفُ عند المراهقين", en: "Adolescent idiopathic scoliosis", protocols: ["scoliosis-ais-pediatric"] },
    ],
    fields: [
      //  GMFCS ونوعُ الشلل يقرّران المسار (١٦٦).
      ch("gmfcs", "GMFCS", "GMFCS level", grades(["I", "II", "III", "IV", "V"]), { ...REQ, when: isCond("cp") }),
      ch("cpType", "نوعُ الشلل", "CP type", [o("spastic", "Spastic", "تشنّجيّ"), o("dyskinetic", "Dyskinetic", "حركيّ"), o("ataxic", "Ataxic", "رنحيّ"), o("mixed", "Mixed", "مختلط")],
        { ...REQ, when: isCond("cp") }),
      ch("macs", "MACS", "MACS level", grades(["I", "II", "III", "IV", "V"]), { when: isCond("cp") }),
      int("hipMigrationPct", "إزاحةُ الورك", "Hip migration percentage", 0, 100, { unit: "%", unitEn: "%", when: isCond("cp") }),
      //  الدورانُ السلبيّ ودرجةُ APTA والكتلة وفحصُ الوركين (١٧٥).
      int("cmtRotationAffected", "الدورانُ السلبيّ نحو الجهة المصابة", "Passive rotation toward affected side", 0, 110, { ...REQ, unit: "°", unitEn: "°", when: isCond("cmt") }),
      ch("aptaGrade", "درجة APTA", "APTA severity grade", grades(["1", "2", "3", "4", "5", "6", "7", "8"]), { ...REQ, when: isCond("cmt") }),
      yn("neckMass", "كتلةٌ في العضلة", "Sternocleidomastoid mass", { ...REQ, when: isCond("cmt") }),
      ch("hipScreen", "فحصُ الوركين", "Hip screen", [o("normal", "Normal", "طبيعيّ"), o("abnormal", "Abnormal", "غير طبيعيّ"), o("not_done", "Not done", "لم يُجرَ")],
        { ...REQ, when: isCond("cmt") }),
      //  علامةُ هورنر (١٧٦).
      yn("hornerSign", "علامةُ هورنر", "Horner sign", { ...REQ, when: isCond("bpbp") }),
      num("birthWeightKg", "وزنُ الولادة", "Birth weight", 0, 8, { unit: "كغم", unitEn: "kg", when: isCond("bpbp") }),
      //  فئةُ ILAR وجدولُ فحص العين (١٧٧).
      ch("ilarCategory", "فئةُ ILAR", "ILAR category", [o("oligo", "Oligoarticular", "قليلُ المفاصل"), o("poly_rf_neg", "Polyarticular RF−", "متعدّدُ المفاصل RF−"),
        o("poly_rf_pos", "Polyarticular RF+", "متعدّدُ المفاصل RF+"), o("systemic", "Systemic", "جهازيّ"), o("psoriatic", "Psoriatic", "صدفيّ"),
        o("era", "Enthesitis-related", "مرتبطٌ بالارتكاز"), o("undifferentiated", "Undifferentiated", "غير متمايز")], { ...REQ, when: isCond("jia") }),
      dt("eyeScreenDate", "تاريخُ آخر فحصٍ للعين", "Last eye (uveitis) screen", { ...REQ, when: isCond("jia") }),
      num("cjadas10", "cJADAS10", "cJADAS10", 0, 30, { step: 0.1, when: isCond("jia") }),
      //  زاويةُ كوب وريسر (١٧٠).
      int("cobbDeg", "زاويةُ كوب", "Cobb angle", 0, 120, { ...REQ, unit: "°", unitEn: "°", when: isCond("ais") }),
      ch("risser", "ريسر", "Risser stage", grades(["0", "1", "2", "3", "4", "5"]), { ...REQ, when: isCond("ais") }),
      int("atrDeg", "دورانُ الجذع (ATR)", "Angle of trunk rotation", 0, 30, { unit: "°", unitEn: "°", when: isCond("ais") }),
      int("braceHours", "ساعاتُ الدعامة يومياً", "Brace hours per day", 0, 24, { when: isCond("ais") }),
    ],
  },
  {
    //  ترحيل ١٧١ (الوذمة اللمفية).
    group: "lymphedema", ar: "الوذمةُ اللمفية", en: "Lymphoedema",
    protocols: ["lymphedema-adult"],
    fields: [
      ch("limb", "الطرف", "Limb", [o("arm", "Arm", "ذراع"), o("leg", "Leg", "ساق")], REQ),
      ch("islStage", "مرحلة ISL", "ISL stage", grades(["0", "I", "II", "III"]), REQ),
      yn("over3Months", "مضى أكثرُ من ثلاثة أشهر على العملية", "More than three months since surgery", REQ),
      //  قياسُ شرايين الساق قبل الضماد (١٧١).
      num("abi", "مؤشّرُ الكاحل-العضد", "Ankle-brachial index", 0, 2, { ...REQ, step: 0.01, when: (c) => c.module.limb === "leg" }),
      ch("heartFailure", "قصورُ القلب", "Heart failure (NYHA)", [o("none", "None", "لا يوجد"), o("I", "I", "I"), o("II", "II", "II"), o("III", "III", "III"), o("IV", "IV", "IV")], REQ),
      yn("radiotherapy", "أشعّةٌ علاجية", "Radiotherapy"),
      num("volumeDiffPct", "فرقُ الحجم بين الطرفين", "Inter-limb volume difference", 0, 300, { unit: "%", unitEn: "%" }),
      ch("stemmer", "علامةُ ستيمر", "Stemmer sign", [o("positive", "Positive", "إيجابية"), o("negative", "Negative", "سلبية")]),
      int("cellulitisPerYear", "نوباتُ التهاب النسيج في السنة", "Cellulitis episodes per year", 0, 20),
    ],
  },
];

export const V2_GROUPS: readonly Opt[] = V2_MODULES.map((m) => o(m.group, m.en, m.ar));
export const moduleOf = (group: unknown): V2Module | null => V2_MODULES.find((m) => m.group === group) ?? null;
export const conditionOf = (group: unknown, condition: unknown): V2Condition | null =>
  moduleOf(group)?.conditions?.find((c) => c.code === condition) ?? null;
/** في T6 فما فوق (الرقبةُ كلُّها وT1–T6) — قاعدةُ فرط المنعكس الذاتيّ (١٦٧). */
export function sciAboveT6(level: unknown): boolean {
  if (typeof level !== "string") return false;
  if (level.startsWith("C")) return true;
  const m = /^T(\d+)$/.exec(level);
  return Boolean(m && Number(m[1]) <= 6);
}

// ══ النواة — لكلّ مريض (exam_design.json · universal_mandatory، بتصحيحات الناقد) ════════════════════════════════
export const V2_SURGERY_TYPES: readonly Opt[] = [
  o("tka", "Total knee replacement", "استبدالُ ركبة"), o("tha", "Total hip replacement", "استبدالُ ورك"),
  o("acl", "ACL reconstruction", "رباطٌ صليبيّ"), o("meniscus", "Meniscal surgery", "غضروفٌ هلاليّ"),
  o("rotator_cuff", "Rotator cuff repair", "كفّةٌ مدوّرة"), o("fracture_fixation", "Fracture fixation", "تثبيتُ كسر"),
  o("carpal_tunnel", "Carpal tunnel release", "تحريرُ النفق الرسغي"), o("lymph_nodes", "Lymph node dissection", "تفريغُ عقدٍ لمفية"),
  o("amputation", "Amputation", "بتر"), o("spine", "Spinal surgery / fixation", "عمليةٌ في العمود الفقري"), o("other", "Other", "غيرها"),
];
export const V2_IMPLANTS: readonly Opt[] = [
  o("none", "None", "لا شيء"), o("pacemaker", "Pacemaker", "منظّمُ ضربات"), o("icd", "Implanted defibrillator", "مزيلُ رجفانٍ مزروع"),
  o("dbs", "Deep brain stimulator", "منبّهُ دماغٍ عميق"), o("spinal_stim", "Spinal cord stimulator", "منبّهُ نخاع"),
  o("drug_pump", "Drug pump", "مضخّةُ دواء"), o("shunt", "Programmable shunt", "صمّامُ تحويلة قابل للبرمجة"),
  o("cochlear", "Cochlear implant", "قوقعةٌ سمعية"), o("other", "Other", "غيرها"), SHEET_UNKNOWN_OPT,
];
export const V2_METAL_TYPES: readonly Opt[] = [
  o("joint_replacement", "Joint replacement", "مفصلٌ صناعيّ"), o("plate_screws", "Plate / screws", "صفيحةٌ أو براغي"),
  o("wires_fixator", "Wires / external fixator", "أسلاكٌ أو مثبّتٌ خارجيّ"), o("graft_screws", "Graft screws", "براغي الطُّعم"),
  o("spinal_fixation", "Spinal fixation", "تثبيتُ العمود"), o("shrapnel", "Blast fragments", "شظايا انفجار"),
];
export const V2_ANTICOAG: readonly Opt[] = [
  o("none", "None", "لا شيء"), o("warfarin", "Warfarin", "وارفارين"), o("doac", "Direct oral anticoagulant", "مضادُّ تخثّرٍ حديث"),
  o("antiplatelet", "Antiplatelet (not aspirin)", "مضادُّ صفائح غير الأسبرين"), o("aspirin", "Aspirin only", "أسبرين فقط"),
  o("bleeding_disorder", "Bleeding disorder", "اضطرابُ نزف"), SHEET_UNKNOWN_OPT,
];
export const V2_SKIN: readonly Opt[] = [
  o("none", "None", "سليم"), o("unhealed_wound", "Unhealed wound", "جرحٌ لم يلتئم"), o("portals", "Arthroscopy portals", "منافذُ تنظير"),
  o("ulcer", "Ulcer", "قرحة"), o("dermatitis", "Dermatitis / inflamed skin", "التهابٌ جلديّ"), o("burn", "Burn", "حرق"),
];
/** **أين الجرحُ أو الجلدُ المتضرّر** (تقريرُ وكيل المتصفّح، قرارُ المالك ٢٠٢٦-١١-٣٠): كان أيُّ جرحٍ يمنع الأقطابَ والحرارةَ والضغطَ على الجسم كلِّه —
 *  فقرحةُ العجز تمنع تحفيزَ الساقين في إصابة الحبل الشوكيّ. «خارجها فقط» ⟵ لا منعَ للجهاز، وسطرُ احتياطٍ إلزاميّ في الخطّة يسمّي الموضع. */
export const V2_SKIN_LOCATION: readonly Opt[] = [
  o("in_area", "Inside the area the devices will treat", "داخل المنطقة التي تُعالَج بالأجهزة"),
  o("outside", "Outside the treated area only", "خارجها فقط (مثل قرحة العجز والعلاجُ على الساقين)"),
];
/** **جلطةٌ وريدية سابقة** — كان السؤالُ «اشتباهُ خثرة الآن» وحده، فجلطةٌ معروفة قبل شهرين لا تمنع الضغط. */
export const V2_VTE: readonly Opt[] = [
  o("none", "None", "لا يوجد"), o("dvt", "Deep vein thrombosis", "خثارٌ وريديّ عميق"), o("pe", "Pulmonary embolism", "انصمامٌ رئويّ"),
  o("unknown", "Unknown", "غير معروف"),
];
/**
 * **إذنُ الطبيب المشرف بالعلاج بالضغط بعد الجلطة** — جوابُ سليم (المالك ٢٠٢٦-١٢-٠١): «لا أستطيع تحديدَ رقمٍ بعدد الأيّام، بدءُ العلاج يتمّ بإذن الطبيب
 * الخارجيّ المشرف على الحالة». فلا مدّةَ تُحسب: الضغطُ بعد خثارٍ أو انصمام **بالإذن المكتوب وحده**، و«لا» أو «لم يُطلب بعد» يمنعانه.
 */
export const V2_VTE_CLEARANCE: readonly Opt[] = [
  o("yes", "Yes — written clearance", "نعم، الإذنُ مكتوب"), o("no", "No", "لا"), o("pending", "Not requested yet", "لم يُطلب بعد"),
];
const hadVte = (core: V2Values) => core.vteHistory === "dvt" || core.vteHistory === "pe";
//  §4.iv — «غير معروف» ليس ضرراً مسجَّلاً: لا يُسأل أين هو (أسوأُ قيمه داخلَ المنطقة — `SHEET_UNKNOWN_WORST`).
const hasSkinDamage = (core: V2Values) => Array.isArray(core.skin) && (core.skin as string[]).some((x) => x !== "none" && x !== SHEET_UNKNOWN);

export const V2_BONE: readonly Opt[] = [
  o("none", "None", "لا شيء"), o("osteoporosis", "Confirmed osteoporosis", "هشاشةٌ مؤكّدة"),
  o("fragility_fracture", "Previous fragility fracture", "كسرُ هشاشةٍ سابق"),
  //  نقدُ التصميم §أ.٣: «≥٥ ملغ ثلاثة أشهر» بلا مصدرٍ في الترحيلات — فيُسأل «طويل الأمد» بلا رقم.
  o("long_term_oral_steroid", "Long-term oral corticosteroid", "كورتيزونٌ فمويّ طويلُ الأمد"), SHEET_UNKNOWN_OPT,
];
export const V2_FAC: readonly Opt[] = [
  o("0", "FAC 0 — cannot walk", "0 — لا يمشي"), o("1", "FAC 1 — continuous help of one person", "1 — بمساعدة شخصٍ مستمرّة"),
  o("2", "FAC 2 — intermittent help of one person", "2 — بمساعدة شخصٍ متقطّعة"), o("3", "FAC 3 — supervision", "3 — بإشراف"),
  o("4", "FAC 4 — independent on level ground", "4 — مستقلٌّ على المستوي"), o("5", "FAC 5 — independent incl. stairs", "5 — مستقلٌّ مع الدرج"),
];

/** **مجموعاتٌ يُسأل فيها عن حقنة الكورتيزون** — نقدُ التصميم §ج.١٨: الكتفُ والمرفقُ والقدم، وما تمنع فيه الحقنةُ الموجاتِ الصادمة. */
const STEROID_GROUPS = ["shoulder", "elbow_hand", "foot_ankle", "hip_knee", "sports_knee"];
/** **المعدنُ يُسأل حين عمليةٌ أو كسرٌ أو بتر** — نقدُ التصميم §ج.١٨. */
export function metalApplies(c: V2Ctx): boolean {
  if (c.core.surgery === "yes") return true;
  if (c.group === "amputation" || c.group === "joint_replacement") return true;
  if (c.condition === "distal_radius" || c.condition === "sci") return true;
  return c.group === "osteo_falls" && c.module.boneStatus === "hip_fracture";
}
/** **الحملُ للأنثى في سنّ الإنجاب** (١٢–٥٥ سنة) — نقدُ التصميم §ج.١٨، والإرضاعُ معه (§ب.١٤). */
export const pregnancyApplies = (c: V2Ctx): boolean => c.sex === "female" && c.ageYears !== null && c.ageYears >= 12 && c.ageYears <= 55;

/** حدودُ العمر التي تغيّر سؤالاً أو مانعاً: دون السنتين (العمرُ المصحَّح) · ١٢ و٥٥ (الحملُ والإرضاع) · دون ١٨ (صفائحُ النموّ). */
const AGE_SAFETY_BOUNDS = [2, 12, 18, 56];
/** عمرُ الملفّ رقماً بالسنين (والأرقامُ العربية تُقرأ) — `null` حين لا يُقرأ رقماً. */
export function fileAgeYears(v: unknown): number | null {
  const t = String(v ?? "").replace(/[\u0660-\u066C\u06F0-\u06F9]/g, (c) => toEnglishDigits(c)).trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= 120 ? n : null;
}
/**
 * **العمرُ في المعاينة يطابق عمرَ الملفّ حين يغيّر الفرقُ سؤالَ سلامةٍ أو مانعاً** (مراجعةُ المرحلة الأولى): خانةُ العمر «من الملفّ — تأكيدٌ فقط»،
 * وعليها الحملُ وصفائحُ النموّ والعمرُ المصحَّح. فرقُ سنةٍ مقبول (عيدُ ميلاد)؛ وأكثرُ منه **يعبر حدّاً من تلك الحدود** ⟵ رسالةٌ تسمّي العمرين.
 * والفرقُ الذي لا يعبر حدّاً لا يُردّ (عمرُ الملفّ يُكتب يومَ التسجيل وقد يكبر). وعمرُ ملفٍّ لا يُقرأ رقماً لا يُقارَن.
 */
export function examV2AgeConflict(typed: unknown, fileAge: unknown): string | null {
  const f = fileAgeYears(fileAge);
  if (typeof typed !== "number" || f === null || Math.abs(typed - f) <= 1) return null;
  if (!AGE_SAFETY_BOUNDS.some((b) => (typed < b) !== (f < b))) return null;
  return `العمرُ في المعاينة (${arDigits(typed)}) يخالف عمرَ الملفّ (${arDigits(Math.floor(f))}) — والفرقُ يغيّر أسئلةَ السلامة وموانعَها `
    + "(الحمل أو صفائح النموّ أو العمر المصحَّح). صحّح العمرَ في ورقة المريض أو في المعاينة ليتطابقا";
}

export const V2_CORE_FIELDS: readonly V2Field[] = [
  ch("group", "مجموعةُ التشخيص", "Diagnosis group", V2_GROUPS, REQ),
  ch("sex", "الجنس", "Sex", [o("male", "Male", "ذكر"), o("female", "Female", "أنثى")], REQ),
  int("ageYears", "العمر", "Age", 0, 120, { ...REQ, unit: "سنة", unitEn: "years", hint: "من الملفّ — تأكيدٌ فقط" }),
  int("correctedAgeMonths", "العمرُ المصحَّح للرضيع", "Corrected age (infant)", 0, 24, { ...REQ, unit: "شهر", unitEn: "months", when: (c) => c.ageYears !== null && c.ageYears < 2 }),
  ch("side", "الجهةُ المصابة", "Affected side", SIDES4, REQ),
  ch("dominantHand", "اليدُ الغالبة", "Dominant hand", [o("right", "Right", "اليمنى"), o("left", "Left", "اليسرى")], REQ),
  ch("onsetKind", "بدايةُ الأعراض", "Onset", [o("date", "Date known", "بتاريخ"), o("congenital", "Since birth", "منذ الولادة"), o("unknown", "Unknown", "غير معروف")], REQ),
  dt("onsetDate", "تاريخُ بداية الأعراض أو الإصابة", "Date of onset / injury", { ...REQ, when: (c) => c.core.onsetKind === "date" }),
  yn("surgery", "عمليةٌ جراحية لهذه الحالة", "Surgery for this condition", { ...REQ, options: [...V2_YES_NO, SHEET_UNKNOWN_OPT] }),
  ch("surgeryType", "نوعُ العملية", "Surgery type", V2_SURGERY_TYPES, { ...REQ, when: (c) => c.core.surgery === "yes" }),
  tx("surgeryTypeOther", "العمليةُ بالتحديد", "Surgery (specify)", { ...REQ, when: (c) => c.core.surgery === "yes" && c.core.surgeryType === "other" }),
  dt("surgeryDate", "تاريخُ العملية", "Surgery date", { ...REQ, when: (c) => c.core.surgery === "yes" }),
  yn("surgeonInstructions", "تعليماتُ الجرّاح مكتوبة", "Written surgeon instructions", { ...REQ, when: (c) => c.core.surgery === "yes" }),
  //  جوابُ سليم Q7 (§4.iq) — **تعليماتُ الجرّاح بشأن القيد الافتراضيّ بعد العملية** (`shared/physio_postop_defaults.ts`): «تسمح» ترفعه، و«تمنع» تُبقيه
  //  حتى التاريخ إن كان بعد مدّته (وبلا تاريخٍ بلا نهاية)، و«لا تذكره» أو فارغةٌ ⟵ المدّةُ الافتراضية. اختياريّةٌ وخارجَ ورقة السلامة، والتاريخُ قد يكون في المستقبل.
  ch("surgeonDefaultOrder", "تعليماتُ الجرّاح بشأن القيد الافتراضيّ بعد العملية", "Surgeon's orders on the default post-op restriction",
    SURGEON_ORDER_OPTIONS.map((x) => o(x.value, x.en, x.ar)), { when: (c) => c.core.surgery === "yes" }),
  dt("surgeonOrderUntil", "تمنعه حتى (إن ذُكر تاريخ)", "Forbidden until (if a date is given)", { noFuture: false, when: (c) => c.core.surgery === "yes" && c.core.surgeonDefaultOrder === "forbids" }),
  tx("surgeonOrderText", "نصُّ تعليمات الجرّاح", "Surgeon's orders (text)", { when: (c) => c.core.surgery === "yes" }),
  //  واقعةُ ٣٢٩٠ — **قيودُ الحركة والتحميل** بضغطة (والنصُّ الحرّ يضيف قيداً ولا يرفعه — `shared/physio_constraint_gate.ts`): بندٌ في الخطّة يخالفها لا يُعتمد.
  //  اختياريّةٌ في كلّ استمارة — فلا يتغيّر ما يلزم الفاحصَ ولا بصمةُ ورقة السلامة.
  { key: "movementRestrictions", ar: "قيودُ الحركة والتحميل (من الجرّاح أو الطبيب)", en: "Movement / loading restrictions", kind: "multi",
    options: MOVEMENT_RESTRICTION_OPTIONS.map((x) => o(x.value, x.en, x.ar)), exclusive: "none", required: false },
  //  جوابُ سليم Q8 (§4.iq) — **أقصى ثنيٍ مسموح** للركبة والورك (من الجرّاح أو الطبيب): قيدٌ بحدّه يُطبَّق على الخطّة حتماً
  //  (`shared/physio_constraint_gate.ts` — الزاويةُ المكتوبة ووسومُ البطاقة والركوعُ والقرفصاءُ والسجود). اختياريّتان، وخارجَ ورقة السلامة.
  int("kneeFlexionLimitDeg", "أقصى ثنيٍ مسموح للركبة (من الجرّاح أو الطبيب)", "Max permitted knee flexion (surgeon / doctor)", 0, 150, { unit: "°", unitEn: "°" }),
  int("hipFlexionLimitDeg", "أقصى ثنيٍ مسموح للورك (من الجرّاح أو الطبيب)", "Max permitted hip flexion (surgeon / doctor)", 0, 130, { unit: "°", unitEn: "°" }),
  int("painNow", "الألمُ الآن", "Pain now", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
  int("painWorstWeek", "الأسوأُ في الأسبوع الماضي", "Worst pain in the past week", 0, 10, { ...REQ, unit: "/10", unitEn: "/10" }),
  ch("irritability", "درجةُ التهيّج", "Irritability", [o("high", "High", "عالٍ"), o("moderate", "Moderate", "متوسّط"), o("low", "Low", "منخفض"), SHEET_UNKNOWN_OPT], REQ),
  //  جوابُ سليم Q4 (§4.iq): **الموجاتُ الصادمة بمرحلة الالتهاب كما يقدّرها المعالج** لا بعدد الأسابيع — «حادّ» يمنعها و«مزمن» يسمح بها،
  //  و«غير معروف» حادّ (أسوأُ قيمه). في ورقة السلامة بإصدارها ٥ وحده — فالمعاينةُ القديمة على قاعدة الأسابيع كما كانت.
  ch("inflammationStage", "مرحلةُ الالتهاب — يحدّدها المعالج", "Inflammation stage (therapist's judgement)",
    [o("acute", "Acute — no shockwave", "حادّ — الموجاتُ الصادمة ممنوعة"), o("chronic", "Chronic — shockwave allowed", "مزمن — الموجاتُ الصادمة مسموحة"), SHEET_UNKNOWN_OPT],
    { ...REQ, when: (c) => c.ruleset === "v3" && c.sheetRev >= 5 }),
  //  تقريرُ وكيل المتصفّح الأخير (قرارُ المالك ٢٠٢٦-١٢-٠١): «الإحساس» خانةٌ واحدة للمعاينة كلّها، فنقصُه في الساق كان يمنع الحرارةَ على الظهر —
  //  فيُسأل أين هو: داخلَ منطقة العلاج يمنع كما كان، وخارجَها سطرُ احتياطٍ بموضعه (`examPrecautions`) كالجرح خارج المنطقة. للثالثة بإصدارها ٤.
  ch("sensationInArea", "هل نقصُ الإحساس داخل منطقة العلاج؟", "Is the sensory loss inside the treatment area?",
    [o("yes", "Yes — inside the treatment area", "نعم، داخل منطقة العلاج"), o("no", "No — outside the treatment area", "لا، خارجها"), SHEET_UNKNOWN_OPT],
    { ...REQ, when: (c) => c.ruleset === "v3" && (c.sensation === "impaired" || c.sensation === "absent") }),
  yn("canReportHeat", "يستطيع أن يقول «حارّ» أو «يؤلم» في وقته", "Can report heat or pain in time", { ...REQ, options: [...V2_YES_NO, SHEET_UNKNOWN_OPT] }),
  ch("fac", "مستوى المشي (FAC)", "Functional Ambulation Category", V2_FAC, REQ),
  ch("walkingAid", "أداةُ المشي", "Walking aid", [o("none", "None", "لا شيء"), o("cane", "Cane", "عصا"), o("crutches", "Crutches", "عكّازان"),
    o("walker", "Walker", "مشّاية"), o("wheelchair", "Wheelchair", "كرسيّ متحرّك")], REQ),
  { key: "implants", ar: "أجهزةٌ مزروعة", en: "Implanted devices", kind: "multi", options: V2_IMPLANTS, exclusive: [SHEET_UNKNOWN, "none"], required: true },
  tx("implantsOther", "الجهازُ المزروع بالتحديد", "Implanted device (specify)", { ...REQ, when: (c) => Array.isArray(c.core.implants) && c.core.implants.includes("other") }),
  //  §4.hd — في الإصدار الثالث يُسأل المعدنُ دائماً (المجموعةُ قد لا تُعرف).
  yn("metalInField", "معدنٌ في منطقة العلاج", "Metal in the treatment area", { ...REQ, options: [...V2_YES_NO, SHEET_UNKNOWN_OPT], when: (c) => c.ruleset === "v3" || metalApplies(c) }),
  { key: "metalTypes", ar: "نوعُ المعدن", en: "Metal type", kind: "multi", options: [...V2_METAL_TYPES, SHEET_UNKNOWN_OPT], exclusive: SHEET_UNKNOWN, required: true,
    when: (c) => (c.ruleset === "v3" || metalApplies(c)) && c.core.metalInField === "yes" },
  yn("pregnant", "حامل", "Pregnant", { ...REQ, options: [...V2_YES_NO, SHEET_UNKNOWN_OPT], when: pregnancyApplies }),
  int("pregnancyMonth", "شهرُ الحمل", "Month of pregnancy", 1, 9, { ...REQ, when: (c) => pregnancyApplies(c) && c.core.pregnant === "yes" }),
  yn("breastfeeding", "ترضع", "Breastfeeding", { ...REQ, when: pregnancyApplies }),
  { key: "anticoagulant", ar: "مضادّاتُ التخثّر أو اضطرابُ نزف", en: "Anticoagulants / bleeding disorder", kind: "multi", options: V2_ANTICOAG, exclusive: [SHEET_UNKNOWN, "none"], required: true },
  ch("diabetes", "السكّري", "Diabetes", [o("no", "No", "لا"), o("oral", "Tablets", "بالحبوب"), o("insulin", "Insulin / secretagogues", "بالإنسولين أو الغليبنكلاميد ونحوه")], REQ),
  yn("neuropathy", "اعتلالُ أعصاب القدم", "Diabetic foot neuropathy", { ...REQ, when: (c) => c.core.diabetes === "oral" || c.core.diabetes === "insulin" }),
  //  سكّرُ الأساس لمريض الإنسولين وحده (§ج.١٨) — وفحصُ ما قبل الجهد في كلّ جلسة يبقى على شاشة الجلسة لا المعاينة (§ج.١٧).
  int("glucoseMgdl", "السكّرُ الآن", "Blood glucose now", 20, 600, { ...REQ, unit: "ملغ/دل", unitEn: "mg/dL", when: (c) => c.core.diabetes === "insulin" }),
  ch("cancer", "ورمٌ أو سرطان", "Tumour / cancer", [o("no", "No", "لا"), o("past", "Past", "سابق"), o("current", "Current", "حاليّ"), SHEET_UNKNOWN_OPT], REQ),
  yn("cancerInField", "الورمُ في منطقة العلاج", "Tumour in the treatment area",
    { ...REQ, options: [...V2_YES_NO, SHEET_UNKNOWN_OPT], when: (c) => c.core.cancer === "past" || c.core.cancer === "current" }),
  tx("cancerSite", "موضعُ الورم", "Tumour site", { when: (c) => c.core.cancer === "past" || c.core.cancer === "current" }),
  { key: "skin", ar: "الجلدُ في منطقة العلاج", en: "Skin in the treatment area", kind: "multi", options: [...V2_SKIN, SHEET_UNKNOWN_OPT], exclusive: [SHEET_UNKNOWN, "none"], required: true },
  //  تقريرُ وكيل المتصفّح (٢٠٢٦-١١-٣٠) — للثالثة وحدها (الثانيةُ القديمة كما كانت: الجرحُ يمنع على الجسم كلّه).
  ch("skinLocation", "أين الجرحُ أو الجلدُ المتضرّر", "Where the wound / damaged skin is", [...V2_SKIN_LOCATION, SHEET_UNKNOWN_OPT],
    { ...REQ, when: (c) => c.ruleset === "v3" && hasSkinDamage(c.core) }),
  tx("skinSite", "موضعُه بالتحديد", "Exact site", { ...REQ, when: (c) => c.ruleset === "v3" && hasSkinDamage(c.core) }),
  ch("vteHistory", "جلطةٌ وريدية سابقة (خثارٌ عميق أو انصمامٌ رئويّ)", "Previous venous thromboembolism (DVT / PE)", V2_VTE,
    { ...REQ, when: (c) => c.ruleset === "v3" }),
  dt("vteDate", "تاريخُ آخر جلطةٍ وريدية", "Date of the last VTE", { when: (c) => c.ruleset === "v3" && hadVte(c.core) }),
  ch("vteClearance", "إذنُ الطبيب المشرف بالعلاج بالضغط", "Supervising doctor's clearance for compression therapy", V2_VTE_CLEARANCE,
    { ...REQ, when: (c) => c.ruleset === "v3" && hadVte(c.core) }),
  dt("vteClearanceDate", "تاريخُ الإذن", "Clearance date", { when: (c) => c.ruleset === "v3" && hadVte(c.core) && c.core.vteClearance === "yes" }),
  yn("steroidInjection", "حقنةُ كورتيزون في المنطقة", "Corticosteroid injection in the area",
    { ...REQ, options: [...V2_YES_NO, SHEET_UNKNOWN_OPT], when: (c) => c.ruleset === "v3" || (c.group !== null && (STEROID_GROUPS.includes(c.group) || c.condition === "jia")) }),
  dt("steroidInjectionDate", "تاريخُ آخر حقنة", "Last injection date", { ...REQ, when: (c) => c.core.steroidInjection === "yes" }),
  int("steroidInjectionsPerYear", "عددُ الحقن في السنة", "Injections per year", 1, 20, { when: (c) => c.core.steroidInjection === "yes" }),
  { key: "boneHealth", ar: "هشاشةُ العظام أو الكورتيزون الفمويّ", en: "Bone health / oral corticosteroid", kind: "multi", options: V2_BONE, exclusive: [SHEET_UNKNOWN, "none"], required: true },
  int("fallsLastYear", "السقطاتُ في السنة الماضية", "Falls in the past year", 0, 50, REQ),
  yn("fallInjury", "أُصيب في سقطة", "Injured in a fall", { ...REQ, when: (c) => typeof c.core.fallsLastYear === "number" && c.core.fallsLastYear > 0 }),
  yn("fallLongLie", "بقي على الأرض ساعةً فأكثر", "Lay on the floor ≥1 hour", { ...REQ, when: (c) => typeof c.core.fallsLastYear === "number" && c.core.fallsLastYear > 0 }),
  //  نقدُ التصميم §ب.٦: سبعةَ عشرَ بروتوكولاً (١٦٣ و١٦٨–١٨٠ و١٨٢–١٨٤)؛ ١٧٩ يسأل قبل أيّ جهاز، و١٧٤ يمنع الجهدَ العالي صائماً.
  yn("fasting", "يصوم الآن (رمضان أو غيره)", "Fasting now (Ramadan or other)", REQ),
  tx("fastingTiming", "التوقيتُ قياساً إلى الإفطار", "Timing relative to iftar", { when: (c) => c.core.fasting === "yes" }),
  //  §ب.٧: ١٤٩ و١٥٧ («uncontrolled epilepsy as a caution with stimulation») و١٧٦ و١٦٦.
  ch("epilepsy", "الصرع", "Epilepsy", [o("none", "None", "لا يوجد"), o("controlled", "Controlled", "مضبوط"), o("uncontrolled", "Uncontrolled", "غير مضبوط"), SHEET_UNKNOWN_OPT], REQ),
  //  §ب.١٢: مؤشّرٌ للعدوى في ١١٩ و١٢٤ و١٢٥ و١٢٦ و١٢٨ و١٤٩ و١٥١ و١٦٩ و١٧١ و١٧٣ و١٧٧.
  yn("immunosuppressed", "كبتُ مناعة أو دواءٌ بيولوجيّ", "Immunosuppression / biologic", REQ),
  tx("immunosuppressionType", "نوعُ كبت المناعة أو الدواء", "Immunosuppression / drug type", { when: (c) => c.core.immunosuppressed === "yes" }),
  //  §ب.١٥: اثنا عشرَ بروتوكولاً.
  num("weightKg", "الوزن", "Weight", 1, 300, { ...REQ, step: 0.1, unit: "كغم", unitEn: "kg" }),
  int("heightCm", "الطول", "Height", 30, 230, { unit: "سم", unitEn: "cm" }),
  //  §ب.٩: ١٥٧ و١٧٤ — تُبطل الشدّةَ المحسوبة من النبض.
  yn("betaBlocker", "حاصراتُ بيتا", "Beta-blockers", REQ),
  yn("atrialFibrillation", "الرجفانُ الأذينيّ", "Atrial fibrillation"),
  //  §ب.٨: ١٥٧ (المراجعة بعد ٧–١٤ يوماً)، وورد في ١٢٩ و١٥٢ و١٦٣ و١٦٦ و١٧٥ و١٧٦ و١٨٣ و١٨٤.
  yn("botox", "حقنُ بوتوكس", "Botulinum toxin injections", REQ),
  dt("botoxDate", "تاريخُ آخر حقنة بوتوكس", "Last botulinum toxin date", { ...REQ, when: (c) => c.core.botox === "yes" }),
  tx("botoxSite", "موضعُ حقن البوتوكس", "Botulinum toxin site", { when: (c) => c.core.botox === "yes" }),
  //  خطُّ أساسٍ اختياريّ — **بوّابةُ الضغط قبل كلّ جلسة على شاشة الجلسة لا هنا** (§أ.١ و§ج.١٧).
  int("bpSystolic", "الضغطُ الانقباضيّ (خطُّ أساس)", "Baseline systolic BP", 60, 260, { unit: "ملم زئبق", unitEn: "mmHg" }),
  int("bpDiastolic", "الضغطُ الانبساطيّ (خطُّ أساس)", "Baseline diastolic BP", 30, 150, { unit: "ملم زئبق", unitEn: "mmHg" }),
  int("pulse", "النبض (خطُّ أساس)", "Baseline pulse", 30, 200, { unit: "/د", unitEn: "/min" }),
];

// ══ العلاماتُ الحمراء (exam_design.json · red_flag_checklist) ═══════════════════════════════════════════════════════
export type RedFlagUrgency = "emergency" | "same_day" | "urgent" | "routine";
export interface RedFlagDef {
  key: string;
  questionAr: string;
  actionAr: string;
  urgency: RedFlagUrgency;
  /** `null` = عامّة لكلّ مريض؛ وإلّا المجموعاتُ التي تظهر فيها. */
  groups: readonly string[] | null;
  /** داخل المجموعة: الحالاتُ وحدها (`null` = كلُّها). */
  conditions?: readonly string[];
  source: string;
}

export const RED_FLAG_URGENCY_AR: Record<RedFlagUrgency, string> = {
  emergency: "طارئ — نفّذه الآن، لا ينتظر الاعتماد",
  same_day: "في اليوم نفسه",
  urgent: "عاجل — خلال أيام",
  routine: "يُبلَّغ الطبيب",
};

const RF = (key: string, groups: readonly string[] | null, urgency: RedFlagUrgency, questionAr: string, actionAr: string, source: string,
  conditions?: readonly string[]): RedFlagDef => ({ key, groups, urgency, questionAr, actionAr, source, ...(conditions ? { conditions } : {}) });

export const V2_RED_FLAGS: readonly RedFlagDef[] = [
  //  ══ العامّةُ الثماني (نقدُ التصميم §ج.١٩): ذيلُ الفرس · الضعفُ المتزايد · الورم · العدوى · الخثرة · ألمُ الصدر · الانتحار · الجلطة ══
  RF("cauda_equina", null, "emergency",
    "خدرٌ بين الفخذين أو حول الشرج، أو صعوبةٌ جديدة في بدء التبوّل أو احتباسٌ أو سلس، أو فقدانُ التحكّم بالأمعاء، أو ضعفٌ في الساقين معاً، أو اضطرابٌ جنسيّ جديد خلال أسبوعين؟",
    "إيقافٌ فوريّ وإحالةٌ طارئة في اليوم نفسه إلى مستشفى فيه رنينٌ طارئ (ذيل الفرس)، ويُسجَّل وقتُ الإحالة",
    "lbp-chronic · lbp-acute · lumbar-radiculopathy · lumbar-stenosis · axial-spa"),
  RF("progressive_weakness", null, "urgent",
    "ضعفٌ عصبيّ متزايد في طرف (سقوطُ القدم، أو قوّةٌ 3 من 5 فأقلّ، أو مشيةٌ خاطفة)، أو ضعفٌ جديد؟",
    "إحالةٌ عاجلة إلى الجرّاح خلال الأسبوع، ولا تحميلَ للجذر",
    "lbp-chronic · lbp-acute · lumbar-radiculopathy · cervical-radiculopathy · lumbar-stenosis · neck · sci · whiplash"),
  RF("cancer_suspicion", null, "urgent",
    "اشتباهُ ورم: سرطانٌ سابق، أو نقصُ وزنٍ غير مبرّر، أو ألمٌ ليليّ ثابت لا يتغيّر بالوضعية، أو كتلةٌ نامية، أو بدايةٌ بعد الخمسين؟",
    "إيقافُ البرنامج حتى يراه الطبيب، وفي الكتلة النامية مسارُ الإحالة العاجلة",
    "كلّ البروتوكولات تقريباً"),
  RF("infection", null, "same_day",
    "اشتباهُ عدوى: حمّى، أو مفصلٌ حارّ أحمر متورّم بعد حقنة أو عملية، أو تعاطي حقن، أو إفرازٌ من الجرح أو الأسلاك؟",
    "إلى الطبيب أو الجرّاح في اليوم نفسه، ولا تمرينَ ولا جهاز على المنطقة",
    "lbp · knee-oa · subacromial · frozen · tka · tha · acl · knee-meniscal · rotator-cuff-repair · distal-radius · hip-oa · rheumatoid · jia · calcific"),
  RF("dvt_pe", null, "emergency",
    "اشتباهُ خثرة: تورّمٌ أو ألمٌ أو دفءٌ في ساق أو ذراع، أو ضيقُ نفسٍ مفاجئ، أو سعالٌ بدم؟",
    "لا تمرينَ ولا تحفيز ولا ضغط ولا حرارة ولا تصريف. إحالةٌ في اليوم نفسه، والطوارئ عند أعراض الرئة",
    "knee-oa · stroke · tka · tha · acl · knee-meniscal · ankle-sprain · preprosthetic · prosthetic-gait · rotator-cuff-repair · lymphedema · sci"),
  RF("cardiac", null, "emergency",
    "ألمُ صدر، أو خفقانٌ أو نبضٌ غير منتظم، أو ضيقُ نفسٍ شديد، أو إغماءٌ عند الجهد أو قبل السقوط؟",
    "إيقافُ الجهد وإحالةٌ إلى الطبيب فوراً، والطوارئ لألم الصدر",
    "lbp-chronic · neck · subacromial · knee-oa · stroke · prosthetic-gait · preprosthetic · osteoporosis-falls · parkinsons · axial-spa · rheumatoid"),
  RF("suicide", null, "same_day",
    "أفكارُ إيذاء النفس أو الانتحار، أو اكتئابٌ شديد؟",
    "إن كانت هناك خطّة أو محاولةٌ حديثة: لا يُترك وحده، ويُحال في اليوم نفسه إلى الطبيب أو الطوارئ مع أحد أهله. وإن كانت الأفكار عابرة: يُبلَّغ الطبيب خلال الأسبوع",
    "fibromyalgia · stroke · sci · upper-limb-amputation · whiplash · ms"),
  RF("stroke_signs", null, "emergency",
    "علاماتُ جلطةٍ جديدة (BE-FAST: التوازن، العين، ميلانُ الوجه، ضعفُ الذراع، الكلام)، أو أسوأُ صداعٍ في حياته؟",
    "طوارئ فوراً. وفي شلل الوجه: إن سلمت الجبهة وسقط الفم، أو ظهر ضعفُ أطراف أو عصبٌ قحفيّ آخر، فإلى الطوارئ",
    "stroke-subacute · stroke-chronic · bells-palsy · ms"),
  //  ══ ما يخصّ المجموعات ══
  RF("visceral", ["lumbar"], "urgent",
    "ألمٌ ليس ميكانيكياً، أو ألمٌ مع أعراضٍ بولية أو هضمية أو نسائية، أو كتلةٌ بطنية نابضة؟",
    "إلى الطبيب (سببٌ حشويّ أو أمّ الدم الأبهرية)", "lbp-chronic · lbp-acute · subacromial"),
  RF("inflammatory", ["lumbar", "shoulder", "hip_knee", "foot_ankle"], "routine",
    "تيبّسٌ صباحيّ أكثر من 30 دقيقة يتحسّن بالحركة، وبدايةٌ قبل 45، واستيقاظٌ في النصف الثاني من الليل، أو تورّمُ مفاصلَ صغيرة متعدّدة؟",
    "إلى طبيب المفاصل (التهابُ الفقار أو التهابُ المفاصل الالتهابيّ)", "lbp · knee-oa · hip-oa · plantar-heel · achilles · hand-oa · subacromial · frozen · fibromyalgia"),
  RF("fracture", ["lumbar", "shoulder", "hip_knee", "sports_knee", "foot_ankle", "osteo_falls"], "urgent",
    "اشتباهُ كسر: إصابةٌ كبيرة، أو صغيرةٌ مع هشاشة أو كورتيزون، أو ألمٌ ظهريّ مفاجئ بعد الانحناء أو السعال أو بعد السبعين، أو علاماتُ أوتاوا للكاحل أو الركبة، أو عجزٌ عن التحميل بعد سقوط، أو ساقٌ قصيرة مدوَّرة للخارج؟",
    "أشعّةٌ أو تصويرٌ قبل أيّ تحميل أو تمرين؛ والورك المكسور إلى الطوارئ في اليوم نفسه",
    "lbp · knee-oa · ankle-sprain · patellofemoral · knee-meniscal · hip-oa · osteoporosis-falls · plantar-heel · lumbar-stenosis · subacromial"),
  RF("myelopathy", ["neck", "elbow_hand", "rheum"], "urgent",
    "علاماتُ اعتلال النخاع العنقيّ: اضطرابُ المشي أو التوازن، أو خدرٌ وثقلٌ في اليدين مع فقد المهارة، أو علامة ليرميت، أو هوفمان، أو فرطُ المنعكسات؟",
    "لا تقويمَ ولا شدَّ، وإحالةٌ عاجلة إلى الطبيب وطلبُ رنين. وإن تدهورت بسرعة فإلى الطوارئ في اليوم نفسه",
    "neck · cervical-radiculopathy · whiplash · lumbar-stenosis · lateral-elbow · rheumatoid", undefined),
  RF("arterial", ["neck"], "emergency",
    "صداعٌ مفاجئ شديد غير معتاد، أو ألمُ رقبة مع دوار أو رؤيةٍ مزدوجة أو تلعثم أو صعوبةِ بلع أو سقوطٍ مفاجئ أو خدرٍ في الوجه أو رأرأة أو هورنر أو طنينٍ نابض (اشتباهُ تسلّخ شريان عنقيّ)؟",
    "طوارئ فوراً، ولا علاجَ يدوياً للرقبة", "neck · cervical-radiculopathy · whiplash"),
  RF("cspine_rule", ["neck"], "urgent",
    "إصابةٌ حديثة بآلية خطرة، أو العمرُ 65 فأكثر، أو تنميلُ الأطراف بعد حادث، أو عجزٌ عن تدوير الرقبة 45° (قاعدة C-spine الكندية)؟",
    "تصويرٌ قبل أيّ فحصٍ للمدى أو تمرين، وطوقٌ صلب بأمر الطبيب حتى التصوير", "neck · whiplash"),
  RF("head_injury", ["neck", "neuro_adult", "osteo_falls"], "emergency",
    "إصابةٌ في الرأس مع درجةِ غلاسكو أقلّ من 15 أو قيءٍ أكثر من مرّتين أو نسيانٍ أو كسرٍ مشتبه في الجمجمة، أو سقوطٌ على الرأس مع مضادّ تخثّر؟",
    "إلى الطوارئ لعمل مفراس قبل أيّ علاج", "whiplash · stroke-chronic · stroke-subacute · osteoporosis-falls"),
  RF("bppv", ["neck"], "routine",
    "دوارٌ مع تغيّر وضع الرأس؟",
    "يُجرى اختبارُ الدوار الوضعيّ، ويُعالج بمناورة الإعادة قبل نسبة الدوار إلى الرقبة", "whiplash · neck"),
  RF("shoulder_weakness", ["shoulder"], "urgent",
    "ضعفٌ مفاجئ في رفع الذراع بعد إصابة أو سقوط، أو «طقّة» بعد إصلاح الكفّة، أو خلعٌ لم يُردّ؟",
    "إلى الجرّاح خلال أيام، وفي الخلع إلى الطوارئ في اليوم نفسه", "subacromial · frozen · rotator-cuff-repair · calcific"),
  RF("median_compartment", ["elbow_hand"], "same_day",
    "تنميلٌ متزايد في أصابع العصب الأوسط، أو ألمٌ غير متناسب مع ساعدٍ مشدود (متلازمة الحيّز) بعد كسر؟",
    "إحالةٌ جراحية في اليوم نفسه", "distal-radius · carpal-tunnel"),
  RF("crps", ["elbow_hand", "sports_knee", "neuro_adult"], "urgent",
    "ألمٌ 5 من 10 فأكثر في الأسبوع الأول، أو تغيّرُ لون الجلد أو حرارته أو تورّمٌ مع ألمٍ من اللمس (معايير بودابست)؟",
    "إلى الطبيب لاحتمال متلازمة الألم الناحيّ المركّب", "distal-radius · stroke-subacute · stroke-chronic · acl · rotator-cuff-repair",
    ["distal_radius", "lateral_elbow", "carpal_tunnel", "hand_oa", "meniscal", "acl", "stroke"]),
  RF("fragility_fracture", ["elbow_hand", "rheum", "osteo_falls"], "routine",
    "(بعد 50 أو مع كورتيزون) كسرٌ من سقطةٍ بسيطة، أو نقصٌ في الطول 4 سم فأكثر، أو حدبة؟",
    "إحالةٌ لتقييم صحّة العظم وخطر السقوط", "distal-radius · osteoporosis-falls · rheumatoid · axial-spa"),
  RF("scfe", ["hip_knee"], "urgent",
    "(ركبةٌ عند مراهق) عرجٌ مع ألمٍ في الورك أو الفخذ، أو تقييدٌ مؤلم في الدوران الداخليّ؟",
    "أشعّةٌ للورك خلال أيام (انزلاقُ رأس الفخذ)، وفي العجز المفاجئ عن التحميل في اليوم نفسه", "patellofemoral · hip-oa"),
  RF("avn_hip", ["hip_knee"], "urgent",
    "(خشونة الورك) فقرُ دمٍ منجليّ، أو كورتيزون بجرعة عالية، أو كوفيد عولج بالكورتيزون، أو العمر دون 50؟",
    "رنينٌ عن طريق الطبيب خلال أيام (احتمالُ نخر رأس الفخذ)، ولا شدَّ", "hip-oa", ["hip_oa"]),
  RF("locked_knee", ["hip_knee", "sports_knee"], "same_day",
    "ركبةٌ مقفلة حقاً لا تنبسط، أو تورّمٌ مشدود خلال ساعتين إلى اثنتي عشرة بعد الالتواء، أو انخلاعٌ أو خذلانٌ متكرّر؟",
    "إلى الجرّاح في اليوم نفسه أو خلال الأسبوع", "knee-meniscal · acl · knee-oa · patellofemoral", ["knee_oa", "patellofemoral", "meniscal", "acl"]),
  RF("tendon_rupture", ["sports_knee", "foot_ankle"], "same_day",
    "صوتُ «طقّة» مع ضعفٍ مفاجئ، أو فجوةٌ محسوسة في الوتر، أو اختبارُ ضغط الساق إيجابيّ، أو عجزٌ جديد عن رفع الساق مستقيمة؟",
    "تمزّقُ وتر العرقوب أو الوتر الرضفيّ: لا تمرين، وإحالةٌ عاجلة إلى العظام في اليوم نفسه", "achilles · ankle-sprain · acl · plantar-heel"),
  RF("tha_dislocation", ["joint_replacement"], "emergency",
    "(بعد استبدال الورك) ألمٌ مفاجئ شديد مع «طقّة»، أو عجزٌ عن التحميل، أو ساقٌ قصيرة ظاهرة؟",
    "اشتباهُ خلع: يُوقف كلّ شيء، ولا يُحرَّك ولا يُردّ، ويُحال إلى الطوارئ فوراً", "tha", ["tha"]),
  RF("quinolones", ["foot_ankle"], "routine",
    "(وتر العرقوب) مضادّاتٌ حيوية من الكينولونات في الأشهر الستة الأخيرة ولو بلا وصفة؟",
    "يُبلَّغ الطبيب، ويُبطَّأ التحميل، ولا يُنصح المريض بإيقاف أيّ دواء", "achilles", ["achilles"]),
  RF("stump_wound", ["amputation"], "urgent",
    "(بتر) جرحٌ لم يلتئم، أو احمرارٌ لا يزول في الجذع، أو ألمٌ نقطيّ في السوكيت، أو جرحٌ في القدم السليمة؟",
    "لا يُلبس الطرف حتى العلاج أو تعديل السوكيت، ويُحال إلى الجرّاح أو صانع الأطراف", "prosthetic-gait · preprosthetic · upper-limb-amputation"),
  RF("seizure", ["neuro_adult", "pediatric"], "emergency",
    "نوبةُ صرعٍ مطوّلة أو متكرّرة، أو نوبةٌ أولى أو جديدة؟",
    "طوارئ للنوبة المطوّلة، وإلى الطبيب في اليوم نفسه للنوبة الجديدة", "stroke · cp · jia (بالقياس)", ["stroke", "cp"]),
  RF("aspiration", ["neuro_adult", "pediatric"], "same_day",
    "اختناقٌ أو سعالٌ مع الأكل أو الشرب، أو حمّى مع سعال؟",
    "إلى الطبيب لاحتمال التهاب الرئة الاستنشاقيّ، وتقييمُ البلع", "stroke-subacute · cp · parkinsons · ms · sci", ["stroke", "sci", "parkinsons", "ms", "cp"]),
  RF("botox_adverse", ["neuro_adult", "pediatric"], "emergency",
    "(بعد البوتوكس) ضعفٌ عامّ، أو صعوبةُ بلع، أو تدلّي الجفن بعد أيام من الحقن؟",
    "طوارئ في اليوم نفسه (احتمالُ بوتوكس مغشوش)", "cp · stroke-chronic", ["stroke", "cp"]),
  RF("autonomic_dysreflexia", ["neuro_adult"], "emergency",
    "(إصابةٌ فوق T6) صداعٌ نابض، تعرّقٌ أو احمرارٌ فوق الإصابة، وضغطٌ انقباضيّ 150 فأكثر لا يهدأ بالجلوس وإرخاءِ الملابس وتفريغِ المثانة؟",
    "فرطُ منعكسٍ ذاتيّ: إحالةٌ إلى الطوارئ في اليوم نفسه", "sci", ["sci"]),
  RF("parkinson_hyperpyrexia", ["neuro_adult"], "emergency",
    "(باركنسون) حمّى مع تيبّسٍ وتشوّشٍ بعد إيقاف الدواء أو تقليله؟",
    "طوارئ فوراً (فرطُ الحرارة الباركنسونيّ)، ولا يُنصح المريض أبداً بإيقاف الدواء", "parkinsons", ["parkinsons"]),
  RF("ms_relapse", ["neuro_adult"], "same_day",
    "(تصلّب لويحيّ) أعراضٌ جديدة أو أسوأ تدوم أكثر من 24 ساعة بلا حمّى، أو حمّى أو عدوى بولية؟",
    "إلى طبيب الأعصاب أو الطوارئ في اليوم نفسه (انتكاسة أو انتكاسة كاذبة)، ولا تدريبَ متدرّجاً", "ms", ["ms"]),
  RF("bells_referral", ["neuro_adult"], "same_day",
    "(شلل وجه) طفحٌ أو بثورٌ في الأذن أو الفم، أو فقدُ سمع، أو كتلةٌ قرب الأذن، أو تكرّرٌ في الجانب نفسه، أو شللٌ في الجانبين، أو لم يأخذ الكورتيزون خلال 72 ساعة؟",
    "إلى الأنف والأذن أو الأعصاب بصفة عاجلة، ومن لم يأخذ الكورتيزون إلى الطبيب في اليوم نفسه", "bells-palsy", ["bells"]),
  RF("red_eye", ["neuro_adult", "rheum", "pediatric"], "same_day",
    "عينٌ حمراء مؤلمة، أو حساسيةٌ للضوء، أو تغيّرُ الرؤية؟",
    "إلى طبيب العيون في اليوم نفسه (التهاب العنبية، أو قرنيّة العين التي لا تُغلق)", "bells-palsy · axial-spa · jia · rheumatoid", ["bells", "ra", "axspa", "jia"]),
  RF("fused_spine_fall", ["rheum"], "emergency",
    "ألمٌ جديد أو متغيّر في الرقبة أو الظهر بعد سقطةٍ صغيرة أو صدمة عند مريض عمودٍ ملتحم (التهاب الفقار)؟",
    "طوارئ في اليوم نفسه لعمل مفراس أو رنين، ولا تُقوَّم الرقبة المنحنية وتُثبَّت في وضعها المعتاد", "axial-spa", ["axspa"]),
  RF("child_neuro", ["pediatric"], "same_day",
    "(طفل) فقدانُ مهارةٍ مكتسبة، أو خدرٌ أو تقيّؤ، أو صعرٌ بعد عدوى الأذن أو الحلق، أو كتلةٌ نامية، أو صعرٌ يغيّر جانبه، أو عينٌ تحيد؟",
    "إلى طوارئ الأطفال أو طبيب أعصاب الأطفال في اليوم نفسه. وتحيّدُ العين إلى طبيب العيون خلال أسبوع أو أسبوعين", "cmt · cp · bpbp · jia · ais"),
  RF("systemic_jia", ["pediatric"], "same_day",
    "(طفل) حمّى مع طفح، أو حمّى 39 درجةً فأكثر سبعةَ أيام، أو تضخّمُ الكبد أو الطحال، أو نزف؟",
    "طوارئ الأطفال في اليوم نفسه (الشكلُ الجهازيّ للالتهاب المفصليّ اليفعيّ، أو متلازمةُ تنشّط البلاعم)", "jia", ["jia"]),
  RF("scoliosis_flags", ["pediatric"], "urgent",
    "(جنف) منعكسٌ بطنيّ غائب في جانب واحد، أو انحناءٌ صدريّ أيسر، أو ألمٌ ليليّ، أو بدايةٌ قبل العاشرة، أو زيادةٌ 5° فأكثر بين زيارتين؟",
    "إلى الطبيب قبل البرنامج لطلب الرنين أو التصوير", "ais", ["ais"]),
  RF("cellulitis", ["lymphedema"], "same_day",
    "(وذمة لمفية) احمرارٌ وحرارةٌ وتورّمٌ سريع مع حمّى (التهاب النسيج الخلويّ)، أو تورّمٌ مفاجئ مع أوردة بارزة، أو عقيداتٌ بنفسجية؟",
    "يُوقف الضماد والضاغط والتصريف، ويُحال إلى الطبيب في اليوم نفسه. والعقيدات أو الكتلة إلى الأورام بصفة عاجلة", "lymphedema"),
];

/** **العلاماتُ التي تُسأل لهذا المريض**: العامّةُ الثماني، وما يخصّ مجموعته (والمقيَّدةُ بحالةٍ تظهر حين تُختار حالتُها). */
export function redFlagQuestionsFor(group: unknown, condition: unknown): RedFlagDef[] {
  return V2_RED_FLAGS.filter((f) => {
    if (f.groups === null) return true;
    if (typeof group !== "string" || !f.groups.includes(group)) return false;
    if (!f.conditions) return true;
    return typeof condition === "string" && f.conditions.includes(condition);
  });
}

/**
 * **العلاماتُ الإلزامية في هذه المعاينة** — العامّةُ الثماني وما يخصّ مجموعتَها وحالتَها، في الإصدارين.
 * (§4.hd — المراجعة: كانت الثالثةُ تُلزم الأربعين كلَّها، فكانت «لا شيء ممّا يلي» تكتب «لا» لاثنتين وثلاثين علامةً مطويّةً لم يرها الفاحص، ثمّ تبقى «لا»
 * حين تُؤكَّد المجموعةُ بجواب. فصارت علاماتُ المجموعة تُلزم حين تُعرف المجموعة: عند التوقيع إن اختارها، وفي الجواب نفسِه إن أكّدها بجواب — `answerFollowUps`.)
 */
export function redFlagQuestionsOfExam(a: unknown): RedFlagDef[] {
  const x = (a ?? {}) as Partial<PhysioExamV2>;
  return redFlagQuestionsFor(x.core?.group, x.module?.condition);
}
/** **أُجيبت العلامة؟** — «نعم» أو «لا»، و«غير معروف — لم يُفحص» في الثالثة وحدها (§4.iv): جوابٌ تامّ يقول إنّها لم تُفحص، لا فراغ. */
export function redFlagAnswered(a: unknown, key: string): boolean {
  const v = (a as Partial<PhysioExamV2> | null | undefined)?.redFlags?.[key];
  return v === "yes" || v === "no" || (v === RED_FLAG_UNKNOWN && examRuleset(a) === "v3");
}
/** **العلاماتُ المجابة في هذه المعاينة** — الإلزاميةُ، وفي الثالثة كلُّ ما أجاب عنه الفاحصُ من غيرها (اختياراً): «نعم» فيها تُحسب أينما كانت. */
function redFlagsAnsweredOfExam(a: PhysioExamV2): RedFlagDef[] {
  if (examRuleset(a) !== "v3") return redFlagQuestionsOfExam(a);
  const req = new Set(redFlagQuestionsOfExam(a).map((q) => q.key));
  return V2_RED_FLAGS.filter((q) => req.has(q.key) || redFlagAnswered(a, q.key));
}
/** **العلاماتُ «غير معروف — لم يُفحص»** (الثالثةُ وحدها) — بالأشدّ أوّلاً. ليست «نعم» ولا «لا». */
export function redFlagsUnknownOf(a: unknown): RedFlagDef[] {
  if (!isExamV2(a) || examRuleset(a) !== "v3") return [];
  return V2_RED_FLAGS.filter((q) => a.redFlags?.[q.key] === RED_FLAG_UNKNOWN)
    .sort((x, y) => URGENCY_RANK[x.urgency] - URGENCY_RANK[y.urgency]);
}
/**
 * **العاجلةُ التي يمنع إجراؤها كلَّ تمرينٍ أو تحميل** (§4.iv التكملة — مراجعةُ التحقّق): الكسرُ («أشعّةٌ قبل أيّ تحميل أو تمرين»)، وقاعدةُ الرقبة
 * («تصويرٌ قبل أيّ فحصٍ للمدى أو تمرين»)، والورمُ («إيقافُ البرنامج حتى يراه الطبيب»)، وعلاماتُ الجنف («إلى الطبيب قبل البرنامج»). مجهولةً لا قرارَ آمنٌ قبل فحصها
 * — فالخطّةُ تُمنع كالطارئة، لا سطرٌ في الخطّة لا يحرسه التنفيذ. والعاجلةُ التي تمنع جهازاً أو تقنيةً وحدها (الشدّ، الجذر، الطرف) تبقى سطراً.
 */
export const UNKNOWN_BLOCKS_PLAN_KEYS: ReadonlySet<string> = new Set(["fracture", "cspine_rule", "cancer_suspicion", "scoliosis_flags"]);
/** **ما تمنعه العلامةُ المجهولة كلَّ الخطّة**: الطارئةُ وفي اليوم نفسه — إجراؤها «لا تمرينَ» أو «إحالةٌ فوراً» — والعاجلةُ التي تمنع كلَّ تمرين (`UNKNOWN_BLOCKS_PLAN_KEYS`). */
export const redFlagUnknownBlocksPlan = (q: Pick<RedFlagDef, "urgency" | "key">): boolean =>
  q.urgency === "emergency" || q.urgency === "same_day" || UNKNOWN_BLOCKS_PLAN_KEYS.has(q.key);
/** اسمُ العلامة القصير — أوّلُ جملةٍ من سؤالها. */
export const redFlagShortAr = (q: Pick<RedFlagDef, "questionAr">): string => q.questionAr.split(/[:؟]/)[0].split("،")[0].trim();

// ══ الإصدارُ الثالث: ورقةُ السلامة ومدخلاتُ البوّابات والحذر (§4.hd) ═══════════════════════════════════════════
/** **ورقةُ السلامة** — إلزاميةٌ عند التوقيع (حين تنطبق): كلُّ خانةٍ تغيّر الموانعَ أو البوّابةَ لكلّ مريض، وأبناؤها المشروطون. */
export const V3_REQUIRED_CORE: ReadonlySet<string> = new Set([
  "sex", "ageYears", "onsetKind", "onsetDate", "surgery", "surgeryDate", "irritability", "canReportHeat", "implants", "implantsOther",
  "metalInField", "metalTypes", "pregnant", "anticoagulant", "cancer", "cancerInField", "skin", "steroidInjection", "steroidInjectionDate",
  "boneHealth", "epilepsy", "skinLocation", "skinSite", "vteHistory", "vteClearance", "sensationInArea", "inflammationStage",
]);
/** «غير ذلك» — للإصدار الثالث وحده: يؤكّد أنّ الحالةَ خارجَ المجموعات (مسارُ «خارج المكتبة»). */
export const V3_OTHER_GROUP = "other";
export const V3_GROUPS: readonly Opt[] = [...V2_GROUPS, o(V3_OTHER_GROUP, "Other — not in the groups", "غير ذلك — ليست في المجموعات")];
const V3_GROUP_FIELD: V2Field = { ...V2_CORE_FIELDS[0], options: V3_GROUPS };
/** خاناتُ النواة بإصدارها — «مجموعةُ التشخيص» في الثالث فيها «غير ذلك». */
export const coreFieldsFor = (ruleset: ExamRuleset): readonly V2Field[] =>
  ruleset === "v3" ? V2_CORE_FIELDS.map((f) => (f.key === "group" ? V3_GROUP_FIELD : f)) : V2_CORE_FIELDS;

/** نطاقُ مدخلٍ: المجموعةُ أو الحالة. */
export interface ExamScope { group?: string; condition?: string }
/**
 * **مدخلاتُ البوّابات** — ما تقرؤه قاعدةُ موانعٍ لمجموعةٍ أو حالةٍ بعينها. مجهولُها يُعامَل بأسوأ قيمه (`worst`) في `forbiddenDevices`،
 * ويسأل عنه Bionic AI قبل الخطّة. و`best` لاختبار الخاصّية وحده (قيمةٌ لا تمنع شيئاً).
 */
export interface GateInput { scope: ExamScope; key: string; worst: V2Value; best: V2Value }
export const GATE_INPUTS: readonly GateInput[] = [
  { scope: { group: "lumbar" }, key: "core.side", worst: "both", best: "right" },
  { scope: { group: "neck" }, key: "core.side", worst: "both", best: "right" },
  { scope: { condition: "stroke" }, key: "core.fac", worst: "5", best: "0" },
  { scope: { condition: "calcific" }, key: "module.acuteAttack", worst: "yes", best: "no" },
  { scope: { condition: "cuff_repair" }, key: "module.tearSize", worst: "massive", best: "small" },
  { scope: { condition: "cuff_repair" }, key: "module.subscapRepair", worst: "yes", best: "no" },
  { scope: { condition: "achilles" }, key: "module.tendonType", worst: "insertional", best: "midportion" },
  { scope: { condition: "achilles" }, key: "module.priorRupture", worst: "yes", best: "no" },
  { scope: { condition: "ms" }, key: "module.heatSensitive", worst: "yes", best: "no" },
  { scope: { condition: "bells" }, key: "module.eyeCloses", worst: "no", best: "yes" },
  { scope: { condition: "axspa" }, key: "module.fusedSpine", worst: "yes", best: "no" },
  { scope: { group: "osteo_falls" }, key: "module.boneStatus", worst: "vertebral_fracture", best: "no_fracture" },
  { scope: { group: "lymphedema" }, key: "module.limb", worst: "leg", best: "arm" },
  { scope: { group: "lymphedema" }, key: "module.abi", worst: 0.5, best: 1 },
  { scope: { group: "lymphedema" }, key: "module.heartFailure", worst: "IV", best: "none" },
];
/**
 * **بروتوكولاتُ الشدّة العالية** — ما يكتب محتواه شدّةً بالنبض أو بالجهد، فتلزم قبل خطّته حاصراتُ بيتا والرجفانُ والوزن.
 * **قائمةٌ مقترحة لسليم أن يؤكّدها** (§4.hd — بنودُ المالك)، واختبارٌ يتحقّق أنّ كلَّ رمزٍ فيها بروتوكولٌ في المجموعات.
 */
export const HIGH_INTENSITY_PROTOCOLS: readonly string[] = [
  "stroke-subacute-adult", "stroke-chronic-adult", "parkinsons-geriatric", "multiple-sclerosis-adult", "axial-spa-adult",
  "rheumatoid-arthritis-adult", "osteoporosis-falls-geriatric", "sci-incomplete-adult",
];

const scopeMatches = (s: ExamScope, group: string | null, condition: string | null) =>
  (s.group === undefined || s.group === group) && (s.condition === undefined || s.condition === condition);

/** **هل أُكّدت مجموعةُ التشخيص؟** — الثانيةُ دائماً؛ والثالثةُ حين تُختار المجموعة (أو «غير ذلك») وحالتُها إن كان لها حالات. */
export function examGroupConfirmed(a: unknown): boolean {
  if (!isExamV2(a) || examRuleset(a) === "v2") return true;
  const g = a.core?.group;
  if (typeof g !== "string" || !g) return false;
  if (g === V3_OTHER_GROUP) return true;
  const m = moduleOf(g);
  if (!m) return false;
  return !(m.conditions?.length) || typeof a.module?.condition === "string" && Boolean(conditionOf(g, a.module.condition));
}
const valueAt = (a: Pick<PhysioExamV2, "core" | "module">, key: string): V2Value | undefined => {
  const [part, k] = key.split(".");
  return part === "core" ? a.core?.[k] : part === "module" ? a.module?.[k] : undefined;
};
const fieldAt = (key: string, group: unknown): V2Field | null => {
  const [part, k] = key.split(".");
  if (part === "core") return V2_CORE_FIELDS.find((f) => f.key === k) ?? null;
  if (part === "module") return moduleFieldsOf(group).find((f) => f.key === k) ?? null;
  return null;
};
/** **مدخلاتُ البوّابات الفارغة** لنطاق المعاينة المؤكَّد (الثالثةُ وحدها) — والخانةُ التي لا تنطبق (مؤشّرُ الكاحل لذراع) ليست ناقصة. */
export function examGateInputsMissing(a: unknown): string[] {
  return gateInputsEmpty(a, false);
}
/** مدخلاتُ البوّابات الفارغة — و`withUnknown` يضمّ ما أُجيب «غير معروف» (يبقى فارغاً ويُعامَل بأسوأ قيمه، فيُسمّى في سبب المنع). */
function gateInputsEmpty(a: unknown, withUnknown: boolean): string[] {
  if (!isExamV2(a) || examRuleset(a) === "v2" || !examGroupConfirmed(a)) return [];
  const c = examV2Ctx(a);
  const unknown = withUnknown ? new Set<string>() : examUnknownSet(a);
  const out: string[] = [];
  for (const gi of GATE_INPUTS) {
    if (!scopeMatches(gi.scope, c.group, c.condition) || out.includes(gi.key) || unknown.has(gi.key)) continue;
    const f = fieldAt(gi.key, c.group);
    if (f && !applies(f, c)) continue;
    if (isEmptyValue(valueAt(a, gi.key))) out.push(gi.key);
  }
  return out;
}
/**
 * **مدخلاتُ الحذر** — سلامةُ التمرين التي جعلتها الثانيةُ إلزاميةً عمداً (١٥٧ · ١٧٤ · ١٧٩): اختياريةٌ عند التوقيع في الثالثة،
 * ولازمةٌ قبل الخطّة (تُكتب أو يُجاب عنها). بلا خطّة: العامّةُ وما تقرّره المجموعة؛ ومع الخطّة: ما يقرّره جهازُها وبروتوكولُها.
 */
export function examCautionInputsMissing(a: unknown, plan?: { deviceCodes?: readonly string[]; protocolCode?: string | null; outOfLibrary?: boolean } | null): string[] {
  if (!isExamV2(a) || examRuleset(a) === "v2") return [];
  const c = examV2Ctx(a);
  const need: string[] = ["core.diabetes", "core.neuropathy", "core.fasting"];
  if (c.core.surgery === "yes") need.push("core.surgeonInstructions");
  if (c.ageYears !== null && c.ageYears < 2) need.push("core.correctedAgeMonths");
  if (c.group === "neuro_adult" || c.condition === "cp") need.push("core.botox", "core.botoxDate", "core.fallsLastYear");
  if (plan?.deviceCodes?.includes("needle")) need.push("core.immunosuppressed");
  //  §4.hd (المراجعة) — وخطّةُ «خارج المكتبة» لا يُعرف أنّها ليست شديدة: تلزمها مدخلاتُ الشدّة كلّها.
  if ((plan?.protocolCode && HIGH_INTENSITY_PROTOCOLS.includes(plan.protocolCode)) || plan?.outOfLibrary) need.push("core.betaBlocker", "core.atrialFibrillation", "core.weightKg");
  const unknown = examUnknownSet(a);
  return need.filter((key) => {
    if (unknown.has(key)) return false;
    const f = fieldAt(key, c.group);
    return Boolean(f) && applies(f!, c) && isEmptyValue(valueAt(a, key));
  });
}
/**
 * §4.iw (المراجعة) — **مدخلاتُ الحذر التي تحمي سلامةً حقيقية** فلا تكفيها جملةُ تنبيه: كبتُ المناعة مع الإبر الجافّة (فارغاً **أو «غير معروف»** —
 * أسوأُ قيمه: لا إبر)، وحاصراتُ بيتا والرجفانُ والوزنُ للشدّة العالية و«خارج المكتبة» (فارغةً وحدها — و«غير معروف» يُعامَل بأسوئه: الشدّةُ
 * بمقياس الجهد لا بالنبض، `examHrInputsUnknown`). **ولا موانعَ تقرؤها** (`forbiddenDevices` لا يعرفها) — فكانت حمايتُها السؤالَ أو المانع.
 */
export function examCautionSafetyMissing(a: unknown, plan?: { deviceCodes?: readonly string[]; protocolCode?: string | null; outOfLibrary?: boolean } | null): string[] {
  if (!isExamV2(a) || examRuleset(a) === "v2") return [];
  const c = examV2Ctx(a);
  const unknown = examUnknownSet(a);
  const out: string[] = [];
  const empty = (key: string) => { const f = fieldAt(key, c.group); return Boolean(f) && applies(f!, c) && isEmptyValue(valueAt(a, key)); };
  if (plan?.deviceCodes?.includes("needle") && (unknown.has("core.immunosuppressed") || empty("core.immunosuppressed"))) out.push("core.immunosuppressed");
  if ((plan?.protocolCode && HIGH_INTENSITY_PROTOCOLS.includes(plan.protocolCode)) || plan?.outOfLibrary) {
    for (const key of ["core.betaBlocker", "core.atrialFibrillation", "core.weightKg"]) if (!unknown.has(key) && empty(key)) out.push(key);
  }
  return out;
}
/** §4.iw (المراجعة) — حاصراتُ بيتا أو الرجفانُ «غير معروف» في خطّةٍ شديدة أو «خارج المكتبة»: يُعامَل بأسوئه (الشدّةُ بمقياس الجهد لا بالنبض). */
export function examHrInputsUnknown(a: unknown, plan?: { protocolCode?: string | null; outOfLibrary?: boolean } | null): string[] {
  if (!isExamV2(a) || examRuleset(a) === "v2") return [];
  if (!((plan?.protocolCode && HIGH_INTENSITY_PROTOCOLS.includes(plan.protocolCode)) || plan?.outOfLibrary)) return [];
  const unknown = examUnknownSet(a);
  return ["core.betaBlocker", "core.atrialFibrillation"].filter((k) => unknown.has(k));
}
// ══ تناقضُ بداية الأعراض والنصّ الحرّ (قرارُ المالك ٢٠٢٦-١٢-٠١) ═══════════════════════════════════════════
//  تجربةُ وكيل المتصفّح: «بدايةُ الأعراض» في ورقة السلامة «غير معروف» (منقولةٌ من ملفّ المريض) والتشخيصُ يقول «منذ ٦ أشهر» —
//  فعاملت البوّاباتُ الحالةَ حادّةً (المجهولُ أسوأُ قيمه) ومنعت الشدَّ والإبر، وكتب Bionic AI في احتياطات الخطّة المعتمدة سطراً للفاحص.
//  **وقرارُ المالك: يسأل عنها Bionic AI في جولة الأسئلة** — الاستثناءُ الوحيد من «ورقةُ السلامة لا تُسأل» (`isNeverAskable`)، ولهذا التناقض وحده.
/** حروفُ التشكيل والتطويل — تُنزع قبل المطابقة. */
const ONSET_DIACRITICS = /[ـً-ٰٟ]/g;
/** تطبيعُ النصّ قبل المطابقة: الأرقامُ الإنكليزية (`toEnglishDigits`)، وبلا تشكيل، والألفاتُ ألفٌ واحدة، و«ى» ⟵ «ي»، و«ة» ⟵ «ه»، والحروفُ الصغيرة. */
export function normalizeOnsetText(s: string): string {
  return toEnglishDigits(s).replace(ONSET_DIACRITICS, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").toLowerCase();
}
/** وحداتُ المدّة بالعربية بعد التطبيع — مفردٌ ومثنّىً وجمع. */
export const ONSET_AR_UNITS = ["يوم", "يوما", "ايام", "يومين", "اسبوع", "اسبوعا", "اسابيع", "اسبوعين", "شهر", "شهرا", "اشهر", "شهور", "شهرين",
  "سنه", "سنوات", "سنين", "سنتين", "عام", "عاما", "اعوام", "عامين"] as const;
/** المثنّى وحده عددٌ ووحدة («منذ شهرين»). */
const ONSET_AR_DUAL = ["يومين", "اسبوعين", "شهرين", "سنتين", "عامين"] as const;
/** الأعدادُ بالكلمات بعد التطبيع. */
const ONSET_AR_NUM_WORDS = ["واحد", "واحده", "اثنين", "اثنان", "ثلاث", "ثلاثه", "اربع", "اربعه", "خمس", "خمسه", "ست", "سته", "سبع", "سبعه",
  "ثمان", "ثماني", "ثمانيه", "تسع", "تسعه", "عشر", "عشره", "بضع", "بضعه", "عده", "نصف", "نص"] as const;
const alt = (xs: readonly string[]) => [...xs].sort((a, b) => b.length - a.length).join("|");
const AR_NUM = `(?:\\d+(?:[.,]\\d+)?|${alt(ONSET_AR_NUM_WORDS)})`;
const AR_UNIT = `(?:${alt(ONSET_AR_UNITS)})`;
const AR_APPROX = `(?:(?:حوالي|حوالى|تقريبا|نحو|اكثر\\s+من|اقل\\s+من|قرابه)\\s+)?`;
const AR_START = "(?<![\\p{L}\\p{N}])(?:و|ف)?";
const AR_END = "(?![\\p{L}])";
const EN_NUM = "(?:\\d+(?:\\.\\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|few|several|(?:a\\s+)?couple\\s+of)";
const EN_UNIT = "(?:days?|weeks?|wks?|months?|mos?|mths?|years?|yrs?)";
const EN_APPROX = "(?:(?:about|around|approximately|approx\\.?|nearly|almost|over|more\\s+than|less\\s+than|the\\s+(?:past|last))\\s+)?";
/**
 * **ما يدلّ على مدّةٍ أو وقتِ بداية في النصّ الحرّ** — بعد `normalizeOnsetText`. حرفُ جرٍّ أو ظرفٌ قبل المدّة لزاماً
 * («منذ» · «قبل» · «لمدّة» · «من» مع عدد أو مثنّى؛ و"for" · "since" · "over" · "past" · "… ago")، فلا يُحسب رقمٌ بلا وحدة ولا العمرُ («٤٠ سنة»).
 */
export const ONSET_TEXT_PATTERNS: readonly RegExp[] = [
  //  «منذ ٦ أشهر» · «منذ سنة» · «منذ الشهر الماضي» · «قبل اسبوعين» · «لمدة ثلاث سنوات»
  new RegExp(`${AR_START}(?:منذ|قبل|لمده|مده|طيله)\\s+${AR_APPROX}(?:${AR_NUM}\\s*)?(?:ال)?${AR_UNIT}${AR_END}`, "u"),
  //  «من ٦ أشهر» · «من شهرين» — «من» شائعة، فلا تُقبل إلّا مع عددٍ أو مثنّى.
  new RegExp(`${AR_START}من\\s+${AR_APPROX}(?:${AR_NUM}\\s*${AR_UNIT}|${alt(ONSET_AR_DUAL)})${AR_END}`, "u"),
  //  «منذ الولادة» · «منذ الطفولة» · «منذ ٢٠٢٤»
  new RegExp(`${AR_START}منذ\\s+(?:الولاده|الطفوله|الصغر|\\d{4})(?![\\p{L}\\p{N}])`, "u"),
  //  "for 6 months" · "since 2 weeks" · "over the past year" · "for a couple of years"
  new RegExp(`\\b(?:for|since|over|past|last|during)\\s+${EN_APPROX}${EN_NUM}\\s*-?\\s*${EN_UNIT}\\b`, "u"),
  //  "6 months ago" · "2-year history" · "3 weeks duration"
  new RegExp(`\\b${EN_NUM}\\s*-?\\s*${EN_UNIT}\\s+(?:ago|history|duration|of\\s+(?:pain|symptoms|history))\\b`, "u"),
  //  "since birth" · "since last month" · "since 2024"
  new RegExp(`\\bsince\\s+(?:birth|childhood|last\\s+${EN_UNIT}|\\d{4})\\b`, "u"),
];
/** هل في النصّ مدّةٌ أو وقتُ بداية؟ */
export function textStatesOnset(text: string | null | undefined): boolean {
  if (typeof text !== "string" || !text.trim()) return false;
  const t = normalizeOnsetText(text);
  return ONSET_TEXT_PATTERNS.some((re) => re.test(t));
}
/**
 * **«بدايةُ الأعراض» غير معروف والنصُّ الحرّ يذكر مدّة** — الثالثةُ وحدها، وما لم يؤكّده الفاحصُ بجوابٍ لـ Bionic AI (`fieldSources["core.onsetKind"]`
 * يكتبه الخادمُ مع كلّ جواب — فـ«غير معروف» يؤكّده الفاحصُ مرّةً فلا يُسأل ثانيةً). `texts`: التشخيصُ والشكوى الرئيسية.
 */
export function onsetTextConflict(a: unknown, texts: readonly (string | null | undefined)[]): boolean {
  if (!isExamV2(a) || examRuleset(a) !== "v3" || a.core?.onsetKind !== "unknown") return false;
  if (a.fieldSources && Object.prototype.hasOwnProperty.call(a.fieldSources, "core.onsetKind")) return false;
  return texts.some((t) => textStatesOnset(t));
}
/** خانتا بداية الأعراض — ما يُكتب عند التناقض (النوعُ يُسأل، والتاريخُ يفرضه «بتاريخ»). */
export const ONSET_CONFLICT_KEYS: readonly string[] = ["core.onsetKind", "core.onsetDate"];
/**
 * **خانةٌ سُئل عنها ولا تلزم بجواب السؤال نفسِه** — «تاريخُ البداية» حين يُجاب نوعُها بغير «بتاريخ» («منذ الولادة» أو «غير معروف»):
 * المعاينةُ تمحوه حينئذٍ فلا يُطلب ولا يُرسَل (مراجعةُ Codex على #818 — وكيلٌ سأل الخانتين معاً). قاعدةٌ واحدة للخادم ولوحة الأسئلة.
 */
export function askedFieldNotNeeded(key: string, answer: Readonly<Record<string, unknown>>): boolean {
  if (key !== "core.onsetDate") return false;
  const kind = answer["core.onsetKind"];
  return typeof kind === "string" && kind !== "" && kind !== "date";
}
/** **ما يجب أن يُسأل قبل `submit_plan`** (بلا خطّة): تأكيدُ المجموعة وحالتِها، ومدخلاتُ البوّابات، ومدخلاتُ الحذر —
 *  و`texts` (التشخيصُ والشكوى الرئيسية): «بدايةُ الأعراض» حين تناقضها (`onsetTextConflict`). وبلا `texts` كما كانت. */
export function examMustAskBeforePlan(a: unknown, texts?: readonly (string | null | undefined)[]): string[] {
  if (!isExamV2(a) || examRuleset(a) === "v2") return [];
  const out: string[] = [];
  if (!examGroupConfirmed(a)) {
    const g = a.core?.group;
    if (typeof g !== "string" || !g) out.push("core.group");
    if (typeof g !== "string" || !g || (moduleOf(g)?.conditions?.length ?? 0) > 0) out.push("module.condition");
  }
  if (texts && onsetTextConflict(a, texts)) out.push("core.onsetKind");
  return [...out, ...examGateInputsMissing(a), ...examCautionInputsMissing(a)];
}
/** **ما يفرضه جوابٌ على نفسه** (§4.hd ٥.٥): مدخلاتٌ صارت لازمةً بالجواب (المجموعةُ ⟵ حالتُها ⟵ مدخلاتُ بوّابتها، والسكّريّ ⟵ اعتلالُ القدم…)
 *  ولم تكن لازمةً قبله — فتُطلب في الجواب نفسِه. */
export function answerFollowUps(stored: unknown, merged: unknown, patchedKeys: readonly string[]): string[] {
  const before = new Set(examMustAskBeforePlan(stored));
  const after = examMustAskBeforePlan(merged);
  const out = after.filter((k) => !before.has(k) || (k === "module.condition" && patchedKeys.includes("core.group")));
  //  قرارُ المالك ٢٠٢٦-١٢-٠١ — **«بتاريخ» جواباً عن بداية الأعراض** يفرض تاريخَها في الجواب نفسِه (خانةُ ورقة السلامة لا تدخل `examMustAskBeforePlan`).
  if (patchedKeys.includes("core.onsetKind") && isExamV2(merged) && merged.core?.onsetKind === "date" && isEmptyValue(merged.core?.onsetDate)
    && !out.includes("core.onsetDate")) out.push("core.onsetDate");
  //  §4.hd (المراجعة) — **علاماتُ المجموعة التي أكّدها الجواب** تُجاب في الجواب نفسِه («لا شيء ممّا يلي» أو «نعم» لما وُجد) — فلا تبقى بلا قراءة.
  if (isExamV2(merged)) {
    const wasRequired = new Set(isExamV2(stored) ? redFlagQuestionsOfExam(stored).map((q) => q.key) : []);
    for (const q of redFlagQuestionsOfExam(merged)) {
      if (!wasRequired.has(q.key) && !redFlagAnswered(merged, q.key)) out.push(`redFlags.${q.key}`);
    }
  }
  return out;
}
/** بروتوكولاتُ المكتبة لنطاق المعاينة — الحالةُ ثمّ المجموعة. */
export function protocolsOfExam(a: unknown): readonly string[] {
  if (!isExamV2(a)) return [];
  const cond = conditionOf(a.core?.group, a.module?.condition);
  return cond?.protocols ?? moduleOf(a.core?.group)?.protocols ?? [];
}
/** **بروتوكولُ مجموعة**: رمزُه في مجموعةٍ أو حالةٍ من مجموعات المعاينة (`V2_MODULES`) — له موانعُ مجموعته. ومسوّدةُ Bionic AI (`opus-<id>`)
 *  وبروتوكولُ الاختبار ليسا منها. */
const GROUP_TIED_PROTOCOLS: ReadonlySet<string> = new Set(V2_MODULES.flatMap((m) => [...m.protocols, ...(m.conditions ?? []).flatMap((c) => c.protocols)]));
export const isGroupTiedProtocol = (code: string | null | undefined): boolean => typeof code === "string" && GROUP_TIED_PROTOCOLS.has(code);
/**
 * **بروتوكولُ المكتبة ومجموعةُ المعاينة** (§4.hd المراجعة — قاعدةٌ واحدة للبوّابة `examConfirmIssues` وللقائمة القصيرة قبل أيّ نداءٍ للنموذج):
 * بروتوكولُ مجموعةٍ على معاينةٍ «غير ذلك»، أو من غير مجموعتها المؤكَّدة وحالتِها، يُسقط موانعَ تلك المجموعة (الروبوتُ للجلطة وحدها…) ⟵ مانع.
 * **وتقريرُ وكيل كروم (D3)**: البروتوكولُ الذي لا تربطه المعاينةُ بمجموعة — مسوّدةُ Bionic AI المحفوظة من خطّةٍ «خارج المكتبة» — لا تسقط باستعماله
 * موانعُ مجموعةٍ أخرى (الموانعُ من المعاينة نفسِها كما كانت)، فتصحّ على أيّ مجموعةٍ ومع «غير ذلك»: **التشخيصُ الحَكَم** (§4.ix).
 * للإصدار الثالث وحده (الثانيةُ بلا «غير ذلك» ولا تأكيد).
 * **§4.iz (المراجعة)** — والإعفاءُ لما طابقه التشخيص وحده (`accepted`): مسوّدةٌ في القائمة القصيرة لهذه الوظيفة، أو بروتوكولُ الخطّة نفسِها في تعديلها؛
 * وبروتوكولٌ بلا مجموعة لم يُطابَق (مسوّدةُ حالةٍ أخرى اختارها الكاتبُ من الفهرس، أو ما أنشأه المشرف) يُمنع كما كان قبل D3.
 */
export function libraryProtocolGroupIssue(a: unknown, code: string | null | undefined, accepted: (code: string) => boolean = () => false):
  "library_protocol_group_other" | "library_protocol_outside_group" | null {
  if (!isExamV2(a) || examRuleset(a) !== "v3" || typeof code !== "string") return null;
  if (!isGroupTiedProtocol(code) && accepted(code)) return null;
  const g = a.core?.group;
  if (g === V3_OTHER_GROUP) return "library_protocol_group_other";
  const allowed = protocolsOfExam(a);
  return examGroupConfirmed(a) && allowed.length && !allowed.includes(code!) ? "library_protocol_outside_group" : null;
}
/** مجموعةُ بروتوكول المجموعة وحالتُه من `V2_MODULES` — `null` لما ليس بروتوكولَ مجموعة. */
export function protocolScopeOf(code: string | null | undefined): { group: string; condition: string | null } | null {
  if (!isGroupTiedProtocol(code)) return null;
  for (const m of V2_MODULES) {
    const cd = (m.conditions ?? []).find((c) => c.protocols.includes(code!));
    if (cd) return { group: m.group, condition: cd.code };
  }
  const m = V2_MODULES.find((x) => x.protocols.includes(code!));
  return m ? { group: m.group, condition: null } : null;
}
/**
 * **§4.jl — المجموعةُ من البروتوكول لا تمنع** (واقعةُ المريض ٣٣٦٨، قاعدةُ المالك «التنبيه بدل الحظر»): التشخيصُ «باركنسون» ومجموعةُ المعاينة «غير ذلك»
 * كانت تردّ بروتوكولَ المكتبة المطابق. صارت تنبيهاً — **والأمانُ لا ينقص**: تُقرأ المعاينةُ كأنّ مجموعتَها وحالتَها مجموعةُ البروتوكول وحالتُه
 * (`examScopedToProtocol` — وخاناتُ وحدةٍ أخرى لا تنطبق فتُترك)، وما تمنعه تلك القراءةُ زيادةً على المعاينة كما هي يُمنع في الخطّة
 * (`protocolScopeExtraForbidden` — والمجهولُ من مدخلات تلك الحالة أسوأُ قيمه كما في `forbiddenDevices`).
 */
export function examScopedToProtocol(a: unknown, code: string | null | undefined): PhysioExamV2 | null {
  if (!isExamV2(a)) return null;
  const sc = protocolScopeOf(code);
  if (!sc) return null;
  const sameGroup = a.core?.group === sc.group;
  const module: V2Values = sameGroup ? { ...(a.module ?? {}) } : {};
  if (sc.condition) module.condition = sc.condition; else delete module.condition;
  return { ...a, core: { ...(a.core ?? {}), group: sc.group }, module };
}
export function protocolScopeExtraForbidden(a: unknown, code: string | null | undefined, today: string): ForbiddenDevice[] {
  if (!libraryProtocolGroupIssue(a, code)) return [];
  const scoped = examScopedToProtocol(a, code);
  if (!scoped) return [];
  const own = new Set(forbiddenDevices(a, { today }).map((d) => d.deviceCode));
  const sc = protocolScopeOf(code)!;
  const label = conditionOf(sc.group, sc.condition)?.ar ?? moduleOf(sc.group)?.ar ?? sc.group;
  return forbiddenDevices(scoped, { today }).filter((d) => !own.has(d.deviceCode))
    .map((d) => ({ deviceCode: d.deviceCode, reasonAr: `بحالة البروتوكول («${label}») احتياطاً: ${d.reasonAr}` }));
}
/** نصُّ التنبيه حين تختلف مجموعةُ المعاينة عن مجموعة بروتوكول المكتبة (§4.jl). */
export function protocolGroupMismatchAlert(a: unknown, code: string | null | undefined): string | null {
  if (!libraryProtocolGroupIssue(a, code)) return null;
  const sc = protocolScopeOf(code);
  if (!sc) return "البروتوكول ليس من مجموعة التشخيص في المعاينة — اختاره Bionic AI بحسب التشخيص";
  const label = conditionOf(sc.group, sc.condition)?.ar ?? moduleOf(sc.group)?.ar ?? sc.group;
  return `مجموعة التشخيص في المعاينة لا تطابق «${label}» — اختير البروتوكول بحسب التشخيص وطُبّقت موانع حالته احتياطاً؛ صحّح المجموعة في المعاينة إن شئت`;
}
/** **ما يجوز أن يُسأل عنه الفاحصُ خانةً في المعاينة** (§4.hd ٥.٢): الفارغُ الآن من المجموعة والحالة وخاناتِ الوحدة والنواةِ الاختيارية —
 *  **لا ورقةَ السلامة ولا العلاماتِ الحمراء ولا الجنسَ والعمر** أبداً. */
export interface AskableField { key: string; en: string; ar: string; kind: V2Kind; options: { code: string; en: string }[] | null; min?: number; max?: number }
export function examAskableFields(a: unknown, texts?: readonly (string | null | undefined)[]): AskableField[] {
  if (!isExamV2(a) || examRuleset(a) === "v2") return [];
  const c = examV2Ctx(a);
  const out: AskableField[] = [];
  //  مراجعةُ الفرع — **ما أُجيب «غير معروف / لم يُقَس» لا يُسأل ثانيةً** (يذكره Bionic AI نقصاً في خطّته، ويغيّره الفاحصُ من «تعديل المعاينة»).
  const unknown = examUnknownSet(a);
  const push = (key: string, f: V2Field) => {
    if (out.some((x) => x.key === key) || unknown.has(key)) return;
    out.push({ key, en: f.en, ar: f.ar, kind: f.kind, options: f.options ? f.options.map((x) => ({ code: x.code, en: x.en })) : null,
      ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}) });
  };
  if (isEmptyValue(c.core.group)) push("core.group", V3_GROUP_FIELD);
  const groups = c.group ? [c.group] : V2_MODULES.map((m) => m.group);
  for (const g of groups) {
    const m = moduleOf(g);
    if (!m) continue;
    const cf = conditionField(m);
    if (cf && isEmptyValue(c.module.condition)) push("module.condition", c.group ? cf : { ...cf, options: V2_MODULES.flatMap((x) => x.conditions ?? []).map((x) => o(x.code, x.en, x.ar)) });
    //  المجموعةُ مختارة: ما ينطبق الآن (وما يتبع حالةً لم تُختر بعد). **وبلا مجموعة: لا خانةَ وحدة** (تقريرُ وكيل المتصفّح، الإعادة ٢):
    //  كانت تُعرض خاناتُ الوحدات كلّها فسُئلت مسوّدةُ ركبةٍ «الصلاة على الأرض» من وحدة الاستبدال، ورُدّ جوابُها. تُسأل في الجولة التالية بعد المجموعة.
    if (!c.group) continue;
    for (const f of m.fields) if (isEmptyValue(c.module[f.key]) && (applies(f, c) || c.condition === null)) push(`module.${f.key}`, f);
  }
  for (const f of V2_CORE_FIELDS) {
    if (f.key === "group" || V3_REQUIRED_CORE.has(f.key)) continue;
    if (isEmptyValue(c.core[f.key]) && applies(f, c)) push(`core.${f.key}`, f);
  }
  //  قرارُ المالك ٢٠٢٦-١٢-٠١ — **الاستثناءُ الوحيد من ورقة السلامة**: «بدايةُ الأعراض» غير معروف والنصُّ يذكر مدّة ⟵ يُسأل نوعُها
  //  (والجوابُ يكتب فوق «غير معروف» وحده — `writeAnswersToExamTx`). **وتاريخُها يفرضه الجوابُ «بتاريخ» وحده** (`answerFollowUps`) —
  //  مراجعةُ Codex على #818: سؤالُ الخانتين معاً كان يُلزم بتاريخٍ لجواب «منذ الولادة» أو «غير معروف» ثانيةً فلا يُرسَل الجوابُ أبداً.
  if (texts && onsetTextConflict(a, texts)) push("core.onsetKind", V2_CORE_FIELDS.find((f) => f.key === "onsetKind")!);
  return out;
}
/** مفاتيحُ لا يُسأل عنها أبداً بجواب — ورقةُ السلامة والجنسُ والعمرُ والعلاماتُ الحمراء. */
/**
 * **ما يجوز أن يُجاب عنه «غير معروف / لم يُقَس»** — خانةٌ مسمّاة في المعاينة يسأل عنها Bionic AI، **لا المجموعةُ ولا حالتُها** (بهما يُختار البروتوكول)
 * **ولا العلاماتُ الحمراء ولا ورقةُ السلامة** (تُكتب في المعاينة نفسِها).
 */
export const canBeUnknown = (key: string): boolean =>
  /^(core|module)\.[A-Za-z0-9_]{1,60}$/.test(key) && key !== "core.group" && key !== "module.condition" && !isNeverAskable(key);
/** مجموعةُ «غير معروف» في المعاينة — ما بقي فارغاً منها وحده. */
export function examUnknownSet(a: unknown): Set<string> {
  if (!isExamV2(a) || examRuleset(a) !== "v3" || !Array.isArray(a.unknownFields)) return new Set();
  return new Set(a.unknownFields.filter((k) => typeof k === "string" && canBeUnknown(k) && isEmptyValue(valueAt(a, k))));
}
export const isNeverAskable = (key: string): boolean => {
  if (key.startsWith("redFlags.") || key === "sensation" || key === "sensationRegions" || key === "diagnosis") return true;
  const [part, k] = key.split(".");
  return part === "core" && V3_REQUIRED_CORE.has(k);
};

// ══ التطبيع والفحص ═══════════════════════════════════════════════════════════════════════════════
/** «٤٧» و«۴۷» ⟵ «47» — لوحةُ المفاتيح العربية تكتب أرقامَها (`shared/digits.ts`). */
const westernDigits = (s: string) => toEnglishDigits(s);
const TEXT_MAX = 500;

type FieldResult = { ok: true; v: V2Value } | { ok: false; error: string };

function normalizeField(f: V2Field, raw: unknown, today?: string): FieldResult {
  const empty = raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0);
  if (empty) return { ok: true, v: f.kind === "multi" ? [] : null };
  const bad = (why = "قيمةٌ غير صالحة"): FieldResult => ({ ok: false, error: `${why} في «${f.ar}»` });
  switch (f.kind) {
    case "choice":
    case "yesno": {
      if (typeof raw !== "string") return bad();
      return (f.options ?? []).some((x) => x.code === raw) ? { ok: true, v: raw } : bad();
    }
    case "multi": {
      if (!Array.isArray(raw)) return bad();
      const allowed = new Set((f.options ?? []).map((x) => x.code));
      const picked: string[] = [];
      for (const x of raw) {
        if (typeof x !== "string" || !allowed.has(x)) return bad();
        if (!picked.includes(x)) picked.push(x);
      }
      //  «غير معروف» قبل «لا شيء» — الأسوأُ يغلب حين يُختاران معاً.
      const ex = exclusiveCodes(f).find((x) => picked.includes(x));
      if (ex) return { ok: true, v: [ex] };
      return { ok: true, v: (f.options ?? []).map((x) => x.code).filter((c) => picked.includes(c)) };
    }
    case "int":
    case "num": {
      const s = typeof raw === "number" ? String(raw) : typeof raw === "string" ? westernDigits(raw.trim()).replace("٫", ".").replace(",", ".") : "";
      if (!/^-?\d+(\.\d+)?$/.test(s)) return bad(f.kind === "int" ? "رقمٌ صحيح مطلوب" : "رقمٌ مطلوب");
      const n = Number(s);
      if (f.kind === "int" && !Number.isInteger(n)) return bad("رقمٌ صحيح مطلوب");
      if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return bad(`الرقمُ من ${f.min} إلى ${f.max}`);
      if (f.kind === "num" && f.step && f.step >= 0.5 && Math.abs(n / f.step - Math.round(n / f.step)) > 1e-9) return bad(`بخطوة ${f.step}`);
      return { ok: true, v: f.kind === "num" ? Math.round(n * 100) / 100 : n };
    }
    case "date": {
      if (typeof raw !== "string") return bad("تاريخٌ غير صالح");
      const s = westernDigits(raw.trim()).slice(0, 10);
      if (!isRealCalendarDate(s)) return bad("تاريخٌ غير صالح");
      if (f.noFuture && today && s > today) return bad("التاريخُ لا يكون في المستقبل");
      return { ok: true, v: s };
    }
    case "text": {
      if (typeof raw !== "string" && typeof raw !== "number") return bad();
      const s = String(raw).trim().slice(0, TEXT_MAX);
      return { ok: true, v: s || null };
    }
  }
}

/**
 * **يومٌ موجودٌ في التقويم** (مراجعةُ Codex على #770): `Date.parse("2025-02-31")` يقبله ويدحرجه إلى مارس، والتاريخُ يحسب
 * الحدّةَ ونوافذَ الجراحة والحقنة — فيُعاد بناؤه من أجزائه ويُقارَن بالمكتوب.
 */
export function isRealCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

//  `ruleset` إلزاميٌّ بلا قيمةٍ افتراضية — فيجد `tsc` كلَّ مُستدعٍ (§4.hd).
const ctxOf = (core: V2Values, module: V2Values, ruleset: ExamRuleset, sheetRev = 1, sensation: unknown = null): V2Ctx => {
  const group = typeof core.group === "string" ? core.group : null;
  return {
    core, module, group,
    condition: typeof module.condition === "string" ? module.condition : null,
    ageYears: typeof core.ageYears === "number" ? core.ageYears : null,
    sex: typeof core.sex === "string" ? core.sex : null,
    ruleset, sheetRev, sensation: typeof sensation === "string" ? sensation : null,
  };
};
const applies = (f: V2Field, c: V2Ctx) => !f.when || f.when(c);
/** الإلزامُ بإصداره: في الثالث ورقةُ السلامة وحدها من النواة (وأبناؤها المشروطون)، ولا خانةَ وحدةٍ ولا «حالة». */
const isRequired = (f: V2Field, c: V2Ctx) => {
  const base = typeof f.required === "function" ? f.required(c) : f.required === true;
  if (c.ruleset === "v2") return base;
  const since = SHEET_KEY_REV[f.key];
  if (since !== undefined && c.sheetRev < since) return false;
  return base && V3_REQUIRED_CORE.has(f.key) && V2_CORE_FIELDS.some((x) => x.key === f.key);
};
/** للشاشة: سياقُ الشروط، وهل الخانةُ ظاهرةٌ وإلزامية — بالقاعدة نفسِها التي يفحص بها الخادم. */
export const examV2Ctx = (a: Pick<PhysioExamV2, "core" | "module"> & { version?: unknown; sheetRev?: unknown; sensation?: unknown }): V2Ctx =>
  ctxOf(a.core ?? {}, a.module ?? {}, examRuleset(a), sheetRevOf(a), (a as any).sensation);
/** الثالثةُ بإصدار ورقة السلامة الحاليّ — للتوقيع والتنقيح من الاستمارة (الخادمُ يختمه، والشاشةُ تُظهر الإلزامَ نفسَه). */
export function withCurrentSheetRev<T>(a: T): T {
  return isExamV2(a) && examRuleset(a) === "v3" ? ({ ...(a as any), sheetRev: V3_SHEET_REV } as T) : a;
}
export const fieldApplies = applies;
export const fieldRequired = (f: V2Field, c: V2Ctx) => applies(f, c) && isRequired(f, c);
const isEmptyValue = (v: V2Value | undefined) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** **حقلُ «الحالة» في المجموعة** — يظهر حين للمجموعة أكثرُ من حالة، وإلزاميّ. */
export function conditionField(m: V2Module): V2Field | null {
  if (!m.conditions || m.conditions.length === 0) return null;
  return { key: "condition", ar: "الحالةُ داخل المجموعة", en: "Condition within the group", kind: "choice", options: m.conditions.map((c) => o(c.code, c.en, c.ar)), required: true };
}
/** خاناتُ وحدة المجموعة بترتيبها — «الحالة» أوّلاً. */
export function moduleFieldsOf(group: unknown): V2Field[] {
  const m = moduleOf(group);
  if (!m) return [];
  const cf = conditionField(m);
  return cf ? [cf, ...m.fields] : [...m.fields];
}

export function emptyExamV2(): PhysioExamV2 {
  return {
    ...emptyInitialAssessment(), form: PT_FORM_CODE_V2, version: PT_FORM_VERSION_V2,
    core: { implants: [], anticoagulant: [], skin: [], boneHealth: [] }, module: {}, redFlags: {},
  };
}
/** **معاينةٌ جديدة بالإصدار الثالث** (§4.hd) — التشخيصُ الحرّ وورقةُ السلامة والعلاماتُ الأربعون. */
export function emptyExamV3(): PhysioExamV2 {
  return { ...emptyExamV2(), version: PT_FORM_VERSION_V3, sheetRev: V3_SHEET_REV };
}

/**
 * **«استعن بـ Bionic AI»: الأولى تصير الثالثة** (§4.hf) — كلُّ ما كتبه الفاحصُ في الاستمارة الأولى يبقى (الأولى تغلب حيث تتداخل الأسماء)،
 * وفوقها ورقةُ السلامة فارغةً يملؤها في قسم Bionic AI. والثانيةُ/الثالثةُ تُعاد كما هي.
 */
export function upgradeV1ToV3(a: unknown): PhysioExamV2 {
  if (isExamV2(a)) return a;
  const v1 = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, any>) : {};
  //  مراجعةُ المرحلة — **ما كتبه الفاحصُ في الأولى يملأ ما يقابله في ورقة السلامة** (ولا يُكتب مرّتين فيتناقض): تاريخُ العملية ⟵ «عملية: نعم» وتاريخُها،
  //  وأسوأُ الألم ⟵ الأسوأُ في الأسبوع الماضي. ما يُملأ يؤكّده الفاحص (`V1_CARRIED_CORE_KEYS` تعلّمه الشاشةُ «من الاستمارة»)، والتناقضُ يردّه `parseExamV2`.
  const core: Record<string, any> = { ...emptyExamV3().core };
  const sd = typeof v1.surgeryDate === "string" ? v1.surgeryDate.slice(0, 10) : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(sd)) { core.surgery = "yes"; core.surgeryDate = sd; }
  if (Number.isInteger(v1.painWorst) && v1.painWorst >= 0 && v1.painWorst <= 10) core.painWorstWeek = v1.painWorst;
  return { ...emptyExamV3(), ...v1, form: PT_FORM_CODE_V2, version: PT_FORM_VERSION_V3,
    core, module: {}, redFlags: {}, carriesV1: true } as PhysioExamV2;
}
/** خاناتُ النواة التي تملؤها الأولى عند فتح قسم Bionic AI (`upgradeV1ToV3`). */
export const V1_CARRIED_CORE_KEYS = ["surgery", "surgeryDate", "painWorstWeek"] as const;
/** **تناقضُ الأولى وورقة السلامة** في الثالثة التي تحملها — تاريخُ العملية في الأولى و«لا عملية» أو تاريخٌ آخر في الورقة. */
export function v1CarriedConflict(v1SurgeryDate: string | null | undefined, core: Record<string, any>): { field: string; error: string } | null {
  const sd = typeof v1SurgeryDate === "string" ? v1SurgeryDate.slice(0, 10) : "";
  if (!sd) return null;
  if (core.surgery === "no") return { field: "core.surgery", error: "تاريخُ العملية مكتوبٌ في الاستمارة أعلاه — اختر «نعم» للعملية، أو امسح التاريخ هناك" };
  if (core.surgery === "yes" && typeof core.surgeryDate === "string" && core.surgeryDate && core.surgeryDate !== sd) {
    return { field: "core.surgeryDate", error: "تاريخُ العملية في ورقة السلامة يخالف ما في الاستمارة أعلاه — وحّدهما" };
  }
  return null;
}
/** أقسامُ التقييم الأوّليّ التي **لا** تُعرض لمعاينةٍ مخزَّنة (§4.hf): الأولى والثالثةُ التي تحمل الأولى كاملةً ⟵ لا شيء؛ والثانيةُ والثالثةُ القديمة ⟵ ما في النواة. */
export function initialHideFor(a: unknown): ("na" | "onset" | "surgery" | "painScale" | "sensation")[] {
  if (!isExamV2(a)) return [];
  return a.carriesV1 === true ? [] : ["na", "onset", "surgery", "painScale", "sensation"];
}
/** **ما يُرسَل حين يُغلق قسمُ Bionic AI قبل أيّ وظيفة** — الأولى بخاناتها وحدها (بلا ورقة السلامة). */
export function pickV1(a: unknown): PhysioInitialAssessment {
  const src = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, any>) : {};
  const base = emptyInitialAssessment() as unknown as Record<string, any>;
  const out: Record<string, any> = {};
  for (const k of Object.keys(base)) out[k] = k in src ? src[k] : base[k];
  return { ...out, form: PT_FORM_CODE, version: PT_FORM_VERSION } as unknown as PhysioInitialAssessment;
}

export type ExamV2Parse =
  | { ok: true; value: PhysioExamV2; missing: string[] }
  | { ok: false; error: string; missing: string[] };

/**
 * **تطبيعُ الاستمارة الثانية وفحصُها** — يقرؤها الخادمُ قبل أيّ كتابة، والشاشةُ قبل الإرسال.
 * قيمةٌ غيرُ صالحة ⟵ رفضٌ يسمّي الخانة. ثمّ `missing`: الإلزاميُّ الظاهرُ الفارغ والعلاماتُ بلا جواب — **وهو يمنع الحفظ**
 * (`assessment_incomplete` في الخادم). وما لا ينطبق يُمحى (الحملُ لرجل، ونوعُ العملية بلا عملية…) فلا يُخزَّن ما لم يُسأل.
 */
export function parseExamV2(raw: unknown, opts: { today?: string; diagnosis?: unknown } = {}): ExamV2Parse {
  const bad = (field: string, error: string): ExamV2Parse => ({ ok: false, error, missing: [field] });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("assessment", "استمارة المعاينة غير صالحة");
  const r = raw as Record<string, any>;
  if (r.form !== PT_FORM_CODE_V2) return bad("assessment", `استمارة المعاينة ليست ${PT_FORM_CODE_V2}`);
  const ruleset = examRuleset(r);
  const rev = ruleset === "v3" ? sheetRevOf(r) : 1;
  const coreFields = coreFieldsFor(ruleset);
  //  أقسامُ الأولى المُعادة بقاعدتها نفسِها — والمخفيُّ منها هنا لا يُخزَّن (الألمُ والعمليةُ في النواة، و«لا ينطبق» لا مكانَ له في الإلزام).
  //  §4.hf — **والثالثةُ تحمل الأولى كاملةً**: صارت المعاينةُ تُكتب بالأولى ثمّ يُفتح قسمُ Bionic AI فوقها، فلا يُمحى ما كتبه الفاحصُ فيها
  //  («لا ينطبق» والألمُ في أفضله وأسوئه وتاريخُ العملية). والثانيةُ كما كانت.
  const keepV1 = ruleset === "v3";
  const v1 = parseInitialAssessment(keepV1 ? { ...r, form: PT_FORM_CODE } : { ...r, form: PT_FORM_CODE, sectionANa: false, painBest: null, painWorst: null, surgeryDate: null },
    { today: opts.today });
  if (!v1.ok) return { ok: false, error: v1.error, missing: v1.missing };

  const rawCore = r.core && typeof r.core === "object" && !Array.isArray(r.core) ? r.core : {};
  const rawModule = r.module && typeof r.module === "object" && !Array.isArray(r.module) ? r.module : {};
  const core: V2Values = {};
  for (const f of coreFields) {
    const n = normalizeField(f, rawCore[f.key], opts.today);
    if (!n.ok) return bad(`core.${f.key}`, n.error);
    core[f.key] = n.v;
  }
  const module: V2Values = {};
  for (const f of moduleFieldsOf(core.group)) {
    const n = normalizeField(f, rawModule[f.key], opts.today);
    if (!n.ok) return bad(`module.${f.key}`, n.error);
    module[f.key] = n.v;
  }
  //  ما لا ينطبق يُمحى — مرّتان لتتّسق الشروطُ المتسلسلة (العمليةُ ⟵ نوعُها ⟵ «بالتحديد»، والحالةُ ⟵ المعدن).
  for (let pass = 0; pass < 3; pass++) {
    for (const f of coreFields) if (!applies(f, ctxOf(core, module, ruleset, rev, v1.value.sensation))) core[f.key] = f.kind === "multi" ? [] : null;
    for (const f of moduleFieldsOf(core.group)) if (!applies(f, ctxOf(core, module, ruleset, rev, v1.value.sensation))) module[f.key] = f.kind === "multi" ? [] : null;
  }
  if (typeof core.painNow === "number" && typeof core.painWorstWeek === "number" && core.painNow > core.painWorstWeek) {
    return bad("core.painNow", "الألمُ الآن لا يزيد على الأسوأ في الأسبوع الماضي");
  }
  //  §4.hf (المراجعة) — الثالثةُ فوق الأولى: لا يتناقض ما كُتب في الاثنتين (البوّاباتُ الحتمية تقرأ الورقةَ وحدها).
  if (keepV1 && r.carriesV1 === true) {
    const clash = v1CarriedConflict(v1.value.surgeryDate, core);
    if (clash) return bad(clash.field, clash.error);
  }
  //  §4.hd (المراجعة) — **«غير ذلك» لا تصحّ والتشخيصُ يذكر حالةً من المكتبة**: تأكيدُها يُسقط موانعَ تلك الحالة كلَّها (الورك والكفّة والعرقوب والجلطة…).
  if (ruleset === "v3" && core.group === V3_OTHER_GROUP && opts.diagnosis !== undefined) {
    const named = otherGroupTextConflicts([typeof opts.diagnosis === "string" ? opts.diagnosis : null]);
    if (named.length) return bad("core.group", `التشخيصُ يذكر «${named.join("»، «")}» — اختر مجموعتَها بدل «غير ذلك»`);
  }

  const c = ctxOf(core, module, ruleset, rev, v1.value.sensation);
  const rawFlags = r.redFlags && typeof r.redFlags === "object" && !Array.isArray(r.redFlags) ? r.redFlags : {};
  const redFlags: Record<string, RedFlagAnswer> = {};
  for (const q of ruleset === "v3" ? V2_RED_FLAGS : redFlagQuestionsFor(c.group, c.condition)) {
    const a = rawFlags[q.key];
    if (a === undefined || a === null || a === "") continue;
    //  §4.iv — «غير معروف — لم يُفحص» للثالثة وحدها؛ والثانيةُ «نعم» أو «لا» كما كانت.
    if (a !== "yes" && a !== "no" && !(a === RED_FLAG_UNKNOWN && ruleset === "v3")) {
      return bad(`redFlags.${q.key}`, ruleset === "v3" ? "جوابُ العلامة الحمراء «نعم» أو «لا» أو «غير معروف — لم يُفحص»" : "جوابُ العلامة الحمراء «نعم» أو «لا»");
    }
    redFlags[q.key] = a;
  }

  //  §4.hd (المراجعة) — ما أكّده الفاحصُ من تنبيهات النصّ (للثالثة وحدها، ومفاتيحُ معروفة وحدها).
  const ack = ruleset === "v3" && Array.isArray(r.textSafetyAck)
    ? Array.from(new Set((r.textSafetyAck as unknown[]).filter((k): k is string => typeof k === "string" && TEXT_SAFETY_KEYS.includes(k)))) : [];
  const value: PhysioExamV2 = {
    ...v1.value, form: PT_FORM_CODE_V2, version: ruleset === "v3" ? PT_FORM_VERSION_V3 : PT_FORM_VERSION_V2,
    ...(keepV1 ? {} : { sectionANa: false, painBest: null, painWorst: null, surgeryDate: null }),
    core, module, redFlags, ...(ack.length ? { textSafetyAck: ack } : {}), ...(keepV1 && r.carriesV1 === true ? { carriesV1: true } : {}),
    ...(rev >= 2 ? { sheetRev: rev } : {}),
  };
  //  «غير معروف» — للثالثة وحدها، ومفاتيحُ تجوز، وما بقي فارغاً (الخانةُ التي مُلئت تُسقطه).
  if (ruleset === "v3" && Array.isArray(r.unknownFields)) {
    const unk = Array.from(new Set((r.unknownFields as unknown[]).filter((k): k is string => typeof k === "string" && canBeUnknown(k)
      && isEmptyValue(valueAt(value, k)) && Boolean(fieldAt(k, core.group))))).slice(0, 60);
    if (unk.length) value.unknownFields = unk;
  }
  //  §4.iv — «غير معروف / لم يُقَس» للخانات النصّية والتواريخ في ورقة السلامة: ما ينطبق ويبقى فارغاً وحده.
  if (ruleset === "v3" && Array.isArray(r.sheetUnknown)) {
    const raw = Array.from(new Set((r.sheetUnknown as unknown[]).filter((k): k is string => typeof k === "string")));
    const keep = Array.from(sheetUnknownFreeSet({ ...value, sheetUnknown: raw }));
    if (keep.length) value.sheetUnknown = keep;
  }
  return { ok: true, value, missing: examV2MissingToSign(value, opts.diagnosis) };
}

/**
 * **ما ينقص الإلزاميَّ** بمفاتيحه: `diagnosis` · `core.<مفتاح>` · `sensation` · `sensationRegions` · `module.<مفتاح>` · `redFlags.<مفتاح>`.
 * الترتيبُ ترتيبُ الشاشة: التشخيص، فالنواة، فالإحساس، فوحدةُ المجموعة، فالعلاماتُ الحمراء.
 */
export function examV2Missing(a: PhysioExamV2, diagnosis?: unknown): string[] {
  const missing: string[] = [];
  if (diagnosis !== undefined && !(typeof diagnosis === "string" && diagnosis.trim())) missing.push("diagnosis");
  const c = examV2Ctx(a);
  //  §4.iv — ما قال فيه الفاحصُ «غير معروف / لم يُقَس» (نصٌّ أو تاريخ) مُجابٌ: يبقى فارغاً ويُعامَل بالأسوأ.
  const free = sheetUnknownFreeSet(a);
  for (const f of V2_CORE_FIELDS) {
    if (applies(f, c) && isRequired(f, c) && isEmptyValue(c.core[f.key]) && !free.has(f.key)) missing.push(`core.${f.key}`);
    //  الإحساسُ (من الأولى) بعد «يستطيع أن يقول حارّ» — مكانُه في الشاشة.
    if (f.key === "irritability") {
      if (!a.sensation) { if (!free.has("sensation")) missing.push("sensation"); }
      else if (sensationNeedsRegions(a.sensation) && !a.sensationRegions && !free.has("sensationRegions")) missing.push("sensationRegions");
    }
  }
  for (const f of moduleFieldsOf(c.group)) {
    if (applies(f, c) && isRequired(f, c) && isEmptyValue(c.module[f.key])) missing.push(`module.${f.key}`);
  }
  for (const q of redFlagQuestionsOfExam(a)) {
    if (!redFlagAnswered(a, q.key)) missing.push(`redFlags.${q.key}`);
  }
  return missing;
}

/**
 * **علامةٌ حمراء طارئة مجابة «نعم»** (طلبُ المالك ٢٠٢٦-١٢-٠٥ — §4.iv): الإحالةُ فوراً ولا خطّةَ علاجية لهذه المعاينة.
 * (حالةُ الاختبار الرابعة: ظهر تنبيهُ الإحالة ثمّ طلب زرُّ التوليد ٢٤ جواباً.)
 */
export function emergencyHits(a: unknown): RedFlagHit[] {
  return redFlagsOf(a).filter((h) => h.urgency === "emergency");
}
/** ما يلزم لتوقيع معاينةٍ فيها علامةٌ طارئة «نعم» وتوثيقِ إحالتها — التشخيصُ والجنسُ والعمر وحدها (الباقي خاناتُ علاجٍ لا خطّةَ له). */
export const EMERGENCY_SIGN_KEYS: readonly string[] = ["diagnosis", "core.sex", "core.ageYears"];
/**
 * **ما ينقص للتوقيع** — `examV2Missing` كما هو، **إلّا** معاينةً ثالثة فيها علامةٌ طارئة «نعم»: التشخيصُ والجنسُ والعمرُ وحدها، فيُوقَّع وتُرسَل الإحالةُ للاعتماد
 * بلا خاناتِ علاجٍ لا تلزم. **والبوّابةُ لا تقرؤه** — `agentGateFor` يردّ الطارئةَ قبل الإلزام (`red_flag_emergency`) فلا خطّةَ لها أبداً.
 */
export function examV2MissingToSign(a: PhysioExamV2, diagnosis?: unknown): string[] {
  const all = examV2Missing(a, diagnosis);
  if (examRuleset(a) !== "v3" || !emergencyHits(a).length) return all;
  return all.filter((k) => EMERGENCY_SIGN_KEYS.includes(k));
}

/** اسمُ الناقص بالعربية — للشاشة ولردّ الخادم (`missingLabels`). */
export function examV2MissingLabel(key: string, group?: unknown): string {
  if (key === "diagnosis") return "التشخيص";
  if (key === "sensation") return "الإحساس في منطقة العلاج";
  if (key === "sensationRegions") return "مناطقُ الإحساس المصابة";
  const [part, k] = key.split(".");
  if (part === "core") return V2_CORE_FIELDS.find((f) => f.key === k)?.ar ?? k;
  if (part === "module") return moduleFieldsOf(group).find((f) => f.key === k)?.ar ?? k;
  if (part === "redFlags") return `علامةٌ حمراء بلا جواب: ${V2_RED_FLAGS.find((f) => f.key === k)?.questionAr.slice(0, 60) ?? k}…`;
  return key;
}
export function examV2MissingText(keys: readonly string[], group?: unknown): string | null {
  if (!keys.length) return null;
  const flags = keys.filter((k) => k.startsWith("redFlags.")).length;
  const rest = keys.filter((k) => !k.startsWith("redFlags.")).map((k) => examV2MissingLabel(k, group));
  return `لم يُكتب بعد: ${[...rest, ...(flags ? [`${arDigits(flags)} من العلامات الحمراء بلا جواب`] : [])].join("، ")}`;
}

// ══ العلاماتُ الحمراء المجابة «نعم» ══════════════════════════════════════════════════════════════════════
export interface RedFlagHit { key: string; questionAr: string; actionAr: string; urgency: RedFlagUrgency }
const URGENCY_RANK: Record<RedFlagUrgency, number> = { emergency: 0, same_day: 1, urgent: 2, routine: 3 };
/** **ما أُجيب «نعم»** — بالأشدّ أوّلاً، ومع كلٍّ الإجراءُ الموصى به ودرجتُه. */
export function redFlagsOf(a: unknown): RedFlagHit[] {
  if (!isExamV2(a)) return [];
  //  §4.hd — في الثالثة «نعم» تُحسب أينما كانت (والعلامةُ خارج مجموعة المعاينة قد يعلّمها الفاحصُ اختياراً).
  return (examRuleset(a) === "v3" ? V2_RED_FLAGS : redFlagQuestionsOfExam(a))
    .filter((q) => a.redFlags?.[q.key] === "yes")
    .map((q) => ({ key: q.key, questionAr: q.questionAr, actionAr: q.actionAr, urgency: q.urgency }))
    .sort((x, y) => URGENCY_RANK[x.urgency] - URGENCY_RANK[y.urgency]);
}

// ══ المرحلةُ الزمنية المشتقّة ══════════════════════════════════════════════════════════════════════════
/** حادّ <٦ أسابيع · تحت الحادّ ٦–١٢ · مزمن >١٢ (exam_design.json · universal_mandatory ٤). */
export function examV2Acuity(core: V2Values, today: string): { code: "acute" | "subacute" | "chronic"; ar: string; en: string; weeks: number } | null {
  if (core.onsetKind !== "date" || typeof core.onsetDate !== "string") return null;
  const weeks = Math.floor((Date.parse(today) - Date.parse(core.onsetDate)) / (7 * 86400000));
  if (!Number.isFinite(weeks) || weeks < 0) return null;
  if (weeks < 6) return { code: "acute", ar: "حادّ (أقلّ من 6 أسابيع)", en: "Acute (<6 weeks)", weeks };
  if (weeks <= 12) return { code: "subacute", ar: "تحت الحادّ (6–12 أسبوعاً)", en: "Subacute (6–12 weeks)", weeks };
  return { code: "chronic", ar: "مزمن (أكثر من 12 أسبوعاً)", en: "Chronic (>12 weeks)", weeks };
}
const daysSince = (date: V2Value, today: string): number | null =>
  typeof date === "string" ? Math.floor((Date.parse(today) - Date.parse(date)) / 86400000) : null;

// ══ مصفوفةُ الموانع الحتمية (exam_design.json · contraindication_matrix، بتصحيحات الناقد) ═════════════════════════════
/** رموزُ الأجهزة كما في جدول `devices` (ترحيل ٠٠٩) وأسماؤها. */
export const V2_DEVICE_NAMES: Record<string, string> = {
  electro: "كهربائي", megnatik: "مغناطيس", laser: "ليزر", tecar: "تيكار", ultrasound: "أمواج فوق صوتية", traction: "شدّ",
  shockwaves: "موجات صادمة", hot_pack: "كمادات حارة", wax: "شمع", infrared: "أشعة تحت حمراء", robotik: "روبوتيك",
  compression: "ضغط", cpm: "تحريك مستمر", needle: "إبر",
};
const DEVICE_ORDER = Object.keys(V2_DEVICE_NAMES);
export interface ForbiddenDevice { deviceCode: string; reasonAr: string }

/**
 * **الأجهزةُ الممنوعة لهذا المريض بالمعاينة وحدها** — قاعدةٌ حتمية تُطبَّق بعد النموذج (قرارُ المالك: «بوّاباتٌ حتمية في الشيفرة بعد النموذج»).
 * لكلّ جهازٍ سطرٌ واحد بأسبابه كلِّها. **ولا قاعدةَ هنا بلا مصدر**: كلُّ صفٍّ بترحيله في تعليقه.
 */
export function forbiddenDevices(a: unknown, opts: { today: string }): ForbiddenDevice[] {
  if (!isExamV2(a)) return [];
  const real = rulesOf(a, opts);
  if (examRuleset(a) === "v2") return real;
  //  §4.hd — **المجهولُ أسوأُ قيمه**: ما قد تمنعه مجموعةٌ أو حالةٌ أو مدخلُ بوّابةٍ لم يُسجَّل بعد يُمنع بسببه حتى يُسجَّل.
  const extra = worstCaseExtra(a, opts, new Set(real.map((d) => d.deviceCode)));
  //  §4.hd (المراجعة) — **بدايةُ الأعراض «غير معروف» تُعامَل حادّةً وفي أيّامها الأولى** (المجهولُ أسوأُ قيمه): لا شدَّ ولا موجاتٍ ولا إبر حتى يُكتب تاريخٌ تقريبيّ.
  //  ليست «لم يُسجَّل بعد» — يصحّحها الفاحصُ في المعاينة، أو يسأل عنها Bionic AI حين يذكر النصُّ الحرّ مدّةً (`onsetTextConflict`).
  //  جوابُ سليم Q4 (§4.iq): من إصدار الورقة ٥ الموجاتُ الصادمة بمرحلة الالتهاب التي يحدّدها المعالج — لا بالبداية المجهولة.
  if (a.core?.onsetKind === "unknown") {
    const done = new Set([...real.map((d) => d.deviceCode), ...Array.from(extra.keys())]);
    const byOnset = inflammationStageGoverns(examV2Ctx(a)) ? ["traction", "needle"] : ["traction", "shockwaves", "needle"];
    for (const d of byOnset) if (!done.has(d)) extra.set(d, UNKNOWN_ONSET_REASON);
  }
  if (!extra.size) return real;
  const reasons = new Map(real.map((d) => [d.deviceCode, d.reasonAr]));
  extra.forEach((why, d) => reasons.set(d, why));
  return DEVICE_ORDER.filter((d) => reasons.has(d)).map((d) => ({ deviceCode: d, reasonAr: reasons.get(d)! }));
}
/** **هل تحكم مرحلةُ الالتهاب الموجاتِ الصادمة؟** — الثالثةُ بإصدار ورقتها ٥ فما فوق (جوابُ سليم Q4 — §4.iq). */
export const inflammationStageGoverns = (c: Pick<V2Ctx, "ruleset" | "sheetRev">): boolean => c.ruleset === "v3" && c.sheetRev >= 5;
/** سببُ منع ما تمنعه المرحلةُ الحادّة حين لا تُعرف بدايةُ الأعراض. */
export const UNKNOWN_ONSET_REASON = "بدايةُ الأعراض غير معروفة — تُعامَل حادّةً وفي أيّامها الأولى؛ اكتب تاريخاً تقريبياً في المعاينة لتقصر القائمة";
/** بادئةُ سببِ ما يُمنع لأنّه لم يُسجَّل بعد — تعرفه الشاشةُ فتقول «أكمل المجموعةَ وخاناتها لتقصر القائمة». */
export const NOT_RECORDED_PREFIX = "لم يُسجَّل بعد: ";
/** ما يُكتب بجانب خانةٍ أُجيب عنها «غير معروف» في سبب المنع. */
export const UNKNOWN_GATE_NOTE = "غير معروف / لم يُقَس — يُعامَل بأسوأ قيمه";
export const isNotRecordedReason = (reasonAr: string): boolean => reasonAr.startsWith(NOT_RECORDED_PREFIX);

/** إكمالاتُ المجهول: لكلّ مجموعةٍ وحالةٍ ممكنة نسخةٌ تُكتب فيها مدخلاتُ بوّابتها الفارغة بأسوأ قيمها. */
function worstCompletions(a: PhysioExamV2, today: string, only?: string): PhysioExamV2[] {
  const confirmed = examGroupConfirmed(a);
  const g0 = typeof a.core?.group === "string" && a.core.group ? a.core.group : null;
  const scopes: { group: string; condition: string | null }[] = [];
  if (confirmed) scopes.push({ group: g0!, condition: typeof a.module?.condition === "string" ? a.module.condition : null });
  else {
    const groups = g0 ? [g0] : [...V2_MODULES.map((m) => m.group), V3_OTHER_GROUP];
    for (const g of groups) {
      const m = moduleOf(g);
      if (m?.conditions?.length) for (const cd of m.conditions) scopes.push({ group: g, condition: cd.code });
      else scopes.push({ group: g, condition: null });
    }
  }
  return scopes.map((sc) => {
    const core: V2Values = { ...(a.core ?? {}), group: sc.group };
    const module: V2Values = confirmed ? { ...(a.module ?? {}) } : (sc.group === g0 ? { ...(a.module ?? {}) } : {});
    if (sc.condition) module.condition = sc.condition;
    for (const gi of GATE_INPUTS) {
      if (!scopeMatches(gi.scope, sc.group, sc.condition) || (only && gi.key !== only)) continue;
      const [part, k] = gi.key.split(".");
      const target = part === "core" ? core : module;
      if (isEmptyValue(target[k])) target[k] = gi.worst;
    }
    //  ما بعد استبدال الورك بلا تاريخ عمليةٍ مسجَّل ⟵ داخلَ الأسابيع الستّة (الأسوأ).
    if (sc.condition === "tha" && isEmptyValue(core.surgeryDate)) core.surgeryDate = today;
    return { ...a, core, module };
  });
}
function worstCaseExtra(a: PhysioExamV2, opts: { today: string }, realBanned: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  const confirmed = examGroupConfirmed(a);
  const union = new Set<string>();
  for (const x of worstCompletions(a, opts.today)) for (const d of rulesOf(x, opts)) if (!realBanned.has(d.deviceCode)) union.add(d.deviceCode);
  if (!union.size) return out;
  if (!confirmed) {
    //  المراجعة: اختار المجموعةَ ولم يختر حالتَها ⟵ يُقال «حالةُ «الكتف»» لا «المجموعةُ وحالتُها».
    const g0 = moduleOf(a.core?.group);
    union.forEach((d) => out.set(d, `${NOT_RECORDED_PREFIX}${g0 ? `حالةُ «${g0.ar}»` : "مجموعةُ التشخيص وحالتُها"}`));
    return out;
  }
  //  المجموعةُ مؤكَّدة: لكلّ جهازٍ أسماءُ المدخلات التي تمنعه بأسوأ قيمها.
  const c = examV2Ctx(a);
  //  **وما أُجيب «غير معروف» يُسمّى بسببه** (مراجعةُ الفرع): يبقى فارغاً فيُعامَل بأسوأ قيمه، وكان يسقط من التسمية فيأخذ سببَ الورك الخاطئ.
  const unknown = examUnknownSet(a);
  for (const key of gateInputsEmpty(a, true)) {
    const label0 = fieldAt(key, c.group)?.ar ?? key;
    const label = unknown.has(key) ? `${label0} (${UNKNOWN_GATE_NOTE})` : label0;
    for (const x of worstCompletions(a, opts.today, key)) for (const d of rulesOf(x, opts)) {
      if (!union.has(d.deviceCode)) continue;
      const prev = out.get(d.deviceCode);
      out.set(d.deviceCode, prev ? (prev.includes(label) ? prev : `${prev}، ${label}`) : `${NOT_RECORDED_PREFIX}${label}`);
    }
  }
  //  ما بقي سببُه تاريخُ العملية (ما بعد استبدال الورك بلا تاريخٍ مسجَّل) — لا يُسأل بجواب: يصحّحه الفاحصُ في المعاينة.
  const thaNoDate = c.condition === "tha" && isEmptyValue(a.core?.surgeryDate);
  union.forEach((d) => {
    if (out.has(d)) return;
    out.set(d, thaNoDate ? "ما بعد استبدال الورك بلا تاريخ عمليةٍ مسجَّل — صحّح العمليةَ وتاريخَها في المعاينة" : `${NOT_RECORDED_PREFIX}مدخلاتُ سلامةٍ في المعاينة`);
  });
  return out;
}

/**
 * **أسوأُ قيم «غير معروف — يُعامَل بالأسوأ»** لكلّ خانةٍ فيها (`SHEET_UNKNOWN`): القائمةُ كلُّها في المتعدّد، و«لا» للحرارة، و«نعم» للحمل،
 * والمعدنُ بأنواعه كلّها، والصرعُ غيرُ مضبوط. **ما تمنعه أيُّ قيمةٍ حقيقية يمنعه المجهول** (اختبارُ الخاصّية في `test:physio-exam-v2`).
 */
const concreteCodes = (opts: readonly Opt[]) => opts.map((x) => x.code).filter((c) => c !== "none" && c !== SHEET_UNKNOWN);
export const SHEET_UNKNOWN_WORST: Readonly<Record<string, V2Values>> = {
  anticoagulant: { anticoagulant: concreteCodes(V2_ANTICOAG) },
  implants: { implants: concreteCodes(V2_IMPLANTS) },
  boneHealth: { boneHealth: concreteCodes(V2_BONE) },
  canReportHeat: { canReportHeat: "no" },
  metalInField: { metalInField: "yes", metalTypes: concreteCodes(V2_METAL_TYPES) },
  pregnant: { pregnant: "yes" },
  epilepsy: { epilepsy: "uncontrolled" },
  inflammationStage: { inflammationStage: "acute" },
  //  §4.iv (طلبُ المالك ٢٠٢٦-١٢-٠٥) — بقيّةُ ورقة السلامة: التهيّجُ عالٍ، والعمليةُ «نعم» (وتاريخُها اليوم — `SHEET_UNKNOWN_TODAY`)، والورمُ حاليٌّ في المنطقة
  //  (كلُّ أجهزة الطاقة)، والجلدُ بأنواع ضرره كلّها داخلَ المنطقة، والحقنةُ «نعم» اليوم، والإحساسُ الناقص داخلَ المنطقة، والمعدنُ بأنواعه كلّها.
  irritability: { irritability: "high" },
  surgery: { surgery: "yes" },
  cancer: { cancer: "current", cancerInField: "yes" },
  cancerInField: { cancerInField: "yes" },
  skin: { skin: concreteCodes(V2_SKIN), skinLocation: "in_area" },
  skinLocation: { skinLocation: "in_area" },
  steroidInjection: { steroidInjection: "yes" },
  sensationInArea: { sensationInArea: "yes" },
  metalTypes: { metalTypes: concreteCodes(V2_METAL_TYPES) },
};
/** تاريخٌ يُكتب «اليوم» مع أسوأ القيم — العمليةُ والحقنةُ المجهولتان حديثتان (نوافذُ الورك والكفّة ومهلةُ الحقنة سارية). */
const SHEET_UNKNOWN_TODAY: Readonly<Record<string, string>> = { surgery: "surgeryDate", steroidInjection: "steroidInjectionDate" };
/**
 * **«غير معروف / لم يُقَس» لخانةٍ نصّية أو تاريخ** (§4.iv) — لا خيارَ فيها فتُكتب في `sheetUnknown`. وأسوأُ قيمها: التاريخان «اليوم»، والجهازُ المزروعُ
 * بالتحديد كلُّ الأجهزة، والإحساسُ معدومٌ داخلَ المنطقة. وموضعُ الجرح ومناطقُ الإحساس لا يغيّران جهازاً (الموضعُ «داخلَ المنطقة» يحكمه سؤالُه).
 */
export const SHEET_UNKNOWN_FREE_KEYS: readonly string[] = ["surgeryDate", "steroidInjectionDate", "skinSite", "implantsOther", "sensation", "sensationRegions"];
/** **خاناتُ «غير معروف» النصّيةُ والتواريخ النافذة** — ما ينطبق منها الآن ويبقى فارغاً (الثالثةُ وحدها). */
export function sheetUnknownFreeSet(a: unknown): Set<string> {
  if (!isExamV2(a) || examRuleset(a) !== "v3" || !Array.isArray(a.sheetUnknown)) return new Set();
  const c = examV2Ctx(a);
  const x = a as PhysioExamV2;
  const ok = (k: string): boolean => {
    if (!SHEET_UNKNOWN_FREE_KEYS.includes(k)) return false;
    if (k === "sensation") return !x.sensation;
    if (k === "sensationRegions") return sensationNeedsRegions(x.sensation) && !x.sensationRegions;
    const f = V2_CORE_FIELDS.find((ff) => ff.key === k);
    return Boolean(f) && applies(f!, c) && isEmptyValue(c.core[k]);
  };
  return new Set(a.sheetUnknown.filter((k) => typeof k === "string" && ok(k)));
}
/** خاناتُ ورقة السلامة المجابة «غير معروف — يُعامَل بالأسوأ» في هذه المعاينة (الخياراتُ — والنصّيةُ في `sheetUnknownFreeSet`). */
export function sheetUnknownKeys(core: V2Values | null | undefined): string[] {
  const c = core ?? {};
  return Object.keys(SHEET_UNKNOWN_WORST).filter((k) => (Array.isArray(c[k]) ? (c[k] as string[]).includes(SHEET_UNKNOWN) : c[k] === SHEET_UNKNOWN));
}
/** مجهولٌ واحد في المعاينة: اسمُه في سبب المنع، وأسوأُ قيمه. */
interface UnknownWorst { label: string; apply: (a: PhysioExamV2, today: string) => PhysioExamV2 }
const coreLabel = (k: string) => (k === "sensation" ? "الإحساس في منطقة العلاج" : V2_CORE_FIELDS.find((f) => f.key === k)?.ar ?? k);
function unknownWorstItems(a: PhysioExamV2): UnknownWorst[] {
  const out: UnknownWorst[] = [];
  for (const k of sheetUnknownKeys(a.core)) {
    out.push({ label: `«${coreLabel(k)}» غير معروف`, apply: (x, today) => {
      const core = { ...(x.core ?? {}), ...SHEET_UNKNOWN_WORST[k] };
      if (SHEET_UNKNOWN_TODAY[k]) core[SHEET_UNKNOWN_TODAY[k]] = today;
      return { ...x, core };
    } });
  }
  for (const k of Array.from(sheetUnknownFreeSet(a))) {
    const label = `«${coreLabel(k)}» غير معروف`;
    if (k === "surgeryDate" || k === "steroidInjectionDate") out.push({ label, apply: (x, today) => ({ ...x, core: { ...(x.core ?? {}), [k]: today } }) });
    else if (k === "implantsOther") out.push({ label, apply: (x) => ({ ...x, core: { ...(x.core ?? {}), ...SHEET_UNKNOWN_WORST.implants } }) });
    else if (k === "sensation") out.push({ label, apply: (x) => ({ ...x, sensation: "absent", core: { ...(x.core ?? {}), sensationInArea: "yes" } }) });
  }
  //  العلامةُ الحمراء «لم تُفحص» — أجهزتُها تُمنع كأنّها «نعم» (ولا طوارئ ولا اعتماد منها: `redFlagsOf` يقرأ «نعم» وحدها).
  for (const q of redFlagsUnknownOf(a)) {
    out.push({ label: `العلامةُ الحمراء «${redFlagShortAr(q)}» لم تُفحص`, apply: (x) => ({ ...x, redFlags: { ...(x.redFlags ?? {}), [q.key]: "yes" } }) });
  }
  return out;
}
const applyWorst = (a: PhysioExamV2, items: readonly UnknownWorst[], today: string): PhysioExamV2 => items.reduce((x, it) => it.apply(x, today), a);
/** **القواعدُ مع المجهول**: ما تمنعه أسوأُ القيم ولا تمنعه المعاينةُ كما هي ⟵ يُمنع بسببٍ يسمّي الخانةَ المجهولة. */
function rulesOf(a: PhysioExamV2, opts: { today: string }): ForbiddenDevice[] {
  const base = baseRules(a, opts);
  const unk = unknownWorstItems(a);
  if (!unk.length) return base;
  const reasons = new Map(base.map((d) => [d.deviceCode, d.reasonAr]));
  //  **مرّةً لكلّ خانةٍ مجهولة** (مراجعةُ الفرع): كان يُعاد لكلّ جهازٍ إضافيّ — ٩٫٥ مللي ثانية للسبع بلا مجموعة.
  const perKey = unk.map((it) => [it, new Set(baseRules(applyWorst(a, [it], opts.today), opts).map((x) => x.deviceCode))] as const);
  for (const d of baseRules(applyWorst(a, unk, opts.today), opts)) {
    if (reasons.has(d.deviceCode)) continue;
    const who = perKey.filter(([, devs]) => devs.has(d.deviceCode)).map(([it]) => it);
    reasons.set(d.deviceCode, `${(who.length ? who : unk).map((it) => it.label).join(" و")} — يُعامَل بالأسوأ`);
  }
  return DEVICE_ORDER.filter((d) => reasons.has(d)).map((d) => ({ deviceCode: d, reasonAr: reasons.get(d)! }));
}
/** عددُ مرّات `baseRules` — للاختبار وحده (غم.٨: لا يُعاد لكلّ جهاز). */
let baseRulesCalls = 0;
export const baseRulesCallsForTests = (): number => baseRulesCalls;
/** **جسمُ القواعد** كما كان — يُقرأ على المعاينة الحقيقية وعلى كلّ إكمالٍ لمجهولها. */
function baseRules(a: PhysioExamV2, opts: { today: string }): ForbiddenDevice[] {
  baseRulesCalls++;
  const core = a.core ?? {};
  const mod = a.module ?? {};
  const c = examV2Ctx(a);
  const reasons = new Map<string, string[]>();
  const block = (devices: string[], why: string) => {
    for (const d of devices) {
      const list = reasons.get(d) ?? [];
      if (!list.includes(why)) list.push(why);
      reasons.set(d, list);
    }
  };
  const has = (key: string, code: string) => Array.isArray(core[key]) && (core[key] as string[]).includes(code);
  const anyOf = (key: string, codes: string[]) => codes.some((x) => has(key, x));
  const flag = (k: string) => a.redFlags?.[k] === "yes";
  const ALL_ENERGY = ["electro", "megnatik", "laser", "tecar", "ultrasound", "traction", "shockwaves", "hot_pack", "wax", "infrared", "needle", "compression"];

  //  م.١ منظّمُ الضربات ومزيلُ الرجفان — CONTRA العامّ في ترحيل ١٣١، و١١٩ · ١٢٥ · ١٢٦ · ١٢٨ · ١٢٩ · ١٤٩ · ١٥١ · ١٧٤ · ١٨٤ · ١٣٧ · ١٧٩ · ١٨٢ · ١٨٣.
  if (anyOf("implants", ["pacemaker", "icd"])) block(["electro", "megnatik", "tecar", "shockwaves"], "منظّمُ ضرباتٍ أو مزيلُ رجفانٍ مزروع");
  //  م.٢ منبّهُ الدماغ العميق — ١٧٤ (Nutt 2001): كلُّ جهازٍ كهربائيّ أو حراريّ عميق.
  if (has("implants", "dbs")) block(["electro", "megnatik", "tecar", "ultrasound"], "منبّهُ دماغٍ عميق (DBS)");
  //  م.٣ صمّامُ التحويلة والمضخّة والقوقعة ومنبّهُ النخاع — ١٦٦ · ١٦٧ · ١٦٨ · ١١٩: المغناطيسُ إلّا بإذن الطبيب.
  if (anyOf("implants", ["shunt", "drug_pump", "cochlear", "spinal_stim"])) block(["megnatik"], "جهازٌ مزروع (صمّامُ تحويلة أو مضخّة أو قوقعة أو منبّهُ نخاع)");
  //  م.٣ب **وأيُّ جهازٍ مزروع يمنع الموجاتِ الصادمة** — CONTRA العامّ في ترحيل ١٣١ («a pacemaker or implanted device»)؛ والمنظّمُ والمزيلُ في م.١.
  if (Array.isArray(core.implants) && core.implants.some((x) => x !== "none" && x !== SHEET_UNKNOWN && x !== "pacemaker" && x !== "icd")) {
    block(["shockwaves"], "جهازٌ مزروع — مانعٌ عامّ في نشرة الموجات الصادمة");
  }
  //  م.٤ الحمل — ١١٩ · ١٢٤ · ١٢٨ · ١٤٩ · ١٤٥ · ١٥٥ · ١٥٦ · ١٦١؛ والتحفيزُ فوق البطن والحوض لمجموعة أسفل الظهر.
  if (core.pregnant === "yes") {
    block(["tecar", "megnatik", "shockwaves", "traction"], "حمل");
    if (c.group === "lumbar") block(["electro"], "حمل — لا تحفيزَ فوق البطن والحوض");
  }
  //  م.٥ مضادّاتُ التخثّر واضطرابُ النزف — كلُّ بروتوكولٍ فيه موجاتٌ صادمة أو إبر (CONTRA ١٣١). **والأسبرينُ وحده ليس منها**،
  //  **ولا قاعدةَ INR** (نقدُ التصميم §أ.٣: الكلمةُ ليست في أيّ ترحيل).
  if (anyOf("anticoagulant", ["warfarin", "doac", "antiplatelet", "bleeding_disorder"])) block(["shockwaves", "needle"], "مضادُّ تخثّرٍ أو اضطرابُ نزف");
  //  م.٦ الإحساس — أكثرُ موانع المكتبة تكراراً (أكثر من ٣٥ بروتوكولاً، و١٦٧ · ١٢٩ · ١٣٥): لا حرارةَ على جلدٍ لا يحسّ،
  //  والمعدومُ يمنع التحفيزَ على الجلد الذي لا يحسّ.
  //  الثالثةُ بـ«خارج منطقة العلاج» (الإصدار ٤) لا تمنع — سطرُ احتياطٍ بموضعه؛ وداخلُها أو بلا جواب (والقديمة) يمنع كما كان.
  const sensoryOutside = c.ruleset === "v3" && core.sensationInArea === "no";
  if ((a.sensation === "impaired" || a.sensation === "absent") && !sensoryOutside) {
    block(["hot_pack", "infrared", "wax", "tecar", "ultrasound", "shockwaves"], a.sensation === "absent" ? "الإحساسُ معدومٌ في المنطقة" : "الإحساسُ ضعيفٌ في المنطقة");
  }
  if (a.sensation === "absent" && !sensoryOutside) block(["electro"], "الإحساسُ معدومٌ في المنطقة");
  //  م.٧ لا يستطيع الإبلاغ عن الحرارة — ١٦٦ · ١٧٧ · ١٧٦ · ١٧٥ · ١٢٩ · ١٥٧ (والتحفيزُ يبدأ بأدنى شدّةٍ ولا يُمنع).
  if (core.canReportHeat === "no") block(["hot_pack", "wax", "infrared", "tecar"], "لا يستطيع أن يقول «حارّ» في وقته");
  //  م.٨ المعدن في الحقل — ١٣٨ · ١٤٠ · ١٥٩ · ١٦٢ · ١٢٦ · ١٥٦ · ١٣٧ · ١٦٧: لا تيكار؛ ولا أمواجَ فوق الإسمنت والبولي إيثيلين؛
  //  والتحفيزُ مسموحٌ إلّا فوق الأسلاك. (والمغناطيسُ والليزرُ مسموحان.)
  if (core.metalInField === "yes") {
    block(["tecar"], "معدنٌ في منطقة العلاج");
    if (has("metalTypes", "joint_replacement")) block(["ultrasound"], "مفصلٌ صناعيّ في منطقة العلاج");
    if (has("metalTypes", "wires_fixator")) block(["electro"], "أسلاكٌ أو مثبّتٌ خارجيّ في منطقة العلاج");
  }
  //  م.٩ الجلد — كلُّ بروتوكولٍ فيه جهاز، و١٣٦ · ١٣٨ · ١٥٩ · ١٤٠ · ١٥٨: الأقطابُ والحرارةُ والموجاتُ والإبرُ والضغطُ فوق الجرح؛
  //  والليزرُ فوق الجلد الملتهب.
  //  تقريرُ وكيل المتصفّح (قرارُ المالك ٢٠٢٦-١١-٣٠): **«خارجها فقط» لا يمنع الجهاز** — سطرُ احتياطٍ إلزاميّ في الخطّة بالموضع (`examPrecautions`)؛
  //  وداخلُها أو المجهولُ (والثانيةُ القديمة) يمنع كما كان.
  if (hasSkinDamage(core) && core.skinLocation !== "outside") {
    block(["electro", "hot_pack", "infrared", "wax", "shockwaves", "needle", "compression"], "جرحٌ أو جلدٌ متضرّر في منطقة العلاج");
    if (has("skin", "dermatitis")) block(["laser"], "التهابٌ جلديّ في منطقة العلاج");
  }
  //  م.١٠ ورمٌ في منطقة العلاج — كلُّ البروتوكولات: كلُّ الأجهزة.
  if ((core.cancer === "past" || core.cancer === "current") && core.cancerInField === "yes") block(ALL_ENERGY, "ورمٌ في منطقة العلاج");
  //  م.١١ اشتباهُ خثرة — ١٣٨ · ١٤٠ · ١٥٩ · ١٥٨ · ١٣٦ · ١٧١ · ١٥٧.
  if (flag("dvt_pe")) block(["electro", "compression", "hot_pack", "megnatik", "shockwaves"], "اشتباهُ خثرة (علامةٌ حمراء)");
  //  م.١٢ عدوى أو التهابٌ حادّ أو مفصلٌ حارّ — ١٢٦ · ١٦٩ · ١٧٧ · ١٨٢ · ١٤٩ · ١٧٩ (النوبة) · ١٣٠.
  if (flag("infection")) block(["hot_pack", "infrared", "wax", "tecar", "ultrasound", "shockwaves"], "اشتباهُ عدوى (علامةٌ حمراء)");
  if (c.condition === "calcific" && mod.acuteAttack === "yes") block(["hot_pack", "infrared", "wax", "tecar", "ultrasound", "shockwaves"], "نوبةٌ تكلّسيّة حادّة");
  //  م.١٣ حقنةُ الكورتيزون — المدّةُ المؤكَّدة في ثلاثة وحدها (نقدُ التصميم §د.٢٢): ١٥٢ ستّة أسابيع · ١٨٠ أربعة · ١٧٩ ثلاثة أشهر.
  if (core.steroidInjection === "yes") {
    const days = daysSince(core.steroidInjectionDate, opts.today);
    const windowDays = c.condition === "lateral_elbow" ? 42 : c.condition === "achilles" ? 28 : c.condition === "calcific" ? 90 : null;
    if (days !== null && windowDays !== null && days < windowDays) block(["shockwaves"], `حقنةُ كورتيزون قبل ${arDigits(days)} يوماً (المهلةُ ${arDigits(windowDays)} يوماً)`);
    //  **وبلا مهلةٍ مكتوبة لهذه الحالة ⟵ موضعُ الحقنة مانعٌ** كما في CONTRA العامّ لترحيل ١٣١ («a site of corticosteroid injection») — لا مهلةَ تُخترع.
    //  §4.hd — وفي الثالثة بلا مجموعةٍ مؤكَّدة: لا تُعرف الحالةُ فلا تُعرف المهلة ⟵ «لم يُسجَّل بعد» (تأكيدُها يحسمه).
    if (windowDays === null) block(["shockwaves"], c.ruleset === "v3" && !examGroupConfirmed(a)
      ? `${NOT_RECORDED_PREFIX}${moduleOf(c.group) ? `حالةُ «${moduleOf(c.group)!.ar}»` : "مجموعةُ التشخيص وحالتُها"} (مهلةُ حقنة الكورتيزون بحسب الحالة)`
      : "موضعُ حقنة كورتيزون — مانعٌ عامّ في نشرة الموجات الصادمة، ولا مهلةَ مكتوبةً لهذه الحالة");
  }
  //  م.١٤ صفائحُ النموّ المفتوحة — ١٧٧ · ١٧٦ · ١٦٦ · ١٨٠ وCONTRA العامّ. واستثناءُ المراهق في آخر نموّه «بقرار» فلا تملكه القاعدةُ الحتمية.
  if (c.ageYears !== null && c.ageYears < 18) block(["shockwaves", "ultrasound", "laser"], "صفائحُ نموٍّ مفتوحة (دون 18 سنة)");
  //  م.١٥ الهشاشة وكسرُ الفقرة والعمودُ الملتحم — ١١٩ · ١٢٤ · ١٢٥ · ١٦٨ · ١٧٣ · ١٦٩ · ١٥٣ · ١٦٧: لا شدّ.
  if (Array.isArray(core.boneHealth) && core.boneHealth.some((x) => x !== "none" && x !== SHEET_UNKNOWN)) block(["traction"], "هشاشةُ عظامٍ أو كورتيزونٌ فمويّ طويل الأمد");
  if (mod.boneStatus === "vertebral_fracture") block(["traction"], "كسرٌ سابق في فقرة");
  if (mod.fusedSpine === "yes") block(["traction"], "عمودٌ ملتحم");
  //  م.١٦ ذيلُ الفرس والضعفُ المتزايد واعتلالُ النخاع والأعراضُ في الجانبين — ١٤٥ · ١٥٣ · ١٥١ · ١٢٥: لا شدّ.
  if (flag("cauda_equina") || flag("progressive_weakness") || flag("myelopathy")) block(["traction"], "علامةٌ عصبية حمراء");
  if (core.side === "both" && (c.group === "lumbar" || c.group === "neck")) block(["traction"], "أعراضٌ في الجانبين");
  //  م.١٧ الروماتويديّ والمفاصلُ اليفعية (عدمُ ثبات C1-C2) — ١٦٩ · ١٧٧ · ١٢٥: لا شدَّ للرقبة.
  if (c.condition === "ra" || c.condition === "jia") block(["traction"], "خطرُ عدم ثبات الفقرتين العنقيتين الأوليين");
  //  م.١٨ شريانُ الساق الضعيف — ١٧١: لا ضمادَ ولا ضغطَ للساق تحت ٠٫٦ (وتحت ٠٫٥ مطلقاً).
  if (mod.limb === "leg" && typeof mod.abi === "number" && mod.abi < 0.6) block(["compression"], `مؤشّرُ الكاحل-العضد ${mod.abi}`);
  //  م.١٩ قصورُ القلب الرابع — ١٧١ (والثالثُ بإذن الطبيب فلا يُمنع هنا).
  if (mod.heartFailure === "IV") block(["compression"], "قصورُ قلبٍ من الدرجة الرابعة");
  //  م.٢٠ التصلّبُ اللويحيّ مع حساسية الحرارة — ١٨٤.
  if (c.condition === "ms" && mod.heatSensitive === "yes") block(["hot_pack", "wax", "infrared", "tecar", "ultrasound"], "حساسيةٌ للحرارة مع التصلّب اللويحيّ");
  //  م.٢١ عينٌ لا تُغلق — ١٦٣: لا أشعّةَ تحت الحمراء ولا شمع، ولا حرارةَ قرب العين.
  if (c.condition === "bells" && mod.eyeCloses === "no") block(["infrared", "wax", "hot_pack"], "العينُ لا تُغلق");
  //  م.٢٢ المرحلةُ الحادّة أو التهيّجُ العالي — ١٢٤ · ١٢٥ · ١٣٠ · ١٧٩ · ١٤٩ · ١٤٥ · ١٥١: لا شدَّ ولا موجاتٍ صادمة ولا تيكارَ حراريّ؛
  //  والإبرُ لا في الأيام الأولى.
  if (core.irritability === "high") block(["traction", "shockwaves", "tecar"], "تهيّجٌ عالٍ");
  const acuity = examV2Acuity(core, opts.today);
  //  جوابُ سليم Q4 (§4.iq): من الإصدار ٥ يقرّر المعالجُ الموجاتِ الصادمة بمرحلة الالتهاب («حادّ» أو فارغٌ يمنع، و«غير معروف» بأسوأ قيمه)،
  //  وتبقى الأسابيعُ للشدّ وحده؛ والمعاينةُ قبله على قاعدة الأسابيع كما كانت.
  const stageGoverns = inflammationStageGoverns(c);
  if (stageGoverns) {
    if (core.inflammationStage === "acute") block(["shockwaves"], "التهابٌ حادّ بتقدير المعالج");
    else if (isEmptyValue(core.inflammationStage)) block(["shockwaves"], `${NOT_RECORDED_PREFIX}مرحلةُ الالتهاب`);
  }
  if (acuity?.code === "acute") block(stageGoverns ? ["traction"] : ["traction", "shockwaves"], "المرحلةُ الحادّة (أقلّ من 6 أسابيع)");
  const onsetDays = daysSince(core.onsetDate, opts.today);
  if (core.onsetKind === "date" && onsetDays !== null && onsetDays >= 0 && onsetDays <= 7) block(["needle"], "الأيامُ الأولى بعد الإصابة");
  //  م.٢٣ الروبوتُ لمن يمشي — **للجلطة وحدها** (١٢٩ و١٥٧: «للعاجز عن المشي»)؛ وفي الحبل الشوكيّ والتصلّب بقاعدة البروتوكول نفسِه (نقدُ التصميم §أ.٥).
  if (c.condition === "stroke" && typeof core.fac === "string" && Number(core.fac) >= 3) block(["robotik"], `يمشي (FAC ${core.fac}) — الروبوتُ للعاجز عن المشي في الجلطة`);
  //  م.٢٤ الوترُ الارتكازيّ في العرقوب — ١٨٠: الموجاتُ لمنتصف الوتر وحده، والتمزّقُ السابق يمنعها (نقدُ التصميم §ب.١٠).
  if (c.condition === "achilles" && mod.tendonType === "insertional") block(["shockwaves"], "اعتلالٌ ارتكازيّ في وتر العرقوب");
  if (c.condition === "achilles" && mod.priorRupture === "yes") block(["shockwaves"], "تمزّقٌ أو جراحةٌ سابقة في وتر العرقوب");
  //  م.٢٥ ما بعد استبدال الورك — ١٤٠: لا شدّ، ولا إبرَ حول الورك، ولا موجاتٍ قرب المفصل، ولا كمادةً على الورك في الأسابيع الستّة الأولى.
  if (c.condition === "tha") {
    block(["traction", "needle", "shockwaves"], "ما بعد استبدال الورك");
    const d = daysSince(core.surgeryDate, opts.today);
    if (d !== null && d < 42) block(["hot_pack"], "الأسابيعُ الستّة الأولى بعد استبدال الورك");
  }
  //  م.٢٦ ما قبل الأسبوع الثاني عشر بعد إصلاح الكفّة، أو تمزّقٌ هائل، أو إصلاحُ تحت الكتف — ١٧٨.
  if (c.condition === "cuff_repair") {
    const d = daysSince(core.surgeryDate, opts.today);
    if (d === null || d < 84) block(["shockwaves"], "قبل الأسبوع الثاني عشر بعد إصلاح الكفّة");
    if (mod.tearSize === "massive") block(["shockwaves"], "تمزّقٌ هائل في الكفّة");
    if (mod.subscapRepair === "yes") block(["shockwaves"], "إصلاحُ وتر تحت الكتف");
  }
  //  م.٢٧ الصرعُ غيرُ المضبوط — ١٤٩ و١٥٧ («uncontrolled epilepsy as a caution with stimulation») و١٧٦: التحفيزُ بإذن الطبيب.
  if (core.epilepsy === "uncontrolled") block(["electro"], "صرعٌ غيرُ مضبوط — التحفيزُ بإذن الطبيب");
  //  م.٢٨ الجلطةُ الوريدية السابقة — تقريرُ وكيل المتصفّح (٢٠٢٦-١١-٣٠)، **وجوابُ سليم (المالك ٢٠٢٦-١٢-٠١): لا مدّةَ بالأيّام، والضغطُ بإذن الطبيب المشرف**.
  //  فالخثارُ أو الانصمام ⟵ الضغطُ بالإذن المكتوب وحده (وسطرُ احتياطٍ به — `examPrecautions`)؛ و«لا» أو «لم يُطلب بعد» أو بلا جواب يمنع.
  //  والمجهولُ وجودُها يمنع. وفي الثالثة بلا جواب (معاينةٌ قبل السؤال) ⟵ «لم يُسجَّل بعد».
  if (c.ruleset === "v3") {
    if (isEmptyValue(core.vteHistory)) block(["compression"], `${NOT_RECORDED_PREFIX}جلطةٌ وريدية سابقة`);
    else if (core.vteHistory === "unknown") block(["compression"], "جلطةٌ وريدية سابقة غيرُ معروفة — تُعامَل كجلطةٍ بلا إذن");
    else if (hadVte(core)) {
      if (isEmptyValue(core.vteClearance)) block(["compression"], `${NOT_RECORDED_PREFIX}إذنُ الطبيب المشرف بالعلاج بالضغط بعد الجلطة`);
      else if (core.vteClearance === "no") block(["compression"], "جلطةٌ وريدية سابقة — الطبيبُ المشرف لم يأذن بالعلاج بالضغط");
      else if (core.vteClearance !== "yes") block(["compression"], "جلطةٌ وريدية سابقة — لم يُطلب إذنُ الطبيب المشرف بالعلاج بالضغط بعد");
    }
  }

  return DEVICE_ORDER.filter((d) => reasons.has(d)).map((d) => ({ deviceCode: d, reasonAr: reasons.get(d)!.join("؛ ") }));
}

// ══ احتياطاتٌ إلزامية من المعاينة (تقريرُ وكيل المتصفّح — قرارُ المالك ٢٠٢٦-١١-٣٠) ═══════════════════════════════════
/** سطرُ احتياطٍ تكتبه البوّاباتُ في الخطّة حتماً — `deviceCode: null` ⟵ لكلّ خطّة، وإلّا حين يبقى ذلك الجهازُ فيها. */
export interface ExamPrecaution { key: string; deviceCode: string | null; ar: string; en: string }
const ULCER_STAGE_AR: Record<string, string> = { "1": "المرحلة 1", "2": "المرحلة 2", "3": "المرحلة 3", "4": "المرحلة 4" };
/**
 * **ما لا يمنع جهازاً لكنّه يُكتب في الخطّة**: جرحٌ «خارج المنطقة المعالَجة» بموضعه (بدل منع الجهاز على الجسم كلّه)، وروبوتُ المشي مع قرحةٍ أو جرح
 * (سطرُ احتياطٍ لا منع — قرارُ المالك). للثالثة وحدها، ولا رقمَ سريريّاً يُخترع.
 */
export function examPrecautions(a: unknown): ExamPrecaution[] {
  if (!isExamV2(a) || examRuleset(a) !== "v3") return [];
  const core = a.core ?? {};
  const mod = a.module ?? {};
  const out: ExamPrecaution[] = [];
  const site = typeof core.skinSite === "string" && core.skinSite.trim() ? core.skinSite.trim() : null;
  const skin = Array.isArray(core.skin) ? (core.skin as string[]).filter((x) => x !== "none" && x !== SHEET_UNKNOWN) : [];
  if (skin.length && core.skinLocation === "outside") {
    out.push({ key: "skin_outside", deviceCode: null,
      ar: `جرحٌ أو جلدٌ متضرّر خارج المنطقة المعالَجة${site ? ` (${site})` : ""}: لا أقطابَ ولا حرارةَ ولا ضغطَ ولا موجاتٍ ولا إبرَ فوقه أو حوله — الأجهزةُ على المنطقة المعالَجة وحدها.`,
      en: `Wound / damaged skin outside the treated area${site ? ` (${site})` : ""}: no electrodes, heat, compression, shockwaves or needles over or around it — devices on the treated area only.` });
  }
  //  الإحساسُ الناقص خارج منطقة العلاج (الإصدار ٤) — لا حرارةَ ولا أقطابَ عليه.
  const sens = (a as any).sensation;
  if ((sens === "impaired" || sens === "absent") && core.sensationInArea === "no") {
    const where = typeof (a as any).sensationRegions === "string" && (a as any).sensationRegions.trim() ? String((a as any).sensationRegions).trim() : null;
    out.push({ key: "sensation_outside", deviceCode: null,
      ar: `الإحساسُ ${sens === "absent" ? "معدوم" : "ضعيف"} خارج منطقة العلاج${where ? ` (${where})` : ""}: لا حرارةَ ولا كمّاداتٍ ولا أقطابَ ولا موجاتٍ على هذه المنطقة — الأجهزةُ على منطقة العلاج وحدها.`,
      en: `${sens === "absent" ? "Absent" : "Impaired"} sensation outside the treatment area${where ? ` (${where})` : ""}: no heat, hot packs, electrodes or waves over it — devices on the treatment area only.` });
  }
  //  م.٢٨ — الضغطُ بعد الجلطة بإذن الطبيب المشرف: السطرُ يقول الإذنَ وتاريخَه ما دام الضغطُ في الخطّة.
  if (hadVte(core) && core.vteClearance === "yes") {
    const what = core.vteHistory === "pe" ? "انصمامٌ رئويّ" : "خثارٌ وريديّ عميق";
    const whatEn = core.vteHistory === "pe" ? "pulmonary embolism" : "deep vein thrombosis";
    const when = typeof core.vteClearanceDate === "string" && core.vteClearanceDate ? core.vteClearanceDate : null;
    out.push({ key: "vte_clearance", deviceCode: "compression",
      ar: `العلاجُ بالضغط بعد ${what} سابق بإذنٍ مكتوب من الطبيب المشرف${when ? ` (${when})` : ""}: احفظ الإذنَ في الملفّ، وأوقف الضغطَ وأحِل المريضَ إلى الطبيب في اليوم نفسِه إن ظهر تورّمٌ جديد أو ألمٌ في الساق أو احمرارٌ أو ضيقُ نفس.`,
      en: `Compression after previous ${whatEn} under the supervising doctor's written clearance${when ? ` (${when})` : ""}: keep the clearance on file; stop compression and refer the same day if new swelling, calf pain, redness or breathlessness appears.` });
  }
  //  §4.iv — **علامةٌ حمراء «لم تُفحص»** (عاجلةٌ أو تُبلَّغ — الطارئةُ وفي اليوم نفسه تمنع الخطّةَ كلَّها): سطرٌ في كلّ خطّة يقول الفحصَ المطلوب وما يُفعل إن وُجدت.
  for (const q of redFlagsUnknownOf(a)) {
    out.push({ key: `rf_unknown_${q.key}`, deviceCode: null,
      ar: `علامةٌ حمراء لم تُفحص بعد — «${redFlagShortAr(q)}»: افحصها قبل الجلسة الأولى؛ وإن وُجدت: ${q.actionAr}.`,
      en: `Red flag NOT EXAMINED yet (${q.key}): examine it before the first session; if present: refer as the red-flag rule says (urgency ${q.urgency}).` });
  }
  const stage = typeof mod.pressureUlcer === "string" && mod.pressureUlcer !== "none" ? mod.pressureUlcer : null;
  const woundForRobot = stage !== null || skin.includes("ulcer") || skin.includes("unhealed_wound");
  if (woundForRobot) {
    const what = stage ? `قرحةُ ضغط (${ULCER_STAGE_AR[stage] ?? stage})` : skin.includes("ulcer") ? "قرحة" : "جرحٌ لم يلتئم";
    out.push({ key: "robot_wound", deviceCode: "robotik",
      ar: `روبوتُ المشي مع ${what}${site ? ` في ${site}` : ""}: افحص الجلدَ قبل الجلسة وبعدها، ولا يمرّ حزامٌ أو مقعدٌ أو كُمٌّ فوقها أو حولها؛ وأوقف الجلسةَ وأبلغ إن ظهر احمرارٌ لا يزول بالضغط أو ألمٌ أو نزف.`,
      en: `Robotic gait with ${stage ? `a pressure injury (stage ${stage})` : skin.includes("ulcer") ? "an ulcer" : "an unhealed wound"}${site ? ` at ${site}` : ""}: check the skin before and after each session; no harness, seat or cuff over or around it; stop and report non-blanching redness, pain or bleeding.` });
  }
  return out;
}

// ══ القراءة: الملخّصُ والنصُّ الإنجليزيّ ═══════════════════════════════════════════════════════════════════
const valueText = (f: V2Field, v: V2Value, lang: "ar" | "en"): string => {
  if (isEmptyValue(v)) return "";
  if (f.kind === "choice" || f.kind === "yesno") {
    //  المجموعةُ والحالةُ مرضٌ أو مشكلةٌ طبّية ⟵ مصطلحُها الإنكليزيّ بجانبها (قرارُ المالك ٢٠٢٦-١١-٢٩ — `shared/medical_terms_en.ts`).
    if (lang === "ar" && isMedicalChoiceField(f) && v !== V3_OTHER_GROUP) {
      const opt = (f.options ?? []).find((x) => x.code === v);
      if (opt && opt.en) return `${opt.ar} — ${opt.en}`;
    }
    return optLabel(f.options ?? [], v as string, lang) || String(v);
  }
  if (f.kind === "multi") return (v as string[]).map((x) => optLabel(f.options ?? [], x, lang) || x).join(lang === "ar" ? "، " : ", ");
  const unit = lang === "ar" ? f.unit : f.unitEn;
  //  الأرقامُ لاتينيةٌ في النصّين (قرارُ المالك ٢٠٢٦-١١-٢٩ — `shared/digits.ts`).
  const n = String(v);
  //  «٥/١٠» كتلةٌ رقميةٌ واحدة (بلا فراغ) فلا ينقلب ترتيبُها في السطر العربيّ.
  return `${n}${unit ? (unit.startsWith("/") ? unit : ` ${unit}`) : ""}`;
};
export const examV2ValueText = valueText;
/** خانةٌ خياراتُها أمراضٌ أو حالاتٌ طبّية — مجموعةُ التشخيص والحالةُ داخلها. */
export const isMedicalChoiceField = (f: { key: string }): boolean => f.key === "group" || f.key === "condition";

/** **السطرُ المختصر** — «أسفل الظهر · ألمُ ظهرٍ غير نوعيّ · مزمن (أكثر من ١٢ أسبوعاً) · الألم ٥/٨ من ١٠ · علاماتٌ حمراء: ٢». */
export function examV2SummaryAr(a: PhysioExamV2, opts: { today?: string; diagnosis?: unknown } = {}): string {
  const m = moduleOf(a.core?.group);
  const cond = conditionOf(a.core?.group, a.module?.condition);
  const parts: string[] = [];
  //  §4.hd — بلا مجموعةٍ يبدأ السطرُ بالتشخيص الحرّ (ثمانون حرفاً).
  if (!m && examRuleset(a) === "v3" && typeof opts.diagnosis === "string" && opts.diagnosis.trim()) {
    const d = opts.diagnosis.trim();
    parts.push(d.length > 80 ? `${d.slice(0, 80)}…` : d);
  }
  if (m) parts.push(m.ar);
  if (cond) parts.push(cond.ar);
  //  الحدّةُ المشتقّة من تاريخ البدء (لا تُكتب في اسم الحالة).
  const acuity = opts.today ? examV2Acuity(a.core ?? {}, opts.today) : null;
  if (acuity) parts.push(acuity.ar);
  if (typeof a.core?.painNow === "number") {
    parts.push(`الألم ${arDigits(a.core.painNow)}/${typeof a.core.painWorstWeek === "number" ? arDigits(a.core.painWorstWeek) : "—"} من 10`);
  }
  if (a.sensation) parts.push(`الإحساس ${optLabel(PT_SENSATION, a.sensation, "ar")}`);
  const hits = redFlagsOf(a).length;
  //  §4.iv — «لم تُفحص» ليست «لا»: لا «بلا علاماتٍ حمراء» وفيها ما لم يُفحص.
  const unk = redFlagsUnknownOf(a).length;
  if (hits) parts.push(`علاماتٌ حمراء: ${arDigits(hits)}`);
  else if (!unk) parts.push("بلا علاماتٍ حمراء");
  if (unk) parts.push(`علاماتٌ لم تُفحص: ${arDigits(unk)}`);
  return parts.join(" · ");
}

/**
 * **الاستمارةُ الثانية نصّاً إنجليزياً** — كلُّ خانةٍ فيها (النواةُ ووحدةُ المجموعة والعلاماتُ الحمراء بجواب كلٍّ منها والموانعُ الحتمية)
 * ثمّ أقسامُ الأولى المُعادة بنصّها. **بلا اسمٍ ولا هاتفٍ ولا رمز**: لا شيءَ هنا يعرّف المريض.
 */
export function examV2EnglishText(a: PhysioExamV2, opts: { today: string }): string {
  const v3 = examRuleset(a) === "v3";
  const lines: string[] = [v3
    ? `Form ${PT_FORM_CODE_V2} v3 (free-text diagnosis + mandatory safety sheet; every other field is optional — "NOT RECORDED" means not assessed, never normal)`
    : `Form ${PT_FORM_CODE_V2} (mandatory structured physiotherapy exam)`];
  const c = examV2Ctx(a);
  const m = moduleOf(c.group);
  const askKeys = new Set(v3 ? [...examMustAskBeforePlan(a), ...examCautionInputsMissing(a, { deviceCodes: ["needle"], protocolCode: HIGH_INTENSITY_PROTOCOLS[0] })] : []);
  const src = (key: string) => {
    const s = a.fieldSources?.[key];
    return s ? ` (added by an answer to Bionic AI, exam version ${s["version"]})` : "";
  };
  const freeUnkAt = sheetUnknownFreeSet(a);
  if (v3 && !examGroupConfirmed(a)) lines.push("Diagnosis group: NOT CONFIRMED");
  for (const f of coreFieldsFor(examRuleset(a))) {
    if (!applies(f, c)) continue;
    const t = valueText(f, c.core[f.key] ?? null, "en");
    if (v3 && !t && ((!askKeys.has(`core.${f.key}`) && !isRequired(f, c)) || f.key === "group")) continue;
    lines.push(`${f.en}: ${t || (v3 ? (freeUnkAt.has(f.key) ? "UNKNOWN — not measured (treated as worst case)" : "NOT RECORDED") : "—")}${src(`core.${f.key}`)}`);
    if (f.key === "onsetDate") {
      const acuity = examV2Acuity(c.core, opts.today);
      if (acuity) lines.push(`Derived acuity: ${acuity.en}`);
    }
  }
  if (m) {
    lines.push(`Module — ${m.en}:`);
    for (const f of moduleFieldsOf(c.group)) {
      if (!applies(f, c)) continue;
      const t = valueText(f, c.module[f.key] ?? null, "en");
      if (v3 && !t && !askKeys.has(`module.${f.key}`)) continue;
      lines.push(`  ${f.en}: ${t || (v3 ? "NOT RECORDED" : "—")}${src(`module.${f.key}`)}`);
    }
    const cond = conditionOf(c.group, c.condition);
    if (cond) lines.push(`  Library protocols for this condition: ${cond.protocols.join(", ")}`);
    else lines.push(`  Library protocols for this group: ${m.protocols.join(", ")}`);
  }
  lines.push(v3 ? "Red flags (general ones and the diagnosis group's ones are mandatory; other groups' flags only if the examiner ticked them):" : "Red flags (every question answered):");
  for (const q of redFlagsAnsweredOfExam(a)) {
    const ans = a.redFlags?.[q.key];
    lines.push(`  [${ans === "yes" ? "YES" : ans === "no" ? "no" : ans === RED_FLAG_UNKNOWN ? "UNKNOWN — not examined (never a negative)" : "unanswered"}] ${q.key}${ans === "yes" || ans === RED_FLAG_UNKNOWN ? ` — urgency ${q.urgency}` : ""}`);
  }
  //  §4.iv — «غير معروف / لم يُقَس» في خانات ورقة السلامة النصّية والتواريخ: فارغةٌ بلا «NOT RECORDED» — مجهولةٌ تُعامَل بالأسوأ.
  const freeUnk = Array.from(sheetUnknownFreeSet(a));
  if (freeUnk.length) lines.push(`Safety-sheet facts the examiner marked UNKNOWN / not measured (treated as worst case): ${freeUnk.join(", ")}`);
  const fd = forbiddenDevices(a, opts);
  lines.push(fd.length
    ? `Deterministic contraindications (devices that must not be used): ${fd.map((x) => `${x.deviceCode} (${x.reasonAr})`).join("; ")}`
    : "Deterministic contraindications: none");
  if (fd.some((x) => isNotRecordedReason(x.reasonAr))) lines.push("Some contraindications above are worst-case bans for facts NOT RECORDED yet; they shorten once the examiner records them.");
  const v1 = assessmentAsEnglishText(a);
  if (v1) lines.push(v1);
  return lines.join("\n");
}

// ══ قارئٌ واحد للاستمارتين ══════════════════════════════════════════════════════════════════════════
/** **النصُّ الإنجليزيّ لأيّ استمارة** — الثانيةُ كلُّها، والأولى كما كانت. */
export function anyAssessmentEnglishText(a: PhysioInitialAssessment | null, opts: { today: string }): string | null {
  if (!a) return null;
  return isExamV2(a) ? examV2EnglishText(a, opts) : assessmentAsEnglishText(a);
}
/** **السطرُ العربيّ لأيّ استمارة** (وبـ`today` تُذكر حدّةُ الثانية المشتقّة). */
export function anyAssessmentSummaryAr(a: PhysioInitialAssessment | null, opts: { today?: string; diagnosis?: unknown } = {}): string | null {
  if (!a) return null;
  return isExamV2(a) ? examV2SummaryAr(a, opts) : assessmentSummaryAr(a);
}
/** **ما ينقص أيَّ استمارة** — الثانيةُ إلزامُها، والأولى تنبيهُها (لا إلزامَ فيها). */
export function anyAssessmentGapsText(a: PhysioInitialAssessment | null, diagnosis?: unknown): string | null {
  if (!a) return null;
  if (isExamV2(a)) return examV2MissingText(examV2MissingToSign(a, diagnosis), a.core?.group);
  return assessmentGapsText(assessmentGaps(a, diagnosis));
}
/** **أسوأُ الألم** — «الأسوأُ في الأسبوع» في الثانية، و«في أسوأ حالاته» في الأولى. */
export function assessmentPainWorst(a: PhysioInitialAssessment | null): number | null {
  if (!a) return null;
  if (isExamV2(a)) return typeof a.core?.painWorstWeek === "number" ? a.core.painWorstWeek : null;
  return a.painWorst;
}
/** رمزُ الاستمارة وإصدارُها للعرض («BC-PT-02 · v2»). */
export const assessmentFormLabel = (a: PhysioInitialAssessment | null): string =>
  isExamV2(a) ? `${PT_FORM_CODE_V2} · v${examRuleset(a) === "v3" ? PT_FORM_VERSION_V3 : PT_FORM_VERSION_V2}` : `${PT_FORM_CODE} · v1`;

// ══ بوّابةُ الوكيل (قرارُ المالك ٢٠٢٦-١١-٢٧، §4.gz) ════════════════════════════════════════════════════════════
export type RedFlagReviewStatus = "pending" | "approved" | "rejected";
export interface RedFlagReviewSummary {
  id: number;
  status: RedFlagReviewStatus;
  flags: { key: string; questionAr: string; actionAr: string; urgency: string }[];
  /** ملاحظةُ مَن أرسلها للاعتماد — و`null` في قرار معتمِدٍ مباشرٍ على معاينة غيره (لا يكتب «ملاحظة الفاحص» عن غيره). */
  examinerNote: string | null;
  decisionNote: string | null;
  /** مَن أرسلها (أو قرّرها مباشرةً) — به يُعرف أهو الفاحصُ نفسُه. */
  requestedById: number | null;
  requestedByName: string | null;
  requestedAt: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
}
export type AgentGateCode =
  | "exam_cancelled" | "not_v2" | "incomplete" | "clear" | "red_flag_unreviewed" | "red_flag_pending" | "red_flag_rejected" | "red_flag_changed"
  | "red_flag_other_exam" | "red_flag_approved" | "red_flag_emergency" | "red_flag_unknown";
/** **نصُّ منع الخطّة لعلامةٍ طارئة** — الإحالةُ بإجرائها، ولا خطّةَ علاجية (ولا يرفعه الاعتماد). */
export function emergencyGateReason(hits: readonly Pick<RedFlagHit, "actionAr">[]): string {
  return `علامةٌ حمراء طارئة — ${hits.map((h) => h.actionAr).join("؛ ")}. لا خطّةَ علاجية لهذه المعاينة: وقّعها ووثّق الإحالةَ في «أرسل للاعتماد»، `
    + "والعلاجُ بعد عودة المريض بمعاينةٍ جديدة تُجاب فيها العلامةُ";
}
/** **نصُّ منع الخطّة لعلامةٍ طارئة أو في اليوم نفسه «لم تُفحص»** — يسمّي الفحصَ المطلوب. */
export function unknownFlagGateReason(qs: readonly Pick<RedFlagDef, "questionAr">[]): string {
  return `علامةٌ حمراء لم تُفحص — لا خطّةَ قبل فحصها. يلزم: ${qs.map((q) => `«${q.questionAr}»`).join("؛ ")} — أجب عنها «نعم» أو «لا» في المعاينة`;
}
export interface AgentGate { allowed: boolean; code: AgentGateCode; reason: string }
/** آخرُ طلبٍ على **معاينةٍ أخرى** للمريض نفسِه — حين يكون هو الأحدثَ في ملفّه (`newestOtherExamReview`). */
export interface OtherExamReview { examId: number; status: RedFlagReviewStatus }

/**
 * **الرفضُ والانتظارُ على مستوى المريض** (مراجعةُ المرحلة الأولى): معاينةٌ جديدة كلُّ أجوبتها «لا» لا تتجاوز رفضاً أو طلباً معلَّقاً
 * على معاينةٍ سابقة. والحاكمُ الطلبُ **الأحدث** (بالرقم) بين معايناته الحيّة: إن كان على معاينةٍ أخرى وهو معلَّقٌ أو مرفوض وقفت البوّابة،
 * ولا يرفعه إلّا معتمِد (يعيد اعتمادَها، أو يعتمد علاماتِ المعاينة الجديدة بعده). `reviews`: آخرُ طلبٍ لكلّ معاينةٍ حيّة.
 */
export function newestOtherExamReview(reviews: ReadonlyMap<number, RedFlagReviewSummary>, examId: number): OtherExamReview | null {
  let bestExam = 0;
  let best: RedFlagReviewSummary | null = null as RedFlagReviewSummary | null;
  reviews.forEach((r, id) => { if (!best || r.id > best.id) { best = r; bestExam = id; } });
  if (!best || bestExam === examId || best.status === "approved") return null;
  return { examId: bestExam, status: best.status };
}

/**
 * **هل يعمل الوكيلُ على هذه المعاينة؟** — قاعدةٌ صرفة بلا قاعدة بيانات (تقرؤها `examAgentGate` في الخادم والمراحلُ اللاحقة):
 * نعم حين تكون الثانيةَ كاملةً **و** (بلا علامةٍ حمراء **أو** آخرُ طلبٍ معتمَدٌ يغطّي كلَّ علامةٍ «نعم» الآن). والمرفوضُ يوقفها حتى يطلب معتمِد.
 * **والمعلَّقُ والمرفوضُ يوقفانها قبل النظر في الأجوبة** (مراجعةُ المرحلة الأولى): تنقيحٌ يقلب «نعم» إلى «لا» أو يبدّل المجموعة لا يفتحها —
 * القرارُ للمعتمِد وحده. وكذلك طلبٌ معلَّقٌ أو مرفوضٌ على معاينةٍ أخرى للمريض هو الأحدثُ في ملفّه (`otherExamReview`).
 */
export function agentGateFor(input: {
  assessment: unknown; diagnosis: unknown; cancelled: boolean; review: RedFlagReviewSummary | null; otherExamReview?: OtherExamReview | null;
}): AgentGate {
  const g = (allowed: boolean, code: AgentGateCode, reason: string): AgentGate => ({ allowed, code, reason });
  if (input.cancelled) return g(false, "exam_cancelled", "المعاينةُ ملغاة");
  if (!isExamV2(input.assessment)) return g(false, "not_v2", `المعاينةُ ليست على الاستمارة الإلزامية ${PT_FORM_CODE_V2}`);
  //  §4.iv (طلبُ المالك ٢٠٢٦-١٢-٠٥) — **العلامةُ الطارئة قبل الإلزام**: إحالةٌ لا خطّة — لا «أكمل ٢٤ جواباً»، ولا يفتحها اعتماد.
  const emergency = emergencyHits(input.assessment);
  if (emergency.length) return g(false, "red_flag_emergency", emergencyGateReason(emergency));
  const missing = examV2Missing(input.assessment, input.diagnosis);
  if (missing.length) return g(false, "incomplete", examV2MissingText(missing, input.assessment.core?.group) ?? "المعاينةُ ناقصة");
  //  §4.iv — **علامةٌ طارئة أو في اليوم نفسه «لم تُفحص»** تمنع القرارَ الآمن: يُسمّى فحصُها. والعاجلةُ والتي تُبلَّغ سطرٌ في الخطّة (`examPrecautions`).
  const unknownBlocking = redFlagsUnknownOf(input.assessment).filter(redFlagUnknownBlocksPlan);
  if (unknownBlocking.length) return g(false, "red_flag_unknown", unknownFlagGateReason(unknownBlocking));
  const r = input.review;
  if (r?.status === "pending") return g(false, "red_flag_pending", "علامةٌ حمراء تنتظر اعتمادَ المسؤول أو المشرف العام");
  if (r?.status === "rejected") return g(false, "red_flag_rejected", "رُفضت العلامةُ الحمراء — تتوقّف المعاينةُ والإحالةُ قائمة، ولا تعود إلّا بمعتمِد");
  const o = input.otherExamReview ?? null;
  if (o && (o.status === "pending" || o.status === "rejected")) {
    return g(false, "red_flag_other_exam", o.status === "pending"
      ? "علامةٌ حمراء في معاينةٍ سابقة لهذا المريض تنتظر الاعتماد"
      : "رُفضت علامةٌ حمراء في معاينةٍ سابقة لهذا المريض — لا يعود إلّا بمعتمِد");
  }
  const hits = redFlagsOf(input.assessment);
  if (hits.length === 0) {
    //  §4.iv — المجهولةُ التي لا تمنع الخطّةَ ليست «لا»: السببُ يسمّيها ولا يقول «بلا علاماتٍ حمراء».
    const unk = redFlagsUnknownOf(input.assessment);
    return g(true, "clear", unk.length
      ? `لا علامةَ حمراء «نعم»، و${unk.length > 1 ? "علاماتٌ لم تُفحص" : "علامةٌ لم تُفحص"} (${unk.map(redFlagShortAr).join("، ")}) — سطرٌ في الخطّة يطلب فحصَها قبل الجلسة الأولى`
      : "بلا علاماتٍ حمراء");
  }
  if (!r) return g(false, "red_flag_unreviewed", "علامةٌ حمراء لم تُرسَل للاعتماد بعد");
  const covered = new Set(r.flags.map((f) => f.key));
  if (hits.some((h) => !covered.has(h.key))) return g(false, "red_flag_changed", "تغيّرت العلاماتُ الحمراء بعد الاعتماد — تحتاج اعتماداً جديداً");
  return g(true, "red_flag_approved", `اعتُمدت العلامةُ الحمراء بملاحظة: ${r.decisionNote ?? ""}`);
}
