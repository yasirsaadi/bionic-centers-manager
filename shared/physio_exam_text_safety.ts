// **النصُّ الحرّ ضدّ ورقة السلامة** (§4.hd — المراجعة): معاينةُ الإصدار الثالث تشخيصُها نصٌّ يكتبه الفاحص بكلماته، وورقةُ السلامة أجوبةٌ بضغطة.
// فإن قال النصُّ «على الوارفارين» والورقةُ «لا مضادَّ تخثّر» فالشيفرةُ الحتمية تقرأ الورقة وحدها — وكان التناقضُ تلميحاً للنموذج لا أكثر.
// هنا قاعدةٌ صرفة واحدة يقرؤها الخادمُ (بوّابةٌ مانعة قبل الخطّة وفي تعديلها) والشاشةُ (تنبيهٌ حيّ تحت التشخيص) — بلا قاعدة بيانات:
//   • **التطبيع العربيّ** — التشكيلُ والتطويلُ يُحذفان، وأإآ ⟵ ا، وة ⟵ ه، وى ⟵ ي (الكتابةُ العراقية اليومية: «جلطه» «سيوله» «خثره»).
//   • **النفيُ القريب** («لا يوجد منظّم»، «بدون سيولة»، "no pacemaker") لا يُحسب — وما بقي يحتاج تصحيحَ الورقة أو تأكيدَها (`textSafetyAck`).
//   • **«غير ذلك» لا تصحّ والنصُّ يذكر حالةً من المكتبة** (`otherGroupTextConflicts`) — فلا تسقط موانعُ تلك الحالة بضغطة.
// ولا يُستورد هنا شيءٌ من `physio_exam_v2.ts` وقتَ التشغيل (هو يستورد هذا الملفّ).
import type { PhysioExamV2 } from "./physio_exam_v2";

/** التطبيعُ الواحد للبحث — والأنماطُ تُطبَّع به أيضاً، فتُكتب بأيّ إملاء. */
export function normalizeArabicForSearch(t: string): string {
  return t.replace(/[ً-ْٰـ]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي").toLowerCase();
}
const NEGATION = /(^|[\s،,.;:(])(و?لا|و?ليس|و?ليست|و?بدون|و?بلا|ما|غير|و?لم|نفى|ينفي|تنفي|no|not|non|nor|without|denies|denied|negative|nil|never)([\s،,.;:)]|$)/i;
/** هل سُبقت الكلمةُ بنفيٍ قريب (حتى ثلاث كلمات في الجملة نفسِها)؟ **والفاصلةُ العربية تفصل الجملة** (مراجعةُ Codex على #781): «ما عنده تنميل، حرقة بالساق»
 *  نفيٌ للتنميل لا للحرقة — والخطأُ هنا في الاتّجاه الآمن (تنبيهٌ زائد يؤكّده الفاحص، لا مانعٌ يسقط). */
function negatedAt(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 40), index);
  const clause = before.split(/[.!؟?\n؛;،]/).pop() ?? "";
  const words = clause.trim().split(/\s+/).filter(Boolean).slice(-3).join(" ");
  return NEGATION.test(` ${words} `) || negatedByList(text, index);
}
//  ══ **النفيُ يسري على قائمةٍ معطوفة بـ«أو» و«ولا»** (واقعةُ المعاينة الاختبارية ٣٢٩٠، ٢٠٢٦-١٢-٠٢) ══
//  «لا يوجد خدر حول الشرج أو سلس أو احتباس بول ولا ألم صدر» — كانت «سلس» و«احتباس» تُقرأ موجودةً (النفيُ أبعدُ من ثلاث كلمات) فيُغلق Bionic AI
//  وورقةُ السلامة «لا» صحيحة. فالنفيُ يمتدّ إلى ما بعده **ما دام كلُّ ما بينهما بنودَ قائمةٍ قصيرة يفصلها حرفُ عطفٍ مستقلّ** («أو» · «ولا» · «و» · or · nor):
//  بندٌ من كلمتين على الأكثر، وأربعةُ بنودٍ على الأكثر، **ولا فعلَ إثباتٍ ولا استدراكَ فيها** («لكن» · «يشكو» · «مع وجود»…) — فما أُثبت بعد النفي يُنبَّه.
//  والخطأُ المتبقّي في الاتّجاه الآمن: قائمةٌ أطول أو بندٌ أطول يُنبَّه، والفاحصُ يؤكّده.
/** **نفيُ الوجود الصريح وحده يسري على القائمة** (المراجعتان المستقلّتان): «لا» و«لم» و«ما» و"not" و"no" وحدها قد تنفي فعلاً («لا يستطيع المشي»، «ما زال»،
 *  "not able to walk")، و«بدون»/«بلا» ظرفٌ لما بعدها («بدون علاج هسه سلس»)، و«نفي» مصدراً طلبُ استبعاد («يحتاج نفي جلطة») — فلا تمتدّ إلى عرَضٍ بعدها.
 *  والاستدراكُ والحصرُ والزمنُ والفعلُ المثبت (`LIST_BREAK`: «غير» · «بس» · «هسه» · «صار» · "only"…) تقطع القائمة. كلمةٌ أو كلمتان (والنصُّ مطبَّع). */
