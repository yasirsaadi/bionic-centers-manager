// **مرفقاتُ المعاينة لـ Bionic AI** (طلبُ المالك ٢٠٢٦-١٢-٠٤ — §4.im): «إمكانيةُ رفع تقريرٍ طبّيّ أو صورة رنينٍ أو أشعّة للوكيل إن لزم الأمر
// ليدرسها مع التشخيص والحالات». وقرارُ المالك في الخصوصية: **تُرسَل كما هي بتنبيه** — الاسمُ الذي في الصورة يصل Bionic AI، والفاحصُ يُنبَّه قبل الرفع.
// هنا القواعدُ الصرفة للخادم والواجهة: الأنواعُ وحدودُ الحجم (حدودُ واجهة النموذج: ٥ ميغابايت للصورة، والطلبُ كلُّه ٣٢ ميغابايت بعد base64)،
// ومرجعُ المرفق الذي يدخل لقطةَ المسوّدة وبصمتَها.

export const ATTACHMENT_KINDS = [
  { code: "report", ar: "تقرير طبّي", en: "medical report" },
  { code: "mri", ar: "رنين مغناطيسي", en: "MRI" },
  { code: "xray", ar: "أشعّة", en: "X-ray" },
  { code: "ct", ar: "مفراس", en: "CT scan" },
  { code: "ultrasound", ar: "سونار", en: "ultrasound" },
  { code: "other", ar: "أخرى", en: "other medical document" },
] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]["code"];
export const isAttachmentKind = (v: unknown): v is AttachmentKind => ATTACHMENT_KINDS.some((k) => k.code === v);
export const attachmentKindAr = (k: unknown): string => ATTACHMENT_KINDS.find((x) => x.code === k)?.ar ?? "مرفق";
export const attachmentKindEn = (k: unknown): string => ATTACHMENT_KINDS.find((x) => x.code === k)?.en ?? "attachment";

export const ATTACHMENT_IMAGE_MIME = ["image/jpeg", "image/png", "image/webp"] as const;
export const ATTACHMENT_PDF_MIME = "application/pdf";
export const ATTACHMENT_MIME: readonly string[] = [...ATTACHMENT_IMAGE_MIME, ATTACHMENT_PDF_MIME];
/**
 * **ما يعرضه منتقي الملفّات** (طلبُ المالك ٢٠٢٦-١٢-١٢): كلُّ صورة — وصورةُ الآيفون HEIC صراحةً لأنّ بعض المتصفّحات لا تعدّها «image/*» — وPDF.
 * الخادمُ يحوّل ما ليس JPEG/PNG/WebP إلى JPEG قبل الحفظ (`server/physio_exam_attachments/normalize.ts`)، فـ`ATTACHMENT_MIME` يبقى ما يُحفَظ.
 */
export const ATTACHMENT_ACCEPT = "image/*,.heic,.heif,.avif,.tif,.tiff,.gif,.jpg,.jpeg,.png,.webp,application/pdf,.pdf";

/** حدودٌ تبقي الطلبَ تحت حدود واجهة النموذج وكلفتَه معقولة — فلا تفشل الوظيفةُ في منتصفها بعد أن صرفت. */
export const ATTACHMENT_LIMITS = {
  /** **حدُّ الرفع** قبل التحويل — صورةُ الكاميرا الحديثة (٤٨ ميغابكسل) تتجاوز حدَّ النموذج فيصغّرها الخادم (٢٠٢٦-١٢-١٢). */
  maxUploadBytes: 25 * 1024 * 1024,
  /** مرفقاتٌ لكلّ معاينة. */
  maxCount: 5,
  /** الصورةُ — حدُّ واجهة النموذج ٥ ميغابايت **بعد base64** (×٤/٣) ⟵ ٣٫٧٥ خاماً. */
  maxImageBytes: Math.floor((5 * 1024 * 1024 * 3) / 4),
  /** أطولُ ضلعٍ للصورة تقبله واجهةُ النموذج. */
  maxImageSide: 8000,
  /** ملفُّ PDF. */
  maxPdfBytes: 10 * 1024 * 1024,
  /** صفحاتُ ملفّ PDF الواحد — كلُّ صفحةٍ تُقرأ نصّاً وصورة. */
  maxPdfPages: 30,
  /** مجموعُ المرفقات — ×١٫٣٣ بعد base64 يبقى تحت ٣٢ ميغابايت مع المعاينة. */
  maxTotalBytes: 20 * 1024 * 1024,
} as const;

