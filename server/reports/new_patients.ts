//  ══ «المرضى الجدد»: هل باشر كلٌّ منهم وكم دفع ومتى سُجّل (§4.kj — طلبُ المالك ٢٠٢٦-١٢-٢٧) ══
//
//  المجموعةُ شرطُ `operational_summary.newPatients` و`new_patients_report` بحرفه: فرعُ التسجيل، ويومُ بغداد، وبلا السلّة.
//  **والمباشرةُ لا تقرأ المال**: جلسةُ العلاج الطبيعيّ من `physioSessionsCte` (§4.kh)، والأجهزةُ ببيعٍ أو أمر عملٍ قائم (بندا «أ» و«ب» في أهليّة
//  البوابة، §4.id) مفصولَين بالقسم. **والمبلغُ لا يخرج لمن لا يملك «عرض المدفوعات»**.
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { accessibleBranchesFor, getSession } from "../sessions_module/permissions";
import { baghdadRangeBounds, branchScopeSql } from "../ai/tools/reports";
import { baghdadTodayYmd } from "@shared/visit_date";
import { branchDisplayRank, sortBranchesForDisplay, sortByBranchDisplay } from "@shared/branch_order";
import {
  NEW_PATIENT_DEPARTMENTS, NEW_PATIENTS_API, NEW_PATIENTS_RULE, countStarts, newPatientCounts, newPatientSources, newPatientsHeadline, parseNewPatientsQuery, shiftOfTime,
  sortNewPatients, type DepartmentStart, type NewPatientDepartment, type NewPatientRow, type NewPatientsQuery, type NewPatientsReport,
} from "@shared/new_patients";
import { patientSourceOf } from "@shared/patient_source";
import { physioSessionsOf } from "./paid_sessions";
import { loadPurchasedSessions, physioSessionsCte, ymd } from "./physio_dropouts";

const rowsOf = async (q: any): Promise<Record<string, any>[]> => ((await db.execute(q)) as any).rows ?? [];