const LIST_NEGATOR_ONE = /^(ينفي|تنفي|denies|denied|nor)$/i;
const LIST_NEGATOR_TWO = /^(و?لا (يوجد|توجد)|ما (عنده|عندها)|ليس (لديه|لديها|عنده|عندها)|negative for)$/i;
/** حرفا العطف المستقلّان وحدهما — لا «و» ولا "and" (تعطف جملةً مثبتة: «لا يستطيع المشي و سلس»). */
const LIST_JOIN = /^(او|أو|ولا|or|nor)$/i;
/** ما يُثبت بعد النفي أو يستدرك — يقطع القائمة. (والنصُّ مطبَّع: «لكن» «الا».) */
const LIST_BREAK = /^(و|ف)?(لكن|بل|الا|عدا|سوى|غير|بس|فقط|هسه|هسا|الان|حاليا|صار|صارت|يزيد|تزيد|زاد|زادت|يشكو|تشكو|يعاني|تعاني|يوجد|توجد|عنده|عندها|لديه|لديها|ظهر|ظهرت|حصل|حدث|مع|but|except|only|now|currently|worse|worsens|worsened|increases|became|has|have|had|reports|complains|with)$/i;
function negatedByList(text: string, index: number): boolean {
  //  حرفُ العطف كلمةٌ مستقلّة لا سابقةٌ ملاصقة: «لا يوجد تنميل وحرقة» تبقى تُنبَّه (ث.٢٦هـ — النفيُ للتنميل والحرقةُ بلا تفسير).
  if (index > 0 && /\S/.test(text[index - 1])) return false;
  const before = text.slice(Math.max(0, index - 120), index);
  const clause = before.split(/[.!؟?\n؛;،]/).pop() ?? "";
  const words = clause.trim().split(/\s+/).filter(Boolean);
  let i = words.length - 1;
  //  الموضعُ بندٌ تالٍ في القائمة: يسبقه حرفُ عطفٍ مستقلّ مباشرةً.
  if (i < 0 || !LIST_JOIN.test(words[i])) return false;
  for (let items = 0; items < 4; items++) {
    if (i < 0 || !LIST_JOIN.test(words[i])) return false;
    //  «ولا» و"nor" نفيٌ بذاتهما: «… ولا ألم صدر».
    if (/^(ولا|nor)$/i.test(words[i])) return true;
    i--;
    //  البندُ السابق: كلماتٌ حتى حرف العطف السابق أو أوّل الجملة.
    const item: string[] = [];
    while (i >= 0 && !LIST_JOIN.test(words[i])) { item.unshift(words[i]); i--; }
    if (!item.length) return false;
    //  أوّلُ البنود يبدأ بنفي الوجود («لا يوجد خدر حول الشرج» · «نفى المريض أيّ سلس»): بعده ثلاثُ كلماتٍ على الأكثر؛ وغيرُه كلمتان.
    //  «المريض ينفي أيّ …» — الفاعلُ قبل النفي.
    //  و"the patient" كلمتان (مراجعةُ Codex على #847).
    const lead = /^the$/i.test(item[0]) && /^(patient|pt)$/i.test(item[1] ?? "") && item.length > 2 ? 2
      : /^(المريض|المريضه|المراجع|المراجعه|patient|pt)$/i.test(item[0]) && item.length > 1 ? 1 : 0;
    let body = item;
    if (item.length >= lead + 2 && LIST_NEGATOR_TWO.test(`${item[lead]} ${item[lead + 1]}`)) body = item.slice(lead + 2);
    else if (LIST_NEGATOR_ONE.test(item[lead])) body = item.slice(lead + 1);
    const opens = body !== item;
    //  «نفى المريض أيّ …» — الفاعلُ و«أيّ» تتمّةُ النفي.
    if (opens) while (body.length && /^(المريض|المريضه|المراجع|اي|any)$/i.test(body[0])) body = body.slice(1);
    if (!body.length || body.length > (opens ? 3 : 2) || body.some((w) => LIST_BREAK.test(w))) return false;
    if (opens) return true;
    if (i < 0) return false;
  }
  return false;
}
/** أوّلُ تطابقٍ غيرِ منفيّ لنمطٍ في النصّ المطبَّع — أو `null`. */
function firstPositive(text: string, pattern: RegExp): string | null {
  const re = new RegExp(normalizeArabicForSearch(pattern.source), "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (!negatedAt(text, m.index + (m[0].length - m[0].trimStart().length))) return m[0].trim();
    if (m[0].length === 0) re.lastIndex++;
  }
  return null;
}

