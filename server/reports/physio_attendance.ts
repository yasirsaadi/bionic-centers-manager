//  ══ جلساتُ مرضى العلاج الطبيعي بأيّ عددٍ وفرعٍ وفترة (§4.kh — طلبُ المالك ٢٠٢٦-١٢-٢٦) ══
//
//  «يحصي لي المرضى بأيّ عدد جلساتٍ أطلب وبأيّ فرعٍ وبأيّ زمان … متى باشر وكم جلسةً أخذ وكم انقطعوا بعد كذا جلسة وكم استمرّوا».
//  الجلسةُ والمنقطعُ بتعريف `physio_dropouts.ts` نفسِه (§4.fs) — `physioSessionsCte` والخطّةُ المغلقة — فلا يقول التقريران رقمين.
//  **والفرعُ فرعُ آخر جلسة**؛ ومع `attended` آخرُ جلسةٍ في الفترة والفرع المختارين.
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { isPlanClosed } from "@shared/physio_plans";
import { baghdadTodayYmd } from "@shared/visit_date";
import { branchDisplayRank, sortBranchesForDisplay, sortByBranchDisplay } from "@shared/branch_order";
import {
  ATTENDANCE_API, attendanceHeadline, attendanceRule, countStatuses, parseAttendanceQuery, retentionOf, sortAttendance,
  type AttendanceQuery, type AttendanceReport, type AttendanceRow, type AttendanceStatus,
} from "@shared/physio_attendance";
import { daysBetween, loadPurchasedSessions, minusDays, physioSessionsCte, ymd } from "./physio_dropouts";

