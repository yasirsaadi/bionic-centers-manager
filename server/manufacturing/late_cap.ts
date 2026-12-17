// **سقفُ المتأخّرين لخبراء الأطراف والمساند** (§4.jt، ترحيل ٢٤٦ — قراراتُ المالك ٢٠٢٦-١٢-١٧).
//
//  · `lateCountsTx` — عدّادُ كلّ خبير: أوامرُه المفتوحة التي فات موعدُها (بعذرٍ أو بدونه) في كلّ فروعه، إلّا المستثناة باعتماد المالك.
//  · `holdAssignmentIfOverCapTx` — **البابُ الواحد بعد كلّ إسناد** (أمرٌ جديد أو تحويل): خبيرٌ فوق الحدّ ⟵ طلبُ `assign` معلَّق، والأمرُ
//    محفوظٌ لكنّه لا يظهر للخبير ولا يصله تنبيهُه حتى يعتمده المالك. المسؤولُ نفسُه لا يُحجَز (هو المعتمِد).
//  · الاعتمادُ يُطلق الأمرَ لخبيره؛ والرفضُ يُسنده إلى بديلٍ يختاره المالك (قولُه: «إن رفضت الاعتماد اعرض لي أنا أن أختار خبير»).
//  · `exclude` — الخبيرُ يطلب إخراج حالةٍ متأخرة من عدّاده بسببٍ تفصيليّ، والمالكُ يعتمد؛ وتبقى خارج العدّاد حتى تُسلَّم أو تُلغى.
//  · نافذةُ مدير الفرع الأسبوعية على الحالات المستثناة (`dueExclusionAcks` · `ackExclusions`).
import { AsyncLocalStorage } from "async_hooks";
import type { Request, Response, NextFunction } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { belongsToActivePatientSql } from "../patients/active_patient";
import {
  LATE_CAP_HELD_HEADER, encodeLateCapHeld, overLateCap, exclusionAckDue, type LateCapHeldNotice,
} from "@shared/late_cap";
import { notifyLateCapPending, notifyLateCapDecided, notifyOrderAssigned } from "../staff_telegram/notify";
import { validateExpertForBranchTx } from "./store";

// ══ سياقُ الطلب: مَن يُسند، وما حُجز ══════════════════════════════════════════════════════════════
const als = new AsyncLocalStorage<{ req: Request; held: LateCapHeldNotice[] }>();

export function lateCapNoticeMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ctx = { req, held: [] as LateCapHeldNotice[] };
  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (res.statusCode < 300 && ctx.held.length > 0 && !res.headersSent) {
      res.setHeader(LATE_CAP_HELD_HEADER, encodeLateCapHeld(ctx.held));
    }
    return origJson(body);
  }) as any;
  als.run(ctx, () => next());
}

/** هل المُسنِد هو المسؤول؟ — من جلسة الطلب، وخارج طلبٍ من دوره في القاعدة. */
async function actorIsAdmin(tx: any, actorUserId: number | null): Promise<boolean> {
  const bs = (als.getStore()?.req as any)?.session?.branchSession;
  if (bs) return bs.isAdmin === true;
  if (!actorUserId) return false;
  const r = await tx.execute(sql`SELECT role FROM system_users WHERE id = ${actorUserId}`);
  return (r.rows[0] as any)?.role === "admin";
}

function actorName(): string | null {
  const bs = (als.getStore()?.req as any)?.session?.branchSession;
  return typeof bs?.displayName === "string" ? bs.displayName : null;
}

async function userName(tx: any, id: number | null | undefined): Promise<string> {
  if (!id) return "—";
  const r = await tx.execute(sql`SELECT display_name FROM system_users WHERE id = ${id}`);
  return String((r.rows[0] as any)?.display_name ?? `#${id}`);
}

export function baghdadToday(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
}

export class LateCapError extends Error {
  constructor(message: string, public readonly status = 409) { super(message); this.name = "LateCapError"; }
}

