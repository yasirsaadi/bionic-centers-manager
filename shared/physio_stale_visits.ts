// **زيارةٌ بعد آخر الخطّة في نصٍّ منسوخ** (§4.iv — إعادةُ اختبار وكيل كروم؛ وكانت تنبيهاً لا منعاً في §4.ip).
// نصوصُ المرحلة تُنسخ من البروتوكول بحرفها؛ فإن قصُرت الخطّةُ عنه بقي «وفي الجلسة ٢٤: تمديدٌ واحد بستّ جلسات (حتى ٣٠ …)» في خطّة كتفٍ من ١٦ زيارة،
// وطُبع مرّتين («ينتقل حين» وملخّصُ المعالج). القرارُ الآن **منعٌ لا تنبيه**: الجملةُ التي تذكر زيارةً بعد آخر زيارةٍ في الخطّة تُحذف من نصّ المرحلة
// (الأصلُ باقٍ في البروتوكول)، وإن كانت قاعدةَ تمديدٍ كُتب مكانها سطرٌ محسوب لا رقمَ سريريّاً فيه: التمديدُ يُقرَّر عند الزيارة الأخيرة بتعديل الخطّة.
// **ويُطبَّق حين يقصُر عددُ الخطّة عن البروتوكول وحده** (`staleCleanupApplies`): في خطّةٍ بعدد البروتوكول «تمديدٌ بستّ (حتى ٣٠)» بعد آخر زيارةٍ مقصود.
// قاعدةٌ صرفة بلا قاعدة بيانات — تستعملها كتابةُ الخطّة (`buildLibraryPlan`) وبوّاباتُ كلّ نسخة (`applyEditGates`) والعرضُ والطباعة.
import { toEnglishDigits } from "./digits";

const N = "(\\d+)";
//  ما بعد الرقم يقول إنه ليس رقمَ زيارة: وحدةٌ أو «٪» أو «°» أو كسرٌ — «جلسة ٤٥ دقيقة» و«الجلسات ٩٢٪» مدّةٌ ونسبة (مراجعةُ التحقّق).
const NOT_VISIT = `[-–—\\u066A%°]|[.,]\\d|\\d|دقيق|ثاني|مر|كغ|كيلو|سم|متر|مم|درج|اسبوع|أسبوع|يوم|شهر|ساع|نقط|خطو|ضرب|نبض|واط|هرتز|ملي`;
const NOT_VISIT_EN = `[-–—%°×]|[.,]\\d|\\d|(?:times?|minutes?|mins?\\b|seconds?|secs?\\b|hours?|days?|weeks?|months?|kg|cm|mm|m\\b|metres?|meters?|reps?\\b|sets?\\b|x\\b|a day|a week|per\\b|daily|weekly)`;
const STALE_PATTERNS: readonly RegExp[] = [
  new RegExp(`(?:الجلسات|الجلسة|الزيارات|الزيارة|جلسات|جلسة|زيارات|زيارة)\\s*${N}(?:\\s*[-–—]\\s*${N})?(?!\\s*(?:${NOT_VISIT}))`, "g"),
  //  «حتى ٢٤» عددَ زيارات — لا «حتى ٥ من ١٠» ولا «حتى ٣٠ ثانية» ولا «حتى ٨٠٪» ولا «حتى ١٠–١٥ دقيقة».
  new RegExp(`حت[ىي]\\s*${N}(?!\\s*(?:${NOT_VISIT}|من))`, "g"),
  //  وبالإنكليزية الحارسُ نفسُه (مراجعةُ التحقّق): «home sessions 5–10 times a day» تكرارٌ لا رقمَ زيارة — كان يحذف جملةَ الهدف الإنكليزية وحدها.
  new RegExp(`\\b(?:sessions?|visits?)\\s*${N}(?:\\s*(?:-|–|—|to)\\s*${N})?(?!\\s*(?:${NOT_VISIT_EN}))`, "gi"),
  new RegExp(`\\(\\s*(?:to|until)\\s+${N}\\s*\\)`, "gi"),
];
const stripMarks = (t: string) => toEnglishDigits(t).replace(/[ً-ْٰـ]/g, "");
/** كلُّ أرقام الزيارات التي يذكرها النصّ. */
export function visitNumbers(text: string | null | undefined): number[] {
  const t = stripMarks(String(text ?? ""));
  const out = new Set<number>();
  for (const re of STALE_PATTERNS) for (const m of Array.from(t.matchAll(re))) {
    for (const g of m.slice(1)) { const n = g === undefined ? NaN : Number(g); if (Number.isInteger(n) && n >= 1) out.add(n); }
  }
  return Array.from(out).sort((a, b) => a - b);
}
/** أرقامُ الزيارات التي يذكرها النصّ وتتجاوز آخرَ زيارة. */
export function staleVisitNumbers(text: string | null | undefined, total: number): number[] {
  return visitNumbers(text).filter((n) => n > total);
}

