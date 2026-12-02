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
import { normalizeArabicForSearch } from "./physio_exam_text_safety";

// ══ القيود ══════════════════════════════════════════════════════════════════════════════════════════════
export const CONSTRAINT_KEYS = ["no_trunk_flexion", "no_trunk_twist", "no_lifting", "non_weight_bearing", "touch_weight_bearing", "partial_weight_bearing"] as const;
export type ConstraintKey = (typeof CONSTRAINT_KEYS)[number];
export const CONSTRAINT_LABELS: Record<ConstraintKey, string> = {
  no_trunk_flexion: "لا انحناء (لا ثنيَ للجذع ولا مدَّ لليد إلى القدم أو الأرض)",
  no_trunk_twist: "لا التواء (لا تدويرَ للجذع)",
  no_lifting: "لا رفعَ أحمال",
  non_weight_bearing: "بلا تحمّلٍ على الساق المصابة",
  touch_weight_bearing: "تحمّلٌ باللمس وحده",
  partial_weight_bearing: "تحمّلٌ جزئيّ",
};
/** خياراتُ خانة المعاينة — `none` حصريّ. */
export const MOVEMENT_RESTRICTION_OPTIONS: readonly { value: string; en: string; ar: string }[] = [
  { value: "none", en: "No movement / loading restriction", ar: "لا قيود" },
  { value: "no_trunk_flexion", en: "No bending (trunk flexion)", ar: "لا انحناء" },
  { value: "no_trunk_twist", en: "No twisting", ar: "لا التواء" },
  { value: "no_lifting", en: "No lifting", ar: "لا رفعَ أحمال" },
  { value: "non_weight_bearing", en: "Non-weight-bearing", ar: "بلا تحمّل" },
  { value: "touch_weight_bearing", en: "Touch weight-bearing", ar: "تحمّلٌ باللمس" },
  { value: "partial_weight_bearing", en: "Partial weight-bearing", ar: "تحمّلٌ جزئيّ" },
];

export interface ExamConstraint { key: ConstraintKey; labelAr: string; source: "exam_field" | "exam_text"; evidenceAr: string }

const norm = (t: string) => normalizeArabicForSearch(t).replace(/\s+/g, " ");
/** نصُّ القيد في المعاينة — منعٌ صريح قبل الحركة («لا انحناء» · «ممنوع رفع الأثقال» · "no bending" · "avoid lifting"). */
const RESTRICT = String.raw`(?:^|[\s،,.;:(\-])(?:و?لا|ممنوع|يمنع|منع|عدم|تجنب|يتجنب|ابتعد عن|no|avoid|nor|without|restrict(?:ed|ion)?(?: from)?|not? allowed to)\s+`;
const TEXT_RESTRICTIONS: readonly { key: ConstraintKey; re: RegExp }[] = [
  { key: "no_trunk_flexion", re: new RegExp(`${RESTRICT}(?:ال)?(?:انحناء|انحناءه|الانحناء|ينحني|تنحني|انثناء|ثني (?:ال)?(?:جذع|ظهر|عمود)|انحناءات|bend(?:ing)?|flexion|forward bend(?:ing)?|stoop(?:ing)?)`, "i") },
  { key: "no_trunk_twist", re: new RegExp(`${RESTRICT}(?:ال)?(?:التواء|التواءات|لف (?:ال)?(?:جذع|ظهر)|تدوير (?:ال)?(?:جذع|ظهر)|دوران (?:ال)?(?:جذع|ظهر)|twist(?:ing)?|rotation)`, "i") },
  { key: "no_lifting", re: new RegExp(`${RESTRICT}(?:ال)?(?:رفع|حمل)\\s*(?:ال)?(?:احمال|حمل|اثقال|ثقل|اوزان|وزن|اغراض|شي ثقيل|ثقيل)|${RESTRICT}(?:ال)?(?:احمال|اثقال)|${RESTRICT}lift(?:ing)?`, "i") },
  //  "BLT" اختصارُ الجرّاحين للثلاثة معاً (bend · lift · twist).
];
const BLT = /(^|[^a-z])(blt|b\.l\.t)([^a-z]|$)|bend(ing)?\s*[,/،]?\s*lift(ing)?\s*[,/،]?\s*(and|or|&|,)?\s*twist(ing)?/i;

