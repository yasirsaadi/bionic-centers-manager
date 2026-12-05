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
import { sql } from "drizzle-orm";
import { db, pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { completeExamV2 } from "./test_fixtures/physio_exam_v2";
import { applyProductionChecks } from "./test_fixtures/production_checks";
import { setAgentModelForTests, type AgentModelCall } from "./physio_agent/model";
import { isCreditExhausted, isSpendLimitReached, isTransient, setRetryDelaysForTests } from "./physio_agent/conversation";
import { runAgentOnce, setAgentTimingForTests } from "./physio_agent/worker";
import { setProtocolFirstForTests } from "./physio_agent/pipeline";
import { clearProviderBlock, jobDurationParts, costThresholdNotices, providerBlock, providerBlockedJobSql, PROVIDER_BLOCK_KEY } from "./physio_agent/cost";
import { reconcilerScan } from "./physio_agent/reconcile";
import { enqueueTx, lockPatientAgent, SYSTEM_ACTOR } from "./physio_agent/store";
import { JOB_ERROR_TEXTS, JOB_TRIGGERS, providerBlockApplies } from "@shared/physio_agent";
import { BUDGET_NOTE, OOL_NEEDS_PASS_ERROR } from "./physio_agent/prompts";
import {
  AI_CAP_REACHED_TEXT, baghdadDayOf, baghdadMonthBounds, capLevelsReached, cycleBounds, cycleOf, legacyCostUsage, parseCycleDay, turnUsageFromApi, usageUsd,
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

//  §4.he التكملة ٢ — **حدُّ الإنفاق في لوحة المنصّة** بأشكاله الثلاثة، والـ٤٢٩ العاديّ.
const WS_LIMIT = "You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.";
const ORG_LIMIT = "You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.";
const spend400 = (m = WS_LIMIT) => new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: m } }, m, new Headers());
const spend429Code = () => new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "Request rejected.", error_code: "enforced_spend_limit_reached" } },
  "Request rejected.", new Headers({ "x-should-retry": "true" }));
const spend429Text = () => new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "Your organization has reached its monthly spend limit." } },
  "Your organization has reached its monthly spend limit.", new Headers());
const rate429 = () => new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error",
  message: "This request would exceed the rate limit for your organization of 30,000 input tokens per minute." } },
  "This request would exceed the rate limit for your organization of 30,000 input tokens per minute.", new Headers());

