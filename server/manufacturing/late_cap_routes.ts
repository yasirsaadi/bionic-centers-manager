// **نقاطُ سقف المتأخّرين** (§4.jt، ترحيل ٢٤٦) — الطلباتُ وقراراتُ المالك وعدّادُ الخبير ونافذةُ مدير الفرع الأسبوعية.
//
//  · `POST /api/manufacturing/orders/:id/late-exclusion` — الخبيرُ يطلب إخراج حالةٍ متأخرة من عدّاده بسببٍ تفصيليّ.
//  · `GET  /api/late-cap/requests` — المسؤولُ كلُّها، وغيرُه ما طلبه هو.
//  · `GET  /api/late-cap/pending-count` — رقمُ «طلبات التصحيح» للمسؤول.
//  · `POST /api/late-cap/:id/approve` · `/reject` — المسؤولُ وحده؛ ورفضُ الإسناد يحمل الخبيرَ البديل.
//  · `GET  /api/late-cap/me` — عدّادُ الخبير نفسِه.
//  · `GET|POST /api/late-cap/weekly-acks` — نافذةُ مدير الفرع الأسبوعية على الحالات المستثناة.
import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { hasRole, rolesOf } from "@shared/user_roles";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import { STAGE_LABELS } from "@shared/manufacturing";
import {
  LATE_CAP_LIMIT, LATE_CAP_KIND_LABELS, LATE_CAP_STATUS_LABELS, cleanExclusionReason, LATE_EXCLUSION_REASON_ERROR, overLateCap,
} from "@shared/late_cap";
import {
  LateCapError, approveLateCap, rejectLateCap, requestExclusion, listLateCapRequests, pendingLateCapCount,
  lateCountOf, dueExclusionAcks, ackExclusions,
} from "./late_cap";
import { EXPERT_ROLE, getRawOrder } from "./store";

type Req = any;

function sess(req: Req) {
  const s = (req.session as any)?.branchSession;
  return {
    userId: s?.userId as number | undefined,
    userName: (s?.displayName ?? null) as string | null,
    role: s?.role as string | undefined,
    roles: rolesOf(s),
    isAdmin: Boolean(s?.isAdmin),
    branchId: s?.branchId as number | undefined,
    accessible: Array.isArray(s?.accessibleBranches) ? (s.accessibleBranches as number[]) : [],
    permissions: s?.permissions ?? {},
  };
}
const worksAsExpert = (s: ReturnType<typeof sess>) => hasRole(s, EXPERT_ROLE) || Boolean(s.permissions?.canWorkAsExpert);

/** رقمُ «طلبات التصحيح» — للمسؤول وحده (`null` = ليس المسؤول). */
export async function lateCapBadge(req: Req): Promise<number | null> {
  if (!sess(req).isAdmin) return null;
  return await pendingLateCapCount();
}

