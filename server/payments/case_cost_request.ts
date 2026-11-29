// **تكلفةُ القسم — مباشرةً أو بطلبٍ يعتمده المسؤول** (§4.hh التكملة ٣ — ترحيل ٢٠٧، قرارُ المالك ٢٠٢٦-١١-٢٩: طلبُ الاستعلامات واعتمادُ المسؤول
// يشمل تغييرَ تكلفة القسم من قلم «التكلفة» في بطاقته، كما يغيّرها المسؤول).
//
// ══ الكاتبُ الواحد — `applyCaseCostEditTx` ══════════════════════════════════════════════════════════════════════════════
// قلمُ المسؤول ومَن يحمل «تعديل مرضى» (`PATCH /api/patients/:id/cases/:caseId`) **واعتمادُ الطلب** ينادِيانه هو: الأقفالُ (المريضُ ثمّ القسم)،
// والحارسان (جهازٌ ينتظر قرار البيع · قسمٌ مُباع بابُه «تصحيح سعر البيع» — §4.gh)، والكتابةُ (`storage.updateCaseCost` — الكلفةُ والإجماليُّ بالفرق
// وقيدُ `case_cost_edit`)، وسطرُ التدقيق — **في معاملةٍ واحدة**. فما يفعله القلمُ اليوم هو ما يفعله الاعتماد، لا نسخةٌ ثانية.
//
// ══ الطلب — `requestCaseCostChange` ═════════════════════════════════════════════════════════════════════════════════════
// حاملُ «طلب تصحيح المدفوعات وتكلفة الأقسام» ومعه «عرض المدفوعات» بلا «تعديل مرضى» (`caseCostEditMode` ⟵ `request`): **الحارسان نفساهما
// قبل الطلب** (فالقسمُ المُباع يُردّ بالرسالة نفسِها — لا التفافَ على «تصحيح سعر البيع»)، وسببٌ إلزاميّ، وتغييرٌ فعليّ، وطلبٌ معلَّقٌ واحد للقسم
// (فهرسُ ٠٧١ الجزئيّ على `target_type`/`target_id`)، واللقطةُ تكلفةُ القسم ومصدرُها وإجماليُّ المريض. **ولا يُطبَّق شيءٌ قبل الاعتماد.**
//
// ══ التقادم — قاعدةُ الدفعات نفسُها (§4.hh التكملة ٢ البند ٤) ═══════════════════════════════════════════════════════════
// تغيّرت تكلفةُ القسم أو إجماليُّ المريض بعد الطلب ⟵ الاعتمادُ ٤٠٩ والطلبُ باقٍ معلَّقاً، وأوّلُ طلبٍ جديد على القسم يُسقطه تلقائياً بسببه وردِّه لطالبه.

import { sql, eq, and } from "drizzle-orm";
import { db } from "../db";
import { financialCorrectionRequests } from "@shared/schema";
import { caseCostChangeLines } from "@shared/payment_correction_access";
import { logAudit } from "../accounting/ledger";
import { storage } from "../storage";
import * as followupStore from "../followup/store";
import { notifyPaymentCorrection } from "../staff_telegram/notify";
import { CorrectionError, notifyCorrectionDecidedTx } from "./correction_common";

export const CASE_HAS_SALE_PRICE_CORRECTION = "case_has_sale_price_correction";

/** نصُّ الحارس الأوّل كما كان في القلم حرفاً (ترحيل ٠٥٣ · §4.bt). */
export const CASE_COST_PENDING_SALE_MESSAGE =
  "لهذا القسم جهازٌ ينتظر قرار البيع — احسمه أوّلاً من بطاقة «قرار المريض بعد المعاينة»: «إتمام البيع» (والسعرُ يُكتب فيه) أو «لم يشترِ»، ثمّ عدّل الكلفة";

/** نصُّ الحارس الثاني كما كان في القلم حرفاً (§4.gh). */
export const CASE_COST_SOLD_MESSAGE =
  "في هذا القسم جهازٌ مُباع — كلفتُه تُعدَّل من «تصحيح سعر البيع» فتتحرّك معها كلفةُ الجهاز وحسابُ المريض وسعرُ البيع معاً.";

