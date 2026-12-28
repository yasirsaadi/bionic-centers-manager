// الأوراقُ المطبوعة لكلّ جزء ولافتةُ «نسخةٌ أحدث» وإقرارُها (§4.hj — ترحيل ٢١٠، المرحلةُ الخامسة من «المعاينة ⟵ خطّة Bionic AI»).
// `npm run test:physio-sheets` — القواعدُ الصرفة ثمّ النقاطُ الحقيقية بتطبيق Express الحقيقيّ على Postgres محلّي.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-sheets-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import express from "express";
import { readFileSync } from "fs";
import { createServer } from "http";
import { sql } from "drizzle-orm";
import { pool, db } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { baghdadTodayYmd } from "@shared/visit_date";
import { isBroadcastWrite } from "./live/updates";
import { bannerBaseline, diffForPart, PART_DIFF_SECTIONS } from "@shared/physio_plan_sheets";
import type { PlanDiff } from "@shared/physio_plan_versions";
import * as versions from "./physio_agent/versions";
import * as migration210 from "./migrations/210_physio_plan_sheets_acks";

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

const PORT = Number(process.env.PHYSIO_SHEETS_TEST_PORT) || 7063;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-الأوراق-والإقرار";
const B1 = 9951;
const SUP = 9961, SPEC = 9962, T1 = 9963, T3 = 9964, T4 = 9965, REC = 9966, APH = 9967, MGR = 9968, REC2 = 9969;
const B2 = 9952;
const IDS = [SUP, SPEC, T1, T3, T4, REC, APH, MGR, REC2];
const NAMES: Record<number, string> = { [SUP]: "سليم", [SPEC]: "مصطفى", [T1]: "علي", [T3]: "زينب", [T4]: "مريم", [REC]: "الاستقبال", [APH]: "حسن المعتمِد",
  [MGR]: "مدير الفرع", [REC2]: "استقبال فرعٍ آخر" };