/** **قيودُ المعاينة** — الخانةُ أوّلاً، ثمّ التحمّلُ في وحدة المفاصل، ثمّ ما يقوله النصُّ صراحةً. */
export function examConstraints(assessment: unknown, texts: readonly (string | null | undefined)[]): ExamConstraint[] {
  const out = new Map<ConstraintKey, ExamConstraint>();
  const add = (key: ConstraintKey, source: ExamConstraint["source"], evidenceAr: string) => { if (!out.has(key)) out.set(key, { key, labelAr: CONSTRAINT_LABELS[key], source, evidenceAr }); };
  const a = (assessment && typeof assessment === "object" ? assessment : {}) as Record<string, any>;
  const field = Array.isArray(a?.core?.movementRestrictions) ? (a.core.movementRestrictions as unknown[]).map(String) : [];
  for (const v of field) if ((CONSTRAINT_KEYS as readonly string[]).includes(v)) add(v as ConstraintKey, "exam_field", "خانةُ «قيودُ الحركة والتحميل» في المعاينة");
  const wb = a?.module?.weightBearing;
  if (wb === "non") add("non_weight_bearing", "exam_field", "خانةُ «التحمّل» في المعاينة");
  if (wb === "touch") add("touch_weight_bearing", "exam_field", "خانةُ «التحمّل» في المعاينة");
  if (wb === "partial") add("partial_weight_bearing", "exam_field", "خانةُ «التحمّل» في المعاينة");
  for (const raw of texts) {
    if (!raw || !raw.trim()) continue;
    const t = ` ${norm(raw)} `;
    const quote = raw.trim().length > 120 ? `${raw.trim().slice(0, 117)}…` : raw.trim();
    for (const r of TEXT_RESTRICTIONS) if (r.re.test(t)) add(r.key, "exam_text", `نصُّ المعاينة: «${quote}»`);
    if (BLT.test(t)) for (const k of ["no_trunk_flexion", "no_lifting", "no_trunk_twist"] as const) add(k, "exam_text", `نصُّ المعاينة: «${quote}»`);
  }
  return Array.from(out.values());
}

// ══ متطلّباتُ البند ═════════════════════════════════════════════════════════════════════════════════════
const AR = "[\\u0621-\\u064A\\u066E-\\u06D3]";
/** كلمةٌ عربيةٌ كاملة بسوابقها الشائعة (و · ف · ب · ل · ال) — لا جزءٌ من كلمة أخرى. */
const w = (stems: string) => `(?<!${AR})(?:و|ف)?(?:ب|ل|لل)?(?:ال)?(?:${stems})(?:ه|ها|هم|ك|ي|ين|ان|ات|ا)?(?!${AR})`;
const HAND = w("يد|يدي|يديه|يدين|يدان|كف|كفين|ايدي|اصابع اليد");
const BELOW_KNEE = w("قدم|قدمين|قدمه|اقدام|كاحل|ساق|ساقين|اصابع القدم|ابهام القدم|الحذاء|حذاء|جورب|جوارب|كعب|مشط");
const EN_BELOW_KNEE = /\b(foot|feet|toes?|ankles?|shins?|heels?|sock|socks|shoes?)\b/i;