/**
 * **ومريضُ «المحذوفات» لا تتغيّر تكلفةُ قسمه** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩) — تحت القفل في الكاتب الواحد والطلب: النقطةُ تردّه قبلهما بـ٤٠٤
 * (`storage.getPatient` لا يرى المحذوف)، وحذفٌ يقع بين القراءتين لا يكتب تحت لقطة السلّة. والاعتمادُ يردّه قبل هذا برسالته (`approveCorrection`).
 */
export const CASE_COST_PATIENT_IN_TRASH_MESSAGE =
  "المريضُ في «المحذوفات» — لا تتغيّر تكلفةُ قسمه وهو فيها، فمالُه محفوظٌ كما كان يومَ حذفه. استعِده من «المحذوفات» أوّلاً.";

export const CASE_COST_STALE_LAPSE_NOTE =
  "سقط الطلب تلقائياً: تغيّرت تكلفة القسم أو إجمالي حساب المريض بعد تقديمه فلا يُطبَّق على ما لم يره صاحبُه — وقُدّم على القسم طلبٌ جديد على حاله الآن";

export type CaseCostActor = { userId: number | null; userName: string | null; role?: string | null };

interface LockedCase {
  caseType: string;
  cost: number;
  costSource: string | null;
  branchId: number;
  patientBranchId: number | null;
  totalCost: number;
  /** المريضُ في «المحذوفات» (`patients.deleted_at`) — يُقرأ تحت القفل. */
  patientInTrash: boolean;
}

/**
 * **الأقفالُ بترتيب كتّاب المريض** (`storage.lockPatientForPaymentWriteTx`): القفلُ الاستشاريّ ٩١٩ للمريض ⟵ صفُّ المريض ⟵ صفُّ القسم.
 * فلا جمودَ مع تصحيح الدفعات ولا مع المزامنة، والقراءةُ تحت القفل هي ما يقارنه التقادم.
 */
async function lockCaseTx(tx: any, patientId: number, caseId: number): Promise<LockedCase | null> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
  await tx.execute(sql`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`);
  const r: any = await tx.execute(sql`
    SELECT pc.case_type, pc.cost, pc.cost_source, COALESCE(pc.branch_id, p.branch_id) AS branch_id,
           p.branch_id AS patient_branch_id, p.total_cost, (p.deleted_at IS NOT NULL) AS patient_in_trash
      FROM patient_cases pc
      JOIN patients p ON p.id = pc.patient_id
     WHERE pc.id = ${caseId} AND pc.patient_id = ${patientId}
     FOR UPDATE OF pc`);
  const row = (r.rows ?? [])[0];
  if (!row) return null;
  return {
    caseType: String(row.case_type), cost: Number(row.cost) || 0, costSource: row.cost_source ?? null,
    branchId: Number(row.branch_id), patientBranchId: row.patient_branch_id == null ? null : Number(row.patient_branch_id),
    totalCost: Number(row.total_cost) || 0, patientInTrash: row.patient_in_trash === true,
  };
}

/**
 * **حارسا القلم** — كما كانا في `PATCH /api/patients/:id/cases/:caseId` حرفاً، تحت المعاملة: (١) جهازٌ ينتظر قرار البيع (ولا المسؤولُ مستثنى —
 * ترحيل ٠٥٣)، (٢) قسمٌ فيه بيعٌ يُصحَّح سعرُه — بابُه «تصحيح سعر البيع» (§4.gh، والمسؤولُ ليس مستثنى). ويحرسان الطلبَ والاعتمادَ أيضاً.
 */
export async function caseCostEditBlockTx(tx: any, patientId: number, caseId: number, caseType: string): Promise<void> {
  if ((caseType === "prosthetic" || caseType === "medical_support")
    && await followupStore.hasActiveFollowup({ patientId, serviceType: caseType }, tx)) {
    throw new CorrectionError(CASE_COST_PENDING_SALE_MESSAGE, 409);
  }
  if ((await followupStore.salePriceCorrectablesForPatient(patientId, tx)).some((x) => x.caseId === caseId)) {
    throw new CorrectionError(CASE_COST_SOLD_MESSAGE, 409, CASE_HAS_SALE_PRICE_CORRECTION);
  }
}

