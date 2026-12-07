// **أوامرُ المسؤول لمدير الفرع — الطلبُ والاعتماد** (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧). القاعدةُ في `shared/manager_approval.ts`.
//
// ══ الطلب ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// يُجرَّب الأمرُ **كاملاً بكاتبه الواحد وأقفاله وإذن مدير الفرع** ثمّ يُرجَع بخطّاف آخر المعاملة (`DryRunDone`) — فكلُّ ما سيردّه الكاتبُ
// عند الاعتماد (سببٌ ناقص، ختمٌ تغيّر، فرعٌ آخر، قسمٌ في السلّة، طيُّ كلفةٍ يحتاج موافقة) يُردّ على المدير الآن، ولا يصل المسؤولَ طلبٌ
// لن يُنفَّذ. ثمّ يُحفظ صفٌّ في `financial_correction_requests` (طلبٌ معلَّقٌ واحد لكلّ هدف بفهرس ٠٧١) ويُنبَّه المسؤول.
//
// ══ الاعتماد ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
// من `approveCorrection` (نقطةُ المسؤول نفسُها في «طلبات التصحيح»): **الكاتبُ نفسُه بإذن المسؤول** وبما رآه المدير (الختمُ أو السعرُ) —
// تغيّرَ شيءٌ بعد الطلب ⟵ ٤٠٩ ولا يُكتب حرف، والطلبُ باقٍ للرفض. وحالةُ الطلب وردُّ القرار لطالبه **في معاملة الكاتب نفسِها** (خطّافُها).

import { sql, eq, and } from "drizzle-orm";
import { db } from "../db";
import { financialCorrectionRequests } from "@shared/schema";
import {
  managerApprovalLines, isManagerApprovalTarget, type ManagerApprovalTarget,
} from "@shared/manager_approval";
import {
  CORRECTION_INTENT_LABELS, isCorrectionIntent, CORRECTION_INTENT_MODE, isReversalMode,
} from "@shared/administrative_reversal";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import { CorrectionError, notifyCorrectionDecidedTx } from "../payments/correction_common";
import { notifyPaymentCorrection } from "../staff_telegram/notify";
import { logAudit } from "../accounting/ledger";

/** خطّافُ التجربة: يقطع المعاملةَ بعد أن مرّ الكاتبُ كلُّه فيرتدّ ما كتب. */
class DryRunDone extends Error {
  constructor(public value: unknown) { super("dry-run"); this.name = "DryRunDone"; }
}

async function dryRun<T>(run: (hook: (tx: any, out?: any) => Promise<void>) => Promise<T>): Promise<void> {
  try {
    await run(async (_tx, out) => { throw new DryRunDone(out ?? null); });
  } catch (e) {
    if (e instanceof DryRunDone) return;
    throw e;
  }
  //  الكاتبُ عاد بلا أن يبلغ خطّافَه — لا يقع إلّا إن تغيّر عقدُه؛ فلا يُحفظ طلبٌ لم يُجرَّب.
  throw new CorrectionError("تعذّر تجربة الطلب قبل إرساله — لم يُرسَل شيء. أعد المحاولة.", 500);
}

type Actor = { userId: number | null; userName: string | null };

