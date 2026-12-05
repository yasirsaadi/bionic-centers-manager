// **المسارُ السريع — وضعُ الاختبار** (§4.hz): خشونةُ الركبة وألمُ أسفل الظهر غير النوعيّ. `npm run test:physio-fast-path`
//
// ق. الأهليةُ الحتمية بشروط الدخول والاستبعاد وأسبابِ الخروج · ز. الزمن (الوسيطُ والمئينُ ٩٥ بحدّ العيّنة) ·
// أ. التجربةُ السريعة: كاتبٌ واحد بلا بحثٍ ولا أسئلة على بروتوكولٍ واحد والبوّاباتُ المراجع · ب. غيرُ المؤهَّل يُردّ بأسبابه ·
// ج. للتجربة وحدها (قيدُ القاعدة) وللمسؤول وحده · د. تقريرُ الزمن لا يخلط بيئةً ولا نموذجاً.
//
// **بنموذجٍ مزيّف** (`setAgentModelForTests`) على Postgres محلّي — الزمنُ هنا زمنُ الشيفرة لا زمنُ Opus، ويُوسم «محلّيّ · مزيّف».

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-fast-path-test-secret";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.RENDER;
for (const k of ["STAFF_TELEGRAM_BOT_TOKEN", "STAFF_TELEGRAM_BOT_USERNAME", "STAFF_TELEGRAM_WEBHOOK_SECRET"]) delete process.env[k];

import { runReadTool } from "./physio_agent/tools";
import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import { applyProductionChecks } from "./test_fixtures/production_checks";
import { setAgentModelForTests, type AgentModelCall } from "./physio_agent/model";
import { setRetryDelaysForTests } from "./physio_agent/conversation";
import { runAgentOnce, setAgentTimingForTests } from "./physio_agent/worker";
import { setProtocolFirstForTests } from "./physio_agent/pipeline";
import { softDeletePatient } from "./patients/trash_store";
import { sql as m220 } from "./migrations/220_physio_agent_fast_path";
import { baghdadTodayYmd } from "@shared/visit_date";
import { FAST_PATH_PROTOCOLS, fastPathEligibility, latencyStats, latencyVerdictAr, percentile } from "@shared/physio_fast_path";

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

const PORT = Number(process.env.PHYSIO_FAST_PATH_TEST_PORT) || 7121;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-المسار-السريع";
const B1 = 9981;
const ADMIN = 9982, SPEC = 9983;
const IDS = [ADMIN, SPEC];
const today = baghdadTodayYmd();
const daysAgo = (n: number) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);

// ══ النموذجُ المزيّف ═══════════════════════════════════════════════════════════════════════════════════
type Step = Anthropic.Message | ((call: AgentModelCall) => Anthropic.Message);
const queues: Record<string, Step[]> = { writer: [], reviewer: [], auditor: [] };
const calls: AgentModelCall[] = [];
let seqId = 0;
const resetModel = () => { queues.writer = []; queues.reviewer = []; queues.auditor = []; calls.length = 0; };
setAgentModelForTests(async (call) => {
  calls.push(JSON.parse(JSON.stringify({ role: call.role, body: call.body })));
  const step = queues[call.role].shift();
  if (!step) throw new Error(`no scripted response for ${call.role} (call ${calls.length})`);
  return typeof step === "function" ? step(call) : step;
});
const msg = (content: any[], stop = "tool_use"): Anthropic.Message => ({ id: `msg_${++seqId}`, type: "message", role: "assistant", model: "claude-opus-5-5", content,
  stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: null } } as any);
