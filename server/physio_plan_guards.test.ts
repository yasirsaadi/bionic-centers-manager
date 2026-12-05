// ثلاثةُ قيودٍ على تنفيذ خطط العلاج الطبيعي (§4.hi — ترحيل ٢٠٩): الجهازُ الممنوعُ الآن لا يُعلَّم «نُفّذ» (OQ-1)، والخطّةُ اليدويةُ الموازية لخطّة
// Bionic AI معتمَدة لا تبدأ ولا تُنفَّذ بلا سماحٍ مكتوب (الثغرةُ ١)، وورقةُ تمارين البيت لخطّة Bionic AI لحامل التمارين والمعتمِد (الثغرةُ ٣).
// `npm run test:physio-plan-guards` — القواعدُ الصرفة ثمّ النقاطُ الحقيقية بتطبيق Express الحقيقيّ على Postgres محلّي.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-plan-guards-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  DEVICE_FORBIDDEN_NOW_CODE, deviceForbiddenNote, forbiddenDoneItems, homeSheetOpusAccess, PARALLEL_OPUS_CODE, parallelReasonError,
} from "@shared/physio_plan_guards";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import * as migration209 from "./migrations/209_physio_parallel_plan_permit";
import { approveOpusPlanVersioned, proposalHashOf } from "./physio_agent/versions";
import { hasActivePlan } from "./physio_agent/store";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg, `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows;
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");

const PORT = Number(process.env.PHYSIO_PLAN_GUARDS_TEST_PORT) || 7093;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-قيود-الخطط";
const B1 = 9951;
const ADMIN = 9961, SUP = 9962, SPEC = 9963, T1 = 9964, T4 = 9965, T5 = 9966, REC = 9967;
const IDS = [ADMIN, SUP, SPEC, T1, T4, T5, REC];
const NAMES: Record<number, string> = { [ADMIN]: "المسؤول", [SUP]: "سليم", [SPEC]: "مصطفى", [T1]: "علي", [T4]: "مريم", [T5]: "نور", [REC]: "الاستقبال" };

async function main() {
  // ══ ق. القواعدُ الصرفة ══════════════════════════════════════════════════════════════════════════════════════
  console.log("\n── ق. القواعدُ الصرفة ──");
  const codes: Record<number, string> = { 1: "electro", 2: "laser", 3: "exercise" };
  same("Q.1 **البنودُ المعلَّمة «نُفّذ» وجهازُها ممنوع** وحدها — «لم يُنفَّذ» والجهازُ المسموح يمرّان",
    forbiddenDoneItems([{ deviceId: 1, done: true }, { deviceId: 1, done: false }, { deviceId: 2, done: true }, { deviceId: 3, done: true }], (id) => codes[id],
      [{ deviceCode: "electro" }]).map((i) => [i.deviceId, i.done]), [[1, true]]);
  same("Q.2 سببُ «لم يُنفَّذ» الافتراضيّ من المعاينة، وحتى ٥٠٠ حرف", [deviceForbiddenNote("منظّمُ ضربات"), deviceForbiddenNote("x".repeat(900)).length],
    ["ممنوعٌ بمعاينةٍ أحدث: منظّمُ ضربات", 500]);
  same("Q.3 سببُ السماح بالخطّة الموازية: إلزاميٌّ، وحتى ١٠٠٠ حرف", [parallelReasonError(""), parallelReasonError("  ا "), parallelReasonError("حالتان مختلفتان"),
    parallelReasonError("x".repeat(1001)) !== null], ["اكتب سببَ السماح بخطّةٍ يدويةٍ موازية", "اكتب سببَ السماح بخطّةٍ يدويةٍ موازية", null, true]);
  const acc = (o: Partial<Parameters<typeof homeSheetOpusAccess>[0]>) => homeSheetOpusAccess({ approver: false, userId: 5, exerciseHolderIds: [7], exerciseHolderNames: ["مريم"], ...o });
  same("Q.4 **ورقةُ البيت لخطّة Bionic AI**: المعتمِدُ وحاملُ التمارين — لا غيرُهما، والسببُ يسمّي الحامل أو «بانتظار الإسناد»",
    [acc({ approver: true }).ok, acc({ userId: 7 }).ok, acc({}).ok, /مريم/.test(acc({}).reasonAr ?? ""), /بانتظار الإسناد/.test(acc({ exerciseHolderIds: [], exerciseHolderNames: [] }).reasonAr ?? ""),
      acc({ userId: null }).ok], [true, true, false, true, true, false]);
  const noEx = acc({ exerciseHolderIds: [], exerciseHolderNames: [], exercisePart: false });
  same("Q.5 **خطّةٌ بلا جزء «تمارين»**: السببُ «بلا جزء التمارين» لا «بانتظار الإسناد»، والمعتمِدُ يطبعها",
    [noEx.ok, /بلا جزء «تمارين»/.test(noEx.reasonAr ?? ""), /بانتظار الإسناد/.test(noEx.reasonAr ?? ""), acc({ approver: true, exercisePart: false }).ok], [false, true, false, true]);

  // ══ التجهيز ═══════════════════════════════════════════════════════════════════════════════════════════════════
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع قيود الخطط') ON CONFLICT DO NOTHING`, [B1]);
  const users: [number, string, Record<string, unknown>][] = [
    [ADMIN, "admin", {}], [SUP, "branch_manager", { can_supervise_physio: true }], [SPEC, "physio_specialist", {}],
    [T1, "therapist", {}], [T4, "therapist", {}], [T5, "therapist", {}], [REC, "reception", {}],
  ];
  for (const [id, role, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_supervise_physio)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, $7)`,
      [id, `pg-${id}`, NAMES[id], role, B1, JSON.stringify([B1]), extra.can_supervise_physio === true]);
  }
  const sessOf = (id: number) => {
    const u = users.find((x) => x[0] === id)!;
    return hdr({ userId: id, displayName: NAMES[id], role: u[1], roles: [u[1]], branchId: B1, isAdmin: u[1] === "admin", accessibleBranches: [B1],
      permissions: u[2].can_supervise_physio ? { canSupervisePhysio: true } : {}, shift: "morning" });
  };
  const S = Object.fromEntries(IDS.map((id) => [id, sessOf(id)])) as Record<number, string>;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const h = req.get("x-test-session");
    if (h) { try { req.session = { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")), destroy: (cb: () => void) => cb() }; } catch { /* */ } }
    next();
  });
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", () => r()));
  const call = async (method: string, path: string, session: string, body?: unknown) => {
    const r = await fetch(`${BASE}${path}`, { method, headers: { "content-type": "application/json", "x-test-session": session },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  const today = baghdadTodayYmd();
  const dev = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((r) => [r.code, Number(r.id)]));
  await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) SELECT id, $1, true FROM devices ON CONFLICT DO NOTHING`, [B1]);
  const EX = (await q(`SELECT id FROM physio_exercises WHERE NOT is_archived ORDER BY id LIMIT 3`)).map((r) => Number(r.id));
  let ptSeq = 0;
  const mkPatient = async (label: string) => {
    const id = (await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id, is_physiotherapy)
        VALUES ($1, $2, $3, '46', 'physio', $4, true) RETURNING id`, [`${label} ${MARK}`, `0771${String(1000000 + ++ptSeq).slice(1)}`, MARK, B1]))[0].id;
    await q(`INSERT INTO patient_cases (patient_id, case_type) VALUES ($1, 'physiotherapy')`, [id]);
    return Number(id);
  };
  const mkPlan = async (patientId: number, title: string, codesList: string[], o: { status?: string; origin?: string; phases?: number[][] } = {}) => {
    const id = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, origin, decided_at, decided_by, decided_by_name, total_sessions,
        sessions_per_week, session_minutes, created_by, created_by_name)
      VALUES ($1, $2, $3, $4, $5, now(), $6, 'سليم', 12, 3, 45, $7, 'مصطفى') RETURNING id`,
      [patientId, B1, title, o.status ?? "approved", o.origin ?? "opus", SUP, SPEC]))[0].id);
    for (const [i, c] of codesList.entries()) await q(`INSERT INTO physio_plan_devices (plan_id, device_id, minutes, centre_use, display_order) VALUES ($1, $2, 15, 'core', $3)`, [id, dev[c], i]);
    for (const [i, xs] of (o.phases ?? [[EX[0], EX[1]]]).entries()) {
      const ph = (await q(`INSERT INTO physio_plan_phases (plan_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, $2, $3, 'P', 1, 12) RETURNING id`,
        [id, i + 1, `المرحلة ${i + 1}`]))[0].id;
      for (const [j, x] of xs.entries()) await q(`INSERT INTO physio_plan_phase_exercises (phase_id, exercise_id, position) VALUES ($1, $2, $3)`, [ph, x, j]);
    }
    return id;
  };
  /** معاينةُ علاجٍ طبيعيّ موقَّعة الآن بالاستمارة الثانية — «منظّمُ ضربات» يمنع التحفيزَ الكهربائيّ. */
  const signPacemakerExam = async (patientId: number) => Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name,
      diagnosis, prescription, assessment, signed_at)
      SELECT $1, pc.id, 'physiotherapy', $2, $3, 'مصطفى', 'ألم أسفل الظهر', '{}'::jsonb, $4::jsonb, now() FROM patient_cases pc
       WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [patientId, B1, SPEC, JSON.stringify(completeExamV2({ core: { implants: ["pacemaker"] } }))]))[0].id);
  const plan = (id: number, s: string) => call("GET", `/api/physio/plans/${id}`, s);
  const execV = async (id: number) => (await plan(id, S[SUP])).json?.executionVersion ?? null;
  const items = (o: Record<string, { done: boolean; note?: string }>) => Object.entries(o).map(([c, v]) => ({ deviceId: dev[c], done: v.done, minutes: null, note: v.note ?? null }));
  const exs = (ids: number[]) => ids.map((x) => ({ exerciseId: x, done: true, note: null }));
  //  §4.hr — the suite records several same-type sessions per day; the same-day warning is tested in physio-execution/visit-date-rule
  const run = (id: number, s: string, body: any) => call("POST", `/api/physio/plans/${id}/sessions`, s, { confirmSameDay: true, ...body });
  const sessionsOf = async (id: number) => Number((await q(`SELECT count(*) FROM physio_plan_sessions WHERE plan_id = $1 AND cancelled_at IS NULL`, [id]))[0].count);
  const visitsOf = async (pid: number) => Number((await q(`SELECT count(*) FROM visits WHERE patient_id = $1 AND deleted_at IS NULL`, [pid]))[0].count);
  const lastOutbox = async () => Number((await q(`SELECT COALESCE(max(id), 0) AS m FROM staff_notification_outbox`))[0].m);

  try {
    // ══ ف. OQ-1 — جهازٌ تمنعه معاينةٌ أحدث ═════════════════════════════════════════════════════════════════════
    console.log("\n── ف. الجهازُ الممنوعُ الآن (OQ-1) ──");
    const PA = await mkPatient("مريض المنظّم");
    const OA = await mkPlan(PA, "خطّة Bionic AI فيها تحفيز", ["electro", "laser", "exercise"]);
    same("F.1 بلا معاينةٍ أحدث: لا ممنوعَ والتحفيزُ يُعلَّم «نُفّذ» (المعتمِدُ يسجّل الجزأين)",
      [(await plan(OA, S[SUP])).json?.forbiddenNow, (await run(OA, S[SUP], { parts: ["devices", "exercises"], items: items({ electro: { done: true }, laser: { done: true }, exercise: { done: true } }),
        exercises: exs([EX[0], EX[1]]), planVersion: await execV(OA), date: today })).status], [[], 200]);
    await q(`UPDATE physio_plan_sessions SET session_date = session_date - 1 WHERE plan_id = $1`, [OA]);
    const examA = await signPacemakerExam(PA);
    const fn = (await plan(OA, S[T1])).json?.forbiddenNow ?? [];
    same("F.2 **وُقّعت معاينةٌ أحدث بمنظّم ضربات** ⟵ الشريطُ الأحمر يقول التحفيز لكلّ قارئ", fn.map((f: any) => [f.deviceCode, /منظّم/.test(f.reasonAr)]), [["electro", true]]);
    //  الفحصُ الشامل (٢٠٢٦-١٢-٠١): كلُّ بندٍ ممنوع يحمل يومَ توقيع المعاينة المانعة (بغداد) — وهي وُقّعت الآن فيومُها اليوم.
    same("F.2b **كلُّ بندٍ في الشريط يحمل `examDay`** يومَ توقيع المعاينة المانعة", fn.map((f: any) => f.examDay), [today]);
    const [s0, v0] = [await sessionsOf(OA), await visitsOf(PA)];
    const r3 = await run(OA, S[SUP], { parts: ["devices", "exercises"], items: items({ electro: { done: true }, laser: { done: true }, exercise: { done: true } }),
      exercises: exs([EX[0], EX[1]]), planVersion: await execV(OA), date: today });
    same("F.3 **«نُفّذ» للتحفيز يُردّ ٤٠٩ `device_forbidden_now`** باسم الجهاز وسببه ومَن يصلح — ولا جلسةَ ولا زيارة",
      [r3.status, r3.json?.code, r3.json?.devices?.map((d: any) => d.deviceCode), /منظّم/.test(r3.json?.error ?? ""), /المسؤولُ أو المشرفُ العام/.test(r3.json?.error ?? ""),
        await sessionsOf(OA) - s0, await visitsOf(PA) - v0], [409, DEVICE_FORBIDDEN_NOW_CODE, ["electro"], true, true, 0, 0]);
    const r4 = await run(OA, S[SUP], { parts: ["devices", "exercises"], items: items({ electro: { done: false, note: deviceForbiddenNote("منظّمُ ضربات") }, laser: { done: true }, exercise: { done: true } }),
      exercises: exs([EX[0], EX[1]]), planVersion: await execV(OA), date: today });
    const it4 = await q(`SELECT d.code, i.done, i.note FROM physio_plan_session_items i JOIN devices d ON d.id = i.device_id WHERE i.session_id = $1 ORDER BY d.code`, [r4.json?.id]);
    same("F.4 **«لم يُنفَّذ» بسببه يمرّ، وبقيّةُ البنود تُسجَّل** في الجلسة نفسِها", [r4.status, it4.map((r) => [r.code, r.done])],
      [200, [["electro", false], ["exercise", true], ["laser", true]]]);
    await q(`UPDATE physio_plan_sessions SET session_date = session_date - 2 WHERE id = $1`, [r4.json?.id]);
    //  جزءُ الأجهزة وحده بيد مُسنَده — القاعدةُ نفسُها لغير المعتمِد.
    await call("PUT", `/api/physio/plans/${OA}/part-assignments`, S[SUP], { devices: T1, exercises: T4 });
    const r5 = await run(OA, S[T1], { parts: ["devices"], items: items({ electro: { done: true }, laser: { done: true } }), planVersion: await execV(OA), date: today });
    same("F.5 وعلى مُسنَد الأجهزة كذلك (لا استثناءَ للصفة)", [r5.status, r5.json?.code], [409, DEVICE_FORBIDDEN_NOW_CODE]);
    //  الفحصُ الشامل (٢٠٢٦-١٢-٠١): **جلسةٌ بتاريخٍ قبل يوم توقيع المعاينة المانعة** لم تكن تحتها — فالتحفيزُ فيها يُسجَّل «نُفّذ».
    //  المعاينةُ وُقّعت اليوم، والجلسةُ أمسِ (داخل الأيّام الثلاثة فلا يلزم مفتاحُ الزيارات القديمة).
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const r5b = await run(OA, S[T1], { parts: ["devices"], items: items({ electro: { done: true }, laser: { done: true } }), planVersion: await execV(OA), date: yesterday });
    const it5b = r5b.json?.id ? await q(`SELECT d.code, i.done, s.session_date::text AS day FROM physio_plan_session_items i JOIN devices d ON d.id = i.device_id
        JOIN physio_plan_sessions s ON s.id = i.session_id WHERE i.session_id = $1 ORDER BY d.code`, [r5b.json.id]) : [];
    same("F.5b **جلسةٌ بتاريخ أمس — قبل توقيع المعاينة المانعة** ⟵ التحفيزُ «نُفّذ» يمرّ بلا ٤٠٩ وبتاريخه",
      [r5b.status, r5b.json?.code ?? null, it5b.map((r) => [r.code, r.done, r.day])], [200, null, [["electro", true, yesterday], ["laser", true, yesterday]]]);
    const r5c = await run(OA, S[T1], { parts: ["devices"], items: items({ electro: { done: true }, laser: { done: true } }), planVersion: await execV(OA), date: today });
    same("F.5c **وفي يوم التوقيع نفسِه** يبقى ٤٠٩ `device_forbidden_now` (الحدُّ شاملٌ ليوم المعاينة)", [r5c.status, r5c.json?.code], [409, DEVICE_FORBIDDEN_NOW_CODE]);
    {
      //  مراجعةُ Codex على #816 — **المعاينةُ النافذة يومَ الجلسة**: المانعةُ صارت قبل ثلاثة أيّام، ووُقّعت اليوم معاينةٌ أحدث بلا مانع —
      //  فجلسةٌ قبل يومين (بين المعاينتين) تُحكم بالأقدم المانعة: ٤٠٩؛ لا «بلا معاينة» لأنّها قبل الأحدث.
      const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
        await c.query(`UPDATE medical_exams SET signed_at = now() - interval '3 days' WHERE id = $1`, [examA]); await c.query("COMMIT"); }
      catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      const examB = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
          SELECT $1, pc.id, 'physiotherapy', $2, $3, 'مصطفى', 'ألم أسفل الظهر', '{}'::jsonb, $4::jsonb, now() FROM patient_cases pc
           WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [PA, B1, SPEC, JSON.stringify(completeExamV2({ core: { implants: ["none"] } }))]))[0].id);
      const twoAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 2 * 86400000).toISOString().slice(0, 10);
      const r5d = await run(OA, S[T1], { parts: ["devices"], items: items({ electro: { done: true }, laser: { done: true } }), planVersion: await execV(OA), date: twoAgo });
      const rToday = await run(OA, S[T1], { parts: ["devices"], items: items({ electro: { done: true }, laser: { done: true } }), planVersion: await execV(OA), date: today });
      same("F.5d **جلسةٌ بين معاينةٍ أقدم مانعة وأحدثَ بلا مانع ⟵ ٤٠٩** (الأقدمُ نافذةٌ يومَها)، واليومُ تحت الأحدث يمرّ",
        [r5d.status, r5d.json?.code, rToday.status], [409, DEVICE_FORBIDDEN_NOW_CODE, 200]);
      if (rToday.json?.id) await q(`UPDATE physio_plan_sessions SET cancelled_at = now() WHERE id = $1`, [rToday.json.id]);
      await q(`INSERT INTO medical_exam_cancellations (exam_id, patient_id, branch_id, cancelled_by, cancelled_by_name, reason) VALUES ($1, $2, $3, $4, 'سليم', 'اختبار')`,
        [examB, PA, B1, SUP]);
    }
    await q(`INSERT INTO medical_exam_cancellations (exam_id, patient_id, branch_id, cancelled_by, cancelled_by_name, reason) VALUES ($1, $2, $3, $4, 'سليم', 'وُقّعت خطأً')`,
      [examA, PA, B1, SUP]);
    const r6 = await run(OA, S[T1], { parts: ["devices"], items: items({ electro: { done: true }, laser: { done: true } }), planVersion: await execV(OA), date: today });
    same("F.6 **أُلغيت المعاينةُ الأحدث** ⟵ لا ممنوعَ، والتحفيزُ يُعلَّم «نُفّذ» ثانيةً", [(await plan(OA, S[T1])).json?.forbiddenNow, r6.status], [[], 200]);
    const PM = await mkPatient("مريض يدويّ بمنظّم");
    const MA = await mkPlan(PM, "خطّة يدوية فيها تحفيز", ["electro", "laser"], { origin: "manual", phases: [] });
    await signPacemakerExam(PM);
    same("F.7 **الخطّةُ اليدوية خارج القاعدة** (قرارٌ مكتوب في §4.hi): لا شريطَ ولا رفض", [(await plan(MA, S[T1])).json?.forbiddenNow ?? null,
      (await run(MA, S[T1], { items: items({ electro: { done: true }, laser: { done: true } }) })).status], [null, 200]);

    // ══ م. الخطّةُ اليدويةُ الموازية ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── م. الخطّةُ اليدويةُ الموازية (الثغرةُ ١) ──");
    const PB = await mkPatient("مريض الخطّتين");
    const OB = await mkPlan(PB, "خطّة Bionic AI للركبة", ["laser", "exercise"]);
    const DR = await mkPlan(PB, "خطّة يدوية للكتف", ["laser"], { origin: "manual", status: "draft", phases: [] });
    const ra = await call("POST", `/api/physio/plans/${DR}/activate`, S[SPEC]);
    same("P.1 **«بدء العلاج» يُردّ ٤٠٩ `parallel_opus_plan_active`** برقم خطّة Bionic AI ونصٍّ يقول ما العمل — والمسوّدةُ كما هي",
      [ra.status, ra.json?.code, ra.json?.opusPlanId, /يسمح بها المسؤولُ أو المشرفُ العام/.test(ra.json?.error ?? ""), (await q(`SELECT status FROM physio_plans WHERE id = $1`, [DR]))[0].status],
      [409, PARALLEL_OPUS_CODE, OB, true, "draft"]);
    same("P.2 والمسوّدةُ تُعدَّل وتُرسَل للاعتماد كما كانت", [(await call("POST", `/api/physio/plans/${DR}/submit`, S[SPEC])).status,
      (await q(`SELECT status FROM physio_plans WHERE id = $1`, [DR]))[0].status], [200, "pending"]);
    const rp = await call("POST", `/api/physio/plans/${DR}/approve`, S[SUP]);
    same("P.3 **و«اعتماد» المشرف يُردّ كذلك** — السماحُ خطوةٌ مكتوبة قبله", [rp.status, rp.json?.code], [409, PARALLEL_OPUS_CODE]);
    const gS = (await plan(DR, S[SPEC])).json?.parallelOpus, gU = (await plan(DR, S[SUP])).json?.parallelOpus;
    same("P.4 صفحتُها: «تقف» برقم خطّة Bionic AI وعنوانها، والسماحُ للمشرف وحده", [gS?.blocked, gS?.opusPlanId, gS?.opusTitleAr, gS?.canPermit, gU?.canPermit, gS?.permit],
      [true, OB, "خطّة Bionic AI للركبة", false, true, null]);
    same("P.5 **يسمح بها المعتمِدُ وحده وبسببٍ مكتوب** — الأخصائيُّ ٤٠٣، والمعالجُ لا يرى مسوّدةً أصلاً (٤٠٤)، وبلا سبب ٤٠٠",
      [(await call("POST", `/api/physio/plans/${DR}/parallel-permit`, S[SPEC], { reason: "حالتان" })).status,
        (await call("POST", `/api/physio/plans/${DR}/parallel-permit`, S[T1], { reason: "حالتان" })).status,
        (await call("POST", `/api/physio/plans/${DR}/parallel-permit`, S[SUP], { reason: " " })).json?.code], [403, 404, "parallel_reason_required"]);
    let ob = await lastOutbox();
    const pr = await call("POST", `/api/physio/plans/${DR}/parallel-permit`, S[SUP], { reason: "الكتفُ هنا والركبةُ بخطّة Bionic AI — حالتان مختلفتان" });
    const row = (await q(`SELECT parallel_permit_by, parallel_permit_by_name, parallel_permit_reason, parallel_permit_opus_plan_id FROM physio_plans WHERE id = $1`, [DR]))[0];
    const au = await q(`SELECT user_id, new_values FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'parallel_permit'`, [DR]);
    const ev = await q(`SELECT target_user_ids, text FROM staff_notification_outbox WHERE id > $1 AND event_type = 'physio_plan_decided'`, [ob]);
    same("P.6 **السماحُ**: على الخطّة (مَن ولماذا وأيُّ خطّة Bionic AI) وسطرُ تدقيق، ويُنبَّه كاتبُها",
      [pr.status, Number(row.parallel_permit_by), row.parallel_permit_by_name, /حالتان مختلفتان/.test(row.parallel_permit_reason), Number(row.parallel_permit_opus_plan_id),
        au.map((a) => [Number(a.user_id), JSON.parse(a.new_values).parallelPermitOpusPlanId]), ev.map((e) => [e.target_user_ids, /سُمح بخطّتك اليدوية/.test(e.text)])],
      [200, SUP, "سليم", true, OB, [[SUP, OB]], [[[SPEC], true]]]);
    same("P.7 **وبعد السماح**: يُعتمد، ويراه كلُّ قارئ سماحاً لا وقوفاً، ويُنفَّذ",
      [(await call("POST", `/api/physio/plans/${DR}/approve`, S[SUP])).status, (await plan(DR, S[T1])).json?.parallelOpus?.blocked,
        /حالتان مختلفتان/.test((await plan(DR, S[T1])).json?.parallelOpus?.permit?.reason ?? ""), (await plan(DR, S[T1])).json?.canExecute,
        (await run(DR, S[T1], { items: items({ laser: { done: true } }) })).status], [200, false, true, true, 200]);
    same("P.8 سماحٌ ثانٍ ٤٠٩، ولخطّة Bionic AI نفسِها ٤٠٠", [(await call("POST", `/api/physio/plans/${DR}/parallel-permit`, S[SUP], { reason: "مرّةً ثانية" })).json?.code,
      (await call("POST", `/api/physio/plans/${OB}/parallel-permit`, S[SUP], { reason: "خطأ" })).json?.code], ["parallel_already_permitted", "parallel_not_manual"]);

    const PC = await mkPatient("مريض الموازية المعتمَدة");
    const OC = await mkPlan(PC, "خطّة Bionic AI للظهر", ["laser", "exercise"]);
    const MC = await mkPlan(PC, "خطّة يدوية بدأت", ["laser"], { origin: "manual", phases: [] });
    const [sC, vC] = [await sessionsOf(MC), await visitsOf(PC)];
    const rc = await run(MC, S[T1], { items: items({ laser: { done: true } }) });
    const todayRow = (await call("GET", `/api/physio/today`, S[T1])).json?.plans?.find((p: any) => p.planId === MC);
    const listRow = (await call("GET", `/api/patients/${PC}/physio-plans`, S[T1])).json?.plans?.find((p: any) => p.id === MC);
    same("P.9 **يدويةٌ معتمَدة بلا سماح** (اعتُمدت قبل القاعدة أو في سباقٍ مع اعتماد Bionic AI): التنفيذُ ٤٠٩ بلا جلسةٍ ولا زيارة، و«جلسات اليوم» وملفُّ المريض بلا «تنفيذ»",
      [rc.status, rc.json?.code, await sessionsOf(MC) - sC, await visitsOf(PC) - vC, todayRow?.parallelBlocked, listRow?.parallelBlocked, listRow?.canExecute, (await plan(MC, S[T1])).json?.canExecute],
      [409, PARALLEL_OPUS_CODE, 0, 0, true, true, false, false]);
    //  P.10 — **السباق**: اعتمادُ خطّة Bionic AI يأخذ قفلَ المريض ثمّ يُعتمد؛ «بدء العلاج» و«اعتماد» اليدوية في اللحظة نفسِها ينتظرانه ثمّ يريانه.
    const PR = await mkPatient("مريض السباق");
    const OR = await mkPlan(PR, "خطّة Bionic AI تُعتمد الآن", ["laser", "exercise"], { status: "pending" });
    const MR1 = await mkPlan(PR, "يدويةٌ تبدأ في اللحظة نفسِها", ["laser"], { origin: "manual", status: "draft", phases: [] });
    const MR2 = await mkPlan(PR, "يدويةٌ تُعتمد في اللحظة نفسِها", ["laser"], { origin: "manual", status: "pending", phases: [] });
    const race = await pool.connect();
    try {
      await race.query("BEGIN");
      await race.query(`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), $1)`, [PR]);
      await race.query(`UPDATE physio_plans SET status = 'approved' WHERE id = $1`, [OR]);
      const pa = call("POST", `/api/physio/plans/${MR1}/activate`, S[SPEC]);
      const pd = call("POST", `/api/physio/plans/${MR2}/approve`, S[SUP]);
      await new Promise((r) => setTimeout(r, 400));
      await race.query("COMMIT");
      const [a, d] = [await pa, await pd];
      same("P.10 **السباق**: «بدء العلاج» و«اعتماد» يدويةٍ في لحظة اعتماد خطّة Bionic AI ينتظران قفلَ المريض ثمّ يُردّان ٤٠٩ — لا تبدأ خطّتان معاً",
        [a.status, a.json?.code, d.status, d.json?.code, (await q(`SELECT array_agg(status ORDER BY id) AS s FROM physio_plans WHERE id IN ($1, $2)`, [MR1, MR2]))[0].s],
        [409, PARALLEL_OPUS_CODE, 409, PARALLEL_OPUS_CODE, ["draft", "pending"]]);
    } finally { try { await race.query("ROLLBACK"); } catch { /* */ } race.release(); }
    //  P.11 — **والعكس لا يقع أصلاً**: اعتمادُ خطّة Bionic AI يُردّ ما دامت للمريض خطّةٌ معتمَدة (`patient_has_active_plan` «أوقفها أوّلاً») — فاليدويةُ القائمة لا تقف بصمت.
    const PK = await mkPatient("مريض اليدوية القائمة");
    await mkPlan(PK, "يدويةٌ معتمَدة قائمة", ["laser"], { origin: "manual", phases: [] });
    const OK = await mkPlan(PK, "خطّة Bionic AI تنتظر الاعتماد", ["laser", "exercise"], { status: "pending" });
    const examK = await signPacemakerExam(PK);
    const jobK = Number((await q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, status, finished_at)
        VALUES ($1, $2, $3, 'write', 'manual', 'x', 'succeeded', now()) RETURNING id`, [PK, examK, B1]))[0].id);
    await q(`UPDATE physio_plans SET agent_job_id = $1 WHERE id = $2`, [jobK, OK]);
    const ak = await approveOpusPlanVersioned(OK, { fromProposal: true, agentJobId: jobK, proposalHash: proposalHashOf(jobK, {}) }, { userId: SUP, name: "سليم" },
      { opusStaleness: async () => null, hasActivePlan, saveDraftProtocolTx: async () => { throw new Error("unreachable"); } });
    same("P.11 **اعتمادُ خطّة Bionic AI يُردّ ما دامت يدويةٌ معتمَدة قائمة** — فلا تقف اليدويةُ بصمتٍ بعد اعتمادها",
      [ak.ok, (ak as any).code, (await q(`SELECT status FROM physio_plans WHERE id = $1`, [OK]))[0].status], [false, "patient_has_active_plan", "pending"]);

    same("P.12 **أُوقفت خطّةُ Bionic AI** ⟵ اليدويةُ تُنفَّذ بلا سماح", [(await call("POST", `/api/physio/plans/${OC}/stop`, S[SUP], { reason: "انتهت حالةُ الظهر" })).status,
      (await plan(MC, S[T1])).json?.parallelOpus, (await run(MC, S[T1], { items: items({ laser: { done: true } }) })).status], [200, null, 200]);
    same("P.13 ولا سماحَ بلا خطّة Bionic AI نافذة", [(await call("POST", `/api/physio/plans/${MC}/parallel-permit`, S[SUP], { reason: "لا داعي" })).json?.code], ["no_parallel_opus"]);

    console.log("\n── م٢. ترحيل ٢٠٩ — ما يُنفَّذ يومَ النشر يبقى ──");
    const PD = await mkPatient("مريض يوم النشر");
    await mkPlan(PD, "خطّة Bionic AI قائمة", ["laser", "exercise"]);
    const MD = await mkPlan(PD, "يدويةٌ تُنفَّذ يوم النشر", ["laser"], { origin: "manual", phases: [] });
    const DD = await mkPlan(PD, "يدويةٌ مسوّدة يوم النشر", ["laser"], { origin: "manual", status: "draft", phases: [] });
    const runMig = async () => { const c = await pool.connect(); try { await c.query("BEGIN"); await c.query(migration209.sql); await c.query("COMMIT"); } finally { c.release(); } };
    await runMig();
    const mrow = await q(`SELECT id, parallel_permit_by, parallel_permit_by_name, parallel_permit_reason FROM physio_plans WHERE id IN ($1, $2) ORDER BY id`, [MD, DD]);
    const mau = async () => Number((await q(`SELECT count(*) FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'parallel_permit'`, [MD]))[0].count);
    same("G.1 **المعتمَدةُ يوم النشر تُعطى سماحاً باسم الترحيل وسطرَ تدقيق، والمسوّدةُ لا**",
      [mrow.map((r) => [Number(r.id), r.parallel_permit_by, r.parallel_permit_by_name, r.parallel_permit_reason ? "set" : null]), await mau()],
      [[[MD, null, "ترحيل 209", "set"], [DD, null, null, null]], 1]);
    same("G.2 وتُنفَّذ، وصفحتُها تقول «سُمح بها» باسم الترحيل", [(await run(MD, S[T1], { items: items({ laser: { done: true } }) })).status,
      (await plan(MD, S[T1])).json?.parallelOpus?.permit?.byMigration], [200, true]);
    await runMig();
    same("G.3 **والتشغيلُ الثاني لا يكتب شيئاً** (idempotent)", [await mau(), (await q(`SELECT count(*) FROM pg_constraint WHERE conname = 'ck_pp_parallel_permit'`))[0].count], [1, "1"]);
    let ckErr = "";
    try { await q(`UPDATE physio_plans SET parallel_permit_at = now(), parallel_permit_reason = NULL WHERE id = $1`, [DD]); } catch (e: any) { ckErr = String(e?.message ?? e); }
    check(/ck_pp_parallel_permit/.test(ckErr), "G.4 **القيد**: سماحٌ بلا سبب يُرفض في القاعدة", ckErr);

    // ══ ب. ورقةُ تمارين البيت ════════════════════════════════════════════════════════════════════════════════
    console.log("\n── ب. ورقةُ تمارين البيت (الثغرةُ ٣) ──");
    const PH = await mkPatient("مريض ورقة البيت");
    const OH = await mkPlan(PH, "خطّة Bionic AI بالجزأين", ["laser", "exercise"]);
    const hsOf = async (s: string) => (await plan(OH, s)).json?.homeSheet;
    const un = await hsOf(S[T1]);
    same("H.1 **قبل الإسناد**: لا يطبعها إلّا المعتمِد، والسببُ «بانتظار الإسناد»", [un?.canPrint, un?.canSend, /بانتظار الإسناد/.test(un?.blockedReason ?? ""),
      (await hsOf(S[SUP]))?.canPrint, (await hsOf(S[ADMIN]))?.canPrint], [false, false, true, true, true]);
    await call("PUT", `/api/physio/plans/${OH}/part-assignments`, S[SUP], { devices: T1, exercises: T4 });
    const h1 = await hsOf(S[T1]), h4 = await hsOf(S[T4]), h5 = await hsOf(S[T5]);
    same("H.2 **بعد الإسناد**: حاملةُ التمارين (مريم) تطبع وترسل، ومُسنَدُ الأجهزة (علي) وزميلُ الفرع (نور) لا — والسببُ يسمّي مريم",
      [h4?.canPrint, h4?.canSend, h1?.canPrint, h1?.canSend, /مريم/.test(h1?.blockedReason ?? ""), h5?.canPrint, (await hsOf(S[SPEC]))?.canPrint],
      [true, true, false, false, true, false, false]);
    const tg = (s: string) => call("POST", `/api/physio/plans/${OH}/home-sheet/telegram`, s, {});
    const [tg1, tg4, tgS] = [await tg(S[T1]), await tg(S[T4]), await tg(S[SUP])];
    same("H.3 **الخادمُ يحرس الإرسال**: علي ٤٠٣ برمزه، ومريم والمشرفُ يعبران الحارسَ (ثمّ يقفان عند البوت أو الملفّ — لا ٤٠٣)",
      [tg1.status, tg1.json?.code, /مريم/.test(tg1.json?.error ?? ""), tg4.status !== 403, tgS.status !== 403], [403, "home_sheet_exercise_holders_only", true, true, true]);
    const sub = (await call("POST", `/api/physio/substitutes`, S[T4], { substituteId: T5, reason: "إجازة", planId: OH, part: "exercises", dateFrom: today, dateTo: today })).json?.substitution;
    same("H.4 **بديلُ مريم المعتمَد النافذ** (نور) يطبع ويرسل — قبل الاعتماد لا", [(await hsOf(S[T5]))?.canPrint,
      (await call("POST", `/api/physio/substitutes/${sub?.id}/decide`, S[SUP], { decision: "approve" })).status, (await hsOf(S[T5]))?.canPrint, (await tg(S[T5])).status !== 403],
      [false, 200, true, true]);
    const PNE = await mkPatient("مريض بلا تمارين");
    const ONE = await mkPlan(PNE, "خطّة Bionic AI أجهزةٌ وحدها", ["laser"], { phases: [] });
    await call("PUT", `/api/physio/plans/${ONE}/part-assignments`, S[SUP], { devices: T1 });
    const hne = (await plan(ONE, S[T1])).json?.homeSheet;
    same("H.6 **خطّةٌ بلا جزء «تمارين»**: السببُ يقول ذلك لا «بانتظار الإسناد»", [hne?.canPrint, /بلا جزء «تمارين»/.test(hne?.blockedReason ?? ""),
      /بانتظار الإسناد/.test(hne?.blockedReason ?? ""), (await plan(ONE, S[SUP])).json?.homeSheet?.canPrint], [false, true, false, true]);
    const PMH = await mkPatient("مريض ورقة يدوية");
    const MH = await mkPlan(PMH, "يدوية بتمارين", ["laser"], { origin: "manual" });
    const hm = (await plan(MH, S[T1])).json?.homeSheet;
    same("H.5 **اليدويةُ كما كانت**: يطبعها كلُّ قارئ ويرسلها فريقُ الفرع", [hm?.canPrint, hm?.canSend, hm?.blockedReason, (await plan(MH, S[SPEC])).json?.homeSheet?.canPrint,
      (await call("POST", `/api/physio/plans/${MH}/home-sheet/telegram`, S[T1], {})).status !== 403], [true, true, null, true, true]);
    //  §4.hj التكملة ٢ (طلبُ المالك ٢٠٢٦-١٢-٠٥) — **الاستقبالُ يطبع ورقةَ البيت ليعطيها المريض**، لخطّة Bionic AI واليدوية — ولا يرسلها (٤٠٣).
    const hr = await hsOf(S[REC]), hrm = (await plan(MH, S[REC])).json?.homeSheet;
    same("H.7 **الاستقبالُ يطبع ورقةَ البيت ولا يرسلها**: خطّةُ Bionic AI واليدوية، والإرسالُ ⟵ ٤٠٣",
      [hr?.canPrint, hr?.canSend, hr?.blockedReason ?? null, hrm?.canPrint, hrm?.canSend, (await tg(S[REC])).status,
        (await call("POST", `/api/physio/plans/${MH}/home-sheet/telegram`, S[REC], {})).status, (await plan(OH, S[REC])).json?.printOnly],
      [true, false, null, true, false, 403, 403, true]);

    // ══ ط. العلامةُ الطارئة و«تسجيل زيارة» (§4.iv التكملة ٢ — واقعةُ WB-03323) ═══════════════════════════════════════════
    console.log("\n── ط. العلامةُ الطارئة تمنع جلسةَ «تسجيل زيارة» ──");
    //  الصلاحياتُ تُقرأ حيّاً من صفّ الحساب (`applyFreshUser`) — فمفتاحا التعديل والحذف على الصفّ.
    await q(`UPDATE system_users SET can_edit_visits = true, can_delete_visits = true WHERE id = $1`, [REC]);
    const RECV = hdr({ userId: REC, displayName: NAMES[REC], role: "reception", roles: ["reception"], branchId: B1, isAdmin: false, accessibleBranches: [B1],
      permissions: { canAddPatients: true, canEditVisits: true, canDeleteVisits: true }, shift: "morning" });
    const signRf = async (patientId: number, rf: Record<string, "yes" | "no">) => Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id,
        doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
      SELECT $1, pc.id, 'physiotherapy', $2, $3, 'مصطفى', 'ألم أسفل الظهر', '{}'::jsonb, $4::jsonb, now() FROM patient_cases pc
       WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`,
      [patientId, B1, SPEC, JSON.stringify(minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no" }, module: { condition: "nonspecific" }, redFlags: rf as any }))]))[0].id);
    const PE = await mkPatient("مريض ذيل الفرس");
    await signRf(PE, { cauda_equina: "yes" });
    const yday = baghdadTodayYmd(new Date(Date.now() - 86_400_000));
    const addV = (body: Record<string, unknown>) => call("POST", `/api/visits`, RECV, { patientId: PE, branchId: B1, details: "زيارة", notes: null, confirmSameDay: true, ...body });
    const vE0 = await visitsOf(PE);
    const e1 = await addV({ treatmentType: "تمارين تأهيلية", details: "جلسة علاج طبيعي" });
    const e1b = await addV({ treatmentType: "روبوت", details: "جلسة علاج طبيعي", confirmSameDay: false });
    const v1 = await visitsOf(PE);
    same("V.1 **معاينةٌ موقَّعة بذيل الفرس «نعم»** ⟵ «تسجيل زيارة جلسة علاج طبيعي» (تمارين تأهيلية · روبوت بلا تأكيد اليوم) ٤٠٩ `red_flag_emergency` بنصّ الإحالة ولا زيارة",
      [e1.status, e1.json?.code, /إحالةٌ لا علاج/.test(e1.json?.message ?? ""), (e1.json?.flags ?? []).includes("cauda_equina"), e1b.status, e1b.json?.code, v1 - vE0],
      [409, "red_flag_emergency", true, true, 409, "red_flag_emergency", 0]);
    const b1 = await addV({ treatmentType: "تمارين تأهيلية", details: "خدمة جديدة" });
    const b2 = await addV({ treatmentType: "تمارين تأهيلية", details: "زيارة", visitReason: "training" });
    same("V.1b **طلبٌ مصنوع لا يُعفي**: نوعُ علاجٍ طبيعيّ بتفاصيل «خدمة جديدة» أو بسبب «تدريب» ٤٠٩ ولا زيارة",
      [b1.status, b1.json?.code, b2.status, (await visitsOf(PE)) - v1], [409, "red_flag_emergency", 409, 0]);
    const c1 = await addV({ treatmentType: "استشارة طبية", details: "استشارة" });
    const n1 = await addV({ treatmentType: null, details: "مراجعة أطراف" });
    const y1 = await addV({ treatmentType: "تمارين تأهيلية", details: "جلسة علاج طبيعي", customDate: yday });
    same("V.2 **ما ليس جلسةً يبقى**: «استشارة طبية» وزيارةٌ بلا نوع علاجٍ طبيعيّ ٢٠١ — **وجلسةٌ بتاريخ أمس** (قبل يوم المعاينة الطارئة) ٢٠١",
      [c1.status, n1.status, y1.status, (await visitsOf(PE)) - v1], [201, 201, 201, 3]);
    const p1 = await call("PATCH", `/api/visits/${c1.json?.id}`, RECV, { details: "استشارة", notes: null, treatmentType: "تمارين تأهيلية" });
    const p1Row = (await q(`SELECT treatment_type FROM visits WHERE id = $1`, [c1.json?.id]))[0];
    const p2 = await call("PATCH", `/api/visits/${y1.json?.id}`, RECV, { details: "جلسة علاج طبيعي", notes: "ملاحظةٌ مصحَّحة", treatmentType: "تمارين تأهيلية", customDate: yday });
    const p3 = await call("PATCH", `/api/visits/${y1.json?.id}`, RECV, { details: "جلسة علاج طبيعي", notes: "ملاحظةٌ مصحَّحة", treatmentType: "تمارين تأهيلية", customDate: today });
    const p3Day = (await q(`SELECT to_char(visit_date + interval '3 hours', 'YYYY-MM-DD') AS d FROM visits WHERE id = $1`, [y1.json?.id]))[0].d;
    const d1 = await call("DELETE", `/api/visits/${n1.json?.id}`, RECV);
    same("V.3 **التعديلُ لا يصنع جلسةً في يومٍ طارئ**: الاستشارةُ ⟵ «تمارين تأهيلية» ٤٠٩ ولا تتغيّر، وملاحظةُ جلسة أمس ٢٠٠، ونقلُ جلسة أمس إلى اليوم ٤٠٩ ويبقى يومُها — والحذفُ ٢٠٠",
      [p1.status, p1.json?.code, p1Row.treatment_type, p2.status, p3.status, p3.json?.code, p3Day, d1.status],
      [409, "red_flag_emergency", "استشارة طبية", 200, 409, "red_flag_emergency", yday, 200]);
    await signRf(PE, { cauda_equina: "no" });
    const ok1 = await addV({ treatmentType: "تمارين تأهيلية", details: "جلسة علاج طبيعي" });
    const ok2 = await call("PATCH", `/api/visits/${c1.json?.id}`, RECV, { details: "استشارة", notes: null, treatmentType: "تمارين تأهيلية" });
    same("V.4 **معاينةٌ أحدث تُجاب فيها العلامة «لا»** ⟵ الجلسةُ ٢٠١ والتعديلُ إلى جلسة ٢٠٠", [ok1.status, ok2.status], [201, 200]);
    const PN = await mkPatient("مريض بلا طارئة");
    same("V.5 **مريضٌ بلا معاينة**: الجلسةُ كما كانت ٢٠١", [(await call("POST", `/api/visits`, RECV, { patientId: PN, branchId: B1, details: "جلسة", treatmentType: "تمارين تأهيلية" })).status], [201]);
  } finally {
    httpServer.close();
  }
  console.log(failures ? `\n❌ ${failures} فشل` : "\n✅ كلُّ التأكيدات نجحت");
  await pool.end();
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => { console.error(e); try { await pool.end(); } catch { /* */ } process.exit(1); });