/** **مرجعُ المرفق** في لقطة المسوّدة والمعاينة — بلا اسم ملفٍّ (قد يحمل اسمَ المريض) وبلا بايتات. */
export interface AttachmentRef { documentId: number; kind: AttachmentKind; mime: string; sha256: string; pages: number | null; sizeBytes: number }

/** ما يدخل البصمة: النوعُ والبصمةُ مرتّبين — **ولا شيءَ حين لا مرفق** فتبقى بصماتُ المعاينات القديمة كما هي حرفاً. */
export function attachmentsFingerprintPart(list: readonly AttachmentRef[] | null | undefined): { kind: string; sha256: string }[] | undefined {
  if (!list || !list.length) return undefined;
  return list.map((a) => ({ kind: a.kind, sha256: a.sha256 })).sort((x, y) => (x.sha256 + x.kind).localeCompare(y.sha256 + y.kind));
}

/** نصُّ التنبيه قبل الرفع (قرارُ المالك). */
export const ATTACHMENT_PRIVACY_NOTE = "يُرسَل الملفُّ إلى Bionic AI كما هو، ومعه ما فيه من اسم المريض أو بياناته. إن لم ترد ذلك فقُصَّ الاسمَ من الصورة قبل رفعها.";

export type AttachmentRefusal = { ok: false; code: string; error: string };
/** فحصُ ملفٍّ جديد قبل حفظه — النوعُ والحجمُ والصفحاتُ والعددُ والمجموع. */
export function checkNewAttachment(f: { mime: string; sizeBytes: number; pages: number | null; width?: number | null; height?: number | null },
  existing: readonly { sizeBytes: number }[]): { ok: true } | AttachmentRefusal {
  if (!ATTACHMENT_MIME.includes(f.mime)) return { ok: false, code: "attachment_type", error: "نوعُ الملفّ غيرُ مقبول — صورةٌ (JPEG أو PNG أو HEIC أو WebP …) أو PDF" };
  if (existing.length >= ATTACHMENT_LIMITS.maxCount) return { ok: false, code: "attachment_count", error: `بلغت المرفقاتُ حدَّها (${ATTACHMENT_LIMITS.maxCount}) — احذف واحداً أوّلاً` };
  const isPdf = f.mime === ATTACHMENT_PDF_MIME;
  const max = isPdf ? ATTACHMENT_LIMITS.maxPdfBytes : ATTACHMENT_LIMITS.maxImageBytes;
  if (f.sizeBytes > max) return { ok: false, code: "attachment_size", error: `الملفُّ أكبرُ من ${(max / 1024 / 1024).toFixed(isPdf ? 0 : 2).replace(/\.?0+$/, "")} ميغابايت` };
  //  عددُ الصفحات المجهول (ملفٌّ تالفٌ أو مشفَّر) مرفوضٌ لا مقبول — كان يمرّ فيصل النموذجَ ملفٌّ بلا حدّ.
  if (isPdf && f.pages === null) return { ok: false, code: "attachment_unreadable", error: "تعذّرت قراءةُ ملفّ PDF — احفظه من جديد أو صوّر صفحاتِه" };
  if (!isPdf && f.width != null && f.height != null && Math.max(f.width, f.height) > ATTACHMENT_LIMITS.maxImageSide) {
    return { ok: false, code: "attachment_dimensions", error: `الصورةُ أكبرُ من ${ATTACHMENT_LIMITS.maxImageSide} بكسل في ضلعها الأطول — صغّرها أو قسّمها` };
  }
  if (isPdf && f.pages !== null && f.pages > ATTACHMENT_LIMITS.maxPdfPages) {
    return { ok: false, code: "attachment_pages", error: `ملفُّ PDF أطولُ من ${ATTACHMENT_LIMITS.maxPdfPages} صفحة — ارفع الصفحاتِ المهمّة وحدها` };
  }
  const total = existing.reduce((s, x) => s + x.sizeBytes, 0) + f.sizeBytes;
  if (total > ATTACHMENT_LIMITS.maxTotalBytes) return { ok: false, code: "attachment_total", error: `مجموعُ المرفقات أكبرُ من ${Math.round(ATTACHMENT_LIMITS.maxTotalBytes / 1024 / 1024)} ميغابايت` };
  return { ok: true };
}