type Exam = Pick<PhysioExamV2, "core" | "redFlags"> & { version?: unknown; form?: unknown };
const has = (a: Exam, key: string, code: string) => Array.isArray(a.core?.[key]) && (a.core[key] as string[]).includes(code);

//  ══ **«حرقة» في ورقة الجلد — من قوائمَ مسمّاة** (مراجعةُ Codex على #781) ══
//  • **الوصفُ العصبيّ قبلها في الجملة نفسِها كبعدها** («تنميل وحرقة بالساق»، «خدر مع حرقة بالقدم») — بقائمةٍ عصبيةٍ صِرفة (`NEURAL_BEFORE`)
//    لا بقائمة ما بعدها: «عند المشي» و«مع ألم» سياقٌ لا عصب، فقبل «حرقة» لا يُسقط حرقاً حقيقياً («مع ألم وحرقة بالجلد» تُنبَّه).
//    **والعلامةُ المنفيّة لا تُحسب** — نفيٌ قبلها بكلمةٍ أو كلمتين («لا يوجد تنميل وحرقة بالساعد» تُنبَّه).
//  • **«أثر» كلمةٌ كاملة** بسوابقها ولواحقها (`BURN_TRACE`) — لا جزءَ «تأثّر» («حرقة بسبب تأثر الأعصاب» وصفٌ عصبيّ).
//  والنصُّ يُطبَّع قبل المطابقة (`normalizeArabicForSearch`) — فالقوائمُ تُكتب مطبَّعةً (ة ⟵ ه، أ ⟵ ا).
const AR = "[ء-ي]";
/** ما يجعل «حرقة» بعدها وصفاً عصبيّاً أو سياقَ ألم (بلا سببٍ مذكور). */
export const SKIN_NEURAL_AFTER = ["تنميل", "خدر", "نمنم", "وخز", "مثل الكهرب", "كالكهرب", "عصب", "اعصاب", "عند المشي", "بالليل", "ليلا", "في الليل",
  "سكري", "من السكر", "اعتلال", "النسا", "ديسك", "تنزل", "ينزل", "نازل", "مع (ال)?الم", "مع وجع"] as const;
/** **ما قبلها: العصبيُّ وحده** — ولا سياقَ عامّ. */
export const SKIN_NEURAL_BEFORE = ["تنميل", "خدر", "نمنم", "وخز", "كهرب", "عصب", "اعصاب", "اعتلال", "النسا", "ديسك"] as const;
/** النفيُ قبل العلامة العصبية (حتى كلمتين قبلها) — فعلامةٌ منفيّة لا تُسقط الحرق. */
export const SKIN_NEURAL_NEGATORS = ["لا يوجد", "لا توجد", "ما عنده", "ما عندها", "ما في", "مافي", "ماكو", "لا", "بلا", "بدون", "غير", "ما", "ليس", "ليست"] as const;
/** مصدرُ الحرارة وصفةُ الحرق بعد «حرقة» — تغلب الوصفَ العصبيّ. */
export const SKIN_BURN_SOURCES = ["حار", "ساخن", "نار", "ماء", "مي ", "شاي", "زيت", "مكواه", "مدفاه", "مدفيه", "صوبه", "بخار", "شوربه", "حريق", "انفجار",
  "صعقه", "كيمياوي", "كيماوي", "حامض", "تيزاب", "اسيد", "طبخ", "سيكار", "جكاره", "شمس", "درجه", "ندبه", "ملتئم", "جلدي", "متقرح", "تقرح", "قديم", "كبيره"] as const;