/**
 * **الكاتبُ الواحد لتكلفة القسم** — تحت معاملة المستدعي. `null` = لا قسمَ بهذا الرقم لهذا المريض.
 * القلمُ المباشر يناديه بلا بادئة، والاعتمادُ ببادئةٍ تقول رقمَ الطلب وطالبَه وسببَه — والكتابةُ نفسُها في الحالين.
 */
export async function applyCaseCostEditTx(tx: any, p: {
  patientId: number; caseId: number; cost: number; actor: CaseCostActor;
  ipAddress?: string | null; userAgent?: string | null;
  /** يسبق نصَّ التدقيق — «اعتمادُ طلب تعديل التكلفة #…». */
  notePrefix?: string;
}): Promise<{ case: any; totalCost: number; before: LockedCase } | null> {
  const locked = await lockCaseTx(tx, p.patientId, p.caseId);
  if (!locked) return null;
  if (locked.patientInTrash) throw new CorrectionError(CASE_COST_PATIENT_IN_TRASH_MESSAGE, 409);
  await caseCostEditBlockTx(tx, p.patientId, p.caseId, locked.caseType);
  const cost = Math.round(p.cost);
  const result = await storage.updateCaseCost(p.patientId, p.caseId, cost, tx);
  if (!result) return null;
  await logAudit({
    entityType: "patient_case", entityId: p.caseId, action: "update",
    userId: p.actor.userId ?? null, userName: p.actor.userName ?? null,
    branchId: locked.patientBranchId, ipAddress: p.ipAddress ?? null, userAgent: p.userAgent ?? null,
    oldValues: { cost: locked.cost, costSource: locked.costSource, totalCost: locked.totalCost },
    newValues: { cost, costSource: "manual", totalCost: result.totalCost },
    notes: `${p.notePrefix ?? ""}تعديل كلفة الحالة #${p.caseId} إلى ${cost.toLocaleString("en-US")} د.ع`
      + ` — والإجماليّ إلى ${result.totalCost.toLocaleString("en-US")} د.ع`,
    tx,
  });
  return { case: result.case, totalCost: result.totalCost, before: locked };
}

/** لقطةُ الطلب — ما يقارنه التقادم (`cost` · `totalCost`) وما يُعرض (`caseType` · `costSource`). */
function snapshotOf(caseId: number, c: LockedCase): Record<string, unknown> {
  return { caseId, caseType: c.caseType, cost: c.cost, costSource: c.costSource, totalCost: c.totalCost };
}

/** **تقادمُ طلب التكلفة**: تكلفةُ القسم أو إجماليُّ المريض اختلفا عن اللقطة تحت القفل. قاعدةٌ واحدة للاعتماد ولإسقاط المتقادم. */
export function caseCostRequestIsStale(current: { cost: number; totalCost: number }, beforeSnapshot: unknown): boolean {
  const b = (beforeSnapshot ?? {}) as Record<string, unknown>;
  return Number(b.cost) !== Number(current.cost) || Number(b.totalCost) !== Number(current.totalCost);
}

async function lapseStaleCaseCostRequestTx(tx: any, reqRow: any, note: string): Promise<boolean> {
  const [closed] = await tx.update(financialCorrectionRequests)
    .set({ status: "rejected", decidedAt: new Date(), decisionNote: note })
    .where(and(eq(financialCorrectionRequests.id, reqRow.id), eq(financialCorrectionRequests.status, "pending")))
    .returning();
  if (!closed) return false;
  await logAudit({
    entityType: "patient_case", entityId: reqRow.targetId, action: "update",
    userId: null, userName: null, branchId: reqRow.branchId ?? null,
    oldValues: { correctionRequestId: reqRow.id, status: "pending" },
    newValues: { correctionRequestId: reqRow.id, status: "rejected" },
    notes: `سقط طلبُ تعديل التكلفة #${reqRow.id}${reqRow.requestedByName ? ` (من ${reqRow.requestedByName})` : ""} تلقائياً — ${note}`,
    tx,
  });
  await notifyCorrectionDecidedTx(tx, reqRow, false, note);
  return true;
}

