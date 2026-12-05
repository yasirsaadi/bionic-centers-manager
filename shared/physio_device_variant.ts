// **استعمالاتُ الجهاز الواحد** (ترحيل ٢٣٣ — §4.is، جوابُ سليم ٣ «أ»): سطرُ الجهاز في البروتوكول والخطّة والجلسة كان واحداً لكلّ جهاز،
// فاجتمعت فيه أوضاعٌ مختلفة («NMES للفخذ · TENS للألم») بإعداداتٍ مختلطة. صار للجهاز الواحد أكثرُ من سطر، لكلٍّ `variant_key` يميّزه
// ووصفٌ ظاهر (`variant_ar`/`variant_en`). والسطرُ القديم مفتاحُه `''` — فكلُّ ما قبل ٢٣٣ كما كان حرفاً بحرف.
//
// **المفتاحُ الواحد للسطر** `deviceLineKey(code, variant)`: كلُّ ما كان يطابق السطورَ أو يكشف تكرارَها برمز الجهاز (أو رقمه) وحده
// يطابقها به — فاستعمالان للجهاز نفسِه لا يندمجان ولا يُعدّ الثاني «مكرّراً». أمّا ما يخصّ الجهازَ نفسَه (المنعُ بالمعاينة، ويومُ
// الموجات، والحرارةُ يومَها، والتوفّرُ في الفرع) فيبقى بالرمز: منعُ الجهاز يمنع استعمالاتِه كلَّها.

/** المفتاحُ الفارغ: السطرُ الوحيد للجهاز (كلُّ ما قبل ترحيل ٢٣٣). */
export const NO_VARIANT = "";

/** يقبل `null`/`undefined` للسطور القديمة والمُدخلات التي لا تعرف الاستعمالات. */
export function variantOf(v: string | null | undefined): string {
  return typeof v === "string" ? v.trim() : NO_VARIANT;
}

/** مفتاحُ السطر: الرمزُ (أو الرقم) وحده للسطر الوحيد، و`code#variant` للاستعمال — فالقديمُ لا يتغيّر مفتاحُه. */
export function deviceLineKey(code: string | number, variant?: string | null): string {
  const v = variantOf(variant);
  return v ? `${code}#${v}` : String(code);
}

/** شكلُ المفتاح المقبول: أحرفٌ لاتينية صغيرة وأرقامٌ وشَرطة، حتى ٦٠ — يُكتب في قيدٍ فريد ويُرسَل إلى النموذج. */
export const VARIANT_KEY_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
export function variantKeyError(v: string): string | null {
  if (v === NO_VARIANT) return null;
  return VARIANT_KEY_RE.test(v) ? null : "مفتاحُ الاستعمال: أحرفٌ لاتينية صغيرة وأرقامٌ وشَرطة";
}

/** اسمُ الجهاز مع استعماله للعرض: «التحفيز الكهربائي — للقدم المتدلّية (FES)». */
export function deviceLineName(name: string, variantLabel?: string | null): string {
  const l = (variantLabel ?? "").trim();
  //  مرّةً واحدة: اسمٌ يحمل استعمالَه (لقطاتُ Bionic AI) لا يُكرَّر فيه.
  return l && !name.endsWith(`— ${l}`) ? `${name} — ${l}` : name;
}

/** مفتاحُ سطرٍ يحمل رمزَه (`deviceCode`) — لقطاتُ خطط Bionic AI وبوّاباتُها وجدولُها. */
export const snapLineKey = (d: { deviceCode: string; variantKey?: string | null }): string => deviceLineKey(d.deviceCode, d.variantKey);