interface Pattern { re: RegExp; label: string }
//  **أنماطٌ ضيّقة عمداً**: «ثني الركبة» و"bend the knee" و«رفع الساق» و"lift the leg" و«الخطوات» عنواناً ليست انحناءً ولا رفعَ حِملٍ ولا مشياً —
//  فلا تُحسب. وما فات الأنماطَ لا يمرّ متوافقاً: يبقى «لم يُتحقَّق» حتى يراجعه المعتمِد.
const REQ_PATTERNS: Record<"flexion" | "twist" | "lift" | "standing" | "impact", readonly Pattern[]> = {
  flexion: [
    { re: new RegExp(w("انحن\\S*|ينحني|تنحني|انحناء")), label: "انحناء" },
    { re: new RegExp(`${w("ثني|اثن|يثني|تثني")}\\s+${w("جذع|ظهر|عمود فقري|عمود|خصر")}`), label: "ثنيُ الجذع" },
    { re: /(?:يميل|تميل|امل|ميل|مل)\S*\s+(?:\S+\s+){0,2}(?:للامام|الى الامام|نحو الامام)/, label: "ميلُ الجذع إلى الأمام" },
    { re: new RegExp(`${w("لمس|المس|يلمس|تلمس|وصول|الوصول|مد|يمد|تمد|امدد|اوصل|يصل|تصل")}\\s+(?:\\S+\\s+){0,2}${BELOW_KNEE}`), label: "مدُّ اليد إلى القدم" },
    { re: new RegExp(`${w("ركبه|ركبتين|ركبتيك|ركبتيه")}\\s+(?:\\S+\\s+){0,1}(?:الى|نحو|ل)\\s*${w("صدر")}`), label: "الركبةُ إلى الصدر" },
    { re: new RegExp(`${w("نزول|انزل|ينزل|تنزل|وصول|الوصول|مد|يمد")}\\s+(?:\\S+\\s+){0,1}(?:الى|نحو)\\s+${w("ارض")}`), label: "النزولُ إلى الأرض" },
    { re: /\b(bend(ing|s)? (forward|over|down)|forward bend(ing)?|bend(ing)? at the (waist|hips?)|stoop(ing)?|trunk flexion|spinal flexion|lumbar flexion|toe[- ]touch(es)?|touch(ing)? (your |the )?toes|knees? to (the )?chest|reach(ing)? (down |forward )?(to|for|toward|towards) (the |your )?(floor|ground|foot|feet|toes|ankles?|shins?))\b/i, label: "bending / reaching to the foot" },
  ],
  twist: [
    { re: new RegExp(w("التواء|التوي|يلتوي|تلتوي")), label: "التواء" },
    { re: new RegExp(`${w("تدوير|دوران|لف|ادر|يدير|تدير")}\\s+${w("جذع|ظهر|جسم|حوض|كتفين|عمود")}`), label: "تدويرُ الجذع" },
    { re: /\b(twist(ing|s)?|trunk rotation|spinal rotation|torso rotation|rotate (the |your )?(trunk|torso|spine|upper body))\b/i, label: "twisting" },
  ],
  lift: [
    { re: new RegExp(`${w("رفع|ارفع|يرفع|ترفع|حمل|احمل|يحمل")}\\s+(?:\\S+\\s+){0,1}${w("ثقل|اثقال|وزن خارجي|اوزان|احمال|كيس|صندوق|غرض|اغراض|دمبل|دامبل|كتله|قنينه")}`), label: "رفعُ ثقل" },
    { re: new RegExp(w("دمبل|دامبل|دمبلز|اثقال|ثقل حر|كيتل بل|كيتلبل|باربل|كيس رمل")), label: "أثقال" },
    { re: /(?:\d|[٠-٩])+(?:[.,٫](?:\d|[٠-٩])+)?\s*(?:كغم|كغ|كيلو|kg)(?![a-z])/i, label: "حِملٌ بالكيلوغرام" },
    { re: /\b(lift(ing|s)? (a |the |your )?(weights?|loads?|box(es)?|bags?|objects?|dumbbells?|kettlebells?)|carry(ing)? (a |the )?(loads?|bags?|box(es)?|weights?|objects?)|dumbbells?|kettlebells?|barbells?|free weights?|deadlifts?|ankle weights?|(\d+(\.\d+)?)\s?kg)\b/i, label: "lifting / load" },
  ],
  standing: [
    { re: new RegExp(w("واقف|واقفا|وقوف|قف|يقف|تقف|قرفصاء|قرفصه|مشي|امش|يمشي|تمشي|درج|سلم")), label: "وقوفٌ أو مشيٌ على الساق" },
    { re: /\b(stand(ing|s)?|squat(s|ting)?|walk(ing|s)?|step[- ]ups?|stepping|stairs?|lunges?|gait|weight[- ]shift(ing)?|sit[- ]to[- ]stand)\b/i, label: "standing / walking" },
  ],
  impact: [
    { re: new RegExp(w("قفز|اقفز|يقفز|جري|اجر|ركض|اركض")), label: "قفزٌ أو جري" },
    { re: /(?:على|فوق)\s+(?:ساق|رجل|قدم)\s+واحده/, label: "الوقوفُ على ساقٍ واحدة" },
    { re: /\b(hop(s|ping)?|jump(s|ing)?|run(s|ning)?|jog(ging)?|single[- ]leg (stance|squat|stand|balance)|one[- ]leg(ged)? (stance|stand|squat)|bound(ing)?|plyometrics?)\b/i, label: "hopping / jumping / single leg" },
  ],
};
//  **اليدُ تساعد القدمَ أو تدفعها** (البطاقاتُ ١٢٣ و٧٥ و٦٥ في واقعة ٣٢٩٠): فعلُ مساعدةٍ أو مقاومةٍ أو إمساكٍ قبل اليد بثلاث كلماتٍ على الأكثر، أو اليدُ بحرف ملامسةٍ
//  قبل ما تحت الركبة — في بندٍ يخصّ القدمَ أو الكاحل أو الساق. «حرّك اليد» وحدها في تمرين الرسغ ليست مدّاً إلى القدم.
const HAND_ASSIST = new RegExp(`${w("مساعده|بمساعده|يساعد|تساعد|ساعد|ضد|دفع|ادفع|يدفع|اسحب|يسحب|سحب|امسك|يمسك|مسك|بقبضه|شد|يشد")}\\s+(?:\\S+\\s+){0,2}${HAND}`);
const HAND_CONTACT = new RegExp(`${HAND}\\s+(?:\\S+\\s+){0,1}(?:على|تحت|حول|خلف|الى|نحو|عند|فوق)\\s+(?:\\S+\\s+){0,1}${BELOW_KNEE}`);
const EN_HAND_ASSIST = /\b((assist(ed|ing)?|help(ed|ing)?|push(ing)?|pull(ing)?|hold(ing)?|grab(bing)?|press(ing)?)( it| the foot| your foot)? (with|using|against) (your |the |his |her )?hands?|against (your |the )?hands?|hands? (on|under|around|behind|to|against) (the |your )?(foot|feet|toes?|ankles?|shins?))\b/i;

