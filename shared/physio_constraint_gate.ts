// **قيودٌ طبّيةٌ صريحة ضدّ بنود الخطّة** (واقعةُ المقترح ١٣ للسجلّ الاصطناعي ٣٢٩٠، ٢٠٢٦-١٢-٠٢): الجرّاحُ منع الانحناء والالتواء ورفعَ الأحمال،
// وفي المرحلة الأولى والبرنامج المنزليّ ثلاثُ بطاقاتٍ تطلب الوصولَ إلى القدم باليد. صنّفها المدقّقُ «كبيرة» فأمكن تجاوزُها بالإقرار.
// هنا قاعدةٌ صرفة واحدة (بلا قاعدة بيانات) يقرؤها الخادمُ في كلّ نسخة — كتابةُ Bionic AI وتصحيحُ المعتمِد والتعديلُ المباشر والاعتماد — وتقرؤها الشاشة:
//   • **القيود** (`examConstraints`): من خانة المعاينة «قيودُ الحركة والتحميل» (`core.movementRestrictions`) ومن «التحمّل» في وحدة المفاصل
//     (`module.weightBearing`) ومن نصّ المعاينة إذا قال صراحةً «لا انحناء» «ممنوع رفع» "no bending"… — والنصُّ يضيف قيداً ولا يرفعه.
//   • **متطلّباتُ البند** (`itemRequirementHits`): نصُّ البطاقة كلُّه (الوضعيةُ والخطواتُ والتلميحاتُ والأسهلُ والأصعبُ والأداة) وجرعتُه وملاحظتُه،
//     والبرنامجُ المنزليّ وتعليمُ المرحلة وملاحظاتُها، والأجهزةُ (روبوتُ المشي حِملٌ على الساق). والنفيُ القريب («بلا انحناء» «avoid bending») لا يُحسب.
//   • **الحكم** لكلّ بندٍ ضدّ كلّ قيد: `violation` (نصُّه يطلب ما يمنعه القيد) ⟵ **مانعٌ لا يرفعه إقرارٌ ولا مراجعة** — يُزال البند أو يُعدَّل نصُّه
//     (`adaptedAr`) أو يُستبدل؛ و`unverified` (لا دليلَ على التوافق) ⟵ مانعٌ حتى يراجعه المعتمِد بنداً بنداً (`constraintReviews`)، والمراجعةُ
//     مربوطةٌ ببصمة البند والقيود — فأيُّ تعديلٍ بعدها يُسقطها ويُعاد الفحص.
//   • **قيودُ الركبة والورك والصلاة** (جوابُ سليم Q8 — §4.iq): «لا ركوعَ على الركبة» و«لا قرفصاء» و«لا صلاةَ على الأرض» خياراتٌ في الخانة نفسِها،
//     و«أقصى ثنيٍ مسموح للركبة/للورك» خانتان رقميتان (`kneeFlexionLimitDeg` · `hipFlexionLimitDeg`) تصيران قيداً بحدّه (`limitDeg`). والبطاقةُ تُطابَق
//     بنصّها وبوسومها المنظّمة (`movement_tags` — ترحيل ٢٣٤) وبكلّ زاويةٍ مكتوبة فيها لذلك المفصل فوق الحدّ (`angleHits`).
import { normalizeArabicForSearch } from "./physio_exam_text_safety";
import { toEnglishDigits } from "./digits";
import { snapLineKey } from "./physio_device_variant";
import { baghdadTodayYmd } from "./visit_date";
import { addDaysYmd, protocolDefaultConstraintsForCode } from "./physio_postop_defaults";

// ══ القيود ══════════════════════════════════════════════════════════════════════════════════════════════
export const CONSTRAINT_KEYS = ["no_trunk_flexion", "no_trunk_twist", "no_lifting", "non_weight_bearing", "touch_weight_bearing", "partial_weight_bearing",
  "no_kneeling", "no_deep_squat", "no_floor_prayer", "knee_flexion_limit", "hip_flexion_limit",
  //  سليم Q7 (§4.iq) — القيودُ الافتراضية بعد العمليات (`shared/physio_postop_defaults.ts`): لا تُختار في خانة المعاينة، يكتبها التطبيق.
  "no_loaded_knee_flexion", "no_hip_internal_rotation", "no_hip_external_rotation", "shoulder_passive_only"] as const;
export type ConstraintKey = (typeof CONSTRAINT_KEYS)[number];
export const CONSTRAINT_LABELS: Record<ConstraintKey, string> = {
  no_trunk_flexion: "لا انحناء (لا ثنيَ للجذع ولا مدَّ لليد إلى القدم أو الأرض)",
  no_trunk_twist: "لا التواء (لا تدويرَ للجذع)",
  no_lifting: "لا رفعَ أحمال",
  non_weight_bearing: "بلا تحمّلٍ على الساق المصابة",
  touch_weight_bearing: "تحمّلٌ باللمس وحده",
  partial_weight_bearing: "تحمّلٌ جزئيّ",
  no_kneeling: "لا ركوعَ على الركبة (لا جثوَ ولا وضعيةَ الحبو)",
  no_deep_squat: "لا قرفصاء (ولا المرحاضَ العربيّ)",
  no_floor_prayer: "لا صلاةَ على الأرض (لا سجودَ ولا جلوسَ على الأرض ولا نزولَ إليها — الصلاةُ على الكرسيّ)",
  knee_flexion_limit: "حدٌّ لثني الركبة",
  hip_flexion_limit: "حدٌّ لثني الورك",
  no_loaded_knee_flexion: "لا ثنيَ للركبة مع التحميل (لا قرفصاءَ ولا طعنَ ولا درجَ ولا جلوسَ وقيامٍ ولا ركوع)",
  no_hip_internal_rotation: "لا تدويرَ داخليّاً للورك (ولا ساقاً على ساق)",
  no_hip_external_rotation: "لا تدويرَ خارجيّاً للورك",
  shoulder_passive_only: "الكتف: تمارينُ سلبية وبندولية وحدها — لا حركةَ فاعلة ولا مقاومة",
};
/** القيودُ الجديدة (Q8 — §4.iq): «لم يُتحقَّق» لها في البنود التي تخصّ الطرفَ السفليّ وحدها (`RELEVANT_REGIONS`) — والستّةُ القديمة لكلّ بند كما كانت. */
const LOWER_LIMB_KEYS: ReadonlySet<ConstraintKey> = new Set<ConstraintKey>(["no_kneeling", "no_deep_squat", "no_floor_prayer", "knee_flexion_limit", "hip_flexion_limit",
  "no_loaded_knee_flexion", "no_hip_internal_rotation", "no_hip_external_rotation"]);
/** سليم Q7 — قيدُ الكتف يخصّ بنودَ الكتف وحدها (`relevantToShoulder`)، والسلبيُّ والبندوليّ فيها متوافق. */
const SHOULDER_KEYS: ReadonlySet<ConstraintKey> = new Set<ConstraintKey>(["shoulder_passive_only"]);
/** سليم Q7 — دورانُ الورك: نصٌّ في بطاقةٍ لغير الطرف السفليّ («دوران خارجي» للكتف) ليس دورانَ الورك. */
const HIP_ROTATION_KEYS: ReadonlySet<ConstraintKey> = new Set<ConstraintKey>(["no_hip_internal_rotation", "no_hip_external_rotation"]);
export type FlexionJoint = "knee" | "hip";
export const FLEXION_LIMIT_KEY: Record<FlexionJoint, ConstraintKey> = { knee: "knee_flexion_limit", hip: "hip_flexion_limit" };
/** نصُّ القيد الرقميّ بحدّه — «لا ثنيَ للركبة فوق 90°». */
export const flexionLimitLabel = (joint: FlexionJoint, deg: number): string => `لا ثنيَ ${joint === "knee" ? "للركبة" : "للورك"} فوق ${deg}°`;
/** خياراتُ خانة المعاينة — `none` حصريّ. */
export const MOVEMENT_RESTRICTION_OPTIONS: readonly { value: string; en: string; ar: string }[] = [
  { value: "none", en: "No movement / loading restriction", ar: "لا قيود" },
  { value: "no_trunk_flexion", en: "No bending (trunk flexion)", ar: "لا انحناء" },
  { value: "no_trunk_twist", en: "No twisting", ar: "لا التواء" },
  { value: "no_lifting", en: "No lifting", ar: "لا رفعَ أحمال" },
  { value: "non_weight_bearing", en: "Non-weight-bearing", ar: "بلا تحمّل" },
  { value: "touch_weight_bearing", en: "Touch weight-bearing", ar: "تحمّلٌ باللمس" },
  { value: "partial_weight_bearing", en: "Partial weight-bearing", ar: "تحمّلٌ جزئيّ" },
  { value: "no_kneeling", en: "No kneeling", ar: "لا ركوعَ على الركبة" },
  { value: "no_deep_squat", en: "No deep squat (no squat toilet)", ar: "لا قرفصاء" },
  { value: "no_floor_prayer", en: "No floor prayer / floor sitting (chair prayer)", ar: "لا صلاةَ على الأرض" },
];

export interface ExamConstraint {
  key: ConstraintKey; labelAr: string; source: "exam_field" | "exam_text" | "protocol_default"; evidenceAr: string;
  /** للقيد الرقميّ (`knee_flexion_limit` · `hip_flexion_limit`): الحدُّ بالدرجات والمفصل. */
  limitDeg?: number; joint?: FlexionJoint;
  /** سليم Q7 (§4.iq) — **القيدُ الافتراضيّ بعد العملية** (`source: "protocol_default"`): قاعدتُه، وأوّلُ يومٍ يُرفع فيه (`null` ⟵ بلا نهاية)،
   *  ووصفُ مدّته بالإنكليزية للكاتب. وقيدُ المعاينة بلا `untilDate` يحكم كلَّ بندٍ كما كان. */
  rule?: string; untilDate?: string | null; windowEn?: string;
}
/** هويّةُ القيد — للاتّحاد بين معاينتين: المفتاحُ والحدُّ والنهاية (قيدٌ افتراضيّ لأسبوعٍ لا يُسقط قيدَ المعاينة نفسَه بلا نهاية). */
//  قيودُ المعاينة بمفتاحها كما كانت (الاتّحادُ بين معاينتين يُبقي الأولى)، والافتراضيُّ بقاعدته وحدّه ونهايته.
export const constraintIdentity = (c: ExamConstraint) =>
  c.source === "protocol_default" ? `pd:${c.key}:${c.rule ?? ""}:${c.limitDeg ?? ""}:${c.untilDate ?? "open"}` : c.key;

const norm = (t: string) => normalizeArabicForSearch(t).replace(/\s+/g, " ");
/** نصُّ القيد في المعاينة — منعٌ صريح قبل الحركة («لا انحناء» · «يُمنع من الانحناء» · «ممنوع عليه رفع» · "no bending" · "must not bend" · "no heavy lifting"):
 *  أداةُ المنع ثمّ كلمتان على الأكثر ثمّ الحركة. و"without" ليست منعاً (تصف آليةَ الإصابة: "fell without twisting"). */