/** «أثر» و«آثار» كلمةً كاملة: و/ف ثمّ ب/ل/لل ثمّ ال، وبعدها ا/ه/ها/هم/هما — ولا حرفَ عربيّاً ملاصقاً قبلها ولا بعدها. */
export const BURN_TRACE = `(?<!${AR})(و|ف)?(ب|ل|لل)?(ال)?(اثر|اثار)(ا|ه|ها|هم|هما)?(?!${AR})`;
//  ══ **«حرق» كلمةٌ لا جزءُ كلمة** (تقريرُ وكيل كروم ٢٠٢٦-١٢-٠٥ — «متلازمة الشريط الحرقفي الظنبوبي» أوقفت Bionic AI بتناقض «حرقٍ جلديّ») ══
//  «الحرقفي» و«الحرقفة» و«حرقفية» عظمُ الحوض (ilium) لا حرق، و«محروقات» وقودٌ لا حروق. فالجذرُ لا يُلتقط داخل كلمةٍ أطول:
//  **بعده لاحقةٌ من قائمةٍ مسمّاة وحدها ثمّ حدُّ الكلمة** — «حرقت» «حرقها» «حرقين» «حرقهم» «حرقوا» تبقى، و«حرقه» وحدها لقواعد «حرقة» أدناه،
//  و«حرقان» ألمٌ كما كان. **وقبله ما شاء** («انحرقت» «يحرق» «وبالحرق»): الخطرُ في ما يلي الجذر هنا لا في ما يسبقه.
//  و«حروق» و«محروق» بسوابق الكلمة العربية وحدها (و/ف ثمّ ب/ل/لل ثمّ ال) — فـ«محروقات» لا تُقرأ «حروقاً».
const BURN_VERB_SUFFIX = "(ت|تين|تها|ته|تهم|تي|ها|هم|هما|ين|وا|وه|ات|نا|ي|و)?";
const AR_CLITICS = `(?<!${AR})(و|ف)?(ب|ل|لل)?(ال)?`;
const ORGAN_AFTER = "(?! (في |ب)?(ال)?(معد|بول|صدر|فم|عين|مري|بلعوم|حلق|لسان))";
const NEURAL_BEFORE_UNNEGATED = `(?<!(?<!${AR})(${SKIN_NEURAL_NEGATORS.join("|")})\\s+([^\\s.\\n؛]+\\s+)?)(?<!${AR})(و|ف|ب|ل|ال|بال|وال)?(${SKIN_NEURAL_BEFORE.join("|")})`;
const SKIN_TERMS = new RegExp([
  "wound", "(?<!\\b(peptic|gastric|duodenal|stomach) )ulcer(?!ative)", "\\bburn(s|ed|t)?\\b", "\\bburn[- ]?(scar|wound|injur|contracture)", "sunburn",
  "جرح", "جروح", `قر(ح|وح)(?!${AR}* (في |ب)?(ال)?(معد|اثني|اثنا|هضمي))`, `حرق${BURN_VERB_SUFFIX}(?!${AR})`,
  `(?<=(?<!${AR})(و|ف)?(ب|ل|لل)?(ال)?(ندبه|اثر|اثار|موضع|مكان) )حرقه`,
  `حرقه(?!${AR})${ORGAN_AFTER}(?=[^.\\n،؛]*(${[...SKIN_BURN_SOURCES].join("|")}|${BURN_TRACE}))`,
  `(?<!${NEURAL_BEFORE_UNNEGATED}[^.\\n؛]*)حرقه(?!${AR})${ORGAN_AFTER}(?![^.\\n؛]*(${SKIN_NEURAL_AFTER.join("|")}))`,
  `${AR_CLITICS}حروق(ه|ها|هم|ات)?(?!${AR})`, `${AR_CLITICS}محروق(ه|ين|ا)?(?!${AR})`,
].join("|"));