/** يُنظَّف النصُّ حين يقصُر عددُ الخطّة عن عدد البروتوكول وحده — وفي خطّةٍ بعدده (أو أطول) يبقى التمديدُ بعد آخر زيارةٍ كما كتبه البروتوكول. */
export const staleCleanupApplies = (total: number | null | undefined, protocolTotal: number | null | undefined): total is number =>
  typeof total === "number" && total >= 1 && typeof protocolTotal === "number" && total < protocolTotal;

const EXTENSION_RE = /تمديد|يمدد|تمدد|extension|extend/i;
//  **قاعدةُ التمديد نفسُها** («تمديدٌ واحد بستّ جلسات (حتى ٣٠)» · «one extension of six sessions») — تُحذف ولو ذكرت طبيباً أو زيارةً داخل الخطّة.
const EXTENSION_RULE_RE = /تمديد\s+(?:واحد|ب)|\b(?:one|an?)\s+extension\s+of\b/i;
//  **قاعدةُ سلامةٍ أو إحالة** (طبيبٌ · جرّاحٌ · طوارئ · مستشفى) — لا تُحذف لأنّ رقمَ زيارةٍ فيها بعد آخر الخطّة (مراجعةُ التحقّق: «في الجلسة ١٢ … إلى الطبيب قبل
//  الجلسة ١٦» في خطّةٍ من ١٤ كانت تُحذف كلُّها). و«ولا علامةَ إحالة» نفيٌ لا إحالة، فلا تدخل.
const SAFETY_RE = /طبيب|جراح|طوارئ|مستشفى|doctor|surgeon|physician|emergenc|hospital/i;
/**
 * **أتُحذف هذه الجملة؟** (وفيها زيارةٌ بعد `total`) — قاعدةُ التمديد نعم؛ وقاعدةُ السلامة والإحالة لا (تبقى بحرفها)؛ وجملةٌ تذكر زيارةً داخل الخطّة أيضاً
 * لا (القاعدةُ ما زالت تنطبق داخل الخطّة)؛ وما بقي — جملةٌ كلُّ زياراتها بعد آخر الخطّة («وقد يخرج قبل الجلسة ٢٤») — نعم.
 */
function clauseDropped(clause: string, total: number): boolean {
  const c = stripMarks(clause);
  if (EXTENSION_RULE_RE.test(c)) return true;
  if (SAFETY_RE.test(c)) return false;
  return !visitNumbers(c).some((n) => n <= total);
}
/** السطرُ المحسوب مكان قاعدة التمديد المحذوفة — بلا رقمٍ سريريّ (عددُ التمديد ومعيارُه في البروتوكول لا في الخطّة القصيرة). */
export const extensionAtLastVisitText = (total: number, lang: "ar" | "en") => lang === "en"
  ? `Any extension is decided at the plan's last visit (${total}) by amending the plan — this plan has no visit after it.`
  : `التمديدُ — إن احتاجه المريض — يُقرَّر عند الزيارة الأخيرة في الخطّة (${total}) بتعديل الخطّة؛ ولا زيارةَ في هذه الخطّة بعدها.`;
//  حدودُ الجملة داخل السطر: «؛» و«;» ونهايةُ الجملة (. ! ؟ ?) ثمّ فراغ. والأسطرُ وحدها حدودٌ أيضاً (والنقطةُ «•» أوّلُ السطر جزءٌ منه).
const CLAUSE_SPLIT = /(\s*[؛;]\s*|(?<=[.!؟?])\s+)/;

export interface StaleClauseResult { text: string | null; removed: string[]; extension: boolean }
/**
 * **يحذف من النصّ الجملةَ التي تذكر زيارةً بعد `total`** — قاعدةَ التمديد، وما لا يذكر إلّا زياراتٍ بعدها (`clauseDropped`)؛ وقاعدةُ السلامة والإحالة وما يذكر
 * زيارةً داخل الخطّة يبقيان بحرفهما. وإن كانت إحدى المحذوفات قاعدةَ تمديد أُلحق السطرُ المحسوب
 * (`extensionAtLastVisitText`) مرّةً. وبلا شيءٍ يُحذف ⟵ النصُّ كما هو.
 */
