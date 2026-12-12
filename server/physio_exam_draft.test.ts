// «Bionic AI داخل استمارة المعاينة» (§4.he — ترحيل ٢٠٢). `npm run test:physio-exam-draft`
// المسوّدةُ والحفظُ التلقائيّ والتوقيعُ منها، ووسمُ Bionic AI على المعاينة (`aiAssisted` — لا وظيفةَ بلا الزرّ: تحديثُ المالك)، ووظيفةُ الوكيل على لقطة المسوّدة وأسئلتُها في الاستمارة، والتبنّي عند التوقيع
// بلا نداءٍ للنموذج، ورصيدُ الحساب، والحذفُ والدمجُ والسلّة — على النقاط الحقيقية وPostgres محلّي **بنموذجٍ مزيّف** (`setAgentModelForTests`).

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-exam-draft-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { db, pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import { emptyExamV3 } from "@shared/physio_exam_v2";
import { examV2Missing } from "@shared/physio_exam_v2";
import { examUnknownSet } from "@shared/physio_exam_v2";
import { applyProductionChecks } from "./test_fixtures/production_checks";
import { setAgentModelForTests, type AgentModelCall } from "./physio_agent/model";
import { isCreditExhausted, setRetryDelaysForTests } from "./physio_agent/conversation";
import { runAgentOnce, setAgentTimingForTests } from "./physio_agent/worker";
import { reconcilerScan } from "./physio_agent/reconcile";
import { softDeletePatient } from "./patients/trash_store";
import { isBroadcastWrite } from "./live/updates";
import { contentFingerprint, examFingerprint } from "./physio_agent/fingerprint";
import { draftSubjectOf } from "./medical/physio_assessment_input";
import { JOB_ERROR_TEXTS } from "@shared/physio_agent";
import { AI_CAP_REACHED_TEXT, baghdadDayOf, baghdadMonthOf } from "@shared/ai_pricing";
import { toEnglishDigits } from "@shared/digits";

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

const PORT = Number(process.env.PHYSIO_EXAM_DRAFT_TEST_PORT) || 7053;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-مسوّدة-المعاينة";
const B1 = 9961, B2 = 9962;
const ADMIN = 9951, SUP = 9952, SPEC = 9953, SPEC2 = 9954, OTHER = 9955, SUPFAR = 9956;
const IDS = [ADMIN, SUP, SPEC, SPEC2, OTHER, SUPFAR];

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
const msg = (content: any[], stop: string = "tool_use"): Anthropic.Message => ({
  id: `msg_${++toolSeq}`, type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason: stop, stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: null },
} as any);
const tu = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++toolSeq}`, name, input });
const pass = () => msg([tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: ["constraints"] })]);
const NICE = "https://www.nice.org.uk/guidance/ng59";
const credit = () => new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error",
  message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } },
  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.", new Headers());

async function main() {
  console.log("\n── ق. القواعدُ الصرفة ──");
  same("Q.1 **رصيدُ الحساب يُعرف بأشكاله الثلاثة** (٤٠٠ بنصّه، و٤٠٢، و`billing_error`) — وغيرُه لا",
    [isCreditExhausted(credit()), isCreditExhausted(new Anthropic.APIError(402, { type: "error", error: { type: "billing_error", message: "x" } }, "x", new Headers())),
      isCreditExhausted(new Anthropic.APIError(403, { type: "error", error: { type: "billing_error", message: "x" } }, "x", new Headers())),
      isCreditExhausted(new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "max_tokens too large" } }, "max_tokens too large", new Headers())),
      isCreditExhausted(new Error("credit balance is too low"))],
    [true, true, true, false, false]);
  same("Q.2 **الحفظُ التلقائيّ لا يحرّك شاشاتِ الجميع**، وطلبُ Bionic AI والتوقيعُ والتجاهلُ يُشار",
    [isBroadcastWrite("PUT", "/api/physio/exam-drafts/12"), isBroadcastWrite("POST", "/api/physio/exam-drafts/12/opus"),
      isBroadcastWrite("POST", "/api/physio/exam-drafts/12/discard"), isBroadcastWrite("POST", "/api/physio/patients/3/exam-draft")], [false, true, true, true]);
  {
    const body = { diagnosis: "  ألم الظهر  ", notes: "", assessment: { ...completeExamV2(), aiAssisted: true, onsetAtSigning: "x", fieldSources: { a: 1 } } };
    const snap = draftSubjectOf(body);
    same("Q.3 **لقطةُ المسوّدة بتحويل التوقيع**: النصُّ مقصوص والفارغُ `null`، ومفاتيحُ الخادم لا تدخل",
      [snap.diagnosis, snap.notes, "aiAssisted" in (snap.assessment ?? {}), "onsetAtSigning" in (snap.assessment ?? {}), "fieldSources" in (snap.assessment ?? {})],
      ["ألم الظهر", null, false, false, false]);
    same("Q.4 **بصمةُ المحتوى لا تتغيّر بمفاتيح الخادم ولا بـ`undefined`** وتتغيّر بالتشخيص",
      [contentFingerprint({ assessment: { a: 1, onsetAtSigning: "2026", aiAssisted: false, b: undefined }, diagnosis: "x" }) === contentFingerprint({ assessment: { a: 1 }, diagnosis: "x" }),
        contentFingerprint({ assessment: { a: 1 }, diagnosis: "x" }) === contentFingerprint({ assessment: { a: 1 }, diagnosis: "y" })], [true, false]);
  }

  await applyProductionChecks(pool);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع مسوّدة المعاينة'), ($2, 'فرع آخر للمسوّدة')`, [B1, B2]);
  const users: [number, string, number, Record<string, unknown>][] = [[ADMIN, "admin", B1, {}], [SUP, "branch_manager", B1, { can_supervise_physio: true }],
    [SPEC, "physio_specialist", B1, {}], [SPEC2, "physio_specialist", B1, {}], [OTHER, "physio_specialist", B2, {}],
    [SUPFAR, "branch_manager", B2, { can_supervise_physio: true }]];
  for (const [id, role, b, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `draft-${id}`, `مستخدم ${id}`, role, b, JSON.stringify([b])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  //  §4.hf — **مَن يستعمل Bionic AI بلا اعتماد** صار مفتاحاً لكلّ مستخدم (والمسؤولُ بسلطته): هذه الحزمةُ تختبر المسوّدةَ والوكيلَ لا الإذن،
  //  فأخصائيّوها ومشرفُها يحملونه؛ وطلبُ الاعتماد ورفضُ مَن لا يحمله في `test:physio-ai-access`.
  await q(`UPDATE system_users SET can_use_bionic_ai = true WHERE id = ANY($1::int[])`, [IDS]);
  for (const u of [ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_plan_ready') ON CONFLICT DO NOTHING`, [u]);
  for (const u of [SPEC, SPEC2, ADMIN, SUP]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, 'physio_opus_questions') ON CONFLICT DO NOTHING`, [u]);
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "exercise", "tecar"]) {
    for (const b of [B1, B2]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], b]);
  }
  const EX1 = Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status) VALUES ('TEST-DRAFT-A', 'أ', 'A', 'strength', 'lumbar', 'approved') RETURNING id`))[0].id);
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ('TEST-DRAFT-LIB', 'بروتوكول المسوّدة', 'Draft test protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50) RETURNING id`))[0].id);
  await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [P, devId.electro]);
  {
    const ph = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'مرحلة', 'Phase', 1, 12) RETURNING id`, [P]))[0].id);
    await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, 0, 2, 10)`, [ph, EX1]);
  }
  //  بروتوكولٌ ثانٍ فيه التيكار أساسيّاً — للخطّة اليدوية بعد معاينةٍ «بدون المساعد».
  const P2 = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ('TEST-DRAFT-LIB2', 'بروتوكول التيكار', 'Tecar test protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50) RETURNING id`))[0].id);
  for (const c of ["electro", "tecar"]) await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [P2, devId[c]]);
  //  البروتوكولُ أقدمُ من كلّ اقتراح (شرطُ التبنّي).
  await q(`UPDATE physio_protocols SET updated_at = now() - interval '1 day' WHERE id = $1`, [P]);
  const sess = (id: number, role: string, b = B1, perms: Record<string, unknown> = {}) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: b,
    accessibleBranches: [b], isAdmin: role === "admin", permissions: { canViewPatients: true, ...perms } });
  const S = { admin: sess(ADMIN, "admin"), sup: sess(SUP, "branch_manager", B1, { canSupervisePhysio: true }), spec: sess(SPEC, "physio_specialist"),
    spec2: sess(SPEC2, "physio_specialist"), other: sess(OTHER, "physio_specialist", B2) };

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
      [`${name} ${MARK}`, `0772${String(4000000 + seq * 7919).slice(0, 7)}`, MARK, branch]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  const form = (over: Record<string, unknown> = {}) => ({ caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "", plan: "", notes: "ملاحظة الفاحص",
    diagnosis: "ألم أسفل الظهر المزمن", prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment: completeExamV2(), ...over });
  const jobsOf = async (pid: number) => q(`SELECT * FROM physio_agent_jobs WHERE patient_id = $1 ORDER BY id`, [pid]);
  //  §4.iw — **الأسئلةُ تقاعدت** (قرارُ المالك ٢٠٢٦-١٢-٠٥): مسوّدةٌ تركها العاملُ القديم «تنتظر الأجوبة» يومَ النشر تُجاب بمسارها («أكمل»)
  //  — فهذه الحالةُ تُوضع كما تركها العاملُ القديم ليُختبر مسارُ الأجوبة لها.
  const legacyAsk = async (pid: number, raw: { questions: any[] }) => {
    const qs = raw.questions.map((x: any) => ({ id: x.id, textAr: x.text_ar, whyEn: x.why_en ?? "", affects: x.affects,
      ...(x.exam_fields ? { examFields: x.exam_fields } : {}), ...(x.suggestions ? { suggestions: x.suggestions } : {}) }));
    const j = (await q(`SELECT id FROM physio_agent_jobs WHERE patient_id = $1 AND status IN ('queued','needs_answers') ORDER BY id DESC LIMIT 1`, [pid]))[0];
    await q(`UPDATE physio_agent_jobs SET status = 'needs_answers', stage = 'questions', questions = $2::jsonb, locked_by = NULL, locked_at = NULL, updated_at = now()
      WHERE id = $1`, [j.id, JSON.stringify(qs)]);
  };
  const draftRow = async (id: number) => (await q(`SELECT * FROM physio_exam_drafts WHERE id = $1`, [id]))[0];
  const examsOf = async (pid: number) => q(`SELECT id, assessment FROM medical_exams WHERE patient_id = $1 ORDER BY id`, [pid]);
  const maxOutbox = async () => Number((await q(`SELECT COALESCE(max(id),0) AS m FROM staff_notification_outbox`))[0].m);
  const outbox = async (event: string, since: number) => q(`SELECT target_user_ids, text, link_path FROM staff_notification_outbox WHERE event_type = $1 AND id > $2 ORDER BY id`, [event, since]);
  async function openDraft(pid: number, payload: Record<string, unknown> = form(), s = S.spec) {
    const r = await call("POST", `/api/physio/patients/${pid}/exam-draft`, s, { payload });
    if (r.status !== 201) throw new Error(`draft create ${r.status} ${JSON.stringify(r.json)}`);
    return { id: Number(r.json.draft.id), version: Number(r.json.draft.version) };
  }
  const put = (id: number, baseVersion: number, payload: Record<string, unknown>, s = S.spec, extra: Record<string, unknown> = {}) =>
    call("PUT", `/api/physio/exam-drafts/${id}`, s, { baseVersion, payload, ...extra });
  const signFrom = (pid: number, d: { id: number; version: number }, payload: Record<string, unknown>, s = S.spec, key = randomUUID()) =>
    call("POST", `/api/medical/patients/${pid}/exams`, s, { ...payload, idempotencyKey: key, draftId: d.id, draftVersion: d.version });
  const libPlan = () => ({ mode: "library", protocol_id: P, track: { name_ar: "المسار", name_en: "Main", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [], phases: [],
    devices: [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null, program: null, fallback: [], evidence: null, reason_ar: "تحفيز", reason_en: "why" }],
    removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null, precautions_ar: "احتياط", precautions_en: null, stop_rules_ar: "توقّف إذا", stop_rules_en: null,
    home_program_ar: "برنامج", home_program_en: null, measures: [], goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [],
    sources: [{ title: "NICE", url: NICE, org: "NICE", year: 2016, used_for: "x" }] });
  //  تحديثُ المالك: لا وظيفةَ بلا الزرّ — توقيعٌ ثمّ «اطلب خطّة من Bionic AI».
  const askAfterSign = async (pid: number) => {
    const r = await call("POST", `/api/medical/patients/${pid}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() });
    return call("POST", `/api/physio/exams/${r.json?.id}/opus-plan`, S.spec, {});
  };
  const writePlan = () => { queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass()); };
  const park = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now(), locked_by = NULL, locked_at = NULL
      WHERE status IN ('queued','needs_answers','running') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);

  try {
    console.log("\n── م. الترحيل ٢٠٢ ──");
    same("M.1 **القيودُ والفهارسُ مكتوبة** (ستّةٌ للمسوّدة وخمسةٌ للوظيفة، والمُطلِقُ القديم سقط)",
      [(await q(`SELECT conname FROM pg_constraint WHERE conname LIKE 'ck_ped_%'`)).length,
        (await q(`SELECT conname FROM pg_constraint WHERE conname IN ('ck_paj_trigger_v3','ck_paj_subject','ck_paj_draft_trigger','ck_paj_draft_kind','ck_paj_draft_snapshot')`)).length,
        (await q(`SELECT 1 FROM pg_constraint WHERE conname = 'ck_paj_trigger_v2'`)).length,
        (await q(`SELECT indexname FROM pg_indexes WHERE indexname IN ('uq_ped_open_patient','uq_ped_signed_exam','ix_paj_draft')`)).length,
        (await q(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'physio_agent_jobs' AND column_name = 'exam_id'`))[0]?.is_nullable], [6, 5, 0, 3, "YES"]);
    const { sql: m202 } = await import("./migrations/202_physio_exam_drafts");
    let rerun = ""; try { await pool.query(m202); } catch (e: any) { rerun = String(e?.message ?? e); }
    same("M.2 إعادةُ الترحيل لا تفعل شيئاً", rerun, "");
    const pm = await patient("قيود");
    const rejects = async (sqlText: string, params: any[]) => { try { await q(sqlText, params); return "ok"; } catch (e: any) { return String(e?.constraint ?? e?.code ?? e); } };
    const insD = (cols: string, vals: string) => `INSERT INTO physio_exam_drafts (patient_id, author_name${cols}) VALUES ($1, 'x'${vals})`;
    same("M.3 **القيودُ تردّ**: حالٌ غريب، و«وُقّعت» بلا معاينة، ومغلقةٌ بلا وقت، ومحتوى ليس كائناً",
      [await rejects(insD(", status, closed_at", ", 'lost', now()"), [pm]),
        await rejects(insD(", status, closed_at", ", 'signed', now()"), [pm]), await rejects(insD(", status", ", 'discarded'"), [pm]),
        await rejects(insD(", payload", ", '[]'::jsonb"), [pm])],
      ["ck_ped_status", "ck_ped_signed", "ck_ped_closed", "ck_ped_payload"]);
    const dM = Number((await q(insD("", "") + " RETURNING id", [pm]))[0].id);
    same("M.4 **مسوّدةٌ مفتوحةٌ واحدة لكلّ مريض** — الفهرسُ يردّ الثانية", await rejects(insD("", ""), [pm]), "uq_ped_open_patient");
    const insJ = (examId: any, draftId: any, trigger: string, snap: string) => rejects(`INSERT INTO physio_agent_jobs (patient_id, exam_id, draft_id, branch_id, trigger, exam_fingerprint, subject_snapshot)
       VALUES ($1, $2, $3, $4, $5, 'fp', ${snap})`, [pm, examId, draftId, B1, trigger]);
    same("M.5 **الوظيفةُ على معاينةٍ أو مسوّدة، لا الاثنين ولا لا شيء**، و`draft` للمسوّدة وحدها وبلقطتها",
      [await insJ(null, null, "manual", "NULL"), await insJ(null, dM, "manual", "'{}'::jsonb"), await insJ(null, dM, "draft", "NULL")],
      ["ck_paj_subject", "ck_paj_draft_trigger", "ck_paj_draft_snapshot"]);
    await q(`DELETE FROM physio_agent_jobs WHERE patient_id = $1`, [pm]);
    await q(`DELETE FROM physio_exam_drafts WHERE id = $1`, [dM]);

    console.log("\n── أ. المسوّدةُ والحفظُ التلقائيّ ──");
    const pA = await patient("مسوّدة");
    const c1 = await call("POST", `/api/physio/patients/${pA}/exam-draft`, S.spec, { payload: form() });
    const c2 = await call("POST", `/api/physio/patients/${pA}/exam-draft`, S.spec2, { payload: form({ diagnosis: "غيره" }) });
    const cO = await call("GET", `/api/physio/patients/${pA}/exam-draft`, S.other);
    same("A.1 **الإنشاءُ ٢٠١ والثانيةُ ٤٠٩ `draft_exists` بالأولى** (فيكملها الزميل)، وفرعٌ آخر ٤٠٣",
      [c1.status, c1.json?.draft?.version, c1.json?.draft?.authorId, c2.status, c2.json?.code, c2.json?.draft?.id === c1.json?.draft?.id, cO.status],
      [201, 1, SPEC, 409, "draft_exists", true, 403]);
    const dA = { id: Number(c1.json.draft.id), version: 1 };
    const s1 = await put(dA.id, 1, form({ diagnosis: "ألم أسفل الظهر المزمن مع تيبّس صباحي" }));
    const s2 = await put(dA.id, 1, form({ diagnosis: "قديم" }), S.spec2);
    const s3 = await call("PUT", `/api/physio/exam-drafts/${dA.id}`, S.spec, { payload: form() });
    const s4 = await put(dA.id, 2, { ...form(), big: "x".repeat(300 * 1024) });
    const s5 = await put(dA.id, 2, form(), S.other);
    same("A.2 **الحفظُ بنسخته** ⟵ ٢، ونسخةٌ قديمة ⟵ ٤٠٩ بالنسخة الحالية، وبلا نسخة ٤٠٠، والكبيرةُ ٤١٣، وفرعٌ آخر ٤٠٣ — **ولا محتوى في ردّ الحفظ**",
      [s1.status, s1.json?.version, "payload" in (s1.json ?? {}), s2.status, s2.json?.code, s2.json?.currentVersion, s3.json?.code, s4.status, s4.json?.code, s5.status],
      [200, 2, false, 409, "draft_version_changed", 2, "base_version_required", 413, "draft_too_large", 403]);
    const g1 = await call("GET", `/api/physio/patients/${pA}/exam-draft`, S.spec2);
    same("A.3 **الزميلُ في الفرع يفتحها كما حُفظت** — ولا يتجاهلها (لكاتبها والمعتمِد)",
      [g1.status, g1.json?.draft?.payload?.diagnosis, g1.json?.draft?.version, g1.json?.canDiscard, (await call("POST", `/api/physio/exam-drafts/${dA.id}/discard`, S.spec2, {})).status],
      [200, "ألم أسفل الظهر المزمن مع تيبّس صباحي", 2, false, 403]);
    dA.version = 2;

    console.log("\n── ب. التوقيعُ من المسوّدة ──");
    const payA = form({ diagnosis: "ألم أسفل الظهر المزمن مع تيبّس صباحي" });
    const bad = await signFrom(pA, { id: dA.id, version: 1 }, payA);
    same("B.1 **نسخةٌ تغيّرت قبل التوقيع ⟵ ٤٠٩ ولا معاينة** (التوقيعُ كلُّه يتراجع)", [bad.status, bad.json?.code, (await examsOf(pA)).length, (await draftRow(dA.id)).status],
      [409, "draft_version_changed", 0, "open"]);
    const noVer = await call("POST", `/api/medical/patients/${pA}/exams`, S.spec, { ...payA, idempotencyKey: randomUUID(), draftId: dA.id });
    same("B.1ب رقمُ المسوّدة بلا نسختها ⟵ ٤٠٠", [noVer.status, noVer.json?.code], [400, "draft_version_required"]);
    const key = randomUUID();
    const okSign = await signFrom(pA, dA, payA, S.spec, key);
    const replay = await signFrom(pA, dA, payA, S.spec, key);
    const drA = await draftRow(dA.id);
    same("B.2 **التوقيعُ يُغلق المسوّدةَ بمعاينتها**، والإعادةُ بالمفتاح نفسِه تعيد المعاينةَ نفسَها (لا ثانية)، ولم يُطلب Bionic AI ⟵ «لا وظيفة» (`none`)",
      [okSign.status, okSign.json?.created, okSign.json?.draft?.status, okSign.json?.agent, drA.status, Number(drA.signed_exam_id) === okSign.json?.id, replay.status, replay.json?.created,
        replay.json?.id === okSign.json?.id, (await examsOf(pA)).length],
      [200, true, "signed", "none", "signed", true, 200, false, true, 1]);
    const after = await put(dA.id, Number(drA.version), payA);
    same("B.3 والحفظُ بعد التوقيع ⟵ ٤٠٩ `draft_closed` برقم المعاينة", [after.status, after.json?.code, after.json?.signedExamId], [409, "draft_closed", okSign.json?.id]);
    await wait(300);
    await reconcilerScan();
    same("B.4 **تحديثُ المالك: لا وظيفةَ تلقائية بعد التوقيع** — لا من التوقيع ولا من المصالِح (Bionic AI بالزرّ وحده)", (await jobsOf(pA)).length, 0);
    await park();

    console.log("\n── ج. وسمُ Bionic AI على المعاينة (تحديثُ المالك ٢٠٢٦-١١-٢٩) ──");
    const DXC = "ألمٌ في أسفل الظهر منذ سنة، يسوء بالجلوس";
    const v3c = minimalExamV3({ core: { weightKg: 80 } });
    const pC = await patient("بلا زر");
    const dC = await openDraft(pC, form({ diagnosis: DXC, assessment: v3c }));
    const sC = await signFrom(pC, dC, form({ diagnosis: DXC, assessment: { ...v3c, aiAssisted: true } }));
    const exC = (await examsOf(pC))[0];
    same("C.1 **الاستمارةُ العادية بلا الزرّ ⟵ «لم يستخدم المساعد الذكي»** (`aiAssisted: false`) من المسوّدة لا من العميل، ولا وظيفة",
      [sC.status, sC.json?.agent, sC.json?.aiAssisted, exC?.assessment?.aiAssisted, (await jobsOf(pC)).length], [200, "none", false, false, 0]);
    const revC = await call("PATCH", `/api/medical/exams/${exC.id}`, S.spec, { ...form({ diagnosis: DXC, notes: "تعديل", assessment: { ...v3c, aiAssisted: true } }), baseVersion: 1 });
    same("C.2 **والتنقيحُ يُبقي الوسم** (العميلُ لا يرسله ولا يمحوه)", [revC.status, (await examsOf(pC))[0]?.assessment?.aiAssisted], [200, false]);
    const manualBtn = await call("POST", `/api/physio/exams/${exC.id}/opus-plan`, S.spec);
    same("C.3 «اطلب خطّة من Bionic AI» على بطاقة المعاينة يعمل بعدها", [manualBtn.status, manualBtn.json?.job?.trigger], [202, "manual"]);
    await park();
    const pC2 = await patient("وسم مزوّر");
    const forged = await call("POST", `/api/medical/patients/${pC2}/exams`, S.spec, { ...form({ diagnosis: DXC, assessment: { ...v3c, aiAssisted: true } }), idempotencyKey: randomUUID() });
    const pC3 = await patient("الاصدار الثاني");
    await call("POST", `/api/medical/patients/${pC3}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() });
    same("C.4 **الوسمُ للخادم وحده**: صفحةٌ بلا مسوّدة ترسل `true` ⟵ «لم يستخدم»، ومعاينةُ الإصدار الثاني بلا وسم",
      [forged.status, (await examsOf(pC2))[0]?.assessment?.aiAssisted, "aiAssisted" in ((await examsOf(pC3))[0]?.assessment ?? {})], [200, false, false]);
    {
      //  طُلب Bionic AI في المسوّدة بين قراءة الوسم وقفل التوقيع ⟵ ٤٠٩ ولا معاينةَ بوسمٍ خاطئ (الوسمُ يُعاد فحصُه تحت القفل).
      const pR = await patient("سباق الوسم");
      const dR = await openDraft(pR, form({ diagnosis: DXC, assessment: v3c }));
      const holder = await pool.connect();
      await holder.query("BEGIN");
      await holder.query(`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), $1)`, [pR]);
      const pending = signFrom(pR, dR, form({ diagnosis: DXC, assessment: v3c }));
      await wait(400);
      await holder.query(`INSERT INTO physio_agent_jobs (patient_id, exam_id, draft_id, subject_snapshot, branch_id, trigger, exam_fingerprint, status, error_code, error, cancel_reason, finished_at)
        VALUES ($1, NULL, $2, '{}'::jsonb, $3, 'draft', 'race', 'cancelled', 'cancelled_by_user', 'سباق', 'cancelled_by_user', now())`, [pR, dR.id, B1]);
      await holder.query("COMMIT"); holder.release();
      const raced = await pending;
      same("C.5 **سباقُ الزرّ والتوقيع ⟵ ٤٠٩ `draft_ai_changed` ولا معاينة**، ثمّ يُعاد التوقيعُ بالوسم الصحيح",
        [raced.status, raced.json?.code, (await examsOf(pR)).length, (await signFrom(pR, dR, form({ diagnosis: DXC, assessment: v3c }))).json?.aiAssisted], [409, "draft_ai_changed", 0, true]);
    }
    {
      //  المراجعة (قرارُ المالك) — **الخطّةُ اليدوية كما كانت على `main`**: لا يُسقَط جهازٌ منها بصمت (كان التيكارُ يُحذف مع المعدن بلا علم أحد).
      const pM = await patient("يدوي ومعدن");
      const dM2 = await openDraft(pM, form({ assessment: minimalExamV3({ core: { metalInField: "yes", metalTypes: ["plate_screws"] } }) }), S.spec);
      const sM = await signFrom(pM, dM2, form({ assessment: minimalExamV3({ core: { metalInField: "yes", metalTypes: ["plate_screws"] } }) }));
      const mp = await call("POST", `/api/patients/${pM}/physio-plans`, S.spec, { protocolId: P2 });
      const devs = (await q(`SELECT d.code FROM physio_plan_devices l JOIN devices d ON d.id = l.device_id WHERE l.plan_id = $1 ORDER BY d.code`, [mp.json?.id ?? mp.json?.plan?.id ?? 0])).map((r) => r.code);
      check(sM.status === 200, "C.6أ توقيعُ المعاينة اليدوية", JSON.stringify(sM.json));
      same("C.6 **الخطّةُ اليدوية من البروتوكول كما هو** — لا إسقاطَ صامتاً لجهاز (السلوكُ القائم قبل هذه الميزة)", [sM.json?.agent, mp.status, devs], ["none", 200, ["electro", "tecar"]]);
    }
    await park();

    console.log("\n── د. Bionic AI على المسوّدة ──");
    const pD = await patient("وكيل المسوّدة");
    const dD = await openDraft(pD, form({ diagnosis: "" }));
    const noDx = await call("POST", `/api/physio/exam-drafts/${dD.id}/opus`, S.spec, { baseVersion: 1 });
    //  §4.iv — العلامةُ «نعم» غيرُ الطارئة (العدوى): «وقّعها وأرسلها للاعتماد». والطارئةُ لها رمزُها ونصُّ الإحالة (D.1ط).
    await put(dD.id, 1, form({ assessment: completeExamV2({ redFlags: { infection: "yes" } }) }));
    const rf = await call("POST", `/api/physio/exam-drafts/${dD.id}/opus`, S.spec, { baseVersion: 2 });
    //  **برقمٍ هنديّ** (§4.hg): الواجهةُ تقرأ المسوّدةَ بأرقامٍ لاتينية وتوقّع بها — فالتوقيعُ في هـ بالنصّ نفسِه بأرقامٍ لاتينية.
    const DX_A = "ألم أسفل الظهر المزمن منذ ٣ أشهر — نصّ اللقطة";
    const DX_A_LATN = toEnglishDigits(DX_A);
    await put(dD.id, 2, form({ diagnosis: DX_A }));
    const stale = await call("POST", `/api/physio/exam-drafts/${dD.id}/opus`, S.spec, { baseVersion: 2 });
    const before = await maxOutbox();
    const ask = await call("POST", `/api/physio/exam-drafts/${dD.id}/opus`, S.spec, { baseVersion: 3 });
    const jD = (await jobsOf(pD))[0];
    same("D.1 **«اطلب من Bionic AI»**: بلا تشخيص ٤٠٠، وعلامةٌ «نعم» ٤٠٩ «وقّعها وأرسلها للاعتماد»، ونسخةٌ قديمة ٤٠٩ — والصحيحةُ وظيفةٌ على المسوّدة بلقطتها",
      [noDx.json?.code, rf.json?.code, /وقّعها وأرسلها للاعتماد/.test(rf.json?.error ?? ""), stale.json?.code, ask.status, jD?.trigger, jD?.exam_id, Number(jD?.draft_id),
        jD?.subject_snapshot?.diagnosis, jD?.exam_fingerprint === contentFingerprint(jD?.subject_snapshot), ask.json?.job?.examId, ask.json?.job?.draftId],
      ["draft_needs_diagnosis", "gate_closed", true, "draft_version_changed", 202, "draft", null, dD.id, DX_A, true, null, dD.id]);
    {
      //  §4.iv (حالةُ الاختبار الرابعة — طلبُ المالك ٢٠٢٦-١٢-٠٥): **علامةٌ طارئة «نعم» والورقةُ فارغة** ⟵ ٤٠٩ `red_flag_emergency` بنصّ الإحالة، لا «أكمل ٢٤ جواباً»؛
      //  والعلامةُ الطارئة «لم تُفحص» ⟵ ٤٠٩ `gate_closed` بالفحص المطلوب ومفتاحِها لتُعلَّم.
      const pEm = await patient("طارئة في المسوّدة");
      const sparse = { ...emptyExamV3(), core: { ...emptyExamV3().core, sex: "male", ageYears: 46 }, redFlags: { cauda_equina: "yes" as const } };
      const dEm = await openDraft(pEm, form({ assessment: sparse }));
      const em = await call("POST", `/api/physio/exam-drafts/${dEm.id}/opus`, S.spec, { baseVersion: 1 });
      const pUk = await patient("لم تُفحص في المسوّدة");
      const dUk = await openDraft(pUk, form({ assessment: minimalExamV3({ redFlags: { dvt_pe: "unknown" } }) }));
      const uk = await call("POST", `/api/physio/exam-drafts/${dUk.id}/opus`, S.spec, { baseVersion: 1 });
      same("D.1ط **الطارئةُ قبل الإلزام**: ٤٠٩ بنصّ الإحالة بلا مفاتيحِ ناقص، ولا وظيفة — و«لم تُفحص» تسمّي الفحصَ وتعلّم العلامة",
        [em.status, em.json?.code, /إحالةٌ طارئة/.test(em.json?.error ?? ""), em.json?.missing ?? null, (await jobsOf(pEm)).length,
          uk.status, uk.json?.code, /اشتباهُ خثرة/.test(uk.json?.error ?? ""), uk.json?.missing, (await jobsOf(pUk)).length],
        [409, "red_flag_emergency", true, null, 0, 409, "gate_closed", true, ["redFlags.dvt_pe"], 0]);
    }
    {
      //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — **`draft_incomplete` يحمل مفاتيحَ الناقص** بقاعدة البوّابة (`examV2Missing`) وأسماءَها: الاستمارةُ تعلّمها بالأحمر وتنزل إليها.
      const pI = await patient("ناقصٌ قبل الوكيل");
      const inc = minimalExamV3(); inc.redFlags = {}; (inc.core as Record<string, unknown>).irritability = null;
      const dI = await openDraft(pI, form({ assessment: inc }));
      const r = await call("POST", `/api/physio/exam-drafts/${dI.id}/opus`, S.spec, { baseVersion: 1 });
      const expect = examV2Missing(inc, form().diagnosis);
      same("D.1ج **الناقصُ بمفاتيحه وأسمائه** — مفاتيحُ القاعدة نفسُها، وفيها خانةُ النواة والعلاماتُ الحمراء",
        [r.status, r.json?.code, JSON.stringify(r.json?.missing), Array.isArray(r.json?.missingLabels) && r.json.missingLabels.length === expect.length,
          expect.includes("core.irritability"), expect.some((k: string) => k.startsWith("redFlags."))],
        [400, "draft_incomplete", JSON.stringify(expect), true, true, true]);
    }
    //  الحفظُ التلقائيّ بعد الطلب يغيّر المسوّدةَ لا اللقطة — والعاملُ يكتب على اللقطة (لا على ما في المسوّدة الآن).
    const later = await put(dD.id, 3, form({ diagnosis: "ألم أسفل الظهر — نصٌّ لاحق" }));
    check(later.status === 200, "D.1ب الحفظُ التلقائيّ بعد الطلب يمرّ", JSON.stringify(later.json));
    const gStale = await call("GET", `/api/physio/patients/${pD}/exam-draft`, S.spec);
    resetModel(); writePlan();
    await runAgentOnce({ skipReconcile: true });
    const jD1 = (await jobsOf(pD))[0];
    const ctxD = JSON.parse((calls.find((c) => c.role === "writer")?.body.messages[0] as any).content[0].text);
    same("D.2 **الوكيلُ يقرأ اللقطةَ لا المسوّدةَ الحيّة**، ومهمّتُه «لم تُوقَّع بعد»، والاستمارةُ تقول «تغيّرت بعد أن بدأ»",
      [ctxD.exam.diagnosis, /not signed yet/.test(ctxD.task), ctxD.exam.signedAt, gStale.json?.stale], [DX_A_LATN, true, null, true]); //  والنموذجُ يقرأ الأرقامَ لاتينية (§4.hg)
    same("D.3 **ينجح باقتراحٍ لا بخطّة**: لا صفَّ في الخطط، والاقتراحُ على الوظيفة ببصمتها، وكاتبُ المسوّدة يُنبَّه برابط الاستمارة والمعتمِدون لا",
      [jD1.status, Boolean(jD1.result?.proposal?.acceptedGated), jD1.result?.proposal?.fingerprint === jD1.exam_fingerprint,
        (await q(`SELECT count(*)::int AS n FROM physio_plans WHERE patient_id = $1`, [pD]))[0].n,
        (await outbox("physio_opus_questions", before)).map((o) => [o.target_user_ids, o.link_path]), (await outbox("physio_opus_plan_ready", before)).length],
      ["succeeded", true, true, 0, [[[SPEC], `/patients/${pD}?exam-draft=1`]], 0]);
    const gD = await call("GET", `/api/physio/patients/${pD}/exam-draft`, S.spec);
    same("D.4 **ملخّصُ الاقتراح للاستمارة** — البروتوكولُ والجلساتُ والأجهزة", [gD.json?.proposal?.protocolId, gD.json?.proposal?.totalSessions, gD.json?.proposal?.devices?.map((d: any) => d.deviceCode)],
      [P, 12, ["electro"]]);
    //  §4.hy — **الخطّةُ كاملةً قبل التوقيع**: مسوّدةٌ مرتّبةٌ بالمراحل وخلاصةُ الطبيب بخمس نقاطٍ على الأكثر، لكاتب المعاينة في الفرع، لا لفرعٍ آخر.
    const pvD = await call("GET", `/api/physio/exam-drafts/${dD.id}/plan-view`, S.spec);
    const pvOther = await call("GET", `/api/physio/exam-drafts/${dD.id}/plan-view`, S.other);
    same("D.5 **الخطّةُ كاملةً قبل التوقيع** — مسوّدةٌ بلا نسخة، بالمراحل والجرعة، وخلاصةٌ بخمس نقاطٍ على الأكثر تبدأ بالتشخيص وتنتهي بالقرار التالي، وفرعٌ آخر ٤٠٣",
      [pvD.status, pvD.json?.view?.draft, pvD.json?.view?.version, pvD.json?.view?.dose?.totalSessions, (pvD.json?.view?.phases ?? []).length > 0,
       (pvD.json?.summary ?? []).length <= 5, pvD.json?.summary?.[0]?.key, pvD.json?.summary?.at(-1)?.key, pvOther.status],
      [200, true, null, 12, true, true, "diagnosis", "next", 403]);

    console.log("\n── هـ. التوقيعُ بعد الاقتراح ──");
    //  المحتوى عاد إلى اللقطة (التشخيصُ نفسُه) ⟵ يُتبنّى بلا نداءٍ للنموذج.
    const verD = Number((await draftRow(dD.id)).version);
    await put(dD.id, verD, form({ diagnosis: DX_A_LATN }));
    const sD = await signFrom(pD, { id: dD.id, version: verD + 1 }, form({ diagnosis: DX_A_LATN }));
    const adoptJob = (await jobsOf(pD)).find((j) => j.trigger === "draft_adopted");
    same("E.1 **المحتوى نفسُه ⟵ «تُبنّيت»** (ولو عاد «٣» من اللقطة «3» — `contentFingerprint` بالأرقام بمعناها): وظيفةٌ على المعاينة تبدأ من الحفظ (`draft_adopted`) بخطّته ومراجعاته",
      [sD.status, sD.json?.agent, Number(adoptJob?.exam_id) === sD.json?.id, adoptJob?.status, adoptJob?.checkpoint?.stage, Boolean(adoptJob?.checkpoint?.accepted),
        Number(adoptJob?.checkpoint?.adoptedFromJobId)], [200, "adopted", true, "queued", "saving", true, Number(jD1.id)]);
    resetModel();
    const beforeAdopt = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const adopted = (await jobsOf(pD)).find((j) => j.trigger === "draft_adopted");
    const planD = (await q(`SELECT * FROM physio_plans WHERE agent_job_id = $1`, [adopted?.id]))[0];
    same("E.2 **صفرُ نداءٍ للنموذج** والخطّةُ «بانتظار الاعتماد» من المعاينة الموقّعة، ومصادرُها إلى وظيفة المسوّدة، والمعتمِدون يُنبَّهون",
      [calls.length, adopted?.status, planD?.status, Number(planD?.source_exam_id) === sD.json?.id, (await outbox("physio_opus_plan_ready", beforeAdopt)).length],
      [0, "succeeded", "pending", true, 1]);
    {
      const ver = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 ORDER BY version LIMIT 1`, [planD?.id]))[0];
      const audit = (await q(`SELECT new_values FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'create_by_agent'`, [String(planD?.id)]))[0];
      const nv = typeof audit?.new_values === "string" ? JSON.parse(audit.new_values) : audit?.new_values;
      same("E.2ب **الأثرُ إلى وظيفة المسوّدة** في سطر تدقيق الخطّة", [Number(nv?.adoptedFromJobId)], [Number(jD1.id)]);

      void ver;
    }
    {
      //  §4.he (C6) — تجربةٌ على وظيفة المسوّدة تجري على المعاينة الموقّعة منها، **والمقارنةُ تقول «المحتوى نفسُه»** (بصمةُ المسوّدة غيرُ بصمة المعاينة
      //  في حسابها، فالمرجعُ وظيفةُ التبنّي — وإلّا قيل «تغيّرت المعاينةُ بعد الأصل» كذباً).
      const ev = await call("POST", `/api/physio/opus-jobs/${jD1.id}/eval`, S.admin, {});
      resetModel(); writePlan();
      await runAgentOnce({ skipReconcile: true });
      const cmp = await call("GET", `/api/physio/opus-jobs/${ev.json?.job?.id}/eval-compare`, S.admin);
      same("E.2ج **تجربةُ وظيفة المسوّدة ⟵ على المعاينة الموقّعة، و«المحتوى نفسُه»**، ورابطُ التجربة يعرض أصلَها",
        [ev.status, Number(ev.json?.job?.examId ?? (await q(`SELECT exam_id FROM physio_agent_jobs WHERE id = $1`, [ev.json?.job?.id]))[0]?.exam_id) === sD.json?.id,
          Number(cmp.json?.original?.jobId) === Number(jD1.id), cmp.json?.evals?.[0]?.outcome?.outcome, cmp.json?.evals?.[0]?.sameExamContent],
        [202, true, true, "plan", true]);
      //  §4.he — صفحةُ الاعتمادات تقول وسمَ المعاينة التي كُتبت منها الخطّة (معاينةُ هذا الاختبار ثانيةٌ بلا وسم — فيُكتب كما يكتبه التوقيعُ في الثالثة).
      await pool.query(`BEGIN; SET LOCAL app.allow_exam_edit = 'on'; UPDATE medical_exams SET assessment = assessment || '{"aiAssisted": true}'::jsonb WHERE id = ${Number(sD.json?.id)}; COMMIT;`);
      const op = await call("GET", `/api/physio/opus-plans?view=pending`, S.admin);
      same("E.2د **«بمساعدة Bionic AI» على صفّ الخطّة في الاعتمادات**", [op.json?.rows?.find((r: any) => r.id === Number(planD?.id))?.aiAssisted], [true]);
    }

    //  المحتوى تغيّر بعد الاقتراح ⟵ يُكتب من جديد على المعاينة.
    const pE = await patient("اقتراح قديم");
    const dE = await openDraft(pE);
    await call("POST", `/api/physio/exam-drafts/${dE.id}/opus`, S.spec, { baseVersion: 1 });
    resetModel(); writePlan();
    await runAgentOnce({ skipReconcile: true });
    await put(dE.id, 1, form({ diagnosis: "تشخيصٌ تغيّر بعد الاقتراح" }));
    const sE = await signFrom(pE, { id: dE.id, version: 2 }, form({ diagnosis: "تشخيصٌ تغيّر بعد الاقتراح" }));
    for (let i = 0; i < 40 && (await jobsOf(pE)).length < 2; i++) await wait(50);
    same("E.3 **المحتوى تغيّر ⟵ «يكتب الآن»** (`exam_signed`) ولا تبنّي", [sE.json?.agent, (await jobsOf(pE)).map((j) => j.trigger)], ["queued", ["draft", "exam_signed"]]);
    await park();

    //  §4.he (التحقّقُ الأخير) — شرطا التبنّي الآخران: المحتوى نفسُه لا يكفي إن شاخ الاقتراحُ يوماً أو عُدّل البروتوكولُ بعده — يُكتب من جديد على المعاينة.
    const staleCases: [string, string, (jobId: number) => Promise<unknown>][] = [
      //  والبروتوكولُ أقدمُ من الاقتراح المشيَّخ (ثلاثةُ أيّام) — فلا يردّه شرطُ البروتوكول بدلَ شرط العمر.
      ["E.3ب", "**اقتراحٌ أقدمُ من ٢٤ ساعة ⟵ لا تبنّي** ولو كان المحتوى نفسَه", async (jobId) => {
        await q(`UPDATE physio_protocols SET updated_at = now() - interval '3 days' WHERE id = $1`, [P]);
        return q(`UPDATE physio_agent_jobs SET result = jsonb_set(result, '{proposal,at}', to_jsonb(to_char((now() - interval '25 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) WHERE id = $1`, [jobId]);
      }],
      ["E.3ج", "**البروتوكولُ عُدّل بعد الاقتراح ⟵ لا تبنّي** ولو كان المحتوى نفسَه", () =>
        q(`UPDATE physio_protocols SET updated_at = now() + interval '1 minute' WHERE id = $1`, [P])],
    ];
    for (const [tag, label, stale] of staleCases) {
      const pS = await patient(`تبنٍّ ممنوع ${tag}`);
      const dS = await openDraft(pS);
      await call("POST", `/api/physio/exam-drafts/${dS.id}/opus`, S.spec, { baseVersion: 1 });
      resetModel(); writePlan();
      await runAgentOnce({ skipReconcile: true });
      const jS = (await jobsOf(pS))[0];
      await stale(Number(jS.id));
      const sS = await signFrom(pS, { id: dS.id, version: Number((await draftRow(dS.id)).version) }, form());
      for (let i = 0; i < 40 && (await jobsOf(pS)).length < 2; i++) await wait(50);
      same(`${tag} ${label}`, [jS.status, sS.json?.agent, (await jobsOf(pS)).map((j) => j.trigger)], ["succeeded", "queued", ["draft", "exam_signed"]]);
      await park();
      await q(`UPDATE physio_protocols SET updated_at = now() - interval '1 day' WHERE id = $1`, [P]);
    }

    //  يعمل حين وُقّع والمحتوى نفسُه ⟵ يكمل ثمّ يُتبنّى.
    const pF = await patient("يكمل");
    const dF = await openDraft(pF);
    await call("POST", `/api/physio/exam-drafts/${dF.id}/opus`, S.spec, { baseVersion: 1 });
    const sF = await signFrom(pF, dF, form());
    resetModel(); writePlan();
    await runAgentOnce({ skipReconcile: true });
    const fJobs = await jobsOf(pF);
    same("E.4 **يعمل والمحتوى نفسُه ⟵ «يكمل»**، فإذا انتهى تُبنّيت خطّتُه على المعاينة", [sF.json?.agent, fJobs.map((j) => [j.trigger, j.status])],
      ["continuing", [["draft", "succeeded"], ["draft_adopted", "queued"]]]);
    resetModel();
    await runAgentOnce({ skipReconcile: true });
    same("E.4ب والمتبنّاةُ بلا نموذج ⟵ خطّةٌ تنتظر الاعتماد", [calls.length, (await q(`SELECT status FROM physio_plans WHERE patient_id = $1`, [pF]))[0]?.status], [0, "pending"]);

    //  يعمل والمحتوى تغيّر ⟵ يُلغى ويكتب على المعاينة.
    const pG = await patient("تغيّر وهو يعمل");
    const dG = await openDraft(pG);
    await call("POST", `/api/physio/exam-drafts/${dG.id}/opus`, S.spec, { baseVersion: 1 });
    await put(dG.id, 1, form({ diagnosis: "تغيّر وهو يعمل" }));
    const sG = await signFrom(pG, { id: dG.id, version: 2 }, form({ diagnosis: "تغيّر وهو يعمل" }));
    for (let i = 0; i < 40 && (await jobsOf(pG)).length < 2; i++) await wait(50);
    same("E.5 **يعمل والمحتوى تغيّر ⟵ يُلغى ويكتب على المعاينة**", [sG.json?.agent, (await jobsOf(pG)).map((j) => [j.trigger, j.status, j.error_code])],
      ["queued", [["draft", "cancelled", "exam_changed"], ["exam_signed", "queued", null]]]);
    await park();

    {
      //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **إلغاءُ المستخدم قرار**: ألغى الأخصائيُّ وظيفةَ المسوّدة بزرّها ثمّ وقّع ⟵ لا وظيفةَ جديدة بكلفتها،
      //  والتوقيعُ يقول «لم يبدأ» بسببه (`skipped` · `cancelled_by_user`) لا «يكتب الآن» (كان المُطلِقُ التلقائيّ يعيدها على المعاينة).
      const pU = await patient("ألغاه المستخدم");
      const dU = await openDraft(pU);
      const askU = await call("POST", `/api/physio/exam-drafts/${dU.id}/opus`, S.spec, { baseVersion: 1 });
      const cancelU = await call("POST", `/api/physio/opus-jobs/${askU.json?.job?.id}/cancel`, S.spec, {});
      const sU = await signFrom(pU, dU, form());
      await wait(300);
      await reconcilerScan();
      same("E.5هـ **ألغى المستخدمُ وظيفةَ المسوّدة ثمّ وقّع ⟵ «لم يبدأ» بسببه** (`cancelled_by_user`) **ولا وظيفةَ جديدة** — لا عند التوقيع ولا من المصالِح",
        [askU.status, cancelU.status, cancelU.json?.job?.status, sU.status, sU.json?.agent, sU.json?.agentCode,
          (await jobsOf(pU)).map((j) => [j.trigger, j.status, j.cancel_reason]),
          (await q(`SELECT count(*)::int AS n FROM physio_agent_jobs WHERE exam_id = $1`, [sU.json?.id]))[0].n],
        [202, 200, "cancelled", 200, "skipped", "cancelled_by_user", [["draft", "cancelled", "cancelled_by_user"]], 0]);
      await park();
    }
    {
      //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **كلُّ تخطٍّ عند التوقيع يُقال** لا الحدُّ الشهريّ وحده: طُلب Bionic AI ثمّ سُجّلت علامةٌ حمراء (ذيلُ الفرس) ووُقّع ⟵
      //  وظيفةُ المسوّدة تُلغى (المحتوى تغيّر) والبوّابةُ مغلقة حتى الاعتماد ⟵ «لم يبدأ» بنصّ البوّابة (`gate_closed`) — كان «يكتب الآن» ولا وظيفة.
      const pRF = await patient("علامة بعد الطلب");
      const dRF = await openDraft(pRF);
      await call("POST", `/api/physio/exam-drafts/${dRF.id}/opus`, S.spec, { baseVersion: 1 });
      const rfForm = form({ assessment: completeExamV2({ redFlags: { cauda_equina: "yes" } }) });
      await put(dRF.id, 1, rfForm);
      const sRF = await signFrom(pRF, { id: dRF.id, version: 2 }, rfForm);
      same("E.5و **تخطٍّ غيرُ الحدّ (البوّابةُ مغلقة بالعلامة الحمراء) ⟵ التوقيعُ «لم يبدأ» بنصّه لا «يكتب الآن»**، ولا وظيفةَ على المعاينة",
        [sRF.status, sRF.json?.agent, sRF.json?.agentCode, typeof sRF.json?.agentReason === "string" && sRF.json.agentReason.length > 0,
          (await jobsOf(pRF)).map((j) => [j.trigger, j.status, j.error_code])],
        [200, "skipped", "gate_closed", true, [["draft", "cancelled", "exam_changed"]]]);
      await park();
    }

    {
      //  مراجعةُ Codex على #782 — **«يكتب الآن» بعد التوقيع والشهرُ بلغ الحدّ**: كانت مصالحةً بعد الردّ بلا علَم المسؤول — فتُتخطّى بصمت للجميع والردُّ قال
      //  «يكتب الآن». فالآن في معاملة التوقيع بصفة الموقِّع: غيرُ المسؤول يُقال له «لم يبدأ» بنصّ الحدّ، والمسؤولُ تُوضع وظيفتُه ولا يُسقطها المصالِحُ الدوريّ.
      const capCase = async (label: string) => {
        const pid = await patient(label);
        const d = await openDraft(pid);
        await call("POST", `/api/physio/exam-drafts/${d.id}/opus`, S.spec, { baseVersion: 1 });
        resetModel(); writePlan();
        await runAgentOnce({ skipReconcile: true });
        const j = (await jobsOf(pid))[0];
        await put(d.id, 1, form({ diagnosis: `${label} — تغيّر بعد الاقتراح` }));
        //  الدورةُ بلغت الحدّ (الافتراضُ ١٨٠): ما أنفقته وظيفةُ المسوّدة اليومَ (يومُ بغداد — §4.he التكملة ٢: الحدُّ يقرأ `cost_by_day`).
        await q(`UPDATE physio_agent_jobs SET cost_usd = 1000, cost_by_month = jsonb_build_object($2::text, 1000), cost_by_day = jsonb_build_object($3::text, 1000) WHERE id = $1`,
          [j.id, baghdadMonthOf(new Date()), baghdadDayOf(new Date())]);
        return { pid, d: { id: d.id, version: 2 }, jobId: Number(j.id), payload: form({ diagnosis: `${label} — تغيّر بعد الاقتراح` }) };
      };
      const k = await capCase("حد بلا مسؤول");
      const sK = await signFrom(k.pid, k.d, k.payload);
      const signAudit = (await q(`SELECT new_values::jsonb ->> 'agent' AS agent FROM audit_log WHERE entity_type = 'physio_exam_draft' AND entity_id = $1 AND action = 'sign'`, [k.d.id]))[0];
      same("E.5ب **الشهرُ بلغ الحدّ ⟵ التوقيعُ يقول «لم يبدأ» بنصّه** (`skipped` · `cost_cap`) لا «يكتب الآن»، ولا وظيفةَ على المعاينة، وسطرُ التوقيع بالمآل نفسِه",
        [sK.status, sK.json?.agent, sK.json?.agentCode, sK.json?.agentReason, (await jobsOf(k.pid)).map((j) => j.trigger), signAudit?.agent],
        [200, "skipped", "cost_cap", AI_CAP_REACHED_TEXT, ["draft"], "skipped"]);
      await q(`UPDATE physio_agent_jobs SET cost_usd = 0, cost_by_month = '{}'::jsonb, cost_by_day = '{}'::jsonb WHERE id = $1`, [k.jobId]);
      const a = await capCase("حد للمسؤول");
      const sA = await signFrom(a.pid, a.d, a.payload, S.admin);
      const aJobs = await jobsOf(a.pid);
      await reconcilerScan();
      const after = (await jobsOf(a.pid)).map((j) => [j.trigger, j.status, j.error_code]);
      same("E.5ج **والمسؤولُ مُعفى** — «يكتب الآن» ووظيفتُه في الردّ نفسِه (لا بعده)، باسمه، **ولا يُسقطها المصالِحُ الدوريّ** وهو بلا علَمه",
        [sA.status, sA.json?.agent, aJobs.map((j) => [j.trigger, j.status]), Number(aJobs[1]?.requested_by), after],
        [200, "queued", [["draft", "succeeded"], ["exam_signed", "queued"]], ADMIN, [["draft", "succeeded", null], ["exam_signed", "queued", null]]]);
      await q(`UPDATE physio_agent_jobs SET cost_usd = 0, cost_by_month = '{}'::jsonb, cost_by_day = '{}'::jsonb WHERE id = $1`, [a.jobId]);
      await park();
      //  §4.he التكملة ٢ (مراجعةُ المرحلة) — **منعُ المنصّة قائم والتوقيعُ بيد إنسان**: تتمّةُ ضغطة الاستمارة — وظيفتُه في الردّ («يكتب الآن» حقّاً)
      //  لغير المسؤول وللمسؤول كما كان، لا «يكتب الآن» بلا وظيفة.
      const blockCase = async (label: string, s: string) => {
        const pid = await patient(label);
        const d = await openDraft(pid);
        await call("POST", `/api/physio/exam-drafts/${d.id}/opus`, S.spec, { baseVersion: 1 });
        resetModel(); writePlan();
        await runAgentOnce({ skipReconcile: true });
        await put(d.id, 1, form({ diagnosis: `${label} — تغيّر بعد الاقتراح` }));
        await q(`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES ('physio_agent_provider_block', $1, now())
          ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`, [JSON.stringify({ code: "api_spend_limit", at: new Date().toISOString() })]);
        const r = await signFrom(pid, { id: d.id, version: 2 }, form({ diagnosis: `${label} — تغيّر بعد الاقتراح` }), s);
        const out = [r.status, r.json?.agent, (await jobsOf(pid)).map((j) => [j.trigger, j.status])];
        await park();
        return out;
      };
      same("E.5د **منعُ المنصّة لا يردّ التوقيع** — غيرُ المسؤول والمسؤولُ: «يكتب الآن» ووظيفتُه على المعاينة في الردّ نفسِه",
        [await blockCase("منع منصة بلا مسؤول", S.spec), await blockCase("منع منصة للمسؤول", S.admin)],
        [[200, "queued", [["draft", "succeeded"], ["exam_signed", "queued"]]], [200, "queued", [["draft", "succeeded"], ["exam_signed", "queued"]]]]);
      await q(`DELETE FROM system_settings WHERE setting_key = 'physio_agent_provider_block'`);
    }

    //  رفض على المحتوى نفسِه ⟵ لا يُعاد.
    const pH = await patient("رفض");
    const dH = await openDraft(pH);
    await call("POST", `/api/physio/exam-drafts/${dH.id}/opus`, S.spec, { baseVersion: 1 });
    resetModel();
    queues.writer.push(msg([tu("decline_plan", { reason_ar: "حمّى — إلى الطبيب أوّلاً", reason_en: "fever", recommended_action_ar: "مراجعة الطبيب اليوم" })]));
    await runAgentOnce({ skipReconcile: true });
    const sH = await signFrom(pH, dH, form());
    await wait(300);
    await reconcilerScan();
    same("E.6 **قرّر على المحتوى نفسِه ⟵ لا يُعاد بكلفته** — لا عند التوقيع ولا من المصالِح", [sH.json?.agent, (await jobsOf(pH)).map((j) => [j.trigger, j.error_code])],
      ["decided", [["draft", "agent_declined"]]]);
    {
      //  المراجعة — **ما أوقفه في المسوّدة يبقى ظاهراً بعد التوقيع**: بطاقةُ المعاينة ولوحُها يقرآن وظيفةَ المسوّدة، والمعتمِدون يُنبَّهون، و«أعد» صريحٌ كوظيفة المعاينة.
      const panel = (await call("GET", `/api/physio/exams/${sH.json?.id}/opus-job`, S.spec)).json;
      const card = ((await call("GET", `/api/medical/patients/${pH}/exams`, S.spec)).json?.exams ?? []).find((e: any) => e.id === sH.json?.id)?.opusJob;
      same("E.6ب **الرفضُ ظاهرٌ على لوح المعاينة وبطاقتها بعد التوقيع** (وظيفةُ المسوّدة)، والزرُّ «أعد» صريح",
        [panel?.job?.status, panel?.job?.errorCode, panel?.job?.decline?.reasonAr, panel?.job?.draftId === dH.id, panel?.canRun, card?.status, card?.errorCode],
        ["failed", "agent_declined", "حمّى — إلى الطبيب أوّلاً", true, true, "failed", "agent_declined"]);
    }
    {
      //  المراجعة — **ما لم تسجّله المعاينة** (اعتلالٌ عضليّ وCK فوق ٢٠٠٠) على المسوّدة ثمّ التوقيعُ بالمحتوى نفسِه: يبقى ظاهراً ويقف، والمعتمِدون يُنبَّهون.
      const pN = await patient("ما لم تسجّله");
      const dN = await openDraft(pN);
      await call("POST", `/api/physio/exam-drafts/${dN.id}/opus`, S.spec, { baseVersion: 1 });
      resetModel();
      queues.writer.push(msg([tu("report_new_finding", { kind: "red_flag", text_ar: "اعتلالٌ عضليّ وCK فوق ٢٠٠٠", text_en: "myopathy CK>2000", source_question_id: null })]));
      await runAgentOnce({ skipReconcile: true });
      const bN = await maxOutbox();
      const sN = await signFrom(pN, dN, form());
      await wait(300);
      await reconcilerScan();
      const panelN = (await call("GET", `/api/physio/exams/${sN.json?.id}/opus-job`, S.spec)).json;
      const cardN = ((await call("GET", `/api/medical/patients/${pN}/exams`, S.spec)).json?.exams ?? []).find((e: any) => e.id === sN.json?.id)?.opusJob;
      same("E.6ج **ما لم تسجّله المعاينة يبقى ظاهراً ويقف بعد التوقيع** — اللوحُ والبطاقة، والمعتمِدون يُنبَّهون برابط المريض، ولا وظيفةَ ثانية",
        [sN.json?.agent, panelN?.job?.status, panelN?.job?.newFinding?.textAr, cardN?.status, (await outbox("physio_opus_plan_ready", bN)).map((o) => [o.link_path, /ما لم تسجّله/.test(o.text)]),
          (await jobsOf(pN)).length],
        ["decided", "needs_exam_revision", "اعتلالٌ عضليّ وCK فوق ٢٠٠٠", "needs_exam_revision", [[`/patients/${pN}`, true]], 1]);
      //  و«اطلب خطّة» بعدها طلبٌ صريح جديد كوظيفة المعاينة.
      const again = await call("POST", `/api/physio/exams/${sN.json?.id}/opus-plan`, S.spec, {});
      same("E.6د **الطلبُ اليدويّ بعدها وظيفةٌ جديدة على المعاينة**، واللوحُ يعرضها لا القديمة", [again.status, again.json?.job?.trigger,
        (await call("GET", `/api/physio/exams/${sN.json?.id}/opus-job`, S.spec)).json?.job?.id === again.json?.job?.id], [202, "manual", true]);
      await park();
    }

    console.log("\n── و. الأسئلةُ في الاستمارة ──");
    const DX = "ألمٌ في وتر العرقوب الأيمن منذ ثلاثة أشهر، يسوء مع الجري";
    const v3 = minimalExamV3({ core: { weightKg: 80 } });
    const pQ = await patient("أسئلة");
    const dQ = await openDraft(pQ, form({ diagnosis: DX, assessment: v3 }));
    await call("POST", `/api/physio/exam-drafts/${dQ.id}/opus`, S.spec, { baseVersion: 1 });
    await legacyAsk(pQ, { questions: [
      { id: "g", text_ar: "ما مجموعةُ التشخيص وحالتُها؟", why_en: "group", affects: "exam_field", exam_fields: ["core.group", "module.condition"] },
      { id: "w", text_ar: "هل يعمل واقفاً طوال اليوم؟", why_en: "load", affects: "history" }] });
    const jQ = (await jobsOf(pQ))[0];
    const viaExamRoute = await call("POST", `/api/physio/opus-jobs/${jQ.id}/answers`, S.spec, { answers: [] });
    const missing = await call("POST", `/api/physio/exam-drafts/${dQ.id}/opus/continue`, S.spec, { baseVersion: 1, answers: [{ id: "w", answer: "نعم" }] });
    const filled = { ...v3, core: { ...v3.core, group: "foot_ankle" }, module: { condition: "achilles", tendonType: "insertional", priorRupture: "no" } };
    await put(dQ.id, 1, form({ diagnosis: DX, assessment: filled }));
    const noText = await call("POST", `/api/physio/exam-drafts/${dQ.id}/opus/continue`, S.spec, { baseVersion: 2, answers: [] });
    const cont = await call("POST", `/api/physio/exam-drafts/${dQ.id}/opus/continue`, S.spec, { baseVersion: 2, answers: [{ id: "w", answer: "نعم، ثماني ساعات" }] });
    const jQ2 = (await jobsOf(pQ))[0];
    same("F.1 **يسأل في الاستمارة**: الجوابُ لا يُرسل من لوح المعاينة (`draft_job`)، والخانةُ الفارغة ⟵ ٤٠٠ باسمها، والنصّيُّ إلزاميّ — ثمّ «أكمل» بلقطةٍ جديدة",
      [jQ.status, viaExamRoute.json?.code, missing.status, missing.json?.code, missing.json?.missing, noText.json?.code, cont.status, jQ2.status,
        jQ2.subject_snapshot?.assessment?.core?.group, jQ2.exam_fingerprint === contentFingerprint(jQ2.subject_snapshot), jQ2.exam_fingerprint !== jQ.exam_fingerprint,
        jQ2.qa?.[0]?.answers?.map((a: any) => [a.id, a.fields?.["core.group"] ?? null])],
      ["needs_answers", "draft_job", 400, "answer_incomplete_fields", ["core.group", "module.condition"], "answers_incomplete", 202, "queued", "foot_ankle", true, true,
        [["g", "foot_ankle"], ["w", null]]]);
    //  المجموعةُ أُلغيت في الاستمارة والسؤالُ عنها ظاهر: تبقى ملغاة (الحفظُ لا يعيدها، والإكمالُ يطلبها).
    await park();
    const pQ2 = await patient("إلغاء المجموعة");
    const dQ2 = await openDraft(pQ2, form({ diagnosis: DX, assessment: v3 }));
    await call("POST", `/api/physio/exam-drafts/${dQ2.id}/opus`, S.spec, { baseVersion: 1 });
    await legacyAsk(pQ2, { questions: [
      { id: "g", text_ar: "ما مجموعةُ التشخيص؟", why_en: "group", affects: "exam_field", exam_fields: ["core.group", "module.condition"] }] });
    await put(dQ2.id, 1, form({ diagnosis: DX, assessment: filled }));
    await put(dQ2.id, 2, form({ diagnosis: DX, assessment: { ...filled, core: { ...filled.core, group: null }, module: {} } }));
    const gQ2 = await call("GET", `/api/physio/patients/${pQ2}/exam-draft`, S.spec);
    const contQ2 = await call("POST", `/api/physio/exam-drafts/${dQ2.id}/opus/continue`, S.spec, { baseVersion: 3, answers: [] });
    same("F.2 **المجموعةُ التي أُلغيت تبقى ملغاة** — المسوّدةُ بلا مجموعة، و«أكمل» يطلبها", [gQ2.json?.draft?.payload?.assessment?.core?.group, contQ2.json?.code, contQ2.json?.missing?.[0]],
      [null, "answer_incomplete_fields", "core.group"]);
    //  التوقيعُ والوظيفةُ تنتظر أجوبة ⟵ تُلغى ويسأل على المعاينة.
    const sQ2 = await signFrom(pQ2, { id: dQ2.id, version: 3 }, form({ diagnosis: DX, assessment: filled }));
    for (let i = 0; i < 40 && (await jobsOf(pQ2)).length < 2; i++) await wait(50);
    same("F.3 **وُقّعت والأسئلةُ مفتوحة ⟵ تُلغى (`draft_signed`) ويكتب على المعاينة**", [sQ2.status, sQ2.json?.agent, (await jobsOf(pQ2)).map((j) => [j.trigger, j.status, j.error_code])],
      [200, "queued", [["draft", "cancelled", "draft_signed"], ["exam_signed", "queued", null]]]);
    await park();

    //  تقريرُ وكيل المتصفّح (قرارُ المالك ٢٠٢٦-١١-٣٠) — **«غير معروف / لم يُقَس» في الاستمارة جوابٌ تامّ**: لا رقمَ يُخترع، والجولةُ تسجّله، والخانةُ تبقى فارغة.
    {
      const pU = await patient("غير معروف");
      //  §4.it — المجموعةُ مؤكَّدة فالسؤالُ عن نوع الوتر سؤالُ الخادم (بلا نموذج) بكلّ ما يلزم: السكّريُّ والصيامُ مسجَّلان فيبقى نوعُ الوتر وحده.
      const aU = { ...v3, core: { ...v3.core, group: "foot_ankle", diabetes: "no", fasting: "no" }, module: { condition: "achilles", priorRupture: "no" } };
      const dU = await openDraft(pU, form({ diagnosis: DX, assessment: aU }));
      await call("POST", `/api/physio/exam-drafts/${dU.id}/opus`, S.spec, { baseVersion: 1 });
      //  §4.iw — مسوّدةٌ تنتظر سؤالَ الخادم القديم عن نوع الوتر (يومَ النشر).
      await legacyAsk(pU, { questions: [{ id: "server_fields", text_ar: "قبل أن يكتب Bionic AI الخطّة أكمل: نوعُ الاعتلال", why_en: "server", affects: "exam_field",
        exam_fields: ["module.tendonType"] }] });
      const blank = await call("POST", `/api/physio/exam-drafts/${dU.id}/opus/continue`, S.spec, { baseVersion: 1, answers: [] });
      await put(dU.id, 1, form({ diagnosis: DX, assessment: { ...aU, unknownFields: ["module.tendonType", "core.group"] } }));
      const contU = await call("POST", `/api/physio/exam-drafts/${dU.id}/opus/continue`, S.spec, { baseVersion: 2, answers: [] });
      const jU = (await jobsOf(pU))[0];
      const saved = (await call("GET", `/api/physio/patients/${pU}/exam-draft`, S.spec)).json?.draft?.payload?.assessment;
      same("F.4 **«غير معروف» في الاستمارة يُكمل السؤال** — بلا قيمة، والجولةُ تسجّله، والمجموعةُ لا تُقبل «غير معروف»",
        [blank.json?.code, contU.status, jU.status, jU.qa?.[0]?.answers?.[0]?.unknown, [...examUnknownSet(saved)], saved?.module?.tendonType ?? null],
        ["answer_incomplete_fields", 202, "queued", ["module.tendonType"], ["module.tendonType"], null]);
      await park();
    }

    console.log("\n── ز. ما يُغلق المسوّدة ──");
    const pS = await patient("توقيع بلا مسوّدة");
    const dS = await openDraft(pS);
    await call("POST", `/api/physio/exam-drafts/${dS.id}/opus`, S.spec, { baseVersion: 1 });
    await legacyAsk(pS, { questions: [{ id: "w", text_ar: "هل يعمل واقفاً؟", why_en: "load", affects: "history" }] });
    const old = await call("POST", `/api/medical/patients/${pS}/exams`, S.spec2, { ...form(), idempotencyKey: randomUUID() });
    await wait(300);
    const drS = await draftRow(dS.id);
    same("G.1 **معاينةٌ وُقّعت من بابٍ آخر (صفحةٌ قديمة) والمسوّدةُ تنتظر أجوبة** ⟵ المسوّدةُ تُغلق ووظيفتُها تُلغى — **ولا وظيفةَ للمعاينة الجديدة** (لم يُطلب لها Bionic AI)",
      [old.status, drS.status, drS.close_reason, (await jobsOf(pS)).map((j) => [j.trigger, j.status, j.error_code])],
      [200, "discarded", "draft_superseded", [["draft", "cancelled", "draft_superseded"]]]);
    await park();
    const pT = await patient("سلّة");
    const dT = await openDraft(pT);
    await softDeletePatient({ patientId: pT, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    same("G.2 **السلّةُ تُغلق المسوّدة**", [(await draftRow(dT.id)).status, (await draftRow(dT.id)).close_reason], ["discarded", "patient_deleted"]);
    {
      //  طلبُ المعاينة يُلغى ⟵ مسوّدتُه ووظيفتُها تُغلقان في المعاملة نفسِها.
      const pR = await patient("إلغاء الطلب");
      await q(`INSERT INTO medical_review_requests (patient_id, service_type, branch_id, requested_path, review_kind, status, reception_note)
        VALUES ($1, 'physiotherapy', $2, 'full', 'other', 'pending', 'اختبار')`, [pR, B1]);
      const dR = await openDraft(pR);
      await call("POST", `/api/physio/exam-drafts/${dR.id}/opus`, S.spec, { baseVersion: 1 });
      const { cancelExamRequest } = await import("./medical/cancel_exam_request");
      const out = await cancelExamRequest({ patientId: pR, caseType: "physiotherapy" as any, deviceEpisodeId: null, reason: "لم يحضر", actor: { userId: ADMIN, userName: "م" }, branchIds: null })
        .then(() => "ok").catch((e: any) => String(e?.code ?? e?.message ?? e));
      same("G.2ب **إلغاءُ طلب المعاينة يُغلق مسوّدتَها ووظيفتَها**", [out, (await draftRow(dR.id)).close_reason, (await jobsOf(pR)).map((j) => [j.status, j.error_code])],
        ["ok", "draft_closed", [["cancelled", "draft_closed"]]]);
    }
    {
      //  المراجعة (مانع) — **توقيعٌ بلا `draftId` وللموقِّع نفسِه مسوّدةٌ مفتوحة ⟵ ٤٠٩ ولا معاينة**، والمسوّدةُ مفتوحةٌ كما هي؛ و`discardDraft: true` يتركها صراحةً.
      const pO = await patient("مسوّدتي المفتوحة");
      const dO = await openDraft(pO);
      const noRef = await call("POST", `/api/medical/patients/${pO}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() });
      const stillOpen = (await draftRow(dO.id)).status;
      const nExams = (await examsOf(pO)).length;
      const explicit = await call("POST", `/api/medical/patients/${pO}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID(), discardDraft: true });
      same("G.4 **لا تُغلق مسوّدةُ الموقِّع بصمت**: بلا رقمها ⟵ ٤٠٩ `open_draft_exists` برقمها ولا معاينة، و`discardDraft` ⟵ تُغلق «حلّ محلَّها»",
        [noRef.status, noRef.json?.code, noRef.json?.draftId, stillOpen, nExams, explicit.status, (await draftRow(dO.id)).close_reason],
        [409, "open_draft_exists", dO.id, "open", 0, 200, "draft_superseded"]);
    }
    {
      //  المراجعة — **ترتيبُ الأقفال الواحد**: إلغاءُ الطلب (٩١٩ ⟵ المريض ⟵ المسوّدة) ينتظر قفلَ وكيل المريض أوّلاً، فلا يأخذ صفَّ المريض وبابُ المسوّدة
      //  (القفلُ ⟵ صفُّها ⟵ إدراجُ وظيفةٍ بـ`FOR KEY SHARE`) يمسك المسوّدة. اتّصالان: الأوّلُ يمسك قفلَ الوكيل، والإلغاءُ لا يقفل صفَّ المريض قبله.
      const pL = await patient("ترتيب الأقفال");
      await q(`INSERT INTO medical_review_requests (patient_id, service_type, branch_id, requested_path, review_kind, status, reception_note)
        VALUES ($1, 'physiotherapy', $2, 'full', 'other', 'pending', 'اختبار')`, [pL, B1]);
      await openDraft(pL);
      const holder = await pool.connect();
      await holder.query("BEGIN");
      await holder.query(`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), $1)`, [pL]);
      const { cancelExamRequest } = await import("./medical/cancel_exam_request");
      const cancelP = cancelExamRequest({ patientId: pL, caseType: "physiotherapy" as any, deviceEpisodeId: null, reason: "لم يحضر", actor: { userId: ADMIN, userName: "م" }, branchIds: null })
        .then(() => "ok").catch((e: any) => String(e?.code ?? e?.message ?? e));
      let cancelDone = false; void cancelP.finally(() => { cancelDone = true; });
      await wait(400);
      const doneWhileHeld = cancelDone;
      //  الإلغاءُ ينتظر قفلَ الوكيل: صفُّ المريض حرّ (المسكُ بـ`NOWAIT` ينجح)، وصفُّ المسوّدة حرّ.
      const prow = await holder.query(`SELECT id FROM patients WHERE id = $1 FOR KEY SHARE NOWAIT`, [pL]).then(() => "free").catch((e: any) => String(e?.code));
      const drow = await holder.query(`SELECT id FROM physio_exam_drafts WHERE patient_id = $1 AND status = 'open' FOR UPDATE NOWAIT`, [pL]).then(() => "free").catch((e: any) => String(e?.code));
      await holder.query("COMMIT");
      holder.release();
      same("G.5 **الإلغاءُ يأخذ قفلَ وكيل المريض قبل صفّ المريض والمسوّدة** (فلا جمودَ مع أبواب المسوّدة)، ثمّ ينجح ويُغلقها",
        [doneWhileHeld, prow, drow, await cancelP], [false, "free", "free", "ok"]);
      //  والإرجاعُ إلى الاستعلامات (طلبٌ كامل) بالترتيب نفسِه.
      const pL2 = await patient("ترتيب أقفال الإرجاع");
      const rq = Number((await q(`INSERT INTO medical_review_requests (patient_id, service_type, branch_id, requested_path, review_kind, status, reception_note, created_by)
        VALUES ($1, 'physiotherapy', $2, 'full', 'other', 'pending', 'اختبار', $3) RETURNING id`, [pL2, B1, SPEC2]))[0].id);
      await openDraft(pL2);
      const h2 = await pool.connect();
      await h2.query("BEGIN");
      await h2.query(`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), $1)`, [pL2]);
      const { returnFullRequestToReception } = await import("./medical_review/store");
      const retP = returnFullRequestToReception({ requestId: rq, reason: "بياناتٌ ناقصة", actorUserId: ADMIN, branchIds: null } as any)
        .then(() => "ok").catch((e: any) => String(e?.message ?? e));
      let retDone = false; void retP.finally(() => { retDone = true; });
      await wait(400);
      const retWhileHeld = retDone;
      const rqRow = await h2.query(`SELECT id FROM medical_review_requests WHERE id = $1 FOR UPDATE NOWAIT`, [rq]).then(() => "free").catch((e: any) => String(e?.code));
      await h2.query("COMMIT");
      h2.release();
      same("G.5ب **والإرجاعُ ينتظر قفلَ الوكيل قبل صفّ الطلب**، ثمّ ينجح ويُغلق المسوّدة", [retWhileHeld, rqRow, await retP,
        (await q(`SELECT close_reason FROM physio_exam_drafts WHERE patient_id = $1 ORDER BY id DESC LIMIT 1`, [pL2]))[0]?.close_reason], [false, "free", "ok", "draft_closed"]);
    }
    {
      //  المراجعة — والبابان الآخران بالترتيب نفسِه: إرجاعُ الصفّ بلا طلب، وسحبُ الطلب المُرجَع (التحويل).
      const held = async (pid: number, fn: () => Promise<unknown>) => {
        const h = await pool.connect();
        await h.query("BEGIN");
        await h.query(`SELECT pg_advisory_xact_lock(hashtext('physio_agent_patient'), $1)`, [pid]);
        let done = false;
        const pr = fn().then(() => "ok").catch((e: any) => String(e?.code ?? e?.message ?? e)).finally(() => { done = true; });
        await wait(400);
        const whileHeld = done;
        const prow = await h.query(`SELECT id FROM patients WHERE id = $1 FOR KEY SHARE NOWAIT`, [pid]).then(() => "free").catch((e: any) => String(e?.code));
        await h.query("COMMIT");
        h.release();
        return [whileHeld, prow, await pr];
      };
      const pI = await patient("ترتيب أقفال بلا طلب");
      await openDraft(pI);
      const { returnImplicitPhysioExam, cancelReturnedAndCloseTx } = await import("./medical_review/returned_actions");
      const rI = await held(pI, () => returnImplicitPhysioExam({ patientId: pI, reason: "بياناتٌ ناقصة", actor: { userId: ADMIN, userName: "م" }, branchIds: null }));
      same("G.5ج **إرجاعُ الصفّ بلا طلب ينتظر قفلَ الوكيل قبل صفّ المريض**، ثمّ يُغلق المسوّدة",
        [...rI, (await q(`SELECT close_reason FROM physio_exam_drafts WHERE patient_id = $1 ORDER BY id DESC LIMIT 1`, [pI]))[0]?.close_reason], [false, "free", "ok", "draft_closed"]);
      const pC = await patient("ترتيب أقفال المُرجَع");
      const rqC = Number((await q(`INSERT INTO medical_review_requests (patient_id, service_type, branch_id, requested_path, review_kind, status, reception_note, decision, doctor_note, decided_at)
        VALUES ($1, 'physiotherapy', $2, 'full', 'other', 'returned', 'اختبار', 'return_to_reception', 'صحّح', now()) RETURNING id`, [pC, B1]))[0].id);
      await openDraft(pC);
      const { db } = await import("./db");
      const rC = await held(pC, () => db.transaction((tx) => cancelReturnedAndCloseTx(tx as any, { requestId: rqC, reason: "لم يعد", actor: { userId: ADMIN, userName: "م" }, branchIds: null })));
      //  (المسوّدةُ أغلقها الإرجاعُ نفسُه على الإنتاج — هنا فُتحت بعده لتُمسَك؛ والسحبُ بلا جهازٍ لا يمرّ بـ`cancelExamRequestTx`.)
      same("G.5د **وسحبُ الطلب المُرجَع بالترتيب نفسِه** (قفلُ الوكيل قبل ٩١٩ وصفِّ المريض)", rC, [false, "free", "ok"]);
    }
    const discardD = await openDraft(await patient("تجاهل"));
    const dis = await call("POST", `/api/physio/exam-drafts/${discardD.id}/discard`, S.spec, { reason: "بدأتُ خطأً" });
    same("G.3 **كاتبُها يتجاهلها**", [dis.status, dis.json?.draft?.status, (await draftRow(discardD.id)).close_reason], [200, "discarded", "discarded"]);

    console.log("\n── ح. رصيدُ الحساب ──");
    await q(`DELETE FROM system_settings WHERE setting_key = 'physio_agent_credit_notice_at'`);
    const pK = await patient("رصيد");
    await askAfterSign(pK);
    const beforeK = await maxOutbox();
    resetModel(); queues.writer.push(() => { throw credit(); });
    await runAgentOnce({ skipReconcile: true });
    const jK = (await jobsOf(pK))[0];
    const viewK = (await call("GET", `/api/physio/exams/${jK.exam_id}/opus-job`, S.spec)).json?.job;
    same("H.1 **نفد الرصيد ⟵ إخفاقٌ بنصٍّ واضح لكلّ قارئ** (لا «رفضت الخدمةُ»)، بلا إعادة، والمعتمِدون والفاحصُ يُنبَّهون",
      [jK.status, jK.error_code, jK.runs, jK.failures, viewK?.error, calls.length, (await outbox("physio_opus_plan_ready", beforeK)).length,
        (await outbox("physio_opus_questions", beforeK)).length >= 1, /اشحن الرصيد/.test((await outbox("physio_opus_plan_ready", beforeK))[0]?.text ?? "")],
      ["failed", "api_credit", 1, 0, JOB_ERROR_TEXTS.api_credit, 1, 1, true, true]);
    const pK2 = await patient("رصيد ثانٍ");
    await askAfterSign(pK2);
    const beforeK2 = await maxOutbox();
    resetModel(); queues.writer.push(() => { throw credit(); });
    await runAgentOnce({ skipReconcile: true });
    same("H.2 **تنبيهٌ واحد كلَّ ست ساعات**: الإخفاقُ الثاني بلا تنبيه", [(await jobsOf(pK2))[0]?.error_code, (await outbox("physio_opus_plan_ready", beforeK2)).length,
      (await outbox("physio_opus_questions", beforeK2)).length], ["api_credit", 0, 0]);
    {
      //  عاملان يفشلان معاً: تنبيهٌ واحد.
      await q(`UPDATE system_settings SET setting_value = '1970-01-01T00:00:00Z' WHERE setting_key = 'physio_agent_credit_notice_at'`);
      const { creditNoticeTx } = await import("./physio_agent/worker");
      const { db } = await import("./db");
      const j = { id: Number(jK.id), patientId: pK, branchId: B1, examId: Number(jK.exam_id), draftId: null, requestedBy: SPEC } as any;
      const r = await Promise.all([1, 2, 3].map(() => db.transaction((tx) => creditNoticeTx(tx, j))));
      same("H.3 **ثلاثُ إخفاقاتٍ متزامنة ⟵ تنبيهٌ واحد**", r.filter(Boolean).length, 1);
    }

    console.log("\n── ط. الحذفُ والدمج ──");
    //  مريضٌ له مسوّدةٌ مفتوحة وموقّعة ووظيفةُ مسوّدة ووظيفةٌ متبنّاة — يُحذف كاملاً (القاعدةُ الملزمة في CLAUDE.md §٨).
    const delOk = await (async () => { try { await storage.deletePatient(pD); return "ok"; } catch (e: any) { return String(e?.message ?? e); } })();
    same("I.1 **حذفُ مريضٍ له مسوّداتٌ ووظائفُها وخطّةٌ متبنّاة** ينجح ولا يبقى له شيء",
      [delOk, (await q(`SELECT count(*)::int AS n FROM physio_exam_drafts WHERE patient_id = $1`, [pD]))[0].n, (await q(`SELECT count(*)::int AS n FROM physio_agent_jobs WHERE patient_id = $1`, [pD]))[0].n],
      ["ok", 0, 0]);
    {
      const pDel = await patient("حذف مسوّدة مفتوحة");
      const dDel = await openDraft(pDel);
      await call("POST", `/api/physio/exam-drafts/${dDel.id}/opus`, S.spec, { baseVersion: 1 });
      const r = await (async () => { try { await storage.deletePatient(pDel); return "ok"; } catch (e: any) { return String(e?.message ?? e); } })();
      same("I.1ب **وبمسوّدةٍ مفتوحة ووظيفتُها في الطابور**", [r, (await q(`SELECT count(*)::int AS n FROM physio_exam_drafts WHERE patient_id = $1`, [pDel]))[0].n], ["ok", 0]);
    }
    const pSrc = await patient("مصدر الدمج"), pTgt = await patient("هدف الدمج");
    const dSrc = await openDraft(pSrc), dTgt = await openDraft(pTgt);
    const mergeOk = await (async () => { try { await storage.mergePatients(pSrc, pTgt); return "ok"; } catch (e: any) { return String(e?.message ?? e); } })();
    same("I.2 **الدمجُ يُغلق مسوّدةَ المصدر وينقلها، ومسوّدةُ الهدف باقيةٌ مفتوحة**",
      [mergeOk, Number((await draftRow(dSrc.id)).patient_id) === pTgt, (await draftRow(dSrc.id)).status, (await draftRow(dSrc.id)).close_reason, (await draftRow(dTgt.id)).status],
      ["ok", true, "discarded", "patient_merged", "open"]);

    console.log("\n── ك. كاتبةُ المسوّدة تعدّل ما وقّعه غيرُها (§4.hf التكملة — واقعةُ أمير سداد صباح) ──");
    {
      const v1 = { form: "BC-PT-01", version: 1, locationOther: "Upper Middle back", sensation: "intact" };
      const pK = await patient("كتبتها ووقّعها غيرها");
      const dK = await openDraft(pK, form({ assessment: v1 }), S.spec);
      const signedK = await signFrom(pK, dK, form({ assessment: v1 }), S.admin);
      const exK = Number(signedK.json?.id);
      const listAs = async (s: string) => ((await call("GET", `/api/medical/patients/${pK}/exams`, s)).json?.exams ?? []).find((e: any) => e.id === exK);
      const asSpec = await listAs(S.spec), asSpec2 = await listAs(S.spec2);
      same("K.1 **المسؤولُ وقّع مسوّدةَ الأخصائيّة**: الموقِّعُ هو، والبطاقةُ تعرف كاتبتَها، و«تعديل» لها لا لزميلتها",
        [signedK.status, asSpec?.doctorId, asSpec?.draftAuthorId, asSpec?.draftAuthorName, asSpec?.canEdit, asSpec2?.canEdit],
        [200, ADMIN, SPEC, `مستخدم ${SPEC}`, true, false]);
      const editSpec = await call("PATCH", `/api/medical/exams/${exK}`, S.spec, { ...form({ assessment: { ...v1, painBest: 2, painWorst: 6 } }), baseVersion: 1 });
      const editSpec2 = await call("PATCH", `/api/medical/exams/${exK}`, S.spec2, { ...form({ assessment: v1 }) });
      same("K.2 **كاتبةُ المسوّدة تعدّلها** (٢٠٠ والتقييمُ الجديد) — **وزميلتُها لا** (٤٠٣)، والموقِّعُ باقٍ على المعاينة",
        [editSpec.status, (await examsOf(pK))[0]?.assessment?.painWorst, editSpec2.status, Number((await q(`SELECT doctor_id FROM medical_exams WHERE id = $1`, [exK]))[0].doctor_id)],
        [200, 6, 403, ADMIN]);
      //  ضابط: معاينةٌ وقّعها المسؤولُ بلا مسوّدة ⟵ القاعدةُ القديمة وحدها.
      const pK2 = await patient("بلا مسوّدة");
      const direct = await call("POST", `/api/medical/patients/${pK2}/exams`, S.admin, { ...form({ assessment: v1 }), idempotencyKey: randomUUID() });
      const exK2 = Number(direct.json?.id);
      const editNo = await call("PATCH", `/api/medical/exams/${exK2}`, S.spec, { ...form({ assessment: v1 }) });
      const rowK2 = ((await call("GET", `/api/medical/patients/${pK2}/exams`, S.spec)).json?.exams ?? []).find((e: any) => e.id === exK2);
      same("K.3 **بلا مسوّدة ⟵ القاعدةُ القديمة**: لا كاتبةَ ولا «تعديل» للأخصائيّة (٤٠٣)",
        [direct.status, rowK2?.draftAuthorId, rowK2?.canEdit, editNo.status], [200, null, false, 403]);
      //  مراجعةُ Codex على #787 — كاتبةٌ فقدت اختصاصَ العلاج الطبيعيّ: «تعديل» يختفي كما يردّ `PATCH` ٤٠٣.
      const specBefore = (await q(`SELECT role, extra_roles FROM system_users WHERE id = $1`, [SPEC]))[0];
      await q(`UPDATE system_users SET role = 'reception', extra_roles = '[]'::jsonb WHERE id = $1`, [SPEC]);
      const asSpecNo = await listAs(S.spec);
      const editSpecNo = await call("PATCH", `/api/medical/exams/${exK}`, S.spec, { ...form({ assessment: v1 }), baseVersion: 2 });
      await q(`UPDATE system_users SET role = $2, extra_roles = $3::jsonb WHERE id = $1`, [SPEC, specBefore.role, JSON.stringify(specBefore.extra_roles ?? [])]);
      same("K.4 **بلا الاختصاص لا «تعديل»** (والخادمُ ٤٠٣) — ويعود بعودته",
        [asSpecNo?.canEdit, editSpecNo.status, (await listAs(S.spec))?.canEdit], [false, 403, true]);
    }

    console.log("\n── ل. مرفقاتٌ لـ Bionic AI — تقريرٌ أو رنينٌ أو أشعّة (§4.im) ──");
    {
      //  صورةُ PNG بكسلٌ واحد (صالحة)، وPDF بصفحتين — والاسمُ في اسم الملفّ اسمُ المريض: **لا يصل النموذجَ**.
      const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      const PDF = Buffer.from("%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R 4 0 R] /Count 2>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R>> endobj\n4 0 obj <</Type /Page /Parent 2 0 R>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n", "latin1");
      const FILE_NAME = "مريض-سرّي-اسمه-في-الملف.png";
      const upload = async (draftId: number, buf: Buffer, mime: string, kind: string, s = S.spec, name = FILE_NAME) => {
        const fd = new FormData();
        fd.append("file", new Blob([buf], { type: mime }), name);
        fd.append("kind", kind);
        const r = await fetch(`${BASE}/api/physio/exam-drafts/${draftId}/attachments`, { method: "POST", headers: { "x-test-session": s }, body: fd });
        let json: any = null; try { json = await r.json(); } catch { /* */ }
        return { status: r.status, json };
      };
      const pA = await patient("مرفقات المعاينة");
      const dA = await openDraft(pA);
      const u1 = await upload(dA.id, PNG, "image/png", "mri");
      const u2 = await upload(dA.id, PDF, "application/pdf", "report");
      const badKind = await upload(dA.id, PNG, "image/png", "photo");
      const badType = await upload(dA.id, Buffer.from("hello"), "text/plain", "report");
      const otherBranch = await upload(dA.id, PNG, "image/png", "xray", S.other);
      const stA = await call("GET", `/api/physio/patients/${pA}/exam-draft`, S.spec);
      const docs = await q(`SELECT document_type FROM documents WHERE patient_id = $1 ORDER BY id`, [pA]);
      same("L.1 **الرفعُ**: صورةٌ وPDF بنوعيهما وصفحاتِه، وفي مستندات المريض بنوعهما، والنوعُ والصيغةُ وفرعٌ آخر مرفوضة",
        [u1.status, u1.json?.attachment?.kind, u2.status, u2.json?.attachment?.pages, (stA.json?.attachments ?? []).length, docs.map((d) => d.document_type),
          badKind.json?.code, badType.json?.code, otherBranch.status, "sha256" in (u1.json?.attachment ?? {})],
        [201, "mri", 201, 2, 2, ["رنين مغناطيسي — لـ Bionic AI", "تقرير طبّي — لـ Bionic AI"], "attachment_kind", "attachment_type", 403, false]);
      const before = await call("POST", `/api/physio/exam-drafts/${dA.id}/opus`, S.spec, { baseVersion: dA.version });
      const busy = await upload(dA.id, PNG, "image/png", "xray");
      const jA = (await jobsOf(pA))[0];
      same("L.2 **اللقطةُ تحمل المرفقاتِ مراجعَ** (بلا اسم ملفٍّ ولا بايتات) وبصمتُها غيرُ بصمة الاستمارة وحدها، ولا تغييرَ والوكيلُ يعمل",
        [before.status, (jA.subject_snapshot?.attachments ?? []).map((a: any) => [a.kind, a.mime, typeof a.sha256, "fileName" in a, "content" in a]),
          jA.exam_fingerprint === contentFingerprint(jA.subject_snapshot), jA.exam_fingerprint !== contentFingerprint({ ...jA.subject_snapshot, attachments: undefined }), busy.json?.code],
        [202, [["mri", "image/png", "string", false, false], ["report", "application/pdf", "string", false, false]], true, true, "job_active"]);
      resetModel(); writePlan();
      await runAgentOnce({ skipReconcile: true });
      const w = calls.find((c) => c.role === "writer")!;
      const r = calls.find((c) => c.role === "reviewer")!;
      const blocks = (c: AgentModelCall) => ((c.body.messages[0] as any).content as any[]).map((b) => b.type);
      const ctxA = JSON.parse(((w.body.messages[0] as any).content as any[]).find((b) => b.type === "text" && String(b.text).startsWith("{")).text);
      const cacheAt = (c: AgentModelCall) => ((c.body.messages[0] as any).content as any[]).findIndex((b) => b.cache_control);
      same("L.3 **الكاتبُ والمراجعُ يقرآن المرفقين** كتلتين **قبل** السياق بنقطة تخزينٍ على آخرها (فلا تُعاد كتابتُها كلَّ جولة)، والسياقُ يسرد نوعيهما — **واسمُ الملفّ لا يصل النموذج**",
        [blocks(w), blocks(r), cacheAt(w), cacheAt(r), ctxA.exam.attachments, ((w.body.messages[0] as any).content as any[]).find((b) => b.type === "document")?.title,
          JSON.stringify(calls).includes("سرّي-اسمه"), ((w.body.messages[0] as any).content as any[]).find((b) => b.type === "image")?.source?.data === PNG.toString("base64")],
        //  المراجعُ: سياقُ المعاينة كتلةٌ ثابتة بعد المرفقات بنقطة تخزينٍ تشملها (الكلفة) — فنقطتُه على الكتلة الخامسة لا الرابعة.
        [["text", "image", "text", "document", "text"], ["text", "image", "text", "document", "text", "text"], 3, 4,
          [{ n: 1, kind: "MRI", format: "image", pages: null }, { n: 2, kind: "medical report", format: "pdf", pages: 2 }], "Attachment 2", false, true]);
      //  إزالةُ مرفقٍ بعد أن كتب ⟵ «على النسخة السابقة»؛ والمرفقُ يبقى في مستندات المريض.
      const rm = await call("POST", `/api/physio/exam-drafts/${dA.id}/attachments/${u2.json?.attachment?.id}/remove`, S.spec, {});
      const stA2 = await call("GET", `/api/physio/patients/${pA}/exam-draft`, S.spec);
      same("L.4 **الإزالةُ** تغيّر اللقطة فيُرى ما كتبه «على النسخة السابقة»، والمستندُ باقٍ في ملفّ المريض",
        [rm.status, (stA2.json?.attachments ?? []).length, stA2.json?.stale, (await q(`SELECT count(*)::int AS n FROM documents WHERE patient_id = $1`, [pA]))[0].n],
        [200, 1, true, 2]);
      await park();

      //  التوقيعُ على المحتوى نفسِه ⟵ المرفقاتُ تصير مرفقاتِ المعاينة، والاقتراحُ يُتبنّى (البصمتان تتطابقان).
      const pB = await patient("مرفقات التوقيع");
      const dB = await openDraft(pB);
      await upload(dB.id, PNG, "image/png", "xray");
      await call("POST", `/api/physio/exam-drafts/${dB.id}/opus`, S.spec, { baseVersion: dB.version });
      resetModel(); writePlan();
      await runAgentOnce({ skipReconcile: true });
      const sB = await signFrom(pB, dB, form());
      const relinked = await q(`SELECT exam_id FROM physio_exam_attachments WHERE patient_id = $1`, [pB]);
      same("L.5 **التوقيعُ ينقل المرفقاتِ إلى المعاينة** والاقتراحُ على المحتوى نفسِه يُتبنّى بلا نموذج",
        [sB.status, sB.json?.agent, relinked.map((x) => Number(x.exam_id) === sB.json?.id), calls.length], [200, "adopted", [true], 2]);
      await park();

      //  المراجعةُ المستقلّة — **حذفُ الملفّ من مستندات المريض مرفوض** ما دام مرفقَ معاينةٍ موقّعة (بصمتُها وخطّتُها قائمتان عليه).
      const docB = Number((await q(`SELECT document_id FROM physio_exam_attachments WHERE patient_id = $1`, [pB]))[0].document_id);
      const delB = await call("DELETE", `/api/documents/${docB}`, S.admin);
      same("L.5ب **لا يُحذف مرفقُ معاينةٍ موقّعة** من مستندات المريض", [delB.status, delB.json?.code, (await q(`SELECT count(*)::int AS n FROM documents WHERE id = $1`, [docB]))[0].n],
        [409, "document_is_exam_attachment", 1]);

      //  النوعُ من البايتات لا من المتصفّح، والأبعادُ وعددُ الصفحات بقارئٍ حقيقيّ (PDF مضغوطُ البنية لا يمرّ بلا حدّ).
      const pC = await patient("مرفقات الفحص");
      const dC = await openDraft(pC);
      const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
      const wrongExt = await upload(dC.id, JPEG, "image/png", "xray");
      const huge = Buffer.from(PNG); huge.writeUInt32BE(9000, 16);
      const tooWide = await upload(dC.id, huge, "image/png", "xray");
      const junk = await upload(dC.id, Buffer.from("%PDF-1.4 not really a pdf"), "application/pdf", "report");
      const { PDFDocument } = await import("pdf-lib");
      const big = await PDFDocument.create(); for (let i = 0; i < 31; i++) big.addPage([200, 200]);
      const bigBuf = Buffer.from(await big.save({ useObjectStreams: true }));
      const tooLong = await upload(dC.id, bigBuf, "application/pdf", "report");
      same("L.5ج **الفحصُ في الخادم**: صورةٌ بامتدادٍ خاطئ تُحفظ بنوعها الحقيقيّ، وأطولُ من ٨٠٠٠ بكسل وPDF تالفٌ وPDF مضغوطٌ بـ٣١ صفحة مرفوضة",
        [wrongExt.status, wrongExt.json?.attachment?.mime, tooWide.json?.code, junk.json?.code, tooLong.json?.code, bigBuf.includes(Buffer.from("/Type /Page\n"))],
        [201, "image/jpeg", "attachment_dimensions", "attachment_unreadable", "attachment_pages", false]);
      //  «ينتظر أجوبتك» ليس عملاً — يُرفق ما سأل عنه (الرنينُ نفسُه)، و«يعمل» يُمنع.
      await call("POST", `/api/physio/exam-drafts/${dC.id}/opus`, S.spec, { baseVersion: dC.version });
      const busyC = await upload(dC.id, PNG, "image/png", "mri");
      await q(`UPDATE physio_agent_jobs SET status = 'needs_answers', questions = '[{"id":"q1","textAr":"هل لديه رنين؟","textEn":"MRI?","affects":"plan"}]'::jsonb WHERE patient_id = $1`, [pC]);
      const askingC = await upload(dC.id, PNG, "image/png", "mri");
      same("L.5د الوكيلُ يعمل ⟵ ٤٠٩، وينتظر الأجوبة ⟵ يُرفق", [busyC.json?.code, askingC.status], ["job_active", 201]);
      await park();

      //  ٢٠٢٦-١٢-١٢ — **صورةُ الآيفون HEIC** من الباب الحقيقيّ تُحفظ JPEG باسمٍ ينتهي بـ.jpg (العيّنةُ ٦٤×٦٤ من مستودع libheif).
      const pH = await patient("مرفق آيفون");
      const dH = await openDraft(pH);
      const HEIC = Buffer.from("AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljAAABLm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAADnBpdG0AAAAAAAEAAAAiaWxvYwAAAABEQAABAAEAAAAAAU4AAQAAAAAAAAClAAAAI2lpbmYAAAAAAAEAAAAVaW5mZQIAAAAAAQAAaHZjMQAAAACuaXBycAAAAJFpcGNvAAAAdWh2Y0MBA3AAAAAAAAAAAAAe8AD8/fj4AAAPAyAAAQAYQAEMAf//A3AAAAMAkAAAAwAAAwAeugJAIQABAChCAQEDcAAAAwCQAAADAAADAB6gIIEFlupJKa5sCAAAAwAIAAADAAhAIgABAAdEAcFysCJAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAVaXBtYQAAAAAAAAABAAECgQIAAACtbWRhdAAAAKEmAa8TgIGSEXXAGM2sfMMD8HKXsBNBYjkEW6//QKl1HfLCc/SN/bWOG2ARaa8rk4JsxRuKJFz/vIlnrSBv0Pk7pYMv503LniUfVt0RGOMyTBZVcbnDhlXs0nsTVObq7679Fh7MfXPARYndCrwpKWSNTQcCjNVYWPVOenDxU81lLBnE070xnN107IoLiTNywdiNWzedf/q6zzV3iwZflrO94A==", "base64");
      const heic = await upload(dH.id, HEIC, "image/heic", "xray", S.spec, "IMG_0001.HEIC");
      const heicDoc = heic.json?.attachment ? (await q(`SELECT d.file_name, f.mime_type FROM documents d JOIN document_files f ON f.document_id = d.id WHERE d.id = $1`, [heic.json.attachment.documentId]))[0] : null;
      same("L.5هـ **صورةُ الآيفون (HEIC)** تُقبل وتُحفظ JPEG باسمها الجديد",
        [heic.status, heic.json?.attachment?.mime, heicDoc?.mime_type, heicDoc?.file_name], [201, "image/jpeg", "image/jpeg", "IMG_0001.jpg"]);

      //  معاينةٌ بلا مرفقٍ بصمتُها كما كانت حرفاً — فلا تصير الوظائفُ والخططُ القائمة «قديمة» بالنشر.
      const e0 = { assessment: completeExamV2(), diagnosis: "س", chiefComplaint: null, clinicalFindings: null, plan: null, notes: null };
      same("L.6 **البصمةُ القديمة كما هي** بلا مرفقٍ أو بقائمةٍ فارغة (الصفُّ والمحتوى)",
        [examFingerprint({ ...e0, attachments: [] }) === examFingerprint(e0), contentFingerprint({ ...e0, attachments: [] }) === contentFingerprint(e0)], [true, true]);

      //  ══ §4.im التكملة (ترحيل ٢٣٢) — **مرفقٌ بعد توقيع المعاينة**: الأخصائيُّ يضيف وينتظر، والمسؤولُ أو المشرفُ العام يعتمد أو يضيف معتمَداً ══
      {
        const examB = Number(sB.json?.id);
        const exUpload = async (buf: Buffer, mime: string, kind: string, s: string) => {
          const fd = new FormData();
          fd.append("file", new Blob([buf], { type: mime }), FILE_NAME);
          fd.append("kind", kind);
          const r = await fetch(`${BASE}/api/physio/exams/${examB}/attachments`, { method: "POST", headers: { "x-test-session": s }, body: fd });
          let json: any = null; try { json = await r.json(); } catch { /* */ }
          return { status: r.status, json };
        };
        const { loadExam, fingerprintOf } = await import("./physio_agent/context");
        const fp = async () => fingerprintOf((await loadExam(db, examB))!);
        const planStale = async () => (await q(`SELECT opus_stale_reason FROM physio_plans WHERE patient_id = $1 AND origin = 'opus' ORDER BY id DESC LIMIT 1`, [pB]))[0]?.opus_stale_reason ?? null;
        const fp0 = await fp();
        const ob0 = await maxOutbox();
        const a1 = await exUpload(PDF, "application/pdf", "mri", S.spec);
        const listSpec = await call("GET", `/api/physio/exams/${examB}/attachments`, S.spec);
        const badge1 = await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup);
        const queue = await call("GET", `/api/physio/exam-attachments?view=pending`, S.sup);
        same("LA.1 **الأخصائيُّ يضيف بعد التوقيع ⟵ «بانتظار الاعتماد»**: لا يدخل بصمةَ المعاينة ولا تقدُم خطّتُها، ويُنبَّه المعتمِد، ويظهر في طابوره وشارته",
          [a1.status, a1.json?.attachment?.status, a1.json?.attachment?.afterSign, (await fp()) === fp0, await planStale(),
            (await outbox("physio_exam_attachment_pending", ob0)).length, (listSpec.json?.attachments ?? []).map((a: any) => a.status), listSpec.json?.canAdd,
            badge1.json?.attachments, (queue.json?.rows ?? []).some((r: any) => r.id === a1.json?.attachment?.id && r.patientName?.includes("مرفقات التوقيع"))],
          [201, "pending", true, true, null, 1, ["approved", "pending"], true, 1, true]);
        const specDecide = await call("POST", `/api/physio/exam-attachments/${a1.json?.attachment?.id}/decide`, S.spec, { decision: "approve" });
        const otherAdd = await exUpload(PNG, "image/png", "xray", S.other);
        const specQueue = await call("GET", `/api/physio/exam-attachments?view=pending`, S.spec);
        same("LA.2 الأخصائيُّ لا يعتمد ولا يرى الطابور، وأخصائيُّ فرعٍ آخر لا يضيف", [specDecide.status, specDecide.json?.code, specQueue.status, otherAdd.status], [403, "approver_only", 403, 403]);
        //  وظيفةٌ تعمل على المعاينة قبل الاعتماد — الاعتمادُ يغيّر المعاينة فتُلغى (`exam_changed`) كتنقيحها.
        const ask = await call("POST", `/api/physio/exams/${examB}/opus-plan`, S.spec, {});
        const askedJob = Number(ask.json?.job?.id ?? (await q(`SELECT id FROM physio_agent_jobs WHERE exam_id = $1 AND status IN ('queued','running','needs_answers') ORDER BY id DESC LIMIT 1`, [examB]))[0]?.id);
        const ob1 = await maxOutbox();
        const ok1 = await call("POST", `/api/physio/exam-attachments/${a1.json?.attachment?.id}/decide`, S.sup, { decision: "approve" });
        const askedAfter = (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [askedJob]))[0];
        const again = await call("POST", `/api/physio/exam-attachments/${a1.json?.attachment?.id}/decide`, S.sup, { decision: "reject", note: "x" });
        const decided = await outbox("physio_exam_attachment_decided", ob1);
        same("LA.3 **اعتمادُ المشرف العام** يدخله المعاينة (البصمةُ تتغيّر فتُلغى الوظيفةُ القائمة عليها `exam_changed`) ويصل مَن أضافه — والقرارُ مرّةً واحدة",
          [ask.status, ok1.status, ok1.json?.attachment?.status, (await fp()) !== fp0, [askedAfter?.status, askedAfter?.error_code], decided.map((o) => [o.target_user_ids, /اعتُمد/.test(o.text) && /مرفقات التوقيع/.test(o.text)]), again.json?.code],
          [202, 200, "approved", true, ["cancelled", "exam_changed"], [[[SPEC], true]], "already_decided"]);
        await park();
        const fp1 = await fp();
        const a2 = await exUpload(PNG, "image/png", "report", S.spec);
        const noNote = await call("POST", `/api/physio/exam-attachments/${a2.json?.attachment?.id}/decide`, S.admin, { decision: "reject" });
        const ob2 = await maxOutbox();
        const rej = await call("POST", `/api/physio/exam-attachments/${a2.json?.attachment?.id}/decide`, S.admin, { decision: "reject", note: "صورةٌ غير واضحة" });
        const a2row = (await q(`SELECT status, removed_at, document_id FROM physio_exam_attachments WHERE id = $1`, [a2.json?.attachment?.id]))[0];
        same("LA.4 **الرفضُ بسببٍ إلزاميّ**: يُزال من المعاينة ويبقى في المستندات، والبصمةُ كما هي، والسببُ يصل مَن أضافه",
          [noNote.json?.code, rej.json?.attachment?.status, a2row.removed_at != null, (await q(`SELECT count(*)::int AS n FROM documents WHERE id = $1`, [a2row.document_id]))[0].n,
            (await fp()) === fp1, (await outbox("physio_exam_attachment_decided", ob2)).map((o) => /صورةٌ غير واضحة/.test(o.text))],
          ["note_required", "rejected", true, 1, true, [true]]);
        const a3 = await exUpload(PNG, "image/png", "ct", S.admin);
        same("LA.5 **المسؤولُ يضيف معتمَداً** في الحال (والبصمةُ تتغيّر)", [a3.status, a3.json?.attachment?.status, (await fp()) !== fp1], [201, "approved", true]);
        const fp2 = await fp();
        const specRmApproved = await call("POST", `/api/physio/exam-attachments/${a3.json?.attachment?.id}/remove`, S.spec, {});
        const a4 = await exUpload(PNG, "image/png", "xray", S.spec);
        const specRmOwn = await call("POST", `/api/physio/exam-attachments/${a4.json?.attachment?.id}/remove`, S.spec, {});
        const fpAfterOwn = await fp();
        const supRm = await call("POST", `/api/physio/exam-attachments/${a3.json?.attachment?.id}/remove`, S.sup, {});
        same("LA.6 **الإزالة**: الأخصائيُّ لا يزيل المعتمَد ويزيل منتظرَه (بلا أثرٍ على البصمة)، والمشرفُ يزيل المعتمَد فتتغيّر",
          [specRmApproved.status, specRmApproved.json?.code, specRmOwn.status, fpAfterOwn === fp2, supRm.status, (await fp()) !== fp2],
          [403, "remove_forbidden", 200, true, 200, true]);
        const cnt = (await q(`SELECT count(*)::int AS n FROM physio_exam_attachments WHERE exam_id = $1 AND removed_at IS NULL AND status = 'approved'`, [examB]))[0].n;
        same("LA.7 ما يقرؤه Bionic AI الآن: مرفقُ المسوّدة والمعتمَدُ بعد التوقيع وحدهما", [cnt, ((await loadExam(db, examB))!.attachments ?? []).length], [2, 2]);
        //  (المراجعة المستقلّة) — مَن أضافه يصله القرار، والمعتمِدُ يفتح الملفَّ من فرعٍ آخر، والمعاينةُ المُلغاة تُخرج منتظرَها من الطابور.
        same("LA.8 **مَن أضاف منتظراً صار يستلم تنبيهَ القرار** (صفُّ التفضيل يُكتب عند الإضافة)",
          (await q(`SELECT count(*)::int AS n FROM staff_notification_prefs WHERE user_id = $1 AND event_type = 'physio_exam_attachment_decided'`, [SPEC]))[0].n, 1);
        const docA1 = Number((await q(`SELECT document_id FROM physio_exam_attachments WHERE id = $1`, [a1.json?.attachment?.id]))[0].document_id);
        const supFar = sess(SUPFAR, "branch_manager", B2, { canSupervisePhysio: true });
        const fileSup = await fetch(`${BASE}/api/documents/${docA1}/file`, { headers: { "x-test-session": supFar } });
        const fileOther = await fetch(`${BASE}/api/documents/${docA1}/file`, { headers: { "x-test-session": S.other } });
        same("LA.9 **المعتمِدُ يفتح المرفقَ ولو كان المريضُ خارج فروعه**، والأخصائيُّ من فرعٍ آخر لا", [fileSup.status, fileOther.status], [200, 404]);
        const a5 = await exUpload(PNG, "image/png", "ultrasound", S.spec);
        const before5 = (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json?.attachments;
        const cancel = await call("POST", `/api/medical/exams/${examB}/cancel`, S.admin, { reason: "اختبار إلغاء المعاينة" });
        const after5 = (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json?.attachments;
        const q5 = await call("GET", `/api/physio/exam-attachments?view=pending`, S.sup);
        same("LA.10 **المعاينةُ المُلغاة تُخرج منتظرَها من الطابور والشارة**",
          [a5.status, before5, cancel.status, after5, (q5.json?.rows ?? []).some((r: any) => r.id === a5.json?.attachment?.id)], [201, 1, 200, 0, false]);
      }

      //  الحذفُ النهائيّ للمريض يمحو المرفقاتِ ومستنداتِها (CLAUDE.md §٨).
      await storage.deletePatient(pA);
      same("L.7 **الحذفُ النهائيّ** يمحو المرفقاتِ ومستنداتِها ومحتواها",
        [(await q(`SELECT count(*)::int AS n FROM physio_exam_attachments WHERE patient_id = $1`, [pA]))[0].n,
          (await q(`SELECT count(*)::int AS n FROM documents WHERE patient_id = $1`, [pA]))[0].n], [0, 0]);
    }

    console.log("\n── ي. نقاطُ القراءة ──");
    const openList = await call("GET", `/api/physio/exam-drafts/open`, S.spec);
    same("J.1 «المسوّداتُ المفتوحة» في نطاق السائل — وفرعٌ آخر لا يراها",
      [(openList.json?.rows ?? []).some((r: any) => r.draftId === dTgt.id), ((await call("GET", `/api/physio/exam-drafts/open`, S.other)).json?.rows ?? []).some((r: any) => r.draftId === dTgt.id)],
      [true, false]);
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
  await q(`DELETE FROM physio_protocols WHERE code IN ('TEST-DRAFT-LIB', 'TEST-DRAFT-LIB2') OR (origin = 'opus' AND code LIKE 'opus-%')`);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-DRAFT-%'`);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = ANY($1::int[])`, [[B1, B2]]);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type LIKE 'physio_%' AND (exclude_user_id = ANY($1::int[]) OR target_user_ids && $1::int[] OR target_user_ids IS NULL)`, [IDS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[]) OR branch_id = ANY($2::int[])`, [IDS, [B1, B2]]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [[B1, B2]]);
  await q(`DELETE FROM system_settings WHERE setting_key = 'physio_agent_credit_notice_at'`);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
