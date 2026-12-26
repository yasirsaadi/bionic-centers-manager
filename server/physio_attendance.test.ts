// §4.kh — «جلسات مرضى العلاج الطبيعي» بأيّ عددٍ وفرعٍ وفترة، وأداةُ المساعد وبطاقتُها (طلبُ المالك ٢٠٢٦-١٢-٢٦).
// قاعدة محلّية: `npm run test:physio-attendance`.
//
// (أ) الخالص: الاستعلامُ والرابطُ ذهاباً وإياباً، و«بعد كم جلسة»، والفرعُ بالاسم («بغداد» فرعاها)، والنصوص.
// (ب) النقطةُ الحقيقية: العددُ بالضبط وبالمدى، والفترةُ بالمباشرة وبالحضور، والفروع، والحالاتُ الثلاث ومنها الخطّةُ المغلقة.
// (ج) **والتعريفُ واحد**: المنقطعون حتى ٣ جلسات = `physio-dropouts`.
// (د) الصلاحيةُ والفرع — في النقطة وفي الأداة. (هـ) الأداةُ والبطاقة، والبطاقةُ لا تصل النموذج.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import type * as provider from "./ai/provider";
import { aiChat } from "./ai/chat";
import { safeAiComplete } from "./ai/provider";
import { executeTool, toolsFor } from "./ai/tools/registry";
import { ATTENDANCE_TOOL_ROWS } from "./ai/tools/physio_attendance";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  attendanceHeadline, attendanceSearch, DEFAULT_ATTENDANCE_QUERY, matchBranchesByName, parseAttendanceQuery, retentionAt, retentionOf, type AttendanceQuery,
} from "@shared/physio_attendance";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6897;
const MARK = "اختبار-الحضور";
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
const ADMIN = 9971, REC1 = 9972, REC_NO = 9973, REC2 = 9974;
const USERS = [ADMIN, REC1, REC_NO, REC2];
const sess = (userId: number, role: string, branchId: number | null, isAdmin = false) =>
  ({ userId, role, isAdmin, branchId, accessibleBranches: branchId ? [branchId] : null, displayName: `موظف ${userId}`, permissions: {} });
