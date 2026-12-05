// «استعن بـ Bionic AI لكتابة الخطة العلاجية» — مَن يستعمله واعتمادُ المسؤول (§4.hf — ترحيل ٢٠٤). `npm run test:physio-ai-access`
// المفتاحُ لكلّ مستخدم (`can_use_bionic_ai`) وتدقيقُه وجلستُه، وطلبُ الاعتماد ودورتُه (معلَّق · معتمَد · مرفوض · مسحوب · ساقط)، والحارسُ على كلّ بابٍ
// يضع وظيفةً لـ Bionic AI أو يستأنفها، والاعتمادُ لهدفه وحده، والتوقيعُ بالأولى بلا Bionic AI، والثالثةُ بورقة سلامتها وبوّاباتها كما هي،
// والتنبيهاتُ والشارة، والحذفُ الكامل — على النقاط الحقيقية وPostgres محلّي **بنموذجٍ مزيّف** (`setAgentModelForTests`).

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-ai-access-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import Anthropic from "@anthropic-ai/sdk";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import { applyProductionChecks } from "./test_fixtures/production_checks";
import { setAgentModelForTests, type AgentModelCall } from "./physio_agent/model";
import { setRetryDelaysForTests } from "./physio_agent/conversation";
import { runAgentOnce, setAgentTimingForTests } from "./physio_agent/worker";
import { softDeletePatient } from "./patients/trash_store";
import { emptyInitialAssessment } from "@shared/physio_initial_assessment";
import { emptyExamV3, parseExamV2, pickV1, upgradeV1ToV3 } from "@shared/physio_exam_v2";
import { eligibleStaffEvents, REQUESTER_REPLY_EVENTS } from "@shared/staff_notifications";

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

const PORT = Number(process.env.PHYSIO_AI_ACCESS_TEST_PORT) || 7061;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-اعتماد-Bionic-AI";
const B1 = 9971, B2 = 9972;
const ADMIN = 9941, SAL = 9942, SPEC = 9943, FLAG = 9944, OTHER = 9945;
const IDS = [ADMIN, SAL, SPEC, FLAG, OTHER];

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
const finding = () => msg([tu("report_new_finding", { kind: "contraindication", text_ar: "اعتلالٌ عضليّ وإنزيمُ العضلات فوق ٢٠٠٠ — إلى الطبيب", text_en: "myopathy, CK > 2000", source_question_id: null })]);