export async function physioAttendance(q: AttendanceQuery, today = baghdadTodayYmd()): Promise<AttendanceReport> {
  const cutoff = minusDays(today, q.inactiveDays);
  const inBranch = (col: string) => q.branchIds.length ? sql`${sql.raw(col)} IN (${sql.join(q.branchIds.map((b) => sql`${b}`), sql`, `)})` : sql`TRUE`;
  const inDays = (col: string) => sql`${q.from ? sql`${sql.raw(col)} >= ${q.from}::date` : sql`TRUE`} AND ${q.to ? sql`${sql.raw(col)} <= ${q.to}::date` : sql`TRUE`}`;
  const attended = q.basis === "attended";
  const counted = attended ? sql`(${inBranch("branch_id")} AND ${inDays("day")})` : sql`TRUE`;
  const r = await db.execute(sql`
    WITH ${physioSessionsCte()}, agg AS (
      SELECT patient_id, case_id, max(case_cost) AS case_cost, count(*)::int AS total_sessions,
             (count(*) FILTER (WHERE ${counted}))::int AS sessions, min(day) AS first_day, max(day) AS last_day,
             (array_agg(branch_id ORDER BY day DESC, id DESC) FILTER (WHERE ${counted}))[1] AS branch_id,
             array_agg(treatment_type ORDER BY day, id) AS types
        FROM s GROUP BY patient_id, case_id
    )
    SELECT a.*, p.name, p.patient_code, p.physio_plan, p.treatment_type AS plan_text, p.total_cost, b.name AS branch_name,
           pl.status AS plan_status,
           ((CASE pl.status WHEN 'graduated' THEN pl.graduated_at ELSE pl.stopped_at END) AT TIME ZONE 'Asia/Baghdad')::date AS plan_closed_day
      FROM agg a
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN branches b ON b.id = a.branch_id
      LEFT JOIN LATERAL (
        SELECT x.status, x.graduated_at, x.stopped_at FROM physio_plans x WHERE x.patient_id = a.patient_id
           AND NOT (x.origin = 'opus' AND x.status IN ('draft','pending','returned')) ORDER BY x.id DESC LIMIT 1) pl ON TRUE
     WHERE a.sessions > 0 ${attended ? sql`` : sql`AND ${inBranch("a.branch_id")} AND ${inDays("a.first_day")}`}
  `);
  const raw = (r.rows ?? []) as Record<string, any>[];
  const statusOf = (x: Record<string, any>): AttendanceStatus => {
    const last = ymd(x.last_day), recent = last > cutoff;
    //  الخطّةُ المغلقةُ نهايةٌ لا انقطاع (§4.fs)؛ ومَن عاد بعد إغلاقها وحضر حديثاً مستمرّ.
    if (x.plan_status && isPlanClosed(String(x.plan_status)) && (!recent || (x.plan_closed_day && ymd(x.plan_closed_day) >= last))) return "finished";
    return recent ? "continuing" : "stopped";
  };
  const all = raw.map((x) => ({ x, status: statusOf(x), totalSessions: Number(x.total_sessions) }));
  const shown = all.filter(({ x, status }) => (q.minSessions === null || Number(x.sessions) >= q.minSessions)
    && (q.maxSessions === null || Number(x.sessions) <= q.maxSessions) && (q.status === "all" || status === q.status));

  const purchasedOf = await loadPurchasedSessions(shown.map((s) => s.x));
  const rows = sortAttendance(shown.map(({ x, status, totalSessions }): AttendanceRow => {
    const bought = purchasedOf(x), last = ymd(x.last_day);
    return {
      patientId: Number(x.patient_id), patientCode: String(x.patient_code ?? ""), name: String(x.name ?? ""),
      branchId: x.branch_id == null ? null : Number(x.branch_id), branchName: x.branch_name ?? null,
      sessions: Number(x.sessions), totalSessions, firstDay: ymd(x.first_day), lastDay: last, daysSinceLast: Math.max(0, daysBetween(last, today)),
      purchased: bought.purchased, remaining: bought.remaining, status,
    };
  }), q.sort, q.dir, (x) => branchDisplayRank(x.branchName));

  const branches = sortBranchesForDisplay(await storage.getBranches());
  const picked = branches.filter((b) => q.branchIds.includes(b.id));
  const scopeText = q.branchIds.length ? picked.map((b) => b.name).join(" + ") || "فرع غير معروف" : "كل الفروع";
  const stopped = rows.filter((x) => x.status === "stopped");
  return {
    asOf: today, query: q, scopeText, title: attendanceHeadline(q, scopeText), rule: attendanceRule(q),
    counts: countStatuses(rows), cohort: countStatuses(all),
    sessionsSum: rows.reduce((n, x) => n + x.sessions, 0),
    stoppedCompletedPurchased: stopped.filter((x) => x.purchased !== null && x.remaining === 0).length,
    stoppedWithRemaining: stopped.filter((x) => x.remaining > 0).length,
    byBranch: sortByBranchDisplay(Array.from(new Set(rows.map((x) => x.branchId))).map((id) => {
      const of = rows.filter((x) => x.branchId === id);
      return { branchId: id, branchName: of[0].branchName ?? "غير محدد", ...countStatuses(of) };
    }), (b) => b.branchName, (b) => b.branchId ?? 0),
    retention: retentionOf(all),
    rows,
  };
}

/** **نطاقُ السائل**: المسؤولُ ما يختار، وغيرُه فرعُ جلسته وحده — يقرؤه البابُ والمساعدُ معاً. */
export function attendanceScope(s: { isAdmin?: boolean | null; branchId?: number | null; permissions?: Record<string, unknown> | null } | null | undefined):
  { ok: true; branchId: number | null } | { ok: false; message: string } {
  if (s?.isAdmin === true) return { ok: true, branchId: null };
  if (s?.permissions?.canViewReports !== true) return { ok: false, message: "ليس لديك صلاحية عرض التقارير" };
  if (!s.branchId) return { ok: false, message: "لا يوجد فرع مرتبط بالمستخدم" };
  return { ok: true, branchId: Number(s.branchId) };
}

export function registerPhysioAttendanceRoutes(app: Express, isAuthenticated: any) {
  app.get(ATTENDANCE_API, isAuthenticated, async (req: any, res) => {
    try {
      const scope = attendanceScope(req.session?.branchSession);
      if (!scope.ok) return res.status(403).json({ message: scope.message });
      const q = parseAttendanceQuery(req.query ?? {});
      if ("error" in q) return res.status(400).json({ message: q.error });
      if (scope.branchId !== null) q.branchIds = [scope.branchId];
      res.json(await physioAttendance(q));
    } catch (err) {
      console.error("[physio-attendance] failed:", err);
      res.status(500).json({ message: "تعذّر حساب جلسات مرضى العلاج الطبيعي" });
    }
  });
}
