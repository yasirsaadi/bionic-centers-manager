// **الموجاتُ الصادمة في البروتوكولات السبعة، وإعداداتُ الجهاز قبل الاعتماد، والموعدُ الدوريّ** (ترحيل ١٣١، §4.dn — ٢٠٢٦-١٠-١١).
// `npm run test:physio-device-settings` — حيٌّ على النقاط الحقيقية (منفذ ٧٠٠٧، فرع ٨٩٣٠، مستخدمون ٨٩٣١–٨٩٣٤). يحرس:
//   ق — القواعدُ المشتركة: الخاناتُ الإلزامية للجهاز المستعمَل وحده (والشدّةُ بأحد بديليها)، وتطبيعُ الموعد، وحسابُ «هل حان»، وخروجُ الدوريّ من التناوب.
//   أ — الترحيلُ على القاعدة: سطرُ كلّ بروتوكولٍ من السبعة باستعماله ودليله وموعده وإعداداتٍ فارغة، والركبةُ بعد التمارين، والمعتمَدُ الناقصُ
//       يعود مسوّدةً بسطر تدقيق، والإعادةُ لا تكرّر، وما عدّله إنسانٌ لا يُكتب فوقه، وكلُّ سطر موجاتٍ في المكتبة أسبوعيّ، والمراجعُ مرّةً.
//   ب — من الأبواب: الصفحةُ تقول موانعَ الاعتماد والقائمةُ شارتَها، والاعتمادُ يُردّ ناقصاً ويمرّ مكتملاً (والشدّةُ بالمللي جول تكفي)، وتعديلُ
//       المشرف المعتمَدَ ناقصاً يعيده مسوّدة، والخطّةُ تنسخ الموعد، والتنفيذُ يطلب الجهازَ حين يحين وحده ويتوقّف حين يكتمل، والدوريُّ خارجَ التناوب.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-device-settings-test-secret";

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { LINES, REFS, sql as MIGRATION_SQL } from "./migrations/131_physio_shockwave_settings";
import {
  addDaysYmd, INTERNAL_PROGRAM_AR, normalizeSchedule, runsOnInternalProgram, scheduleOffNote, scheduleState, unsetKeySettings,
} from "@shared/physio_device_settings";
import { AFTER_BLOCK_NOTE, afterBlockOffDevices, shockwaveRemaining, heatOffOnShockwaveDay, HEAT_ON_SHOCKWAVE_DAY, SHOCKWAVE_DAY_HEAT_NOTE, sessionAdjuncts } from "@shared/physio_plans";
import { KNEE_PARAMS, MARK_AR, RADIAL_PRESSURE, sql as MIGRATION_214 } from "./migrations/214_physio_shockwave_centre_settings";
import { baghdadTodayYmd } from "@shared/visit_date";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 7007;
const BASE = `http://127.0.0.1:${PORT}`;
const B1 = 8930;
const ADMIN = 8931, SUP = 8932, SPEC = 8933, TECH = 8934;
const IDS = [ADMIN, SUP, SPEC, TECH];
const MARK = "اختبار-إعدادات-الجهاز";
const KNEE = "knee-oa-geriatric", CHRONIC = "lbp-chronic-adult", STROKE = "stroke-subacute-adult", NECK = "neck-pain-mechanical-adult";