// ══ العدّاد ═════════════════════════════════════════════════════════════════════════════════════
export interface LateCount { total: number; excused: number; }

/** عدّادُ الخبراء — `expertIds` فارغة = لا أحد، و`null` = الكلّ. */
export async function lateCountsTx(tx: any, expertIds: number[] | null, today = baghdadToday()): Promise<Map<number, LateCount>> {
  const out = new Map<number, LateCount>();
  if (expertIds && expertIds.length === 0) return out;
  const ids = expertIds ? sql`AND wo.expert_user_id = ANY(${`{${expertIds.map(Number).join(",")}}`}::int[])` : sql``;
  const r = await tx.execute(sql`
    SELECT wo.expert_user_id AS e, COUNT(*)::int AS n,
           COUNT(*) FILTER (WHERE NULLIF(btrim(COALESCE(wo.hold_reason_code, '')), '') IS NOT NULL)::int AS excused
      FROM prosthetic_work_orders wo
     WHERE wo.status NOT IN ('completed', 'cancelled')
       AND wo.expected_delivery_date IS NOT NULL
       AND wo.expected_delivery_date < ${today}::date
       AND ${belongsToActivePatientSql("wo")}
       AND NOT EXISTS (SELECT 1 FROM expert_late_cap_requests x
                        WHERE x.work_order_id = wo.id AND x.kind = 'exclude' AND x.status = 'approved')
       ${ids}
     GROUP BY wo.expert_user_id`);
  for (const row of r.rows as any[]) out.set(Number(row.e), { total: Number(row.n), excused: Number(row.excused) });
  return out;
}

export async function lateCountOf(expertUserId: number, tx: any = db): Promise<LateCount> {
  return (await lateCountsTx(tx, [expertUserId])).get(expertUserId) ?? { total: 0, excused: 0 };
}

/** قائمةُ الخبراء لكلّ نافذة اختيار — بعدّاد كلٍّ منهم. */
export async function withLateCounts<T extends { id: number }>(experts: T[]): Promise<Array<T & { lateCount: number; overCap: boolean }>> {
  const counts = await lateCountsTx(db, experts.map((e) => Number(e.id)));
  return experts.map((e) => {
    const n = counts.get(Number(e.id))?.total ?? 0;
    return { ...e, lateCount: n, overCap: overLateCap(n) };
  });
}

// ══ الإسنادُ فوق الحدّ ═════════════════════════════════════════════════════════════════════════════
async function lapsePendingTx(tx: any, orderId: number, kind: "assign" | "exclude", note: string): Promise<void> {
  await tx.execute(sql`UPDATE expert_late_cap_requests
       SET status = 'lapsed', decided_at = now(), decision_note = ${note}
     WHERE work_order_id = ${orderId} AND kind = ${kind} AND status = 'pending'`);
}

/**
 * **بعد كلّ إسناد** — يُنادى داخل معاملة الإسناد نفسِها، **قبل** تنبيه الخبير (فالتنبيهُ يقرأ الحجزَ ويسكت).
 * يُرجع `true` حين حُجز الأمرُ للاعتماد.
 */
