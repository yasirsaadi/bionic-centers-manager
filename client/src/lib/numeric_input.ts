import { toEnglishDigits } from "@shared/digits";
// تنظيفُ خانة الأرقام — الأرقامُ العربية والفارسية تصير لاتينية، ويُنزع ما ليس رقماً أو فاصلةً عشرية.
// **والسالبُ بإذنٍ صريح وحده** (`allowNegative`): مقاييسُ العلاج الطبيعي التي يكون التقفّعُ فيها سالباً (§4.cp) — وخاناتُ المال تبقى كما كانت.

/**
 * الأرقامُ العربية الهندية (٠-٩) والفارسية (۰-۹) ⟵ ٠-٩ اللاتينية، **والفاصلةُ العشرية العربية «٫» ⟵ «.»** — كانت تُنزع فيصير «١٢٫٥» ١٢٥.
 * وفاصلُ الآلاف العربيّ «٬» يُنزع مع غيره.
 */
export function toAsciiDigits(value: string): string {
  //  المصدرُ الواحد (`shared/digits.ts`)؛ وفاصلُ الآلاف «٬» يصير «,» ثمّ يُنزع مع غيره في `sanitizeNumericInput`.
  return toEnglishDigits(value);
}

/** ما يصل خانةَ الأرقام ⟵ نصٌّ رقميّ نظيف. والإشارةُ السالبة تبقى أوّلَ الخانة وحدها إن أُذن بها. */
export function sanitizeNumericInput(raw: string, allowNegative = false): string {
  const ascii = toAsciiDigits(raw).replace(/[−–]/g, "-");
  if (!allowNegative) return ascii.replace(/[^\d.]/g, "");
  const negative = ascii.trimStart().startsWith("-");
  return (negative ? "-" : "") + ascii.replace(/[^\d.]/g, "");
}

/** خانةُ أرقامٍ بلا `type="number"` (الهاتفُ والمبلغُ بلوحة الأرقام — §4.hg): فاصلُ الآلاف العربيّ «٬» يُنزع لا يصير «,»
 *  (فـ`Number("1,500")` لا يكون NaN)، والأرقامُ والفاصلةُ العشرية لاتينية، وما سواها كما كُتب («+» الهاتف باقية). */
export function isDigitInput(el: { type?: string; inputMode?: string; getAttribute?: (n: string) => string | null }): boolean {
  const mode = el.inputMode || el.getAttribute?.("inputmode") || "";
  return el.type === "tel" || mode === "numeric" || mode === "decimal" || mode === "tel";
}
export function digitFieldValue(raw: string): string {
  return toEnglishDigits(raw.replace(/٬/g, ""));
}
/** موضعُ المؤشّر بعد التحويل — بطول ما قبله بعد التحويل نفسِه، فلا يقفز إلى آخر الخانة. */
export function caretAfterConversion(raw: string, pos: number | null, convert: (s: string) => string): number | null {
  return pos === null ? null : convert(raw.slice(0, pos)).length;
}

/** **الأرقامُ وحدها** (٠-٩ و۰-۹ ⟵ 0-9) — ما كان يفعله المستمعُ العامّ قبل §4.hg في كلّ خانة: «٪» و«٫» و«٬» في نصٍّ حرٍّ أو كلمةِ مرورٍ تبقى كما كُتبت
 *  (كلمةُ مرورٍ فيها «٪» حُفظت بها، فلو صارت «%» لما دخل صاحبُها). */
export function digitsOnlyToEnglish(raw: string): string {
  return raw.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (ch) => toEnglishDigits(ch));
}
type InputLike = { type?: string; inputMode?: string; autocomplete?: string; getAttribute?: (n: string) => string | null };
/** خانةُ كلمة مرور — `type="password"`، أو `autocomplete` فيه password، أو مؤشَّرةٌ `data-password-field` (خانةٌ يُظهرها زرُّ «إظهار» فتصير `text`). */
export function isPasswordInput(el: InputLike): boolean {
  const ac = el.autocomplete || el.getAttribute?.("autocomplete") || "";
  return el.type === "password" || /password/i.test(ac) || el.getAttribute?.("data-password-field") != null;
}
/** **محوِّلُ المستمع العامّ لكلّ خانة** (`client/src/main.tsx`): خانةُ الأرقام (الهاتفُ والمبلغ — `isDigitInput`) كاملاً بفواصلها (`digitFieldValue`)،
 *  وكلُّ ما سواها — النصُّ الحرّ وكلمةُ المرور ولو أظهرها زرُّها أو كانت لوحتُها أرقاماً — **الأرقامُ وحدها** كما كان (`digitsOnlyToEnglish`). */
export function inputDigitConverter(el: InputLike): (raw: string) => string {
  if (isPasswordInput(el)) return digitsOnlyToEnglish;
  return isDigitInput(el) ? digitFieldValue : digitsOnlyToEnglish;
}