async function main() {
  //  §4.ix — هذه الحزمةُ تقيس المسارَ الكامل في وضع المكتبة (ميزانيّتُه وأدواتُه) بمعاينةٍ تطابق بروتوكولاً — فالمطابقةُ مطفأةٌ لها،
  //  و«البروتوكول أوّلاً» في `test:physio-agent` (ب١) و`test:protocol-shortlist`.
  setProtocolFirstForTests(false);
  console.log("\n── ق. القواعدُ الصرفة ──");
  {
    const t = turnUsageFromApi(U({ server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } }));
    same("Q.1 **جولةٌ من `usage`**: الكتابةُ مقسومةٌ بمدّتها (خمسُ دقائق · ساعة) والبحثُ والفتح",
      [t.in, t.out, t.cacheRead, t.cacheWrite5m, t.cacheWrite1h, t.webSearches, t.webFetches, t.turns], [1000, 500, 20000, 2000, 1000, 2, 1, 1]);
    {
      //  (الزمن) «المدّة» تُقسم: الطابورُ من الطلب إلى أوّل بدء، وانتظارُ الأجوبة من كلّ سؤالٍ إلى جوابه (والمعلَّقُ إلى النهاية)، والمعالجةُ مجموعُ `timing`.
      const T0 = Date.parse("2026-12-04T10:00:00Z"), at = (min: number) => new Date(T0 + min * 60_000).toISOString();
      const timing = [{ k: "run", resumed: false }, { k: "call", role: "writer", turn: 0, atMs: 0, ms: 90_000, attempts: 1 }, { k: "step", step: "gates", role: "writer", atMs: 90_000, ms: 5_000 },
        { k: "run", resumed: true }, { k: "call", role: "reviewer", turn: 0, atMs: 0, ms: 60_000, attempts: 2 }, { k: "step", step: "save", role: null, atMs: 60_000, ms: 2_000 }];
      const full = jobDurationParts({ createdAt: at(0), startedAt: at(4), finishedAt: at(60), asks: [{ round: 1, at: at(6) }, { round: 2, at: at(30) }],
        qa: [{ round: 1, at: at(26) }, { round: 2, at: at(50) }], timing });
      const open = jobDurationParts({ createdAt: at(0), startedAt: at(1), finishedAt: at(20), asks: [{ round: 1, at: at(5) }], qa: [], timing: [] });
      const running = jobDurationParts({ createdAt: at(0), startedAt: null, finishedAt: null, timing: null });
      same("Q.dur **أجزاءُ المدّة**: الطابورُ ٤ د، وانتظارُ الجولتين ٢٠ + ٢٠ د، والمعالجةُ ٩٠ + ٥ + ٦٠ + ٢ ث (لا ساعةُ الطلب كلُّها)؛ وسؤالٌ بلا جوابٍ ينتظر حتى النهاية؛ والجاريةُ بلا طابورٍ ولا مجموع",
        [full, open, running],
        [{ totalMs: 3_600_000, queueMs: 240_000, waitingMs: 2_400_000, processingMs: 157_000 }, { totalMs: 1_200_000, queueMs: 60_000, waitingMs: 900_000, processingMs: null },
          { totalMs: null, queueMs: null, waitingMs: 0, processingMs: null }]);
    }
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
    const spendMid = new Anthropic.AnthropicError("stream error", { cause: new Anthropic.APIError(undefined, { type: "error", error: { type: "invalid_request_error", message: WS_LIMIT } }, WS_LIMIT, undefined) } as any);
    same("Q.8 **حدُّ الإنفاق في لوحة المنصّة نهائيّ** (§4.he التكملة ٢): ٤٠٠ حدُّ مساحة العمل وحدُّ المنظّمة، و٤٢٩ برمز `enforced_spend_limit_reached` (ولو قال `x-should-retry`) "
      + "أو `rate_limit_error` يقول «spend limit»، ومنتصفُ البثّ — **والـ٤٢٩ العاديّ عابرٌ** ولا الرصيدُ حدٌّ ولا الحدُّ رصيد، والخطأُ العاديّ بالنصّ ليس من الخدمة",
      [isSpendLimitReached(spend400()), isSpendLimitReached(spend400(ORG_LIMIT)), isSpendLimitReached(spend429Code()), isSpendLimitReached(spend429Text()),
        isSpendLimitReached(spendMid), isSpendLimitReached(rate429()), isTransient(rate429()), isSpendLimitReached(credit400NoStatus()), isCreditExhausted(spend400()),
        isSpendLimitReached(new Error(WS_LIMIT)), isSpendLimitReached(spend400("bad request: You have reached your specified API usage limits"))],
      [true, true, true, true, true, false, true, false, false, false, false]);
    //  الدورةُ تبدأ يومَ D في منتصف ليل بغداد: ٢٠:٥٩ بالعالميّ يومَ ٣ = ٢٣:٥٩ بغداد (الدورةُ السابقة)، و٢١:٠٠ = ٠٠:٠٠ يومَ ٤ (الجديدة).
    const febB = cycleBounds("2026-02", 4)!, decB = cycleBounds("2026-12", 4)!, d28 = cycleBounds("2027-01", 28)!, d1 = cycleBounds("2026-12", 1)!;
    same("Q.9 **الدورةُ الشهرية** بيوم بدايتها: حدُّ اليوم ٣/٤ عند ٢١:٠٠ بالعالميّ، وأطوالُ الأشهر (شباط ٢٨ يوماً · كانون الأول إلى السنة التالية · اليوم ٢٨)، "
      + "واليومُ ١ هو الشهرُ التقويميّ، وغيرُ الصالح ⟵ ٤",
      [cycleOf(new Date("2026-12-03T20:59:59Z"), 4), cycleOf(new Date("2026-12-03T21:00:00Z"), 4), cycleOf(new Date("2026-01-02T10:00:00Z"), 4),
        baghdadDayOf(new Date("2026-12-03T21:00:00Z")), [febB.start.toISOString(), febB.end.toISOString(), febB.startDay, febB.endDay],
        [decB.startDay, decB.endDay], [d28.startDay, d28.endDay, d28.end.toISOString()], [d1.start.toISOString(), d1.end.toISOString()],
        [parseCycleDay("0"), parseCycleDay(29), parseCycleDay("4.5"), parseCycleDay(null), parseCycleDay("28")], cycleBounds("2026-12", 29)],
      ["2026-11", "2026-12", "2025-12", "2026-12-04", ["2026-02-03T21:00:00.000Z", "2026-03-03T21:00:00.000Z", "2026-02-04", "2026-03-04"],
        ["2026-12-04", "2027-01-04"], ["2027-01-28", "2027-02-28", "2027-02-27T21:00:00.000Z"], [baghdadMonthBounds("2026-12")!.start.toISOString(), baghdadMonthBounds("2026-12")!.end.toISOString()],
        [4, 4, 4, 4, 28], null]);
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
  //  التنظيفُ بين السيناريوهات **ليس إلغاءَ مستخدم**: رمزٌ خاصّ بالاختبار — `cancelled_by_user` صار قراراً لا يعيده مُطلِقٌ تلقائيّ (الفحصُ الشامل ٢٠٢٦-١٢-٠١).
  const park = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'test_parked', error = 'تنظيف', finished_at = now(), locked_by = NULL, locked_at = NULL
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

    console.log("\n── ج٢. حدُّ الإنفاق في لوحة المنصّة (§4.he التكملة ٢) ──");
    await q(`DELETE FROM system_settings WHERE setting_key IN ('physio_agent_spend_limit_notice_at', $1)`, [PROVIDER_BLOCK_KEY]);
    const spendCase = async (name: string, err: () => Error) => {
      const pid = await patient(name);
      const { examId } = await signAndAsk(pid);
      resetModel(); queues.writer.push(() => { throw err(); });
      const before = await maxOutbox();
      await runAgentOnce({ skipReconcile: true });
      const j = (await jobsOf(pid))[0];
      await runAgentOnce({ skipReconcile: true });
      return { pid, examId, j, n: calls.length, again: (await jobsOf(pid))[0], ready: await outbox("physio_opus_plan_ready", before), asks: await outbox("physio_opus_questions", before) };
    };
    const s1 = await spendCase("حد مساحة العمل", () => spend400());
    same("C.3 **٤٠٠ حدُّ مساحة العمل ⟵ نهائيٌّ بلا إعادة** (نداءٌ واحد، تشغيلٌ واحد، بلا إخفاقٍ محسوب ولا عودةٍ للطابور) بنصّه العربيّ، والمعتمِدون والفاحصُ يُنبَّهون",
      [s1.j.status, s1.j.error_code, s1.j.error, s1.n, Number(s1.again.runs), Number(s1.again.failures), s1.again.status, s1.ready.length >= 1,
        /حدَّ الإنفاق الذي ضُبط في لوحة المنصّة/.test(s1.ready[0]?.text ?? ""), s1.asks.length >= 1],
      ["failed", "api_spend_limit", JOB_ERROR_TEXTS.api_spend_limit, 1, 1, 0, "failed", true, true, true]);
    const s2 = await spendCase("حد المنظمة", () => spend400(ORG_LIMIT));
    same("C.4 **حدُّ المنظّمة كذلك — والتنبيهُ مرّةً كلَّ ست ساعات** (الثاني بلا تنبيه)", [s2.j.error_code, s2.n, s2.ready.length, s2.asks.length], ["api_spend_limit", 1, 0, 0]);
    const s3 = await spendCase("حد ٤٢٩ برمز", () => spend429Code());
    const s4 = await spendCase("حد ٤٢٩ بنص", () => spend429Text());
    same("C.5 **٤٢٩ حدُّ الإنفاق** (برمزه، ولو قال الرأسُ أعِد؛ وبنصّه) ⟵ نهائيٌّ بنداءٍ واحد", [s3.j.error_code, s3.n, s3.again.status, s4.j.error_code, s4.n], ["api_spend_limit", 1, "failed", "api_spend_limit", 1]);
    {
      //  الـ٤٢٩ العاديّ عابر: يُعاد في الجولة (٤ إعادات) ثمّ يعود للطابور — لا «حدّ إنفاق».
      const pR = await patient("٤٢٩ عادي");
      await signAndAsk(pR);
      resetModel(); for (let i = 0; i < 5; i++) queues.writer.push(() => { throw rate429(); });
      await runAgentOnce({ skipReconcile: true });
      const jR = (await jobsOf(pR))[0];
      same("C.6 **الـ٤٢٩ العاديّ (رموزٌ في الدقيقة) يبقى عابراً**: إعاداتٌ في الجولة ثمّ الطابور، بلا رمز حدٍّ ولا منعٍ جديد", [calls.length, jR.status, jR.error_code], [5, "queued", null]);
      await park();
    }
    //  **المنعُ القائم يوقف التلقائيّ**: وظيفةُ المصالِح على معاينةٍ طُلب لها Bionic AI تتخطّى بنصّ الحدّ، والضغطةُ الصريحة تمرّ وجولتُها الناجحة ترفعه.
    const setBlock = async (code: string, at: Date) => q(`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES ($1, $2, now())
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`, [PROVIDER_BLOCK_KEY, JSON.stringify({ code, at: at.toISOString() })]);
    const autoTry = async (examId: number, pid: number) => db.transaction(async (tx) => { await lockPatientAgent(tx, pid); return enqueueTx(tx, { examId, trigger: "reconcile", actor: SYSTEM_ACTOR }); });
    const blocked = await providerBlock(db);
    const skipped = await autoTry(s1.examId, s1.pid) as any;
    same("C.7 **حدُّ المنصّة قائم ⟵ التلقائيُّ يتخطّى** (`api_spend_limit` بنصّه) — لا حلقةَ وظائفَ تصطدم به",
      [blocked?.code, skipped.skipped, skipped.reason, Boolean(skipped.job)], ["api_spend_limit", "api_spend_limit", JOB_ERROR_TEXTS.api_spend_limit, false]);
    await setBlock("api_spend_limit", new Date(Date.now() - 7 * 3600_000));
    const afterExpiry = await autoTry(s1.examId, s1.pid) as any;
    same("C.8 **بعد ست ساعات يسقط المنع** فيعود التلقائيّ", [await providerBlock(db), Boolean(afterExpiry.job), afterExpiry.skipped ?? null], [null, true, null]);
    await park();
    await setBlock("api_spend_limit", new Date());
    const pM = await patient("ضغطة بعد الحد");
    const manualOk = await signAndAsk(pM).then(() => true, () => false);
    resetModel(); queues.writer.push(finding());
    await runAgentOnce({ skipReconcile: true });
    same("C.9 **والضغطةُ الصريحة تمرّ** وجولتُها الناجحة ترفع المنع", [manualOk, (await jobsOf(pM))[0].status, await providerBlock(db)], [true, "needs_exam_revision", null]);
    await clearProviderBlock(db);
    {
      //  والرصيدُ النافد يمنع التلقائيَّ كذلك.
      await setBlock("api_credit", new Date());
      const sk = await autoTry(s2.examId, s2.pid) as any;
      same("C.10 **والرصيدُ النافد يوقف التلقائيَّ كذلك** (`api_credit`)", [sk.skipped, sk.reason], ["api_credit", JOB_ERROR_TEXTS.api_credit]);
      await clearProviderBlock(db);
      await park();
    }
    {
      //  مراجعةُ المرحلة ٥ — نداءٌ أُرسل **قبل** أن يُكتب المنعُ (وظيفةٌ أخرى اصطدمت بالحدّ وهو في الطريق) ثمّ عاد ناجحاً لا يرفعه؛ وما أُرسل بعده يرفعه.
      const pI = await patient("نداء في الطريق");
      await signAndAsk(pI);
      resetModel(); queues.writer.push(async () => { await setBlock("api_spend_limit", new Date(Date.now() + 5)); await new Promise((r) => setTimeout(r, 20)); return finding(); });
      await runAgentOnce({ skipReconcile: true });
      const kept = await providerBlock(db);
      await setBlock("api_spend_limit", new Date(Date.now() - 60_000));
      await clearProviderBlock(db, new Date(Date.now() - 120_000));
      const keptEarlier = await providerBlock(db);
      await clearProviderBlock(db, new Date());
      same("C.11 **نداءٌ أُرسل قبل المنع ونجح بعده لا يرفعه** (`sentAt`) — وما أُرسل بعده يرفعه",
        [(await jobsOf(pI))[0].status, kept?.code, keptEarlier?.code, await providerBlock(db)], ["needs_exam_revision", "api_spend_limit", "api_spend_limit", null]);
      await park();
    }
    {
      //  مراجعةُ المرحلة ٦ — **تشغيلٌ أُخذ منه الصفّ لا يكتب منعاً عامّاً** (المنعُ في معاملة النهاية بعد التحقّق أنّ التشغيلَ ما زال لنا).
      const pS = await patient("تشغيل مأخوذ");
      await signAndAsk(pS);
      const beforeS = await maxOutbox();
      resetModel(); queues.writer.push(async () => {
        await q(`UPDATE physio_agent_jobs SET locked_by = 'another-instance' WHERE patient_id = $1 AND status = 'running'`, [pS]);
        throw spend400();
      });
      await runAgentOnce({ skipReconcile: true });
      same("C.12 **التشغيلُ المأخوذ لا يكتب المنعَ ولا ينبّه**، والصفُّ لمالكه الجديد", [await providerBlock(db), (await jobsOf(pS))[0].status, (await outbox("physio_opus_plan_ready", beforeS)).length],
        [null, "running", 0]);
      await park();
    }
    {
      //  و«أعِد التجربة» تكشف الحدَّ فتمنع التلقائيّ — **والصفحةُ تقوله** (`providerBlock` في التقرير) فلا يقف التلقائيُّ ستَّ ساعاتٍ بصمت.
      await q(`DELETE FROM system_settings WHERE setting_key = 'physio_agent_spend_limit_notice_at'`);
      const ev = await call("POST", `/api/physio/exams/${s1.examId}/eval`, S.admin, {});
      const beforeE = await maxOutbox();
      resetModel(); queues.writer.push(() => { throw spend400(); });
      await runAgentOnce({ skipReconcile: true });
      const evRow = (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [Number(ev.json?.job?.id)]))[0];
      const rep = (await call("GET", `/api/physio/ai-cost`, S.admin)).json;
      same("C.13 **التجربةُ على الحدّ تمنع التلقائيّ والصفحةُ تقوله** برمزه ونصّه ومتى يسقط (ستُّ ساعات) — بلا تنبيهٍ للمعتمِدين (التجربةُ لا تنبّه)",
        [ev.status, evRow?.status, evRow?.error_code, rep?.providerBlock?.code, rep?.providerBlock?.reason,
          Date.parse(rep?.providerBlock?.until) - Date.parse(rep?.providerBlock?.since), (await outbox("physio_opus_plan_ready", beforeE)).length],
        [202, "failed", "api_spend_limit", "api_spend_limit", JOB_ERROR_TEXTS.api_spend_limit, 6 * 3600_000, 0]);
      //  مراجعةُ المرحلة ٤ — **التوقيعُ بيد إنسان يمرّ** (`exam_signed` بفاعلٍ له حساب: تتمّةُ ضغطة الاستمارة، والمسؤولُ كما كان)، ومن العامل يتخطّى.
      const signTry = async (actor: any) => db.transaction(async (tx) => { await lockPatientAgent(tx, s1.pid); return enqueueTx(tx, { examId: s1.examId, trigger: "exam_signed", actor }); });
      const sys = await signTry(SYSTEM_ACTOR) as any;
      const human = await signTry({ userId: SPEC, name: "الأخصائيّ" }) as any;
      same("C.14 **منعُ المنصّة لا يردّ توقيعاً بيد إنسان** (وظيفةٌ واحدة) ويردّ `exam_signed` من العامل", [sys.skipped, Boolean(human.job), human.skipped ?? null],
        ["api_spend_limit", true, null]);
      await clearProviderBlock(db);
      await park();
    }

    {
      //  §4.he التكملة ٣ (مراجعةُ Codex على #786) — **قاعدةٌ واحدة للوضع والأخذ**: `providerBlockApplies` وصيغتُها في SQL تتّفقان على كلّ مُطلِقٍ وفاعل.
      const vals = JOB_TRIGGERS.flatMap((t) => [[t, null], [t, SPEC]] as [string, number | null][]);
      const got = (await db.execute(sql`SELECT v.trigger, v.requested_by, ${providerBlockedJobSql("v")} AS b
        FROM (VALUES ${sql.join(vals.map(([t, u]) => sql`(${t}::text, ${u}::int)`), sql`, `)}) AS v(trigger, requested_by)`)).rows.map((r: any) => Boolean(r.b));
      same("C.15 **قاعدةُ المنع واحدة** — التلقائيُّ عدا التبنّي والتوقيعِ بيد إنسان، والضغطاتُ خارجه؛ وصيغةُ SQL (`claimOne`) تطابق دالّة `enqueueTx`",
        [vals.filter(([t, u]) => providerBlockApplies(t, u)).map(([t, u]) => `${t}:${u ?? "-"}`), got],
        [["exam_signed:-", "red_flag_approved:-", `red_flag_approved:${SPEC}`, "exam_revised:-", `exam_revised:${SPEC}`, "reconcile:-", `reconcile:${SPEC}`],
          vals.map(([t, u]) => providerBlockApplies(t, u))]);
    }
    {
      //  **وظيفةٌ تلقائية وُضعت قبل المنع لا يأخذها العاملُ ما دام قائماً** — تبقى في الطابور، والضغطةُ تُؤخذ قبلها، وبعد رفع المنع تُؤخذ.
      await clearProviderBlock(db); await park();
      const held = await autoTry(s1.examId, s1.pid) as any;
      const t0 = new Date(Date.now() - 60_000);
      await setBlock("api_spend_limit", t0);
      resetModel(); queues.writer.push(finding());
      await runAgentOnce({ skipReconcile: true });
      const heldRow = async () => (await q(`SELECT status, runs FROM physio_agent_jobs WHERE id = $1`, [Number(held.job?.id)]))[0];
      const h1 = await heldRow();
      same("C.16 **منعُ المنصّة قائم ⟵ التلقائيُّ الموضوعُ قبله لا يُؤخذ** — يبقى في الطابور بلا نداءٍ للنموذج (فلا يصطدم بالحدّ ولا يمدّه)",
        [Boolean(held.job), held.job?.trigger, h1?.status, Number(h1?.runs), calls.length, (await providerBlock(db))?.since], [true, "reconcile", "queued", 0, 0, t0.toISOString()]);
      const pE = await patient("ضغطة والتلقائي محجوز");
      await signAndAsk(pE);
      resetModel(); queues.writer.push(() => { throw spend400(); });
      await runAgentOnce({ skipReconcile: true });
      const jE = (await jobsOf(pE))[0];
      const since1 = (await providerBlock(db))?.since;
      same("C.17 **والضغطةُ الصريحة تُؤخذ** والتلقائيُّ الأقدمُ محجوز — وإخفاقُها بعد المنع دليلٌ جديد فيبدأ العدُّ منه",
        [jE.trigger, jE.status, jE.error_code, (await heldRow())?.status, Date.parse(String(since1)) > t0.getTime()], ["manual", "failed", "api_spend_limit", "queued", true]);
      await clearProviderBlock(db);
      resetModel(); queues.writer.push(finding());
      await runAgentOnce({ skipReconcile: true });
      const h2 = await heldRow();
      same("C.18 **بعد رفع المنع يُؤخذ المحجوز** ويعمل", [h2?.status, Number(h2?.runs), calls.length >= 1], ["needs_exam_revision", 1, true]);
      await park();
    }
    {
      //  **ومنعٌ قائم لا يمدّه تشغيلٌ أُخذ قبله** (وظائفُ كانت تعمل حين اصطدمت الأولى بالحدّ حادثةٌ واحدة).
      const pF = await patient("تشغيل قبل المنع");
      await signAndAsk(pF);
      let blockAt = "";
      resetModel(); queues.writer.push(async () => {
        const at = new Date(); blockAt = at.toISOString(); await setBlock("api_spend_limit", at);
        await new Promise((r) => setTimeout(r, 30));
        throw spend400();
      });
      await runAgentOnce({ skipReconcile: true });
      same("C.19 **تشغيلٌ أُخذ قبل المنع لا يمدّه** (`locked_at` قبل `since`) — يبقى المنعُ بوقته الأوّل", [(await jobsOf(pF))[0].error_code, (await providerBlock(db))?.since, blockAt],
        ["api_spend_limit", blockAt, blockAt]);
      await clearProviderBlock(db); await park();
    }
    {
      //  **ورفعُ المنع يُسقط ما تخطّاه المصالِحُ بسببه** (في المعاملة نفسِها)، **وسقوطُه بالوقت كذلك** — فلا تبقى المعاينةُ موقوفةً ستَّ ساعاتٍ أخرى.
      const skipsOf = async (examId: number) => q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [examId]);
      const queuedOf = async (pid: number) => (await jobsOf(pid)).filter((j) => j.status === "queued" && j.trigger === "reconcile").length;
      //  مرشّحٌ للمصالِح: معاينةٌ طُلب لها Bionic AI ووظيفتُها ألغاها النظام (فليست «تشغيلاً» على بصمتها).
      const freshCand = async (name: string) => {
        const pid = await patient(name);
        const { examId, jobId } = await signAndAsk(pid);
        await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'gate_closed', error_code = 'gate_closed', error = 'أُغلقت البوّابة', finished_at = now() WHERE id = $1`, [jobId]);
        return { pid, examId };
      };
      await q(`DELETE FROM physio_agent_reconcile_skips`);
      const g = await freshCand("مصالح بعد رفع المنع");
      await setBlock("api_spend_limit", new Date());
      await reconcilerScan(200);
      const during = await skipsOf(g.examId);
      const queuedDuring = await queuedOf(g.pid);
      await clearProviderBlock(db);
      const afterClear = await skipsOf(g.examId);
      await reconcilerScan(200);
      same("C.20 **المصالِحُ يتخطّى بالمنع ثمّ يعود بعد رفعه** — `clearProviderBlock` يمحو تخطّياتِ المنع (`api_spend_limit` · `api_credit`) فيُوضع التلقائيّ",
        [during.map((r) => r.reason), queuedDuring, afterClear.length, await queuedOf(g.pid)], [["api_spend_limit"], 0, 0, 1]);
      await park();
      const h = await freshCand("مصالح بعد سقوط المنع");
      await q(`INSERT INTO physio_agent_reconcile_skips (exam_id, reason, skipped_at) VALUES ($1, 'api_credit', now())
        ON CONFLICT (exam_id) DO UPDATE SET reason = EXCLUDED.reason, skipped_at = EXCLUDED.skipped_at`, [h.examId]);
      await setBlock("api_credit", new Date(Date.now() - 7 * 3600_000));
      await reconcilerScan(200);
      same("C.21 **وسقوطُ المنع بستّ ساعاته** يجعل تخطّيه لا يُحسب (بلا رفعٍ يمحوه)", [await providerBlock(db), await queuedOf(h.pid)], [null, 1]);
      await clearProviderBlock(db); await park();
      await q(`DELETE FROM physio_agent_reconcile_skips`);
    }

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
    same("E.1ب **أجزاءُ المدّة في الصفّ** (والقديمُ `durationMs` باقٍ): المعالجةُ من `timing` والطابورُ والانتظارُ أرقام",
      [typeof rowD?.durationMs, typeof rowD?.processingMs, typeof rowD?.queueMs, typeof rowD?.waitingMs, rowD?.processingMs <= rowD?.durationMs],
      ["number", "number", "number", "number", true]);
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
    //  §4.he التكملة ٢ — المفتاحُ بيوم بداية الدورة.
    await q(`DELETE FROM system_settings WHERE setting_key LIKE $1`, [`physio_agent_cost_notice_${rep.json?.cycleStart}_%`]);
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
    //  §4.iw — التجربةُ لا تسأل كذلك: نداءُ الأسئلة يُردّ «اكتبه تنبيهاً» فتكتب الخطّة.
    resetModel(); queues.writer.push(msg([tu("ask_questions", { questions: [{ id: "w", text_ar: "هل يعمل واقفاً؟", why_en: "load", affects: "history" }] })]),
      msg([tu("submit_plan", { ...libPlan(), alerts_ar: ["اسأل إن كان يعمل واقفاً"] })]));
    queues.reviewer.push(pass());
    const outQ = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const evQRow = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [evQ.json?.job?.id]))[0];
    same("F.5 **التجربةُ لا تسأل (§4.iw)** ⟵ نداءُ الأسئلة يُردّ فتكتب الخطّةَ، ولا «ينتظر أجوبة» ولا تنبيهَ للفاحص",
      [evQRow.status, evQRow.result?.eval?.outcome, evQRow.result?.eval?.questions?.length ?? 0, (await q(`SELECT count(*)::int AS n FROM staff_notification_outbox WHERE id > $1`, [outQ]))[0].n],
      ["succeeded", "plan", 0, 0]);
    {
      //  **عنوانُ الصفّ في «تكلفة Bionic AI» بنتيجته لا بحالته** — التجربةُ تنتهي `succeeded` ولو وجدت ما لم تسجّله المعاينة (كانت «كتب الخطّة — بانتظار الاعتماد»).
      const { jobOutcomeLabel } = await import("@shared/physio_agent");
      const rep = (await call("GET", `/api/physio/ai-cost`, S.admin)).json;
      const row = (id: unknown) => rep?.rows?.find((x: any) => Number(x.jobId) === Number(id));
      const [rN, rP, rQ] = [row(ev.json?.job?.id), row(evF.json?.job?.id), row(evQ.json?.job?.id)];
      same("F.5ب **صفُّ التجربة بنتيجتها**: ما لم تسجّله المعاينة · خطّة · أسئلة — لا «بانتظار الاعتماد»",
        [rN?.status, rN?.outcome, jobOutcomeLabel(rN ?? {}).text, jobOutcomeLabel(rN ?? {}).tone, rP?.outcome, jobOutcomeLabel(rP ?? {}).text, rQ?.outcome, jobOutcomeLabel(rQ ?? {}).text,
          /بانتظار الاعتماد/.test(jobOutcomeLabel(rN ?? {}).text), row(jA.id)?.outcome],
        ["succeeded", "new_finding", "وجد Bionic AI ما لم تسجّله المعاينة", "warn", "plan", "كتب Bionic AI الخطّة", "plan", "كتب Bionic AI الخطّة", false, "new_finding"]);
    }
    {
      //  §4.he التكملة ٥ — **الخطّةُ معاينةٌ كُتبت لها خطّةٌ فعلاً، مرّةً واحدة، بكلفة عمرها بلا التجارب**.
      const { planStatsOf } = await import("./physio_agent/cost");
      //  الولاداتُ: خطّةٌ ١٠١ على المعاينة ١ · ١٠٢ على ٢ (من مسوّدة) · ١٠٣ على ٣ ثمّ حُذفت وكُتبت ١٠٤ على ٣ · ١٠٥ خطّةٌ ثانية على ١ بعد أن أُغلقت الأولى.
      const B = (planId: number, examId: number, at: number) => ({ planId, examId, at });
      const births = [B(101, 1, 10), B(102, 2, 20), B(103, 3, 30), B(104, 3, 50), B(105, 1, 70)];
      const J = (id: number, kind: string, examId: number | null, at: number, usd: number, draftExamId: number | null = null, planId: number | null = null) => ({ id, kind, examId, draftExamId, planId, at, usd });
      const jobs = [
        J(1, "write", 1, 9, 1.2), J(2, "eval", 1, 11, 1.1),                                   // كتابةُ ١٠١، وتجربةٌ خارجَ الكلفة
        J(3, "write", null, 15, 2.0, 2), J(4, "write", 2, 19, 0),                              // مسوّدةٌ وُقّعت إلى ٢ وتبنّيها ⟵ ١٠٢
        J(5, "write", 3, 25, 0.5), J(6, "write", 3, 29, 1.0), J(7, "revise", 3, 40, 0.4, null, 103), // محاولةٌ ثمّ ١٠٣ ثمّ «أعِده» عليها
        J(8, "write", 3, 45, 0.6),                                                             // بعد حذف ١٠٣ ⟵ ١٠٤
        J(9, "revise", 9, 60, 0.7, null, 104),                                                 // تعديلُ ١٠٤ على معاينةٍ أحدث يتبعها
        J(10, "write", 1, 65, 0.8), J(11, "write", null, 90, 0.9, null),                     // كتابةُ ١٠٥ · اقتراحُ مسوّدةٍ لم يصر خطّة ⟵ خارجَ الكلفة
        J(7, "revise", 3, 40, 0.4, null, 103),                                                 // الوظيفةُ نفسُها مرّتين ⟵ مرّةً واحدة
      ];
      const r = (set: number[]) => { const x = planStatsOf(births, new Set(set), jobs); return [x.plans, Math.round(x.usd * 100) / 100]; };
      same("F.5ج **«خططٌ اكتملت» بولادة الخطّة لا بالوظيفة**: كلُّ خطّةٍ مرّةً بكلفة ما أُنفق لأجلها — المحذوفةُ تبقى خطّةً في دورتها، والثانيةُ على المعاينة نفسِها خطّةٌ ثانية، والتجربةُ واقتراحُ المسوّدة خارجَها",
        [r([101, 102, 103, 104, 105]), r([103]), r([104]), r([105])], [[5, 7.2], [1, 1.9], [1, 1.3], [1, 0.8]]);
      //  مراجعةُ Codex على #790 — **تعديلٌ رفضه Bionic AI «رفض» لا «أخفق»** (`revision_declined`).
      const { outcomeSummaryOf } = await import("./physio_agent/cost");
      same("F.5هـ **رفضُ التعديل وكتابةِ الخطّة كلاهما «رفض»** — والإخفاقُ الآخر «أخفق»",
        [outcomeSummaryOf({ status: "failed", error_code: "revision_declined", error: "يرى…" }).outcome, outcomeSummaryOf({ status: "failed", error_code: "agent_declined" }).outcome,
          outcomeSummaryOf({ status: "failed", error_code: "gates_blocking" }).outcome], ["declined", "declined", "failed"]);
      //  وعلى القاعدة: العددُ ولاداتُ خطط Bionic AI — والتجربتان اللتان كتبتا خطّةً (F.4) ووجدتا (F.2) لا تزيدانه، **وحذفُ خطّةٍ لا يُنقصه**.
      const repP = (await call("GET", `/api/physio/ai-cost`, S.admin)).json;
      const bornN = (await q(`SELECT count(*)::int AS n FROM audit_log WHERE entity_type = 'physio_plan' AND action = 'create_by_agent'`))[0].n;
      const evalsWithPlan = (await q(`SELECT count(*)::int AS n FROM physio_agent_jobs WHERE kind = 'eval' AND result->'eval'->>'outcome' = 'plan'`))[0].n;
      const victim = (await q(`SELECT p.id FROM physio_plans p WHERE p.origin = 'opus' AND NOT EXISTS (SELECT 1 FROM physio_plan_sessions s WHERE s.plan_id = p.id) ORDER BY p.id DESC LIMIT 1`))[0]?.id;
      //  «أعِده» على الخطّة الضحيّة بكلفة ٣ دولارات — على معاينةٍ أخرى بلا خطّة (كالتعديل على معاينةٍ أحدث)، ثمّ تُحذف الخطّةُ فيصير `plan_id` فارغاً.
      const vic = (await q(`SELECT p.agent_job_id, (SELECT me.id FROM medical_exams me WHERE me.id <> p.source_exam_id AND NOT EXISTS (SELECT 1 FROM physio_plans x WHERE x.source_exam_id = me.id) ORDER BY me.id LIMIT 1) AS other_exam
        FROM physio_plans p WHERE p.id = $1`, [victim]))[0];
      const rv = (await q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, status, exam_fingerprint, max_failures, plan_id, revise_scope, revise_note, base_job_id, cost_usd, cost_usage, finished_at)
        SELECT j.patient_id, $2, j.branch_id, 'revise', 'approver_return', 'succeeded', j.exam_fingerprint, j.max_failures, $1, 'return', 'أعِده', j.id, 3, '{}'::jsonb, now()
        FROM physio_agent_jobs j WHERE j.id = $3 RETURNING id`, [victim, vic.other_exam, vic.agent_job_id]))[0].id;
      await q(`INSERT INTO audit_log (entity_type, entity_id, action, user_name, new_values, created_at) VALUES ('physio_agent_job', $1, 'enqueue_revise', 'اختبار', $2, (now() AT TIME ZONE 'UTC'))`,
        [rv, JSON.stringify({ scope: "return", planId: victim })]);
      const repWith = (await call("GET", `/api/physio/ai-cost`, S.admin)).json;
      const del = await (async () => { try { await q(`DELETE FROM physio_plans WHERE id = $1`, [victim]); return "ok"; } catch (e: any) { return String(e?.message ?? e); } })();
      const repAfter = (await call("GET", `/api/physio/ai-cost`, S.admin)).json;
      same("F.5د **التقريرُ على القاعدة**: «خططٌ اكتملت» = ولاداتُ خطط Bionic AI — والتجربةُ التي كتبت خطّةً خارجها، وحذفُ خطّةٍ لا يغيّر العددَ ولا المتوسّط",
        [repP?.finishedPlans === bornN, bornN > 0, evalsWithPlan > 0, Math.round((repWith.avgPerPlanUsd - repP.avgPerPlanUsd) * repP.finishedPlans * 100) / 100, del,
          repAfter?.finishedPlans === repWith?.finishedPlans, repAfter?.avgPerPlanUsd === repWith?.avgPerPlanUsd, (await q(`SELECT plan_id FROM physio_agent_jobs WHERE id = $1`, [rv]))[0].plan_id],
        [true, true, true, 3, "ok", true, true, null]);
    }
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
      const { addJobUsageDelta, cycleSpendUsd: monthSpendUsd, costCapBlock, costReport, seedLegacyCost, setCycleDay } = await import("./physio_agent/cost");
      //  §4.he التكملة ٢ — هذه الحزمةُ تختبر الشهرَ التقويميّ: يومُ البداية ١ (والافتراضُ ٤ في «ح» بعدها).
      await setCycleDay(1);
      const turn = turnUsageFromApi(U());
      const jid = Number(jD.id);
      const byMonth = async () => (await q(`SELECT cost_usd, cost_by_month FROM physio_agent_jobs WHERE id = $1`, [jid]))[0];
      //  وظيفةٌ أُنشئت في كانون الثاني (شهر «أ») وأنفقت فيه ثمّ بعد منتصف ليل بغداد آخرَه (٢١:٣٠ بالعالميّ = ٠٠:٣٠ من شباط — شهر «ب»).
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-01-15T09:00:00Z', cost_usage = '{}'::jsonb, cost_usd = 0, cost_by_month = NULL, cost_by_day = NULL WHERE id = $1`, [jid]);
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
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-05-10T09:00:00Z', cost_usage = NULL, cost_usd = NULL, cost_by_month = NULL, cost_by_day = NULL, result = '{}'::jsonb, checkpoint = $2::jsonb WHERE id = $1`,
        [jid, JSON.stringify({ usage: { writer: { in: 1_000_000, out: 0, cacheRead: 0, cacheWrite: 0, turns: 3 } } })]);
      const legacyBefore = await monthSpendUsd("2025-05");
      await seedLegacyCost(jid);
      same("H.4 **الترحيلُ يملأ القائمَ بشهر إنشائه** (بتوقيت بغداد — ٢٢:٠٠ آخرَ آذار نيسانُ) ولا تفعل إعادتُه شيئاً، **والقديمُ يُقرأ ثمّ يُبذر في شهر إنشائه**",
        [back1, (await byMonth()).cost_by_month === null ? null : "seeded", rerun, near(legacyBefore, 4), (await byMonth()).cost_by_month, near(await monthSpendUsd("2025-05"), 4)],
        [{ "2025-04": 0.5 }, "seeded", "", true, { "2025-05": 4 }, true]);
      same("H.4ب **والبذرُ يكتب يومَ الإنشاء** (`cost_by_day`)", (await q(`SELECT cost_by_day FROM physio_agent_jobs WHERE id = $1`, [jid]))[0].cost_by_day, { "2025-05-10": 4 });
    }

    console.log("\n── ح. الدورةُ الشهرية بيوم بدايتها (§4.he التكملة ٢ — ترحيل ٢٠٥) ──");
    {
      const { addJobUsageDelta, cycleSpendUsd, costCapBlock, costReport, cycleDay, setCycleDay } = await import("./physio_agent/cost");
      const turn = turnUsageFromApi(U());
      const jid = Number(jD.id);
      const byDay = async () => (await q(`SELECT cost_usd, cost_by_day FROM physio_agent_jobs WHERE id = $1`, [jid]))[0];
      await q(`DELETE FROM system_settings WHERE setting_key = 'physio_agent_cost_cycle_day'`);
      const dflt = await cycleDay();
      //  وظيفةٌ أُنشئت ٢٠ كانون الثاني ٢٠٢٥ وأنفقت ٢٣:٣٠ بغداد يومَ ٣ شباط (٢٠:٣٠ بالعالميّ) ثمّ ٠٠:٣٠ يومَ ٤ (٢١:٣٠ بالعالميّ).
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-01-20T09:00:00Z', cost_usage = '{}'::jsonb, cost_usd = 0, cost_by_month = '{}'::jsonb, cost_by_day = '{}'::jsonb WHERE id = $1`, [jid]);
      await addJobUsageDelta(jid, "writer", turn, db, new Date("2025-02-03T20:30:00Z"));
      await addJobUsageDelta(jid, "reviewer", turn, db, new Date("2025-02-03T21:30:00Z"));
      const r1 = await byDay();
      same("I.1 **الافتراضُ ٤، والإنفاقُ يُحفظ بيوم بغداد**: ٢٠:٣٠ بالعالميّ يومَ ٣ ⟵ ٣ شباط، و٢١:٣٠ ⟵ ٤ شباط — **فالأولى في دورة كانون الثاني والثانية في دورة شباط**",
        [dflt, r1.cost_by_day && Object.keys(r1.cost_by_day).sort(), near(await cycleSpendUsd("2025-01"), TURN_USD), near(await cycleSpendUsd("2025-02"), TURN_USD), near(Number(r1.cost_usd), 2 * TURN_USD)],
        [4, ["2025-02-03", "2025-02-04"], true, true, true]);
      const [rj, rf] = [await costReport("2025-01"), await costReport("2025-02")];
      same("I.2 **«تكلفة Bionic AI» بالدورة**: حدّاها بيومَي بغداد واليومُ المضبوط، والصفُّ في الدورتين بحصّة كلٍّ ومجموعِ الوظيفة",
        [rj?.cycleDay, rj?.cycleStart, rj?.cycleEnd, rj?.rows.find((r: any) => r.jobId === jid)?.usd, rf?.cycleStart, rf?.cycleEnd, rf?.rows.find((r: any) => r.jobId === jid)?.jobUsd, rj?.totalUsd],
        [4, "2025-01-04", "2025-02-04", 0.036, "2025-02-04", "2025-03-04", 0.072, 0.036]);
      await q(`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES ($1, '0.05', now()) ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`, [CAP_KEY]);
      await addJobUsageDelta(jid, "writer", turn, db, new Date("2025-02-20T10:00:00Z"));
      same("I.3 **الحدُّ يقرأ الدورة**: ٣ شباط في دورة كانون الثاني تحت الحدّ، و٤ شباط وما بعده يبلغه — والمسؤولُ مُعفى",
        [await costCapBlock(false, db, new Date("2025-02-03T20:00:00Z")), (await costCapBlock(false, db, new Date("2025-02-03T21:00:00Z")))?.code, await costCapBlock(true, db, new Date("2025-02-10T10:00:00Z"))],
        [null, "cost_cap", null]);
      //  التنبيهُ بمفتاح بداية الدورة: مرّةً لكلّ عتبةٍ في الدورة، والدورةُ التالية تُنبّه من جديد.
      await q(`DELETE FROM system_settings WHERE setting_key LIKE 'physio_agent_cost_notice_%'`);
      const beforeN = await maxOutbox();
      const nA = await costThresholdNotices(db, new Date("2025-02-10T10:00:00Z"));
      const nB = await costThresholdNotices(db, new Date("2025-03-03T20:59:00Z"));
      const keys = (await q(`SELECT setting_key FROM system_settings WHERE setting_key LIKE 'physio_agent_cost_notice_%' ORDER BY 1`)).map((r) => r.setting_key);
      await addJobUsageDelta(jid, "writer", { ...turn, in: 20000 }, db, new Date("2025-03-05T10:00:00Z"));
      const nC = await costThresholdNotices(db, new Date("2025-03-06T10:00:00Z"));
      const sent = await outbox("physio_opus_plan_ready", beforeN);
      same("I.4 **تنبيهُ ٨٠٪ و١٠٠٪ مرّةً في الدورة** (حتى ٢٣:٥٩ بغداد من ٣ آذار) بمفتاح بدايتها، **والدورةُ التالية من جديد**، والنصُّ بيومَيها",
        [nA, nB, keys, nC, sent.length, /2025-03-04/.test(sent[1]?.text ?? ""), /من 2025-03-04/.test(sent[2]?.text ?? "")],
        [[80, 100], [], ["physio_agent_cost_notice_2025-02-04_100", "physio_agent_cost_notice_2025-02-04_80"], [80, 100], 4, true, true]);
      {
        //  مراجعةُ المرحلة ٢ — (أ) **ما نُبِّه به قبل النشر بمفتاح الشهر لا يُعاد** بمفتاح الدورة؛ (ب) **وتغييرُ اليوم في منتصف الدورة لا يعيد التنبيه**.
        await q(`DELETE FROM system_settings WHERE setting_key LIKE 'physio_agent_cost_notice_%'`);
        await q(`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES ('physio_agent_cost_notice_2025-02_80', 'x', now()), ('physio_agent_cost_notice_2025-02_100', 'x', now())`);
        const beforeL = await maxOutbox();
        const nL = await costThresholdNotices(db, new Date("2025-02-10T10:00:00Z"));
        const lKeys = (await q(`SELECT setting_key FROM system_settings WHERE setting_key LIKE 'physio_agent_cost_notice_2025-02-04_%' ORDER BY 1`)).map((r) => r.setting_key);
        const nM = await costThresholdNotices(db, new Date("2025-03-06T10:00:00Z"));
        const at = new Date("2025-03-10T10:00:00Z");
        await setCycleDay(1, db, at);
        const nDay1 = await costThresholdNotices(db, at);
        const carried = (await q(`SELECT setting_key FROM system_settings WHERE setting_key LIKE 'physio_agent_cost_notice_2025-03-01_%' ORDER BY 1`)).map((r) => r.setting_key);
        await setCycleDay(4, db, at);
        const sentL = await outbox("physio_opus_plan_ready", beforeL);
        same("I.4ب **مفتاحُ الشهر القديم يكفي** (لا تنبيهَ ثانٍ ساعةَ النشر، ويُكتب مفتاحُ الدورة) والدورةُ التالية تُنبّه — **وتغييرُ اليوم يحمل ما قيل** إلى الدورة الجديدة فلا يُعاد",
          [nL, lKeys, nM, nDay1, carried, sentL.length],
          [[], ["physio_agent_cost_notice_2025-02-04_100", "physio_agent_cost_notice_2025-02-04_80"], [80, 100], [], ["physio_agent_cost_notice_2025-03-01_100", "physio_agent_cost_notice_2025-03-01_80"], 2]);
        await q(`DELETE FROM system_settings WHERE setting_key LIKE 'physio_agent_cost_notice_2025-%'`);
      }
      //  **تغييرُ اليوم لا يُفسد ماضياً**: بيوم ١ يصير الشهرُ التقويميّ — اليومان ٣ و٤ شباط كلاهما في شباط بالدقّة نفسِها.
      const badDay = await Promise.all([0, 29, 4.5, "x"].map((d) => call("PUT", `/api/physio/ai-cost/cycle-day`, S.admin, { day: d })));
      const supDay = await call("PUT", `/api/physio/ai-cost/cycle-day`, S.sup, { day: 1 });
      const okDay = await call("PUT", `/api/physio/ai-cost/cycle-day`, S.admin, { day: 1 });
      const audit = (await q(`SELECT old_values::jsonb AS old_values, new_values::jsonb AS new_values FROM audit_log WHERE entity_type = 'system_setting' AND user_id = $1 AND new_values::text LIKE '%physioAgentCostCycleDay%' ORDER BY id DESC LIMIT 1`, [ADMIN]))[0];
      same("I.5 **«يوم بداية الدورة» للمسؤول وحده** (١–٢٨ عدداً صحيحاً)، بسطر تدقيقٍ بالقديم والجديد كالحدّ",
        [badDay.map((r) => r.status), badDay[0].json?.code, supDay.status, okDay.status, okDay.json?.day, audit?.old_values, audit?.new_values, (await call("GET", `/api/physio/ai-cost?month=2025-02`, S.admin)).json?.cycleDay],
        [[400, 400, 400, 400], "cycle_day_invalid", 403, 200, 1, { physioAgentCostCycleDay: 4 }, { physioAgentCostCycleDay: 1 }, 1]);
      same("I.6 **وبيوم ١ تُعاد القسمةُ بدقّة**: شباط يحمل الأيّامَ الثلاثة وكانون الثاني لا شيء، وآذار جولتَه",
        [near(await cycleSpendUsd("2025-01"), 0), near(await cycleSpendUsd("2025-02"), 3 * TURN_USD), (await costReport("2025-02"))?.cycleStart, (await costReport("2025-02"))?.cycleEnd],
        [true, true, "2025-02-01", "2025-03-01"]);
      await setCycleDay(28);
      same("I.7 **اليوم ٢٨** (أقصاه): ٢٠ شباط في دورة كانون الثاني (٢٨ ك٢ – ٢٧ شباط)", [near(await cycleSpendUsd("2025-01"), 3 * TURN_USD), (await costReport("2025-01"))?.cycleEnd], [true, "2025-02-28"]);
      {
        //  مراجعةُ المرحلة ١ — **نسخةُ النشر السابقة تجمع في `cost_usd` وحده**: الجولةُ التالية تردّ الفرقَ إلى يومها، والمصالِحُ إلى يوم آخر تحديث —
        //  ولا يمسّ صفّاً متطابقاً (والتقريبُ بستّ خاناتٍ ليس فرقاً).
        const { reconcileCostByDay } = await import("./physio_agent/cost");
        await q(`UPDATE physio_agent_jobs SET cost_usd = 2.7, cost_by_day = '{"2025-02-20": 0.8}'::jsonb WHERE id = $1`, [jid]);
        await addJobUsageDelta(jid, "writer", turn, db, new Date("2025-02-21T10:00:00Z"));
        const h1 = await byDay();
        await q(`UPDATE physio_agent_jobs SET cost_usd = 1.0, cost_by_day = '{"2025-02-20": 0.4}'::jsonb, updated_at = '2025-02-22T22:30:00Z' WHERE id = $1`, [jid]);
        const healed = await reconcileCostByDay();
        const h2 = await byDay();
        await q(`UPDATE physio_agent_jobs SET cost_usd = 0.123457, cost_by_day = '{"2025-02-20": 0.1234567}'::jsonb WHERE id = $1`, [jid]);
        const healedNone = await reconcileCostByDay();
        const h3 = await byDay();
        same("I.7ب **الفرقُ بين `cost_usd` والأيّام يُردّ**: إلى يوم الجولة التالية (٠٫٨ + ١٫٩ + الجولة)، وإلى يوم بغداد لآخر تحديث (٢٣ شباط) بالمصالِح — والتقريبُ لا يُردّ",
          [h1.cost_by_day, near(Number(h1.cost_usd), 2.7 + TURN_USD), healed >= 1, h2.cost_by_day, healedNone, h3.cost_by_day],
          [{ "2025-02-20": 0.8, "2025-02-21": 1.936 }, true, true, { "2025-02-20": 0.4, "2025-02-23": 0.6 }, 0, { "2025-02-20": 0.1234567 }]);
      }
      await q(`DELETE FROM system_settings WHERE setting_key IN ($1, 'physio_agent_cost_cycle_day')`, [CAP_KEY]);
      //  الترحيلُ ٢٠٥: حصّةُ شهر الإنشاء ⟵ يومُ الإنشاء، وحصّةُ ما بعده ⟵ أوّلُ ذلك الشهر (تقريبٌ موثَّق)، وما بلا شهرٍ بيوم إنشائه، والإعادةُ لا تفعل شيئاً.
      const { sql: m205 } = await import("./migrations/205_physio_agent_cost_by_day");
      const curMonth = baghdadDayOf(new Date()).slice(0, 7), today = baghdadDayOf(new Date());
      await q(`UPDATE physio_agent_jobs SET created_at = '2025-03-31T22:00:00Z', cost_usd = 0.6, cost_by_month = jsonb_build_object('2025-04', 0.3, '2025-05', 0.2, $2::text, 0.1), cost_by_day = NULL WHERE id = $1`, [jid, curMonth]);
      await pool.query(m205);
      const m1 = (await byDay()).cost_by_day;
      await q(`UPDATE physio_agent_jobs SET cost_by_month = NULL, cost_by_day = NULL WHERE id = $1`, [jid]);
      await pool.query(m205);
      const m2 = (await byDay()).cost_by_day;
      let rerun = ""; try { await pool.query(m205); } catch (e: any) { rerun = String(e?.message ?? e); }
      same("I.8 **الترحيلُ ٢٠٥ يملأ القائمَ تقريباً**: ٢٢:٠٠ آخرَ آذار ⟵ ١ نيسان يومُ الإنشاء، **وشهرٌ بعده ⟵ آخرُ يومٍ ممكن فيه** (أيّار ⟵ ٣١، والجاري ⟵ اليوم)؛ "
        + "وما بلا شهرٍ بيوم إنشائه؛ وإعادتُه لا تفعل شيئاً",
        [m1, m2, rerun, (await byDay()).cost_by_day, (await q(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'ck_paj_cost_by_day'`))[0].n],
        [{ "2025-04-01": 0.3, "2025-05-31": 0.2, [today]: 0.1 }, { "2025-04-01": 0.6 }, "", { "2025-04-01": 0.6 }, 1]);
    }

    console.log("\n── ط. المسؤولُ مُعفى من الحدّ في المصالحة بعد قراره (الفحصُ الشامل ٢٠٢٦-١٢-٠١) ──");
    {
      const { costCapBlock } = await import("./physio_agent/cost");
      await park();
      //  مريضٌ بمعاينتين: الأولى بعلامةٍ حمراء، والأحدثُ بلا علامة طُلب لها Bionic AI بالزرّ (قبل بلوغ الحدّ) — ثمّ أُرسلت العلامةُ للاعتماد فأُغلقت البوّابة.
      const flagged = async (name: string) => {
        const pid = await patient(name);
        const eA = await call("POST", `/api/medical/patients/${pid}/exams`, S.spec, { ...form({ assessment: completeExamV2({ redFlags: { infection: "yes" } }) }), idempotencyKey: randomUUID() });
        const b = await signAndAsk(pid);
        const rq = await call("POST", `/api/physio/exams/${eA.json?.id}/red-flag-review`, S.spec, { examinerNote: "حمّى خفيفة" });
        await park();
        return { pid, examB: b.examId, reviewId: Number(rq.json?.id), rqStatus: rq.status };
      };
      const rS = await flagged("علامة والمشرف بعد الحد");
      const rA = await flagged("علامة والمسؤول بعد الحد");
      const pR = await patient("تنقيح بعد الحد");
      const rv = await signAndAsk(pR);
      await park();
      //  الحدُّ يُبلَغ الآن (إنفاقُ الدورة الجارية من وظائف «أ» و«ب» أكبرُ من جزءٍ من مليون).
      await q(`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES ($1, '0.000001', now()) ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`, [CAP_KEY]);
      same("K.0 الشرطُ المسبق: **الحدُّ مبلوغ لغير المسؤول والمسؤولُ مُعفى**، وطلبا الاعتماد مفتوحان",
        [(await costCapBlock(false))?.code, await costCapBlock(true), rS.rqStatus, rA.rqStatus], ["cost_cap", null, 201, 201]);
      const queuedOf = async (pid: number) => (await jobsOf(pid)).filter((j) => j.status === "queued").map((j) => [j.trigger, Number(j.exam_id)]);

      //  بلا الإصلاح كان `reconcileInTx` لا يمرّر `isAdmin` فيُردّ المسؤولُ بالحدّ كغيره (`cost_cap`) ولا وظيفة.
      const decS = await call("POST", `/api/physio/red-flag-reviews/${rS.reviewId}/decide`, S.sup, { decision: "approve", note: "حمّى عابرة" });
      const decA = await call("POST", `/api/physio/red-flag-reviews/${rA.reviewId}/decide`, S.admin, { decision: "approve", note: "حمّى عابرة" });
      same("K.1 **المشرفُ يعتمد العلامةَ بعد الحدّ ⟵ لا وظيفة** (`cost_cap` كما كان)، **والمسؤولُ يعتمدها ⟵ تعود وظيفةُ المعاينة الأحدث** (`red_flag_approved`)",
        [decS.status, await queuedOf(rS.pid), decA.status, await queuedOf(rA.pid)],
        [200, [], 200, [["red_flag_approved", rA.examB]]]);

      //  والتنقيحُ: `onExamRevised` يعمل بعد الردّ، فننتظر قليلاً. بلا الإصلاح كان فاعلُه بلا `isAdmin` فلا وظيفة بعد تنقيح المسؤول.
      const revise = (s: string) => call("PATCH", `/api/medical/exams/${rv.examId}`, s, { caseType: "physiotherapy", notes: "عُدّلت", diagnosis: "ألم أسفل الظهر المزمن",
        prescription: {}, assessment: completeExamV2({ core: { painNow: 4 } }) });
      const settle = async (pid: number) => { for (let i = 0; i < 40 && !(await queuedOf(pid)).length; i++) await new Promise((r) => setTimeout(r, 50)); return queuedOf(pid); };
      const revSpec = await revise(S.spec);
      const afterSpec = await settle(pR);
      const revAdmin = await revise(S.admin);
      const afterAdmin = await settle(pR);
      same("K.2 **تنقيحُ الأخصائيّ بعد الحدّ ⟵ لا وظيفة، وتنقيحُ المسؤول ⟵ وظيفةٌ جديدة** (`exam_revised`)",
        [revSpec.status, afterSpec, revAdmin.status, afterAdmin], [200, [], 200, [["exam_revised", rv.examId]]]);
      await park();
      await q(`DELETE FROM system_settings WHERE setting_key = $1`, [CAP_KEY]);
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
  await q(`DELETE FROM system_settings WHERE setting_key IN ('physio_agent_credit_notice_at', 'physio_agent_spend_limit_notice_at', 'physio_agent_provider_block',
    'physio_agent_cost_cycle_day', $1) OR setting_key LIKE 'physio_agent_cost_notice_%'`, [CAP_KEY]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
