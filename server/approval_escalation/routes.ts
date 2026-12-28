// **الطلباتُ الماليّة المحوَّلة إلى مدير الفرع** (§4.jy) — القراءةُ وإعدادُ المالك. والقرارُ نفسُه من أبواب كلّ نوعٍ القائمة بحارسها
// `escalationAuthority` (فلا كاتبَ ثانٍ ينحرف).
import { isSupervisorManager } from "@shared/supervisor_approval";
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { isBranchManagerSession, readEscalationSettings } from "./authority";
import { describeRequests, activeManagers, managersFor } from "./store";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { refundDecisionContext } from "../patient_refunds/routes";
import { reserveBalance } from "../reserve_withdrawals/store";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  ESCALATION_KINDS, ESCALATION_KIND_LABELS, ESCALATION_SETTINGS_KEY, ESCALATION_TABLES, ESCALATION_WAIT_MAX, ESCALATION_WAIT_MIN,
  escalationBranchEnabled, escalationDecisionPath, escalationNoteKey, normalizeEscalationSettings, type EscalationKind,
} from "@shared/approval_escalation";

/** الأيّامُ التي يبقى فيها الطلبُ المُغلق ظاهراً بمن قرّره. */
const CLOSED_VISIBLE_DAYS = 3;

interface Viewer { admin: boolean; userId: number | null; branches: number[] | null }

function viewerOf(req: any): Viewer | null {
  const s = getSession(req) as any;
  if (s?.isAdmin) return { admin: true, userId: s.userId ?? null, branches: null };
  if (!isBranchManagerSession(s)) return null;
  return { admin: false, userId: s.userId ?? null, branches: accessibleBranchesFor(req) ?? [] };
}

/** صفوفُ التحويل التي يراها السائل: المفتوحةُ (وللمدير ما يقرّره هو) والمُغلقةُ قريباً. */
async function rowsFor(v: Viewer) {
  const settings = await readEscalationSettings();
  const r = await db.execute(sql`
    SELECT e.*, b.name AS branch_name, u.role, u.extra_roles, u.can_supervise_physio FROM approval_escalations e
      LEFT JOIN branches b ON b.id = e.branch_id
      LEFT JOIN system_users u ON u.id = e.requested_by
     WHERE (e.closed_at IS NULL OR e.closed_at >= now() - make_interval(days => ${CLOSED_VISIBLE_DAYS}))
       ${v.branches ? sql`AND e.branch_id = ANY(${`{${v.branches.join(",")}}`}::int[])` : sql``}
     ORDER BY (e.closed_at IS NULL) DESC, e.escalated_at DESC
     LIMIT 300`);
  const rows = (r.rows as any[]).filter((e) => {
    if (v.admin) return true;
    if (e.requested_by != null && Number(e.requested_by) === Number(v.userId)) return false;
    //  §4.kk — طلبُ المشرف العام للمسؤول وحده: ما تحوّل منه قبل هذا القرار يغيب عن المدراء ما دام مفتوحاً.
    if (e.closed_at == null && isSupervisorManager(e)) return false;
    //  الفرعُ المطفأ: المفتوحُ يعود للمسؤول وحده فيغيب؛ والمُغلقُ يبقى ظاهراً بقراره.
    return e.closed_at != null || escalationBranchEnabled(settings, Number(e.branch_id));
  });
  //  حالُ الطلب نفسِه الآن — فالمُقرَّرُ قبل أن تُغلقه الدورةُ لا يظهر مفتوحاً.
  const live = new Map<string, any>();
  for (const kind of ESCALATION_KINDS) {
    const ids = rows.filter((e) => e.kind === kind).map((e) => Number(e.request_id));
    if (ids.length === 0) continue;
    const q = await db.execute(sql`SELECT id, status, decided_by_name, decided_at FROM ${sql.raw(ESCALATION_TABLES[kind])}
      WHERE id IN (${sql.join(ids.map((n) => sql`${n}`), sql`, `)})`);
    for (const x of q.rows as any[]) live.set(`${kind}:${x.id}`, x);
  }
  return { rows, live, settings };
}