const RESTRICT = String.raw`(?:^|[\s،,.;:(\-])(?:و?لا|و?ممنوع|و?يمنع|منع|عدم|تجنب|يتجنب|ابتعد عن|لا يجوز|no|avoid|nor|restrict(?:ed|ion)?(?: from)?|not? allowed to|do not|don't|dont|should not|shouldn't|must not|mustn't|cannot|can't|may not)\s+(?:\S+\s+){0,2}?`;
const RESTRICTION_TERMS: readonly { key: ConstraintKey; re: RegExp }[] = [
  { key: "no_trunk_flexion", re: new RegExp(`${RESTRICT}(?:ال|بال)?(?:انحناء|انحناءه|انحناءات|ينحني|تنحني|ينحن|انحن|حني|يحني|ثني (?:ال)?(?:جذع|ظهر|عمود)|bend(?:ing)?(?: forward| over| down)?|forward bend(?:ing)?|stoop(?:ing)?|trunk flexion|spinal flexion|lumbar flexion)`, "i") },
  { key: "no_trunk_twist", re: new RegExp(`${RESTRICT}(?:ال|بال)?(?:التواء|التواءات|يلتوي|لف (?:ال)?(?:جذع|ظهر)|تدوير (?:ال)?(?:جذع|ظهر)|دوران (?:ال)?(?:جذع|ظهر)|twist(?:ing)?|trunk rotation|spinal rotation)`, "i") },
  { key: "no_lifting", re: new RegExp(`${RESTRICT}(?:ال|بال)?(?:رفع|حمل|يرفع|ترفع|يحمل|يشيل|تشيل|شيل|lift(?:ing)?|carry(?:ing)?)(?:\\s+(?:\\S+\\s+){0,2}?(?:ال)?(?:احمال|حمل|اثقال|ثقل|ثقيل|ثقيله|اوزان|وزن|اغراض|شي|اي شي|اكثر من|weights?|loads?|heavy|objects?|anything|more than|over|>))?`, "i") },
  { key: "no_lifting", re: new RegExp(`${RESTRICT}(?:ال)?(?:احمال|اثقال|heavy lifting)`, "i") },
  { key: "no_lifting", re: /(?:lifting restriction|max(?:imum)? lift|lift(?:ing)? limit|حد الرفع|لا يرفع اكثر من|لا ترفع اكثر من)/i },
  //  Q8 (§4.iq) — النصُّ يضيف القيودَ الثلاثة أيضاً («لا ركوع على الركبة» · «تجنب القرفصاء» · «لا سجود» · "no kneeling" · "avoid deep squats").
  { key: "no_kneeling", re: new RegExp(`${RESTRICT}(?:ال|بال)?(?:جثو|يجثو|ركوع علي (?:ال)?ركب\\S*|يركع علي (?:ال)?ركب\\S*|kneel(?:ing)?|half[- ]kneel(?:ing)?)`, "i") },
  { key: "no_deep_squat", re: new RegExp(`${RESTRICT}(?:ال|بال)?(?:قرفصاء|قرفصه|يقرفص|تقرفص|deep squat(?:s|ting)?|full squat(?:s|ting)?|squat(?:s|ting)?|(?:ال)?مرحاض (?:ال)?عربي|(?:ال)?حمام (?:ال)?عربي)`, "i") },
  { key: "no_floor_prayer", re: new RegExp(`${RESTRICT}(?:ال|بال)?(?:سجود|يسجد|صلاه علي (?:ال)?ارض|جلوس علي (?:ال)?ارض|يجلس علي (?:ال)?ارض|prostration|prostrate|floor sitting|sitting on the floor|praying on the floor|floor prayer)`, "i") },
];
const OLD_TEXT_KEYS: ReadonlySet<ConstraintKey> = new Set<ConstraintKey>(["no_trunk_flexion", "no_trunk_twist", "no_lifting"]);
//  ما بعد الحركة يجعلها «نتيجةَ فحص» أو «عضواً آخر» لا قيداً على الجذع: "no flexion contracture" · "no twisting injury" · "no bending of the knee" · "avoid lifting the arm".
//  **الكلمةُ العربية كاملةً** (`(?![ء-ي])`): «الم» كانت تطابق أوّلَ «المراجعة» فـ«لا انحناء حتى المراجعة» لم يكن قيداً أصلاً (واقعةُ المقترح ١٣ على النسخة المنشورة).
const NOT_A_RESTRICTION_AFTER = /^\s*(?:\S+\s+){0,2}?(?:(?:contracture|deformity|deficit|injury|weakness|limitation|sign|pain|tenderness|test)\b|(?:تشوه|ثابت|اصابه|نقص|محدود|الم|وجع|الركبه|المرفق|الرسغ|الاصابع|الذراع|اليد|الساق|الكتف|الرقبه)(?![\u0621-\u064A])|of the (?:knee|elbow|wrist|fingers?|neck|arm|leg|hip)\b|(?:the |your )?(?:knee|elbow|wrist|fingers?|arm|arms|leg|legs|shoulder)\b)/i;
//  التحمّلُ في النصّ («بدون تحميل» · NWB · TTWB · PWB) — والسابقُ «لا» عليها نفيٌ للمنع لا منع («لا حاجة لعدم التحميل» نادر؛ يُقرأ قيداً، والخطأُ آمن).
const WB_TEXT: readonly { key: ConstraintKey; re: RegExp }[] = [
  { key: "non_weight_bearing", re: /\bnwb\b|non[- ]?weight[- ]?bearing|(?:بدون|بلا|دون|عدم) (?:ال)?تحميل|لا (?:يتحمل|يحمل|يضع) (?:ال)?وزن/i },
  { key: "touch_weight_bearing", re: /\b(?:ttwb|tdwb|twb)\b|toe[- ]?touch(?:ing)?(?: weight[- ]?bearing)?|touch[- ]?down weight|تحميل (?:بال)?لمس|باللمس فقط/i },
  { key: "partial_weight_bearing", re: /\bpwb\b|partial weight[- ]?bearing|(?:تحميل|حمل) جزئي|تحميل (?:بنسبه|\d+ ?%)/i },
];
const SYMPTOM_BETWEEN = /(?:^|\s)(?:الم|وجع|صعوبه|عند|اثناء|مع|pain|ache|discomfort|difficulty|tenderness|on|during|with|when)(?:\s|$)/i;
const BLT = /(^|[^a-z])(blt|b\.l\.t)([^a-z]|$)|bend(ing)?\s*[,/،]?\s*lift(ing)?\s*[,/،]?\s*(and|or|&|,)?\s*twist(ing)?|spinal precautions|back precautions|احتياطات (?:ال)?(?:عمود|ظهر)/i;

//  **العطفُ بعد المنع** (واقعةُ المقترح ١٣ على النسخة المنشورة): «مع تجنب رفع الأحمال والانحناء والالتواء حتى المراجعة» — أداةُ المنع مرّةً ثمّ قائمةٌ
//  معطوفةٌ بالواو أو «أو» أو الفاصلة. بعد كلّ منعٍ مقروء تُقرأ القائمةُ بنداً بنداً حتى أوّل ما ليس حركةً ممنوعة (فـ«لا رفع الأحمال والمشي يومياً» رفعٌ وحده)
//  أو نهاية الجملة أو «حتى/لكن/إلّا/ثمّ» — ولكلّ بندٍ قيدُه وحده.
const LIST_ITEM_TERMS: readonly { key: ConstraintKey; re: RegExp }[] = [
  { key: "no_trunk_flexion", re: /^(?:ال|بال)?(?:انحناء\S*|ينحني|تنحني|انحن\S*|حني|يحني|ثني (?:ال)?(?:جذع|ظهر|عمود))(?:\s|$)|^(?:bend(?:ing)?|stoop(?:ing)?|forward bend(?:ing)?|trunk flexion|spinal flexion|lumbar flexion)\b/i },
  { key: "no_trunk_twist", re: /^(?:ال|بال)?(?:التواء\S*|يلتوي|لف (?:ال)?(?:جذع|ظهر)|تدوير (?:ال)?(?:جذع|ظهر)|دوران (?:ال)?(?:جذع|ظهر))(?:\s|$)|^(?:twist(?:ing)?|trunk rotation|spinal rotation)\b/i },
  { key: "no_lifting", re: /^(?:ال|بال)?(?:رفع|حمل|يرفع|ترفع|يحمل|يشيل|تشيل|شيل|احمال|اثقال)(?:\s|$)|^(?:lift(?:ing)?|carry(?:ing)?|heavy lifting)\b/i },
];
//  بالشكل المطبَّع أيضاً («حتى» ⟵ «حتي»، «إلى» ⟵ «الي»).
const LIST_END = /^(?:حتى|حتي|لحين|الى|الي|الا|لكن|ثم|بعد|لمده|خلال|until|for|unless|but|except|then|after|during)$/i;
//  ومعه **الحدُّ الرقميّ** («أكثر من 5 كغم» · "over 5 kg" · "heavier than 10 lbs") — كان يوقف القائمة فيسقط ما عُطف بعده (مراجعةُ Codex على #860).
const LIST_OBJECT = /^(?:(?:ال)?(?:احمال|اثقال|ثقيل\S*|اغراض|اوزان|وزن|شي|اي|اكثر|اثقل|من|فوق|عن|يزيد|تزيد|يتجاوز|تتجاوز)|weights?|loads?|heavy|heavier|objects?|anything|more|than|over|above|exceeding|the|any|>|[\d٠-٩][\d٠-٩.,٫]*\s*(?:كغم|كغ|كيلو\S*|kgs?|lbs?|pounds?)?|كغم|كغ|كيلو\S*|غرام|kgs?|lbs?|pounds?|g)$/i;
export function coordinatedRestrictions(tail: string): ConstraintKey[] {
  //  مراجعةُ Codex على #861: الكسرُ العشريّ («2.5 كغم» · "2,5 kg") جزءٌ من الرقم — كانت النقطةُ تقطع الجملة والفاصلةُ تقسم الرقم قبل أن يُقرأ،
  //  فيضيع المعطوفُ بعده (الانحناءُ والالتواء). يُحفظ بالفاصلة العشرية العربية «٫» (لا تقطع ولا تفصل، و`LIST_OBJECT` يقبلها) قبل القطع.
  const clause = tail.replace(/([\d٠-٩])[.,٫]([\d٠-٩])/g, "$1\u066B$2").split(/[.!؟?\n؛;:]/)[0] ?? "";
  const toks = clause.replace(/[،,/]/g, " , ").split(/\s+/).filter(Boolean).slice(0, 16);
  const out: ConstraintKey[] = [];
  let i = 0, sawSep = false;
  while (i < toks.length) {
    const tok = toks[i];
    if (LIST_END.test(tok)) break;
    if (tok === "," || /^(?:و|او|or|and|nor|&)$/i.test(tok)) { sawSep = true; i++; continue; }
    //  ما يلحق الممنوعَ («الأحمال» «الثقيلة» «أكثر من») يُتجاوز قبل أوّل فاصل.
    if (!sawSep && LIST_OBJECT.test(tok)) { i++; continue; }
    const attached = /^و(?=\S)/.test(tok) && !/^(?:وزن|وضع|وقوف|وجع)/.test(tok);
    if (!sawSep && !attached) break;
    const item = [attached ? tok.slice(1) : tok, toks[i + 1] ?? "", toks[i + 2] ?? ""].join(" ").replace(/^لا\s+/, "");
    const hit = LIST_ITEM_TERMS.find((x) => x.re.test(item));
    if (!hit) break;
    //  ما بعد البند حتى نهايته («حتى/,/و…») — «حتى المراجعة» ليست «ألماً» يلي الحركة.
    const rest: string[] = [];
    for (let j = i + 1; j < toks.length && rest.length < 3; j++) {
      if (toks[j] === "," || LIST_END.test(toks[j]) || /^(?:و|او|or|and|nor|&)$/i.test(toks[j]) || /^و(?=\S)/.test(toks[j])) break;
      rest.push(toks[j]);
    }
    if (rest.length && NOT_A_RESTRICTION_AFTER.test(rest.join(" "))) break;
    out.push(hit.key);
    sawSep = false; i++;
    while (i < toks.length && !(toks[i] === "," || /^(?:و|او|or|and|nor|&)$/i.test(toks[i]) || /^و(?=\S)/.test(toks[i]) || LIST_END.test(toks[i]))) {
      if (!LIST_OBJECT.test(toks[i])) break;
      i++;
    }
  }
  return out;
}

/** **قيودُ المعاينة** — الخانةُ أوّلاً، ثمّ التحمّلُ في وحدة المفاصل، ثمّ ما يقوله النصُّ صراحةً. */
export function examConstraints(assessment: unknown, texts: readonly (string | null | undefined)[],
  opts: { protocolCode?: string | null; asOf?: string } = {}): ExamConstraint[] {
  const out = new Map<ConstraintKey, ExamConstraint>();
  const add = (key: ConstraintKey, source: ExamConstraint["source"], evidenceAr: string) => { if (!out.has(key)) out.set(key, { key, labelAr: CONSTRAINT_LABELS[key], source, evidenceAr }); };
  const a = (assessment && typeof assessment === "object" ? assessment : {}) as Record<string, any>;
  const field = Array.isArray(a?.core?.movementRestrictions) ? (a.core.movementRestrictions as unknown[]).map(String) : [];
  //  خياراتُ الخانة وحدها — المفتاحُ الرقميّ لا يُكتب فيها (يأتي من خانته بحدّه).
  for (const v of field) if (v !== "none" && MOVEMENT_RESTRICTION_OPTIONS.some((x) => x.value === v)) add(v as ConstraintKey, "exam_field", "خانةُ «قيودُ الحركة والتحميل» في المعاينة");
  //  Q8 (§4.iq) — **أقصى ثنيٍ مسموح** للركبة والورك: قيدٌ بحدّه.
  for (const [joint, field2, labelAr] of [["knee", "kneeFlexionLimitDeg", "أقصى ثنيٍ مسموح للركبة"], ["hip", "hipFlexionLimitDeg", "أقصى ثنيٍ مسموح للورك"]] as const) {
    const v = a?.core?.[field2];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 180) continue;
    const key = FLEXION_LIMIT_KEY[joint];
    out.set(key, { key, labelAr: flexionLimitLabel(joint, v), source: "exam_field", evidenceAr: `خانةُ «${labelAr}» في المعاينة`, limitDeg: v, joint });
  }
  const wb = a?.module?.weightBearing;
  if (wb === "non") add("non_weight_bearing", "exam_field", "خانةُ «التحمّل» في المعاينة");
  if (wb === "touch") add("touch_weight_bearing", "exam_field", "خانةُ «التحمّل» في المعاينة");
  if (wb === "partial") add("partial_weight_bearing", "exam_field", "خانةُ «التحمّل» في المعاينة");
  for (const raw of texts) {
    if (!raw || !raw.trim()) continue;
    const t = ` ${norm(raw)} `;
    const quote = raw.trim().length > 120 ? `${raw.trim().slice(0, 117)}…` : raw.trim();
    for (const r of RESTRICTION_TERMS) {
      const re = new RegExp(r.re.source, r.re.flags.includes("g") ? r.re.flags : `${r.re.flags}g`);
      for (const m of Array.from(t.matchAll(re))) {
        //  «ما بعد الحركة» يخصّ قيودَ الجذع — «لا ركوع على الركبة» قيدٌ وإن تلته الركبة.
        if (OLD_TEXT_KEYS.has(r.key) && NOT_A_RESTRICTION_AFTER.test(t.slice((m.index ?? 0) + m[0].length))) continue;
        //  «لا ألم عند الانحناء» و"no pain on bending" عَرَضٌ منفيّ لا منع — ما بين أداة المنع والحركة.
        if (SYMPTOM_BETWEEN.test(m[0])) continue;
        add(r.key, "exam_text", `نصُّ المعاينة: «${quote}»`);
        //  **والمعطوفُ على الممنوع ممنوع** («مع تجنب رفع الأحمال والانحناء والالتواء» · "avoid lifting, bending and twisting") — كان يُقرأ أوّلُها وحده.
        for (const k of coordinatedRestrictions(t.slice((m.index ?? 0) + m[0].length))) add(k, "exam_text", `نصُّ المعاينة: «${quote}»`);
      }
    }
    for (const r of WB_TEXT) if (r.re.test(t)) add(r.key, "exam_text", `نصُّ المعاينة: «${quote}»`);
    if (BLT.test(t)) for (const k of ["no_trunk_flexion", "no_lifting", "no_trunk_twist"] as const) add(k, "exam_text", `نصُّ المعاينة: «${quote}»`);
  }
  //  سليم Q7 (§4.iq) — **القيودُ الافتراضية بعد العمليات** بمصدرها ونهايتها، بعد قيود المعاينة (ولا تحلّ محلَّها: الحدُّ الأضيق يحكم ما دامت مدّتُه).
  const defaults = protocolDefaultConstraintsForCode(opts.protocolCode ?? null, a, { asOf: opts.asOf ?? baghdadTodayYmd() }).constraints;
  return [...Array.from(out.values()), ...defaults];
}

