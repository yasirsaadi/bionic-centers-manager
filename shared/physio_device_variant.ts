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

/** سطرٌ من أسطر البروتوكول كما تقرؤه الواجهة (`GET /api/physio/protocols/:id`). */
export interface ProtocolLineView { code: string; nameAr: string; variantKey?: string | null; variantAr?: string | null; centreUse?: string | null }

/**
 * **ما يُضاف إلى خطّةٍ سطراً سطراً** (محرّرُ خطّة Bionic AI): جهازٌ فُصل في البروتوكول يُعرض بكلّ استعمالٍ منه (يحمل `variantKey`) إلّا «لا يُستخدم»،
 * وما لم يُفصل سطرُه الوحيد؛ والمستبعَدُ **السطرُ** الذي في المسوّدة لا الجهازُ كلُّه — فيُضاف استعمالٌ ثانٍ للجهاز نفسِه.
 */
export function addableDeviceLines(branchDevices: readonly { code: string; nameAr: string }[], protocolLines: readonly ProtocolLineView[],
  draft: readonly { deviceCode: string; variantKey?: string | null }[]): { code: string; variantKey: string; nameAr: string; key: string }[] {
  const inDraft = new Set(draft.map(snapLineKey));
  return branchDevices.flatMap((d) => {
    const uses = protocolLines.filter((l) => l.code === d.code && variantOf(l.variantKey) !== NO_VARIANT);
    const lines = uses.length
      ? uses.filter((l) => l.centreUse !== "not_used").map((l) => ({ code: d.code, variantKey: variantOf(l.variantKey), nameAr: deviceLineName(d.nameAr, l.variantAr) }))
      : [{ code: d.code, variantKey: NO_VARIANT, nameAr: d.nameAr }];
    return lines.map((l) => ({ ...l, key: deviceLineKey(l.code, l.variantKey) })).filter((l) => !inDraft.has(l.key));
  });
}

/** **اسمُ سطر الخطّة**: من سطره في النسخة، وإلّا من البروتوكول بالاسم واستعماله، وإلّا اسمُ الجهاز — لا اسمُ أوّل سطرٍ بالرمز. */
export function planLineName(d: { deviceCode: string; variantKey?: string | null }, baseLines: readonly { deviceCode: string; variantKey?: string | null; nameAr: string }[],
  protocolLines: readonly ProtocolLineView[], plainName: string): string {
  const lk = snapLineKey(d);
  const inBase = baseLines.find((x) => snapLineKey(x) === lk);
  if (inBase) return inBase.nameAr;
  const pl = protocolLines.find((x) => deviceLineKey(x.code, x.variantKey) === lk);
  return pl ? deviceLineName(pl.nameAr || plainName, pl.variantAr) : plainName;
}

/** سطرٌ في قائمة «أضف جهازاً» بتنبيهه — لا شيءَ مخفيّ (§4.jm التكملة). */
export interface AddableDeviceOption { code: string; variantKey: string; nameAr: string; key: string; warnings: string[] }

/**
 * **كلُّ الأجهزة في قائمة «أضف جهازاً»** — طلبُ المالك ٢٠٢٦-١٢-١٠: «ضيف كلشي حتى اذا ممنوعات واحنا نقرر». لا يُخفى جهازٌ لأنّه ممنوعٌ لهذا المريض،
 * أو غيرُ معلَّمٍ متوفّراً في الفرع، أو «لا يُستخدم» في البروتوكول، أو ليس فيه — يُعرض بتنبيهٍ يقول ذلك، والقرارُ للمعتمِد.
 * والسطرُ الذي في المسوّدة وحده لا يُعاد.
 */
export function allAddableDeviceLines(devices: readonly { code: string; nameAr: string; available: boolean }[], protocolLines: readonly ProtocolLineView[],
  draft: readonly { deviceCode: string; variantKey?: string | null }[], opts: { library: boolean; forbidden: ReadonlyMap<string, string> }): AddableDeviceOption[] {
  const inDraft = new Set(draft.map(snapLineKey));
  return devices.flatMap((d) => {
    const uses = protocolLines.filter((l) => l.code === d.code && variantOf(l.variantKey) !== NO_VARIANT);
    const plain = protocolLines.find((l) => l.code === d.code && variantOf(l.variantKey) === NO_VARIANT) ?? null;
    const lines = uses.length
      ? uses.map((l) => ({ code: d.code, variantKey: variantOf(l.variantKey), nameAr: deviceLineName(d.nameAr, l.variantAr), notUsed: l.centreUse === "not_used", inProtocol: true }))
      : [{ code: d.code, variantKey: NO_VARIANT, nameAr: d.nameAr, notUsed: plain?.centreUse === "not_used", inProtocol: Boolean(plain) }];
    return lines.map((l) => {
      const warnings: string[] = [];
      const fb = opts.forbidden.get(d.code);
      if (fb) warnings.push(`ممنوع: ${fb}`);
      if (opts.library && !l.inProtocol) warnings.push("ليس في البروتوكول");
      if (l.notUsed) warnings.push("البروتوكول: لا يُستخدم");
      if (!d.available) warnings.push("غير معلَّم متوفّراً في الفرع");
      return { code: l.code, variantKey: l.variantKey, nameAr: l.nameAr, key: deviceLineKey(l.code, l.variantKey), warnings };
    }).filter((l) => !inDraft.has(l.key));
  });
}