async function http(path: string, s: any) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    headers: { "x-test-session": Buffer.from(JSON.stringify(s), "utf8").toString("base64") },
  });
  let j: any = null; try { j = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: j };
}
const today = baghdadTodayYmd();
const ago = (n: number) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)) - n * 86_400_000).toISOString().slice(0, 10);

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source='${MARK}'`;
  await q(`DELETE FROM physio_plans WHERE patient_id IN (${ids})`).catch(() => {});
  for (const t of ["payments", "visits", "patient_events", "patient_contacts", "patient_notification_deliveries", "patient_cases"]) {
    await q(`DELETE FROM ${t} WHERE patient_id IN (${ids})`).catch(() => {});
  }
  await q(`DELETE FROM patients WHERE referral_source='${MARK}'`);
}

async function main() {
  console.log("── أ. الخالص ──");
  same("أ١. الافتراض: كلُّ الفروع والفترات، ٣٠ يوماً، الأحدثُ مباشرةً أوّلاً", parseAttendanceQuery({}), DEFAULT_ATTENDANCE_QUERY);
  const full = { branchId: "6,1", from: "2026-01-01", to: "2026-02-28", basis: "attended", minSessions: "4", maxSessions: "9", status: "stopped", inactiveDays: "45", sort: "sessions", dir: "asc" };
  const parsed = parseAttendanceQuery(full) as AttendanceQuery;
  same("أ٢. **والرابطُ يحمل الاختيارَ كلَّه ذهاباً وإياباً**", parseAttendanceQuery(Object.fromEntries(new URLSearchParams(attendanceSearch(parsed)))), parsed);
  same("أ٣. والافتراضُ رابطٌ بلا معاملات", attendanceSearch(DEFAULT_ATTENDANCE_QUERY), "");
  same("أ٤. **والمعطوبُ يُردّ**", [{ from: "2026-02-30" }, { from: "2026-03-02", to: "2026-03-01" }, { minSessions: "0" }, { minSessions: "5", maxSessions: "4" }, { minSessions: "2.5" },
    { inactiveDays: "3" }, { basis: "x" }, { status: "x" }, { sort: "x" }, { branchId: "1,x" }].map((x) => "error" in parseAttendanceQuery(x)), Array(10).fill(true));
  same("أ٥. **«بعد كم جلسة»**: من بلغ وانقطع واستمرّ وأكمل",
    retentionOf([{ totalSessions: 1, status: "stopped" }, { totalSessions: 3, status: "stopped" }, { totalSessions: 3, status: "continuing" }, { totalSessions: 7, status: "finished" }]),
    [{ n: 1, reached: 4, exact: 1, stopped: 1, continuing: 0, finished: 0, beyond: 3 }, { n: 3, reached: 3, exact: 2, stopped: 1, continuing: 1, finished: 0, beyond: 1 },
      { n: 7, reached: 1, exact: 1, stopped: 0, continuing: 0, finished: 1, beyond: 0 }]);
  const long = retentionOf(Array.from({ length: 40 }, (_, i) => ({ totalSessions: (i + 1) * 2, status: i % 2 ? "continuing" as const : "stopped" as const })));
  same("أ٥ب. **وصفُّ أيّ عددٍ ولو بعد ثلاثين عدداً، أو لم يتوقّف عنده أحد**", [long.length, retentionAt(long, 78), retentionAt(long, 75), retentionAt(long, 99)],
    [40, { n: 78, reached: 2, exact: 1, stopped: 1, continuing: 0, finished: 0, beyond: 1 }, { n: 75, reached: 3, exact: 0, stopped: 0, continuing: 0, finished: 0, beyond: 3 },
      { n: 99, reached: 0, exact: 0, stopped: 0, continuing: 0, finished: 0, beyond: 0 }]);
  const BR = [{ id: 1, name: "بغداد" }, { id: 6, name: "مركز بغداد للعلاج الطبيعي" }, { id: 2, name: "كربلاء" }, { id: 3, name: "ذي قار" }];
  const ids = (n: string) => matchBranchesByName(BR, n).map((b) => b.id);
  same("أ٦. **الفرعُ بالاسم**: بغداد فرعاها، والمركزُ وحده باسمه الكامل، و«فرع كربلاء»، والمجهولُ لا شيء",
    [ids("بغداد"), ids("مركز بغداد"), ids("مركز بغداد للعلاج الطبيعي"), ids("فرع كربلاء"), ids("ذي قار"), ids("أربيل"), ids("")], [[1, 6], [1, 6], [6], [2], [3], [], []]);
  same("أ٧. والعنوانُ يقول الاختيار", attendanceHeadline({ ...DEFAULT_ATTENDANCE_QUERY, from: "2026-11-01", to: "2026-11-30", minSessions: 5, maxSessions: 5, status: "stopped" }, "كربلاء"),
    "كربلاء · باشروا من 01/11/2026 إلى 30/11/2026 · 5 جلسات بالضبط · المنقطعون");

  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء') ON CONFLICT DO NOTHING`);
  const B1 = (await q(`SELECT name FROM branches WHERE id=1`))[0].name, B2 = (await q(`SELECT name FROM branches WHERE id=2`))[0].name;
  for (const [id, role, branch, reports] of [[ADMIN, "admin", null, true], [REC1, "reception", 1, true], [REC_NO, "reception", 1, false], [REC2, "reception", 2, true]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_view_patients,can_view_reports)
             VALUES ($1,$2,'x','موظف',$3,$4,$5::jsonb,true,true,$6)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=true, can_view_reports=EXCLUDED.can_view_reports`,
      [id, `pa_u${id}`, role, branch, JSON.stringify(branch ? [branch] : []), reports]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    r.session.destroy = (cb: () => void) => cb();
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...a: any[]) =>
    (a.length === 1 && typeof a[0] === "function" && a[0].name === "session") ? app : realUse(...(a as [any]));
  const srv = createServer(app);
  await registerRoutes(srv, app);
  srv.listen(PORT);
  await new Promise((r) => srv.once("listening", r));

  const S = { admin: sess(ADMIN, "admin", null, true), rec1: sess(REC1, "reception", 1), recNo: sess(REC_NO, "reception", 1), rec2: sess(REC2, "reception", 2) };
  const get = (qs: string, s: any = S.admin) => http(`/api/reports/physio-attendance${qs}`, s);
  const drop0 = (await http("/api/reports/physio-dropouts", S.admin)).body.counts.total;
  const stop0 = (await get("?status=stopped&maxSessions=3")).body.counts.total;

  const mk = async (tag: string, cases: string[] = ["physiotherapy"], extra = "") => {
    const id = Number((await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id, is_physiotherapy, total_cost, patient_classification ${extra ? ", physio_plan" : ""})
      VALUES ($1,'07700000000',$2,'40','physiotherapy',1,true,0,'new' ${extra ? ", $3::jsonb" : ""}) RETURNING id`,
      extra ? [`${MARK} ${tag}`, MARK, extra] : [`${MARK} ${tag}`, MARK]))[0].id);
    const caseIds: Record<string, number> = {};
    for (const c of cases) caseIds[c] = Number((await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id) VALUES ($1,$2,1) RETURNING id`, [id, c]))[0].id);
    return { id, caseIds };
  };
  const visit = (pid: number, caseId: number | null, day: string, branch = 1, more: { details?: string; notes?: string; treatmentType?: string } = {}) =>
    q(`INSERT INTO visits (patient_id, branch_id, visit_date, case_id, details, notes, treatment_type) VALUES ($1,$2,($3 || ' 07:00')::timestamp,$4,$5,$6,$7)`,
      [pid, branch, day, caseId, more.details ?? null, more.notes ?? null, more.treatmentType ?? "روبوت"]);

  const days = async (p: any, list: number[], branch = 1) => { for (const d of list) await visit(p.id, p.caseIds.physiotherapy, ago(d), branch); };
  const plan = (pid: number, status: string, closedAgo: number | null) => q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, graduated_at, stopped_at)
    VALUES ($1,1,'خطة',$2,$3::timestamptz,$4::timestamptz)`, [pid, status, status === "graduated" && closedAgo !== null ? `${ago(closedAgo)}T09:00:00Z` : null, status === "stopped" && closedAgo !== null ? `${ago(closedAgo)}T09:00:00Z` : null]);
  const A = await mk("أ-انقطع-بعد-جلسة"); await days(A, [100]);
  const B = await mk("ب-انقطع-بعد-ثلاث", ["physiotherapy"], JSON.stringify([{ treatmentType: "روبوت", sessionCount: 10 }])); await days(B, [90, 88, 86]);
  const C = await mk("ج-مستمرّ-خمس"); await days(C, [40, 30, 20, 10, 5]);
  const D = await mk("د-كربلاء-اثنتا-عشرة"); await days(D, [95, 93, 91, 89, 87, 85, 83, 81, 79, 77, 75, 73], 2);
  const E = await mk("هـ-تخرّج"); await days(E, [60, 58, 56, 54]); await plan(E.id, "graduated", 53);
  const F = await mk("و-تخرّج-قريباً"); await days(F, [12, 10]); await plan(F.id, "graduated", 9);
  const G = await mk("ز-عاد-بعد-الإيقاف"); await days(G, [80, 6]); await plan(G.id, "stopped", 70);
  const H = await mk("ح-أُغلقت-ثم-غاب"); await days(H, [90, 50]); await plan(H.id, "stopped", 70);
  const I = await mk("ط-على-الحدّ"); await days(I, [30]);
  const J = await mk("ي-داخل-الحدّ"); await days(J, [29]);
  const K = await mk("ك-ليست-جلسات"); await days(K, [100]);
  await visit(K.id, K.caseIds.physiotherapy, ago(5), 1, { details: "خدمة جديدة" });
  const L = await mk("ل-محذوف"); await days(L, [100]);
  await q(`UPDATE patients SET deleted_at = now(), deleted_reason = 'اختبار', restore_until = now() + interval '30 days', deleted_total_cost = 0, deleted_total_paid = 0, deleted_remaining = 0, deleted_needed_admin = false,
             deleted_pending_json = '{"pendingCharges":0,"pendingDiscounts":0,"pendingPriceRequests":0,"openFollowups":0,"openSettlements":0}'::jsonb WHERE id=$1`, [L.id]);
  const M = await mk("م-بين-فرعين"); await days(M, [70, 68], 1); await days(M, [66, 64, 62], 2);
  const P: Record<string, any> = { A, B, C, D, E, F, G, H, I, J, K, L, M };
  const nameOf = Object.fromEntries(Object.entries(P).map(([k, v]) => [v.id, k]));
  const mine = (b: any) => ((b?.rows ?? []) as any[]).filter((r) => nameOf[r.patientId]);
  const keys = (b: any) => mine(b).map((r) => nameOf[r.patientId]).sort().join("");
  const row = (b: any, p: any) => mine(b).find((r) => r.patientId === p.id);
  const access = (s: any) => ({ userId: s.userId, role: s.role, isAdmin: s.isAdmin, branchId: s.branchId, branchName: null, permissions: s.permissions, canUseFinance: s.isAdmin, mode: "general", financeScopeMissing: false, operationalBranches: null }) as any;
  const withReports = (s: any) => ({ ...s, permissions: { canViewReports: true } });

  try {
    console.log("\n── ب. النقطةُ الحقيقية ──");
    const all = (await get("")).body;
    same("ب١. الكلّ بلا المحذوف", keys(all), "ABCDEFGHIJKM");
    same("ب٢. **الحالات**: على الحدّ (٣٠) منقطع وداخله (٢٩) مستمرّ، والخطّةُ المغلقة نهايةٌ ولو قريبة، ومَن عاد بعد الإيقاف مستمرّ",
      Object.fromEntries(Object.entries(P).filter(([k]) => k !== "L").map(([k, p]) => [k, row(all, p).status])),
      { A: "stopped", B: "stopped", C: "continuing", D: "stopped", E: "finished", F: "finished", G: "continuing", H: "finished", I: "stopped", J: "continuing", K: "stopped", M: "stopped" });
    const b = row(all, B);
    same("ب٣. **متى باشر وكم أخذ** وآخرُها ومضى واشترى وبقي", [b.firstDay, b.sessions, b.lastDay, b.daysSinceLast, b.purchased, b.remaining], [ago(90), 3, ago(86), 86, 10, 7]);
    same("ب٤. و«خدمة جديدة» ليست جلسة", [row(all, K).sessions, row(all, K).lastDay], [1, ago(100)]);
    same("ب٥. **أيُّ عددٍ بالضبط**: ١٢ · ٥ · ٤", await Promise.all([12, 5, 4].map(async (n) => keys((await get(`?minSessions=${n}&maxSessions=${n}`)).body))), ["D", "CM", "E"]);
    same("ب٦. **والمدى**: ٥ فأكثر · حتى ٢", [keys((await get("?minSessions=5")).body), keys((await get("?maxSessions=2")).body)], ["CDM", "AFGHIJK"]);
    same("ب٧. **الفترةُ بالمباشرة** شاملةَ الطرفين، والعددُ كلُّ جلساته", [keys((await get(`?from=${ago(95)}&to=${ago(80)}`)).body), row((await get(`?from=${ago(95)}&to=${ago(80)}`)).body, D).sessions], ["BDGH", 12]);
    const att = (await get(`?basis=attended&from=${ago(90)}&to=${ago(85)}`)).body;
    same("ب٨. **الفترةُ بالحضور**: العددُ ما حضره فيها وكلُّ جلساته بجانبه", mine(att).map((r) => [nameOf[r.patientId], r.sessions, r.totalSessions]).sort(), [["B", 3, 3], ["D", 3, 12], ["H", 1, 2]]);
    same("ب٩. **وأيُّ فرع**: ٢ وحده · الاثنان معاً", [keys((await get("?branchId=2")).body), keys((await get("?branchId=1,2")).body)], ["DM", "ABCDEFGHIJKM"]);
    same("ب١٠. ومع الحضور جلساتُ الفرع المختار وحدها", [row((await get("?basis=attended&branchId=1")).body, M).sessions, row((await get("?basis=attended&branchId=2")).body, M).sessions], [2, 3]);
    same("ب١١. **ومدّةُ الانقطاع تُغيَّر**: ٦١ يوماً ⟵ ط مستمرّ وم منقطع", ((x: any) => [row(x, I).status, row(x, M).status])((await get("?inactiveDays=61")).body), ["continuing", "stopped"]);
    const desc = mine((await get("?sort=sessions")).body).map((r) => r.sessions), asc = mine((await get("?sort=start&dir=asc")).body).map((r) => r.firstDay);
    same("ب١٢. **مفروزة**: بالجلسات تنازلياً وبالمباشرة تصاعدياً", [desc.every((n, i) => !i || desc[i - 1] >= n), asc.every((d, i) => !i || asc[i - 1] <= d)], [true, true]);
    const st = (await get("?branchId=2")).body, only3 = (await get("?branchId=2&status=stopped&maxSessions=5")).body;
    same("ب١٣. **و«بعد كم جلسة» على كلّ مرضى الفترة ولو رُشّح العددُ والحالة**", [JSON.stringify(st.retention) === JSON.stringify(only3.retention), only3.cohort.total === st.counts.total], [true, true]);
    same("ب١٤. والأعدادُ مجموعُ الصفوف، والتعريفُ في الجواب", [all.counts.total === all.rows.length, all.counts.continuing + all.counts.stopped + all.counts.finished === all.counts.total, /30 يوماً فأكثر/.test(all.rule)], [true, true, true]);
    same("ب١٥. والمعطوبُ ٤٠٠", (await get("?minSessions=0")).status, 400);

    console.log("\n── ج. تعريفٌ واحد مع «المنقطعون» ──");
    const drop1 = (await http("/api/reports/physio-dropouts?list=1", S.admin)).body, stop1 = (await get("?status=stopped&maxSessions=3")).body;
    same("ج١. **المنقطعون حتى ٣ جلسات هم أنفسُهم في التقريرين**", [stop1.counts.total - stop0, keys(stop1)], [drop1.counts.total - drop0, ((drop1.patients ?? []) as any[]).filter((p) => nameOf[p.patientId]).map((p) => nameOf[p.patientId]).sort().join("")]);

    console.log("\n── د. الصلاحيةُ والفرع ──");
    same("د١. **بلا «عرض التقارير» ⟵ ٤٠٣**", (await get("", S.recNo)).status, 403);
    same("د٢. **وغيرُ المسؤول فرعُه وحده ولو طلب غيرَه**", [keys((await get("?branchId=2", S.rec1)).body), keys((await get("", S.rec2)).body)], ["ABCEFGHIJK", "DM"]);
    const offered = (s: any) => toolsFor(access(s)).some((t) => t.name === "physio_attendance_report");
    same("د٣. **والأداةُ لا تُعرض بلا الصلاحية ونداؤها يُردّ**", [offered(S.admin), offered(withReports(S.rec1)), offered(S.recNo), (await executeTool(access(S.recNo), "physio_attendance_report", {})).ok], [true, true, false, false]);
    const other = await executeTool(access(withReports(S.rec1)), "physio_attendance_report", { branchName: B2 });
    same("د٤. **وفرعٌ خارج النطاق يُردّ صراحةً** لا بأرقام فرعه", [other.ok, /خارج نطاقك/.test(String(other.data.error))], [false, true]);
    const own = await executeTool(access(withReports(S.rec2)), "physio_attendance_report", {});
    same("د٥. وبلا فرعٍ ⟵ فرعُه", own.report?.path, "/reports/physio-attendance?branchId=2");

    console.log("\n── هـ. الأداةُ والبطاقة ──");
    const t = await executeTool(access(S.admin), "physio_attendance_report", { branchName: B2, minSessions: 12, maxSessions: 12, from: ago(95), to: ago(95) });
    const same12 = (await get(`?branchId=2&minSessions=12&maxSessions=12&from=${ago(95)}&to=${ago(95)}`)).body;
    same("هـ١. **أرقامُ الأداة أرقامُ الشاشة**", [t.ok, t.data.counts, (t.data as any).definition], [true, same12.counts, same12.rule]);
    same("هـ٢. **والبطاقةُ تفتح الاختيارَ نفسَه** عرضاً وطباعة", [t.report?.path, t.report?.printPath].map((p) => p?.split("?")[0] + "?" + decodeURIComponent(p!.split("?")[1])),
      ["/reports/physio-attendance", "/reports/physio-attendance/print"].map((p) => `${p}?branchId=2&from=${ago(95)}&to=${ago(95)}&minSessions=12&maxSessions=12`));
    same("هـ٣. وأوّلُ سطرها عددُ المرضى", t.report?.lines[0], { label: "المرضى", value: String(same12.counts.total) });
    same("هـ٤. وفرعٌ مجهول يُردّ بأسماء الفروع", ((x) => [x.ok, String(x.data.error).includes(B2)])(await executeTool(access(S.admin), "physio_attendance_report", { branchName: "أربيل" })), [false, true]);
    const big = await executeTool(access(S.admin), "physio_attendance_report", {});
    same("هـ٥. والقائمةُ للنموذج مقصوصةٌ بعددها المعلن", [(big.data.patients as any[]).length <= ATTENDANCE_TOOL_ROWS, big.data.patientsTotal], [true, all.counts.total]);
    const after3 = await executeTool(access(S.admin), "physio_attendance_report", { maxSessions: 3 });
    same("هـ٦. **«بعد ٣ جلسات»**: من أكملوا بعدها جاهزٌ من كلّ مرضى الفترة", [(after3.data as any).afterSessions.n, (after3.data as any).afterSessions.beyond], [3, all.rows.filter((r: any) => r.totalSessions > 3).length]);
    const at = async (n: unknown) => executeTool(access(S.admin), "physio_attendance_report", { afterSessions: n });
    const at12: any = (await at(12)).data, r12 = all.rows.filter((r: any) => r.totalSessions === 12);
    same("هـ٦ب. **وصفُّ العدد المسؤول عنه بعينه** من كلّ المرضى بلا ترشيح", [at12.afterSessions.stopped, at12.afterSessions.continuing, at12.afterSessions.beyond, at12.patientsTotal],
      [r12.filter((r: any) => r.status === "stopped").length, r12.filter((r: any) => r.status === "continuing").length, all.rows.filter((r: any) => r.totalSessions > 12).length, all.counts.total]);
    same("هـ٦ج. والعددُ غيرُ الصحيح يُردّ", [(await at(0)).ok, (await at(2.5)).ok], [false, false]);

    //  مزوّدٌ مزيّف: الجولةُ الأولى تنادي الأداةَ مرّتين بالاختيار نفسِه، والثانيةُ تجيب.
    let round = 0, seen = "";
    const step = (async (p: any) => {
      seen = JSON.stringify(p); round += 1;
      const calls = round === 1 ? [1, 2].map((n) => ({ id: `c${n}`, name: "physio_attendance_report", input: { branchName: B2 } })) : [];
      return { ok: true, text: calls.length ? "" : "تمّ", toolCalls: calls, blocks: calls.map((c) => ({ type: "tool_use", ...c })) };
    }) as unknown as typeof provider.aiToolStep;
    const out: any = await aiChat(access(S.admin), [{ role: "user", content: "كم مريضاً باشر في كربلاء وكم انقطع؟" }] as any, safeAiComplete, step);
    same("هـ٧. **والبطاقةُ تصل الواجهةَ مرّةً واحدة**", [round, (out.value ?? out).reports?.map((r: any) => r.path)], [2, ["/reports/physio-attendance?branchId=2"]]);
    same("هـ٨. **ولا يصل النموذجَ رابطٌ ولا بطاقة** — والأرقامُ تصله", [seen.includes("physio-attendance?"), seen.includes("printPath"), seen.includes("bySessionCount")], [false, false, true]);
    void B1;
  } finally {
    await new Promise((r) => srv.close(() => r(null)));
    await cleanup();
    await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [USERS]).catch(() => {});
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]);
    await pool.end();
  }
  console.log(failures === 0 ? "\n✅ كل الاختبارات نجحت" : `\n❌ ${failures} فشل`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