// ══ متطلّباتُ البند ═════════════════════════════════════════════════════════════════════════════════════
const AR = "[\\u0621-\\u064A\\u066E-\\u06D3]";
/** كلمةٌ عربيةٌ كاملة بسوابقها الشائعة (و · ف · ب · ل · ال) — لا جزءٌ من كلمة أخرى. */
const w = (stems: string) => `(?<!${AR})(?:و|ف)?(?:ب|ل|لل)?(?:ال)?(?:${stems})(?:ه|ها|هم|ك|ي|ين|ان|ات|ا)?(?!${AR})`;
const HAND = w("يد|يدي|يديه|يدين|يدان|كف|كفين|ايدي|اصابع اليد");
const BELOW_KNEE = w("قدم|قدمين|قدمه|اقدام|كاحل|ساق|ساقين|اصابع القدم|ابهام القدم|الحذاء|حذاء|جورب|جوارب|كعب|مشط|اصابع رجل|اصابع رجلك|رجل|رجلك|رجليك");
const EN_BELOW_KNEE = /\b(foot|feet|toes?|ankles?|shins?|heels?|sock|socks|shoes?)\b/i;

interface Pattern { re: RegExp; label: string }
/** §4.iq (البند ١ من المراجعة) — «وضعيةُ الطفل» / «وضع الطفل» / child's pose / balasana (مطبَّعاً). */
//  و«وضعُ الطفل على بطنه» / «وضعيةُ الطفل أثناء النوم» في بروتوكولات الأطفال وصفٌ لا تمرين — فلا يُحسب ما يتبعه حرفُ جرٍّ أو ظرف.
const CHILD_POSE = /(?<![\u0621-\u064A])(?:وضعيه|وضع)\s+(?:ال)?طفل(?![\u0621-\u064A])(?!\s+(?:علي|على|في|بين|امام|فوق|تحت|داخل|عند|مع|حول|اثناء|خلال|اذا|حين|عندما|بعد|قبل|و?(?:ب|ل|ك)[\u0621-\u064A]+))|\b(?:child(?:['’]?s)?|childs|extended child(?:['’]?s)?) pose\b|\bbalasana\b/i;
//  **أنماطٌ ضيّقة عمداً**: «ثني الركبة» و"bend the knee" و«رفع الساق» و"lift the leg" و«٩٠ درجة» و«وقف التمرين» ليست انحناءً ولا رفعَ حِملٍ ولا وقوفاً —
//  فلا تُحسب. وما فات الأنماطَ لا يمرّ متوافقاً: يبقى «لم يُتحقَّق» حتى يراجعه المعتمِد.
type ReqKind = "flexion" | "twist" | "lift" | "standing" | "impact" | "kneeling" | "deep_squat" | "floor_prayer"
  | "loaded_knee_flexion" | "hip_ir" | "hip_er" | "shoulder_active";