/** القيدُ ⟵ ما يمنعه من المتطلّبات. */
const BLOCKS: Record<ConstraintKey, readonly (keyof typeof REQ_PATTERNS)[]> = {
  no_trunk_flexion: ["flexion"],
  no_trunk_twist: ["twist"],
  no_lifting: ["lift"],
  non_weight_bearing: ["standing", "impact"],
  touch_weight_bearing: ["standing", "impact"],
  partial_weight_bearing: ["impact"],
};
/** الأجهزةُ التي تحمّل الساقَ بطبيعتها. */
export const WEIGHT_BEARING_DEVICES: ReadonlySet<string> = new Set(["robotik"]);

/** نفيٌ قريبٌ قبل المتطلَّب («بلا انحناء» «دون ثني الجذع» «avoid bending» «do not lift») — لا يُحسب. */
const NEG_BEFORE = /(?:^|[\s،,.;:(])(?:و?لا|بلا|بدون|دون|من غير|عدم|تجنب|تجنبي|ابتعد عن|ممنوع|يمنع|no|not|avoid|without|never|don't|do not)\s+(?:\S+\s+){0,1}$/i;
function negatedBefore(t: string, index: number): boolean {
  const before = t.slice(Math.max(0, index - 40), index);
  const clause = before.split(/[.!؟?\n؛;،]/).pop() ?? "";
  return NEG_BEFORE.test(clause);
}

export interface ItemPart { field: string; labelAr: string; text: string | null | undefined }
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
export function itemRequirementHits(parts: readonly ItemPart[], constraints: readonly ExamConstraint[]): RequirementHit[] {
  const hits: RequirementHit[] = [];
  const keys = new Set(constraints.map((c) => c.key));
  if (!keys.size) return hits;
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
      for (const req of BLOCKS[key]) {
        for (const pat of REQ_PATTERNS[req]) {
          const re = new RegExp(pat.re.source, pat.re.flags.includes("g") ? pat.re.flags : `${pat.re.flags}g`);
          for (const m of Array.from(t.matchAll(re))) {
            if (negatedBefore(t, m.index ?? 0)) continue;
            hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: pat.label, excerpt: cut(m.index ?? 0, m[0].length) });
            break;
          }
        }
      }
      if (key === "no_trunk_flexion" && itemTouchesFoot) {
        for (const re of [HAND_ASSIST, HAND_CONTACT]) {
          const m = new RegExp(re.source, "g").exec(t);
          if (m && !negatedBefore(t, m.index)) {
            hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: "مساعدةُ اليد للقدم (مدُّ اليد إلى ما تحت الركبة)", excerpt: cut(m.index, m[0].length) });
            break;
          }
        }
        const e = EN_HAND_ASSIST.exec(raw);
        if (e && !negatedBefore(raw.toLowerCase(), e.index)) hits.push({ constraint: key, field: p.field, fieldLabelAr: p.labelAr, term: "hand assisting the foot", excerpt: excerptAt(raw, e.index, e.index + e[0].length) });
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
}
/** ما يحتاجه الحكمُ من اللقطة — بنيةٌ دنيا لا تستورد `physio_plan_versions` (يستورد هذا الملفّ). */
export interface ConstraintSnapshotView {
  devices: readonly { deviceCode: string; nameAr: string }[];
  phases: readonly { position: number; nameAr: string; education: string | null; educationEn: string | null; notes: string | null; notesEn: string | null;
    exercises: readonly { exerciseId: number; nameAr: string; nameEn: string; doseNote: string | null; doseNoteEn: string | null; note: string | null; noteEn: string | null;
      adaptedAr?: string | null; card: { steps: string | null; stepsEn: string | null } | null }[] }[];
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
export const deviceTarget = (code: string) => `device:${code}`;

interface CheckedItem { target: string; labelAr: string; parts: ItemPart[]; freeText: boolean }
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
        ];
      out.push({
        target: exerciseTarget(ph.position, x.exerciseId), labelAr: `${ph.nameAr} — ${x.nameAr}`, freeText: false,
        parts: [
          { field: "name", labelAr: "اسمُ التمرين", text: x.nameAr }, { field: "nameEn", labelAr: "اسمُ التمرين (إنكليزية)", text: x.nameEn },
          ...instr,
          { field: "equipment", labelAr: "الأداة", text: c?.equipment }, { field: "equipmentEn", labelAr: "الأداة (إنكليزية)", text: c?.equipmentEn },
          { field: "doseNote", labelAr: "ملاحظةُ الجرعة", text: x.doseNote ?? c?.doseNote }, { field: "doseNoteEn", labelAr: "ملاحظةُ الجرعة (إنكليزية)", text: x.doseNoteEn ?? c?.doseNoteEn },
          { field: "note", labelAr: "ملاحظةُ البند", text: x.note }, { field: "noteEn", labelAr: "ملاحظةُ البند (إنكليزية)", text: x.noteEn },
        ],
      });
    }
    const phaseParts: ItemPart[] = [
      { field: "education", labelAr: "تعليمُ المرحلة", text: ph.education }, { field: "educationEn", labelAr: "تعليمُ المرحلة (إنكليزية)", text: ph.educationEn },
      { field: "notes", labelAr: "ملاحظاتُ المرحلة", text: ph.notes }, { field: "notesEn", labelAr: "ملاحظاتُ المرحلة (إنكليزية)", text: ph.notesEn },
    ];
    if (phaseParts.some((p) => p.text && p.text.trim())) out.push({ target: phaseTextTarget(ph.position), labelAr: `${ph.nameAr} — التعليمُ والملاحظات`, parts: phaseParts, freeText: true });
  }
  if ((s.texts.homeProgramAr ?? "").trim() || (s.texts.homeProgramEn ?? "").trim()) {
    out.push({ target: HOME_TARGET, labelAr: "البرنامجُ المنزليّ", freeText: true, parts: [
      { field: "homeProgramAr", labelAr: "البرنامجُ المنزليّ", text: s.texts.homeProgramAr }, { field: "homeProgramEn", labelAr: "البرنامجُ المنزليّ (إنكليزية)", text: s.texts.homeProgramEn }] });
  }
  return out;
}