/** صفُّ الطلب وتنبيهُ المسؤول — في معاملةٍ واحدة. والمعلَّقُ على الهدف نفسِه يُردّ برقمه وطالبه. */
async function insertRequest(p: {
  target: ManagerApprovalTarget; targetId: number; patientId: number; branchId: number;
  before: Record<string, unknown>; patch: Record<string, unknown>; reason: string; actor: Actor; role: string | null;
}): Promise<any> {
  return await db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${p.patientId})`);
    const [dup] = await tx.select().from(financialCorrectionRequests).where(and(
      eq(financialCorrectionRequests.targetType, p.target),
      eq(financialCorrectionRequests.targetId, p.targetId),
      eq(financialCorrectionRequests.status, "pending"),
    ));
    if (dup) {
      throw new CorrectionError(
        `على هذه العملية طلبٌ ينتظر اعتمادَ المسؤول (#${dup.id}${dup.requestedByName ? ` من ${dup.requestedByName}` : ""}) — لا يُقدَّم طلبٌ ثانٍ حتى يُعتمد أو يُرفض.`,
        409,
      );
    }
    const [inserted] = await tx.insert(financialCorrectionRequests).values({
      targetType: p.target, targetId: p.targetId, patientId: p.patientId, branchId: p.branchId,
      action: "update", beforeSnapshot: p.before, requestedPatch: p.patch, reason: p.reason,
      status: "pending", requestedBy: p.actor.userId, requestedByName: p.actor.userName, requestedRole: p.role,
    }).returning();
    await logAudit({
      entityType: p.target === "sale_price" ? "post_exam_followup" : "operation_reversal_request",
      entityId: p.target === "sale_price" ? p.targetId : inserted.id, action: "create",
      userId: p.actor.userId, userName: p.actor.userName, branchId: p.branchId,
      newValues: { correctionRequestId: inserted.id, targetType: p.target, ...p.patch },
      notes: `طلبُ مدير الفرع #${inserted.id} ينتظر اعتماد المسؤول — ${p.reason}`,
      tx,
    });
    await notifyPaymentCorrection(tx, {
      patientId: p.patientId, branchId: p.branchId, kind: "تعديل", reason: p.reason,
      actorName: p.actor.userName, actorUserId: p.actor.userId, requestId: inserted.id, subject: p.target,
      changes: managerApprovalLines(p.target, p.before, p.patch),
    });
    return inserted;
  });
}

async function patientBranch(patientId: number): Promise<number> {
  const r: any = await db.execute(sql`SELECT branch_id FROM patients WHERE id = ${patientId}`);
  const b = Number((r.rows ?? [])[0]?.branch_id);
  if (!Number.isInteger(b) || b <= 0) throw new CorrectionError("المريض غير موجود", 404);
  return b;
}

// ══ «تصحيح / إلغاء العملية» ═══════════════════════════════════════════════════════════════════════════════════════════

export async function requestOperationReversal(p: {
  body: any;
  ctx: import("../admin_reversal/routes").ReversalRunContext;
  role: string | null;
}): Promise<{ request: any }> {
  const { runOperationReversal, previewOperation, operationTargetOf } = await import("../admin_reversal/routes");
  const body = p.body ?? {};
  const target = operationTargetOf(body);
  //  اللقطةُ أوّلاً: ما رآه المديرُ في النافذة (الختمُ يُقارَن عند الاعتماد).
  const preview = await previewOperation(target);
  if (!preview) throw new CorrectionError("العملية غير موجودة", 404);
  await dryRun((hook) => runOperationReversal(body, { ...p.ctx, onCommitTx: hook }));

  const rawIntent: unknown = body.intent;
  const intent = isCorrectionIntent(rawIntent) ? rawIntent : null;
  const mode = intent ? CORRECTION_INTENT_MODE[intent] : (isReversalMode(body.mode) ? body.mode : "full_operation");
  const replacement = typeof body.replacementRequestedItem === "string" ? body.replacementRequestedItem.trim() : "";
  const replacementLabel = intent === "replace_requested_item" && replacement
    ? (preview.replacementOptions.find((o) => o.value === replacement)?.label ?? requestedItemLabel(replacement, preview.serviceType))
    : null;
  const summary = [
    ...((preview.summary as any)?.[mode] ?? []),
    ...(replacementLabel ? preview.replacementImpact : []),
  ].map((l: any) => String(l?.text ?? "")).filter(Boolean);
  const before = {
    actionLabel: intent ? CORRECTION_INTENT_LABELS[intent] : "تصحيح العملية",
    itemLabel: preview.requestedItemLabel, statusText: preview.currentStatusText, summary,
    saleAmount: preview.saleAmount, paidAmount: preview.paidAmount, stateStamp: preview.stateStamp,
  };
  const patch = {
    followupId: target.followupId, workOrderId: target.workOrderId, episodeId: target.episodeId,
    intent, mode: body.mode ?? null, reasonCode: body.reasonCode ?? null,
    reasonNote: String(body.reasonNote ?? "").trim(), stateStamp: body.stateStamp ?? null,
    replacementRequestedItem: intent === "replace_requested_item" ? replacement : null,
    refundAnswer: body.refundAnswer ?? null, replacementLabel,
  };
  //  **هويّةُ الهدف**: الجهازُ، وأمرُ العمل بلا جهاز سالباً (فلا يلتقي برقم جهاز في فهرس الطلب المعلَّق الواحد).
  const targetId = preview.deviceEpisodeId ?? (preview.workOrderId !== null ? -Number(preview.workOrderId) : null);
  if (targetId === null) throw new CorrectionError("العملية غير موجودة", 404);
  const request = await insertRequest({
    target: "operation_reversal", targetId, patientId: preview.patientId, branchId: await patientBranch(preview.patientId),
    before, patch, reason: patch.reasonNote, actor: p.ctx.actor, role: p.role,
  });
  return { request };
}