const REQ_PATTERNS: Record<ReqKind, readonly Pattern[]> = {
  flexion: [
    { re: new RegExp(w("انحن\\S*|ينحني|تنحني|انحناء|اتحني|اتحنى|تحنى|يتحنى|حني")), label: "انحناء" },
    { re: new RegExp(`${w("ثني|اثن|يثني|تثني")}\\s+${w("جذع|ظهر|عمود فقري|عمود|خصر")}`), label: "ثنيُ الجذع" },
    { re: /(?:يميل|تميل|امل|ميل|مل|اتكي|اتكئ)\S*\s+(?:\S+\s+){0,3}(?:للامام|الى الامام|نحو الامام|لقدام|لكدام|قدام)/, label: "ميلُ الجذع إلى الأمام" },
    { re: /نزل\S*\s+(?:\S+\s+){0,2}(?:راس|ظهر)\S*\s+(?:\S+\s+){0,2}(?:لتحت|للاسفل|الى الاسفل|لجوه)/, label: "إنزالُ الرأس والظهر" },
    { re: new RegExp(`${w("لمس|المس|يلمس|تلمس|وصول|الوصول|مد|يمد|تمد|امدد|اوصل|يصل|تصل|توصل|يوصل")}\\s+(?:\\S+\\s+){0,2}${BELOW_KNEE}`), label: "مدُّ اليد إلى القدم" },
    { re: new RegExp(`${w("ركبه|ركبتين|ركبتيك|ركبتيه")}\\s+(?:\\S+\\s+){0,1}(?:الى|نحو|ل)\\s*${w("صدر")}`), label: "الركبةُ إلى الصدر" },
    { re: new RegExp(`${w("نزول|انزل|ينزل|تنزل|وصول|الوصول|مد|يمد")}\\s+(?:\\S+\\s+){0,1}(?:الى|نحو)\\s+${w("ارض")}`), label: "النزولُ إلى الأرض" },
    { re: new RegExp(`(?:${w("التقط|يلتقط|تلتقط|شيل|يشيل|تشيل|ارفع|يرفع|ترفع|اجمع|خذ")})\\s+(?:\\S+\\s+){0,3}(?:من|عن)\\s+${w("ارض|قاع|الكاع|كاع")}`), label: "الالتقاطُ من الأرض" },
    { re: new RegExp(`${w("لبس|البس|يلبس|تلبس")}\\s+(?:\\S+\\s+){0,1}${w("جورب|جوارب|جواريب|جوراب|حذاء|قندره")}|${w("ربط|اربط|يربط|تربط")}\\s+(?:\\S+\\s+){0,1}${w("حذاء|حذائك|قندره|شريط الحذاء")}`), label: "لبسُ الجوارب أو ربطُ الحذاء" },
    { re: /\b(bend(ing|s)? (forward|over|down)|forward bend(ing)?|bend(ing)? at the (waist|hips?)|stoop(ing)?|trunk flexion|spinal flexion|lumbar flexion|toe[- ]touch(es)?|touch(ing)? (your |the )?toes|knees? to (the )?chest|reach(ing)? (down |forward )?(to|for|toward|towards) (the |your )?(floor|ground|foot|feet|toes|ankles?|shins?)|pick(ing)? up \S+( \S+){0,3} (from|off) the (floor|ground)|put(ting)? on (your )?(socks?|shoes?)|sock aid|tie (your )?shoe(lace)?s?|lean(ing)? forward|hip hinge|good mornings?)\b/i, label: "bending / reaching to the foot" },
  ],
  twist: [
    { re: new RegExp(w("التواء|التوي|يلتوي|تلتوي")), label: "التواء" },
    { re: new RegExp(`${w("تدوير|دوران|لف|ادر|يدير|تدير|التف|يلتف|تلتف")}\\s+(?:ب)?${w("جذع|جذعك|ظهر|جسم|حوض|عمود")}`), label: "تدويرُ الجذع" },
    { re: /\b(twist(ing)? (your |the )?(trunk|torso|spine|body|back|upper body)|trunk rotation|spinal rotation|torso rotation|rotate (the |your )?(trunk|torso|spine|upper body)|turn (your )?(upper body|trunk|torso))\b/i, label: "twisting" },
  ],
  lift: [
    { re: new RegExp(`${w("رفع|ارفع|يرفع|ترفع|حمل|احمل|يحمل|شيل|يشيل|تشيل")}\\s+(?:\\S+\\s+){0,1}${w("ثقل|اثقال|وزن خارجي|اوزان|احمال|كيس|صندوق|غرض|اغراض|غراض|دمبل|دامبل|كتله|قنينه|طفل|طفلك|سطل|جليكان")}`), label: "رفعُ ثقل" },
    { re: new RegExp(w("دمبل|دامبل|دمبلز|اثقال|ثقل حر|كيتل بل|كيتلبل|باربل|كيس رمل|كره طبيه")), label: "أثقال" },
    { re: /(?:ثقل|دمبل|دامبل|كيس|احمل|ارفع|يرفع|بوزن|وزنه)\S*\s+(?:\S+\s+){0,2}(?:\d|[٠-٩])+(?:[.,٫](?:\d|[٠-٩])+)?\s*(?:كغم|كغ|كيلو)/, label: "حِملٌ بالكيلوغرام" },
    { re: /\b(lift(ing|s)? (a |the |your )?(weights?|loads?|box(es)?|bags?|objects?|dumbbells?|kettlebells?|child|baby)|carry(ing)? (a |the |your )?(\w+ )?(loads?|bags?|box(es)?|weights?|objects?|groceries|shopping|child|baby)|dumbbells?|kettlebells?|barbells?|medicine balls?|free weights?|deadlifts?|ankle weights?|(hold|holding|lift|lifting|carry|carrying|with) (a )?\d+(\.\d+)?\s?(kg|lbs?|pounds?))\b/i, label: "lifting / load" },
  ],
  standing: [
    { re: new RegExp(w("واقف|واقفا|وقوف|الوقوف|يقف|تقف|قرفصاء|قرفصه|مشي|امش|امشي|يمشي|تمشي|اوكف|وكوف|يوكف")), label: "وقوفٌ أو مشيٌ على الساق" },
    { re: /(?<![ء-ي])قف\s+(?:على|بجانب|امام|مستقيما|منتصبا|مستندا)/, label: "الوقوف" },
    { re: /(?:صعود|نزول|اصعد|انزل|يصعد|ينزل)\s+(?:ال)?(?:درج|سلم|سلالم)/, label: "صعودُ الدرج" },
    { re: /\b(stand(ing|s)?|squat(s|ting)?|walk(ing|s)?|step[- ]ups?|stepping|stairs?|lunges?|gait|weight[- ]shift(ing)?|sit[- ]to[- ]stand|march(ing)?( in place)?|(calf|heel) raises?|bear(ing)? (full |partial )?weight)\b/i, label: "standing / walking" },
  ],
  impact: [
    { re: new RegExp(w("قفز|اقفز|يقفز|جري|اجر|ركض|اركض|نط|نطه")), label: "قفزٌ أو جري" },
    { re: /(?:على|فوق)\s+(?:ساق|رجل|قدم)\s+واحده/, label: "الوقوفُ على ساقٍ واحدة" },
    { re: /\b(hop(s|ping)?|jump(s|ing)?|running|run in place|jog(ging)?|sprint(s|ing)?|skip(ping)?( rope)?|single[- ]leg (stance|squat|stand|balance)|one[- ]leg(ged)? (stance|stand|squat)|bound(ing)?|plyometrics?)\b/i, label: "hopping / jumping / single leg" },
  ],
  //  Q8 (§4.iq) — **الركوعُ على الركبة**: الجثوُ ونصفُه، والنزولُ أو الوقوفُ على الركبتين، ووضعيةُ الحبو (اليدان والركبتان). و«الركوع» في الصلاة انحناءٌ واقفاً — ليس منها.
  kneeling: [
    { re: new RegExp(w("جثو|يجثو|اجث|اجثو|تجثو")), label: "الجثو" },
    { re: new RegExp(`(?:ركوع|اركع|يركع|تركع|انزل|ينزل|تنزل|نزول|اجلس|يجلس|تجلس|جلوس|قف|يقف|تقف|وقوف|الوقوف)\\S*\\s+(?:\\S+\\s+){0,1}علي\\s+(?:\\S+\\s+){0,1}${w("ركبه|ركبتين|ركبتيك|ركبتيه|ركبتيها|ركبتك|ركبته|ركبتها|ركب")}`), label: "الركوعُ على الركبة" },
    { re: new RegExp(`علي\\s+(?:ال)?(?:يدين|يديك|يديه|كفين)\\s+(?:و\\s*)?(?:ال)?(?:ركبتين|ركبتيك|ركبتيه)|${w("حبو|زحف")}|علي\\s+اربع(?!${AR})`), label: "وضعيةُ الحبو (اليدان والركبتان)" },
    { re: /\b(kneel(s|ing)?|half[- ]kneel(s|ing)?|tall[- ]kneel(s|ing)?|(?<!hands? )on (your |the |both )?knees|quadruped|all[- ]fours|hands and knees|four[- ]point kneeling)\b/i, label: "kneeling / quadruped" },
    //  §4.iq (البند ١ من المراجعة) — **وضعيةُ الطفل** (اليوغا): جثوٌ كاملٌ على الركبتين والجلوسُ على الكعبين.
    { re: CHILD_POSE, label: "وضعيةُ الطفل (child's pose)" },
  ],
  //  **القرفصاء** — العميقةُ والمرحاضُ العربيّ والجلوسُ على الكعبين. و«نصف قرفصاء» و"mini squat" ليست منها (تبقى «لم يُتحقَّق» للمراجعة).
  deep_squat: [
    { re: new RegExp(`(?<!(?:نصف|نص|ميني)\\s)${w("قرفصاء|قرفصه|قرفص|يقرفص|تقرفص|اقرفص")}(?!\\s+(?:ال)?(?:جزئي|خفيف|صغير|سطحي|نصفي|ميني))`), label: "القرفصاء" },
    { re: new RegExp(`${w("مرحاض|حمام|تواليت|مرافق")}\\s+(?:ال)?(?:عربي|ارضي)`), label: "المرحاضُ العربيّ" },
    { re: new RegExp(`${w("جلوس|اجلس|يجلس|تجلس|قعود|اقعد")}\\s+(?:\\S+\\s+){0,1}علي\\s+(?:ال)?(?:كعبين|كعبيك|كعبيه)`), label: "الجلوسُ على الكعبين" },
    { re: /\b((deep|full|low|ass[- ]to[- ]grass|asian|third[- ]world) squats?|squat(s|ting)? (all the way )?(down )?to the (floor|ground)|squat(ting)? toilets?|sit(ting)? (back )?on (your |the )?heels)\b/i, label: "deep squat" },
    { re: CHILD_POSE, label: "وضعيةُ الطفل (child's pose)" },
  ],
  //  **الصلاةُ على الأرض** — السجودُ والتشهّد، والجلوسُ على الأرض، والنزولُ إليها والقيامُ منها. («الصلاةُ على الكرسيّ بدل السجود» منفيّة — `NEG_BEFORE`.)
  floor_prayer: [
    { re: new RegExp(w("سجود|سجده|يسجد|تسجد|اسجد|تشهد")), label: "السجود" },
    { re: new RegExp(`(?:صلاه|الصلاه|يصلي|تصلي|صل|جلوس|الجلوس|اجلس|يجلس|تجلس|قعود|القعود|اقعد|يقعد)\\S*\\s+(?:\\S+\\s+){0,1}علي\\s+(?:ال)?(?:ارض|سجاده|حصير|بساط)(?!${AR})`), label: "الصلاةُ أو الجلوسُ على الأرض" },
    { re: new RegExp(`${w("نزول|انزل|ينزل|تنزل|وصول")}\\s+(?:\\S+\\s+){0,1}(?:الي|الى|نحو|ل)\\s*(?:ال)?ارض(?!${AR})`), label: "النزولُ إلى الأرض" },
    { re: new RegExp(`${w("قيام|نهوض|قم|انهض|يقوم|ينهض|تقوم|تنهض")}\\s+(?:\\S+\\s+){0,1}من\\s+(?:ال)?ارض(?!${AR})`), label: "القيامُ من الأرض" },
    { re: /\b(prostrat(e|es|ion|ing)|sujood|sujud|sajdah?|tashahhud|(sit|sits|sitting) (cross[- ]legged )?on the (floor|ground)|floor[- ]sitting|(get|gets|getting) (down )?(on|to|onto) the (floor|ground)|(get|gets|getting|rise|rising|stand|standing) up from the (floor|ground)|floor (to stand|transfers?|rise)|pray(ing)? on the floor|floor prayer)\b/i, label: "floor prayer / floor sitting" },
  ],
  //  سليم Q7 (§4.iq) — **ثنيُ الركبة مع التحميل** (خياطةُ الغضروف): القرفصاءُ بأيّ عمق، والطعن، والدرجُ والخطوة، والجلوسُ والقيام، والانزلاقُ على الحائط،
  //  وضغطُ الساقين. («ثني الركبة جالساً» أو «مستلقياً» بلا تحميل ليس منها — يبقى «لم يُتحقَّق» للمراجعة.)
  loaded_knee_flexion: [
    { re: new RegExp(w("قرفصاء|قرفصه|قرفص|يقرفص|تقرفص|اقرفص|سكوات|سكوت")), label: "القرفصاء" },
    { re: new RegExp(w("طعن|طعنه|طعنات|لانج|لانجز|اندفاع")), label: "الطعن" },
    { re: new RegExp(`${w("صعود|نزول|اصعد|انزل|يصعد|ينزل|تصعد|تنزل")}\\s+(?:\\S+\\s+){0,1}(?:ال)?(?:درج|درجه|سلم|سلالم|عتبه|صندوق|مسطبه)`), label: "صعودُ الدرج أو نزولُه" },
    { re: new RegExp(`(?:${w("جلوس|اجلس|يجلس|تجلس")}\\s+(?:\\S+\\s+){0,1}(?:و|ثم)\\s*(?:ال)?(?:قيام|وقوف|نهوض))|(?:${w("قيام|قم|انهض|ينهض|تنهض|نهوض|وقوف|قف")}\\s+(?:\\S+\\s+){0,1}من\\s+(?:ال)?(?:كرسي|جلوس|مقعد|سرير))`), label: "الجلوسُ والقيام" },
    { re: new RegExp(`${w("انزلاق|انزلق|ازلق|تزلق|ينزلق")}\\s+(?:\\S+\\s+){0,2}(?:علي|على)\\s+(?:ال)?حائط|${w("ضغط")}\\s+(?:ال)?(?:ساقين|رجلين)|${w("ثني|اثن|يثني|تثني")}\\s+(?:ال)?ركب\\S*\\s+(?:\\S+\\s+){0,1}(?:واقف|واقفا|وقوفا|وانت واقف|علي ساق)`), label: "ثنيُ الركبة واقفاً" },
    { re: /\b((mini|partial|half|wall|goblet|split|box|chair|single[- ]leg|bodyweight)[- ]?squats?|squat(s|ting)?|lunges?|lunging|step[- ]?(ups?|downs?)|stepping (up|down)|stair(s| climbing| training)?|sit[- ]to[- ]stand|chair (rise|stand)s?|wall (slides?|sits?)|leg press(es)?|(standing|weight[- ]bearing) knee (bend|flexion)s?|knee bends?)\b/i, label: "loaded knee flexion (squat / lunge / step / sit-to-stand)" },
  ],
  //  **دورانُ الورك الداخليّ** (المدخلُ الخلفيّ): التدويرُ للداخل، ووضعُ ساقٍ على ساق.
  hip_ir: [
    { re: /(?:تدوير|دوران|ادر|يدير|تدير|لف)\S*\s+(?:ال)?(?:ورك|فخذ|ساق|ركبه|قدم|رجل)\S*\s+(?:\S+\s+){0,1}(?:لل|الي ال|نحو ال|ل)?داخل|(?:دوران|تدوير)\s+(?:ال)?داخلي/, label: "تدويرُ الورك للداخل" },
    { re: /(?:ساق|رجل)\s+(?:علي|على)\s+(?:ال)?(?:ساق|رجل)|(?:تقاطع|تشبيك|وضع)\s+(?:ال)?(?:ساقين|رجلين|ساق\S*\s+(?:علي|على)\s+(?:ال)?اخري)/, label: "ساقٌ على ساق" },
    { re: /\b(internal(ly)? rotat(e|ion|ing)|hip ir\b|cross(ing|ed)? (your |the )?(legs|ankles)|legs crossed|turn(ing)? (your )?(knees?|toes|foot|feet) in(ward|wards)?)\b/i, label: "hip internal rotation / crossing legs" },
  ],
  //  **دورانُ الورك الخارجيّ** (المدخلُ الأماميّ): التدويرُ للخارج، والصدفة، والفراشة، ووضعيةُ الأربعة.
  hip_er: [
    { re: /(?:تدوير|دوران|ادر|يدير|تدير|لف)\S*\s+(?:ال)?(?:ورك|فخذ|ساق|ركبه|قدم|رجل)\S*\s+(?:\S+\s+){0,1}(?:لل|الي ال|نحو ال|ل)?خارج|(?:دوران|تدوير)\s+(?:ال)?خارجي/, label: "تدويرُ الورك للخارج" },
    { re: new RegExp(w("صدفه|محاره|فراشه")), label: "الصدفة أو الفراشة" },
    { re: /(?:وضعيه|وضع)\s+(?:ال)?(?:رقم|اربعه)\s*(?:4|٤|اربعه)?|فتح\s+(?:ال)?ركبتين/, label: "وضعيةُ الأربعة أو فتحُ الركبتين" },
    { re: /\b(external(ly)? rotat(e|ion|ing)|hip er\b|clam ?shells?|butterfl(y|ies)|figure[- ](4|four)|fire hydrants?|turn(ing)? (your )?(knees?|toes|foot|feet) out(ward|wards)?)\b/i, label: "hip external rotation / clamshell" },
  ],
  //  **حركةُ الكتف الفاعلة أو المقاومة** (بعد إصلاح الكفّة بلا تعليماتٍ واضحة): المطّاطُ والأثقالُ والمقاومة، ورفعُ الذراع، والعصا والبكرة
  //  (فاعلٌ بمساعدة)، والمشيُ بالأصابع على الحائط، والدفعُ والسحب والانقباضُ الثابت. **تُحسب في بنود الكتف وحدها** (`relevantToShoulder`).
  shoulder_active: [
    { re: new RegExp(w("مطاط|مطاطي|مقاومه|دمبل|دامبل|ثقل|اثقال|ايزومتري|ايزومتريك|بكره")), label: "مقاومةٌ أو ثقل" },
    { re: new RegExp(`${w("ارفع|رفع|يرفع|ترفع")}\\s+(?:ال)?(?:ذراع|يد)\\S*`), label: "رفعُ الذراع" },
    { re: new RegExp(`${w("فاعل|فاعله|نشط|نشطه|فعال|فعاله")}|${w("انقباض")}\\s+(?:ال)?ثابت|${w("عصا")}`), label: "حركةٌ فاعلة" },
    { re: new RegExp(`${w("امش|امشي|مشي|تسلق|اصعد")}\\s+(?:ب)?(?:ال)?اصابع|${w("ادفع|يدفع|تدفع|دفع|اسحب|يسحب|تسحب|سحب")}`), label: "دفعٌ أو سحبٌ أو تسلّقٌ بالأصابع" },
    { re: /\b(theraband|(resistance |elastic )?bands?|tubing|resist(ed|ance)?|dumbbells?|weights?|isometrics?|active(ly)?|aarom|arom|wand|stick|cane|pulleys?|wall (walks?|climbs?|slides?)|finger (walks?|ladder)|(raise|lift|raising|lifting) (your |the )?arms?|push(es|ing)?|pull(s|ing)?|rows?|rowing|press(es|ing)?|planks?|push[- ]?ups?|press[- ]?ups?)\b/i, label: "active / resisted shoulder movement" },
  ],
};
//  سليم Q7 — **السلبيُّ والبندوليّ** في بند الكتف: متوافقٌ مع قيد الكتف ما لم يطلب حركةً فاعلة أو مقاومة.
const SHOULDER_PASSIVE = /سلبي|بندول|كودمان|(?:يحرك|تحرك)\S*\s+(?:\S+\s+){0,1}(?:ال)?معالج|(?:ال)?معالج\S*\s+(?:\S+\s+){0,1}(?:يحرك|تحرك)|\b(passive(ly)?|prom|pendulum|pendular|codman|therapist (moves|lifts|takes))\b/i;
//  ══ الزاويةُ اللازمة لكلّ حركة (Q8 — §4.iq) ══
//  تقديرٌ محافظ لما تحتاجه الحركةُ من ثني المفصل: الركوعُ على الركبة ≈ 100° للركبة، والقرفصاءُ والسجودُ والتشهّد ≈ 130° للركبة و110° للورك.
//  فالحدُّ الرقميّ يمنعها حين تزيد على الحدّ — والخياراتُ الثلاثة («لا ركوع» …) تمنعها أيّاً كان الحدّ.
const IMPLIED_DEG: Record<"kneeling" | "deep_squat" | "floor_prayer", Record<FlexionJoint, number | null>> = {
  kneeling: { knee: 100, hip: null }, deep_squat: { knee: 130, hip: 110 }, floor_prayer: { knee: 130, hip: 110 },
};
/** **وسومُ الحركة المنظّمة على البطاقة** (`physio_exercises.movement_tags` — ترحيل ٢٣٤): ما تتطلّبه البطاقةُ بنفسها، أيّاً كان نصُّها. */
export const MOVEMENT_TAGS = ["kneeling", "deep_squat", "floor_prayer", "floor_transfer", "knee_flex_gt90", "hip_flex_gt90"] as const;
export type MovementTag = (typeof MOVEMENT_TAGS)[number];
const TAG_LABELS: Record<MovementTag, string> = {
  kneeling: "الركوعُ على الركبة", deep_squat: "القرفصاء", floor_prayer: "الصلاةُ على الأرض", floor_transfer: "النزولُ إلى الأرض والقيامُ منها",
  knee_flex_gt90: "ثنيُ الركبة فوق 90°", hip_flex_gt90: "ثنيُ الورك فوق 90°",
};
/** ما يمنعه كلُّ وسم: المفاتيحُ الصريحة، والزاويةُ اللازمة لكلّ مفصل. */
const TAG_RULES: Record<MovementTag, { keys: readonly ConstraintKey[]; deg: Partial<Record<FlexionJoint, number>> }> = {
  kneeling: { keys: ["no_kneeling", "no_floor_prayer", "no_loaded_knee_flexion"], deg: { knee: 100 } },
  deep_squat: { keys: ["no_deep_squat", "no_floor_prayer", "no_loaded_knee_flexion"], deg: { knee: 130, hip: 110 } },
  floor_prayer: { keys: ["no_floor_prayer", "no_loaded_knee_flexion"], deg: { knee: 130, hip: 110 } },
  floor_transfer: { keys: ["no_floor_prayer", "no_loaded_knee_flexion"], deg: { knee: 110, hip: 100 } },
  knee_flex_gt90: { keys: [], deg: { knee: 91 } },
  hip_flex_gt90: { keys: [], deg: { hip: 91 } },
};
/** **وسومُ البطاقة ضدّ القيود** — كلُّ وسمٍ يطابق قيداً مخالفةٌ (أو زاويتُه اللازمة فوق الحدّ). */
export function tagRequirementHits(tags: readonly string[] | null | undefined, constraints: readonly ExamConstraint[]): RequirementHit[] {
  const out: RequirementHit[] = [];
  for (const tag of tags ?? []) {
    const rule = TAG_RULES[tag as MovementTag];
    if (!rule) continue;
    for (const c of constraints) {
      const deg = c.joint ? rule.deg[c.joint] : undefined;
      const hit = rule.keys.includes(c.key) || (c.limitDeg != null && deg !== undefined && deg > c.limitDeg);
      if (hit) out.push({ constraint: c.key, field: "movementTags", fieldLabelAr: "وسمُ البطاقة", term: TAG_LABELS[tag as MovementTag], excerpt: `وسمُ البطاقة: ${TAG_LABELS[tag as MovementTag]}` });
    }
  }
  return out;
}
//  ══ الزاويةُ المكتوبة (`angleHits`) ══
//  رقمٌ بدرجته («110°» · «110 درجة» · "110 degrees» · ومدىً «105–110°» فأكبرُه) و«أو أكثر» تزيده؛ ومفصلُه آخرُ مفصلٍ مذكورٍ قبله في الجملة
//  (أو أوّلُ مذكورٍ بعده، أو مفصلُ البطاقة نفسِها). و«حتى 90°» بحدّ 90 متوافقة. و«الثنيُ الكامل» و«الكعبُ إلى الإلية» و«الركبةُ إلى الصدر» زوايا معروفة.
const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const DEG_RE = new RegExp(String.raw`${NUM}\s*(?:(?:-|–|—|الي|الى|to|و)\s*${NUM}\s*)?(?:°|º|˚|درجه|درجات|deg(?:rees?)?(?![a-z]))(\s*(?:او اكثر|فاكثر|او ازيد|فما فوق|\+|or more|or greater|and (?:above|beyond|more)|plus))?`, "gi");
const JOINT_WORDS: readonly { joint: FlexionJoint | "other"; re: RegExp }[] = [
  { joint: "knee", re: /ركب|\bknees?\b/i },
  { joint: "hip", re: /ورك|\bhips?\b/i },
  { joint: "other", re: /كتف|مرفق|كوع|رسغ|معصم|كاحل|رقبه|جذع|ظهر|\b(?:shoulders?|elbows?|wrists?|ankles?|neck|trunk|spine|back)\b/i },
];
const KNEE_TO_CHEST = /(?:ال)?ركب\S*\s+(?:\S+\s+){0,1}(?:الي|نحو|ل)\s*(?:ال)?صدر|\bknees? to (?:the |your )?chest\b/i;
const FULL_FLEX: readonly { joint: FlexionJoint; deg: number; re: RegExp }[] = [
  { joint: "knee", deg: 150, re: /(?:ثني|الثني)\s+(?:ال)?كامل\s+(?:لل|ل)?ركب\S*|ثني\s+(?:ال)?ركب\S*\s+(?:ال)?كامل|اقصي\s+ثني\s+(?:لل|ل)?ركب\S*|(?:ال)?كعب\S*\s+(?:\S+\s+){0,1}(?:الي|نحو)\s+(?:ال)?(?:اليه|مقعده|مؤخره)|\bfull knee flexion\b|\bheels? (?:slides? )?(?:to|towards?) (?:the |your )?(?:buttocks?|bottom|glutes?)\b/i },
  { joint: "knee", deg: 120, re: KNEE_TO_CHEST },
  { joint: "hip", deg: 120, re: KNEE_TO_CHEST },
  { joint: "hip", deg: 130, re: /\bfull hip flexion\b|(?:ثني|الثني)\s+(?:ال)?كامل\s+(?:لل|ل)?ورك|اقصي\s+ثني\s+(?:لل|ل)?ورك/i },
];
function jointAt(t: string, from: number, to: number, fallback: FlexionJoint | null): FlexionJoint | "other" | null {
  const sent = sentenceBounds(t, from, to);
  const before = t.slice(Math.max(sent.a, from - 60), from);
  let best: { joint: FlexionJoint | "other"; at: number } | null = null;
  for (const j of JOINT_WORDS) for (const m of Array.from(before.matchAll(new RegExp(j.re.source, "gi")))) if (!best || (m.index ?? 0) >= best.at) best = { joint: j.joint, at: m.index ?? 0 };
  if (best) return best.joint;
  const after = t.slice(to, Math.min(sent.b, to + 30));
  let first: { joint: FlexionJoint | "other"; at: number } | null = null;
  for (const j of JOINT_WORDS) { const m = j.re.exec(after); if (m && (!first || m.index < first.at)) first = { joint: j.joint, at: m.index }; }
  return first ? first.joint : fallback;
}
/** **الزوايا المكتوبة لمفصلٍ فوق حدّه** في نصٍّ مطبَّع — موضعُها وطولُها ودرجتُها. */
export function angleHits(t: string, joint: FlexionJoint, limit: number, fallback: FlexionJoint | null = null): { index: number; len: number; deg: number }[] {
  const out: { index: number; len: number; deg: number }[] = [];
  const src = toEnglishDigits(t);
  for (const m of Array.from(src.matchAll(DEG_RE))) {
    const a = Number((m[1] ?? "").replace(",", ".")), b = m[2] != null ? Number(m[2].replace(",", ".")) : null;
    let deg = Math.max(a, b ?? a);
    if (!Number.isFinite(deg) || deg > 180) continue;
    if (m[3]) deg += 1;
    if (deg <= limit) continue;
    const idx = m.index ?? 0;
    if (negatedBefore(src, idx)) continue;
    if (jointAt(src, idx, idx + m[0].length, fallback) !== joint) continue;
    out.push({ index: idx, len: m[0].length, deg });
  }
  for (const f of FULL_FLEX) {
    if (f.joint !== joint || f.deg <= limit) continue;
    const m = f.re.exec(src);
    if (m && !negatedBefore(src, m.index)) out.push({ index: m.index, len: m[0].length, deg: f.deg });
  }
  return out;
}
//  **اليدُ تساعد القدمَ أو تدفعها** (البطاقاتُ ١٢٣ و٧٥ و٦٥ في واقعة ٣٢٩٠): فعلُ مساعدةٍ أو مقاومةٍ أو إمساكٍ قبل اليد بثلاث كلماتٍ على الأكثر، أو اليدُ بحرف ملامسةٍ
//  قبل ما تحت الركبة — في بندٍ يخصّ القدمَ أو الكاحل أو الساق. «حرّك اليد» وحدها في تمرين الرسغ ليست مدّاً إلى القدم، ولا يدُ المعالج على قدم المريض،
//  ولا تمرينٌ للمرفق أو الكتف يُثبَّت فيه المطّاطُ تحت القدم.
const HAND_ASSIST = new RegExp(`${w("مساعده|بمساعده|يساعد|تساعد|ساعد|ضد|دفع|ادفع|يدفع|اسحب|يسحب|سحب|امسك|يمسك|مسك|بقبضه|شد|يشد")}\\s+(?:\\S+\\s+){0,2}${HAND}`);
const HAND_CONTACT = new RegExp(`${HAND}\\s+(?:\\S+\\s+){0,1}(?:على|تحت|حول|خلف|الى|نحو|عند|فوق)\\s+(?:\\S+\\s+){0,1}${BELOW_KNEE}`);
const EN_HAND_ASSIST = /\b((assist(ed|ing)?|help(ed|ing)?|push(ing)?|pull(ing)?|hold(ing)?|grab(bing)?|press(ing)?)( it| the foot| your foot)? (with|using|against) (your |the |his |her )?hands?|against (your |the )?hands?|hands? (on|under|around|behind|to|against) (the |your )?(foot|feet|toes?|ankles?|shins?))\b/i;
/** يدُ المعالج لا يدُ المريض («يضع المعالجُ يدَه على القدم» · "the therapist places hands on the foot"). */
const THERAPIST_HAND = /(?:المعالج|المعالجه|المساعد|therapist|clinician|physio)\S*\s+(?:\S+\s+){0,2}?(?:يضع|تضع|يمسك|تمسك|يثبت|تثبت|places?|puts?|holds?|keeps?)?\s*(?:\S+\s+){0,1}?(?:يد|يده|يديه|يدها|hands?|his hands?|her hands?)/i;
/** تمرينٌ للطرف العلويّ (المرفق والكتف والرسغ) — اليدُ فيه تمسك المطّاط أو الأداة لا القدم. */
const UPPER_LIMB = /(?:مرفق|ذراع|كتف|عضله الذراع|elbow|biceps|triceps|shoulder|forearm|wrist)/i;
/** قيدٌ في الجملة نفسِها يجعل المشيَ متوافقاً مع قيد التحمّل («المشي بالعكازين دون تحميل على الساق المصابة» · "NWB gait with crutches"). */
const WB_QUALIFIER = /(?:(?:بدون|بلا|دون|عدم|من غير) (?:ال)?تحميل|\bnwb\b|non[- ]?weight[- ]?bearing|\b(?:ttwb|tdwb)\b|toe[- ]?touch|باللمس|without (?:putting |bearing )?weight)/i;
const PARTIAL_QUALIFIER = /(?:\bpwb\b|partial weight|تحميل جزئي|بالعكاز|بالعكازين|crutch|walker|مشايه)/i;

