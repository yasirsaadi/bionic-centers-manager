// **خصوصيةُ المريض في وكيل Opus** (§4.ha) — لا اسمَ ولا هاتفَ ولا رمزَ ملفٍّ ولا رقمَ هويّة يخرج إلى النموذج أو إلى بحث الويب، أبداً.
//
// ثلاثُ طبقات: (١) لا يُبنى السياقُ منها أصلاً (`context.ts` لا يقرأ هذه الأعمدة للنصّ)، (٢) النصوصُ الحرّة التي كتبها الموظّفون عن المريض
// (المعاينة · الأجوبة · ملاحظاتُ الاعتماد) تُنقّى (`redactAuthoredText`)، (٣) حارسٌ أخير على كلّ ما يكتبه الخادمُ قبل الإرسال
// (`findAuthoredLeaks`) وعلى كلّ استعلام بحثٍ أو رابطٍ يطلبه النموذج (`findQueryLeaks`).
// **والمطابقةُ بالاسم الكامل أو باسمين متتاليين** — لا باسمٍ واحد («علي» = «على» بعد التطبيع، و«حسن» في «تحسّن»)؛
// **والأرقامُ أرقامُ المريض وحده** — لا «أيُّ سبعة أرقام» فيسقط رقمُ PMID أو DOI.

import { AI_BRAND } from "./ai_brand";

export interface IdentifierSet {
  fullNames: string[];
  namePairs: string[];
  latinPairs: string[];
  exact: string[];
  digitRuns: string[];
}

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
export function asciiDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => String(AR_DIGITS.includes(d) ? AR_DIGITS.indexOf(d) : FA_DIGITS.indexOf(d)));
}

