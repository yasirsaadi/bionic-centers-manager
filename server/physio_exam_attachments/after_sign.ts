// **مرفقٌ بعد توقيع المعاينة** (طلبُ المالك ٢٠٢٦-١٢-٠٤، ترحيل ٢٣٢ — §4.im التكملة): «اجعل ممكناً إضافةَ مرفقٍ بعد التوقيع من قبل المختصّ أو سليم
// أو أنا، بشرط إن أضافه المختصّ نعتمده أنا أو سليم».
//  - **مَن يضيف**: كاتبُ خطط العلاج الطبيعي (`canWritePatientPlans` — المسؤولُ والمشرفُ العام والأخصائيّ) في فرعٍ يصل ملفَّ المريض.
//  - **المعتمِدُ يضيفه معتمَداً**، **والأخصائيُّ يضيفه منتظراً** — لا يصل Bionic AI قبل أن يعتمده المسؤولُ أو المشرفُ العام (`canApproveProtocols`).
//  - **المعتمَدُ جزءٌ من المعاينة**: يدخل بصمتَها (`examAttachments` تقرأ المعتمَد وحده)، فما بُني عليها ولم يُعتمد بعد «يقدُم» كتنقيح المعاينة
//    (`onExamRevised`)، والخطّةُ المعتمَدة لا تُمسّ — يأخذ المرفقَ «أعِده إلى Bionic AI» أو تعديلُها القادم.
//  - الملفُّ مستندُ مريضٍ عاديّ؛ والرفضُ والإزالةُ لا يمحوانه من المستندات (`removed_at`).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { isExamCancelled } from "../medical/active_exam";
import { lockPatientAgent } from "../physio_agent/store";
import { attachmentKindAr, checkNewAttachment, isAttachmentKind } from "@shared/physio_exam_attachments";
import { countPdfPages, insertDraftAttachmentTx, sniffAttachment, type AttachmentRow } from "./store";
import { convertedName, normalizeAttachmentUpload } from "./normalize";
import { fileUrlOf } from "../documents/files";

export class AttachmentError extends Error {
  constructor(public status: number, message: string, public code: string) { super(message); }
}

export interface AttachActor { userId: number | null; name: string | null; isApprover: boolean; ip: string | null; userAgent: string | null }

export type AttachmentStatus = "pending" | "approved" | "rejected";
export interface ExamAttachmentView extends Omit<AttachmentRow, "sha256"> {
  examId: number | null; patientId: number; status: AttachmentStatus; afterSign: boolean; addedById: number | null;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; removedAt: string | null;
}

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
const iso = (v: unknown): string | null => (v ? new Date(v as any).toISOString() : null);
const NOTE_MAX = 1000;
export const cleanNote = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, NOTE_MAX) : "");

function viewOf(r: Record<string, any>): ExamAttachmentView {
  return {
    id: Number(r.id), documentId: Number(r.document_id), kind: r.kind, mime: String(r.mime_type), pages: r.pages == null ? null : Number(r.pages),
    sizeBytes: Number(r.size_bytes), createdAt: iso(r.created_at) ?? "", addedByName: r.added_by_name ?? null, fileUrl: fileUrlOf(Number(r.document_id)),
    examId: r.exam_id == null ? null : Number(r.exam_id), patientId: Number(r.patient_id), status: r.status as AttachmentStatus, afterSign: r.after_sign === true,
    addedById: r.added_by == null ? null : Number(r.added_by), decidedByName: r.decided_by_name ?? null, decidedAt: iso(r.decided_at),
    decisionNote: r.decision_note ?? null, removedAt: iso(r.removed_at),
  };
}

export interface SignedExam { id: number; patientId: number; branchId: number | null; caseType: string; patientBranchId: number | null; patientDeleted: boolean }
export async function signedExam(ex: any, examId: number, lock = false): Promise<SignedExam | null> {
  const q = sql`SELECT me.id, me.patient_id, me.branch_id, me.case_type, p.branch_id AS patient_branch_id, p.deleted_at
                  FROM medical_exams me JOIN patients p ON p.id = me.patient_id WHERE me.id = ${examId}`;
  const e = rows(await ex.execute(lock ? sql`${q} FOR UPDATE OF me` : q))[0];
  if (!e) return null;
  return { id: Number(e.id), patientId: Number(e.patient_id), branchId: e.branch_id == null ? null : Number(e.branch_id), caseType: String(e.case_type),
    patientBranchId: e.patient_branch_id == null ? null : Number(e.patient_branch_id), patientDeleted: e.deleted_at != null };
}