/**
 * **الحكم** — لكلّ بند: مخالفةٌ (مانعةٌ لا تُراجَع) أو «لم يُتحقَّق من توافقه» (مانعةٌ حتى يراجعها المعتمِد ببصمتها) أو متوافق.
 * والتمارينُ التي لا قيدَ يخصّها (لا قيود) لا تُحكم. والأجهزةُ: روبوتُ المشي ضدّ قيود التحمّل مخالفةٌ دائماً.
 */
export function constraintVerdict(s: ConstraintSnapshotView, constraints: readonly ExamConstraint[], cards: ReadonlyMap<number, ConstraintCardTexts>): ConstraintVerdict {
  const findings: ConstraintFinding[] = [];
  const reviewed: string[] = [];
  if (!constraints.length) return { constraints: [], findings, reviewedTargets: reviewed };
  const keys = constraints.map((c) => c.key).sort();
  const labels = (ks: readonly ConstraintKey[]) => ks.map((k) => CONSTRAINT_LABELS[k]).join("؛ ");
  const reviews = new Map((s.constraintReviews ?? []).map((r) => [r.target, r]));
  for (const it of itemsOf(s, cards)) {
    const hits = itemRequirementHits(it.parts, constraints);
    const fingerprint = stableFingerprint({ keys, parts: it.parts.map((p) => [p.field, (p.text ?? "").trim()]) });
    if (hits.length) {
      const ks = Array.from(new Set(hits.map((h) => h.constraint)));
      findings.push({ target: it.target, itemLabelAr: it.labelAr, kind: "violation", constraints: ks, hits, fingerprint,
        reasonAr: `«${it.labelAr}» يخالف قيداً صريحاً في المعاينة (${labels(ks)}): ${hits.map((h) => `${h.fieldLabelAr} — ${h.term}: «${h.excerpt}»`).join("؛ ")}`,
        fixAr: it.freeText
          ? "عدّل النصَّ فيُزال منه ما يخالف القيد، ثمّ يُعاد الفحص"
          : "أزل التمرين، أو اكتب تعليماتٍ معدَّلة تحلّ محلَّ تعليمات البطاقة بلا ما يخالف القيد (مثل «يساعد المعالجُ وحده — لا تمتدّ يدُ المريض إلى قدمه»)، أو استبدله ببطاقةٍ متوافقة — ولا يرفع المنعَ إقرارٌ ولا مراجعة" });
      continue;
    }
    const r = reviews.get(it.target);
    if (r && r.fingerprint === fingerprint) { reviewed.push(it.target); continue; }
    findings.push({ target: it.target, itemLabelAr: it.labelAr, kind: "unverified", constraints: keys as ConstraintKey[], hits: [], fingerprint,
      reasonAr: `«${it.labelAr}»: لم يُتحقَّق من توافقه مع قيود المعاينة (${labels(keys as ConstraintKey[])})${r ? " — تغيّر بعد مراجعته فسقطت المراجعة" : ""}`,
      fixAr: "راجِع نصَّه كاملاً: إن كان متوافقاً فعلِّمه «راجعتُه: متوافق»، وإلّا فأزله أو عدّله" });
  }
  const wbKeys = keys.filter((k) => k === "non_weight_bearing" || k === "touch_weight_bearing") as ConstraintKey[];
  if (wbKeys.length) {
    for (const d of s.devices) {
      if (!WEIGHT_BEARING_DEVICES.has(d.deviceCode)) continue;
      findings.push({ target: deviceTarget(d.deviceCode), itemLabelAr: d.nameAr, kind: "violation", constraints: wbKeys, hits: [], fingerprint: stableFingerprint({ keys, d: d.deviceCode }),
        reasonAr: `«${d.nameAr}» يحمّل الساقَ وقيدُ المعاينة: ${labels(wbKeys)}`, fixAr: "أزل الجهازَ من الخطّة" });
    }
  }
  return { constraints: constraints.slice(), findings, reviewedTargets: reviewed };
}