function ymd(v: any): string | null {
  if (!v) return null;
  return (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
}

function present(r: any) {
  return {
    id: Number(r.id), kind: r.kind, kindLabel: LATE_CAP_KIND_LABELS[r.kind as "assign" | "exclude"] ?? r.kind,
    workOrderId: Number(r.work_order_id), patientId: Number(r.patient_id),
    patientName: r.patient_name, patientCode: r.patient_code, branchId: Number(r.branch_id), branchName: r.branch_name ?? null,
    deviceLabel: requestedItemLabel(r.requested_item, r.service_type, r.extra_components)
      + (r.sequence_number && Number(r.sequence_number) > 1 ? ` — الجهاز ${r.sequence_number}` : ""),
    stageLabel: STAGE_LABELS[r.current_stage] ?? r.current_stage, orderStatus: r.order_status,
    dueDate: ymd(r.expected_delivery_date), excused: Boolean(r.hold_reason_code && String(r.hold_reason_code).trim()),
    expertUserId: Number(r.expert_user_id), expertName: r.expert_name ?? null,
    previousExpertName: r.previous_expert_name ?? null,
    orderExpertChanged: r.order_expert_user_id != null && Number(r.order_expert_user_id) !== Number(r.expert_user_id),
    lateCount: Number(r.late_count ?? 0), reason: r.reason ?? null,
    status: r.status, statusLabel: LATE_CAP_STATUS_LABELS[r.status as keyof typeof LATE_CAP_STATUS_LABELS] ?? r.status,
    requestedByName: r.requested_by_name ?? null, requestedAt: r.requested_at,
    decidedByName: r.decided_by_name ?? null, decidedAt: r.decided_at ?? null, decisionNote: r.decision_note ?? null,
    replacementExpertName: r.replacement_expert_name ?? null,
  };
}

async function audit(req: Req, entityId: number, action: string, branchId: number, notes: string) {
  const s = sess(req);
  await logAudit({
    entityType: "expert_late_cap_request", entityId, action,
    userId: s.userId ?? null, userName: s.userName, branchId,
    ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null, notes,
  });
}

function fail(res: any, e: unknown, where: string, msg: string) {
  if (e instanceof LateCapError) return res.status(e.status).json({ error: e.message });
  console.error(`[late-cap] ${where} failed:`, e);
  res.status(500).json({ error: msg });
}

/** فروعُ مدير الفرع لنافذته — المديرُ غيرُ المسؤول وحده. */
function managerBranches(s: ReturnType<typeof sess>): number[] | null {
  if (s.isAdmin || !hasRole(s, "branch_manager") || !s.userId) return null;
  return s.accessible.length ? s.accessible : (s.branchId ? [s.branchId] : []);
}

export function registerLateCapRoutes(app: Express, isAuthenticated: any) {
  app.post("/api/manufacturing/orders/:id/late-exclusion", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    if (!s.userId || !(s.isAdmin || worksAsExpert(s))) return res.status(403).json({ error: "طلبُ الإخراج من العدّاد للخبير المسند إليه" });
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "معرّف غير صالح" });
    const reason = cleanExclusionReason(req.body?.reason);
    if (!reason) return res.status(400).json({ error: LATE_EXCLUSION_REASON_ERROR });
    try {
      const raw = await getRawOrder(id);
      if (!raw) return res.status(404).json({ error: "الأمر غير موجود" });
      const r = await requestExclusion({ orderId: id, userId: s.userId, reason, isAdmin: s.isAdmin, userName: s.userName });
      await audit(req, r.id, r.status === "approved" ? "approve" : "create", raw.branchId,
        `${r.status === "approved" ? "إخراج" : "طلب إخراج"} أمر التصنيع رقم ${id} من عدّاد المتأخرين — ${reason}`);
      res.json(present((await listLateCapRequests({ id: r.id, limit: 1 }))[0]));
    } catch (e) { fail(res, e, "exclusion", "تعذّر إرسال الطلب — لم يتغيّر شيء. أعد المحاولة."); }
  });

  app.get("/api/late-cap/requests", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    if (!s.userId) return res.status(403).json({ error: "غير مصرح" });
    const status = ["pending", "approved", "rejected", "lapsed"].includes(String(req.query.status)) ? String(req.query.status) : null;
    const kind = ["assign", "exclude"].includes(String(req.query.kind)) ? String(req.query.kind) : null;
    try {
      const rows = await listLateCapRequests({ status, kind, requestedBy: s.isAdmin ? null : s.userId, limit: 200 });
      res.json(rows.map(present));
    } catch (e) { fail(res, e, "list", "تعذّر تحميل طلبات سقف المتأخرين"); }
  });

  app.get("/api/late-cap/pending-count", isAuthenticated, async (req: Req, res) => {
    const n = await lateCapBadge(req).catch(() => null);
    if (n === null) return res.status(403).json({ error: "للمسؤول وحده" });
    res.json({ count: n });
  });

  app.get("/api/late-cap/me", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    if (!s.userId || !worksAsExpert(s)) return res.status(403).json({ error: "للخبير وحده" });
    try {
      const c = await lateCountOf(s.userId);
      res.json({ lateCount: c.total, excused: c.excused, limit: LATE_CAP_LIMIT, overCap: overLateCap(c.total) });
    } catch (e) { fail(res, e, "me", "تعذّر تحميل العدّاد"); }
  });

  const decisionNote = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : null;

  app.post("/api/late-cap/:id/approve", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    if (!s.isAdmin) return res.status(403).json({ error: "الاعتمادُ للمسؤول وحده" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "طلب غير صالح" });
    try {
      const r = await approveLateCap(id, { userId: s.userId ?? null, userName: s.userName, note: decisionNote(req.body?.note) });
      await audit(req, id, r.status === "approved" ? "approve" : "lapse", r.branchId,
        r.status === "approved" ? `اعتماد طلب سقف المتأخرين على أمر التصنيع رقم ${r.orderId}`
          : `سقط طلب سقف المتأخرين على أمر التصنيع رقم ${r.orderId} — تغيّر الأمر قبل القرار`);
      const row = (await listLateCapRequests({ id, limit: 1 }))[0];
      res.status(r.status === "lapsed" ? 409 : 200).json(r.status === "lapsed"
        ? { error: "تغيّر الأمر قبل القرار (سُلِّم أو أُلغي أو تغيّر خبيرُه) — سقط الطلب", request: present(row) }
        : present(row));
    } catch (e) { fail(res, e, "approve", "تعذّر الاعتماد — لم يتغيّر شيء. أعد المحاولة."); }
  });

  app.post("/api/late-cap/:id/reject", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    if (!s.isAdmin) return res.status(403).json({ error: "القرارُ للمسؤول وحده" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "طلب غير صالح" });
    const rep = req.body?.replacementExpertUserId;
    const replacementExpertUserId = rep == null || rep === "" ? null : Number(rep);
    if (replacementExpertUserId !== null && (!Number.isInteger(replacementExpertUserId) || replacementExpertUserId <= 0)) {
      return res.status(400).json({ error: "اختر الخبير البديل" });
    }
    try {
      const r = await rejectLateCap(id, { userId: s.userId ?? null, userName: s.userName, note: decisionNote(req.body?.note), replacementExpertUserId });
      const row = (await listLateCapRequests({ id, limit: 1 }))[0];
      await audit(req, id, r.status === "rejected" ? "reject" : "lapse", r.branchId,
        r.status === "rejected"
          ? `رفض طلب سقف المتأخرين على أمر التصنيع رقم ${r.orderId}${row?.replacement_expert_name ? ` — البديل: ${row.replacement_expert_name}` : ""}`
          : `سقط طلب سقف المتأخرين على أمر التصنيع رقم ${r.orderId} — تغيّر الأمر قبل القرار`);
      res.status(r.status === "lapsed" ? 409 : 200).json(r.status === "lapsed"
        ? { error: "تغيّر الأمر قبل القرار (سُلِّم أو أُلغي أو تغيّر خبيرُه) — سقط الطلب", request: present(row) }
        : present(row));
    } catch (e) { fail(res, e, "reject", "تعذّر الرفض — لم يتغيّر شيء. أعد المحاولة."); }
  });

  app.get("/api/late-cap/weekly-acks", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    const branches = managerBranches(s);
    if (!branches) return res.json({ items: [] });
    try {
      const due = await dueExclusionAcks(s.userId!, branches);
      res.json({
        items: due.map((d) => ({
          id: Number(d.id), workOrderId: Number(d.work_order_id), patientId: Number(d.patient_id),
          patientName: d.patient_name, patientCode: d.patient_code, branchName: d.branch_name ?? null,
          expertName: d.expert_name ?? null, dueDate: ymd(d.expected_delivery_date), reason: d.reason,
          approvedAt: d.decided_at, lastAckAt: d.last_ack_at ?? null,
        })),
      });
    } catch (e) { fail(res, e, "weekly-acks", "تعذّر تحميل الحالات"); }
  });

  app.post("/api/late-cap/weekly-acks", isAuthenticated, async (req: Req, res) => {
    const s = sess(req);
    const branches = managerBranches(s);
    if (!branches) return res.status(403).json({ error: "لمدير الفرع وحده" });
    const ids = Array.isArray(req.body?.requestIds) ? req.body.requestIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
    try {
      const n = await ackExclusions({ userId: s.userId!, userName: s.userName, branchIds: branches, requestIds: ids });
      await audit(req, ids[0] ?? 0, "acknowledge", s.branchId ?? branches[0] ?? 0,
        `أشّر مدير الفرع «سأحلّ الأمر» على ${n} حالة مستثناة من عدّاد المتأخرين (${ids.join("، ")})`);
      res.json({ ok: true, count: n });
    } catch (e) { fail(res, e, "weekly-acks ack", "تعذّر الحفظ — أعد المحاولة."); }
  });
}

