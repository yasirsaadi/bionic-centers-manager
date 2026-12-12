// **صورُ الآيفون وكلُّ صيغةٍ معروفة لـ Bionic AI** (طلبُ المالك ٢٠٢٦-١٢-١٢) — `normalizeAttachmentUpload`:
//   أ. HEIC حقيقيّ ⟵ JPEG يقبله الفحصُ ويُحفظ (والعيّنةُ من مستودع libheif: `fuzzing/data/corpus/colors-no-alpha.heic`، ٦٤×٦٤).
//   ب. ما كان مقبولاً يبقى بايتاً ببايت (PDF، وJPEG/PNG/WebP تحت الحدّين).
//   ج. GIF وTIFF وAVIF ⟵ JPEG؛ والصورةُ الكبيرة (بايتاتٍ أو أبعاداً) تُصغَّر إلى ٢٥٧٦ وتمرّ الفحص.
//   د. التالفُ يُعاد كما هو فيردّه الفحصُ برسالته القديمة؛ والاتّجاهُ من EXIF.
import sharp from "sharp";
import { ATTACHMENT_LIMITS, checkNewAttachment } from "@shared/physio_exam_attachments";
import { CONVERTED_MAX_SIDE, isHeif, jpgName, normalizeAttachmentUpload } from "./physio_exam_attachments/normalize";
import { sniffAttachment } from "./physio_exam_attachments/sniff";

let failed = 0;
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${label}${ok ? "" : ` — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
};
const accepted = (buf: Buffer) => {
  const s = sniffAttachment(buf);
  if (!s) return "unsniffable";
  const c = checkNewAttachment({ mime: s.mime, sizeBytes: buf.length, pages: null, width: s.width, height: s.height }, []);
  return c.ok ? s.mime : c.code;
};

const HEIC = Buffer.from("AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljAAABLm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAADnBpdG0AAAAAAAEAAAAiaWxvYwAAAABEQAABAAEAAAAAAU4AAQAAAAAAAAClAAAAI2lpbmYAAAAAAAEAAAAVaW5mZQIAAAAAAQAAaHZjMQAAAACuaXBycAAAAJFpcGNvAAAAdWh2Y0MBA3AAAAAAAAAAAAAe8AD8/fj4AAAPAyAAAQAYQAEMAf//A3AAAAMAkAAAAwAAAwAeugJAIQABAChCAQEDcAAAAwCQAAADAAADAB6gIIEFlupJKa5sCAAAAwAIAAADAAhAIgABAAdEAcFysCJAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAVaXBtYQAAAAAAAAABAAECgQIAAACtbWRhdAAAAKEmAa8TgIGSEXXAGM2sfMMD8HKXsBNBYjkEW6//QKl1HfLCc/SN/bWOG2ARaa8rk4JsxRuKJFz/vIlnrSBv0Pk7pYMv503LniUfVt0RGOMyTBZVcbnDhlXs0nsTVObq7679Fh7MfXPARYndCrwpKWSNTQcCjNVYWPVOenDxU81lLBnE070xnN107IoLiTNywdiNWzedf/q6zzV3iwZflrO94A==", "base64");

(async () => {
  //  أ
  same("أ.١ العيّنةُ HEIC والفحصُ القديم يردّها", [isHeif(HEIC), accepted(HEIC)], [true, "unsniffable"]);
  const h = await normalizeAttachmentUpload(HEIC);
  const hs = sniffAttachment(h.buffer);
  same("أ.٢ تُحوَّل JPEG بأبعادها ويقبلها الفحص", [h.converted, h.from, hs?.mime, hs?.width, hs?.height, accepted(h.buffer)], [true, "image/heic", "image/jpeg", 64, 64, "image/jpeg"]);
  same("أ.٣ الاسمُ يتبع النوع", [jpgName("IMG_1234.HEIC"), jpgName("scan"), jpgName("")], ["IMG_1234.jpg", "scan.jpg", ""]);

  //  ب
  const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#123456" } }).png().toBuffer();
  const jpg = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#654321" } }).jpeg().toBuffer();
  const webp = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#aa0000" } }).webp().toBuffer();
  const pdf = Buffer.from("%PDF-1.4\n%%EOF\n", "latin1");
  for (const [name, b] of [["PNG", png], ["JPEG", jpg], ["WebP", webp], ["PDF", pdf]] as const) {
    const r = await normalizeAttachmentUpload(b);
    same(`ب. ${name} يبقى كما هو`, [r.converted, r.buffer.equals(b)], [false, true]);
  }

  //  ج
  const gif = await sharp({ create: { width: 120, height: 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).gif().toBuffer();
  const tif = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#00ff00" } }).tiff().toBuffer();
  const avif = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#0000ff" } }).avif().toBuffer();
  for (const [name, b, from] of [["GIF", gif, "image/gif"], ["TIFF", tif, "image/tiff"], ["AVIF", avif, "image/heif"]] as const) {
    const r = await normalizeAttachmentUpload(b);
    same(`ج.١ ${name} ⟵ JPEG مقبول`, [accepted(b) === "image/jpeg", r.converted, r.from, accepted(r.buffer)], [false, true, from, "image/jpeg"]);
  }
  const wide = await sharp({ create: { width: 9000, height: 1000, channels: 3, background: "#808080" } }).png().toBuffer();
  const rw = await normalizeAttachmentUpload(wide);
  const sw = sniffAttachment(rw.buffer);
  same("ج.٢ أعرضُ من الحدّ ⟵ يُصغَّر ويُقبل", [accepted(wide), rw.converted, sw?.width, accepted(rw.buffer)], ["attachment_dimensions", true, CONVERTED_MAX_SIDE, "image/jpeg"]);
  const noisy = await sharp(Buffer.from(Array.from({ length: 2400 * 2000 * 3 }, () => Math.floor(Math.random() * 256))), { raw: { width: 2400, height: 2000, channels: 3 } }).png().toBuffer();
  const rn = await normalizeAttachmentUpload(noisy);
  same("ج.٣ أثقلُ من الحدّ ⟵ يُقبل بعد التحويل", [noisy.length > ATTACHMENT_LIMITS.maxImageBytes, accepted(noisy), rn.converted, accepted(rn.buffer)], [true, "attachment_size", true, "image/jpeg"]);

  //  د
  const junk = Buffer.from("not an image at all", "latin1");
  const rj = await normalizeAttachmentUpload(junk);
  same("د.١ التالفُ يُعاد كما هو", [rj.converted, rj.buffer.equals(junk), accepted(rj.buffer)], [false, true, "unsniffable"]);
  const rotated = await sharp({ create: { width: 400, height: 100, channels: 3, background: "#ffffff" } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const big = Buffer.concat([rotated]); // صغيرةٌ فتبقى كما هي — والتدويرُ يجري حين تُحوَّل:
  const rr = await normalizeAttachmentUpload(await sharp(big).withMetadata({ orientation: 6 }).tiff().toBuffer());
  const sr = sniffAttachment(rr.buffer);
  same("د.٢ اتّجاهُ الكاميرا يُطبَّق عند التحويل", [sr?.width, sr?.height], [100, 400]);

  console.log(failed ? `\n✗ ${failed} failed` : "\n✓ all passed");
  process.exit(failed ? 1 : 0);
})();