// ══ «تصحيح سعر البيع» ══════════════════════════════════════════════════════════════════════════════════════════════

export async function requestSalePriceCorrection(p: {
  followupId: number; body: any; actor: Actor & { role?: string | null };
  audit: { ipAddress: string | null; userAgent: string | null };
}): Promise<{ request: any }> {
  const followupStore = await import("../followup/store");
  const body = p.body ?? {};
  const absorb = Number.isFinite(Number(body.absorbCaseCostEdit)) && body.absorbCaseCostEdit !== null && body.absorbCaseCostEdit !== undefined
    ? Number(body.absorbCaseCostEdit) : null;
  const reason = String(body.reason ?? "").trim();
  const r: any = await db.execute(sql`
    SELECT f.patient_id, f.approved_price, f.original_price, f.service_type, e.requested_item, e.extra_components, e.sequence_number
      FROM post_exam_followups f LEFT JOIN patient_device_episodes e ON e.id = f.device_episode_id
     WHERE f.id = ${p.followupId}`);
  const row = (r.rows ?? [])[0];
  if (!row) throw new CorrectionError("المتابعة غير موجودة", 404);
  const expected = {
    approvedPrice: Number(row.approved_price ?? 0),
    originalPrice: row.original_price === null || row.original_price === undefined ? null : Number(row.original_price),
  };
  let finalPrice = 0;
  await dryRun(async (hook) => {
    const out = await followupStore.correctSalePriceAfterConversion({
      followupId: p.followupId, originalPrice: body.originalPrice, discountAmount: body.discountAmount ?? 0,
      reason, absorbCaseCostEdit: absorb, actor: p.actor, audit: p.audit, expected,
      onCommitTx: async (tx) => {
        const f: any = await tx.execute(sql`SELECT approved_price FROM post_exam_followups WHERE id = ${p.followupId}`);
        finalPrice = Number((f.rows ?? [])[0]?.approved_price ?? 0);
        await hook(tx);
      },
    });
    return out;
  });
  const patientId = Number(row.patient_id);
  const itemLabel = row.requested_item
    ? `${row.sequence_number ? `#${row.sequence_number} ` : ""}${requestedItemLabel(row.requested_item, row.service_type, row.extra_components)}`
    : null;
  const before = { ...expected, itemLabel };
  const patch = {
    originalPrice: Number(body.originalPrice), discountAmount: Number(body.discountAmount ?? 0) || 0,
    finalPrice, absorbCaseCostEdit: absorb,
  };
  const request = await insertRequest({
    target: "sale_price", targetId: p.followupId, patientId, branchId: await patientBranch(patientId),
    before, patch, reason, actor: p.actor, role: p.actor.role ?? null,
  });
  return { request };
}

