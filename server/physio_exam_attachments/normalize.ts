// **صورُ الآيفون وكلُّ صيغةٍ معروفة لـ Bionic AI** (طلبُ المالك ٢٠٢٦-١٢-١٢: «خلِّ المساعد الذكي يقبل صور الآيفون HEIC وباقي الأنواع المعروفة»).
// واجهةُ النموذج لا تقرأ إلّا JPEG وPNG وWebP وGIF، وحدُّها ٥ ميغابايت للصورة — وصورةُ الآيفون HEIC، وصورتُه JPEG بالكاميرا الحديثة قد تتجاوز الحدّ.
// فالخادمُ يحوّل قبل الحفظ: HEIC/HEIF ⟵ `heic-decode` (libheif بلا مكتبةٍ في النظام — صورُ `sharp` الجاهزة تقرأ AVIF وحده لا HEVC)،
// وغيرُها (AVIF · GIF · TIFF · صورةٌ كبيرة) ⟵ `sharp`، ثمّ JPEG بأطول ضلعٍ ٢٥٧٦ بعد تدوير الصورة باتّجاه الكاميرا.
// **وما كان مقبولاً قبل اليوم يُحفظ كما هو بايتاً ببايت** (PDF، وJPEG/PNG/WebP تحت الحدّين) — فلا تتغيّر بصمةُ مرفقٍ ولا جودةُ تقريرٍ مصوَّر.
import { ATTACHMENT_LIMITS } from "@shared/physio_exam_attachments";
import { sniffAttachment } from "./sniff";

/** أطولُ ضلعٍ للصورة المحوَّلة — ما يقرؤه النموذج بدقّته الكاملة؛ والأكبرُ يُصغَّر عنده على أيّ حال. */
export const CONVERTED_MAX_SIDE = 2576;
const JPEG_QUALITY = 85;

/** علاماتُ HEIF في صندوق `ftyp` (البايتات ٨–١٢) — كما في `heic-decode` و`file-type`. */
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);
export function isHeif(buf: Buffer): boolean {
  if (buf.length < 12 || buf.subarray(4, 8).toString("latin1") !== "ftyp") return false;
  const major = buf.subarray(8, 12).toString("latin1").replace(/\0/g, " ").trim();
  if (major === "avif" || major === "avis") return false; // AVIF يقرؤه `sharp` مباشرةً.
  return HEIF_BRANDS.has(major);
}

export type NormalizedUpload = { buffer: Buffer; converted: boolean; from: string | null; pages?: number };

/** أطولُ ضلعٍ لصفحة TIFF داخل ملفّ PDF — أصغرُ من الصورة المفردة كي تبقى ثلاثون صفحةً تحت حدّ الـ PDF. */
export const TIFF_PAGE_MAX_SIDE = 2000;

async function toJpeg(input: Buffer, raw?: { width: number; height: number }): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const img = raw ? sharp(input, { raw: { width: raw.width, height: raw.height, channels: 4 } }) : sharp(input, { animated: false, limitInputPixels: 268_402_689 });
  return img
    .rotate() // اتّجاهُ الكاميرا (EXIF) قبل التصغير — وإلّا وصلت الأشعّةُ مقلوبة.
    .resize({ width: CONVERTED_MAX_SIDE, height: CONVERTED_MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }) // الشفّافُ أبيض لا أسود.
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer();
}

/**
 * **يُحضِّر الملفَّ قبل فحصه وحفظه**. يعيد الأصلَ كما هو حين يُقبل كما هو، أو JPEG محوَّلاً، أو الأصلَ حين يتعذّر التحويل
 * (فيردّه `sniffAttachment` و`checkNewAttachment` برسالتهما كما كانا — لا رسالةَ جديدة لملفٍّ تالف).
 */
export async function normalizeAttachmentUpload(buf: Buffer): Promise<NormalizedUpload> {
  const sniff = sniffAttachment(buf);
  if (sniff?.mime === "application/pdf") return { buffer: buf, converted: false, from: null };
  if (sniff) {
    const side = Math.max(sniff.width ?? 0, sniff.height ?? 0);
    if (buf.length <= ATTACHMENT_LIMITS.maxImageBytes && side <= ATTACHMENT_LIMITS.maxImageSide) return { buffer: buf, converted: false, from: null };
  }
  try {
    if (isHeif(buf)) {
      const { default: decode } = await import("heic-decode");
      const { width, height, data } = await decode({ buffer: buf });
      const out = await toJpeg(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { width, height });
      return { buffer: out, converted: true, from: "image/heic" };
    }
    const { default: sharp } = await import("sharp");
    const meta = await sharp(buf, { animated: false }).metadata();
    if (!meta.format || meta.format === "pdf" || meta.format === "svg") return { buffer: buf, converted: false, from: null };
    // ٢٠٢٦-١٢-١٧ (مراجعةُ Codex على #939): تقريرٌ ممسوح TIFF بعدّة صفحات كان يصير JPEG بصفحته الأولى وحدها بصمت —
    // فالصفحاتُ كلُّها تُحفظ ملفَّ PDF واحداً بترتيبها، ويفحصه `sniffAttachment` بحدود الـ PDF كأيّ تقرير.
    if (meta.format === "tiff" && (meta.pages ?? 1) > 1) {
      return { buffer: await tiffPagesToPdf(buf, meta.pages!), converted: true, from: "image/tiff", pages: meta.pages };
    }
    return { buffer: await toJpeg(buf), converted: true, from: `image/${meta.format}` };
  } catch (e) {
    console.warn("[attachments] image conversion failed:", (e as Error)?.message ?? e);
    return { buffer: buf, converted: false, from: null };
  }
}

async function tiffPagesToPdf(buf: Buffer, pages: number): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  // صفحةٌ زائدة عن الحدّ تُحفظ ليردّها الفحصُ برسالته «أكثرُ من … صفحة» — لا قصَّ صامتاً.
  const n = Math.min(pages, ATTACHMENT_LIMITS.maxPdfPages + 1);
  for (let i = 0; i < n; i++) {
    const { data, info } = await sharp(buf, { page: i, limitInputPixels: 268_402_689 })
      .rotate()
      .resize({ width: TIFF_PAGE_MAX_SIDE, height: TIFF_PAGE_MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    const img = await doc.embedJpg(data);
    const page = doc.addPage([info.width, info.height]);
    page.drawImage(img, { x: 0, y: 0, width: info.width, height: info.height });
  }
  return Buffer.from(await doc.save());
}

/** اسمُ الملفّ بعد التحويل بنوعه الحقيقيّ — JPEG أو PDF (TIFF بعدّة صفحات). */
export function convertedName(name: string | null | undefined, buffer: Buffer): string {
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return jpgName(name);
  const n = String(name ?? "").trim();
  if (!n) return "";
  return /\.[A-Za-z0-9]{2,5}$/.test(n) ? n.replace(/\.[A-Za-z0-9]{2,5}$/, ".pdf") : `${n}.pdf`;
}

/** اسمُ الملفّ بعد التحويل — «IMG_1234.HEIC» ⟵ «IMG_1234.jpg» فيُفتح من ملفّ المريض بنوعه الحقيقيّ. */
export function jpgName(name: string | null | undefined): string {
  const n = String(name ?? "").trim();
  if (!n) return "";
  return /\.[A-Za-z0-9]{2,5}$/.test(n) ? n.replace(/\.[A-Za-z0-9]{2,5}$/, ".jpg") : `${n}.jpg`;
}