// ══ الطلب ═════════════════════════════════════════════════════════════════════════════════════════════════════════

export async function requestCaseCostChange(params: {
  patientId: number; caseId: number; cost: number; reason: string; actor: CaseCostActor; tx?: any;
}): Promise<{ request: any }> {
  const reason = String(params.reason ?? "").trim();
  if (!reason) throw new CorrectionError("سبب التعديل مطلوب — تعديلُك يُرسَل طلباً يعتمده المسؤول", 400);
  //  والقيمةُ صالحةٌ من النقطة (`Number.isFinite` وغيرُ سالبة) — كما يتحقّق منها القلمُ المباشر.
  const cost = Math.round(Number(params.cost));

  const body = async (tx: any) => {
    const locked = await lockCaseTx(tx, params.patientId, params.caseId);
    if (!locked) throw new CorrectionError("الحالة غير موجودة", 404);
    if (locked.patientInTrash) throw new CorrectionError(CASE_COST_PATIENT_IN_TRASH_MESSAGE, 409);
    //  **الحارسان نفساهما قبل الطلب** — طلبٌ على قسمٍ مُباع لا يُقبل ثمّ يُردّ عند الاعتماد: يُردّ الآن بالرسالة التي يراها المسؤولُ على قلمه.
    await caseCostEditBlockTx(tx, params.patientId, params.caseId, locked.caseType);
    if (cost === locked.cost) throw new CorrectionError("لم تتغيّر تكلفةُ القسم — لم يُرسَل طلب", 400);

    const [dup] = await tx.select().from(financialCorrectionRequests)
      .where(and(
        eq(financialCorrectionRequests.targetType, "case_cost"),
        eq(financialCorrectionRequests.targetId, params.caseId),
        eq(financialCorrectionRequests.status, "pending"),
      ));
    if (dup && caseCostRequestIsStale(locked, dup.beforeSnapshot)) {
      await lapseStaleCaseCostRequestTx(tx, dup, CASE_COST_STALE_LAPSE_NOTE);
    } else if (dup) {
      throw new CorrectionError(
        `على تكلفة هذا القسم طلبُ تعديلٍ ينتظر اعتمادَ المسؤول (#${dup.id}${dup.requestedByName ? ` من ${dup.requestedByName}` : ""}) — لا يُقدَّم طلبٌ ثانٍ عليها حتى يُعتمد أو يُرفض.`,
        409,
      );
    }

    const [inserted] = await tx.insert(financialCorrectionRequests).values({
      targetType: "case_cost",
      targetId: params.caseId,
      patientId: params.patientId,
      branchId: locked.branchId,
      action: "update",
      beforeSnapshot: snapshotOf(params.caseId, locked),
      requestedPatch: { cost },
      reason,
      status: "pending",
      requestedBy: params.actor.userId,
      requestedByName: params.actor.userName,
      requestedRole: params.actor.role ?? null,
    }).returning();
    //  **تنبيهُ المسؤول** بالنوع نفسِه (`payment_correction_pending`): المريضُ والقسمُ وقبل ← بعد (والإجماليُّ بعدها) والسبب.
    await notifyPaymentCorrection(tx as any, {
      patientId: params.patientId, branchId: locked.branchId, kind: "تعديل", reason,
      actorName: params.actor.userName ?? null, actorUserId: params.actor.userId ?? null,
      requestId: inserted.id, subject: "case_cost",
      changes: caseCostChangeLines(inserted.beforeSnapshot as any, inserted.requestedPatch as any),
    });
    return { request: inserted };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ══ الاعتماد — من `approveCorrection` (نقطةُ المسؤول نفسُها) بعد قفل مريضه ثمّ صفّ الطلب (`lockRequestPatientTx`) ══════════════════

export async function approveCaseCostRequestTx(tx: any, reqRow: any, actor: CaseCostActor, decisionNote: string | null): Promise<{
  request: any; payment: null; case: any; totalCost: number;
}> {
  const locked = await lockCaseTx(tx, Number(reqRow.patientId), Number(reqRow.targetId));
  if (!locked) throw new CorrectionError("القسمُ الهدف لم يعد موجوداً — لا يُعتمد هذا الطلب، ويبقى بإمكانك رفضُه.", 409);
  if (caseCostRequestIsStale(locked, reqRow.beforeSnapshot)) {
    throw new CorrectionError(
      "تغيّرت تكلفة القسم أو إجمالي حساب المريض منذ تقديم الطلب — أُلغي الاعتماد. راجِع الطلب من جديد.",
      409,
    );
  }
  const cost = Number((reqRow.requestedPatch ?? {}).cost);

  //  **الكاتبُ الواحد** — الأقفالُ والحارسان والكتابةُ والتدقيقُ كما يفعلها القلم.
  const result = await applyCaseCostEditTx(tx, {
    patientId: Number(reqRow.patientId), caseId: Number(reqRow.targetId), cost, actor,
    notePrefix: `اعتمادُ طلب تعديل التكلفة #${reqRow.id}${reqRow.requestedByName ? ` (من ${reqRow.requestedByName})` : ""} — ${reqRow.reason} — `,
  });
  if (!result) throw new CorrectionError("القسمُ الهدف لم يعد موجوداً — لا يُعتمد هذا الطلب، ويبقى بإمكانك رفضُه.", 409);

  const [updated] = await tx.update(financialCorrectionRequests)
    .set({
      status: "approved", decidedBy: actor.userId, decidedByName: actor.userName,
      decidedAt: new Date(), decisionNote, appliedAt: new Date(),
    })
    .where(and(eq(financialCorrectionRequests.id, reqRow.id), eq(financialCorrectionRequests.status, "pending")))
    .returning();
  if (!updated) throw new CorrectionError("تغيّرت حالة الطلب أثناء الاعتماد", 409);
  await notifyCorrectionDecidedTx(tx, reqRow, true, decisionNote);
  return { request: updated, payment: null, case: result.case, totalCost: result.totalCost };
}

// ══ قراءةٌ — «بانتظار اعتماد المسؤول» على بطاقة القسم ═══════════════════════════════════════════════════════════

export interface PendingCaseCostMark {
  requestId: number;
  requestedCost: number;
  requestedBy: number | null;
  requestedByName: string | null;
  requestedAt: string | null;
}

/** الطلبُ المعلَّق لكلّ قسمٍ من أقسام المريض (واحدٌ لكلّ قسم بفهرس ٠٧١) — يصل مع الأقسام في `GET /api/patients/:id/cases`. */
export async function pendingCaseCostRequestsForPatient(patientId: number): Promise<Map<number, PendingCaseCostMark>> {
  const rows = await db.select({
    requestId: financialCorrectionRequests.id,
    targetId: financialCorrectionRequests.targetId,
    requestedPatch: financialCorrectionRequests.requestedPatch,
    requestedBy: financialCorrectionRequests.requestedBy,
    requestedByName: financialCorrectionRequests.requestedByName,
    requestedAt: financialCorrectionRequests.requestedAt,
  }).from(financialCorrectionRequests)
    .where(and(
      eq(financialCorrectionRequests.patientId, patientId),
      eq(financialCorrectionRequests.targetType, "case_cost"),
      eq(financialCorrectionRequests.status, "pending"),
    ));
  const out = new Map<number, PendingCaseCostMark>();
  for (const r of rows) {
    out.set(Number(r.targetId), {
      requestId: r.requestId, requestedCost: Number((r.requestedPatch as any)?.cost ?? 0),
      requestedBy: r.requestedBy ?? null, requestedByName: r.requestedByName ?? null,
      requestedAt: r.requestedAt ? new Date(r.requestedAt as any).toISOString() : null,
    });
  }
  return out;
}