const q = (t: string, p: any[] = []) => pool.query(t, p);
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_source = $1`, [MARK])).rows.map((r) => r.id);
  await q(`DELETE FROM staff_notification_outbox WHERE text LIKE '%${MARK}%'`);
  await q(`DELETE FROM physio_plan_sessions WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM physio_plans WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM visits WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM patient_cases WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM patients WHERE id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM session_counts WHERE daily_session_id IN (SELECT id FROM daily_sessions WHERE branch_id = $1)`, [B1]);
  await q(`DELETE FROM daily_sessions WHERE branch_id = $1`, [B1]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = $1`, [B1]);
  await q(`UPDATE physio_protocols SET updated_by = NULL WHERE updated_by = ANY($1::int[])`, [IDS]);
  await q(`UPDATE physio_protocols SET approved_by = NULL WHERE approved_by = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
}

async function main() {
  // ══ ق. القواعد المشتركة ══
  console.log("\n── ق. القواعد ──");
  //  §4.dn التكملة — جوابُ سليم Q5 (٢٠٢٦-١٢-٠٥): الخاناتُ الأساسية **للعلم وحده** (`unsetKeySettings` — كانت `missingDeviceSettings` تمنع الاعتماد)،
  //  والفارغُ «يعمل ببرنامج الجهاز الداخليّ». القاعدةُ نفسُها (أيُّ خانةٍ فارغة) فالتأكيداتُ ق.١–٣ كما هي، وق.٣ب يقول ما تعنيه الآن.
  const keys = (l: any) => unsetKeySettings(l).map((m) => m.keys.join("|"));
  same("ق.١ **الموجاتُ الصادمة المستعمَلة بلا إعدادات فارغةٌ خاناتُها الأربع**: النوع، والشدّة (بار أو مللي جول)، والتردّد، والنبضات",
    keys({ code: "shockwaves", params: {}, centreUse: "adjunct" }), ["mode", "pressureBar|energyMj", "frequencyHz", "impulses"]);
  same("ق.٢ **والشدّةُ بأحد بديليها تكفي**، والقيمةُ الفارغة كغيابها",
    [keys({ code: "shockwaves", params: { mode: "Focused", energyMj: "0.15", frequencyHz: "5", impulses: " " }, centreUse: "core" }),
      keys({ code: "shockwaves", params: { mode: "Radial", pressureBar: "2.5", frequencyHz: "8", impulses: "2000" }, centreUse: "core" })],
    [["impulses"], []]);
  same("ق.٣ **و«لا يُستخدم» لا يُطلب له شيء** — مكتوباً أو مشتقّاً من الدليل — ولا قاعدةَ لجهازٍ آخر",
    [keys({ code: "shockwaves", params: {}, centreUse: "not_used" }), keys({ code: "shockwaves", params: {}, centreUse: null, evidence: "not_recommended" }),
      keys({ code: "shockwaves", params: {}, centreUse: null, evidence: "optional" }).length, keys({ code: "tecar", params: {}, centreUse: "core" })],
    [[], [], 4, []]);
  same("ق.٣ب **والفارغُ يعمل ببرنامج الجهاز الداخليّ** (Q5) — والمكتملُ و«لا يُستخدم» لا",
    [runsOnInternalProgram({ code: "shockwaves", params: {}, centreUse: "core" }),
      runsOnInternalProgram({ code: "shockwaves", params: { mode: "Radial", pressureBar: "2.5", frequencyHz: "8", impulses: "2000" }, centreUse: "core" }),
      runsOnInternalProgram({ code: "shockwaves", params: {}, centreUse: "not_used" }), /برنامج الجهاز الداخليّ/.test(INTERNAL_PROGRAM_AR)],
    [true, false, false, true]);
  same("ق.٤ **الموعدُ الدوريّ**: كلّ ١–٦٠ يوماً، والمرّاتُ ١–١٠٠ أو بلا حدّ، والمرّاتُ بلا تباعدٍ تُردّ",
    [normalizeSchedule(7, 4), normalizeSchedule("", ""), normalizeSchedule(undefined, null), typeof normalizeSchedule(0, null),
      typeof normalizeSchedule(61, null), typeof normalizeSchedule(null, 4), typeof normalizeSchedule(7, 101), typeof normalizeSchedule(1.5, null)],
    [{ everyDays: 7, times: 4 }, { everyDays: null, times: null }, { everyDays: null, times: null }, "string", "string", "string", "string", "string"]);
  const L = { everyDays: 7, times: 3 };
  same("ق.٥ **هل حان؟** أوّلَ مرّة نعم، وبعد ٣ أيّامٍ من آخر تنفيذ لا (والتالي بعد سبعة)، وبعد سبعةٍ نعم، وحين يكتمل العددُ لا — وبلا موعدٍ دائماً",
    [scheduleState(L, [], "2026-01-01").due, scheduleState(L, ["2026-01-01"], "2026-01-04"), scheduleState(L, ["2026-01-01"], "2026-01-08").due,
      scheduleState(L, ["2026-01-01", "2026-01-08", "2026-01-15"], "2026-01-29"), scheduleState({}, ["2026-01-01"], "2026-01-02").due],
    [true, { due: false, done: 1, next: "2026-01-08", complete: false }, true, { due: false, done: 3, next: null, complete: true }, true]);
  same("ق.٦ **وملاحظةُ الجلسة تقول لماذا تُرك** — لم يحن (بتاريخه) أو اكتمل",
    [scheduleOffNote(scheduleState(L, ["2026-01-01"], "2026-01-04")), scheduleOffNote(scheduleState(L, ["2026-01-01", "2026-01-08", "2026-01-15"], "2026-02-01"))],
    ["موعدٌ دوريّ — لم يحن (التالي 2026-01-08)", "موعدٌ دوريّ — اكتمل عددُه (3)"]);
  same("ق.٧ **والدوريُّ خارجَ تناوب المساعدين** — لا يأخذ دوراً ولا يُعدّ «ليس دورَه»",
    sessionAdjuncts([{ deviceId: 1, centreUse: "core", displayOrder: 0 }, { deviceId: 2, centreUse: "adjunct", displayOrder: 1, everyDays: 7 },
      { deviceId: 3, centreUse: "adjunct", displayOrder: 2 }, { deviceId: 4, centreUse: "adjunct", displayOrder: 3 }], 0),
    { turnDeviceId: 3, offTurnDeviceIds: [4], outOfRange: [] });

  //  §4.hr — قرارُ سليم: يومَ الموجات الصادمة لا جهازَ حراريّ.
  const HL = [{ deviceId: 1, code: "shockwaves" }, { deviceId: 2, code: "tecar" }, { deviceId: 3, code: "hot_pack" }, { deviceId: 4, code: "ultrasound" },
    { deviceId: 5, code: "electro" }, { deviceId: 6, code: "wax" }, { deviceId: 7, code: "infrared" }];
  same("ق.٨ **يومَ الموجات الصادمة تُحجب الأجهزةُ الحرارية الأربعة والأمواجُ فوق الصوتية** (جوابُ سليم الثاني «ب») — لا الكهربائيّ؛ "
    + "وبلا موجاتٍ لا شيء، وموجاتٌ في جلسةٍ أخرى اليومَ تحجبها",
    [heatOffOnShockwaveDay(HL, [{ deviceId: 1, done: true }, { deviceId: 2, done: true }]), heatOffOnShockwaveDay(HL, [{ deviceId: 1, done: false }, { deviceId: 2, done: true }]),
      heatOffOnShockwaveDay(HL, [{ deviceId: 2, done: true }], true), heatOffOnShockwaveDay([{ deviceId: 4, code: "ultrasound" }], [{ deviceId: 4, done: true }], true)],
    [[2, 3, 4, 6, 7], [], [2, 3, 4, 6, 7], [4]]);

  //  §4.hr — جوابُ سليم الأوّل «أ»: بعد اكتمال جلسات الخطّة وبقاء موجاتٍ لم يكتمل عددُها، غيرُ الدوريّ «ليس دورَه».
  const AB = [{ deviceId: 1, everyDays: 5, times: 10 }, { deviceId: 2, everyDays: null, times: null }, { deviceId: 3 }];
  same("ق.٩ **بعد اكتمال جلسات الخطّة: غيرُ الدوريّ «ليس دورَه» ما بقيت موجات** — وقبل اكتمالها أو بلا موجاتٍ باقية أو بلا عددٍ كلّيّ لا شيء",
    [afterBlockOffDevices(AB, 24, 24, true), afterBlockOffDevices(AB, 30, 24, true), afterBlockOffDevices(AB, 23, 24, true),
      afterBlockOffDevices(AB, 24, 24, false), afterBlockOffDevices(AB, 24, null, true), afterBlockOffDevices(AB, 0, 0, true)],
    [[2, 3], [2, 3], [], [], [], []]);

  const SR = (lines: any[], st: Record<number, { complete: boolean; due: boolean }>) => {
    const r = shockwaveRemaining(lines, (l: any) => st[l.deviceId]); return [r.remaining, r.dueNow.map((l: any) => l.deviceId)]; };
  same("ق.١٠ **الموجاتُ الباقية: الموجاتُ الصادمة بعددٍ محدود وحدها** — الإبرُ والليزرُ الدوريّان لا تفتحها، والموجاتُ بلا عددٍ لا تُبقيها إلى الأبد، والمكتملةُ لا",
    [SR([{ deviceId: 1, code: "shockwaves", everyDays: 5, times: 10 }], { 1: { complete: false, due: true } }),
      SR([{ deviceId: 1, code: "shockwaves", everyDays: 5, times: 10 }], { 1: { complete: false, due: false } }),
      SR([{ deviceId: 2, code: "dry_needling", everyDays: 2, times: 6 }, { deviceId: 3, code: "laser", everyDays: 2, times: 9 }], { 2: { complete: false, due: true }, 3: { complete: false, due: true } }),
      SR([{ deviceId: 1, code: "shockwaves", everyDays: 7, times: null }], { 1: { complete: false, due: true } }),
      SR([{ deviceId: 1, code: "shockwaves", everyDays: 5, times: 10 }], { 1: { complete: true, due: false } })],
    [[true, [1]], [true, []], [false, []], [false, []], [false, []]]);

  // ══ أ. الترحيل على القاعدة ══
  console.log("\n── أ. ترحيل ١٣١ ──");
  await cleanup();
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع إعدادات الجهاز')`, [B1]);
  await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_supervise_physio)
           VALUES ($1, 'ds-admin', 'x', 'المسؤول', 'admin', NULL, '[]', true, false),
                  ($2, 'ds-sup', 'x', 'سليم', 'branch_manager', $5, $6::jsonb, true, true),
                  ($3, 'ds-spec', 'x', 'مصطفى', 'physio_specialist', $5, $6::jsonb, true, false),
                  ($4, 'ds-tech', 'x', 'علي', 'physio_technician', $5, $6::jsonb, true, false)`,
    [ADMIN, SUP, SPEC, TECH, B1, JSON.stringify([B1])]);
  //  كما على الإنتاج: سليم اعتمد ألمَ الظهر المزمن قبل الترحيل — ويُعاد الترحيلُ كاملاً هنا (يُزال سطرُه أوّلاً كأنّه لم يكن).
  await q(`DELETE FROM physio_protocol_devices pd USING devices d, physio_protocols p WHERE pd.device_id = d.id AND pd.protocol_id = p.id
             AND d.code = 'shockwaves' AND p.code = ANY($1::text[])`, [[KNEE, CHRONIC]]);
  await q(`UPDATE physio_protocols SET status = 'approved', approved_by = $2, approved_by_name = 'سليم' WHERE code = $1`, [CHRONIC, SUP]);
  await q(MIGRATION_SQL);
  const lines = async () => Object.fromEntries((await q(`SELECT p.code, pd.centre_use, pd.evidence, pd.every_days, pd.times, pd.params, pd.minutes, pd.note
      FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
      WHERE d.code = 'shockwaves' AND p.code = ANY($1::text[])`, [LINES.map((l) => l.code)])).rows.map((r) => [r.code, r]));
  const L0 = await lines();
  same("أ.١ **سطرٌ في كلّ بروتوكولٍ من السبعة** باستعماله ودليله وموعده الأسبوعيّ ومرّاته، **وإعداداتُ الجهاز فارغة** لجهاز المركز",
    LINES.map((l) => [l.code, L0[l.code]?.centre_use, L0[l.code]?.evidence, L0[l.code]?.every_days, L0[l.code]?.times, L0[l.code]?.params]),
    LINES.map((l) => [l.code, l.use, l.evidence, 7, l.times, {}]));
  same("أ.٢ **الركبةُ: أساسيٌّ بقرار سليم بعد التمارين مباشرة**، والمستعمَلُ بدقائقه وما لا يُستخدم بلاها",
    [(await q(`SELECT d.code FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
        WHERE p.code = $1 ORDER BY pd.display_order LIMIT 2`, [KNEE])).rows.map((r) => r.code), L0[KNEE]?.minutes, L0[NECK]?.minutes],
    [["exercise", "shockwaves"], 10, null]);
  const chronic = (await q(`SELECT id, status, approved_by_name FROM physio_protocols WHERE code = $1`, [CHRONIC])).rows[0];
  const auditRows = async () => (await q(`SELECT notes FROM audit_log WHERE entity_type = 'physio_protocol' AND entity_id = $1 AND user_name = 'ترحيل ١٣١'`, [chronic.id])).rows;
  same("أ.٣ **المعتمَدُ الذي صار فيه جهازٌ مستعمَلٌ ناقصُ الإعدادات يعود مسوّدةً** — بسطر تدقيقٍ يقول لماذا",
    [chronic.status, chronic.approved_by_name, (await auditRows()).length, /الموجاتُ الصادمة/.test((await auditRows())[0]?.notes ?? "")],
    ["draft", null, 1, true]);
  const counts = async () => (await q(`SELECT (SELECT count(*)::int FROM physio_protocol_devices) AS devs,
      (SELECT sum(jsonb_array_length("references"))::int FROM physio_protocols) AS refs,
      (SELECT count(*)::int FROM audit_log WHERE user_name = 'ترحيل ١٣١') AS audits,
      (SELECT string_agg(display_order::text, ',' ORDER BY id) FROM physio_protocol_devices) AS orders`)).rows[0];
  const c0 = await counts();
  await q(MIGRATION_SQL);
  same("أ.٤ **والإعادةُ لا تكرّر شيئاً**: السطورُ وترتيبُها والمراجعُ وسطورُ التدقيق", await counts(), c0);
  //  ما عدّله إنسانٌ لا يُكتب فوقه: سليم كتب ملاحظةً وإعداداتٍ في سطر الجلطة.
  await q(`UPDATE physio_protocols SET updated_by = $2 WHERE code = $1`, [STROKE, SUP]);
  await q(`UPDATE physio_protocol_devices pd SET note = 'ملاحظةُ سليم', params = '{"mode":"Radial"}'::jsonb FROM devices d, physio_protocols p
            WHERE pd.device_id = d.id AND pd.protocol_id = p.id AND d.code = 'shockwaves' AND p.code = $1`, [STROKE]);
  await q(MIGRATION_SQL);
  const s1 = (await lines())[STROKE];
  await q(`UPDATE physio_protocols SET updated_by = NULL WHERE code = $1`, [STROKE]);
  await q(MIGRATION_SQL);
  const s2 = (await lines())[STROKE];
  same("أ.٥ **وسطرٌ عدّله سليم لا يُكتب فوقه** (ملاحظتُه وإعداداتُه باقية) — وبلا أثرِ إنسانٍ يكتبه الترحيلُ بنصّه وإعداداتٍ فارغة",
    [s1?.note, s1?.params, s2?.note === LINES.find((l) => l.code === STROKE)!.note[0], s2?.params], ["ملاحظةُ سليم", { mode: "Radial" }, true, {}]);
  same("أ.٦ **وكلُّ سطر موجاتٍ صادمة في المكتبة أسبوعيّ** — المزروعةُ كذلك",
    (await q(`SELECT count(*) FILTER (WHERE pd.every_days IS DISTINCT FROM 7)::int AS n FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id
        WHERE d.code = 'shockwaves'`)).rows[0].n, 0);
  //  في بروتوكولها هي — وبروتوكولٌ آخر يذكر المرجعَ نفسَه بحقّه (الرقبةُ الارتجاجية تذكر مرجعَ الرقبة، §4.fn) ليس تكراراً.
  const refDup = (await q(`SELECT p.code, e->>'url' AS url, count(*)::int AS n FROM physio_protocols p, jsonb_array_elements(p."references") e,
      unnest($1::text[], $2::text[]) AS r(code, url) WHERE p.code = r.code AND e->>'url' = r.url GROUP BY 1, 2`,
    [REFS.map((r) => r.code), REFS.map((r) => r.url)])).rows;
  same("أ.٧ **ومراجعُ الدليل الجديدة في بروتوكولاتها مرّةً واحدة**",
    [refDup.length, refDup.every((r) => r.n === 1)], [REFS.length, true]);

  // ══ ب. من الأبواب ══
  const S = {
    admin: hdr({ userId: ADMIN, displayName: "المسؤول", role: "admin", branchId: B1, isAdmin: true, permissions: {} }),
    sup: hdr({ userId: SUP, displayName: "سليم", role: "branch_manager", branchId: B1, isAdmin: false, permissions: { canSupervisePhysio: true } }),
    spec: hdr({ userId: SPEC, displayName: "مصطفى", role: "physio_specialist", branchId: B1, isAdmin: false, permissions: {} }),
  };
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const h = req.get("x-test-session");
    if (h) {
      try { req.session = { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")), destroy: (cb: () => void) => cb() }; }
      catch { /* ignore */ }
    }
    next();
  });
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", () => r()));
  const call = async (method: string, path: string, session: string, body?: unknown) => {
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { "content-type": "application/json", "x-test-session": session },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: any = null;
    try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  const dev = Object.fromEntries((await q(`SELECT id, code FROM devices`)).rows.map((r) => [r.code, Number(r.id)]));
  await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) SELECT id, $1, true FROM devices`, [B1]);
  const idOf = async (code: string) => Number((await q(`SELECT id FROM physio_protocols WHERE code = $1`, [code])).rows[0].id);
  const kneeId = await idOf(KNEE), neckId = await idOf(NECK);
  const pick = (o: any, ks: string[]) => Object.fromEntries(ks.map((k) => [k, o?.[k]]));
  //  ما ترسله شاشةُ تحرير البروتوكول — مع تعديلٍ على سطر الموجات الصادمة.
  const bodyOf = (full: any, shock: (d: any) => any = (d) => d) => ({
    ...pick(full, ["code", "titleAr", "titleEn", "category", "ageGroup", "summary", "goals", "assessment", "exercises", "contraindications", "precautions",
      "summaryEn", "goalsEn", "assessmentEn", "exercisesEn", "contraindicationsEn", "precautionsEn", "sessionsPerWeek", "durationWeeks", "sessionMinutes",
      "totalSessions", "references"]),
    devices: (full?.devices ?? []).map((d: any) => {
      const line = pick(d, ["deviceId", "evidence", "parameters", "parametersEn", "minutes", "note", "noteEn", "params", "centreUse", "everyDays", "times"]);
      return d.code === "shockwaves" ? shock(line) : line;
    }),
  });
  const pt = Number((await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id, is_physiotherapy)
      VALUES ($1, '07709990931', $2, '64', 'physiotherapy', $3, true) RETURNING id`, [`حسن ${MARK}`, MARK, B1])).rows[0].id);
  await q(`INSERT INTO patient_cases (patient_id, case_type) VALUES ($1, 'physiotherapy')`, [pt]);

  try {
    console.log("\n── ب. من الأبواب الحقيقية ──");
    //  ══ §4.dn التكملة — **تغييرٌ مقصود بجواب سليم Q5 (٢٠٢٦-١٢-٠٥)، لا تخفيفُ اختبار** ══
    //  كانت ب.١–ب.٨ تقول: الصفحةُ تُظهر موانعَ الاعتماد، والمكتبةُ شارتَها، والاعتمادُ يُردّ ٤٠٩ ناقصاً، والمعتمَدُ يعود مسوّدةً بخانةٍ فارغة.
    //  **وسليم رفع الشرط: أجهزةُ المركز تعمل ببرامجها الداخلية** — فتقول الآن العكسَ نفسَه بالأبواب الحقيقية، ومراجعتُها العكسية تُعيد المانعَ.
    const k0 = (await call("GET", `/api/physio/protocols/${kneeId}`, S.sup)).json;
    const shock0 = (k0?.devices ?? []).find((d: any) => d.code === "shockwaves");
    same("ب.١ **صفحةُ الركبة بلا موانع اعتماد** (Q5) — والموجاتُ الصادمة بخاناتٍ فارغة تبقى بموعدها",
      [k0?.settingsBlockers ?? null, k0?.settingsReminder ?? null, runsOnInternalProgram(shock0 ?? {}), shock0?.everyDays, shock0?.times, shock0?.centreUse],
      [null, null, true, 7, 4, "core"]);
    const list = (await call("GET", `/api/physio/protocols`, S.sup)).json ?? [];
    const rowOf = (id: number) => (Array.isArray(list) ? list : list.rows ?? []).find((r: any) => r.id === id);
    same("ب.٢ **ولا شارةَ «إعداداتُ جهازٍ قبل الاعتماد» في المكتبة**", [rowOf(kneeId)?.settingsMissing ?? null, rowOf(neckId)?.settingsMissing ?? null], [null, null]);
    const a1 = await call("POST", `/api/physio/protocols/${kneeId}/approve`, S.sup);
    same("ب.٣ **والاعتمادُ يمرّ بخاناتٍ فارغة** (Q5 — كان ٤٠٩)", [a1.status, a1.json?.status], [200, "approved"]);
    const p1 = await call("PUT", `/api/physio/protocols/${kneeId}`, S.sup, bodyOf(k0, (d) => ({ ...d, params: { mode: "Radial", pressureBar: "2.5" } })));
    const k1 = (await call("GET", `/api/physio/protocols/${kneeId}`, S.sup)).json;
    same("ب.٤ **ونصفُ الإعدادات يُحفظ والبروتوكولُ يبقى معتمَداً** — والردُّ بلا موانع",
      [p1.status, p1.json?.demoted, p1.json?.settingsBlockers ?? null, k1?.status], [200, false, null, "approved"]);
    const ordKeys = (o: any) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)));
    const p2 = await call("PUT", `/api/physio/protocols/${kneeId}`, S.sup,
      bodyOf(k1, (d) => ({ ...d, params: { mode: "Focused", energyMj: "0.15", frequencyHz: "5", impulses: "1500" } })));
    const k2 = (await call("GET", `/api/physio/protocols/${kneeId}`, S.sup)).json;
    same("ب.٥ **والمكتملُ يُحفظ كما هو** — والقراءةُ القديمة سليمة: الخاناتُ المكتوبة تُعاد كما كُتبت",
      [p2.status, k2?.status, ordKeys((k2?.devices ?? []).find((d: any) => d.code === "shockwaves")?.params)],
      [200, "approved", ordKeys({ mode: "Focused", energyMj: "0.15", frequencyHz: "5", impulses: "1500" })]);
    const p3 = await call("PUT", `/api/physio/protocols/${kneeId}`, S.sup, bodyOf(k2, (d) => ({ ...d, params: {} })));
    const k3 = (await call("GET", `/api/physio/protocols/${kneeId}`, S.sup)).json;
    const note3 = (await q(`SELECT notes FROM audit_log WHERE entity_type = 'physio_protocol' AND entity_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 1`, [kneeId, SUP])).rows[0]?.notes ?? null;
    same("ب.٦ **ويبقى معتمَداً ولو أفرغ المشرفُ الخاناتِ كلَّها** (كان يعود مسوّدةً) — ولا «عاد مسوّدةً» في سطر التدقيق",
      [p3.status, p3.json?.demoted, k3?.status, /عاد مسوّدةً/.test(note3 ?? "")], [200, false, "approved", false]);
    const briefR = await call("GET", `/api/physio/protocols/${kneeId}/brief`, S.admin);
    const bshock = (briefR.json?.protocol?.devices ?? []).find((d: any) => d.code === "shockwaves");
    same("ب.٧ **وموجزُ المساعد يقول «يعمل ببرنامج الجهاز الداخليّ»** لا «مطلوبٌ قبل الاعتماد»",
      [briefR.status, bshock?.internalProgram, "settingsMissingBeforeApproval" in (bshock ?? {})], [200, INTERNAL_PROGRAM_AR, false]);
    const n0 = (await call("GET", `/api/physio/protocols/${neckId}`, S.sup)).json;
    const na = await call("POST", `/api/physio/protocols/${neckId}/approve`, S.sup);
    same("ب.٨ **و«لا يُستخدم» يُعتمد كما كان** — الرقبةُ بلا موانع", [n0?.settingsBlockers ?? null, na.status], [null, 200]);
    const badSched = await call("PUT", `/api/physio/protocols/${neckId}`, S.sup, bodyOf(n0, (d) => ({ ...d, everyDays: null, times: 3 })));
    same("ب.٩ **والمرّاتُ بلا تباعدٍ تُردّ** في البروتوكول", badSched.status, 400);

    // ── الخطّةُ والتنفيذ ──
    const created = await call("POST", `/api/patients/${pt}/physio-plans`, S.spec, { protocolId: kneeId });
    const plan = Number(created.json?.id);
    const g0 = (await call("GET", `/api/physio/plans/${plan}`, S.spec)).json;
    const pshock = (g0?.devices ?? []).find((d: any) => d.code === "shockwaves");
    same("ب.١٠ **الخطّةُ الجديدة تنسخ الموعد**: الموجاتُ الصادمة أساسيٌّ أسبوعيّ ٤ مرّات، وتاريخُ تنفيذها فارغ",
      [created.status, pshock?.centreUse, pshock?.everyDays, pshock?.times, g0?.scheduleHistory?.[dev.shockwaves]], [200, "core", 7, 4, []]);
    //  الأخصائيُّ يؤشّر مساعداً واحداً (التيكار) — فيتناوب وحده، والموجاتُ خارجَ التناوب.
    const tecar = (g0?.protocolAdjuncts ?? []).find((d: any) => d.code === "tecar");
    const lineOf = (d: any) => pick(d, ["deviceId", "minutes", "parameters", "parametersEn", "note", "noteEn", "centreUse", "everyDays", "times"]);
    const put = await call("PUT", `/api/physio/plans/${plan}`, S.spec, { titleAr: g0.titleAr, devices: [...g0.devices, tecar].map(lineOf) });
    const badPlan = await call("PUT", `/api/physio/plans/${plan}`, S.spec, { titleAr: g0.titleAr,
      devices: [...g0.devices, tecar].map(lineOf).map((d: any) => (d.deviceId === dev.shockwaves ? { ...d, everyDays: null, times: 4 } : d)) });
    same("ب.١١ **والأخصائيُّ يحفظ الموعدَ لمريضه** — والمرّاتُ بلا تباعدٍ تُردّ", [put.status, badPlan.status], [200, 400]);
    await call("PUT", `/api/physio/plans/${plan}/assignees`, S.spec, { userIds: [TECH] });
    const ap = await call("POST", `/api/physio/plans/${plan}/approve`, S.sup);
    check(ap.status === 200, "تهيئة: اعتُمدت الخطّة", JSON.stringify(ap.json));
    const g = (await call("GET", `/api/physio/plans/${plan}`, S.admin)).json;
    const D = addDaysYmd(baghdadTodayYmd(), -35);
    const items = (done: string[], notes: Record<string, string> = {}) => (g?.devices ?? []).map((d: any) => ({
      deviceId: d.deviceId, done: done.includes(d.code), minutes: done.includes(d.code) ? d.minutes : null, note: notes[d.code] ?? null }));
    const run = (date: string, done: string[], notes: Record<string, string> = {}) =>
      call("POST", `/api/physio/plans/${plan}/sessions`, S.admin, { date, items: items(done, notes) });
    //  جلسةٌ رُدّت بلا رقم — فلا بندَ يُقرأ (يسقط التأكيدُ ولا تنهار الحزمة).
    const itemOf = async (sid: number, code: string) => (Number.isInteger(sid) ? (await q(`SELECT i.done, i.off_turn, i.note FROM physio_plan_session_items i
        JOIN devices d ON d.id = i.device_id WHERE i.session_id = $1 AND d.code = $2`, [sid, code])).rows[0] : undefined);
    const sid = (r: any) => Number(r.json?.session?.id ?? r.json?.id);
    //  §4.hr — يومَ الموجات الصادمة لا تيكار (قرارُ سليم): التيكارُ يُترك بلا سبب في أيّامها.
    const e1 = await run(D, ["exercise", "shockwaves"]);
    const e2 = await run(addDaysYmd(D, 1), ["exercise", "tecar"]);
    const i2 = await itemOf(sid(e2), "shockwaves");
    same("ب.١٢ **اليومُ التالي: لم يحن موعدُها** — تُترك بلا سبب، وتُكتب «لم يحن» بتاريخ التالي",
      [e1.status, e2.status, i2?.done, i2?.off_turn, i2?.note], [200, 200, false, true, `موعدٌ دوريّ — لم يحن (التالي ${addDaysYmd(D, 7)})`]);
    const g2 = (await call("GET", `/api/physio/plans/${plan}`, S.admin)).json;
    same("ب.١٣ **والتيكارُ وحده يتناوب** — الموجاتُ الأساسيّة الدوريّة خارجَ التناوب، وتاريخُ تنفيذها مكتوب",
      [g2?.rotation?.turnDeviceId, g2?.scheduleHistory?.[dev.shockwaves]], [dev.tecar, [D]]);
    const e3 = await run(addDaysYmd(D, 7), ["exercise", "tecar"]);
    same("ب.١٤ **وبعد سبعة أيّام حان** — تركُها بلا سبب يُردّ كأيّ بندٍ مطلوب", [e3.status, /سبب/.test(e3.json?.error ?? "")], [400, true]);
    console.log("\n── ج. يومُ الموجات الصادمة بلا جهازٍ حراريّ (§4.hr) ──");
    const h1 = await run(addDaysYmd(D, 7), ["exercise", "shockwaves", "tecar"]);
    same("ج.١ **التيكارُ مع الموجات الصادمة في الجلسة نفسِها يُردّ** — برمزه ورسالةٍ تسمّي الأجهزةَ الحرارية، ولا جلسةَ تُكتب",
      [h1.status, h1.json?.code, /حراريّ/.test(h1.json?.error ?? "") && /تيكار/.test(h1.json?.error ?? ""),
        Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1 AND session_date = $2`, [plan, addDaysYmd(D, 7)])).rows[0].n)],
      [400, HEAT_ON_SHOCKWAVE_DAY, true, 0]);
    const e4 = await run(addDaysYmd(D, 7), ["exercise", "shockwaves"]);
    const i4 = await itemOf(sid(e4), "tecar");
    const v4 = (await q(`SELECT notes FROM visits WHERE id = $1`, [Number(e4.json?.visitId) || 0])).rows[0];
    same("ج.٢ **والتيكارُ بلا علامةٍ ولا سبب يمرّ** — يُحفظ «ليس دورَه» بملاحظة يوم الموجات، ولا تقول الزيارةُ «لم يُنفَّذ»",
      [e4.status, i4?.done, i4?.off_turn, i4?.note, /لم يُنفَّذ/.test(v4?.notes ?? "")], [200, false, true, SHOCKWAVE_DAY_HEAT_NOTE, false]);
    const h3 = await run(addDaysYmd(D, 7), ["exercise", "tecar"]);
    const h4 = await run(addDaysYmd(D, 7), ["exercise"]);
    const i4b = await itemOf(sid(h4), "tecar");
    const g4 = (await call("GET", `/api/physio/plans/${plan}`, S.admin)).json;
    same("ج.٣ **وجلسةٌ ثانية في اليوم نفسِه بعد الموجات** — التيكارُ فيها يُردّ أيضاً، وبلا علامةٍ يمرّ بملاحظته؛ وأيّامُ الموجات في الخطّة لشاشة التنفيذ",
      [h3.status, h3.json?.code, h4.status, i4b?.off_turn, i4b?.note, (g4?.shockwaveDays ?? []).includes(addDaysYmd(D, 7))],
      [400, HEAT_ON_SHOCKWAVE_DAY, 200, true, SHOCKWAVE_DAY_HEAT_NOTE, true]);
    //  §4.hr — جوابُ سليم الأوّل «أ»: **بعد اكتمال جلسات الخطّة زيارةُ الموجات الصادمة وحدها** حتى يكتمل عددُها.
    const doneSoFar = Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1 AND cancelled_at IS NULL`, [plan])).rows[0].n);
    const total0 = (await q(`SELECT total_sessions FROM physio_plans WHERE id = $1`, [plan])).rows[0].total_sessions;
    const early = await run(addDaysYmd(D, 14), ["shockwaves"]);
    await q(`UPDATE physio_plans SET total_sessions = $2 WHERE id = $1`, [plan, doneSoFar]);
    const nothing = await run(addDaysYmd(D, 13), []);
    const e5 = await run(addDaysYmd(D, 14), ["shockwaves"]);
    const i5 = await itemOf(sid(e5), "exercise");
    const t5 = await itemOf(sid(e5), "tecar");
    const g5 = (await call("GET", `/api/physio/plans/${plan}`, S.admin)).json;
    same("د.٦ **اكتملت جلساتُ الخطّة وبقيت موجات ⟵ زيارةُ الموجات وحدها بلا سببٍ لغيرها**: قبل اكتمالها يُطلب السبب، وبعده تُحفظ والتمرينُ والتيكارُ «ليس دورَهما» بملاحظتها، "
      + "ويومٌ بلا شيءٍ يُنفَّذ لا يُسجَّل، والخطّةُ تحمل عددَها الكلّيّ لشاشة التنفيذ",
      [early.status, /سبب/.test(early.json?.error ?? ""), nothing.status, e5.status, i5?.done, i5?.off_turn, i5?.note, t5?.off_turn, g5?.totalSessions],
      [400, true, 400, 200, false, true, AFTER_BLOCK_NOTE, true, doneSoFar]);
    await q(`UPDATE physio_plans SET total_sessions = $2 WHERE id = $1`, [plan, total0]);
    const e6 = await run(addDaysYmd(D, 21), ["exercise", "shockwaves"]);
    const e7 = await run(addDaysYmd(D, 28), ["exercise", "tecar"]);
    const i7 = await itemOf(sid(e7), "shockwaves");
    same("ب.١٥ **وحين يكتمل عددُها (٤) لا تُطلب** — تُترك بلا سبب، وتُكتب «اكتمل عددُه»",
      [e4.status, e5.status, e6.status, e7.status, i7?.off_turn, i7?.note], [200, 200, 200, 200, true, "موعدٌ دوريّ — اكتمل عددُه (4)"]);
    const visit = (await q(`SELECT notes FROM visits WHERE patient_id = $1 AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`, [pt])).rows[0];
    check(!/لم يُنفَّذ/.test(visit?.notes ?? ""), "ب.١٦ **وزيارةُ الجلسة لا تقول «لم يُنفَّذ» عن موعدٍ لم يحن أو اكتمل**", visit?.notes);

    // ══ د. ترحيل ٢١٤ — إعداداتُ المشرف للموجات الصادمة (§4.hr) ══
    console.log("\n── د. ترحيل ٢١٤ ──");
    const sortKeys = (o: any) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)));
    const kneeLine = async () => (await q(`SELECT pd.params, pd.every_days, pd.times, pd.parameters, pd.note FROM physio_protocol_devices pd
        JOIN devices d ON d.id = pd.device_id WHERE pd.protocol_id = $1 AND d.code = 'shockwaves'`, [kneeId])).rows[0];
    const audits214 = async () => (await q(`SELECT entity_id, old_values FROM audit_log WHERE user_name = 'ترحيل ٢١٤' ORDER BY id`)).rows;
    //  كما على الإنتاج: سليم كتب نصَّه وإعداداتِه بيده، والركبةُ معتمَدة (ب.٧)؛ والشعاعيُّ في التهاب الفقار بضغطٍ رقميّ، والمركّزُ في التكلّسيّ.
    await q(`UPDATE physio_protocol_devices pd SET parameters = 'نصُّ سليم' FROM devices d WHERE pd.device_id = d.id AND d.code = 'shockwaves' AND pd.protocol_id = $1`, [kneeId]);
    await q(`UPDATE physio_protocol_devices pd SET params = params || '{"pressureBar":"2.5"}'::jsonb FROM devices d, physio_protocols p
              WHERE pd.device_id = d.id AND pd.protocol_id = p.id AND d.code = 'shockwaves' AND p.code = 'axial-spa-adult'`);
    const calc0 = (await q(`SELECT pd.params FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
        WHERE d.code = 'shockwaves' AND p.code = 'calcific-shoulder-adult'`)).rows[0]?.params;
    const before = (await audits214()).length;
    const k0line = await kneeLine();
    await q(MIGRATION_214);
    const k1line = await kneeLine();
    const kp = (await call("GET", `/api/physio/protocols/${kneeId}`, S.sup)).json;
    same("د.١ **الركبةُ بإعدادات المشرف كلِّها**: شعاعيّ أو مركّز، أعلى ما يتحمّله المريض، 0.35، أعلى تردّد، 2500، الشعاعيّ 10 والمركّز 6 — كلَّ 5 أيّامٍ على الأقلّ و10 مرّات",
      [sortKeys(k1line?.params), k1line?.every_days, k1line?.times], [sortKeys({ ...k0line?.params, ...KNEE_PARAMS }), 5, 10]);
    same("د.٢ **وتبقى معتمَدةً بلا مانع** — والنصُّ الذي كتبه سليم باقٍ تحت فقرة المشرف، والملاحظةُ تقول 5–10 أيّام",
      //  Q5 — `settingsBlockers` تقاعد من الصفحة (كان `[]` هنا): «بلا مانع» صار غيابَ الحقل نفسِه.
      [kp?.status, kp?.settingsBlockers ?? null, (k1line?.parameters ?? "").startsWith(MARK_AR), (k1line?.parameters ?? "").endsWith("نصُّ سليم"), /5–10 أيّام/.test(k1line?.note ?? "")],
      ["approved", null, true, true, true]);
    const a214 = (await audits214()).slice(before);
    const axial = (await q(`SELECT pd.params FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
        WHERE d.code = 'shockwaves' AND p.code = 'axial-spa-adult'`)).rows[0]?.params;
    const calc1 = (await q(`SELECT pd.params FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
        WHERE d.code = 'shockwaves' AND p.code = 'calcific-shoulder-adult'`)).rows[0]?.params;
    same("د.٣ **والشعاعيُّ في كلّ بروتوكول بأعلى ما يتحمّله المريض** (التهابُ الفقار كان 2.5 بار)، **والمركّزُ لا يُمسّ** — وسطرُ تدقيقٍ لكلّ تغيير بالقديم كاملاً",
      [axial?.pressureBar, axial?.mode, JSON.stringify(calc1) === JSON.stringify(calc0), a214.length, a214.some((r) => Number(r.entity_id) === kneeId && /نصُّ سليم/.test(r.old_values ?? ""))],
      [RADIAL_PRESSURE, "Radial", true, 2, true]);
    await q(MIGRATION_214);
    same("د.٤ **والإعادةُ لا تغيّر شيئاً ولا تكتب سطرَ تدقيقٍ ثانياً** — ولا تكرّر فقرةَ المشرف",
      [(await audits214()).length - before, ((await kneeLine())?.parameters ?? "").split(MARK_AR).length - 1], [2, 1]);
    //  وسطرٌ تغيّرت إعداداتُه بعد الترحيل (نبضاتٌ أقلّ) يعود بإعادته — والفقرةُ لا تتكرّر فوق نصٍّ فيه الفقرة.
    await q(`UPDATE physio_protocol_devices pd SET params = params || '{"impulses":"1500"}'::jsonb FROM devices d
              WHERE pd.device_id = d.id AND d.code = 'shockwaves' AND pd.protocol_id = $1`, [kneeId]);
    await q(MIGRATION_214);
    const k5 = await kneeLine();
    same("د.٥ **وإعداداتٌ غُيّرت بعده تعود بإعادته** بسطر تدقيق، **والفقرةُ مرّةً واحدة**",
      [k5?.params?.impulses, (await audits214()).length - before, (k5?.parameters ?? "").split(MARK_AR).length - 1], ["2500", 3, 1]);
  } finally {
    await cleanup();
    httpServer.close();
    await pool.end();
  }
  console.log(failures === 0 ? "\nكلُّ التأكيدات نجحت." : `\n${failures} تأكيداً سقط.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  try { await cleanup(); } catch { /* */ }
  process.exit(1);
});