const tu = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++seqId}`, name, input });
const pass = () => msg([tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: [] })]);

//  معاينةُ خشونة ركبةٍ مؤهَّلة: ٦٠ سنة، بلا علامات خطر ولا عملية ولا قيود، والتهيّجُ متوسّط، ويمشي مستقلّاً.
const kneeExam = (over: { core?: Record<string, unknown>; module?: Record<string, unknown>; redFlags?: Record<string, "yes" | "no"> } = {}) =>
  minimalExamV3({ core: { group: "hip_knee", side: "left", ageYears: 60, diabetes: "no", fasting: "no", fac: "5", walkingAid: "none", ...(over.core ?? {}) },
    module: { condition: "knee_oa", sitToStand30: 9, ...(over.module ?? {}) }, redFlags: over.redFlags });
const lbpExam = (over: { core?: Record<string, unknown>; module?: Record<string, unknown> } = {}) =>
  minimalExamV3({ core: { group: "lumbar", side: "axial", ageYears: 40, diabetes: "no", fasting: "no", fac: "5", walkingAid: "none", onsetDate: daysAgo(200), ...(over.core ?? {}) },
    module: { condition: "nonspecific", belowKnee: "no", startBack: "low", directionPref: "none", backPain: 6, legPain: 1, ...(over.module ?? {}) } });

async function main() {
  //  §4.ix — هذه الحزمةُ تقيس المسارَ الكامل في وضع المكتبة (ميزانيّتُه وأدواتُه) بمعاينةٍ تطابق بروتوكولاً — فالمطابقةُ مطفأةٌ لها،
  //  و«البروتوكول أوّلاً» في `test:physio-agent` (ب١) و`test:protocol-shortlist`.
  setProtocolFirstForTests(false);
  // ══ ق. الأهلية ════════════════════════════════════════════════════════════════════════════════════════
  console.log("\n── ق. الأهليةُ الحتمية ──");
  const E = (a: unknown, texts: string[] = []) => fastPathEligibility(a, { today, texts });
  const ok = E(kneeExam());
  same("ق.١ **خشونةُ ركبةٍ مؤهَّلة** ⟵ بروتوكولُها، بلا خروج", [ok.eligible, ok.pathway, ok.protocolCode, ok.exits], [true, "knee_oa", FAST_PATH_PROTOCOLS.knee_oa, []]);
  same("ق.٢ **ألمُ الظهر غير النوعيّ بالمرحلة**: مزمنٌ (٢٠٠ يوم) ⟵ المزمن · حادٌّ (٢٠ يوماً) وتحت الحادّ (٦٠) ⟵ الحادّ · بلا تاريخ ⟵ خروج",
    [E(lbpExam()).protocolCode, E(lbpExam({ core: { onsetDate: daysAgo(20) } })).protocolCode, E(lbpExam({ core: { onsetDate: daysAgo(60) } })).protocolCode,
      E(lbpExam({ core: { onsetKind: "unknown", onsetDate: null } })).exits.map((x) => x.code).includes("onset_unknown")],
    [FAST_PATH_PROTOCOLS.lbp_chronic, FAST_PATH_PROTOCOLS.lbp_acute, FAST_PATH_PROTOCOLS.lbp_acute, true]);
  const codes = (a: unknown, texts: string[] = []) => E(a, texts).exits.map((x) => x.code);
  same("ق.٣ **كلُّ استبعادٍ بسببه** (ولا يقف عند أوّلها): علامةُ خطر · بعد عملية · حامل · ورمٌ حاليّ · تهيّجٌ عالٍ · FAC ٣ · تورّمٌ 2+ · ركبةٌ دون ٤٥ · قاصر", [
    codes(kneeExam({ redFlags: { fracture: "yes" } })).includes("red_flag"),
    codes(kneeExam({ core: { surgery: "yes", surgeryType: "tka", surgeryDate: daysAgo(30), surgeonInstructions: "no" } })).includes("post_surgery"),
    codes(kneeExam({ core: { sex: "female", pregnant: "yes", pregnancyMonth: 4, breastfeeding: "no" } })).includes("pregnancy"),
    codes(kneeExam({ core: { cancer: "current", cancerInField: "no" } })).includes("cancer"),
    codes(kneeExam({ core: { irritability: "high" } })).includes("high_irritability"),
    codes(kneeExam({ core: { fac: "3" } })).includes("low_fac"),
    codes(kneeExam({ module: { swellingStroke: "2+" } })).includes("effusion"),
    codes(kneeExam({ core: { ageYears: 38 } })).includes("knee_oa_young"),
    codes(kneeExam({ core: { ageYears: 16 } })).includes("minor")], Array(9).fill(true));
  same("ق.٤ **الظهر**: ألمٌ تحت الركبة بعلامةٍ عصبية · ألمُ الساق أشدّ · STarT Back عالٍ ⟵ خروجٌ لكلٍّ منها", [
    codes(lbpExam({ module: { belowKnee: "yes" } })).includes("radicular"), codes(lbpExam({ module: { legPain: 7 } })).includes("leg_dominant"),
    codes(lbpExam({ module: { startBack: "high" } })).includes("startback_high")], [true, true, true]);
  same("ق.٥ **قيدٌ صريح في النصّ أو الخانة يُخرجها** (درسُ ٣٢٩٠) — والنصُّ بلا منعٍ لا",
    [codes(kneeExam(), ["لا رفع أحمال حتى مراجعة الطبيب"]).includes("explicit_restrictions"),
      codes(kneeExam({ core: { movementRestrictions: ["no_lifting"] } })).includes("explicit_restrictions"), E(kneeExam(), ["يمشي بلا ألم ويصعد الدرج"]).eligible],
    [true, true, true]);
  same("ق.٦ **غيرُ المسارين خارجَهما**: خشونةُ الورك · اعتلالٌ جذريّ · معاينةٌ ليست إلزامية", [
    E(minimalExamV3({ core: { group: "hip_knee", ageYears: 60 }, module: { condition: "hip_oa" } })).exits.map((x) => x.code),
    E(minimalExamV3({ core: { group: "lumbar", ageYears: 40 }, module: { condition: "radiculopathy" } })).exits.map((x) => x.code),
    E({ version: 1 }).exits.map((x) => x.code)], [["pathway"], ["pathway"], ["not_v2"]]);
  //  مراجعةُ Codex على #858: الخانةُ الفارغة ليست FAC 0.
  same("ق.٨ **مستوى المشي غيرُ المسجَّل لا يُحسب FAC 0**", [codes(kneeExam({ core: { fac: null } })).includes("low_fac"), codes(kneeExam({ core: { fac: "" } })).includes("low_fac"),
    codes(kneeExam({ core: { fac: "0" } })).includes("low_fac")], [false, false, true]);
  const many = E(kneeExam({ core: { irritability: "high", fac: "2" }, redFlags: { fracture: "yes" } }));
  check(many.exits.length >= 3 && many.exits.every((x) => /[؀-ۿ]/.test(x.ar)), "ق.٧ الأسبابُ كلُّها تُجمع وكلٌّ بالعربية", JSON.stringify(many.exits));

  // ══ ز. الزمن ═════════════════════════════════════════════════════════════════════════════════════════
  console.log("\n── ز. الزمن ──");
  const s4 = latencyStats([1, 2, 3, 4]), s5 = latencyStats([50, 10, 40, 20, 30]), s6 = latencyStats([1, 2, 3, 4, 5, 6]);
  const s20 = latencyStats(Array.from({ length: 20 }, (_, i) => (i + 1) * 1000));
  same("ز.١ **لا وسيطَ تحت خمس عيّنات ولا مئينَ ٩٥ تحت عشرين** — ويُقال ذلك نصّاً", [s4.medianMs, s4.p95Ms, Boolean(s4.noteAr), s5.medianMs, s5.p95Ms, s6.medianMs,
    s20.p95Ms, s20.noteAr, s20.withinTarget, latencyStats([]).noteAr],
    [null, null, true, 30, null, 4, 19000, null, 20, "لا قياس بعد"]);
  same("ز.٣ **الحكمُ على هدف الدقيقة منفصلٌ عن زمن التجربة**: لا حكمَ دون خمس، والوسيطُ وحده دون عشرين، والحكمُ بالمئين 95",
    [/^لا حكمَ إحصائيّ/.test(latencyVerdictAr(latencyStats([30_000]))), /لا حكمَ على هدف الدقيقة/.test(latencyVerdictAr(s5)),
      /^الهدفُ متحقّق/.test(latencyVerdictAr(s20)), /^الهدفُ غيرُ متحقّق/.test(latencyVerdictAr(latencyStats(Array.from({ length: 20 }, (_, i) => (i < 18 ? 30_000 : 90_000)))))],
    [true, true, true, true]);
  same("ز.٢ المئينُ بأقرب رتبة (قيمةٌ قيست فعلاً)", [percentile([10, 20, 30, 40], 50), percentile([10, 20, 30, 40], 95), percentile([], 95)], [20, 40, null]);

  // ══ الإعداد ═══════════════════════════════════════════════════════════════════════════════════════════
  await applyProductionChecks(pool);
  await pool.query(m220);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع المسار السريع')`, [B1]);
  for (const [id, role] of [[ADMIN, "admin"], [SPEC, "physio_specialist"]] as const) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_use_bionic_ai)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true, true)`, [id, `fast-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
  }
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "exercise"]) {
    if (devId[c]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], B1]);
  }
  const card = async (code: string, nameAr: string, steps: string, region = "knee") => Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status, steps, stop_if)
    VALUES ($1, $2, $1, 'strength', $3, 'approved', $4, 'توقّف إذا زاد الألم') RETURNING id`, [`TEST-FAST-${code}`, nameAr, region, steps]))[0].id);
  const CQ = await card("Q", "شدّ عضلة الفخذ", "استلق والركبة مستقيمة، شدّ عضلة الفخذ ٥ ثوانٍ.");
  const CS = await card("S", "الجلوس والقيام", "قم من الكرسي واجلس ببطء.");
  //  بروتوكولُ خشونة الركبة يأخذ رمزَه مؤقّتاً (والأصليُّ يُعاد في النهاية).
  await q(`UPDATE physio_protocols SET code = $1 WHERE code = $2`, [`${FAST_PATH_PROTOCOLS.knee_oa}--fast`, FAST_PATH_PROTOCOLS.knee_oa]);
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ($1, 'بروتوكول تجريبي للركبة', 'Fast path test protocol', 'lower_limb', 'geriatric', 'approved', 24, 30, 6, 50) RETURNING id`, [FAST_PATH_PROTOCOLS.knee_oa]))[0].id);
  await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [P, devId.electro]);
  const ph1 = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'التخفيف', 'Relief', 1, 12) RETURNING id`, [P]))[0].id);
  for (const [i, e] of [CQ, CS].entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [ph1, e, i]);
  const other = Number((await q(`SELECT id FROM physio_protocols WHERE id <> $1 AND NOT is_archived ORDER BY id LIMIT 1`, [P]))[0]?.id ?? 0);
  //  ألمُ الظهر المزمن: بروتوكولٌ تجريبيّ برمزه، والحادُّ بروتوكولٌ آخر **من المجموعة نفسِها** (البوّابةُ تقبله — القفلُ وحده يردّه).
  await q(`UPDATE physio_protocols SET code = $1 WHERE code = $2`, [`${FAST_PATH_PROTOCOLS.lbp_chronic}--fast`, FAST_PATH_PROTOCOLS.lbp_chronic]);
  await q(`UPDATE physio_protocols SET code = $1 WHERE code = $2`, [`${FAST_PATH_PROTOCOLS.lbp_acute}--fast`, FAST_PATH_PROTOCOLS.lbp_acute]);
  const lbpProto = async (code: string, title: string) => {
    const id = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
      VALUES ($1, $2, $3, 'spine', 'adult', 'approved', 24, 30, 6, 50) RETURNING id`, [code, title, `Fast test ${code}`]))[0].id);
    const ph = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'البداية', 'Start', 1, 12) RETURNING id`, [id]))[0].id);
    await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, 0, 2, 10)`, [ph, CS]);
    return id;
  };
  const PCH = await lbpProto(FAST_PATH_PROTOCOLS.lbp_chronic, "بروتوكول ظهر تجريبي أ");
  const PAC = await lbpProto(FAST_PATH_PROTOCOLS.lbp_acute, "بروتوكول ظهر تجريبي ب");

  const sess = (id: number, role: string) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: B1,
    accessibleBranches: [B1], isAdmin: role === "admin", permissions: { canViewPatients: true } });
  const S = { admin: sess(ADMIN, "admin"), spec: sess(SPEC, "physio_specialist") };
  const app = express();
  app.use(express.json({ limit: "4mb" }));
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
    const r = await fetch(`${BASE}${path}`, { method, headers: { "content-type": "application/json", "x-test-session": session }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null; try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  let seq = 0;
  async function patient(name: string, age = 60) {
    seq += 1;
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight, medical_condition, branch_id, is_physiotherapy, total_cost,
        patient_classification, governorate, address, injury_cause, injury_date, presenting_complaint)
      VALUES ($1, $2, 'من شخص آخر', $3, $5, '170', '80', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'تآكل', '2026-01-01', 'وجع') RETURNING id`,
      [`${name} ${MARK}`, `0773${String(5000000 + seq * 7919).slice(0, 7)}`, MARK, B1, String(age)]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  async function sign(pid: number, dx: string, assessment: unknown) {
    const r = await call("POST", `/api/medical/patients/${pid}/exams`, S.spec, { idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "",
      plan: "", notes: "", diagnosis: dx, prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment });
    if (r.status !== 200) throw new Error(`sign failed ${r.status} ${JSON.stringify(r.json)}`);
    return Number(r.json.id);
  }
  const plan = (protocolId: number, devices = true) => ({
    mode: "library", protocol_id: protocolId, track: { name_ar: "خشونة", name_en: "OA", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 24, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [], phases: [],
    devices: devices ? [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: "btl-4825s-electro", program: null, fallback: [], evidence: null, reason_ar: "للألم", reason_en: "pain" }] : [],
    removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null, precautions_ar: "تدرّج بالألم", precautions_en: null,
    stop_rules_ar: "توقّف إذا تورّمت الركبة", stop_rules_en: null, home_program_ar: "شدّ الفخذ يومياً", home_program_en: null, measures: [], goals_ar: null, goals_en: null,
    rationale_ar: "خشونة ركبة", rationale_en: null, alternatives: [], assumptions: [], sources: [],
  });
  const drain = async () => { for (let i = 0; i < 6; i++) { if (!(await runAgentOnce())) break; } };
  const job = async (id: number) => (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [id]))[0];

  try {
    const pk = await patient("سعدون كاظم");
    const exK = await sign(pk, "خشونة ركبة يسرى", kneeExam());
    const el = await call("GET", `/api/physio/exams/${exK}/fast-path`, S.admin);
    same("أ.٠ أهليةُ المعاينة الموقّعة من الخادم", [el.status, el.json?.eligible, el.json?.protocolCode, el.json?.exits], [200, true, FAST_PATH_PROTOCOLS.knee_oa, []]);

    // ══ أ. التجربةُ السريعة ══════════════════════════════════════════════════════════════════════════════
    console.log("\n── أ. التجربةُ السريعة ──");
    resetModel();
    //  يقدّم بروتوكولاً آخر أوّلاً (يُردّ ولا يُحسب)، ثمّ بروتوكولَه — ولا مراجعَ يُستدعى.
    if (other) queues.writer.push(msg([tu("submit_plan", plan(other))]));
    queues.writer.push(msg([tu("submit_plan", plan(P))]));
    const st = await call("POST", `/api/physio/exams/${exK}/eval`, S.admin, { fast: true });
    const jid = Number(st.json?.job?.id);
    await drain();
    const j1 = await job(jid);
    if (j1?.status !== "succeeded") console.log("DEBUG j1", j1?.error_code, j1?.error, j1?.error_detail, JSON.stringify(j1?.result?.fastPath ?? null));
    const w = calls.filter((c) => c.role === "writer");
    const tools = (w[0]?.body?.tools ?? []).map((t: any) => t.name);
    const first = JSON.parse((w[0]?.body?.messages?.[0]?.content as any[])?.[0]?.text ?? "{}");
    same("أ.١ **تجربةٌ سريعة ناجحة**: الوظيفةُ `eval` بعلَم المسار، وخطّةٌ مقبولة بلا مراجع", [st.status, j1?.kind, j1?.fast_path, j1?.status, j1?.result?.eval?.outcome,
      calls.filter((c) => c.role === "reviewer").length, calls.filter((c) => c.role === "auditor").length], [202, "eval", true, "succeeded", "plan", 0, 0]);
    same("أ.٢ **بلا بحثٍ ولا أسئلة ولا «خارج المكتبة»**، وعمقٌ أقلّ، والمكتبةُ بروتوكولُه وحده", [
      tools.some((n: string) => /web_search|web_fetch/.test(n)), tools.includes("ask_questions"), tools.includes("request_out_of_library_research"),
      (w[0]?.body as any)?.output_config?.effort, (first.library?.protocols ?? []).map((p: any) => p.code), /FAST PATH/.test(first.task ?? ""), first.rules?.questionsAvailable],
      [false, false, false, "medium", [FAST_PATH_PROTOCOLS.knee_oa], true, false]);
    //  §4.ia — **البروتوكولُ في السياق من أوّله** (لا جولةَ لقراءته): نصُّه = ما تُرجعه الأداةُ بعينها، والتعليمةُ تقول ذلك، والقفلُ باقٍ (أ.٣).
    const toolOut = JSON.parse((await runReadTool("get_protocol", { protocol_id: P })).content);
    same("أ.٢ب **البروتوكولُ كاملاً في الرسالة الأولى = ما تُرجعه get_protocol**، والتعليمةُ «لا تستدعِها»، والمراحلُ والأجهزةُ كلُّها فيه",
      [JSON.stringify(first.library?.protocolDetail) === JSON.stringify(toolOut), /do not call get_protocol/.test(first.task ?? ""),
        (first.library?.protocolDetail?.phases ?? []).length === (toolOut.phases ?? []).length && (toolOut.phases ?? []).length > 0,
        (first.library?.protocolDetail?.devices ?? []).length === (toolOut.devices ?? []).length], [true, true, true, true]);
    same("أ.٣ **بروتوكولٌ غيرُه يُردّ ويُصحَّح** (لا يُحسب تقديماً)، والخطّةُ على بروتوكوله", [other ? w.length : 2, j1?.result?.proposal?.accepted?.protocolId], [2, P]);
    same("أ.٤ **النتيجةُ موسومة**: محلّيٌّ بنموذجٍ مزيّف، والمسارُ ببروتوكوله", [j1?.result?.runEnv, j1?.result?.simulated, j1?.result?.fastPath?.protocolCode, j1?.result?.fastPath?.eligible],
      ["local", true, FAST_PATH_PROTOCOLS.knee_oa, true]);
    same("أ.٥ **ولا شيءَ يُكتب للمريض**: لا خطّةَ ولا نسخة", [(await q(`SELECT count(*)::int n FROM physio_plans WHERE patient_id = $1`, [pk]))[0].n], [0]);

    //  ظهرٌ مزمن: الحادُّ من المجموعة نفسِها تقبله البوّابة — **والقفلُ يردّه** فيُكتب المزمن.
    const pl = await patient("كريم عباس", 40);
    const exL = await sign(pl, "ألم أسفل الظهر منذ سبعة أشهر", lbpExam());
    resetModel();
    queues.writer.push(msg([tu("submit_plan", plan(PAC, false))]), msg([tu("submit_plan", plan(PCH, false))]));
    const stL = await call("POST", `/api/physio/exams/${exL}/eval`, S.admin, { fast: true });
    await drain();
    const jL = await job(Number(stL.json?.job?.id));
    same("أ.٦ **المرحلةُ تحكم البروتوكول**: مزمنٌ قُدّم له بروتوكولُ الحادّ (من مجموعته) ⟵ يُردّ ويُكتب على المزمن", [stL.status, jL?.result?.fastPath?.protocolCode,
      calls.filter((c) => c.role === "writer").length, jL?.result?.proposal?.accepted?.protocolId === PCH, jL?.result?.eval?.outcome], [202, FAST_PATH_PROTOCOLS.lbp_chronic, 2, true, "plan"]);

    // ══ ب. غيرُ المؤهَّل ═════════════════════════════════════════════════════════════════════════════════
    console.log("\n── ب. غيرُ المؤهَّل ──");
    const pr = await patient("نوري فاضل", 40);
    const exR = await sign(pr, "ألم ظهر مع نزول للساق", lbpExam({ module: { belowKnee: "yes", legPain: 7 } }));
    resetModel();
    const bad = await call("POST", `/api/physio/exams/${exR}/eval`, S.admin, { fast: true });
    same("ب.١ **يُردّ ٤٠٩ بأسبابه قبل أيّ نداءٍ للنموذج**، ولا وظيفة", [bad.status, bad.json?.code, (bad.json?.exits ?? []).map((x: any) => x.code).sort(), calls.length,
      (await q(`SELECT count(*)::int n FROM physio_agent_jobs WHERE patient_id = $1`, [pr]))[0].n], [409, "fast_path_ineligible", ["leg_dominant", "radicular"], 0, 0]);
    //  تتغيّر المعاينةُ بين الطلب والتشغيل (يُكتب في الصفّ كما يكتبه تنقيحٌ) ⟵ تُعاد الأهليةُ عند التشغيل فلا يُستدعى النموذج.
    resetModel();
    const pk2 = await patient("حميد جبار");
    const exK2 = await sign(pk2, "خشونة ركبة", kneeExam());
    const st2 = await call("POST", `/api/physio/exams/${exK2}/eval`, S.admin, { fast: true });
    { const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL app.allow_exam_edit = 'on'");
        await c.query(`UPDATE medical_exams SET assessment = $2::jsonb WHERE id = $1`, [exK2, JSON.stringify(kneeExam({ core: { irritability: "high" } }))]); await c.query("COMMIT"); }
      finally { c.release(); } }
    await drain();
    const j2 = await job(Number(st2.json?.job?.id));
    check(calls.length === 0 && ["failed", "cancelled"].includes(j2?.status) && (j2?.error_code === "fast_path_ineligible" || j2?.error_code === "exam_changed"),
      "ب.٢ **الأهليةُ تُعاد عند التشغيل**: معاينةٌ تغيّرت فصارت غيرَ مؤهَّلة ⟵ لا نداءَ للنموذج", JSON.stringify({ calls: calls.length, status: j2?.status, code: j2?.error_code }));

    // ══ ج. للتجربة وحدها وللمسؤول وحده ═══════════════════════════════════════════════════════════════════
    console.log("\n── ج. حدودُ وضع الاختبار ──");
    const nonAdmin = await call("POST", `/api/physio/exams/${exK}/eval`, S.spec, { fast: true });
    const latNonAdmin = await call("GET", `/api/physio/fast-path/latency`, S.spec);
    let ckName: string | null = null;
    try { await q(`UPDATE physio_agent_jobs SET kind = 'write', trigger = 'manual' WHERE id = $1`, [jid]); } catch (e: any) { ckName = e?.constraint ?? String(e?.message); }
    same("ج.١ **للمسؤول وحده**، **وقيدُ القاعدة يمنع المسارَ السريع على وظيفةٍ تكتب خطّة** (`ck_paj_fast_eval`)",
      [nonAdmin.status, latNonAdmin.status, ckName], [403, 403, "ck_paj_fast_eval"]);

    // ══ د. الزمن ═════════════════════════════════════════════════════════════════════════════════════════
    console.log("\n── د. تقريرُ الزمن ──");
    for (let i = 0; i < 4; i++) {
      resetModel(); queues.writer.push(msg([tu("submit_plan", plan(P))]));
      await call("POST", `/api/physio/exams/${exK}/eval`, S.admin, { fast: true }); await drain();
    }
    resetModel(); queues.writer.push(msg([tu("submit_plan", plan(P))])); queues.reviewer.push(pass());
    const full = await call("POST", `/api/physio/exams/${exK}/eval`, S.admin, {}); await drain();
    const jf = await job(Number(full.json?.job?.id));
    same("د.١ **التجربةُ الكاملة كما كانت**: كاتبٌ ثمّ مراجع، بلا علَم المسار", [jf?.fast_path, jf?.result?.eval?.outcome, calls.filter((c) => c.role === "reviewer").length,
      jf?.result?.runEnv, jf?.result?.fastPath ?? null], [false, "plan", 1, "local", null]);
    await q(`UPDATE physio_agent_jobs SET result = result - 'runEnv' - 'simulated' WHERE id = (SELECT min(id) FROM physio_agent_jobs WHERE kind = 'eval' AND patient_id = $1)`, [pk]);
    const lat = await call("GET", `/api/physio/fast-path/latency`, S.admin);
    const g = (mode: string) => (lat.json?.groups ?? []).find((x: any) => x.env === "local" && x.simulated === true && x.mode === mode);
    same("د.٢ **لا يُخلط قياسٌ بقياس**: المحلّيُّ المزيّف بمساره وحده — السريعُ بخمس خططٍ بعد إسقاط غير الموسوم (وسيطٌ بلا مئينٍ ٩٥ دون عشرين، ويُقال)، والكاملُ بواحدة (بلا وسيط)، ولا «منشور»",
      [lat.status, lat.json?.targetMs, g("fast")?.total?.n, typeof g("fast")?.total?.medianMs, g("fast")?.total?.p95Ms, Boolean(g("fast")?.total?.noteAr),
        g("full")?.total?.n, g("full")?.total?.medianMs, (lat.json?.groups ?? []).some((x: any) => x.env === "deployed"), lat.json?.unlabeled >= 1],
      [200, 60000, 5, "number", null, true, 1, null, false, true]);
    same("د.٢ب **زمنُ كلّ تجربة وحدها والحكمُ في سطرٍ منفصل**: آخرُ التجارب بزمنها (والخروجُ بلا زمن)، والحكمُ «لا حكمَ» دون عشرين",
      [(g("fast")?.recent ?? []).some((t: any) => typeof t.ms === "number"), (g("fast")?.recent ?? []).some((t: any) => t.ms === null && t.code),
        /لا حكمَ على هدف الدقيقة/.test(g("fast")?.verdictAr ?? ""), /^لا حكمَ إحصائيّ/.test(g("full")?.verdictAr ?? "")], [true, true, true, true]);
    const fx = g("fast")?.exits ?? {};
    same("د.٣ **الخروجُ لا يدخل الزمن** ويُعدّ بسببه", [(fx.fast_path_ineligible ?? 0) + (fx.exam_changed ?? 0) > 0], [true]);
    //  مراجعةُ Codex على #858: إصداران من النموذج لا يُخلطان في وسيطٍ واحد — واسمُ النموذج لا يصل الواجهة.
    await q(`UPDATE physio_agent_jobs SET result = jsonb_set(result, '{model}', '"other-model-x"') WHERE id = (SELECT max(id) FROM physio_agent_jobs WHERE kind = 'eval' AND fast_path AND patient_id = $1 AND result->'eval'->>'outcome' = 'plan')`, [pk]);
    const lat2 = await call("GET", `/api/physio/fast-path/latency`, S.admin);
    const fastGroups = (lat2.json?.groups ?? []).filter((x: any) => x.env === "local" && x.simulated && x.mode === "fast" && x.total.n > 0);
    same("د.٤ **كلُّ إصدارٍ من النموذج سطرٌ مستقلّ** بتسميةٍ بلا اسم النموذج", [fastGroups.map((x: any) => x.total.n).sort(), fastGroups.map((x: any) => x.modelLabel).sort(),
      JSON.stringify(lat2.json).includes("other-model-x")], [[1, 4], ["الإصدار 1", "الإصدار 2"], false]);
    //  مراجعةُ Codex على #859: تجربةٌ موسومةٌ بلا نموذجٍ مسجَّل (قبل #859) مع إصدارٍ واحدٍ مسجَّل — سطران مسمّيان لا سطران بلا تسمية.
    await q(`UPDATE physio_agent_jobs SET result = jsonb_set(result, '{model}', (SELECT result->'model' FROM physio_agent_jobs WHERE id = (SELECT min(id) FROM physio_agent_jobs WHERE kind = 'eval' AND fast_path AND patient_id = $1 AND result->'eval'->>'outcome' = 'plan'))) WHERE kind = 'eval' AND patient_id = $1 AND result ? 'model'`, [pk]);
    await q(`UPDATE physio_agent_jobs SET result = result - 'model' WHERE id = (SELECT max(id) FROM physio_agent_jobs WHERE kind = 'eval' AND fast_path AND patient_id = $1 AND result->'eval'->>'outcome' = 'plan')`, [pk]);
    const lat3 = await call("GET", `/api/physio/fast-path/latency`, S.admin);
    const fg3 = (lat3.json?.groups ?? []).filter((x: any) => x.env === "local" && x.simulated && x.mode === "fast" && x.total.n > 0);
    same("د.٥ **غيرُ المسجَّل فئةٌ مسمّاة** مع إصدارٍ واحد: «الإصدار 1» و«إصدارٌ غير مسجَّل»، والمفتاحان مختلفان", [fg3.map((x: any) => x.total.n).sort(), fg3.map((x: any) => x.modelLabel).sort(),
      new Set(fg3.map((x: any) => x.modelLabel)).size], [[1, 4], ["إصدارٌ غير مسجَّل", "الإصدار 1"], 2]);

    // ══ هـ. مقترحُ التجربة كاملاً للقراءة (§4.hz التكملة ٤) ══════════════════════════════════════════════
    console.log("\n── هـ. مقترحُ التجربة للقراءة ──");
    const counts = async () => (await q(`SELECT (SELECT count(*) FROM physio_plans)::int AS plans, (SELECT count(*) FROM physio_plan_versions)::int AS versions,
        (SELECT count(*) FROM staff_notification_outbox)::int AS outbox, (SELECT count(*) FROM staff_inbox)::int AS inbox, (SELECT count(*) FROM audit_log)::int AS audit,
        (SELECT max(updated_at)::text FROM physio_agent_jobs) AS jobs_touched, (SELECT md5(string_agg(result::text, '' ORDER BY id)) FROM physio_agent_jobs) AS results`))[0];
    const before = await counts();
    const ev = await call("GET", `/api/physio/opus-jobs/${jid}/eval-plan-view`, S.admin);
    const m = ev.json?.evalMeta ?? {};
    same("هـ.١ **المقترحُ كاملاً بوسم التجربة**: المراحلُ والبنودُ والجرعةُ وخلاصةُ الطبيب، ومصدرُ الجرعة وسببُ الجهاز والجولاتُ والزمن من المحفوظ",
      [ev.status, ev.json?.view?.draft, m.markAr, (ev.json?.view?.phases ?? []).length > 0, Array.isArray(ev.json?.summary), m.dose?.final?.totalSessions, m.dose?.submitted?.sessionsPerWeek,
        /النموذج/.test(m.dose?.sourceAr?.sessionsPerWeek ?? ""), (m.devices ?? []).map((d: any) => [d.code, d.reasonAr]), (m.turns ?? []).length >= 1,
        typeof m.timing?.queueMs, (m.timing?.segments ?? []).some((x: any) => x.stage === "writing"), m.fastPath],
      [200, true, "تجربة — لا تُنفّذ", true, true, 24, 6, true, [["electro", "للألم"]], true, "number", true, true]);
    const after = await counts();
    same("هـ.٢ **العرضُ لا يكتب شيئاً**: لا خطّةَ ولا نسخةَ ولا تنبيهَ ولا إشعارَ ولا سطرَ تدقيق، ولا تتغيّر وظيفة", [after], [before]);
    const evSpec = await call("GET", `/api/physio/opus-jobs/${jid}/eval-plan-view`, S.spec);
    const evNone = await call("GET", `/api/physio/opus-jobs/999999/eval-plan-view`, S.admin);
    const evFail = await call("GET", `/api/physio/opus-jobs/${Number(st2.json?.job?.id)}/eval-plan-view`, S.admin);
    const stripId = Number((await q(`SELECT max(id) AS id FROM physio_agent_jobs WHERE kind = 'eval' AND fast_path AND patient_id = $1 AND result->'eval'->>'outcome' = 'plan' AND id <> $2`, [pk, jid]))[0].id);
    await q(`UPDATE physio_agent_jobs SET result = result - 'proposal' WHERE id = $1`, [stripId]);
    const evStrip = await call("GET", `/api/physio/opus-jobs/${stripId}/eval-plan-view`, S.admin);
    same("هـ.٣ **للمسؤول وحده، وما لم يُحفظ لا يُخترع**: غيرُ المسؤول ٤٠٣، والمجهولةُ ٤٠٤، والتجربةُ بلا خطّة ٤٠٩، والتجربةُ بلا اقتراحٍ محفوظ ٤٠٩ «لم تُحفظ»",
      [evSpec.status, evNone.status, evFail.status, evFail.json?.code, evStrip.status, evStrip.json?.code, /لم تُحفظ/.test(evStrip.json?.error ?? "")],
      [403, 404, 409, "eval_no_proposal", 409, "eval_no_proposal", true]);
    //  مراجعةُ Codex على #862: (١) قصٌّ في جولةٍ سابقة لا يُنسب إلى ما قدّمته الجولةُ المقبولة مباشرةً، (٢) جهازٌ في البروتوكول الآن بلا أثرٍ في سجلّ التجربة
    //  لا يُنسب تركُه إلى النموذج. والضابطان: القصُّ الحقيقيّ يُقال، والمتروكُ بأثره يُنسب إلى النموذج.
    const fin = Number(m.dose?.final?.sessionsPerWeek);
    const clone = async (patch: string, args: unknown[]) => Number((await q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, status, finished_at, started_at, fast_path, result)
      SELECT patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, status, finished_at, started_at, fast_path, ${patch} FROM physio_agent_jobs WHERE id = $1 RETURNING id`, [jid, ...args]))[0].id);
    const clampEntry = JSON.stringify([{ code: "dose_clamped", kind: "clamped", target: "dose.sessions_per_week", reasonAr: "قصّ", before: fin + 3, after: fin }]);
    const earlier = await clone(`jsonb_set(jsonb_set(result, '{gateLog}', coalesce(result->'gateLog', '[]'::jsonb) || $2::jsonb), '{proposal,accepted,dose,sessionsPerWeek}', to_jsonb($3::int))`, [clampEntry, fin]);
    const real = await clone(`jsonb_set(jsonb_set(result, '{gateLog}', coalesce(result->'gateLog', '[]'::jsonb) || $2::jsonb), '{proposal,accepted,dose,sessionsPerWeek}', to_jsonb($3::int))`, [clampEntry, fin + 3]);
    //  جهازٌ يُضاف إلى البروتوكول **بعد** التجربة (حالةُ Codex بعينها)، وضابطُها: نسخةٌ في سجلّها أثرُ تركه.
    const gpid = Number((await q(`SELECT result->'proposal'->'acceptedGated'->>'protocolId' AS p FROM physio_agent_jobs WHERE id = $1`, [jid]))[0].p);
    const tecarId = Number((await q(`SELECT id FROM devices WHERE code = 'tecar'`))[0].id);
    const hadTecar = (await q(`SELECT 1 FROM physio_protocol_devices WHERE protocol_id = $1 AND device_id = $2`, [gpid, tecarId])).length > 0;
    if (!hadTecar) await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, centre_use, evidence) VALUES ($1, $2, 'adjunct', 'optional')`, [gpid, tecarId]);
    const withTrace = await clone(`jsonb_set(result, '{gateLog}', coalesce(result->'gateLog', '[]'::jsonb) || $2::jsonb)`,
      [JSON.stringify([{ code: "protocol_device_omitted", kind: "info", target: "device:tecar", reasonAr: "جهازٌ في البروتوكول لم يختره Bionic AI" }])]);
    const vE = (await call("GET", `/api/physio/opus-jobs/${earlier}/eval-plan-view`, S.admin)).json?.evalMeta;
    const vR = (await call("GET", `/api/physio/opus-jobs/${real}/eval-plan-view`, S.admin)).json?.evalMeta;
    const vN = (await call("GET", `/api/physio/opus-jobs/${jid}/eval-plan-view`, S.admin)).json?.evalMeta;
    const vT = (await call("GET", `/api/physio/opus-jobs/${withTrace}/eval-plan-view`, S.admin)).json?.evalMeta;
    if (!hadTecar) await q(`DELETE FROM physio_protocol_devices WHERE protocol_id = $1 AND device_id = $2`, [gpid, tecarId]);
    const byOf = (x: any) => (x?.omittedDevices ?? []).find((d: any) => d.code === "tecar")?.byAr ?? null;
    same("هـ.٤ **ما يُنسب إلى التجربة من سجلّها وحده** (مراجعةُ Codex على #862): قصٌّ سابق لرقمٍ قدّمته الأخيرةُ مباشرةً ⟵ «اختيارُ النموذج» لا «قصّته»، والقصُّ الحقيقيّ يُقال؛ وجهازٌ أُضيف إلى البروتوكول بعد التجربة ⟵ «غيرُ معروفة» لا «لم يكتب سبباً»، وبأثره في السجلّ ⟵ النموذج",
      [/قصّته/.test(vE?.dose?.sourceAr?.sessionsPerWeek ?? ""), /النموذج/.test(vE?.dose?.sourceAr?.sessionsPerWeek ?? ""), /قصّته/.test(vR?.dose?.sourceAr?.sessionsPerWeek ?? ""),
        /غيرُ معروفة/.test(byOf(vN) ?? ""), byOf(vT)],
      [false, true, true, true, "النموذج — لم يكتب سبباً"]);
    //  §4.ix — **«من المكتبة مباشرةً» فئةٌ مستقلّة في القياس** (لا تُخلط بالكامل) والطريقُ في ورقة التجربة.
    {
      //  §4.iy (المراجعة) — المطابَقةُ القديمة **راجعها المراجعُ فعلاً** (مراجعةٌ محفوظة): الفئةُ بما جرى لا بغياب العلامة وحده.
      const matched = await clone(`result || '{"protocolFirst":{"path":"matched","startMode":"matched","switchedToOol":false,"candidates":[],"chosenCode":null},"reviews":[{"verdict":"pass","issues":[],"round":1}],"runEnv":"local","simulated":true}'::jsonb`, []);
      await q(`UPDATE physio_agent_jobs SET fast_path = false WHERE id = $1`, [matched]);
      const latM = await call("GET", `/api/physio/fast-path/latency`, S.admin);
      const evM = (await call("GET", `/api/physio/opus-jobs/${matched}/eval-plan-view`, S.admin)).json?.evalMeta;
      //  §4.iy — مطابَقةٌ بلا `reviewSkipped` (قبل ٢٠٢٦-١٢-٠٥ أو على بروتوكولٍ من خارج القائمة) راجعها المراجعُ: فئةُ «مع المراجع» لا تُخلط بما قُبل بالبوّابات وحدها.
      same("هـ.٥ **«من المكتبة مباشرةً» فئةٌ في القياس** وطريقُ التجربة في ورقتها (§4.ix) — **ومع المراجع فئتُها** (§4.iy)",
        [(latM.json?.groups ?? []).some((g: any) => g.mode === "matched_reviewed" && g.recent.some((r: any) => r.jobId === matched)), evM?.path, vN?.path], [true, "matched", "fast"]);
      const skipped = await clone(`result || '{"protocolFirst":{"path":"matched","startMode":"matched","switchedToOol":false,"candidates":[],"chosenCode":null},"reviewSkipped":"matched","runEnv":"local","simulated":true}'::jsonb`, []);
      await q(`UPDATE physio_agent_jobs SET fast_path = false WHERE id = $1`, [skipped]);
      const latS = await call("GET", `/api/physio/fast-path/latency`, S.admin);
      const inMode = (m: string, id: number) => (latS.json?.groups ?? []).some((g: any) => g.mode === m && g.recent.some((r: any) => r.jobId === id));
      same("هـ.٥ب §4.iy **«من المكتبة مباشرةً — بلا مراجعٍ ثانٍ» فئةٌ مستقلّة** (`reviewSkipped`) لا يدخل وسيطَها ما راجعه المراجع",
        [inMode("matched", skipped), inMode("matched_reviewed", skipped), inMode("matched", matched)], [true, false, false]);
      //  §4.iy (المراجعة) — وظيفةٌ «matched» جديدة انتهت ببوّابةٍ مانعة قبل أيّ مراجع (لا علامةَ تخطٍّ لأنّها لم تُقبل) ⟵ فئةُ «بلا مراجعٍ ثانٍ»،
      //  لا تُحسب نتيجتُها ولا خروجُها على «مع المراجع».
      const blocked = await clone(`(result - 'eval' - 'reviews') || '{"protocolFirst":{"path":"matched","startMode":"matched","switchedToOol":false,"candidates":[],"chosenCode":null},"runEnv":"local","simulated":true}'::jsonb`, []);
      await q(`UPDATE physio_agent_jobs SET fast_path = false, status = 'failed', error_code = 'gates_blocking', error = 'بوّاباتٌ مانعة', result = jsonb_set(result, '{usage,reviewer,turns}', '0'::jsonb, true) WHERE id = $1`, [blocked]);
      const latB = await call("GET", `/api/physio/fast-path/latency`, S.admin);
      const gB = (m: string) => (latB.json?.groups ?? []).filter((g: any) => g.mode === m && g.recent.some((r: any) => r.jobId === blocked));
      same("هـ.٥ج §4.iy (المراجعة) **«matched» فشلت ببوّابةٍ قبل المراجع ⟵ فئةُ «بلا مراجعٍ ثانٍ»** وخروجُها فيها، لا في «مع المراجع»",
        [gB("matched").length, gB("matched_reviewed").length, gB("matched")[0]?.exits?.gates_blocking > 0], [1, 0, true]);
    }
  } finally {
    await q(`UPDATE physio_protocols SET code = 'TEST-FAST-LIB' WHERE code = $1 AND title_en = 'Fast path test protocol'`, [FAST_PATH_PROTOCOLS.knee_oa]).catch(() => undefined);
    for (const c of [FAST_PATH_PROTOCOLS.lbp_chronic, FAST_PATH_PROTOCOLS.lbp_acute]) {
      await q(`UPDATE physio_protocols SET code = 'TEST-FAST-' || id WHERE code = $1 AND title_en LIKE 'Fast test %'`, [c]).catch(() => undefined);
      await q(`UPDATE physio_protocols SET code = $1 WHERE code = $2`, [c, `${c}--fast`]).catch(() => undefined);
    }
    await q(`UPDATE physio_protocols SET code = $1 WHERE code = $2`, [FAST_PATH_PROTOCOLS.knee_oa, `${FAST_PATH_PROTOCOLS.knee_oa}--fast`]).catch(() => undefined);
    for (const pid of (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id))) {
      await softDeletePatient({ patientId: pid, reason: "انتهى اختبار المسار السريع", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any }).catch(() => undefined);
    }
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id));
  await q(`DELETE FROM physio_agent_jobs WHERE patient_id = ANY($1::int[])`, [pts]);
  for (const id of pts) { try { await storage.deletePatient(id); } catch { /* */ } }
  await q(`DELETE FROM physio_protocols WHERE code = 'TEST-FAST-LIB' OR title_en LIKE 'Fast test %'`);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-FAST-%'`).catch(() => undefined);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = $1`, [B1]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
