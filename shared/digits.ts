// **الأرقامُ الإنكليزية في التطبيق كلِّه** — قرارُ المالك ٢٠٢٦-١١-٢٩: كلُّ رقمٍ يُعرض (المبالغُ والتواريخُ والأوقاتُ والأعدادُ والنسبُ
// والهواتفُ والرموز) بأرقام 0-9 لا بالهندية (٠-٩) ولا الفارسية (۰-۹)، والنصُّ العربيُّ واتّجاهُه كما هما.
// والفاصلةُ العشرية «٫» ⟵ «.»، وفاصلُ الآلاف «٬» ⟵ «,»، و«٪» ⟵ «%».
// هذا الملفُّ **المصدرُ الوحيد**: كلُّ تنسيقٍ للعرض يمرّ به، وكلُّ تطبيعٍ لمدخلٍ رقميّ كذلك (`toEnglishDigits`).

/** المحلّيةُ العربية بأرقامٍ لاتينية — أسماءُ الأشهر والأيّام عربية، والأرقامُ 0-9. */
export const AR_LATN_LOCALE = "ar-IQ-u-nu-latn";
export const BAGHDAD_TZ = "Asia/Baghdad";

const AR_ZERO = 0x0660;
const FA_ZERO = 0x06f0;
const NON_LATIN_DIGIT = /[٠-٬۰-۹]/;
const NON_LATIN_DIGITS_G = /[٠-٬۰-۹]/g;

/** هل في النصّ رقمٌ هنديّ أو فارسيّ أو فاصلةٌ عربية؟ */
export const hasNonLatinDigits = (s: string): boolean => NON_LATIN_DIGIT.test(s);

/** ٠-٩ و۰-۹ ⟵ 0-9، و«٫» ⟵ «.»، و«٬» ⟵ «,»، و«٪» ⟵ «%». وما عداها كما هو. */
export function toEnglishDigits(value: string): string {
  if (!NON_LATIN_DIGIT.test(value)) return value;
  return value.replace(NON_LATIN_DIGITS_G, (ch) => {
    const c = ch.charCodeAt(0);
    if (c >= FA_ZERO && c <= FA_ZERO + 9) return String(c - FA_ZERO);
    if (c >= AR_ZERO && c <= AR_ZERO + 9) return String(c - AR_ZERO);
    if (ch === "٫") return "."; // ٫
    if (ch === "٬") return ","; // ٬
    if (ch === "٪") return "%"; // ٪
    return ch;
  });
}

/** رقمٌ أو نصٌّ فيه أرقام ⟵ نصٌّ بأرقامٍ لاتينية (بديلُ `arDigits` القديم — الاسمُ لا يعِد بأرقامٍ هنديّة). */
/** **نصّان بمعنى واحد ولو اختلف شكلُ أرقامهما** (§4.hg) — لكلّ مقارنةٍ بين نصٍّ أرسلته الواجهةُ ونصٍّ مخزَّن: ردُّ الخادم يحوّل
 *  الأرقامَ الهنديّة إلى لاتينية فيعود النصُّ «مختلفاً» وما تغيّر فيه شيء. */
export const sameText = (a: string | null | undefined, b: string | null | undefined): boolean =>
  toEnglishDigits(a ?? "") === toEnglishDigits(b ?? "");

/**
 * **ما عاد كما قُرئ ولم يتغيّر إلّا شكلُ أرقامه يُسقَط من التعديل** (§4.hg) — فلا يُعاد كتابةُ «٤٥» المخزَّنة «45» صامتةً
 * ولا يخرج سطرُ تدقيقٍ بقديمٍ وجديدٍ متساويين معنىً. النصوصُ، والكائناتُ بنصّها المسلسَل (JSON)؛ يعدّل `patch` في مكانه ويُرجع ما أُسقط.
 */
export function dropDigitOnlyChanges(patch: Record<string, unknown>, stored: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of Object.keys(patch)) {
    const a = patch[k]; const b = stored[k];
    let same = false;
    if (typeof a === "string" && typeof b === "string") same = a !== b && toEnglishDigits(a) === toEnglishDigits(b);
    else if (a && b && typeof a === "object" && typeof b === "object" && !(b instanceof Date)) {
      const ja = JSON.stringify(a), jb = JSON.stringify(b);
      same = ja !== jb && toEnglishDigits(ja) === toEnglishDigits(jb);
    }
    if (same) { delete patch[k]; out.push(k); }
  }
  return out;
}

/** **قيمتان (JSON) بمعنى واحد ولو اختلف شكلُ أرقامهما** (§4.hg) — لكلّ مقارنةٍ بين قيمةٍ مركّبة أرسلتها الواجهةُ وقيمةٍ مخزَّنة
 *  (جوابُ المعاينة، وخطّةُ العلاج الطبيعي في الملفّ، والإصابات). `undefined` و`null` سواء. */
export const sameJsonMeaning = (a: unknown, b: unknown): boolean =>
  toEnglishDigits(JSON.stringify(a ?? null)) === toEnglishDigits(JSON.stringify(b ?? null));

export const digitText = (v: number | string): string => toEnglishDigits(String(v));

/** قراءةُ رقمٍ كتبه الموظّف بأيّ أرقام — `null` لما ليس رقماً. */
export function parseNumberInput(v: unknown): number | null {
  const t = toEnglishDigits(String(v ?? "")).replace(/,/g, "").trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const nf = new Map<string, Intl.NumberFormat>();
function numberFormat(opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(opts);
  let f = nf.get(key);
  if (!f) { f = new Intl.NumberFormat("en-US", opts); nf.set(key, f); }
  return f;
}

/** «12,500» — بفواصل الآلاف، وأرقامٍ لاتينية. */
export function formatNumber(n: number | string | null | undefined, opts: Intl.NumberFormatOptions = {}): string {
  const v = typeof n === "string" ? Number(toEnglishDigits(n)) : n;
  if (v === null || v === undefined || !Number.isFinite(v)) return "";
  return numberFormat({ maximumFractionDigits: 2, ...opts }).format(v);
}

/** «12,500 د.ع» — المبلغُ بالدينار، والعلامةُ اختيارية. */
export function formatMoney(n: number | string | null | undefined, suffix = " د.ع"): string {
  const s = formatNumber(n, { maximumFractionDigits: 0 });
  return s ? `${s}${suffix}` : "";
}

/** «12.5%» */
export function formatPercent(n: number | null | undefined, fractionDigits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  return `${numberFormat({ maximumFractionDigits: fractionDigits }).format(n)}%`;
}

function asDate(d: Date | string | number): Date { return d instanceof Date ? d : new Date(d); }

/** التاريخُ بالعربية وأرقامٍ لاتينية بتوقيت بغداد — «29 نوفمبر 2026» أو بما يُمرَّر من خيارات. */
export function formatDate(d: Date | string | number, opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" }): string {
  const x = asDate(d);
  if (Number.isNaN(x.getTime())) return "";
  return new Intl.DateTimeFormat(AR_LATN_LOCALE, { timeZone: BAGHDAD_TZ, ...opts }).format(x);
}
/** الوقتُ «3:05 م» بتوقيت بغداد. */
export function formatTime(d: Date | string | number, opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }): string {
  return formatDate(d, opts);
}
/** التاريخُ والوقت معاً. */
export function formatDateTime(d: Date | string | number, opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }): string {
  return formatDate(d, opts);
}