export async function holdAssignmentIfOverCapTx(tx: any, p: {
  orderId: number; expertUserId: number; previousExpertUserId: number | null; actorUserId: number | null;
}): Promise<boolean> {
  //  إسنادٌ جديد يُسقط طلباً معلَّقاً سبقه على الأمر نفسِه — القرارُ يكون على الخبير الحاليّ وحده.
  await lapsePendingTx(tx, p.orderId, "assign", "تغيّر خبير الأمر قبل القرار");
  if (await actorIsAdmin(tx, p.actorUserId)) return false;
  const count = await lateCountOf(p.expertUserId, tx);
  if (!overLateCap(count.total)) return false;
  const or = await tx.execute(sql`SELECT patient_id, branch_id, current_stage FROM prosthetic_work_orders WHERE id = ${p.orderId}`);
  const o = or.rows[0] as any;
  if (!o) return false;
  const name = actorName() ?? await userName(tx, p.actorUserId);
  const expertName = await userName(tx, p.expertUserId);
  await tx.execute(sql`INSERT INTO expert_late_cap_requests
      (kind, work_order_id, branch_id, expert_user_id, previous_expert_user_id, late_count, requested_by, requested_by_name)
    VALUES ('assign', ${p.orderId}, ${o.branch_id}, ${p.expertUserId}, ${p.previousExpertUserId}, ${count.total},
            ${p.actorUserId}, ${name})`);
  await tx.execute(sql`INSERT INTO prosthetic_work_history (work_order_id, action_type, from_stage, to_stage, notes, performed_by)
    VALUES (${p.orderId}, 'late_cap_hold', ${o.current_stage}, ${o.current_stage},
            ${`عند ${expertName} ${count.total} مرضى متأخرين — الإسنادُ ينتظر اعتماد د. ياسر، ولا يصل الخبيرَ قبله`}, ${p.actorUserId})`);
  await notifyLateCapPending(tx, {
    kind: "assign", orderId: p.orderId, patientId: Number(o.patient_id), branchId: Number(o.branch_id),
    expertName, lateCount: count.total, actorName: name, actorUserId: p.actorUserId,
  });
  const ctx = als.getStore();
  if (ctx) ctx.held.push({ orderId: p.orderId, expertName, lateCount: count.total });
  return true;
}