// ══ الاعتماد — من `approveCorrection` ═════════════════════════════════════════════════════════════════════════════════

const DECISION_ERRORS = new Set(["ReversalError", "FollowupError", "ExamCancelError", "DeviceEpisodeError", "CorrectionError"]);

export async function approveManagerRequest(params: {
  requestId: number; actor: Actor; decisionNote: string | null;
}): Promise<{ request: any; payment: null; outcome: unknown }> {
  const [reqRow] = await db.select().from(financialCorrectionRequests)
    .where(eq(financialCorrectionRequests.id, params.requestId));
  if (!reqRow) throw new CorrectionError("طلب التصحيح غير موجود", 404);
  if (reqRow.status !== "pending") throw new CorrectionError("طلبُ التصحيح لم يعد معلَّقاً", 409);
  if (!isManagerApprovalTarget(reqRow.targetType)) throw new CorrectionError("نوعُ الهدف غير مدعوم", 400);

  let updated: any = null;
  //  **حالةُ الطلب في معاملة الكاتب** — يُقفل صفُّ الطلب بعد أقفال الكاتب (المريضُ ثمّ ما تحته)، كترتيب الرفض (المريضُ ثمّ الطلب).
  const markApproved = async (tx: any) => {
    const [u] = await tx.update(financialCorrectionRequests)
      .set({
        status: "approved", decidedBy: params.actor.userId, decidedByName: params.actor.userName,
        decidedAt: new Date(), decisionNote: params.decisionNote, appliedAt: new Date(),
      })
      .where(and(eq(financialCorrectionRequests.id, reqRow.id), eq(financialCorrectionRequests.status, "pending")))
      .returning();
    if (!u) throw new CorrectionError("تغيّرت حالة الطلب أثناء الاعتماد", 409);
    updated = u;
    await notifyCorrectionDecidedTx(tx, reqRow, true, params.decisionNote);
  };
  const patch = (reqRow.requestedPatch ?? {}) as Record<string, any>;
  const before = (reqRow.beforeSnapshot ?? {}) as Record<string, any>;
  const prefix = `اعتمادُ طلب مدير الفرع #${reqRow.id}${reqRow.requestedByName ? ` (من ${reqRow.requestedByName})` : ""} — `;
  try {
    let outcome: unknown;
    if (reqRow.targetType === "operation_reversal") {
      const { runOperationReversal } = await import("../admin_reversal/routes");
      outcome = await runOperationReversal(
        { ...patch, reasonNote: `${prefix}${patch.reasonNote ?? reqRow.reason}` },
        {
          authz: { isAdmin: true, role: "admin", roles: ["admin"], scope: [] },
          actor: params.actor, audit: { ipAddress: null, userAgent: null }, onCommitTx: markApproved,
        },
      );
    } else {
      const followupStore = await import("../followup/store");
      outcome = await followupStore.correctSalePriceAfterConversion({
        followupId: Number(reqRow.targetId), originalPrice: patch.originalPrice, discountAmount: patch.discountAmount ?? 0,
        reason: `${prefix}${reqRow.reason}`, absorbCaseCostEdit: patch.absorbCaseCostEdit ?? null,
        actor: params.actor, audit: { ipAddress: null, userAgent: null },
        expected: { approvedPrice: Number(before.approvedPrice), originalPrice: before.originalPrice ?? null },
        onCommitTx: markApproved,
      });
    }
    return { request: updated, payment: null, outcome };
  } catch (e: any) {
    if (e instanceof CorrectionError) throw e;
    //  **خطأُ الكاتب يصل المسؤولَ بنصّه** — والطلبُ باقٍ معلَّقاً يرفضه أو يُعاد تقديمُه.
    if (DECISION_ERRORS.has(e?.name)) {
      const status = Number(e.status) || 409;
      throw new CorrectionError(`${e.message} — لم يُنفَّذ شيء، والطلبُ باقٍ معلَّقاً: ارفضه إن لم يعد صالحاً.`, status);
    }
    throw e;
  }
}