async function main() {
  // ══ ق. القواعدُ الصرفة ══════════════════════════════════════════════════════════════════════════════════════
  console.log("\n── ق. القواعدُ الصرفة ──");
  const d: PlanDiff = { empty: false, sections: (["dose", "devices", "phases", "exercises", "homeProgram", "goals", "measures", "forbidden"] as const)
    .map((key) => ({ key, labelAr: key, changes: [{ kind: "changed" as const, target: key, labelAr: key, by: "approver" as const }] })) };
  same("Q.1 **ما تغيّر في جزئك**: الأجهزةُ لحاملها، والمراحلُ والتمارينُ وبرنامجُ البيت لحامل التمارين، والجرعةُ والممنوعُ للاثنين — والأهدافُ والمقاييسُ لا تطلب إقراراً",
    [diffForPart(d, "devices").sections.map((s) => s.key), diffForPart(d, "exercises").sections.map((s) => s.key),
      diffForPart({ empty: false, sections: [d.sections[5], d.sections[6]] }, "devices").empty, PART_DIFF_SECTIONS.devices.includes("goals")],
    [["dose", "devices", "forbidden"], ["dose", "phases", "exercises", "homeProgram", "forbidden"], true, false]);
  same("Q.2 **أساسُ اللافتة** أعلى ما رآه حاملُ الجزء — ولا شيءَ يُعرف ⟵ لا أساس", [bannerBaseline([1, 3, null, 2]), bannerBaseline([null, undefined]), bannerBaseline([0, -1])], [3, null, null]);
  same("Q.3 الكتاباتُ الجديدة تبثّ الإشارةَ الحيّة", ["/api/physio/plans/5/part-ack", "/api/physio/plans/5/sheets/devices/printed"].map((p) => isBroadcastWrite("POST", p)), [true, true]);

  // ══ التجهيز ═══════════════════════════════════════════════════════════════════════════════════════════════════
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع أوراق ١') ON CONFLICT DO NOTHING`, [B1]);
  const users: [number, string, Record<string, unknown>][] = [
    [SUP, "branch_manager", { can_supervise_physio: true }], [SPEC, "physio_specialist", {}], [T1, "therapist", {}], [T3, "physio_trainer", {}], [T4, "therapist", {}],
    [REC, "reception", {}], [APH, "therapist", { can_supervise_physio: true }],
    //  §4.hj التكملة ٢ — مديرُ فرعٍ بلا إشراف، واستقبالُ فرعٍ آخر.
    [MGR, "branch_manager", {}], [REC2, "reception", { branch: B2 }],
  ];
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع أوراق ٢') ON CONFLICT DO NOTHING`, [B2]);
  for (const [id, role, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_supervise_physio)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, $7)`, [id, `ps-${id}`, NAMES[id], role, (extra.branch as number) ?? B1, JSON.stringify([(extra.branch as number) ?? B1]),
               extra.can_supervise_physio === true]);
  }
  const S = Object.fromEntries(users.map(([id, role, extra]) => [id, hdr({ userId: id, displayName: NAMES[id], role, roles: [role], branchId: (extra.branch as number) ?? B1, isAdmin: false,
    accessibleBranches: [(extra.branch as number) ?? B1], permissions: id === SUP || id === APH ? { canSupervisePhysio: true } : {}, shift: "morning" })])) as Record<number, string>;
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
  /** §4.kk — حذفُ المشرف طلبٌ (٤٠٩) ينفّذه اعتمادُ المسؤول. */
  const deleteViaOwner = async (path: string, session: string) => {
    const r = await fetch(`${BASE}${path}`, { method: "DELETE", headers: { "content-type": "application/json", "x-test-session": session, "x-approval-reason": encodeURIComponent("خطأ في الإدخال") } });
    const sent: any = await r.json().catch(() => null);
    const owner = Buffer.from(JSON.stringify({ userId: null, displayName: "المسؤول", role: "admin", branchId: B1, isAdmin: true, permissions: {} })).toString("base64");
    return call("POST", `/api/supervisor-requests/${sent?.requestId}/approve`, owner, {});
  };
  const today = baghdadTodayYmd();
  const dev = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((r) => [r.code, Number(r.id)]));
  await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) SELECT id, $1, true FROM devices ON CONFLICT DO NOTHING`, [B1]);
  //  التمارينُ ذواتُ الصور أوّلاً — فورقةُ التمارين تُفحص بصورها (و.٧).
  const EX = (await q(`SELECT id FROM physio_exercises WHERE NOT is_archived ORDER BY (jsonb_array_length(images) > 0) DESC, id LIMIT 4`)).map((r) => Number(r.id));
  let ptSeq = 0;
  const mkPatient = async (label: string) => {
    const id = (await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id, is_physiotherapy)
        VALUES ($1, $2, $3, '40', 'physio', $4, true) RETURNING id`, [`${label} ${MARK}`, `0771${String(2000000 + ++ptSeq).slice(1)}`, MARK, B1]))[0].id;
    await q(`INSERT INTO patient_cases (patient_id, case_type) VALUES ($1, 'physiotherapy')`, [id]);
    return Number(id);
  };
  const mkPlan = async (patientId: number, title: string, codes: string[]) => {
    const id = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, origin, decided_at, decided_by, decided_by_name, total_sessions,
        sessions_per_week, session_minutes, created_by, created_by_name)
      VALUES ($1, $2, $3, 'approved', 'opus', now(), $4, 'سليم', 12, 3, 45, $5, 'مصطفى') RETURNING id`, [patientId, B1, title, SUP, SPEC]))[0].id);
    for (const [i, c] of codes.entries()) await q(`INSERT INTO physio_plan_devices (plan_id, device_id, minutes, centre_use, display_order) VALUES ($1, $2, 15, 'core', $3)`, [id, dev[c], i]);
    const ph = (await q(`INSERT INTO physio_plan_phases (plan_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'المرحلة 1', 'P', 1, 12) RETURNING id`, [id]))[0].id;
    for (const [j, x] of [EX[0], EX[1]].entries()) await q(`INSERT INTO physio_plan_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [ph, x, j]);
    //  النسخةُ ١ (الاعتماد) — كما تُكتب لخطّة Bionic AI بعد المرحلة الثالثة.
    await db.transaction(async (tx) => {
      const plan = ((await tx.execute(sql`SELECT * FROM physio_plans WHERE id = ${id} FOR UPDATE`)) as any).rows[0];
      await versions.ensureVersionOneTx(tx, plan, { userId: SUP, name: "سليم" });
    });
    return id;
  };
  const writeV = async (planId: number, fn: (s: any) => void) => db.transaction(async (tx) => {
    const plan = ((await tx.execute(sql`SELECT * FROM physio_plans WHERE id = ${planId} FOR UPDATE`)) as any).rows[0];
    const cur = (await versions.currentVersionTx(tx, plan))!;
    const s = JSON.parse(JSON.stringify(cur.snapshot)); fn(s);
    const P = versions._private as any;
    await P.writeVersionTx(tx, plan, s, P.proofOf({ snapshot: s }, "direct_edit"), { version: cur.version + 1, how: "direct_edit", reason: "اختبار", gateLog: [], actor: { userId: SUP, name: "سليم" } });
    await P.notifyVersionedTx(tx, plan, cur.version + 1, "direct_edit", "اختبار", { userId: SUP, name: "سليم" });
    return cur.version + 1;
  });
  const items = (o: Record<string, { done: boolean; note?: string; minutes?: number }>) => Object.entries(o).map(([c, v]) => ({ deviceId: dev[c], done: v.done,
    minutes: v.minutes ?? null, note: v.note ?? null }));
  const exs = (ids: number[]) => ids.map((x) => ({ exerciseId: x, done: true, note: null }));
  //  §4.hr — the suite records several same-type sessions per day; the same-day warning is tested in physio-execution/visit-date-rule
  const run = (planId: number, s: string, body: any) => call("POST", `/api/physio/plans/${planId}/sessions`, s, { confirmSameDay: true, ...body });
  const assign = (planId: number, s: string, body: any) => call("PUT", `/api/physio/plans/${planId}/part-assignments`, s, body);
  const plan = async (planId: number, s: string) => (await call("GET", `/api/physio/plans/${planId}`, s)).json;
  const ack = (planId: number, s: string, part: string, version: number, date?: string) => call("POST", `/api/physio/plans/${planId}/part-ack`, s, { part, version, ...(date ? { date } : {}) });
  const sheet = (planId: number, s: string, which: string) => call("GET", `/api/physio/plans/${planId}/sheets/${which}`, s);
  const printed = (planId: number, s: string, which: string, version: number) => call("POST", `/api/physio/plans/${planId}/sheets/${which}/printed`, s, { version });
  const lastOutbox = async () => Number((await q(`SELECT COALESCE(max(id), 0) AS m FROM staff_notification_outbox`))[0].m);

  const PA = await mkPatient("مريض الأوراق");
  const P1 = await mkPlan(PA, "خطّة الأوراق", ["electro", "exercise"]);

  try {
    console.log("\n── أ. الأوراقُ ومَن يقرؤها ──");
    await assign(P1, S[SUP], { devices: T1, exercises: T3 });
    const sup1 = await plan(P1, S[SUP]);
    const t1v = await plan(P1, S[T1]);
    same("A.1 **مَن يفتح أيَّ ورقة**: المعتمِدُ الثلاث، وعلي ورقةَ الأجهزة وحدها، والأخصائيُّ نسخةَ الملفّ، والاستقبالُ لا شيء",
      [sup1?.assignment?.sheets, t1v?.assignment?.sheets, (await plan(P1, S[SPEC]))?.assignment?.sheets],
      [{ file: true, devices: true, exercises: true }, { file: false, devices: true, exercises: false }, { file: true, devices: false, exercises: false }]);
    const s1 = await sheet(P1, S[T1], "devices");
    same("A.2 **الورقةُ من النسخة النافذة** برقمها وبصمتها وترويستها — وغيرُ حاملها ⟵ ٤٠٣",
      [s1.status, s1.json?.version, s1.json?.snapshotHash === (await q(`SELECT snapshot_hash FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [P1]))[0].snapshot_hash,
        s1.json?.plan?.patient?.name?.includes(MARK), s1.json?.plan?.branchName, s1.json?.snapshot?.devices?.map((x: any) => x.deviceCode),
        (await sheet(P1, S[T3], "devices")).json?.code, (await sheet(P1, S[T1], "file")).json?.code, (await sheet(P1, S[T3], "file")).status,
        (await sheet(P1, S[T1], "x")).json?.code],
      [200, 1, true, true, "فرع أوراق ١", ["electro", "exercise"], "sheet_forbidden", "sheet_forbidden", 403, "sheet_invalid"]);
    const f1 = await sheet(P1, S[SUP], "file");
    same("A.3 **نسخةُ الملفّ بلوح الإسناد**: مُسنَدا الجزأين، و«مَن أقرّ» للمعتمِد", [f1.status, f1.json?.parts?.map((p: any) => [p.part, p.assignee?.name, p.assignedVersion]),
      f1.json?.acks?.devices?.map((a: any) => [a.name, a.needsAck])], [200, [["devices", "علي", 1], ["exercises", "زينب", 1]], [["علي", false]]]);
    same("A.4 **لا لافتةَ لمن أُسند إليه على النسخة النافذة**", [t1v?.assignment?.versionNotices, (await plan(P1, S[T3]))?.assignment?.versionNotices], [[], []]);
    {
      //  مراجعةُ Codex على #817 — **جرعةُ ورقة التمارين من النسخة**: تعديلُ بطاقة المكتبة بعد النسخة لا يغيّر الجرعةَ المطبوعة،
      //  وعددُ الجلسات المنفَّذة يصل مع الورقة («المرحلةُ الحاليّة» بقاعدة التنفيذ).
      const ex1 = await sheet(P1, S[SUP], "exercises");
      const first = ex1.json?.snapshot?.phases?.[0]?.exercises?.[0];
      const exId = Number(first?.exerciseId);
      const before = JSON.stringify(first?.cardDose ?? null);
      //  مراجعةُ Codex على #819 — القيمتان الأصليّتان تُحفظان وتُعادان كما كانتا (ولو كانت `sets` فارغة) في `finally`.
      const orig = (await q(`SELECT sets, updated_at FROM physio_exercises WHERE id = $1`, [exId]))[0];
      let after: string;
      try {
        await q(`UPDATE physio_exercises SET sets = COALESCE(sets, 0) + 7, updated_at = now() + interval '1 second' WHERE id = $1`, [exId]);
        after = JSON.stringify((await sheet(P1, S[SUP], "exercises")).json?.snapshot?.phases?.[0]?.exercises?.[0]?.cardDose ?? null);
      } finally {
        await q(`UPDATE physio_exercises SET sets = $2, updated_at = $3 WHERE id = $1`, [exId, orig?.sets ?? null, orig?.updated_at ?? null]);
      }
      const restored = (await q(`SELECT sets, updated_at FROM physio_exercises WHERE id = $1`, [exId]))[0];
      same("A.5ب **الصفُّ يعود كما كان** (`sets` و`updated_at`)", [restored?.sets ?? null, String(restored?.updated_at ?? null)], [orig?.sets ?? null, String(orig?.updated_at ?? null)]);
      same("A.5 **الجرعةُ الاحتياطيةُ من النسخة لا من المكتبة الآن**، و`sessionsSoFar` في ردّ الورقة",
        [ex1.status, before === after, typeof ex1.json?.sessionsSoFar], [200, true, "number"]);
    }

    // ══ ر. الاستقبالُ يعرض الخطّةَ ويطبعها (طلبُ المالك ٢٠٢٦-١٢-٠٥ — §4.hj التكملة ٢) ═════════════════════════════════════
    console.log("\n── ر. الاستقبالُ يعرض ويطبع — ولا يكتب ولا يقرّ ──");
    {
      const PR = await mkPlan(PA, "خطّة الاستقبال", ["electro", "exercise"]);
      await assign(PR, S[SUP], { devices: T1, exercises: T3 });
      const lst = await call("GET", `/api/patients/${PA}/physio-plans`, S[REC]);
      const rv = await call("GET", `/api/physio/plans/${PR}`, S[REC]);
      same("ر.١ **الاستقبالُ يفتح خطّةَ Bionic AI المعتمَدة من ملفّ المريض**: القائمةُ ثمّ الصفحةُ للطباعة وحدها — ورقتا الأجزاء لا نسخةُ الملفّ، "
        + "وورقةُ البيت تُطبع ولا تُرسَل، ولا إسنادَ ولا إيقافَ ولا تنفيذ",
        [lst.status, (lst.json?.plans ?? []).some((p: any) => p.id === PR && p.canExecute === false && !p.stub), rv.status, rv.json?.printOnly, rv.json?.assignment?.sheets,
          rv.json?.homeSheet?.canPrint, rv.json?.homeSheet?.canSend, rv.json?.assignment?.canAssign, rv.json?.assignment?.canClose, rv.json?.canExecute, rv.json?.canWrite,
          rv.json?.canApprove, rv.json?.canDelete, rv.json?.canClose, rv.json?.canOpusEdit],
        [200, true, 200, true, { file: true, devices: true, exercises: true }, true, false, false, false, false, false, false, false, false, false]);
      const pv = await call("GET", `/api/physio/plans/${PR}/plan-view`, S[REC]);
      const dv = await sheet(PR, S[REC], "devices");
      const xv = await sheet(PR, S[REC], "exercises");
      same("ر.٢ **الخطّةُ كاملةً للمعالج وورقتا الأجهزة والتمارين** ⟵ ٢٠٠ من النسخة النافذة، بلا خلاصة الطبيب، وليس حاملَ جزء؛ ونسخةُ الملفّ ⟵ ٢٠٠ (التكملة ٣) بلا «مَن أقرّ»",
        [pv.status, pv.json?.view?.draft, pv.json?.view?.version, pv.json?.summary ?? null, dv.status, dv.json?.version, dv.json?.holder, xv.status, xv.json?.holder,
          (await sheet(PR, S[REC], "file")).status, (await sheet(PR, S[REC], "file")).json?.holder, (await sheet(PR, S[REC], "file")).json?.acks ?? null],
        [200, false, 1, null, 200, 1, false, 200, false, 200, false, null]);
      const acksBefore = Number((await q(`SELECT count(*)::int AS n FROM physio_plan_part_acks WHERE plan_id = $1`, [PR]))[0].n);
      const pr1 = await printed(PR, S[REC], "exercises", 1);
      const pr2 = await printed(PR, S[REC], "devices", 1);
      const prints = await q(`SELECT sheet, printed_by, version FROM physio_plan_sheet_prints WHERE plan_id = $1 ORDER BY id`, [PR]);
      same("ر.٣ **طباعةُ الاستقبال تُسجَّل ولا تكون إقراراً**: سطرا طباعةٍ باسمه ونسختهما، ولا صفَّ إقرار، ولا سطرَ تدقيق «part_ack»",
        [pr1.status, pr1.json?.acknowledged, pr2.status, pr2.json?.acknowledged, prints.map((r) => [r.sheet, Number(r.printed_by), r.version]),
          Number((await q(`SELECT count(*)::int AS n FROM physio_plan_part_acks WHERE plan_id = $1`, [PR]))[0].n) - acksBefore,
          Number((await q(`SELECT count(*)::int AS n FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'part_ack' AND user_id = $2`, [PR, REC]))[0].n)],
        [200, false, 200, false, [["exercises", REC, 1], ["devices", REC, 1]], 0, 0]);
      same("ر.٤ **وطبعُ نسخة الملفّ يُسجَّل بلا إقرار (التكملة ٣) وإقرارُه بالجزء ⟵ ٤٠٣**، وطباعةُ نسخةٍ ليست النافذة ⟵ ٤٠٩ كغيره",
        [(await printed(PR, S[REC], "file", 1)).json?.acknowledged, (await ack(PR, S[REC], "exercises", 1)).status, (await printed(PR, S[REC], "exercises", 9)).status], [false, 403, 409]);
      //  كلُّ باب كتابة — ومعه القراءةُ خارج الخطّة وأوراقها — ⟵ ٤٠٣.
      const writes: [string, string, unknown][] = [
        ["PUT", `/api/physio/plans/${PR}/part-assignments`, { exercises: T4, reason: "x" }], ["POST", `/api/physio/plans/${PR}/part-ack`, { part: "devices", version: 1 }],
        ["POST", `/api/physio/plans/${PR}/sessions`, { sessionDate: today, items: [] }], ["POST", `/api/physio/plans/${PR}/stop`, { reason: "x" }],
        ["POST", `/api/physio/plans/${PR}/opus-edit`, {}], ["POST", `/api/physio/plans/${PR}/opus-edit/preview`, {}], ["POST", `/api/physio/plans/${PR}/opus-amend`, {}],
        ["POST", `/api/physio/plans/${PR}/home-sheet/telegram`, {}], ["DELETE", `/api/physio/plans/${PR}`, undefined], ["PUT", `/api/physio/plans/${PR}/assignees`, { userIds: [T1] }],
        ["POST", `/api/physio/plans/${PR}/assessments`, { decision: "continue", pain: 2 }], ["POST", "/api/physio/substitutes", { planId: PR, part: "exercises" }],
        ["GET", `/api/physio/plans/${PR}/versions`, undefined], ["GET", `/api/physio/plans/${PR}/versions/1`, undefined], ["GET", `/api/physio/plans/${PR}/sessions`, undefined],
        ["GET", `/api/physio/plans/${PR}/assessments`, undefined], ["GET", `/api/physio/plans/${PR}/opus-revision`, undefined],
      ];
      const bad: [string, number][] = [];
      for (const [m, path, body] of writes) { const st = (await call(m, path, S[REC], body)).status; if (st !== 403) bad.push([`${m} ${path}`, st]); }
      same("ر.٥ **كلُّ باب كتابةٍ وكلُّ قراءةٍ خارج الخطّة وأوراقها ⟵ ٤٠٣ للاستقبال**", bad, []);
      same("ر.٦ ولم يتغيّر شيء: الحالةُ والإسنادُ ولا جلسة", [(await q(`SELECT status FROM physio_plans WHERE id = $1`, [PR]))[0].status,
        (await q(`SELECT part, user_id FROM physio_plan_part_assignments WHERE plan_id = $1 ORDER BY part`, [PR])).map((r) => [r.part, Number(r.user_id)]),
        Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1`, [PR]))[0].n)],
        ["approved", [["devices", T1], ["exercises", T3]], 0]);
      //  ورقةٌ خرجت لا تُحذف خطّتُها — قاعدةُ §4.hj تبقى: الورقةُ في يد الكادر أو المريض تشير إلى نسختها.
      same("ر.٧ **وخطّةٌ طبع الاستقبالُ ورقتَها لا تُحذف** (٤٠٩ `plan_sheet_printed` للمعتمِد)", (await call("DELETE", `/api/physio/plans/${PR}`, S[SUP])).json?.code, "plan_sheet_printed");
      //  المقترحةُ قبل اعتمادها ومسوّدةٌ يدوية: لا تُفتح، والمقترحةُ سطرٌ بلا محتوى في القائمة.
      const PW = await mkPlan(PA, "مقترحةٌ بانتظار الاعتماد", ["electro"]);
      await q(`UPDATE physio_plans SET status = 'pending', decided_at = NULL WHERE id = $1`, [PW]);
      const PD = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, origin, created_by, created_by_name) VALUES ($1, $2, 'مسوّدة يدوية', 'draft', 'manual', $3, 'مصطفى') RETURNING id`, [PA, B1, SPEC]))[0].id);
      const rows2 = (await call("GET", `/api/patients/${PA}/physio-plans`, S[REC])).json?.plans ?? [];
      same("ر.٨ **المقترحةُ قبل اعتمادها والمسوّدة لا يفتحها الاستقبال** (٤٠٤) ولا يطبعها، والمقترحةُ في القائمة سطرٌ بلا عنوان، والمسوّدةُ غائبة",
        [(await call("GET", `/api/physio/plans/${PW}`, S[REC])).status, (await call("GET", `/api/physio/plans/${PW}/plan-view`, S[REC])).status, (await sheet(PW, S[REC], "devices")).status,
          (await call("GET", `/api/physio/plans/${PD}`, S[REC])).status, rows2.find((p: any) => p.id === PW)?.stub ?? null, rows2.find((p: any) => p.id === PW)?.titleAr?.includes("مقترحة") ?? null,
          rows2.some((p: any) => p.id === PD)],
        [404, 404, 404, 404, true, false, false]);
      //  خارج الفرع: استقبالُ فرعٍ آخر لا يصل الملفّ.
      const PB = await mkPatient("مريض فرعٍ آخر");
      const PRB = await mkPlan(PB, "خطّة فرعٍ آخر", ["electro"]);
      same("ر.٩ **خارج الفرع ⟵ ٤٠٤** (لا يصل الملفّ): القائمةُ والخطّةُ والخطّةُ كاملةً والورقة والطباعة",
        [(await call("GET", `/api/patients/${PB}/physio-plans`, S[REC2])).status, (await call("GET", `/api/physio/plans/${PRB}`, S[REC2])).status,
          (await call("GET", `/api/physio/plans/${PRB}/plan-view`, S[REC2])).status, (await sheet(PRB, S[REC2], "exercises")).status, (await printed(PRB, S[REC2], "exercises", 1)).status],
        [404, 404, 404, 404, 404]);
      //  مديرُ الفرع (مستشيرٌ يقرأ الخطط): يطبع ورقتَي الأجزاء والخطّةَ كاملةً وورقةَ البيت — وطباعتُه ليست إقراراً.
      const mv = await call("GET", `/api/physio/plans/${PR}`, S[MGR]);
      const mp = await printed(PR, S[MGR], "devices", 1);
      same("ر.١٠ **مديرُ الفرع يطبع كذلك** (ليس «للطباعة وحدها» — يقرأ الخطط أصلاً): ورقتا الأجزاء، وورقةُ البيت، والخطّةُ كاملةً، وطباعتُه بلا إقرار",
        [mv.json?.printOnly, mv.json?.assignment?.sheets, mv.json?.homeSheet?.canPrint, mv.json?.homeSheet?.canSend, (await call("GET", `/api/physio/plans/${PR}/plan-view`, S[MGR])).status,
          (await sheet(PR, S[MGR], "exercises")).json?.holder, mp.status, mp.json?.acknowledged,
          Number((await q(`SELECT count(*)::int AS n FROM physio_plan_part_acks WHERE plan_id = $1 AND user_id = $2`, [PR, MGR]))[0].n)],
        [false, { file: true, devices: true, exercises: true }, true, false, 200, false, 200, false, 0]);
      //  وحاملُ الجزء الحقيقيّ ما زالت طباعتُه إقراراً — فلا تُمسّ قاعدةُ §4.hj.
      const t3p = await printed(PR, S[T3], "exercises", 1);
      same("ر.١١ **وحاملُ الجزء (زينب) طباعتُه إقرارٌ كما كانت**", [t3p.status, t3p.json?.acknowledged], [200, true]);
    }

    console.log("\n── ب. النسخةُ الأحدث وإقرارُها ──");
    let ob = await lastOutbox();
    //  النسخةُ ٢ تغيّر جرعةَ تمرين — تعني زينب وحدها.
    const v2 = await writeV(P1, (s) => { s.phases[0].exercises[0].sets = 3; });
    const n3 = (await plan(P1, S[T3]))?.assignment?.versionNotices ?? [];
    same("B.1 **«ما تغيّر في جزئك»**: لزينب لافتةُ التمارين من ١ إلى ٢ بفرقها — ولعليّ لا شيء (النسخةُ لم تمسّ الأجهزة)",
      [v2, n3.map((n: any) => [n.part, n.fromVersion, n.toVersion, n.diff.sections.map((x: any) => x.key)]), (await plan(P1, S[T1]))?.assignment?.versionNotices],
      [2, [["exercises", 1, 2, ["exercises"]]], []]);
    same("B.2 **وتلغرامُ «عُدّلت» يقول لحاملي الأجزاء ألّا ينفّذوا من الورقة القديمة**",
      (await q(`SELECT text, target_user_ids FROM staff_notification_outbox WHERE event_type = 'physio_opus_plan_versioned' AND id > $1`, [ob]))
        .some((e) => /لا تنفّذ من الورقة المطبوعة القديمة/.test(e.text) && e.target_user_ids.includes(T3)), true);
    const td = await call("GET", `/api/physio/today`, S[T3]);
    same("B.3 **و«جلسات اليوم»** تقول لزينب «نسخةٌ أحدث» على صفّ الخطّة", td.json?.plans?.find((p: any) => p.planId === P1)?.newerVersion, [{ part: "exercises", fromVersion: 1, toVersion: 2 }]);
    const e1 = await run(P1, S[T1], { parts: ["devices"], items: items({ electro: { done: true } }), planVersion: v2 });
    const e2 = await run(P1, S[T3], { parts: ["exercises"], sessionId: e1.json?.id, items: items({ exercise: { done: true } }), exercises: exs([EX[0], EX[1]]), planVersion: v2 });
    same("B.4 **قرارُ المالك ٩ — لا تسجيلَ قبل الإقرار**: علي يسجّل الأجهزةَ (لم تتغيّر)، وزينب ⟵ ٤٠٩ برقم النسخة ولا يُكتب شيء",
      [e1.status, e2.status, e2.json?.code, e2.json?.toVersion, e2.json?.part, Number((await q(`SELECT count(*) FROM physio_plan_session_parts WHERE session_id = $1`, [e1.json?.id]))[0].count)],
      [200, 409, "part_version_unacknowledged", 2, "exercises", 1]);
    same("B.5 **الإقرار**: غيرُ حامل الجزء ⟵ ٤٠٣، والنسخةُ القديمة ⟵ ٤٠٩، والرقمُ غير الصالح ⟵ ٤٠٠",
      [(await ack(P1, S[T1], "exercises", 2)).json?.code, (await ack(P1, S[T3], "exercises", 1)).json?.code, (await ack(P1, S[T3], "exercises", 0)).json?.code,
        (await ack(P1, S[T3], "legs", 2)).json?.code], ["not_part_holder", "plan_version_changed", "version_invalid", "part_invalid"]);
    const a1 = await ack(P1, S[T3], "exercises", 2);
    const a2 = await ack(P1, S[T3], "exercises", 2);
    same("B.6 **«قرأتُها»** مرّةً لكلّ نسخة بسطر تدقيق — والإعادةُ لا تكتب", [a1.json?.acknowledged, a2.json?.acknowledged,
      Number((await q(`SELECT count(*) FROM audit_log WHERE entity_id = $1 AND action = 'part_ack'`, [P1]))[0].count),
      (await q(`SELECT how FROM physio_plan_part_acks WHERE plan_id = $1 AND user_id = $2`, [P1, T3])).map((r) => r.how),
      (await plan(P1, S[T3]))?.assignment?.versionNotices], [true, false, 1, ["read"], []]);
    const e3 = await run(P1, S[T3], { parts: ["exercises"], sessionId: e1.json?.id, items: items({ exercise: { done: true } }), exercises: exs([EX[0], EX[1]]), planVersion: v2 });
    same("B.7 **بعد الإقرار تُكمل زينب الجلسة**، وكلُّ جزءٍ بنسخته", [e3.status,
      (await q(`SELECT part, plan_version FROM physio_plan_session_parts WHERE session_id = $1 ORDER BY part`, [e1.json?.id])).map((r) => [r.part, r.plan_version])],
      [200, [["devices", 2], ["exercises", 2]]]);
    const acks = (await plan(P1, S[SUP]))?.assignment?.acks;
    same("B.8 **المعتمِدُ يرى مَن أقرّ**", [acks?.exercises?.map((a: any) => [a.name, a.lastVersion, a.lastHow, a.needsAck]), (await plan(P1, S[T3]))?.assignment?.acks],
      [[["زينب", 2, "read", false]], null]);

    console.log("\n── ج. الطباعةُ إقرارٌ وسجلّ ──");
    const v3 = await writeV(P1, (s) => { s.devices[0].minutes = 20; });
    same("C.1 نسخةٌ تغيّر الأجهزة ⟵ لافتةٌ لعليّ وحده", [(await plan(P1, S[T1]))?.assignment?.versionNotices?.map((n: any) => [n.part, n.toVersion]),
      (await plan(P1, S[T3]))?.assignment?.versionNotices], [[["devices", 3]], []]);
    const pOld = await printed(P1, S[T1], "devices", 2);
    const pNew = await printed(P1, S[T1], "devices", v3);
    same("C.2 **طباعةُ ورقة الأجهزة من النسخة النافذة** إقرارٌ بها — والقديمةُ ⟵ ٤٠٩", [pOld.json?.code, pNew.status, pNew.json?.acknowledged,
      (await q(`SELECT how FROM physio_plan_part_acks WHERE plan_id = $1 AND user_id = $2 AND version = $3`, [P1, T1, v3]))[0]?.how,
      (await plan(P1, S[T1]))?.assignment?.versionNotices], ["plan_version_changed", 200, true, "printed", []]);
    const pr = (await q(`SELECT version, snapshot_hash, sheet, printed_by FROM physio_plan_sheet_prints WHERE plan_id = $1`, [P1]))[0];
    same("C.3 **سجلُّ الطباعة** بنسخته وبصمته وطابعه، وسطرُ تدقيق", [pr?.version, pr?.snapshot_hash === (await q(`SELECT snapshot_hash FROM physio_plan_versions WHERE plan_id = $1 AND version = 3`, [P1]))[0].snapshot_hash,
      pr?.sheet, Number(pr?.printed_by), Number((await q(`SELECT count(*) FROM audit_log WHERE entity_id = $1 AND action = 'sheet_print'`, [P1]))[0].count)], [3, true, "devices", T1, 1]);
    const pf = await printed(P1, S[SUP], "file", v3);
    same("C.4 **المعتمِدُ يطبع نسخةَ الملفّ** — سجلٌّ بلا إقرار (ليس حاملَ جزء)، وآخرُ ما طُبع في اللوح", [pf.status, pf.json?.acknowledged,
      (await plan(P1, S[SUP]))?.assignment?.prints?.map((p: any) => [p.sheet, p.version])], [200, false, [["devices", 3], ["file", 3]]]);
    same("C.4ب **ونسخةُ الملفّ من نسخةٍ قديمة ⟵ ٤٠٩** (لا تُسجَّل ورقةٌ بغير النافذة)", (await printed(P1, S[SUP], "file", 2)).json?.code, "plan_version_changed");
    same("C.5 **وغيرُ حامل الجزء لا يطبع ورقتَه** — زينب ورقةَ الأجهزة ⟵ ٤٠٣", (await printed(P1, S[T3], "devices", v3)).json?.code, "sheet_forbidden");

    console.log("\n── د. المعتمِدُ والبديلُ والبذرة ──");
    const v4 = await writeV(P1, (s) => { s.phases[0].exercises[1].reps = 12; });
    //  المعتمِدُ إن كان له أثرُ قراءةٍ قديم (طبع ورقةً حين كان يحمل جزءاً) لا يُطلب منه إقرار — كاتبُ النسخ مستثنى بالصفة لا بغياب الأثر.
    await q(`INSERT INTO physio_plan_part_acks (plan_id, part, user_id, version, version_id, how) SELECT plan_id, p, $1, 1, id, 'read'
        FROM physio_plan_versions, unnest(ARRAY['devices','exercises']) p WHERE plan_id = $2 AND version = 1`, [SUP, P1]);
    const sup4 = await run(P1, S[SUP], { items: items({ electro: { done: true }, exercise: { done: true } }), exercises: exs([EX[0], EX[1]]), planVersion: v4 });
    same("D.1 **المعتمِدُ كاتبُ النسخ مستثنى** — يسجّل الجزأين بلا إقرار", [sup4.status, sup4.json?.parts], [200, ["devices", "exercises"]]);
    const sub = await call("POST", `/api/physio/substitutes`, S[SUP], { assigneeId: T3, substituteId: T4, reason: "إجازة زينب", planId: P1, part: "exercises", dateFrom: today, dateTo: today });
    same("D.2 **البديلُ يحمل الجزءَ من يوم اعتماده** — مريمُ بلا لافتةٍ عن نسخٍ قبل اعتمادها، وزينب تبقى لها لافتةُ ٤", [sub.status,
      (await plan(P1, S[T4]))?.assignment?.versionNotices, (await plan(P1, S[T3]))?.assignment?.versionNotices?.map((n: any) => n.toVersion)], [201, [], [4]]);
    const v5 = await writeV(P1, (s) => { s.texts.homeProgramAr = "تمارينُ البيت مرّتين يومياً"; });
    same("D.3 **وما بعد اعتمادها يعنيها**: برنامجُ البيت لحاملَي التمارين (مريم وزينب) لا لعليّ",
      [(await plan(P1, S[T4]))?.assignment?.versionNotices?.map((n: any) => [n.part, n.fromVersion, n.toVersion, n.diff.sections.map((x: any) => x.key)]),
        (await call("GET", `/api/physio/today`, S[T4])).json?.plans?.find((p: any) => p.planId === P1)?.newerVersion?.map((n: any) => n.toVersion),
        (await plan(P1, S[T1]))?.assignment?.versionNotices], [[["exercises", 4, 5, ["homeProgram"]]], [5], []]);
    //  البذرة: «رآه» على النسخة ٥ يكفي مُسنَداً جديداً.
    const PB = await mkPatient("مريض البذرة");
    const P2 = await mkPlan(PB, "خطّة البذرة", ["electro"]);
    await assign(P2, S[SUP], { devices: T1 });
    const w2 = await writeV(P2, (s) => { s.devices[0].minutes = 25; });
    same("D.4 **أُسند على ١ ولم يفتحها، ثمّ النسخةُ ٢** ⟵ لافتةٌ من ١", (await plan(P2, S[T1]))?.assignment?.versionNotices?.map((n: any) => [n.fromVersion, n.toVersion]), [[1, w2]]);
    await call("POST", `/api/physio/part-assignments/seen`, S[T1], { planId: P2 });
    same("D.5 **وفتحُه الخطّةَ على ٢ بذرةٌ** (رأى النسخةَ النافذة) — لا لافتة", (await plan(P2, S[T1]))?.assignment?.versionNotices, []);

    console.log("\n── و. إصلاحاتُ التحقّق ──");
    const PF = await mkPatient("مريض التحقّق");
    //  و.١ — بدلٌ عن زميلٍ على الخطّة نفسِها لا يرفع أساسَ الحامل على جزئه هو.
    const Q1 = await mkPlan(PF, "خطّة البدل عن الزميل", ["electro", "exercise"]);
    await assign(Q1, S[SUP], { devices: T1, exercises: T3 });
    await call("POST", `/api/physio/part-assignments/seen`, S[T3], { planId: Q1 });
    const q1v2 = await writeV(Q1, (s) => { s.phases[0].exercises[0].sets = 4; });
    const subX1 = await call("POST", `/api/physio/substitutes`, S[SUP], { assigneeId: T1, substituteId: T3, reason: "إجازة علي", planId: Q1, part: null, dateFrom: today, dateTo: today });
    const x1 = await run(Q1, S[T3], { parts: ["exercises"], items: items({ exercise: { done: true } }), exercises: exs([EX[0], EX[1]]), planVersion: q1v2 });
    same("F.1 **بدلُ زينب عن علي (الأجزاءُ كلُّها) لا يُسقط لافتةَ تمارينها هي** ولا قيدَها — ٤٠٩ حتى تقرّ",
      [subX1.status, (await plan(Q1, S[T3]))?.assignment?.versionNotices?.map((n: any) => [n.part, n.fromVersion, n.toVersion]), x1.status, x1.json?.code],
      [201, [["exercises", 1, q1v2]], 409, "part_version_unacknowledged"]);
    //  و.٢ — بديلُ «كلّ خطط زميلٍ» لا يرفع أساسَ الحامل على خطّةٍ لا شيءَ فيها لذلك الزميل.
    const Q2 = await mkPlan(PF, "خطّة البدل العامّ", ["exercise"]);
    await assign(Q2, S[SUP], { exercises: T4 });
    await call("POST", `/api/physio/part-assignments/seen`, S[T4], { planId: Q2 });
    const q2v2 = await writeV(Q2, (s) => { s.phases[0].exercises[0].reps = 15; });
    const tmrw = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const before = (await plan(Q2, S[T4]))?.assignment?.versionNotices?.map((n: any) => n.toVersion);
    const subX2 = await call("POST", `/api/physio/substitutes`, S[SUP], { assigneeId: T3, substituteId: T4, reason: "إجازة زينب غداً", planId: null, part: null, dateFrom: tmrw, dateTo: tmrw });
    same("F.2 **بديلُ «كلّ خطط» زينب لا يُطفئ لافتةَ مريم على خطّةٍ تحمل جزءَها هي**", [before, subX2.status,
      (await plan(Q2, S[T4]))?.assignment?.versionNotices?.map((n: any) => n.toVersion)], [[q2v2], 201, [q2v2]]);
    //  و.٣ — بديلٌ ليومٍ مضى يسجّل جلسةَ ذلك اليوم: يرى اللافتةَ في ردّ ٤٠٩ ويقرّ بيوم الجلسة.
    const Q3 = await mkPlan(PF, "خطّة البديل ليومٍ مضى", ["exercise"]);
    await assign(Q3, S[SUP], { exercises: T3 });
    const yest = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    await q(`INSERT INTO physio_plan_substitutions (assignee_id, substitute_id, requested_by, plan_id, part, date_from, date_to, effective_from, reason, status, decided_by, decided_at)
             VALUES ($1, $2, $3, $4, 'exercises', $5, $5, $5, 'غياب أمس', 'approved', $3, now())`, [T3, T4, SUP, Q3, yest]);
    const q3v2 = await writeV(Q3, (s) => { s.phases[0].exercises[1].sets = 5; });
    const y1 = await run(Q3, S[T4], { parts: ["exercises"], date: yest, items: items({ exercise: { done: true } }), exercises: exs([EX[0], EX[1]]), planVersion: q3v2 });
    same("F.3 **مريمُ بديلةُ أمس تسجّل جلسةَ أمس اليوم**: ٤٠٩ وفي الردّ اللافتةُ بيوم الجلسة (فلا لافتةَ لها في الخطّة اليوم)", [y1.status, y1.json?.code, y1.json?.date,
      y1.json?.notice?.part, y1.json?.notice?.toVersion, (y1.json?.notice?.diff?.sections ?? []).map((x: any) => x.key), (await plan(Q3, S[T4]))?.assignment?.versionNotices],
      [409, "part_version_unacknowledged", yest, "exercises", q3v2, ["exercises"], []]);
    same("F.4 **الإقرارُ بيوم الجلسة لحامل ذلك اليوم** — غيرُ حامله ⟵ ٤٠٣، ويومٌ قادم ⟵ ٤٠٠، وبلا يوم ⟵ ٤٠٣",
      [(await ack(Q3, S[T1], "exercises", q3v2, yest)).json?.code, (await ack(Q3, S[T4], "exercises", q3v2, "2999-01-01")).json?.code,
        (await ack(Q3, S[T4], "exercises", q3v2)).json?.code, (await ack(Q3, S[T4], "exercises", q3v2, yest)).status],
      ["not_part_holder", "date_invalid", "not_part_holder", 200]);
    const y3 = await run(Q3, S[T4], { parts: ["exercises"], date: yest, items: items({ exercise: { done: true } }), exercises: exs([EX[0], EX[1]]), planVersion: q3v2 });
    same("F.5 **ثمّ تسجّل جلسةَ أمس على النسخة الأحدث**", [y3.status,
      (await q(`SELECT sp.plan_version, s.session_date::text AS d FROM physio_plan_session_parts sp JOIN physio_plan_sessions s ON s.id = sp.session_id WHERE s.plan_id = $1 AND sp.recorded_by = $2`, [Q3, T4]))
        .map((r) => [r.plan_version, r.d])], [200, [[q3v2, yest]]]);
    //  و.٦ — حاملٌ بإسنادٍ لا تُعرف نسختُه (قبل النسخة ١) ⟵ أساسُه ١ لا «بلا أساس».
    const Q4 = await mkPlan(PF, "خطّة الإسناد القديم", ["electro"]);
    await assign(Q4, S[SUP], { devices: T1 });
    await q(`UPDATE physio_plan_part_assignments SET assigned_version = NULL, assigned_at = now() - interval '30 days', seen_at = NULL WHERE plan_id = $1`, [Q4]);
    const q4v2 = await writeV(Q4, (s) => { s.devices[0].minutes = 30; });
    same("F.6 **إسنادٌ قبل النسخة ١ بلا رقمٍ مكتوب** ⟵ لافتةٌ من النسخة ١ (لا تسقط اللافتةُ والقيدُ معاً)",
      (await plan(Q4, S[T1]))?.assignment?.versionNotices?.map((n: any) => [n.fromVersion, n.toVersion]), [[1, q4v2]]);
    //  و.٧ — مَن سجّل جزءَه على نسخةٍ (قبل هذه المرحلة) رآها.
    const Q5 = await mkPlan(PF, "خطّة نُفّذت قبل المرحلة", ["electro"]);
    await assign(Q5, S[SUP], { devices: T1 });
    const q5v2 = await writeV(Q5, (s) => { s.devices[0].minutes = 35; });
    const sv = await run(Q5, S[SUP], { parts: ["devices"], items: items({ electro: { done: true } }), planVersion: q5v2 });
    await q(`UPDATE physio_plan_session_parts SET recorded_by = $1, via = 'assignee' WHERE session_id = $2`, [T1, sv.json?.id]);
    same("F.7 **مَن سجّل جزءَه على النسخة ٢ رآها** — لا لافتةَ ولا قيد بعد النشر", [sv.status, (await plan(Q5, S[T1]))?.assignment?.versionNotices], [200, []]);
    //  و.٨ — المعتمِدُ الحاملُ جزءاً: طباعتُه ورقةَ جزئه إقرار.
    const Q6 = await mkPlan(PF, "خطّة المعتمِد الحامل", ["electro"]);
    await assign(Q6, S[SUP], { devices: APH });
    await call("POST", `/api/physio/part-assignments/seen`, S[APH], { planId: Q6 });
    const q6v2 = await writeV(Q6, (s) => { s.devices[0].minutes = 40; });
    const hadNotice = ((await plan(Q6, S[APH]))?.assignment?.versionNotices ?? []).length;
    const ap = await printed(Q6, S[APH], "devices", q6v2);
    same("F.8 **حسنُ المعتمِد يحمل جزءَ الأجهزة** — طباعتُه ورقتَه إقرارٌ تُطفئ لافتتَه", [hadNotice, ap.status, ap.json?.acknowledged,
      (await plan(Q6, S[APH]))?.assignment?.versionNotices], [1, 200, true, []]);
    //  و.١٠ — نسخةُ الإسناد تبقى الأساسَ (لا النسخةُ ١ الاحتياطية) لمن أُسند على نسخةٍ لاحقة ولم يفتحها.
    const Q8 = await mkPlan(PF, "خطّة الإسناد على الثانية", ["electro"]);
    await writeV(Q8, (s) => { s.devices[0].minutes = 22; });
    await assign(Q8, S[SUP], { devices: T1 });
    const q8v3 = await writeV(Q8, (s) => { s.devices[0].minutes = 24; });
    same("F.10 **أُسند على النسخة ٢ ثمّ عُدّلت إلى ٣** ⟵ اللافتةُ من ٢ لا من ١", (await plan(Q8, S[T1]))?.assignment?.versionNotices?.map((n: any) => [n.fromVersion, n.toVersion]), [[2, q8v3]]);
    //  و.١١ — الفحصُ الشامل (٢٠٢٦-١٢-٠١): مُسنَدٌ نفّذ على النسخة ١ ولم يفتح الخطّة قطّ، ثمّ عُدّل جزؤه إلى ٢، ثمّ فتحها أوّلَ مرّة —
    //  فتحُه لا يُسقط اللافتةَ ولا القيد (كان `seen_at` بذرةً بالنسخة ٢ فيمحوهما معاً ولم يرَ ما تغيّر). ومَن لم ينفّذ قطّ يبقى فتحُه بذرةً (د.٥).
    const Q9 = await mkPlan(PF, "خطّة نُفّذت ثمّ فُتحت بعد التعديل", ["electro"]);
    await assign(Q9, S[SUP], { devices: T1 });
    const r1 = await run(Q9, S[T1], { parts: ["devices"], items: items({ electro: { done: true } }), planVersion: 1 });
    const seen0 = (await q(`SELECT seen_at FROM physio_plan_part_assignments WHERE plan_id = $1 AND user_id = $2`, [Q9, T1]))[0]?.seen_at;
    const q9v2 = await writeV(Q9, (s) => { s.devices[0].minutes = 27; });
    await call("POST", `/api/physio/part-assignments/seen`, S[T1], { planId: Q9 });
    const seen1 = (await q(`SELECT seen_at FROM physio_plan_part_assignments WHERE plan_id = $1 AND user_id = $2`, [Q9, T1]))[0]?.seen_at;
    same("F.11 **نفّذ على ١ بلا فتحٍ للخطّة، ثمّ عُدّلت إلى ٢، ثمّ فتحها** ⟵ اللافتةُ من ١ إلى ٢ باقية (الفتحُ لا يُسقطها)",
      [r1.status, seen0 === null, seen1 !== null, (await plan(Q9, S[T1]))?.assignment?.versionNotices?.map((n: any) => [n.part, n.fromVersion, n.toVersion])],
      [200, true, true, [["devices", 1, q9v2]]]);
    const r2 = await run(Q9, S[T1], { parts: ["devices"], items: items({ electro: { done: true } }), planVersion: q9v2 });
    same("F.12 **والقيدُ باقٍ بعد الفتح**: التنفيذُ بلا إقرار ⟵ ٤٠٩ `part_version_unacknowledged` من ١ إلى ٢",
      [r2.status, r2.json?.code, r2.json?.part, r2.json?.toVersion], [409, "part_version_unacknowledged", "devices", q9v2]);
    //  و.٩ — صورُ التمارين في ورقة التمارين بروابطها.
    const ws = await sheet(Q1, S[SUP], "exercises");
    const imgs = (ws.json?.snapshot?.phases ?? []).flatMap((p: any) => p.exercises).flatMap((x: any) => x.card?.images ?? []);
    const { exerciseImageUrl } = await import("@shared/physio_exercise_media");
    same("F.9 **صورُ البطاقات بروابطها في ورقة التمارين** (اللقطةُ تحفظ الرمزَ وحده)", [ws.status, imgs.length > 0, imgs.every((i: any) => "url" in i && i.url === exerciseImageUrl(i.key)),
      imgs.some((i: any) => typeof i.url === "string")], [200, true, true, true]);

    console.log("\n── هـ. الحذفُ والترحيل ──");
    const PC = await mkPatient("مريض الحذف");
    const P3 = await mkPlan(PC, "خطّة تُطبع ثمّ تُحذف", ["electro"]);
    const P4 = await mkPlan(PC, "خطّة لم تُطبع", ["electro"]);
    await printed(P3, S[SUP], "file", 1);
    const p3v = await plan(P3, S[SUP]);
    const listRows = (await call("GET", `/api/patients/${PC}/physio-plans`, S[SUP])).json?.plans ?? [];
    same("E.0 **ولا زرَّ «حذف» لخطّةٍ طُبعت منها ورقة** — الخطّةُ والقائمةُ تقولان ذلك قبل الضغط", [p3v?.canDelete, p3v?.sheetPrinted, (await plan(P4, S[SUP]))?.canDelete,
      listRows.filter((r: any) => [P3, P4].includes(r.id)).map((r: any) => [r.id, r.sheetPrinted]).sort((a: any, b: any) => a[0] - b[0])],
      [false, true, true, [[P3, true], [P4, false]]]);
    same("E.1 **ورقةٌ مطبوعة تشير إلى نسخة** ⟵ الخطّةُ لا تُحذف (٤٠٩)، والتي لم تُطبع تُحذف",
      [(await call("DELETE", `/api/physio/plans/${P3}`, S[SUP])).json?.code, (await deleteViaOwner(`/api/physio/plans/${P4}`, S[SUP])).status], ["plan_sheet_printed", 200]);
    await storage.deletePatient(PA);
    await storage.deletePatient(PC);
    await storage.deletePatient(PF);
    same("E.2 **حذفُ المريض كاملاً** يحذف الأوراقَ والإقرارات (CLAUDE.md §٨)",
      [Number((await q(`SELECT count(*) FROM physio_plan_sheet_prints WHERE plan_id = ANY($1::int[])`, [[P1, P3]]))[0].count),
        Number((await q(`SELECT count(*) FROM physio_plan_part_acks WHERE plan_id = ANY($1::int[])`, [[P1, P3]]))[0].count),
        Number((await q(`SELECT count(*) FROM physio_plans WHERE id = ANY($1::int[])`, [[P1, P3]]))[0].count)], [0, 0, 0]);
    await pool.query(migration210.sql);
    let bad = "";
    try { await q(`INSERT INTO physio_plan_part_acks (plan_id, part, user_id, version, version_id, how) SELECT plan_id, 'devices', $1, 9, id, 'seen' FROM physio_plan_versions WHERE plan_id = $2 LIMIT 1`, [T1, P2]); }
    catch (e: any) { bad = String(e?.constraint ?? e?.message); }
    same("E.3 **الترحيلُ يُعاد بلا أثر** وقيدُ «كيف» مكتوبٌ فيه", [bad, Number((await q(`SELECT count(*) FROM pg_constraint WHERE conname LIKE 'ck_ppack_%' OR conname LIKE 'ck_ppsh_%'`))[0].count)],
      ["ck_ppack_how", 5]);
    //  ══ مراجعةُ Codex على #798: الصفحةُ لا تطبع قبل أن يؤكّد الخادمُ النسخة ══
    const page = readFileSync(new URL("../client/src/pages/PhysioPlanSheetPrint.tsx", import.meta.url), "utf8");
    const fn = page.slice(page.indexOf("const printChecked"), page.indexOf("useEffect(", page.indexOf("const printChecked")));
    //  الفحصُ الشامل (٢٠٢٦-١٢-٠١): طريقٌ سريع للآيفون والآيباد بعد تأكيدٍ حديث (`freshAt`) يشارك ثمّ يسجّل — فالطباعةُ بعد التأكيد تُقاس في الطريق العاديّ بعده.
    const slow = fn.slice(Math.max(0, fn.indexOf("checking.current = true;")));
    const awaitAt = slow.indexOf("await record()"), runAt = slow.indexOf("printer.run()");
    same("G.1 **زرُّ الطباعة يطلب تأكيدَ النسخة أوّلاً ثمّ يطبع** — والفشلُ يمنع الطباعة، والقديمةُ لا تُعرض ولا يُضغط زرُّها",
      [awaitAt >= 0 && runAt > awaitAt, /if \(!\(await record\(\)\)\) return;/.test(fn), /onClick=\{\(\) => \{ void printChecked\(\); \}\}/.test(page),
        /printer\.run\(\); if \(printer\.pdfMode\) record\(\)/.test(page), /counts && !stale/.test(page), /disabled=\{printer\.disabled \|\| stale( \|\| checkingNow)?\}/.test(page),
        /plan_version_changed/.test(page.slice(page.indexOf("const record ="), page.indexOf("const printChecked")))],
      [true, true, true, false, true, true, true]);
    same("G.2 **ضغطتان أثناء التحقّق لا تطبعان مرّتين** — قفلٌ واحد حتى ينتهي التحقّقُ، والزرُّ معطَّلٌ في أثنائه",
      [/if \(printer\.disabled \|\| stale \|\| checking\.current\) return;/.test(fn), /checking\.current = true;/.test(fn), /finally \{\s*checking\.current = false;/.test(fn),
        /disabled=\{printer\.disabled \|\| stale \|\| checkingNow\}/.test(page)],
      [true, true, true, true]);
    //  ══ تقريرُ وكيل المتصفّح (المسار الإداريّ) — إصلاحاتُ العرض ══
    const asgSrc = readFileSync(new URL("../client/src/components/physio/OpusAssignment.tsx", import.meta.url), "utf8");
    const execSrc = readFileSync(new URL("../client/src/components/physio/ExecuteSession.tsx", import.meta.url), "utf8");
    const createSrc = readFileSync(new URL("../client/src/pages/CreatePatient.tsx", import.meta.url), "utf8");
    const createFn = createSrc.slice(createSrc.indexOf("export default function CreatePatient"));
    same("G.3 **قواعدُ التوقّف بلا «• •»**: الورقةُ تقسم سطورَها بـ`textLines` (تنزع العلامةَ المكتوبة) قبل أن تضع علامتَها",
      [/const lines = textLines;/.test(page), /lines\(s\.texts\.stopRulesAr\)\.map\(\(l, i\) => <div key=\{i\}>• \{l\}<\/div>\)/.test(page)], [true, true]);
    same("G.4 **إسنادُ الجزأين لا يضيع**: لا مكوّنَ يُعرَّف داخل النافذة (`renderSelect`)، والجزءُ الباقي بلا إسناد يُبقي النافذةَ بإشعارٍ أحمر",
      [/const Select = \(\{/.test(asgSrc), /<Select part=/.test(asgSrc), /renderSelect\("exercises"\)/.test(asgSrc), /if \(!left\.length\) onClose\(\);/.test(asgSrc)],
      [false, false, true, true]);
    same("G.5 **«إضافة مريض» لا تُفتح بلا صلاحيتها** — الشرطُ قبل فرعَي القسم وبشرط الخادم",
      [createFn.indexOf("create-patient-forbidden") > 0 && createFn.indexOf("create-patient-forbidden") < createFn.indexOf('if (kind === "physio")'),
        /session\?\.isAdmin\) \|\| session\?\.permissions\?\.canAddPatients === true/.test(createFn)], [true, true]);
    const pdSrc = readFileSync(new URL("../client/src/pages/PatientDetails.tsx", import.meta.url), "utf8");
    same("G.7 **مراجعةُ الفرع**: عمودُ الزيارة بلا سالب، والتسميةُ قبل رقمها بلغة الواجهة، والمنفَّذُ بقاعدة التبويب (وبلا قسم)، ولا إعادةَ إرسالٍ لما حُفظ",
      [/remaining < 0 \? `تجاوز بـ \$\{-remaining\}`/.test(pdSrc), /purchasedSessions\}: <bdi>\{paid\}<\/bdi>/.test(pdSrc),
        /v\.caseId == null \|\| \(physioCaseId != null && v\.caseId === physioCaseId\)/.test(pdSrc), /savedSig === JSON\.stringify\(changes\)/.test(asgSrc)],
      [true, true, true, true]);
    same("G.6 **ملاحظةُ الخطّة وإعداداتُ الجهاز في نافذة التنفيذ** («في يوم الموجات الصادمة لا يُعطى الجهاز الحراري» تُقرأ قبل التعليم)",
      [/exec-plan-note-\$\{lineKeyOf\(d\)\}/.test(execSrc), /d\.note\?\.trim\(\)/.test(execSrc)], [true, true]); // §4.is — البندُ بسطره

    //  ══ §4.iv — إعادةُ اختبار وكيل كروم: طُبع «وفي الجلسة ٢٤: تمديد…» في خطّة كتفٍ من ١٦ زيارة ══
    //  نسخةٌ معتمَدة قبل الإصلاح بنصٍّ منسوخ من الكتف المتجمّد (٢٤ زيارة) وعددُها ١٢: الورقةُ والخطّةُ وملخّصُ المعالج بلا زيارةٍ بعد ١٢،
    //  والسطرُ المحسوب مكان التمديد، والنسخةُ المخزَّنة كما هي (لا يُكتب فوق المعتمَد). وبعدد البروتوكول يبقى النصُّ بحرفه.
    {
      const fs = (await q(`SELECT id, total_sessions FROM physio_protocols WHERE code = 'frozen-shoulder-adult'`))[0];
      const EXT = "(اقتراح.) وقد يخرج قبل الجلسة ٢٤ إن تحقّق.\nوفي الجلسة ٢٤: تمديدٌ واحد بستّ جلسات (حتى ٣٠ — Çelik 2010) إن لم يتحقّق؛ ولا تمديدَ لمن ثبت بلا تغيّر: يُحال إلى الطبيب.";
      const PS = await mkPlan(await mkPatient("مريض الكتف"), "خطّة الكتف", ["electro", "exercise"]);
      const vS = await writeV(PS, (x) => { x.mode = "library"; x.protocolId = Number(fs.id); x.totalSessions = 12; x.phases[0].progressCriteria = EXT;
        x.phases[0].progressCriteriaEn = "At session 24: one extension of six sessions (to 30) if unmet."; });
      const fileS = await sheet(PS, S[SUP], "file");
      const pvS = await call("GET", `/api/physio/plans/${PS}/plan-view`, S[SUP]);
      const stored = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = $2`, [PS, vS]))[0].snapshot;
      const has24 = (t: unknown) => /٢٤|\b24\b|٣٠|\b30\b/.test(JSON.stringify(t ?? ""));
      const ph0 = fileS.json?.snapshot?.phases?.[0];
      same("ت.١ **لا تمديدَ بعد آخر زيارة في الورقة والخطّة والملخّص** (§4.iv): الورقةُ ومعاييرُ الانتقال في الخطّة وملخّصُ المعالج بلا «٢٤» ولا «٣٠» وبالسطر المحسوب "
        + "(آخرُ زيارةٍ 12)، و«لا تمديدَ لمن ثبت» باقية، والنسخةُ المخزَّنة كما اعتُمدت",
        [fileS.status, has24(ph0?.progressCriteria), String(ph0?.progressCriteria ?? "").includes("(12)"), String(ph0?.progressCriteria ?? "").includes("ولا تمديدَ لمن ثبت"),
          has24(ph0?.progressCriteriaEn), pvS.status, has24(pvS.json?.view?.phases?.[0]?.progressWhen), has24(pvS.json?.brief), String(pvS.json?.view?.phases?.[0]?.progressWhen ?? "").includes("(12)"),
          stored.phases[0].progressCriteria === EXT],
        [200, false, true, true, false, 200, false, false, true, true]);
      await writeV(PS, (x) => { x.totalSessions = Number(fs.total_sessions); });
      const fileF = await sheet(PS, S[SUP], "file");
      same("ت.٢ **بعدد البروتوكول (24) يبقى التمديدُ بحرفه** — التمديدُ بعد آخر زيارةٍ مقصود",
        [fileF.json?.snapshot?.phases?.[0]?.progressCriteria === EXT], [true]);
      //  التكملة (مراجعةُ التحقّق) — **صفحةُ الخطّة وشاشاتُ التنفيذ** (`GET /api/physio/plans/:id`) كانت تعرض صفوفَ المراحل بحرفها: خطّةٌ أقصرُ من بروتوكولها
      //  بصفوفٍ فيها «في الجلسة ٢٤: تمديد» تُعرض نظيفةً والصفُّ كما هو، وإحالةُ الطبيب الباقية تبقى، وبعدد البروتوكول بحرفها.
      const REF = "وفي الجلسة ١٠: لم يتحسّن ⟵ إلى الطبيب قبل الجلسة ١٦.";
      const setRows = async (total: number) => {
        await q(`UPDATE physio_plans SET total_sessions = $2, protocol_id = $3 WHERE id = $1`, [PS, total, Number(fs.id)]);
        await q(`UPDATE physio_plan_phases SET progress_criteria = $2 WHERE plan_id = $1 AND position = (SELECT min(position) FROM physio_plan_phases WHERE plan_id = $1)`, [PS, `${REF}\n${EXT}`]);
      };
      await setRows(12);
      const gp = await call("GET", `/api/physio/plans/${PS}`, S[SUP]);
      const pc = String(gp.json?.phases?.[0]?.progressCriteria ?? "");
      const rowPc = (await q(`SELECT progress_criteria FROM physio_plan_phases WHERE plan_id = $1 ORDER BY position LIMIT 1`, [PS]))[0].progress_criteria;
      await setRows(Number(fs.total_sessions));
      const gpF = await call("GET", `/api/physio/plans/${PS}`, S[SUP]);
      same("ت.٣ **صفحةُ الخطّة بلا تمديدٍ بعد آخرها** (12 من 24): لا «٢٤» ولا «٣٠» والسطرُ المحسوب، وإحالةُ الطبيب في الزيارة ١٠ باقية بحرفها، والصفُّ كما هو؛ "
        + "وبعدد البروتوكول النصُّ بحرفه",
        [gp.status, /٢٤|٣٠/.test(pc), pc.includes("(12)"), pc.includes(REF), rowPc === `${REF}\n${EXT}`, String(gpF.json?.phases?.[0]?.progressCriteria ?? "") === `${REF}\n${EXT}`],
        [200, false, true, true, true, true]);
    }
  } finally {
    httpServer.close();
  }
  console.log(failures ? `\n❌ ${failures} فشل` : "\n✅ كلُّ التأكيدات نجحت");
  await pool.end();
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => { console.error(e); try { await pool.end(); } catch { /* */ } process.exit(1); });
