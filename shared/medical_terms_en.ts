// **المصطلحُ الطبّيّ الإنكليزيّ بجانب العربيّ** — قرارُ المالك ٢٠٢٦-١١-٢٩: «الأمراضُ وبعضُ المشكلات، لأنّنا ندرسها بالإنكليزية».
// حيثما يُعرض اسمٌ عربيٌّ لمرضٍ أو حالةٍ أو مشكلةٍ طبّية يُعرض مصطلحُه الإنكليزيّ بجانبه: «الاسم العربي — English term».
// **قاموسٌ واحد** يُستعمل في كلّ مكان؛ وما له اسمٌ إنكليزيّ في تعريفه (مجموعاتُ المعاينة وحالاتُها وخاناتُ ورقة السلامة) يُقرأ منه لا يُكرَّر.
// ولا إنكليزيةَ للتسميات الإدارية أو المالية أو التنقّل.
import { V2_CORE_FIELDS, V2_MODULES, V2_RED_FLAGS } from "./physio_exam_v2";
import { INJURY_TYPE_OPTIONS, LOWER_AMPUTATION_DETAILS, UPPER_AMPUTATION_DETAILS } from "./case_fields";

/** نوعُ الإصابة/المشكلة في التسجيل وملفّ المريض (`INJURY_TYPE_OPTIONS`) — و«أخرى» ليست مرضاً. */
export const INJURY_TYPE_EN: Readonly<Record<string, string>> = {
  "التهاب اوتار": "Tendinitis",
  "وثي": "Sprain",
  "قطع اوتار": "Tendon rupture",
  "تشنج عضلي": "Muscle spasm",
  "إصابة عصب محيطي": "Peripheral nerve injury",
  "التهاب اعصاب سكري": "Diabetic neuropathy",
  "سوفان": "Osteoarthritis",
  "انزلاق ديسك": "Disc herniation",
  "انزلاق فقرات": "Spondylolisthesis",
  "جنف": "Scoliosis",
  "جلطة دماغية": "Stroke (cerebral infarction)",
  "نزف دماغي": "Intracerebral haemorrhage",
  "التهاب سحايا": "Meningitis",
  "تصلب لويحي": "Multiple sclerosis",
  "باركنسون": "Parkinson's disease",
  "غيلان باريه": "Guillain-Barré syndrome",
  "ضمور عضلي": "Muscular dystrophy",
  "ضمور عصبي": "Neurogenic atrophy",
  "شلل دماغ": "Cerebral palsy",
  "شلل اطفال": "Poliomyelitis",
  "تأخر نفسي حركي": "Psychomotor developmental delay",
  "اصابة حبل شوكي": "Spinal cord injury",
  "التهاب حبل شوكي": "Myelitis",
  "شلل العصب الوجهي": "Facial nerve palsy",
  "إصابة اربطة": "Ligament injury",
  "قطع جزئي في العضلات": "Partial muscle tear",
  "تبديل مفصل": "Joint replacement (arthroplasty)",
  "كسر": "Fracture",
  "نتوء عظمي": "Bone spur (osteophyte)",
  "ورم حميد": "Benign tumour",
  "ورم خبيث": "Malignant tumour",
  "استئصال اورام": "Tumour resection",
  "حروق": "Burns",
};

/** مستوياتُ البتر — السفليّ والعلويّ (`LOWER_AMPUTATION_DETAILS` · `UPPER_AMPUTATION_DETAILS`). */
export const AMPUTATION_LEVEL_EN: Readonly<Record<string, string>> = {
  "جوبارت": "Chopart amputation",
  "خلال الكاحل": "Ankle disarticulation",
  "سايمز": "Syme amputation",
  "تحت الركبة": "Transtibial amputation",
  "خلال الركبة": "Knee disarticulation",
  "فوق الركبة": "Transfemoral amputation",
  "خلال الحوض": "Hemipelvectomy (transpelvic amputation)",
  "اصبع": "Digit amputation",
  "خلال الكف": "Transmetacarpal amputation",
  "خلال الرسغ": "Wrist disarticulation",
  "تحت المرفق": "Transradial amputation",
  "خلال المرفق": "Elbow disarticulation",
  "فوق المرفق": "Transhumeral amputation",
  "خلال الكتف": "Shoulder disarticulation",
};