async function patientLabel(ex: any, patientId: number): Promise<string> {
  const p = rows(await ex.execute(sql`SELECT name, patient_code FROM patients WHERE id = ${patientId}`))[0];
  return `${p?.name ?? `#${patientId}`}${p?.patient_code ? ` (${p.patient_code})` : ""}`;
}

/** مرفقاتُ معاينةٍ موقّعة كلُّها للعرض — القائمةُ والمنتظرُ والمرفوض (والمُزالُ بعد الاعتماد لا يُعرض). */
export async function listExamAttachments(ex: any, examId: number): Promise<ExamAttachmentView[]> {
  return rows(await ex.execute(sql`SELECT * FROM physio_exam_attachments WHERE exam_id = ${examId}
      AND (removed_at IS NULL OR status = 'rejected') ORDER BY id`)).map(viewOf);
}

/** الحسابُ على حدود المرفقات: القائمُ والمنتظرُ معاً — فلا يتجاوز الاعتمادُ الحدَّ. */
async function liveRefs(tx: any, examId: number): Promise<{ sizeBytes: number }[]> {
  return rows(await tx.execute(sql`SELECT size_bytes FROM physio_exam_attachments WHERE exam_id = ${examId} AND removed_at IS NULL AND status IN ('approved', 'pending')`))
    .map((r) => ({ sizeBytes: Number(r.size_bytes) }));
}

/**
 * **إضافةُ مرفقٍ إلى معاينةٍ موقّعة**. يعيد المرفقَ و`revised` — المعتمَدُ يغيّر المعاينة فيُستدعى `onExamRevised` بعد الالتزام.
 * `branchScopeOk` من المسار: المعتمِدُ على كلّ الفروع، والأخصائيُّ بنطاق فروعه.
 */