/** المفتاحُ في ورقة السلامة، واسمُه، ومتى يخالفه النصّ (الورقةُ تقول «لا»)، والكلماتُ. */
//  **والكلمةُ تُضيَّق حيث تلتقط مفرداتِ الشكوى اليومية وحدها** (مراجعةُ Codex): «حرقان» و"burning" ألمٌ لا حرق، و"platelet" دمٌ لا معدن،
//  و«قرحة المعدة» ليست جلداً، و«السلسلة» ظهرٌ لا سلس، و"thrombolysis" علاجٌ لا خثرة. **والتضييقُ استثناءٌ مسمّى لا حذفُ كلمة** —
//  فالنفيُ الخاطئ أخطرُ من التنبيه الزائد، والصيغةُ الحقيقية تبقى تُلتقط. و`\b` لا يعرف الحرفَ العربيّ، فحدُّ الكلمة العربية `(?<![ء-ي])`.
//  **و«حرق» جزءُ كلمةٍ لا كلمةٌ كاملة** (المراجعة الثانية): «حرقت» و«حرقها» و«حرقين» و«وبالحرق» و«للحرق» حروقٌ حقيقية، فالمستثنى
//  بالاسم وحده — «حرقان»، و«حرقة» قبل المعدة والبول والصدر والفم والعين (و«حرقة في الساق» تبقى: لا تُميَّز من «حرقُه في الساق» فتُنبَّه).
//  **و«منظّم» بعد السكر والضغط والنبض انضباطٌ لا جهاز** («السكر منظم»)، و«عنده منظم ضربات» يبقى.
export const TEXT_SAFETY_TERMS: readonly { key: string; labelAr: string; when: (a: Exam) => boolean; terms: RegExp }[] = [
  { key: "core.implants", labelAr: "جهازٌ مزروع (منظّم ضربات، منبّه، صمّام…)", when: (a) => has(a, "implants", "none"),
    terms: /pace\s?maker|defibrillat|\bicd\b|\bdbs\b|stimulator|cochlear|shunt|منظمه?(?= (ب?ال)?(ضربات|قلب|نبض|بطاري|جهاز))|(?<!(ال)?(سكر|سكري|ضغط|نبض)(ه|ها)?( (الدم|صار|اصبح|بات|شويه|مو|كلش|جدا|حاليا|نوعا ما|عنده|عندها|لديه|لديها))? )منظم|جهاز تنظيم|بطاري(ه|ات)? (ب?ال)?قلب|\bppm\b|\baicd\b|brain stimulation|مزيل رجفان|منبه(?!ات)|قوقعه|صمام|بطاريه القلب/ },
  { key: "core.anticoagulant", labelAr: "مضادُّ التخثّر أو اضطرابُ النزف", when: (a) => has(a, "anticoagulant", "none"),
    terms: /warfarin|apixaban|rivaroxaban|dabigatran|xarelto|eliquis|clopidogrel|plavix|heparin|enoxaparin|clexane|anticoag|haemophil|hemophil|وارفارين|مميع|سيوله|هيبارين|كليكسان|بلافكس|زاريلتو|اليكويس|هيموفيليا|(?<!(جلطه|سكته|دماغيه) )نزف/ },
  { key: "core.pregnant", labelAr: "الحمل", when: (a) => a.core?.pregnant === "no", terms: /pregnan|(^|[\s،.])حامل([\s،.]|$)|(شهر|اشهر|اسبوع|اسابيع) من الحمل/ },
  { key: "core.cancer", labelAr: "ورمٌ أو سرطان", when: (a) => a.core?.cancer === "no",
    terms: /cancer|tumou?r|malignan|metasta|lymphoma|carcinoma|sarcoma|سرطان|(^|[\s،.])و?ورم(?!ت|ان)|اورام|خبيث|كيمياوي|كيماوي/ },
  //  «حرقة» وحدها (= «حرقُه» بعد التطبيع) **حرقٌ** إلّا أن تصفها الجملةُ ألماً عصبيّاً («تنميل»، «عند المشي»، «بالليل») بلا سببٍ مذكور —
  //  فمصدرُ الحرارة وصفةُ الحرق («الماء الحار»، «المدفأة»، «الشوربة»، «درجة ثانية»، «ندبة»، «قديمة») تغلب، والمجهولُ يُنبَّه (مراجعةُ Codex على #780 ومراجعتُها العكسية). و«منظّم» بعد السكر والضغط والنبض انضباطٌ إلّا أن يتبعه «ضربات/قلب/نبض/بطارية/جهاز».
  { key: "core.skin", labelAr: "جرحٌ أو جلدٌ متضرّر", when: (a) => has(a, "skin", "none"), terms: SKIN_TERMS },
  { key: "core.metalInField", labelAr: "معدنٌ في منطقة العلاج", when: (a) => a.core?.metalInField === "no",
    terms: /(?<!growth )plate(?!let)|screw|\bnail\b|\brod\b|arthroplasty|(?<!\b(hormone|fluid|vitamin d|vitamin|electrolyte|iron|enzyme|nicotine|calcium|estrogen|oestrogen|testosterone) )replacement|prosthe|fixat|صفيحه|براغي|مسامير|مسمار(?! (ال)?لحم)|بلاتين|مفصل صناعي|(استبدال|تبديل) (ال)?مفصل|تثبيت داخلي|مثبت خارجي|شظيه|شظايا/ },
  { key: "redFlags.cauda_equina", labelAr: "أعراضُ ذيل الفرس", when: (a) => a.redFlags?.cauda_equina === "no",
    terms: /saddle(?! (height|position|seat))|cauda|incontinen|urinary retention|خدر العجان|العجان|سلس(?!ل|(ه|ا)(?![ء-ي])(?! (ال)?(بول|براز)))|احتباس(?! (ال)?(سوائل|ماء))/ },
  { key: "redFlags.cardiac", labelAr: "ألمُ الصدر أو الإغماء", when: (a) => a.redFlags?.cardiac === "no",
    terms: /chest pain|syncope|(الم|وجع) (في |ب)?(ال)?صدر|ضيق نفس|اغماء/ },
  { key: "redFlags.fracture", labelAr: "كسر", when: (a) => a.redFlags?.fracture === "no", terms: /fracture|(?<!م)كسر|مكسر(?!ات)|كسور/ },
  { key: "redFlags.dvt_pe", labelAr: "خثرة", when: (a) => a.redFlags?.dvt_pe === "no",
    terms: /\bdvt\b|thrombo(?!cyt|lys|lyt)|(?<!cardio)embol(?!ic (stroke|infarct|cva))|خثره|جلطه في الساق|جلطه رئويه|جلطه بالساق/ },
];
export const TEXT_SAFETY_KEYS: readonly string[] = TEXT_SAFETY_TERMS.map((t) => t.key);