/** تطبيعٌ للمقارنة: بلا تشكيل ولا تطويل، والألفات ألفٌ، والتاءُ المربوطة هاء، والياءُ ياء، واللاتينيُّ صغير، والفواصلُ فراغٌ واحد. */
export function normalizeForMatch(s: string): string {
  return asciiDigits(String(s ?? ""))
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .toLowerCase()
    .replace(/[^0-9A-Za-z\u00C0-\u024F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, " ")
    .trim();
}

/** نقلٌ لاتينيٌّ شائع لأسماءٍ عراقية — لاستعلامات البحث وحدها (`findQueryLeaks`). */
const LATIN: Record<string, string[]> = {
  "محمد": ["muhammad", "mohammed", "mohamed", "mohammad", "muhammed"], "علي": ["ali"], "حسين": ["hussein", "hussain", "husain", "hussien"],
  "حسن": ["hassan", "hasan"], "احمد": ["ahmed", "ahmad"], "عباس": ["abbas"], "جعفر": ["jaafar", "jafar"], "كاظم": ["kadhim", "kazem", "kadhem"],
  "مهدي": ["mahdi", "mehdi"], "عبد": ["abd", "abdul"], "فاطمه": ["fatima", "fatma"], "زهراء": ["zahraa", "zahra"], "زينب": ["zainab", "zaynab"],
  "مريم": ["maryam", "mariam"], "نور": ["noor", "nour"], "سجاد": ["sajjad", "sajad"], "مصطفي": ["mustafa", "mostafa"], "يوسف": ["yousif", "yousef", "yusuf"],
  "عمر": ["omar", "umar"], "خالد": ["khalid", "khaled"], "سالم": ["salem", "salim"], "سليم": ["salim", "saleem"], "ياسر": ["yasir", "yaser", "yasser"],
  "كريم": ["kareem", "karim"], "جاسم": ["jassim", "jasim"], "رضا": ["ridha", "reza", "rida"], "حيدر": ["haider", "hayder"], "عماد": ["imad", "emad"],
  "سعد": ["saad"], "رقيه": ["ruqaya", "ruqayya"], "ايوب": ["ayoub", "ayub"], "صادق": ["sadiq", "sadeq"], "باقر": ["baqir", "baqer"],
};

/** **كلماتُ النظام لا تصنع هويّة** (تقريرُ وكيل المتصفّح — الحالتان ٦ و١٢): اسمُ المنتج يكتبه الخادمُ نفسُه في أسباب البوّابات
 *  وملاحظات المراحل («لم يختره Bionic AI»)، فاسمٌ تجريبيّ فيه «Bionic AI» كان يوقف الوظيفةَ بعد أن دُفع ثمنُها.
 *  فزوجٌ فيه كلمةٌ منها لا يُعدّ، والاسمُ الكاملُ المكوَّنُ منها وحدها لا يُعدّ. */
export const SYSTEM_NAME_TOKENS: ReadonlySet<string> = new Set([...normalizeForMatch(AI_BRAND).split(" "), "opus", "claude"].filter(Boolean));
const isSystemToken = (t: string) => SYSTEM_NAME_TOKENS.has(t);

function digitsOf(s: string | null | undefined): string {
  return asciiDigits(String(s ?? "")).replace(/\D/g, "");
}

export function patientIdentifierSet(p: {
  name?: string | null; phones?: (string | null | undefined)[]; patientCode?: string | null; nationalIds?: (string | null | undefined)[];
  companionNames?: (string | null | undefined)[];
}): IdentifierSet {
  const names = [p.name, ...(p.companionNames ?? [])].map((n) => normalizeForMatch(n ?? "")).filter((n) => n.length >= 2);
  const fullNames: string[] = [];
  const namePairs: string[] = [];
  const latinPairs: string[] = [];
  for (const n of names) {
    const toks = n.split(" ").filter(Boolean);
    if (toks.length >= 1 && !toks.every(isSystemToken)) fullNames.push(n);
    for (let i = 0; i + 1 < toks.length; i++) {
      if (isSystemToken(toks[i]) || isSystemToken(toks[i + 1])) continue;
      namePairs.push(`${toks[i]} ${toks[i + 1]}`);
      for (const a of LATIN[toks[i]] ?? []) for (const b of LATIN[toks[i + 1]] ?? []) latinPairs.push(`${a} ${b}`);
    }
  }
  const runs = new Set<string>();
  for (const ph of p.phones ?? []) {
    const d = digitsOf(ph);
    if (d.length < 7) continue;
    runs.add(d);
    const local = d.startsWith("964") ? d.slice(3) : d.startsWith("00964") ? d.slice(5) : d;
    const noZero = local.replace(/^0/, "");
    for (const v of [local, noZero, `964${noZero}`, `0${noZero}`]) if (v.length >= 7) runs.add(v);
    if (noZero.length >= 9) runs.add(noZero.slice(-9));
  }
  for (const id of p.nationalIds ?? []) { const d = digitsOf(id); if (d.length >= 6) runs.add(d); }
  const code = String(p.patientCode ?? "").trim();
  const codeDigits = digitsOf(code);
  if (codeDigits.length >= 4) runs.add(codeDigits);
  return {
    fullNames: Array.from(new Set(fullNames)), namePairs: Array.from(new Set(namePairs)), latinPairs: Array.from(new Set(latinPairs)),
    exact: code ? [code.toLowerCase()] : [], digitRuns: Array.from(runs).sort((a, b) => b.length - a.length),
  };
}

const wordRe = (phrase: string) => new RegExp(`(^|\\s)${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`);

/** **مطابِقُ الأرقام للتنقية** (وللكشف في القصير وحده — الطويلُ بـ`hasDigitRun`): رقمُ المريض امتدادٌ واحد بشكل هاتف — بين أرقامه فواصلُ الهاتف وحدها (فراغ - . ( ))،
 *  وقبله «+» أو «00» اختياراً، ولا رقمَ ملاصقٌ قبله ولا بعده. فأرقامٌ منفصلة بفواصل («7, 0, 0 …» في JSON) لا تُجمع رقماً واحداً.
 *  والقصيرُ (رمزُ الملفّ) متّصلٌ بلا فواصل — «12.34» ليس «1234». */
function digitRunRe(r: string, flags = ""): RegExp {
  const sep = r.length >= 7 ? "[\\s\\-.()]{0,2}" : "";
  //  «+964» أو «00964» ملاصقاً للصيغة المحلّية بصفرها («+96407701234567» — خطأٌ شائع) يُنقّى كلُّه.
  const cc = r.length >= 7 ? `(?:964${sep})?` : "";
  return new RegExp(`(?<!\\d)(?:\\+|00)?${cc}${r.split("").join(sep)}(?!\\d)`, flags);
}

/** **الكشفُ يفشل مغلقاً** (مراجعةُ المرحلة): الطويلُ (٩ أرقام فأكثر) يُبحث عنه داخل أرقام كلّ مقطعٍ بعد نزع فواصل الهاتف كلّها
 *  («0770 - 123 - 4567» · «0770/123/4567» · «0770_123_4567» · «+96407701234567» · رقمٌ ملاصق بعده) — والمقاطعُ تفصلها علاماتُ
 *  القوائم وJSON («, ; : [ ] { } " وسطرٌ جديد») فلا تُجمع أرقامٌ منفصلة («[7, 0, 0 …, 106]») هاتفاً. والقصيرُ مطابقةٌ محدودة كما في التنقية. */
const SEGMENT_BREAK = /[,;:\[\]{}"\n]/;
function hasDigitRun(text: string, r: string): boolean {
  if (r.length < 9) return digitRunRe(r).test(text);
  return text.split(SEGMENT_BREAK).some((seg) => digitsOf(seg.replace(/[\s\-()+./_]/g, "")).includes(r));
}

/** ما يطابق في نصٍّ واحد — أنواعُ المطابقة لا قيمُها (لا يُكتب اسمُ المريض في سجلّ). */
function matchesIn(text: string, ids: IdentifierSet, withLatin: boolean): string[] {
  const out: string[] = [];
  const norm = ` ${normalizeForMatch(text)} `;
  const lower = asciiDigits(String(text ?? "")).toLowerCase();
  if (ids.fullNames.some((n) => n.includes(" ") ? wordRe(n).test(norm) : false)) out.push("full_name");
  if (ids.namePairs.some((n) => wordRe(n).test(norm))) out.push("name_pair");
  if (withLatin && ids.latinPairs.some((n) => wordRe(n).test(norm))) out.push("latin_name");
  if (ids.exact.some((c) => lower.includes(c))) out.push("patient_code");
  if (ids.digitRuns.some((r) => hasDigitRun(lower, r))) out.push("digits");
  return out;
}

export function findAuthoredLeaks(text: string, ids: IdentifierSet): string[] { return matchesIn(text, ids, false); }
export function findQueryLeaks(query: string, ids: IdentifierSet): string[] { return matchesIn(query, ids, true); }

/** **ينقّي نصّاً كتبه موظّفٌ عن المريض** — الاسمُ واسمان متتاليان وأرقامُه ورمزُه ⟵ «[محذوف]». نصُّ المكتبة لا يمرّ هنا. */
export function redactAuthoredText(text: string | null | undefined, ids: IdentifierSet): string {
  let s = String(text ?? "");
  if (!s) return s;
  s = asciiDigits(s);
  for (const c of ids.exact) s = s.replace(new RegExp(c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[REDACTED]");
  for (const r of ids.digitRuns) s = s.replace(digitRunRe(r, "g"), "[REDACTED]");
  //  الأسماءُ: تُطابَق على النصّ المطبَّع كلمةً كلمة، ثمّ تُحذف كلماتُها الأصلية بمواضعها.
  const phrases = [...ids.fullNames.filter((n) => n.includes(" ")), ...ids.namePairs].sort((a, b) => b.length - a.length);
  if (!phrases.length) return s;
  const tokens: { raw: string; norm: string; start: number; end: number }[] = [];
  const re = /[0-9A-Za-z\u00C0-\u024F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) tokens.push({ raw: m[0], norm: normalizeForMatch(m[0]), start: m.index, end: m.index + m[0].length });
  const cut: [number, number][] = [];
  for (const ph of phrases) {
    const parts = ph.split(" ");
    for (let i = 0; i + parts.length <= tokens.length; i++) {
      if (parts.every((p, j) => tokens[i + j].norm === p)) cut.push([tokens[i].start, tokens[i + parts.length - 1].end]);
    }
  }
  cut.sort((a, b) => b[0] - a[0]);
  let lastStart = Number.POSITIVE_INFINITY;
  for (const [a, b] of cut) {
    if (b > lastStart) continue;
    s = `${s.slice(0, a)}[REDACTED]${s.slice(b)}`;
    lastStart = a;
  }
  return s;
}

/** **التنقيةُ في العمق** (§4.hb ٣.٣) — كلُّ نصٍّ في كائن «التعديل» (الخطّةُ السابقة واللقطةُ وأسبابُ النسخ وملاحظاتُ الطلبات) يُنقّى قبل أن يُرسَل:
 *  المعتمِدُ قد يكتب اسمَ المريض في احتياطٍ أو سبب، ولا يصل النموذجَ. المفاتيحُ والأرقامُ كما هي. */
export function redactDeep<T>(value: T, ids: IdentifierSet): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return redactAuthoredText(v, ids);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

/** **لا صدى للملاحظة** (§4.hb ٣.٦): يُحذف من نصّ Opus المرسَل للفاحص كلُّ جملةٍ فيها ستُّ كلماتٍ متتالية من ملاحظة المعتمِد — فلا تصل الفاحصَ.
 *  والملاحظةُ القصيرة (أقلُّ من ستّ كلمات) تُطابَق بطولها كلِّه — «أزل الليزر لوجود ورم» تُحذف جملتُها لا تمرّ. */
export function stripNoteEcho(text: string, note: string | null | undefined, run = 6): string {
  const words = (s: string) => normalizeForMatch(s).split(" ").filter(Boolean);
  const nw = words(note ?? "");
  if (!nw.length) return text;
  run = Math.min(run, nw.length);
  const grams = new Set<string>();
  for (let i = 0; i + run <= nw.length; i++) grams.add(nw.slice(i, i + run).join(" "));
  const sentences = String(text ?? "").split(/(?<=[.!؟?\n،؛])\s*/);
  return sentences.filter((s) => {
    const w = words(s);
    for (let i = 0; i + run <= w.length; i++) if (grams.has(w.slice(i, i + run).join(" "))) return false;
    return true;
  }).join(" ").trim();
}