/** القيدُ ⟵ ما يمنعه من المتطلّبات. (والحدُّ الرقميّ: الحركاتُ التي تحتاج أكثرَ منه — `IMPLIED_DEG` — والزاويةُ المكتوبة.) */
const BLOCKS: Record<ConstraintKey, readonly ReqKind[]> = {
  no_trunk_flexion: ["flexion"],
  no_trunk_twist: ["twist"],
  no_lifting: ["lift"],
  non_weight_bearing: ["standing", "impact"],
  touch_weight_bearing: ["standing", "impact"],
  partial_weight_bearing: ["impact"],
  no_kneeling: ["kneeling"],
  no_deep_squat: ["deep_squat"],
  no_floor_prayer: ["floor_prayer", "kneeling", "deep_squat"],
  knee_flexion_limit: [],
  hip_flexion_limit: [],
  no_loaded_knee_flexion: ["loaded_knee_flexion", "kneeling", "deep_squat", "floor_prayer"],
  no_hip_internal_rotation: ["hip_ir"],
  no_hip_external_rotation: ["hip_er"],
  shoulder_passive_only: ["shoulder_active"],
};
/** المتطلّباتُ التي يمنعها قيدٌ — والحدُّ الرقميّ يمنع ما تزيد زاويتُه اللازمة عليه. */
function reqsBlockedBy(c: ExamConstraint): ReqKind[] {
  if (c.limitDeg == null || !c.joint) return BLOCKS[c.key].slice();
  return (Object.keys(IMPLIED_DEG) as (keyof typeof IMPLIED_DEG)[]).filter((r) => { const d = IMPLIED_DEG[r][c.joint!]; return d !== null && d > c.limitDeg!; });
}
/** الأجهزةُ التي تحمّل الساقَ بطبيعتها. */
export const WEIGHT_BEARING_DEVICES: ReadonlySet<string> = new Set(["robotik"]);