export interface TextSafetyHit { key: string; labelAr: string; term: string; acknowledged: boolean }
/**
 * **ما يخالف ورقةَ السلامة في النصوص** (التشخيص والشكوى والموجودات والملاحظات، وأجوبةُ أسئلة Bionic AI النصّية) — للثالثة وحدها.
 * `acknowledged`: أكّده الفاحصُ في المعاينة (`textSafetyAck`) — فلا يمنع، ويبقى للنموذج تلميحاً.
 */
export function textSafetyHitsOf(a: unknown, texts: readonly (string | null | undefined)[]): TextSafetyHit[] {
  const x = a as Exam | null;
  if (!x || typeof x !== "object" || x.form !== "BC-PT-02" || x.version !== 3) return [];
  const text = normalizeArabicForSearch(texts.filter((t): t is string => typeof t === "string" && Boolean(t.trim())).join("\n"));
  if (!text) return [];
  const ack = new Set(Array.isArray((x as any).textSafetyAck) ? ((x as any).textSafetyAck as string[]) : []);
  const out: TextSafetyHit[] = [];
  for (const t of TEXT_SAFETY_TERMS) {
    if (!t.when(x)) continue;
    const term = firstPositive(text, t.terms);
    if (term) out.push({ key: t.key, labelAr: t.labelAr, term, acknowledged: ack.has(t.key) });
  }
  return out;
}
/** ما يمنع الخطّةَ منها — غيرُ المؤكَّد. */
export const textSafetyConflictsOf = (a: unknown, texts: readonly (string | null | undefined)[]): TextSafetyHit[] =>
  textSafetyHitsOf(a, texts).filter((h) => !h.acknowledged);

