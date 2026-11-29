// «كلفةُ Bionic AI وسلامةُ المعاينة» (§4.he — C1…C6، طلبُ المالك ٢٠٢٦-١١-٢٩). `npm run test:physio-agent-cost`
// ميزانيةُ البحث بوضع الخطّة، والمراجعُ `high`، ورصيدُ الحساب بلا إعادةٍ ولو بلا رمز حالة، والكلفةُ بعد كلّ جولة، والحدُّ الشهريّ وتنبيهُه،
// و«أعِد التجربة بالإعدادات الحالية» بلا أيّ كتابة — **و«أوقف» من أوّل جولة لا يكلّف المراجع شيئاً** — على النقاط الحقيقية وPostgres محلّي بنموذجٍ مزيّف.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-agent-cost-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { db, pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { completeExamV2 } from "./test_fixtures/physio_exam_v2";
import { applyProductionChecks } from "./test_fixtures/production_checks";
import { setAgentModelForTests, type AgentModelCall } from "./physio_agent/model";
import { isCreditExhausted, setRetryDelaysForTests } from "./physio_agent/conversation";
import { runAgentOnce, setAgentTimingForTests } from "./physio_agent/worker";
import { costThresholdNotices } from "./physio_agent/cost";
import { BUDGET_NOTE, OOL_NEEDS_PASS_ERROR } from "./physio_agent/prompts";
import {
  AI_CAP_REACHED_TEXT, baghdadMonthBounds, capLevelsReached, legacyCostUsage, turnUsageFromApi, usageUsd,
} from "@shared/ai_pricing";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg, `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows;
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");

const PORT = Number(process.env.PHYSIO_AGENT_COST_TEST_PORT) || 7061;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-كلفة-الوكيل";
const B1 = 9971;
const ADMIN = 9972, SUP = 9973, SPEC = 9974;
const IDS = [ADMIN, SUP, SPEC];
const CAP_KEY = "physio_agent_monthly_cap_usd";

// ══ النموذجُ المزيّف ══════════════════════════════════════════════════════════════════════════════════
type Step = Anthropic.Message | ((call: AgentModelCall) => Anthropic.Message | Promise<Anthropic.Message>);
const queues: Record<string, Step[]> = { writer: [], reviewer: [], auditor: [] };
const calls: AgentModelCall[] = [];
let toolSeq = 0;
const resetModel = () => { queues.writer = []; queues.reviewer = []; queues.auditor = []; calls.length = 0; };
setAgentModelForTests(async (call) => {
  calls.push(JSON.parse(JSON.stringify({ role: call.role, body: call.body })));
  const step = queues[call.role].shift();
  if (!step) throw new Error(`no scripted response for ${call.role} (call ${calls.length})`);
  return typeof step === "function" ? await step(call) : step;
});
const U = (extra: Record<string, unknown> = {}) => ({ input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 20000, cache_creation_input_tokens: 3000,
  cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 1000 }, server_tool_use: null, ...extra });
const msg = (content: any[], stop: string = "tool_use", u: Record<string, unknown> = {}): Anthropic.Message => ({
  id: `msg_${++toolSeq}`, type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason: stop, stop_sequence: null, usage: U(u),
} as any);
const tu = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++toolSeq}`, name, input });
const pass = () => msg([tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: ["constraints"] })]);
const NICE = "https://www.nice.org.uk/guidance/ng59";
const searchBlocks = (query: string) => {
  const id = `srvtoolu_${++toolSeq}`;
  return [{ type: "server_tool_use", id, name: "web_search", input: { query } },
    { type: "web_search_tool_result", tool_use_id: id, content: [{ type: "web_search_result", url: NICE, title: "NICE", encrypted_content: "x", page_age: null }] }];
};
/** جولةٌ واحدة بالأرقام أعلاه بالدولار: ١٠٠٠×٤ + ٥٠٠×٢٠ + ٢٠٠٠٠×٠٫٢ + ٢٠٠٠×٥ + ١٠٠٠×٨ لكلّ مليون. */
const TURN_USD = (1000 * 4 + 500 * 20 + 20000 * 0.2 + 2000 * 5 + 1000 * 8) / 1_000_000;
const credit400NoStatus = () => new Anthropic.APIError(undefined, { type: "error", error: { type: "invalid_request_error",
  message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } },
  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.", undefined);

async function main() {
  console.log("\n── ق. القواعدُ الصرفة ──");
  {
    const t = turnUsageFromApi(U({ server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } }));
    same("Q.1 **جولةٌ من `usage`**: الكتابةُ مقسومةٌ بمدّتها (خمسُ دقائق · ساعة) والبحثُ والفتح",
      [t.in, t.out, t.cacheRead, t.cacheWrite5m, t.cacheWrite1h, t.webSearches, t.webFetches, t.turns], [1000, 500, 20000, 2000, 1000, 2, 1, 1]);
    const noSplit = turnUsageFromApi({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 700 });
    same("Q.2 بلا `cache_creation` ⟵ الكتابةُ كلُّها بخمس دقائق", [noSplit.cacheWrite5m, noSplit.cacheWrite1h], [700, 0]);
    check(near(usageUsd(t), TURN_USD + 2 * 0.01), "Q.3 **السعرُ**: ٤ · ٢٠ · ٠٫٢٠ · ٥ · ٨ دولارات لكلّ مليون، والبحثُ ١٠ لكلّ ألف", `${usageUsd(t)} vs ${TURN_USD + 0.02}`);
    const legacy = legacyCostUsage({ writer: { in: 10, out: 20, cacheRead: 30, cacheWrite: 40, turns: 2 }, web: { writer: { searches: 3, fetches: 4 } } });
    same("Q.4 **الاستهلاكُ القديم** يُقرأ تقديراً (الكتابةُ بخمس دقائق)", legacy?.writer, { in: 10, out: 20, cacheRead: 30, cacheWrite5m: 40, cacheWrite1h: 0, webSearches: 3, webFetches: 4, turns: 2 });
    same("Q.5 العتبتان ٨٠٪ و١٠٠٪", [capLevelsReached(100, 180), capLevelsReached(144, 180), capLevelsReached(180, 180)], [[], [80], [80, 100]]);
    const b = baghdadMonthBounds("2026-12")!;
    same("Q.6 **شهرُ بغداد** يبدأ في منتصف الليل بتوقيتها", [b.start.toISOString(), b.end.toISOString()], ["2026-11-30T21:00:00.000Z", "2026-12-31T21:00:00.000Z"]);
    const midStream = new Anthropic.AnthropicError("stream error", { cause: credit400NoStatus() } as any);
    same("Q.7 **رصيدُ الحساب بلا رمز حالة** (خطأُ البثّ في منتصفه) يُعرف بنوعه أو نصّه، وملفوفاً — والخطأُ العاديّ بالنصّ نفسِه ليس من الخدمة",
      [isCreditExhausted(credit400NoStatus()), isCreditExhausted(midStream),
        isCreditExhausted(new Anthropic.APIError(undefined, { type: "error", error: { type: "billing_error", message: "x" } }, "x", undefined)),
        isCreditExhausted(new Anthropic.APIError(undefined, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, "Overloaded", undefined)),
        isCreditExhausted(new Error("credit balance is too low"))],
      [true, true, true, false, false]);
  }

  await applyProductionChecks(pool);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع كلفة الوكيل')`, [B1]);
  const users: [number, string, Record<string, unknown>][] = [[ADMIN, "admin", {}], [SUP, "branch_manager", { can_supervise_physio: true }], [SPEC, "physio_specialist", {}]];
  for (const [id, role, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `cost-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  //  §4.hf — **مَن يستعمل Bionic AI بلا اعتماد** صار مفتاحاً لكلّ مستخدم (والمسؤولُ بسلطته): هذه الحزمةُ تختبر الوكيلَ لا الإذن، فمستخدموها
  //  يحملونه؛ وطلبُ الاعتماد ورفضُ مَن لا يحمله في `test:physio-ai-access`.
  await q(`UPDATE system_users SET can_use_bionic_ai = true WHERE id = ANY($1::int[])`, [[ADMIN, SUP, SPEC]]);
  for (const u of [ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_plan_ready') ON CONFLICT DO NOTHING`, [u]);
  for (const u of [SPEC, ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_questions') ON CONFLICT DO NOTHING`, [u]);
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "exercise"]) {
    await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], B1]);
  }
  const EX1 = Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status) VALUES ('TEST-COST-A', 'أ', 'A', 'strength', 'lumbar', 'approved') RETURNING id`))[0].id);
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ('TEST-COST-LIB', 'بروتوكول الكلفة', 'Cost test protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50) RETURNING id`))[0].id);
  await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [P, devId.electro]);
  {
    const ph = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'مرحلة', 'Phase', 1, 12) RETURNING id`, [P]))[0].id);
    await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, 0, 2, 10)`, [ph, EX1]);
  }
  const sess = (id: number, role: string, perms: Record<string, unknown> = {}) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: B1,
    accessibleBranches: [B1], isAdmin: role === "admin", permissions: { canViewPatients: true, ...perms } });
  const S = { admin: sess(ADMIN, "admin"), sup: sess(SUP, "branch_manager", { canSupervisePhysio: true }), spec: sess(SPEC, "physio_specialist") };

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
  async function patient(name: string) {
    seq += 1;
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight, medical_condition, branch_id, is_physiotherapy, total_cost,
        patient_classification, governorate, address, injury_cause, injury_date, presenting_complaint)
      VALUES ($1, $2, 'من شخص آخر', $3, '46', '172', '88', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'الجلوس', '2026-05-01', 'ألم الظهر') RETURNING id`,
      [`${name} ${MARK}`, `0773${String(5000000 + seq * 7919).slice(0, 7)}`, MARK, B1]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  const form = (over: Record<string, unknown> = {}) => ({ caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "", plan: "", notes: "ملاحظة الفاحص",
    diagnosis: "ألم أسفل الظهر المزمن", prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment: completeExamV2(), ...over });
  const jobsOf = async (pid: number) => q(`SELECT * FROM physio_agent_jobs WHERE patient_id = $1 ORDER BY id`, [pid]);
  const maxOutbox = async () => Number((await q(`SELECT COALESCE(max(id),0) AS m FROM staff_notification_outbox`))[0].m);
  const outbox = async (event: string, since: number) => q(`SELECT target_user_ids, text, link_path FROM staff_notification_outbox WHERE event_type = $1 AND id > $2 ORDER BY id`, [event, since]);
  /** معاينةٌ موقّعة وطلبُ الخطّة بالزرّ (لا وظيفةَ تلقائية — تحديثُ المالك). */
  async function signAndAsk(pid: number, s = S.spec) {
    const r = await call("POST", `/api/medical/patients/${pid}/exams`, s, { ...form(), idempotencyKey: randomUUID() });
    if (r.status !== 200) throw new Error(`sign ${r.status} ${JSON.stringify(r.json)}`);
    const a = await call("POST", `/api/physio/exams/${r.json.id}/opus-plan`, s, {});
    if (a.status !== 202) throw new Error(`ask ${a.status} ${JSON.stringify(a.json)}`);
    return { examId: Number(r.json.id), jobId: Number(a.json.job.id) };
  }
  const libPlan = () => ({ mode: "library", protocol_id: P, track: { name_ar: "المسار", name_en: "Main", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [], phases: [],
    devices: [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null, program: null, fallback: [], evidence: null, reason_ar: "تحفيز", reason_en: "why" }],
    removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null, precautions_ar: "احتياط", precautions_en: null, stop_rules_ar: "توقّف إذا", stop_rules_en: null,
    home_program_ar: "برنامج", home_program_en: null, measures: [], goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [],
    sources: [{ title: "NICE", url: NICE, org: "NICE", year: 2016, used_for: "x" }] });
  const finding = () => msg([tu("report_new_finding", { kind: "contraindication", text_ar: "اعتلالٌ عضليّ وإنزيمُ العضلات فوق ٢٠٠٠ — إلى الطبيب", text_en: "myopathy, CK > 2000", source_question_id: null })]);
  const webTools = (body: any) => (body?.tools ?? []).filter((t: any) => /^web_/.test(t.type)).map((t: any) => [t.name, t.max_uses, t.max_content_tokens ?? null]);
  const toolNames = (body: any) => (body?.tools ?? []).map((t: any) => t.name);
  const park = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now(), locked_by = NULL, locked_at = NULL
      WHERE status IN ('queued','needs_answers','running') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);

  try {
    console.log("\n── أ. السلامةُ لا تُشترى: «أوقف» من أوّل جولة ──");
    const pA = await patient("اعتلال عضلي");
    const a = await signAndAsk(pA);
    resetModel(); queues.writer.push(finding());
    const beforeA = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const jA = (await jobsOf(pA))[0];
    same("A.1 **ما لم تسجّله المعاينة في أوّل جولة ⟵ يقف قبل المراجع ولا جولةَ للمراجع**، والكلفةُ للكاتب وحده بجولته",
      [jA.status, jA.error_code, calls.filter((c) => c.role === "reviewer").length, calls.length, Object.keys(jA.cost_usage ?? {}), Number(jA.cost_usage?.writer?.turns),
        near(Number(jA.cost_usd), TURN_USD), (await outbox("physio_opus_questions", beforeA)).length],
      ["needs_exam_revision", "new_finding", 0, 1, ["writer"], 1, true, 1]);
    same("A.2 والكاتبُ كان في وضع المكتبة (ثلاثٌ وثلاثٌ وستّةُ آلاف) **و«أوقف» و«لا خطّة» في أدواته**",
      [webTools(calls[0].body), ["report_new_finding", "decline_plan", "request_out_of_library_research"].every((n) => toolNames(calls[0].body).includes(n))],
      [[["web_search", 3, null], ["web_fetch", 3, 6000]], true]);

    console.log("\n── ب. ميزانيةُ البحث بوضع الخطّة (C1) والعمق (C2) ──");
    const GUIDE = "https://example.org/guide";
    const fetched = () => { const id = `srvtoolu_${++toolSeq}`; return [{ type: "server_tool_use", id, name: "web_fetch", input: { url: GUIDE } },
      { type: "web_fetch_tool_result", tool_use_id: id, content: { type: "web_fetch_result", url: GUIDE, retrieved_at: null,
        content: { type: "document", source: { type: "text", media_type: "text/plain", data: "guideline text" } } } }]; };
    const oolPlan = { ...libPlan(), mode: "out_of_library", protocol_id: null, track: null,
      phases: [{ name_ar: "المرحلة", name_en: "Phase", session_from: 1, session_to: 12, goals_ar: "أهداف", goals_en: null, progress_criteria_ar: null, progress_criteria_en: null,
        education_ar: null, education_en: null, exercises: [{ exercise_id: EX1, proposed_key: null, sets: 2, reps: 10, hold_seconds: null, rest_seconds: null, dose_note_ar: null, dose_note_en: null, why_en: null }] }],
      library_protocol: { title_ar: "بروتوكول جديد", title_en: "New protocol", category: "spine", age_group: "adult", summary_ar: "ملخّص عامّ", summary_en: null, indications_en: null,
        contraindications_ar: null, contraindications_en: null, goals_ar: null, goals_en: null },
      devices: [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null, program: null, fallback: [], evidence: "optional", reason_ar: "س", reason_en: "w" }],
      sources: [{ title: "Guide", url: GUIDE, org: "Org", year: 2024, used_for: "dose" }] };
    const pB = await patient("مكتبة");
    await signAndAsk(pB);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", oolPlan)]), msg([tu("submit_plan", libPlan())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const wB = calls.filter((c) => c.role === "writer"), rB = calls.filter((c) => c.role === "reviewer");
    same("B.1 **خطّةُ «خارج المكتبة» من محادثة المكتبة تُردّ**: تُطلب جولةُ البحث أوّلاً",
      [(wB[1]?.body.messages.at(-1) as any)?.content?.[0]?.content, (wB[1]?.body.messages.at(-1) as any)?.content?.[0]?.is_error], [OOL_NEEDS_PASS_ERROR, true]);
    same("B.2 **مراجعُ خطّة المكتبة بميزانيّتها** (بحثان وثلاثُ صفحاتٍ بستّة آلاف) **وعمقُه `high`** وسقفُه ٦٤ ألفاً — والأدواتُ ثابتةٌ في كلّ جولات الكاتب",
      [webTools(rB[0]?.body), rB[0]?.body.output_config?.effort, rB[0]?.body.max_tokens, wB.every((c) => JSON.stringify(c.body.tools) === JSON.stringify(wB[0].body.tools)),
        (await jobsOf(pB))[0].status],
      [[["web_search", 2, null], ["web_fetch", 3, 6000]], "high", 64000, true, "succeeded"]);
    await park();

    const pB2 = await patient("خارج المكتبة");
    await signAndAsk(pB2);
    resetModel();
    queues.writer.push(msg([tu("request_out_of_library_research", { reason_en: "no library protocol fits" })]),
      msg([...fetched(), tu("submit_plan", oolPlan)], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }));
    queues.reviewer.push(pass());
    queues.auditor.push(msg([tu("submit_audit", { verdict: "pass", summary_ar: "تدقيق", issues: [], sources_checked: [] })]));
    await runAgentOnce({ skipReconcile: true });
    const wO = calls.filter((c) => c.role === "writer"), rO = calls.filter((c) => c.role === "reviewer"), aO = calls.filter((c) => c.role === "auditor");
    same("B.3 **«لا بروتوكولَ يناسب» ⟵ محادثةُ كاتبٍ جديدة بميزانية «خارج المكتبة»** (٢٠ و٢٥ والصفحةُ ١٢ ألفاً، ولا أداةَ التحويل)، ومراجعُها بميزانيّتها، والمدقّقُ `xhigh`",
      [wO.length, wO[1]?.body.messages.length, /OUT-OF-LIBRARY PASS/.test(JSON.stringify(wO[1]?.body.messages[0])), webTools(wO[1]?.body),
        toolNames(wO[1]?.body).includes("request_out_of_library_research"), webTools(rO[0]?.body), aO[0]?.body.output_config?.effort, (await jobsOf(pB2))[0].status],
      [2, 1, true, [["web_search", 20, null], ["web_fetch", 25, 12000]], false, [["web_search", 15, null], ["web_fetch", 20, 12000]], "xhigh", "succeeded"]);
    await park();

    const pB3 = await patient("حد المكتبة");
    await signAndAsk(pB3);
    resetModel();
    queues.writer.push(msg([...searchBlocks("drug interaction"), tu("get_protocol", { protocol_id: P })], "tool_use", { server_tool_use: { web_search_requests: 3, web_fetch_requests: 0 } }),
      msg([...searchBlocks("more"), tu("get_protocol", { protocol_id: P })], "tool_use", { server_tool_use: { web_search_requests: 6, web_fetch_requests: 0 } }));
    await runAgentOnce({ skipReconcile: true });
    same("B.4 **حدُّ المكتبة**: بلوغُ الثلاث ⟵ «اكتفِ» في النتيجة التالية، وفوق ضعفها واثنين ⟵ تقف الوظيفة (`research_budget`)",
      [JSON.stringify(calls[1]?.body.messages.at(-1)).includes(BUDGET_NOTE), (await jobsOf(pB3))[0].error_code], [true, "research_budget"]);
    await park();

    console.log("\n── ج. رصيدُ الحساب في منتصف البثّ بلا رمز حالة (C3) ──");
    await q(`DELETE FROM system_settings WHERE setting_key = 'physio_agent_credit_notice_at'`);
    const pC = await patient("رصيد بلا حالة");
    await signAndAsk(pC);
    resetModel(); queues.writer.push(() => { throw new Anthropic.AnthropicError("stream failed", { cause: credit400NoStatus() } as any); });
    const beforeC = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const jC = (await jobsOf(pC))[0];
    same("C.1 **نهائيٌّ بلا إعادة** — لا في الجولة (نداءٌ واحد) ولا في الطابور — بنصٍّ يقول إنّ الرصيد نفد، والمالكُ والمعتمِدون يُنبَّهون",
      [jC.status, jC.error_code, calls.length, Number(jC.runs), Number(jC.failures), /نفد رصيدُ حساب Bionic AI/.test(jC.error), (await outbox("physio_opus_plan_ready", beforeC)).length >= 1],
      ["failed", "api_credit", 1, 1, 0, true, true]);
    await runAgentOnce({ skipReconcile: true });
    same("C.2 ولا يأخذه العاملُ ثانيةً", [(await jobsOf(pC))[0].status, Number((await jobsOf(pC))[0].runs)], ["failed", 1]);

    console.log("\n── د. الكلفةُ بعد كلّ جولة (C4) ──");
    const pD = await patient("كلفة كل جولة");
    await signAndAsk(pD);
    resetModel();
    queues.writer.push(msg([tu("get_protocol", { protocol_id: P })]),
      () => { throw new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "bad thing" } }, "bad thing", new Headers()); });
    await runAgentOnce({ skipReconcile: true });
    const jD = (await jobsOf(pD))[0];
    same("D.1 **الجولةُ قبل الإخفاق محسوبة** (لا تنتظر نقطة استئناف): رموزُها بمدّة كتابتها ودولاراتُها",
      [jD.status, jD.error_code, jD.cost_usage?.writer, near(Number(jD.cost_usd), TURN_USD)],
      ["failed", "api_error", { in: 1000, out: 500, turns: 1, cacheRead: 20000, webFetches: 0, webSearches: 0, cacheWrite1h: 1000, cacheWrite5m: 2000 }, true]);
    const pD2 = await patient("استئناف بلا تكرار");
    await signAndAsk(pD2);
    resetModel();
    const transient = () => { throw new Anthropic.InternalServerError(500, { type: "error", error: { type: "api_error", message: "boom" } }, "boom", new Headers()); };
    queues.writer.push(msg([tu("get_protocol", { protocol_id: P })]), transient, transient, transient, transient, transient);
    await runAgentOnce({ skipReconcile: true });
    const jD2a = (await jobsOf(pD2))[0];
    await q(`UPDATE physio_agent_jobs SET run_after = now() WHERE id = $1`, [jD2a.id]);
    resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jD2 = (await jobsOf(pD2))[0];
    same("D.2 **إخفاقٌ عابر ثمّ استئناف ⟵ لا تُعدّ جولةٌ مرّتين ولا تضيع**: الكاتبُ جولتان (واحدةٌ في كلّ تشغيل) والمراجعُ واحدة",
      [jD2a.status, jD2.status, Number(jD2.cost_usage?.writer?.turns), Number(jD2.cost_usage?.reviewer?.turns), near(Number(jD2.cost_usd), 3 * TURN_USD)],
      ["queued", "succeeded", 2, 1, true]);
    {
      //  وظيفةٌ جارية لحظةَ النشر (بلا كلفةٍ محفوظة) تُبذر من استهلاكها القديم عند أخذها، ثمّ تجمع فوقه.
      const pL = await patient("قديمة");
      const { jobId } = await signAndAsk(pL);
      await q(`UPDATE physio_agent_jobs SET cost_usage = NULL, cost_usd = NULL, checkpoint = $2::jsonb WHERE id = $1`,
        [jobId, JSON.stringify({ usage: { writer: { in: 1_000_000, out: 0, cacheRead: 0, cacheWrite: 0, turns: 3 } } })]);
      resetModel(); queues.writer.push(finding());
      await runAgentOnce({ skipReconcile: true });
      const jL = (await jobsOf(pL))[0];
      same("D.3 **القديمةُ تُبذر من استهلاكها ثمّ تجمع**: ٣ جولاتٍ قديمة (مليونُ رمزٍ = ٤ دولارات) وجولةٌ جديدة", [Number(jL.cost_usage?.writer?.turns), near(Number(jL.cost_usd), 4 + TURN_USD)], [4, true]);
    }

    console.log("\n── هـ. «تكلفة Bionic AI» والحدُّ الشهريّ (C5) ──");
    const notAdmin = await call("GET", `/api/physio/ai-cost`, S.sup);
    const rep = await call("GET", `/api/physio/ai-cost`, S.admin);
    const rowD = (rep.json?.rows ?? []).find((r: any) => r.jobId === Number(jD.id));
    same("E.1 **للمسؤول وحده**، وفيها مجموعُ الشهر والوظائفُ ومتوسّطُ الخطّة وصفٌّ لكلّ وظيفة برمز الملفّ ودولاراتها ورموزها",
      [notAdmin.status, rep.status, rep.json?.capUsd, typeof rep.json?.totalUsd, rep.json?.jobs >= 6, rep.json?.finishedPlans >= 2, typeof rep.json?.avgPerPlanUsd,
        /^WB-/.test(rowD?.patientCode ?? ""), rowD?.usd, rowD?.tokens?.cacheWrite, rowD?.turns],
      [403, 200, 180, "number", true, true, "number", true, Math.round(TURN_USD * 10000) / 10000, 3000, 1]);
    const badCap = await call("PUT", `/api/physio/ai-cost/cap`, S.admin, { capUsd: -1 });
    const supCap = await call("PUT", `/api/physio/ai-cost/cap`, S.sup, { capUsd: 1 });
    const setCap = await call("PUT", `/api/physio/ai-cost/cap`, S.admin, { capUsd: 0.01 });
    same("E.2 **الحدُّ يضعه المسؤولُ وحده** وبقيمةٍ موجبة، بسطر تدقيق", [badCap.status, supCap.status, setCap.status, setCap.json?.capUsd,
      (await q(`SELECT count(*)::int AS n FROM audit_log WHERE entity_type = 'system_setting' AND user_id = $1`, [ADMIN]))[0].n >= 1], [400, 403, 200, 0.01, true]);
    const pE = await patient("بعد الحد");
    const eE = await call("POST", `/api/medical/patients/${pE}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() });
    const refused = await call("POST", `/api/physio/exams/${eE.json?.id}/opus-plan`, S.spec, {});
    const draftE = await call("POST", `/api/physio/patients/${await patient("مسودة بعد الحد")}/exam-draft`, S.spec, { payload: form() });
    const draftAsk = await call("POST", `/api/physio/exam-drafts/${draftE.json?.draft?.id}/opus`, S.spec, { baseVersion: 1 });
    //  §4.he — **والشاشةُ تعرف قبل الضغط**: حالُ المسوّدة ولوحُ المعاينة يقولان الحدَّ لغير المسؤول (الزرُّ معطَّلٌ بسببه)، وللمسؤول لا.
    const pid = Number(draftE.json?.draft?.patientId);
    const stSpec = await call("GET", `/api/physio/patients/${pid}/exam-draft`, S.spec);
    const stAdmin = await call("GET", `/api/physio/patients/${pid}/exam-draft`, S.admin);
    const panelSpec = await call("GET", `/api/physio/exams/${eE.json?.id}/opus-job`, S.spec);
    same("E.3ب **الحدُّ ظاهرٌ قبل الضغط** — في حال المسوّدة ولوح المعاينة لغير المسؤول، ولا شيءَ للمسؤول",
      [stSpec.json?.costCap?.code, stAdmin.json?.costCap, panelSpec.json?.runBlocked?.code, panelSpec.json?.canRun], ["cost_cap", null, "cost_cap", false]);
    const adminOk = await call("POST", `/api/physio/exams/${eE.json?.id}/opus-plan`, S.admin, {});
    same("E.3 **بلغ الشهرُ الحدّ ⟵ لا وظيفةَ جديدة لغير المسؤول** (الزرّ وBionic AI في الاستمارة) بالنصّ العربيّ — **والمسؤولُ يبدأ**",
      [refused.status, refused.json?.code, refused.json?.error, draftAsk.status, draftAsk.json?.code, adminOk.status], [409, "cost_cap", AI_CAP_REACHED_TEXT, 409, "cost_cap", 202]);
    await park();
    const month = rep.json?.month;
    await q(`DELETE FROM system_settings WHERE setting_key LIKE $1`, [`physio_agent_cost_notice_${month}_%`]);
    const beforeN = await maxOutbox();
    const n1 = await costThresholdNotices(db);
    const n2 = await costThresholdNotices(db);
    const sent = await outbox("physio_opus_plan_ready", beforeN);
    same("E.4 **تنبيهُ المسؤول عند ٨٠٪ و١٠٠٪ مرّةً لكلٍّ في الشهر** — له وحده وبرابط الصفحة",
      [n1, n2, sent.length, sent.every((o) => JSON.stringify(o.target_user_ids) === JSON.stringify([ADMIN])), sent.every((o) => o.link_path === "/physio/ai-cost"), /١٠٠٪|الحدَّ/.test(sent[1]?.text ?? "")],
      [[80, 100], [], 2, true, true, true]);
    await q(`DELETE FROM system_settings WHERE setting_key = $1`, [CAP_KEY]);

    console.log("\n── و. «أعِد التجربة بالإعدادات الحالية» (C6) ──");
    const counts = async (pid: number) => [
      Number((await q(`SELECT count(*) FROM physio_plans WHERE patient_id = $1`, [pid]))[0].count),
      Number((await q(`SELECT count(*) FROM physio_plan_versions v JOIN physio_plans p ON p.id = v.plan_id WHERE p.patient_id = $1`, [pid]))[0].count),
      Number((await q(`SELECT count(*) FROM medical_exam_revisions r JOIN medical_exams e ON e.id = r.exam_id WHERE e.patient_id = $1`, [pid]))[0].count),
      JSON.stringify((await q(`SELECT assessment, diagnosis FROM medical_exams WHERE patient_id = $1 ORDER BY id`, [pid])).map((r) => r)),
    ];
    const notAdminEval = await call("POST", `/api/physio/opus-jobs/${jA.id}/eval`, S.sup, {});
    const before = await counts(pA);
    const outBefore = await maxOutbox();
    const ev = await call("POST", `/api/physio/opus-jobs/${jA.id}/eval`, S.admin, {});
    const dupEval = await call("POST", `/api/physio/opus-jobs/${jA.id}/eval`, S.admin, {});
    const realWhileEval = await call("POST", `/api/physio/exams/${a.examId}/opus-plan`, S.spec, {});
    same("F.1 **التجربةُ للمسؤول وحده**، وواحدةٌ لكلّ معاينة، **ولا تحجز المريضَ عن وظيفته** (خارجَ «وظيفةٍ نشطةٍ واحدة»)",
      [notAdminEval.status, ev.status, ev.json?.job?.kind, dupEval.json?.code, realWhileEval.status], [403, 202, "eval", "eval_active", 202]);
    await park();
    await q(`UPDATE physio_agent_jobs SET status = 'queued' WHERE id = $1`, [ev.json?.job?.id]);
    resetModel(); queues.writer.push(finding());
    await runAgentOnce({ skipReconcile: true });
    const evRow = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [ev.json?.job?.id]))[0];
    same("F.2 **تقف عند ما لم تسجّله المعاينة كما وقفت الأصلية** (اعتلالٌ عضليّ) — بلا خطّةٍ ولا نسخةٍ ولا كتابةٍ في المعاينة ولا تنبيه، ولا مراجع",
      [evRow.status, evRow.result?.eval?.outcome, calls.filter((c) => c.role === "reviewer").length, JSON.stringify(await counts(pA)) === JSON.stringify(before),
        (await q(`SELECT count(*)::int AS n FROM staff_notification_outbox WHERE id > $1`, [outBefore]))[0].n, Number(evRow.base_job_id) === Number(jA.id)],
      ["succeeded", "new_finding", 0, true, 0, true]);
    const cmp = await call("GET", `/api/physio/opus-jobs/${jA.id}/eval-compare`, S.admin);
    same("F.3 **جنباً إلى جنب**: الأصلُ وتجربتُه بنتيجتهما (نصُّ ما لم تسجّله) وكلفتِهما ورموزِهما، والمحتوى نفسُه",
      [cmp.status, cmp.json?.original?.outcome?.outcome, cmp.json?.evals?.[0]?.outcome?.outcome, /إنزيمُ العضلات/.test(cmp.json?.evals?.[0]?.outcome?.textAr ?? ""),
        cmp.json?.evals?.[0]?.sameExamContent, cmp.json?.evals?.[0]?.usd > 0, (await call("GET", `/api/physio/opus-jobs/${jA.id}/eval-compare`, S.sup)).status],
      [200, "new_finding", "new_finding", true, true, true, 403]);
    const pF = await patient("تجربة بخطة");
    const f = await signAndAsk(pF);
    resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const beforeF = await counts(pF);
    const outF = await maxOutbox();
    const evF = await call("POST", `/api/physio/exams/${f.examId}/eval`, S.admin, {});
    resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const cmpF = await call("GET", `/api/physio/opus-jobs/${f.jobId}/eval-compare`, S.admin);
    same("F.4 **تجربةٌ تكتب خطّة ⟵ ملخّصُها وحده** (البروتوكولُ والجلساتُ × في الأسبوع والأجهزة) ولا صفَّ خطّة ولا نسخة ولا تنبيه",
      [evF.status, Number(cmpF.json?.evals?.[0]?.jobId) === Number(evF.json?.job?.id), cmpF.json?.evals?.[0]?.outcome?.outcome, cmpF.json?.evals?.[0]?.outcome?.plan?.protocolId,
        cmpF.json?.evals?.[0]?.outcome?.plan?.totalSessions, cmpF.json?.evals?.[0]?.outcome?.plan?.sessionsPerWeek, cmpF.json?.evals?.[0]?.outcome?.plan?.devices,
        cmpF.json?.original?.outcome?.outcome, JSON.stringify(await counts(pF)) === JSON.stringify(beforeF), (await q(`SELECT count(*)::int AS n FROM staff_notification_outbox WHERE id > $1`, [outF]))[0].n],
      [202, true, "plan", P, 12, 6, ["electro"], "plan", true, 0]);
    const evQ = await call("POST", `/api/physio/exams/${f.examId}/eval`, S.admin, {});
    resetModel(); queues.writer.push(msg([tu("ask_questions", { questions: [{ id: "w", text_ar: "هل يعمل واقفاً؟", why_en: "load", affects: "history" }] })]));
    const outQ = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const evQRow = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [evQ.json?.job?.id]))[0];
    same("F.5 **سألت ⟵ تُسجَّل الأسئلةُ وتقف** (لا «ينتظر أجوبة» ولا تنبيهَ للفاحص)",
      [evQRow.status, evQRow.result?.eval?.outcome, evQRow.result?.eval?.questions?.length, (await q(`SELECT count(*)::int AS n FROM staff_notification_outbox WHERE id > $1`, [outQ]))[0].n],
      ["succeeded", "questions", 1, 0]);
    same("F.6 **والتجربةُ لا تظهر وظيفةً للمعاينة** (لوحُ الفاحص يقرأ الحقيقيّة)", (await call("GET", `/api/physio/exams/${f.examId}/opus-job`, S.spec)).json?.job?.id, f.jobId);
    {
      //  البوّابةُ لا تُتجاوز لتجربة: علامةٌ حمراء معلَّقة ⟵ ٤٠٩.
      await q(`INSERT INTO physio_exam_red_flag_reviews (exam_id, patient_id, branch_id, flags, status, examiner_note, requested_at) VALUES ($1, $2, $3, '[]'::jsonb, 'pending', 'ملاحظة', now())`, [f.examId, pF, B1]);
      const g = await call("POST", `/api/physio/exams/${f.examId}/eval`, S.admin, {});
      same("F.7 **التجربةُ لا تتجاوز البوّابة** (طلبُ اعتمادٍ معلَّق ⟵ ٤٠٩ `gate_closed`)", [g.status, g.json?.code], [409, "gate_closed"]);
    }
    await park();
    {
      //  المراجعة — **التجربةُ تُلغى**: بزرّها للمسؤول وحده (كانت تُستثنى فيعود ٢٠٠ ولا شيء أُلغي)، وما يعمل يُطلب إيقافُه.
      const pX = await patient("إلغاء التجربة");
      const x = await signAndAsk(pX);
      await park();
      const e1 = await call("POST", `/api/physio/exams/${x.examId}/eval`, S.admin, {});
      const bySpec = await call("POST", `/api/physio/opus-jobs/${e1.json?.job?.id}/cancel`, S.spec, {});
      const byAdmin = await call("POST", `/api/physio/opus-jobs/${e1.json?.job?.id}/cancel`, S.admin, {});
      const e1Row = (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [e1.json?.job?.id]))[0];
      const e2 = await call("POST", `/api/physio/exams/${x.examId}/eval`, S.admin, {});
      await q(`UPDATE physio_agent_jobs SET status = 'running', locked_by = 'w:1', locked_at = now(), heartbeat_at = now() WHERE id = $1`, [e2.json?.job?.id ?? 0]);
      const runCancel = await call("POST", `/api/physio/opus-jobs/${e2.json?.job?.id ?? 0}/cancel`, S.admin, {});
      const e2Row = (await q(`SELECT status, cancel_requested, cancel_reason FROM physio_agent_jobs WHERE id = $1`, [e2.json?.job?.id ?? 0]))[0];
      same("F.8 **«إلغاء» يلغي التجربةَ المقصودة** — للمسؤول وحده، والمنتظرةُ تُلغى والعاملةُ يُطلب إيقافُها",
        [bySpec.status, bySpec.json?.code, byAdmin.status, e1Row?.status, e1Row?.error_code, runCancel.status, e2Row?.status, e2Row?.cancel_requested, e2Row?.cancel_reason],
        [403, "eval_cancel_admin_only", 200, "cancelled", "cancelled_by_user", 200, "running", true, "cancelled_by_user"]);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now(), locked_by = NULL, locked_at = NULL WHERE id = $1`, [e2.json?.job?.id ?? 0]);
      //  والسلّةُ تُلغي التجربة (لا تجري على مريضٍ ذهب).
      const e3 = await call("POST", `/api/physio/exams/${x.examId}/eval`, S.admin, {});
      const { softDeletePatient } = await import("./patients/trash_store");
      await softDeletePatient({ patientId: pX, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
      same("F.9 **السلّةُ تُلغي التجربة**", (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [e3.json?.job?.id ?? 0]))[0] ?? null, { status: "cancelled", error_code: "patient_deleted" });
    }
    {
      //  المراجعة — **لا تجربةَ على معاينةٍ مُلغاة**: الطلبُ ٤٠٩، وما في الطابور يُلغى قبل أيّ نداءٍ للنموذج.
      const pY = await patient("تجربة على ملغاة");
      const y = await signAndAsk(pY);
      await park();
      const e4 = await call("POST", `/api/physio/exams/${y.examId}/eval`, S.admin, {});
      await q(`INSERT INTO medical_exam_cancellations (exam_id, patient_id, branch_id, reason) VALUES ($1, $2, $3, 'اختبار')`, [y.examId, pY, B1]);
      const refusedEval = await call("POST", `/api/physio/exams/${y.examId}/eval`, S.admin, {});
      resetModel();
      await runAgentOnce({ skipReconcile: true });
      const e4Row = (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [e4.json?.job?.id ?? 0]))[0] ?? {};
      same("F.10 **معاينةٌ مُلغاة ⟵ لا تجربة**: الطلبُ ٤٠٩ `exam_cancelled`، والمنتظرةُ تُلغى بلا نداءٍ للنموذج",
        [refusedEval.status, refusedEval.json?.code, e4Row.status, e4Row.error_code, calls.length], [409, "exam_cancelled", "cancelled", "exam_cancelled", 0]);
    }

    console.log("\n── ز. شهرُ الإنفاق لا شهرُ الإنشاء (ترحيل ٢٠٣ — مراجعةُ Codex على #782) ──");
    {
      const { addJobUsageDelta, monthSpendUsd, costCapBlock, costReport, seedLegacyCost } = await import("./physio_agent/cost");
      const turn = turnUsageFromApi(U());
      const jid = Number(jD.id);
      const byMonth = async () => (await q(`SELECT cost_usd, cost_by_month FROM physio_agent_jobs WHERE id = $1`, [jid]))[0];
      //  وظيفةٌ أُنشئت في كانون الثاني (شهر «أ») وأنفقت فيه ثمّ بعد منتصف ليل بغداد آخرَه (٢١:٣٠ بالعالميّ = ٠٠:٣٠ من شباط — شهر «ب»).
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-01-15T09:00:00Z', cost_usage = '{}'::jsonb, cost_usd = 0, cost_by_month = NULL WHERE id = $1`, [jid]);
      await addJobUsageDelta(jid, "writer", turn, db, new Date("2025-01-20T10:00:00Z"));
      const a1 = await monthSpendUsd("2025-01");
      await addJobUsageDelta(jid, "reviewer", turn, db, new Date("2025-01-31T21:30:00Z"));
      const [a2, b1, r1] = [await monthSpendUsd("2025-01"), await monthSpendUsd("2025-02"), await byMonth()];
      same("H.1 **الجولةُ في شهر إنفاقها** (بتوقيت بغداد): «أ» لا يتغيّر بجولة «ب» و«ب» يحملها، ومجموعُ الوظيفة كما كان",
        [near(a1, TURN_USD), near(a2, TURN_USD), near(b1, TURN_USD), near(Number(r1.cost_usd), 2 * TURN_USD), Object.keys(r1.cost_by_month ?? {}).sort()],
        [true, true, true, true, ["2025-01", "2025-02"]]);
      //  الحدُّ ٠٫٠٥ دولار: «أ» ٠٫٠٣٦ تحته، و«ب» يبلغه بجولته الثانية — وبالقاعدة القديمة كان «أ» يحمل الوظيفةَ كلَّها (٠٫١٠٨) و«ب» صفراً.
      await q(`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES ($1, '0.05', now())
        ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`, [CAP_KEY]);
      const atA = new Date("2025-01-25T10:00:00Z"), atB = new Date("2025-02-12T10:00:00Z");
      const before = [await costCapBlock(false, db, atA), await costCapBlock(false, db, atB)];
      await addJobUsageDelta(jid, "writer", turn, db, new Date("2025-02-10T10:00:00Z"));
      same("H.2 **الحدُّ يقرأ شهرَ الإنفاق**: «ب» يبلغ الحدَّ بما أُنفق فيه، و«أ» لا يُحسب عليه ما أُنفق بعده — والمسؤولُ مُعفى",
        [before[0], before[1], await costCapBlock(false, db, atA), (await costCapBlock(false, db, atB))?.code, await costCapBlock(true, db, atB)],
        [null, null, null, "cost_cap", null]);
      const [repA, repB] = [await costReport("2025-01"), await costReport("2025-02")];
      const rowB = repB?.rows.find((r: any) => r.jobId === jid);
      same("H.3 **«تكلفة Bionic AI» بالشهر نفسِه**: الصفُّ في الشهرين بحصّة كلٍّ (`usd`) ومجموعِ الوظيفة (`jobUsd`)، والمجموعُ مجموعُ الحصص ويطابق الحدّ",
        [repA?.totalUsd, repA?.rows.find((r: any) => r.jobId === jid)?.usd, repB?.totalUsd, rowB?.usd, rowB?.jobUsd, repB?.capReached, repA?.capReached],
        [0.036, 0.036, 0.072, 0.072, 0.108, true, false]);
      await q(`DELETE FROM system_settings WHERE setting_key = $1`, [CAP_KEY]);
      //  القائمُ قبل ٢٠٣ (له `cost_usd` بلا شهر) يُنسب كلُّه إلى شهر إنشائه، والإعادةُ لا تمسّ ما كُتب؛ والقديمُ قبل ٢٠٢ يُبذر في شهر إنشائه.
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-03-31T22:00:00Z', cost_usd = 0.5, cost_by_month = NULL WHERE id = $1`, [jid]);
      const { sql: m203 } = await import("./migrations/203_physio_agent_cost_by_month");
      await pool.query(m203);
      const back1 = (await byMonth()).cost_by_month;
      let rerun = ""; try { await pool.query(m203); } catch (e: any) { rerun = String(e?.message ?? e); }
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-05-10T09:00:00Z', cost_usage = NULL, cost_usd = NULL, cost_by_month = NULL, result = '{}'::jsonb, checkpoint = $2::jsonb WHERE id = $1`,
        [jid, JSON.stringify({ usage: { writer: { in: 1_000_000, out: 0, cacheRead: 0, cacheWrite: 0, turns: 3 } } })]);
      const legacyBefore = await monthSpendUsd("2025-05");
      await seedLegacyCost(jid);
      same("H.4 **الترحيلُ يملأ القائمَ بشهر إنشائه** (بتوقيت بغداد — ٢٢:٠٠ آخرَ آذار نيسانُ) ولا تفعل إعادتُه شيئاً، **والقديمُ يُقرأ ثمّ يُبذر في شهر إنشائه**",
        [back1, (await byMonth()).cost_by_month === null ? null : "seeded", rerun, near(legacyBefore, 4), (await byMonth()).cost_by_month, near(await monthSpendUsd("2025-05"), 4)],
        [{ "2025-04": 0.5 }, "seeded", "", true, { "2025-05": 4 }, true]);
    }
  } finally {
    httpServer.close();
    await cleanup();
    await pool.end();
  }
  console.log(failures ? `\n❌ ${failures} تأكيداً سقط` : "\n✅ كلُّ التأكيدات نجحت");
  process.exit(failures ? 1 : 0);
}

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id));
  await q(`DELETE FROM physio_agent_jobs WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM physio_exam_red_flag_reviews WHERE patient_id = ANY($1::int[])`, [pts]);
  for (const id of pts) { try { await storage.deletePatient(id); } catch (e) { console.error("cleanup delete", id, (e as Error).message); } }
  await q(`DELETE FROM physio_protocols WHERE code = 'TEST-COST-LIB' OR (origin = 'opus' AND code LIKE 'opus-%')`);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-COST-%'`);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = $1`, [B1]);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type LIKE 'physio_%' AND (exclude_user_id = ANY($1::int[]) OR target_user_ids && $1::int[] OR target_user_ids IS NULL)`, [IDS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[]) OR branch_id = $2`, [IDS, B1]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
  await q(`DELETE FROM system_settings WHERE setting_key IN ('physio_agent_credit_notice_at', $1) OR setting_key LIKE 'physio_agent_cost_notice_%'`, [CAP_KEY]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
