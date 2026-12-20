// «المسترجع للمرضى» (§4.kd) — `GET /api/reports/patient-refunds?from&to&branchId`.
//
// كلُّ صفٍّ سالب في `payments` (ما يقرؤه دفترُ القاصة «استرجاعاً») لمريضٍ غير محذوف، بيوم بغداد، في فرع الحركة،
// ومعه طلبُه إن كان (السببُ والتفصيلُ ومَن طلب ومَن اعتمد). قراءةٌ محضة.
//   • المسؤولُ: كلُّ الفروع أو فرعٌ يختاره.
//   • مديرُ الفرع بـ«عرض المدفوعات»: فروعُه وحدها (`accessibleBranchesFor`)، وفرعٌ خارجها ⟵ ٤٠٣.
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { accessibleBranchesFor, getSession } from "../sessions_module/permissions";
import { rangeSql } from "../patient_activity";
import { activePatientSql } from "../patients/active_patient";
import { sortByBranchDisplay } from "@shared/branch_order";
import {
  canViewRefundsReport, refundSourceOf, refundsRangeError, summarizeRefunds,
  type RefundReport, type RefundReportRow,
} from "@shared/refunds_report";
import { refundReasonLabel } from "@shared/patient_refunds";

export async function patientRefundsReport(p: { from: string; to: string; branchIds: number[] | null; branchId: number | null }): Promise<RefundReport> {
  const scope = p.branchIds;
  const scopeSql = scope === null ? sql`TRUE`
    : scope.length === 0 ? sql`FALSE`
    : sql`p.branch_id IN (${sql.join(scope.map((id) => sql`${id}`), sql`, `)})`;
  const r = await db.execute(sql`
    SELECT p.id AS payment_id, p.date AS at,
           to_char(p.date AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') AS day,
           p.branch_id, b.name AS branch_name, p.patient_id, pt.name AS patient_name, pt.patient_code,
           COALESCE(pc.case_type, rq.case_type) AS case_type, -p.amount AS amount, p.notes,
           rq.id AS request_id, rq.reason, rq.detail, rq.requested_by_name, rq.decided_by_name
      FROM payments p
      JOIN patients pt ON pt.id = p.patient_id
      LEFT JOIN branches b ON b.id = p.branch_id
      LEFT JOIN patient_cases pc ON pc.id = p.case_id
      LEFT JOIN patient_refund_requests rq ON rq.payment_id = p.id AND rq.status = 'approved'
     WHERE p.amount < 0
       AND ${activePatientSql("pt")}
       AND ${rangeSql("p.date", p.from, p.to, false)}
       AND (${p.branchId}::int IS NULL OR p.branch_id = ${p.branchId})
       AND ${scopeSql}
     ORDER BY p.date DESC, p.id DESC`);
  const rows: RefundReportRow[] = ((r as any).rows ?? []).map((x: any) => {
    const requestId = x.request_id == null ? null : Number(x.request_id);
    const source = refundSourceOf({ requestId, notes: x.notes ?? null });
    return {
      paymentId: Number(x.payment_id),
      at: x.at ? new Date(x.at).toISOString() : null,
      day: String(x.day),
      branchId: Number(x.branch_id),
      branchName: x.branch_name ?? null,
      patientId: Number(x.patient_id),
      patientName: x.patient_name ?? null,
      patientCode: x.patient_code ?? null,
      caseType: x.case_type ?? null,
      amount: Number(x.amount),
      source,
      requestId,
      reason: source === "request" ? refundReasonLabel(x.reason) : null,
      detail: source === "request" ? String(x.detail ?? "") : String(x.notes ?? ""),
      requestedBy: x.requested_by_name ?? null,
      decidedBy: x.decided_by_name ?? null,
    };
  });
  const sum = summarizeRefunds(rows);
  return {
    from: p.from, to: p.to, branchId: p.branchId, rows, ...sum,
    byBranch: sortByBranchDisplay(sum.byBranch, (b) => b.branchName),
  };
}

export function registerPatientRefundsReportRoutes(app: Express, isAuthenticated: any) {
  app.get("/api/reports/patient-refunds", isAuthenticated, async (req: any, res) => {
    try {
      const s = getSession(req);
      if (!canViewRefundsReport(s)) {
        return res.status(403).json({ message: "«المسترجع للمرضى» للمسؤول ولمدير الفرع الذي يرى المدفوعات" });
      }
      const from = String(req.query.from ?? "");
      const to = String(req.query.to ?? "");
      const err = refundsRangeError(from, to);
      if (err) return res.status(400).json({ message: err });
      const scope = accessibleBranchesFor(req);
      let branchId: number | null = null;
      const qb = req.query.branchId;
      if (qb !== undefined && qb !== "" && qb !== "all") {
        branchId = Number(qb);
        if (!Number.isInteger(branchId)) return res.status(400).json({ message: "معرف الفرع غير صالح" });
        if (scope !== null && !scope.includes(branchId)) return res.status(403).json({ message: "هذا الفرع خارج فروعك" });
      }
      res.json(await patientRefundsReport({ from, to, branchIds: scope, branchId }));
    } catch (e) {
      console.error("[refunds-report] failed:", e);
      res.status(500).json({ message: "تعذّر تحميل المسترجع للمرضى" });
    }
  });
}