export async function addExamAttachment(examId: number, file: { buffer: Buffer; originalname: string }, kind: unknown, actor: AttachActor,
  branchScopeOk: (e: SignedExam) => Promise<boolean>): Promise<{ attachment: ExamAttachmentView; revised: boolean }> {
  if (!isAttachmentKind(kind)) throw new AttachmentError(400, "اختر نوعَ المرفق (تقرير، رنين، أشعّة، …)", "attachment_kind");
  const pre = await signedExam(db, examId);
  if (!pre) throw new AttachmentError(404, "المعاينة غير موجودة", "exam_missing");
  if (pre.caseType !== "physiotherapy") throw new AttachmentError(400, "المرفقاتُ لمعاينات العلاج الطبيعي", "not_physio_exam");
  if (!(await branchScopeOk(pre))) throw new AttachmentError(403, "المعاينةُ خارج فروعك", "branch_forbidden");
  //  ٢٠٢٦-١٢-١٢ — صورةُ الآيفون (HEIC) وكلُّ صيغةٍ معروفة تُحوَّل JPEG قبل الفحص، والصورةُ الكبيرة تُصغَّر (`normalizeAttachmentUpload`).
  const norm = await normalizeAttachmentUpload(file.buffer);
  file = { ...file, buffer: norm.buffer, originalname: norm.converted ? convertedName(file.originalname, norm.buffer) : file.originalname };
  const sniff = sniffAttachment(file.buffer);
  if (!sniff) throw new AttachmentError(400, "نوعُ الملفّ غيرُ مقبول — صورةٌ (JPEG أو PNG أو HEIC أو WebP …) أو PDF", "attachment_type");
  const pages = sniff.mime === "application/pdf" ? await countPdfPages(file.buffer) : null;
  const fileName = Buffer.from(file.originalname || "مرفق", "latin1").toString("utf8");
  const status: AttachmentStatus = actor.isApprover ? "approved" : "pending";
  const attachment = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, pre.patientId);
    const e = await signedExam(tx, examId, true);
    if (!e) throw new AttachmentError(404, "المعاينة غير موجودة", "exam_missing");
    //  (المراجعة) دُمج المريضُ بين القراءة والقفل ⟵ القفلُ على غير صاحب المعاينة: أعِد المحاولة.
    if (e.patientId !== pre.patientId) throw new AttachmentError(409, "تغيّر ملفُّ المريض الآن — أعد المحاولة", "patient_changed");
    if (e.patientDeleted) throw new AttachmentError(409, "المريضُ في «المحذوفات» — استعده أوّلاً", "patient_in_trash");
    if (await isExamCancelled(examId, tx)) throw new AttachmentError(409, "المعاينةُ مُلغاة", "exam_cancelled");
    const chk = checkNewAttachment({ mime: sniff.mime, sizeBytes: file.buffer.length, pages, width: sniff.width, height: sniff.height }, await liveRefs(tx, examId));
    if (!chk.ok) throw new AttachmentError(400, chk.error, chk.code);
    const a = await insertDraftAttachmentTx(tx, { patientId: e.patientId, draftId: null, kind, mime: sniff.mime, content: file.buffer, pages, fileName,
      actor: { userId: actor.userId, name: actor.name } });
    const r = rows(await tx.execute(sql`UPDATE physio_exam_attachments SET exam_id = ${examId}, after_sign = true, status = ${status},
        decided_by = ${status === "approved" ? actor.userId : null}, decided_by_name = ${status === "approved" ? actor.name : null},
        decided_at = ${status === "approved" ? sql`now()` : null}
      WHERE id = ${a.id} RETURNING *`))[0];
    const label = await patientLabel(tx, e.patientId);
    await logAudit({
      entityType: "physio_exam_attachment", entityId: a.id, action: status === "approved" ? "create_approved" : "create_pending",
      userId: actor.userId, userName: actor.name, branchId: e.branchId,
      newValues: { examId, patientId: e.patientId, documentId: a.documentId, kind, mime: sniff.mime, sizeBytes: file.buffer.length, pages, status },
      notes: status === "approved"
        ? `أضاف المعتمِدُ ${attachmentKindAr(kind)} إلى المعاينة #${examId} بعد توقيعها — ${label}`
        : `أضاف ${attachmentKindAr(kind)} إلى المعاينة #${examId} بعد توقيعها — بانتظار الاعتماد — ${label}`,
      ipAddress: actor.ip, userAgent: actor.userAgent, tx,
    });
    if (status === "pending") {
      //  (المراجعة) **مَن أضافه يصله قرارُه** — ولو كان طبيباً أو حساباً أُنشئ بعد الترحيل؛ وما يطفئه المسؤولُ بعدها يبقى مطفأً.
      if (actor.userId != null) await tx.execute(sql`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES (${actor.userId}, 'physio_exam_attachment_decided') ON CONFLICT DO NOTHING`);
      await enqueueStaffEvent(tx, {
        event: "physio_exam_attachment_pending", excludeUserId: actor.userId,
        text: [`📎 مرفقٌ بعد توقيع المعاينة ينتظر اعتمادك: ${label}`, `النوع: ${attachmentKindAr(kind)}`, `أضافه: ${actor.name ?? "—"}`,
          "لا يقرؤه Bionic AI قبل اعتمادك."].join("\n"),
        linkPath: "/physio/approvals?tab=attachments",
      });
    }
    return viewOf(r);
  });
  return { attachment, revised: status === "approved" };
}

