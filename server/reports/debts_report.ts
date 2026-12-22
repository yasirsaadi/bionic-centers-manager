// «المديونيات» (§4.kf) — `GET /api/accounting/debts-report?branchId&from&to`. قراءةٌ محضة.
//
// الرصيدُ من `storage.getPatientBranchBalances` نفسِها التي تحسب «الديون» وقائمةَ المدينين (§4.bc): دَينُ المريض على الفرع الذي قُيِّد فيه.
// وجلساتُ العلاج الطبيعي التي لم تُحضر خارج الدين (§4.kg). ومعه المتبقي في ملفّه كلِّه — ما تعرضه صفحةُ المريض — ليُرى الفرقُ حين يدفع في فرعٍ غير فرع الدين. والفترةُ على يوم بداية الدين
// (`debtSince`)، والمبلغُ دائماً ما عليه اليوم كاملاً فيطابق الملفّ.
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage, type PatientBranchBalance } from "../storage";
import { loadPhysioUnattended } from "../physio_debt";
import { owedOf } from "@shared/physio_unattended";
import { getSession } from "../sessions_module/permissions";
import {
  branchMoves, debtSince, debtsRangeError, sinceInRange, DEBTS_REPORT_API,
  type CostMove, type DebtBranchGroup, type DebtRow, type DebtsReport,
} from "@shared/debts_report";

export async function debtsReport(p: { branchId: number | null; from: string | null; to: string | null }): Promise<DebtsReport> {
  const branches = (await storage.getBranches()).filter((b) => p.branchId === null || b.id === p.branchId);
  const notDue = await loadPhysioUnattended();
  const files = await storage.getPatientBranchBalances(undefined, notDue);
  const fileOf = new Map(files.map((f) => [f.patientId, f]));

  const owing: { branchId: number; b: PatientBranchBalance }[] = [];
  for (const br of branches) {
    for (const b of await storage.getPatientBranchBalances(br.id, notDue)) if (b.cost - b.paid > 0) owing.push({ branchId: br.id, b });
  }
  const ids = Array.from(new Set(owing.map((o) => o.b.patientId)));

  const info = new Map<number, any>();
  const moves = new Map<number, CostMove[]>();
  if (ids.length) {
    const inIds = sql`IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`;
    const day = (col: string) => sql`to_char(${sql.raw(col)} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD')`;
    const pts = await db.execute(sql`
      SELECT p.id, p.name, p.patient_code, p.phone, p.branch_id, ${day("p.created_at")} AS day,
             COALESCE(p.total_cost, 0) - COALESCE((SELECT SUM(amount) FROM cost_entries c WHERE c.patient_id = p.id AND c.branch_id IS NOT NULL), 0) AS uncovered
        FROM patients p WHERE p.id ${inIds}`);
    for (const r of (pts as any).rows) {
      info.set(Number(r.id), r);
      //  ما لا يغطّيه الدفتر على فرع التسجيل بيوم التسجيل — كما يحسبه الرصيد.
      const u = Number(r.uncovered) || 0;
      moves.set(Number(r.id), u > 0 ? [{ id: 0, branchId: Number(r.branch_id), amount: u, source: "uncovered", episodeId: null, caseId: null, day: r.day }] : []);
    }
    const ce = await db.execute(sql`
      SELECT id, patient_id, branch_id, amount, source, device_episode_id, case_id, ${day("created_at")} AS day
        FROM cost_entries WHERE patient_id ${inIds} AND branch_id IS NOT NULL ORDER BY created_at, id`);
    for (const r of (ce as any).rows) {
      moves.get(Number(r.patient_id))?.push({
        id: Number(r.id), branchId: Number(r.branch_id), amount: Number(r.amount) || 0, source: String(r.source ?? ""),
        episodeId: r.device_episode_id == null ? null : Number(r.device_episode_id), caseId: r.case_id == null ? null : Number(r.case_id), day: r.day,
      });
    }
  }

  const groups: DebtBranchGroup[] = [];
  for (const br of branches) {
    const rows: DebtRow[] = [], idle: DebtRow[] = [];
    for (const { b } of owing.filter((o) => o.branchId === br.id)) {
      const pt = info.get(b.patientId);
      if (!pt) continue;
      const remaining = owedOf(b), u = notDue.get(b.patientId), file = fileOf.get(b.patientId);
      //  ما لم يُحضر يُطرح من أحدث كلف قسمه، فيبقى يومُ ما حضره.
      const mine = branchMoves(moves.get(b.patientId) ?? [], br.id);
      if (u && b.unattended > 0) mine.push({ id: 0, branchId: br.id, amount: -b.unattended, source: "unattended", episodeId: null, caseId: u.caseId, day: "" });
      const since = debtSince(mine, remaining);
      if (!sinceInRange(since, p.from, p.to)) continue;
      (remaining > 0 ? rows : idle).push({
        patientId: b.patientId, patientName: pt.name ?? "—", patientCode: pt.patient_code ?? null, phone: pt.phone ?? null,
        cost: b.cost, paid: b.paid, remaining, since, lastPaymentDate: b.lastPaymentDate ? new Date(b.lastPaymentDate).toISOString() : null,
        fileRemaining: file ? file.cost - file.paid : b.cost - b.paid, fileDebt: file ? owedOf(file) : remaining,
        unattended: b.unattended, sessionsUnknown: Boolean(u?.unknown) && remaining > 0,
        unattendedSessions: u && u.amount > 0 ? Math.ceil(u.sessions * b.unattended / u.amount) : 0,
      });
    }
    if (!rows.length && !idle.length) continue;
    idle.sort((x, y) => y.unattended - x.unattended || x.patientId - y.patientId);
    rows.sort((x, y) => y.remaining - x.remaining || x.patientId - y.patientId);
    groups.push({ branchId: br.id, branchName: br.name, count: rows.length, total: rows.reduce((s, r) => s + r.remaining, 0), rows, idle });
  }
  const waiting = groups.flatMap((g) => [...g.rows, ...g.idle]).filter((r) => r.unattended > 0);
  return {
    branchId: p.branchId, branchName: p.branchId === null ? null : branches[0]?.name ?? null, from: p.from, to: p.to, groups,
    patients: new Set(groups.flatMap((g) => g.rows.map((r) => r.patientId))).size,
    total: groups.reduce((s, g) => s + g.total, 0),
    filesTotal: p.branchId === null && !p.from && !p.to ? files.reduce((s, f) => s + Math.max(0, owedOf(f)), 0) : null,
    unattended: { patients: new Set(waiting.map((r) => r.patientId)).size, total: waiting.reduce((s, r) => s + r.unattended, 0) },
  };
}