export async function isHeldForLateCap(orderId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT 1 FROM expert_late_cap_requests
     WHERE work_order_id = ${orderId} AND kind = 'assign' AND status = 'pending' LIMIT 1`);
  return r.rows.length > 0;
}

async function claimPendingTx(tx: any, id: number) {
  const r = await tx.execute(sql`SELECT * FROM expert_late_cap_requests WHERE id = ${id} FOR UPDATE`);
  const row = r.rows[0] as any;
  if (!row) throw new LateCapError("الطلب غير موجود", 404);
  if (row.status !== "pending") throw new LateCapError("الطلب ليس معلَّقاً — حُسم من قبل");
  const or = await tx.execute(sql`SELECT * FROM prosthetic_work_orders WHERE id = ${row.work_order_id} FOR UPDATE`);
  return { row, order: or.rows[0] as any };
}

const closed = (o: any) => !o || o.status === "completed" || o.status === "cancelled";

async function decideTx(tx: any, id: number, status: string, p: { userId: number | null; userName: string | null; note: string | null; replacement?: number | null }) {
  await tx.execute(sql`UPDATE expert_late_cap_requests
       SET status = ${status}, decided_by = ${p.userId}, decided_by_name = ${p.userName}, decided_at = now(),
           decision_note = ${p.note}, replacement_expert_user_id = ${p.replacement ?? null}
     WHERE id = ${id}`);
}

export type Decision = { userId: number | null; userName: string | null; note: string | null };

/** نتيجةُ القرار — `lapsed` حين سُلِّم الأمرُ أو أُلغي أو تغيّر خبيرُه قبل القرار (يُسجَّل ساقطاً ولا شيءَ آخر). */
export interface DecisionResult { status: "approved" | "rejected" | "lapsed"; orderId: number; branchId: number; patientId: number; }

export async function approveLateCap(id: number, p: Decision): Promise<DecisionResult> {
  return await db.transaction(async (tx) => {
    const { row, order } = await claimPendingTx(tx, id);
    const base = { orderId: Number(row.work_order_id), branchId: Number(order?.branch_id ?? row.branch_id), patientId: Number(order?.patient_id ?? 0) };
    const stale = row.kind === "assign" ? (closed(order) || Number(order.expert_user_id) !== Number(row.expert_user_id)) : closed(order);
    if (stale) {
      await decideTx(tx, id, "lapsed", { ...p, note: p.note ?? "الأمر سُلِّم أو أُلغي أو تغيّر خبيره قبل القرار" });
      return { status: "lapsed", ...base };
    }
    await decideTx(tx, id, "approved", p);
    const action = row.kind === "assign" ? "late_cap_approved" : "late_exclusion_approved";
    const expertName = await userName(tx, row.expert_user_id);
    const notes = row.kind === "assign"
      ? `اعتمد ${p.userName ?? "د. ياسر"} إسنادَ الأمر إلى ${expertName} رغم ${row.late_count} متأخرين — وصل الأمرُ الخبير${p.note ? ` — ${p.note}` : ""}`
      : `اعتمد ${p.userName ?? "د. ياسر"} إخراجَ الحالة من عدّاد ${expertName} — تبقى بموعدها وتذكيرها — السبب: ${row.reason}${p.note ? ` — ${p.note}` : ""}`;
    await tx.execute(sql`INSERT INTO prosthetic_work_history (work_order_id, action_type, from_stage, to_stage, notes, performed_by)
      VALUES (${row.work_order_id}, ${action}, ${order.current_stage}, ${order.current_stage}, ${notes}, ${p.userId})`);
    if (row.kind === "assign") {
      //  الآن يصل الخبيرَ تنبيهُ «أمرٌ مُسند إليك» — والحجزُ قد زال.
      await notifyOrderAssigned(tx, {
        orderId: Number(order.id), patientId: Number(order.patient_id), branchId: Number(order.branch_id),
        expertUserId: Number(row.expert_user_id), purpose: order.purpose, serviceType: order.service_type, actorUserId: p.userId,
      });
    }
    await notifyLateCapDecided(tx, {
      kind: row.kind, approved: true, orderId: Number(order.id), patientId: Number(order.patient_id), branchId: Number(order.branch_id),
      requesterUserId: row.requested_by == null ? null : Number(row.requested_by), actorUserId: p.userId, note: p.note,
    });
    return { status: "approved", ...base };
  });
}

/** الرفضُ — للإسناد: يُسند الأمرُ إلى البديل الذي يختاره المالك (إلزاميّ)؛ وللإخراج: تبقى الحالةُ في العدّاد. */
export async function rejectLateCap(id: number, p: Decision & { replacementExpertUserId?: number | null }): Promise<DecisionResult> {
  return await db.transaction(async (tx) => {
    const { row, order } = await claimPendingTx(tx, id);
    const base = { orderId: Number(row.work_order_id), branchId: Number(order?.branch_id ?? row.branch_id), patientId: Number(order?.patient_id ?? 0) };
    const stale = row.kind === "assign" ? (closed(order) || Number(order.expert_user_id) !== Number(row.expert_user_id)) : closed(order);
    if (stale) {
      await decideTx(tx, id, "lapsed", { ...p, note: p.note ?? "الأمر سُلِّم أو أُلغي أو تغيّر خبيره قبل القرار" });
      return { status: "lapsed", ...base };
    }
    if (row.kind === "exclude") {
      await decideTx(tx, id, "rejected", p);
      await tx.execute(sql`INSERT INTO prosthetic_work_history (work_order_id, action_type, from_stage, to_stage, notes, performed_by)
        VALUES (${row.work_order_id}, 'late_exclusion_rejected', ${order.current_stage}, ${order.current_stage},
                ${`رفض ${p.userName ?? "د. ياسر"} إخراجَ الحالة من العدّاد — تبقى محسوبة${p.note ? ` — ${p.note}` : ""}`}, ${p.userId})`);
      await notifyLateCapDecided(tx, {
        kind: "exclude", approved: false, orderId: Number(order.id), patientId: Number(order.patient_id), branchId: Number(order.branch_id),
        requesterUserId: row.requested_by == null ? null : Number(row.requested_by), actorUserId: p.userId, note: p.note,
      });
      return { status: "rejected", ...base };
    }
    const rep = Number(p.replacementExpertUserId);
    if (!Number.isInteger(rep) || rep <= 0) throw new LateCapError("اختر الخبير البديل الذي يُسند إليه الأمر", 400);
    if (rep === Number(row.expert_user_id)) throw new LateCapError("الخبير البديل هو نفسُه — اضغط «اعتماد» بدل الرفض", 400);
    const v = await validateExpertForBranchTx(tx, rep, Number(order.branch_id));
    if (!v.ok) throw new LateCapError(v.reason, 400);
    await decideTx(tx, id, "rejected", { ...p, replacement: rep });
    const oldName = await userName(tx, row.expert_user_id);
    const newName = await userName(tx, rep);
    await tx.execute(sql`UPDATE prosthetic_work_orders SET expert_user_id = ${rep}, updated_at = now() WHERE id = ${order.id}`);
    await tx.execute(sql`INSERT INTO prosthetic_work_history (work_order_id, action_type, from_stage, to_stage, notes, performed_by)
      VALUES (${order.id}, 'late_cap_rejected', ${order.current_stage}, ${order.current_stage},
              ${`رفض ${p.userName ?? "د. ياسر"} إسنادَ الأمر إلى ${oldName} (${row.late_count} متأخرين) وأسنده إلى ${newName}${p.note ? ` — ${p.note}` : ""}`}, ${p.userId})`);
    //  §4.ju — المستلمُ بالمعرّف، والمُرسِلُ فارغ: المحجوزُ لم يستلم الأمرَ قطّ، فلا «حُوِّل منك» عنده.
    await tx.execute(sql`INSERT INTO prosthetic_work_history (work_order_id, action_type, from_stage, to_stage, notes, performed_by, to_expert_user_id)
      VALUES (${order.id}, 'reassigned', ${order.current_stage}, ${order.current_stage},
              ${`تحويل من الخبير ${oldName} إلى ${newName} — السبب: رفض الإسناد فوق حدّ المتأخرين`}, ${p.userId}, ${rep})`);
    await notifyOrderAssigned(tx, {
      orderId: Number(order.id), patientId: Number(order.patient_id), branchId: Number(order.branch_id),
      expertUserId: rep, purpose: order.purpose, serviceType: order.service_type, actorUserId: p.userId,
    });
    await notifyLateCapDecided(tx, {
      kind: "assign", approved: false, orderId: Number(order.id), patientId: Number(order.patient_id), branchId: Number(order.branch_id),
      requesterUserId: row.requested_by == null ? null : Number(row.requested_by), actorUserId: p.userId, note: p.note, replacementName: newName,
    });
    return { status: "rejected", ...base };
  });
}

// ══ إخراجُ حالةٍ من العدّاد ═══════════════════════════════════════════════════════════════════════
/** طلبُ الخبير — للأمر المسند إليه، المفتوح، الذي فات موعدُه. والمسؤولُ يُخرجها مباشرةً بلا طلب. */
export async function requestExclusion(p: {
  orderId: number; userId: number; reason: string; isAdmin: boolean; userName: string | null;
}): Promise<{ id: number; status: "pending" | "approved" }> {
  return await db.transaction(async (tx) => {
    const or = await tx.execute(sql`SELECT * FROM prosthetic_work_orders WHERE id = ${p.orderId} FOR UPDATE`);
    const o = or.rows[0] as any;
    if (!o) throw new LateCapError("الأمر غير موجود", 404);
    if (!p.isAdmin && Number(o.expert_user_id) !== p.userId) throw new LateCapError("الأمر ليس مسنداً إليك", 403);
    if (closed(o)) throw new LateCapError("الأمر سُلِّم أو أُلغي — لا عدّادَ عليه");
    const due = o.expected_delivery_date ? String(o.expected_delivery_date instanceof Date
      ? o.expected_delivery_date.toISOString() : o.expected_delivery_date).slice(0, 10) : null;
    if (!due || due >= baghdadToday()) throw new LateCapError("الحالة ليست متأخرة — لم يفت موعدُ تسليمها");
    const ex = await tx.execute(sql`SELECT status FROM expert_late_cap_requests
       WHERE work_order_id = ${o.id} AND kind = 'exclude' AND status IN ('pending', 'approved') LIMIT 1`);
    const st = (ex.rows[0] as any)?.status;
    if (st === "approved") throw new LateCapError("الحالة خارج العدّاد أصلاً");
    if (st === "pending") throw new LateCapError("طلبُ إخراجها ينتظر اعتماد د. ياسر — لا حاجة لإرساله ثانيةً");
    const count = await lateCountOf(Number(o.expert_user_id), tx);
    const status = p.isAdmin ? "approved" : "pending";
    const ins = await tx.execute(sql`INSERT INTO expert_late_cap_requests
        (kind, work_order_id, branch_id, expert_user_id, late_count, reason, status, requested_by, requested_by_name,
         decided_by, decided_by_name, decided_at)
      VALUES ('exclude', ${o.id}, ${o.branch_id}, ${o.expert_user_id}, ${count.total}, ${p.reason}, ${status},
              ${p.userId}, ${p.userName},
              ${p.isAdmin ? p.userId : null}, ${p.isAdmin ? p.userName : null}, ${p.isAdmin ? sql`now()` : null})
      RETURNING id`);
    const id = Number((ins.rows[0] as any).id);
    await tx.execute(sql`INSERT INTO prosthetic_work_history (work_order_id, action_type, from_stage, to_stage, notes, performed_by)
      VALUES (${o.id}, ${p.isAdmin ? "late_exclusion_approved" : "late_exclusion_request"}, ${o.current_stage}, ${o.current_stage},
              ${p.isAdmin ? `أخرج ${p.userName ?? "المسؤول"} الحالةَ من عدّاد المتأخرين — السبب: ${p.reason}`
                : `طلب إخراج الحالة من عدّاد المتأخرين (بانتظار اعتماد د. ياسر) — السبب: ${p.reason}`}, ${p.userId})`);
    if (!p.isAdmin) {
      await notifyLateCapPending(tx, {
        kind: "exclude", orderId: Number(o.id), patientId: Number(o.patient_id), branchId: Number(o.branch_id),
        expertName: await userName(tx, o.expert_user_id), lateCount: count.total, reason: p.reason,
        actorName: p.userName, actorUserId: p.userId,
      });
    }
    return { id, status };
  });
}

// ══ القوائم ═══════════════════════════════════════════════════════════════════════════════════════
export async function listLateCapRequests(p: {
  status?: string | null; kind?: string | null; id?: number | null; requestedBy?: number | null; limit?: number;
}): Promise<any[]> {
  const r = await db.execute(sql`
    SELECT r.*, wo.patient_id, wo.current_stage, wo.status AS order_status, wo.expected_delivery_date,
           wo.expert_user_id AS order_expert_user_id, wo.hold_reason_code,
           p.name AS patient_name, p.patient_code, b.name AS branch_name,
           e.display_name AS expert_name, pe.display_name AS previous_expert_name, re.display_name AS replacement_expert_name,
           pde.requested_item, pde.extra_components, pde.sequence_number, wo.service_type
      FROM expert_late_cap_requests r
      JOIN prosthetic_work_orders wo ON wo.id = r.work_order_id
      JOIN patients p ON p.id = wo.patient_id
      LEFT JOIN branches b ON b.id = wo.branch_id
      LEFT JOIN system_users e ON e.id = r.expert_user_id
      LEFT JOIN system_users pe ON pe.id = r.previous_expert_user_id
      LEFT JOIN system_users re ON re.id = r.replacement_expert_user_id
      LEFT JOIN patient_device_episodes pde ON pde.id = wo.device_episode_id
     WHERE (${p.status ?? null}::text IS NULL OR r.status = ${p.status ?? null}::text)
       AND (${p.kind ?? null}::text IS NULL OR r.kind = ${p.kind ?? null}::text)
       AND (${p.id ?? null}::int IS NULL OR r.id = ${p.id ?? null}::int)
       AND (${p.requestedBy ?? null}::int IS NULL OR r.requested_by = ${p.requestedBy ?? null}::int)
     ORDER BY (r.status = 'pending') DESC, r.requested_at DESC, r.id DESC
     LIMIT ${p.limit ?? 200}`);
  return r.rows as any[];
}

export async function pendingLateCapCount(): Promise<number> {
  const r = await db.execute(sql`SELECT COUNT(*)::int AS n FROM expert_late_cap_requests WHERE status = 'pending'`);
  return Number((r.rows[0] as any)?.n ?? 0);
}

// ══ نافذةُ مدير الفرع الأسبوعية ═══════════════════════════════════════════════════════════════════
/** الحالاتُ المستثناة المفتوحة في فروع المدير التي حان أن يُشار عليها. */
export async function dueExclusionAcks(userId: number, branchIds: number[], now: Date = new Date()): Promise<any[]> {
  if (branchIds.length === 0) return [];
  const r = await db.execute(sql`
    SELECT r.id, r.work_order_id, r.reason, r.decided_at, r.decided_by_name, r.branch_id,
           wo.expected_delivery_date, wo.patient_id, wo.hold_reason_code,
           p.name AS patient_name, p.patient_code, b.name AS branch_name, e.display_name AS expert_name,
           (SELECT MAX(a.acked_at) FROM expert_late_exclusion_acks a WHERE a.request_id = r.id AND a.user_id = ${userId}) AS last_ack_at
      FROM expert_late_cap_requests r
      JOIN prosthetic_work_orders wo ON wo.id = r.work_order_id
      JOIN patients p ON p.id = wo.patient_id
      LEFT JOIN branches b ON b.id = wo.branch_id
      LEFT JOIN system_users e ON e.id = wo.expert_user_id
     WHERE r.kind = 'exclude' AND r.status = 'approved' AND r.decided_at IS NOT NULL
       AND wo.status NOT IN ('completed', 'cancelled')
       AND p.deleted_at IS NULL
       AND wo.branch_id = ANY(${`{${branchIds.map(Number).join(",")}}`}::int[])
     ORDER BY r.decided_at ASC, r.id ASC`);
  return (r.rows as any[]).filter((row) => exclusionAckDue({ approvedAt: row.decided_at, lastAckAt: row.last_ack_at }, now));
}

/** إشارةُ «سأحلّ الأمر» — على كلّ حالةٍ حانت وحدها، وما لم يحن أو لم يكن في فروعه يُردّ. */
export async function ackExclusions(p: { userId: number; userName: string | null; branchIds: number[]; requestIds: number[] }): Promise<number> {
  const due = await dueExclusionAcks(p.userId, p.branchIds);
  const dueIds = new Set(due.map((d) => Number(d.id)));
  const want = Array.from(new Set(p.requestIds.map(Number)));
  if (want.length === 0 || want.some((id) => !dueIds.has(id))) {
    throw new LateCapError("أشِّر على كلّ الحالات المعروضة ثمّ اضغط «استمرار»", 400);
  }
  if (due.some((d) => !want.includes(Number(d.id)))) {
    throw new LateCapError("بقيت حالاتٌ لم تؤشّر عليها — أشِّر على كلّ حالة «سأحلّ الأمر»", 400);
  }
  await db.transaction(async (tx) => {
    for (const id of want) {
      await tx.execute(sql`INSERT INTO expert_late_exclusion_acks (request_id, user_id, user_name) VALUES (${id}, ${p.userId}, ${p.userName})`);
    }
  });
  return want.length;
}
