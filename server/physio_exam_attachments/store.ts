// **مرفقاتُ المعاينة لـ Bionic AI** (ترحيل ٢٣١، §4.im) — الحفظُ والقراءةُ والربطُ بالتوقيع، وكتلُ المحتوى التي يقرؤها النموذج.
//  - الملفُّ مستندُ مريضٍ عاديّ (`documents` + `document_files`) فيظهر في مستنداته ويُقرأ بنقطته القائمة؛ وهنا ربطُه بالمسوّدة (`draft_id`) ثمّ بالمعاينة (`exam_id`).
//  - **المرجعُ في لقطة المسوّدة وبصمتِها** (`AttachmentRef` — رقمُ المستند ونوعُه وبصمتُه): إضافةُ مرفقٍ أو حذفُه يغيّر المحتوى فتُرى الوظيفةُ «على النسخة السابقة».
//  - الحذفُ من المعاينة لا يمحو المستند من ملفّ المريض (`removed_at` وحده).
import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import type Anthropic from "@anthropic-ai/sdk";
import { ATTACHMENT_PDF_MIME, attachmentKindAr, attachmentKindEn, isAttachmentKind, type AttachmentKind, type AttachmentRef } from "@shared/physio_exam_attachments";
import { fileUrlOf } from "../documents/files";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];

/** **عددُ صفحات ملفّ PDF بقارئٍ حقيقيّ** (`pdf-lib`) — الصفحاتُ في كتلٍ مضغوطة (PDF ١٫٥ فما بعد) لا يراها البحثُ في البايتات. والتالفُ `null`. */
export async function countPdfPages(buf: Buffer): Promise<number | null> {
  if (!buf.subarray(0, 5).toString("latin1").startsWith("%PDF")) return null;
  try {
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
    const n = doc.getPageCount();
    return n > 0 ? n : null;
  } catch { return null; }
}

/**
 * **نوعُ الملفّ من بايتاته** لا ممّا قاله المتصفّح (امتدادٌ خاطئ يُفشل كلَّ وظيفةٍ على المعاينة)، وأبعادُ الصورة (PNG · JPEG · WebP) — `null` لغير المقبول.
 */