/** رمزا البوّابة — في سجلّ البوّابات وفي ٤٠٩ الاعتماد. */
export const CONSTRAINT_VIOLATION_CODE = "exam_constraint_violation";
export const CONSTRAINT_UNVERIFIED_CODE = "exam_constraint_unverified";
export const CONSTRAINT_REASONS: Record<string, string> = {
  [CONSTRAINT_VIOLATION_CODE]: "بندٌ يخالف قيداً طبّياً صريحاً في المعاينة — لا يُعتمد حتى يُزال أو يُعدَّل أو يُستبدل",
  [CONSTRAINT_UNVERIFIED_CODE]: "بندٌ لم يُتحقَّق من توافقه مع قيدٍ طبّيّ صريح — لا يُعتمد حتى يُراجع أو يُستبدل",
};

/** هل تخصّ ملاحظةُ المراجِع أو المدقّق قيداً طبّياً؟ — فلا يرفعها إقرار، وتُحلّ بزوال المخالفة عن الخطّة نفسِها. */
const ISSUE_CONSTRAINT_TERMS = /(انحن|انثن|ثني الجذع|التواء|رفع (?:ال)?(?:احمال|اثقال)|تحمل|تحميل|قيد|قيود|الجراح|ممنوع|bend|flexion|twist|lift|weight[- ]bearing|restriction|surgeon|precaution|contraindicat)/i;
export function isConstraintIssue(i: { severity?: string; area?: string; problemAr?: string; problemEn?: string }): boolean {
  if (i.severity !== "major" && i.severity !== "critical") return false;
  if (i.area === "contraindication" || i.area === "approver_constraint") return true;
  return ISSUE_CONSTRAINT_TERMS.test(normalizeArabicForSearch(`${i.problemAr ?? ""} ${i.problemEn ?? ""}`));
}
