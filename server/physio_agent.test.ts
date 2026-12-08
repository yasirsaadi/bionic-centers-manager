// «وكيلُ Opus يكتب خطّةَ العلاج الطبيعي من المعاينة» (§4.ha — ترحيل ١٩٩). `npm run test:physio-agent`
// القواعدُ الصرفة (البوّابات · البناءُ من البروتوكول · المحلّلات · المخطّطات · الخصوصية · الكتالوج)، ثمّ النقاطُ الحقيقية والعاملُ على Postgres محلّي
// **بنموذجٍ مزيّف** (`setAgentModelForTests`) — لا مفتاحَ ولا طلبَ خارجيّ: محادثاتٌ مكتوبة فيها أدواتٌ وبحثٌ و`pause_turn` ورفضٌ وأخطاءُ خدمة.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-agent-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import { firstDeltaListener } from "./ai/provider";
import { parseExerciseDose } from "@shared/physio_exercise_dose";
import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { db, pool } from "./db";
import { fingerprintOf, loadExam, onsetAnsweredInQa } from "./physio_agent/context";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import { setExamAnswerInvariantHookForTests, writeAnswersToExamTx } from "./physio_agent/exam_answers";
import { applyProductionChecks, productionChecksDrift } from "./test_fixtures/production_checks";
import { applyPlanGates, buildLibraryPlan, paramsAtPlanMinutes, protocolNumberRange, rescalePhaseRanges, restampPhaseTimeframes, staleVisitNumbers, type GateContext, type GateProtocol } from "@shared/physio_agent_gates";
import { dropStaleVisitClauses, extensionAtLastVisitText, staleCleanupApplies } from "@shared/physio_stale_visits";
import {
  ASK_QUESTIONS_SCHEMA, OPUS_AWAITING_LABEL, opusPlanStub, parseDecline, parseNewFinding, parseQuestions, parseReview, parseSubmittedPlan, planAccessFor,
  protocolSessionCeiling, STRICT_TOOLS, SUBMIT_PLAN_SCHEMA, SUBMIT_REVIEW_SCHEMA, normalizeSourceUrl, validateAnswers,
} from "@shared/physio_agent";
import { EXAM_UNKNOWN_VALUE, examAskableFields, examMustAskBeforePlan, forbiddenDevices, isNotRecordedReason, onsetTextConflict, UNKNOWN_ONSET_REASON } from "@shared/physio_exam_v2";
import { baghdadTodayYmd } from "@shared/visit_date";
import { findAuthoredLeaks, findQueryLeaks, patientIdentifierSet, redactAuthoredText } from "@shared/physio_agent_privacy";
import { BTL_MODELS, NO_MODEL_DEVICE_CODES } from "@shared/btl_devices";
import { setAgentModelForTests, type AgentModelCall, authoredTextOf } from "./physio_agent/model";
import { isPromptTooLong, isTransient, retryDelayMs, setRetryDelaysForTests } from "./physio_agent/conversation";
import { TOOLS } from "./physio_agent/tools";
import { claimOne, recoverStale, releaseAllForTests, runAgentOnce, runClaimed, setAgentTimingForTests, workerStartedForTest } from "./physio_agent/worker";
import { reviewNeedsRewrite, setPipelineHookForTests, setProtocolFirstForTests } from "./physio_agent/pipeline";
import { examConstraintsUnion } from "./physio_agent/versions";
import { reconcilerScan } from "./physio_agent/reconcile";
import { libraryIndex } from "./physio_agent/context";
import { AgentStop } from "./physio_agent/model";
import { MAX_TOTAL_SESSIONS } from "./migrations/199_physio_agent_jobs";
import { softDeletePatient } from "./patients/trash_store";
import { examAgentGate } from "./physio_exam_reviews/store";
import { enqueueReviseTx, jobOf, jobView } from "./physio_agent/store";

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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PORT = Number(process.env.PHYSIO_AGENT_TEST_PORT) || 7041;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-وكيل-Opus";
const B1 = 9931, B3 = 9933;
const ADMIN = 9941, SUP = 9942, SPEC = 9943, SPEC2 = 9944, TECH = 9945;
const IDS = [ADMIN, SUP, SPEC, SPEC2, TECH];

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
const usage = (extra: Record<string, unknown> = {}) => ({ input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
  server_tool_use: null, ...extra });
//  §4.he (C1) — «لا بروتوكولَ يناسب» قبل خطّة «خارج المكتبة»: محادثةُ الكاتب الثانية بميزانيّتها.
const toOol = () => msg([tu("request_out_of_library_research", { reason_en: "no library protocol fits this condition" })]);
const msg = (content: any[], stop: string = "tool_use", u: Record<string, unknown> = {}): Anthropic.Message => ({
  id: `msg_${++toolSeq}`, type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason: stop, stop_sequence: null, usage: usage(u),
} as any);
const tu = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++toolSeq}`, name, input });
const think = () => ({ type: "thinking", thinking: "", signature: `sig_${toolSeq}` });
const searchBlocks = (query: string, url: string, title: string) => {
  const id = `srvtoolu_${++toolSeq}`;
  return [{ type: "server_tool_use", id, name: "web_search", input: { query } },
    { type: "web_search_tool_result", tool_use_id: id, content: [{ type: "web_search_result", url, title, encrypted_content: "x", page_age: null }] }];
};
const fetchBlocks = (url: string) => {
  const id = `srvtoolu_${++toolSeq}`;
  return [{ type: "server_tool_use", id, name: "web_fetch", input: { url } },
    { type: "web_fetch_tool_result", tool_use_id: id, content: { type: "web_fetch_result", url, retrieved_at: null,
      content: { type: "document", source: { type: "text", media_type: "text/plain", data: "guideline text" } } } }];
};
const pass = () => msg([tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: ["constraints"] })]);
const revise = (sev = "major", id = "r1") => msg([tu("submit_review", { verdict: "revise", summary_ar: "تحتاج تعديلاً",
  issues: [{ id, severity: sev, area: "dose", problem_en: "too many", problem_ar: "كثيرة", fix_en: "reduce" }], checked: [] })]);
const auditMsg = (verdict: "pass" | "concerns", id = "a1", sev = "major") => msg([tu("submit_audit", { verdict, summary_ar: "تدقيق",
  issues: verdict === "pass" ? [] : [{ id, severity: sev, area: "source", problem_en: "weak", problem_ar: "ضعيف", fix_en: "x" }], sources_checked: [] })]);

const NICE = "https://www.nice.org.uk/guidance/ng59";
const GUIDE = "https://example.org/guide";

async function main() {
  //  §4.ix — هذه الحزمةُ تختبر وضعَ المكتبة نفسَه (البحثُ القليل وأدواتُه وميزانيّتُه) بمعاينةٍ تطابق بروتوكولاً حقيقياً — فالمطابقةُ مطفأةٌ لها،
  //  وقسمُ «البروتوكول أوّلاً» (ب١) يشعلها ويختبر الطريقين معاً (يطابق ⟵ بلا بحث، ولا يطابق ⟵ المكتبةُ كما هنا).
  setProtocolFirstForTests(false);
  // ══ ق. القواعدُ الصرفة ══════════════════════════════════════════════════════════════════════════════
  console.log("\n── ق. البوّاباتُ الصرفة ──");
  const proto = (over: Partial<GateProtocol> = {}): GateProtocol => ({
    id: 77, code: "t", status: "approved", origin: "library", isArchived: false, totalSessions: 12, maxTotalSessions: 18, sessionsPerWeek: 6, sessionMinutes: 50,
    devices: [
      { deviceCode: "electro", centreUse: "core", evidence: "recommended", minutes: 20, everyDays: null, times: null, params: {}, parameters: "P-electro", parametersEn: "E-electro", note: null, noteEn: null },
      { deviceCode: "shockwaves", centreUse: "adjunct", evidence: "optional", minutes: 10, everyDays: 7, times: 3, params: { mode: "radial", pressureBar: "2.5", frequencyHz: "8", impulses: "2000" },
        parameters: "P-sw", parametersEn: "E-sw", note: null, noteEn: null },
      { deviceCode: "ultrasound", centreUse: "not_used", evidence: "not_recommended", minutes: null, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null },
      { deviceCode: "laser", centreUse: "core", evidence: "optional", minutes: 10, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null },
    ],
    phases: [
      { position: 1, nameAr: "أولى", nameEn: "One", sessionFrom: 1, sessionTo: 6, timeframe: null, timeframeEn: null, goals: "g1", goalsEn: null, education: null, educationEn: null,
        progressCriteria: null, progressCriteriaEn: null, notes: null, notesEn: null,
        exercises: [{ exerciseId: 1, sets: 2, reps: 10, holdSeconds: 5, restSeconds: 30, doseNote: null, doseNoteEn: null, note: null, noteEn: null },
          { exerciseId: 2, sets: 2, reps: 10, holdSeconds: null, restSeconds: null, doseNote: null, doseNoteEn: null, note: null, noteEn: null }] },
      { position: 2, nameAr: "ثانية", nameEn: "Two", sessionFrom: 7, sessionTo: 12, timeframe: null, timeframeEn: null, goals: "g2", goalsEn: null, education: null, educationEn: null,
        progressCriteria: null, progressCriteriaEn: null, notes: null, notesEn: null,
        exercises: [{ exerciseId: 2, sets: 3, reps: 12, holdSeconds: null, restSeconds: null, doseNote: null, doseNoteEn: null, note: null, noteEn: null }] },
    ],
    ...over,
  });
  const exMap = new Map([[1, { archived: false, status: "approved", kind: "strength", region: "lumbar" }], [2, { archived: false, status: "draft", kind: "mobility", region: "lumbar" }],
    [3, { archived: false, status: "approved", kind: "strength", region: "lumbar" }], [4, { archived: false, status: "draft", kind: "strength", region: "lumbar" }],
    [5, { archived: true, status: "approved", kind: "strength", region: "lumbar" }]]);
  const ids0 = patientIdentifierSet({ name: "علي حسين كاظم", phones: ["07731234567"], patientCode: "BC-1234" });
  const gctx = (over: Partial<GateContext> = {}): GateContext => ({
    agentGate: { allowed: true, code: "clear", reason: "" }, forbidden: [], knownDeviceCodes: new Set(["electro", "shockwaves", "ultrasound", "laser", "tecar", "exercise", "megnatik"]),
    branchAvailable: new Set(["electro", "shockwaves", "ultrasound", "tecar", "exercise", "megnatik"]), protocol: proto(), exercises: exMap,
    fetchedUrls: new Set([normalizeSourceUrl(GUIDE)]), searchedUrls: new Set([normalizeSourceUrl(NICE)]), libraryIds: new Set([77]), ids: ids0, final: false, ...over,
  });
  const dev = (code: string, over: Record<string, unknown> = {}) => ({ device_code: code, use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null,
    program: null, fallback: [], evidence: null, reason_ar: `سبب ${code}`, reason_en: "why", ...over });
  const lib = (over: Record<string, unknown> = {}) => ({
    mode: "library", protocol_id: 77, track: { name_ar: "المسار", name_en: "Main", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [], phases: [], devices: [dev("electro")],
    removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null, precautions_ar: "احتياط", precautions_en: null, stop_rules_ar: "توقّف إذا", stop_rules_en: null,
    home_program_ar: "برنامج", home_program_en: null, measures: [], goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [],
    sources: [], ...over,
  });
  const gate = (input: unknown, over: Partial<GateContext> = {}) => {
    const p = parseSubmittedPlan(input);
    if (!p.ok) throw new Error(`parse: ${p.errors.join("; ")}`);
    return applyPlanGates(p.value, gctx(over));
  };
  const codes = (r: ReturnType<typeof gate>) => r.log.map((e) => e.code);
  const dcodes = (r: ReturnType<typeof gate>) => r.plan.devices.map((d) => d.deviceCode);

  same("G.0 البوّابةُ مغلقة ⟵ مانعٌ ولا شيء بعده", (() => { const r = gate(lib(), { agentGate: { allowed: false, code: "red_flag_pending", reason: "x" } }); return [r.blocking.map((b) => b.code), r.plan.devices.length]; })(),
    [["gate_closed"], 0]);
  same("G.1 جهازٌ غيرُ معروف يُحذف", codes(gate(lib({ devices: [dev("electro"), dev("nope")] }))).includes("unknown_device"), true);
  same("G.2 **الممنوعُ بالمعاينة يُحذف بسببه**", (() => { const r = gate(lib({ devices: [dev("electro")] }), { forbidden: [{ deviceCode: "electro", reasonAr: "منظّم", source: "exam" }] });
    return [dcodes(r), r.plan.removed[0]?.code, /بالمعاينة/.test(r.plan.removed[0]?.reasonAr ?? "")]; })(), [[], "forbidden", true]);
  same("G.2ب **والممنوعُ بقرار المعتمِد يُحذف كذلك**", (() => { const r = gate(lib({ devices: [dev("electro")] }), { forbidden: [{ deviceCode: "electro", reasonAr: "بقرار المعتمِد: لا تحفيز", source: "approver" }] });
    return [dcodes(r), /بقرار المعتمِد/.test(r.plan.removed[0]?.reasonAr ?? "")]; })(), [[], true]);
  same("G.3 **غيرُ المتوفّر في الفرع يُحذف**", (() => { const r = gate(lib({ devices: [dev("electro"), dev("laser")] })); return [dcodes(r), codes(r).includes("unavailable_in_branch")]; })(), [["electro"], true]);
  same("G.4 ليس في البروتوكول ⟵ يُحذف · و«لا يُستخدم» ⟵ يُحذف", (() => { const r = gate(lib({ devices: [dev("electro"), dev("tecar"), dev("ultrasound")] }));
    return [dcodes(r), codes(r).filter((c) => c === "not_in_protocol" || c === "not_used")]; })(), [["electro"], ["not_in_protocol", "not_used"]]);
  same("G.4c **المساعدُ لا يصير أساسيّاً**، والموعدُ الدوريّ من البروتوكول", (() => { const r = gate(lib({ devices: [dev("electro"), dev("shockwaves", { btl_model_id: "rswt-elite" })] }));
    const sw = r.plan.devices.find((d) => d.deviceCode === "shockwaves"); return [sw?.use, sw?.everyDays, sw?.times, codes(r).includes("use_clamped")]; })(), ["adjunct", 7, 3, true]);
  same("G.4d خارج المكتبة: «غيرُ موصى به» يُحذف", (() => {
    const r = gate(oolPlan({ devices: [dev("electro", { evidence: "not_recommended" })] }), { protocol: null }); return codes(r).includes("not_recommended"); })(), true);
  same("G.4e بلا أساسيّ ⟵ تنبيهٌ لا منع", (() => { const r = gate(lib({ devices: [dev("shockwaves", { use: "adjunct", btl_model_id: "rswt-elite" })] })); return [codes(r).includes("no_core_device"), r.blocking.length]; })(), [true, 0]);
  //  **الأجهزةُ إلزامية** (قاعدةُ سليم ٢٠٢٦-١٢-٠٣): خطّةٌ بالتمرين وحده ⟵ «no_device» مانعٌ بالمسموح؛ وكلُّ جهازٍ ممنوعٌ أو غيرُ متوفّر ⟵ تنبيهٌ بسببه.
  same("G.4f **بلا جهاز ⟵ مانع «no_device» بالمسموح** (أساسيٌّ ومساعدٌ متوفّران غيرُ ممنوعَين، لا «لا يُستخدم» ولا غيرُ المتوفّر)", (() => {
    const r = gate(lib({ devices: [dev("exercise")] }));
    const b = r.blocking.find((x) => x.code === "no_device"); return [Boolean(b), b?.after]; })(), [true, ["electro", "shockwaves"]]);
  same("G.4g **كلُّ جهازٍ ممنوعٌ بالمعاينة أو غيرُ متوفّر ⟵ لا منع، وتنبيهُ «no_device_allowed»**", (() => {
    const r = gate(lib({ devices: [] }), { forbidden: [{ deviceCode: "electro", reasonAr: "منظّم", source: "exam" }, { deviceCode: "shockwaves", reasonAr: "وارفارين", source: "exam" }] });
    return [r.blocking.map((x) => x.code), codes(r).includes("no_device_allowed")]; })(), [[], true]);
  same("G.4h **خارج المكتبة**: بلا جهاز ⟵ مانع، والمسموحُ ما في الفرع غيرُ ممنوع وليس التمرين", (() => {
    const r = gate(oolPlan({ devices: [] }), { protocol: null });
    return r.blocking.find((x) => x.code === "no_device")?.after; })(), ["electro", "megnatik", "shockwaves", "tecar", "ultrasound"]);
  same("G.4f٢ **§4.jj — بعد آخر جولة وعند الحفظ تنبيهٌ لا منع** (قرارُ المالك ٢٠٢٦-١٢-٠٨): لا تفشل الوظيفةُ بلا جهاز", (() => {
    const r = gate(lib({ devices: [dev("exercise")] }), { final: true });
    return [r.blocking.some((x) => x.code === "no_device"), r.log.find((x) => x.code === "no_device")?.kind, r.log.find((x) => x.code === "no_device")?.after]; })(),
    [false, "warning", ["electro", "shockwaves"]]);
  same("G.4i **وبجهازٍ واحد لا مانع**", gate(lib({ devices: [dev("electro")] })).blocking.some((x) => x.code === "no_device"), false);
  same("G.5 الدقائقُ فوق سطر البروتوكول تُقصّ", (() => { const r = gate(lib({ devices: [dev("electro", { minutes: 45 })] })); return [r.plan.devices[0].minutes, codes(r).includes("minutes_clamped")]; })(), [20, true]);
  same("G.7 **الموجاتُ بلا موديل ⟵ «راجِع» في الجولات، ثمّ تُحذف في النهائيّ**", [gate(lib({ devices: [dev("electro"), dev("shockwaves")] })).blocking.map((b) => b.code),
    (() => { const r = gate(lib({ devices: [dev("electro"), dev("shockwaves")] }), { final: true }); return [r.blocking.length, dcodes(r), codes(r).includes("btl_model_missing")]; })()],
    [["btl_model_required"], [0, ["electro"], true]]);
  same("G.7ب موديلٌ واحد يُملأ، والجهازُ بلا موديل يُصفَّر", (() => { const r = gate(lib({ devices: [dev("electro", { btl_model_id: "wrong" })] }));
    return r.plan.devices[0].btl?.modelId; })(), "btl-4825s-electro");
  same("G.8 **البرنامجُ غيرُ المسجَّل يُحذف** (القائمةُ فارغة حتى المرحلة ٦)", (() => { const r = gate(lib({ devices: [dev("electro", { program: "Back pain" })] }));
    return [r.plan.devices[0].btl?.program, codes(r).includes("program_stripped")]; })(), [null, true]);
  same("G.9 **القيمةُ خارجَ نطاق الشركة تُحذف ولا تُقصّ**، والمفتاحُ المجهول والوحدةُ الخاطئة تُحذفان", (() => {
    const r = gate(lib({ devices: [dev("electro", { fallback: [{ key: "intensity_ma", value: 500, unit: "mA", source: GUIDE }, { key: "frequency_hz", value: 100, unit: "Hz", source: GUIDE },
      { key: "nope", value: 1, unit: "x", source: GUIDE }, { key: "pulse_us", value: 200, unit: "ms", source: GUIDE }] })] }));
    return [r.plan.devices[0].btl?.fallback.map((f) => [f.key, f.value]), ["param_out_of_range", "param_unknown", "param_unit_mismatch"].map((c) => codes(r).includes(c))]; })(),
    [[["frequency_hz", 100]], [true, true, true]]);
  same("G.9 **القيدُ المتبادل للشعاعيّ**: فوق ٥ بار ⟵ التردّدُ فوق ١٠ يُحذف", (() => {
    const r = gate(lib({ devices: [dev("electro"), dev("shockwaves", { btl_model_id: "rswt-elite", fallback: [{ key: "pressure_bar", value: 5.5, unit: "bar", source: GUIDE }, { key: "frequency_hz", value: 15, unit: "Hz", source: GUIDE }] })] }));
    const sw = r.plan.devices.find((d) => d.deviceCode === "shockwaves"); return [sw?.btl?.fallback.map((f) => f.key), codes(r).includes("param_cross_rule")]; })(), [["pressure_bar"], true]);
  same("G.9b **المصدر**: «protocol» بقيمة البروتوكول تبقى، وبخلافها تبقى بالأحمر، وبلا قيمةٍ مكتوبة تُحذف، والرابطُ الذي لم يُفتح يُحذف", (() => {
    const r = gate(lib({ devices: [dev("electro"), dev("shockwaves", { btl_model_id: "rswt-elite", fallback: [{ key: "pressure_bar", value: 2.5, unit: "bar", source: "protocol" },
      { key: "frequency_hz", value: 9, unit: "Hz", source: "protocol" }, { key: "shocks", value: 2000, unit: "shocks", source: NICE }] })] }));
    const sw = r.plan.devices.find((d) => d.deviceCode === "shockwaves");
    const r2 = gate(lib({ devices: [dev("electro", { fallback: [{ key: "frequency_hz", value: 100, unit: "Hz", source: "protocol" }] })] }));
    return [sw?.btl?.fallback.map((f) => f.key), sw?.btl?.flags, codes(r).includes("param_unsourced"), codes(r2).includes("param_unsourced"), r2.plan.devices[0].btl?.fallback.length]; })(),
    [["pressure_bar", "frequency_hz"], ["param_differs_from_protocol:frequency_hz"], true, true, 0]);
  //  تقريرُ وكيل المتصفّح (٢٠٢٦-١١-٣٠) — **لا رقمَ يُنتزع من نصٍّ مختلط**: «أعلى ضغطٍ… ولا يزيد عن 0.35 في الفوكس» ليس «0.35 بار».
  same("G.btl-txt **قيمةُ البروتوكول رقماً أو مدى وحده** — والنصُّ بالكلمات لا يُقرأ رقماً",
    [protocolNumberRange("2.5"), protocolNumberRange("0.20–0.35"), protocolNumberRange("≈0.1"), protocolNumberRange("٣"), protocolNumberRange("اعلى ضغط يتحمله المريض في الراديال و لا يزيد عن 0.35 في الفوكس"),
      protocolNumberRange("اعلى تردد"), protocolNumberRange("4, one week apart")],
    [{ lo: 2.5, hi: 2.5 }, { lo: 0.2, hi: 0.35 }, { lo: 0.1, hi: 0.1 }, { lo: 3, hi: 3 }, null, null, null]);
  same("G.btl-txt٢ **ضغطٌ «من البروتوكول» ونصُّه كلمات ⟵ يُحذف بلا مصدر**، والمدى يقبل ما بداخله",
    (() => {
      const words = proto({ devices: proto().devices.map((d) => d.deviceCode === "shockwaves" ? { ...d, params: { mode: "راديال", pressureBar: "اعلى ضغط يتحمله المريض و لا يزيد عن 0.35 في الفوكس", frequencyHz: "6–8", impulses: "2000" } } : d) });
      const r = gate(lib({ devices: [dev("electro"), dev("shockwaves", { btl_model_id: "rswt-elite", fallback: [{ key: "pressure_bar", value: 3, unit: "bar", source: "protocol" }, { key: "frequency_hz", value: 7, unit: "Hz", source: "protocol" }] })] }), { protocol: words });
      const sw = r.plan.devices.find((d) => d.deviceCode === "shockwaves");
      return [sw?.btl?.fallback.map((f) => f.key), codes(r).includes("param_unsourced"), sw?.btl?.flags];
    })(), [["frequency_hz"], true, []]);
  //  تقريرُ وكيل المتصفّح — **الاحتياطاتُ الإلزامية من المعاينة** تُكتب في الخطّة حتماً، والخاصّةُ بجهازٍ حين يبقى.
  same("G.15 **احتياطُ المعاينة يُكتب في الخطّة** — العامُّ دائماً، وخاصُّ الروبوت حين يبقى الروبوت وحده، ولا يتكرّر",
    (() => {
      const pre = [{ key: "skin_outside", deviceCode: null, ar: "جرحٌ خارج المنطقة (العجز)", en: "Wound outside (sacrum)" },
        { key: "robot_wound", deviceCode: "robotik", ar: "روبوتُ المشي مع قرحة", en: "Robot with ulcer" }];
      const r = gate(lib({ precautions_ar: "احتياط\nجرحٌ خارج المنطقة (العجز)" }), { examPrecautions: pre });
      return [r.plan.precautionsAr, r.plan.precautionsEn, codes(r).filter((c) => c === "exam_precaution_added").length];
    })(), ["احتياط\nجرحٌ خارج المنطقة (العجز)", "Wound outside (sacrum)", 1]);
  same("G.ev درجةُ الدليل من البروتوكول ومعاملاتُه محفوظة", (() => { const r = gate(lib({ devices: [dev("electro", { evidence: "not_recommended" })] }));
    return [r.plan.devices[0].evidence, codes(r).includes("evidence_from_protocol"), /^P-electro/.test(r.plan.devices[0].parameters ?? "")]; })(), ["recommended", true, true]);
  same("G.10 **العددُ فوق السقف (التمديدُ المكتوب) يُقصّ**، والأسبوعُ والدقائقُ فوق البروتوكول تُقصّ", (() => {
    const r = gate(lib({ dose: { total_sessions: 40, sessions_per_week: 9, session_minutes: 120, why_en: null } }));
    return [r.plan.totalSessions, r.plan.sessionsPerWeek, r.plan.sessionMinutes, ["sessions_clamped", "spw_clamped", "session_minutes_clamped"].map((c) => codes(r).includes(c))]; })(),
    [18, 6, 50, [true, true, true]]);
  same("S.1 السقفُ = الأكبرُ من العدد والمكتوب، ولا تمديدَ يُخترع", [protocolSessionCeiling({ totalSessions: 12, maxTotalSessions: 18 }), protocolSessionCeiling({ totalSessions: 12, maxTotalSessions: null }),
    protocolSessionCeiling({ totalSessions: 24, maxTotalSessions: 12 })], [18, 12, 24]);
  same("S.2 **بنودُ السقف لكلّ بروتوكولٍ من الأربعة والأربعين**", [MAX_TOTAL_SESSIONS.length, new Set(MAX_TOTAL_SESSIONS.map(([c]) => c)).size], [44, 44]);

  // ── بوّاباتٌ لم يكن لها تأكيد (مراجعةُ المرحلة الثانية) — كلٌّ بتأكيده، ومراجعةٌ عكسية لكلٍّ منها ──
  same("G.1ب **الجهازُ المكرّر يُحذف ثانيه في البوّابة** (المحلّلُ يردّه أوّلاً؛ وهذه طبقةٌ ثانية — وإلّا صدم `UNIQUE (plan_id, device_id)` عند الحفظ)", (() => {
    const p = parseSubmittedPlan(lib({ devices: [dev("electro")] }));
    if (!p.ok) throw new Error("parse");
    const r = applyPlanGates({ ...p.value, devices: [p.value.devices[0], { ...p.value.devices[0], minutes: 5 }] }, gctx());
    return [dcodes(r), r.plan.removed.map((x) => x.code), parseSubmittedPlan(lib({ devices: [dev("electro"), dev("electro")] })).ok]; })(), [["electro"], ["duplicate_device"], false]);
  same("G.11b **مرحلةُ البدء خارجَ المراحل تُقصّ**", (() => { const r = gate(lib({ starting_phase: 9 })); return [r.plan.startingPhase, codes(r).includes("starting_phase_clamped")]; })(), [2, true]);
  same("G.12c **جرعةُ التمرين فوق قيود القاعدة تُقصّ**", (() => {
    const r = gate(oolPlan({ phases: [phase([{ ...exRow(1), sets: 40, reps: 500, hold_seconds: 9000, rest_seconds: -3 }])] }), { protocol: null });
    const x = r.plan.phases[0].exercises[0]; return [[x.sets, x.reps, x.holdSeconds, x.restSeconds], codes(r).includes("exercise_dose_clamped")]; })(), [[10, 100, 600, 0], true]);
  same("G.11 **نطاقاتُ المراحل المنقطعة يُعاد حسابُها من ١ إلى العدد**", (() => {
    const r = gate(oolPlan({ phases: [{ ...phase([exRow(1)]), session_from: 1, session_to: 4 }, { ...phase([exRow(3)]), session_from: 7, session_to: 12 }] }), { protocol: null });
    return [r.plan.phases.map((p) => [p.sessionFrom, p.sessionTo]), codes(r).includes("phase_ranges_fixed")]; })(), [[[1, 6], [7, 12]], true]);
  same("G.13c **المقياسُ غيرُ الصالح يُحذف** (حدٌّ أدنى ≥ الأعلى، أو مكرّر)", (() => {
    const m = (code: string, min: number, max: number) => ({ code, name_ar: "مقياس", name_en: "Measure", unit_ar: null, unit_en: null, min, max, higher_is_better: true });
    const r = gate(oolPlan({ measures: [m("pain", 0, 10), m("bad", 5, 5), m("pain", 0, 10)] }), { protocol: null });
    return [r.plan.measures.map((x) => x.code), codes(r).filter((c) => c === "measure_dropped").length]; })(), [["pain"], 2]);
  same("G.6 **الموعدُ الدوريّ غيرُ الصالح يُمحى** خارج المكتبة", (() => {
    const r = gate(oolPlan({ devices: [{ ...dev("electro"), every_days: 400, times: 3, evidence: "optional" }] }), { protocol: null });
    return [r.plan.devices[0].everyDays, r.plan.devices[0].times, codes(r).includes("schedule_invalid")]; })(), [null, null, true]);
  same("G.10d **بلا عددِ جلساتٍ ولا مراحلَ تُعطيه ⟵ مانع**", (() => {
    const r = gate(oolPlan({ dose: { total_sessions: null, sessions_per_week: 3, session_minutes: 45, why_en: null },
      phases: [{ ...phase([exRow(1)]), session_from: null, session_to: null }] }), { protocol: null });
    return r.blocking.map((b) => b.code).includes("dose_missing"); })(), true);
  //  §4.ir — **تغييرٌ مقصود بقرار سليم ٢** (لا تخفيفُ اختبار): الجهازُ بلا إعداداتٍ يعمل ببرنامجه الداخليّ — سطرُ علمٍ `internal_program` لا تنبيه،
  //  ولا `no_settings` بعد اليوم، ولا منع ولا حذف.
  same("G.9c **جهازٌ بلا برنامجٍ ولا قيمٍ ولا إعداداتٍ في البروتوكول ⟵ «البرنامج الداخليّ» سطرُ علم** (لا تنبيه)، وبقيمةٍ أو بإعدادات البروتوكول لا", (() => {
    const bare = gate(oolPlan({ devices: [{ ...dev("megnatik"), evidence: "optional" }] }), { protocol: null });
    const valued = gate(oolPlan({ devices: [{ ...dev("megnatik"), evidence: "optional", fallback: [{ key: "frequency_hz", value: 20, unit: "Hz", source: GUIDE }] }] }), { protocol: null });
    const written = gate(lib({ devices: [dev("electro"), dev("shockwaves", { btl_model_id: "rswt-elite" })] }));
    const bareLine = { deviceCode: "electro", centreUse: "core" as const, evidence: "recommended", minutes: 20, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null };
    const unwritten = gate(lib({ devices: [dev("electro")] }), { protocol: proto({ devices: [bareLine] }) });
    const all = [bare, valued, written, unwritten].flatMap((r) => r.log);
    return [bare.log.find((e) => e.code === "internal_program")?.kind, bare.blocking.length, dcodes(bare), codes(valued).includes("internal_program"),
      written.log.filter((e) => e.code === "internal_program").length, unwritten.log.filter((e) => e.code === "internal_program").map((e) => e.target),
      all.some((e) => e.code === "no_settings"), all.some((e) => e.kind === "warning" && /يضبط/.test(e.reasonAr))]; })(),
    ["info", 0, ["megnatik"], false, 0, ["device:electro"], false, false]);
  same("G.ar **نصوصُ البوّابة بالعربية**: النطاقُ بوحدته العربية وأرقامٍ هنديّة، والقيدُ المتبادل بالعربية، وسطرُ المعالج بأسماء القيم العربية", (() => {
    const r = gate(lib({ devices: [dev("electro", { fallback: [{ key: "intensity_ma", value: 500, unit: "mA", source: GUIDE }, { key: "pulse_us", value: 200, unit: "us", source: GUIDE }] }),
      dev("shockwaves", { btl_model_id: "rswt-elite", fallback: [{ key: "pressure_bar", value: 5.5, unit: "bar", source: GUIDE }, { key: "frequency_hz", value: 15, unit: "Hz", source: GUIDE }] })],
      dose: { total_sessions: 40, sessions_per_week: 6, session_minutes: 50, why_en: null } }));
    const reason = (c: string) => r.log.find((e) => e.code === c)?.reasonAr ?? "";
    const el = r.plan.devices.find((d) => d.deviceCode === "electro");
    return [reason("param_out_of_range"), /[A-Za-z]/.test(reason("param_cross_rule").split(":").slice(1).join(":")), reason("sessions_clamped"),
      /عرض النبضة 200 ميكروثانية/.test(el?.parameters ?? ""), /\bus\b|pulse/i.test(el?.parameters?.split("\n").pop() ?? "")]; })(),
    ["خارجَ نطاق الشركة المصنّعة — حُذفت ولم تُقصّ (0–140 ملّي أمبير)", false, "عددُ الجلسات خارجَ حدود البروتوكول (1–18)", true, false]);
  {
    const H = (h: Record<string, string> = {}) => new Headers(h);
    const sock = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
    same("T.1 **العابرُ وغيرُه**: انقطاعُ البثّ (ثلاثةُ أشكال الـSDK) · ٤٠٨ · ٤٠٩ · ٥٢٩ عابرة؛ ٤٠٠ و٤٠١ لا؛ و`x-should-retry` يغلب في الاتّجاهين",
      [isTransient(new Anthropic.AnthropicError("terminated", { cause: new TypeError("terminated", { cause: sock }) } as any)),
        isTransient(new Anthropic.AnthropicError("request ended without sending any chunks")),
        isTransient(new Anthropic.AnthropicError("stream ended without producing a Message with role=assistant")),
        isTransient(Anthropic.APIError.generate(408, { type: "error", error: { type: "timeout_error", message: "t" } }, "t", H())),
        isTransient(Anthropic.APIError.generate(409, { type: "error", error: { type: "api_error", message: "c" } }, "c", H())),
        isTransient(Anthropic.APIError.generate(529, { type: "error", error: { type: "overloaded_error", message: "o" } }, "o", H())),
        isTransient(Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message: "bad" } }, "bad", H())),
        isTransient(Anthropic.APIError.generate(401, { type: "error", error: { type: "authentication_error", message: "k" } }, "k", H())),
        isTransient(Anthropic.APIError.generate(500, { type: "error", error: { type: "api_error", message: "x" } }, "x", H({ "x-should-retry": "false" }))),
        isTransient(Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message: "x" } }, "x", H({ "x-should-retry": "true" }))),
        isTransient(new Anthropic.APIUserAbortError()), isTransient(new AgentStop("cancel")),
        isTransient(new Error("random")), isTransient(Object.assign(new Error("x"), { cause: Object.assign(new Error("y"), { code: "ECONNRESET" }) }))],
      [true, true, true, true, true, true, false, false, false, true, false, false, false, true]);
    //  (الزمن) مهلُ الإعادة: القصيرةُ لانقطاع الاتّصال و٥xx، والطويلةُ لـ٤٢٩ و٥٢٩ (أو نوعِهما في منتصف البثّ)، و`retry-after` الأطولُ يغلب، والعددُ واحد.
    const mid = () => 0.5;
    const drop = new Anthropic.AnthropicError("terminated", { cause: new TypeError("terminated", { cause: sock }) } as any);
    const e500 = Anthropic.APIError.generate(500, { type: "error", error: { type: "api_error", message: "x" } }, "x", H());
    const e529 = Anthropic.APIError.generate(529, { type: "error", error: { type: "overloaded_error", message: "o" } }, "o", H());
    const e429 = Anthropic.APIError.generate(429, { type: "error", error: { type: "rate_limit_error", message: "r" } }, "r", H());
    const sseOver = new (Anthropic.APIError as any)(undefined, { type: "error", error: { type: "overloaded_error", message: "o" } }, "Overloaded", undefined);
    const e503ra = Anthropic.APIError.generate(503, { type: "error", error: { type: "api_error", message: "x" } }, "x", H({ "retry-after": "30" }));
    same("T.3 **مهلُ الإعادة**: الانقطاعُ و٥٠٠ ⟵ ٥ ث · ١٥ ث · ٤٥ ث · دقيقتان؛ ٥٢٩ و٤٢٩ والحِملُ الزائد في منتصف البثّ ⟵ ٢٠ ث · دقيقة · ٣ د · ٨ د؛ `retry-after` الأطولُ يغلب؛ والخامسةُ لا",
      [[0, 1, 2, 3].map((a) => retryDelayMs(a, drop, mid)), [0, 1, 2, 3].map((a) => retryDelayMs(a, e500, mid)), [0, 1, 2, 3].map((a) => retryDelayMs(a, e529, mid)),
        retryDelayMs(0, e429, mid), retryDelayMs(0, sseOver, mid), retryDelayMs(0, e503ra, mid), retryDelayMs(2, e503ra, mid), retryDelayMs(4, drop, mid), retryDelayMs(4, e529, mid)],
      [[5000, 15000, 45000, 120000], [5000, 15000, 45000, 120000], [20000, 60000, 180000, 480000], 20000, 20000, 30000, 45000, null, null]);
    same("T.2 «الطلبُ أطولُ من النافذة» يُعرف بنصّه", [isPromptTooLong(Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 1000201 tokens > 1000000 maximum" } },
      "prompt is too long: 1000201 tokens > 1000000 maximum", H())), isPromptTooLong(Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message: "bad" } }, "bad", H()))], [true, false]);
  }
  {
    const iss = (severity: string, area = "dose", problemAr = "كثيرة") => ({ id: "x", severity, area, problemEn: "too many", problemAr, fixEn: "x" }) as any;
    same("RV.0 **الحرجةُ وحدها تُعيد الكاتب** — والكبيرةُ والصغيرةُ لا؛ وملاحظةُ قيدٍ صريح تُعيده حين في المعاينة قيد (لا يرفعها إقرار) ولا تُعيده بلا قيد",
      [reviewNeedsRewrite([iss("critical")], false), reviewNeedsRewrite([iss("major"), iss("minor")], false), reviewNeedsRewrite([], false),
        reviewNeedsRewrite([iss("major", "contraindication")], true), reviewNeedsRewrite([iss("major", "contraindication")], false), reviewNeedsRewrite([iss("minor", "contraindication")], true)],
      [true, false, false, true, false, false]);
    same("RV.0b **في «أعِده» والتعديل (`revision`) كلُّ كبيرةٍ تُعيد الكاتب** (ملاحظةُ المعتمِد التي لم تُنفَّذ «كبيرة») — والصغيرةُ لا",
      [reviewNeedsRewrite([iss("major")], false, true), reviewNeedsRewrite([iss("minor")], false, true), reviewNeedsRewrite([iss("major")], false, false)], [true, false, false]);
  }
  same("P.dup **مفتاحُ بطاقةٍ مقترحة مكرّر يُردّ للكاتب** (وإلّا تعذّر الاعتمادُ على رمز البطاقة الفريد)", (() => {
    const r = parseSubmittedPlan(oolPlan({ proposed_cards: [card(), card({ name_en: "Other" })] })); return [r.ok, r.ok ? [] : r.errors.some((e) => /duplicated/.test(e))]; })(), [false, true]);


  // ══ س. §4.hd — بوّاباتُ معاينة التشخيص الحرّ والأسئلةُ عن خاناتها (صرفة) ══
  // ── §4.is (ترحيل ٢٣٣) — استعمالان للجهاز نفسِه: سطران في البروتوكول والخطّة (كتلةٌ مستقلّة) ──
  {
    const vline = (key: string, ar: string, minutes: number) => ({ deviceCode: "electro", variantKey: key, variantAr: ar, variantEn: key, centreUse: "adjunct" as const,
      evidence: "optional", minutes, everyDays: null, times: null, params: {}, parameters: `P-${key}`, parametersEn: `E-${key}`, note: null, noteEn: null });
    const pv = proto({ devices: [...proto().devices.filter((d) => d.deviceCode !== "electro"), vline("fes", "القدم", 20), vline("tens", "التشنّج", 15)] });
    const r = gate(lib({ devices: [dev("laser"), dev("electro", { variant_key: "fes", use: "adjunct" }), dev("electro", { variant_key: "tens", use: "adjunct", minutes: 10 })] }), { protocol: pv });
    same("VK.1 **استعمالان للتحفيز يمرّان بوّابةَ التكرار** وكلٌّ يطابق سطرَه في البروتوكول (نصُّه واستعمالُه)",
      [codes(r).includes("duplicate_device"), r.plan.devices.filter((d) => d.deviceCode === "electro").map((d) => [d.variantKey, String(d.parameters).split("\n")[0], d.minutes])],
      [false, [["fes", "P-fes", 15], ["tens", "P-tens", 10]]]);
    const r3 = gate(lib({ devices: [dev("laser"), dev("electro", { use: "adjunct" })] }), { protocol: pv });
    same("VK.3 **وجهازٌ فُصل في البروتوكول بلا استعمالٍ مسمّى يُحذف بسببه**",
      [r3.plan.devices.some((d) => d.deviceCode === "electro"), r3.log.some((e) => e.code === "not_in_protocol" && /variant_key/.test(e.reasonAr))], [false, true]);
    const p4 = parseSubmittedPlan(lib({ devices: [dev("electro", { variant_key: "fes" }), dev("electro", { variant_key: "fes" })] }));
    same("VK.4 **والقراءةُ تردّ السطرَ نفسَه مرّتين** ولا تردّ استعمالين",
      [p4.ok ? [] : p4.errors.filter((e) => /listed twice/.test(e)).length, parseSubmittedPlan(lib({ devices: [dev("electro", { variant_key: "fes" }), dev("electro", { variant_key: "tens" })] })).ok],
      [1, true]);
  }

  console.log("\n── س. التشخيصُ الحرّ: البوّاباتُ والأسئلة ──");
  const v3Ready = minimalExamV3({ core: { group: "lumbar", side: "right", diabetes: "no", fasting: "no", betaBlocker: "no", atrialFibrillation: "no", weightKg: 70 },
    module: { condition: "nonspecific" } });
  //  §4.hd (المراجعة) — بروتوكولُ المكتبة من مجموعة المعاينة وحالتِها (`library_protocol_outside_group`): بروتوكولُ الاختبار برمز ألم الظهر.
  const lbp = { protocol: proto({ code: "lbp-chronic-adult" }) };
  //  §4.iw — **ما كان يُسأل تنبيهٌ لا مانع** (قرارُ المالك ٢٠٢٦-١٢-٠٥): المجموعةُ غيرُ المؤكَّدة ومدخلُ الحذر ⟵ «تنبيه» وسطرٌ في `alerts`.
  { const g1 = gate(lib(), { ...lbp, examConfirm: { exam: minimalExamV3() } });
  same("س.ب١ **مجموعةٌ لم تُؤكَّد ⟵ تنبيهٌ أوّلَ الخطّة لا مانع** (§4.iw)، والمؤكَّدةُ بلا تنبيه",
    [g1.blocking.map((b) => b.code).filter((c) => c.startsWith("exam_")), g1.log.filter((e) => e.kind === "warning" && e.code.startsWith("exam_")).map((e) => e.code),
      (g1.plan.alerts ?? []).length >= 2, (g1.plan.alerts ?? [])[0], gate(lib(), { ...lbp, examConfirm: { exam: v3Ready } }).blocking.length,
      gate(lib(), { ...lbp, examConfirm: { exam: v3Ready } }).plan.alerts],
    [[], ["exam_group_unconfirmed", "exam_caution_inputs_missing"], true, "التشخيص لم يُؤكَّد في المعاينة — تأكّد أنّ البروتوكول يناسبه", 0, undefined]); }
  //  §4.jl (واقعةُ ٣٣٦٨ — «باركنسون» على «غير ذلك»): **بروتوكولُ المكتبة على «غير ذلك» تنبيهٌ لا مانع** (قاعدةُ المالك «التنبيه بدل الحظر»).
  { const otherEx = { ...v3Ready, core: { ...v3Ready.core, group: "other" }, module: {} };
    const g2 = gate(lib(), { ...lbp, examConfirm: { exam: otherEx } });
  same("س.ب٢ **«غير ذلك» تمرّ خارجَ المكتبة، وبروتوكولُ مكتبةٍ عليها تنبيهٌ أوّلَ الخطّة لا مانع** (§4.jl)",
    [g2.blocking.map((b) => b.code).filter((c) => /^(exam_|library_)/.test(c)),
      g2.log.filter((e) => e.kind === "warning" && e.code.startsWith("library_")).map((e) => e.code),
      (g2.plan.alerts ?? []).some((a) => a.includes("«ألمُ ظهرٍ غير نوعيّ»") && a.includes("احتياطاً")),
      gate(oolPlan(), { protocol: null, examConfirm: { exam: otherEx } }).blocking.map((b) => b.code).filter((c) => /^(exam_|library_)/.test(c))],
    [[], ["library_protocol_group_other"], true, []]); }
  //  §4.iw (المراجعة) — **ما لا تقرؤه الموانع يبقى مانعاً**: الإبرُ بلا كبت المناعة (فارغاً أو «غير معروف») ⟵ مانعٌ مسمّى، ومعه «لا» ⟵ يمرّ؛
  //  والسكّريُّ والاعتلالُ والصيامُ تنبيهٌ قصير.
  const ndl = (exam: unknown) => gate(lib({ devices: [dev("electro"), dev("needle")] }), { ...lbp, examConfirm: { exam } });
  same("س.ب٣أ **الإبرُ وكبتُ المناعة غيرُ مسجَّل أو «غير معروف» ⟵ مانع** (`exam_caution_safety_missing`)، و«لا» ⟵ يمرّ، وبلا إبر لا يُطلب",
    [ndl(v3Ready).blocking.map((b) => [b.code, b.target]), ndl({ ...v3Ready, unknownFields: ["core.immunosuppressed"] }).blocking.map((b) => b.code),
      ndl({ ...v3Ready, core: { ...v3Ready.core, immunosuppressed: "no" } }).blocking.map((b) => b.code),
      gate(lib(), { ...lbp, examConfirm: { exam: v3Ready } }).blocking.map((b) => b.code)],
    [[["exam_caution_safety_missing", "core.immunosuppressed"]], ["exam_caution_safety_missing"], [], []]);
  same("س.ب٣ **مدخلُ الحذر العامّ تنبيه** (السكّريّ والاعتلال…)، ومدخلُ البوّابة الفارغ ⟵ تنبيه (§4.iw — لا مانع)",
    [ndl({ ...v3Ready, core: { ...v3Ready.core, immunosuppressed: "no" } }).blocking.map((b) => b.code),
      ndl({ ...v3Ready, core: { ...v3Ready.core, immunosuppressed: "no", diabetes: null } }).plan.alerts?.some((a) => /^تأكّد قبل الجلسة الأولى من: /.test(a)),
      gate(lib(), { ...lbp, examConfirm: { exam: { ...v3Ready, core: { ...v3Ready.core, side: null } } } }).blocking.map((b) => b.code),
      gate(lib(), { ...lbp, examConfirm: { exam: { ...v3Ready, core: { ...v3Ready.core, side: null } } } }).plan.alerts?.some((a) => /^لم يُسجَّل: .*احتياطاً$/.test(a))],
    [[], true, [], true]);
  //  §4.hd (المراجعة) — ما أضافته مراجعةُ السلامة.
  const noHigh = { ...v3Ready, core: { ...v3Ready.core, betaBlocker: null, atrialFibrillation: null, weightKg: null } };
  //  §4.iw (المراجعة) — أهدافُ احتياطيّ النبض لا تصحّ بلا حاصرات بيتا والرجفان: **فارغةٌ ⟵ مانع**، و«غير معروف» ⟵ أسوؤه تنبيهاً (الجهدُ لا النبض).
  const hrUnknown = { ...noHigh, core: { ...noHigh.core, weightKg: 70 }, unknownFields: ["core.betaBlocker", "core.atrialFibrillation"] };
  same("س.ب٥ **«خارج المكتبة» تلزمه مدخلاتُ الشدّة** (لا يُعرف أنّه ليس شديداً) — **مانعاً** (`exam_caution_safety_missing`)، وبروتوكولُ المكتبة العاديّ لا، و«غير معروف» ⟵ تنبيهُ الجهد",
    [gate(oolPlan(), { protocol: null, examConfirm: { exam: noHigh } }).blocking.find((b) => b.code === "exam_caution_safety_missing")?.target,
      gate(lib(), { ...lbp, examConfirm: { exam: noHigh } }).blocking.length,
      gate(oolPlan(), { protocol: null, examConfirm: { exam: hrUnknown } }).blocking.map((b) => b.code).filter((c) => c.startsWith("exam_")),
      gate(oolPlan(), { protocol: null, examConfirm: { exam: hrUnknown } }).plan.alerts?.some((a) => /الشدّة بمقياس الجهد لا بالنبض/.test(a))],
    ["core.betaBlocker,core.atrialFibrillation,core.weightKg", 0, [], true]);
  same("س.ب٥ب **البروتوكولُ الشديد كذلك**: الجلطةُ المزمنة بلا حاصرات بيتا ⟵ مانع",
    [gate(lib(), { protocol: proto({ code: "stroke-chronic-adult" }), examConfirm: { exam: { ...noHigh, core: { ...noHigh.core, group: "neuro_adult" }, module: { condition: "stroke" } } } })
      .blocking.some((b) => b.code === "exam_caution_safety_missing")], [true]);
  //  §4.jl — **من غير مجموعة المعاينة ⟵ تنبيه، وموانعُ حالة البروتوكول تُطبَّق**: الجلطةُ على معاينة ظهرٍ بلا «FAC» ⟵ أسوؤه (يمشي) فالروبوتُ يُحذف بسببه.
  { const stroke = { protocol: proto({ code: "stroke-chronic-adult" }), knownDeviceCodes: new Set(["electro", "robotik"]), branchAvailable: new Set(["electro", "robotik"]) };
    const g6 = gate(lib({ devices: [dev("electro"), dev("robotik")] }), { ...stroke, examConfirm: { exam: v3Ready } });
  same("س.ب٦ **بروتوكولُ مكتبةٍ من غير مجموعة المعاينة وحالتِها ⟵ تنبيه** (§4.jl)، **وموانعُ حالته تُطبَّق** (الروبوتُ للجلطة بلا FAC يُحذف)، وبالحالة نفسِها لا تنبيه",
    [g6.blocking.map((b) => b.code), g6.log.filter((e) => e.kind === "warning" && e.code.startsWith("library_")).map((e) => e.code),
      g6.plan.removed.filter((r) => r.code === "forbidden").map((r) => [r.deviceCode, /^ممنوعٌ بالمعاينة: بحالة البروتوكول \(«الجلطةُ الدماغية»\) احتياطاً/.test(r.reasonAr)]),
      dcodes(g6).includes("robotik"),
      gate(lib(), { ...lbp, examConfirm: { exam: v3Ready } }).log.filter((e) => e.code.startsWith("library_")).length],
    [[], ["library_protocol_outside_group"], [["robotik", true]], false, 0]);
    //  المراجعةُ العكسية: بلا ضمّ موانع الحالة يبقى الروبوت — يحرسه هذا التأكيد.
    same("س.ب٦د **والروبوتُ مسموحٌ على معاينة الجلطة نفسِها بـFAC أقلّ من ٣** — المنعُ من الحالة المجهولة لا من الجهاز",
      dcodes(gate(lib({ devices: [dev("electro"), dev("robotik")] }), { ...stroke, protocol: proto({ code: "stroke-chronic-adult", devices: [...proto().devices,
        { deviceCode: "robotik", centreUse: "core", evidence: "optional", minutes: 20, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null }] }),
        examConfirm: { exam: { ...v3Ready, core: { ...v3Ready.core, group: "neuro_adult", fac: "1", botox: "no", fallsLastYear: "no" }, module: { condition: "stroke" } } } })).includes("robotik"), true); }
  //  D3 (تقريرُ وكيل كروم ٢٠٢٦-١٢-٠٥) — **مسوّدةُ Bionic AI (وكلُّ بروتوكولٍ لا تربطه المعاينةُ بمجموعة) لا تمنعها المجموعة**: رمزُها `opus-<id>`
  //  ليس في مجموعات المعاينة، فلا موانعَ مجموعةٍ أخرى تسقط باستعمالها — والموانعُ من المعاينة نفسِها كما كانت. والتشخيصُ الحَكَم (§4.ix).
  { const other = { ...v3Ready, core: { ...v3Ready.core, group: "other" }, module: {} };
    const opus = { protocol: proto({ code: "opus-901", origin: "opus", status: "draft" }) };
    const codes = (r: ReturnType<typeof gate>) => r.blocking.map((b) => b.code).filter((c) => /^(exam_|library_)/.test(c));
    const okd = ["opus-901"];
    same("س.ب٦ب D3 **مسوّدةُ Bionic AI طابقها التشخيص على معاينةٍ بمجموعة «غير ذلك» ⟵ لا مانعَ للمجموعة**، وعلى مجموعةٍ مؤكَّدةٍ أخرى كذلك؛ **وبروتوكولُ المجموعة تنبيهٌ لا مانع** (§4.jl)",
      [codes(gate(lib(), { ...opus, examConfirm: { exam: other, acceptedProtocolCodes: okd } })), codes(gate(lib(), { ...opus, examConfirm: { exam: v3Ready, acceptedProtocolCodes: okd } })),
        codes(gate(lib(), { ...lbp, examConfirm: { exam: other, acceptedProtocolCodes: ["lbp-chronic"] } }))],
      [[], [], []]);
    //  §4.iz (المراجعة) — **والإعفاءُ لما طابقه التشخيص وحده**: مسوّدةُ حالةٍ أخرى اختارها الكاتبُ من الفهرس (ليست في القائمة القصيرة)، أو بروتوكولٌ
    //  أنشأه المشرفُ بلا مجموعة ⟵ يُمنع على «غير ذلك» وعلى مجموعةٍ مؤكَّدة كما كان قبل D3؛ وعلى مجموعةٍ لم تُؤكَّد لا مانعَ (كما كان).
    const sup = { protocol: proto({ code: "custom-supervisor-1", origin: "library", status: "approved" }) };
    const wcodes = (r: ReturnType<typeof gate>) => r.log.filter((e) => e.kind === "warning" && e.code.startsWith("library_")).map((e) => e.code);
    same("س.ب٦ج **مسوّدةٌ أو بروتوكولٌ بلا مجموعة لم يطابقه التشخيص ⟵ تنبيهٌ للمجموعة** (§4.jl — كان مانعاً)، بلا موانعَ زائدة",
      [codes(gate(lib(), { ...opus, examConfirm: { exam: other } })), wcodes(gate(lib(), { ...opus, examConfirm: { exam: other } })),
        wcodes(gate(lib(), { ...opus, examConfirm: { exam: v3Ready, acceptedProtocolCodes: ["opus-777"] } })),
        wcodes(gate(lib(), { ...sup, examConfirm: { exam: other } })), wcodes(gate(lib(), { ...sup, examConfirm: { exam: v3Ready } })),
        gate(lib(), { ...sup, examConfirm: { exam: other } }).plan.removed.filter((r) => r.code === "forbidden").length],
      [[], ["library_protocol_group_other"], ["library_protocol_outside_group"], ["library_protocol_group_other"], ["library_protocol_outside_group"], 0]); }
  const dxText = (t: string, ack?: string[]) => gate(lib(), { ...lbp, examConfirm: { exam: { ...v3Ready, ...(ack ? { textSafetyAck: ack } : {}) }, texts: [t] } })
    .blocking.filter((b) => b.code === "exam_text_safety_conflict").map((b) => b.target);
  same("س.ب٧ **النصُّ يخالف ورقةَ السلامة ⟵ مانع** (والإملاءُ العراقيّ «سيوله»، وجوابٌ نصّيّ)، **والنفيُ القريب لا**، **وتأكيدُ الفاحص يرفعه**",
    [dxText("ألم ظهر والمريض على الوارفارين"), dxText("ياخذ دواء سيوله يومياً"), dxText("لا يوجد منظم ضربات ولا سيوله"),
      dxText("على الوارفارين", ["core.anticoagulant"]), dxText("ألم ظهر مزمن")],
    [["core.anticoagulant"], ["core.anticoagulant"], [], [], []]);
  same("س.ب٤ والثانيةُ بلا هذه البوّابات (`examConfirm` غائب)", gate(lib()).blocking.length, 0);
  const askable = new Set(["core.group", "module.condition", "core.diabetes"]);
  const pq = (qs: unknown[], v3 = true) => parseQuestions({ questions: qs }, { askable, v3 });
  same("س.٢ **السؤالُ عن الخانة يُفحص**: ورقةُ السلامة والعمرُ والعلاماتُ لا تُسأل، وما ليس في القائمة يُردّ، والاقتراحُ للمجموعة وحدها",
    [pq([{ id: "a", text_ar: "هل في المنطقة معدن؟ نحتاج الجواب", why_en: "", affects: "exam_field", exam_fields: ["core.metalInField"] }]).ok,
      pq([{ id: "a", text_ar: "كم عمره بالضبط يا ترى؟", why_en: "", affects: "exam_field", exam_fields: ["core.ageYears"] }]).ok,
      pq([{ id: "a", text_ar: "هل عنده علامةُ ذيل الفرس؟", why_en: "", affects: "exam_field", exam_fields: ["redFlags.cauda_equina"] }]).ok,
      pq([{ id: "a", text_ar: "ما وزنُه الآن بالكيلو؟", why_en: "", affects: "exam_field", exam_fields: ["core.weightKg"] }]).ok,
      pq([{ id: "a", text_ar: "هل هي حامل الآن؟ نحتاج الجواب", why_en: "", affects: "exam_field" }]).ok,
      pq([{ id: "a", text_ar: "هل هي حامل الآن؟ نحتاج الجواب", why_en: "", affects: "exam_field" }], false).ok,
      (() => { const r = pq([{ id: "a", text_ar: "ما مجموعةُ التشخيص وحالتُها؟", why_en: "", affects: "exam_field", exam_fields: ["core.group", "module.condition", "core.diabetes"],
        suggestions: [{ field: "core.group", value: "foot_ankle" }, { field: "core.diabetes", value: "no" }, { field: "module.condition", value: "achilles" }, { field: "core.group", value: "nope" }] }]);
        return r.ok ? r.value[0].suggestions : null; })()],
    [false, false, false, false, false, true, [{ field: "core.group", value: "foot_ankle" }, { field: "module.condition", value: "achilles" }]]);
  same("س.٢ج **«غير ذلك» لا يقترحها Bionic AI أبداً** (قرارُ الفاحص وحده)",
    (() => { const r = pq([{ id: "a", text_ar: "ما مجموعةُ التشخيص وحالتُها؟", why_en: "", affects: "exam_field", exam_fields: ["core.group"],
      suggestions: [{ field: "core.group", value: "other" }] }]); return r.ok ? r.value[0].suggestions ?? null : "ERR"; })(), null);
  const typed = [{ id: "g", textAr: "ما المجموعة؟", whyEn: "", affects: "exam_field" as const, examFields: ["core.group", "module.condition"] },
    { id: "h", textAr: "هل يعمل واقفاً؟", whyEn: "", affects: "history" as const }];
  same("س.٢ب **الجوابُ بالقيمة**: كلُّ خانةٍ مسمّاة إلزامية، والزائدُ الذي يفرضه الجوابُ يأتي معه، والنصُّ اختياريّ",
    [(() => { const v = validateAnswers(typed, [{ id: "g", fields: { "core.group": "foot_ankle" } }, { id: "h", answer: "نعم" }]); return v.ok ? null : [v.code, v.missing]; })(),
      (() => { const v = validateAnswers(typed, [{ id: "g", fields: { "core.group": "foot_ankle", "module.condition": "achilles", "module.tendonType": "midportion" } }, { id: "h", answer: "نعم" }]);
        return v.ok ? v.examPatch : null; })(),
      (() => { const v = validateAnswers([{ id: "q", textAr: "حامل؟", whyEn: "", affects: "exam_field" }], [{ id: "q", answer: "لا" }]); return v.ok ? null : v.code; })()],
    [["answer_fields_missing", ["module.condition"]], { "core.group": "foot_ankle", "module.condition": "achilles", "module.tendonType": "midportion" }, "answer_needs_exam_revision"]);

  // ── قرارُ المالك ٢٠٢٦-١٢-٠١ — «بدايةُ الأعراض» غير معروف والتشخيصُ يذكر مدّة: سؤالُها يمرّ مع التناقض وحده، ولا نصَّ في الخطّة يخاطب الفاحص.
  {
    const unkOnset = minimalExamV3({ core: { onsetKind: "unknown", onsetDate: null, diabetes: "no", fasting: "no" } });
    const onsetQ = [{ id: "o", text_ar: "التشخيص يقول «منذ ٦ أشهر» وبداية الأعراض «غير معروف» — متى بدأت تقريباً؟", why_en: "", affects: "exam_field",
      exam_fields: ["core.onsetKind"] }];
    const withAsk = (texts?: string[]) => parseQuestions({ questions: onsetQ }, { askable: new Set(examAskableFields(unkOnset, texts).map((f) => f.key)), v3: true });
    same("ع.٨ **سؤالُ «بداية الأعراض» يمرّ مع التناقض وحده** (وبلا مدّةٍ في النصّ أو بلا نصوصٍ يُردّ كبقيّة ورقة السلامة)",
      [withAsk(["ألم أسفل الظهر منذ ٦ أشهر"]).ok, withAsk(["ألم أسفل الظهر"]).ok, withAsk().ok,
        (() => { const r = withAsk(); return r.ok ? null : r.errors.some((e) => /never asked/.test(e)); })()], [true, false, false, true]);
    const bad = (over: Record<string, unknown>) => { const r = parseSubmittedPlan(lib(over)); return r.ok ? null : r.errors.find((e) => /addresses the examiner/.test(e)) ?? r.errors.join(" | "); };
    same("ع.٩ **نصٌّ في الخطّة يخاطب الفاحصَ يُردّ إلى الكاتب** (الاحتياطاتُ والافتراضاتُ والإنكليزيّ)، ويقول له: اسأل أو اكتبه افتراضاً",
      [/^plan\.precautionsAr addresses the examiner.*alerts_ar.*report_new_finding/.test(bad({ precautions_ar: "تجنّب الشدّ. يُرجى من الفاحص إدخال تاريخ تقريبي للبداية قبل التوقيع" }) ?? ""),
        /^plan\.assumptions\[0\]/.test(bad({ assumptions: ["على الفاحص تحديد بداية الأعراض"] }) ?? ""),
        /^plan\.rationaleEn/.test(bad({ rationale_en: "Please ask the examiner to enter the onset date before signing." }) ?? ""),
        bad({ precautions_ar: "بدايةُ الأعراض غير معروفة في المعاينة — عوملت حادّة: لا شدّ", assumptions: ["UNKNOWN: core.onsetKind — عوملت حادّة", "كما سجّله الفاحص: لا جرح"] })],
      [true, true, true, null]);
    //  §4.iw — **تنبيهاتُ الكاتب**: خمسٌ على الأكثر وكلٌّ سطرٌ قصير — والزائدُ يُردّ إليه بسببه ولا يُقصّ صامتاً، والمكرّرُ مرّة.
    { const pa = (alerts: unknown): string[] => { const r = parseSubmittedPlan(lib({ alerts_ar: alerts })); return r.ok ? r.value.alertsAr ?? [] : r.errors.filter((e) => /alerts_ar/.test(e)).map((e) => e.slice(0, 40)); };
      same("ت.١ **`alerts_ar`**: الصالحُ يُقرأ بلا تكرار، وغائبُه فارغ، والسادسُ والسطرُ الطويل يُردّان بسببهما",
        [pa(["تأكّد من السكر قبل الجلسة الأولى", "تأكّد من السكر قبل الجلسة الأولى", " "]), (() => { const r = parseSubmittedPlan(lib()); return r.ok ? r.value.alertsAr : null; })(),
          pa(["١", "٢", "٣", "٤", "٥", "٦"]).length, pa(["ط".repeat(121)]).length, pa("نصّ").length],
        [["تأكّد من السكر قبل الجلسة الأولى"], [], 1, 1, 1]); }
    //  §4.iw الجزء ٢ — **نصوصُ الكاتب قصيرة**: فوق السقف يُردّ إليه بسببه (بالحدّ المطلوب لا السقف)، وتحته يمرّ، والتعديلُ لا يُحاسَب بنصوصٍ قديمة.
    { const lenErr = (over: Record<string, unknown>, amend: any = null) => { const r = parseSubmittedPlan(lib(over), amend);
        return r.ok ? "ok" : r.errors.filter((e) => /too long/.test(e)).map((e) => e.split(" is ")[0]); };
      same("ت.٢ **النصُّ الطويل يُردّ إلى الكاتب** (السببُ والاحتياطاتُ وسببُ الجهاز وملاحظةُ المرحلة والافتراض)، وما تحت السقف يمرّ، والتعديلُ مستثنى",
        [lenErr({ rationale_ar: "س".repeat(701) }), lenErr({ precautions_ar: "س".repeat(901) }), lenErr({ assumptions: ["س".repeat(351)] }),
          lenErr({ phase_notes: [{ phase: 1, note_ar: "س".repeat(351), note_en: null }] }), lenErr({ rationale_ar: "س".repeat(700), precautions_ar: "س".repeat(900) }),
          lenErr({ rationale_ar: "س".repeat(701) }, { mode: "library", protocolId: lib().protocol_id }),
          (() => { const r = parseSubmittedPlan(lib({ rationale_ar: "س".repeat(701) })); return r.ok ? null : /about 300 characters/.test(r.errors.join(" ")); })()],
        [["rationale_ar"], ["precautions_ar"], ["assumptions[0]"], ["phase_notes[0].note_ar"], "ok", "ok", true]);
      const withDev = lenErr({ devices: [{ device_code: "tecar", use: "core", minutes: 10, every_days: null, times: null, btl_model_id: null, program: null, fallback: [], evidence: null,
        reason_ar: "س".repeat(301), reason_en: "x", continues_after_block: null, reassess_ar: null, visits_from: null, visits_to: null, variant_key: null }] });
      same("ت.٣ **سببُ الجهاز الطويل يُردّ باسم الجهاز**", withDev, ["devices tecar reason_ar"]); }
    //  مراجعةُ Codex على #818 — **كلُّ طلبٍ بصيغة الوجوب يخاطب الفاحص** لا أفعالُ الإدخال وحدها، والوصفُ المحايد يمرّ.
    same("ع.٩ب **«The examiner must review…» و«should reassess…» و«ask the examiner» تُردّ، و«سجّل الفاحص» و«المعالج يعيد التقييم» تمرّ**",
      [bad({ rationale_en: "The examiner must review the MRI before treatment." }), bad({ precautions_en: "The examiner should reassess pain before proceeding." }),
        bad({ goals_en: "Examiner needs to clarify the onset." }), bad({ stop_rules_en: "Ask the examiner about recent surgery." }),
        bad({ rationale_en: "The examiner recorded onset as unknown; treated as acute.", precautions_en: "The therapist should reassess pain weekly.",
          assumptions: ["UNKNOWN: core.onsetKind — the examiner did not record it"] })].map((x) => x === null ? null : /addresses the examiner/.test(x)),
      [true, true, true, true, null]);
    //  مراجعةُ Codex على #820 — الفاحصُ مالكاً لا مخاطَباً يمرّ («request the examiner's notes»)، والمخاطَبُ يبقى مردوداً.
    same("ع.٩د **«Request the examiner's notes» و«examiner’s report» تمرّان، و«ask the examiner to…» يُردّ**",
      [bad({ rationale_en: "Request the examiner's notes from the chart." }), bad({ goals_en: "request the examiner’s report from records" }),
        bad({ precautions_en: "Request the examiners' summary from the file." }),
        /addresses the examiner/.test(bad({ rationale_en: "Ask the examiner to confirm the onset." }) ?? "")], [null, null, null, true]);
    //  مراجعةُ Codex على #818 — **سؤالٌ بالخانتين معاً** (وكيلٌ لم يتبع التعليمة): «منذ الولادة» و«غير معروف» لا تطلبان تاريخاً، والتاريخُ معهما لا يُرسَل؛ و«بتاريخ» تطلبه.
    {
      const both = [{ id: "o", textAr: "متى بدأت؟", whyEn: "", affects: "exam_field" as const, examFields: ["core.onsetKind", "core.onsetDate"] }];
      const va = (f: Record<string, unknown>) => { const v = validateAnswers(both, [{ id: "o", fields: f }]); return v.ok ? v.examPatch : [v.code, v.missing]; };
      same("ع.٩ج **تاريخُ البداية يلزم مع «بتاريخ» وحده** (`askedFieldNotNeeded`)",
        [va({ "core.onsetKind": "congenital" }), va({ "core.onsetKind": "unknown", "core.onsetDate": "2026-06-01" }), va({ "core.onsetKind": "date" }),
          va({ "core.onsetKind": "date", "core.onsetDate": "2026-06-01" }), va({})],
        [{ "core.onsetKind": "congenital" }, { "core.onsetKind": "unknown" }, ["answer_fields_missing", ["core.onsetDate"]],
          { "core.onsetKind": "date", "core.onsetDate": "2026-06-01" }, ["answer_fields_missing", ["core.onsetKind", "core.onsetDate"]]]);
      //  مراجعةُ Codex على #820 — النوعُ في سؤالٍ والتاريخُ في آخر: الحكمُ بأجوبة الجولة كلِّها.
      const split = [{ id: "k", textAr: "نوع البداية؟", whyEn: "", affects: "exam_field" as const, examFields: ["core.onsetKind"] },
        { id: "d", textAr: "تاريخها؟", whyEn: "", affects: "exam_field" as const, examFields: ["core.onsetDate"] }];
      const vs = (k: Record<string, unknown>, d: Record<string, unknown>) => { const v = validateAnswers(split, [{ id: "k", fields: k }, { id: "d", fields: d }]); return v.ok ? v.examPatch : [v.code, v.missing]; };
      same("ع.٩هـ **سؤالان منفصلان**: «منذ الولادة» في الأوّل يُعفي التاريخَ في الثاني، و«بتاريخ» يطلبه",
        [vs({ "core.onsetKind": "congenital" }, {}), vs({ "core.onsetKind": "unknown" }, { "core.onsetDate": "2026-06-01" }), vs({ "core.onsetKind": "date" }, {}),
          vs({ "core.onsetKind": "date" }, { "core.onsetDate": "2026-06-01" })],
        [{ "core.onsetKind": "congenital" }, { "core.onsetKind": "unknown" }, ["answer_fields_missing", ["core.onsetDate"]],
          { "core.onsetKind": "date", "core.onsetDate": "2026-06-01" }]);
    }
    same("ع.١٤ **في المسوّدة جوابُ «بداية الأعراض» في جولةٍ سابقة ينهي السؤال** (ولو بقيت «غير معروف» — لا `fieldSources` في المسوّدة)",
      [onsetAnsweredInQa([{ round: 1, at: "x", byName: null, answers: [{ id: "o", questionAr: "متى؟", affects: "exam_field", answer: "", fields: { "core.onsetKind": "unknown" } }] }]),
        onsetAnsweredInQa([{ round: 1, at: "x", byName: null, answers: [{ id: "d", questionAr: "سكّري؟", affects: "exam_field", answer: "", fields: { "core.diabetes": "no" } }] }]),
        onsetAnsweredInQa([])], [true, false, false]);
  }

  console.log("\n── ل. الخطّةُ من البروتوكول ──");
  same("L.1 **مراحلُ البروتوكول وتمارينُه تُنسخ ولو أرسل النموذجُ غيرَها**، وملاحظاتُه ملاحظات", (() => {
    const r = gate(lib({ phase_notes: [{ phase: 1, note_ar: "ابدأ بلطف", note_en: null }] }));
    return [r.plan.phases.map((p) => [p.nameAr, p.exercises.map((x) => x.exerciseId)]), /Bionic AI: ابدأ بلطف/.test(r.plan.phases[0]?.notes ?? "")]; })(),
    [[["أولى", [1, 2]], ["ثانية", [2]]], true]);
  same("L.1ب ونصٌّ في `phases` بوضع المكتبة يُردّ في المحلّل", parseSubmittedPlan(lib({ phases: [{ name_ar: "x", name_en: "x", session_from: 1, session_to: 2, goals_ar: null, goals_en: null,
    progress_criteria_ar: null, progress_criteria_en: null, education_ar: null, education_en: null, exercises: [] }] })).ok, false);
  same("L.2 النطاقاتُ بنسبة العدد الجديد ومتّصلة", rescalePhaseRanges([{ sessionFrom: 1, sessionTo: 6 }, { sessionFrom: 7, sessionTo: 12 }], 12, 18).map((p) => [p.sessionFrom, p.sessionTo]), [[1, 9], [10, 18]]);
  same("L.3 **التبديلُ بما يطابق وحده**: بديلٌ معتمَد يُطبَّق، وبديلٌ مسوّدة يُتجاهل، وتمرينٌ ليس في المرحلة يُتجاهل", (() => {
    const r = gate(lib({ exercise_changes: [{ phase: 1, from_exercise_id: 1, to_exercise_id: 3, reason_ar: "أسهل" }, { phase: 1, from_exercise_id: 2, to_exercise_id: 4, reason_ar: "x" },
      { phase: 2, from_exercise_id: 1, to_exercise_id: 3, reason_ar: "x" }] }));
    return [r.plan.phases.map((p) => p.exercises.map((x) => x.exerciseId)), codes(r).filter((c) => c.startsWith("exercise_"))]; })(),
    [[[3, 2], [2]], ["exercise_draft", "exercise_draft", "exercise_changed", "exercise_draft_substitute", "exercise_not_in_protocol"]]);
  //  تقريرُ وكيل المتصفّح (الحالة ٣): التحفيزُ ١٥ دقيقة في الجدول و٢٠ في الإعدادات — المدّةُ في الإعدادات بدقائق الخطّة، وسطرٌ يقول ما تغيّر.
  same("DM.1 **مدّةُ الإعدادات بدقائق الخطّة** وسطرٌ «المدّة عُدّلت من 20 إلى 15»، وبلا اختلافٍ لا سطر", (() => {
    const pr = proto({ devices: proto().devices.map((l) => (l.deviceCode === "electro" ? { ...l, params: { frequencyHz: "100", durationMin: "20" } } : l)) });
    const r15 = gate(lib({ devices: [dev("electro", { minutes: 15 })] }), { protocol: pr });
    const r20 = gate(lib({ devices: [dev("electro", { minutes: 20 })] }), { protocol: pr });
    const e = r15.log.find((x) => x.code === "device_minutes_from_plan");
    return [r15.plan.devices[0].protocolParams, e?.kind, e?.reasonAr, r20.plan.devices[0].protocolParams.durationMin, codes(r20).includes("device_minutes_from_plan")]; })(),
    [{ frequencyHz: "100", durationMin: "15" }, "info", "المدّة عُدّلت من 20 إلى 15", "20", false]);
  same("DM.2 `paramsAtPlanMinutes`: المدى يُكتب بالدقائق، والرقمُ الهنديُّ المساوي لا يتغيّر، وبلا خانةٍ أو بلا دقائق كما هو",
    [paramsAtPlanMinutes({ durationMin: "15–20" }, 15), paramsAtPlanMinutes({ durationMin: "١٥" }, 15).from, paramsAtPlanMinutes({ mode: "x" }, 15), paramsAtPlanMinutes({ durationMin: "20" }, null).from],
    [{ params: { durationMin: "15" }, from: "15–20" }, null, { params: { mode: "x" }, from: null }, null]);
  same("DM.3 **غيرُ الرقم الصرف يبقى كما كُتب**: «حسب التحمّل» و«10 لكل منطقة» لا تصيران دقائقَ الخطّة، و«٢٠» تصير",
    [paramsAtPlanMinutes({ durationMin: "حسب التحمّل" }, 15), paramsAtPlanMinutes({ durationMin: "10 لكل منطقة" }, 30), paramsAtPlanMinutes({ durationMin: "٢٠" }, 15).params.durationMin],
    [{ params: { durationMin: "حسب التحمّل" }, from: null }, { params: { durationMin: "10 لكل منطقة" }, from: null }, "15"]);
  //  تقريرُ وكيل المتصفّح (الحالتان ٢ و١٠): توقيتُ المرحلة المنسوخ لا يطابق العددَ والتواتر، و«في الجلسة ١٨» في خطّةٍ من ١٢ زيارة.
  const proto18 = () => proto({ totalSessions: 18, maxTotalSessions: 24, sessionsPerWeek: 6, phases: [
    { ...proto().phases[0], sessionFrom: 1, sessionTo: 6, timeframe: "نحو الأسبوع الأوّل", timeframeEn: "About the first week" },
    { ...proto().phases[1], sessionFrom: 7, sessionTo: 12, timeframe: "نحو الأسبوع الثاني", timeframeEn: "About week 2" },
    { ...proto().phases[1], position: 3, nameAr: "ثالثة", nameEn: "Three", sessionFrom: 13, sessionTo: 18, timeframe: "نحو الأسبوع الثالث", timeframeEn: "About week 3",
      progressCriteria: "في الجلسة ١٨: تمديدٌ واحد بستّ جلسات (حتى ٢٤) إن لم يبلغ الهدف؛ والألمُ حتى ٥ من ١٠", progressCriteriaEn: "At session 18: one extension of six sessions (to 24)" }] });
  const iso = (t: string | null | undefined) => String(t ?? "").replace(/[\u2066\u2069]/g, "");
  //  §4.iv (إعادةُ اختبار وكيل كروم: «تمديد» عند الزيارة ٢٤ في خطّة كتفٍ من ١٦) — كان تنبيهاً لا منعاً فطُبع؛ فصارت الجملةُ تُحذف ويُكتب مكان قاعدة التمديد
  //  سطرٌ محسوب بآخر زيارة، وما سواها في الخانة بحرفه («والألمُ حتى ٥ من ١٠» ليس زيارة).
  same("TF.1 **خطّةٌ من ١٢ زيارة من بروتوكولٍ من ١٨**: «في الجلسة ١٨ … حتى ٢٤» **يُحذف** من المرحلة بالعربية والإنكليزية (سطرٌ في السجلّ لكلٍّ) ويُكتب مكانه "
    + "أنّ التمديدَ يُقرَّر عند الزيارة ١٢ — بلا منعٍ للكاتب، ولا رقمَ زيارةٍ بعد ١٢ يبقى في الخطّة", (() => {
    const r = gate(lib({ dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null } }), { protocol: proto18() });
    const st = r.log.filter((x) => x.code === "stale_visit_reference");
    const p3 = r.plan.phases[2];
    return [st.map((x) => [x.kind, x.target]), r.blocking.some((b) => b.code === "stale_visit_reference"), /الزيارات 18، 24 وآخرُ زيارةٍ في الخطّة 12/.test(st[0]?.reasonAr ?? ""),
      p3.progressCriteria, p3.progressCriteriaEn, r.plan.phases.flatMap((p) => [p.goals, p.progressCriteria, p.progressCriteriaEn, p.education, p.notes]).some((t) => staleVisitNumbers(t, 12).length > 0)]; })(),
    [[["clamped", "phase:3"], ["clamped", "phase:3"]], false, true,
      `والألمُ حتى ٥ من ١٠\n${extensionAtLastVisitText(12, "ar")}`, extensionAtLastVisitText(12, "en"), false]);
  //  §4.iv — نصُّ بروتوكول الكتف المتجمّد الحقيقيّ (المرحلةُ ٣ من ٢٤ زيارة) بعد قصّه إلى ١٦: لا «٢٤» في الخطّة، والمعاييرُ الأخرى بحرفها؛ وبعدد البروتوكول لا يُمسّ.
  const FS3 = "يخرج من البرنامج (أو يُمدَّد مرّةً بمعيار) حين يتحقّق واحدٌ ممّا يلي:\n• SPADI نقص ١٣ نقطةً فأكثر.\n(اقتراح.) وقد يخرج قبل الجلسة ٢٤ إن تحقّق.\n"
    + "وفي الجلسة ٢٤: تمديدٌ واحد بستّ جلسات (حتى ٣٠ — كأطول برنامجٍ مجرَّب: Çelik 2010) إن لم يتحقّق — ولا علامةَ إحالة (Rangan 2015)؛ ولا تمديدَ لمن ثبت بلا تغيّر: يُحال إلى الطبيب، والبرنامجُ المنزليّ يستمرّ.";
  same("TF.1ب **`dropStaleVisitClauses` على نصّ الكتف المتجمّد**: ١٦ ⟵ تُحذف جملتا «٢٤» وتبقى المعاييرُ و«لا تمديدَ لمن ثبت» ويُلحق السطرُ المحسوب مرّةً (والإعادةُ لا تكرّره)؛ "
    + "و٢٤ ⟵ النصُّ بحرفه؛ و«تُطبَّق» حين يقصُر العددُ عن البروتوكول وحده",
    (() => {
      const r16 = dropStaleVisitClauses(FS3, 16);
      return [r16.text, r16.removed.length, r16.extension, dropStaleVisitClauses(r16.text, 16).text === r16.text, dropStaleVisitClauses(FS3, 24).text === FS3,
        [staleCleanupApplies(16, 24), staleCleanupApplies(24, 24), staleCleanupApplies(30, 24), staleCleanupApplies(16, null), staleCleanupApplies(null, 24)]];
    })(),
    ["يخرج من البرنامج (أو يُمدَّد مرّةً بمعيار) حين يتحقّق واحدٌ ممّا يلي:\n• SPADI نقص ١٣ نقطةً فأكثر.\nولا تمديدَ لمن ثبت بلا تغيّر: يُحال إلى الطبيب، والبرنامجُ المنزليّ يستمرّ.\n"
      + extensionAtLastVisitText(16, "ar"), 2, true, true, true, [true, false, false, false, false]]);
  //  §4.iv التكملة (مراجعةُ التحقّق) — **قاعدةُ السلامة والإحالة داخل الخطّة لا تُحذف**: نصُّ المرحلة الثانية من الكتف المتجمّد الحقيقيّ في خطّةٍ من ١٤ زيارة —
  //  «في الجلسة ١٢ … إلى الطبيب … قبل الجلسة ١٦» كانت تُحذف كلُّها (١٦ > ١٤) فتضيع إحالةُ الزيارة ١٢. وقاعدةُ التمديد تُحذف ولو ذكرت إحالة،
  //  و«home sessions 5–10 times a day» تكرارٌ لا زيارة (كانت تحذف جملةَ الهدف الإنكليزية وحدها في الصعر).
  const FS2 = "حين يتحقّق ما يلي: نقصُ الألم.\n(اقتراح.) وفي الجلسة ١٢: لم ينقص ألمُ الحركة نقطتين منذ البداية أو ساءت الحال ⟵ إلى الطبيب (الحقنةُ أو مراجعةُ التشخيص) قبل الجلسة ١٦.";
  const FS2en = "(A proposal.) At session 12: pain on movement not down 2 points from the start, or worsening → to the doctor (injection or a review of the diagnosis) before session 16.";
  const CMT = "Stretching to the end of the range without pain, home sessions 5–10 times a day × 10 (He 2017), head-righting toward the weaker side from two months.";
  const HIP = "ومَن لم يبلغ أيّاً منها في الجلسة ١٦ لا يُمدَّد: يُعاد الفحصُ ويراجع طبيبَ المركز.";
  const EXTDOC = "وفي الجلسة ٢٤: تمديدٌ واحد باثنتي عشرة جلسة (حتى ٣٦) أو تأخّر إذنُ الطبيب للفترات العالية";
  same("TF.1ج **الإحالةُ داخل الخطّة تبقى بحرفها** (١٤ من ٢٤) بالعربية والإنكليزية، و«لا يُمدَّد … طبيبَ المركز» تبقى، و«تمديدٌ واحد … الطبيب» تُحذف بسطرها، "
    + "و«sessions 5–10 times a day» ليست زيارة، و«قد يخرج قبل الجلسة ٢٤» تُحذف (لا زيارةَ داخل الخطّة ولا إحالة)",
    [dropStaleVisitClauses(FS2, 14).text === FS2, dropStaleVisitClauses(FS2en, 14, "en").text === FS2en, dropStaleVisitClauses(HIP, 12).text === HIP,
      dropStaleVisitClauses(EXTDOC, 12).text === extensionAtLastVisitText(12, "ar"), staleVisitNumbers(CMT, 6), dropStaleVisitClauses(CMT, 6, "en").text === CMT,
      dropStaleVisitClauses("وقد يخرج قبل الجلسة ٢٤ إن تحقّق.", 16).text, staleVisitNumbers("At sessions 18 and 30 the measures are repeated.", 12)],
    [true, true, true, true, [], true, null, [18]]);
  same("TF.2 **التوقيتُ يُحسب من النطاق الجديد** (١٢ × ٦ ⟵ 1–4 · 5–8 · 9–12) **قبل نصّ البروتوكول الباقي** («— نحو الأسبوع الأوّل»)", (() => {
    const r = gate(lib({ dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null } }), { protocol: proto18() });
    return r.plan.phases.map((p) => [p.sessionFrom, p.sessionTo, iso(p.timeframe), p.timeframeEn]); })(),
    [[1, 4, "الزيارات 1–4 ≈ الأسبوع 1 بمعدّل 6 في الأسبوع — نحو الأسبوع الأوّل", "Visits 1–4 ≈ week 1 at 6/week — About the first week"],
      [5, 8, "الزيارات 5–8 ≈ الأسبوعان 1–2 بمعدّل 6 في الأسبوع — نحو الأسبوع الثاني", "Visits 5–8 ≈ weeks 1–2 at 6/week — About week 2"],
      [9, 12, "الزيارات 9–12 ≈ الأسبوع 2 بمعدّل 6 في الأسبوع — نحو الأسبوع الثالث", "Visits 9–12 ≈ week 2 at 6/week — About week 3"]]);
  same("TF.3 **والتواترُ وحده يغيّره** (١٨ × ٣)، **والعددُ والتواترُ كالبروتوكول ⟵ النصُّ كما كُتب ولا تنبيه** (التمديدُ بعد آخر زيارة مقصود)", (() => {
    const r3 = gate(lib({ dose: { total_sessions: 18, sessions_per_week: 3, session_minutes: 50, why_en: null } }), { protocol: proto18() });
    const r6 = gate(lib({ dose: { total_sessions: 18, sessions_per_week: 6, session_minutes: 50, why_en: null } }), { protocol: proto18() });
    return [iso(r3.plan.phases[2].timeframe), r6.plan.phases.map((p) => p.timeframe), codes(r6).includes("stale_visit_reference")]; })(),
    ["الزيارات 13–18 ≈ الأسبوعان 5–6 بمعدّل 3 في الأسبوع — نحو الأسبوع الثالث", ["نحو الأسبوع الأوّل", "نحو الأسبوع الثاني", "نحو الأسبوع الثالث"], false]);
  //  مراجعةُ التحقّق: بروتوكولُ الكتل (الكفّةُ المدوّرة ١٧٨) — الزياراتُ غيرُ متّصلة بالأسابيع، فلا أسبوعَ خطّيّاً ونصُّه بحرفه.
  const protoBlocks = () => proto({ totalSessions: 18, maxTotalSessions: 24, sessionsPerWeek: 6, phases: [
    { ...proto().phases[0], sessionFrom: 1, sessionTo: 6, timeframe: "الكتلةُ الأولى — الأسبوعان ١–٢ (المحميّ: حين يأذن الجرّاح)، ثمّ البيتُ حتى الأسبوع ٦ (المحميّ: ٨)",
      timeframeEn: "Block 1 — weeks 1–2 (protected: when the surgeon allows), then home to week 6 (protected: 8)" },
    { ...proto().phases[1], sessionFrom: 7, sessionTo: 18, timeframe: "الكتلةُ الثانية — من الأسبوع ٦ (المحميّ: ٨) يومياً أسبوعين، ثمّ البيتُ حتى الأسبوع ١٢",
      timeframeEn: "Block 2 — from week 6 (protected: 8), daily for two weeks, then home to week 12" }] });
  same("TF.5 **بروتوكولُ الكتل لا يُمحى توقيتُه** (١٢ × ٣ من ١٨ × ٦): «من الأسبوع ٦ (المحميّ: ٨)» و«حين يأذن الجرّاح» بحرفهما بلا «≈ الأسبوع»، **وبأسابيع ما بعد العملية بلا «كتلة» كذلك**", (() => {
    const r = gate(lib({ dose: { total_sessions: 12, sessions_per_week: 3, session_minutes: 50, why_en: null } }), { protocol: protoBlocks() });
    const postOp = restampPhaseTimeframes([{ sessionFrom: 1, sessionTo: 6, timeframe: "الأسابيعُ ١–٤ بعد العملية", timeframeEn: null }], 3);
    return [r.plan.phases.map((p) => [p.sessionFrom, p.sessionTo, p.timeframe, p.timeframeEn]), postOp[0].timeframe]; })(),
    [[[1, 4, protoBlocks().phases[0].timeframe, protoBlocks().phases[0].timeframeEn], [5, 12, protoBlocks().phases[1].timeframe, protoBlocks().phases[1].timeframeEn]],
      "الأسابيعُ ١–٤ بعد العملية"]);
  same("TF.6 **مرحلةٌ بلا نطاق تُبقي نصَّها** (التواترُ وحده تغيّر ولا محسوبَ لها)، **وإعادةُ الحساب لا تكرّر السطر المحسوب**", (() => {
    const pr = proto18();
    pr.phases = pr.phases.map((p) => ({ ...p, sessionFrom: null, sessionTo: null }));
    const r = gate(lib({ dose: { total_sessions: 18, sessions_per_week: 3, session_minutes: 50, why_en: null } }), { protocol: pr });
    const once = restampPhaseTimeframes([{ sessionFrom: 1, sessionTo: 6, timeframe: "نحو الأسبوع الأوّل", timeframeEn: "About the first week" }], 6);
    const twice = restampPhaseTimeframes([{ ...once[0], sessionTo: 9 }], 3);
    return [r.plan.phases.map((p) => p.timeframe), iso(twice[0].timeframe), twice[0].timeframeEn]; })(),
    [["نحو الأسبوع الأوّل", "نحو الأسبوع الثاني", "نحو الأسبوع الثالث"], "الزيارات 1–9 ≈ الأسابيع 1–3 بمعدّل 3 في الأسبوع — نحو الأسبوع الأوّل",
      "Visits 1–9 ≈ weeks 1–3 at 3/week — About the first week"]);
  same("TF.4 **ما ليس رقمَ زيارة لا يُعدّ**: «حتى ٣٠ ثانية» و«حتى ٨٠٪» و«حتى 110°» و«حتى ٥ من ١٠» و«حتى ١٠–١٥ دقيقة» — وأمّا «الجلسات ١٣–١٨» و«(to 30)» و«حتى ٢٤)» فنعم",
    [staleVisitNumbers("ثبات حتى ٣٠ ثانية، وشدّةٌ حتى ٨٠٪، والثني حتى 110°، والألمُ حتى ٥ من ١٠، والمدّةُ حتى ١٠–١٥ دقيقة، وحتى 0.5 كغم", 12),
      staleVisitNumbers("الجلساتُ ١٣–١٨ للتقوية (حتى ٢٤). Sessions 7-20; one extension (to 30)", 12)],
    [[], [13, 18, 20, 24, 30]]);
  same("TF.4ب **مدّةُ الجلسة ونسبتُها ليست رقمَ زيارة**: «جلسة 45 دقيقة» و«جلسة ٥٠ دقيقة» و«الجلسات 92٪» — و«في الجلسة ١٨ من الخطّة» رقمُ زيارة",
    [staleVisitNumbers("جلسة 45 دقيقة، وجلسة ٥٠ دقيقة، ونجحت الجلسات 92٪", 12), staleVisitNumbers("في الجلسة ١٨ من الخطّة", 12)], [[], [18]]);
  same("G.12c **الثباتُ صفر ⟵ فارغ**، والجرعةُ بقيود القاعدة", (() => {
    const r = gate(oolPlan({ phases: [phase([{ exercise_id: 1, proposed_key: null, sets: 20, reps: 0, hold_seconds: 0, rest_seconds: 900, dose_note_ar: null, dose_note_en: null, why_en: null }])] }), { protocol: null });
    const x = r.plan.phases[0].exercises[0]; return [x.sets, x.reps, x.holdSeconds, x.restSeconds]; })(), [10, 1, null, 600]);
  //  مراجعةُ Codex على #872: **قرارُ الجرعة لبطاقةٍ مقترحة بمفتاحها** — كان يُشترط رقمُ البطاقة فيبقى المقترحُ بلا قرارٍ ويُحجب الاعتماد.
  same("G.12d **قرارُ جرعة البطاقة المقترحة بمفتاحها يُطبَّق**، وبالرقم كما كان، ورقمٌ ومفتاحٌ معاً أو لا شيء ⟵ خطأُ تحليل", (() => {
    const doseOf = (target: Record<string, unknown>) => ({ phase: 1, ...target, sets: 2, reps: 10, hold_seconds: null, rest_seconds: null, visit_note_ar: null,
      home: { times_per_day: 2, days_per_week: 7, note_ar: null } });
    const prop = (key: string) => ({ exercise_id: null, proposed_key: key, sets: 2, reps: 10, hold_seconds: null, rest_seconds: null, dose_note_ar: "مرّتان يومياً", dose_note_en: null, why_en: null });
    const plan = (doses: unknown[]) => oolPlan({ phases: [phase([exRow(1), prop("new0"), prop("new1")])],
      proposed_cards: [card({ key: "new0", name_en: "Zero" }), card({ key: "new1" })], exercise_doses: doses });
    const r = gate(plan([doseOf({ proposed_key: "new1" }), doseOf({ exercise_id: 1 })]), { protocol: null });
    const byKey = r.plan.phases[0].exercises.find((x) => x.proposedKey === "new1");
    const other = r.plan.phases[0].exercises.find((x) => x.proposedKey === "new0");
    const byId = r.plan.phases[0].exercises.find((x) => x.exerciseId === 1);
    const bad = [parseSubmittedPlan(plan([doseOf({ exercise_id: 1, proposed_key: "new1" })])), parseSubmittedPlan(plan([doseOf({})]))].map((p) => p.ok);
    return [byKey?.doseStructured, byKey?.home?.timesPerDay, byKey?.doseNote ?? null, Boolean(other?.doseStructured), byId?.doseStructured, codes(r).includes("exercise_dose_unmatched"), bad,
      parseExerciseDose({ phase: 1, proposed_key: "new1", home: null }).ok];
  })(), [true, 2, null, false, true, false, [false, false], true]);
  //  مراجعةُ Codex على #872: **أوّلُ رمز** عند أوّل دلتا محتوى — لا عند `message_start` الذي يصل قبل أيّ رمز.
  same("G.12e **زمنُ أوّل رمز عند أوّل دلتا محتوى**، مرّةً واحدة", (() => {
    const seen: string[] = []; let fired = 0; const on = firstDeltaListener(() => { fired++; });
    for (const type of ["message_start", "content_block_start", "content_block_delta", "content_block_delta", "message_stop"]) { on({ type }); seen.push(`${type}:${fired}`); }
    return seen; })(), ["message_start:0", "content_block_start:0", "content_block_delta:1", "content_block_delta:1", "message_stop:1"]);
  same("G.12 خارج المكتبة: التمرينُ المؤرشف أو الغائب يُحذف", (() => {
    const r = gate(oolPlan({ phases: [phase([exRow(5), exRow(99)])] }), { protocol: null }); return codes(r).filter((c) => c === "exercise_archived" || c === "exercise_missing"); })(),
    ["exercise_archived", "exercise_missing"]);
  same("G.13 **مصدرٌ لم يُفتح ⟵ مانع** (بحثٌ وحده أو مخترَع)، وبعد التطبيع يمرّ، وبلا مصادر مانع", [
    gate(oolPlan({ sources: [{ title: "n", url: NICE, org: null, year: null, used_for: null }] }), { protocol: null }).blocking.map((b) => b.code),
    gate(oolPlan({ sources: [{ title: "n", url: "https://invented.example/x", org: null, year: null, used_for: null }] }), { protocol: null }).blocking.map((b) => b.code),
    gate(oolPlan({ sources: [{ title: "g", url: "HTTPS://Example.org/guide/?utm_source=x#top", org: null, year: null, used_for: null }] }), { protocol: null }).blocking.map((b) => b.code),
    gate(oolPlan({ sources: [] }), { protocol: null }).blocking.map((b) => b.code)],
    [["source_not_fetched"], ["source_not_fetched"], [], ["sources_missing"]]);
  same("G.13٢ §4.jk — **وفي الجولة الأخيرة بلا مصادر تنبيهٌ لا منع** (قاعدةُ المالك «التنبيه بدل الحظر»)", (() => {
    const r = gate(oolPlan({ sources: [] }), { protocol: null, final: true });
    return [r.blocking.map((b) => b.code), r.log.filter((e) => e.kind === "warning").map((e) => e.code).includes("sources_missing")]; })(),
    [[], true]);
  same("G.13a بوضع المكتبة: المصدرُ الذي لم يظهر يسقط ولا يمنع", (() => { const r = gate(lib({ sources: [{ title: "n", url: NICE, org: null, year: null, used_for: null },
    { title: "x", url: "https://x.example", org: null, year: null, used_for: null }] })); return [r.plan.sources.map((s) => s.url), r.blocking.length]; })(), [[NICE], 0]);
  //  §4.ix — **مسوّدةُ Bionic AI لم تعد مانعة** (تدخل المكتبةَ ويُبنى عليها): تُكتب بتنبيهٍ أوّلَ الخطّة؛ والمؤرشفُ مانعٌ كما كان.
  same("G.13b بروتوكولٌ مؤرشف ⟵ مانعٌ في الجولات (يُعاد إلى الكاتب) وتنبيهٌ في الأخيرة (§4.jk)، ومسوّدةُ Bionic AI ⟵ لا مانع وتنبيهٌ أوّلَ الخطّة وسطرٌ في السجلّ (§4.ix)", [gate(lib(), { protocol: proto({ isArchived: true }) }).blocking.map((b) => b.code),
    (() => { const r = gate(lib(), { protocol: proto({ origin: "opus", status: "draft" }) });
      return [r.blocking.map((b) => b.code), r.plan.alerts?.[0], r.log.filter((e) => e.code === "protocol_unapproved").map((e) => e.kind)]; })()],
    [["protocol_archived"], [[], "البروتوكولُ اقترحه Bionic AI من حالةٍ سابقة ولم يعتمده المشرفُ بعد — راجِعه قبل الاعتماد", ["warning"]]]);
  same("G.13b٢ §4.jk — **المؤرشفُ في الجولة الأخيرة تنبيهٌ والخطّةُ تُكتب**، والمحذوفُ مانعٌ في كلّ جولة", (() => {
    const r = gate(lib(), { protocol: proto({ isArchived: true }), final: true });
    const m = gate(lib(), { protocol: null, final: true });
    return [r.blocking.map((b) => b.code), r.log.find((e) => e.code === "protocol_archived")?.kind, r.plan.devices.length > 0, m.blocking.map((b) => b.code)]; })(),
    [[], "warning", true, ["protocol_missing"]]);
  same("G.13c **مسوّدةُ المكتبة سطرٌ في السجلّ بلا تنبيهٍ ظاهر (التبسيط)، والمعتمَدُ بلا شيء** (§4.ix)", [gate(lib(), { protocol: proto({ status: "draft" }) }).plan.alerts?.[0] ?? null,
    gate(lib(), { protocol: proto({ status: "draft" }) }).log.filter((e) => e.code === "protocol_unapproved").map((e) => e.kind),
    (gate(lib(), { protocol: proto() }).plan.alerts ?? []).some((a) => /المشرف/.test(a))],
    [null, ["warning"], false]);
  //  §4.ix (المراجعة) — G13g: مسوّدةُ Bionic AI لحالةٍ بعد عملية على مريضٍ لا تسجّل معاينتُه العمليةَ ⟵ مانع؛ وتسجّلها ⟵ يمرّ؛ ومسوّدةُ المكتبة لا شأنَ لها.
  same("G.13g **مسوّدةُ Bionic AI لحالةٍ بعد عملية بلا العملية في المعاينة ⟵ مانع** (القيودُ الافتراضية لا تتبع رمزَها)", [
    gate(lib(), { protocol: proto({ origin: "opus", status: "draft", sourcePostOp: ["tka"] }), examPostOp: [] }).blocking.map((b) => b.code),
    gate(lib(), { protocol: proto({ origin: "opus", status: "draft", sourcePostOp: ["tka"] }), examPostOp: ["tka"] }).blocking.map((b) => b.code),
    gate(lib(), { protocol: proto({ origin: "opus", status: "draft" }), examPostOp: [] }).blocking.map((b) => b.code)],
    [["protocol_postop_unrecorded"], [], []]);
  same("G.13d **نوعُ البطاقة ومنطقتُها وفئةُ البروتوكول من القوائم**", gate(oolPlan({ proposed_cards: [card({ kind: "yoga" })], library_protocol: lp({ category: "spa" }) }), { protocol: null })
    .blocking.map((b) => b.code).sort(), ["card_enum_invalid", "protocol_enum_invalid"]);
  same("G.13e البديلُ الذي ليس في المكتبة يسقط", codes(gate(lib({ alternatives: [{ protocol_id: 999, why_not_ar: "x" }] }))).includes("alternative_unknown"), true);
  same("G.13f **نصُّ البروتوكول العامّ لا يحمل اسمَ المريض**", gate(oolPlan({ library_protocol: lp({ summary_ar: "خطّة علي حسين للظهر" }) }), { protocol: null }).blocking.map((b) => b.code),
    ["generic_text_identifier"]);
  same("G.14 **بلا جهازٍ ولا تمرين ⟵ مانع**", gate(oolPlan({ devices: [], phases: [phase([])] }), { protocol: null }).blocking.map((b) => b.code).includes("empty_plan"), true);

  console.log("\n── ب. المحلّلاتُ والمخطّطات ──");
  same("P.1 أسئلةٌ ١–٥ بنصٍّ عربيّ وبـ`affects`", [parseQuestions({ questions: [] }).ok, parseQuestions({ questions: [{ id: "a", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "x", affects: "history" }] }).ok,
    parseQuestions({ questions: [{ id: "a", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "x", affects: "other" }] }).ok], [false, true, false]);
  same("P.2 الرفضُ والاكتشافُ والمراجعة", [parseDecline({ reason_ar: "إحالة عاجلة أولاً" }, "writer").ok, parseNewFinding({ kind: "red_flag", text_ar: "ألمٌ ليليّ" }).ok,
    parseReview({ verdict: "revise", issues: [] }).ok], [true, true, false]);
  same("P.3 **سؤالُ خانة المعاينة لا يُجاب نصّاً**، والناقصُ يُردّ", [validateAnswers([{ id: "a", textAr: "x", whyEn: "", affects: "exam_field" }], [{ id: "a", answer: "نعم" }]),
    validateAnswers([{ id: "a", textAr: "x", whyEn: "", affects: "history" }], [])].map((r) => (r as any).code ?? "ok"), ["answer_needs_exam_revision", "answers_incomplete"]);
  const schemaKeys = (s: any): string[] => {
    const bad: string[] = [];
    const walk = (n: any, p: string) => {
      if (!n || typeof n !== "object") return;
      for (const k of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern"]) if (k in n) bad.push(`${p}.${k}`);
      if (n.type === "object") {
        if (n.additionalProperties !== false) bad.push(`${p}:additionalProperties`);
        if (JSON.stringify([...(n.required ?? [])].sort()) !== JSON.stringify(Object.keys(n.properties ?? {}).sort())) bad.push(`${p}:required`);
      }
      for (const [k, v] of Object.entries(n)) if (v && typeof v === "object") walk(v, `${p}.${k}`);
    };
    walk(s, "$"); return bad;
  };
  same("T.1 **المخطّطاتُ بلا حدودٍ على السلك**، وكلُّ كائنٍ مغلق ومفاتيحُه كلُّها مطلوبة، و`strict` ثابتٌ واحد، و`web_fetch` بلا استشهادات",
    [schemaKeys(SUBMIT_PLAN_SCHEMA), schemaKeys(SUBMIT_REVIEW_SCHEMA), schemaKeys(ASK_QUESTIONS_SCHEMA), STRICT_TOOLS,
      TOOLS.writer.every((t: any) => t.type ? true : (t.strict === true) === STRICT_TOOLS), (TOOLS.writer.find((t: any) => t.name === "web_fetch") as any)?.citations ?? null,
      TOOLS.writer.map((t: any) => t.name)],
    //  §4.iw — لا `ask_questions` في أدوات الكاتب.
    [[], [], [], false, true, null, ["get_protocol", "search_exercises", "get_exercises", "decline_plan", "report_new_finding", "submit_plan", "web_search", "web_fetch"]]);

  console.log("\n── ر. الخصوصية ──");
  same("R.1 **اسمٌ واحد لا يطابق** («على الركبة» مع مريضٍ اسمه علي حسين)، والاسمان معاً يطابقان", [findAuthoredLeaks("ضع الكمّادة على الركبة وحسن الوضعية", ids0),
    findAuthoredLeaks("المريض علي حسين", ids0), findAuthoredLeaks("علي حسين كاظم", ids0).includes("full_name")], [[], ["name_pair"], true]);
  same("R.2 **رقمُ PMID وDOI يبقيان**، وهاتفُ المريض بأيّ شكلٍ يُكشف", [findAuthoredLeaks("PMID 12345678 doi:10.1016/j.pain.2020.07.001", ids0),
    findAuthoredLeaks("+964 773 123 4567", ids0), findAuthoredLeaks("٠٧٧٣١٢٣٤٥٦٧", ids0), findAuthoredLeaks("bc-1234", ids0)], [[], ["digits"], ["digits"], ["patient_code", "digits"]]);
  same("R.3 **التنقيةُ**: الاسمُ الكامل والاثنان والهاتفُ والرمزُ والأرقامُ العربية", redactAuthoredText("عليّ حسين يشكو، هاتفه ٠٧٧٣١٢٣٤٥٦٧ والرمز BC-1234، ويستعمل على عصا", ids0),
    "[REDACTED] يشكو، هاتفه [REDACTED] والرمز [REDACTED]، ويستعمل على عصا");
  same("R.5 **استعلامُ بحثٍ باسم المريض لاتينيّاً يُكشف**", [findQueryLeaks("hussein ali low back", patientIdentifierSet({ name: "حسين علي" })), findQueryLeaks("ali low back pain", ids0)],
    [["latin_name"], []]);
  {
    //  تقريرُ وكيل المتصفّح (الحالتان ٦ و١٢): اسمٌ تجريبيّ فيه «Bionic AI» ورقمٌ يُجمع من أرقامٍ منفصلة كانا يوقفان الوظيفة.
    const { GATE_REASONS } = await import("@shared/physio_agent_gates");
    const idsB = patientIdentifierSet({ name: "تجربة Bionic AI — مفصل6", phones: ["07700000106"] });
    const gateTexts = Object.values(GATE_REASONS as Record<string, unknown>).filter((v): v is string => typeof v === "string");
    same("R.8 **كلماتُ النظام لا تصنع هويّة**: أسبابُ البوّابات وملاحظةُ «Bionic AI: …» بلا تسرّب، و«محمد علي» يُكشف",
      [idsB.namePairs, gateTexts.length > 0, gateTexts.filter((t) => findAuthoredLeaks(t, idsB).length > 0), findAuthoredLeaks("Bionic AI: تمرينٌ للمرحلة", idsB),
        findAuthoredLeaks("bionic ai", idsB), findAuthoredLeaks("راجعه محمد علي أمس", patientIdentifierSet({ name: "محمد علي حسن" })),
        findAuthoredLeaks("تجربة Bionic AI — مفصل6", idsB)],
      [[], true, [], [], [], ["name_pair"], ["full_name"]]);
    same("R.9 **أرقامٌ منفصلة لا تُجمع هاتفاً**، والهاتفُ بفواصله أو بـ+964 أو متّصلاً يُكشف ويُنقّى",
      [findAuthoredLeaks(JSON.stringify({ sets: [7, 0, 0, 0, 0, 0, 106] }), idsB), findAuthoredLeaks("7, 0, 0, 0, 0, 0, 106", idsB),
        findAuthoredLeaks("0770 000 0106", idsB), findAuthoredLeaks("+964 770 000 0106", idsB), findAuthoredLeaks("07700000106", idsB),
        redactAuthoredText("هاتفه 0770 000 0106 والجرعة [7, 0, 0, 0, 0, 0, 106]", idsB)],
      [[], [], ["digits"], ["digits"], ["digits"], "هاتفه [REDACTED] والجرعة [7, 0, 0, 0, 0, 0, 106]"]);
    //  **الكشفُ يفشل مغلقاً** (مراجعةُ المرحلة): فواصلُ أطول وصيغٌ أخرى للهاتف تُكشف، والمنفصلُ بفواصل القوائم لا يُجمع.
    const idsP = patientIdentifierSet({ name: "مريض", phones: ["07701234567"] });
    same("R.9b **صيغُ الهاتف الأخرى تُكشف** (« - » · +9640… · / · _ · رقمٌ ملاصق)، و+9640… يُنقّى كلُّه، والجرعةُ المنفصلة لا تُكشف",
      [findAuthoredLeaks("0770 - 123 - 4567", idsP), findAuthoredLeaks("+96407701234567", idsP), findAuthoredLeaks("0770/123/4567", idsP),
        findAuthoredLeaks("0770_123_4567", idsP), findAuthoredLeaks("07701234567٥", idsP),
        redactAuthoredText("هاتفه +96407701234567 اليوم", idsP),
        findAuthoredLeaks(JSON.stringify({ sets: [7, 0, 0, 0, 0, 0, 106] }), idsB), findAuthoredLeaks("7, 0, 0, 0, 0, 0, 106", idsB)],
      [["digits"], ["digits"], ["digits"], ["digits"], ["digits"], "هاتفه [REDACTED] اليوم", [], []]);
  }
  {
    //  **الحارسُ الأخير قبل الإرسال** (`callModel`): نصٌّ كتبه الخادمُ (نتيجةُ أداة) فيه اسمُ المريض ⟵ `identifier_leak` ولا نداءَ للنموذج.
    const { callModel } = await import("./physio_agent/model");
    resetModel();
    let code: string | null = null;
    try {
      await callModel({ role: "writer", signal: new AbortController().signal, body: { model: "claude-opus-5-5", max_tokens: 16,
        messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_x", content: "المريض علي حسين كاظم" }] }] } as any }, ids0);
    } catch (e: any) { code = e?.code ?? String(e); }
    same("R.8 **الحارسُ الأخير**: اسمُ المريض في نتيجة أداةٍ يوقف الطلبَ قبل النموذج", [code, calls.length], ["identifier_leak", 0]);
    resetModel();
  }

  console.log("\n── ك. الكتالوج والرؤية ──");
  same("C.1 **الكتالوج**: رموزُ أجهزةٍ حقيقية، والحدُّ الأدنى دون الأعلى، والبرامجُ فارغة، ولكلّ نطاقٍ مصدر، والموجاتُ موديلان",
    [BTL_MODELS.every((m) => ["shockwaves", "laser", "megnatik", "tecar", "electro", "ultrasound", "traction", "robotik", "wax", "hot_pack"].includes(m.deviceCode)),
      BTL_MODELS.every((m) => m.params.every((p) => p.min < p.max && p.source.length > 5)), BTL_MODELS.every((m) => m.programs.length === 0),
      BTL_MODELS.filter((m) => m.deviceCode === "shockwaves").map((m) => m.variant), NO_MODEL_DEVICE_CODES.includes("needle")],
    [true, true, true, ["radial", "focused"], true]);
  const specS = { role: "physio_specialist", roles: ["physio_specialist"], isAdmin: false, permissions: {} } as any;
  const supS = { role: "branch_manager", roles: ["branch_manager"], isAdmin: false, permissions: { canSupervisePhysio: true } } as any;
  same("V.1 **خطّةُ Bionic AI المنتظرة**: كاملةٌ للمعتمِد، وسطرٌ لغيره بلا تنفيذ، والمعتمَدةُ عاديّة", [planAccessFor(supS, { origin: "opus", status: "pending" }),
    planAccessFor(specS, { origin: "opus", status: "pending" }), planAccessFor(specS, { origin: "opus", status: "approved" }),
    Object.keys(opusPlanStub({ id: 1, patientId: 2, status: "pending", createdAt: null })).sort(), opusPlanStub({ id: 1, patientId: 2, status: "pending", createdAt: null }).titleAr],
    ["full", "stub", "full", ["createdAt", "id", "origin", "patientId", "status", "stub", "titleAr"], OPUS_AWAITING_LABEL]);
  same("D.1 حارسُ انحراف قيود الإنتاج", productionChecksDrift(), []);

  // ══ النقاطُ الحقيقية والعامل ═════════════════════════════════════════════════════════════════════════
  await applyProductionChecks(pool);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع وكيل Bionic AI'), ($2, 'فرع Bionic AI المغلق')`, [B1, B3]);
  await q(`UPDATE branches SET temporarily_closed = true WHERE id = $1`, [B3]);
  const users: [number, string, Record<string, unknown>][] = [[ADMIN, "admin", {}], [SUP, "branch_manager", { can_supervise_physio: true }],
    [SPEC, "physio_specialist", {}], [SPEC2, "physio_specialist", {}], [TECH, "therapist", {}]];
  for (const [id, role, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `opus-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  //  §4.hf — **مَن يستعمل Bionic AI بلا اعتماد** صار مفتاحاً لكلّ مستخدم (والمسؤولُ بسلطته): هذه الحزمةُ تختبر الوكيلَ لا الإذن، فمستخدموها
  //  يحملونه؛ وطلبُ الاعتماد ورفضُ مَن لا يحمله في `test:physio-ai-access`.
  await q(`UPDATE system_users SET can_use_bionic_ai = true WHERE id = ANY($1::int[])`, [[ADMIN, SUP, SPEC, SPEC2, TECH]]);
  for (const u of [ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_plan_ready') ON CONFLICT DO NOTHING`, [u]);
  //  §4.iy — «بروتوكولٌ جديد من Bionic AI في المكتبة» للمعتمِدَين (يزرعه ترحيلُ ٢٣٨ لمن كان قبله؛ المستخدمون هنا بعده).
  for (const u of [ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_protocol_saved') ON CONFLICT DO NOTHING`, [u]);
  for (const u of [SPEC, SPEC2, ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_questions') ON CONFLICT DO NOTHING`, [u]);
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "shockwaves", "ultrasound", "tecar", "exercise", "megnatik"]) {
    for (const b of [B1, B3]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], b]);
  }
  //  بروتوكولٌ للاختبار بمرحلتين وبطاقات.
  const ex = async (code: string, status: string) => Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status) VALUES ($1, $1, $1, 'strength', 'lumbar', $2) RETURNING id`,
    [`TEST-OPUS-${code}`, status]))[0].id);
  const EX1 = await ex("A", "approved"), EX2 = await ex("B", "approved"), EX3 = await ex("C", "approved");
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ('TEST-OPUS-LIB', 'بروتوكول اختبار Bionic AI', 'Bionic AI test protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50) RETURNING id`))[0].id);
  for (const [code, use, ev, params, ed, t] of [["electro", "core", "recommended", {}, null, null], ["shockwaves", "adjunct", "optional", { mode: "radial", pressureBar: "2.5", frequencyHz: "8", impulses: "2000" }, 7, 3],
    ["ultrasound", "not_used", "not_recommended", {}, null, null], ["laser", "core", "optional", {}, null, null]] as const) {
    await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use, every_days, times) VALUES ($1, $2, $3, 20, $4::jsonb, $5, $6, $7)`,
      [P, devId[code], ev, JSON.stringify(params), use, ed, t]);
  }
  for (const [pos, from, to, exs] of [[1, 1, 6, [EX1, EX2]], [2, 7, 12, [EX2]]] as const) {
    const ph = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [P, pos, `مرحلة ${pos}`, `Phase ${pos}`, from, to]))[0].id);
    for (const [i, e] of exs.entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps, hold_seconds) VALUES ($1, $2, $3, 2, 10, 5)`, [ph, e, i]);
  }
  const sess = (id: number, role: string, perms: Record<string, unknown> = {}) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: B1,
    accessibleBranches: [B1], isAdmin: role === "admin", permissions: { canViewPatients: true, ...perms } });
  const S = { admin: sess(ADMIN, "admin"), sup: sess(SUP, "branch_manager", { canSupervisePhysio: true }), spec: sess(SPEC, "physio_specialist"),
    spec2: sess(SPEC2, "physio_specialist"), tech: sess(TECH, "therapist") };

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
  async function patient(name: string, branch = B1) {
    seq += 1;
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight, medical_condition, branch_id, is_physiotherapy, total_cost,
        patient_classification, governorate, address, injury_cause, injury_date, presenting_complaint)
      VALUES ($1, $2, 'من شخص آخر', $3, '46', '172', '88', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'الجلوس', '2026-05-01', 'ألم الظهر') RETURNING id`,
      [`${name} ${MARK}`, `0771${String(3000000 + seq * 7919).slice(0, 7)}`, MARK, branch]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  const examBody = (over: Record<string, unknown> = {}) => ({ idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "", plan: "",
    notes: "ملاحظة الفاحص", diagnosis: "ألم أسفل الظهر المزمن", prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment: completeExamV2(), ...over });
  //  `seed-request`: «ضغط الفاحصُ الزرّ ثمّ ألغى النظامُ وظيفتَه» (`gate_closed` — ليس تشغيلاً) — فالمصالِحُ يكمل طلباً صريحاً (§4.he)؛ وهي خارجَ ما يُعدّ هنا.
  const jobsOf = async (pid: number) => q(`SELECT * FROM physio_agent_jobs WHERE patient_id = $1 AND exam_fingerprint <> 'seed-request' ORDER BY id`, [pid]);
  //  §4.hf (المراجعة) — والطلبُ الصريح يحمل إذنَه (`ai_auth_user_id` — الأخصائيُّ يحمل المفتاح هنا)، فالمصالِحُ يرثه؛ وطلبٌ بلا إذنٍ مسجَّل لا يُورَث.
  const requestedBefore = async (pid: number, examId: number, branch = B1) => q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, trigger, exam_fingerprint,
      status, error_code, error, cancel_reason, finished_at, requested_by, requested_by_name, ai_auth_user_id)
      VALUES ($1, $2, $3, 'manual', 'seed-request', 'cancelled', 'gate_closed', 'أُغلقت', 'gate_closed', now(), $4, 'أخصائيّ', $4)`, [pid, examId, branch, SPEC]);
  const waitJobs = async (pid: number, n: number) => { for (let i = 0; i < 60; i++) { if ((await jobsOf(pid)).length >= n) break; await wait(50); } return jobsOf(pid); };
  //  §4.iw — **الأسئلةُ تقاعدت** (قرارُ المالك ٢٠٢٦-١٢-٠٥): لا يسأل Bionic AI بعد اليوم. وظيفةٌ تركها العاملُ القديم «تنتظر الأجوبة» يومَ النشر
  //  تبقى تُجاب بمسارها (والجوابُ يُكتب في المعاينة) — فهذه الحالةُ تُوضع كما تركها العاملُ القديم ليُختبر مسارُ الأجوبة لها.
  const park0 = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now()
    WHERE status IN ('queued','needs_answers') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);
  const legacyAsk = async (pid: number, raw: { questions: any[] }) => {
    const qs = raw.questions.map((x: any) => ({ id: x.id, textAr: x.text_ar, whyEn: x.why_en ?? "", affects: x.affects,
      ...(x.exam_fields ? { examFields: x.exam_fields } : {}), ...(x.suggestions ? { suggestions: x.suggestions } : {}) }));
    const j = (await q(`SELECT id FROM physio_agent_jobs WHERE patient_id = $1 AND status IN ('queued','needs_answers') ORDER BY id DESC LIMIT 1`, [pid]))[0];
    await q(`UPDATE physio_agent_jobs SET status = 'needs_answers', stage = 'questions', questions = $2::jsonb, locked_by = NULL, locked_at = NULL, updated_at = now()
      WHERE id = $1`, [j.id, JSON.stringify(qs)]);
  };
  //  §4.he — تحديثُ المالك ٢٠٢٦-١١-٢٩: **لا وظيفةَ تلقائية بعد التوقيع** — الفاحصُ يضغط «اطلب خطّة من Bionic AI» (`ask`، افتراضاً كما يفعل في كلّ سيناريو هنا).
  //  وردُّ الزرّ لا يُشترط (العلامةُ الحمراء غيرُ المعتمَدة تردّه ٤٠٩ كما ينبغي).
  async function sign(pid: number, over: Record<string, unknown> = {}, s = S.spec, ask = true) {
    const r = await call("POST", `/api/medical/patients/${pid}/exams`, s, examBody(over));
    if (r.status !== 200) throw new Error(`sign failed ${r.status} ${JSON.stringify(r.json)}`);
    if (ask) await call("POST", `/api/physio/exams/${r.json.id}/opus-plan`, s, {});
    return Number(r.json.id);
  }
  const libFor = (over: Record<string, unknown> = {}) => lib({ protocol_id: P, devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })],
    sources: [{ title: "NICE", url: NICE, org: "NICE", year: 2016, used_for: "x" }], ...over });
  const planOfJob = async (jobId: number) => (await q(`SELECT * FROM physio_plans WHERE agent_job_id = $1`, [jobId]))[0] ?? null;
  const maxOutbox = async () => Number((await q(`SELECT COALESCE(max(id),0) AS m FROM staff_notification_outbox`))[0].m);
  const outbox = async (event: string, since: number) => q(`SELECT target_user_ids, text FROM staff_notification_outbox WHERE event_type = $1 AND id > $2 ORDER BY id`, [event, since]);
  const writerCalls = () => calls.filter((c) => c.role === "writer");
  //  §4.hb — الاعتمادُ لما قرأه المعتمِد: رقمُ الوظيفة وبصمةُ الاقتراح من «الخطّة المقترحة».
  const approveBody = async (planId: number, acknowledgedIssueIds: string[], s: string) => {
    const pr = (await call("GET", `/api/physio/plans/${planId}/opus-proposal`, s)).json;
    return { fromProposal: true, acknowledgedIssueIds, agentJobId: pr?.agentJobId, proposalHash: pr?.proposalHash };
  };

  try {
    console.log("\n── م. الترحيل ──");
    //  ٢٢٠ (§4.hz) — `ck_paj_fast_eval`: يُطبَّق هنا فلا يتوقّف العددُ على قالب الاختبار.
    const { sql: m220 } = await import("./migrations/220_physio_agent_fast_path");
    await pool.query(m220);
    const cks = (await q(`SELECT conname FROM pg_constraint WHERE conname LIKE 'ck_paj_%' OR conname IN ('ck_pp_origin','ck_pp_opus_only','ck_pp_sources_array','ck_pprot_max_total','ck_pprot_origin','ck_pefr_forbidden_array') ORDER BY 1`)).map((r) => r.conname);
    same("M.1 القيودُ مكتوبة (١٩٩ و٢٠٠: `ck_paj_trigger` صار `ck_paj_trigger_v2`، وستّةٌ لوظيفة «تعديل» — §4.hb؛ و٢٠٢: `ck_paj_trigger_v3` وأربعةٌ لوظيفة المسوّدة، و`ck_paj_kind` صار `ck_paj_kind_v2` ومعه `ck_paj_eval` و`ck_paj_cost` — §4.he؛ و٢٠٣: `ck_paj_cost_by_month`؛ و٢٠٥: `ck_paj_cost_by_day`؛ و٢٢٠: `ck_paj_fast_eval`)", cks.length, 31);
    same("M.3 السقفُ مزروعٌ لكلّ بروتوكولٍ في المكتبة", Number((await q(`SELECT count(*) FROM physio_protocols WHERE max_total_sessions IS NULL AND code <> 'TEST-OPUS-LIB' AND code NOT LIKE 'opus-%'`))[0].count), 0);
    same("E.22 **العاملُ لا يبدأ في الاختبار**", workerStartedForTest(), false);
    const { sql: m199 } = await import("./migrations/199_physio_agent_jobs");
    let rerun = "";
    const { sql: m200 } = await import("./migrations/200_physio_plan_versions");
    const { sql: m202 } = await import("./migrations/202_physio_exam_drafts");
    const { sql: m203 } = await import("./migrations/203_physio_agent_cost_by_month");
    const { sql: m205 } = await import("./migrations/205_physio_agent_cost_by_day");
    try { await pool.query(m199); await pool.query(m200); await pool.query(m202); await pool.query(m203); await pool.query(m205); await pool.query(m220); } catch (e: any) { rerun = String(e?.message ?? e); }
    same("M.4 **إعادةُ الترحيل لا تفعل شيئاً** (١٩٩ ثمّ ٢٠٠ ثمّ ٢٠٢ ثمّ ٢٠٣ ثمّ ٢٠٥ — كلٌّ يُسقط قيدَ المُطلِق الذي قبله ثانيةً)",
      [rerun, Number((await q(`SELECT count(*) FROM pg_constraint WHERE conname LIKE 'ck_paj_%'`))[0].count),
        Number((await q(`SELECT count(*) FROM pg_constraint WHERE conname IN ('ck_paj_trigger','ck_paj_trigger_v2','ck_paj_kind')`))[0].count),
        (await q(`SELECT indexname FROM pg_indexes WHERE indexname LIKE 'uq_paj_one_active%' ORDER BY 1`)).map((r) => r.indexname)],
      ["", 25, 0, ["uq_paj_one_active_eval", "uq_paj_one_active_patient_v2"]]);

    console.log("\n── هـ. المسارُ السعيد (مكتبة) ──");
    const p1 = await patient("علي حسين");
    const phone1 = String((await q(`SELECT phone FROM patients WHERE id = $1`, [p1]))[0].phone);
    const before1 = await maxOutbox();
    const e1 = await sign(p1, { notes: `علي حسين يشكو منذ شهور، هاتفه ${phone1}`, assessment: completeExamV2({ core: { anticoagulant: ["warfarin"] } }) });
    const j1rows = await waitJobs(p1, 1);
    same("E.1 **«اطلب خطّة» بعد التوقيع يضع وظيفةً واحدة**", [j1rows.length, j1rows[0]?.status, j1rows[0]?.trigger, j1rows[0]?.exam_id], [1, "queued", "manual", e1]);
    {
      //  §4.he — تحديثُ المالك: **التوقيعُ وحده لا يضع وظيفة**، ولا المصالِحُ بعده (`ai_not_requested`) — ولا يُستدعى النموذج.
      const p0 = await patient("بلا زرّ");
      const e0 = await sign(p0, {}, S.spec, false);
      await wait(300);
      await reconcilerScan();
      const { enqueueTx: enq, lockPatientAgent: lk, SYSTEM_ACTOR: sys } = await import("./physio_agent/store");
      const direct = await db.transaction(async (tx) => { await lk(tx, p0); return enq(tx, { examId: e0, trigger: "exam_signed", actor: sys }); });
      same("E.1ب **معاينةٌ وُقّعت بلا طلبٍ لـ Bionic AI ⟵ لا وظيفةَ تلقائية**: لا من التوقيع، ولا هي مرشّحةٌ للمصالِح، والمُطلِقُ التلقائيّ يتخطّاها (`ai_not_requested`)",
        [(await jobsOf(p0)).length, (await q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [e0]))[0]?.reason ?? null, (direct as any).skipped],
        [0, null, "ai_not_requested"]);
    }
    resetModel();
    queues.writer.push(
      msg([think(), tu("get_protocol", { protocol_id: P })]),
      msg([...searchBlocks("chronic low back pain exercise guideline", NICE, "علي حسين guideline"), ...fetchBlocks(GUIDE)], "pause_turn",
        { server_tool_use: { web_search_requests: 1, web_fetch_requests: 1 } }),
      msg([tu("submit_plan", libFor({ dose: { total_sessions: 30, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [{ phase: 1, note_ar: "ابدأ بلطف", note_en: null }],
        devices: [dev("electro", { btl_model_id: "btl-4825s-electro", program: "Back", fallback: [{ key: "frequency_hz", value: 100, unit: "Hz", source: GUIDE }, { key: "intensity_ma", value: 500, unit: "mA", source: GUIDE }] }),
          dev("shockwaves", { btl_model_id: "rswt-elite" }), dev("laser"), dev("ultrasound")],
        exercise_changes: [{ phase: 1, from_exercise_id: EX1, to_exercise_id: EX3, reason_ar: "أسهل لهذا المريض" }] }))]),
      msg([tu("submit_plan", libFor({ dose: { total_sessions: 30, sessions_per_week: 6, session_minutes: 50, why_en: null },
        devices: [dev("electro", { btl_model_id: "btl-4825s-electro", fallback: [{ key: "frequency_hz", value: 100, unit: "Hz", source: GUIDE }] }), dev("shockwaves", { btl_model_id: "rswt-elite" })],
        exercise_changes: [{ phase: 1, from_exercise_id: EX1, to_exercise_id: EX3, reason_ar: "أسهل لهذا المريض" }] }))]),
    );
    queues.reviewer.push(revise("critical", "r1"), pass());
    await runAgentOnce({ skipReconcile: true });
    const j1 = (await jobsOf(p1))[0];
    const plan1 = await planOfJob(Number(j1.id));
    same("E.5 **الوظيفةُ نجحت والخطّةُ تنتظر الاعتماد**: منشؤها Bionic AI ومعاينتُها، وكاتبُها الفاحص، والطالبُ على الوظيفة",
      [j1.status, plan1?.status, plan1?.origin, Number(plan1?.source_exam_id), Number(plan1?.created_by), Number(j1.requested_by), plan1?.out_of_library],
      ["succeeded", "pending", "opus", e1, SPEC, SPEC, false]);
    const ph1 = await q(`SELECT ph.position, array_agg(pe.exercise_id ORDER BY pe.position) AS ex, ph.session_to FROM physio_plan_phases ph LEFT JOIN physio_plan_phase_exercises pe ON pe.phase_id = ph.id
      WHERE ph.plan_id = $1 GROUP BY ph.id ORDER BY ph.position`, [plan1?.id]);
    same("E.5ب **المراحلُ مراحلُ البروتوكول** (بالتبديل المقبول) وبنطاق العدد المقصوص إلى السقف ١٨", [ph1.map((r) => [r.position, r.ex.map(Number), r.session_to]), plan1?.total_sessions],
      [[[1, [EX3, EX2], 9], [2, [EX2], 18]], 18]);
    const d1 = await q(`SELECT d.code, l.centre_use, l.btl, l.parameters FROM physio_plan_devices l JOIN devices d ON d.id = l.device_id WHERE l.plan_id = $1 ORDER BY l.display_order`, [plan1?.id]);
    same("E.5ج **الموجاتُ ممنوعةٌ بالوارفارين فحُذفت**، والتحفيزُ بموديله وقيمته المصدَّرة", [d1.map((r) => r.code), d1[0]?.btl?.modelId, d1[0]?.btl?.fallback?.map((f: any) => f.key),
      ((j1.result?.final?.gated?.removed ?? []) as any[]).some((r) => r.deviceCode === "shockwaves" && r.code === "forbidden")], [["electro"], "btl-4825s-electro", ["frequency_hz"], true]);
    const wc = writerCalls();
    same("E.5د **`pause_turn` يُكمَل بلا رسالة مستخدمٍ زائدة**: الطلبُ بعده يزيد رسالةَ المساعد وحدها",
      [wc[2]?.body.messages.length - wc[1]?.body.messages.length, wc[2]?.body.messages.at(-1)?.role], [1, "assistant"]);
    same("E.5هـ ونتيجةُ «راجِع» تصل الكاتبَ ثمّ يعيد", JSON.parse((wc[3]?.body.messages.at(-1) as any)?.content?.[0]?.content ?? "{}").status, "revise");
    const b0 = calls[0]?.body as any;
    same("E.7 **شكلُ الطلب**: النموذج · تفكيرٌ متكيّف بلا عرض · العمق · السقف · ساعةُ التخزين · `auto` · وأدواتٌ ثابتة",
      [b0.model, JSON.stringify(b0.thinking), b0.output_config?.effort, b0.max_tokens, [b0.system?.[0]?.cache_control?.ttl, b0.cache_control?.type, b0.cache_control?.ttl ?? null], b0.tool_choice?.type,
        calls.filter((c) => c.role === "reviewer")[0]?.body.output_config?.effort, calls.filter((c) => c.role === "reviewer")[0]?.body.max_tokens,
        wc.every((c) => JSON.stringify(c.body.tools) === JSON.stringify(wc[0].body.tools)), b0.tools.some((t: any) => t.type === "web_search_20260209"), "temperature" in b0],
      ["claude-opus-5-5", JSON.stringify({ type: "adaptive", display: "omitted" }), "high", 128000, ["1h", "ephemeral", null], "auto", "high", 64000, true, true, false]);
    same("E.7ب **أدواتُ البحث بلا استدعاءٍ من شيفرة** (`allowed_callers: [\"direct\"]`) — والكاتبُ يبدأ بوضع المكتبة (§4.he C1): ثلاثٌ وثلاثٌ والصفحةُ ستّةُ آلاف رمز",
      b0.tools.filter((t: any) => /^web_/.test(t.type)).map((t: any) => [t.name, JSON.stringify(t.allowed_callers), t.max_uses, t.max_content_tokens ?? null]),
      [["web_search", JSON.stringify(["direct"]), 3, null], ["web_fetch", JSON.stringify(["direct"]), 3, 6000]]);
    const ids1 = patientIdentifierSet({ name: `علي حسين ${MARK}`, phones: [phone1] });
    same("E.6 **لا هويّةَ في ما كتبه الخادم** في أيّ طلب — والاسمُ والهاتفُ في الملاحظة نُقّيا",
      [calls.every((c) => findAuthoredLeaks(authoredTextOf(c.body as any), ids1).length === 0), /\[REDACTED\] يشكو/.test(JSON.stringify(calls[0].body.messages[0]))], [true, true]);
    same("E.5و التدقيقُ والتنبيه", [(await q(`SELECT action FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1`, [plan1?.id])).map((r) => r.action),
      (await outbox("physio_opus_plan_ready", before1)).length], [["create_by_agent"], 1]);

    console.log("\n── ر. الرؤية والاعتماد ──");
    const specGet = await call("GET", `/api/physio/plans/${plan1.id}`, S.spec);
    const specList = await call("GET", `/api/patients/${p1}/physio-plans`, S.spec);
    const stub = specList.json?.plans?.find((x: any) => x.id === plan1.id);
    same("E.15 **غيرُ المعتمِد لا يفتحها، ويرى سطرَها بلا عنوانٍ ولا تنفيذ**، والاقتراحُ للمعتمِد وحده",
      [specGet.status, stub?.stub, stub?.titleAr, "canExecute" in (stub ?? {}), (await call("GET", `/api/physio/plans/${plan1.id}/opus-proposal`, S.spec)).status],
      [404, true, OPUS_AWAITING_LABEL, false, 403]);
    same("E.15ب و«بانتظار الاعتماد» العامّ بلاها، وورقةُ العلاج الطبيعي بلاها، والشارةُ بها",
      [((await call("GET", `/api/physio/plans?view=pending`, S.sup)).json?.plans ?? []).some((x: any) => x.id === plan1.id),
        (await call("GET", `/api/patients/${p1}/physio-sheet`, S.admin)).json?.plan ?? null, (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json?.opusPlans >= 1],
      [false, null, true]);
    same("E.18 **قبل الاعتماد لا تُعدَّل** (`opus_plan_locked`)، و«الإعادة» من «أعِده إلى Bionic AI» (§4.hb)",
      [(await call("PUT", `/api/physio/plans/${plan1.id}`, S.sup, { titleAr: "x", devices: [] })).json?.code, (await call("POST", `/api/physio/plans/${plan1.id}/return`, S.sup, { note: "x" })).json?.code],
      ["opus_plan_locked", "opus_use_opus_return"]);
    same("E.15ج الاعتمادُ بلا «الخطّة المقترحة» ⟵ ٤٠٠", (await call("POST", `/api/physio/plans/${plan1.id}/approve`, S.sup, {})).json?.code, "opus_use_proposal_view");
    const prop = await call("GET", `/api/physio/plans/${plan1.id}/opus-proposal`, S.sup);
    const pc = (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json;
    same("E.20 **الشارةُ = العلاماتُ + خططُ Bionic AI الطازجة**", pc?.count, (pc?.redFlags ?? -1) + (pc?.opusPlans ?? -1));
    same("E.15د «الخطّة المقترحة» للمعتمِد: الخطّةُ والسجلُّ والمراجعات", [prop.status, prop.json?.reviews?.length, Array.isArray(prop.json?.gateLog), prop.json?.examStale], [200, 2, true, false]);
    same("E.15هـ **أسماءُ ما تشير إليه الخطّةُ للعرض** — التمرينُ البديل والجهاز، وحالُ الخطّة في «حال الوظيفة» بلا ما فيها",
      [prop.json?.exerciseNames?.[EX3]?.nameAr, typeof prop.json?.deviceNames?.electro?.nameAr, (await call("GET", `/api/physio/exams/${e1}/opus-job`, S.spec)).json?.planStatus],
      ["TEST-OPUS-C", "string", "pending"]);
    const ap = await call("POST", `/api/physio/plans/${plan1.id}/approve`, S.sup, await approveBody(plan1.id, [], S.sup));
    same("E.13c′ الاعتمادُ يفتحها للأخصائيّ", [ap.status, ap.json?.status, (await call("GET", `/api/physio/plans/${plan1.id}`, S.spec)).status], [200, "approved", 200]);
    {
      const pr1 = String((await q(`SELECT precautions FROM physio_plans WHERE id = $1`, [plan1.id]))[0].precautions ?? "");
      same("E.13d **الأجهزةُ الممنوعة في «الاحتياطات» بأسمائها العربية** لا برموزها", [/الأجهزةُ الممنوعة لهذا المريض/.test(pr1), /\bshockwaves\b/.test(pr1)], [true, false]);
      const { staffEventDeliverable } = await import("@shared/staff_notifications");
      same("E.13e **«اعتُمدت خطّتُك» يصل كاتبَها الطبيبَ باختصاص العلاج الطبيعي** (الفاحصُ كاتبُ خطّة Bionic AI)",
        [staffEventDeliverable({ role: "doctor", medicalSpecialties: ["physiotherapy"] } as any, "physio_plan_decided", true),
          staffEventDeliverable({ role: "doctor", medicalSpecialties: ["physiotherapy"] } as any, "physio_plan_decided", false)], [true, false]);
    }
    same("E.15و وبعد الاعتماد يقول «حالُ الوظيفة» اعتُمدت", (await call("GET", `/api/physio/exams/${e1}/opus-job`, S.spec)).json?.planStatus, "approved");
    same("E.17b **مريضٌ له خطّةٌ قائمة ⟵ «اكتب بـ Bionic AI» يدوياً ٤٠٩**", (await call("POST", `/api/physio/exams/${e1}/opus-plan`, S.spec)).json?.code, "has_active_plan");

    console.log("\n── ب. البوّابةُ والعلامةُ الحمراء ──");
    const p2 = await patient("بوّابة");
    const e2 = await sign(p2, { assessment: completeExamV2({ redFlags: { infection: "yes" } }) });
    await wait(200);
    same("E.2 **علامةٌ حمراء لم تُعتمد ⟵ لا وظيفة**، واليدويُّ ٤٠٩", [(await jobsOf(p2)).length, (await call("POST", `/api/physio/exams/${e2}/opus-plan`, S.spec)).json?.code], [0, "gate_closed"]);
    const rq = await call("POST", `/api/physio/exams/${e2}/red-flag-review`, S.spec, { examinerNote: "حمّى خفيفة" });
    const dec = await call("POST", `/api/physio/red-flag-reviews/${rq.json?.id}/decide`, S.sup, { decision: "approve", note: "لا تحفيزَ كهربائيّ حتى تزول الحمّى", forbiddenDevices: ["electro"] });
    const j2 = await jobsOf(p2);
    same("E.3ل **ولوحُ Bionic AI يقول ملاحظةَ الاعتماد** (أوّلُ ما يقرؤه)", (await call("GET", `/api/physio/exams/${e2}/opus-job`, S.spec)).json?.approvalNote, "لا تحفيزَ كهربائيّ حتى تزول الحمّى");
    //  §4.he — تحديثُ المالك: الاعتمادُ **لا يضع وظيفة** (لم يُطلب Bionic AI لهذه المعاينة — زرُّها رُدّ والعلامةُ معلَّقة)؛ يُطلب بعده بالزرّ.
    same("E.3 **الاعتمادُ لا يضع وظيفةً تلقائياً** والجهازُ المؤشَّر محفوظ", [dec.status, j2.length, (await q(`SELECT forbidden_devices FROM physio_exam_red_flag_reviews WHERE id = $1`, [rq.json?.id]))[0]?.forbidden_devices],
      [200, 0, ["electro"]]);
    const ask2 = await call("POST", `/api/physio/exams/${e2}/opus-plan`, S.sup, {});
    same("E.3ج **والمعتمِدُ يطلبها بالزرّ بعد الاعتماد**", [ask2.status, (await jobsOf(p2)).map((j) => j.trigger)], [202, ["manual"]]);
    resetModel();
    queues.writer.push(msg([tu("decline_plan", { reason_ar: "حمّى — إلى الطبيب أوّلاً", reason_en: "fever", recommended_action_ar: "مراجعة الطبيب اليوم" })]));
    const b2 = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const first2 = JSON.parse((calls[0].body.messages[0] as any).content[0].text);
    same("E.3ب **ملاحظةُ الاعتماد قيدٌ في أوّل طلب، والجهازُ الممنوعُ بقرار المعتمِد فيه**",
      [first2.constraints.approverConstraints.map((c: any) => c.note), first2.constraints.forbiddenDevices.filter((f: any) => f.source === "approver").map((f: any) => f.deviceCode)],
      [["لا تحفيزَ كهربائيّ حتى تزول الحمّى"], ["electro"]]);
    const j2b = (await jobsOf(p2))[0];
    same("E.8c **الرفضُ ⟵ فشلٌ بسببه ولا خطّة، وتنبيهُ المعتمِد والفاحص**",
      [j2b.status, j2b.error_code, await planOfJob(Number(j2b.id)), (await outbox("physio_opus_plan_ready", b2)).length, (await outbox("physio_opus_questions", b2)).length,
        (await call("GET", `/api/physio/exams/${e2}/opus-job`, S.spec)).json?.job?.decline?.recommendedActionAr],
      ["failed", "agent_declined", null, 1, 1, "مراجعة الطبيب اليوم"]);

    const p3 = await patient("مستوى المريض");
    const eA = await sign(p3, { assessment: completeExamV2({ redFlags: { infection: "yes" } }) });
    const eB = await sign(p3);
    const jB = await waitJobs(p3, 1);
    const claimed = await claimOne("test-holder");
    same("E.3c وظيفةُ أحدث معاينة وُضعت وأُخذت", [jB.length, Number(jB[0].exam_id), claimed?.id === Number(jB[0].id)], [1, eB, true]);
    const rqA = await call("POST", `/api/physio/exams/${eA}/red-flag-review`, S.spec, { examinerNote: "حرارة" });
    same("E.3d **طلبٌ معلَّقٌ على معاينةٍ أخرى يُوقف الوظيفةَ العاملة** (`cancel_requested`)",
      [rqA.status, (await q(`SELECT cancel_requested, cancel_reason FROM physio_agent_jobs WHERE id = $1`, [claimed!.id]))[0]], [201, { cancel_requested: true, cancel_reason: "gate_closed" }]);
    resetModel();
    await runClaimed(claimed!, "test-holder");
    same("E.3e والعاملُ يلغيها بلا نداءٍ للنموذج", [(await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [claimed!.id]))[0], calls.length],
      [{ status: "cancelled", error_code: "gate_closed" }, 0]);
    await call("POST", `/api/physio/red-flag-reviews/${rqA.json?.id}/decide`, S.sup, { decision: "approve", note: "حرارةٌ عابرة" });
    const jB2 = await jobsOf(p3);
    same("E.3f **واعتمادُ الأولى يعيد وظيفةَ الأحدث**", [jB2.length, jB2.at(-1)?.status, Number(jB2.at(-1)?.exam_id)], [2, "queued", eB]);

    console.log("\n── ج. الإلغاءُ والاستبدال ──");
    await q(`INSERT INTO physio_exam_red_flag_reviews (exam_id, patient_id, flags, status, examiner_note) VALUES ($1, $2, '[]'::jsonb, 'pending', 'مباشرة')`, [eA, p3]);
    resetModel();
    await runAgentOnce({ skipReconcile: true });
    same("E.4 **البوّابةُ أُغلقت بين الوضع والأخذ ⟵ تُلغى بلا نداء**", [(await jobsOf(p3)).at(-1)?.error_code, calls.length], ["gate_closed", 0]);

    const p4 = await patient("أثناء التشغيل");
    const e4 = await sign(p4);
    await waitJobs(p4, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(async () => {
      //  المعاينةُ تتغيّر أثناء المراجعة — مباشرةً بلا باب التنقيح (فلا خطّافَ يلغي): الحفظُ وحده يجب أن يكتشف.
      const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); await c.query(`UPDATE medical_exams SET notes = 'تغيّرت' WHERE id = $1`, [e4]); await c.query("COMMIT"); }
      finally { c.release(); }
      return pass();
    });
    await runAgentOnce({ skipReconcile: true });
    const j4 = (await jobsOf(p4))[0];
    same("E.4b **تغيّرت المعاينة أثناء التشغيل ⟵ معاملةُ الحفظ تلغيها ولا صفَّ خطّة**", [j4.status, j4.error_code, await planOfJob(Number(j4.id))], ["cancelled", "exam_changed", null]);

    const p5 = await patient("أحدث");
    const e5a = await sign(p5);
    await waitJobs(p5, 1);
    const e5b = await sign(p5);
    const j5 = await waitJobs(p5, 2);
    same("E.4c **معاينةٌ أحدث ⟵ القديمةُ تُلغى والجديدةُ بالدور**", j5.map((j) => [Number(j.exam_id), j.status, j.error_code]),
      [[e5a, "cancelled", "superseded_by_newer_exam"], [e5b, "queued", null]]);

    let dupErr = "";
    try { await q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, trigger, exam_fingerprint) VALUES ($1, $2, $3, 'manual', 'x')`, [p5, e5a, B1]); }
    catch (e: any) { dupErr = String(e?.constraint ?? e?.message); }
    same("M.2 **وظيفةٌ نشطةٌ واحدة لكلّ مريض** ولو على معاينةٍ أخرى", dupErr, "uq_paj_one_active_patient_v2");
    const cq = await call("POST", `/api/physio/opus-jobs/${j5[1].id}/cancel`, S.spec);
    same("E.19 إلغاءُ المنتظرة في الحال", [cq.status, cq.json?.job?.status, cq.json?.job?.errorCode], [200, "cancelled", "cancelled_by_user"]);

    console.log("\n── س. الأسئلة تقاعدت ⟵ تنبيهات (§4.iw) ──");
    const p6 = await patient("أسئلة");
    const e6 = await sign(p6);
    await waitJobs(p6, 1);
    //  §4.iw — Bionic AI لا يسأل: الأداةُ ليست في قائمته، ومن يناديها يُردّ إلى «اكتب التنبيه»، والتنبيهُ يصل الخطّة.
    resetModel();
    const b6 = await maxOutbox();
    queues.writer.push(msg([tu("ask_questions", { questions: [{ id: "q1", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "load", affects: "history" }] })]),
      msg([tu("submit_plan", libFor({ alerts_ar: ["اسأل إن كان يعمل واقفاً طوال اليوم"] }))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j6 = (await jobsOf(p6))[0];
    const w6 = writerCalls();
    const plan6 = await planOfJob(Number(j6.id));
    const prop6 = plan6 ? (await call("GET", `/api/physio/plans/${plan6.id}/opus-proposal`, S.admin)).json : null;
    same("E.8 **لا أسئلة (§4.iw)**: `ask_questions` ليس في أدوات الكاتب، ونداؤه يُردّ «اكتبه تنبيهاً»، والخطّةُ تُكتب وتنبيهُه أوّلَها، ولا تنبيهَ «يسأل»",
      [w6[0]?.body.tools?.some((t: any) => t.name === "ask_questions"), /Questions are disabled.*alerts_ar/.test(JSON.stringify(w6[1]?.body.messages.at(-1))),
        j6.status, j6.question_rounds, prop6?.final?.alerts, (await outbox("physio_opus_questions", b6)).length],
      [false, true, "succeeded", 0, ["اسأل إن كان يعمل واقفاً طوال اليوم"], 0]);
    //  نداءان ⟵ تنتهي الوظيفةُ `questions_disabled` (لا حلقةَ بلا نهاية).
    await park0();
    const p6b = await patient("أسئلة مرّتين");
    await sign(p6b);
    await waitJobs(p6b, 1);
    resetModel();
    const askMsg = () => msg([tu("ask_questions", { questions: [{ id: "q", text_ar: "؟", why_en: "", affects: "history" }] })]);
    queues.writer.push(askMsg(), askMsg());
    await runAgentOnce({ skipReconcile: true });
    same("E.8أ **نداءُ الأسئلة مرّتين ⟵ `questions_disabled`** ولا خطّة", [(await jobsOf(p6b))[0].status, (await jobsOf(p6b))[0].error_code], ["failed", "questions_disabled"]);
    //  **وظيفةٌ تنتظر الأجوبة من قبل النشر** — مسارُ الأجوبة كما كان، والإعادةُ بعده تكتب الخطّة بلا سؤالٍ جديد.
    await park0();
    const p6c = await patient("أسئلة قديمة");
    await sign(p6c);
    await waitJobs(p6c, 1);
    await legacyAsk(p6c, { questions: [{ id: "q1", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "load", affects: "history" },
      { id: "q2", text_ar: "هل هي حامل الآن؟", why_en: "x", affects: "exam_field" }] });
    const j6c = (await jobsOf(p6c))[0];
    same("E.8ب التقنيُّ ٤٠٣، والناقصُ ٤٠٠", [(await call("POST", `/api/physio/opus-jobs/${j6c.id}/answers`, S.tech, { answers: [{ id: "q1", answer: "نعم" }] })).status,
      (await call("POST", `/api/physio/opus-jobs/${j6c.id}/answers`, S.spec2, { answers: [] })).json?.code], [403, "answers_incomplete"]);
    same("E.8هـ **سؤالُ خانة المعاينة لا يُجاب نصّاً** ⟵ ٤٠٠", (await call("POST", `/api/physio/opus-jobs/${j6c.id}/answers`, S.spec, { answers: [{ id: "q1", answer: "نعم" }, { id: "q2", answer: "لا" }] })).json?.code,
      "answer_needs_exam_revision");
    await legacyAsk(p6c, { questions: [{ id: "q1", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "load", affects: "history" }] });
    const ph6 = (await q(`SELECT phone FROM patients WHERE id = $1`, [p6c]))[0].phone;
    const ans = await call("POST", `/api/physio/opus-jobs/${j6c.id}/answers`, S.spec2, { answers: [{ id: "q1", answer: `نعم، ثماني ساعات — قالت أسئلة ${MARK} على ${ph6}` }] });
    same("E.8ج **زميلُه في الفرع يجيب** ⟵ للطابور", [ans.status, ans.json?.job?.status, ans.json?.job?.questionRounds], [202, "queued", 1]);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const qa6 = calls[0] ? JSON.parse((calls[0].body.messages[0] as any).content[0].text).qa : [{ answers: [{ answer: "" }] }];
    same("E.8د **والأجوبةُ في أوّل طلب بعدها — منقّاةً من اسم المريض وهاتفه، وبلا اسمِ مَن أجاب**، والوظيفةُ القديمة تكمل خطّتَها بلا سؤال",
      [qa6[0].answers[0].answer.startsWith("نعم، ثماني ساعات"), qa6[0].answers[0].answer.includes(MARK), qa6[0].answers[0].answer.includes(ph6), "byName" in qa6[0],
        (await jobsOf(p6c))[0].status], [true, false, false, false, "succeeded"]);
    await park0();
    //  خارجَ مرشّحي المصالِح الدوريّ في ما بعده (N.6 بحدٍّ واحد).
    for (const pid of [p6, p6b, p6c]) await softDeletePatient({ patientId: pid, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });

    const p7 = await patient("اكتشاف");
    const e7 = await sign(p7);
    await waitJobs(p7, 1);
    resetModel();
    queues.writer.push(msg([tu("report_new_finding", { kind: "red_flag", text_ar: "ألمٌ ليليّ لا يهدأ ونقصُ وزن", text_en: "night pain", source_question_id: null })]));
    await runAgentOnce({ skipReconcile: true });
    same("E.8f **اكتشافُ علامةٍ ⟵ «عدّل المعاينة» ولا خطّة**", [(await jobsOf(p7))[0].status], ["needs_exam_revision"]);
    const rev7 = await call("PATCH", `/api/medical/exams/${e7}`, S.spec, { caseType: "physiotherapy", notes: "عُدّلت", diagnosis: "ألم أسفل الظهر المزمن", prescription: {},
      assessment: completeExamV2({ core: { painNow: 4 } }) });
    const j7 = await waitJobs(p7, 2);
    same("E.8g **وتنقيحُ المعاينة يضع وظيفةً جديدة**", [rev7.status, j7.length, j7.at(-1)?.trigger], [200, 2, "exam_revised"]);

    //  ما بقي بالدور من سيناريوهاتٍ سابقة لا يُؤخذ بدل وظيفة السيناريو التالي.
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now()
      WHERE status IN ('queued','needs_answers') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);

    {
    console.log("\n── س٣. التشخيصُ الحرّ: الوكيلُ يسأل والجوابُ يُكتب في المعاينة (§4.hd) ──");
    const park = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now()
      WHERE status IN ('queued','needs_answers') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);
    const examV = async (id: number) => (await q(`SELECT version, assessment FROM medical_exams WHERE id = $1`, [id]))[0];
    const DX = "ألمٌ في وتر العرقوب الأيمن منذ ثلاثة أشهر، يسوء مع الجري";
    const p8n = await patient("عرقوب بلا أسئلة");
    await sign(p8n, { diagnosis: DX, assessment: minimalExamV3({ core: { weightKg: 80 } }) });
    await waitJobs(p8n, 1);
    //  §4.iw — **بلا مجموعةٍ ولا مدخلات حذر: لا «اسأل أوّلاً» — الخطّةُ تُكتب وما لم يُسجَّل تنبيهٌ أوّلَها**؛ والموانعُ بأسوأ القيم.
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j8n = (await jobsOf(p8n))[0];
    const ctx8 = JSON.parse((writerCalls()[0]?.body.messages[0] as any).content[0].text);
    const plan8n = await planOfJob(Number(j8n.id));
    const prop8n = plan8n ? (await call("GET", `/api/physio/plans/${plan8n.id}/opus-proposal`, S.admin)).json : null;
    same("س.١ **بلا مجموعة (§4.iw): لا سؤالَ ولا «اسأل أوّلاً»** — الخطّةُ تُكتب في جولةٍ واحدة، و«غيرُ المؤكَّد» للكاتب بياناً، والتنبيهاتُ أوّلَها (المجموعةُ ثمّ الحذر) بلا مانع",
      [j8n.status, j8n.question_rounds, writerCalls().length, ctx8.rules.questionsAvailable, ctx8.rules.unconfirmedExamFacts, ctx8.rules.mustAskBeforeSubmit ?? null,
        ctx8.exam.ruleset, ctx8.exam.groupConfirmed, prop8n?.final?.alerts?.[0], prop8n?.final?.alerts?.some((x: string) => /^تأكّد قبل الجلسة الأولى من: /.test(x)),
        (prop8n?.gateLog ?? []).filter((g: any) => g.kind === "blocking").length],
      ["succeeded", 0, 1, false, ["core.group", "module.condition", "core.diabetes", "core.fasting"], null, "v3", false,
        "التشخيص لم يُؤكَّد في المعاينة — تأكّد أنّ البروتوكول يناسبه", true, 0]);
    await softDeletePatient({ patientId: p8n, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    //  وظيفةٌ تنتظر الأجوبة من قبل النشر (العاملُ القديم): مسارُ الأجوبة والكتابةُ في المعاينة كما كانا.
    const p8 = await patient("عرقوب");
    const e8 = await sign(p8, { diagnosis: DX, assessment: minimalExamV3({ core: { weightKg: 80 } }) });
    await waitJobs(p8, 1);
    await legacyAsk(p8, { questions: [
      { id: "g", text_ar: "ما مجموعةُ التشخيص وحالتُها؟ أرجّح اعتلالَ وتر العرقوب", why_en: "group", affects: "exam_field", exam_fields: ["core.group", "module.condition"],
        suggestions: [{ field: "core.group", value: "foot_ankle" }, { field: "module.condition", value: "achilles" }] },
      { id: "d", text_ar: "هل عنده سكّري، وهل يصوم الآن؟", why_en: "caution", affects: "exam_field", exam_fields: ["core.diabetes", "core.fasting"] }] });
    const j8 = (await jobsOf(p8))[0];
    const ansBody = (g: Record<string, unknown>, d: Record<string, unknown> = { "core.diabetes": "no", "core.fasting": "no" }) =>
      ({ answers: [{ id: "g", answer: "", fields: g }, { id: "d", answer: "", fields: d }] });
    const okFields = { "core.group": "foot_ankle", "module.condition": "achilles", "module.tendonType": "insertional", "module.priorRupture": "no" };
    const a1 = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.spec, ansBody({ "core.group": "foot_ankle", "module.condition": "achilles" }));
    same("س.٤ **ما يفرضه الجوابُ يُطلب معه**: العرقوبُ بلا نوعه وتمزّقه ⟵ ٤٠٠ يسمّيهما، والمعاينةُ كما هي",
      [a1.status, a1.json?.code, a1.json?.missing, a1.json?.missingLabels, (await examV(e8)).version], [400, "answer_incomplete_fields",
        ["module.tendonType", "module.priorRupture"], ["نوعُ الاعتلال", "تمزّقٌ سابق أو جراحةٌ في الوتر"], 1]);
    const a2 = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.spec, ansBody({ ...okFields, "core.weightKg": 95 }));
    const a2b = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.spec, ansBody({ ...okFields, "core.metalInField": "yes" }));
    same("س.٥ **ملءٌ لا تبديل**: خانةٌ فيها قيمة ⟵ ٤٠٠ «من تعديل المعاينة»، وورقةُ السلامة لا تُكتب من هنا",
      [a2.status, a2.json?.code, a2b.status, a2b.json?.code, (await examV(e8)).version], [400, "exam_field_already_answered", 400, "exam_field_not_askable", 1]);
    //  §4.hd (المراجعة) — **لا يُكتب ما لم يُسأل عنه ولم يفرضه الجواب**: سؤالُ السكّريّ لا يحمل الألمَ ولا نوعَ وترٍ لم يُطلب.
    const a2c = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.spec, ansBody({ ...okFields, "core.painNow": 5 }));
    const a2d = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.spec, ansBody({ "core.group": "foot_ankle", "module.condition": "achilles",
      "module.tendonType": "insertional", "module.priorRupture": "no" }, { "core.diabetes": "no", "core.fasting": "no", "redFlags.quinolones": "no" }));
    same("س.٥ب **خانةٌ لم يُسأل عنها ولا يفرضها الجواب ⟵ ٤٠٠ `exam_field_not_requested`** (والعلامةُ الحمراء كذلك)، ولا كتابة",
      [a2c.status, a2c.json?.code, a2c.json?.missing, a2d.status, a2d.json?.code, (await examV(e8)).version],
      [400, "exam_field_not_requested", ["core.painNow"], 400, "exam_field_already_answered", 1]);
    const a3 = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.admin, ansBody(okFields));
    const a3t = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.tech, ansBody(okFields));
    same("س.٣ **يكتب في المعاينة كاتبُها وأخصائيّو فرعها**: المسؤولُ (معتمِدٌ لا أخصائيّ) ⟵ ٤٠٣، والتقنيّ ⟵ ٤٠٣",
      [a3.status, a3.json?.code, a3t.status, (await examV(e8)).version], [403, "exam_field_answer_refused", 403, 1]);
    const fpBefore = String(j8.exam_fingerprint);
    const a4 = await call("POST", `/api/physio/opus-jobs/${j8.id}/answers`, S.spec2, ansBody(okFields));
    const ev = await examV(e8);
    const j8a = (await jobsOf(p8))[0];
    const revRow = (await q(`SELECT version, edited_by FROM medical_exam_revisions WHERE exam_id = $1 ORDER BY version DESC LIMIT 1`, [e8]))[0];
    const liveRow = (await q(`SELECT edited_by, edited_by_name FROM medical_exams WHERE id = $1`, [e8]))[0];
    const js = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as any;
    const exAudit0 = (await q(`SELECT user_id, new_values, notes FROM audit_log WHERE entity_type = 'medical_exam' AND entity_id = $1 AND action = 'update' ORDER BY id DESC LIMIT 1`, [String(e8)]))[0];
    const exAudit = { ...exAudit0, new_values: js(exAudit0?.new_values) };
    const jobAudit0 = (await q(`SELECT new_values FROM audit_log WHERE entity_type = 'physio_agent_job' AND entity_id = $1 AND action = 'answer' ORDER BY id DESC LIMIT 1`, [String(j8.id)]))[0];
    const jobAudit = { new_values: js(jobAudit0?.new_values) };
    same("س.٦ **زميلُه في الفرع يجيب فيُكتب في المعاينة نسخةً** باسمه وبتدقيق، والوظيفةُ نفسُها للطابور ببصمة المعاينة الجديدة",
      [a4.status, a4.json?.job?.id, a4.json?.job?.status, ev.version, ev.assessment.core.group, ev.assessment.module.tendonType, ev.assessment.core.diabetes,
        ev.assessment.fieldSources?.["module.tendonType"]?.by, ev.assessment.fieldSources?.["module.tendonType"]?.version, Number(revRow.version), Number(liveRow.edited_by),
        Number(exAudit.user_id), exAudit.new_values?.source, /أُضيفت أجوبةٌ لـ Bionic AI/.test(exAudit.notes ?? ""), jobAudit.new_values?.fingerprintChanged,
        jobAudit.new_values?.examVersion, j8a.exam_fingerprint !== fpBefore, a4.json?.job?.qa?.[0]?.answers?.[0]?.examVersion],
      [202, Number(j8.id), "queued", 2, "foot_ankle", "insertional", "no", SPEC2, 2, 1, SPEC2, SPEC2, "agent_question", true, true, 2, true, 2]);
    const stalePatch = await call("PATCH", `/api/medical/exams/${e8}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: DX, prescription: {}, baseVersion: 1,
      assessment: minimalExamV3({ core: { weightKg: 80 } }) });
    same("س.٧ **نافذةٌ فُتحت قبل الجواب لا تمحوه**: `baseVersion` ١ ⟵ ٤٠٩، والأجوبةُ باقية", [stalePatch.status, stalePatch.json?.code, (await examV(e8)).assessment.module.tendonType],
      [409, "exam_version_changed", "insertional"]);
    resetModel();
    //  §4.hd (المراجعة) — بروتوكولُ المكتبة من حالة المعاينة: بروتوكولُ الاختبار يحمل رمزَ بروتوكول العرقوب في هذا السيناريو وحده.
    await q(`UPDATE physio_protocols SET code = 'achilles-tendinopathy-adult--seeded' WHERE code = 'achilles-tendinopathy-adult'`);
    await q(`UPDATE physio_protocols SET code = 'achilles-tendinopathy-adult' WHERE id = $1`, [P]);
    queues.writer.push(msg([tu("submit_plan", libFor({ devices: [dev("electro", { btl_model_id: "btl-4825s-electro" }), dev("shockwaves", { btl_model_id: "rswt-elite" })] }))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j8b = (await jobsOf(p8));
    const plan8 = await planOfJob(Number(j8.id));
    const ctx8b = JSON.parse((writerCalls()[0]?.body.messages[0] as any).content[0].text);
    const d8 = plan8 ? await q(`SELECT d.code FROM physio_plan_devices l JOIN devices d ON d.id = l.device_id WHERE l.plan_id = $1`, [plan8.id]) : [];
    same("س.٦ب **الوظيفةُ التي سألت تكمل** (لا إلغاءَ بـ«تغيّرت المعاينة») — تقرأ الجوابَ في المعاينة، والموجاتُ ممنوعةٌ بالارتكازيّ، والخطّةُ على الوظيفة نفسِها",
      [j8b.length, j8b[0].status, /Tendinopathy type: Insertional \(added by an answer to Bionic AI, exam version 2\)/.test(ctx8b.exam.text),
        ctx8b.constraints.forbiddenDevices.find((f: any) => f.deviceCode === "shockwaves")?.reasonAr, ctx8b.rules.unconfirmedExamFacts,
        ctx8b.qa[0].answers[0].fields?.["module.tendonType"], d8.map((r) => r.code), plan8?.status],
      [1, "succeeded", true, "اعتلالٌ ارتكازيّ في وتر العرقوب", [], "insertional", ["electro"], "pending"]);
    await q(`UPDATE physio_protocols SET code = 'TEST-OPUS-LIB' WHERE id = $1`, [P]);
    await q(`UPDATE physio_protocols SET code = 'achilles-tendinopathy-adult' WHERE code = 'achilles-tendinopathy-adult--seeded'`);

    const cur8 = (await examV(e8)).assessment;
    const forged = { ...cur8, module: { ...cur8.module, tendonType: "midportion" }, fieldSources: { ...cur8.fieldSources, "core.side": { by: 1, byName: "مزوَّر", jobId: 1, round: 1, version: 9, at: "x" } } };
    const edit8 = await call("PATCH", `/api/medical/exams/${e8}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: DX, prescription: {}, baseVersion: 2, assessment: forged });
    const fs8 = (await examV(e8)).assessment.fieldSources ?? {};
    await waitJobs(p8, 2);  //  التنقيحُ يضع وظيفةً جديدة (خطّتُها المنتظرة قدُمت) — تُركن قبل السيناريو التالي.
    same("س.٦ج **مَن كتب الخانةَ يسقط حين يغيّرها الفاحص**، ويبقى لما لم يتغيّر، **ولا يُقبل من العميل**",
      [edit8.status, "module.tendonType" in fs8, fs8["core.group"]?.by, "core.side" in fs8], [200, false, SPEC2, false]);

    // ── الثابت (حارسُ عطب): جوابٌ يُبيح جهازاً ممنوعاً بسببٍ مسجَّل ⟵ ٥٠٠ ولا كتابة.
    await park();
    const p9 = await patient("ثابت");
    const e9 = await sign(p9, { diagnosis: DX, assessment: minimalExamV3({ core: { implants: ["pacemaker"] } }) });
    await waitJobs(p9, 1);
    await legacyAsk(p9, { questions: [{ id: "g", text_ar: "ما مجموعةُ التشخيص وحالتُها؟", why_en: "", affects: "exam_field",
      exam_fields: ["core.group", "module.condition"] }] });
    const j9 = (await jobsOf(p9))[0];
    setExamAnswerInvariantHookForTests((m) => ({ ...m, core: { ...m.core, implants: ["none"] } }));
    const a9 = await call("POST", `/api/physio/opus-jobs/${j9.id}/answers`, S.spec, { answers: [{ id: "g", fields: { "core.group": "lymphedema", "module.limb": "arm", "module.heartFailure": "none" } }] });
    setExamAnswerInvariantHookForTests(null);
    same("س.٨ **الثابت**: جوابٌ يُسقط مانعاً مسجَّلاً (المنظّم) ⟵ ٥٠٠ `exam_answer_invariant` ولا نسخة",
      [a9.status, a9.json?.code, (await examV(e9)).version, (await jobsOf(p9))[0].status], [500, "exam_answer_invariant", 1, "needs_answers"]);

    // ── انتهت الجولات وما زال ما يلزم ⟵ «أكمل المعاينة» لا «افترض واكتب».
    await park();
    const p10 = await patient("جولات");
    await sign(p10, { diagnosis: "مريضٌ لديه منظّم ضربات منذ سنتين، وألمٌ في الكعب", assessment: minimalExamV3() });
    await waitJobs(p10, 1);
    const j10 = (await jobsOf(p10))[0];
    await q(`UPDATE physio_agent_jobs SET question_rounds = 3 WHERE id = $1`, [j10.id]);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    await runAgentOnce({ skipReconcile: true });
    const j10b = (await jobsOf(p10))[0];
    const ctx10 = JSON.parse((writerCalls()[0]?.body.messages[0] as any).content[0].text);
    same("س.٩ **عند سقف الجولات ومازال ما يلزم ⟵ `exam_confirmation_needed`** لا خطّة",
      [j10b.status, j10b.error_code, await planOfJob(Number(j10.id))], ["failed", "exam_confirmation_needed", null]);
    same("س.١٧ **ما في النصّ الحرّ ويخالف ورقةَ السلامة يُقال للكاتب** («منظّم ضربات» والمزروعُ «لا شيء»)",
      ctx10.exam.textSafetyHits.map((h: any) => h.key), ["core.implants"]);

    // ── تعديلُ الفاحص المباشر وهي تسأل ⟵ تُلغى «تغيّرت المعاينة» والجديدةُ بلا جولات والأجوبةُ السابقة بياناتٌ لها.
    await park();
    const p11 = await patient("تعديلٌ مباشر");
    const e11 = await sign(p11, { diagnosis: DX, assessment: minimalExamV3() });
    await waitJobs(p11, 1);
    await legacyAsk(p11, { questions: [{ id: "d", text_ar: "هل عنده سكّري، وهل يصوم الآن؟", why_en: "", affects: "exam_field", exam_fields: ["core.diabetes", "core.fasting"] }] });
    const j11 = (await jobsOf(p11))[0];
    await call("POST", `/api/physio/opus-jobs/${j11.id}/answers`, S.spec, { answers: [{ id: "d", fields: { "core.diabetes": "no", "core.fasting": "no" } }] });
    await legacyAsk(p11, { questions: [{ id: "g", text_ar: "ما مجموعةُ التشخيص وحالتُها؟", why_en: "", affects: "exam_field", exam_fields: ["core.group", "module.condition"] }] });
    same("س.١٠ (تمهيد) الجولةُ الثانية تسأل", [(await jobsOf(p11))[0].status, (await jobsOf(p11))[0].question_rounds], ["needs_answers", 1]);
    const direct = await call("PATCH", `/api/medical/exams/${e11}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: DX, prescription: {}, baseVersion: 2,
      assessment: minimalExamV3({ core: { diabetes: "oral", neuropathy: "no", fasting: "no" } }) });
    const j11all = await waitJobs(p11, 2);
    const oldAns = await call("POST", `/api/physio/opus-jobs/${j11.id}/answers`, S.spec, { answers: [{ id: "g", fields: { "core.group": "other" } }] });
    resetModel();
    queues.writer.push(msg([tu("decline_plan", { reason_ar: "ينتظر التصوير", reason_en: "x", recommended_action_ar: "صورة" })]));
    await runAgentOnce({ skipReconcile: true });
    const ctx11 = JSON.parse((writerCalls()[0]?.body.messages[0] as any).content[0].text);
    const ear = ctx11.earlierAnswers?.rounds?.[0]?.answers?.[0]?.fields ?? {};
    same("س.١٠ **تعديلُ الفاحص المباشر يلغيها** (`exam_changed`) **والجديدةُ تبدأ بلا جولات**، والأجوبةُ السابقة بياناتٌ «أما زالت في المعاينة؟»، والجوابُ على القديمة ⟵ ٤٠٩",
      [direct.status, j11all[0].status, j11all[0].cancel_reason, j11all.length, Number(j11all[1].question_rounds), oldAns.status, oldAns.json?.code,
        ear["core.diabetes"]?.stillInExam, ear["core.fasting"]?.stillInExam],
      [200, "cancelled", "exam_changed", 2, 0, 409, "no_open_questions", false, true]);
    // ── تقريرُ وكيل المتصفّح (قرارُ المالك ٢٠٢٦-١١-٣٠) — **«غير معروف / لم يُقَس» على معاينةٍ موقَّعة**: تُكتب في `unknownFields` لا قيمةً، ولا تُسأل ثانيةً.
    await park();
    const pU = await patient("غير معروف بعد التوقيع");
    const eU = await sign(pU, { diagnosis: DX, assessment: minimalExamV3() });
    await waitJobs(pU, 1);
    await legacyAsk(pU, { questions: [{ id: "d", text_ar: "هل عنده سكّري، وهل يصوم الآن؟", why_en: "", affects: "exam_field", exam_fields: ["core.diabetes", "core.fasting"] }] });
    const jU = (await jobsOf(pU))[0];
    const ansU = await call("POST", `/api/physio/opus-jobs/${jU.id}/answers`, S.spec, { answers: [{ id: "d", fields: { "core.diabetes": EXAM_UNKNOWN_VALUE, "core.fasting": "no" } }] });
    const exU = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [eU]))[0].assessment;
    resetModel();
    queues.writer.push(msg([tu("decline_plan", { reason_ar: "x", reason_en: "x", recommended_action_ar: "x" })]));
    await runAgentOnce({ skipReconcile: true });
    const ctxU = JSON.parse((writerCalls()[0]?.body.messages[0] as any).content[0].text);
    same("س.٢٠ **«غير معروف» بعد التوقيع يُكتب في المعاينة نقصاً لا قيمة**، والكاتبُ يراه ولا يُطلب منه ثانيةً",
      [ansU.status, exU.unknownFields, exU.core?.diabetes ?? null, exU.core?.fasting, ctxU.exam.unknownFields, ctxU.exam.cautionInputsMissing.includes("core.diabetes")],
      [202, ["core.diabetes"], null, "no", ["core.diabetes"], false]);
    //  انتهى السيناريو — المريضُ إلى السلّة فلا يصير مرشّحاً للمصالِح في ما بعده (N.6 بحدٍّ واحد).
    await park();
    await softDeletePatient({ patientId: pU, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    // ── مراجعةُ الفرع — **معاينةٌ ثالثةٌ وُقّعت قبل خانات الجلطة والجرح** تقبل الأجوبة، و«غير معروف» يجوز للخانة التي فرضها الجوابُ نفسُه.
    await park();
    const pL = await patient("معاينةٌ قبل خانات الجلطة");
    const eL = await sign(pL, { diagnosis: DX, assessment: minimalExamV3() });
    await waitJobs(pL, 1);
    {
      //  المعاينةُ مختومة (المحفّز) — تُعاد كما كانت قبل الخانات الجديدة بتجاوز المحفّز في الاختبار وحده.
      const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
        await c.query(`UPDATE medical_exams SET assessment = (assessment - 'sheetRev') #- '{core,vteHistory}' WHERE id = $1`, [eL]); await c.query("COMMIT"); }
      finally { c.release(); }
      //  وبصمةُ الوظيفة تتبعها (كأنّها وُقّعت هكذا) — وإلّا أُلغيت الوظيفةُ لتغيّر المعاينة.
      const exRowL = await loadExam(db, eL);
      await q(`UPDATE physio_agent_jobs SET exam_fingerprint = $2 WHERE patient_id = $1 AND status IN ('queued','needs_answers')`, [pL, fingerprintOf(exRowL!)]);
    }
    await legacyAsk(pL, { questions: [{ id: "g", text_ar: "ما مجموعةُ التشخيص؟", why_en: "", affects: "exam_field", exam_fields: ["core.group"] }] });
    const jL = (await jobsOf(pL))[0];
    const ansL = await call("POST", `/api/physio/opus-jobs/${jL.id}/answers`, S.spec, { answers: [{ id: "g",
      fields: { "core.group": "lymphedema", "module.limb": "leg", "module.heartFailure": "none", "module.abi": EXAM_UNKNOWN_VALUE } }] });
    const exL = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [eL]))[0].assessment;
    const badL = await call("POST", `/api/physio/opus-jobs/${jL.id}/answers`, S.spec, { answers: [{ id: "g", fields: { "core.group": "lymphedema", "core.diabetes": EXAM_UNKNOWN_VALUE } }] });
    same("س.٢١ **الموقَّعةُ قبل خانة الجلطة تقبل الجواب** (لا ٤٠٩)، **و«غير معروف» لمؤشّر الكاحل الذي فرضه «الوذمة» يُكتب نقصاً**، والضغطُ ممنوعٌ «لم يُسجَّل بعد»",
      [ansL.status, exL.core?.group, exL.module?.abi ?? null, exL.unknownFields, exL.core?.vteHistory ?? null,
        forbiddenDevices(exL, { today: baghdadTodayYmd() }).some((d) => d.deviceCode === "compression" && isNotRecordedReason(d.reasonAr))],
      [202, "lymphedema", null, ["module.abi"], null, true]);
    same("س.٢١ب **وغيرُ المسؤول عنه ولا المفروض يُردّ** (جولةٌ أُجيبت ⟵ لا أسئلةَ مفتوحة)", badL.status, 409);
    await park();
    await softDeletePatient({ patientId: pL, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    // ── قرارُ المالك ٢٠٢٦-١٢-٠١ — **«بدايةُ الأعراض» غير معروف والتشخيصُ «منذ ٦ أشهر»**: يسأل عنها Bionic AI، والجوابُ يكتب فوق «غير معروف» وحده.
    await park();
    const unkOnset = minimalExamV3({ core: { onsetKind: "unknown", onsetDate: null, diabetes: "no", fasting: "no" } });
    //  §4.iw — التناقضُ لا يُسأل: الخطّةُ تُكتب و«بداية الأعراض غير مؤكّدة» تنبيهٌ أوّلَها، والبدايةُ المجهولة حادّةٌ في الموانع.
    const pO0 = await patient("زهير مراد بلا أسئلة");
    await sign(pO0, { diagnosis: "ألم أسفل الظهر منذ ٦ أشهر", assessment: unkOnset });
    await waitJobs(pO0, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const ctxO = JSON.parse((writerCalls()[0]?.body.messages[0] as any).content[0].text);
    const jO0 = (await jobsOf(pO0))[0];
    const planO0 = await planOfJob(Number(jO0.id));
    const propO0 = planO0 ? (await call("GET", `/api/physio/plans/${planO0.id}/opus-proposal`, S.admin)).json : null;
    same("ع.١٠ **السياقُ يقول التناقض** (`onsetTextConflict` وفي «غير المؤكَّد»)، **ولا سؤال (§4.iw)**: الخطّةُ تُكتب وتنبيهُ البداية فيها (والموانعُ حادّة — ع.١٣)",
      [ctxO.exam.onsetTextConflict, ctxO.rules.unconfirmedExamFacts.includes("core.onsetKind"), jO0.status,
        (propO0?.final?.alerts ?? []).includes("بداية الأعراض غير مؤكّدة — عوملت الحالة حادّة احتياطاً")],
      [true, true, "succeeded", true]);
    await softDeletePatient({ patientId: pO0, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    //  ووظيفةٌ قديمةٌ سألت عنها قبل النشر: الجوابُ يكتب فوق «غير معروف» وحده.
    const pO = await patient("زهير مراد");
    const eO = await sign(pO, { diagnosis: "ألم أسفل الظهر منذ ٦ أشهر", assessment: unkOnset });
    await waitJobs(pO, 1);
    await legacyAsk(pO, { questions: [{ id: "o", text_ar: "التشخيص يقول «منذ ٦ أشهر» وبداية الأعراض «غير معروف» — متى بدأت؟", why_en: "",
      affects: "exam_field", exam_fields: ["core.onsetKind"] }] });
    const jO = (await jobsOf(pO))[0];
    const maxAudit = Number((await q(`SELECT COALESCE(max(id),0) AS m FROM audit_log`))[0].m);
    const ansO = await call("POST", `/api/physio/opus-jobs/${jO.id}/answers`, S.spec, { answers: [{ id: "o", fields: { "core.onsetKind": "date", "core.onsetDate": "2026-06-01" } }] });
    const exO = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [eO]))[0].assessment;
    const audO = (await q(`SELECT old_values::jsonb AS old_values FROM audit_log WHERE id > $1 AND entity_type = 'medical_exam' AND entity_id = $2
      AND new_values::jsonb->>'source' = 'agent_question' ORDER BY id DESC LIMIT 1`, [maxAudit, eO]))[0];
    same("ع.١١ **الجوابُ «بتاريخ» يكتب فوق «غير معروف»** وتاريخَه، ويُسجَّل مصدرُه (فلا يُسأل ثانيةً)، والتدقيقُ يحفظ «غير معروف» القديم، ولا جهازَ ممنوعٌ بعد ذلك بـ«بدايةٍ غير معروفة»",
      [ansO.status, exO.core?.onsetKind, exO.core?.onsetDate, Boolean(exO.fieldSources?.["core.onsetKind"]), audO?.old_values?.fields?.["core.onsetKind"] ?? null,
        forbiddenDevices(exO, { today: baghdadTodayYmd() }).some((d) => d.reasonAr.includes(UNKNOWN_ONSET_REASON))], [202, "date", "2026-06-01", true, "unknown", false]);
    await park();
    await softDeletePatient({ patientId: pO, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    //  والكاتبُ مباشرةً (`writeAnswersToExamTx`): بلا تناقضٍ يُردّ، و«غير معروف» ثانيةً تأكيدٌ يُنهي السؤال.
    const pO2 = await patient("كريم صالح");
    const eO2 = await sign(pO2, { diagnosis: "ألم أسفل الظهر", assessment: unkOnset }, S.spec, false);
    const pO3 = await patient("نوري جاسم");
    const eO3 = await sign(pO3, { diagnosis: "low back pain for 2 years", assessment: unkOnset }, S.spec, false);
    const writeO = async (examId: number, patch: Record<string, any>) => {
      try {
        return await db.transaction(async (tx) => writeAnswersToExamTx(tx, { examId, patch, actor: { userId: SPEC, name: "أخصائيّ" }, jobId: 0, round: 1, mayWrite: true,
          askedKeys: ["core.onsetKind", "core.onsetDate"] }));
      } catch (e: any) { return e?.code ?? String(e); }
    };
    const noConflict = await writeO(eO2, { "core.onsetKind": "date", "core.onsetDate": "2026-06-01" });
    const confirm = await writeO(eO3, { "core.onsetKind": "unknown" });
    const exO3 = (await q(`SELECT assessment, diagnosis FROM medical_exams WHERE id = $1`, [eO3]))[0];
    same("ع.١٢ **بلا مدّةٍ في التشخيص يُردّ** (ورقةُ السلامة لا تُكتب بجواب)، **و«غير معروف» جواباً تأكيدٌ** يبقى ويُنهي التناقض",
      [noConflict, typeof confirm === "object" ? confirm.keys : confirm, exO3.assessment.core?.onsetKind, onsetTextConflict(exO3.assessment, [exO3.diagnosis])],
      ["exam_field_not_askable", ["core.onsetKind"], "unknown", false]);
    //  والثابتُ: ما منعته «بدايةٌ غير معروفة» وحدها يُفتح بالجواب (أسوأُ قيمٍ لمجهول — كـ«لم يُسجَّل بعد»)، لا ٥٠٠.
    const achU = minimalExamV3({ core: { group: "foot_ankle", onsetKind: "unknown", onsetDate: null, diabetes: "no", fasting: "no" },
      module: { condition: "achilles", tendonType: "midportion", priorRupture: "no" } });
    const pO4 = await patient("هادي ناصر");
    const eO4 = await sign(pO4, { diagnosis: "ألم في وتر العرقوب منذ ٦ أشهر", assessment: achU }, S.spec, false);
    const opened = await writeO(eO4, { "core.onsetKind": "date", "core.onsetDate": "2026-06-01" });
    const exO4 = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [eO4]))[0].assessment;
    same("ع.١٣ **الجوابُ يفتح ما منعته «بدايةٌ غير معروفة» وحدها** (الشدُّ والموجاتُ والإبر) بلا حارس الثابت",
      [forbiddenDevices(achU, { today: baghdadTodayYmd() }).filter((d) => d.reasonAr === UNKNOWN_ONSET_REASON).map((d) => d.deviceCode),
        typeof opened === "object" ? opened.keys : opened, forbiddenDevices(exO4, { today: baghdadTodayYmd() }).map((d) => d.deviceCode)],
      //  §4.iq (جوابُ سليم Q4): من إصدار الورقة ٥ الموجاتُ الصادمة بمرحلة الالتهاب («مزمن» في المعاينة) — لا بالبداية المجهولة.
      [["traction", "needle"], ["core.onsetKind", "core.onsetDate"], []]);
    for (const pid of [pO2, pO3, pO4]) await softDeletePatient({ patientId: pid, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    // ── §4.hd (المراجعة) — **علاماتُ المجموعة التي يؤكّدها الجوابُ تُجاب معه**، و«نعم» فيها تغلق البوّابة.
    await park();
    const p12 = await patient("علاماتُ المجموعة بالجواب");
    const general = minimalExamV3();
    general.redFlags = Object.fromEntries(Object.entries(general.redFlags).filter(([k]) => ["cauda_equina", "progressive_weakness", "cancer_suspicion", "infection", "dvt_pe",
      "cardiac", "suicide", "stroke_signs"].includes(k)));
    const e12 = await sign(p12, { diagnosis: DX, assessment: general });
    await waitJobs(p12, 1);
    await legacyAsk(p12, { questions: [{ id: "g", text_ar: "ما مجموعةُ التشخيص وحالتُها؟", why_en: "", affects: "exam_field",
      exam_fields: ["core.group", "module.condition"] }] });
    const j12 = (await jobsOf(p12))[0];
    const g12 = { "core.group": "foot_ankle", "module.condition": "achilles", "module.tendonType": "midportion", "module.priorRupture": "no" };
    const footFlags = ["inflammatory", "fracture", "tendon_rupture", "quinolones"];
    const b12a = await call("POST", `/api/physio/opus-jobs/${j12.id}/answers`, S.spec, { answers: [{ id: "g", fields: g12 }] });
    const b12b = await call("POST", `/api/physio/opus-jobs/${j12.id}/answers`, S.spec, { answers: [{ id: "g", fields: { ...g12,
      ...Object.fromEntries(footFlags.map((k) => [`redFlags.${k}`, "no"])), "redFlags.arterial": "no" } }] });
    same("س.١١ **علاماتُ المجموعة التي أكّدها الجوابُ تُطلب معه** (`redFlags.*` بأسمائها)، **وعلامةُ مجموعةٍ أخرى ⟵ ٤٠٠ `exam_field_not_requested`**، ولا كتابة",
      [b12a.status, b12a.json?.code, (b12a.json?.missing ?? []).filter((k: string) => k.startsWith("redFlags.")).sort(), b12b.status, b12b.json?.code, b12b.json?.missing,
        (await examV(e12)).version], [400, "answer_incomplete_fields", footFlags.map((k) => `redFlags.${k}`).sort(), 400, "exam_field_not_requested", ["redFlags.arterial"], 1]);
    const b12c = await call("POST", `/api/physio/opus-jobs/${j12.id}/answers`, S.spec, { answers: [{ id: "g", fields: { ...g12,
      ...Object.fromEntries(footFlags.map((k) => [`redFlags.${k}`, k === "tendon_rupture" ? "yes" : "no"])) } }] });
    const ev12 = await examV(e12);
    same("س.١١ب **«نعم» في علامةٍ أُجيبت مع الجواب تُكتب في المعاينة وتغلق البوّابة** — الوظيفةُ تُلغى `gate_closed` وتنتظر الاعتماد كأيّ علامة",
      [b12c.status, ev12.version, ev12.assessment.redFlags.tendon_rupture, ev12.assessment.fieldSources?.["redFlags.tendon_rupture"]?.version,
        (await jobsOf(p12))[0].status, (await jobsOf(p12))[0].cancel_reason, (await examAgentGate(e12)).code],
      [202, 2, "yes", 2, "cancelled", "gate_closed", "red_flag_unreviewed"]);

    // ── §4.hd (المراجعة) — **تعديلٌ التزم قبل خطّافه لا يُكتب فوقه جواب**: البصمةُ تُقارن تحت القفل ⟵ ٤٠٩ والوظيفةُ تُلغى وتُصالَح.
    await park();
    const p13 = await patient("تعديلٌ قبل خطّافه");
    const e13 = await sign(p13, { diagnosis: DX, assessment: minimalExamV3() });
    await waitJobs(p13, 1);
    await legacyAsk(p13, { questions: [{ id: "d", text_ar: "هل عنده سكّري، وهل يصوم الآن؟", why_en: "", affects: "exam_field", exam_fields: ["core.diabetes", "core.fasting"] }] });
    const j13 = (await jobsOf(p13))[0];
    const row13 = (await q(`SELECT * FROM medical_exams WHERE id = $1`, [e13]))[0];
    const { reviseExam } = await import("./medical/store");
    await reviseExam(e13, { caseType: "physiotherapy", prescription: row13.prescription ?? {}, deviceCost: null, proposedExpertUserId: null, chiefComplaint: null,
      clinicalFindings: null, diagnosis: row13.diagnosis, plan: null, notes: "تعديلٌ لم يصل خطّافُه", assessment: row13.assessment }, { userId: SPEC, userName: "أخصائيّ" });
    const c13 = await call("POST", `/api/physio/opus-jobs/${j13.id}/answers`, S.spec, { answers: [{ id: "d", fields: { "core.diabetes": "no", "core.fasting": "no" } }] });
    const j13all = await jobsOf(p13);
    same("س.١٢ **المعاينةُ تغيّرت بعد السؤال ⟵ ٤٠٩ `exam_changed`**: لا يُكتب الجوابُ فوق التعديل، والوظيفةُ تُلغى `exam_changed` وتُوضع جديدةٌ على المعاينة الجديدة",
      [c13.status, c13.json?.code, (await examV(e13)).version, (await examV(e13)).assessment.core.diabetes ?? null, j13all[0].status, j13all[0].cancel_reason,
        j13all.length, j13all[1]?.trigger], [409, "exam_changed", 2, null, "cancelled", "exam_changed", 2, "exam_revised"]);
    // ── §4.hd (المراجعة) — **النصُّ يخالف ورقةَ السلامة ⟵ لا خطّة**: لا يصلحه الكاتب بل الفاحص، فتنتهي الوظيفةُ `exam_confirmation_needed` بالخانة.
    await park();
    const p14 = await patient("نصٌّ يخالف الورقة");
    await sign(p14, { diagnosis: "ألم أسفل الظهر المزمن، والمريض على الوارفارين منذ سنة",
      assessment: minimalExamV3({ core: { group: "lumbar", side: "right", diabetes: "no", fasting: "no" }, module: { condition: "nonspecific" } }) });
    await waitJobs(p14, 1);
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult--seeded' WHERE code = 'lbp-chronic-adult'`);
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE id = $1`, [P]);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    await runAgentOnce({ skipReconcile: true });
    await q(`UPDATE physio_protocols SET code = 'TEST-OPUS-LIB' WHERE id = $1`, [P]);
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE code = 'lbp-chronic-adult--seeded'`);
    const j14 = (await jobsOf(p14))[0];
    same("س.١٣ **النصُّ «على الوارفارين» والورقةُ «لا مضادَّ تخثّر» ⟵ الوظيفةُ `exam_confirmation_needed` بالخانة** (لا خطّة، والفاحصُ يصحّح أو يؤكّد)",
      [j14.status, j14.error_code, j14.error_detail, await planOfJob(Number(j14.id))], ["failed", "exam_confirmation_needed", "text:core.anticoagulant", null]);
    await park();
    //  واقعةُ المعاينة الاختبارية ٣٢٩٠ — **اليومُ الثاني بعد فكّ الضغط القطنيّ**: النصُّ ينفي أعراضَ ذيل الفرس وألمَ الصدر بقائمة ⟵ تُكتب الخطّة؛
    //  والنصُّ يذكر احتباسَ البول حقاً ⟵ لا خطّة، والتفصيلُ تناقضٌ لا «بلا جواب» ويصل الفاحصَ بأسمائه.
    const postOp = (dx: string) => ({ diagnosis: dx, assessment: minimalExamV3({ core: { group: "lumbar", side: "right", diabetes: "no", fasting: "no" },
      module: { condition: "nonspecific" }, redFlags: { cauda_equina: "no", cardiac: "no" } }) });
    const runLib = async () => {
      await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult--seeded' WHERE code = 'lbp-chronic-adult'`);
      await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE id = $1`, [P]);
      resetModel();
      queues.writer.push(msg([tu("submit_plan", libFor())])); queues.reviewer.push(pass()); queues.auditor.push(auditMsg("pass"));
      await runAgentOnce({ skipReconcile: true });
      await q(`UPDATE physio_protocols SET code = 'TEST-OPUS-LIB' WHERE id = $1`, [P]);
      await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE code = 'lbp-chronic-adult--seeded'`);
    };
    const p15 = await patient("بعد فك الضغط منفيّ");
    await sign(p15, postOp("اليوم الثاني بعد جراحة فك الضغط القطني. لا يوجد خدر حول الشرج أو سلس أو احتباس بول ولا ألم صدر"));
    await waitJobs(p15, 1);
    await runLib();
    const j15 = (await jobsOf(p15))[0];
    const p16 = await patient("بعد فك الضغط احتباس");
    await sign(p16, postOp("اليوم الثاني بعد جراحة فك الضغط القطني، احتباس بول بعد رفع القسطرة"));
    await waitJobs(p16, 1);
    await runLib();
    const j16 = (await jobsOf(p16))[0];
    const v16 = (await call("GET", `/api/physio/exams/${j16.exam_id}/opus-job`, S.spec)).json?.job;
    same("س.١٣ب **النفيُ بقائمة ⟵ خطّة** (لا `exam_confirmation_needed`)، **والاحتباسُ الحقيقيّ ⟵ لا خطّة** بتفصيل `text:` يصل الفاحصَ بلا «بلا جواب»",
      [j15.status, j15.error_code ?? null, Boolean(await planOfJob(Number(j15.id))), j16.status, j16.error_code, j16.error_detail, await planOfJob(Number(j16.id)),
        typeof v16?.errorDetailAr === "string" && v16.errorDetailAr.includes("أعراضُ ذيل الفرس") && !v16.errorDetailAr.includes("بلا جواب")],
      ["succeeded", null, true, "failed", "exam_confirmation_needed", "text:redFlags.cauda_equina", null, true]);
    await park();
    //  خارجَ مرشّحي المصالِح الدوريّ في سيناريوهاته اللاحقة (N.6 يمسح بحدٍّ واحد).
    for (const pid of [p8, p9, p10, p11, p12, p13, p14, p15, p16]) {
      await softDeletePatient({ patientId: pid, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    }
    }

    console.log("\n── ع. أخطاءُ الخدمة والإيقاف ──");
    const p8 = await patient("رفض");
    await sign(p8); await waitJobs(p8, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())], "refusal"), { ...msg([tu("submit_plan", libFor())], "refusal"), stop_details: { type: "refusal", category: "bio" } } as any);
    await runAgentOnce({ skipReconcile: true });
    const j8 = (await jobsOf(p8))[0];
    same("E.9 **الرفضُ يُعاد مرّةً بالطلب نفسِه ثمّ نهائيّ بفئته، ولا تُنفَّذ أداتُه**، والسجلُّ لا يُمحى",
      [j8.status, j8.error_code, calls.length, calls.filter((c) => c.role === "reviewer").length, JSON.stringify(calls[0]?.body.messages) === JSON.stringify(calls[1]?.body.messages),
        JSON.parse(j8.error_detail ?? "{}").category, j8.result?.usage?.writer?.turns, j8.result?.refusals?.length],
      ["failed", "refusal", 2, 0, true, "bio", 2, 1]);
    const p8b = await patient("رفض ثم قبول");
    await sign(p8b); await waitJobs(p8b, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())], "refusal"), msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.9ب **ورفضٌ واحدٌ ثمّ قبولٌ ⟵ تُكتب الخطّة**", [(await jobsOf(p8b))[0].status, writerCalls().length], ["succeeded", 2]);

    const p9 = await patient("حمل زائد");
    await sign(p9); await waitJobs(p9, 1);
    resetModel();
    const overloaded = () => { throw new Anthropic.InternalServerError(529, { type: "error", error: { type: "overloaded_error", message: "x" } }, "Overloaded", new Headers()); };
    for (let i = 0; i < 5; i++) queues.writer.push(overloaded as any);
    await runAgentOnce({ skipReconcile: true });
    const j9 = (await jobsOf(p9))[0];
    same("E.10 **٥٢٩ ⟵ أربعُ إعاداتٍ ثمّ للطابور بإخفاقٍ واحد**", [j9.status, j9.failures, calls.length], ["queued", 1, 5]);
    for (let r = 0; r < 4; r++) {
      await q(`UPDATE physio_agent_jobs SET run_after = now() WHERE id = $1`, [j9.id]);
      for (let i = 0; i < 5; i++) queues.writer.push(overloaded as any);
      await runAgentOnce({ skipReconcile: true });
    }
    same("E.10ب وعند الحدّ ⟵ `api_unavailable`", [(await jobsOf(p9))[0].status, (await jobsOf(p9))[0].error_code, (await jobsOf(p9))[0].failures], ["failed", "api_unavailable", 5]);
    const p10 = await patient("خطأ في البثّ");
    await sign(p10); await waitJobs(p10, 1);
    resetModel();
    queues.writer.push((() => { throw new Anthropic.APIError(undefined, { type: "error", error: { type: "overloaded_error", message: "x" } }, "overloaded", new Headers()); }) as any,
      msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.10c **خطأُ SSE في منتصف البثّ (بلا status) عابرٌ يُعاد**", [(await jobsOf(p10))[0].status, writerCalls().length], ["succeeded", 2]);
    const p10c = await patient("انقطاع المقبس");
    await sign(p10c); await waitJobs(p10c, 1);
    resetModel();
    const socketDrop = () => { const sock = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }); const te = new TypeError("terminated", { cause: sock });
      throw new Anthropic.AnthropicError("terminated", { cause: te } as any); };
    queues.writer.push(socketDrop as any, (() => { throw new Anthropic.AnthropicError("request ended without sending any chunks"); }) as any, msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.10d **انقطاعُ الاتّصال في منتصف البثّ عابرٌ يُعاد** (`AnthropicError` ليس `APIError`)", [(await jobsOf(p10c))[0].status, writerCalls().length], ["succeeded", 3]);
    const p10b = await patient("طلب فاسد");
    await sign(p10b); await waitJobs(p10b, 1);
    resetModel();
    queues.writer.push((() => { throw new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "bad" } }, "bad", new Headers()); }) as any);
    await runAgentOnce({ skipReconcile: true });
    same("E.10d الطلبُ الفاسد نهائيّ", [(await jobsOf(p10b))[0].status, (await jobsOf(p10b))[0].error_code, calls.length], ["failed", "api_error", 1]);

    const p11 = await patient("ميّتة");
    await sign(p11); const j11 = (await waitJobs(p11, 1))[0];
    await q(`UPDATE physio_agent_jobs SET status = 'running', locked_by = 'ghost', locked_at = now(), heartbeat_at = now() - interval '6 minutes' WHERE id = $1`, [j11.id]);
    await recoverStale();
    same("E.11 **بلا نبضٍ ستّ دقائق ⟵ للطابور بإخفاقٍ محسوب**", [(await jobsOf(p11))[0].status, (await jobsOf(p11))[0].failures], ["queued", 1]);
    await q(`UPDATE physio_agent_jobs SET status = 'running', locked_by = 'ghost', locked_at = now(), heartbeat_at = now() - interval '6 minutes', cancel_requested = true, cancel_reason = 'cancelled_by_user' WHERE id = $1`, [j11.id]);
    await recoverStale();
    same("E.11ب والمطلوبُ إلغاؤها تُلغى", [(await jobsOf(p11))[0].status, (await jobsOf(p11))[0].error_code], ["cancelled", "cancelled_by_user"]);

    const p12 = await patient("نبض");
    await sign(p12); await waitJobs(p12, 1);
    resetModel();
    let hb1: any = null, hb2: any = null;
    setAgentTimingForTests({ heartbeatMs: 40, staleMs: 150, runCapMs: 60_000 });
    queues.writer.push(async () => {
      const id = (await jobsOf(p12))[0].id;
      hb1 = (await q(`SELECT heartbeat_at FROM physio_agent_jobs WHERE id = $1`, [id]))[0].heartbeat_at;
      await wait(400);
      await recoverStale();
      hb2 = (await q(`SELECT heartbeat_at, status FROM physio_agent_jobs WHERE id = $1`, [id]))[0];
      return msg([tu("submit_plan", libFor())]);
    });
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
    same("E.11c **النبضُ بالمؤقّت يمضي أثناء صمت النموذج**، والاستعادةُ لا تسرقها", [new Date(hb2?.heartbeat_at) > new Date(hb1), hb2?.status, (await jobsOf(p12))[0].status],
      [true, "running", "succeeded"]);

    const p13 = await patient("سباق");
    await sign(p13); await waitJobs(p13, 1);
    const [c1, c2] = await Promise.all([claimOne("A"), claimOne("B")]);
    same("E.11d **اثنان يأخذان ⟵ واحدٌ وحده**", [c1 === null, c2 === null].filter(Boolean).length, 1);
    const mine = (c1 ?? c2)!;
    await q(`UPDATE physio_agent_jobs SET locked_by = 'thief' WHERE id = $1`, [mine.id]);
    resetModel();
    await runClaimed(mine, c1 ? "A" : "B");
    same("E.11e **تشغيلٌ سُرق لا يكتب شيئاً**", [(await jobsOf(p13))[0].locked_by, (await jobsOf(p13))[0].status, await planOfJob(mine.id)], ["thief", "running", null]);
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'x', finished_at = now() WHERE id = $1`, [mine.id]);

    const p14 = await patient("إطفاء");
    await sign(p14); await waitJobs(p14, 1);
    resetModel();
    queues.writer.push(async (c) => {
      releaseAllForTests();
      await wait(5);
      throw new Anthropic.APIUserAbortError();
    });
    await runAgentOnce({ skipReconcile: true });
    same("E.11f **إطفاءُ الخادم ⟵ للطابور بلا إخفاق**", [(await jobsOf(p14))[0].status, (await jobsOf(p14))[0].failures], ["queued", 0]);
    resetModel();
    let stopOnce = true;
    setPipelineHookForTests((point) => { if (point === "after_checkpoint_saving" && stopOnce) { stopOnce = false; throw new AgentStop("shutdown"); } });
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const afterStop = (await jobsOf(p14))[0];
    resetModel();
    await runAgentOnce({ skipReconcile: true });
    setPipelineHookForTests(null);
    same("E.11g **الاستئنافُ بعد نقطة الحفظ بلا كاتبٍ ولا مراجع**", [afterStop.status, afterStop.checkpoint?.stage, calls.length, (await jobsOf(p14))[0].status], ["queued", "saving", 0, "succeeded"]);

    const p15 = await patient("إلغاء أثناء");
    await sign(p15); await waitJobs(p15, 1);
    resetModel();
    queues.writer.push(async () => {
      const id = (await jobsOf(p15))[0].id;
      await call("POST", `/api/physio/opus-jobs/${id}/cancel`, S.spec);
      await wait(300);
      return msg([tu("submit_plan", libFor())]);
    });
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.19b **إلغاءُ العاملة يصل خلال نبضة** ولا خطّة", [(await jobsOf(p15))[0].status, (await jobsOf(p15))[0].error_code, await planOfJob(Number((await jobsOf(p15))[0].id))],
      ["cancelled", "cancelled_by_user", null]);

    {
    console.log("\n── سد. أسئلةُ الخادم الحتمية ونقطةُ «submitted» وإنقاذُ الخصوصية (§4.it) ──");
    const parkD = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now()
      WHERE status IN ('queued','needs_answers') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);
    const trashD = async (pids: number[]) => { for (const pid of pids) await softDeletePatient({ patientId: pid, reason: "انتهى سيناريو الاختبار",
      actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any }); };
    const lumbarNoCaution = (core: Record<string, any> = {}) => minimalExamV3({ core: { group: "lumbar", side: "right", ...core }, module: { condition: "nonspecific" } });
    const auditActions = async (jobId: number) => (await q(`SELECT action, new_values FROM audit_log WHERE entity_type = 'physio_agent_job' AND entity_id = $1 ORDER BY id`, [String(jobId)]));
    await parkD();
    //  §4.iw — **أسئلةُ الخادم الحتمية تقاعدت**: المجموعةُ مؤكَّدة ومدخلاتُ الحذر ناقصة ⟵ الكاتبُ يُنادى ويكتب، والناقصُ تنبيهٌ أوّلَ الخطّة —
    //  لا «يسأل» ولا خطوةَ «الأسئلة» ولا سطرَ تدقيقٍ `ask_questions`، ولو بلغت الجولاتُ سقفَها (لا `exam_confirmation_needed`).
    const pD1 = await patient("أسئلة الخادم");
    const exD1 = lumbarNoCaution();
    await sign(pD1, { diagnosis: "ألم أسفل الظهر", assessment: exD1 });
    const jD1a = (await waitJobs(pD1, 1))[0];
    await q(`UPDATE physio_agent_jobs SET question_rounds = 3 WHERE id = $1`, [jD1a.id]);
    const mustD1 = examMustAskBeforePlan(exD1);
    //  بروتوكولُ الاختبار برمز ألم الظهر — من مجموعة المعاينة (وإلّا ردّه `library_protocol_outside_group`، وهو مانعٌ باقٍ).
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult--seeded' WHERE code = 'lbp-chronic-adult'`);
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE id = $1`, [P]);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    await q(`UPDATE physio_protocols SET code = 'TEST-OPUS-LIB' WHERE id = $1`, [P]);
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE code = 'lbp-chronic-adult--seeded'`);
    const jD1 = (await jobsOf(pD1))[0];
    const planD1 = await planOfJob(Number(jD1.id));
    const propD1 = planD1 ? (await call("GET", `/api/physio/plans/${planD1.id}/opus-proposal`, S.admin)).json : null;
    same("DQ.1 **ما كان يسأله الخادمُ صار تنبيهاً (§4.iw)**: الكاتبُ يُنادى ويكتب ولو بلغت الجولاتُ سقفَها، ولا «يسأل» ولا خطوةَ «الأسئلة» ولا تدقيقَ سؤال، والتنبيهُ يسمّي الناقص",
      [mustD1.includes("core.diabetes"), jD1.status, writerCalls().length, (jD1.timing ?? []).some((e: any) => e.k === "step" && e.step === "questions"),
        (await auditActions(Number(jD1.id))).some((r) => r.action === "ask_questions"),
        (propD1?.final?.alerts ?? []).some((x: string) => /^تأكّد قبل الجلسة الأولى من: .*السكّري|^تأكّد قبل الجلسة الأولى من: /.test(x))],
      [true, "succeeded", 1, false, false, true]);
    await parkD();
    await trashD([pD1]);

    // ── نقطةُ «submitted»: إعادةُ النشر بعد التقديم تستأنف منه.
    const pE = await patient("استئناف بعد التقديم");
    await sign(pE); await waitJobs(pE, 1);
    resetModel();
    let stopE = true;
    setPipelineHookForTests((point) => { if (point === "after_checkpoint_submitted" && stopE) { stopE = false; throw new AgentStop("shutdown"); } });
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    await runAgentOnce({ skipReconcile: true });
    const jE1 = (await jobsOf(pE))[0];
    resetModel();
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    setPipelineHookForTests(null);
    const jE2 = (await jobsOf(pE))[0];
    same("E.11h **إطفاءٌ بعد التقديم ⟵ الاستئنافُ من نقطة «submitted»**: البوّاباتُ والمراجعُ بلا كاتب، ومسوّدةٌ واحدة لا اثنتان",
      [jE1.status, jE1.failures, jE1.checkpoint?.stage, Boolean(jE1.checkpoint?.pendingInput), writerCalls().length, calls.filter((c) => c.role === "reviewer").length,
        jE2.status, (jE2.result?.drafts ?? []).length, Boolean(await planOfJob(Number(jE2.id)))],
      ["queued", 0, "submitted", true, 0, 1, "succeeded", 1, true]);

    const pE2 = await patient("استئناف ثم إصلاح");
    await sign(pE2); await waitJobs(pE2, 1);
    resetModel();
    stopE = true;
    setPipelineHookForTests((point) => { if (point === "after_checkpoint_submitted" && stopE) { stopE = false; throw new AgentStop("shutdown"); } });
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    await runAgentOnce({ skipReconcile: true });
    resetModel();
    queues.reviewer.push(revise("critical", "crit_resume_x"), pass());
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    await runAgentOnce({ skipReconcile: true });
    setPipelineHookForTests(null);
    const jE3 = (await jobsOf(pE2))[0];
    const firstE = JSON.stringify(writerCalls()[0]?.body.messages[0] ?? null);
    same("E.11i **والمراجعُ المستأنَف يطلب إصلاحاً ⟵ الكاتبُ يبدأ بتقديمه السابق وردِّ الخادم** لا من الصفر، ثمّ تُكتب الخطّة",
      [writerCalls().length, firstE.includes("RESUMED JOB"), firstE.includes("\\\"protocol_id\\\""), firstE.includes("crit_resume_x"), jE3.status, (jE3.result?.drafts ?? []).length],
      [1, true, true, true, "succeeded", 2]);

    const pE3 = await patient("إطفاء أثناء المراجعة");
    await sign(pE3); await waitJobs(pE3, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(async () => { releaseAllForTests(); await wait(5); throw new Anthropic.APIUserAbortError(); });
    await runAgentOnce({ skipReconcile: true });
    const jE4 = (await jobsOf(pE3))[0];
    resetModel();
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.11j **إطفاءٌ في منتصف المراجع ⟵ يُعاد المراجعُ وحده** بلا كاتب", [jE4.status, jE4.failures, jE4.checkpoint?.stage, writerCalls().length,
      calls.filter((c) => c.role === "reviewer").length, (await jobsOf(pE3))[0].status], ["queued", 0, "submitted", 0, 1, "succeeded"]);

    // ── إنقاذُ خطّةٍ سليمة بعد توقّف الخصوصية.
    await parkD();
    const pS1 = await patient("kadhim jasim");
    await sign(pS1); await waitJobs(pS1, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(msg(searchBlocks(`kadhim jasim ${MARK} back pain`, NICE, "x"), "pause_turn"));
    await runAgentOnce({ skipReconcile: true });
    const jS1 = (await jobsOf(pS1))[0];
    const planS1 = await planOfJob(Number(jS1.id));
    const actS1 = (await auditActions(Number(jS1.id))).map((r) => r.action);
    const propS1 = planS1 ? (await call("GET", `/api/physio/plans/${planS1.id}/opus-proposal`, S.sup)).json : null;
    //  §4.it (البند ٣ من المراجعة) — **تغييرٌ مقصود**: كان هذا يُنقذ الخطّةَ بملاحظةٍ كبيرة «لم تكتمل المراجعة»، أي بلا مراجعةٍ مستقلّة قطّ.
    //  فالمراجعُ الذي توقّف قبل أن يُتمّ مراجعتَه لا يُنقذ خطّته — تفشل الوظيفةُ كما فشلت قبل §4.it، والتوقّفُ يُدقَّق.
    same("PS.1 **بحثُ المراجع باسم المريض قبل أن يُتمّ مراجعتَه ⟵ لا إنقاذ** (لا خطّةَ تُحفظ بلا مراجعةٍ مستقلّة)، والتوقّفُ يُدقَّق",
      [jS1.status, jS1.error_code, planS1?.status ?? null, jS1.result?.privacySalvage ?? null, actS1.includes("privacy_stop"), actS1.includes("privacy_salvage"), propS1],
      ["failed", "identifier_in_query", null, null, true, false, null]);
    //  PS.1ب — **والإنقاذُ باقٍ لما راجعه المراجعُ ودقّقه المدقّق**: «خارج المكتبة» بعد مراجعتها وتدقيقها، والكاتبُ في جولة إصلاح المدقّق يبحث باسم المريض.
    const pS1b = await patient("hadi saad");
    await sign(pS1b); await waitJobs(pS1b, 1);
    resetModel();
    {
      const oolS = () => oolPlan({ phases: [phase([exRow(EX1)])], sources: [{ title: "Guide", url: GUIDE, org: "Org", year: 2024, used_for: "dose" }] });
      queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolS())], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }),
        msg(searchBlocks(`hadi saad ${MARK} back pain`, NICE, "x"), "pause_turn"));
      queues.reviewer.push(pass());
      queues.auditor.push(auditMsg("concerns", "a5", "major"));
    }
    await runAgentOnce({ skipReconcile: true });
    const jS1b = (await jobsOf(pS1b))[0];
    same("PS.1ب **بعد مراجعةٍ وتدقيقٍ مكتملين ⟵ الإنقاذُ كما كان**: تُحفظ الخطّةُ بملاحظة «لم تكتمل المراجعة» وملاحظةِ المدقّق",
      [jS1b.status, (await planOfJob(Number(jS1b.id)))?.status, jS1b.result?.privacySalvage?.code, (jS1b.result?.unresolved?.auditor ?? []).map((i: any) => i.id),
        (jS1b.result?.unresolved?.reviewer ?? []).map((i: any) => i.id)],
      ["succeeded", "pending", "identifier_in_query", ["a5", "privacy_stop"], []]);


    const pS2 = await patient("salim nadhim");
    await sign(pS2); await waitJobs(pS2, 1);
    resetModel();
    queues.writer.push(msg(searchBlocks(`salim nadhim ${MARK} back pain`, NICE, "x"), "pause_turn"));
    await runAgentOnce({ skipReconcile: true });
    const jS2 = (await jobsOf(pS2))[0];
    same("PS.2 **التوقّفُ قبل أيّ خطّةٍ سليمة ⟵ فشلٌ كما كان** ولا إنقاذ", [jS2.status, jS2.error_code, await planOfJob(Number(jS2.id)), jS2.result?.privacySalvage ?? null,
      (await auditActions(Number(jS2.id))).some((r) => r.action === "privacy_salvage")], ["failed", "identifier_in_query", null, null, false]);

    const pS3 = await patient("nabil karim");
    await sign(pS3); await waitJobs(pS3, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]), msg(searchBlocks(`nabil karim ${MARK} back pain`, NICE, "x"), "pause_turn"));
    queues.reviewer.push(revise("critical", "rc3"));
    await runAgentOnce({ skipReconcile: true });
    const jS3 = (await jobsOf(pS3))[0];
    same("PS.3 **ملاحظةٌ حرجة تُسقط الخطّةَ من «السليمة»** ⟵ التوقّفُ في جولة الإصلاح فشلٌ لا إنقاذ",
      [jS3.status, jS3.error_code, await planOfJob(Number(jS3.id)), jS3.result?.privacySalvage ?? null], ["failed", "identifier_in_query", null, null]);

    //  وملاحظةُ قيدٍ صريح (كبيرةٌ لا حرجة) تُعيد الكاتبَ كذلك — فلا يُنقذ ما قبلها، وإلّا حُفظت خطّةٌ لم يُصلَح قيدُها بإقرارٍ واحد.
    const pS3b = await patient("omar faris");
    await sign(pS3b, { notes: "يجب تجنب الانحناء بعد العملية" }); await waitJobs(pS3b, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]), msg(searchBlocks(`omar faris ${MARK} back pain`, NICE, "x"), "pause_turn"));
    queues.reviewer.push(msg([tu("submit_review", { verdict: "revise", summary_ar: "تخالف قيداً", issues: [{ id: "cons1", severity: "major", area: "contraindication",
      problem_en: "an exercise requires trunk flexion", problem_ar: "تمرينٌ فيه انحناء", fix_en: "replace" }], checked: [] })]));
    await runAgentOnce({ skipReconcile: true });
    const jS3b = (await jobsOf(pS3b))[0];
    same("PS.3ب **ملاحظةُ قيدٍ صريح تُعيد الكاتب ⟵ لا تُنقذ ما قبلها** إن توقّفت جولةُ الإصلاح",
      [jS3b.status, jS3b.error_code, writerCalls().length, await planOfJob(Number(jS3b.id)), jS3b.result?.privacySalvage ?? null], ["failed", "identifier_in_query", 2, null, null]);

    const pS4 = await patient("رقم في الخطة");
    await sign(pS4); await waitJobs(pS4, 1);
    const phS4 = String((await q(`SELECT phone FROM patients WHERE id = $1`, [pS4]))[0].phone);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor({ phase_notes: [{ phase: 1, note_ar: `اتّصل على ${phS4} قبل الجلسة`, note_en: null }] }))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jS4 = (await jobsOf(pS4))[0];
    const revS4 = JSON.stringify(calls.find((c) => c.role === "reviewer")?.body.messages ?? null);
    same("PS.4 **خطّةُ الكاتب منقّاةٌ في مدخل المراجع في كلّ وظيفة** ⟵ هاتفٌ في نصّها لا يوقف المراجعَ (`identifier_leak`)",
      [jS4.error_code ?? null, revS4.includes(phS4), revS4.includes("[REDACTED]"), calls.filter((c) => c.role === "reviewer").length], [null, false, true, 1]);
    //  PS.5 (البند ٣ من المراجعة) — **سجلُّ البوّابات منقّى كذلك**: سببُ تبديل التمرين (نصٌّ كتبه الكاتب) فيه هاتفُ المريض لا يوقف المراجع.
    const pS5 = await patient("سبب التبديل");
    await sign(pS5); await waitJobs(pS5, 1);
    const phS5 = String((await q(`SELECT phone FROM patients WHERE id = $1`, [pS5]))[0].phone);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor({ exercise_changes: [{ phase: 1, from_exercise_id: EX1, to_exercise_id: EX3, reason_ar: `أسهل — اتّصل على ${phS5}` }] }))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jS5 = (await jobsOf(pS5))[0];
    const revS5 = JSON.stringify(calls.find((c) => c.role === "reviewer")?.body.messages ?? null);
    same("PS.5 **سجلُّ البوّابات منقّى في مدخل المراجع**: هاتفٌ في سبب تبديل التمرين لا يوقفه (`identifier_leak`)، والخطّةُ تُكتب بمراجعتها",
      [jS5.status, jS5.error_code ?? null, revS5.includes(phS5), /GATE_LOG:[^]*\[REDACTED\]/.test(revS5), calls.filter((c) => c.role === "reviewer").length],
      ["succeeded", null, false, true, 1]);
    //  PS.5ب — **وردُّ «راجِع» إلى الكاتب منقّى كذلك**: جولةٌ أولى بلا أجهزة (مانعٌ يُعيده) وسببُ تبديلٍ فيه الهاتف — لا يوقف جولةَ الإصلاح.
    const pS5b = await patient("رد الاصلاح");
    await sign(pS5b); await waitJobs(pS5b, 1);
    const phS5b = String((await q(`SELECT phone FROM patients WHERE id = $1`, [pS5b]))[0].phone);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor({ devices: [], exercise_changes: [{ phase: 1, from_exercise_id: EX1, to_exercise_id: EX3, reason_ar: `أسهل — ${phS5b}` }] }))]),
      msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jS5b = (await jobsOf(pS5b))[0];
    const w2S5b = JSON.stringify(writerCalls()[1]?.body.messages.at(-1) ?? null);
    same("PS.5ب **ردُّ «راجِع» إلى الكاتب منقّى** (سجلُّ البوّابات فيه): هاتفٌ في سبب التبديل لا يوقف جولةَ الإصلاح، والخطّةُ تُكتب",
      [jS5b.status, jS5b.error_code ?? null, writerCalls().length, w2S5b.includes("revise"), w2S5b.includes(phS5b)], ["succeeded", null, 2, true, false]);

    //  PS.6 (البند ٤ من المراجعة) — **رمزُ البروتوكول يصل الكاتبَ وقرارَ إعادة الكتابة**: بروتوكولُ «ما بعد إصلاح الكفّة» يضيف «السلبيُّ وحده» بلا شيءٍ في المعاينة،
    //  فالكاتبُ يقرؤه في `postOpDefaultsByProtocol` قبل أن يختار، وملاحظةُ المراجع عن القيد (كبيرةٌ لا حرجة) تُعيد الكاتب كما يحجب بها الاعتماد.
    await q(`UPDATE physio_protocols SET code = 'rotator-cuff-repair-adult--opus' WHERE code = 'rotator-cuff-repair-adult'`);
    await q(`UPDATE physio_protocols SET code = 'rotator-cuff-repair-adult' WHERE id = $1`, [P]);
    try {
      const pS6 = await patient("رمز البروتوكول");
      await sign(pS6); await waitJobs(pS6, 1);
      resetModel();
      queues.writer.push(msg([tu("submit_plan", libFor())]), msg([tu("submit_plan", libFor())]));
      queues.reviewer.push(msg([tu("submit_review", { verdict: "revise", summary_ar: "تخالف قيدَ الكتف", issues: [{ id: "cuff1", severity: "major", area: "contraindication",
        problem_en: "active shoulder work despite the post-op passive-only restriction", problem_ar: "حركةٌ فاعلة للكتف والقيدُ سلبيٌّ وحده", fix_en: "passive only" }], checked: [] })]), pass());
      await runAgentOnce({ skipReconcile: true });
      const jS6 = (await jobsOf(pS6))[0];
      const ctxS6 = JSON.parse((writerCalls()[0]?.body.messages[0] as any)?.content?.[0]?.text ?? "{}");
      const byProto = (ctxS6?.constraints?.postOpDefaultsByProtocol ?? []) as any[];
      same("PS.6 **القيدُ الافتراضيّ برمز البروتوكول**: في سياق الكاتب قبل اختياره، وملاحظةُ المراجع عنه تُعيد الكاتب (جولتان) ثمّ تُكتب الخطّة",
        [byProto.find((x) => x.protocolCode === "rotator-cuff-repair-adult")?.restrictions?.map((r: any) => r.key) ?? null,
          (ctxS6?.constraints?.explicitMovementRestrictions ?? []).length, writerCalls().length, calls.filter((c) => c.role === "reviewer").length, jS6.status],
        [["shoulder_passive_only"], 0, 2, 2, "succeeded"]);
      await trashD([pS6]);
    } finally {
      await q(`UPDATE physio_protocols SET code = 'TEST-OPUS-LIB' WHERE id = $1`, [P]);
      await q(`UPDATE physio_protocols SET code = 'rotator-cuff-repair-adult' WHERE code = 'rotator-cuff-repair-adult--opus'`);
    }
    await parkD();
    await trashD([pE, pE2, pE3, pS1, pS1b, pS2, pS3, pS3b, pS4, pS5, pS5b]);
    }

    console.log("\n── ط. الجولاتُ والإنهاء ──");
    const p16 = await patient("سقف");
    await sign(p16); await waitJobs(p16, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(msg([{ type: "text", text: "..." }], "max_tokens"), pass());
    await runAgentOnce({ skipReconcile: true });
    const rc = calls.filter((c) => c.role === "reviewer");
    same("E.12 **`max_tokens` ⟵ مرّةً بسقفٍ أعلى**", [rc.map((c) => c.body.max_tokens), (await jobsOf(p16))[0].status], [[64000, 128000], "succeeded"]);
    const p16b = await patient("سقفان");
    await sign(p16b); await waitJobs(p16b, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(msg([{ type: "text", text: "..." }], "max_tokens"), msg([{ type: "text", text: "..." }], "max_tokens"));
    await runAgentOnce({ skipReconcile: true });
    same("E.12a وانقطاعان ⟵ `output_truncated`، **والسجلُّ لا يُمحى** (الاستهلاكُ والمسوّدةُ على الوظيفة)", [(await jobsOf(p16b))[0].error_code,
      (await jobsOf(p16b))[0].result?.usage?.reviewer?.turns, (await jobsOf(p16b))[0].result?.drafts?.length], ["output_truncated", 2, 1]);
    same("E.12b **والإعادةُ بعد الانقطاع تقول «اختصر»** في آخر رسالةٍ لم يُجَب عنها — لا طلبٌ مطابق",
      [/ran out of output tokens/.test(JSON.stringify(calls.filter((c) => c.role === "reviewer")[1]?.body.messages.at(-1))),
        /ran out of output tokens/.test(JSON.stringify(calls.filter((c) => c.role === "reviewer")[0]?.body.messages))], [true, false]);
    const p16r = await patient("انقطاع ثم عودة");
    await sign(p16r); await waitJobs(p16r, 1);
    resetModel();
    queues.writer.push(msg([{ type: "text", text: "..." }], "max_tokens"), msg([tu("get_protocol", { protocol_id: P })]), msg([{ type: "text", text: "..." }], "max_tokens"),
      msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.12c2 **انقطاعٌ ثمّ جولةٌ سليمة ثمّ انقطاع ⟵ ليس نهائيّاً** (العدّادُ يُصفَّر بعد السليمة)", [(await jobsOf(p16r))[0].status, writerCalls().length], ["succeeded", 4]);
    const p16d = await patient("طويل جدا");
    await sign(p16d); await waitJobs(p16d, 1);
    resetModel();
    queues.writer.push((() => { throw new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 1000201 tokens > 1000000 maximum" } },
      "prompt is too long: 1000201 tokens > 1000000 maximum", new Headers()); }) as any);
    await runAgentOnce({ skipReconcile: true });
    same("E.12d **الطلبُ أطولُ من النافذة ⟵ `context_too_long`** (لا «رفضت الخدمة» عامّة، ولا إعادة)", [(await jobsOf(p16d))[0].status, (await jobsOf(p16d))[0].error_code, writerCalls().length],
      ["failed", "context_too_long", 1]);
    const p16e = await patient("سياق كبير");
    await sign(p16e); await waitJobs(p16e, 1);
    resetModel();
    queues.writer.push(msg([tu("get_protocol", { protocol_id: P })], "tool_use", { input_tokens: 200_000, cache_read_input_tokens: 480_000 }), msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.12e **السياقُ فوق الحدّ الليّن ⟵ «اكتفِ بالبحث» في النتيجة التالية**", [/Research budget/.test(JSON.stringify(writerCalls()[1]?.body.messages.at(-1))), (await jobsOf(p16e))[0].status],
      [true, "succeeded"]);
    const p16c = await patient("مهلة");
    await sign(p16c); await waitJobs(p16c, 1);
    setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60 });
    resetModel();
    queues.writer.push(async (c) => { await new Promise((_r, rej) => c.signal.addEventListener("abort", () => rej(new Anthropic.APIUserAbortError()))); return msg([]); });
    await runAgentOnce({ skipReconcile: true });
    setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
    same("E.19f **المهلةُ ⟵ للطابور بإخفاقٍ محسوب** (لا إلغاء)", [(await jobsOf(p16c))[0].status, (await jobsOf(p16c))[0].failures], ["queued", 1]);
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'x', finished_at = now() WHERE patient_id = $1 AND status = 'queued'`, [p16c]);
    const p17 = await patient("بلا إنهاء");
    await sign(p17); await waitJobs(p17, 1);
    resetModel();
    for (let i = 0; i < 3; i++) queues.writer.push(msg([{ type: "text", text: "thinking out loud" }], "end_turn"));
    await runAgentOnce({ skipReconcile: true });
    same("E.12ب **بلا أداة إنهاء بعد تذكيرين ⟵ `no_submission`**", [(await jobsOf(p17))[0].error_code, writerCalls().length, (writerCalls()[1]?.body.messages.at(-1) as any)?.content?.[0]?.text?.startsWith("Finish now")],
      ["no_submission", 3, true]);
    const p18 = await patient("إنهاءان");
    await sign(p18); await waitJobs(p18, 1);
    resetModel();
    queues.writer.push(msg([tu("ask_questions", { questions: [{ id: "a", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "x", affects: "history" }] }), tu("submit_plan", libFor())]),
      msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("E.12c **أداتا إنهاء في دورٍ واحد ⟵ لا تُنفَّذ أيٌّ منهما**", [((writerCalls()[1]?.body.messages.at(-1) as any)?.content ?? []).map((b: any) => b.is_error), (await jobsOf(p18))[0].status],
      [[true, true], "succeeded"]);
    const p19 = await patient("حرجة");
    await sign(p19); await waitJobs(p19, 1);
    resetModel();
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(revise("critical", "c1"), revise("critical", "c1"), revise("critical", "c1"));
    await runAgentOnce({ skipReconcile: true });
    same("E.13b **ملاحظةٌ حرجة لم تُحلّ بعد جولتين ⟵ فشلٌ ولا خطّة**", [(await jobsOf(p19))[0].error_code, await planOfJob(Number((await jobsOf(p19))[0].id)), writerCalls().length],
      ["unresolved_critical", null, 3]);
    //  (الكلفة) **الكبيرةُ وحدها لا تُعيد الكاتب**: جولةُ كاتبٍ واحدة ومراجعٌ واحد، والملاحظةُ «لم تُحلّ» للمعتمِد.
    const p19m = await patient("كبيرة فقط");
    await sign(p19m); await waitJobs(p19m, 1);
    resetModel();
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(revise("major", "m1"), pass(), pass());
    await runAgentOnce({ skipReconcile: true });
    const j19m = (await jobsOf(p19m))[0];
    same("E.13m **ملاحظاتٌ كبيرة فقط ⟵ لا جولةَ كاتبٍ ثانية**: الوظيفةُ نجحت والكبيرةُ «لم تُحلّ» على الاقتراح ليُقرّ بها المعتمِد",
      [j19m.status, writerCalls().length, calls.filter((c) => c.role === "reviewer").length, (j19m.result?.unresolved?.reviewer ?? []).map((i: any) => [i.id, i.severity]),
        Boolean(await planOfJob(Number(j19m.id)))], ["succeeded", 1, 1, [["m1", "major"]], true]);
    //  (الكلفة) **الحرجةُ تُعيده، وسياقُ المعاينة يُقرأ من المخزّن في الجولة الثانية**: كتلةٌ ثابتة بنقطة تخزين ساعةً قبل نصّ الجولة.
    const p19c = await patient("حرجة ثم سليمة");
    await sign(p19c); await waitJobs(p19c, 1);
    resetModel();
    for (let i = 0; i < 2; i++) queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(revise("critical", "c2"), pass());
    await runAgentOnce({ skipReconcile: true });
    const rcC = calls.filter((c) => c.role === "reviewer").map((c) => (c.body.messages[0] as any).content as any[]);
    const cacheIdx = (bs: any[]) => bs.findIndex((b) => b.cache_control?.ttl === "1h");
    const roundIdx = (bs: any[]) => bs.findIndex((b) => /^REVIEW TASK — round \d/.test(String(b.text ?? "")));
    same("E.13r2 **الحرجةُ ⟵ جولةُ كاتبٍ ثانية ومراجعٌ ثانٍ؛ والسياقُ في الجولتين كتلةٌ واحدةٌ حرفاً بنقطة تخزين ساعةً قبل نصّ الجولة** (فتُقرأ الثانيةُ من المخزّن)",
      [(await jobsOf(p19c))[0].status, writerCalls().length, rcC.length, rcC.map(cacheIdx), rcC.map(roundIdx), rcC.map((bs) => String(bs[cacheIdx(bs)]?.text ?? "").startsWith("CONTEXT (JSON)")),
        rcC[0]?.[cacheIdx(rcC[0])]?.text === rcC[1]?.[cacheIdx(rcC[1])]?.text, rcC.map((bs) => /round (\d)/.exec(String(bs[roundIdx(bs)]?.text))?.[1]),
        rcC.map((bs) => bs.filter((b: any) => b.cache_control).length)],
      ["succeeded", 2, 2, [0, 0], [1, 1], [true, true], true, ["1", "2"], [1, 1]]);
    //  (الكلفة) قرارُ إعادة الكاتب يقرأ القيودَ من مصدر الاعتماد نفسِه: الحيّةُ **وأحدثُ معاينةٍ موقّعة بأيّ استمارة** (`examConstraintsUnion`).
    const p19u = await patient("قيد في معاينة أخرى");
    await sign(p19u, { notes: "تجنب رفع الأحمال والانحناء والالتواء حتى المراجعة" }, S.spec, false);
    same("RV.0c **قيدٌ في أحدث معاينةٍ موقّعة يُعدّ ولو لم تكن المعاينةُ الحيّة للوظيفة** (كما في الاعتماد)",
      [(await examConstraintsUnion(db, p19u, null, [])).length > 0], [true]);
    //  خارجَ مرشّحي المصالِح الدوريّ في ما بعده (N.6 يمسح بحدٍّ واحد).
    for (const pid of [p19m, p19c, p19u]) {
      await softDeletePatient({ patientId: pid, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    }
    const p20 = await patient("فارغة");
    await sign(p20); await waitJobs(p20, 1);
    resetModel();
    const emptyOol = () => msg([tu("submit_plan", oolPlan({ devices: [], phases: [phase([])], sources: [] }))]);
    queues.writer.push(toOol(), emptyOol(), emptyOol(), emptyOol());
    await runAgentOnce({ skipReconcile: true });
    same("E.14 **بلا جهازٍ ولا تمرين ⟵ فشلٌ بسببه**", [(await jobsOf(p20))[0].error_code, calls.filter((c) => c.role === "reviewer").length], ["empty_plan", 0]);
    const p21 = await patient("ميزانية");
    await sign(p21); await waitJobs(p21, 1);
    resetModel();
    queues.writer.push(toOol(), msg([...searchBlocks("lbp", NICE, "t"), tu("get_protocol", { protocol_id: P })], "tool_use", { server_tool_use: { web_search_requests: 61, web_fetch_requests: 0 } }),
      msg([...searchBlocks("lbp", NICE, "t"), tu("get_protocol", { protocol_id: P })], "tool_use", { server_tool_use: { web_search_requests: 30, web_fetch_requests: 0 } }));
    await runAgentOnce({ skipReconcile: true });
    same("E.21 **حدُّ البحث خارجَ المكتبة** (٦٠): ملاحظةٌ في النتيجة التالية، وفوق مرّةٍ ونصف ⟵ فشل",
      [/Research budget/.test(JSON.stringify(writerCalls()[2]?.body.messages.at(-1))), (await jobsOf(p21))[0].error_code], [true, "research_budget"]);
    const p21b = await patient("ميزانية لكل دور");
    await sign(p21b); await waitJobs(p21b, 1);
    resetModel();
    queues.writer.push(msg([...searchBlocks("lbp", NICE, "t"), tu("submit_plan", libFor())], "tool_use", { server_tool_use: { web_search_requests: 7, web_fetch_requests: 0 } }));
    queues.reviewer.push(msg([...searchBlocks("lbp review", NICE, "t"), tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: [] })], "tool_use",
      { server_tool_use: { web_search_requests: 5, web_fetch_requests: 0 } }));
    await runAgentOnce({ skipReconcile: true });
    same("E.21ب **ميزانيةٌ لكلّ دور** (وضعُ المكتبة): الكاتبُ ٧ والمراجعُ ٥ (معاً فوق حدّ أيٍّ منهما) ⟵ تُكتب الخطّة، والعدّاداتُ بالدور في النتيجة",
      [(await jobsOf(p21b))[0].status, (await jobsOf(p21b))[0].result?.usage?.web?.writer?.searches, (await jobsOf(p21b))[0].result?.usage?.web?.reviewer?.searches],
      ["succeeded", 7, 5]);
    const p22 = await patient("hussein ali");
    await sign(p22); await waitJobs(p22, 1);
    resetModel();
    queues.writer.push(msg(searchBlocks(`hussein ali ${MARK} back pain`, NICE, "x"), "pause_turn"));
    await runAgentOnce({ skipReconcile: true });
    same("R.5ب **بحثٌ باسم المريض ⟵ يُوقف ويُسجَّل**", [(await jobsOf(p22))[0].error_code,
      (await q(`SELECT count(*) FROM audit_log WHERE entity_type = 'physio_agent_job' AND entity_id = $1 AND action = 'privacy_stop'`, [(await jobsOf(p22))[0].id]))[0].count], ["identifier_in_query", "1"]);

    console.log("\n── خ. خارج المكتبة ──");
    const p23 = await patient("خارج");
    await sign(p23); await waitJobs(p23, 1);
    resetModel();
    const oolSub = (over: Record<string, unknown> = {}) => oolPlan({ devices: [dev("shockwaves", { btl_model_id: "fswt", fallback: [{ key: "energy_flux_mj_mm2", value: 0.12, unit: "mJ/mm2", source: GUIDE },
      { key: "frequency_hz", value: 4, unit: "Hz", source: GUIDE }, { key: "shocks", value: 2000, unit: "shocks", source: GUIDE }] })],
      phases: [phase([exRow(EX1), { exercise_id: null, proposed_key: "new1", sets: 2, reps: 10, hold_seconds: 0, rest_seconds: null, dose_note_ar: null, dose_note_en: null, why_en: null }])],
      proposed_cards: [card({ key: "new1", source_url: GUIDE })], sources: [{ title: "Guide", url: GUIDE, org: "Org", year: 2024, used_for: "dose" }], ...over });
    queues.writer.push(toOol(), msg([tu("submit_plan", oolSub())]),
      msg([...fetchBlocks(GUIDE), tu("submit_plan", oolSub())], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }),
      msg([tu("submit_plan", oolSub())]));
    queues.reviewer.push(pass(), pass());
    queues.auditor.push(auditMsg("concerns", "a1", "major"), auditMsg("concerns", "a2", "major"));
    await runAgentOnce({ skipReconcile: true });
    const j23 = (await jobsOf(p23))[0];
    const plan23 = await planOfJob(Number(j23.id));
    same("E.13 **مصدرٌ لم يُفتح ⟵ «راجِع»؛ ثمّ المراجعُ ثمّ المدقّق ⟵ إصلاحٌ ⟵ المراجعُ مرّةً أخرى ⟵ المدقّقُ مرّةً أخيرة، والكبيرةُ تبقى»**",
      [JSON.parse((writerCalls()[2]?.body.messages.at(-1) as any)?.content?.[0]?.content ?? "{}").blockingGateIssues?.map((b: any) => b.code), calls.filter((c) => c.role === "reviewer").length,
        calls.filter((c) => c.role === "auditor").length, j23.status, plan23?.out_of_library, j23.result?.unresolved?.auditor?.map((i: any) => i.id)],
      [["source_not_fetched", "source_not_fetched"], 2, 2, "succeeded", true, ["a2"]]);
    same("E.13c **الاعتمادُ بلا إقرارٍ بالكبيرة ⟵ ٤٠٠**", (await call("POST", `/api/physio/plans/${plan23.id}/approve`, S.admin, await approveBody(plan23.id, [], S.admin))).json?.code,
      "opus_ack_required");
    const ap23 = await call("POST", `/api/physio/plans/${plan23.id}/approve`, S.admin, await approveBody(plan23.id, ["a2"], S.admin));
    const dp = ap23.json?.draftProtocolId ? (await q(`SELECT * FROM physio_protocols WHERE id = $1`, [ap23.json.draftProtocolId]))[0] : null;
    const dpDev = dp ? (await q(`SELECT params FROM physio_protocol_devices WHERE protocol_id = $1`, [dp.id]))[0]?.params : null;
    same("E.16 **«خارج المكتبة» يصير بروتوكولاً مسوّدة** بنصّه العامّ وبطاقاته مسوّدة وإعداداتِ الموجات بخاناتها، والإقرارُ في التدقيق",
      [ap23.status, dp?.status, dp?.origin, dp?.code, /لأنّ/.test(JSON.stringify(dp)), dpDev && Object.fromEntries(Object.entries(dpDev).sort()),
        (await q(`SELECT status FROM physio_exercises WHERE code = $1`, [`opus-${plan23.id}-new1`]))[0]?.status,
        (await q(`SELECT new_values FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'approve'`, [plan23.id]))[0]?.new_values?.includes?.("a2") ??
          JSON.stringify((await q(`SELECT new_values FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'approve'`, [plan23.id]))[0]?.new_values).includes("a2")],
      [200, "draft", "opus", `opus-${plan23.id}`, false, { energyMj: "0.12", frequencyHz: "4", impulses: "2000", mode: "focused" }, "draft", true]);
    //  §4.ix — **ومسوّدةُ Bionic AI تدخل فهرسَ المكتبة للوظيفة التالية** («تخزن البروتوكول الجديد وتضيفه للـ٤٤») — بحالها، والمعتمَدُ مقدَّم.
    same("E.16ب **ومسوّدةُ Bionic AI تدخل فهرسَ المكتبة للوظيفة التالية** بحالها (§4.ix)",
      (await libraryIndex(db)).filter((l) => l.id === ap23.json?.draftProtocolId).map((l) => [l.approved, l.origin]), [[false, "opus"]]);
    same("E.16ج والخطّةُ أخذت بطاقتَها المقترحة", (await q(`SELECT count(*) FROM physio_plan_phase_exercises pe JOIN physio_plan_phases ph ON ph.id = pe.phase_id
      JOIN physio_exercises e ON e.id = pe.exercise_id WHERE ph.plan_id = $1 AND e.code = $2`, [plan23.id, `opus-${plan23.id}-new1`]))[0].count, "1");

    console.log("\n── خ٢. سؤالٌ في جولة إصلاح المدقّق ⟵ يُردّ (§4.iw) ──");
    const p23q = await patient("سؤال بعد المدقق");
    await sign(p23q); await waitJobs(p23q, 1);
    resetModel();
    queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolSub())], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }),
      msg([tu("ask_questions", { questions: [{ id: "qa1", text_ar: "هل يمارس الرياضة؟", why_en: "load", affects: "history" }] })]),
      msg([tu("submit_plan", oolSub({ alerts_ar: ["اسأل إن كان يمارس الرياضة"] }))]));
    queues.reviewer.push(pass(), pass());
    queues.auditor.push(auditMsg("concerns", "a9", "major"), auditMsg("pass"));
    await runAgentOnce({ skipReconcile: true });
    const j23q = (await jobsOf(p23q))[0];
    const w23q = writerCalls();
    same("E.13q **سؤالٌ في جولة إصلاح المدقّق ⟵ يُردّ «اكتبه تنبيهاً»** (§4.iw)، والكاتبُ يقدّم فالمراجعُ والمدقّق، ولا «يسأل»",
      [j23q.status, j23q.question_rounds, w23q.some((c) => /Questions are disabled/.test(JSON.stringify(c.body.messages.at(-1)))),
        calls.filter((c) => c.role === "auditor").length], ["succeeded", 0, true, 2]);
    {
      //  (الكلفة) المدقّقُ يُشغَّل مرّةً وبادئتُه لا يشاركها المراجع ⟵ سياقُه بخمس دقائق (بلا `ttl`)؛ والمراجعُ بساعة.
      const ctxOf = (role: string) => ((calls.find((c) => c.role === role)?.body.messages[0] as any)?.content ?? []).find((b: any) => String(b.text ?? "").startsWith("CONTEXT (JSON)"));
      same("E.13r3 **سياقُ المدقّق بنقطة تخزين خمس دقائق (بلا ساعة)، والمراجعُ بساعة**", [ctxOf("auditor")?.cache_control, ctxOf("reviewer")?.cache_control],
        [{ type: "ephemeral" }, { type: "ephemeral", ttl: "1h" }]);
    }

    console.log("\n── خ٣. مدخلاتُ «خارج المكتبة» قبل محادثتها (تقرير وكيل كروم — D2) ──");
    {
      //  تقريرُ وكيل كروم: حاصراتُ بيتا والرجفانُ بلا جواب، و«لا بروتوكولَ يناسب» ⟵ بحثٌ في الإرشادات سبعَ دقائق ثمّ «أكمل في المعاينة».
      //  الآن: الطلبُ يُعرف عند الانتقال قبل أيّ نداءٍ للنموذج في محادثة «خارج المكتبة» — بالرسالة نفسِها وأسماءِ الخانات.
      const pD2 = await patient("خارج بلا بيتا");
      const eD2 = await sign(pD2, { diagnosis: "ألمٌ مزمن غيرُ مألوف في الساق منذ سنة", assessment: minimalExamV3() });
      await waitJobs(pD2, 1);
      resetModel();
      queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolSub())], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }),
        msg([tu("submit_plan", oolSub())]), msg([tu("submit_plan", oolSub())]));
      queues.reviewer.push(pass(), pass());
      queues.auditor.push(auditMsg("pass"), auditMsg("pass"));
      await runAgentOnce({ skipReconcile: true });
      const jD2 = (await jobsOf(pD2))[0];
      const vD2: any = jobView(jobOf(jD2));
      same("D2.1 **«لا بروتوكولَ يناسب» ومدخلاتُ الشدّة ناقصة ⟵ تقف الوظيفةُ عند الانتقال** `exam_confirmation_needed` بأسماء الخانات، **ونداءٌ واحد للنموذج** (لا محادثةَ «خارج المكتبة»)",
        [jD2.status, jD2.error_code, jD2.error_detail, calls.length, writerCalls().length, jD2.result?.protocolFirst?.switchedToOol ?? null],
        ["failed", "exam_confirmation_needed", "core.betaBlocker,core.atrialFibrillation,core.weightKg", 1, 1, true]);
      same("D2.2 والرسالةُ للفاحص بالخانات الثلاث وتُعلَّم بالأحمر",
        [/بيتا/.test(String(vD2.errorDetailAr ?? "")) && /الأذين/.test(String(vD2.errorDetailAr ?? "")), vD2.errorFields],
        [true, ["core.betaBlocker", "core.atrialFibrillation", "core.weightKg"]]);
      //  وعند طلب «تعديل» خطّةٍ نمطُها وبروتوكولُها مقفولان: «خارج المكتبة» أو بروتوكولُ شدّةٍ عالية ⟵ ٤٠٩ بالخانات عند الطلب (لا تشغيلَ مدفوع)،
      //  وبروتوكولٌ عاديّ يمضي إلى إذن الباب كما كان.
      {
        const hi = (await q(`SELECT id FROM physio_protocols WHERE code = 'stroke-chronic-adult'`))[0]?.id;
        const lo = (await q(`SELECT id FROM physio_protocols WHERE code <> ALL($1::text[]) AND origin = 'library' ORDER BY id LIMIT 1`, [["stroke-subacute-adult", "stroke-chronic-adult",
          "parkinsons-geriatric", "multiple-sclerosis-adult", "axial-spa-adult", "rheumatoid-arthritis-adult", "osteoporosis-falls-geriatric", "sci-incomplete-adult"]]))[0]?.id;
        const tryAmend = async (plan: Record<string, unknown>) => {
          try {
            await db.transaction((tx) => enqueueReviseTx(tx, { plan: { id: 0, patient_id: pD2, branch_id: B1, ...plan }, scope: "amend", note: "خفّف الجرعة", baseVersion: 1, examId: eD2,
              actor: { userId: ADMIN, name: "م", isAdmin: true },
              aiUse: async () => ({ denial: { status: 403, error: "توقّف الاختبار", code: "test_stop", extra: {} } }) }));
            return ["enqueued"];
          } catch (e: any) { return [e?.status, e?.code, e?.extra?.fields ?? null]; }
        };
        same("D2.5 **طلبُ «تعديل» خطّةٍ «خارج المكتبة» أو على بروتوكول شدّةٍ عالية ⟵ ٤٠٩ `exam_confirmation_needed` بالخانات عند الطلب**، والعاديُّ يمضي",
          [await tryAmend({ out_of_library: true, protocol_id: null }), await tryAmend({ out_of_library: false, protocol_id: hi }),
            await tryAmend({ out_of_library: false, protocol_id: lo }), Boolean(hi && lo)],
          [[409, "exam_confirmation_needed", ["core.betaBlocker", "core.atrialFibrillation", "core.weightKg"]],
            [409, "exam_confirmation_needed", ["core.betaBlocker", "core.atrialFibrillation", "core.weightKg"]], [403, "test_stop", null], true]);
      }
      //  وبعد إكمالها: «خارج المكتبة» كما كان (لا منعَ زائد).
      await park0();
      const pD2b = await patient("خارج ببيتا");
      await sign(pD2b, { diagnosis: "ألمٌ مزمن غيرُ مألوف في الساق منذ سنة", assessment: minimalExamV3({ core: { betaBlocker: "no", atrialFibrillation: "no", weightKg: 80 } }) });
      await waitJobs(pD2b, 1);
      resetModel();
      //  الموجاتُ الصادمة ممنوعةٌ بلا مجموعة (اتّحادُ الموانع) — فالخطّةُ بجهازٍ مسموح.
      const oolElectro = () => oolSub({ devices: [dev("electro")] });
      queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolElectro())], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }));
      queues.reviewer.push(pass());
      queues.auditor.push(auditMsg("pass"));
      await runAgentOnce({ skipReconcile: true });
      const jD2b = (await jobsOf(pD2b))[0];
      same("D2.3 **والمدخلاتُ مسجَّلة ⟵ «خارج المكتبة» يكتب كما كان**", [jD2b.status, writerCalls().length, (await planOfJob(Number(jD2b.id)))?.out_of_library],
        ["succeeded", 2, true]);
      //  الاستئنافُ من نقطة `submitted` في «خارج المكتبة» (إعادةُ نشرٍ في أثناء البوّابات): الكاتبُ لا يصلح خانةَ معاينة — تقف بلا نداء.
      await park0();
      const pD2c = await patient("خارج استئناف");
      await sign(pD2c, { diagnosis: "ألمٌ مزمن غيرُ مألوف في الساق منذ سنة", assessment: minimalExamV3() });
      const [jD2c0] = await waitJobs(pD2c, 1);
      await q(`UPDATE physio_agent_jobs SET checkpoint = $2::jsonb WHERE id = $1`, [jD2c0.id, JSON.stringify({ stage: "submitted", pendingInput: oolSub(),
        submissionsBefore: 0, writerMode: "out_of_library", oolReason: "no library protocol fits", pf: { passMode: "out_of_library", switchedToOol: true, startMode: "library", candidates: [] } })]);
      resetModel();
      queues.writer.push(msg([tu("submit_plan", oolSub())]), msg([tu("submit_plan", oolSub())]), msg([tu("submit_plan", oolSub())]));
      await runAgentOnce({ skipReconcile: true });
      const jD2c = (await jobsOf(pD2c))[0];
      same("D2.4 **الاستئنافُ بخطّة «خارج المكتبة» ومدخلاتُها ناقصة ⟵ تقف بلا أيّ نداءٍ للنموذج** (لا «راجِع» للكاتب على خانةٍ لا يملكها)",
        [jD2c.status, jD2c.error_code, jD2c.error_detail, calls.length], ["failed", "exam_confirmation_needed", "core.betaBlocker,core.atrialFibrillation,core.weightKg", 0]);
      await park0();
      //  §4.iz (المراجعة) — **بروتوكولُ الشدّة العالية من المكتبة كذلك**: خطّةٌ على «الجلطة المزمنة» ومدخلاتُ الشدّة ناقصة ⟵ للفاحص بعد جولة الكاتب الأولى،
      //  لا «راجِع» حتى آخر الجولات (الكاتبُ لا يملك الخانة، و«راجِع» تدفعه إلى بروتوكولٍ لا يناسب التشخيص).
      const strokeId = Number((await q(`SELECT id FROM physio_protocols WHERE code = 'stroke-chronic-adult'`))[0]?.id);
      const pD2d = await patient("شدة عالية مكتبة");
      await sign(pD2d, { diagnosis: "ألمٌ مزمن غيرُ مألوف في الساق منذ سنة", assessment: minimalExamV3() });
      await waitJobs(pD2d, 1);
      resetModel();
      queues.writer.push(msg([tu("submit_plan", libFor({ protocol_id: strokeId }))]), msg([tu("submit_plan", libFor({ protocol_id: strokeId }))]),
        msg([tu("submit_plan", libFor({ protocol_id: strokeId }))]), msg([tu("submit_plan", libFor({ protocol_id: strokeId }))]));
      queues.reviewer.push(pass(), pass(), pass());
      queues.auditor.push(auditMsg("pass"), auditMsg("pass"));
      await runAgentOnce({ skipReconcile: true });
      const jD2d = (await jobsOf(pD2d))[0];
      same("D2.6 **خطّةُ مكتبةٍ على بروتوكول شدّةٍ عالية ومدخلاتُها ناقصة ⟵ للفاحص بعد جولة الكاتب الأولى** بأسماء الخانات (لا «راجِع» على خانةٍ لا يملكها)",
        [jD2d.status, jD2d.error_code, jD2d.error_detail, writerCalls().length, calls.length, Number.isFinite(strokeId)],
        ["failed", "exam_confirmation_needed", "core.betaBlocker,core.atrialFibrillation,core.weightKg", 1, 1, true]);
      await park0();
      //  §4.iz (المراجعة) — **والقائمةُ القصيرة كلُّها شدّةٌ عالية** (تشخيصُ جلطةٍ مزمنة يطابق بروتوكولَي الجلطة وحدهما) ⟵ قبل أيّ نداءٍ للنموذج.
      const pD2e = await patient("جلطة بلا بيتا");
      await sign(pD2e, { diagnosis: "جلطة دماغية مزمنة منذ سنتين مع ضعف الجانب الأيمن", assessment: minimalExamV3({ core: { group: "neuro_adult" }, module: { condition: "stroke" } }) });
      await waitJobs(pD2e, 1);
      resetModel();
      queues.writer.push(msg([tu("submit_plan", libFor({ protocol_id: strokeId }))]));
      setProtocolFirstForTests(true);
      try { await runAgentOnce({ skipReconcile: true }); } finally { setProtocolFirstForTests(false); }
      const jD2e = (await jobsOf(pD2e))[0];
      const candD2e: string[] = (jD2e.result?.protocolFirst?.candidates ?? []).map((c: any) => c.code);
      same("D2.7 **القائمةُ القصيرة كلُّها بروتوكولاتُ شدّةٍ عالية ومدخلاتُها ناقصة ⟵ تقف بلا أيّ نداءٍ للنموذج** `exam_confirmation_needed` بالخانات",
        [jD2e.status, jD2e.error_code, jD2e.error_detail, calls.length, candD2e.length > 0 && candD2e.every((c) => c.startsWith("stroke-"))],
        ["failed", "exam_confirmation_needed", "core.betaBlocker,core.atrialFibrillation,core.weightKg", 0, true]);
      await park0();
      //  انتهى السيناريو — المرضى إلى السلّة فلا يصيرون مرشّحين للمصالِح في ما بعده (N.6 بحدٍّ واحد).
      for (const pid of [pD2, pD2b, pD2c, pD2d, pD2e]) {
        await softDeletePatient({ patientId: pid, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
      }
    }

    console.log("\n── ر. مراجعةُ المرحلة: العاملُ والحفظُ واللوح ──");
    //  بوّابةٌ تغلق عند الحفظ (البروتوكولُ أُرشف بعد المراجعة) ⟵ الوظيفةُ تفشل في معاملة الحفظ، **والتنبيهُ يصل**، والسببُ على اللوح بالعربية.
    const pg1 = await patient("بوابة عند الحفظ");
    const eg1 = await sign(pg1); await waitJobs(pg1, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(async () => { await q(`UPDATE physio_protocols SET is_archived = true WHERE id = $1`, [P]); return pass(); });
    const bg1 = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    await q(`UPDATE physio_protocols SET is_archived = false WHERE id = $1`, [P]);
    const jg1 = (await jobsOf(pg1))[0];
    const og1 = await call("GET", `/api/physio/exams/${eg1}/opus-job`, S.spec);
    //  §4.jk — المؤرشفُ عند الحفظ صار تنبيهاً (قاعدةُ المالك «التنبيه بدل الحظر»): الخطّةُ تُحفظ والتنبيهُ في سجلّ البوّابات، والمعتمِدون يُنبَّهون.
    same("N.1 **بروتوكولٌ أُرشف عند الحفظ ⟵ تُحفظ الخطّةُ بتنبيه `protocol_archived`** (§4.jk — كان يُفشل الوظيفة)، ويُنبَّه المعتمِدون، ولا موانعَ على اللوح",
      [jg1.status, jg1.error_code, (jg1.result?.gateLog ?? []).filter((e: any) => e.code === "protocol_archived").map((e: any) => e.kind).slice(-1)[0],
        (await outbox("physio_opus_plan_ready", bg1)).length > 0, og1.json?.job?.blockingGates ?? []],
      ["succeeded", null, "warning", true, []]);
    same("N.1ب **وأخذُ الوظيفة يُكتب في التدقيق** (`claim`)",
      Number((await q(`SELECT count(*) FROM audit_log WHERE entity_type = 'physio_agent_job' AND entity_id = $1 AND action = 'claim'`, [jg1.id]))[0].count) >= 1, true);

    //  «اكتب» لا يُعرض حيث يردّه الخادم: معاينةٌ أقدم ⟵ `not_newest` وسببُه؛ والأحدثُ بلا عائق ⟵ يُعرض.
    const pg2 = await patient("معاينتان");
    const eg2a = await sign(pg2); await waitJobs(pg2, 1);
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now() WHERE patient_id = $1`, [pg2]);
    const eg2b = await sign(pg2); await waitJobs(pg2, 2);
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now() WHERE patient_id = $1 AND status IN ('queued','running','needs_answers')`, [pg2]);
    const old2 = await call("GET", `/api/physio/exams/${eg2a}/opus-job`, S.spec);
    const new2 = await call("GET", `/api/physio/exams/${eg2b}/opus-job`, S.spec);
    const try2 = await call("POST", `/api/physio/exams/${eg2a}/opus-plan`, S.spec, {});
    same("N.2 **«اكتب» على معاينةٍ أقدم لا يُعرض وسببُه يُقال** — بالفحص نفسِه الذي يردّ به الخادم",
      [old2.json?.canRun, old2.json?.runBlocked?.code, try2.status, try2.json?.code, new2.json?.canRun, new2.json?.runBlocked], [false, "not_newest", 409, "not_newest", true, null]);

    //  الملخّصُ على صفّ المعاينة يحمل حالَ الخطّة — فلا يبقى «بانتظار الاعتماد» بعد الاعتماد عند مَن لا يقرأ الوظيفة.
    const pg3 = await patient("حال الخطة");
    const eg3 = await sign(pg3); await waitJobs(pg3, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const sum3 = async () => ((await call("GET", `/api/medical/patients/${pg3}/exams`, S.spec)).json?.exams ?? []).find((e: any) => e.id === eg3)?.opusJob?.planStatus ?? null;
    const before3 = await sum3();
    const pl3 = await planOfJob(Number((await jobsOf(pg3))[0].id));
    await call("POST", `/api/physio/plans/${pl3.id}/approve`, S.admin, await approveBody(pl3.id, [], S.admin));
    const blocked3 = await call("GET", `/api/physio/exams/${eg3}/opus-job`, S.spec);
    const st3 = ((await jobsOf(pg3))[0].stages ?? []) as { stage: string; noteAr?: string }[];
    same("N.3م **ملاحظاتُ المراحل على اللوح** — عددٌ بلا محتوى الخطّة", [st3.find((x) => x.stage === "gates")?.noteAr, st3.find((x) => x.stage === "review")?.noteAr],
      ["البوّاباتُ في الشيفرة: عدّلت أو حذفت قيمةً واحدة", "المراجع: لا ملاحظات"]);
    same("N.3 **ملخّصُ صفّ المعاينة يحمل حالَ خطّة Bionic AI** (منتظرة ⟵ معتمَدة)، والمعتمَدةُ تمنع «اكتب» بسببها",
      [before3, await sum3(), blocked3.json?.runBlocked?.code], ["pending", "approved", "has_active_plan"]);

    //  طلبُ إلغاءٍ وصل ثمّ إطفاءٌ قبل النبضة ⟵ لا تبقى «بالدور» بطلب إلغاءٍ لا يأخذها أحد.
    const pg4 = await patient("الغاء ثم اطفاء");
    await sign(pg4); await waitJobs(pg4, 1);
    const jg4 = (await jobsOf(pg4))[0];
    await q(`UPDATE physio_agent_jobs SET cancel_requested = true, cancel_reason = 'gate_closed' WHERE id = $1`, [jg4.id]);
    await recoverStale();
    same("N.4 **المنتظرةُ بطلب إلغاء تُلغى عند النبضة** (لا تحبس المريض)", [(await jobsOf(pg4))[0].status, (await jobsOf(pg4))[0].error_code], ["cancelled", "gate_closed"]);
    //  ومسارُ الإطفاء نفسُه: إلغاءٌ مطلوب أثناء التشغيل ثمّ إطفاء ⟵ تُلغى، لا تعود للطابور.
    const pg4b = await patient("الغاء اثناء التشغيل");
    await sign(pg4b); await waitJobs(pg4b, 1);
    resetModel();
    queues.writer.push(async (c) => {
      const jid = Number((await jobsOf(pg4b))[0].id);
      await q(`UPDATE physio_agent_jobs SET cancel_requested = true, cancel_reason = 'cancelled_by_user' WHERE id = $1`, [jid]);
      setImmediate(() => releaseAllForTests());
      await new Promise((_r, rej) => c.signal.addEventListener("abort", () => rej(new Anthropic.APIUserAbortError())));
      return msg([]);
    });
    await runAgentOnce({ skipReconcile: true });
    same("N.4ب **إلغاءٌ مطلوب ثمّ إطفاءُ الخادم ⟵ «أُلغيت»** لا «بالدور»", [(await jobsOf(pg4b))[0].status, (await jobsOf(pg4b))[0].error_code], ["cancelled", "cancelled_by_user"]);

    //  رمزٌ لكلّ أخذ: تشغيلٌ قديم استُعيدت وظيفتُه وأخذها العاملُ نفسُه ثانيةً لا يكتب شيئاً.
    const pg5 = await patient("رمز لكل اخذ");
    await sign(pg5); await waitJobs(pg5, 1);
    const firstClaim = await claimOne("same-worker");
    await q(`UPDATE physio_agent_jobs SET heartbeat_at = now() - interval '6 minutes' WHERE id = $1`, [firstClaim!.id]);
    await recoverStale();
    const secondClaim = await claimOne("same-worker");
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runClaimed(firstClaim!, "same-worker");
    const mid5 = (await jobsOf(pg5))[0];
    same("N.5 **الرمزُ لكلّ أخذ**: الأخذُ الثاني للعامل نفسِه برمزٍ آخر، والتشغيلُ القديم لا يكتب (صفرُ نداءٍ للنموذج)",
      [firstClaim?.lockedBy?.startsWith("same-worker:"), secondClaim?.id === firstClaim?.id, secondClaim?.lockedBy !== firstClaim?.lockedBy, mid5.status, mid5.locked_by === secondClaim?.lockedBy, calls.length],
      [true, true, true, "running", true, 0]);
    await runClaimed(secondClaim!, "same-worker");
    same("N.5ب والأخذُ الجديد يُكمل", (await jobsOf(pg5))[0].status, "succeeded");

    //  ما يعمل في هذه النسخة لا يُستعاد ولو تأخّر نبضُه (انقطاعُ القاعدة) — فلا يعمل عليه تشغيلان في العامل نفسِه.
    {
      const pi = await patient("لا يستعاد ما يعمل");
      await sign(pi); await waitJobs(pi, 1);
      setAgentTimingForTests({ heartbeatMs: 10_000_000, staleMs: 50, runCapMs: 60_000 });
      resetModel();
      let midStatus: string | null = null;
      queues.writer.push(async () => {
        await wait(150);
        await recoverStale();
        midStatus = (await jobsOf(pi))[0].status;
        return msg([tu("submit_plan", libFor())]);
      });
      queues.reviewer.push(pass());
      await runAgentOnce({ skipReconcile: true });
      setAgentTimingForTests(null);
      same("N.5ج **الاستعادةُ لا تأخذ ما يعمل في هذه النسخة** ولو قدُم نبضُه", [midStatus, (await jobsOf(pi))[0].status, (await jobsOf(pi))[0].failures], ["running", "succeeded", 0]);
    }

    //  المصالِحُ الدوريّ لا يجوع: مرشّحون تخطّاهم (خطّةٌ قائمة، فرعٌ مغلق) وهم أحدثُ توقيعاً لا يحجبون المعاينةَ القابلة ولو كان الحدُّ واحداً.
    {
      const insExam = async (pid: number, branch: number, minutesAgo: number) => Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id,
          doctor_name, diagnosis, prescription, assessment, signed_at)
        SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb, now() - make_interval(mins => $5) FROM patient_cases pc
         WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [pid, branch, SPEC, JSON.stringify(completeExamV2()), minutesAgo]))[0].id);
      const blockedExams: number[] = [];
      for (let i = 0; i < 4; i++) {
        const bp = await patient(`مصالح محجوب ${i}`);
        await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, title_en, status, origin) VALUES ($1, $2, 'قائمة', 'active', 'approved', 'manual')`, [bp, B1]);
        blockedExams.push(await insExam(bp, B1, 10));
      }
      const cp = await patient("مصالح فرع مغلق", B3);
      const closedExam = await insExam(cp, B3, 20);
      await requestedBefore(cp, closedExam, B3);
      const okp = await patient("مصالح قابل");
      await requestedBefore(okp, await insExam(okp, B1, 30));
      await q(`DELETE FROM physio_agent_reconcile_skips`);
      const maxJobBefore = Number((await q(`SELECT COALESCE(max(id), 0) AS m FROM physio_agent_jobs`))[0].m);
      let scans = 0;
      for (; scans < 40 && (await jobsOf(okp)).length === 0; scans++) await reconcilerScan(1);
      same("N.6 **المصالِحُ الدوريّ لا يجوع**: ذو الخطّة القائمة خارجَ المرشّحين أصلاً، والمتخطّى يُذكَر (فرعٌ مغلق) فلا يعود، والقابلةُ تُوضع لها وظيفة",
        [(await jobsOf(okp)).length, (await jobsOf(okp))[0]?.trigger,
          (await q(`SELECT count(*) FROM physio_agent_reconcile_skips WHERE exam_id = ANY($1::int[])`, [blockedExams]))[0].count,
          (await q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [closedExam]))[0]?.reason, scans < 40],
        [1, "reconcile", "0", "branch_unavailable", true]);
      //  والمصالِحُ يعيد أيضاً ما ألغاه النظامُ لمرضى سبقوا (مراجعةُ Codex) — كلُّ ما وضعه هنا يُنظَّف فلا يأخذه العاملُ قبل ما بعده.
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', cancel_reason = 'cancelled_by_user', error = 'تنظيف', finished_at = now()
        WHERE (patient_id = $1 OR id > $2) AND status IN ('queued','running','needs_answers')`, [okp, maxJobBefore]);
    }

    //  ما يحفظه النظامُ عن المريض ومَن معه خارجَ صفّه (رقمُ الجنسية واسمُ المرافق والكفيل) في مجموعة الهويّة.
    {
      const rp = await patient("هوية المرافق");
      await q(`INSERT INTO patient_refund_requests (patient_id, case_id, case_type, branch_id, amount, reason, detail, companion_name, national_id)
        VALUES ($1, 1, 'physiotherapy', $2, 1000, 'r', 'd', 'زينب كاظم جواد', '199812345678')`, [rp, B1]);
      const { patientIds } = await import("./physio_agent/context");
      const idsR = await patientIds(db, rp);
      const red = redactAuthoredText("رافقته زينب كاظم جواد ورقمُ هويّته 199812345678", idsR);
      await q(`DELETE FROM patient_refund_requests WHERE patient_id = $1`, [rp]);
      same("R.7 **رقمُ الجنسية واسمُ المرافق في مجموعة الهويّة** ويُنقّيان", [red.includes("زينب كاظم"), red.includes("199812345678"), findAuthoredLeaks("رقم 199812345678", idsR).length > 0],
        [false, false, true]);
    }

    //  القفلُ الاستشاريّ قبل صفّ المريض في السلّة — فلا جمودَ مع حفظ خطّة Opus (قفلٌ ثمّ `FOR KEY SHARE`).
    {
      const dp = await patient("ترتيب الاقفال");
      const holder = await pool.connect();
      await holder.query("BEGIN");
      await holder.query(`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), $1)`, [dp]);
      const trash = softDeletePatient({ patientId: dp, reason: "اختبار ترتيب الأقفال", actor: { userId: ADMIN, displayName: "admin", isAdmin: true, role: "admin", scope: null } as any }).catch((e) => e);
      await wait(300);
      const probe = await pool.connect();
      let rowFree = false;
      try { await probe.query("BEGIN"); await probe.query(`SELECT id FROM patients WHERE id = $1 FOR UPDATE NOWAIT`, [dp]); rowFree = true; } catch { rowFree = false; }
      finally { await probe.query("ROLLBACK"); probe.release(); }
      await holder.query("ROLLBACK"); holder.release();
      const tr = await trash;
      same("N.7 **السلّةُ تنتظر قفلَ الوكيل قبل أن تقفل صفَّ المريض** (الترتيبُ المعاكس جمودٌ مع حفظ الخطّة)",
        [rowFree, tr instanceof Error ? tr.message : "ok", Boolean((await q(`SELECT deleted_at FROM patients WHERE id = $1`, [dp]))[0].deleted_at)], [true, "ok", true]);
    }

    console.log("\n── د. القِدَم والحذف ──");
    const p24 = await patient("قديمة");
    const e24 = await sign(p24); await waitJobs(p24, 1);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", libFor())]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const plan24 = await planOfJob(Number((await jobsOf(p24))[0].id));
    const revOk = await call("PATCH", `/api/medical/exams/${e24}`, S.spec, { caseType: "physiotherapy", notes: "تنقيح", diagnosis: "ألم أسفل الظهر المزمن", prescription: {},
      assessment: completeExamV2({ core: { painNow: 3 } }) });
    await wait(300);
    same("E.17 **تنقيحُ المعاينة ⟵ الخطّةُ قدُمت فلا تُعتمد، وتخرج من الشارة**", [revOk.status, (await q(`SELECT opus_stale_reason FROM physio_plans WHERE id = $1`, [plan24.id]))[0].opus_stale_reason,
      (await call("POST", `/api/physio/plans/${plan24.id}/approve`, S.sup, await approveBody(plan24.id, [], S.sup))).json?.code,
      (await call("GET", `/api/physio/opus-plans?view=pending`, S.sup)).json?.rows?.some((r: any) => r.id === plan24.id)], [200, "exam_changed", "opus_plan_stale", false]);
    same("E.17ج **والقِدَمُ يُكتب في التدقيق** بسببه", (await q(`SELECT new_values FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'opus_stale'`, [plan24.id]))
      .map((r) => (typeof r.new_values === "string" ? JSON.parse(r.new_values) : r.new_values)?.reason), ["exam_changed"]);
    same("E.17ب الحذفُ للمعتمِد وحده", [(await call("POST", `/api/physio/plans/${plan24.id}/opus-discard`, S.spec)).status, (await call("POST", `/api/physio/plans/${plan24.id}/opus-discard`, S.sup)).status],
      [403, 200]);

    const p25 = await patient("إلغاء المعاينة");
    const e25 = await sign(p25); await waitJobs(p25, 1);
    const cx = await call("POST", `/api/medical/exams/${e25}/cancel`, S.spec, { reason: "خطأ" });
    same("E.19c **إلغاءُ المعاينة يلغي وظيفتَها**", [cx.status, (await jobsOf(p25))[0].status, (await jobsOf(p25))[0].error_code], [200, "cancelled", "exam_cancelled"]);
    const p26 = await patient("سلّة");
    await sign(p26); await waitJobs(p26, 1);
    await softDeletePatient({ patientId: p26, reason: "ملفٌّ مكرّر للاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    same("E.19d والسلّةُ تلغيها", (await jobsOf(p26))[0].error_code, "patient_deleted");
    const src = await patient("مصدر"); const dst = await patient("هدف");
    await sign(src); await waitJobs(src, 1);
    const srcJob = (await jobsOf(src))[0];
    let mergeErr = "";
    try { await storage.mergePatients(src, dst); } catch (e: any) { mergeErr = String(e?.message ?? e); }
    same("E.19e/W.2 **الدمجُ يلغي الوظيفةَ ثمّ ينقلها إلى الهدف**", [mergeErr, (await q(`SELECT patient_id, status, error_code FROM physio_agent_jobs WHERE id = $1`, [srcJob.id]))[0]],
      ["", { patient_id: dst, status: "cancelled", error_code: "patient_merged" }]);

    const p27 = await patient("مغلق", B3);
    const e27 = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment)
      SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb FROM patient_cases pc WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`,
      [p27, B3, SPEC, JSON.stringify(completeExamV2())]))[0].id);
    same("E.22b فرعٌ مغلقٌ مؤقتاً ⟵ ٤٠٩", (await call("POST", `/api/physio/exams/${e27}/opus-plan`, S.admin)).json?.code, "branch_unavailable");
    const lost = await patient("ضاع");
    const eLost = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment)
      SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb FROM patient_cases pc WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`,
      [lost, B1, SPEC, JSON.stringify(completeExamV2())]))[0].id);
    await requestedBefore(lost, eLost);
    await reconcilerScan();
    same("E.1b **المصالِحُ يضع ما ضاع** (معاينةٌ بلا نداء)", (await jobsOf(lost)).map((j) => [Number(j.exam_id), j.trigger]), [[eLost, "reconcile"]]);
    await reconcilerScan();
    same("E.1c ولا يكرّر", (await jobsOf(lost)).length, 1);

    console.log("\n── و. الحذفُ الكامل ──");
    let delErr = "";
    try { await storage.deletePatient(p23); } catch (e: any) { delErr = String(e?.message ?? e); }
    same("W.1 **حذفُ مريضٍ له وظيفةٌ وخطّةُ Bionic AI وبروتوكولٌ مسوّدةٌ منها** — بلا عطب، والمسوّدةُ تبقى بلا رابط",
      [delErr, Number((await q(`SELECT count(*) FROM physio_agent_jobs WHERE patient_id = $1`, [p23]))[0].count),
        (await q(`SELECT source_plan_id FROM physio_protocols WHERE id = $1`, [ap23.json?.draftProtocolId])).map((r) => r.source_plan_id)], ["", 0, [null]]);
    let ppDup = "";
    try {
      const j = (await jobsOf(p1))[0];
      await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, origin, agent_job_id) VALUES ($1, $2, 'x', 'opus', $3)`, [p1, B1, j.id]);
    } catch (e: any) { ppDup = String(e?.constraint ?? e?.message); }
    same("M.5 خطّةٌ واحدة لكلّ وظيفة", ppDup, "uq_pp_agent_job");

    //  مراجعةُ Codex: المصالِحُ لا يستبعد معاينةً لأنّ لها وظيفةً سابقة — الحكمُ للبصمة الحالية، وإلغاءُ النظام ليس «تشغيلاً»،
    //  والتنقيحُ أو قرارُ الاعتماد بعد التخطّي يُسقط التخطّي.
    {
      const r8 = await patient("مصالحة بعد تغيّر");
      const e8 = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
        SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb, now() + interval '1 hour' FROM patient_cases pc
         WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [r8, B1, SPEC, JSON.stringify(completeExamV2())]))[0].id);
      await requestedBefore(r8, e8);
      await reconcilerScan(1);
      same("N.8a وظيفةٌ أولى", (await jobsOf(r8)).length, 1);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'gate_closed', error_code = 'gate_closed', error = 'أُغلقت', finished_at = now() WHERE patient_id = $1`, [r8]);
      await reconcilerScan(1);
      same("N.8b **أُغلقت البوّابةُ ثمّ فُتحت ونداؤها ضاع ⟵ المصالِحُ يعيدها** (إلغاءُ النظام ليس تشغيلاً)",
        (await jobsOf(r8)).map((j) => j.status), ["cancelled", "queued"]);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'cancelled_by_user', error_code = 'cancelled_by_user', error = 'ألغاه', finished_at = now()
        WHERE patient_id = $1 AND status = 'queued'`, [r8]);
      await reconcilerScan(1);
      same("N.8c وإلغاءُ المستخدم يُحترم: لا وظيفةَ ثالثة، والتخطّي محفوظ",
        [(await jobsOf(r8)).length, (await q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [e8]))[0]?.reason], [2, "already_tried"]);
      await q(`UPDATE physio_agent_reconcile_skips SET skipped_at = now() - interval '10 minutes' WHERE exam_id = $1`, [e8]);
      {  //  تنقيحٌ ضاع نداؤه: النصُّ يتغيّر بلا مرورٍ بالنقطة (المحفّزُ الختميّ معطَّلٌ لهذه المعاملة وحدها).
        const c = await pool.connect();
        try { await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
          await c.query(`UPDATE medical_exams SET diagnosis = 'د بعد التنقيح' WHERE id = $1`, [e8]); await c.query("COMMIT"); }
        catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      }
      await q(`INSERT INTO medical_exam_revisions (exam_id, version, diagnosis, edited_at) VALUES ($1, 1, 'د', now() - interval '5 minutes')`, [e8]);
      await reconcilerScan(1);
      same("N.8d **نُقّحت المعاينةُ ونداؤها ضاع ⟵ التخطّي يسقط والبصمةُ الجديدة تُكتب**",
        (await jobsOf(r8)).map((j) => j.status), ["cancelled", "cancelled", "queued"]);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'cancelled_by_user', error_code = 'cancelled_by_user', error = 'ألغاه', finished_at = now()
        WHERE patient_id = $1 AND status = 'queued'`, [r8]);
      await reconcilerScan(1);
      const skipBefore = (await q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [e8]))[0]?.reason;
      //  التنقيحُ (N.8d، قبل خمس دقائق) أقدمُ من التخطّي هنا — فالطلبُ وحده ما يُسقطه.
      await q(`UPDATE physio_agent_reconcile_skips SET skipped_at = now() - interval '1 minute' WHERE exam_id = $1`, [e8]);
      await q(`INSERT INTO physio_exam_red_flag_reviews (exam_id, patient_id, branch_id, flags, status, examiner_note, requested_at) VALUES ($1, $2, $3, '[]'::jsonb, 'pending', 'ملاحظة', now())`, [e8, r8, B1]);
      await reconcilerScan(1);
      same("N.8e **طلبُ اعتمادٍ أو قرارٌ بعد التخطّي يُسقطه** فيُعاد الحكم (هنا: البوّابةُ أُغلقت بالطلب المعلَّق)",
        [skipBefore, (await q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [e8]))[0]?.reason], ["already_tried", "gate_closed"]);
      //  مراجعةُ Codex على #773: وظيفةٌ نجحت وخطّتُها قدُمت (معاينةٌ أحدث ثمّ أُلغيت ونداؤها ضاع) لا تمنع إعادةَ الكتابة.
      const r9 = await patient("خطة قديمة بلا بديل");
      const e9 = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
        SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb, now() + interval '2 hours' FROM patient_cases pc
         WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [r9, B1, SPEC, JSON.stringify(completeExamV2())]))[0].id);
      await requestedBefore(r9, e9);
      await reconcilerScan(1);
      const j9 = (await jobsOf(r9))[0];
      await q(`UPDATE physio_agent_jobs SET status = 'succeeded', finished_at = now(), locked_by = NULL, locked_at = NULL WHERE id = $1`, [j9.id]);
      await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, origin, agent_job_id, source_exam_id) VALUES ($1, $2, 'قدُمت', 'pending', 'opus', $3, $4)`,
        [r9, B1, j9.id, e9]);
      await reconcilerScan(1);
      const planOk = (await jobsOf(r9)).length;
      await q(`UPDATE physio_plans SET opus_stale_reason = 'superseded_by_newer_exam' WHERE agent_job_id = $1`, [j9.id]);
      await q(`DELETE FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [e9]);
      await reconcilerScan(1);
      same("N.8f **الخطّةُ قدُمت ولا بديلَ لها ⟵ المصالِحُ يعيد الكتابة**، والخطّةُ الصالحة تمنعه",
        [planOk, (await jobsOf(r9)).map((j) => j.status)], [1, ["succeeded", "queued"]]);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'cancelled_by_user', error_code = 'cancelled_by_user', error = 'ألغاه', finished_at = now()
        WHERE patient_id = $1 AND status = 'queued'`, [r9]);
      //  مراجعةُ Codex على #774: تخطّي «كُتبت خطّة» محفوظٌ، ثمّ معاينةٌ أحدث قدّمت الخطّةَ وأُلغيت ونداؤها ضاع ⟵ الإلغاءُ يُسقط التخطّي.
      const r10 = await patient("الغاء معاينة احدث بعد التخطي");
      const e10 = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
        SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb, now() + interval '3 hours' FROM patient_cases pc
         WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [r10, B1, SPEC, JSON.stringify(completeExamV2())]))[0].id);
      await requestedBefore(r10, e10);
      await reconcilerScan(1);
      const j10 = (await jobsOf(r10))[0];
      await q(`UPDATE physio_agent_jobs SET status = 'succeeded', finished_at = now(), locked_by = NULL, locked_at = NULL WHERE id = $1`, [j10.id]);
      await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, origin, agent_job_id, source_exam_id) VALUES ($1, $2, 'صالحة', 'pending', 'opus', $3, $4)`,
        [r10, B1, j10.id, e10]);
      await reconcilerScan(1);
      const skip10 = (await q(`SELECT reason FROM physio_agent_reconcile_skips WHERE exam_id = $1`, [e10]))[0]?.reason;
      await q(`UPDATE physio_agent_reconcile_skips SET skipped_at = now() - interval '10 minutes' WHERE exam_id = $1`, [e10]);
      const e10b = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
        SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb, now() + interval '4 hours' FROM patient_cases pc
         WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [r10, B1, SPEC, JSON.stringify(completeExamV2())]))[0].id);
      await q(`UPDATE physio_plans SET opus_stale_reason = 'superseded_by_newer_exam' WHERE agent_job_id = $1`, [j10.id]);
      await q(`INSERT INTO medical_exam_cancellations (exam_id, patient_id, branch_id, reason, cancelled_at) VALUES ($1, $2, $3, 'أُلغيت', now() - interval '5 minutes')`, [e10b, r10, B1]);
      await reconcilerScan(1);
      same("N.8g **أُلغيت المعاينةُ الأحدث بعد التخطّي ⟵ التخطّي يسقط والقديمةُ تُكتب ثانيةً** (وصفُّ التخطّي باقٍ لا يُحذف باليد)",
        [skip10, (await jobsOf(r10)).map((j) => j.status)], ["opus_plan_pending", ["succeeded", "queued"]]);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'cancelled_by_user', error_code = 'cancelled_by_user', error = 'ألغاه', finished_at = now()
        WHERE patient_id = $1 AND status = 'queued'`, [r10]);
      //  «أعِده إلى Opus» نقل رابطَ الخطّة إلى وظيفة التعديل: الوظيفةُ الأصلية تبقى تُرى بخطّتها، والقديمةُ تُعاد كتابتُها.
      const r11 = await patient("خطة اعيدت ثم قدمت");
      const e11 = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment, signed_at)
        SELECT $1, pc.id, 'physiotherapy', $2, $3, 'أخصائيّ', 'د', '{}'::jsonb, $4::jsonb, now() + interval '5 hours' FROM patient_cases pc
         WHERE pc.patient_id = $1 AND pc.case_type = 'physiotherapy' RETURNING id`, [r11, B1, SPEC, JSON.stringify(completeExamV2())]))[0].id);
      await requestedBefore(r11, e11);
      await reconcilerScan(1);
      const j11 = (await jobsOf(r11))[0];
      await q(`UPDATE physio_agent_jobs SET status = 'succeeded', finished_at = now(), locked_by = NULL, locked_at = NULL WHERE id = $1`, [j11.id]);
      const pl11 = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status, origin, agent_job_id, source_exam_id) VALUES ($1, $2, 'اعيدت', 'pending', 'opus', $3, $4) RETURNING id`,
        [r11, B1, j11.id, e11]))[0].id);
      const rv11 = Number((await q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, plan_id, revise_scope, revise_note, status, finished_at)
        SELECT patient_id, exam_id, branch_id, 'revise', 'approver_return', exam_fingerprint, $2, 'return', 'ملاحظة', 'succeeded', now() FROM physio_agent_jobs WHERE id = $1 RETURNING id`, [j11.id, pl11]))[0].id);
      await q(`UPDATE physio_plans SET agent_job_id = $1, opus_stale_reason = 'superseded_by_newer_exam' WHERE id = $2`, [rv11, pl11]);
      await reconcilerScan(1);
      same("N.8h **خطّةٌ أُعيدت إلى Bionic AI ثمّ قدُمت ⟵ المصالِحُ يعيد الكتابة** (وظيفةُ التعديل لا تُحسب «تشغيلاً» للمعاينة)",
        (await jobsOf(r11)).filter((j) => j.kind !== "revise").map((j) => j.status), ["succeeded", "queued"]);
      await q(`UPDATE physio_agent_jobs SET status = 'cancelled', cancel_reason = 'cancelled_by_user', error_code = 'cancelled_by_user', error = 'ألغاه', finished_at = now()
        WHERE patient_id = $1 AND status = 'queued'`, [r11]);
    }
    // ══ ب١. §4.ix «البروتوكول أوّلاً» — والبروتوكولُ الجديد يدخل المكتبةَ ويُطابَق في الحالة التالية ══
    setProtocolFirstForTests(true);
    try {
      console.log("\n── ب١. §4.ix البروتوكول أوّلاً ──");
      const ctxOfWriter = (c: AgentModelCall | undefined): any => {
        const t = ((c?.body.messages[0] as any)?.content ?? []).find((b: any) => typeof b.text === "string" && b.text.startsWith("{"));
        try { return JSON.parse(t?.text ?? "null"); } catch { return null; }
      };
      const webTools = (c: AgentModelCall | undefined) => ((c?.body as any)?.tools ?? []).filter((t: any) => /^web_/.test(t.type)).map((t: any) => [t.name, t.max_uses]);
      const toolNames = (c: AgentModelCall | undefined) => ((c?.body as any)?.tools ?? []).map((t: any) => t.name);
      //  العاملُ يأخذ أقدمَ وظيفةٍ في الطابور — فما بقي من أقسامٍ قبله يُركَن، وتُؤخذ وظيفةُ هذا المريض.
      const onlyThis = async (pid: number) => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now(),
          locked_by = NULL, locked_at = NULL WHERE status IN ('queued','needs_answers','running') AND patient_id <> $1`, [pid]);
      // (a) يطابق ⟵ «matched»: الكاتبُ والمراجعُ بلا بحث، وأوّلُ القائمة في السياق، والطريقُ في النتيجة، والزمنُ بخطوته.
      const pf1 = await patient("بروتوكول اولا");
      await sign(pf1); await waitJobs(pf1, 1); await onlyThis(pf1);
      resetModel();
      queues.writer.push(msg([tu("submit_plan", libFor())]));
      queues.reviewer.push(pass());
      await runAgentOnce({ skipReconcile: true });
      const jf1 = (await jobsOf(pf1))[0];
      const c1 = ctxOfWriter(writerCalls()[0]);
      const r1 = calls.find((c) => c.role === "reviewer");
      same("PF.1 **معاينةٌ تطابق بروتوكولاً ⟵ الكاتبُ بلا أدوات بحث** ومعه «لا بروتوكولَ يناسب»، والمراجعُ بلا بحث، والوظيفةُ نجحت",
        [jf1.status, webTools(writerCalls()[0]), toolNames(writerCalls()[0]).includes("request_out_of_library_research"), webTools(r1)],
        ["succeeded", [], true, []]);
      same("PF.1ج §4.iy **خطّةٌ على بروتوكولٍ من خارج القائمة القصيرة (`TEST-OPUS-LIB`) في «matched» ⟵ المراجعُ يراجعها كما كان** (لا تخطّي)",
        [(jf1.result?.protocolFirst?.candidates ?? []).some((c: any) => c.code === "TEST-OPUS-LIB"), calls.filter((c) => c.role === "reviewer").length, jf1.result?.reviewSkipped ?? null,
          (jf1.result?.reviews ?? []).length], [false, 1, null, 1]);
      {
        const oolTool = ((writerCalls()[0]?.body as any)?.tools ?? []).find((t: any) => t.name === "request_out_of_library_research");
        same("PF.1ب **وصفُ «لا بروتوكولَ يناسب» في «matched» لا يَعِد بميزانية بحث** ويقول طريقَ سؤال السلامة (تنبيهٌ · أوقف · لا خطّة)",
          [/small web budget/.test(oolTool?.description ?? ""), /no web research/.test(oolTool?.description ?? ""), /alert/.test(oolTool?.description ?? "")], [false, true, true]);
      }
      same("PF.2 **القائمةُ القصيرة في السياق** وأوّلُها كاملاً (`protocolDetail`) ومهمّةُ «PROTOCOL FIRST» ولا ميزانيةَ بحث",
        [c1?.library?.shortlist?.[0]?.code, c1?.library?.protocolDetail?.code, /PROTOCOL FIRST/.test(String(c1?.task)), c1?.rules?.webResearchAvailable, c1?.rules?.webBudget ?? null,
          c1?.library?.shortlist?.every((x: any) => typeof x.approved === "boolean" && (x.origin === "library" || x.origin === "opus"))],
        ["lbp-chronic-adult", "lbp-chronic-adult", true, false, null, true]);
      same("PF.3 **الطريقُ في النتيجة** (رموزٌ ودرجاتٌ وحدها) وخطوةُ المطابقة في الزمن",
        [jf1.result?.protocolFirst?.path, jf1.result?.protocolFirst?.startMode, jf1.result?.protocolFirst?.switchedToOol, jf1.result?.protocolFirst?.chosenCode,
          jf1.result?.protocolFirst?.candidates?.[0]?.code, (Array.isArray(jf1.timing) ? jf1.timing : []).some((e: any) => e.step === "shortlist")],
        ["matched", "matched", false, "TEST-OPUS-LIB", "lbp-chronic-adult", true]);
      same("PF.3ب **بحثٌ في وضع «matched» يُنهي الوظيفة** (الحدُّ الصلب صفر)", (await (async () => {
        const pfx = await patient("بحث بلا ميزانية");
        await sign(pfx); await waitJobs(pfx, 1); await onlyThis(pfx);
        resetModel();
        queues.writer.push(msg([...searchBlocks("low back pain", NICE, "x"), tu("submit_plan", libFor())], "tool_use", { server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 } }));
        await runAgentOnce({ skipReconcile: true });
        const j = (await jobsOf(pfx))[0];
        return [j.status, j.error_code];
      })()), ["failed", "research_budget"]);

      // (b) لا يطابق ⟵ وضعُ المكتبة كما كان (بأدوات البحث القليلة) — المكتبةُ هنا بروتوكولُ الاختبار وحده (لا كلمةَ مشتركة ولا رمزَ للمجموعة).
      const hidden = (await q(`UPDATE physio_protocols SET is_archived = true WHERE id <> $1 AND NOT is_archived RETURNING id`, [P])).map((r) => Number(r.id));
      try {
        const pf2 = await patient("لا يطابق");
        await sign(pf2); await waitJobs(pf2, 1); await onlyThis(pf2);
        resetModel();
        queues.writer.push(msg([tu("submit_plan", libFor())]));
        queues.reviewer.push(pass());
        await runAgentOnce({ skipReconcile: true });
        const jf2 = (await jobsOf(pf2))[0];
        const c2 = ctxOfWriter(writerCalls()[0]);
        same("PF.4 **لا بروتوكولَ يطابق ⟵ وضعُ المكتبة كما كان**: أدواتُ البحث القليلة ولا قائمة ولا «PROTOCOL FIRST»، والطريقُ «library»",
          [jf2.status, webTools(writerCalls()[0]), c2?.library?.shortlist ?? null, /PROTOCOL FIRST/.test(String(c2?.task)), jf2.result?.protocolFirst?.path, jf2.result?.protocolFirst?.candidates],
          ["succeeded", [["web_search", 3], ["web_fetch", 3]], null, false, "library", []]);
        same("PF.4ب §4.iy **وضعُ المكتبة يراجعه المراجعُ كما كان** — لا `reviewSkipped`", [calls.filter((c) => c.role === "reviewer").length, jf2.result?.reviewSkipped ?? null], [1, null]);
      } finally {
        await q(`UPDATE physio_protocols SET is_archived = false WHERE id = ANY($1::int[])`, [hidden]);
      }

      // (b٢) **سيناريو التحقّق اليدويّ كاملاً — حالةُ الركبة عند العدّائين** (تقريرُ وكيل كروم ٢٠٢٦-١٢-٠٥: «خارج المكتبة» نحو ٢٠ دقيقة ثمّ
      //  إعادةُ الاستعمال نحو دقيقة): «متلازمة الشريط الحرقفي الظنبوبي» ⟵ «خارج المكتبة» ⟵ الاعتمادُ يحفظ المسوّدة ⟵ مريضٌ ثانٍ بمجموعة «غير ذلك»
      //  يُكتب على المسوّدة بجولة كاتبٍ واحدة **بلا بحثٍ ولا مراجعٍ ولا مدقّق** ⟵ الاعتمادُ ينجح. سلسلةٌ واحدة على المكتبة المزروعة الحقيقية
      //  تجمع D1 («الحرقفي» ليس حرقاً) وD3 (المجموعة) وحفظَ البروتوكول وإعادةَ استعماله — فإن انكسر حلقةٌ منها سقط هذا القسم.
      {
        const ITB = "متلازمة الشريط الحرقفي الظنبوبي عند العدّائين";
        const ITB_TITLE = "متلازمة الشريط الحرقفي الظنبوبي";
        const draftAlert = "البروتوكولُ اقترحه Bionic AI من حالةٍ سابقة ولم يعتمده المشرفُ بعد — راجِعه قبل الاعتماد";
        const pia = await patient("ركبة عداء اول");
        await sign(pia, { diagnosis: ITB }); await waitJobs(pia, 1); await onlyThis(pia);
        resetModel();
        const oolItb = oolPlan({ devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })], phases: [phase([exRow(EX1)])],
          library_protocol: lp({ title_ar: ITB_TITLE, title_en: "Iliotibial band syndrome", category: "lower_limb", summary_ar: "برنامجٌ عامّ لألم الركبة الجانبيّ عند العدّائين" }),
          sources: [{ title: "Guide", url: GUIDE, org: "Org", year: 2024, used_for: "dose" }] });
        queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolItb)], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }));
        queues.reviewer.push(pass());
        queues.auditor.push(auditMsg("pass"));
        await runAgentOnce({ skipReconcile: true });
        const jia = (await jobsOf(pia))[0];
        same("PF.19 الركبة **الحالةُ الأولى ⟵ «خارج المكتبة» تنجح** بلا تناقضٍ نصّيّ، وبمراجعٍ ومدقّق وبحثها",
          [jia.status, jia.error_code ?? null, jia.result?.protocolFirst?.path, (jia.result?.gateLog ?? []).some((e: any) => /^text:|exam_confirmation/.test(String(e.code))),
            calls.filter((c) => c.role === "reviewer").length, calls.filter((c) => c.role === "auditor").length, jia.result?.usage?.webFetches],
          ["succeeded", null, "out_of_library", false, 1, 1, 1]);
        //  لا استثناءَ يُسقط ما بعد القسم: خطّةٌ لم تُكتب ⟵ تأكيداتٌ ساقطة بأسمائها لا خطأٌ يوقف الحزمة (المراجعةُ العكسية تقيس كلَّ حارسٍ وحده).
        const pia1 = (await planOfJob(Number(jia.id))) ?? { id: 0 };
        const apA = pia1.id ? await call("POST", `/api/physio/plans/${pia1.id}/approve`, S.admin, await approveBody(pia1.id, [], S.admin)) : { status: 0, json: null };
        const itbId = Number(apA.json?.draftProtocolId);
        const rowA = (await q(`SELECT code, status, title_ar, source_plan_id, is_archived FROM physio_protocols WHERE id = $1`, [itbId]))[0];
        same("PF.19ب الركبة **الاعتمادُ يحفظ البروتوكولَ مسوّدةً** برمز `opus-<الخطّة>` وعنوانه وخطّته المصدر، ويدخل الفهرسَ مسوّدةً من Bionic AI",
          [apA.status, rowA?.code, rowA?.status, rowA?.title_ar, Number(rowA?.source_plan_id), rowA?.is_archived,
            (await libraryIndex(db)).filter((l) => l.id === itbId).map((l) => [l.approved, l.origin])],
          [200, `opus-${pia1.id}`, "draft", ITB_TITLE, Number(pia1.id), false, [[false, "opus"]]]);

        const pib = await patient("ركبة عداء ثان");
        await sign(pib, { diagnosis: ITB, assessment: minimalExamV3({ core: { group: "other", side: "right" } }) }); await waitJobs(pib, 1); await onlyThis(pib);
        resetModel();
        queues.writer.push(msg([tu("submit_plan", lib({ protocol_id: itbId, devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })],
          dose: { total_sessions: 12, sessions_per_week: 3, session_minutes: 45, why_en: null }, sources: [] }))]));
        await runAgentOnce({ skipReconcile: true });
        const jib = (await jobsOf(pib))[0];
        const cB = ctxOfWriter(writerCalls()[0]);
        same("PF.19ج الركبة **الحالةُ المشابهة تطابق المسوّدةَ أوّلاً** مع «غير ذلك» (D3) ولا يوقفها «الحرقفي» حرقاً على جلدٍ سليم (D1): أوّلُ القائمة القصيرة وبروتوكولُها في السياق، والطريقُ «matched» واختيارُها",
          [jib.status, jib.error_code ?? null, cB?.library?.shortlist?.[0]?.id, cB?.library?.protocolDetail?.id, jib.result?.protocolFirst?.path,
            jib.result?.protocolFirst?.chosenCode, (jib.result?.gateLog ?? []).some((e: any) => /^library_protocol_/.test(e.code))],
          ["succeeded", null, itbId, itbId, "matched", `opus-${pia1.id}`, false]);
        same("PF.19د الركبة **إعادةُ الاستعمال بلا بحثٍ ولا مراجعٍ ولا مدقّق** (سببُ الدقيقة مقابل العشرين): جولةُ كاتبٍ واحدة بلا أدوات `web_*` وبلا طلب بحث، و`reviewSkipped`",
          [writerCalls().length, webTools(writerCalls()[0]), toolNames(writerCalls()[0]).includes("ask_questions"),
            calls.filter((c) => c.role === "reviewer").length, calls.filter((c) => c.role === "auditor").length, jib.result?.reviewSkipped,
            jib.result?.usage?.webSearches, jib.result?.usage?.webFetches, (jib.result?.fetchedUrls ?? []).length],
          [1, [], false, 0, 0, "matched", 0, 0, 0]);
        const pib1 = (await planOfJob(Number(jib.id))) ?? { id: 0 };
        const ob19 = await maxOutbox();
        const apB = pib1.id ? await call("POST", `/api/physio/plans/${pib1.id}/approve`, S.admin, await approveBody(pib1.id, [], S.admin)) : { status: 0, json: null };
        same("PF.19هـ الركبة **اعتمادُ الخطّة على المسوّدة مع «غير ذلك» ينجح** بتنبيه «اقترحه Bionic AI» أوّلَها، **ولا يحفظ بروتوكولاً ثانياً ولا ينبّه ثانيةً**",
          [apB.status, apB.json?.draftProtocolId ?? null, (jib.result?.final?.gated?.alerts ?? [])[0],
            Number((await q(`SELECT count(*) FROM physio_protocols WHERE title_ar = $1`, [ITB_TITLE]))[0].count), (await outbox("physio_opus_protocol_saved", ob19)).length],
          [200, null, draftAlert, 1, 0]);
      }


      // (c) يطابق ثمّ «لا بروتوكولَ يناسب» ⟵ محادثةُ «خارج المكتبة» بميزانيّتها، ثمّ يُعتمد فيُحفظ بروتوكولاً مسوّدة (لا تكرار لما كان).
      const pf3 = await patient("ابهام زنادي اول");
      await sign(pf3, { diagnosis: "ألم أسفل الظهر المزمن" }); await waitJobs(pf3, 1); await onlyThis(pf3);
      resetModel();
      const oolX = (over: Record<string, unknown> = {}) => oolPlan({ devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })],
        phases: [phase([exRow(EX1)])], library_protocol: lp({ title_ar: "تيبّس الإبهام الزنادي", title_en: "Trigger thumb stiffness", summary_ar: "برنامجٌ عامّ للإبهام الزنادي" }),
        sources: [{ title: "Guide", url: GUIDE, org: "Org", year: 2024, used_for: "dose" }], ...over });
      queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolX())], "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }));
      queues.reviewer.push(pass());
      queues.auditor.push(auditMsg("pass"));
      await runAgentOnce({ skipReconcile: true });
      const jf3 = (await jobsOf(pf3))[0];
      const w3 = writerCalls();
      same("PF.5 **«لا بروتوكولَ يناسب» من «matched» ⟵ محادثةُ «خارج المكتبة» بميزانيّتها**، والطريقُ «out_of_library» والانتقالُ مكتوب",
        [jf3.status, webTools(w3[0]), webTools(w3[1]), jf3.result?.protocolFirst?.startMode, jf3.result?.protocolFirst?.switchedToOol, jf3.result?.protocolFirst?.path],
        ["succeeded", [], [["web_search", 20], ["web_fetch", 25]], "matched", true, "out_of_library"]);
      same("PF.5ج §4.iy **بعد الانتقال من «matched» إلى «خارج المكتبة» ⟵ المراجعُ والمدقّقُ كما كانا** — لا تخطّي",
        [calls.filter((c) => c.role === "reviewer").length, calls.filter((c) => c.role === "auditor").length, jf3.result?.reviewSkipped ?? null], [1, 1, null]);
      {
        const firstText = (c: AgentModelCall | undefined) => JSON.stringify((c?.body.messages[0] as any)?.content ?? null);
        const wOol = firstText(w3[1]);
        const rev3 = firstText(calls.find((c) => c.role === "reviewer"));
        const aud3 = firstText(calls.find((c) => c.role === "auditor"));
        const clean = (t: string) => !/protocolFirst|protocolDetail|shortlist|webResearchAvailable\\":false|PROTOCOL FIRST: the server/.test(t);
        same("PF.5ب **بعد الانتقال إلى «خارج المكتبة» يُبنى السياقُ بلا «البروتوكول أوّلاً»**: لا قائمةَ ولا بروتوكولَ مُدرَجاً ولا «لا بحث» — للكاتب والمراجع والمدقّق",
          [/OUT-OF-LIBRARY PASS/.test(wOol), clean(wOol), clean(rev3), clean(aud3), /protocolDetail/.test(firstText(w3[0]))], [true, true, true, true, true]);
      }
      const plf3 = await planOfJob(Number(jf3.id));
      //  §4.iy — **الاعتمادُ يرتدّ ⟵ لا بروتوكولَ ولا تنبيه**: `approveOpusPlanVersioned` بحفظٍ يرمي بعد أن كتب البروتوكولَ وصفَّ الصادر.
      {
        const { approveOpusPlanVersioned } = await import("./physio_agent/versions");
        const plansMod = await import("./physio_agent/plans");
        const ob0 = await maxOutbox();
        const protoBefore = Number((await q(`SELECT count(*) FROM physio_protocols WHERE code = $1`, [`opus-${plf3.id}`]))[0].count);
        let threw: string | null = null;
        try {
          await approveOpusPlanVersioned(plf3.id, await approveBody(plf3.id, [], S.admin), { userId: ADMIN, name: "م 9941" }, {
            opusStaleness: plansMod.opusStaleness, hasActivePlan: async () => false,
            saveDraftProtocolTx: async (tx: any, planId: number, result: any, actor: any) => { await plansMod.saveDraftProtocolTx(tx, planId, result, actor); throw new Error("boom"); } });
        } catch (e) { threw = (e as Error).message; }
        same("PF.6ر §4.iy **اعتمادٌ ارتدّ بعد حفظ البروتوكول ⟵ لا صفَّ تنبيهٍ ولا بروتوكول** (الصادرُ في معاملة الاعتماد نفسِها)",
          [threw, (await outbox("physio_opus_protocol_saved", ob0)).length, Number((await q(`SELECT count(*) FROM physio_protocols WHERE code = $1`, [`opus-${plf3.id}`]))[0].count), protoBefore],
          ["boom", 0, 0, 0]);
      }
      const ob3 = await maxOutbox();
      const ap3 = await call("POST", `/api/physio/plans/${plf3.id}/approve`, S.admin, await approveBody(plf3.id, [], S.admin));
      const draftId = Number(ap3.json?.draftProtocolId);
      same("PF.6 **اعتمادُ «خارج المكتبة» يحفظ بروتوكولاً مسوّدة** يدخل فهرسَ المكتبة بحاله (`approved = false` · `opus`)",
        [ap3.status, (await libraryIndex(db)).filter((l) => l.id === draftId).map((l) => [l.approved, l.origin, l.titleAr])], [200, [[false, "opus", "تيبّس الإبهام الزنادي"]]]);
      {
        //  §4.iy — **«نبّه سليم»**: صفٌّ واحد لمعتمِدي البروتوكولات برابط البروتوكول، بعنوانه واسمِ معتمِد الخطّة، بلا هويّة مريض.
        const rowsN = await q(`SELECT id, branch_id, target_user_ids, exclude_user_id, specialty, link_path, text FROM staff_notification_outbox WHERE event_type = 'physio_opus_protocol_saved' AND id > $1 ORDER BY id`, [ob3]);
        const pRow = (await q(`SELECT name, phone, patient_code FROM patients WHERE id = $1`, [pf3]))[0];
        const t = String(rowsN[0]?.text ?? "");
        const ids = [pRow.name, String(pRow.name).split(" ")[0], pRow.phone, pRow.patient_code].filter((x) => typeof x === "string" && x.length > 2);
        same("PF.6ت §4.iy **تنبيهُ «بروتوكولٌ جديد في المكتبة»** — صفٌّ واحد برابط البروتوكول، بعنوانه واسمِ المعتمِد و«Bionic AI»، **ولا اسمَ مريضٍ ولا هاتفَه ولا رمزَه**",
          [rowsN.length, rowsN[0]?.link_path, t.includes("تيبّس الإبهام الزنادي"), t.includes("م 9941"), t.includes("Bionic AI"), /opus/i.test(t), ids.some((x) => t.includes(x)), rowsN[0]?.target_user_ids ?? null, rowsN[0]?.exclude_user_id ?? null],
          [1, `/physio/protocols/${draftId}`, true, true, true, false, false, null, null]);
        const { resolveInboxRecipients, deliverInboxOnce } = await import("./staff_telegram/dispatcher");
        const rec = (await resolveInboxRecipients({ event_type: "physio_opus_protocol_saved", branch_id: null, target_user_ids: null, exclude_user_id: null, specialty: null }))
          .map((r) => r.userId).filter((u) => IDS.includes(u)).sort((a, b) => a - b);
        //  معتمِدٌ (المشرف) يحمل التفضيلَ ولا يربط تلغرام: يصله في صندوق التطبيق — والأخصائيُّ يُختار له فلا يصله (ليس معتمِداً).
        await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_protocol_saved') ON CONFLICT DO NOTHING`, [SPEC]);
        const rec2 = (await resolveInboxRecipients({ event_type: "physio_opus_protocol_saved", branch_id: null, target_user_ids: null, exclude_user_id: null, specialty: null }))
          .map((r) => r.userId).filter((u) => IDS.includes(u)).sort((a, b) => a - b);
        await q(`DELETE FROM staff_notification_prefs WHERE user_id = $1 AND event_type = 'physio_opus_protocol_saved'`, [SPEC]);
        await deliverInboxOnce();
        const inbox = (await q(`SELECT user_id, link_path FROM staff_inbox WHERE outbox_id = $1 ORDER BY user_id`, [rowsN[0]?.id])).map((r) => [Number(r.user_id), r.link_path]);
        same("PF.6ث §4.iy **المستلِمون: المسؤولُ والمشرفُ العام وحدهما** (معتمِدُ الخطّة منهم — الحفظُ فعلُ Bionic AI)، **ويصل صندوقَ التطبيق** بلا ربط تلغرام",
          [rec, rec2, inbox], [[ADMIN, SUP], [ADMIN, SUP], [[ADMIN, `/physio/protocols/${draftId}`], [SUP, `/physio/protocols/${draftId}`]]]);
      }

      // (d) حالةٌ مشابهة ⟵ تطابق المسوّدةَ أوّلاً، و`get_protocol` يقرؤها، والخطّةُ عليها بتنبيهٍ ظاهر أوّلَها وفي الاقتراح والخطّة المعتمَدة.
      const pf4 = await patient("ابهام زنادي ثان");
      await sign(pf4, { diagnosis: "إبهام زنادي مع تيبّس" }); await waitJobs(pf4, 1); await onlyThis(pf4);
      resetModel();
      const onDraft = () => lib({ protocol_id: draftId, devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })], dose: { total_sessions: 12, sessions_per_week: 3, session_minutes: 45, why_en: null }, sources: [] });
      queues.writer.push(msg([tu("get_protocol", { protocol_id: draftId })]), msg([tu("submit_plan", onDraft())]));
      await runAgentOnce({ skipReconcile: true });
      const jf4 = (await jobsOf(pf4))[0];
      same("PF.7م §4.iy **خطّةٌ على بروتوكولٍ من القائمة القصيرة في «matched» ⟵ لا مراجعَ ثانٍ**: البوّاباتُ وحدها، و`reviewSkipped` في النتيجة، ولا مراجعات",
        [jf4.status, calls.filter((c) => c.role === "reviewer").length, jf4.result?.reviewSkipped, (jf4.result?.reviews ?? []).length, jf4.result?.protocolFirst?.path,
          jf4.result?.unresolved?.reviewer ?? null], ["succeeded", 0, "matched", 0, "matched", []]);
      {
        const { costReport } = await import("./physio_agent/cost");
        const rowsC = (await costReport())?.rows ?? [];
        const byId = (id: number) => rowsC.find((r: any) => r.jobId === id) as any;
        same("PF.7ك §4.iy **صفحةُ الكلفة تقول «بلا مراجعٍ ثانٍ»** للوظيفة المقبولة بالبوّابات وحدها، لا لما راجعه المراجع (PF.1)",
          [byId(Number(jf4.id))?.reviewSkipped, byId(Number(jf1.id))?.reviewSkipped], [true, false]);
      }
      const c4 = ctxOfWriter(writerCalls()[0]);
      const toolRes = JSON.stringify(writerCalls()[1]?.body.messages.at(-1) ?? null);
      const alert = "البروتوكولُ اقترحه Bionic AI من حالةٍ سابقة ولم يعتمده المشرفُ بعد — راجِعه قبل الاعتماد";
      same("PF.7 **حالةٌ مشابهة تطابق مسوّدةَ Bionic AI أوّلاً** وأوّلُها في السياق، و`get_protocol` يقرؤها بحالها",
        [c4?.library?.shortlist?.[0]?.id, c4?.library?.shortlist?.[0]?.approved, c4?.library?.shortlist?.[0]?.origin, c4?.library?.protocolDetail?.id,
          /approved\\*":false/.test(toolRes) && /origin\\*":\\*"opus/.test(toolRes) && !/No library protocol/.test(toolRes)],
        [draftId, false, "opus", draftId, true]);
      const plf4 = await planOfJob(Number(jf4.id));
      const prop4 = await call("GET", `/api/physio/plans/${plf4?.id}/opus-proposal`, S.admin);
      same("PF.8 **الخطّةُ على المسوّدة تُكتب بتنبيهٍ أوّلَها** (الخادمُ أوّلاً) وسطرٍ في سجلّ البوّابات، وفي «الخطّة المقترحة»",
        [jf4.status, plf4?.status, (jf4.result?.final?.gated?.alerts ?? [])[0], (jf4.result?.gateLog ?? []).some((e: any) => e.code === "protocol_unapproved" && e.kind === "warning"),
          JSON.stringify(prop4.json ?? {}).includes(alert)], ["succeeded", "pending", alert, true, true]);
      {
        const prop4b = await call("GET", `/api/physio/plans/${plf4?.id}/opus-proposal`, S.admin);
        same("PF.8ب §4.iy **«الخطّة المقترحة» تقول إنّ لا مراجعَ ثانٍ رآها** (`reviewSkipped`)", [prop4b.json?.reviewSkipped, prop4.json?.reviews ?? null], ["matched", []]);
      }
      const ob4 = await maxOutbox();
      const ap4 = await call("POST", `/api/physio/plans/${plf4.id}/approve`, S.admin, await approveBody(plf4.id, [], S.admin));
      same("PF.9ت §4.iy **اعتمادُ خطّةٍ على بروتوكول المكتبة (ولو مسوّدة) لا يحفظ بروتوكولاً ⟵ لا تنبيه**", (await outbox("physio_opus_protocol_saved", ob4)).length, 0);
      const got4 = await call("GET", `/api/physio/plans/${plf4.id}`, S.admin);
      same("PF.9 **وتُعتمد كما تُعتمد خطّةُ مسوّدة المكتبة** (لا ٤٠٩ «تغيّر الاقتراح») **والتنبيهُ أوّلَ الخطّة المعتمَدة**",
        [ap4.status, ap4.json?.code ?? null, JSON.stringify(got4.json ?? {}).includes(alert)], [200, null, true]);

      {
        await q(`UPDATE physio_protocols SET status = 'approved' WHERE id = $1`, [draftId]);
        const got4b = await call("GET", `/api/physio/plans/${plf4.id}`, S.admin);
        const view4b = await call("GET", `/api/physio/plans/${plf4.id}/plan-view`, S.admin);
        await q(`UPDATE physio_protocols SET status = 'draft' WHERE id = $1`, [draftId]);
        same("PF.9ب **التنبيهُ يتبع حالَ البروتوكول الآن**: اعتُمد بعد الخطّة ⟵ يسقط من الخطّة المعروضة وورقتها (اللقطةُ كما هي)",
          [got4b.status, JSON.stringify(got4b.json ?? {}).includes(alert), view4b.status === 200 ? JSON.stringify(view4b.json ?? {}).includes(alert) : "no-view"], [200, false, false]);
      }
      // (e) المعتمَدُ مقدَّم: المسوّدةُ نفسُها معتمَدةً تعلو درجتُها، وبروتوكولُ المكتبة المعتمَد بلا تنبيه (PF.1 — TEST-OPUS-LIB).
      const before = (await (await import("./physio_agent/shortlist")).shortlistForExam(db, { diagnosis: "إبهام زنادي مع تيبّس", chiefComplaint: null, assessment: completeExamV2() }))
        .find((m) => m.id === draftId)?.score ?? 0;
      await q(`UPDATE physio_protocols SET status = 'approved' WHERE id = $1`, [draftId]);
      const after = (await (await import("./physio_agent/shortlist")).shortlistForExam(db, { diagnosis: "إبهام زنادي مع تيبّس", chiefComplaint: null, assessment: completeExamV2() }))
        .find((m) => m.id === draftId);
      await q(`UPDATE physio_protocols SET status = 'draft' WHERE id = $1`, [draftId]);
      same("PF.10 **المعتمَدُ يتقدّم على المسوّدة** — البروتوكولُ نفسُه معتمَداً درجتُه أعلى (`approved` في القائمة)", [after?.approved, (after?.score ?? 0) > before, before > 0], [true, true, true]);
      same("PF.10ب **والخطّةُ على بروتوكولٍ معتمَد بلا تنبيه المسوّدة** (PF.1)", (jf1.result?.final?.gated?.alerts ?? []).some((a: string) => /المشرفُ بعد/.test(a)), false);
      // (e٢) §4.iy (المراجعة) — **معاينةٌ بمرفق تبقى للمراجع** ولو طابقت القائمةَ القصيرة (قاعدةُ §4.im/§4.hz: البوّاباتُ لا تقرأ تقريراً ولا صورة).
      {
        const pfa = await patient("ابهام زنادي مع رنين");
        const exA = await sign(pfa, { diagnosis: "إبهام زنادي مع تيبّس" }); await waitJobs(pfa, 1); await onlyThis(pfa);
        const content = Buffer.from("fake-mri-image-bytes");
        const sha = (await import("crypto")).createHash("sha256").update(content).digest("hex");
        const docId = Number((await q(`INSERT INTO documents (patient_id, document_type, file_name, file_url) VALUES ($1, 'رنين مغناطيسي — لـ Bionic AI', 'mri.png', '') RETURNING id`, [pfa]))[0].id);
        await q(`INSERT INTO document_files (document_id, content, mime_type, size_bytes) VALUES ($1, $2, 'image/png', $3)`, [docId, content, content.length]);
        await q(`INSERT INTO physio_exam_attachments (patient_id, document_id, exam_id, kind, mime_type, size_bytes, pages, sha256, status)
          VALUES ($1, $2, $3, 'mri', 'image/png', $4, NULL, $5, 'approved')`, [pfa, docId, exA, content.length, sha]);
        //  المرفقُ يدخل بصمةَ المعاينة (§4.im) — فالوظيفةُ المنتظرة تُحمل على البصمة الجديدة كما لو أُضيف قبل طلبها.
        await q(`UPDATE physio_agent_jobs SET exam_fingerprint = $1 WHERE patient_id = $2 AND status = 'queued'`, [fingerprintOf((await loadExam(db, exA))!), pfa]);
        resetModel();
        queues.writer.push(msg([tu("submit_plan", onDraft())]));
        queues.reviewer.push(pass());
        await runAgentOnce({ skipReconcile: true });
        const jfa = (await jobsOf(pfa))[0];
        const rv = calls.find((c) => c.role === "reviewer");
        const rvHasImage = JSON.stringify(rv?.body.messages ?? []).includes('"type":"image"');
        same("PF.10ج §4.iy **خطّةٌ على بروتوكولٍ من القائمة القصيرة لمعاينةٍ بمرفق ⟵ المراجعُ يراجعها ويرى المرفق** — لا `reviewSkipped`، والطريقُ «matched»",
          [jfa.status, (jfa.result?.protocolFirst?.candidates ?? []).some((c: any) => c.code === (jf4.result?.protocolFirst?.chosenCode ?? "")), jfa.result?.protocolFirst?.path,
            calls.filter((c) => c.role === "reviewer").length, rvHasImage, jfa.result?.reviewSkipped ?? null, (jfa.result?.reviews ?? []).length],
          ["succeeded", true, "matched", 1, true, null, 1]);
      }
      // (e٣) D3 (تقريرُ وكيل كروم ٢٠٢٦-١٢-٠٥) — **التشخيصُ نفسُه على مريضٍ آخر بمجموعة «غير ذلك»**: كانت المسوّدةُ تُطابَق ثمّ يُردّ ما كُتب عليها
      //  (`library_protocol_group_other`) بعد دقيقتين — والمسوّدةُ لا تربطها المعاينةُ بمجموعة، فلا موانعَ مجموعةٍ تسقط باستعمالها.
      {
        const pfo = await patient("ابهام زنادي غير ذلك");
        await sign(pfo, { diagnosis: "إبهام زنادي مع تيبّس", assessment: minimalExamV3({ core: { group: "other", side: "right" } }) }); await waitJobs(pfo, 1); await onlyThis(pfo);
        resetModel();
        queues.writer.push(msg([tu("submit_plan", onDraft())]));
        await runAgentOnce({ skipReconcile: true });
        const jfo = (await jobsOf(pfo))[0];
        const cO = ctxOfWriter(writerCalls()[0]);
        same("PF.10د D3 **مسوّدةُ Bionic AI تُستعمل مع مجموعة «غير ذلك»**: تُطابَق أوّلاً وتُكتب الخطّةُ عليها بلا مانعٍ للمجموعة، بالتنبيه نفسِه، وفي «matched» بجولة كاتبٍ واحدة",
          [jfo.status, jfo.error_code ?? null, cO?.library?.shortlist?.[0]?.id, jfo.result?.protocolFirst?.path, writerCalls().length,
            (jfo.result?.gateLog ?? []).some((e: any) => /^library_protocol_/.test(e.code)), (jfo.result?.final?.gated?.alerts ?? [])[0]],
          ["succeeded", null, draftId, "matched", 1, false, alert]);
        //  §4.iz — **والاعتمادُ يقبل بروتوكولَ الخطّة نفسِها** (بوّابةُ التعديل والاعتماد `applyEditGates` بـ`acceptedProtocolCodes`): لا يُردّ بمجموعة «غير ذلك».
        const planO = await planOfJob(Number(jfo.id));
        const apO = await call("POST", `/api/physio/plans/${planO.id}/approve`, S.admin, await approveBody(planO.id, [], S.admin));
        same("PF.10هـ §4.iz **اعتمادُ الخطّة على المسوّدة مع «غير ذلك» ⟵ ينجح** (لا `library_protocol_*` في بوّابة الاعتماد)",
          [apO.status, /library_protocol/.test(JSON.stringify(apO.json ?? {}))], [200, false]);
      }
      // (f) المؤرشفُ: يُعاد إلى الكاتب في الجولات وتنبيهٌ في الأخيرة (§4.jk).
      {
        const pf5 = await patient("مؤرشف");
        await sign(pf5, { diagnosis: "إبهام زنادي مع تيبّس" }); await waitJobs(pf5, 1); await onlyThis(pf5);
        resetModel();
        queues.writer.push(async () => { await q(`UPDATE physio_protocols SET is_archived = true WHERE id = $1`, [draftId]); return msg([tu("submit_plan", onDraft())]); },
          msg([tu("submit_plan", onDraft())]), msg([tu("submit_plan", onDraft())]));
        try { await runAgentOnce({ skipReconcile: true }); } finally { await q(`UPDATE physio_protocols SET is_archived = false WHERE id = $1`, [draftId]); }
        const jf5 = (await jobsOf(pf5))[0];
        same("PF.11 **بروتوكولٌ أُرشف ⟵ يُعاد إلى الكاتب في الجولتين وتنبيهٌ في الأخيرة** (§4.jk — كان `protocol_missing` مانعاً)", [jf5.status, jf5.error_detail ?? null], ["succeeded", null]);
        same("PF.11ب §4.iy × §4.jk **البوّابةُ في «matched» بلا مراجع**: تُعيد الكاتبَ في الجولتين الأوليين وتمرّ بتنبيهٍ في الأخيرة — ولا مراجع، والتخطّي مسجَّل",
          [jf5.error_code ?? null, writerCalls().length, calls.filter((c) => c.role === "reviewer").length, jf5.result?.reviewSkipped ?? null], [null, 3, 0, "matched"]);
      }

      // (h) §4.ix (المراجعة) — مسوّدةٌ حُذفت خطّتُها المصدر لا تُستعمل، ومسوّدةٌ لحالةٍ بعد عملية لا تُطابَق لمن لا تسجّل معاينتُه العملية.
      {
        const sl = (await import("./physio_agent/shortlist"));
        const { runReadTool } = await import("./physio_agent/tools");
        const { loadGateProtocol } = await import("./physio_agent/context");
        const dxDraft = { diagnosis: "إبهام زنادي مع تيبّس", chiefComplaint: null, assessment: completeExamV2() };
        const src = (await q(`SELECT source_plan_id FROM physio_protocols WHERE id = $1`, [draftId]))[0].source_plan_id;
        await q(`UPDATE physio_protocols SET source_plan_id = NULL WHERE id = $1`, [draftId]);
        let orphan: unknown[] = [];
        try {
          orphan = [(await libraryIndex(db)).some((l) => l.id === draftId), (await sl.shortlistForExam(db, dxDraft)).some((m) => m.id === draftId),
            (await runReadTool("get_protocol", { protocol_id: draftId })).isError, (await loadGateProtocol(db, draftId))?.isArchived];
        } finally { await q(`UPDATE physio_protocols SET source_plan_id = $2 WHERE id = $1`, [draftId, src]); }
        same("PF.13 **مسوّدةُ Bionic AI حُذفت خطّتُها المصدر ⟵ لا فهرسَ ولا قائمةَ ولا قراءةَ والبوّابةُ كالمؤرشف**", orphan, [false, false, true, true]);
        //  المعاينةُ الموقَّعة مختومة — فالخطّةُ المصدر تُشير مؤقّتاً إلى معاينةٍ موقَّعة لمريضٍ آخر بعملية استبدال الركبة.
        const withTka = completeExamV2() as any; Object.assign(withTka.core, { surgery: "yes", surgeryType: "tka", surgeryDate: "2026-11-20", surgeonInstructions: "no", metalInField: "no" });
        const tkaExam = await sign(await patient("مصدر بعد عملية"), { assessment: withTka }, S.spec, false);
        const oldExam = (await q(`SELECT source_exam_id FROM physio_plans WHERE id = $1`, [src]))[0].source_exam_id;
        await q(`UPDATE physio_plans SET source_exam_id = $2 WHERE id = $1`, [src, tkaExam]);
        let postop: unknown[] = [];
        try {
          postop = [(await loadGateProtocol(db, draftId))?.sourcePostOp ?? null, (await sl.shortlistForExam(db, dxDraft)).some((m) => m.id === draftId),
            (await sl.shortlistForExam(db, { ...dxDraft, assessment: withTka })).some((m) => m.id === draftId)];
        } finally { await q(`UPDATE physio_plans SET source_exam_id = $2 WHERE id = $1`, [src, oldExam]); }
        same("PF.14 **مسوّدةٌ وُلدت من حالةٍ بعد عملية** تحمل عمليتَها للبوّابة (G13g) **ولا تُطابَق لمريضٍ لا تسجّل معاينتُه العمليةَ نفسَها**، وتُطابَق لمن تسجّلها",
          postop, [["tka"], false, true]);
      }

      // (g) الاستئنافُ من نقطة `submitted` في وضع «matched» — بلا كاتب، والمراجعُ بلا بحث.
      {
        const pf6 = await patient("استئناف مطابق");
        await sign(pf6); await waitJobs(pf6, 1); await onlyThis(pf6);
        resetModel();
        let stopE = true;
        setPipelineHookForTests((point) => { if (point === "after_checkpoint_submitted" && stopE) { stopE = false; throw new AgentStop("shutdown"); } });
        queues.writer.push(msg([tu("submit_plan", libFor())]));
        try { await runAgentOnce({ skipReconcile: true }); } finally { setPipelineHookForTests(null); }
        const cpMode = (await jobsOf(pf6))[0]?.checkpoint?.writerMode;
        await q(`UPDATE physio_agent_jobs SET locked_by = NULL, locked_at = NULL WHERE patient_id = $1`, [pf6]);
        resetModel();
        queues.reviewer.push(pass());
        await runAgentOnce({ skipReconcile: true });
        const jf6 = (await jobsOf(pf6))[0];
        same("PF.12 **الاستئنافُ من `submitted` في «matched»** (خطّةٌ على بروتوكولٍ من خارج القائمة): لا كاتبَ ثانيةً، والمراجعُ بلا بحث، والطريقُ «matched»",
          [cpMode, jf6.status, writerCalls().length, webTools(calls.find((c) => c.role === "reviewer")), jf6.result?.protocolFirst?.path, jf6.result?.reviewSkipped ?? null],
          ["matched", "succeeded", 0, [], "matched", null]);
      }
      // (g2) §4.iy — الاستئنافُ في «matched» بخطّةٍ على بروتوكولٍ من القائمة: من `submitted` ثمّ من `saving` — لا كاتبَ ولا مراجع، و`reviewSkipped` يعبر النقطتين.
      {
        const pf9 = await patient("استئناف بلا مراجع");
        await sign(pf9, { diagnosis: "إبهام زنادي مع تيبّس" }); await waitJobs(pf9, 1); await onlyThis(pf9);
        resetModel();
        let stopAt: string | null = "after_checkpoint_submitted";
        setPipelineHookForTests((point) => { if (point === stopAt) { stopAt = point === "after_checkpoint_submitted" ? "after_checkpoint_saving" : null; throw new AgentStop("shutdown"); } });
        queues.writer.push(msg([tu("submit_plan", onDraft())]));
        const seen: unknown[] = [];
        try {
          await runAgentOnce({ skipReconcile: true });
          seen.push((await jobsOf(pf9))[0]?.checkpoint?.stage);
          await q(`UPDATE physio_agent_jobs SET locked_by = NULL, locked_at = NULL WHERE patient_id = $1`, [pf9]);
          resetModel();
          await runAgentOnce({ skipReconcile: true });
          const cp9 = (await jobsOf(pf9))[0]?.checkpoint;
          seen.push(cp9?.stage, cp9?.reviewSkipped ?? null, calls.length);
          await q(`UPDATE physio_agent_jobs SET locked_by = NULL, locked_at = NULL WHERE patient_id = $1`, [pf9]);
          resetModel();
          await runAgentOnce({ skipReconcile: true });
        } finally { setPipelineHookForTests(null); }
        const jf9 = (await jobsOf(pf9))[0];
        same("PF.16 §4.iy **الاستئنافُ في «matched» بخطّةٍ من القائمة** من `submitted` ثمّ من `saving`: لا كاتبَ ولا مراجع، و`reviewSkipped` في النقطة والنتيجة",
          [...seen, jf9.status, calls.length, jf9.result?.reviewSkipped, jf9.result?.protocolFirst?.path],
          ["submitted", "saving", "matched", 0, "succeeded", 0, "matched", "matched"]);
        //  والتبنّي (وظيفةُ مسوّدة الاستمارة ⟵ التوقيع) يحمل الطريقَ وتخطّيَ المراجع إلى نقطة «الحفظ».
        const { adoptionCheckpoint } = await import("./physio_agent/store");
        const acp = adoptionCheckpoint({ id: Number(jf9.id), result: jf9.result } as any);
        same("PF.17 §4.iy **نقطةُ التبنّي تحمل `reviewSkipped` والطريق** (كانت تُكتب «library» بعد التبنّي)",
          [acp.stage, acp.reviewSkipped, acp.pf?.passMode, acp.pf?.startMode, (acp.pf?.candidates ?? []).length > 0,
            adoptionCheckpoint({ id: 1, result: { proposal: {} } } as any).reviewSkipped ?? null], ["saving", "matched", "matched", "matched", true, null]);
      }
      {
        //  §4.iy — النصوصُ لا تَعِد بمراجعٍ لا يجري: الكاتبُ يعلم أنّه آخرُ فحصٍ سريريّ في «البروتوكول أوّلاً».
        const { WRITER_SYSTEM } = await import("./physio_agent/prompts");
        const { MATCHED_TASK_LINE } = await import("./physio_agent/context");
        same("PF.18 §4.iy **نصّا الكاتب و«PROTOCOL FIRST» يقولان: لا مراجعَ ثانٍ للخطّة على بروتوكولٍ من القائمة**",
          [/NO SECOND REVIEW \(PROTOCOL FIRST\)/.test(WRITER_SYSTEM), /nor for a plan on a shortlisted protocol in a PROTOCOL FIRST/.test(WRITER_SYSTEM.replace(/\s+/g, " ")),
            /deterministic gates are the only reviewer in this pass/.test(MATCHED_TASK_LINE("x", false))], [true, true, true]);
      }
      // (i) §4.ix (المراجعة) — الاستئنافُ بعد «لا بروتوكولَ يناسب»: الطريقُ الأوّل محفوظ (القائمةُ ووضعُ البداية)، والسياقُ بلا «البروتوكول أوّلاً».
      {
        const pf7 = await patient("استئناف بعد الانتقال");
        await sign(pf7); await waitJobs(pf7, 1); await onlyThis(pf7);
        resetModel();
        let stopE = true;
        setPipelineHookForTests((point) => { if (point === "after_checkpoint_submitted" && stopE) { stopE = false; throw new AgentStop("shutdown"); } });
        queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolX({ library_protocol: lp({ title_ar: "حالةٌ نادرة للاختبار", title_en: "Rare test condition" }) }))],
          "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }));
        try { await runAgentOnce({ skipReconcile: true }); } finally { setPipelineHookForTests(null); }
        await q(`UPDATE physio_agent_jobs SET locked_by = NULL, locked_at = NULL WHERE patient_id = $1`, [pf7]);
        resetModel();
        queues.reviewer.push(pass());
        queues.auditor.push(auditMsg("pass"));
        await runAgentOnce({ skipReconcile: true });
        const jf7 = (await jobsOf(pf7))[0];
        const revText = JSON.stringify((calls.find((c) => c.role === "reviewer")?.body.messages[0] as any)?.content ?? null);
        same("PF.15 **الاستئنافُ بعد الانتقال إلى «خارج المكتبة»**: القائمةُ الأولى ووضعُ البداية «matched» في النتيجة، والمراجعُ بلا سياق «البروتوكول أوّلاً»",
          [jf7.status, jf7.result?.protocolFirst?.startMode, (jf7.result?.protocolFirst?.candidates ?? []).length > 0, jf7.result?.protocolFirst?.switchedToOol,
            jf7.result?.protocolFirst?.path, /protocolFirst|protocolDetail/.test(revText)],
          ["succeeded", "matched", true, true, "out_of_library", false]);
      }
      // (j) والاستئنافُ عند المدقّق بعد الانتقال: سياقُ المدقّق بلا «البروتوكول أوّلاً» (لا تُعاد المطابقة).
      {
        const pf8 = await patient("استئناف عند المدقق");
        await sign(pf8); await waitJobs(pf8, 1); await onlyThis(pf8);
        resetModel();
        let stopA = true;
        setPipelineHookForTests((point) => { if (point === "after_checkpoint_audit" && stopA) { stopA = false; throw new AgentStop("shutdown"); } });
        queues.writer.push(toOol(), msg([...fetchBlocks(GUIDE), tu("submit_plan", oolX({ library_protocol: lp({ title_ar: "حالةٌ نادرة ثانية", title_en: "Rare test condition two" }) }))],
          "tool_use", { server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } }));
        queues.reviewer.push(pass());
        try { await runAgentOnce({ skipReconcile: true }); } finally { setPipelineHookForTests(null); }
        const cpStage = (await jobsOf(pf8))[0]?.checkpoint?.stage;
        await q(`UPDATE physio_agent_jobs SET locked_by = NULL, locked_at = NULL WHERE patient_id = $1`, [pf8]);
        resetModel();
        queues.auditor.push(auditMsg("pass"));
        await runAgentOnce({ skipReconcile: true });
        const jf8 = (await jobsOf(pf8))[0];
        const audText = JSON.stringify((calls.find((c) => c.role === "auditor")?.body.messages[0] as any)?.content ?? null);
        same("PF.15ب **الاستئنافُ عند المدقّق بعد الانتقال**: لا مطابقةَ ثانيةً ولا سياقَ «البروتوكول أوّلاً» للمدقّق، والطريقُ الأوّل محفوظ",
          [cpStage, jf8.status, /protocolFirst|protocolDetail/.test(audText), jf8.result?.protocolFirst?.startMode, jf8.result?.protocolFirst?.switchedToOol],
          ["audit", "succeeded", false, "matched", true]);
      }
    } finally {
      setProtocolFirstForTests(false);
    }

    //  §4.ir — قسمٌ مستقلّ في آخر الملفّ.
    await sectionEvidenceProgramsGoals();
  } catch (e) {
    failures++;
    console.error("❌ FAIL  استثناءٌ في الاختبار:", e);
  } finally {
    setPipelineHookForTests(null);
    httpServer.close();
    await cleanup();
  }
  console.log(`\n${failures === 0 ? "✅ كلُّ التأكيدات نجحت" : `❌ ${failures} تأكيداً سقط`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

// ══ مساعداتُ الخطط خارج المكتبة ══
function exRow(id: number) { return { exercise_id: id, proposed_key: null, sets: 2, reps: 10, hold_seconds: null, rest_seconds: null, dose_note_ar: null, dose_note_en: null, why_en: null }; }
function phase(exercises: any[]) {
  return { name_ar: "المرحلة", name_en: "Phase", session_from: 1, session_to: 12, goals_ar: "أهداف", goals_en: null, progress_criteria_ar: null, progress_criteria_en: null,
    education_ar: null, education_en: null, exercises };
}
function card(over: Record<string, unknown> = {}) {
  return { key: "new1", name_ar: "تمرين جديد", name_en: "New exercise", kind: "strength", region: "lumbar", purpose_en: "x", steps_ar: "خطوات", steps_en: "steps",
    stop_if_ar: null, stop_if_en: null, sets: 2, reps: 10, hold_seconds: null, source_url: GUIDE, ...over };
}
function lp(over: Record<string, unknown> = {}) {
  return { title_ar: "بروتوكول جديد", title_en: "New protocol", category: "spine", age_group: "adult", summary_ar: "ملخّص عامّ", summary_en: null, indications_en: null,
    contraindications_ar: null, contraindications_en: null, goals_ar: null, goals_en: null, ...over };
}
function oolPlan(over: Record<string, unknown> = {}) {
  return {
    mode: "out_of_library", protocol_id: null, track: null, starting_phase: 1, dose: { total_sessions: 12, sessions_per_week: 3, session_minutes: 45, why_en: null },
    phase_notes: [], phases: [phase([exRow(1)])], devices: [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null, program: null,
      fallback: [], evidence: "optional", reason_ar: "س", reason_en: "w" }], removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: lp(),
    precautions_ar: null, precautions_en: null, stop_rules_ar: null, stop_rules_en: null, home_program_ar: null, home_program_en: null, measures: [],
    goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [],
    sources: [{ title: "g", url: GUIDE, org: null, year: null, used_for: null }], ...over,
  };
}

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id));
  await q(`DELETE FROM physio_agent_jobs WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM physio_exam_red_flag_reviews WHERE patient_id = ANY($1::int[])`, [pts]);
  for (const id of pts) { try { await storage.deletePatient(id); } catch (e) { console.error("cleanup delete", id, (e as Error).message); } }
  const protos = (await q(`SELECT id FROM physio_protocols WHERE code = 'TEST-OPUS-LIB' OR origin = 'opus'`)).map((r) => Number(r.id));
  await q(`DELETE FROM physio_protocols WHERE id = ANY($1::int[])`, [protos]);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-OPUS-%' OR code LIKE 'opus-%'`);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = ANY($1::int[])`, [[B1, B3]]);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type LIKE 'physio_%' AND (exclude_user_id = ANY($1::int[]) OR target_user_ids && $1::int[] OR target_user_ids IS NULL)`, [IDS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[]) OR branch_id = ANY($2::int[])`, [IDS, [B1, B3]]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [[B1, B3]]);
}

// ══ §4.ir — قراراتُ سليم ١ و٢ و٦: الأجهزةُ بترتيب الدليل · البرنامجُ الداخليّ · إسقاطُ أهداف المرحلة (صرفةٌ بلا قاعدة) ══════════════════
async function sectionEvidenceProgramsGoals() {
  console.log("\n── ب. §4.ir الأجهزةُ بالدليل والبرنامجُ الداخليّ وإسقاطُ الأهداف ──");
  const { allowedPlanDevices, allowedPlanDeviceTiers, applyGoalDrops, goalClauses } = await import("@shared/physio_agent_gates");
  const { snapshotFromAmendDelta } = await import("@shared/physio_plan_versions");
  const { buildPlanView, buildExecSheet, therapistBrief } = await import("@shared/physio_plan_view");
  const { WRITER_SYSTEM, REVIEWER_SYSTEM } = await import("./physio_agent/prompts");
  const line = (deviceCode: string, centreUse: "core" | "adjunct" | "not_used", evidence: string) => ({ deviceCode, centreUse, evidence, minutes: 10, everyDays: null, times: null,
    params: {}, parameters: null, parametersEn: null, note: null, noteEn: null });
  const G1 = "تخفيف الألم؛ تحسين المدى الحركي؛ العودة إلى الرياضة";
  const G1E = "Reduce pain; improve range of motion; return to sport";
  const phaseB = (position: number, goals: string | null, goalsEn: string | null = null) => ({ position, nameAr: `م${position}`, nameEn: `P${position}`,
    sessionFrom: (position - 1) * 4 + 1, sessionTo: position * 4, timeframe: null, timeframeEn: null, goals, goalsEn, education: `تثقيف ${position}`, educationEn: null,
    progressCriteria: `ينتقل حين ${position}`, progressCriteriaEn: null, notes: `ملاحظة ${position}`, notesEn: null,
    exercises: [{ exerciseId: 1, sets: 2, reps: 10, holdSeconds: null, restSeconds: null, doseNote: null, doseNoteEn: null, note: null, noteEn: null }] });
  const protoB = (devices = [line("electro", "core", "recommended"), line("tecar", "adjunct", "optional"), line("megnatik", "adjunct", "not_recommended"),
    line("ultrasound", "not_used", "not_recommended")]): GateProtocol => ({
    id: 88, code: "tb", status: "approved", origin: "library", isArchived: false, totalSessions: 12, maxTotalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, devices,
    phases: [phaseB(1, G1, G1E), phaseB(2, "تقوية الفخذ؛ أوقف التمرين إذا زاد الألم"), phaseB(3, "هدفٌ وحيد")] });
  const ctxB = (over: Partial<GateContext> = {}): GateContext => ({
    agentGate: { allowed: true, code: "clear", reason: "" }, forbidden: [], knownDeviceCodes: new Set(["electro", "tecar", "megnatik", "ultrasound", "exercise"]),
    branchAvailable: new Set(["electro", "tecar", "megnatik", "ultrasound", "exercise"]), protocol: protoB(),
    exercises: new Map([[1, { archived: false, status: "approved", kind: "strength", region: "knee" }]]), fetchedUrls: new Set(), searchedUrls: new Set(), libraryIds: new Set([88]),
    ids: patientIdentifierSet({ name: "سالم كريم" }), final: false, ...over });
  const devB = (code: string, use = "adjunct") => ({ device_code: code, use, minutes: 10, every_days: null, times: null, btl_model_id: null, program: null, fallback: [], evidence: null,
    reason_ar: `سبب ${code}`, reason_en: "why", continues_after_block: null, reassess_ar: "بعد 6 جلسات", visits_from: null, visits_to: null });
  const libB = (over: Record<string, unknown> = {}) => ({
    mode: "library", protocol_id: 88, track: null, starting_phase: 1, dose: { total_sessions: 12, sessions_per_week: 3, session_minutes: 60, why_en: null }, phase_notes: [], dropped_goals: [],
    phases: [], devices: [devB("electro", "core")], removed_devices: [], exercise_doses: [], exercise_changes: [], proposed_cards: [], library_protocol: null,
    precautions_ar: "احتياط", precautions_en: null, stop_rules_ar: "توقّف إذا زاد الألم", stop_rules_en: null, home_program_ar: null, home_program_en: null, measures: [],
    goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [], sources: [], ...over });
  const gateB = (input: unknown, over: Partial<GateContext> = {}) => {
    const p = parseSubmittedPlan(input);
    if (!p.ok) throw new Error(`parse: ${p.errors.join("; ")}`);
    return applyPlanGates(p.value, ctxB(over));
  };
  const cs = (r: ReturnType<typeof gateB>) => r.log.map((e) => e.code);
  const ds = (r: ReturnType<typeof gateB>) => r.plan.devices.map((d) => d.deviceCode);

  // ── Q1 — الأجهزةُ بترتيب الدليل (G14c) ──
  same("B.4j **غيرُ الموصى به بجانب جهازٍ يسنده الدليل يُحذف** (`against_evidence_device`) بلا منع، ويبقى الموصى به",
    (() => { const r = gateB(libB({ devices: [devB("electro", "core"), devB("megnatik")] }));
      return [ds(r), r.plan.removed.map((x) => [x.deviceCode, x.code]), r.blocking.length]; })(),
    [["electro"], [["megnatik", "against_evidence_device"]], 0]);
  same("B.4k **وحده بينما جهازٌ يسنده الدليل مسموحٌ لم يُترك بسبب ⟵ مانع** `against_device_preferred_exists` بالمسموح (أساسيٌّ واختياريّ)",
    (() => { const r = gateB(libB({ devices: [devB("megnatik")] }));
      const b = r.blocking.find((x) => x.code === "against_device_preferred_exists"); return [Boolean(b), b?.after, ds(r)]; })(),
    [true, ["electro", "tecar"], ["megnatik"]]);
  same("B.4l **وكلُّ ما يسنده الدليل تُرك بسببٍ مكتوب ⟵ تنبيهٌ** `against_device_only` لا منع",
    (() => { const r = gateB(libB({ devices: [devB("megnatik")], removed_devices: [{ device_code: "electro", reason_ar: "منظّم قلب", reason_en: null },
      { device_code: "tecar", reason_ar: "معدنٌ في المنطقة", reason_en: null }] }));
      return [r.blocking.map((x) => x.code), cs(r).includes("against_device_only"), ds(r)]; })(),
    [[], true, ["megnatik"]]);
  same("B.4l٢ **وسببٌ أقصرُ من ثلاثة أحرف لا يُعدّ سبباً**",
    gateB(libB({ devices: [devB("megnatik")], removed_devices: [{ device_code: "electro", reason_ar: "x", reason_en: null },
      { device_code: "tecar", reason_ar: "معدنٌ في المنطقة", reason_en: null }] })).blocking.find((x) => x.code === "against_device_preferred_exists")?.after, ["electro"]);
  same("B.4k٢ §4.jk — **وفي الجولة الأخيرة تنبيهٌ لا منع** بالمسموح نفسِه",
    (() => { const r = gateB(libB({ devices: [devB("megnatik")] }), { final: true });
      return [r.blocking.map((x) => x.code), r.log.find((x) => x.code === "against_device_preferred_exists")?.kind, r.log.find((x) => x.code === "against_device_preferred_exists")?.after]; })(),
    [[], "warning", ["electro", "tecar"]]);
  same("B.4m **ما يسنده الدليلُ ممنوعٌ بالمعاينة ⟵ غيرُ الموصى به وحده يمرّ، ويبقى إلزامياً**: `allowedPlanDevices` = [megnatik]، وخطّةٌ بالتمرين وحده ⟵ `no_device` بالمغناطيس",
    (() => {
      const forbidden = [{ deviceCode: "electro", reasonAr: "منظّم", source: "exam" as const }, { deviceCode: "tecar", reasonAr: "معدن", source: "exam" as const }];
      const alone = gateB(libB({ devices: [devB("megnatik")] }), { forbidden });
      const none = gateB(libB({ devices: [devB("exercise", "core")] }), { forbidden });
      return [alone.blocking.length, cs(alone).some((c) => c.startsWith("against_")), allowedPlanDevices(ctxB({ forbidden }), true),
        none.blocking.find((x) => x.code === "no_device")?.after]; })(),
    [0, false, ["megnatik"], ["megnatik"]]);
  same("B.4m٢ **والمسموحُ بالترتيب**: `allowedPlanDeviceTiers` يقسم، و`allowedPlanDevices` يقدّم ما يسنده الدليل، وخارجَ المكتبة كلُّه مفضَّل",
    [allowedPlanDeviceTiers(ctxB(), true), allowedPlanDevices(ctxB(), true), allowedPlanDeviceTiers(ctxB(), false).against],
    [{ preferred: ["electro", "tecar"], against: ["megnatik"] }, ["electro", "tecar"], []]);
  same("B.4n **خارجَ المكتبة كما كان**: غيرُ الموصى به يُحذف بـ`not_recommended` ولا قاعدةَ ترتيب",
    (() => { const r = gateB(oolPlan({ devices: [{ ...devB("electro", "core"), evidence: "optional" }, { ...devB("megnatik"), evidence: "not_recommended" }] }), { protocol: null });
      return [ds(r), cs(r).includes("not_recommended"), cs(r).some((c) => c.startsWith("against_"))]; })(),
    [["electro"], true, false]);
  //  §4.ir × §4.is (الدمج): الدليلُ على **السطر** — استعمالٌ للتحفيز ضدّه الدليلُ يُحذف وحده ولا يأخذ معه استعمالَه الآخر الذي يسنده الدليل.
  {
    const vl = (key: string, evidence: string) => ({ ...line("electro", "adjunct", evidence), variantKey: key, variantAr: key, variantEn: key });
    const pv = protoB([vl("fes", "recommended"), vl("tens", "not_recommended"), line("tecar", "adjunct", "optional"), line("megnatik", "adjunct", "not_recommended")]);
    const r = gateB(libB({ devices: [{ ...devB("electro", "core"), variant_key: "fes" }, { ...devB("electro"), variant_key: "tens" }] }), { protocol: pv });
    same("B.VK **G14c بالسطر**: استعمالُ التحفيز الذي ضدّه الدليلُ يُحذف ويبقى استعمالُه الموصى به، والطبقتان برمز الجهاز بلا تكرار",
      [r.plan.devices.map((d) => `${d.deviceCode}#${d.variantKey ?? ""}`), r.plan.removed.map((x) => [x.deviceCode, x.code]), r.blocking.length,
        allowedPlanDeviceTiers(ctxB({ protocol: pv }), true)],
      [["electro#fes"], [["electro", "against_evidence_device"]], 0, { preferred: ["electro", "tecar"], against: ["megnatik"] }]);
  }

  // ── Q6 — إسقاطُ أهداف المرحلة (G12g) ──
  const drop = (phase: number, goal_ar: string, reason_ar = "لا يمارس رياضة", goal_en: string | null = null) => ({ phase, goal_ar, goal_en, reason_ar, reason_en: null });
  const keepFields = (r: ReturnType<typeof gateB>) => r.plan.phases.map((p) => [p.progressCriteria, p.education, p.notes, p.exercises.length]);
  const plain = gateB(libB());
  same("Q6.1 **عبارةٌ كاملة بسببها تُسقط** من الأهداف (والإنكليزيةُ بعبارتها)، والمعاييرُ والتثقيفُ والملاحظاتُ والتمارينُ والاحتياطاتُ وقواعدُ التوقّف كما هي بحرفها",
    (() => { const r = gateB(libB({ dropped_goals: [drop(1, "العودة إلى الرياضة", "لا يمارس رياضة", "return to sport")] }));
      return [r.plan.phases[0].goals, r.plan.phases[0].goalsEn, JSON.stringify(keepFields(r)) === JSON.stringify(keepFields(plain)),
        [r.plan.precautionsAr, r.plan.stopRulesAr], r.plan.droppedGoals, cs(r).includes("goal_dropped"), r.blocking.length]; })(),
    ["تخفيف الألم؛ تحسين المدى الحركي", "Reduce pain; improve range of motion", true, ["احتياط", "توقّف إذا زاد الألم"],
      [{ phase: 1, goalAr: "العودة إلى الرياضة", goalEn: "return to sport", reasonAr: "لا يمارس رياضة", reasonEn: null, by: "opus" }], true, 0]);
  same("Q6.2 **جزءُ عبارةٍ أو ما ليس في المرحلة لا يُسقط شيئاً** (`goal_not_in_protocol`)",
    (() => { const r = gateB(libB({ dropped_goals: [drop(1, "العودة"), drop(2, "تخفيف الألم"), drop(9, "تخفيف الألم")] }));
      return [r.plan.phases.map((p) => p.goals), cs(r).filter((c) => c === "goal_not_in_protocol").length, r.plan.droppedGoals ?? null]; })(),
    [[G1, "تقوية الفخذ؛ أوقف التمرين إذا زاد الألم", "هدفٌ وحيد"], 3, null]);
  same("Q6.3 **بلا سببٍ لا يُسقط** (`goal_reason_missing`)",
    (() => { const r = gateB(libB({ dropped_goals: [drop(1, "العودة إلى الرياضة", "  ")] })); return [r.plan.phases[0].goals, cs(r).includes("goal_reason_missing")]; })(), [G1, true]);
  same("Q6.4 **لا تُسقط أهدافُ المرحلة كلُّها** — آخرُ هدفٍ يبقى (`goal_drop_all`)",
    (() => { const r = gateB(libB({ dropped_goals: [drop(3, "هدفٌ وحيد")] })); return [r.plan.phases[2].goals, cs(r).includes("goal_drop_all")]; })(), ["هدفٌ وحيد", true]);
  same("Q6.5 **عبارةُ التوقّف في الأهداف لا تُسقط** (`goal_safety_clause_kept`)، وغيرُها في المرحلة نفسِها يُسقط",
    (() => { const r = gateB(libB({ dropped_goals: [drop(2, "أوقف التمرين إذا زاد الألم")] }));
      const r2 = gateB(libB({ dropped_goals: [drop(1, "تخفيف الألم", "ألمٌ صفر عند الفحص")] }));
      return [r.plan.phases[1].goals, cs(r).includes("goal_safety_clause_kept"), r2.plan.phases[0].goals]; })(),
    ["تقوية الفخذ؛ أوقف التمرين إذا زاد الألم", true, "تحسين المدى الحركي؛ العودة إلى الرياضة"]);
  same("Q6.6 **نصُّ المعايير أو التوقّف عبر `dropped_goals` لا يُمسّ** — ليس في الأهداف",
    (() => { const r = gateB(libB({ dropped_goals: [drop(1, "ينتقل حين 1"), drop(1, "توقّف إذا زاد الألم")] }));
      return [r.plan.phases[0].progressCriteria, r.plan.stopRulesAr, r.plan.phases[0].goals]; })(), ["ينتقل حين 1", "توقّف إذا زاد الألم", G1]);
  same("Q6.7 **خارجَ المكتبة `dropped_goals` خطأٌ في المحلّل**، وفي المكتبة يُقرأ، وبلا عبارةٍ خطأ",
    [(() => { const p = parseSubmittedPlan(oolPlan({ dropped_goals: [drop(1, "أهداف")] })); return p.ok ? null : p.errors.some((e) => /dropped_goals must be empty/.test(e)); })(),
      (() => { const p = parseSubmittedPlan(libB({ dropped_goals: [drop(1, "العودة إلى الرياضة")] })); return p.ok ? p.value.droppedGoals : null; })(),
      (() => { const p = parseSubmittedPlan(libB({ dropped_goals: [{ phase: 1, goal_ar: "", goal_en: null, reason_ar: "x", reason_en: null }] })); return p.ok; })()],
    [true, [{ phase: 1, goalAr: "العودة إلى الرياضة", goalEn: null, reasonAr: "لا يمارس رياضة", reasonEn: null }], false]);
  {
    //  Q6.8 — تعديلُ Bionic AI بعد الاعتماد: الإسقاطُ على النسخة النافذة، وما أُسقط قبلها باقٍ.
    const snap: any = { schema: 1, mode: "library", protocolId: 88, draftProtocolId: null, protocolCode: "tb", titleAr: "خ", titleEn: "P", track: null, startingPhase: 1,
      totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, texts: { goalsAr: null, goalsEn: null, precautionsAr: null, precautionsEn: null, stopRulesAr: null, stopRulesEn: null,
        homeProgramAr: null, homeProgramEn: null, rationaleAr: null, rationaleEn: null },
      protocolTexts: { goals: null, goalsEn: null, exercises: null, exercisesEn: null, contraindications: null, contraindicationsEn: null, precautions: null, precautionsEn: null },
      forbidden: [], devices: [], phases: [{ ...phaseB(1, "تحسين المدى الحركي؛ العودة إلى الرياضة"), exercises: [] }, { ...phaseB(2, "تقوية؛ مشي"), exercises: [] }],
      exerciseChanges: [], phaseNotes: [], measuresOwn: false, measures: [], sources: [], removed: [],
      droppedGoals: [{ phase: 1, goalAr: "تخفيف الألم", goalEn: null, reasonAr: "ألمٌ صفر", reasonEn: null, by: "opus" }],
      basis: { examId: 1, examFingerprint: "f", gateCode: "clear", redFlagReviewIds: [], approverConstraintReviewIds: [], branchId: 1, protocolUpdatedAt: null } };
    const p = parseSubmittedPlan(libB({ devices: [], dropped_goals: [drop(1, "العودة إلى الرياضة"), drop(2, "مشي", "يمشي بلا صعوبة")] }), { mode: "library", protocolId: 88 });
    if (!p.ok) throw new Error(p.errors.join("; "));
    const c = snapshotFromAmendDelta(snap, p.value, { cards: new Map(), deviceLabels: new Map(), protocolLines: null });
    same("Q6.8 **التعديلُ يُسقط على النسخة النافذة ويُبقي ما أُسقط قبلها**، والمعاييرُ كما هي",
      [c.phases.map((x: any) => x.goals), c.droppedGoals?.map((g) => g.goalAr), c.phases.map((x: any) => x.progressCriteria)],
      [["تحسين المدى الحركي", "تقوية"], ["تخفيف الألم", "العودة إلى الرياضة", "مشي"], ["ينتقل حين 1", "ينتقل حين 2"]]);
  }
  same("Q6.9 **العباراتُ بفواصلها** («؛» و«;» والسطرُ و«•»)، والإسقاطُ لا يترك فاصلاً معلّقاً",
    (() => { const ph = [{ position: 1, goals: "• أوّل\n• ثانٍ\n• ثالث", goalsEn: null }];
      const out = applyGoalDrops(ph, [{ phase: 1, goalAr: "أوّل", goalEn: null, reasonAr: "سبب", reasonEn: null }]);
      return [goalClauses("أ؛ ب; ج\nد • هـ"), ph[0].goals, out.length]; })(),
    [["أ", "ب", "ج", "د", "هـ"], "ثانٍ\n• ثالث", 1]);
  {
    //  Q6.10 — العرض: الخطّةُ تذكر ما أُسقط بسببه للطبيب، وملخّصُ المعالج بالأهداف الباقية وحدها.
    const snap: any = { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, mode: "library", titleAr: "خ", texts: { stopRulesAr: null, precautionsAr: null, homeProgramAr: null },
      forbidden: [], measures: [], devices: [], phases: [{ ...phaseB(1, "تحسين المدى الحركي"), exercises: [] }],
      droppedGoals: [{ phase: 1, goalAr: "العودة إلى الرياضة", goalEn: null, reasonAr: "لا يمارس رياضة", reasonEn: null, by: "opus" }] };
    const view = buildPlanView({ snapshot: snap, draft: true, version: null, versionAt: null, versionBy: null, protocolTitle: null, cards: new Map(), constraints: [],
      startDay: "2026-12-05", urgentReferral: [] });
    const brief = therapistBrief(view, buildExecSheet({ snapshot: snap, cards: new Map(), diagnosisLine: null, findings: [], imageUrl: () => null }));
    same("Q6.10 **الخطّةُ تذكر المُسقطَ بسببه، وملخّصُ المعالج بالباقي وحده**",
      [view.phases[0].goal, view.phases[0].droppedGoals, brief.phases[0].goal, JSON.stringify(brief).includes("العودة إلى الرياضة")],
      ["تحسين المدى الحركي", [{ goalAr: "العودة إلى الرياضة", reasonAr: "لا يمارس رياضة" }], "تحسين المدى الحركي", false]);
  }
  {
    //  §4.iv التكملة (مراجعةُ التحقّق) — التهيّجُ «غير معروف» يُعامَل كالعالي في اتّساق الجرعة (كان يُعدّ منخفضاً فلا تنبيه).
    const { doseChecks } = await import("@shared/physio_plan_view");
    const snap: any = { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 50, phases: [{ position: 1, goals: "هدف", exercises: [{ nameAr: "قرفصاء", nameEn: "Squat", sets: 4, reps: 10 }] }] };
    const warn = (irr: string | null) => doseChecks(snap, { irritability: irr }).filter((c) => /التهيّج/.test(c.textAr)).map((c) => c.textAr.slice(0, 30));
    same("DC.1 **التهيّجُ «غير معروف» = عالٍ في اتّساق الجرعة**، والمنخفضُ والمتوسّطُ بلا تنبيه",
      [warn("unknown").length, /غير معروف/.test(doseChecks(snap, { irritability: "unknown" })[0]?.textAr ?? ""), warn("high").length, warn("moderate").length, warn(null).length],
      [1, true, 1, 0, 0]);
  }
  // ── حرّاسُ التعليمات ──
  same("B.P **التعليمات**: الكاتبُ بترتيب الدليل والبرنامجِ الداخليّ و`dropped_goals`، والمراجعُ بلا «nothing to set» وبالترتيب والإسقاط",
    [/DEVICE CHOICE BY EVIDENCE/.test(WRITER_SYSTEM), /"not_recommended"[^.]*ONLY when no other allowed device/.test(WRITER_SYSTEM), /INTERNAL PROGRAMS/.test(WRITER_SYSTEM),
      /Never omit or drop a device because settings are missing/.test(WRITER_SYSTEM), /something to set/.test(WRITER_SYSTEM), /DROPPED GOALS/.test(WRITER_SYSTEM),
      /nothing to set/.test(REVIEWER_SYSTEM), /device choice by evidence/.test(REVIEWER_SYSTEM), /dropped_goals/.test(REVIEWER_SYSTEM)],
    [true, true, true, true, false, true, false, true, true]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