export async function newPatientsReport(q: NewPatientsQuery, seesMoney: boolean, today = baghdadTodayYmd()): Promise<NewPatientsReport> {
  const { startTs, endExclusiveTs } = baghdadRangeBounds(q.from, q.to);
  const inDepartment = q.department === "all" ? sql`TRUE`
    : sql`EXISTS (SELECT 1 FROM patient_cases c WHERE c.patient_id = p.id AND c.case_type = ${q.department})`;
  const isNew = sql`p.deleted_at IS NULL AND ${branchScopeSql("p.branch_id", q.branchIds.length ? q.branchIds : null)}
       AND p.created_at >= ${startTs} AND p.created_at < ${endExclusiveTs} AND ${inDepartment}`;
  const people = await rowsOf(sql`
    SELECT p.id, p.name, p.patient_code, p.branch_id, b.name AS branch_name, p.referral_source, p.referral_sub_source, to_char(p.created_at + interval '3 hours', 'YYYY-MM-DD HH24:MI') AS registered
           ${seesMoney ? sql`, (SELECT COALESCE(SUM(y.amount), 0)::bigint FROM payments y WHERE y.patient_id = p.id) AS paid` : sql``}
      FROM patients p LEFT JOIN branches b ON b.id = p.branch_id WHERE ${isNew}`);

  const departments = new Map<number, DepartmentStart[]>();
  if (people.length) {
    const cases = await rowsOf(sql`
      WITH np AS (SELECT p.id FROM patients p WHERE ${isNew}), ${physioSessionsCte()},
      ses AS (SELECT s.case_id, count(*)::int AS n, min(s.day) AS first_day FROM s JOIN np ON np.id = s.patient_id GROUP BY s.case_id),
      ord AS (
        SELECT wo.patient_id, wo.service_type, wo.device_episode_id, wo.purpose, (wo.created_at AT TIME ZONE 'Asia/Baghdad')::date AS day
          FROM prosthetic_work_orders wo JOIN np ON np.id = wo.patient_id
         WHERE wo.status <> 'cancelled' AND wo.admin_void_reversal_id IS NULL),
      dev AS (
        SELECT c.id AS case_id, false AS maintenance,
               COALESCE((e.sold_ready_at AT TIME ZONE 'Asia/Baghdad')::date, (SELECT min(o.day) FROM ord o WHERE o.device_episode_id = e.id)) AS day
          FROM patient_device_episodes e JOIN np ON np.id = e.patient_id JOIN patient_cases c ON c.id = e.case_id
         WHERE e.admin_void_reversal_id IS NULL AND e.status IN ('in_manufacturing', 'delivered')
        UNION ALL
        SELECT c.id, COALESCE(o.purpose, 'initial_build') = 'maintenance', o.day
          FROM ord o JOIN patient_cases c ON c.patient_id = o.patient_id AND c.case_type = o.service_type),
      sale AS (SELECT case_id, min(day) AS first_day, bool_and(maintenance) AS maintenance_only FROM dev GROUP BY case_id)
      SELECT c.patient_id, c.id AS case_id, c.case_type, c.cost AS case_cost, p.physio_plan, p.treatment_type AS plan_text, p.total_cost,
             ses.n AS sessions, ses.first_day AS session_day, (sale.case_id IS NOT NULL) AS sold, sale.first_day AS sale_day, sale.maintenance_only
        FROM patient_cases c JOIN np ON np.id = c.patient_id JOIN patients p ON p.id = c.patient_id
        LEFT JOIN ses ON ses.case_id = c.id LEFT JOIN sale ON sale.case_id = c.id
       WHERE ${q.department === "all" ? sql`TRUE` : sql`c.case_type = ${q.department}`}
       ORDER BY c.id`);
    const known = cases.filter((c) => c.case_type in NEW_PATIENT_DEPARTMENTS);
    const purchasedOf = await loadPurchasedSessions(known.filter((c) => c.case_type === "physiotherapy"));
    for (const c of known) {
      const department = c.case_type as NewPatientDepartment, physio = department === "physiotherapy", sessions = Number(c.sessions ?? 0);
      const day = physio ? c.session_day : c.sale_day, id = Number(c.patient_id);
      departments.set(id, [...(departments.get(id) ?? []), {
        department, started: physio ? sessions > 0 : c.sold === true, day: day ? ymd(day) : null, sessions,
        purchased: physio ? purchasedOf(c).purchased : null, maintenanceOnly: !physio && c.maintenance_only === true,
      }]);
    }
  }

  const covered = seesMoney && people.length ? await physioSessionsOf(people.map((p) => Number(p.id))) : null;
  const all = people.map((p): NewPatientRow => {
    const of = departments.get(Number(p.id)) ?? [], [registeredDay, registeredTime] = String(p.registered).split(" ");
    return {
      patientId: Number(p.id), patientCode: String(p.patient_code ?? ""), name: String(p.name ?? ""),
      branchId: p.branch_id == null ? null : Number(p.branch_id), branchName: p.branch_name ?? null,
      registeredDay, registeredTime, shift: shiftOfTime(registeredTime), departments: of,
      started: of.some((d) => d.started), startedDay: of.flatMap((d) => (d.started && d.day ? [d.day] : [])).sort()[0] ?? null,
      paid: seesMoney ? Number(p.paid) : null, paidSessions: seesMoney ? covered?.get(Number(p.id))?.covered ?? 0 : null,
      ...patientSourceOf(p.referral_source, p.referral_sub_source),
    };
  });
  const rows = sortNewPatients(all.filter((r) => (q.started === "all" || r.started === (q.started === "yes")) && (q.shift === "all" || r.shift === q.shift)),
    q.sort, q.dir, (r) => branchDisplayRank(r.branchName));

  const picked = sortBranchesForDisplay(await storage.getBranches()).filter((b) => q.branchIds.includes(b.id));
  const scopeText = q.branchIds.length ? picked.map((b) => b.name).join(" + ") || "فرع غير معروف" : "كل الفروع";
  return {
    asOf: today, query: q, scopeText, title: newPatientsHeadline(q, scopeText), rule: NEW_PATIENTS_RULE, seesMoney,
    counts: newPatientCounts(all, q.paidOver), bySource: newPatientSources(all, q.paidOver),
    byBranch: sortByBranchDisplay(Array.from(new Set(all.map((r) => r.branchId))).map((id) => {
      const of = all.filter((r) => r.branchId === id);
      return { branchId: id, branchName: of[0].branchName ?? "غير محدد", ...countStarts(of) };
    }), (b) => b.branchName, (b) => b.branchId ?? 0),
    paidSum: seesMoney ? rows.reduce((n, r) => n + r.paid!, 0) : null,
    rows,
  };
}

export function registerNewPatientsReportRoutes(app: Express, isAuthenticated: any) {
  app.get(NEW_PATIENTS_API, isAuthenticated, async (req: any, res) => {
    try {
      const s = getSession(req);
      if (!(s?.isAdmin || s?.permissions?.canViewReports === true)) return res.status(403).json({ message: "ليس لديك صلاحية عرض التقارير" });
      const q = parseNewPatientsQuery(req.query ?? {}, baghdadTodayYmd());
      if ("error" in q) return res.status(400).json({ message: q.error });
      const scope = accessibleBranchesFor(req);
      if (scope !== null) {
        if (!scope.length) return res.status(403).json({ message: "لا يوجد فرع مرتبط بالمستخدم" });
        if (q.branchIds.some((b) => !scope.includes(b))) return res.status(403).json({ message: "هذا الفرع خارج نطاقك" });
        if (!q.branchIds.length) q.branchIds = scope;
      }
      res.json(await newPatientsReport(q, s.isAdmin === true || s.permissions?.canViewPayments === true));
    } catch (err) {
      console.error("[new-patients] failed:", err);
      res.status(500).json({ message: "تعذّر تحميل المرضى الجدد" });
    }
  });
}