/** **قرارُ المعتمِد** على مرفقٍ منتظر — الاعتمادُ يدخله المعاينة، والرفضُ يزيله منها (ويبقى في المستندات) بملاحظةٍ إلزامية. */
export async function decideExamAttachment(id: number, decision: unknown, note: unknown, actor: AttachActor):
  Promise<{ attachment: ExamAttachmentView; revised: boolean }> {
  if (!actor.isApprover) throw new AttachmentError(403, "يعتمده المسؤولُ أو المشرفُ العام", "approver_only");
  if (decision !== "approve" && decision !== "reject") throw new AttachmentError(400, "القرارُ «اعتماد» أو «رفض»", "bad_decision");
  const n = cleanNote(note);
  if (decision === "reject" && !n) throw new AttachmentError(400, "اكتب سببَ الرفض — يصل مَن أضافه", "note_required");
  const pre = rows(await db.execute(sql`SELECT patient_id FROM physio_exam_attachments WHERE id = ${id}`))[0];
  if (!pre) throw new AttachmentError(404, "المرفقُ غير موجود", "attachment_missing");
  const attachment = await db.transaction(async (tx) => {
    await lockPatientAgent(tx, Number(pre.patient_id));
    const cur = rows(await tx.execute(sql`SELECT * FROM physio_exam_attachments WHERE id = ${id} FOR UPDATE`))[0];
    if (cur && Number(cur.patient_id) !== Number(pre.patient_id)) throw new AttachmentError(409, "تغيّر ملفُّ المريض الآن — أعد المحاولة", "patient_changed");
    if (!cur || cur.status !== "pending" || cur.removed_at != null) throw new AttachmentError(409, "حُسم هذا المرفقُ أو أُزيل من قبل", "already_decided");
    const examId = Number(cur.exam_id);
    const e = await signedExam(tx, examId, true);
    if (!e) throw new AttachmentError(404, "المعاينة غير موجودة", "exam_missing");
    if (decision === "approve") {
      if (e.patientDeleted) throw new AttachmentError(409, "المريضُ في «المحذوفات» — استعده أوّلاً", "patient_in_trash");
      if (await isExamCancelled(examId, tx)) throw new AttachmentError(409, "المعاينةُ مُلغاة — لا يُعتمد مرفقُها", "exam_cancelled");
    }
    const r = rows(await tx.execute(sql`UPDATE physio_exam_attachments SET status = ${decision === "approve" ? "approved" : "rejected"},
        decided_by = ${actor.userId}, decided_by_name = ${actor.name}, decided_at = now(), decision_note = ${n || null},
        removed_at = ${decision === "reject" ? sql`now()` : null}, removed_by = ${decision === "reject" ? actor.userId : null}
      WHERE id = ${id} RETURNING *`))[0];
    const label = await patientLabel(tx, e.patientId);
    await logAudit({
      entityType: "physio_exam_attachment", entityId: id, action: decision === "approve" ? "approve" : "reject",
      userId: actor.userId, userName: actor.name, branchId: e.branchId,
      oldValues: { status: "pending" }, newValues: { status: r.status, note: n || null, examId },
      notes: `${decision === "approve" ? "اعتمد" : "رفض"} المعتمِدُ ${attachmentKindAr(cur.kind)} الذي أضافه ${cur.added_by_name ?? "—"} إلى المعاينة #${examId} — ${label}`,
      ipAddress: actor.ip, userAgent: actor.userAgent, tx,
    });
    if (cur.added_by != null) {
      await enqueueStaffEvent(tx, {
        event: "physio_exam_attachment_decided", targetUserIds: [Number(cur.added_by)], excludeUserId: actor.userId,
        text: decision === "approve"
          ? `✅ اعتُمد ${attachmentKindAr(cur.kind)} الذي أضفتَه إلى معاينة ${label} — صار يقرؤه Bionic AI.${n ? `\nالملاحظة: ${n}` : ""}${actor.name ? `\n— ${actor.name}` : ""}`
          : `⛔ رُفض ${attachmentKindAr(cur.kind)} الذي أضفتَه إلى معاينة ${label} — بقي في مستندات المريض ولا يقرؤه Bionic AI.\nالسبب: ${n}${actor.name ? `\n— ${actor.name}` : ""}`,
        linkPath: `/patients/${e.patientId}`,
      });
    }
    return viewOf(r);
  });
  return { attachment, revised: decision === "approve" };
}

/**
 * **إزالتُه من المعاينة** (يبقى في المستندات): المعتمِدُ أيّ مرفق، ومَن أضافه منتظرَه وحده. المعتمَدُ المُزال يغيّر المعاينة (`revised`).
 */