async function main() {
  console.log("\n── ق. القواعدُ الصرفة ──");
  {
    const v1 = { ...emptyInitialAssessment(), painBest: 2, painWorst: 7, sensation: "intact", plan: ["rom"], surgeryDate: "2026-01-02", sectionANa: false };
    const up = upgradeV1ToV3(v1);
    const parsed = parseExamV2(up, { today: "2026-11-29", diagnosis: "ألم أسفل الظهر" });
    same("Q.1 **الأولى تصير الثالثة بما كتبه الفاحص** (الألمُ والإحساسُ وبندُ الخطّة وتاريخُ العملية) وورقةُ السلامة فارغة — والتطبيعُ يُبقيها",
      [up.form, up.version, up.painWorst, up.surgeryDate, Object.keys(up.redFlags).length, parsed.ok && parsed.value.painWorst, parsed.ok && parsed.value.painBest,
        parsed.ok && parsed.value.surgeryDate, parsed.ok && parsed.value.plan], ["BC-PT-02", 3, 7, "2026-01-02", 0, 7, 2, "2026-01-02", ["rom"]]);
    {
      //  مراجعةُ المرحلة — ما كتبه الفاحصُ في الأولى يملأ ما يقابله في ورقة السلامة، والتناقضُ بينهما يُردّ.
      const ok3 = { ...up, core: { ...up.core } };
      const clashNo = parseExamV2({ ...up, core: { ...up.core, surgery: "no", surgeryDate: null } }, { today: "2026-11-29" });
      const clashDate = parseExamV2({ ...up, core: { ...up.core, surgery: "yes", surgeryDate: "2026-02-02" } }, { today: "2026-11-29" });
      same("Q.1ب **الأولى تملأ الورقة** (تاريخُ العملية ⟵ «نعم» وتاريخُها، وأسوأُ الألم ⟵ الأسوأُ في الأسبوع) **والتناقضُ يُردّ** («لا عملية» أو تاريخٌ آخر)",
        [ok3.core.surgery, ok3.core.surgeryDate, ok3.core.painWorstWeek, clashNo.ok ? "ok" : clashNo.missing[0], clashDate.ok ? "ok" : clashDate.missing[0],
          upgradeV1ToV3(emptyInitialAssessment()).core.surgery ?? null],
        ["yes", "2026-01-02", 7, "core.surgery", "core.surgeryDate", null]);
    }
    const back = pickV1({ ...up, core: { group: "lumbar" }, redFlags: { cauda_equina: "no" } });
    same("Q.2 **وإغلاقُ القسم قبل أيّ وظيفة يعيد الأولى بخاناتها وحدها** (بلا ورقة السلامة)",
      [back.form, (back as any).version, back.painWorst, "core" in back, "redFlags" in back], ["BC-PT-01", 1, 7, false, false]);
    same("Q.3 **«طلبُ استعمال Bionic AI» للمسؤول العام والمشرف العام** (قرارُ المالك ٢٠٢٦-١٢-٠١ — لا الأخصائيّ ولا مديرُ الفرع وحده)، **وقرارُه ردٌّ موجَّه لصاحبه**",
      [eligibleStaffEvents({ role: "admin" } as any).includes("physio_ai_access_pending"),
        eligibleStaffEvents({ role: "branch_manager", canSupervisePhysio: true } as any).includes("physio_ai_access_pending"),
        eligibleStaffEvents({ role: "branch_manager" } as any).includes("physio_ai_access_pending"),
        eligibleStaffEvents({ role: "physio_specialist" } as any).includes("physio_ai_access_pending"),
        eligibleStaffEvents({ role: "physio_specialist" } as any).includes("physio_ai_access_decided"), REQUESTER_REPLY_EVENTS.includes("physio_ai_access_decided")],
      [true, true, false, false, true, true]);
  }

  await applyProductionChecks(pool);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع اعتماد Bionic AI'), ($2, 'فرع آخر لاعتماد Bionic AI')`, [B1, B2]);
  const users: [number, string, number, Record<string, unknown>][] = [[ADMIN, "admin", B1, {}], [SAL, "branch_manager", B1, { can_supervise_physio: true }],
    [SPEC, "physio_specialist", B1, {}], [FLAG, "physio_specialist", B1, { can_use_bionic_ai: true }], [OTHER, "physio_specialist", B2, {}]];
  for (const [id, role, b, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `aiacc-${id}`, `مستخدم ${id}`, role, b, JSON.stringify([b])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  for (const u of IDS) for (const ev of ["physio_ai_access_pending", "physio_ai_access_decided", "physio_opus_plan_ready", "physio_opus_questions"]) {
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [u, ev]);
  }
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "exercise", "tecar"]) {
    for (const b of [B1, B2]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], b]);
  }
  const EX1 = Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status) VALUES ('TEST-AIACC-A', 'أ', 'A', 'strength', 'lumbar', 'approved') RETURNING id`))[0].id);
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ('TEST-AIACC-LIB', 'بروتوكول الاعتماد', 'Access test protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50) RETURNING id`))[0].id);
  await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [P, devId.electro]);
  {
    const ph = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'مرحلة', 'Phase', 1, 12) RETURNING id`, [P]))[0].id);
    await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, 0, 2, 10)`, [ph, EX1]);
  }
  await q(`UPDATE physio_protocols SET updated_at = now() - interval '1 day' WHERE id = $1`, [P]);
  const sess = (id: number, role: string, b = B1, perms: Record<string, unknown> = {}) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: b,
    accessibleBranches: [b], isAdmin: role === "admin", permissions: { canViewPatients: true, ...perms } });
  //  الجلسةُ تُقرأ حيّاً من الصفّ في كلّ طلب — فالمفتاحُ في الرأس لا يمنح شيئاً (`canUseBionicAi` هنا مزوَّرٌ عمداً لمن لا يحمله في القاعدة).
  const S = { admin: sess(ADMIN, "admin"), sal: sess(SAL, "branch_manager", B1, { canSupervisePhysio: true, canUseBionicAi: true }),
    spec: sess(SPEC, "physio_specialist", B1, { canUseBionicAi: true }), flag: sess(FLAG, "physio_specialist"), other: sess(OTHER, "physio_specialist", B2) };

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
      [`${name} ${MARK}`, `0773${String(4000000 + seq * 7919).slice(0, 7)}`, MARK, branch]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  const DX = "ألمٌ في أسفل الظهر منذ سنة، يسوء بالجلوس";
  const v1a = () => ({ ...emptyInitialAssessment(), painBest: 2, painWorst: 6, sensation: "intact" });
  const v3a = (over: Parameters<typeof minimalExamV3>[0] = {}) => ({ ...minimalExamV3({ core: { weightKg: 80 }, ...over }), painWorst: 6, sensation: "intact" });
  const form = (over: Record<string, unknown> = {}) => ({ caseType: "physiotherapy", chiefComplaint: "ألم في الظهر", clinicalFindings: "تحدّد الانثناء", plan: "", notes: "",
    diagnosis: DX, prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment: v3a(), ...over });
  const jobsOf = async (pid: number) => q(`SELECT * FROM physio_agent_jobs WHERE patient_id = $1 ORDER BY id`, [pid]);
  const reqsOf = async (pid: number) => q(`SELECT * FROM physio_ai_access_requests WHERE patient_id = $1 ORDER BY id`, [pid]);
  const maxOutbox = async () => Number((await q(`SELECT COALESCE(max(id),0) AS m FROM staff_notification_outbox`))[0].m);
  const outbox = async (event: string, since: number) => q(`SELECT target_user_ids, exclude_user_id, text, link_path FROM staff_notification_outbox WHERE event_type = $1 AND id > $2 ORDER BY id`, [event, since]);
  async function openDraft(pid: number, payload: Record<string, unknown> = form(), s = S.spec) {
    const r = await call("POST", `/api/physio/patients/${pid}/exam-draft`, s, { payload });
    if (r.status !== 201) throw new Error(`draft create ${r.status} ${JSON.stringify(r.json)}`);
    return { id: Number(r.json.draft.id), version: Number(r.json.draft.version) };
  }
  const signFrom = (pid: number, d: { id: number; version: number }, payload: Record<string, unknown>, s = S.spec) =>
    call("POST", `/api/medical/patients/${pid}/exams`, s, { ...payload, idempotencyKey: randomUUID(), draftId: d.id, draftVersion: d.version });
  const ask = (draftId: number, s = S.spec, baseVersion = 1) => call("POST", `/api/physio/exam-drafts/${draftId}/opus`, s, { baseVersion });
  const requestFor = (body: Record<string, unknown>, s = S.spec) => call("POST", `/api/physio/ai-access/requests`, s, body);
  const decide = (id: number, decision: string, s = S.admin, note?: string) => call("POST", `/api/physio/ai-access/requests/${id}/decide`, s, { decision, note });
  const libPlan = () => ({ mode: "library", protocol_id: P, track: { name_ar: "المسار", name_en: "Main", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [], phases: [],
    devices: [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null, program: null, fallback: [], evidence: null, reason_ar: "تحفيز", reason_en: "why" }],
    removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null, precautions_ar: "احتياط", precautions_en: null, stop_rules_ar: "توقّف إذا", stop_rules_en: null,
    home_program_ar: "برنامج", home_program_en: null, measures: [], goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [],
    sources: [{ title: "NICE", url: NICE, org: "NICE", year: 2016, used_for: "x" }] });
  const park = async () => q(`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = 'cancelled_by_user', error = 'تنظيف', finished_at = now(), locked_by = NULL, locked_at = NULL
      WHERE status IN ('queued','needs_answers','running') AND patient_id IN (SELECT id FROM patients WHERE referral_sub_source = $1)`, [MARK]);

  try {
    console.log("\n── م. الترحيل ٢٠٤ ──");
    const { sql: m204 } = await import("./migrations/204_bionic_ai_access");
    let rerun = ""; try { await pool.query(m204); await pool.query(m204); } catch (e: any) { rerun = String(e?.message ?? e); }
    same("M.1 **إعادةُ الترحيل مرّتين لا تفعل شيئاً**، والقيودُ الثلاثة والفهارسُ مكتوبة، والمفتاحُ `false` افتراضاً",
      [rerun, (await q(`SELECT conname FROM pg_constraint WHERE conname LIKE 'ck_paar_%' ORDER BY 1`)).map((r) => r.conname),
        (await q(`SELECT indexname FROM pg_indexes WHERE indexname IN ('uq_paar_pending_draft','uq_paar_pending_exam','ix_paar_status','ix_paar_patient')`)).length,
        (await q(`SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name = 'system_users' AND column_name = 'can_use_bionic_ai'`))[0]],
      ["", ["ck_paar_decided", "ck_paar_status", "ck_paar_target"], 4, { column_default: "false", is_nullable: "NO" }]);
    {
      const pm = await patient("قيود");
      const dm = await openDraft(pm, form(), S.flag);
      const rejects = async (t: string, p: any[]) => { try { await q(t, p); return "ok"; } catch (e: any) { return String(e?.constraint ?? e?.code ?? e); } };
      const ins = (cols: string, vals: string, p: any[]) => rejects(`INSERT INTO physio_ai_access_requests (patient_id, requested_by, requested_by_name${cols}) VALUES ($1, $2, 'x'${vals})`, p);
      same("M.2 **القيودُ تردّ**: بلا هدف، وبهدفين، وحالٌ غريب، ومعتمَدٌ بلا قرار — **وطلبٌ معلَّقٌ ثانٍ للمسوّدة نفسِها**",
        [await ins("", "", [pm, SPEC]), await ins(", draft_id, exam_id", ", $3, 1", [pm, SPEC, dm.id]), await ins(", draft_id, status", ", $3, 'lost'", [pm, SPEC, dm.id]),
          await ins(", draft_id, status", ", $3, 'approved'", [pm, SPEC, dm.id]), await ins(", draft_id", ", $3", [pm, SPEC, dm.id]), await ins(", draft_id", ", $3", [pm, SPEC, dm.id])],
        ["ck_paar_target", "ck_paar_target", "ck_paar_status", "ck_paar_decided", "ok", "uq_paar_pending_draft"]);
      await q(`DELETE FROM physio_ai_access_requests WHERE patient_id = $1`, [pm]);
    }

    console.log("\n── ف. المفتاحُ لكلّ مستخدم ──");
    {
      const before = (await q(`SELECT max(id) AS m FROM audit_log`))[0].m ?? 0;
      const on = await call("PATCH", `/api/admin/users/${SPEC}`, S.admin, { canUseBionicAi: true });
      const byNonAdmin = await call("PATCH", `/api/admin/users/${SPEC}`, S.sal, { canUseBionicAi: true });
      const au = (await q(`SELECT old_values, new_values FROM audit_log WHERE entity_type = 'system_user' AND entity_id = $1 AND id > $2 ORDER BY id DESC LIMIT 1`, [String(SPEC), before]))[0];
      const pF = await patient("مفتاح");
      const g1 = await call("GET", `/api/physio/patients/${pF}/exam-draft`, S.spec);
      const off = await call("PATCH", `/api/admin/users/${SPEC}`, S.admin, { canUseBionicAi: false });
      const g2 = await call("GET", `/api/physio/patients/${pF}/exam-draft`, S.spec);
      const ov = typeof au?.old_values === "string" ? JSON.parse(au.old_values) : au?.old_values;
      const nv = typeof au?.new_values === "string" ? JSON.parse(au.new_values) : au?.new_values;
      same("F.1 **المسؤولُ يشعل «استخدام Bionic AI بلا اعتماد» ويطفئه** وغيرُه ٤٠٣، **وسطرُ التدقيق بالقديم والجديد**، والجلسةُ تتبعه من الطلب التالي",
        [on.status, on.json?.canUseBionicAi, byNonAdmin.status, ov?.canUseBionicAi, nv?.canUseBionicAi, g1.json?.aiAccess?.verdict, off.status, g2.json?.aiAccess?.verdict],
        [200, true, 403, false, true, "direct", 200, "needs_approval"]);
      same("F.2 **والمفتاحُ في رأس الجلسة لا يمنح شيئاً** — القاعدةُ تحكم (السائلُ يحمل `canUseBionicAi` مزوَّراً)",
        [(await call("GET", `/api/physio/patients/${pF}/exam-draft`, S.sal)).json?.aiAccess?.verdict, (await call("GET", `/api/physio/patients/${pF}/exam-draft`, S.admin)).json?.aiAccess?.verdict,
          (await call("GET", `/api/physio/patients/${pF}/exam-draft`, S.flag)).json?.aiAccess?.verdict], ["needs_approval", "direct", "direct"]);
    }

    console.log("\n── أ. طلبُ الاعتماد واعتمادُه ──");
    const pA = await patient("طلب");
    const dA = await openDraft(pA);
    const outA = await maxOutbox();
    const denied = await ask(dA.id);
    same("A.1 **الأخصائيُّ بلا مفتاح ⟵ ٤٠٣ `ai_approval_required`** بنصٍّ عربيّ ولا وظيفة",
      [denied.status, denied.json?.code, denied.json?.verdict, /اعتمادَ المسؤول/.test(denied.json?.error ?? ""), (await jobsOf(pA)).length], [403, "ai_approval_required", "needs_approval", true, 0]);
    const r1 = await requestFor({ draftId: dA.id, note: "حالةٌ معقّدة" });
    const dup = await requestFor({ draftId: dA.id });
    const byExamId = await requestFor({ draftId: dA.id, examId: 1 });
    const pend = await ask(dA.id);
    const pendOut = await outbox("physio_ai_access_pending", outA);
    same("A.2 **«اطلب الاعتماد» ⟵ ٢٠١ معلَّق**، والثاني ٤٠٩ `ai_access_pending_exists`، وبهدفين ٤٠٠، و«اطلب» أثناءه ٤٠٣ «بانتظار اعتماد المسؤول»، **وتلغرامُ المسؤول بالمريض والطالب وملاحظته**",
      [r1.status, r1.json?.request?.status, dup.status, dup.json?.code, byExamId.status, pend.status, pend.json?.verdict, pendOut.length, pendOut[0]?.link_path,
        /طلبُ استعمال Bionic AI/.test(pendOut[0]?.text ?? "") && /حالةٌ معقّدة/.test(pendOut[0]?.text ?? "") && /طلب/.test(pendOut[0]?.text ?? "")],
      [201, "pending", 409, "ai_access_pending_exists", 400, 403, "pending", 1, "/physio/approvals?tab=aiaccess", true]);
    const reqA = Number(r1.json?.request?.id);
    const otherDecide = await decide(reqA, "approve", S.other);
    const list = await call("GET", `/api/physio/ai-access/requests`, S.admin);
    const salList = await call("GET", `/api/physio/ai-access/requests`, S.sal);
    const otherList = await call("GET", `/api/physio/ai-access/requests`, S.other);
    const cntAdmin = await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.admin);
    const cntSal = await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sal);
    const salVerdict = await call("GET", `/api/physio/ai-access?draftId=${dA.id}`, S.sal);
    same("A.3 **القرارُ للمسؤول والمشرف العام** (قرارُ المالك ٢٠٢٦-١٢-٠١) — الأخصائيُّ ٤٠٣ `ai_access_admin_only` وقائمتُه ٤٠٣، **وقائمةُ سليم وشارتُه تعدّانه** و`canDecide` له",
      [otherDecide.status, otherDecide.json?.code, list.json?.rows?.some((r: any) => r.id === reqA && r.patientId === pA && r.note === "حالةٌ معقّدة"), salList.status,
        salList.json?.rows?.some((r: any) => r.id === reqA && r.mine === false), otherList.status,
        cntAdmin.json?.aiAccess >= 1, cntAdmin.json?.count >= cntAdmin.json?.aiAccess, cntSal.json?.aiAccess === cntAdmin.json?.aiAccess, cntSal.json?.count === cntAdmin.json?.count,
        salVerdict.json?.canDecide],
      [403, "ai_access_admin_only", true, 200, true, 403, true, true, true, true, true]);
    const outB = await maxOutbox();
    const ok = await decide(reqA, "approve", S.sal);
    const again = await decide(reqA, "reject");
    const decOut = await outbox("physio_ai_access_decided", outB);
    const auditA = (await q(`SELECT notes FROM audit_log WHERE entity_type = 'physio_ai_access_request' AND entity_id = $1 AND action = 'approve'`, [String(reqA)]))[0];
    same("A.4 **المشرفُ العام يعتمد ⟵ «معتمَد»** ومرّةً واحدة (الثاني ٤٠٩)، **وتلغرامُ القرار لطالبه وحده**، وسطرُ التدقيق باسم «المشرف العام»",
      [ok.status, ok.json?.request?.status, ok.json?.request?.decidedByName, again.status, again.json?.code, decOut.map((o) => o.target_user_ids), /اعتمد المشرفُ العام/.test(auditA?.notes ?? "")],
      [200, "approved", `مستخدم ${SAL}`, 409, "ai_access_not_pending", [[SPEC]], true]);
    {
      //  المشرفُ يعتمد طلبَه هو أيضاً (قرارُ المالك ٢٠٢٦-١٢-٠١ «سليم مثلي») — في القاعدة بلا «استخدام Bionic AI بلا اعتماد» (F.2) فيطلب ثمّ يعتمد.
      const pS = await patient("طلب المشرف");
      const dS = await openDraft(pS);
      const rS = await requestFor({ draftId: dS.id }, S.sal);
      const rSId = Number(rS.json?.request?.id);
      const mineRow = (await call("GET", `/api/physio/ai-access/requests`, S.sal)).json?.rows?.find((r: any) => r.id === rSId);
      const self = await decide(rSId, "approve", S.sal);
      const after = await call("GET", `/api/physio/ai-access?draftId=${dS.id}`, S.sal);
      same("A.4ب **المشرفُ يعتمد طلبَه هو** (لا ينتظر المسؤول) ⟵ «معتمَد» ويُفتح له Bionic AI لهذه المسوّدة",
        [rS.status, mineRow?.mine, self.status, self.json?.request?.status, after.json?.verdict], [201, true, 200, "approved", "approved"]);
    }
    {
      //  ترحيلُ ٢١٣ — يفعّل التنبيهَ لمن يعتمد اليوم من المشرفين العامّين، ويتكرّر بلا أثر.
      const { sql: m213 } = await import("./migrations/213_ai_access_supervisor");
      await q(`DELETE FROM staff_notification_prefs WHERE event_type = 'physio_ai_access_pending' AND user_id = ANY($1::int[])`, [[SAL, SPEC]]);
      await q(m213); await q(m213);
      const got = (await q(`SELECT user_id FROM staff_notification_prefs WHERE event_type = 'physio_ai_access_pending' AND user_id = ANY($1::int[]) ORDER BY user_id`, [[SAL, SPEC]])).map((r: any) => Number(r.user_id));
      same("A.4ج **ترحيلُ ٢١٣ يفعّل «طلبُ استعمال Bionic AI» للمشرف العام وحده** (لا الأخصائيّ) ومتكرّرٌ بلا أثر", got, [SAL]);
    }
    resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
    const run = await ask(dA.id);
    const consumed = (await reqsOf(pA))[0]?.consumed_at;
    const acc = await call("GET", `/api/physio/ai-access?draftId=${dA.id}`, S.spec);
    const draftView = await call("GET", `/api/physio/patients/${pA}/exam-draft`, S.spec);
    const jobA = (await jobsOf(pA))[0];
    same("A.5 **بعد الاعتماد يعمل الزرّ للأخصائيّ نفسِه** ⟵ وظيفةٌ على مسوّدته بإذنه (`ai_auth_request_id`)، و`consumed_at` يُختم — **والاعتمادُ لاستعمالٍ واحد**: الحكمُ بعده «يحتاج اعتماداً» ووظيفتُه تكمل (`continues`)",
      [run.status, run.json?.job?.draftId, Boolean(consumed), Number(jobA?.ai_auth_request_id), Number(jobA?.ai_auth_user_id), acc.json?.verdict, draftView.json?.aiAccess?.continues],
      [202, dA.id, true, reqA, SPEC, "needs_approval", true]);
    await runAgentOnce({ skipReconcile: true });
    {
      //  **الاعتمادُ يتبع المسوّدةَ إلى معاينتها**: بطاقةُ المعاينة الموقّعة منها تعرف أنه معتمَد.
      const verD = Number((await q(`SELECT version FROM physio_exam_drafts WHERE id = $1`, [dA.id]))[0].version);
      const sA = await signFrom(pA, { id: dA.id, version: verD }, form());
      const card = await call("GET", `/api/physio/exams/${sA.json?.id}/opus-job`, S.spec);
      const adopted = (await jobsOf(pA)).find((j) => Number(j.exam_id) === Number(sA.json?.id));
      same("A.6 **وُقّعت بالثالثة ⟵ «بمساعدة Bionic AI»**، **ووظيفةُ المعاينة الموقّعة ترث إذنَ وظيفة المسوّدة** (الطلبُ نفسُه — تتمّةٌ لا استعمالٌ ثانٍ)، **والاعتمادُ المستعمَل لا يفتح البطاقة لتشغيلٍ جديد**",
        //  §4.iw — مسوّدةٌ بلا مجموعة لا تُسأل: خطّتُها تُكتب فتتبنّاها المعاينةُ الموقّعة (`draft_adopted`) — والإذنُ نفسُه.
        [sA.status, sA.json?.aiAssisted, adopted?.trigger, Number(adopted?.ai_auth_request_id), card.json?.aiAccess?.verdict], [200, true, "draft_adopted", reqA, "needs_approval"]);
    }
    await park();

    console.log("\n── ر. الرفضُ والطلبُ ثانيةً ──");
    const pR = await patient("رفض");
    const dR = await openDraft(pR);
    const rr = await requestFor({ draftId: dR.id });
    const outR = await maxOutbox();
    const rej = await decide(Number(rr.json?.request?.id), "reject", S.admin, "اكتب المعاينة كاملةً أوّلاً");
    const afterRej = await ask(dR.id);
    const accR = await call("GET", `/api/physio/ai-access?draftId=${dR.id}`, S.spec);
    const rr2 = await requestFor({ draftId: dR.id });
    same("R.1 **الرفضُ بملاحظة** ⟵ الزرُّ ٤٠٣ بالحكم «مرفوض» والملاحظةُ في النصّ وفي الحال، وتلغرامُ الطالب بها — **ويطلب ثانيةً فيُعلَّق**",
      [rej.status, rej.json?.request?.status, afterRej.status, afterRej.json?.verdict, /اكتب المعاينة كاملةً أوّلاً/.test(afterRej.json?.error ?? ""), accR.json?.request?.decisionNote,
        (await outbox("physio_ai_access_decided", outR)).map((o) => [o.target_user_ids, /اكتب المعاينة كاملةً أوّلاً/.test(o.text)]), rr2.status, rr2.json?.request?.status],
      [200, "rejected", 403, "rejected", true, "اكتب المعاينة كاملةً أوّلاً", [[[SPEC], true]], 201, "pending"]);
    const wOther = await call("POST", `/api/physio/ai-access/requests/${rr2.json?.request?.id}/withdraw`, S.flag, {});
    const w = await call("POST", `/api/physio/ai-access/requests/${rr2.json?.request?.id}/withdraw`, S.spec, {});
    same("R.2 **«سحب الطلب» لطالبه** (غيرُه ٤٠٣) ⟵ «مسحوب» والحكمُ «يحتاج اعتماداً»",
      [wOther.status, w.status, w.json?.request?.status, (await call("GET", `/api/physio/ai-access?draftId=${dR.id}`, S.spec)).json?.verdict], [403, 200, "withdrawn", "needs_approval"]);

    console.log("\n── ن. الاعتمادُ لهدفه وحده ──");
    {
      const pS1 = await patient("نطاق أوّل"), pS2 = await patient("نطاق ثانٍ");
      const d1 = await openDraft(pS1), d2 = await openDraft(pS2);
      const r = await requestFor({ draftId: d1.id });
      await decide(Number(r.json?.request?.id), "approve");
      const other = await ask(d2.id);
      //  مسوّدةٌ جديدة للمريض نفسِه بعد التجاهل لا ترث اعتمادَ القديمة.
      await call("POST", `/api/physio/exam-drafts/${d1.id}/discard`, S.spec, {});
      const d1b = await openDraft(pS1);
      const fresh = await ask(d1b.id);
      //  صفٌّ معتمَدٌ مصنوعٌ باليد يشير إلى مسوّدةٍ بمريضٍ غير مريضها لا يُقرأ.
      await q(`INSERT INTO physio_ai_access_requests (patient_id, draft_id, requested_by, requested_by_name, status, decided_by, decided_at)
        VALUES ($1, $2, $3, 'x', 'approved', $4, now())`, [pS1, d2.id, SPEC, ADMIN]);
      const forged = await ask(d2.id);
      same("S.1 **لا منحةَ دائمة**: مسوّدةُ مريضٍ آخر ٤٠٣، ومسوّدةٌ جديدة للمريض نفسِه بعد التجاهل ٤٠٣، **وصفٌّ معتمَدٌ بمريضٍ غير مريض المسوّدة لا يفتحها**",
        [other.status, fresh.status, forged.status, forged.json?.code], [403, 403, 403, "ai_approval_required"]);
      same("S.2 **والمسوّدةُ المتجاهَلة أسقطت ما عليها — والمعتمَدَ الذي لم يُستعمل** (والصفُّ المصنوع باليد لمريضٍ آخر باقٍ بلا أثر)",
        (await reqsOf(pS1)).map((x) => [x.status, x.lapse_reason]), [["lapsed", "draft_discarded"], ["approved", null]]);
    }
    await park();

    console.log("\n── د. المباشرون، والحارسُ على كلّ باب ──");
    const pD = await patient("مباشر");
    const dD = await openDraft(pD, form(), S.spec);
    resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
    const adminRun = await ask(dD.id, S.admin);
    same("D.1 **المسؤولُ مباشرةً** على مسوّدة الأخصائيّ ⟵ ٢٠٢ بلا طلب", [adminRun.status, (await reqsOf(pD)).length], [202, 0]);
    await park();
    const pFl = await patient("حامل المفتاح");
    const dFl = await openDraft(pFl, form(), S.flag);
    const flagRun = await ask(dFl.id, S.flag);
    same("D.2 **وحاملُ المفتاح مباشرةً** ⟵ ٢٠٢ بلا طلب", [flagRun.status, (await reqsOf(pFl)).length], [202, 0]);
    await park();
    //  معاينةٌ موقّعة بالثالثة وخطّةُ Bionic AI منتظرة (بيد المسؤول) — ثمّ سليم بلا مفتاح على الأبواب السبعة.
    const pG = await patient("الأبواب");
    //  (الثانيةُ الكاملة من صفحةٍ قديمة — مجموعتُها مؤكَّدة فيكتب الوكيلُ خطّتَه بلا سؤال.)
    const sG = await call("POST", `/api/medical/patients/${pG}/exams`, S.flag, { ...form({ diagnosis: "ألم أسفل الظهر المزمن", assessment: completeExamV2() }), idempotencyKey: randomUUID() });
    resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
    const adminPlan = await call("POST", `/api/physio/exams/${sG.json?.id}/opus-plan`, S.admin, {});
    await runAgentOnce({ skipReconcile: true });
    const planG = (await q(`SELECT id FROM physio_plans WHERE patient_id = $1 AND origin = 'opus'`, [pG]))[0];
    const jobG = (await jobsOf(pG))[0];
    const dG = await openDraft(await patient("أبواب المسوّدة"), form(), S.sal);
    const paths = [
      await ask(dG.id, S.sal),
      await call("POST", `/api/physio/exam-drafts/${dG.id}/opus/continue`, S.sal, { baseVersion: 1, answers: [] }),
      await call("POST", `/api/physio/exams/${sG.json?.id}/opus-plan`, S.sal, {}),
      await call("POST", `/api/physio/opus-jobs/${jobG?.id}/answers`, S.sal, { answers: [] }),
      await call("POST", `/api/physio/plans/${planG?.id}/opus-return`, S.sal, { note: "أعِد الكتابة" }),
      //  «عدّل» على خطّةٍ معتمَدة — نسخةٌ معتمَدة من الخطّة نفسِها بلا مرورٍ بالاعتماد (الحارسُ قبل قواعد التعديل).
      await (async () => {
        const planA = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, protocol_id, title_ar, status, origin, source_exam_id, created_by)
          SELECT patient_id, branch_id, protocol_id, title_ar, 'approved', 'opus', source_exam_id, created_by FROM physio_plans WHERE id = $1 RETURNING id`, [planG?.id]))[0].id);
        const r = await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sal, { request: "عدّل", baseVersion: 1 });
        await q(`DELETE FROM physio_plans WHERE id = $1`, [planA]);
        return r;
      })(),
      await call("POST", `/api/patients/${pG}/physio-plans/suggest`, S.sal, {}),
    ];
    check(adminPlan.status === 202 && Boolean(planG), "D.3أ (الإعداد: خطّةُ Bionic AI منتظرة بيد المسؤول)", JSON.stringify(adminPlan.json));
    same("D.3 **سليم بلا مفتاح ⟵ ٤٠٣ `ai_approval_required` على الأبواب السبعة** (المسوّدة · «أكمل» · بطاقةُ المعاينة · الأجوبة · «أعِده» · «عدّل» · «اقترح خطّة»)",
      paths.map((r) => [r.status, r.json?.code]), Array(7).fill([403, "ai_approval_required"]));
    same("D.4 **ولا وظيفةَ ولا نداءَ وُضع من أيّ باب**", [(await jobsOf(pG)).length, calls.length > 0], [1, true]);
    {
      const r = await requestFor({ examId: sG.json?.id }, S.sal);
      await decide(Number(r.json?.request?.id), "approve");
      const salReturn = await call("POST", `/api/physio/plans/${planG?.id}/opus-return`, S.sal, { note: "أعِد الكتابة" });
      same("D.5 **واعتمادُ المسؤول لمعاينة الخطّة يفتح «أعِده إلى Bionic AI» لسليم** (يتجاوز الحارسَ إلى قواعد الإعادة)", [salReturn.status !== 403, salReturn.json?.code !== "ai_approval_required"], [true, true]);
      const evalSal = await call("POST", `/api/physio/exams/${sG.json?.id}/eval`, S.sal, {});
      same("D.6 **والتجربةُ للمسؤول وحده** كما كانت (ولو اعتُمد الطلب)", [evalSal.status, evalSal.json?.code], [403, "admin_only"]);
    }
    await park();

    console.log("\n── ل. سقوطُ المعلَّق ──");
    {
      const pending = async (pid: number, d: { id: number }) => Number((await requestFor({ draftId: d.id })).json?.request?.id);
      const pL1 = await patient("سقوط التجاهل"); const dL1 = await openDraft(pL1); const rL1 = await pending(pL1, dL1);
      await call("POST", `/api/physio/exam-drafts/${dL1.id}/discard`, S.spec, {});
      const pL2 = await patient("سقوط الأولى"); const dL2 = await openDraft(pL2, form({ assessment: v1a() })); await pending(pL2, dL2);
      const sL2 = await signFrom(pL2, dL2, form({ assessment: v1a() }));
      const pL3 = await patient("سقوط السلّة"); const dL3 = await openDraft(pL3); await pending(pL3, dL3);
      await softDeletePatient({ patientId: pL3, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
      const pL4 = await patient("سقوط الدمج المصدر"), pL4t = await patient("سقوط الدمج الهدف"); const dL4 = await openDraft(pL4); await pending(pL4, dL4);
      const merged = await (async () => { try { await storage.mergePatients(pL4, pL4t); return "ok"; } catch (e: any) { return String(e?.message ?? e); } })();
      const pL5 = await patient("سقوط الإلغاء");
      const sL5 = await call("POST", `/api/medical/patients/${pL5}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() });
      await requestFor({ examId: sL5.json?.id });
      const cancel = await call("POST", `/api/medical/exams/${sL5.json?.id}/cancel`, S.admin, { reason: "معاينةٌ كُتبت لمريضٍ آخر خطأً" });
      const st = async (pid: number) => (await reqsOf(pid)).map((x) => [x.status, x.lapse_reason]);
      same("L.1 **المعلَّقُ يسقط بسببه**: التجاهلُ · التوقيعُ بالأولى بلا Bionic AI · السلّة · الدمج (وينتقل إلى الهدف تاريخاً) · إلغاءُ المعاينة",
        [await st(pL1), [sL2.status, sL2.json?.aiAssisted], await st(pL2), await st(pL3), merged, await st(pL4t), cancel.status, await st(pL5)],
        [[["lapsed", "draft_discarded"]], [200, false], [["lapsed", "signed_without_ai"]], [["lapsed", "patient_deleted"]], "ok", [["lapsed", "patient_merged"]], 200,
          [["lapsed", "exam_cancelled"]]]);
      same("L.2 **والقرارُ على الساقط ٤٠٩**", [(await decide(rL1, "approve")).json?.code], ["ai_access_not_pending"]);
      //  هدفٌ مات ولم يُسقَط طلبُه (طريقٌ لم يمرّ بالخطّاف) ⟵ القرارُ يُسقطه بنفسه.
      const pL6 = await patient("هدف ميت"); const dL6 = await openDraft(pL6); const rL6 = await pending(pL6, dL6);
      await q(`UPDATE physio_exam_drafts SET status = 'discarded', close_reason = 'discarded', closed_at = now() WHERE id = $1`, [dL6.id]);
      const dead = await decide(rL6, "approve");
      same("L.3 **وهدفٌ ميت عند القرار ⟵ يسقط الطلبُ و٤٠٩ `ai_access_lapsed`** (لا اعتمادَ لمسوّدةٍ لم تعد)", [dead.status, dead.json?.code, await st(pL6)],
        [409, "ai_access_lapsed", [["lapsed", "draft_discarded"]]]);
    }

    {
      //  طلبٌ على **معاينة** (لا مسوّدة) — السلّةُ تُسقطه بخطّاف المريض نفسِه (`onPatientGoneTx`)، لا بإغلاق المسوّدات.
      const pL7 = await patient("سقوط سلّة المعاينة");
      const sL7 = await call("POST", `/api/medical/patients/${pL7}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() });
      await requestFor({ examId: sL7.json?.id });
      await softDeletePatient({ patientId: pL7, reason: "انتهى سيناريو الاختبار", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
      same("L.4 **وطلبُ المعاينة يسقط بالسلّة** (`patient_deleted`)", (await reqsOf(pL7)).map((x) => [x.status, x.lapse_reason]), [["lapsed", "patient_deleted"]]);
    }

    console.log("\n── أ٢. معاينةٌ أحدث بلا Bionic AI تُقدِم ما قبلها ──");
    {
      const pN = await patient("الأحدث بالأولى");
      const sN = await call("POST", `/api/medical/patients/${pN}/exams`, S.flag, { ...form({ diagnosis: "ألم أسفل الظهر المزمن", assessment: completeExamV2() }), idempotencyKey: randomUUID() });
      const jN = await call("POST", `/api/physio/exams/${sN.json?.id}/opus-plan`, S.admin, {});
      const v1N = await call("POST", `/api/medical/patients/${pN}/exams`, S.spec, { ...form({ assessment: v1a() }), idempotencyKey: randomUUID() });
      let job: any = null;
      for (let i = 0; i < 60; i++) { job = (await jobsOf(pN))[0]; if (job?.status === "cancelled") break; await new Promise((r) => setTimeout(r, 50)); }
      const again = await call("POST", `/api/physio/exams/${sN.json?.id}/opus-plan`, S.admin, {});
      same("N.1 **وُقّعت بعدها معاينةٌ بالأولى ⟵ وظيفةُ القديمة تُلغى** (`superseded_by_newer_exam`) **ولا تُطلب عليها ثانيةً** (`not_newest`)",
        [jN.status, v1N.status, job?.status, job?.cancel_reason ?? job?.error_code, again.status, again.json?.code], [202, 200, "cancelled", "superseded_by_newer_exam", 409, "not_newest"]);
    }

    console.log("\n── و. التوقيعُ: الأولى بلا Bionic AI، والثالثةُ بإلزامها ──");
    {
      const pV = await patient("الأولى");
      const v1 = await call("POST", `/api/medical/patients/${pV}/exams`, S.spec, { ...form({ assessment: { ...emptyInitialAssessment(), painWorst: 5 } }), idempotencyKey: randomUUID() });
      const row = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [v1.json?.id ?? 0]))[0];
      same("V.1 **الأولى بخاناتٍ ناقصة ⟵ تُوقَّع** `BC-PT-01` و«لم يستخدم المساعد الذكي» وما كُتب محفوظ", [v1.status, row?.assessment?.form, row?.assessment?.aiAssisted, row?.assessment?.painWorst],
        [200, "BC-PT-01", false, 5]);
      const card = await call("POST", `/api/physio/exams/${v1.json?.id}/opus-plan`, S.admin, {});
      same("V.2 **وبطاقةُ معاينةٍ بالأولى لا تكتب عليها** (لا ورقة سلامة) — ولو للمسؤول", [card.status, card.json?.code], [409, "not_v2"]);
      const pW = await patient("الأولى بعد وظيفة");
      const dW = await openDraft(pW, form(), S.flag);
      await ask(dW.id, S.flag);
      const v1After = await signFrom(pW, dW, form({ assessment: v1a() }), S.flag);
      same("V.3 **مسوّدةٌ عمل عليها Bionic AI لا تُوقَّع بالأولى** ⟵ ٤٠٩ `draft_ai_changed` ولا معاينة",
        [v1After.status, v1After.json?.code, (await q(`SELECT count(*)::int n FROM medical_exams WHERE patient_id = $1`, [pW]))[0].n], [409, "draft_ai_changed", 0]);
      await park();
      const pX = await patient("الثالثة ناقصة");
      const dX = await openDraft(pX, form({ assessment: { ...emptyExamV3(), painWorst: 6 } }), S.flag);
      const v3Bad = await signFrom(pX, dX, form({ assessment: { ...emptyExamV3(), painWorst: 6 } }), S.flag);
      const askBad = await ask(dX.id, S.flag);
      same("V.4 **والثالثةُ (قسمُ Bionic AI) ناقصةً ⟵ ٤٠٠ `assessment_incomplete`** بالتوقيع، و«اطلب» ٤٠٠ «أكمل قبل Bionic AI»",
        [v3Bad.status, v3Bad.json?.code, askBad.status, askBad.json?.code], [400, "assessment_incomplete", 400, "draft_incomplete"]);
      const pY = await patient("الأولى في المسوّدة");
      const dY = await openDraft(pY, form({ assessment: v1a() }), S.flag);
      const askV1 = await ask(dY.id, S.flag);
      same("V.5 **ومسوّدةٌ بالأولى (القسمُ لم يُفتح) لا يكتب عليها** ⟵ ٤٠٠ «افتح قسم Bionic AI»", [askV1.status, askV1.json?.code], [400, "not_v2"]);
      const pZ = await patient("علامة حمراء");
      //  §4.iv — بعلامةٍ في اليوم نفسه (العدوى): الطارئةُ لها رمزُها (`red_flag_emergency` — `test:physio-exam-draft` D.1ط).
      const dZ = await openDraft(pZ, form({ assessment: v3a({ redFlags: { infection: "yes" } }) }), S.flag);
      const askRf = await ask(dZ.id, S.flag);
      same("V.6 **والعلامةُ الحمراء ما زالت توقف Bionic AI لحامل المفتاح** (`gate_closed` «وقّعها وأرسلها للاعتماد»)", [askRf.status, askRf.json?.code], [409, "gate_closed"]);
    }

    console.log("\n── س. السلامةُ لا يفتحها الاعتماد: «أوقف» في أوّل جولة ──");
    {
      const pCK = await patient("اعتلال عضلي");
      const dCK = await openDraft(pCK);
      const r = await requestFor({ draftId: dCK.id });
      await decide(Number(r.json?.request?.id), "approve");
      resetModel(); queues.writer.push(finding());
      const go = await ask(dCK.id);
      await runAgentOnce({ skipReconcile: true });
      const j = (await jobsOf(pCK))[0];
      same("C.1 **بالاعتماد: إنزيمُ العضلات فوق ٢٠٠٠ ⟵ يقف في أوّل جولة** (`needs_exam_revision` · `new_finding`) ولا مراجعَ ولا خطّة",
        [go.status, j?.status, j?.error_code, calls.filter((c) => c.role === "reviewer").length, (await q(`SELECT count(*)::int n FROM physio_plans WHERE patient_id = $1`, [pCK]))[0].n],
        [202, "needs_exam_revision", "new_finding", 0, 0]);
    }
    await park();

    console.log("\n── ث. مراجعةُ المرحلة: الإذنُ على الوظيفة نفسِها ──");
    {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const exVer = async (id: number) => Number((await q(`SELECT version FROM medical_exams WHERE id = $1`, [id]))[0].version);
      const decline = () => msg([tu("decline_plan", { reason_ar: "ينتظر التصوير", reason_en: "imaging", recommended_action_ar: "صورة" })]);
      const patchExam = async (id: number, s: string, weightKg: number) => call("PATCH", `/api/medical/exams/${id}`, s, { ...form({ assessment: v3a({ core: { weightKg } }) }),
        baseVersion: await exVer(id) });
      const settle = async (pid: number, n: number) => { for (let i = 0; i < 40 && (await jobsOf(pid)).length < n; i++) await wait(50); await wait(150); return jobsOf(pid); };

      //  T.1 — المسؤولُ بدأ؛ زميلٌ بلا مفتاح ينقّح ⟵ لا تشغيلَ جديد. والمسؤولُ نفسُه ينقّح ⟵ يُعاد (الإذنُ للفاعل المباشر).
      const pT1 = await patient("تنقيح بلا إذن");
      const eT1 = Number((await call("POST", `/api/medical/patients/${pT1}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() })).json?.id);
      resetModel(); queues.writer.push(decline());
      const a1 = await call("POST", `/api/physio/exams/${eT1}/opus-plan`, S.admin, {});
      await runAgentOnce({ skipReconcile: true });
      const p1 = await patchExam(eT1, S.spec, 81);
      const afterSpec = await settle(pT1, 2);
      resetModel(); queues.writer.push(decline());
      const p2 = await patchExam(eT1, S.admin, 82);
      const afterAdmin = await settle(pT1, 2);
      same("T.1 **المسؤولُ بدأ Bionic AI على المعاينة، وزميلٌ بلا مفتاح نقّحها ⟵ لا وظيفةَ جديدة** (لا يرث إذنَ المسؤول)، **والمسؤولُ ينقّحها ⟵ تُعاد** بإذنه",
        [a1.status, p1.status, afterSpec.length, p2.status, afterAdmin.length, afterAdmin.at(-1)?.trigger, Number(afterAdmin.at(-1)?.ai_auth_user_id)],
        [202, 200, 1, 200, 2, "exam_revised", ADMIN]);
      await park();

      //  T.2 — صاحبُ الاعتماد: يستعمله مرّةً، وتنقيحُه هو يكمل السلسلة، والضغطةُ الثانية تحتاج طلباً جديداً؛ وغيرُ صاحبه لا يستعمله.
      const pT2 = await patient("اعتماد لمرّة");
      const eT2 = Number((await call("POST", `/api/medical/patients/${pT2}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() })).json?.id);
      const rT2 = Number((await requestFor({ examId: eT2 })).json?.request?.id);
      await decide(rT2, "approve");
      const notMine = await call("POST", `/api/physio/exams/${eT2}/opus-plan`, S.sal, {});
      resetModel(); queues.writer.push(decline());
      const first = await call("POST", `/api/physio/exams/${eT2}/opus-plan`, S.spec, {});
      await runAgentOnce({ skipReconcile: true });
      const second = await call("POST", `/api/physio/exams/${eT2}/opus-plan`, S.spec, {});
      resetModel(); queues.writer.push(decline());
      const own = await patchExam(eT2, S.spec, 83);
      const chain = await settle(pT2, 2);
      same("T.2 **الاعتمادُ لطالبه ولمرّةٍ واحدة**: غيرُه ٤٠٣، وطالبُه ٢٠٢ فيُختم، والثانيةُ ٤٠٣ «يحتاج اعتماداً» — **وتنقيحُ طالبه نفسِه يكمل سلسلتَه** بالطلب نفسِه",
        [notMine.status, notMine.json?.code, first.status, second.status, second.json?.verdict, own.status, chain.length, chain.at(-1)?.trigger, Number(chain.at(-1)?.ai_auth_request_id)],
        [403, "ai_approval_required", 202, 403, "needs_approval", 200, 2, "exam_revised", rT2]);
      await park();

      //  T.3 — إذنٌ أُطفئ قبل التشغيل ⟵ لا نداء، وتُلغى بـ`ai_access_revoked`.
      const pT3 = await patient("إذن أُطفئ");
      const dT3 = await openDraft(pT3, form(), S.flag);
      resetModel();
      const q3 = await ask(dT3.id, S.flag);
      await q(`UPDATE system_users SET can_use_bionic_ai = false WHERE id = $1`, [FLAG]);
      await runAgentOnce({ skipReconcile: true });
      const j3 = (await jobsOf(pT3))[0];
      await q(`UPDATE system_users SET can_use_bionic_ai = true WHERE id = $1`, [FLAG]);
      same("T.3 **أُطفئ «استخدام Bionic AI بلا اعتماد» والوظيفةُ في الطابور ⟵ تُلغى عند التشغيل** (`ai_access_revoked`) **ولا نداءَ للنموذج**",
        [q3.status, j3?.status, j3?.error_code, calls.length], [202, "cancelled", "ai_access_revoked", 0]);
      await park();

      //  T.4 — اعتمادٌ على مسوّدةٍ وُقّعت بالأولى يسقط (ولو لم يُستعمل)، فلا يفتحها بعد ترقيتها.
      const pT4 = await patient("أولى بعد اعتماد");
      const dT4 = await openDraft(pT4, form({ assessment: v1a() }));
      const rT4 = Number((await requestFor({ draftId: dT4.id })).json?.request?.id);
      await decide(rT4, "approve");
      const sT4 = await signFrom(pT4, dT4, form({ assessment: v1a() }));
      const up4 = await call("PATCH", `/api/medical/exams/${sT4.json?.id}`, S.spec, { ...form(), baseVersion: await exVer(Number(sT4.json?.id)) });
      const card4 = await call("POST", `/api/physio/exams/${sT4.json?.id}/opus-plan`, S.spec, {});
      same("T.4 **وُقّعت المسوّدةُ بالأولى ⟵ اعتمادُها غيرُ المستعمَل يسقط** (`signed_without_ai`) — **فلا يُستعمل على المعاينة بعد ترقيتها** (٤٠٣)",
        [sT4.status, (await reqsOf(pT4)).map((x) => [x.status, x.lapse_reason]), up4.status, card4.status, card4.json?.code],
        [200, [["lapsed", "signed_without_ai"]], 200, 403, "ai_approval_required"]);
      await park();

      //  T.5 — معاينةٌ بالأولى تُنقَّح ⟵ ما يكتبه Bionic AI في الاستمارة المفتوحة لا يُلغى.
      const pT5 = await patient("أولى ومسوّدة");
      const eT5 = Number((await call("POST", `/api/medical/patients/${pT5}/exams`, S.spec, { ...form({ assessment: v1a() }), idempotencyKey: randomUUID() })).json?.id);
      const dT5 = await openDraft(pT5, form(), S.flag);
      const q5 = await ask(dT5.id, S.flag);
      const fix5 = await call("PATCH", `/api/medical/exams/${eT5}`, S.spec, { ...form({ assessment: { ...v1a(), painWorst: 7 }, notes: "تصحيح" }) });
      await wait(400);
      const j5 = (await jobsOf(pT5))[0];
      same("T.5 **تصحيحُ معاينةٍ بالأولى لا يُلغي وظيفةَ المسوّدة المفتوحة** (`exam_id` فارغ) — كانت تُلغى بـ«معاينةٌ أحدث»",
        [q5.status, fix5.status, j5?.draft_id != null, j5?.status, j5?.cancel_reason ?? null], [202, 200, true, "queued", null]);
      await park();

      //  T.6 — «عدّل» يحكمه الإذنُ على المعاينة التي ستعمل عليها الوظيفة؛ وطلبُ معاينةٍ قدُمت يسقط؛ و«أعِده» المردودُ لا يختم الاعتماد.
      const pT6 = await patient("عدّل بإذن الأحدث");
      const eX = Number((await call("POST", `/api/medical/patients/${pT6}/exams`, S.flag, { ...form({ diagnosis: "ألم أسفل الظهر المزمن", assessment: completeExamV2() }), idempotencyKey: randomUUID() })).json?.id);
      resetModel(); queues.writer.push(msg([tu("submit_plan", libPlan())])); queues.reviewer.push(pass());
      await call("POST", `/api/physio/exams/${eX}/opus-plan`, S.admin, {});
      await runAgentOnce({ skipReconcile: true });
      const planX = (await q(`SELECT id FROM physio_plans WHERE patient_id = $1 AND origin = 'opus'`, [pT6]))[0];
      const rX = Number((await requestFor({ examId: eX }, S.sal)).json?.request?.id);
      await decide(rX, "approve");
      //  «اطلب خطّة» وخطّتُها منتظرة ⟵ ٤٠٩ (تخطّى الطابور) — والاعتمادُ لا يُختم (الختمُ مع إدراج الوظيفة وحده).
      const busy = await call("POST", `/api/physio/exams/${eX}/opus-plan`, S.sal, {});
      const consumedAfterSkip = (await q(`SELECT consumed_at FROM physio_ai_access_requests WHERE id = $1`, [rX]))[0].consumed_at;
      //  «أعِده» على خطّةٍ معتمَدة (ليست منتظرة) ⟵ ٤٠٩ — والاعتمادُ لا يُختم.
      await q(`UPDATE physio_plans SET status = 'approved' WHERE id = $1`, [planX.id]);
      const ret = await call("POST", `/api/physio/plans/${planX.id}/opus-return`, S.sal, { note: "أعِد الكتابة" });
      const consumedAfterRefusal = (await q(`SELECT consumed_at FROM physio_ai_access_requests WHERE id = $1`, [rX]))[0].consumed_at;
      const eY = Number((await call("POST", `/api/medical/patients/${pT6}/exams`, S.spec, { ...form(), idempotencyKey: randomUUID() })).json?.id);
      await wait(300);
      const lapsedX = (await q(`SELECT status, lapse_reason FROM physio_ai_access_requests WHERE id = $1`, [rX]))[0];
      const amendOld = await call("POST", `/api/physio/plans/${planX.id}/opus-amend`, S.sal, { request: "عدّل الجرعة", baseVersion: 1 });
      const rY = Number((await requestFor({ examId: eY }, S.sal)).json?.request?.id);
      await decide(rY, "approve");
      const amendNew = await call("POST", `/api/physio/plans/${planX.id}/opus-amend`, S.sal, { request: "عدّل الجرعة", baseVersion: 1 });
      const amendJob = (await jobsOf(pT6)).find((j) => j.kind === "revise");
      same("T.6 **«اطلب خطّة» المردودُ (`opus_plan_pending`) و«أعِده» المردودُ (`not_awaiting`) لا يختمان الاعتماد**، **وطلبُ معاينةٍ وُقّعت بعدها أحدثُ يسقط** (`exam_superseded`)، "
        + "**و«عدّل» يحكمه الإذنُ على المعاينة الأحدث**: باعتماد القديمة ٤٠٣، وباعتماد الأحدث ٢٠٢ على الأحدث بإذنه",
        [busy.status, busy.json?.code, consumedAfterSkip, ret.status, ret.json?.code, consumedAfterRefusal, [lapsedX?.status, lapsedX?.lapse_reason], amendOld.status, amendOld.json?.code, amendNew.status,
          Number(amendJob?.exam_id), Number(amendJob?.ai_auth_request_id)],
        [409, "opus_plan_pending", null, 409, "not_awaiting", null, ["lapsed", "exam_superseded"], 403, "ai_approval_required", 202, eY, rY]);
      await park();
    }

    console.log("\n── ح. الحذفُ الكامل ──");
    {
      const pDel = await patient("حذف");
      const dDel = await openDraft(pDel);
      const r = await requestFor({ draftId: dDel.id });
      await decide(Number(r.json?.request?.id), "reject", S.admin, "لا");
      await requestFor({ draftId: dDel.id });
      const sDel = await call("POST", `/api/medical/patients/${pDel}/exams`, S.flag, { ...form(), idempotencyKey: randomUUID(), discardDraft: true });
      await requestFor({ examId: sDel.json?.id }, S.spec);
      const n0 = (await reqsOf(pDel)).length;
      const del = await (async () => { try { await storage.deletePatient(pDel); return "ok"; } catch (e: any) { return String(e?.message ?? e); } })();
      same("H.1 **حذفُ المريض كاملاً بطلباته** (مسوّدةً ومعاينةً) ⟵ ينجح ولا يبقى صفّ", [n0 >= 2, del, (await reqsOf(pDel)).length], [true, "ok", 0]);
    }
  } finally {
    await park();
    await cleanup();
    httpServer.close();
  }
  console.log(failures === 0 ? "\n✅ كلُّها نجحت" : `\n❌ ${failures} تأكيداً سقط`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id));
  await q(`DELETE FROM physio_agent_jobs WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM physio_exam_red_flag_reviews WHERE patient_id = ANY($1::int[])`, [pts]);
  for (const id of pts) { try { await storage.deletePatient(id); } catch (e) { console.error("cleanup delete", id, (e as Error).message); } }
  await q(`DELETE FROM physio_protocols WHERE code = 'TEST-AIACC-LIB' OR (origin = 'opus' AND code LIKE 'opus-%')`);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-AIACC-%'`);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = ANY($1::int[])`, [[B1, B2]]);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type LIKE 'physio_%' AND (exclude_user_id = ANY($1::int[]) OR target_user_ids && $1::int[] OR target_user_ids IS NULL)`, [IDS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[]) OR branch_id = ANY($2::int[])`, [IDS, [B1, B2]]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [[B1, B2]]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