/** نفيٌ قريبٌ قبل المتطلَّب («بلا انحناء» «دون ثني الجذع» «avoid bending» «do not lift») — لا يُحسب. */
//  و«بدل» (Q8 — §4.iq): «الصلاةُ على الكرسيّ بدل السجود» · "instead of kneeling".
const NEG_BEFORE = /(?:^|[\s،,.;:(])(?:و?لا|بلا|بدون|دون|من غير|عدم|تجنب|تجنبي|ابتعد عن|ممنوع|يمنع|بدل|بدلا من|بدلا عن|عوضا عن|no|not|avoid|without|never|don't|do not|instead of|rather than)\s+(?:\S+\s+){0,1}$/i;
/** **إذنٌ لا نفي** («لا بأس بالانحناء» · «لا مانع من» · "no problem" · "don't hesitate to") — ما بعده مطلوبٌ لا ممنوع. */
const PERMISSIVE = /(?:^|[\s،,.;:(])(?:و?لا (?:باس|مانع|مشكله|حرج|خوف)|ما (?:بيها|فيها) (?:شي|مشكله)|no (?:problem|worries|need to (?:worry|fear|avoid))|not afraid|don't hesitate|do not hesitate|nothing wrong)\s/i;
function negatedBefore(t: string, index: number): boolean {
  const before = t.slice(Math.max(0, index - 40), index);
  const clause = before.split(/[.!؟?\n؛;،]/).pop() ?? "";
  if (PERMISSIVE.test(` ${clause}`)) return false;
  return NEG_BEFORE.test(clause);
}
/** الجملةُ حول الموضع (بين نقطتين أو سطرين — والفاصلةُ لا تقطعها). */
function sentenceAround(t: string, from: number, to: number): string {
  const a = Math.max(t.lastIndexOf(".", from), t.lastIndexOf("\n", from), t.lastIndexOf("؛", from), t.lastIndexOf("!", from), t.lastIndexOf("؟", from));
  const ends = [".", "\n", "؛", "!", "؟"].map((c) => t.indexOf(c, to)).filter((i) => i >= 0);
  return t.slice(a + 1, ends.length ? Math.min(...ends) : t.length);
}
/** حدّا الجملة للزاوية — والنقطةُ بين رقمين كسرٌ عشريّ لا نهايةُ جملة. */
function sentenceBounds(t: string, from: number, to: number): { a: number; b: number } {
  const isEnd = (i: number) => t[i] !== "." || !(/\d/.test(t[i - 1] ?? "") && /\d/.test(t[i + 1] ?? ""));
  let a = -1;
  for (let i = Math.min(from, t.length - 1); i >= 0; i--) if (".\n؛!؟".includes(t[i]) && isEnd(i)) { a = i; break; }
  let b = t.length;
  for (let i = to; i < t.length; i++) if (".\n؛!؟".includes(t[i]) && isEnd(i)) { b = i; break; }
  return { a: a + 1, b };
}

export interface ItemPart { field: string; labelAr: string; text: string | null | undefined }
/** قيدٌ واحد لكلّ مفتاح — والحدُّ الرقميّ أضيقُه (اتّحادُ معاينتين قد يحمل حدّين). */
export function uniqueConstraints(constraints: readonly ExamConstraint[]): ExamConstraint[] {
  const out = new Map<ConstraintKey, ExamConstraint>();
  for (const c of constraints) {
    const prev = out.get(c.key);
    if (!prev || (c.limitDeg != null && (prev.limitDeg == null || c.limitDeg < prev.limitDeg))) out.set(c.key, c);
  }
  return Array.from(out.values());
}
export interface RequirementHit { constraint: ConstraintKey; field: string; fieldLabelAr: string; term: string; excerpt: string }
/** التطبيعُ مع خريطة المواضع — فيُقتطف النصُّ الأصليّ (بتشكيله وهمزاته) لا المطبَّع. */
function normWithMap(raw: string): { t: string; map: number[] } {
  let t = ""; const map: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const n = /\s/.test(raw[i]) ? " " : normalizeArabicForSearch(raw[i]);
    if (n === " " && t.endsWith(" ")) continue;
    for (const ch of n) { t += ch; map.push(i); }
  }
  return { t, map };
}
function excerptAt(raw: string, from: number, to: number): string {
  const a = Math.max(0, from - 40), b = Math.min(raw.length, to + 40);
  return `${a > 0 ? "…" : ""}${raw.slice(a, b).trim()}${b < raw.length ? "…" : ""}`;
}
/**
 * **ما يطلبه البند ممّا تمنعه القيود** — كلُّ نصٍّ من نصوصه وحده، والنفيُ القريبُ لا يُحسب.
 * واليدُ مع القدم في البند نفسِه (لا في الجملة وحدها: «بمساعدة المعالج أو باليد» في بطاقة «رفع مقدّمة القدم») مدٌّ لليد إلى ما تحت الركبة.
 */
export function itemRequirementHits(parts: readonly ItemPart[], constraints: readonly ExamConstraint[], opts: { fallbackJoint?: FlexionJoint | null } = {}): RequirementHit[] {
  const hits: RequirementHit[] = [];
  const uniq = uniqueConstraints(constraints);
  const keys = new Set(uniq.map((c) => c.key));
  if (!keys.size) return hits;
  const byKey = new Map(uniq.map((c) => [c.key, c]));
  const all = parts.map((p) => (p.text ?? "")).join(" \n ");
  const allNorm = norm(all);
  const itemTouchesFoot = new RegExp(BELOW_KNEE).test(allNorm) || EN_BELOW_KNEE.test(all);
  for (const p of parts) {
    const raw = (p.text ?? "").trim();
    if (!raw) continue;
    const { t, map } = normWithMap(raw);
    const at = (i: number) => map[Math.min(i, map.length - 1)] ?? 0;
    const cut = (i: number, n: number) => excerptAt(raw, at(i), at(Math.max(i, i + n - 1)) + 1);
    for (const key of Array.from(keys)) {
      const con = byKey.get(key)!;
      //  Q8 (§4.iq) — الحدُّ الرقميّ: الزاويةُ المكتوبة لمفصله فوق الحدّ مخالفة.
      if (con.limitDeg != null && con.joint) {
        for (const h of angleHits(t, con.joint, con.limitDeg, opts.fallbackJoint ?? null).slice(0, 1)) {
          hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: `${con.joint === "knee" ? "ثنيُ الركبة" : "ثنيُ الورك"} ${h.deg}° فوق الحدّ ${con.limitDeg}°`, excerpt: cut(h.index, h.len) });
        }
      }
      for (const req of reqsBlockedBy(con)) {
        for (const pat of REQ_PATTERNS[req]) {
          const re = new RegExp(pat.re.source, pat.re.flags.includes("g") ? pat.re.flags : `${pat.re.flags}g`);
          for (const m of Array.from(t.matchAll(re))) {
            if (negatedBefore(t, m.index ?? 0)) continue;
            //  قيدُ التحمّل: المشيُ «دون تحميل» أو «باللمس» في الجملة نفسِها متوافق (والجزئيُّ بالعكّاز لقيد الجزئيّ).
            if (req === "standing") {
              const sent = sentenceAround(t, m.index ?? 0, (m.index ?? 0) + m[0].length);
              if (WB_QUALIFIER.test(sent) || (key === "partial_weight_bearing" && PARTIAL_QUALIFIER.test(sent))) continue;
            }
            hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: pat.label, excerpt: cut(m.index ?? 0, m[0].length) });
            break;
          }
        }
      }
      if (key === "no_trunk_flexion" && itemTouchesFoot) {
        //  يدُ المريض وحدها، وفي بندٍ ليس للطرف العلويّ: يدُ المعالج على القدم متوافقة، والمطّاطُ تحت القدم لتمرين المرفق متوافق.
        const handOk = (txt: string, idx: number, len: number) => {
          const sent = sentenceAround(txt, idx, idx + len);
          const th = THERAPIST_HAND.exec(sent);
          const handInSent = idx - (txt.indexOf(sent) >= 0 ? txt.indexOf(sent) : 0);
          if (th && th.index <= handInSent + len && th.index + th[0].length >= handInSent) return true;
          return UPPER_LIMB.test(sent);
        };
        for (const re of [HAND_ASSIST, HAND_CONTACT]) {
          let found = false;
          for (const m of Array.from(t.matchAll(new RegExp(re.source, "g")))) {
            if (negatedBefore(t, m.index ?? 0) || handOk(t, m.index ?? 0, m[0].length)) continue;
            hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: "مساعدةُ اليد للقدم (مدُّ اليد إلى ما تحت الركبة)", excerpt: cut(m.index ?? 0, m[0].length) });
            found = true; break;
          }
          if (found) break;
        }
        const low = raw.toLowerCase();
        for (const e of Array.from(raw.matchAll(new RegExp(EN_HAND_ASSIST.source, "gi")))) {
          if (negatedBefore(low, e.index ?? 0) || handOk(low, e.index ?? 0, e[0].length)) continue;
          hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: "hand assisting the foot", excerpt: excerptAt(raw, e.index ?? 0, (e.index ?? 0) + e[0].length) });
          break;
        }
      }
    }
  }
  //  البندُ الواحد بقيدٍ واحد وحقلٍ واحد مرّةً.
  const seen = new Set<string>();
  return hits.filter((h) => { const k = `${h.constraint}|${h.field}|${h.term}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ══ الحكمُ على الخطّة كلّها ════════════════════════════════════════════════════════════════════════════
/** نصوصُ البطاقة من المكتبة — يحمّلها الخادمُ لكلّ بطاقةٍ في الخطّة. */
export interface ConstraintCardTexts {
  nameAr: string | null; nameEn: string | null; startPosition: string | null; startPositionEn: string | null; steps: string | null; stepsEn: string | null;
  cues: string | null; cuesEn: string | null; easier: string | null; easierEn: string | null; harder: string | null; harderEn: string | null;
  equipment: string | null; equipmentEn: string | null; doseNote: string | null; doseNoteEn: string | null;
  stopIf?: string | null; stopIfEn?: string | null;
  /** Q8 (§4.iq) — منطقةُ البطاقة ووسومُها المنظّمة (`movement_tags`). */
  region?: string | null; movementTags?: readonly string[] | null;
}
/** ما يحتاجه الحكمُ من اللقطة — بنيةٌ دنيا لا تستورد `physio_plan_versions` (يستورد هذا الملفّ). */
export interface ConstraintSnapshotView {
  devices: readonly { deviceCode: string; variantKey?: string | null; nameAr: string; parameters?: string | null; parametersEn?: string | null; note?: string | null; noteEn?: string | null; reasonAr?: string | null }[];
  phases: readonly { position: number; nameAr: string; education: string | null; educationEn: string | null; notes: string | null; notesEn: string | null;
    /** سليم Q7 — أوّلُ جلسةٍ في المرحلة: بدايتُها الممكنة للقيد ذي النهاية (`ConstraintTiming`). */
    sessionFrom?: number | null;
    exercises: readonly { exerciseId: number; nameAr: string; nameEn: string; doseNote: string | null; doseNoteEn: string | null; note: string | null; noteEn: string | null;
      adaptedAr?: string | null; card: { steps: string | null; stepsEn: string | null; stopIf?: string | null; stopIfEn?: string | null } | null }[] }[];
  texts: { homeProgramAr: string | null; homeProgramEn: string | null };
  constraintReviews?: readonly ConstraintReview[];
}
export interface ConstraintReview { target: string; fingerprint: string; byName: string | null; at: string; noteAr: string | null }
export interface ConstraintFinding {
  target: string; itemLabelAr: string; kind: "violation" | "unverified";
  constraints: ConstraintKey[]; hits: RequirementHit[]; fingerprint: string;
  reasonAr: string; fixAr: string;
}
export interface ConstraintVerdict { constraints: ExamConstraint[]; findings: ConstraintFinding[]; reviewedTargets: string[] }

/** بصمةٌ ثابتة صغيرة (بلا مكتبة تشفير — تعمل في المتصفّح والخادم): تتغيّر بأيّ تغييرٍ في نصّ البند أو قيوده. */
export function stableFingerprint(v: unknown): string {
  const s = JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.keys(x).sort().reduce((o: any, k) => { o[k] = (x as any)[k]; return o; }, {}) : x));
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export const exerciseTarget = (phase: number, exerciseId: number) => `exercise:${phase}:${exerciseId}`;
export const HOME_TARGET = "texts:home_program";
export const phaseTextTarget = (phase: number) => `phase_text:${phase}`;
/** §4.is — **بالسطر** (`snapLineKey`): الرمزُ للسطر الوحيد، و`code#variant` لاستعمال الجهاز — فاستعمالان لا يتشاركان هدفاً. */
export const deviceTarget = (lineKey: string) => `device:${lineKey}`;

interface CheckedItem {
  target: string; labelAr: string; parts: ItemPart[]; freeText: boolean;
  /** Q8 (§4.iq): منطقةُ البطاقة (مجهولةٌ ⟵ تخصّ الطرفَ السفليّ احتياطاً) ووسومُها، وهل نصُّها معدَّل، ومفصلُ الزاوية بلا ذكر مفصل، والجهاز. */
  region?: string | null; tags?: readonly string[]; adapted?: boolean; fallbackJoint?: FlexionJoint | null; deviceCode?: string;
  /** سليم Q7 — أوّلُ جلسةٍ في مرحلة البند (`undefined` ⟵ ليس في مرحلة: البرنامجُ المنزليّ والأجهزة — من بداية الخطّة). */
  sessionFrom?: number | null;
}
function itemsOf(s: ConstraintSnapshotView, cards: ReadonlyMap<number, ConstraintCardTexts>): CheckedItem[] {
  const out: CheckedItem[] = [];
  for (const ph of s.phases) {
    for (const x of ph.exercises) {
      const c = cards.get(x.exerciseId) ?? null;
      const adapted = x.adaptedAr && x.adaptedAr.trim() ? x.adaptedAr.trim() : null;
      //  النصُّ المعدَّل يحلّ محلَّ تعليمات البطاقة كلِّها (الوضعيةُ والخطواتُ والتلميحاتُ والأسهلُ والأصعب) — وهو ما يُطبع للمعالج.
      const instr: ItemPart[] = adapted
        ? [{ field: "adapted", labelAr: "التعليماتُ المعدَّلة", text: adapted }]
        : [
          { field: "startPosition", labelAr: "وضعيةُ البدء", text: c?.startPosition }, { field: "startPositionEn", labelAr: "وضعيةُ البدء (إنكليزية)", text: c?.startPositionEn },
          { field: "steps", labelAr: "الخطوات", text: c?.steps ?? x.card?.steps }, { field: "stepsEn", labelAr: "الخطوات (إنكليزية)", text: c?.stepsEn ?? x.card?.stepsEn },
          { field: "cues", labelAr: "التلميحات", text: c?.cues }, { field: "cuesEn", labelAr: "التلميحات (إنكليزية)", text: c?.cuesEn },
          { field: "easier", labelAr: "الأسهل (البديل)", text: c?.easier }, { field: "easierEn", labelAr: "الأسهل (إنكليزية)", text: c?.easierEn },
          { field: "harder", labelAr: "الأصعب (التدرّج)", text: c?.harder }, { field: "harderEn", labelAr: "الأصعب (إنكليزية)", text: c?.harderEn },
          //  نصُّ البطاقة المحفوظ في النسخة (ما تطبعه ورقةُ المنفّذ) إن خالف نصَّ المكتبة الآن — يُفحص الاثنان.
          ...(c && x.card && (x.card.steps ?? "") !== (c.steps ?? "") ? [{ field: "stepsVersion", labelAr: "الخطوات (كما في النسخة)", text: x.card.steps }] : []),
          ...(c && x.card && (x.card.stepsEn ?? "") !== (c.stepsEn ?? "") ? [{ field: "stepsVersionEn", labelAr: "الخطوات (كما في النسخة، إنكليزية)", text: x.card.stepsEn }] : []),
        ];
      const region = c ? (c.region ?? null) : null;
      out.push({
        target: exerciseTarget(ph.position, x.exerciseId), labelAr: `${ph.nameAr} — ${x.nameAr}`, freeText: false,
        sessionFrom: ph.sessionFrom ?? null,
        region: c ? region : undefined, tags: c?.movementTags ?? [], adapted: Boolean(adapted),
        fallbackJoint: region === "knee" ? "knee" : region === "hip" ? "hip" : null,
        parts: [
          { field: "name", labelAr: "اسمُ التمرين", text: x.nameAr }, { field: "nameEn", labelAr: "اسمُ التمرين (إنكليزية)", text: x.nameEn },
          ...instr,
          { field: "equipment", labelAr: "الأداة", text: c?.equipment }, { field: "equipmentEn", labelAr: "الأداة (إنكليزية)", text: c?.equipmentEn },
          { field: "doseNote", labelAr: "ملاحظةُ الجرعة", text: x.doseNote ?? c?.doseNote }, { field: "doseNoteEn", labelAr: "ملاحظةُ الجرعة (إنكليزية)", text: x.doseNoteEn ?? c?.doseNoteEn },
          { field: "note", labelAr: "ملاحظةُ البند", text: x.note }, { field: "noteEn", labelAr: "ملاحظةُ البند (إنكليزية)", text: x.noteEn },
          //  «توقّف إذا» يُطبع في ورقة البيت — يُفحص (من المكتبة ومن النسخة).
          { field: "stopIf", labelAr: "توقّف إذا", text: c?.stopIf ?? x.card?.stopIf }, { field: "stopIfEn", labelAr: "توقّف إذا (إنكليزية)", text: c?.stopIfEn ?? x.card?.stopIfEn },
        ],
      });
    }
    const phaseParts: ItemPart[] = [
      { field: "education", labelAr: "تعليمُ المرحلة", text: ph.education }, { field: "educationEn", labelAr: "تعليمُ المرحلة (إنكليزية)", text: ph.educationEn },
      { field: "notes", labelAr: "ملاحظاتُ المرحلة", text: ph.notes }, { field: "notesEn", labelAr: "ملاحظاتُ المرحلة (إنكليزية)", text: ph.notesEn },
    ];
    if (phaseParts.some((p) => p.text && p.text.trim())) out.push({ target: phaseTextTarget(ph.position), labelAr: `${ph.nameAr} — التعليمُ والملاحظات`, parts: phaseParts, freeText: true, sessionFrom: ph.sessionFrom ?? null });
  }
  //  الأجهزةُ بنصوصها (الإعداداتُ والملاحظةُ والسبب) — وضعيةُ الجلسة قد تُكتب فيها («واقفاً منحنياً على الطاولة»).
  for (const d of s.devices) {
    out.push({ target: deviceTarget(snapLineKey(d)), labelAr: d.nameAr, freeText: true, deviceCode: d.deviceCode,
      //  جهازُ التحريك المستمرّ يثني الركبةَ أو الوركَ نفسَه — زاويتُه بلا ذكر مفصل للركبة.
      fallbackJoint: d.deviceCode === "cpm" ? "knee" : null, parts: [
      { field: "deviceName", labelAr: "الجهاز", text: d.nameAr }, { field: "parameters", labelAr: "الإعدادات", text: d.parameters }, { field: "parametersEn", labelAr: "الإعدادات (إنكليزية)", text: d.parametersEn },
      { field: "deviceNote", labelAr: "ملاحظةُ الجهاز", text: d.note }, { field: "deviceNoteEn", labelAr: "ملاحظةُ الجهاز (إنكليزية)", text: d.noteEn }, { field: "reasonAr", labelAr: "سببُ الجهاز", text: d.reasonAr }] });
  }
  if ((s.texts.homeProgramAr ?? "").trim() || (s.texts.homeProgramEn ?? "").trim()) {
    out.push({ target: HOME_TARGET, labelAr: "البرنامجُ المنزليّ", freeText: true, parts: [
      { field: "homeProgramAr", labelAr: "البرنامجُ المنزليّ", text: s.texts.homeProgramAr }, { field: "homeProgramEn", labelAr: "البرنامجُ المنزليّ (إنكليزية)", text: s.texts.homeProgramEn }] });
  }
  return out;
}

/**
 * سليم Q7 (§4.iq) — **متى قد يقع البند**: القيدُ الافتراضيّ ذو النهاية (`untilDate`) يحكم البندَ إن أمكن أن يُنفَّذ قبلها. ولا تعرف الخطّةُ تاريخَ
 * كلّ جلسة، فالبدايةُ الممكنة للمرحلة أبكرُ ما يمكن: من يوم الخطّة (`asOf`، أو بدايتها إن كانت بعده) **بجلسةٍ في اليوم على الأكثر** بعد ما نُفّذ
 * (`sessionsDone`). والبرنامجُ المنزليّ والأجهزةُ من بداية الخطّة. فالمرحلةُ التي تبدأ بعد النهاية يقيناً حرّةٌ منه، وما قد يقع داخلها مقيَّد.
 */
export interface ConstraintTiming { asOf?: string; startDay?: string | null; sessionsDone?: number }
export function itemEarliestDay(sessionFrom: number | null | undefined, t: ConstraintTiming = {}): string {
  const asOf = t.asOf ?? baghdadTodayYmd();
  const base = t.startDay && t.startDay > asOf ? t.startDay : asOf;
  const gap = typeof sessionFrom === "number" && sessionFrom > 1 ? Math.max(0, sessionFrom - 1 - Math.max(0, t.sessionsDone ?? 0)) : 0;
  return addDaysYmd(base, gap);
}
/** القيودُ التي تحكم بنداً يبدأ في `day` — قيدُ المعاينة دائماً، والافتراضيُّ ما لم تنتهِ مدّتُه قبل ذلك اليوم. */
export const constraintsAt = (constraints: readonly ExamConstraint[], day: string) => constraints.filter((c) => !c.untilDate || day < c.untilDate);

/**
 * **الحكم** — لكلّ بند: مخالفةٌ (مانعةٌ لا تُراجَع) أو «لم يُتحقَّق من توافقه» (مانعةٌ حتى يراجعها المعتمِد ببصمتها) أو متوافق.
 * والتمارينُ التي لا قيدَ يخصّها (لا قيود) لا تُحكم. والأجهزةُ: روبوتُ المشي ضدّ قيود التحمّل مخالفةٌ دائماً.
 * سليم Q7 — القيدُ الافتراضيّ ذو النهاية يحكم البنودَ التي قد تقع قبلها وحدها (`timing` — `itemEarliestDay`)، ويُقال ذلك في السبب.
 */
export function constraintVerdict(s: ConstraintSnapshotView, constraints: readonly ExamConstraint[], cards: ReadonlyMap<number, ConstraintCardTexts>,
  timing: ConstraintTiming = {}): ConstraintVerdict {
  const findings: ConstraintFinding[] = [];
  const reviewed: string[] = [];
  if (!constraints.length) return { constraints: [], findings, reviewedTargets: reviewed };
  const reviews = new Map((s.constraintReviews ?? []).map((r) => [r.target, r]));
  for (const it of itemsOf(s, cards)) {
    const day = itemEarliestDay(it.sessionFrom, timing);
    const uniq = uniqueConstraints(constraintsAt(constraints, day));
    if (!uniq.length) continue;
    const keyList = uniq.map((c) => c.key).sort();
    //  البصمةُ بالحدّ (Q8 — §4.iq): تغييرُ «أقصى ثنيٍ مسموح» يُسقط المراجعة — وبصمةُ القيود القديمة (بلا حدّ) كما كانت.
    const keys = uniq.map((c) => (c.limitDeg != null ? `${c.key}:${c.limitDeg}` : c.key)).sort();
    const labelOf = new Map(uniq.map((c) => [c.key, c.labelAr]));
    const labels = (ks: readonly ConstraintKey[]) => ks.map((k) => labelOf.get(k) ?? CONSTRAINT_LABELS[k]).join("؛ ");
    //  سليم Q7 — القيدُ ذو النهاية يُقال إنّ البندَ قد يقع قبلها (بافتراض جلسةٍ في اليوم على الأكثر).
    const timed = (ks: readonly ConstraintKey[]) => {
      const t = uniq.filter((c) => ks.includes(c.key) && c.untilDate);
      return t.length ? ` — ${it.sessionFrom != null ? "هذه المرحلة" : "هذا البند"} قد ${it.sessionFrom != null ? "تبدأ" : "يُنفَّذ"} في ${day} قبل نهاية القيد (${t.map((c) => c.untilDate).join("، ")}) بجلسةٍ في اليوم على الأكثر` : "";
    };
    const shoulderRelevant = relevantToShoulder(it);
    const lowerRegion = it.region === undefined || it.region === null || RELEVANT_REGIONS.has(it.region);
    const textHits = itemRequirementHits(it.parts, uniq, { fallbackJoint: it.fallbackJoint ?? null })
      //  حركةُ الكتف الفاعلة تُحسب في بند الكتف وحده، ودورانُ الورك في بطاقةٍ للطرف السفليّ أو الجسم (لا «دوران خارجي» للكتف).
      .filter((h) => (!SHOULDER_KEYS.has(h.constraint) || shoulderRelevant) && (!HIP_ROTATION_KEYS.has(h.constraint) || lowerRegion));
    //  وسومُ البطاقة مخالفةٌ — إلّا مع تعليماتٍ معدَّلة: البطاقةُ تتطلّب الحركة، والنصُّ المعدَّل يُراجَع (لا يمرّ متوافقاً).
    const tagHits = tagRequirementHits(it.tags, uniq);
    const hits = it.adapted ? textHits : [...textHits, ...tagHits];
    const fingerprint = stableFingerprint({ keys, parts: it.parts.map((p) => [p.field, (p.text ?? "").trim()]) });
    if (hits.length) {
      const ks = Array.from(new Set(hits.map((h) => h.constraint)));
      findings.push({ target: it.target, itemLabelAr: it.labelAr, kind: "violation", constraints: ks, hits, fingerprint,
        reasonAr: `«${it.labelAr}» يخالف قيداً صريحاً في المعاينة (${labels(ks)})${timed(ks)}: ${hits.map((h) => `${h.fieldLabelAr} — ${h.term}: «${h.excerpt}»`).join("؛ ")}`,
        fixAr: it.target.startsWith("device:")
          ? "أزل الجهازَ من الخطّة — ثمّ يُعاد الفحص"
          : it.freeText
          ? "عدّل النصَّ فيُزال منه ما يخالف القيد، ثمّ يُعاد الفحص"
          : "أزل التمرين، أو اكتب تعليماتٍ معدَّلة تحلّ محلَّ تعليمات البطاقة بلا ما يخالف القيد (مثل «يساعد المعالجُ وحده — لا تمتدّ يدُ المريض إلى قدمه»)، أو استبدله ببطاقةٍ متوافقة — ولا يرفع المنعَ إقرارٌ ولا مراجعة" });
      continue;
    }
    //  Q8 (§4.iq) — القيودُ الجديدة تخصّ الطرفَ السفليّ: «لم يُتحقَّق» لها في بندٍ يخصّه وحده (`relevantToLowerLimb`)؛ والقديمةُ لكلّ بند كما كانت.
    //  سليم Q7 — وقيدُ الكتف في بند الكتف وحده، والسلبيُّ والبندوليّ فيه متوافق (`SHOULDER_PASSIVE`).
    const passive = shoulderRelevant && it.parts.some((p) => SHOULDER_PASSIVE.test(norm(p.text ?? "")));
    const relevant = keyList.filter((k) => SHOULDER_KEYS.has(k) ? shoulderRelevant && !passive
      : !LOWER_LIMB_KEYS.has(k) || (it.adapted && tagHits.length > 0) || relevantToLowerLimb(it));
    if (!relevant.length) continue;
    const r = reviews.get(it.target);
    if (r && r.fingerprint === fingerprint) { reviewed.push(it.target); continue; }
    findings.push({ target: it.target, itemLabelAr: it.labelAr, kind: "unverified", constraints: relevant, hits: [], fingerprint,
      reasonAr: `«${it.labelAr}»: لم يُتحقَّق من توافقه مع قيود المعاينة (${labels(relevant)})${timed(relevant)}${r ? " — تغيّر بعد مراجعته فسقطت المراجعة" : ""}`,
      fixAr: "راجِع نصَّه كاملاً: إن كان متوافقاً فعلِّمه «راجعتُه: متوافق»، وإلّا فأزله أو عدّله" });
  }
  const atStart = uniqueConstraints(constraintsAt(constraints, itemEarliestDay(null, timing)));
  const startKeys = atStart.map((c) => (c.limitDeg != null ? `${c.key}:${c.limitDeg}` : c.key)).sort();
  const startLabel = new Map(atStart.map((c) => [c.key, c.labelAr]));
  const wbKeys = atStart.map((c) => c.key).sort().filter((k) => k === "non_weight_bearing" || k === "touch_weight_bearing");
  if (wbKeys.length) {
    for (const d of s.devices) {
      if (!WEIGHT_BEARING_DEVICES.has(d.deviceCode)) continue;
      //  الروبوتُ مخالفةٌ دائماً — تحلّ محلَّ «لم يُتحقَّق» لبنده.
      for (let i = findings.length - 1; i >= 0; i--) if (findings[i].target === deviceTarget(snapLineKey(d))) findings.splice(i, 1);
      findings.push({ target: deviceTarget(snapLineKey(d)), itemLabelAr: d.nameAr, kind: "violation", constraints: wbKeys, hits: [], fingerprint: stableFingerprint({ keys: startKeys, d: d.deviceCode }),
        reasonAr: `«${d.nameAr}» يحمّل الساقَ وقيدُ المعاينة: ${wbKeys.map((k) => startLabel.get(k) ?? CONSTRAINT_LABELS[k]).join("؛ ")}`, fixAr: "أزل الجهازَ من الخطّة" });
    }
  }
  return { constraints: constraints.slice(), findings, reviewedTargets: reviewed };
}

/** مرحلةُ البند من هدفه (`exercise:<مرحلة>:<رقم>` · `phase_text:<مرحلة>`) — والأجهزةُ والبرنامجُ المنزليّ بلا مرحلة. */
export function phaseOfTarget(target: string): number | null {
  const m = /^(?:exercise|phase_text):(\d+)/.exec(target);
  return m ? Number(m[1]) : null;
}

/**
 * §4.iq (مراجعةٌ مستقلّة، البند ٠) — **مرحلةٌ أعفاها تقديرُ الزمن وحده** من قيدٍ افتراضيّ ذي نهاية: لو بدأت يومَ بداية الخطّة لخالفته، وأعفاها
 * أنّ «جلسةً في اليوم على الأكثر» تبلغها بعد نهايته. فتُعلَّم في الورقة والخطّة بأبكر يومٍ يُسمح فيه بها (`notBefore` = أبعدُ نهايةٍ بين قيودها)،
 * والتنفيذُ يمنعها قبله (`postOpSessionBlock`).
 */
export interface PhaseNotBefore { position: number; notBefore: string; labelsAr: string[] }
export function timingExemptPhases(s: ConstraintSnapshotView, constraints: readonly ExamConstraint[], cards: ReadonlyMap<number, ConstraintCardTexts>,
  timing: ConstraintTiming = {}): PhaseNotBefore[] {
  const base = itemEarliestDay(null, timing);
  const timed = constraints.filter((c) => c.untilDate && base < c.untilDate);
  if (!timed.length) return [];
  const normal = new Set(constraintVerdict(s, constraints, cards, timing).findings.filter((f) => f.kind === "violation").map((f) => f.target));
  //  كلُّ مرحلةٍ كأنّها تبدأ يومَ البداية — فما يخالف هنا ولا يخالف هناك أعفاه التقديرُ وحده.
  const flat: ConstraintSnapshotView = { ...s, phases: s.phases.map((ph) => ({ ...ph, sessionFrom: null })) };
  const out = new Map<number, { notBefore: string; labels: Set<string> }>();
  for (const f of constraintVerdict(flat, constraints, cards, timing).findings) {
    if (f.kind !== "violation" || normal.has(f.target)) continue;
    const pos = phaseOfTarget(f.target);
    if (pos == null) continue;
    const by = timed.filter((c) => f.constraints.includes(c.key));
    if (!by.length) continue;
    const e = out.get(pos) ?? { notBefore: "", labels: new Set<string>() };
    for (const c of by) { if (c.untilDate! > e.notBefore) e.notBefore = c.untilDate!; e.labels.add(c.labelAr); }
    out.set(pos, e);
  }
  return Array.from(out.entries()).sort((a, b) => a[0] - b[0]).map(([position, e]) => ({ position, notBefore: e.notBefore, labelsAr: Array.from(e.labels) }));
}

/**
 * §4.iq (مراجعةٌ مستقلّة، البند ٠) — **التنفيذُ يومَ الجلسة**: ما يُعلَّم «نُفّذ» في جلسةٍ بتاريخها لا يخالف قيداً صريحاً نافذاً في ذلك اليوم —
 * ولو أعفى تقديرُ الزمن مرحلتَه عند الاعتماد (مرحلةٌ اختارها المعالج، أو جلستان في يوم). المخالفةُ وحدها تمنع (لا «لم يُتحقَّق»).
 * و«تعليماتُ الجرّاح تسمح» ترفع القيدَ الافتراضيّ من أصله (`protocolDefaultConstraintsForCode`) فلا يصل هنا.
 * §4.iv (إعادةُ اختبار وكيل كروم) — **وقيودُ المعاينة الصريحة أيضاً** (`exam_field` · `exam_text`): كانت تُصفّى فلا يحكم التنفيذَ إلّا الافتراضيّ،
 * فتمرينُ ركوعٍ يُسجَّل «نُفّذ» تحت «لا ركوع» في المعاينة — في الخطّة اليدوية (لا بوّابةَ قيودٍ عند اعتمادها)، أو بعد معاينةٍ وُقّعت بعد الاعتماد،
 * أو بمرحلةٍ يختارها المعالج، أو بعد انتهاء القيد الافتراضيّ. فقيدُ المعاينة بلا نهاية يحكم كلَّ يوم، والافتراضيُّ حتى نهايته.
 */
export const POSTOP_RESTRICTION_IN_FORCE = "postop_restriction_in_force";
export function postOpSessionBlock(s: ConstraintSnapshotView, constraints: readonly ExamConstraint[], cards: ReadonlyMap<number, ConstraintCardTexts>,
  sessionDate: string): { findings: ConstraintFinding[]; textAr: string } | null {
  const inForce = constraintsAt(constraints, sessionDate);
  if (!inForce.length) return null;
  const flat: ConstraintSnapshotView = { ...s, phases: s.phases.map((ph) => ({ ...ph, sessionFrom: null })), constraintReviews: [] };
  const findings = constraintVerdict(flat, inForce, cards, { asOf: sessionDate }).findings.filter((f) => f.kind === "violation");
  if (!findings.length) return null;
  const lines = findings.map((f) => {
    const cs = uniqueByIdentity(inForce.filter((c) => f.constraints.includes(c.key)));
    const defaults = cs.filter((c) => c.source === "protocol_default");
    const exam = cs.filter((c) => c.source !== "protocol_default");
    const parts: string[] = [];
    if (defaults.length) parts.push(`قيدَ ما بعد العملية ${defaults.map((c) => `«${c.labelAr}»${c.untilDate ? ` — نافذٌ حتى ${c.untilDate} (يُرفع فيه)` : " — بلا نهاية حتى تُسجَّل تعليماتُ الجرّاح"}`).join("؛ ")}`);
    if (exam.length) parts.push(`قيدَ المعاينة ${exam.map((c) => `«${c.labelAr}»${c.evidenceAr ? ` (${c.evidenceAr})` : ""}`).join("؛ ")}`);
    return `«${f.itemLabelAr}» يخالف ${parts.join(" و")}`;
  });
  const hasDefault = findings.some((f) => inForce.some((c) => c.source === "protocol_default" && f.constraints.includes(c.key)));
  const hasExam = findings.some((f) => inForce.some((c) => c.source !== "protocol_default" && f.constraints.includes(c.key)));
  const remedies = ["علّمه «لم يُنفَّذ» بسببه", "أو اختر مرحلةً لا تخالفه"];
  if (hasDefault) remedies.push("أو سجّل تعليماتِ الجرّاح التي تسمح به في المعاينة");
  if (hasExam) remedies.push("أو عدّل القيدَ في معاينةٍ جديدة إن تغيّرت حالُ المريض");
  return { findings, textAr: `لا تُسجَّل الجلسةُ بتاريخ ${sessionDate}: ${lines.join(" · ")}. ${remedies.join("، ")}` };
}

// ══ سطورُ القيود لسياق Bionic AI (`server/physio_agent/context.ts` — `explicitMovementRestrictions`) ══
const GENERIC_RULE = "Every exercise text (start position, steps, cues, easier/harder variants, equipment, dose note), the home program and phase education must NOT require this. Replace or remove any card that does (e.g. hand assisting / reaching the foot under a no-bending restriction).";
const KEY_RULE_EN: Partial<Record<ConstraintKey, string>> = {
  no_kneeling: "No kneeling of any kind (kneeling, half-kneeling, tall kneeling, quadruped / hands-and-knees, getting down onto the knees).",
  no_deep_squat: "No deep squat, sitting on the heels, or squat toilet; a partial squat must state its depth.",
  no_floor_prayer: "No floor prayer: no prostration (sujood), no tashahhud sitting, no floor sitting, no getting down to or up from the floor. Prayer is on a chair.",
  //  سليم Q7 (§4.iq).
  no_loaded_knee_flexion: "No knee flexion under load: no squats of any depth, lunges, step-ups/downs, stair training, sit-to-stand, wall slides, leg press, kneeling or floor prayer. Non-weight-bearing knee flexion (sitting or lying) only within the surgeon's range.",
  no_hip_internal_rotation: "No hip internal rotation on the operated side and no crossing the legs (posterior hip precaution). Mild external rotation is not forbidden but needs caution.",
  no_hip_external_rotation: "No hip external rotation on the operated side: no clamshells, butterfly / figure-4, turning the knee or foot outward, or pivoting outward (anterior hip precaution).",
  shoulder_passive_only: "Operated shoulder: ONLY passive range of motion (moved by the therapist) and pendulum (Codman) exercises. No active, active-assisted (wand, pulley, wall walk), isometric or resisted shoulder movement. Elbow, wrist and hand exercises are allowed.",
};
/**
 * **سطرٌ لكلّ قيد** يُرسَل إلى كاتب الخطّة — المفتاحُ والمصدرُ والحدُّ وقاعدةٌ بالإنكليزية (والحدُّ الرقميّ بدرجاته). `floorPrayerHabit`
 * («يصلّي على الأرض أو يستعمل المرحاضَ العربيّ» في المعاينة) مع «لا صلاةَ على الأرض» يجعل الصلاةَ على الكرسيّ إلزاميةً في الخطّة.
 */
export function agentConstraintRuleLines(constraints: readonly ExamConstraint[], opts: { floorPrayerHabit?: boolean } = {}):
  { key: ConstraintKey; source: ExamConstraint["source"]; limitDeg?: number; untilDate?: string | null; rule: string }[] {
  //  سليم Q7 — القيدُ الافتراضيّ بعد العملية سطرٌ مستقلّ بنهايته (لا يُطوى مع قيد المعاينة بالمفتاح نفسِه: مدّتاهما مختلفتان).
  const fromExam = uniqueConstraints(constraints.filter((c) => c.source !== "protocol_default"));
  const defaults = uniqueByIdentity(constraints.filter((c) => c.source === "protocol_default"));
  return [...fromExam, ...defaults].map((c) => {
    const parts: string[] = [];
    if (c.source === "protocol_default") {
      parts.push(`Post-operative default restriction set by the clinic (${c.rule ?? c.key}; ${c.windowEn ?? "no end date"}).`
        + (c.untilDate
          ? ` It ends on ${c.untilDate}: it applies to every phase that may start before that date (count at most one session per day from today) — a phase that certainly starts on or after it is free of it.`
          : " It has no end date in this plan: it applies to every phase."));
    }
    if (c.limitDeg != null && c.joint) {
      const over = reqsBlockedBy(c).map((r) => ({ kneeling: "kneeling", deep_squat: "deep squat", floor_prayer: "floor prayer (prostration / floor sitting)" } as Record<string, string>)[r]).filter(Boolean);
      parts.push(`No exercise, position or device may take the ${c.joint} beyond ${c.limitDeg}° of flexion; write the allowed range on every ${c.joint} flexion exercise.`
        + (over.length ? ` Therefore no ${over.join(", ")}.` : ""));
    }
    const k = KEY_RULE_EN[c.key];
    if (k) parts.push(k);
    if (c.key === "no_floor_prayer" && opts.floorPrayerHabit) parts.push("The patient usually prays on the floor / uses a squat toilet: chair prayer and a raised toilet seat are mandatory and must be taught.");
    parts.push(GENERIC_RULE);
    return { key: c.key, source: c.source, ...(c.limitDeg != null ? { limitDeg: c.limitDeg } : {}), ...(c.source === "protocol_default" ? { untilDate: c.untilDate ?? null } : {}), rule: parts.join(" ") };
  });
}
/** قيدٌ واحد لكلّ هويّة (`constraintIdentity`). */
export function uniqueByIdentity(constraints: readonly ExamConstraint[]): ExamConstraint[] {
  const seen = new Set<string>();
  return constraints.filter((c) => { const k = constraintIdentity(c); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** المناطقُ التي تخصّ القيودَ الجديدة: الطرفُ السفليّ والجذعُ والجسمُ كلُّه (الحبو والسجود والقرفصاء تمرّ بها). */
const RELEVANT_REGIONS: ReadonlySet<string> = new Set(["knee", "hip", "ankle_foot", "lumbar", "thoracic", "whole_body"]);
/** نصٌّ حرّ يذكر الركبةَ أو الوركَ أو الأرضَ أو الصلاةَ أو الركوعَ أو القرفصاء — مطبَّعاً. */
const LOWER_LIMB_MENTION = /ركب|ورك|ارض|صلا|سجود|سجد|جثو|قرفص|حبو|مرحاض|\b(?:knees?|hips?|floor|ground|pray(?:er|ing)?|kneel\w*|squat\w*|prostrat\w*|quadruped)\b/i;
/**
 * §4.iq (البند ١ من المراجعة) — **نصٌّ حرّ يسمّي تمريناً أو وضعية** (البرنامجُ المنزليّ وتعليمُ المرحلة وملاحظاتُها): قد يصف حركةً للطرف السفليّ
 * باسمٍ لا تعرفه الأنماط («وضعيةُ الطفل» كانت كذلك) — فـ«لم يُتحقَّق» للقيود الجديدة، فشلاً مغلقاً. ونصٌّ لا يسمّي تمريناً (شرحُ الألم والمواعيد)
 * لا يُحسب، ولا نصوصُ الأجهزة (إعداداتٌ) إلّا إن ذكرت الطرفَ السفليّ كما كانت.
 */
const EXERCISE_MENTION = /تمرين|تمارين|تمرن|تمطيط|مط(?![\u0621-\u064A])|اطاله|وضعيه|تكرار|مرات|مجموع|ثبات|ثانيه|ثوان|\b(?:exercises?|stretch\w*|poses?|positions?|postures?|reps?|repetitions?|sets?|hold\w*|yoga|drills?|routine|seconds?|secs?)\b|(?:\d|[٠-٩])\s*(?:x|×)\s*(?:\d|[٠-٩])/i;
function relevantToLowerLimb(it: CheckedItem): boolean {
  if (it.tags?.length) return true;
  if (it.deviceCode === "cpm") return true;
  //  بطاقةٌ منطقتُها معروفة ⟵ بمنطقتها؛ ومجهولةٌ (لا بطاقة) ⟵ تخصّه احتياطاً.
  if (!it.freeText) return it.region === undefined || it.region === null || RELEVANT_REGIONS.has(it.region) || it.parts.some((p) => LOWER_LIMB_MENTION.test(norm(p.text ?? "")));
  const texts = it.parts.filter((p) => p.field !== "deviceName").map((p) => norm(p.text ?? ""));
  if (texts.some((t) => LOWER_LIMB_MENTION.test(t))) return true;
  return !it.deviceCode && texts.some((t) => EXERCISE_MENTION.test(t));
}

/** سليم Q7 — بندُ الكتف: بطاقةُ الكتف أو المجهولة، أو نصٌّ يذكر الكتفَ أو الذراع. والأجهزةُ ليست حركةً فاعلة. */
const SHOULDER_MENTION = /كتف|ذراع|\b(?:shoulders?|arms?|rotator cuff)\b/i;
function relevantToShoulder(it: CheckedItem): boolean {
  if (it.deviceCode) return false;
  if (!it.freeText && (it.region === undefined || it.region === null || it.region === "shoulder")) return true;
  if (!it.freeText && !["whole_body", "thoracic", "cervical"].includes(it.region as string)) return false;
  return it.parts.some((p) => SHOULDER_MENTION.test(norm(p.text ?? "")));
}

/** رمزا البوّابة — في سجلّ البوّابات وفي ٤٠٩ الاعتماد. */
export const CONSTRAINT_VIOLATION_CODE = "exam_constraint_violation";
export const CONSTRAINT_UNVERIFIED_CODE = "exam_constraint_unverified";
export const CONSTRAINT_REASONS: Record<string, string> = {
  [CONSTRAINT_VIOLATION_CODE]: "بندٌ يخالف قيداً طبّياً صريحاً في المعاينة — لا يُعتمد حتى يُزال أو يُعدَّل أو يُستبدل",
  [CONSTRAINT_UNVERIFIED_CODE]: "بندٌ لم يُتحقَّق من توافقه مع قيدٍ طبّيّ صريح — لا يُعتمد حتى يُراجع أو يُستبدل",
};

/** هل تخصّ ملاحظةُ المراجِع أو المدقّق قيداً طبّياً؟ — فلا يرفعها إقرار، وتُحلّ بزوال المخالفة عن الخطّة نفسِها. */
const ISSUE_CONSTRAINT_TERMS = /(انحن|انثن|ثني الجذع|التواء|رفع (?:ال)?(?:احمال|اثقال)|تحمل|تحميل|قيد|قيود|الجراح|ممنوع|جثو|ركوع علي|سجود|قرفص|ثني الركبه|ثني الورك|تدوير الورك|دوران الورك|سلبي فقط|bend|flexion|twist|lift|weight[- ]bearing|restriction|surgeon|precaution|contraindicat|kneel|squat|prostrat|hip rotation|internal rotation|external rotation|passive only)/i;
export function isConstraintIssue(i: { severity?: string; area?: string; problemAr?: string; problemEn?: string }): boolean {
  if (i.severity !== "major" && i.severity !== "critical") return false;
  if (i.area === "contraindication" || i.area === "approver_constraint") return true;
  return ISSUE_CONSTRAINT_TERMS.test(normalizeArabicForSearch(`${i.problemAr ?? ""} ${i.problemEn ?? ""}`));
}