/** العلاماتُ الحمراء في المعاينة (`V2_RED_FLAGS` بمفتاحها) — كلُّها مشكلاتٌ طبّية. */
export const RED_FLAG_EN: Readonly<Record<string, string>> = {
  cauda_equina: "Cauda equina syndrome",
  cellulitis: "Cellulitis / suspected DVT (lymphoedema)",
  progressive_weakness: "Progressive neurological deficit",
  cancer_suspicion: "Suspected malignancy",
  infection: "Suspected infection",
  dvt_pe: "Deep vein thrombosis / pulmonary embolism",
  cardiac: "Cardiac chest pain",
  suicide: "Suicidal ideation",
  stroke_signs: "Acute stroke signs (BE-FAST)",
  visceral: "Visceral referred pain",
  inflammatory: "Inflammatory back pain",
  fracture: "Suspected fracture",
  myelopathy: "Cervical myelopathy",
  arterial: "Cervical arterial dysfunction",
  cspine_rule: "Cervical spine injury (Canadian C-spine rule)",
  head_injury: "Head injury",
  bppv: "Benign paroxysmal positional vertigo",
  shoulder_weakness: "Acute rotator cuff tear / dislocation / nerve palsy",
  median_compartment: "Acute carpal tunnel / compartment syndrome",
  crps: "Complex regional pain syndrome",
  fragility_fracture: "Fragility fracture",
  scfe: "Slipped capital femoral epiphysis",
  avn_hip: "Avascular necrosis of the femoral head",
  locked_knee: "Locked knee",
  tendon_rupture: "Tendon rupture",
  tha_dislocation: "Hip prosthesis dislocation",
  quinolones: "Recent fluoroquinolone use (tendon rupture risk)",
  stump_wound: "Residual limb wound complication",
  seizure: "Seizure",
  aspiration: "Aspiration / dysphagia",
  botox_adverse: "Botulinum toxin adverse effect",
  autonomic_dysreflexia: "Autonomic dysreflexia",
  parkinson_hyperpyrexia: "Parkinsonism-hyperpyrexia syndrome",
  ms_relapse: "Multiple sclerosis relapse",
  bells_referral: "Atypical facial palsy (not Bell's palsy)",
  red_eye: "Red eye (uveitis / exposure keratopathy)",
  fused_spine_fall: "Fracture of an ankylosed spine",
  child_neuro: "Paediatric neurological red flag",
  systemic_jia: "Systemic juvenile idiopathic arthritis / macrophage activation syndrome",
  scoliosis_flags: "Atypical scoliosis",

};

/** خاناتُ ورقة السلامة التي هي مرضٌ أو حالة (لا الجهازُ المزروع ولا السقطات ولا الدواءُ كمضادّ التخثّر) — الإنكليزيُّ من تعريف الخانة نفسِه (`labelEn`). */
export const DISEASE_CORE_FIELD_KEYS: readonly string[] = [
  "pregnant", "diabetes", "neuropathy", "cancer", "boneHealth", "epilepsy", "immunosuppressed", "atrialFibrillation",
];

const CORE_EN: Record<string, string> = Object.fromEntries(
  V2_CORE_FIELDS.filter((f) => DISEASE_CORE_FIELD_KEYS.includes(f.key)).map((f) => [f.ar, f.en]),
);

/** حالاتُ مجموعات المعاينة (من `V2_MODULES` — الإنكليزيُّ في التعريف). **وأسماءُ المجموعات نفسُها خارجَ البحث العامّ** (§4.hg):
 *  أكثرُها منطقةٌ لا مرض («الكتف»، «القدم والكاحل») فتطابق منطقةَ الإصابة في التسجيل — وتُعرض بمصطلحها حين يُمرَّر `m.en` صراحةً. */
const EXAM_EN: Record<string, string> = Object.fromEntries(
  V2_MODULES.flatMap((m) => (m.conditions ?? []).map((c) => [c.ar, c.en] as const)),
);

/** كلُّ اسمٍ عربيّ ⟵ مصطلحُه الإنكليزيّ. */
export const MEDICAL_TERMS_EN: Readonly<Record<string, string>> = {
  ...INJURY_TYPE_EN, ...AMPUTATION_LEVEL_EN, ...EXAM_EN, ...CORE_EN,
};

/** المصطلحُ الإنكليزيّ لاسمٍ عربيّ — `null` لما ليس في القاموس. */
export function englishTermFor(ar: string | null | undefined): string | null {
  if (!ar) return null;
  return MEDICAL_TERMS_EN[ar.trim()] ?? null;
}

/** «الاسم العربي — English term» حين يُعرف المصطلح، وإلّا الاسمُ كما هو. */
export function withEnglish(ar: string | null | undefined, en?: string | null): string {
  const a = String(ar ?? "").trim();
  const e = (en ?? englishTermFor(a) ?? "").trim();
  if (!a) return e;
  if (!e || e === a) return a;
  return `${a} — ${e}`;
}

/** عنوانُ البروتوكول باللغتين: «ألم أسفل الظهر المزمن — Chronic low back pain». */
export const protocolTitleBoth = (titleAr: string | null | undefined, titleEn: string | null | undefined): string => withEnglish(titleAr, titleEn ?? "");

/** العلامةُ الحمراء بمصطلحها: «سؤالُها بالعربية» + المصطلح. */
export const redFlagEnglish = (key: string): string | null => RED_FLAG_EN[key] ?? null;

/** للاختبار: كلُّ اسمٍ مُدرج يجب أن يكون له مصطلح. */
export const LISTED_MEDICAL_NAMES = {
  injuryTypes: INJURY_TYPE_OPTIONS.filter((x) => x !== "أخرى"),
  amputationLevels: [...LOWER_AMPUTATION_DETAILS, ...UPPER_AMPUTATION_DETAILS],
  redFlags: V2_RED_FLAGS.map((f) => f.key),
  examGroups: V2_MODULES.map((m) => m.ar),
  examConditions: V2_MODULES.flatMap((m) => (m.conditions ?? []).map((c) => c.ar)),
  diseaseCoreFields: DISEASE_CORE_FIELD_KEYS,
};