export function registerApprovalEscalationRoutes(app: Express, isAuthenticated: any) {
  app.get("/api/approval-escalations", isAuthenticated, async (req: any, res) => {
    const v = viewerOf(req);
    if (!v) return res.status(403).json({ error: "الطلباتُ المحوَّلة لمدراء الفروع والمسؤول" });
    try {
      const { rows, live, settings } = await rowsFor(v);
      const described = new Map<string, any>();
      for (const kind of ESCALATION_KINDS) {
        const m = await describeRequests(kind, rows.filter((e) => e.kind === kind).map((e) => Number(e.request_id)));
        m.forEach((val, id) => described.set(`${kind}:${id}`, val));
      }
      const names = new Map<number, string>();
      const allIds = Array.from(new Set(rows.flatMap((e) => (Array.isArray(e.manager_user_ids) ? e.manager_user_ids : []).map(Number))));
      if (allIds.length) {
        const u = await db.execute(sql`SELECT id, display_name FROM system_users WHERE id IN (${sql.join(allIds.map((n) => sql`${n}`), sql`, `)})`);
        for (const x of u.rows as any[]) names.set(Number(x.id), x.display_name ?? "");
      }
      const items = [];
      for (const e of rows) {
        const kind = e.kind as EscalationKind;
        const id = Number(e.request_id);
        const req_ = live.get(`${kind}:${id}`);
        const d = described.get(`${kind}:${id}`);
        const open = req_?.status === "pending" && e.closed_at == null;
        const decision = open ? null : (e.decision ?? (req_?.status === "approved" ? "approved" : "rejected"));
        //  §4.kb — رصيدُ القاصة الآن لطلب السحب المفتوح: المديرُ يرى نافذةَ «بالسالب» قبل الاعتماد كالمسؤول.
        const rr = open && kind === "reserve" ? d?.reserveRef : null;
        const reserveNow = rr ? await reserveBalance(rr.branchId, rr.book as any, rr.reserve as any, baghdadTodayYmd()) : null;
        const hospital = open && kind === "refund" && d?.caseId ? await refundDecisionContext(d.branchName, d.caseId, d.refundReasonCode) : null;
        items.push({
          kind, kindLabel: ESCALATION_KIND_LABELS[kind], requestId: id, branchId: Number(e.branch_id), branchName: e.branch_name ?? null,
          requestedAt: e.requested_at, escalatedAt: e.escalated_at, remindedAt: e.reminded_at,
          managerNames: (Array.isArray(e.manager_user_ids) ? e.manager_user_ids : []).map((n: number) => names.get(Number(n))).filter(Boolean),
          title: d?.title ?? ESCALATION_KIND_LABELS[kind], patientId: d?.patientId ?? null, patientName: d?.patientName ?? null,
          patientCode: d?.patientCode ?? null, lines: d?.lines ?? [], reason: d?.reason ?? null, requestedByName: d?.requestedByName ?? null,
          warning: d?.warning ?? null,
          reserve: rr && reserveNow != null ? { boxLabel: (d?.title ?? "").replace(/^سحب من /, ""), balance: reserveNow, amount: d?.amount ?? 0 } : null,
          open, decision, decidedByName: open ? null : (e.decided_by_name ?? req_?.decided_by_name ?? null),
          closedAt: open ? null : (e.closed_at ?? req_?.decided_at ?? null), delegated: Boolean(e.delegated),
          branchEnabled: escalationBranchEnabled(settings, Number(e.branch_id)),
          askHospital: hospital?.askHospital ?? false, suggestDeduct: hospital?.suggestDeduct ?? null,
          //  للاسترجاع: قرارُ «تخفيض كلفة الحالة» كنافذة المسؤول — يُرسَل دائماً فلا يقع الافتراضُ صامتاً.
          refund: hospital ? {
            amount: d?.amount ?? 0, caseCost: hospital.caseCost, caseType: hospital.caseType,
            hospitalCustody: hospital.hospitalCustody, suggestReduceCost: hospital.suggestReduceCost,
          } : null,
          approvePath: escalationDecisionPath(kind, id, "approve"), rejectPath: escalationDecisionPath(kind, id, "reject"),
          noteKey: escalationNoteKey(kind),
          //  الرفضُ بسببٍ يصل الطالبَ لهذه الأنواع (حارسُ أبوابها).
          rejectNeedsNote: kind === "reserve" || kind === "refund" || kind === "hospital",
        });
      }
      res.json({ waitMinutes: settings.waitMinutes, items });
    } catch (err) {
      console.error("[approval-escalation] list failed:", err);
      res.status(500).json({ error: "تعذّر جلب الطلبات المحوَّلة — أعد المحاولة." });
    }
  });

  // ══ إعدادُ المالك ══════════════════════════════════════════════════════════════════════════════════════════
  app.get("/api/admin/settings/approval-escalation", isAuthenticated, async (req: any, res) => {
    const s = getSession(req) as any;
    if (!s?.isAdmin) return res.status(403).json({ error: "للمسؤول وحده" });
    const settings = await readEscalationSettings();
    const b = await db.execute(sql`SELECT id, name, temporarily_closed FROM branches ORDER BY id`);
    const managers = await activeManagers();
    const list = sortBranchesForDisplay((b.rows as any[]).map((x) => ({
      id: Number(x.id), name: String(x.name), temporarilyClosed: Boolean(x.temporarily_closed),
    })));
    res.json({
      waitMinutes: settings.waitMinutes, since: settings.since, disabledBranchIds: settings.disabledBranchIds,
      branches: list.map((x) => ({
        id: x.id, name: x.name, enabled: escalationBranchEnabled(settings, x.id),
        managerNames: managersFor(managers, x.id, null).map((m) => m.name ?? `#${m.id}`),
      })),
    });
  });

  app.put("/api/admin/settings/approval-escalation", isAuthenticated, async (req: any, res) => {
    const s = getSession(req) as any;
    if (!s?.isAdmin) return res.status(403).json({ error: "للمسؤول وحده" });
    const w = Number(req.body?.waitMinutes);
    if (!Number.isInteger(w) || w < ESCALATION_WAIT_MIN || w > ESCALATION_WAIT_MAX) {
      return res.status(400).json({ error: `المهلةُ بالدقائق بين ${ESCALATION_WAIT_MIN} و${ESCALATION_WAIT_MAX}` });
    }
    const before = await readEscalationSettings();
    const next = normalizeEscalationSettings({
      waitMinutes: w,
      disabledBranchIds: Array.isArray(req.body?.disabledBranchIds) ? req.body.disabledBranchIds : before.disabledBranchIds,
      since: before.since ?? new Date().toISOString(),
    });
    await db.execute(sql`
      INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${ESCALATION_SETTINGS_KEY}, ${JSON.stringify(next)}, now())
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()`);
    await logAudit({
      entityType: "system_setting", entityId: 0, action: "update", userId: s.userId ?? null, userName: s.displayName ?? null,
      ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
      oldValues: { key: ESCALATION_SETTINGS_KEY, ...before }, newValues: { key: ESCALATION_SETTINGS_KEY, ...next },
      notes: "إعدادُ تحويل الاعتماد المتأخّر إلى مدير الفرع",
    });
    res.json(next);
  });
}

/** **رقمُ «طلبات محوّلة إليك» في الشريط** — لمدير الفرع وحده: المفتوحُ الذي يقرّره هو الآن. `null` لغيره. */
export async function approvalEscalationsBadge(req: any): Promise<number | null> {
  const v = viewerOf(req);
  if (!v || v.admin) return null;
  const { rows, live } = await rowsFor(v);
  return rows.filter((e) => e.closed_at == null && live.get(`${e.kind}:${e.request_id}`)?.status === "pending").length;
}