export function registerDebtsReportRoutes(app: Express, isAuthenticated: any) {
  app.get(DEBTS_REPORT_API, isAuthenticated, async (req: any, res) => {
    try {
      const s = getSession(req) as any;
      if (!s?.isAdmin && !s?.permissions?.canManageAccounting) return res.status(403).json({ message: "المديونيات لمن يملك «إدارة المحاسبة»" });
      const from = String(req.query.from ?? ""), to = String(req.query.to ?? "");
      const err = debtsRangeError(from, to);
      if (err) return res.status(400).json({ message: err });
      //  غيرُ المسؤول على فرعه النشط وحده، مهما طلب؛ وبلا فرعٍ لا يرى شيئاً.
      const asked = s.isAdmin ? req.query.branchId : s.branchId;
      let branchId: number | null = null;
      if (asked !== undefined && asked !== null && asked !== "" && asked !== "all") {
        branchId = Number(asked);
        if (!Number.isInteger(branchId)) return res.status(400).json({ message: "معرف الفرع غير صالح" });
      }
      if (!s.isAdmin && !branchId) return res.status(403).json({ message: "لا فرعَ لهذا الحساب" });
      res.json(await debtsReport({ branchId, from: from || null, to: to || null }));
    } catch (e) {
      console.error("[debts-report] failed:", e);
      res.status(500).json({ message: "تعذّر تحميل المديونيات" });
    }
  });
}