export function dropStaleVisitClauses(text: string | null | undefined, total: number, lang: "ar" | "en" = "ar"): StaleClauseResult {
  if (text == null || !String(text).trim() || !staleVisitNumbers(text, total).length) return { text: text ?? null, removed: [], extension: false };
  const removed: string[] = [];
  let extension = false;
  const outLines: string[] = [];
  for (const line of String(text).split("\n")) {
    if (!line.trim()) { outLines.push(line); continue; }
    const parts = line.split(CLAUSE_SPLIT);
    const kept: string[] = [];
    let dropped = false;
    for (let i = 0; i < parts.length; i += 2) {
      const clause = parts[i] ?? "", sep = parts[i + 1] ?? "";
      if (clause.trim() && staleVisitNumbers(clause, total).length && clauseDropped(clause, total)) {
        removed.push(clause.trim());
        if (EXTENSION_RE.test(stripMarks(clause))) extension = true;
        dropped = true;
        continue;
      }
      kept.push(clause + sep);
    }
    if (!dropped) { outLines.push(line); continue; }
    //  الفاصلُ الأخير بعد جملةٍ محذوفة لا يبقى معلَّقاً («…؛» ⟵ «…»)، وسطرٌ حُذف كلُّه لا يبقى فارغاً.
    const joined = kept.join("").replace(/\s*[؛;]\s*$/, "").trimEnd();
    if (joined.replace(/^[\s•\-–*]+/, "").trim()) outLines.push(joined);
  }
  let out = outLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (extension) {
    const line = extensionAtLastVisitText(total, lang);
    if (!out.includes(line)) out = out ? `${out}\n${line}` : line;
  }
  return { text: out || null, removed, extension };
}

/** خاناتُ نصّ المرحلة المنسوخة من البروتوكول — بالعربية والإنكليزية. */
export const STALE_PHASE_FIELDS = [
  ["goals", "الأهداف", "ar"], ["goalsEn", "الأهداف بالإنكليزية", "en"], ["progressCriteria", "معاييرُ الانتقال", "ar"],
  ["progressCriteriaEn", "معاييرُ الانتقال بالإنكليزية", "en"], ["education", "التثقيف", "ar"], ["educationEn", "التثقيف بالإنكليزية", "en"],
  ["notes", "الملاحظات", "ar"], ["notesEn", "الملاحظات بالإنكليزية", "en"],
] as const;
type StaleField = (typeof STALE_PHASE_FIELDS)[number][0];
export type StalePhase = { position: number } & { [K in StaleField]?: string | null };
export interface StalePhaseChange { position: number; field: StaleField; labelAr: string; numbers: number[]; before: string | null; after: string | null; removed: string[] }

/** **مراحلُ بلا زيارةٍ بعد آخر الخطّة** — نسخةٌ جديدة (لا تُعدَّل المُدخَلة)، وما تغيّر لكلّ مرحلةٍ وخانة. */
export function stripStaleVisitPhases<T extends StalePhase>(phases: readonly T[], total: number): { phases: T[]; changes: StalePhaseChange[] } {
  const changes: StalePhaseChange[] = [];
  const out = phases.map((ph) => {
    let next: T = ph;
    for (const [k, labelAr, lang] of STALE_PHASE_FIELDS) {
      const before = ph[k];
      if (typeof before !== "string") continue;
      if (!staleVisitNumbers(before, total).length) continue;
      const r = dropStaleVisitClauses(before, total, lang);
      if (r.text === before) continue;
      //  ما حُذف وحده — قاعدةُ السلامة الباقية بزيارةٍ بعد آخر الخطّة لا تُذكر «محذوفة».
      const numbers = Array.from(new Set(r.removed.flatMap((c) => staleVisitNumbers(c, total)))).sort((a, b) => a - b);
      if (next === ph) next = { ...ph };
      (next as StalePhase)[k] = r.text;
      changes.push({ position: ph.position, field: k, labelAr, numbers, before, after: r.text, removed: r.removed });
    }
    return next;
  });
  return { phases: out, changes };
}

/** نصُّ السجلّ لما حُذف — بالأرقام اللاتينية (قاعدةُ المالك). */
export function staleChangeReasonAr(c: StalePhaseChange, total: number): string {
  return `حُذف من المرحلة ${c.position} (${c.labelAr}) ما يذكر ${c.numbers.length > 1 ? "الزيارات" : "الزيارة"} ${c.numbers.join("، ")} وآخرُ زيارةٍ في الخطّة ${total}`
    + " — والتمديدُ يُقرَّر عند الزيارة الأخيرة بتعديل الخطّة (النصُّ الأصليّ باقٍ في البروتوكول)";
}

/** **للعرض والطباعة**: لقطةٌ بمراحلَ نظيفة حين يقصُر عددُها عن البروتوكول — لخطّةٍ اعتُمدت قبل هذا الإصلاح ونصُّها المنسوخ باقٍ فيها. */
export function snapshotWithoutStaleVisits<S extends { totalSessions: number | null; phases: readonly StalePhase[] }>(s: S, protocolTotal: number | null | undefined): S {
  if (!staleCleanupApplies(s.totalSessions, protocolTotal)) return s;
  const r = stripStaleVisitPhases(s.phases, s.totalSessions as number);
  return r.changes.length ? { ...s, phases: r.phases } : s;
}