/** **حالاتُ المكتبة التي يذكرها النصّ** — ما له موانعُ أو مدخلاتُ بوّابةٍ خاصّة به. «غير ذلك» لا تصحّ معها. */
const LIBRARY_CONDITION_TERMS: readonly { labelAr: string; terms: RegExp }[] = [
  { labelAr: "أسفل الظهر والجذر القطنيّ", terms: /low back|lumbar|sciatica|(?<!\b(tmj|jaw|temporomandibular|articular) )\bdisc\b|ديسك|(?<!(بعد|قبل) )الظهر|الم ظهر|قطني|انزلاق غضروفي|عرق النسا|(^|[\s،.])النسا([\s،.]|$)/ },
  { labelAr: "الرقبة", terms: /(?<!femoral )\bneck\b(?! of (the )?(femur|humerus|bladder|womb))|cervical(?! (cancer|smear|cerclage))|(ال)?رقبه(?! (ال)?(فخذ|عظم))|(ال)?عنق(?!ود| (ال)?(رحم|فخذ|عظم|مثانه))/ },
  { labelAr: "الجلطة الدماغية", terms: /(?<!(heat|sun) )stroke|\bcva\b|hemipleg|جلطه دماغيه|جلطه بالدماغ|سكته دماغيه|شلل نصفي/ },
  { labelAr: "التصلّب اللويحيّ", terms: /multiple sclerosis|(?<![\d.] ?)\bms\b|تصلب لويحي|التصلب اللويحي|التصلب المتعدد/ },
  { labelAr: "شلل العصب الوجهيّ", terms: /bell'?s|facial (nerve )?palsy|شلل الوجه|شلل وجهي|العصب الوجهي|شلل بل(?![ء-ي])|لقوه/ },
  { labelAr: "الروماتويد أو المفاصل اليفعية", terms: /rheumatoid|juvenile (idiopathic )?arthritis|\bjia\b|روماتويد|رثياني|الروماتيزم اليفعي|يفعي/ },
  { labelAr: "التهاب الفقار المحوريّ", terms: /ankylosing|spondyloarth|axial spa|التهاب (ال)?فقار|الفقار (اللاصق|المقسط|المحوري)/ },
  { labelAr: "الكتف التكلّسيّ", terms: /calcif|تكلس/ },
  { labelAr: "الكفّة المدوّرة", terms: /rotator cuff|\bcuff\b|الكفه المدوره|الكفه الدواره/ },
  { labelAr: "وتر العرقوب", terms: /achilles|عرقوب|العرقوب/ },
  { labelAr: "مرفق التنس", terms: /tennis elbow|lateral epicond|مرفق التنس|كوع التنس/ },
  { labelAr: "ما بعد استبدال الورك", terms: /hip (replacement|arthroplasty)|\btha\b|(استبدال|تبديل) (مفصل )?(ال)?ورك|مفصل ورك صناعي|ورك صناعي/ },
  { labelAr: "هشاشة العظام", terms: /osteopor|هشاشه/ },
  { labelAr: "الوذمة اللمفية", terms: /lymph(o)?edema|lymphoedema|وذمه لمفيه|الوذمه اللمفيه|(ال)?وذمه (ال)?ليمفاويه|(تورم|انتفاخ) (ال)?لي?مفاوي/ },
];
/** النصُّ يذكر حالاتٍ من المكتبة (غيرَ منفيّة) ⟵ أسماؤها؛ وبلا ذكرٍ ⟵ []. */
export function otherGroupTextConflicts(texts: readonly (string | null | undefined)[]): string[] {
  const text = normalizeArabicForSearch(texts.filter((t): t is string => typeof t === "string" && Boolean(t.trim())).join("\n"));
  if (!text) return [];
  return LIBRARY_CONDITION_TERMS.filter((c) => firstPositive(text, c.terms) !== null).map((c) => c.labelAr);
}