export async function removeExamAttachment(id: number, actor: AttachActor, branchScopeOk: (e: SignedExam) => Promise<boolean>):
  Promise<{ revised: boolean; examId: number; patientId: number }> {
  const pre = rows(await db.execute(sql`SELECT patient_id FROM physio_exam_attachments WHERE id = ${id}`))[0];
  if (!pre) throw new AttachmentError(404, "المرفقُ غير موجود", "attachment_missing");
  return db.transaction(async (tx) => {
    await lockPatientAgent(tx, Number(pre.patient_id));
    const cur = rows(await tx.execute(sql`SELECT * FROM physio_exam_attachments WHERE id = ${id} FOR UPDATE`))[0];
    if (cur && Number(cur.patient_id) !== Number(pre.patient_id)) throw new AttachmentError(409, "تغيّر ملفُّ المريض الآن — أعد المحاولة", "patient_changed");
    if (!cur || cur.removed_at != null || cur.exam_id == null) throw new AttachmentError(404, "المرفقُ غير موجود في معاينة", "attachment_missing");
    const own = cur.added_by != null && Number(cur.added_by) === actor.userId;
    if (!actor.isApprover && !(own && cur.status === "pending")) {
      throw new AttachmentError(403, "يزيله المسؤولُ أو المشرفُ العام — ومَن أضافه ما دام ينتظر الاعتماد", "remove_forbidden");
    }
    const e = await signedExam(tx, Number(cur.exam_id));
    if (!e || !(await branchScopeOk(e))) throw new AttachmentError(403, "المعاينةُ خارج فروعك", "branch_forbidden");
    await tx.execute(sql`UPDATE physio_exam_attachments SET removed_at = now(), removed_by = ${actor.userId} WHERE id = ${id}`);
    await logAudit({
      entityType: "physio_exam_attachment", entityId: id, action: "remove",
      userId: actor.userId, userName: actor.name, branchId: e.branchId,
      oldValues: { status: cur.status, examId: e.id }, newValues: { removed: true },
      notes: `أزال ${attachmentKindAr(cur.kind)} من المعاينة #${e.id} — يبقى في مستندات المريض — ${await patientLabel(tx, e.patientId)}`,
      ipAddress: actor.ip, userAgent: actor.userAgent, tx,
    });
    return { revised: cur.status === "approved", examId: e.id, patientId: e.patientId };
  });
}

/** **طابورُ المعتمِد** — المنتظرُ أو المحسومُ (آخرُ مئة) بالمريض وفرعه ومعاينته. */
export async function approvalList(view: "pending" | "decided"): Promise<(ExamAttachmentView & { patientName: string | null; patientCode: string | null;
  branchName: string | null; diagnosis: string | null; signedAt: string | null; examinerName: string | null })[]> {
  //  (المراجعة) المعاينةُ المُلغاة لا يبقى منتظرُها في الطابور ولا في الشارة (لا يُعتمد — ٤٠٩ `exam_cancelled`).
  const where = view === "pending"
    ? sql`a.status = 'pending' AND a.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = a.exam_id)`
    : sql`a.after_sign AND a.status <> 'pending' AND a.decided_at IS NOT NULL`;
  const r = rows(await db.execute(sql`
    SELECT a.*, p.name AS patient_name, p.patient_code, b.name AS branch_name, me.diagnosis, me.signed_at, me.doctor_name
      FROM physio_exam_attachments a
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN medical_exams me ON me.id = a.exam_id
      LEFT JOIN branches b ON b.id = me.branch_id
     WHERE ${where} AND p.deleted_at IS NULL
     ORDER BY ${view === "pending" ? sql`a.created_at ASC` : sql`a.decided_at DESC`} LIMIT 100`));
  return r.map((x) => ({ ...viewOf(x), patientName: x.patient_name ?? null, patientCode: x.patient_code ?? null, branchName: x.branch_name ?? null,
    diagnosis: x.diagnosis ?? null, signedAt: iso(x.signed_at), examinerName: x.doctor_name ?? null }));
}

/** عددُ المنتظر — للشارة. */
export async function pendingAttachmentCount(ex: any = db): Promise<number> {
  const r = rows(await ex.execute(sql`SELECT count(*)::int AS n FROM physio_exam_attachments a JOIN patients p ON p.id = a.patient_id
      WHERE a.status = 'pending' AND a.removed_at IS NULL AND p.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = a.exam_id)`))[0];
  return Number(r?.n ?? 0);
}