/** «تبديل مفصل، كسر» ⟵ كلُّ نوعٍ بمصطلحه — النوعُ المخزَّن مجموعةٌ مفصولة بـ«، ». */
export function injuryTypesWithEnglish(s: string | null | undefined): string {
  return String(s ?? "").split(/، |, /).map((x) => x.trim()).filter(Boolean).map((x) => withEnglish(x)).join("، ");
}

const LEVELS_LONGEST_FIRST = Object.keys(AMPUTATION_LEVEL_EN).sort((a, b) => b.length - a.length);
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LEVEL_RE = new RegExp(`(^|[\\s:\\-|])(${LEVELS_LONGEST_FIRST.map(escapeRe).join("|")})(?=$|[\\s|،,])`, "g");

/** مستوى البتر بمصطلحه — **من قاموس المستويات وحده** (§4.hg): «اصبع» القطعةُ السليكونية ليست مستوى بتر، ومنطقةُ الإصابة ليست مرضاً. */
export function amputationLevelWithEnglish(level: string | null | undefined): string {
  const a = String(level ?? "").trim();
  return withEnglish(a, AMPUTATION_LEVEL_EN[a] ?? "");
}

/** نوعُ الإصابة/المشكلة بمصطلحه — من قاموس الأنواع وحده. */
export function injuryTypeWithEnglish(type: string | null | undefined): string {
  const a = String(type ?? "").trim();
  return withEnglish(a, INJURY_TYPE_EN[a] ?? "");
}

const SILICONE_SITE = /^\s*اطراف سليكونية/;
/** **موقعُ بترٍ مخزَّن بصيغة `buildAmputationSite`** (`shared/case_fields.ts`) — يبدأ بنوعه: احادي · ثنائي · متعدد · اطراف سليكونية. */
const STORED_AMPUTATION_SITE = /^\s*(احادي|ثنائي|متعدد|اطراف سليكونية)/;
/** موقعُ البتر المخزَّن («احادي - طرف سفلي - يمين - تحت الركبة») ⟵ كلُّ مستوى بمصطلحه **بشكل `withEnglish` نفسِه** «تحت الركبة — Transtibial amputation»:
 *  لا أقواس — القوسان بين عربيّ ولاتينيّ ينقلبان في سطرٍ عربيّ يلتفّ («Transtibial)» · «(amputation»).
 *  **والقطعةُ السليكونية بلا مصطلح** — الموقعُ السليكونيّ كلُّه وملاحظاتُه («اطراف سليكونية تعويضية - اصبع | ملاحظات: …»)، ومقطعُ «(علوي، سليكوني): اصبع»
 *  في المتعدّد — جهازٌ لا مستوى بتر. */
export function amputationSiteWithEnglish(site: string | null | undefined): string {
  const s = String(site ?? "");
  if (SILICONE_SITE.test(s)) return s;
  return s.split(" | ").map((seg) => /سليكون/.test(seg) ? seg
    : seg.replace(LEVEL_RE, (_m, pre: string, level: string) => `${pre}${withEnglish(level, AMPUTATION_LEVEL_EN[level])}`)).join(" | ");
}
/** قاموسُ «شنو عنده» الحرّ **بلا مستويات البتر**: «مسند فوق الركبة» و«جبيرة تحت المرفق» و«ألم تحت الركبة» و«اصبع» منطقةَ إصابة ليست بتراً. */
const PROBLEM_TERMS_EN: Readonly<Record<string, string>> = { ...INJURY_TYPE_EN, ...EXAM_EN, ...CORE_EN };

/** **نصُّ «شنو عنده» والتشخيص في القوائم** (§4.hg) — موقعُ البتر المخزَّن بمستوياته (`STORED_AMPUTATION_SITE` وحده)، وفي النصّ الحرّ كلُّ نوعٍ أو حالةٍ
 *  معروفة بمصطلحها **بلا مصطلح بتر** (المستوى في نصٍّ حرّ ليس بتراً — مسندٌ أو جبيرةٌ أو ألم)؛ وما سواها كما هو.
 *  للعرض وحده: `patientProblemText` يبقى كما هو (يدخل التصدير والمقارنة). */
export function problemTextWithEnglish(s: string | null | undefined): string {
  const t = String(s ?? "");
  if (STORED_AMPUTATION_SITE.test(t)) return amputationSiteWithEnglish(t);
  return t.split("، ").map((x) => { const k = x.trim(); return k ? withEnglish(k, PROBLEM_TERMS_EN[k] ?? "") : x; }).join("، ");
}

/** قائمةُ مستوى الطرف في «متعدد»: **القطعةُ السليكونية وقطعةُ الوجه جهازٌ لا مستوى بتر** فبلا مصطلح («اصبع» السليكونيّ ليس «Digit amputation»). */
export function limbDetailLabel(l: { kind?: string; region?: string }, detail: string): string {
  return l.kind === "silicone" || l.region === "face" ? detail : amputationLevelWithEnglish(detail);
}