export function sniffAttachment(buf: Buffer): { mime: string; width: number | null; height: number | null } | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", width: null, height: null };
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) {
    return { mime: "image/png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    //  أوّلُ مقطع SOF (C0–CF عدا C4 وC8 وCC) يحمل الطول والعرض.
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { mime: "image/jpeg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return { mime: "image/jpeg", width: null, height: null };
  }
  if (buf.length >= 30 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
    const kind = buf.subarray(12, 16).toString("latin1");
    if (kind === "VP8X") return { mime: "image/webp", width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === "VP8L") { const b = buf.readUInt32LE(21); return { mime: "image/webp", width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
    if (kind === "VP8 ") return { mime: "image/webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    return { mime: "image/webp", width: null, height: null };
  }
  return null;
}

export const sha256Of = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

export interface AttachmentRow extends AttachmentRef { id: number; createdAt: string; addedByName: string | null; fileUrl: string }

function refOf(r: Record<string, any>): AttachmentRow {
  return {
    id: Number(r.id), documentId: Number(r.document_id), kind: (isAttachmentKind(r.kind) ? r.kind : "other") as AttachmentKind, mime: String(r.mime_type),
    sha256: String(r.sha256), pages: r.pages == null ? null : Number(r.pages), sizeBytes: Number(r.size_bytes),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : "", addedByName: r.added_by_name ?? null, fileUrl: fileUrlOf(Number(r.document_id)),
  };
}
/** المرجعُ وحده — ما يدخل اللقطةَ والبصمة. */
export const bareRef = (a: AttachmentRef): AttachmentRef => ({ documentId: a.documentId, kind: a.kind, mime: a.mime, sha256: a.sha256, pages: a.pages, sizeBytes: a.sizeBytes });

/** مرفقاتُ المسوّدة القائمة (بترتيب إضافتها). */
export async function draftAttachments(ex: any, draftId: number): Promise<AttachmentRow[]> {
  return rows(await ex.execute(sql`SELECT * FROM physio_exam_attachments WHERE draft_id = ${draftId} AND removed_at IS NULL ORDER BY id`)).map(refOf);
}
/** مرفقاتُ المعاينة الموقّعة القائمة — **المعتمَدُ وحده** (ترحيل ٢٣٢): ما أضافه الأخصائيُّ بعد التوقيع لا يدخل البصمةَ ولا يقرؤه Bionic AI قبل اعتماده. */
export async function examAttachments(ex: any, examId: number): Promise<AttachmentRow[]> {
  return rows(await ex.execute(sql`SELECT * FROM physio_exam_attachments WHERE exam_id = ${examId} AND removed_at IS NULL AND status = 'approved' ORDER BY id`)).map(refOf);
}

/** إضافةُ مرفقٍ إلى المسوّدة — المستندُ ومحتواه والربطُ في معاملة المسوّدة نفسِها (المستدعي يقفلها ويفحص ما يجوز). */
export async function insertDraftAttachmentTx(tx: any, p: {
  patientId: number; draftId: number | null; kind: AttachmentKind; mime: string; content: Buffer; pages: number | null; fileName: string;
  actor: { userId: number | null; name: string | null };
}): Promise<AttachmentRow> {
  const doc = rows(await tx.execute(sql`INSERT INTO documents (patient_id, document_type, file_name, file_url)
      VALUES (${p.patientId}, ${`${attachmentKindAr(p.kind)} — لـ Bionic AI`}, ${p.fileName.slice(0, 200) || "مرفق"}, '') RETURNING id`))[0];
  const docId = Number(doc.id);
  await tx.execute(sql`INSERT INTO document_files (document_id, content, mime_type, size_bytes) VALUES (${docId}, ${p.content}, ${p.mime}, ${p.content.length})`);
  await tx.execute(sql`UPDATE documents SET file_url = ${fileUrlOf(docId)} WHERE id = ${docId}`);
  const r = rows(await tx.execute(sql`INSERT INTO physio_exam_attachments (patient_id, document_id, draft_id, kind, mime_type, size_bytes, pages, sha256, added_by, added_by_name)
      VALUES (${p.patientId}, ${docId}, ${p.draftId}, ${p.kind}, ${p.mime}, ${p.content.length}, ${p.pages}, ${sha256Of(p.content)}, ${p.actor.userId}, ${p.actor.name})
      RETURNING *`))[0];
  return refOf(r);
}

/** إزالتُه من المسوّدة — المستندُ يبقى في ملفّ المريض. */
export async function removeDraftAttachmentTx(tx: any, p: { draftId: number; attachmentId: number; actorId: number | null }): Promise<boolean> {
  const r = rows(await tx.execute(sql`UPDATE physio_exam_attachments SET removed_at = now(), removed_by = ${p.actorId}
      WHERE id = ${p.attachmentId} AND draft_id = ${p.draftId} AND removed_at IS NULL RETURNING id`));
  return r.length > 0;
}

/** **التوقيع**: مرفقاتُ المسوّدة القائمة تصير مرفقاتِ المعاينة — في معاملته، قبل أن تُقارَن بصمتُها بلقطة الوظيفة. */
export async function relinkDraftAttachmentsTx(tx: any, draftId: number, examId: number): Promise<number> {
  const r = rows(await tx.execute(sql`UPDATE physio_exam_attachments SET exam_id = ${examId} WHERE draft_id = ${draftId} AND removed_at IS NULL RETURNING id`));
  return r.length;
}

/**
 * **كتلُ المحتوى لـ Bionic AI** — لكلّ مرجعٍ في اللقطة: سطرُ نصٍّ عامّ («المرفق ١ — رنين مغناطيسي») ثمّ الصورةُ أو ملفُّ PDF بايتاتٍ.
 * **بلا اسم الملفّ** (قد يحمل اسمَ المريض، والعنوانُ نصٌّ يقرؤه حارسُ الخصوصية)، ومن مستندات المريض نفسِه وحده. ومرجعٌ لم يعد محتواه موجوداً يُقال ولا يُخترع.
 */
export async function attachmentBlocks(ex: any, patientId: number, refs: readonly AttachmentRef[] | null | undefined): Promise<Anthropic.ContentBlockParam[]> {
  if (!refs || !refs.length) return [];
  const ids = refs.map((r) => r.documentId).filter((n) => Number.isInteger(n));
  const files = new Map<number, { content: Buffer; mime: string }>();
  if (ids.length) {
    const rs = rows(await ex.execute(sql`SELECT f.document_id, f.content, f.mime_type FROM document_files f JOIN documents d ON d.id = f.document_id
        WHERE f.document_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) AND d.patient_id = ${patientId}`));
    for (const r of rs) files.set(Number(r.document_id), { content: Buffer.isBuffer(r.content) ? r.content : Buffer.from(r.content), mime: String(r.mime_type) });
  }
  const out: Anthropic.ContentBlockParam[] = [];
  refs.forEach((ref, i) => {
    const n = i + 1;
    const f = files.get(ref.documentId);
    const label = `ATTACHMENT ${n} — ${attachmentKindEn(ref.kind)}${ref.mime === ATTACHMENT_PDF_MIME ? ` (PDF${ref.pages ? `, ${ref.pages} pages` : ""})` : " (image)"}`;
    if (!f || sha256Of(f.content) !== ref.sha256) { out.push({ type: "text", text: `${label}: the file is no longer available — do not assume its content.` }); return; }
    out.push({ type: "text", text: `${label}:` });
    if (ref.mime === ATTACHMENT_PDF_MIME) {
      out.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: f.content.toString("base64") }, title: `Attachment ${n}` });
    } else {
      out.push({ type: "image", source: { type: "base64", media_type: ref.mime as "image/jpeg" | "image/png" | "image/webp", data: f.content.toString("base64") } });
    }
  });
  return out;
}
