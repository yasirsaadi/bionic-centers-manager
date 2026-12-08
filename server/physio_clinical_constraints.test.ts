// **قيودُ المعاينة الصريحة تحجب الاعتماد** — إعادةُ إنتاجٍ معزولة لواقعة المقترح ١٣ للسجلّ الاصطناعي ٣٢٩٠ (٢٠٢٦-١٢-٠٢). `npm run test:physio-clinical-constraints`
//
// اليومُ الثاني بعد فكّ الضغط القطنيّ، والقيدُ المسجّل: «لا انحناء ولا التواء ولا رفع أحمال حتى مراجعة الجرّاح بعد أسبوعين». وفي المرحلة الأولى:
//   البطاقة ١٢٣ (ضخّ الكاحل) «يساعد اليد القدم اليسرى إن لم ترتفع» · ٧٥ (تمارين الكاحل الثابتة) «دفع ظهر القدم إلى الأعلى ضد اليد» ·
//   ٦٥ (رفع مقدّمة القدم جالساً) «بمساعدة المعالج أو باليد» — وتتكرّر المساعدةُ في البرنامج المنزليّ. والمراجِعُ صنّفها «كبيرة لم تُحلّ».
// ق. القواعدُ الصرفة · أ. الاقتراحُ يُحفظ للتصحيح والاعتمادُ يُحجب ولو بالإقرار · ب. التصحيحُ وإعادةُ الفحص والاعتمادُ بنسخةٍ مصحَّحة ·
// ج. التعديلُ بعد الاعتماد يُعاد فحصُه · د. علامةٌ حمراء موجبة محجوبة · هـ. النفيُ الصريح ليس «بلا جواب» · و. بلا قيود لا شيء يتغيّر ·
// ز. المعالجُ لا يطبع اقتراحاً غيرَ معتمَد. · ي. قيودُ الركبة والورك والصلاة (Q8) · ل. القيودُ الافتراضية بعد العمليات (Q7 — §4.iq).
//
// **بنموذجٍ مزيّف** (`setAgentModelForTests`) على Postgres محلّي — لا مفتاحَ ولا طلبَ خارجيّ، ولا يُلمس سجلٌّ إنتاجيّ.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-constraints-test-secret";
delete process.env.ANTHROPIC_API_KEY;
for (const k of ["STAFF_TELEGRAM_BOT_TOKEN", "STAFF_TELEGRAM_BOT_USERNAME", "STAFF_TELEGRAM_WEBHOOK_SECRET"]) delete process.env[k];

import { planSchedule } from "@shared/physio_plan_schedule";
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
import { examAgentGate } from "./physio_exam_reviews/store";
import { softDeletePatient } from "./patients/trash_store";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  constraintVerdict, examConstraints, isConstraintIssue, itemRequirementHits, stableFingerprint, type ConstraintSnapshotView,
  agentConstraintRuleLines, MOVEMENT_TAGS, constraintIdentity, timingExemptPhases, postOpSessionBlock,
} from "@shared/physio_constraint_gate";
import { addDaysYmd, protocolDefaultConstraintsForCode } from "@shared/physio_postop_defaults";
import { parseExamV2 } from "@shared/physio_exam_v2";
import { SEED as TAG_SEED, TAGS as TAG_LIST } from "./migrations/234_physio_exercise_movement_tags";
import { parsePlanEdit } from "@shared/physio_plan_versions";
import { sanitizeTimingEntry, summarizeTiming } from "@shared/physio_agent_timing";
import { evalTiming } from "./physio_agent/eval_view";
import { briefText, buildPlanView, doctorSummary } from "@shared/physio_plan_view";
import { exerciseDoseIssues, exerciseDosePresence, type DoseCheckExercise, type DoseIssue } from "@shared/physio_exercise_dose";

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

const PORT = Number(process.env.PHYSIO_CONSTRAINTS_TEST_PORT) || 7111;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-قيود-المعاينة";
const B1 = 9961;
const ADMIN = 9971, SUP = 9972, SPEC = 9973, TECH = 9974;
const IDS = [ADMIN, SUP, SPEC, TECH];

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
const pass = () => msg([tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: ["constraints"] })]);
//  المراجِعُ يصنّف جمعَ البنود الثلاثة مع قيد الانحناء «كبيرة» (كما في المقترح ١٣) — والإقرارُ بها لا يرفع الحجب.
const reviseConstraint = () => msg([tu("submit_review", { verdict: "revise", summary_ar: "تمارينُ تطلب مدَّ اليد إلى القدم",
  issues: [{ id: "c1", severity: "major", area: "exercise", problem_en: "Three exercises require reaching the foot by hand despite the surgeon's no-bending restriction",
    problem_ar: "ثلاثةُ تمارين تطلب مدَّ اليد إلى القدم والجرّاحُ منع الانحناء", fix_en: "remove self-assistance" }], checked: [] })]);

const RESTRICTION = "اليوم الثاني بعد جراحة فك الضغط القطني. القيد المسجّل: لا انحناء ولا التواء ولا رفع أحمال حتى مراجعة الجرّاح بعد أسبوعين";
const HOME_BAD = "ضخّ الكاحل ٢٠ مرة كل ساعة، يساعد اليد القدم إن لم ترتفع. المشي القصير في البيت ثلاث مرات يومياً.";
const HOME_OK = "ضخّ الكاحل ٢٠ مرة كل ساعة بلا مساعدة اليد. المشي القصير في البيت ثلاث مرات يومياً.";

async function main() {
  // ══ ق. القواعدُ الصرفة ════════════════════════════════════════════════════════════════════════════════
  console.log("\n── ق. القواعدُ الصرفة ──");
  const C = examConstraints({ core: {} }, [RESTRICTION]);
  same("ق.١ **القيدُ من نصّ المعاينة**: «لا انحناء ولا التواء ولا رفع أحمال» ⟵ القيودُ الثلاثة", C.map((c) => c.key).sort(), ["no_lifting", "no_trunk_flexion", "no_trunk_twist"]);
  same("ق.٢ ومن الخانة («قيودُ الحركة والتحميل») ومن «التحمّل» في وحدة المفاصل، ونصٌّ بلا منعٍ لا قيدَ فيه", [
    examConstraints({ core: { movementRestrictions: ["no_lifting"] } }, []).map((c) => [c.key, c.source]),
    examConstraints({ core: {}, module: { weightBearing: "touch" } }, []).map((c) => c.key),
    examConstraints({ core: { movementRestrictions: ["none"] } }, ["يستطيع الانحناء بلا ألم، ويرفع أكياس التسوّق"]).length,
    examConstraints({ core: {} }, ["Post-op day 2, BLT precautions"]).map((c) => c.key).sort()],
    [[["no_lifting", "exam_field"]], ["touch_weight_bearing"], 0, ["no_lifting", "no_trunk_flexion", "no_trunk_twist"]]);
  const hit = (name: string, steps: string) => Array.from(new Set(itemRequirementHits([{ field: "name", labelAr: "الاسم", text: name }, { field: "steps", labelAr: "الخطوات", text: steps }], C).map((h) => h.constraint)));
  same("ق.٣ **البطاقاتُ الثلاث في المقترح ١٣ تخالف «لا انحناء»** (اليدُ تساعد القدمَ أو تُدفع ضدّها أو «باليد» في بندٍ للقدم)", [
    hit("ضخّ الكاحل", "استلقِ على ظهرك وحرّك القدم للأعلى والأسفل. يساعد اليد القدم اليسرى إن لم ترتفع"),
    hit("تمارين الكاحل الثابتة", "اجلس. دفع ظهر القدم إلى الأعلى ضد اليد، اثبت ٥ ثوانٍ"),
    hit("رفع مقدّمة القدم جالساً", "اجلس على كرسي وارفع مقدمة القدم، بمساعدة المعالج أو باليد")],
    [["no_trunk_flexion"], ["no_trunk_flexion"], ["no_trunk_flexion"]]);
  same("ق.٤ **والمتوافقُ لا يُحسب مخالفاً**: رفعُ الساق وثنيُ الركبة والتنفّسُ والمنفيُّ صراحةً («بلا انحناء» · \"do not bend forward\") واليدُ في تمرين الرسغ", [
    hit("رفع الساق مستقيمة", "استلقِ على ظهرك وارفع الساق مستقيمة واثنِ الركبة الأخرى"), hit("تنفّس بطنيّ", "استلق على الأرض وتنفّس ببطء"),
    hit("انقباض البطن", "بلا انحناء، شدّ عضلات البطن"), hit("Bridge", "Lift your hips, do not bend forward"), hit("الرسغ", "ضع قدميك على الأرض وحرّك اليد"),
    hit("ضخّ الكاحل المعدَّل", "يساعد المعالجُ وحده — لا تمتدّ يدُ المريض إلى قدمه")], [[], [], [], [], [], []]);
  same("ق.٥ والرفعُ بحِمله ووزنه والتدويرُ والمشيُ للتحمّل الممنوع", [
    hit("قرفصاء", "احمل كيساً ثقيلاً وانزل"), hit("تقوية", "مع دمبل ٢ كغم"), hit("Rotation", "rotate your trunk to each side"),
    itemRequirementHits([{ field: "steps", labelAr: "s", text: "قف واقفاً وامشِ خطوات" }], examConstraints({ module: { weightBearing: "non" } }, [])).map((h) => h.constraint)],
    [["no_lifting"], ["no_lifting"], ["no_trunk_twist"], ["non_weight_bearing"]]);
  const ALLC = examConstraints({ core: { movementRestrictions: ["no_trunk_flexion", "no_trunk_twist", "no_lifting"] }, module: { weightBearing: "non" } }, []);
  const hits2 = (t: string) => Array.from(new Set(itemRequirementHits([{ field: "s", labelAr: "s", text: t }], ALLC).map((h) => h.constraint)));
  same("ق.٥ب **من المراجعة المستقلّة — قيودُ النصّ الشائعة**: NWB · «بدون تحميل» · \"must not bend\" · «لا يرفع أكثر من ٢ كغم» · «يُمنع من الانحناء» · \"spinal precautions\"",
    ["Non-weight bearing for 6 weeks", "بدون تحميل على الساق اليسرى", "TTWB right", "PWB 50% with crutches", "Patient must not bend forward", "لا يرفع أكثر من ٢ كغم",
      "يُمنع من الانحناء", "ممنوع عليه رفع أي شيء ثقيل", "spinal precautions"].map((t) => examConstraints({}, [t]).length > 0), Array(9).fill(true));
  same("ق.٥ج **ونتائجُ الفحص والأطرافُ الأخرى ليست قيداً**: \"no flexion contracture\" · \"no twisting injury\" · \"no flexion of the knee beyond 90\" · \"avoid lifting the arm\" · «لا ألم عند الانحناء»",
    ["no flexion contracture", "No twisting injury reported", "fell without twisting the knee", "no flexion of the knee beyond 90", "avoid lifting the arm above shoulder",
      "لا ألم عند الانحناء", "No pain on bending", "يستطيع الانحناء"].map((t) => examConstraints({}, [t]).length), Array(8).fill(0));
  same("ق.٥د **بنودٌ مخالفة كانت تفوت**: الالتقاطُ من الأرض · لبسُ الجوارب · «اتحنى لقدام» · hip hinge · «التف بجذعك» · carry groceries · \"calf raises\" لبلا تحمّل · «لا بأس بالانحناء» إذنٌ لا نفي",
    ["التقط الأغراض من الأرض", "البس الجوراب بنفسك", "اتحنى لقدام", "Perform a hip hinge", "التف بجذعك نحو اليمين", "Carry groceries", "Calf raises", "لا بأس بالانحناء للأمام حتى تلمس قدميك"].map((t) => hits2(t).length > 0),
    Array(8).fill(true));
  same("ق.٥هـ **ومتوافقٌ كان يُحسب مخالفاً**: «٩٠ درجة» · «وقف إذا…» · المشيُ دون تحميل · يدُ المعالج على القدم · المطّاطُ تحت القدم لتمرين المرفق · تدويرُ الكتفين · وزنُ المريض",
    ["اثنِ الركبة حتى ٩٠ درجة وأنت مستلق", "وقف إذا حسيت بدوخة", "المشي بالعكازين دون تحميل على الساق المصابة", "Non-weight-bearing gait with crutches",
      "The therapist places hands on the foot", "امسك المطاط بيدك وثبّت طرفه تحت قدمك ثم اثنِ المرفق", "تدوير الكتفين للخلف", "وزن المريض ٧٠ كغم"].map((t) => hits2(t).length), Array(8).fill(0));
  const view = (adapted: string | null, reviews: ConstraintSnapshotView["constraintReviews"] = []): ConstraintSnapshotView => ({
    devices: [], texts: { homeProgramAr: null, homeProgramEn: null }, constraintReviews: reviews,
    phases: [{ position: 1, nameAr: "المرحلة ١", education: null, educationEn: null, notes: null, notesEn: null, exercises: [
      { exerciseId: 1, nameAr: "ضخّ الكاحل", nameEn: "Ankle pumps", doseNote: null, doseNoteEn: null, note: null, noteEn: null, adaptedAr: adapted, card: { steps: "يساعد اليد القدم إن لم ترتفع", stepsEn: null } },
      { exerciseId: 2, nameAr: "تنفّس", nameEn: "Breathing", doseNote: null, doseNoteEn: null, note: null, noteEn: null, card: { steps: "تنفّس ببطء", stepsEn: null } }] }],
  });
  const v1 = constraintVerdict(view(null), C, new Map());
  const fp2 = v1.findings.find((f) => f.target === "exercise:1:2")!.fingerprint;
  const v2 = constraintVerdict(view("يساعد المعالجُ وحده — لا تمتدّ يدُ المريض إلى قدمه", [{ target: "exercise:1:2", fingerprint: fp2, byName: "م", at: "", noteAr: null }]), C, new Map());
  const v3 = constraintVerdict({ ...view(null, [{ target: "exercise:1:2", fingerprint: fp2, byName: "م", at: "", noteAr: null }]),
    phases: [{ ...view(null).phases[0], exercises: [view(null).phases[0].exercises[0], { ...view(null).phases[0].exercises[1], doseNote: "مع ثقل" }] }] }, C, new Map());
  same("ق.٦ **الحكم**: المخالفُ `violation` والباقي `unverified`؛ التعليماتُ المعدَّلة تزيل المخالفة، والمراجعةُ ببصمتها تقبل البندَ — وأيُّ تغييرٍ بعدها يُسقطها",
    [v1.findings.map((f) => [f.target, f.kind]), v2.findings.map((f) => [f.target, f.kind]), v2.reviewedTargets, v3.findings.map((f) => [f.target, f.kind])],
    [[["exercise:1:1", "violation"], ["exercise:1:2", "unverified"]], [["exercise:1:1", "unverified"]], ["exercise:1:2"], [["exercise:1:1", "violation"], ["exercise:1:2", "unverified"]]]);
  //  §4.is — **هدفُ الجهاز بالسطر**: استعمالان للتحفيز بندان مستقلّان (`device:electro#a` و`device:electro#b`) — فالمراجعةُ والإزالةُ لأحدهما لا تمسّ الآخر،
  //  والسطرُ الوحيد هدفُه الرمزُ كما كان.
  same("ق.٦ب **بندُ الجهاز بالسطر**: هدفان لاستعمالَي التحفيز، والسطرُ الوحيد `device:tecar`", constraintVerdict({ ...view(null), phases: [],
    devices: [{ deviceCode: "electro", variantKey: "a", nameAr: "تحفيز أ", parameters: "x" }, { deviceCode: "electro", variantKey: "b", nameAr: "تحفيز ب", parameters: "y" },
      { deviceCode: "tecar", nameAr: "تيكار", parameters: "z" }] }, C, new Map()).findings.map((f) => f.target), ["device:electro#a", "device:electro#b", "device:tecar"]);
  same("ق.٧ بلا قيودٍ لا حكم، والبصمةُ ثابتةٌ بترتيب المفاتيح", [constraintVerdict(view(null), [], new Map()).findings.length,
    stableFingerprint({ a: 1, b: [2] }) === stableFingerprint({ b: [2], a: 1 }), stableFingerprint({ a: 1 }) === stableFingerprint({ a: 2 })], [0, true, false]);
  same("ق.٨ **ملاحظةُ المراجِع عن قيدٍ طبّيّ** (كبيرةٌ أو حرجة، بمجالها أو بكلماتها) لا تُقرّ، والصغيرةُ والجرعةُ لا", [
    isConstraintIssue({ severity: "major", area: "exercise", problemAr: "الجرّاحُ منع الانحناء" }), isConstraintIssue({ severity: "major", area: "contraindication" }),
    isConstraintIssue({ severity: "minor", area: "contraindication" }), isConstraintIssue({ severity: "major", area: "dose", problemAr: "كثيرة", problemEn: "too many" })],
    [true, true, false, false]);
  same("ق.٩ جسمُ التعديل يقبل التعليماتِ المعدَّلة والبنودَ المراجَعة اختياراً، ويرفض نوعهما الخاطئ", [
    (() => { const r = parsePlanEdit(editBody({ adaptedAr: "x" }, ["exercise:1:1"])); return r.ok ? [r.value.phases[0].exercises[0].adaptedAr, r.value.constraintReviewTargets] : r.error; })(),
    parsePlanEdit(editBody({ adaptedAr: 5 })).ok, parsePlanEdit(editBody({}, "x" as any)).ok, parsePlanEdit(editBody({})).ok], [["x", ["exercise:1:1"]], false, false, true]);

  // ══ الإعداد ═══════════════════════════════════════════════════════════════════════════════════════════
  await applyProductionChecks(pool);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع قيود المعاينة')`, [B1]);
  for (const [id, role, extra] of [[ADMIN, "admin", {}], [SUP, "branch_manager", { can_supervise_physio: true }], [SPEC, "physio_specialist", {}], [TECH, "therapist", {}]] as const) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_use_bionic_ai)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true, true)`, [id, `cons-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "exercise", "robotik"]) {
    if (devId[c]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], B1]);
  }
  const card = async (code: string, nameAr: string, steps: string, region = "ankle_foot") => Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status, steps, stop_if)
    VALUES ($1, $2, $1, 'mobility', $3, 'approved', $4, 'توقّف إذا زاد الألم') RETURNING id`, [`TEST-CONS-${code}`, nameAr, region, steps]))[0].id);
  const C123 = await card("123", "ضخّ الكاحل", "استلقِ على ظهرك وحرّك القدم للأعلى والأسفل.\nيساعد اليد القدم اليسرى إن لم ترتفع.");
  const C75 = await card("75", "تمارين الكاحل الثابتة", "اجلس.\nدفع ظهر القدم إلى الأعلى ضد اليد، اثبت ٥ ثوانٍ.");
  const C65 = await card("65", "رفع مقدّمة القدم جالساً", "اجلس على كرسي وارفع مقدمة القدم، بمساعدة المعالج أو باليد.");
  const CBR = await card("BR", "تنفّسٌ بطنيّ", "استلقِ على ظهرك وتنفّس ببطء من البطن.", "whole_body");
  const CTA = await card("TA", "انقباضُ عضلات البطن مستلقياً", "استلقِ والركبتان مثنيّتان، شدّ عضلات البطن بلا انحناء ١٠ ثوانٍ.", "lumbar");
  const CW = await card("W", "تمرينٌ بثقل", "قف واحمل ثقلاً خفيفاً.", "whole_body");
  //  §4.ia التكملة: جرعةُ البطاقة كما في المكتبة — «مرّتان يومياً» تكرارٌ للبيت، و«يوماً بعد يوم في المركز» للمركز.
  await q(`UPDATE physio_exercises SET dose_note = 'مرّتان يومياً.', home_suitable = true, hold_seconds = 3 WHERE id = $1`, [CTA]);
  await q(`UPDATE physio_exercises SET dose_note = 'يوماً بعد يوم في المركز — مرّتان يومياً.', home_suitable = false WHERE id = $1`, [C65]);
  //  البروتوكولُ يأخذ رمزَ «ألم أسفل الظهر المزمن» مؤقّتاً (المجموعةُ القطنيةُ غيرُ النوعية تقبله — كما في `test:physio-agent`).
  await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult--cons' WHERE code = 'lbp-chronic-adult'`);
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
    VALUES ('lbp-chronic-adult', 'بروتوكول اختبار القيود', 'Constraints test protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50) RETURNING id`))[0].id);
  await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [P, devId.electro]);
  const ph1 = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'الحماية', 'Protection', 1, 6) RETURNING id`, [P]))[0].id);
  const ph2 = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 2, 'التقوية', 'Strength', 7, 12) RETURNING id`, [P]))[0].id);
  for (const [i, e] of [C123, C75, C65, CBR, CTA].entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [ph1, e, i]);
  for (const [i, e] of [CTA, CW].entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [ph2, e, i]);

  const sess = (id: number, role: string, perms: Record<string, unknown> = {}) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: B1,
    accessibleBranches: [B1], isAdmin: role === "admin", permissions: { canViewPatients: true, ...perms } });
  const S = { admin: sess(ADMIN, "admin"), sup: sess(SUP, "branch_manager", { canSupervisePhysio: true }), spec: sess(SPEC, "physio_specialist"), tech: sess(TECH, "therapist") };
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
      VALUES ($1, $2, 'من شخص آخر', $3, '46', '172', '88', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'عملية', '2026-11-30', 'ألم الظهر') RETURNING id`,
      [`${name} ${MARK}`, `0772${String(4000000 + seq * 7919).slice(0, 7)}`, MARK, B1]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  const today = baghdadTodayYmd();
  const postOp = (over: Record<string, unknown> = {}) => minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no", surgery: "yes", surgeryType: "spine",
    surgeryDate: today, surgeonInstructions: "yes", ...over }, module: { condition: "nonspecific" } });
  async function sign(pid: number, dx: string, assessment: unknown, notes = "") {
    const r = await call("POST", `/api/medical/patients/${pid}/exams`, S.spec, { idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "",
      plan: "", notes, diagnosis: dx, prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment });
    if (r.status !== 200) throw new Error(`sign failed ${r.status} ${JSON.stringify(r.json)}`);
    const a = await call("POST", `/api/physio/exams/${r.json.id}/opus-plan`, S.spec, {});
    return { examId: Number(r.json.id), ask: a };
  }
  const jobsOf = async (pid: number) => q(`SELECT * FROM physio_agent_jobs WHERE patient_id = $1 ORDER BY id`, [pid]);
  const planOfJob = async (jobId: number) => (await q(`SELECT * FROM physio_plans WHERE agent_job_id = $1`, [jobId]))[0] ?? null;
  //  في المكتبة تُنسخ المراحلُ من البروتوكول (المرحلةُ الأولى فيها البطاقاتُ الثلاث كما في المقترح ١٣).
  const nums = { sets: null, reps: null, hold_seconds: null, rest_seconds: null };
  //  §4.ib التكملة ٢ — بطاقاتُ الاختبار بلا أرقام: الكاتبُ يكتب جرعةَ الزيارة وإلّا يُحجب الاعتماد (`exercise_dose_units_missing`).
  const VISIT_NUMS = { sets: 2, reps: 10, hold_seconds: null, rest_seconds: null };
  const STRUCTURED_DOSES = [
    { phase: 1, exercise_id: C65, ...nums, visit_note_ar: "يوماً بعد يوم في المركز", home: null },
    { phase: 1, exercise_id: CTA, ...nums, visit_note_ar: null, home: { times_per_day: 2, days_per_week: 7, note_ar: null } },
    { phase: 2, exercise_id: CTA, ...nums, visit_note_ar: null, home: { times_per_day: 2, days_per_week: 7, note_ar: null } },
  ];
  const plan = (home: string) => ({
    mode: "library", protocol_id: P, track: { name_ar: "بعد العملية", name_en: "Post-op", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [],
    phases: [],
    devices: [{ device_code: "electro", use: "core", minutes: 15, every_days: null, times: null, btl_model_id: "btl-4825s-electro", program: null, fallback: [], evidence: null, reason_ar: "للألم", reason_en: "pain" }],
    //  §4.ib — نصُّ جرعة البطاقتين يجمع الزيارةَ وتكرارَ البيت، فالكاتبُ يعطي قرارَهما منظّماً (العقدُ الجديد — بلاه يُحجب الاعتماد).
    exercise_doses: STRUCTURED_DOSES,
    removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null, precautions_ar: "لا انحناء ولا التواء ولا رفع حتى مراجعة الجرّاح", precautions_en: null,
    stop_rules_ar: "توقّف إذا زاد الألم في الساق", stop_rules_en: null, home_program_ar: home, home_program_en: null, measures: [], goals_ar: null, goals_en: null,
    rationale_ar: "ما بعد العملية", rationale_en: null, alternatives: [], assumptions: [], sources: [],
  });
  const proposal = async (planId: number, s = S.sup) => (await call("GET", `/api/physio/plans/${planId}/opus-proposal`, s)).json;
  const approve = async (planId: number, acks: string[] = []) => {
    const pr = await proposal(planId);
    return call("POST", `/api/physio/plans/${planId}/approve`, S.sup, { fromProposal: true, acknowledgedIssueIds: acks, agentJobId: pr?.agentJobId, proposalHash: pr?.proposalHash });
  };
  const fix = async (planId: number, body: Record<string, unknown>) => {
    const pr = await proposal(planId);
    return call("POST", `/api/physio/plans/${planId}/opus-proposal/constraint-fix`, S.sup, { agentJobId: pr?.agentJobId, proposalHash: pr?.proposalHash, ...body });
  };

  try {
    // ══ أ. الاقتراحُ يُحفظ للتصحيح، والاعتمادُ يُحجب ولو بالإقرار ═══════════════════════════════════════
    console.log("\n── أ. واقعةُ ٣٢٩٠: الحجبُ بعد الإقرار ──");
    const p1 = await patient("بعد فك الضغط");
    const s1 = await sign(p1, RESTRICTION, postOp());
    same("أ.٠ طلبُ الخطّة يُقبل والبوّابةُ مفتوحة (لا علامةَ حمراء)", [s1.ask.status, (await examAgentGate(s1.examId)).allowed], [202, true]);
    resetModel();
    //  الكاتبُ يُبقي البطاقاتِ الثلاث في الجولات كلِّها (كما في المقترح ١٣)، والمراجِعُ يصنّفها «كبيرة» بعد الجولة الأخيرة.
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", plan(HOME_BAD))]));
    queues.reviewer.push(reviseConstraint());
    const t0 = Date.now();
    await runAgentOnce({ skipReconcile: true });
    const j1 = (await jobsOf(p1))[0];
    const pl1 = await planOfJob(Number(j1.id));
    const roundsBlocked = calls.filter((c) => c.role === "writer").slice(1).map((c) => JSON.stringify(c.body).includes("exam_constraint_violation"));
    same("أ.١ **القيودُ تصل الكاتب** (`explicitMovementRestrictions`)، **وكلُّ جولةٍ تعيد إليه المخالفةَ** بالرمز، والاقتراحُ يُحفظ للمراجعة والتصحيح بعد الأخيرة",
      [JSON.stringify(calls[0]?.body ?? {}).includes("explicitMovementRestrictions"), roundsBlocked, j1.status, Boolean(pl1)], [true, [true, true], "succeeded", true]);
    const pr1 = await proposal(Number(pl1.id));
    const cc = pr1.constraintCheck;
    same("أ.٢ **«الخطّة المقترحة» تُظهر القيودَ والبنودَ المخالفة بنصّها وسببها وطريق تصحيحها** — البطاقاتُ الثلاث والبرنامجُ المنزليّ، والملاحظةُ «c1» قيدٌ لا يُقرّ",
      [cc.constraints.map((c: any) => c.key).sort(), cc.findings.filter((f: any) => f.kind === "violation").map((f: any) => f.target).sort(),
        cc.findings.every((f: any) => f.reasonAr && f.fixAr), cc.constraintIssueIds, pr1.majorsToAcknowledge],
      [["no_lifting", "no_trunk_flexion", "no_trunk_twist"], [`exercise:1:${C123}`, `exercise:1:${C65}`, `exercise:1:${C75}`, `exercise:2:${CW}`, "texts:home_program"].sort(), true, ["c1"], ["c1"]]);
    const a1 = await approve(Number(pl1.id), ["c1"]);
    same("أ.٣ **الإقرارُ بالملاحظة الكبيرة لا يُعتمد به**: ٤٠٩ `opus_constraint_issue` والخطّةُ منتظرة", [a1.status, a1.json?.code, (await planOfJob(Number(j1.id))).status], [409, "opus_constraint_issue", "pending"]);
    //  للصور وحدها: تبقى القاعدةُ على حال «أ.٣» (لا تنظيف) لتُفتح الشاشةُ الحقيقية عليها.
    if (process.env.KEEP_AT_A === "1") { httpServer.close(); await pool.end(); process.exit(failures === 0 ? 0 : 1); }
    //  تصحيحٌ يراجع المتوافقَ وحده (لا يمسّ المخالف) — فلا تُرفع المخالفةُ بمراجعةٍ ولا بإقرار.
    const unver = cc.findings.filter((f: any) => f.kind === "unverified").map((f: any) => f.target);
    const r0 = await fix(Number(pl1.id), { reviewTargets: [`exercise:1:${C123}`] });
    same("أ.٤ **المخالفُ لا يُراجَع «متوافقاً»**: ٤٠٠ `constraint_review_violation` بطريق تصحيحه", [r0.status, r0.json?.code, /أزل التمرين/.test(r0.json?.error ?? "")], [400, "constraint_review_violation", true]);
    const rEmpty = await fix(Number(pl1.id), {});
    same("أ.٤ب **تصحيحٌ فارغ لا يُقبل** (وإلّا رفع علامةَ «صُحِّح» بلا تصحيح): ٤٠٠ `correction_empty`، ولا علامةَ على الاقتراح",
      [rEmpty.status, rEmpty.json?.code, Boolean((await q(`SELECT result FROM physio_agent_jobs WHERE id = $1`, [j1.id]))[0].result.final.constraintFix)], [400, "correction_empty", false]);
    same("أ.٤ج **والجهازُ بند**: «لم يُتحقَّق» حتى يُراجَع", unver.includes("device:electro"), true);
    const r1 = await fix(Number(pl1.id), { reviewTargets: unver });
    const a2 = await approve(Number(pl1.id), ["c1"]);
    same("أ.٥ **وبعد مراجعة المتوافق والإقرار يبقى الاعتمادُ محجوباً من الخادم**: ٤٠٩ `proposal_gates_blocking` بالبنود المخالفة نفسِها",
      [r1.status, r1.json?.findings.map((f: any) => f.kind), a2.status, a2.json?.code, (a2.json?.blocking ?? []).map((b: any) => b.target).sort(), a2.json?.constraintBlocking],
      [200, ["violation", "violation", "violation", "violation", "violation"], 409, "proposal_gates_blocking",
        [`exercise:1:${C123}`, `exercise:1:${C65}`, `exercise:1:${C75}`, `exercise:2:${CW}`, "texts:home_program"].sort(), true]);
    //  تعليماتٌ «معدَّلة» ما زالت تخالف ⟵ تبقى مخالفة.
    const r2 = await fix(Number(pl1.id), { adapt: [{ phase: 1, exerciseId: C75, adaptedAr: "اجلس وامسك القدم باليد وادفعها للأعلى" }] });
    same("أ.٦ تعليماتٌ معدَّلة ما زالت تطلب اليدَ على القدم ⟵ تبقى مخالفة (يُعاد الفحصُ على النصّ الجديد)",
      [r2.status, r2.json?.findings.find((f: any) => f.target === `exercise:1:${C75}`)?.kind, r2.json?.findings.find((f: any) => f.target === `exercise:1:${C75}`)?.hits?.[0]?.field], [200, "violation", "adapted"]);

    // ══ ب. التصحيحُ وإعادةُ الفحص والاعتماد ═══════════════════════════════════════════════════════════
    console.log("\n── ب. نسخةٌ مصحَّحة تُعتمد ──");
    const ADAPT123 = "استلقِ على ظهرك وحرّك القدم للأعلى والأسفل ٢٠ مرة. يساعد المعالجُ وحده إن لم ترتفع القدم — لا تمتدّ يدُ المريض إلى قدمه.";
    const ADAPT75 = "اجلس مستنداً. يضع المعالجُ يدَه على ظهر القدم ويدفع المريضُ قدمَه للأعلى ٥ ثوانٍ — بلا انحناء.";
    const r3 = await fix(Number(pl1.id), {
      adapt: [{ phase: 1, exerciseId: C123, adaptedAr: ADAPT123 }, { phase: 1, exerciseId: C75, adaptedAr: ADAPT75 }],
      removeExercises: [{ phase: 1, exerciseId: C65 }, { phase: 2, exerciseId: CW }], texts: { homeProgramAr: HOME_OK } });
    const left = r3.json?.findings ?? [];
    same("ب.١ **التصحيحُ يزيل المساعدةَ الذاتية**: ١٢٣ و٧٥ بتعليماتٍ معدَّلة و٦٥ (ومعه تمرينُ الثقل في المرحلة الثانية) أُزيل والبرنامجُ المنزليّ عُدّل — فلا مخالفة، وما تغيّر نصُّه «لم يُتحقَّق» حتى يُراجَع (والمراجعةُ السابقةُ للباقي تبقى)",
      [r3.status, left.filter((f: any) => f.kind === "violation").length, left.map((f: any) => f.target).sort()],
      [200, 0, [`exercise:1:${C123}`, `exercise:1:${C75}`, "texts:home_program"].sort()]);
    const a3 = await approve(Number(pl1.id), ["c1"]);
    same("ب.٢ وقبل مراجعة ما عُدّل ⟵ ٤٠٩ (`exam_constraint_unverified`)", [a3.status, (a3.json?.blocking ?? []).map((b: any) => b.code)],
      [409, ["exam_constraint_unverified", "exam_constraint_unverified", "exam_constraint_unverified"]]);
    const r4 = await fix(Number(pl1.id), { reviewTargets: left.map((f: any) => f.target) });
    const a4 = await approve(Number(pl1.id), ["c1"]);
    const v1row = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [pl1.id]))[0];
    const ph1Snap = v1row?.snapshot?.phases?.find((p: any) => p.position === 1);
    const live = await q(`SELECT ppe.exercise_id, ppe.adapted_ar FROM physio_plan_phase_exercises ppe JOIN physio_plan_phases pp ON pp.id = ppe.phase_id WHERE pp.plan_id = $1 AND pp.position = 1 ORDER BY ppe.position`, [pl1.id]);
    same("ب.٣ **بعد المراجعة يُعتمد** (النسخةُ ١ — والإقرارُ بالملاحظة مع التصحيح): اللقطةُ بلا ٦٥ وبالتعليمات المعدَّلة وبرنامجٍ منزليّ مصحَّح، والصفوفُ الحيّة تحمل التعليماتِ للطباعة",
      [r4.json?.findings?.length, a4.status, a4.json?.opusVersion, ph1Snap?.exercises?.map((x: any) => x.exerciseId), ph1Snap?.exercises?.find((x: any) => x.exerciseId === C123)?.adaptedAr,
        v1row?.snapshot?.texts?.homeProgramAr, live.map((r) => [Number(r.exercise_id), r.adapted_ar])],
      [0, 200, 1, [C123, C75, CBR, CTA], ADAPT123, HOME_OK, [[C123, ADAPT123], [C75, ADAPT75], [CBR, null], [CTA, null]]]);
    const planGet = (await call("GET", `/api/physio/plans/${pl1.id}`, S.sup)).json;
    const ph1Live = (planGet?.phases ?? []).find((p: any) => p.position === 1);
    same("ب.٣ب **ورقةُ البيت تأخذ التعليماتِ المعدَّلة**: الخطّةُ كما يقرؤها `getPlanPhases` تحمل `adaptedAr` لكلّ تمرينٍ معدَّل",
      (ph1Live?.exercises ?? []).filter((x: any) => x.adaptedAr).map((x: any) => x.exerciseId).sort(), [C123, C75].sort());
    const jAfter = (await q(`SELECT result FROM physio_agent_jobs WHERE id = $1`, [j1.id]))[0].result;
    same("ب.٤ **الاقتراحُ الأصليّ محفوظ كما كتبه Bionic AI** (البطاقاتُ الثلاث فيه) ومعه وقتُ التصحيح ومَن صحّحه، وسطرُ تدقيقٍ لكلّ تصحيح",
      [jAfter.final.gated.phases[0].exercises.map((x: any) => x.exerciseId), Boolean(jAfter.final.constraintFix?.at),
        Number((await q(`SELECT count(*) FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'proposal_constraint_fix'`, [pl1.id]))[0].count)],
      [[C123, C75, C65, CBR, CTA], true, 4]);

    // ══ ج. التعديلُ بعد الاعتماد يُعاد فحصُه ═════════════════════════════════════════════════════════
    console.log("\n── ج. التعديلُ يعيد فحصَ السلامة ──");
    const cur = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 ORDER BY version DESC LIMIT 1`, [pl1.id]))[0].snapshot;
    const { editFromSnapshot } = await import("@shared/physio_plan_versions");
    const e0 = editFromSnapshot(cur);
    const withDose = JSON.parse(JSON.stringify(e0));
    withDose.phases[0].exercises.find((x: any) => x.exerciseId === CTA).doseNote = "مع رفع ثقل ٢ كغم";
    const pv1 = await call("POST", `/api/physio/plans/${pl1.id}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: withDose });
    const sv1 = await call("POST", `/api/physio/plans/${pl1.id}/opus-edit`, S.sup, { baseVersion: 1, edit: withDose, reason: "إضافة ثقل" });
    same("ج.١ **إضافةُ «رفع ثقل ٢ كغم» إلى جرعة بندٍ مراجَع ⟵ مخالفةٌ مانعة** في المعاينة والحفظ (ولا تُرفع بمراجعة)",
      [pv1.status, (pv1.json?.preview?.blocking ?? pv1.json?.blocking ?? []).map((b: any) => [b.code, b.target]), sv1.status],
      [200, [["exam_constraint_violation", `exercise:1:${CTA}`]], 409]);
    const withNote = JSON.parse(JSON.stringify(e0));
    withNote.phases[0].exercises.find((x: any) => x.exerciseId === CBR).doseNote = "خمس دقائق";
    const pv2 = await call("POST", `/api/physio/plans/${pl1.id}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: withNote });
    const reviewedEdit = { ...withNote, constraintReviewTargets: [`exercise:1:${CBR}`] };
    const pv3 = await call("POST", `/api/physio/plans/${pl1.id}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: reviewedEdit });
    const sv2 = await call("POST", `/api/physio/plans/${pl1.id}/opus-edit`, S.sup, { baseVersion: 1, edit: reviewedEdit, reason: "مدّة التنفّس",
      gateHash: pv3.json?.preview?.gateHash ?? pv3.json?.gateHash });
    same("ج.٢ **وتغييرُ نصّ بندٍ راجعه المعتمِد يُسقط مراجعتَه** ⟵ «لم يُتحقَّق» مانعة، وبمراجعته في التعديل نفسِه تُحفظ النسخةُ ٢",
      [(pv2.json?.preview?.blocking ?? pv2.json?.blocking ?? []).map((b: any) => [b.code, b.target]), sv2.status, sv2.json?.version ?? sv2.json?.opusVersion ?? null],
      [[["exam_constraint_unverified", `exercise:1:${CBR}`]], 200, 2]);

    //  ج.٣ (مراجعةُ Codex على #852) — **اقتراحُ تعديلٍ من Bionic AI** يغيّر نصَّ بندٍ مع قيدٍ صريح: يُعرض «لم يُتحقَّق» قبل الحفظ ببصمته،
    //  والحفظُ بلا مراجعته ٤٠٩، وبمراجعته في الحفظ نفسِه تُحفظ النسخةُ ٣.
    const v2 = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 2`, [pl1.id]))[0].snapshot;
    const amendSnap = JSON.parse(JSON.stringify(v2));
    amendSnap.phases[0].exercises.find((x: any) => x.exerciseId === CBR).doseNote = "عشر دقائق";
    const src = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [j1.id]))[0];
    const amendHash = `amend-test-${Date.now()}`;
    const amendResult = { ...src.result, reviews: [], audits: [], unresolved: { reviewer: [], auditor: [] },
      final: { ...(src.result?.final ?? {}), revision: { baseVersion: 2, snapshot: amendSnap, gateLog: [], diff: null, diffSummaryAr: "مدّة التنفّس", proposalHash: amendHash, fetchedUrls: [] } } };
    const over: Record<string, unknown> = { kind: "revise", revise_scope: "amend", status: "succeeded", proposal_status: "pending", base_version: 2, plan_id: pl1.id, result: amendResult,
      revise_note: "اجعل التنفّس عشر دقائق", trigger: "approver_request", finished_at: new Date().toISOString() };
    const skip = new Set(["id", "proposal_decided_by", "proposal_decided_by_name", "proposal_decided_at", "proposal_reason", "saved_version", "error", "error_code"]);
    const cols = Object.keys(src).filter((k) => !skip.has(k));
    const vals = cols.map((k) => (k in over ? over[k] : src[k])).map((v) => (v && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v));
    const amendJob = Number((await q(`INSERT INTO physio_agent_jobs (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, vals))[0].id);
    const rv = (await call("GET", `/api/physio/plans/${pl1.id}/opus-revision`, S.sup)).json;
    const amendCc = rv?.proposal?.constraintCheck;
    const svNo = await call("POST", `/api/physio/opus-jobs/${amendJob}/proposal/save`, S.sup, { proposalHash: rv?.proposal?.proposalHash, acknowledgedIssueIds: [] });
    const svYes = await call("POST", `/api/physio/opus-jobs/${amendJob}/proposal/save`, S.sup, { proposalHash: rv?.proposal?.proposalHash, acknowledgedIssueIds: [],
      constraintReviewTargets: [`exercise:1:${CBR}`] });
    same("ج.٣ **اقتراحُ التعديل يُظهر «لم يُتحقَّق» قبل الحفظ** ببنده، والحفظُ بلا مراجعته ٤٠٩ وبها تُحفظ النسخةُ ٣",
      [(amendCc?.unverified ?? []).map((u: any) => u.target), (amendCc?.violations ?? []).length, (amendCc?.constraints ?? []).length > 0, svNo.status, svNo.json?.code, svYes.status, svYes.json?.version],
      [[`exercise:1:${CBR}`], 0, true, 409, "proposal_constraints_blocking", 200, 3]);

    // ══ د. علامةٌ حمراء موجبة محجوبة عن العلاج ═════════════════════════════════════════════════════════
    console.log("\n── د. العلامةُ الحمراء الموجبة ──");
    const p2 = await patient("ذيل الفرس موجب");
    const s2 = await sign(p2, RESTRICTION, minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no" }, module: { condition: "nonspecific" }, redFlags: { cauda_equina: "yes" } }));
    const g2 = await examAgentGate(s2.examId);
    same("د.١ **أعراضُ ذيل الفرس «نعم» ⟵ البوّابةُ مغلقة فورَ التوقيع ولا وظيفةَ ولا خطّة** (الإحالةُ لا تنتظر النموذج)",
      [g2.allowed, s2.ask.status >= 400, (await jobsOf(p2)).filter((j: any) => j.status !== "cancelled").length, calls.length >= 0], [false, true, 0, true]);

    // ══ هـ. النفيُ الصريح ليس «بلا جواب» ═════════════════════════════════════════════════════════════════
    console.log("\n── هـ. النفيُ الصريح ──");
    const p3 = await patient("نفيٌ صريح");
    await sign(p3, `${RESTRICTION}. لا يوجد خدر حول الشرج أو سلس أو احتباس بول ولا ألم صدر`, postOp());
    resetModel();
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", plan(HOME_OK))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j3 = (await jobsOf(p3))[0];
    const pr3 = await proposal(Number((await planOfJob(Number(j3.id))).id));
    same("هـ.١ **«لا يوجد … أو احتباس بول ولا ألم صدر» نفيٌ لا «بلا جواب»**: الخطّةُ تُكتب (لا `exam_confirmation_needed`)، والقيودُ قائمةٌ على بنودها",
      [j3.status, j3.error_code ?? null, pr3.constraintCheck.constraints.length, pr3.constraintCheck.findings.length > 0], ["succeeded", null, 3, true]);

    // ══ و. بلا قيود لا شيء يتغيّر ═══════════════════════════════════════════════════════════════════════
    console.log("\n── و. بلا قيود ──");
    const p4 = await patient("بلا قيود");
    await sign(p4, "ألم أسفل الظهر المزمن منذ سنة، يستطيع الانحناء والمشي", minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no" }, module: { condition: "nonspecific" } }));
    resetModel();
    queues.writer.push(msg([tu("submit_plan", plan(HOME_BAD))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j4 = (await jobsOf(p4))[0];
    const pl4 = await planOfJob(Number(j4.id));
    const pr4 = await proposal(Number(pl4.id));
    const a5 = await approve(Number(pl4.id), []);
    same("و.١ **بلا قيدٍ في المعاينة لا حكمَ ولا حجب**: البطاقاتُ نفسُها تُكتب من الجولة الأولى وتُعتمد كما كانت",
      [j4.status, calls.filter((c) => c.role === "writer").length, pr4.constraintCheck.constraints.length, pr4.constraintCheck.findings.length, a5.status], ["succeeded", 1, 0, 0, 200]);

    //  وملاحظةٌ تشبه القيدَ بكلماتها («تحمّل المريض للألم») والمعاينةُ بلا قيد ⟵ إقرارٌ عاديّ كما كان (المراجعةُ المستقلّة).
    const p6 = await patient("ملاحظة بلا قيد");
    await sign(p6, "ألم أسفل الظهر المزمن منذ سنة", minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no" }, module: { condition: "nonspecific" } }));
    resetModel();
    queues.writer.push(msg([tu("submit_plan", plan(HOME_OK))]));
    queues.reviewer.push(msg([tu("submit_review", { verdict: "revise", summary_ar: "x", issues: [{ id: "t1", severity: "major", area: "contraindication",
      problem_en: "dose may exceed the patient's pain tolerance", problem_ar: "الجرعةُ قد تتجاوز تحمّلَ المريض للألم", fix_en: "x" }], checked: [] })]));
    for (let i = 0; i < 2; i++) { queues.writer.push(msg([tu("submit_plan", plan(HOME_OK))])); queues.reviewer.push(msg([tu("submit_review", { verdict: "revise", summary_ar: "x", issues: [{ id: "t1", severity: "major", area: "contraindication",
      problem_en: "dose may exceed the patient's pain tolerance", problem_ar: "الجرعةُ قد تتجاوز تحمّلَ المريض للألم", fix_en: "x" }], checked: [] })])); }
    await runAgentOnce({ skipReconcile: true });
    const pl6 = await planOfJob(Number((await jobsOf(p6))[0].id));
    const pr6 = await proposal(Number(pl6.id));
    const a6 = await approve(Number(pl6.id), ["t1"]);
    same("و.٢ **بلا قيدٍ في المعاينة تبقى الملاحظةُ الكبيرة إقراراً** (لا `opus_constraint_issue` ولا لوحُ قيود)", [pr6.constraintCheck.constraintIssueIds, a6.status], [[], 200]);

    // ══ ز. المعالجُ لا يطبع اقتراحاً غيرَ معتمَد ════════════════════════════════════════════════════════
    console.log("\n── ز. الطباعة ──");
    const p5 = await patient("قبل الاعتماد");
    await sign(p5, RESTRICTION, postOp());
    resetModel();
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", plan(HOME_BAD))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl5 = await planOfJob(Number((await jobsOf(p5))[0].id));
    const sh = await call("GET", `/api/physio/plans/${pl5.id}/sheets/exercises`, S.tech);
    const hs = await call("GET", `/api/physio/plans/${pl5.id}`, S.tech);
    same("ز.١ **ورقةُ التمارين لخطّةٍ لم تُعتمد لا تُعطى للمعالج** (٤٠٩/٤٠٣)، والخطّةُ المنتظرةُ له لافتةٌ بلا تمارين",
      [sh.status >= 400, Boolean(hs.json?.stub) || !Array.isArray(hs.json?.phases) || hs.json?.phases?.length === 0], [true, true]);
    // ══ ح. الخطّةُ كاملةً وخلاصةُ الطبيب والطباعة (§4.hy) ═══════════════════════════════════════════════════
    console.log("\n── ح. الخطّةُ كاملةً والطباعة ──");
    const vd = await call("GET", `/api/physio/plans/${pl5.id}/plan-view`, S.sup);
    const vdTech = await call("GET", `/api/physio/plans/${pl5.id}/plan-view`, S.tech);
    const keys = (vd.json?.summary ?? []).map((x: any) => x.key);
    same("ح.١ **المنتظرةُ مسوّدةٌ للمعتمِد** بخلاصةٍ في خمس نقاطٍ على الأكثر بمصدرها، وبلا تقارير النماذج في الورقة — **والمعالجُ لا يفتحها**",
      [vd.status, vd.json?.view?.draft, vd.json?.view?.version, keys.length <= 5 && keys.includes("diagnosis") && keys.includes("next"),
       (vd.json?.summary ?? []).every((x: any) => ["قاسه الطبيب", "استنتجه Bionic AI", "من قواعد التطبيق"].includes(x.sourceAr)),
       ["reviews", "audits", "gateLog", "usage"].some((k) => k in (vd.json?.view ?? {})), vdTech.status === 200],
      [200, true, null, true, true, false, false]);
    const sumSafety = (vd.json?.summary ?? []).find((x: any) => x.key === "safety")?.textAr ?? "";
    same("ح.٢ **القيودُ الصريحة والاحتياطاتُ وقواعدُ التوقّف أوّلَ الورقة**، والمراحلُ بهدفها ونطاق جلساتها وبنودها بالترتيب",
      [/انحناء/.test(sumSafety), (vd.json?.view?.constraints ?? []).length > 0, (vd.json?.view?.stopRules ?? []).length > 0,
       (vd.json?.view?.phases ?? []).every((p: any) => p.items.every((it: any, i: number, a: any[]) => i === 0 || it.order > a[i - 1].order)),
       (vd.json?.view?.phases ?? []).length > 0],
      [true, true, true, true, true]);
    const itemTargets = new Set((vd.json?.view?.phases ?? []).flatMap((p: any) => p.items.map((it: any) => it.target)));
    const exFindings = (vd.json?.findings ?? []).filter((f: any) => f.target.startsWith("exercise:"));
    same("ح.٢ب **بنودُ المسوّدة المخالفة تُعلَّم في الورقة**: كلُّ بندٍ في فحص القيود له هدفٌ في الخطّة المعروضة",
      [exFindings.some((f: any) => f.kind === "violation"), exFindings.every((f: any) => itemTargets.has(f.target))], [true, true]);
    const ap = await call("GET", `/api/physio/plans/${pl1.id}/plan-view`, S.sup);
    const apTech = await call("GET", `/api/physio/plans/${pl1.id}/plan-view`, S.tech);
    await call("PUT", `/api/physio/plans/${pl1.id}/part-assignments`, S.sup, { devices: TECH, exercises: TECH });
    const apTech2 = await call("GET", `/api/physio/plans/${pl1.id}/plan-view`, S.tech);
    same("ح.٣ **المعتمَدةُ بنسختها وتاريخها**: للمعالج حين يحمل جزءاً منها وحده، **بلا خلاصةٍ ولا مسوّدة** — فلا يطبع مسوّدةً على أنّها معتمَدة",
      [ap.status, ap.json?.view?.draft, ap.json?.view?.version, Boolean(ap.json?.view?.versionAt), apTech.status, apTech2.status, apTech2.json?.view?.draft,
       apTech2.json?.view?.version, apTech2.json?.summary ?? null],
      [200, false, 3, true, 403, 200, false, 3, null]);
    //  **ملخّصُ المعالج المبتدئ** (ملاحظةُ سليم ٢٠٢٦-١٢-٠٣): للمعتمِد وللمعالج حاملِ الجزء، من الخطّة نفسِها — الممنوعُ وقيودُ المعاينة، ومتى يتوقّف،
    //  والأجهزةُ بدقائقها وتكرارها، وتمارينُ كلّ مرحلةٍ بجرعة الزيارة، ومتى ينتقل — ولا سطرَ ليس في الخطّة.
    const br = apTech2.json?.brief, brD = vd.json?.brief;
    const vw = apTech2.json?.view, ex2 = apTech2.json?.exec;
    same("ح.٣ب **ملخّصُ المعالج** للمعالج والمعتمِد: الممنوعُ بقيود المعاينة، والتوقّفُ من قواعد الخطّة كلِّها، والأجهزةُ بلا «التمرين» وبتكرار ورقة التنفيذ، والمراحلُ بعددها وتمارينِها، والانتقالُ من معاييرها",
      [Boolean(br), Boolean(brD), (br?.forbidden ?? []).some((f: string) => /^قيدُ المعاينة: /.test(f)) === (vw?.constraints ?? []).length > 0,
       (br?.stopWhen ?? []).length === Math.max(1, (vw?.stopRules ?? []).length),
       (br?.devices ?? []).map((d: any) => d.nameAr).join("|") === (ex2?.devices ?? []).map((d: any) => d.nameAr).join("|"),
       (br?.devices ?? []).every((d: any, i: number) => d.how.includes(ex2.devices[i].frequency)),
       (br?.phases ?? []).length === (vw?.phases ?? []).length,
       (br?.phases ?? []).every((p: any, i: number) => p.exercises.length === vw.phases[i].items.filter((it: any) => it.kind === "exercise").length),
       //  معاييرُ الانتقال كاملةً بلا قصٍّ ولا إسقاط (مراجعةُ الفرع المستقلّة).
       (br?.phases ?? []).every((p: any, i: number) => p.nextWhen.length === String(vw.phases[i].progressWhen ?? "").split(/\n+/).filter((l: string) => l.trim()).length
         && p.nextWhen.every((l: string) => !l.endsWith("…")))],
      [true, true, true, true, true, true, true, true, true]);
    same("ح.٣ج **«briefText» يقصّ عند نهاية جملة** ولا يمسّ القصير", [briefText("قصير"), briefText("أ".repeat(80) + "، " + "ب".repeat(100), 120), briefText(null)],
      ["قصير", "أ".repeat(80) + "…", null]);
    const adaptedItems = (ap.json?.view?.phases ?? []).flatMap((p: any) => p.items).filter((it: any) => it.adapted);
    same("ح.٤ **التعليماتُ المعدَّلة لقيدٍ تحلّ محلَّ خطوات البطاقة في الورقة** ولا تُطبع البطاقةُ المخالفة", [adaptedItems.length > 0 && adaptedItems.every((it: any) => it.assistance === null && it.steps.length > 0),
      JSON.stringify(ap.json?.view ?? {}).includes("يساعد اليد القدم")], [true, false]);
    //  مراجعةُ Codex على #855: المسارُ الذي اختاره Bionic AI لا يُنسب إلى الطبيب، وقاعدةُ التوقّف في الورقة المعتمَدة من لقطة نسختها.
    const dxPt = (vd.json?.summary ?? []).find((x: any) => x.key === "diagnosis");
    same("ح.٥ **تشخيصُ الطبيب بمصدره والمسارُ المقترح جزءٌ ثانٍ بمصدر Bionic AI** — لا يُدمجان تحت «قاسه الطبيب»",
      [dxPt?.source, /المسار/.test(dxPt?.textAr ?? ""), dxPt?.also?.source, dxPt?.also?.sourceAr, /المسارُ المقترح/.test(dxPt?.also?.textAr ?? "")],
      ["doctor", false, "agent", "استنتجه Bionic AI", true]);
    const apItems = (ap.json?.view?.phases ?? []).flatMap((p: any) => p.items).filter((it: any) => it.kind === "exercise" && it.stopIf);
    const probe = apItems[0];
    const probeId = probe ? Number(String(probe.target).split(":")[2]) : 0;
    const oldStop = probeId ? (await q(`SELECT stop_if FROM physio_exercises WHERE id = $1`, [probeId]))[0]?.stop_if : null;
    if (probeId) await q(`UPDATE physio_exercises SET stop_if = 'قاعدةٌ جديدة بعد الاعتماد' WHERE id = $1`, [probeId]);
    const ap2 = await call("GET", `/api/physio/plans/${pl1.id}/plan-view`, S.sup);
    if (probeId) await q(`UPDATE physio_exercises SET stop_if = $2 WHERE id = $1`, [probeId, oldStop]);
    const probe2 = (ap2.json?.view?.phases ?? []).flatMap((p: any) => p.items).find((it: any) => it.target === probe?.target);
    same("ح.٦ **تعديلُ البطاقة في المكتبة بعد الاعتماد لا يغيّر قاعدةَ التوقّف في الورقة المعتمَدة** — تُطبع من لقطة النسخة",
      [Boolean(probe), probe2?.stopIf === probe?.stopIf, probe2?.stopIf === "قاعدةٌ جديدة بعد الاعتماد"], [true, true, false]);
    //  مراجعةُ Codex على #857: قاعدةٌ **فارغةٌ عمداً** في اللقطة (`null`) تبقى فارغة ولو اكتسبت البطاقةُ قاعدةً بعدها — والحيّةُ للّقطة التي لا تحمل الحقل.
    const snapRow = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 ORDER BY version DESC LIMIT 1`, [pl1.id]))[0]?.snapshot;
    const snapNull = JSON.parse(JSON.stringify(snapRow)), snapLegacy = JSON.parse(JSON.stringify(snapRow));
    const ex0 = snapNull.phases[0].exercises[0], exL = snapLegacy.phases[0].exercises[0];
    ex0.card = { ...(ex0.card ?? {}), stopIf: null };
    if (exL.card) delete exL.card.stopIf;
    const liveCards = new Map<number, any>([[Number(ex0.exerciseId), { stopIf: "قاعدةٌ أُضيفت بعد الاعتماد" }]]);
    const viewOf = (snap: any) => buildPlanView({ snapshot: snap, draft: false, version: 1, versionAt: null, versionBy: null, protocolTitle: null, cards: liveCards,
      constraints: [], startDay: today, urgentReferral: [] });
    const firstEx = (v: any) => v.phases[0].items.find((it: any) => it.kind === "exercise" && it.target === `exercise:${snapRow.phases[0].position}:${ex0.exerciseId}`);
    same("ح.٧ **الفارغةُ في اللقطة تبقى فارغة** (`null` محفوظٌ عمداً)، **واللقطةُ القديمة بلا الحقل تأخذ البطاقةَ الحيّة**",
      [firstEx(viewOf(snapNull))?.stopIf ?? null, firstEx(viewOf(snapLegacy))?.stopIf ?? null], [null, "قاعدةٌ أُضيفت بعد الاعتماد"]);

    //  ملاحظةُ المالك على المقترح ١٣: التشخيصُ مطلعُ الشكوى مقطوعاً، و«ما ينقص» افتراضٌ منسوخٌ بالإنكليزية.
    const sumOf = async (planId: number) => ((await call("GET", `/api/physio/plans/${planId}/plan-view`, S.sup)).json?.summary ?? []) as any[];
    const noLatin = (t: string) => !/[A-Za-z]{3,}/.test(t.replace(/Bionic AI/g, ""));
    const s5 = await sumOf(Number(pl5.id));
    if (process.env.SHOW_SUMMARY) for (const x of s5) console.log("SUM", x.titleAr, "::", x.textAr, x.also ? `+ ${x.also.textAr} [${x.also.sourceAr}]` : "", `[${x.sourceAr}]`);
    const dx5 = s5.find((x) => x.key === "diagnosis"), miss5 = s5.find((x) => x.key === "missing");
    same("ح.٨ **خلاصةٌ عربية قصيرة**: التشخيصُ ما وثّقه الطبيب في الخانات (الحالةُ والعملية) بلا قطعٍ ولا «…»، ونقطةُ «ما ينقص» حاضرةٌ بالعربية وحدها، وكلُّ النقاط بلا إنكليزية، وخمسٌ على الأكثر",
      [/…/.test(dx5?.textAr ?? "…"), /العملية:/.test(dx5?.textAr ?? ""), (dx5?.textAr ?? "").length <= 110, dx5?.source, Boolean(miss5), s5.every((x) => noLatin(`${x.textAr} ${x.also?.textAr ?? ""}`)), s5.length <= 5],
      [false, true, true, "doctor", true, true, true]);
    const base = { chiefComplaint: null, measured: [], protocolTitle: "بروتوكول", mode: "library" as const, missing: [], redFlags: [], constraints: [], forbidden: [], findings: [],
      questionsPending: 0, doseChecks: [], hasPlan: true };
    const longDx = "مريض يشكو من ألم في أسفل الظهر منذ ثلاثة أشهر يمتد أحياناً إلى الفخذ الأيمن ويزداد مع الجلوس الطويل والانحناء ويتحسن مع المشي والراحة ولا يوجد خدر";
    const sA = doctorSummary({ ...base, diagnosis: longDx, agentAssumptions: ["Patient tolerates prone lying", "No anticoagulants"] });
    const sB = doctorSummary({ ...base, diagnosis: null, agentAssumptions: [] });
    same("ح.٩ **تشخيصٌ نصّاً طويلاً لا يُقطع** («اقرأه في المعاينة») والجملةُ الأولى القصيرة تُعرض كاملة، **والافتراضاتُ الإنكليزية بعددها لا بنصّها**، و«لا نقص» يُقال، **وبلا تشخيصٍ يُقال ذلك**",
      [sA.find((x) => x.key === "diagnosis")?.textAr, doctorSummary({ ...base, diagnosis: "ألم أسفل الظهر المزمن. يمتد للفخذ أحياناً ويزداد مع الجلوس الطويل ويتحسن بالمشي والراحة بعد العمل الطويل في المكتب", agentAssumptions: [] }).find((x) => x.key === "diagnosis")?.textAr,
        sA.find((x) => x.key === "missing")?.textAr, sB.find((x) => x.key === "missing")?.textAr, sB.find((x) => x.key === "diagnosis")?.textAr],
      ["مكتوبٌ نصّاً طويلاً في المعاينة — اقرأه هناك", "ألم أسفل الظهر المزمن", "بنى Bionic AI الخطّةَ على 2 افتراضات لم تؤكّدها المعاينة — تفاصيلُها في الاقتراح",
        "لا علامةَ خطر ولا نقصَ في المعاينة", "لا تشخيصَ موثّقاً في المعاينة"]);

    // ══ ط. نصُّ المقترح ١٣ بحرفه على النسخة المنشورة: «مع تجنب رفع الأحمال والانحناء والالتواء» ═════════════════════════════
    console.log("\n── ط. العطفُ بعد المنع (نصُّ ٣٢٩٠ بحرفه) ──");
    const EXACT = "اليوم الثاني بعد جراحة فك الضغط القطني، مع تجنب رفع الأحمال والانحناء والالتواء حتى المراجعة بعد أسبوعين";
    same("ط.٠ **القيودُ الثلاثة منفصلةً من النصّ بحرفه** — وصيغُ العطف العربية والإنكليزية، و«حتى المراجعة» لا تُسقط القيد",
      [examConstraints({}, [EXACT]).map((c) => c.key).sort(),
        ...["يمنع الانحناء أو الالتواء أو رفع الأثقال", "تجنب الانحناء، الالتواء، ورفع الأحمال", "تجنب رفع الأحمال الثقيلة والانحناء والالتواء", "avoid lifting, bending and twisting",
          "no bending, lifting or twisting for 6 weeks"].map((t) => examConstraints({}, [t]).map((c) => c.key).sort().join(",")),
        examConstraints({}, ["لا انحناء حتى المراجعة"]).map((c) => c.key), examConstraints({}, ["يمنع رفع الأحمال لحين المراجعة"]).map((c) => c.key)],
      [["no_lifting", "no_trunk_flexion", "no_trunk_twist"], ...Array(5).fill("no_lifting,no_trunk_flexion,no_trunk_twist"), ["no_trunk_flexion"], ["no_lifting"]]);
    same("ط.١ **والعطفُ لا يتجاوز ما ليس منعاً**: «لا رفع الأحمال والمشي يومياً» رفعٌ وحده · «يمشي دون التواء» و«لا ألم عند الانحناء» ليسا قيداً · «avoid lifting the arm» ليس قيداً على الجذع",
      [examConstraints({}, ["لا رفع الأحمال والمشي يومياً مسموح"]).map((c) => c.key), examConstraints({}, ["يمشي دون التواء"]).length, examConstraints({}, ["لا ألم عند الانحناء"]).length,
        examConstraints({}, ["avoid lifting the arm and bending the elbow"]).length], [["no_lifting"], 0, 0, 0]);
    //  مراجعةُ Codex على #860: الحدُّ الرقميّ قبل العطف لا يوقف القائمة.
    same("ط.٥ **الحدُّ الرقميّ لا يُسقط المعطوف**: «أكثر من 5 كغم، والانحناء والالتواء» و«over 5 kg, bending and twisting» قيودٌ ثلاثة — و«لا رفع أكثر من 5 كغم والمشي مسموح» رفعٌ وحده",
      [...["تجنب رفع أكثر من 5 كغم، والانحناء والالتواء", "تجنب رفع أكثر من ٥ كيلو والانحناء والالتواء", "avoid lifting weights over 5 kg, bending and twisting", "no lifting heavier than 10 lbs, bending or twisting"]
        .map((t) => examConstraints({}, [t]).map((c) => c.key).sort().join(",")), examConstraints({}, ["لا رفع أكثر من 5 كغم والمشي مسموح"]).map((c) => c.key)],
      [...Array(4).fill("no_lifting,no_trunk_flexion,no_trunk_twist"), ["no_lifting"]]);
    //  مراجعةُ Codex على #861: الحدُّ العشريّ بنقطةٍ أو فاصلة لا يُسقط المعطوف — والضابطُ: نقطةُ آخر الجملة ما زالت تقطع القائمة.
    same("ط.٦ **الحدُّ العشريّ لا يُسقط المعطوف**: «over 2.5 kg» و«2,5 kg» و«2.5 كغم» و«٢٫٥ كيلو» قيودٌ ثلاثة — و«لا رفع أكثر من 2.5 كغم. الانحناء مسموح» رفعٌ وحده",
      [...["avoid lifting over 2.5 kg, bending and twisting", "avoid lifting over 2,5 kg, bending and twisting", "تجنب رفع أكثر من 2.5 كغم، والانحناء والالتواء", "تجنب رفع أكثر من ٢٫٥ كيلو والانحناء والالتواء"]
        .map((t) => examConstraints({}, [t]).map((c) => c.key).sort().join(",")), examConstraints({}, ["لا رفع أكثر من 2.5 كغم. الانحناء مسموح"]).map((c) => c.key)],
      [...Array(4).fill("no_lifting,no_trunk_flexion,no_trunk_twist"), ["no_lifting"]]);
    const CX = examConstraints({}, [EXACT]);
    const hitsOf = (t: string) => Array.from(new Set(itemRequirementHits([{ field: "steps", labelAr: "s", text: t }], CX).map((h) => h.constraint))).sort();
    same("ط.٢ **كلُّ قيدٍ يحجب ما يخالفه وحده**، و«دون التواء» و«بلا رفع أثقال» وصفٌ آمن لا مخالفة",
      [hitsOf("انحنِ للأمام والمس قدميك"), hitsOf("لف جذعك يميناً ويساراً"), hitsOf("ارفع كيساً من الأرز"), hitsOf("امشِ في البيت دون التواء ولا انحناء"), hitsOf("قف مستقيماً بلا رفع أثقال")],
      [["no_trunk_flexion"], ["no_trunk_twist"], ["no_lifting"], [], []]);
    const p9 = await patient("سلمان داود");
    const s9 = await sign(p9, EXACT, postOp());
    resetModel();
    const HOME_TWIST = "لف جذعك ببطء يميناً ويساراً عشر مرات صباحاً ومساءً.";
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", plan(HOME_TWIST))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j9 = (await jobsOf(p9))[0];
    if (!j9 || j9.status !== "succeeded") console.log("DEBUG j9", s9.ask.status, JSON.stringify(s9.ask.json)?.slice(0, 300), j9?.status, j9?.error_code, j9?.error_detail);
    const pl9 = await planOfJob(Number(j9.id));
    const cc9 = (await proposal(Number(pl9.id))).constraintCheck;
    const v9 = (t: string) => (cc9.findings.find((f: any) => f.target === t) ?? {}) as any;
    same("ط.٣ **على النقاط الحقيقية**: القيودُ الثلاثة في «قيود المعاينة»، **والبرنامجُ المنزليّ مخالفٌ للالتواء وحده**، وبطاقةُ اليد على القدم للانحناء، وبطاقةُ الثقل للرفع",
      [cc9.constraints.map((c: any) => c.key).sort(), [v9("texts:home_program").kind, v9("texts:home_program").constraints], [v9(`exercise:1:${C123}`).kind, v9(`exercise:1:${C123}`).constraints],
        [v9(`exercise:2:${CW}`).kind, v9(`exercise:2:${CW}`).constraints]],
      [["no_lifting", "no_trunk_flexion", "no_trunk_twist"], ["violation", ["no_trunk_twist"]], ["violation", ["no_trunk_flexion"]], ["violation", ["no_lifting"]]]);
    const unver9 = cc9.findings.filter((f: any) => f.kind === "unverified").map((f: any) => f.target);
    if (unver9.length) await fix(Number(pl9.id), { reviewTargets: unver9 });
    const ap9 = await approve(Number(pl9.id), []);
    const sum9 = ((await call("GET", `/api/physio/plans/${pl9.id}/plan-view`, S.sup)).json?.summary ?? []).find((x: any) => x.key === "safety")?.textAr ?? "";
    same("ط.٤ **الاعتمادُ محجوبٌ بكلّ بندٍ مخالف** — والبرنامجُ المنزليّ منها — **وخلاصةُ الطبيب تذكر القيودَ الثلاثة منفصلة**",
      [ap9.status, ap9.json?.code, (ap9.json?.blocking ?? []).map((b: any) => b.target).includes("texts:home_program"), /انحناء/.test(sum9), /التواء/.test(sum9), /رفع/.test(sum9),
        (await planOfJob(Number((await jobsOf(p9))[0].id))).status], [409, "proposal_gates_blocking", true, true, true, true, "pending"]);

    // ══ ك. الجدولُ الفعليّ (§4.ia — مراجعةُ المالك للتجربتين ٢٨ و٢٩): التناوبُ والدوريُّ وزمنُ الزيارة يمنعان الاعتماد، والمصحَّحُ يُقبل ══════
    console.log("\n── ك. الجدولُ الفعليّ ──");
    for (const c of ["shockwaves", "tecar", "megnatik", "exercise"]) {
      if (devId[c]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], B1]);
    }
    await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use, every_days, times, display_order) VALUES
      ($1, $2, 'recommended', 35, '{}'::jsonb, 'core', NULL, NULL, 1), ($1, $3, 'optional', 10, '{"pressure":"أعلى ما يتحمّله المريض"}'::jsonb, 'core', 5, 10, 2),
      ($1, $4, 'optional', 15, '{}'::jsonb, 'adjunct', NULL, NULL, 3), ($1, $5, 'optional', 15, '{}'::jsonb, 'adjunct', NULL, NULL, 4)`,
      [P, devId.exercise, devId.shockwaves, devId.tecar, devId.megnatik]);
    const plain = () => minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no", surgery: "no" }, module: { condition: "nonspecific" } });
    const devLine = (code: string, use: string, minutes: number, extra: Record<string, unknown> = {}) => ({ device_code: code, use, minutes, every_days: null, times: null,
      btl_model_id: code === "shockwaves" ? "rswt-elite" : code === "tecar" ? "tr-elite" : code === "megnatik" ? "sis-elite" : null, program: null, fallback: [], evidence: null,
      reason_ar: `سببٌ خاصّ بهذا المريض لجهاز ${code}`, reason_en: "patient-specific", reassess_ar: "يُعاد النظر بعد 6 جلسات إن لم ينقص الألم", ...extra });
    const planK = (devices: unknown[], dose: Record<string, unknown>) => ({ ...plan("امشِ عشرين دقيقة يومياً"), precautions_ar: "تدرّج بالألم", devices,
      dose: { total_sessions: 18, sessions_per_week: 6, session_minutes: 50, why_en: "visits for this patient", ...dose } });
    //  «٢٩»: الموجاتُ كلَّ ٥ أيّام × ١٠ في ١٨ × ٦ — لا تتّسع (٤ في الخطّة)، ويومَ الموجات ودورُ المغناطيس ٣٠ + ١٠ + ١٥ = ٥٥ > ٥٠.
    const K29 = planK([devLine("exercise", "core", 30), devLine("shockwaves", "core", 10, { every_days: 5, times: 10 }), devLine("tecar", "adjunct", 15), devLine("megnatik", "adjunct", 15)], {});
    const pK = await patient("فاضل جاسم");
    await sign(pK, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel();
    for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", K29)]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jK = (await jobsOf(pK))[0];
    const roundsK = calls.filter((c) => c.role === "writer").slice(1).map((c) => { const t = JSON.stringify(c.body); return [t.includes("periodic_exceeds_block"), t.includes("session_minutes_exceeded")]; });
    const plK = await planOfJob(Number(jK.id));
    same("ك.١ **«٢٩» حرفياً: الكاتبُ يُعاد إليه التعارضان في كلّ جولة** (الموجاتُ لا تتّسع، وزمنُ يوم الموجات ٥٥ > ٥٠)، والاقتراحُ يُحفظ للتصحيح",
      [roundsK, jK.status, Boolean(plK)], [[[true, true], [true, true]], "succeeded", true]);
    const scK = (await proposal(Number(plK.id))).constraintCheck?.schedule;
    same("ك.٢ §4.jk — **التعارضان تنبيهان في «جدول الأجهزة» لا يحجبان الاعتماد** (بالرمزين ونصّ «تتّسع لـ٤ مرّات»)",
      [(scK?.issues ?? []).map((b: any) => b.code).sort(), (scK?.issues ?? []).map((b: any) => b.blocking), (scK?.issues ?? []).some((b: any) => /تتّسع لـ4 مرّات/.test(b.reasonAr))],
      [["periodic_exceeds_block", "session_minutes_exceeded"], [false, false], true]);
    const pvK = (await call("GET", `/api/physio/plans/${plK.id}/plan-view`, S.sup)).json;
    same("ك.٣ **الورقةُ تقول الحقيقةَ نفسَها**: «لا يبدأ التنفيذ» بالتعارضين، والتيكارُ والمغناطيسُ «أحدهما فقط» بالتناوب، والموجاتُ 4 في الخطّة ويبقى 6 — مرّةً واحدة في عمود العدد لا في التكرار أيضاً",
      [(pvK.exec?.diagnosis?.blockers ?? []).length >= 2, pvK.exec?.devices?.find((d: any) => d.deviceCode === "tecar")?.alternates?.length,
        /بالتناوب/.test(pvK.exec?.devices?.find((d: any) => d.deviceCode === "megnatik")?.frequency ?? ""), pvK.exec?.devices?.find((d: any) => d.deviceCode === "shockwaves")?.count, /ويبقى/.test(pvK.exec?.devices?.find((d: any) => d.deviceCode === "shockwaves")?.frequency ?? ""),
        (pvK.exec?.devices ?? []).some((d: any) => d.deviceCode === "exercise"), /أعلى ما يتحمّله المريض/.test(pvK.exec?.devices?.find((d: any) => d.deviceCode === "shockwaves")?.intensity ?? "") && !/[a-z]{3,}:/i.test(pvK.exec?.devices?.find((d: any) => d.deviceCode === "shockwaves")?.intensity ?? "")],
      [true, 1, true, "4 في الخطّة — ويبقى 6 لا تتّسع لها", false, false, true]);
    //  التصحيحُ: عددٌ فرديّ يتّسع (٤ — والتباعدُ كما هو) ودقائقُ التمرين ٢٥ ⟵ يُقبل.
    const fxK = await fix(Number(plK.id), { deviceSchedule: [{ deviceCode: "shockwaves", times: 4 }, { deviceCode: "exercise", minutes: 25 }] });
    let apK2 = await approve(Number(plK.id));
    if (apK2.json?.code === "proposal_changed") apK2 = await approve(Number(plK.id));
    const vK = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [plK.id]))[0]?.snapshot;
    same("ك.٤ **والمصحَّحُ يُقبل**: بلا مانعٍ بعد التصحيح، والنسخةُ ١ بالعدد الفرديّ ٤ والتباعد ٥ ودقائق التمرين ٢٥",
      [fxK.status, (fxK.json?.blocking ?? []).length, apK2.status, vK?.devices?.find((d: any) => d.deviceCode === "shockwaves")?.times,
        vK?.devices?.find((d: any) => d.deviceCode === "shockwaves")?.everyDays, vK?.devices?.find((d: any) => d.deviceCode === "exercise")?.minutes],
      [200, 0, 200, 4, 5, 25]);
    //  «٢٨» حرفياً: ١٨ × ٥ والتمرين ٣٥ والتيكارُ والمغناطيسُ مساعدان ⟵ يتناوبان: ٥٠ دقيقة — والورقةُ لا تقول «كلّ جلسة» لكليهما.
    const K28 = planK([devLine("exercise", "core", 35), devLine("tecar", "adjunct", 15), devLine("megnatik", "adjunct", 15)], { sessions_per_week: 5 });
    const p28 = await patient("حسن كاظم");
    await sign(p28, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); queues.writer.push(msg([tu("submit_plan", K28)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl28 = await planOfJob(Number((await jobsOf(p28))[0].id));
    const pv28 = (await call("GET", `/api/physio/plans/${pl28.id}/plan-view`, S.sup)).json;
    same("ك.٥ **«٢٨» حرفياً: البديلان لا يجتمعان** — زيارتان من ٥٠ دقيقة بالتناوب، بلا مانع، والجهازان «أحدهما فقط» لا «كلّ جلسة»",
      [(pv28.exec?.schedule?.templates ?? []).map((t: any) => t.minutes), (pv28.exec?.diagnosis?.blockers ?? []).length,
        (pv28.exec?.devices ?? []).map((d: any) => [d.deviceCode, d.alternates.length > 0, /كلّ جلسة/.test(d.frequency), d.count])],
      [[50, 50], 0, [["tecar", true, false, "9 زيارات"], ["megnatik", true, false, "9 زيارات"]]]);
    //  تحقّقُ المالك على النسخة المنشورة: جرعةُ المركز بلا تكرارٍ يوميّ، والتكرارُ للبيت، والمرحلتان المتطابقتان صفٌّ واحد.
    const ex28 = (pv28.exec?.exercises ?? []) as any[];
    const ctaC = ex28.filter((r) => r.group === "center" && r.nameAr === "انقباضُ عضلات البطن مستلقياً");
    const ctaH = ex28.find((r) => r.group === "home" && r.nameAr === "انقباضُ عضلات البطن مستلقياً");
    const c65 = ex28.find((r) => r.group === "center" && r.nameAr === "رفع مقدّمة القدم جالساً");
    same("ك.٩ **جرعةُ الزيارة لا تحمل «يومياً»** — «انقباضُ البطن» في المركز صفٌّ واحد للمرحلتين (الجلسات 1–18 بعد إعادة توزيع المراحل على 18) بجرعة الزيارة، و«مرّتان يومياً» في صفّ البيت؛ و«يوماً بعد يوم في المركز» تبقى للمركز — **والقرارُ منظّم (§4.ib)**: البيتُ من أرقامه، و«لا بيت» للتمرين الذي لا يصلح للبيت فلا «يحتاج تحديداً» (القديمُ بلا قرار في «ص.١»)",
      [ctaC.length, ctaC[0]?.phases, /^المراحل 1، 2 · الجلسات 1–18 · في كلّ زيارة$/.test(ctaC[0]?.when ?? ""), /يومي/.test(ctaC[0]?.dose ?? ""), ctaC[0]?.targets?.length, ctaH?.when, /يومي/.test(ctaH?.dose ?? ""),
        /يوماً بعد يوم في المركز/.test(c65?.dose ?? ""), (c65?.needs ?? []).some((n: string) => /مرّتان يومياً/.test(n) && /يحتاج تحديداً/.test(n)), pv28.exec?.homeProgram],
      [1, [1, 2], true, false, 2, "في البيت — مرّتان يومياً", false, true, false, "امشِ عشرين دقيقة يومياً"]);
    //  والاثنان «أساسيّ» في كلّ زيارة (البروتوكولُ يسمح بالأساسيّ لهما هنا) ⟵ ٦٥ > ٥٠ مانع.
    await q(`UPDATE physio_protocol_devices SET centre_use = 'core' WHERE protocol_id = $1 AND device_id IN ($2, $3)`, [P, devId.tecar, devId.megnatik]);
    const K28b = planK([devLine("exercise", "core", 35), devLine("tecar", "core", 15), devLine("megnatik", "core", 15)], { sessions_per_week: 5 });
    const p28b = await patient("علي ناصر");
    await sign(p28b, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", K28b)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl28b = await planOfJob(Number((await jobsOf(p28b))[0].id));
    const ap28b = await approve(Number(pl28b.id));
    same("ك.٦ **وجمعُ الجهازين في كلّ زيارة يتجاوز الدقائق** ⟵ §4.jk: يُعتمد بتنبيه «زمنُ الزيارة ٦٥ دقيقة» والنسخةُ ١ تُكتب",
      [ap28b.status, (ap28b.json?.warnings ?? []).some((w: string) => /65 دقيقة/.test(w)),
        (await q(`SELECT 1 FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [pl28b.id])).length], [200, true, 1]);
    await q(`UPDATE physio_protocol_devices SET centre_use = 'adjunct' WHERE protocol_id = $1 AND device_id IN ($2, $3)`, [P, devId.tecar, devId.megnatik]);
    //  «يُكمَل بعد الزيارات» صراحةً بدل العدد الفرديّ ⟵ يُقبل، والبرنامجُ أطولُ من الزيارات.
    const sch = planSchedule({ totalSessions: 18, sessionsPerWeek: 6, sessionMinutes: 50, devices: [
      { deviceCode: "exercise", use: "core", minutes: 25, everyDays: null, times: null },
      { deviceCode: "shockwaves", use: "core", minutes: 10, everyDays: 5, times: 10, afterBlock: true, protocolEveryDays: 5, protocolTimes: 10 },
      { deviceCode: "tecar", use: "adjunct", minutes: 15, everyDays: null, times: null }, { deviceCode: "megnatik", use: "adjunct", minutes: 15, everyDays: null, times: null }] });
    same("ك.٧ **«يُكمَل بعد الزيارات» قرارٌ صريح يُقبل**: ٤ في الخطّة ثمّ ٦ زياراتٍ وحدها، والبرنامجُ نحو ٤٦ يوماً، بلا مانع",
      [sch.periodic[0].inBlock.length, sch.periodic[0].afterBlock, sch.programDays, sch.issues.filter((i) => i.kind === "blocking").length], [4, 6, 46, 0]);
    //  مراجعةُ Codex على #863: (١) مساعدٌ بلا شرط إعادة نظر يمنع الاعتمادَ فعلاً (لا تنبيهاً)، والتصحيحُ بكتابته يُقبل؛
    //  (٢) «يُكمَل بعد الزيارات» لغير الموجات الصادمة يُردّ في التصحيح (التنفيذُ لا ينفّذه لغيرها).
    const K10 = planK([devLine("exercise", "core", 35), devLine("tecar", "adjunct", 15, { reassess_ar: null })], { sessions_per_week: 6 });
    const p10 = await patient("ماجد سالم");
    await sign(p10, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let k = 0; k < 3; k++) queues.writer.push(msg([tu("submit_plan", K10)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl10 = await planOfJob(Number((await jobsOf(p10))[0].id));
    const sc10 = (await proposal(Number(pl10.id))).constraintCheck?.schedule;
    const ab10 = await fix(Number(pl10.id), { deviceSchedule: [{ deviceCode: "tecar", afterBlock: true }] });
    const fx10 = await fix(Number(pl10.id), { deviceSchedule: [{ deviceCode: "tecar", reassessAr: "يُعاد النظر بعد 6 جلسات: إن لم يخفّ التشنّج يُوقف" }] });
    let ap10b = await approve(Number(pl10.id));
    if (ap10b.json?.code === "proposal_changed") ap10b = await approve(Number(pl10.id));
    const v10 = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [pl10.id]))[0]?.snapshot;
    same("ك.١٠ **المساعدُ بلا شرط إعادة نظر تنبيهٌ في «جدول الأجهزة»** (§4.jk — كان ٤٠٩) و«يُكمَل بعد الزيارات» للتيكار يُردّ ٤٠٠، وكتابةُ الشرط في التصحيح تُقبل والنسخةُ ١ تحمله",
      [(sc10?.issues ?? []).map((b: any) => [b.code, b.blocking]), ab10.status, fx10.status, ap10b.status, v10?.devices?.find((d: any) => d.deviceCode === "tecar")?.reassessAr],
      [[["adjunct_reassess_missing", false]], 400, 200, 200, "يُعاد النظر بعد 6 جلسات: إن لم يخفّ التشنّج يُوقف"]);
    //  مراجعةُ Codex على #867: المانعُ له بابُ تصحيحٍ في الواجهة — «جدول الأجهزة» يقرأ الموانعَ والأجهزةَ من الاقتراح، والإزالةُ منه لا ترفع «صُحِّح للقيود».
    const K11 = planK([devLine("exercise", "core", 35), devLine("tecar", "adjunct", 15, { reason_ar: "مساعد", reassess_ar: null })], { sessions_per_week: 6 });
    const p11 = await patient("رائد حميد");
    await sign(p11, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let k = 0; k < 3; k++) queues.writer.push(msg([tu("submit_plan", K11)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl11 = await planOfJob(Number((await jobsOf(p11))[0].id));
    const sc11 = (await proposal(Number(pl11.id))).constraintCheck?.schedule;
    const rm11 = await fix(Number(pl11.id), { deviceSchedule: [{ deviceCode: "tecar", remove: true }] });
    const sc11b = (await proposal(Number(pl11.id))).constraintCheck?.schedule;
    const res11 = (await q(`SELECT result FROM physio_agent_jobs WHERE id = (SELECT agent_job_id FROM physio_plans WHERE id = $1)`, [pl11.id]))[0]?.result;
    let ap11 = await approve(Number(pl11.id));
    if (ap11.json?.code === "proposal_changed") ap11 = await approve(Number(pl11.id));
    const v11 = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [pl11.id]))[0]?.snapshot;
    //  **وقاعدةُ سليم ٢٠٢٦-١٢-٠٣** (الأجهزةُ مطلوبة): إزالةُ الجهاز الوحيد تُقبل في الجدول — و§4.jj (قرارُ المالك ٢٠٢٦-١٢-٠٨): **الاعتمادُ يمرّ بتنبيه** «لا جهاز».
    same("ك.١١ **«جدول الأجهزة» في الاقتراح** يحمل مانعَي التيكار (السببُ والشرط) وأجهزتَه، وإزالتُه من «deviceSchedule» تُقبل فلا مانعَ جدول، ولا تكتب «صُحِّح للقيود» بل «صُحِّح الجدول» — وبلا جهازٍ باقٍ يُعتمد بتنبيه «لا جهازَ في الخطّة»",
      [(sc11?.issues ?? []).map((i: any) => i.code).sort(), (sc11?.devices ?? []).map((d: any) => d.deviceCode), rm11.status, (sc11b?.issues ?? []).length,
        Boolean(res11?.final?.constraintFix), Boolean(res11?.final?.scheduleFix), ap11.status, (ap11.json?.warnings ?? []).some((w: string) => w.includes("لا جهازَ في الخطّة")), v11 != null],
      [["adjunct_reason_missing", "adjunct_reassess_missing"], ["tecar"], 200, 0, false, true, 200, true, true]);
    //  **التجربة ٣١** (طلبُ المالك): سببُ التيكار «في المرحلة الأولى» والجدولُ «كلّ جلسة» — الكاتبُ يُعاد إليه التعارضُ في كلّ جولة، والاعتمادُ يُحجب،
    //  ولا يُفترض نطاق؛ والتصحيحُ بنطاقٍ صريح يوافق المرحلة يُقبل، والصفُّ والورقةُ والتنفيذُ بالنطاق نفسِه. ونسخةُ الكاتب بالنطاق الموافق تُقبل كما هي.
    const R31 = "يُعطى التيكار قبل التمرين لتسهيل الحركة في المرحلة الأولى";
    const K31 = planK([devLine("exercise", "core", 30), devLine("tecar", "adjunct", 15, { reason_ar: R31 })], { sessions_per_week: 3, session_minutes: 45 });
    const p31 = await patient("سعد عبد الله");
    await sign(p31, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let k = 0; k < 3; k++) queues.writer.push(msg([tu("submit_plan", K31)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j31 = (await jobsOf(p31))[0];
    const rounds31 = calls.filter((c) => c.role === "writer").slice(1).map((c) => JSON.stringify(c.body).includes("device_range_conflict"));
    const pl31 = await planOfJob(Number(j31.id));
    const sc31 = (await proposal(Number(pl31.id))).constraintCheck?.schedule;
    const ph1 = (sc31?.phases ?? []).find((x: any) => x.position === 1);
    const pv31 = (await call("GET", `/api/physio/plans/${pl31.id}/plan-view`, S.sup)).json;
    const tec31 = (pv31.exec?.devices ?? []).find((x: any) => x.deviceCode === "tecar");
    same("ك.١٢ **«٣١» حرفياً: التعارضُ يُعاد إلى الكاتب في كلّ جولة وتنبيهٌ للمعتمِد** (§4.jk — كان ٤٠٩ `device_range_conflict`)، والورقةُ تقوله «لا يبدأ التنفيذ» وتطبع ما في الجدول بلا افتراض، ولوحُ «جدول الأجهزة» يحمل التيكارَ ومراحلَ الخطّة",
      [rounds31, (sc31?.issues ?? []).map((b: any) => b.blocking), (pv31.exec?.diagnosis?.blockers ?? []).some((b: string) => /المرحلة الأولى/.test(b) && /يقصره على الزيارات/.test(b) && b.includes(`\u2066${ph1?.sessionFrom}–${ph1?.sessionTo}\u2069`)),
        tec31?.frequency, (sc31?.issues ?? []).map((i: any) => i.code), Boolean(ph1?.sessionFrom && ph1?.sessionTo)],
      [[true, true], [false], true, "كلّ جلسة (المساعدُ الوحيد)", ["device_range_conflict"], true]);
    const bad31 = await fix(Number(pl31.id), { deviceSchedule: [{ deviceCode: "tecar", visitsFrom: ph1.sessionFrom, visitsTo: ph1.sessionTo + 1 }] });
    const scBad31 = (await proposal(Number(pl31.id))).constraintCheck?.schedule;
    const fx31 = await fix(Number(pl31.id), { deviceSchedule: [{ deviceCode: "tecar", visitsFrom: ph1.sessionFrom, visitsTo: ph1.sessionTo }] });
    let ap31b = await approve(Number(pl31.id));
    if (ap31b.json?.code === "proposal_changed") ap31b = await approve(Number(pl31.id));
    const v31 = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [pl31.id]))[0]?.snapshot;
    const row31 = (await q(`SELECT pd.visits_from, pd.visits_to FROM physio_plan_devices pd JOIN devices d ON d.id = pd.device_id WHERE pd.plan_id = $1 AND d.code = 'tecar'`, [pl31.id]))[0];
    const pv31b = (await call("GET", `/api/physio/plans/${pl31.id}/plan-view`, S.sup)).json;
    const span = `${ph1.sessionFrom}–${ph1.sessionTo}`;
    same("ك.١٣ **والنطاقُ الصريح**: نطاقٌ لا يوافق المرحلة يبقى تنبيهاً (§4.jk)، والموافقُ يُقبل والنسخةُ ١ وصفُّ الخطّة يحملانه، والورقةُ «كلّ جلسة في الزيارات …» بعددها",
      [[bad31.status, ...(scBad31?.issues ?? []).map((b: any) => b.code)], fx31.status, (fx31.json?.blocking ?? []).length, ap31b.status, [v31?.devices?.find((x: any) => x.deviceCode === "tecar")?.visitsFrom, v31?.devices?.find((x: any) => x.deviceCode === "tecar")?.visitsTo],
        [row31?.visits_from, row31?.visits_to], (pv31b.exec?.devices ?? []).find((x: any) => x.deviceCode === "tecar")?.frequency?.replace(/[\u2066\u2069]/g, ""), (pv31b.exec?.devices ?? []).find((x: any) => x.deviceCode === "tecar")?.count],
      [[200, "device_range_conflict"], 200, 0, 200, [ph1.sessionFrom, ph1.sessionTo], [ph1.sessionFrom, ph1.sessionTo], `كلّ جلسة في الزيارات ${span}`, `${ph1.sessionTo - ph1.sessionFrom + 1} زيارات`]);
    //  الكاتبُ نفسُه بنطاقٍ صريحٍ موافق ⟵ جولةٌ واحدة بلا إعادة، والاعتمادُ مباشرة.
    const p31c = await patient("مهند فلاح");
    await sign(p31c, "ألم أسفل الظهر المزمن غير النوعي", plain());
    const K31c = planK([devLine("exercise", "core", 30), devLine("tecar", "adjunct", 15, { reason_ar: R31, visits_from: ph1.sessionFrom, visits_to: ph1.sessionTo })], { sessions_per_week: 3, session_minutes: 45 });
    resetModel(); queues.writer.push(msg([tu("submit_plan", K31c)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl31c = await planOfJob(Number((await jobsOf(p31c))[0].id));
    let ap31c = await approve(Number(pl31c.id));
    if (ap31c.json?.code === "proposal_changed") ap31c = await approve(Number(pl31c.id));
    same("ك.١٤ **ونسخةُ الكاتب بالنطاق الموافق تُقبل كما هي**: جولةُ كتابةٍ واحدة والاعتمادُ ٢٠٠",
      [calls.filter((c) => c.role === "writer").length, ap31c.status], [1, 200]);
    //  §4.is — **تصحيحُ الجدول بالسطر**: استعمالان للتيكار (`pre` بلا شرط إعادة نظر و`post` بشرطه) — المانعُ على `tecar#pre` وحده، والشرطُ يُكتب فيه
    //  وحده، وإزالةُ `post` لا تزيل `pre`. (كانت المطابقةُ بالرمز: الشرطُ على أوّل تيكار، والإزالةُ تمحو الاثنين.)
    await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use, display_order, variant_key, variant_ar, variant_en) VALUES
      ($1, $2, 'optional', 15, '{}'::jsonb, 'adjunct', 5, 'pre', 'قبل التمرين', 'before exercise'), ($1, $2, 'optional', 15, '{}'::jsonb, 'adjunct', 6, 'post', 'بعد التمرين', 'after exercise'),
      ($1, $2, 'optional', 15, '{}'::jsonb, 'adjunct', 7, 'mid', 'أثناء التمرين', 'during exercise')`, [P, devId.tecar]);
    const K15 = planK([devLine("exercise", "core", 35), devLine("tecar", "adjunct", 15, { variant_key: "pre", reassess_ar: null }),
      devLine("tecar", "adjunct", 15, { variant_key: "post", reassess_ar: "يُعاد النظر بعد 6 جلسات: إن لم يخفّ الألم يُوقف" }),
      devLine("tecar", "adjunct", 15, { variant_key: "mid", reassess_ar: "يُعاد النظر بعد 6 جلسات: إن لم يخفّ الألم يُوقف" })], { sessions_per_week: 6 });
    const p15 = await patient("سطران للتيكار");
    await sign(p15, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let k = 0; k < 3; k++) queues.writer.push(msg([tu("submit_plan", K15)])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const pl15 = await planOfJob(Number((await jobsOf(p15))[0].id));
    const sc15 = (await proposal(Number(pl15.id))).constraintCheck?.schedule;
    const R15 = "يُعاد النظر بعد 4 جلسات: إن لم يتحسّن المدى يُوقف";
    const fx15 = await fix(Number(pl15.id), { deviceSchedule: [{ deviceCode: "tecar", variantKey: "pre", reassessAr: R15 }] });
    const rm15 = await fix(Number(pl15.id), { deviceSchedule: [{ deviceCode: "tecar", variantKey: "post", remove: true }] });
    const rmc15 = await fix(Number(pl15.id), { removeDevices: ["tecar#mid"] });
    const res15 = (await q(`SELECT result FROM physio_agent_jobs WHERE id = (SELECT agent_job_id FROM physio_plans WHERE id = $1)`, [pl15.id]))[0]?.result;
    const devs15 = (res15?.final?.regated?.snapshot?.devices ?? []) as any[];
    same("ك.١٥ **تصحيحُ «جدول الأجهزة» بالسطر**: مانعُ الشرط على `tecar#pre` وحده واللوحُ يحمل الاستعمالاتِ بمفاتيحها، والشرطُ يُكتب في `pre` وحده، وإزالةُ `post` من الجدول و`mid` من لوح القيود تُبقي `pre`",
      [(sc15?.issues ?? []).filter((i: any) => i.code === "adjunct_reassess_missing").map((i: any) => i.target),
        (sc15?.devices ?? []).filter((d: any) => d.deviceCode === "tecar").map((d: any) => d.variantKey ?? ""),
        fx15.status, rm15.status, rmc15.status, devs15.filter((d) => d.deviceCode === "tecar").map((d) => [d.variantKey ?? "", d.reassessAr])],
      [["device:tecar#pre"], ["pre", "post", "mid"], 200, 200, 200, [["pre", R15]]]);
    await q(`DELETE FROM physio_protocol_devices WHERE protocol_id = $1 AND device_id = $2 AND variant_key IN ('pre', 'post', 'mid')`, [P, devId.tecar]);
    //  عرضُ التجربة (المسؤولُ وحده) يقرأ الجدولَ نفسَه: الأجهزةُ في ورقته كما في «الخطّة كاملة» للاقتراح نفسِه، وغيرُ قابلٍ للتنفيذ.
    const srcJ = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [jK.id]))[0];
    const evalRow = (await q(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, status, finished_at, started_at, result)
      VALUES ($1, $2, $3, 'eval', 'eval', $4, 'succeeded', now(), now(), $5::jsonb) RETURNING id`,
      [pK, srcJ.exam_id, srcJ.branch_id, srcJ.exam_fingerprint, JSON.stringify({ eval: { outcome: "plan" }, proposal: { accepted: null, acceptedGated: srcJ.result?.final?.gated } })]))[0];
    const ev = await call("GET", `/api/physio/opus-jobs/${evalRow.id}/eval-plan-view`, S.admin);
    const evNo = await call("GET", `/api/physio/opus-jobs/${evalRow.id}/eval-plan-view`, S.sup);
    same("ك.٨ **مصدرٌ واحد للشاشة والطباعة وملخّص التجربة**: أجهزةُ ورقة التجربة = أجهزةُ «الخطّة كاملة» للاقتراح نفسِه، وتكرارُ الملخّص منه، و«غيرُ قابلٍ للتنفيذ» بالتعارضين، ولغير المسؤول ٤٠٣",
      [ev.status, JSON.stringify(ev.json?.exec?.devices) === JSON.stringify(pvK.exec?.devices),
        (ev.json?.evalMeta?.devices ?? []).filter((d: any) => d.code !== "exercise").map((d: any) => d.frequencyAr + "#" + d.countAr).join("|") === (ev.json?.exec?.devices ?? []).map((d: any) => d.frequency + "#" + d.count).join("|"),
        ev.json?.evalMeta?.executable, (ev.json?.evalMeta?.scheduleIssues ?? []).filter((x: any) => x.kind === "blocking").map((x: any) => x.code).sort(), evNo.status],
      [200, true, true, false, ["periodic_exceeds_block", "session_minutes_exceeded"], 403]);

    // ══ ص. الجرعةُ المنظّمة وزمنُ المراحل (§4.ib) ═══════════════════════════════════════════════════════════
    console.log("\n── ص. جرعةُ الزيارة وتكرارُ البيت منفصلان، وزمنُ المراحل ──");
    //  بطاقةُ «إمالة الحوض» الحقيقية من المكتبة (ترحيل ١١٩ — كما في التجربة ٢٨): «مرّتان يومياً.» نصُّ جرعتها، وصورتُها منها.
    const PT = Number((await q(`SELECT id FROM physio_exercises WHERE code = 'pelvic-tilt'`))[0]?.id ?? 0);
    const ptCard = (await q(`SELECT dose_note, sets, reps, hold_seconds, images FROM physio_exercises WHERE id = $1`, [PT]))[0];
    await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ((SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND position = 1), $2, 9, 2, 10)`, [P, PT]);
    const planS = (doses: unknown[]) => ({ ...planK([devLine("exercise", "core", 35), devLine("tecar", "adjunct", 15)], { sessions_per_week: 5 }), exercise_doses: doses });
    const ptName = (r: any) => r.nameAr === "إمالة الحوض للخلف في الاستلقاء";
    //  ص.١ — القديمُ بلا قرار: كلُّ جولةٍ تعيده إلى الكاتب، والأخيرةُ تحفظه وتحجب الاعتماد، والقراءةُ كما كانت.
    const pS1 = await patient("إمالة بلا قرار");
    await sign(pS1, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", planS(STRUCTURED_DOSES))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jS1 = (await jobsOf(pS1))[0];
    const plS1 = await planOfJob(Number(jS1.id));
    const roundsS1 = calls.filter((c) => c.role === "writer").slice(1).map((c) => JSON.stringify(c.body).includes("exercise_dose_unstructured"));
    const pvS1 = (await call("GET", `/api/physio/plans/${plS1.id}/plan-view`, S.sup)).json;
    const apS1 = await approve(Number(plS1.id));
    same("ص.١ **«مرّتان يومياً» في جرعة الزيارة بلا قرارٍ منظّم ⟵ يُعاد إلى الكاتب في كلّ جولة**، والأخيرةُ تُحفظ مقترحاً، والورقةُ «لا يبدأ التنفيذ»، **والاعتمادُ ٤٠٩**",
      [ptCard?.dose_note, roundsS1, Boolean(plS1), (pvS1.exec?.diagnosis?.blockers ?? []).some((b: string) => /إمالة الحوض/.test(b) && /منفصلين/.test(b)),
        apS1.status, (apS1.json?.blocking ?? []).map((b: any) => b.code).filter((c: string) => c.startsWith("exercise_")),
        //  والقراءةُ القديمة (بلا قرار) كما كانت: «يومياً» تخرج من جرعة الزيارة إلى صفّ البيت.
        /يومي/.test((pvS1.exec?.exercises ?? []).find((r: any) => r.group === "center" && ptName(r))?.dose ?? "x يومي"),
        (pvS1.exec?.exercises ?? []).find((r: any) => r.group === "home" && ptName(r))?.when],
      ["مرّتان يومياً.", [true, true], true, true, 409, ["exercise_dose_unstructured"], false, "في البيت — مرّتان يومياً"]);
    //  ص.٢ — المعتمِدُ يصحّح: ملاحظةُ زيارةٍ تحمل تكراراً تُرفض بمانعها، والقرارُ الصحيح يُقبل.
    const fxBad = await fix(Number(plS1.id), { exerciseDose: [{ phase: 1, exerciseId: PT, sets: 2, reps: 10, holdSeconds: 3, restSeconds: null, visitNote: "مرّتان يومياً", home: null }] });
    const apBad = await approve(Number(plS1.id));
    const schBad = (await proposal(Number(plS1.id)))?.constraintCheck?.schedule?.exercises?.find((x: any) => x.exerciseId === PT);
    const fxNoHome = await fix(Number(plS1.id), { exerciseDose: [{ phase: 1, exerciseId: PT, sets: 2, reps: 10, holdSeconds: 3, restSeconds: null, visitNote: null, home: { timesPerDay: null, daysPerWeek: null, noteAr: "بلا عدد" } }] });
    const fxWrongEx = await fix(Number(plS1.id), { exerciseDose: [{ phase: 1, exerciseId: 999999, sets: 2, reps: 10, holdSeconds: 3, restSeconds: null, visitNote: null, home: null }] });
    same("ص.٢ **خلطُ التكرار المنزليّ بجرعة الزيارة يُرفض**: ملاحظةُ زيارةٍ «مرّتان يومياً» ⟵ مانع `exercise_visit_dose_mixed` والاعتمادُ ٤٠٩، وبيتٌ بلا عدد ⟵ `exercise_home_dose_invalid`، وتمرينٌ ليس في الخطّة ⟵ ٤٠٠",
      [fxBad.status, (fxBad.json?.blocking ?? []).map((b: any) => b.code).filter((c: string) => c.startsWith("exercise_")), apBad.status,
        (apBad.json?.blocking ?? []).map((b: any) => b.code).filter((c: string) => c.startsWith("exercise_")),
        (fxNoHome.json?.blocking ?? []).map((b: any) => b.code).filter((c: string) => c.startsWith("exercise_")), fxWrongEx.status, fxWrongEx.json?.code,
        //  والمحرّرُ يعرف القرارَ القائم «لا بيت» (مراجعةُ Codex على #872) — فلا يرسل بيتاً بلا عدد حين يُصحَّح النصُّ وحده.
        [schBad?.structured, schBad && "home" in schBad ? schBad.home : "absent"]],
      [200, ["exercise_visit_dose_mixed"], 409, ["exercise_visit_dose_mixed"], ["exercise_home_dose_invalid"], 400, "correction_invalid", [true, null]]);
    //  ص.٣ — إمالةُ الحوض من التجربة ٢٨ منظّمةً: الزيارةُ بأرقامها والبيتُ مرّتان يومياً — يُعتمد، والورقةُ بأقسامها الأربعة، والصورةُ من المكتبة.
    const fxOk = await fix(Number(plS1.id), { exerciseDose: [{ phase: 1, exerciseId: PT, sets: 2, reps: 10, holdSeconds: 3, restSeconds: null, visitNote: null, home: { timesPerDay: 2, daysPerWeek: 7, noteAr: null } }] });
    let apOk = await approve(Number(plS1.id));
    if (apOk.json?.code === "proposal_changed") apOk = await approve(Number(plS1.id));
    const vS = (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 AND version = 1`, [plS1.id]))[0]?.snapshot;
    const vPT = vS?.phases?.[0]?.exercises?.find((x: any) => x.exerciseId === PT);
    const liveS = (await q(`SELECT ppe.dose_structured, ppe.visit_note, ppe.home_times_per_day, ppe.home_days_per_week, ppe.dose_note FROM physio_plan_phase_exercises ppe
      JOIN physio_plan_phases pp ON pp.id = ppe.phase_id WHERE pp.plan_id = $1 AND ppe.exercise_id = $2`, [plS1.id, PT]))[0];
    const pvS = (await call("GET", `/api/physio/plans/${plS1.id}/plan-view`, S.sup)).json;
    const exS = (pvS.exec?.exercises ?? []) as any[];
    const ptC = exS.find((r) => r.group === "center" && ptName(r));
    const ptH = exS.find((r) => r.group === "home" && ptName(r));
    same("ص.٣ **إمالةُ الحوض (التجربة ٢٨) منظّمةً تُعتمد**: النسخةُ ١ والصفُّ الحيّ يحملان القرار (لا نصَّ جرعةٍ مختلطاً)، وصفُّ المركز «2 × 10 · ثبات 3 ث» بلا «يومياً»، وصفُّ البيت «مرّتان يومياً»",
      [fxOk.status, (fxOk.json?.blocking ?? []).length, apOk.status, vPT?.doseStructured, vPT?.doseNote ?? null, vPT?.home ? [vPT.home.timesPerDay, vPT.home.daysPerWeek, vPT.home.noteAr] : null,
        [liveS?.dose_structured, liveS?.visit_note, liveS?.home_times_per_day, liveS?.home_days_per_week, liveS?.dose_note],
        /يومي/.test(ptC?.dose ?? ""), /2/.test(ptC?.dose ?? "") && /10/.test(ptC?.dose ?? "") && /3/.test(ptC?.dose ?? ""), ptH?.when, (ptC?.needs ?? []).length],
      [200, 0, 200, true, null, [2, 7, null], [true, null, 2, 7, null], false, true, "في البيت — مرّتان يومياً", 0]);
    //  الورقةُ المختصرة بأقسامها الأربعة (تشخيص · أجهزة · تمارين بصورها · توصيات) — وصورةُ البطاقة نفسُها في القديم والمنظّم.
    const imgLegacy = (pvS1.exec?.exercises ?? []).find((r: any) => r.group === "center" && ptName(r))?.image ?? null;
    same("ص.٤ **الورقةُ بأقسامها الأربعة** بعد القرار المنظّم: التشخيصُ بلا مانع، والأجهزة، والتمارينُ بصورة المكتبة نفسِها، والتوصيات",
      [typeof pvS.exec?.diagnosis?.line, (pvS.exec?.diagnosis?.blockers ?? []).length, (pvS.exec?.devices ?? []).length > 0, exS.length > 0,
        Array.isArray(pvS.exec?.tips) && pvS.exec.tips.length > 0, JSON.stringify(ptC?.image ?? null) === JSON.stringify(imgLegacy),
        Array.isArray(ptCard?.images) ? ptCard.images.length > 0 : false],
      ["string", 0, true, true, true, true, true]);
    //  ص.٥ — الخطّةُ القديمة (قبل الترحيل ٢٢٢ — بلا قرار) تُقرأ كما كانت: المعتمَدةُ لا «لا يبدأ التنفيذ» بسبب الجرعة، والتقسيمُ القديم و«يحتاج تحديداً».
    const legacy = await q(`SELECT p.id FROM physio_plans p WHERE p.id = $1`, [plS1.id]);
    await q(`UPDATE physio_plan_phase_exercises ppe SET dose_structured = false, visit_note = NULL, home_times_per_day = NULL, home_days_per_week = NULL, home_note = NULL
      FROM physio_plan_phases pp WHERE pp.id = ppe.phase_id AND pp.plan_id = $1`, [legacy[0].id]);
    const homeLegacy = (await call("GET", `/api/physio/plans/${plS1.id}`, S.sup)).json;
    const ptLive = (homeLegacy?.phases ?? []).flatMap((p: any) => p.exercises ?? []).find((x: any) => x.exerciseId === PT);
    same("ص.٥ **صفُّ خطّةٍ بلا قرار يُقرأ كالقديم**: لا قرارَ ولا بيتَ منظّماً في `getPlan`، ونصُّ البطاقة باقٍ مصدراً للعرض القديم",
      [ptLive?.doseStructured ?? false, ptLive?.home ?? null, ptLive?.visitNote ?? null], [false, null, null]);

    //  ══ ص.٩–ص.١٣ — §4.ib التكملة ٢: **لا جرعةَ تُنفَّذ ⟵ لا اعتماد** (تقريرُ وكيل كروم ٢٠٢٦-١٢-٠٥، الحالة ٢: «جرعةُ المرّة تحتاج تحديداً قبل التنفيذ»
    //  في ورقة ألم الظهر المزمن — «المشي المتدرّج» بلا أرقامٍ أصلاً). الجرعةُ قولٌ صريح: الأرقامُ أو ملاحظةُ الزيارة أو ملاحظةُ البيت — لا تخمينَ من النصّ.
    const cardRow = async (id: number) => (await q(`SELECT name_ar, sets, reps, hold_seconds, rest_seconds, dose_note FROM physio_exercises WHERE id = $1`, [id]))[0];
    const realCard = async (code: string) => Number((await q(`SELECT id FROM physio_exercises WHERE code = $1`, [code]))[0]?.id ?? 0);
    const WALK = await realCard("graded-walking"), ADL = await realCard("one-handed-adl"), PRAY = await realCard("prayer-progression-hip");
    const dx = async (id: number, over: Partial<DoseCheckExercise>): Promise<DoseCheckExercise> => {
      const c = await cardRow(id);
      return { exerciseId: id, nameAr: c.name_ar, sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null,
        card: { dose: { doseNote: c.dose_note, sets: c.sets, reps: c.reps, holdSeconds: c.hold_seconds, restSeconds: c.rest_seconds } }, ...over };
    };
    const codesOf = async (x: DoseCheckExercise) => exerciseDoseIssues([{ position: 1, exercises: [x] }]).map((i) => i.code);
    const walkBare = await dx(WALK, { doseStructured: true, visitNote: null, home: { timesPerDay: 1, daysPerWeek: 7, noteAr: null } });
    const walkIssue = exerciseDoseIssues([{ position: 1, exercises: [walkBare] }])[0];
    same("ص.٩ **القاعدةُ الواحدة** (`exerciseDosePresence`): «المشي المتدرّج» منظّماً بلا أرقامٍ ولا ملاحظة ⟵ `exercise_dose_units_missing` يسمّي التمرينَ والمرحلةَ والمركزَ والبيت؛ "
      + "وبملاحظة الزيارة «٢٠–٣٠ دقيقة» لا شيء، وبملاحظة البيت وحدها المركزُ ناقص؛ و«لا بيت» لا يُطلب له بيت؛ و«١٥–٢٠ دقيقةً في الجلسة» (البطاقة ١١٠) نصّاً قديماً جرعة؛ "
      + "والصلاةُ بملاحظةٍ صريحة جرعة؛ والقديمُ بلا نصٍّ ولا رقم ⟵ المركزُ ناقص؛ والمختلطُ رسالتُه وحدها",
      [[walkIssue?.code, walkIssue?.target, /المشي المتدرّج/.test(walkIssue?.reasonAr ?? ""), /المرحلة 1/.test(walkIssue?.reasonAr ?? ""),
        /جرعةُ الزيارة/.test(walkIssue?.reasonAr ?? ""), /في البيت/.test(walkIssue?.reasonAr ?? "")],
        await codesOf({ ...walkBare, visitNote: "٢٠–٣٠ دقيقة بسرعةٍ يستطيع فيها الكلام" }),
        exerciseDosePresence({ ...walkBare, home: { timesPerDay: 1, daysPerWeek: 7, noteAr: "٣٠ دقيقة" } }),
        exerciseDosePresence({ ...walkBare, home: null }),
        exerciseDosePresence(await dx(ADL, { doseNote: "١٥–٢٠ دقيقةً في الجلسة" })),
        await codesOf(await dx(PRAY, { doseStructured: true, visitNote: "تعليمُ الصلاة على الكرسيّ وتطبيقُها في الجلسة", home: null })),
        await codesOf(await dx(PRAY, { doseNote: null, card: { dose: { doseNote: null } } })),
        await codesOf(await dx(WALK, {})),
        exerciseDosePresence(await dx(WALK, { sets: 1 }))],
      [["exercise_dose_units_missing", `exercise:1:${WALK}`, true, true, true, true], [], { center: false, home: true }, { center: false, home: null },
        { center: true, home: null }, [], ["exercise_dose_units_missing"], ["exercise_dose_unstructured"], { center: true, home: null }]);
    //  ص.٩ب — **الرسالةُ تسمّي ما يرفع المنع وحده** (مراجعةُ التكملة ٢): البيتُ يتبع الزيارة، فلا «اكتب ملاحظةَ البيت» والزيارةُ ناقصة —
    //  كتابتُها وحدها لا ترفع المنع والرسالةُ هي هي، وملاحظةُ الزيارة وحدها ترفعه كلَّه.
    const walkHomeOnly = exerciseDoseIssues([{ position: 1, exercises: [{ ...walkBare, home: { timesPerDay: 1, daysPerWeek: 7, noteAr: "١٠ دقائق" } }] }]);
    const msgOf = (i?: DoseIssue) => [/ملاحظةَ الزيارة/.test(i?.reasonAr ?? ""), /اكتب ملاحظةَ البيت/.test(i?.reasonAr ?? ""), /«لا بيت»/.test(i?.reasonAr ?? ""),
      /تتبعها/.test(i?.reasonAr ?? "")];
    same("ص.٩ب الرسالةُ للزيارة وحدها: بلا أرقامٍ ولا ملاحظة ⟵ «ملاحظةَ الزيارة» و«تتبعها» بلا «اكتب ملاحظةَ البيت» ولا «لا بيت»؛ وبملاحظة البيت وحدها ما زال محجوباً بالرسالة نفسِها؛ "
      + "وبملاحظة الزيارة وحدها لا شيء؛ وبلا بيت الرسالةُ بلا «تتبعها»",
      [msgOf(walkIssue), walkHomeOnly.map((i) => i.code), msgOf(walkHomeOnly[0]),
        await codesOf({ ...walkBare, visitNote: "٢٠ دقيقة", home: { timesPerDay: 1, daysPerWeek: 7, noteAr: null } }),
        msgOf(exerciseDoseIssues([{ position: 1, exercises: [{ ...walkBare, home: null }] }])[0])],
      [[true, false, false, true], ["exercise_dose_units_missing"], [true, false, false, true], [], [true, false, false, false]]);
    //  ص.٩ج — **كلفةُ المانع على المكتبة كما هي** (مراجعةُ التكملة ٢): كلُّ مرحلةٍ في كلّ بروتوكول، منسوخةً كما هي، لا يقع فيها `exercise_dose_units_missing` —
    //  البطاقاتُ بلا أرقامٍ كلُّها بنصّ جرعة، والمختلطُ منها كان يُعاد إلى الكاتب قبل المانع (`exercise_dose_unstructured`). فالجولةُ الزائدة لا تقع إلّا
    //  حين يكتب الكاتبُ قراراً منظّماً بلا أرقامٍ ولا ملاحظة زيارة — وفي المسار السريع (الركبةُ وألمُ الظهر بنوعيه) كذلك.
    const libRows = await q(`SELECT p.code, ph.position, pe.exercise_id, pe.sets, pe.reps, pe.hold_seconds, pe.rest_seconds, pe.dose_note,
        e.sets AS cs, e.reps AS cr, e.hold_seconds AS ch, e.rest_seconds AS crs, e.dose_note AS cdn
      FROM physio_protocols p JOIN physio_protocol_phases ph ON ph.protocol_id = p.id
      JOIN physio_protocol_phase_exercises pe ON pe.phase_id = ph.id JOIN physio_exercises e ON e.id = pe.exercise_id
      WHERE p.id <> $1 AND e.code NOT LIKE 'TEST-%'`, [P]);
    const libPhases = new Map<string, DoseCheckExercise[]>();
    for (const r of libRows) {
      const k = `${r.code}|${r.position}`; const a = libPhases.get(k) ?? []; libPhases.set(k, a);
      a.push({ exerciseId: r.exercise_id, nameAr: r.code, sets: r.sets, reps: r.reps, holdSeconds: r.hold_seconds, restSeconds: r.rest_seconds, doseNote: r.dose_note,
        card: { dose: { doseNote: r.cdn, sets: r.cs, reps: r.cr, holdSeconds: r.ch, restSeconds: r.crs } } });
    }
    const libIssues = [...libPhases].flatMap(([k, ex]) => exerciseDoseIssues([{ position: 1, exercises: ex }]).map((i) => [k.split("|")[0], i.code]));
    const fastCodes = ["knee-oa-geriatric", "lbp-acute-adult", "lbp-chronic-adult--cons"]; //  الأخيرُ رمزُ البروتوكول الحقيقيّ مؤقّتاً في هذه الحزمة.
    same("ص.٩ج **المكتبةُ كما هي لا يقع فيها المانع**: صفُّ مرحلةٍ في كلّ بروتوكول بلا `exercise_dose_units_missing`، وبروتوكولاتُ المسار السريع الثلاثة فيها المختلطُ وحده (القديم)",
      [libRows.length > 500, libIssues.filter(([, c]) => c === "exercise_dose_units_missing"),
        fastCodes.map((c) => libIssues.some(([p, k]) => p === c && k === "exercise_dose_unstructured"))],
      [true, [], [true, true, true]]);

    //  ص.١٠ — **على النقاط الحقيقية**: «المشي المتدرّج» في البروتوكول بلا أرقام (كما في ألم الظهر المزمن)؛ الكاتبُ يكتب قرارَه بلا جرعة ⟵ يُعاد إليه في كلّ جولة،
    //  والأخيرةُ تُحفظ مقترحاً «يمنع الاعتماد»، والاعتمادُ ٤٠٩ برسالةٍ تسمّي التمرينَ ومرحلتَه، والورقةُ «لا يبدأ التنفيذ».
    const protoPhS = Number((await q(`SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND position = 1`, [P]))[0].id);
    await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position) VALUES ($1, $2, 10)`, [protoPhS, WALK]);
    const PT_DOSE = { phase: 1, exercise_id: PT, sets: 2, reps: 10, hold_seconds: 3, rest_seconds: null, visit_note_ar: null, home: { times_per_day: 2, days_per_week: 7, note_ar: null } };
    const walkDose = (visit: string | null) => ({ phase: 1, exercise_id: WALK, ...nums, visit_note_ar: visit, home: { times_per_day: 1, days_per_week: 7, note_ar: null } });
    const pU = await patient("مشي بلا جرعة");
    await sign(pU, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel(); for (let i = 0; i < 3; i++) queues.writer.push(msg([tu("submit_plan", planS([...STRUCTURED_DOSES, PT_DOSE, walkDose(null)]))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jU = (await jobsOf(pU))[0];
    const plU = await planOfJob(Number(jU.id));
    const roundsU = calls.filter((c) => c.role === "writer").slice(1).map((c) => JSON.stringify(c.body).includes("exercise_dose_units_missing"));
    const pvU = (await call("GET", `/api/physio/plans/${plU.id}/plan-view`, S.sup)).json;
    const schU = (await proposal(Number(plU.id)))?.constraintCheck?.schedule?.issues ?? [];
    const apU = await approve(Number(plU.id));
    const walkRow = (pv: any, g: string) => (pv?.exec?.exercises ?? []).find((r: any) => r.group === g && (r.targets ?? [r.target]).includes(`exercise:1:${WALK}`));
    const blU = (apU.json?.blocking ?? []).find((b: any) => b.code === "exercise_dose_units_missing");
    same("ص.١٠ **بلا جرعةٍ تُنفَّذ ⟵ يُعاد إلى الكاتب في كلّ جولة**، والأخيرةُ تُحفظ مقترحاً، و«جدول الأجهزة وجرعة التمارين» يسمّيه للتصحيح، والورقةُ «لا يبدأ التنفيذ» و«يحتاج تحديداً»، "
      + "**والاعتمادُ ٤٠٩** برسالةٍ عربية تسمّي «المشي المتدرّج» والمرحلة 1",
      [roundsU, Boolean(plU), schU.some((x: any) => x.code === "exercise_dose_units_missing" && x.target === `exercise:1:${WALK}`),
        (pvU.exec?.diagnosis?.blockers ?? []).some((b: string) => /المشي المتدرّج/.test(b) && /غيرُ محدّدة/.test(b)),
        walkRow(pvU, "center")?.needs ?? null, walkRow(pvU, "home")?.needs ?? null,
        apU.status, blU?.target, /«المشي المتدرّج» في المرحلة 1: جرعةُ الزيارة غيرُ محدّدة/.test(blU?.reasonAr ?? "")],
      [[true, true], true, true, true, ["جرعةُ الزيارة تحتاج تحديداً قبل التنفيذ"], ["جرعةُ المرّة تحتاج تحديداً قبل التنفيذ"], 409, `exercise:1:${WALK}`, true]);

    //  ص.١١ — المعتمِدُ يصحّح بالمحرّر القائم (ملاحظةُ الزيارة) ⟵ يُعتمد، والورقةُ تطبع المدّةَ جرعةً في المركز والبيت ولا «يحتاج تحديداً».
    const WALK_NOTE = "٢٠–٣٠ دقيقة بسرعةٍ يستطيع فيها الكلام";
    const fxU = await fix(Number(plU.id), { exerciseDose: [{ phase: 1, exerciseId: WALK, sets: null, reps: null, holdSeconds: null, restSeconds: null, visitNote: WALK_NOTE,
      home: { timesPerDay: 1, daysPerWeek: 7, noteAr: null } }] });
    let apU2 = await approve(Number(plU.id));
    if (apU2.json?.code === "proposal_changed") apU2 = await approve(Number(plU.id));
    const pvU2 = (await call("GET", `/api/physio/plans/${plU.id}/plan-view`, S.sup)).json;
    same("ص.١١ **التصحيحُ بملاحظة الزيارة يرفع المانع ويُعتمد**، وصفُّ المركز والبيت للمشي بالمدّة بلا «يحتاج تحديداً»، ولا مانعَ في الورقة",
      [fxU.status, (fxU.json?.blocking ?? []).map((b: any) => b.code).filter((c: string) => c.startsWith("exercise_")), apU2.status,
        walkRow(pvU2, "center")?.dose, walkRow(pvU2, "center")?.needs, walkRow(pvU2, "home")?.dose, walkRow(pvU2, "home")?.needs,
        (pvU2.exec?.diagnosis?.blockers ?? []).length],
      [200, [], 200, WALK_NOTE, [], WALK_NOTE, [], 0]);

    //  ص.١٢ — **التعديلُ المباشر بعد الاعتماد**: محوُ أرقام «ضخّ الكاحل» (بطاقتُه بلا أرقامٍ ولا نصّ) ⟵ ٤٠٩ بالرمز نفسِه؛ وتغييرُ عددٍ لا يمسّ الجرعة يُحفظ
    //  (و«إمالة الحوض» بلا أرقامٍ في الخطّة تأخذ أرقامَ بطاقتها — جرعةٌ موجودة).
    const { editFromSnapshot: efs } = await import("@shared/physio_plan_versions");
    const verU = async () => Number((await q(`SELECT opus_version FROM physio_plans WHERE id = $1`, [plU.id]))[0].opus_version);
    const snapU = async () => (await q(`SELECT snapshot FROM physio_plan_versions WHERE plan_id = $1 ORDER BY version DESC LIMIT 1`, [plU.id]))[0].snapshot;
    const editU = async (mut: (e: any) => void, reason: string) => {
      const e = JSON.parse(JSON.stringify(efs(await snapU()))); mut(e);
      const bv = await verU();
      const pv = await call("POST", `/api/physio/plans/${plU.id}/opus-edit/preview`, S.sup, { baseVersion: bv, edit: e });
      const sv = await call("POST", `/api/physio/plans/${plU.id}/opus-edit`, S.sup, { baseVersion: bv, edit: e, reason, gateHash: pv.json?.preview?.gateHash ?? pv.json?.gateHash });
      return { pv, sv };
    };
    const blank = await editU((e) => { const x = e.phases[0].exercises.find((y: any) => y.exerciseId === C123); x.sets = null; x.reps = null; x.holdSeconds = null; x.restSeconds = null; }, "محو الجرعة");
    const okEdit = await editU((e) => { e.phases[0].exercises.find((y: any) => y.exerciseId === PT).reps = 12; }, "تكرارٌ أكثر");
    same("ص.١٢ **التعديلُ المباشر الذي يمحو الجرعة يُحجب** (المعاينةُ والحفظُ ٤٠٩ برسالةٍ تسمّي «ضخّ الكاحل») — وتعديلُ التكرار وحده يُحفظ",
      [(blank.pv.json?.preview?.blocking ?? blank.pv.json?.blocking ?? []).filter((b: any) => b.code === "exercise_dose_units_missing").map((b: any) => [b.target, /ضخّ الكاحل/.test(b.reasonAr)]),
        blank.sv.status, okEdit.sv.status],
      [[[`exercise:1:${C123}`, true]], 409, 200]);

    //  ص.١٣ — **نسخةٌ معتمَدة قديمة بلا جرعة** (قبل هذا الفحص — تُصنع بتعطيل حارس اللقطة في قاعدة الاختبار وحدها): تُقرأ وتُطبع كما هي («يحتاج تحديداً» عرضاً بلا مانع)،
    //  وتعديلٌ مباشرٌ لا يمسّها يُحفظ — الموروثُ لا يُحجب.
    const lastV = await verU();
    await q(`ALTER TABLE physio_plan_versions DISABLE TRIGGER USER`);
    await q(`UPDATE physio_plan_versions SET snapshot = jsonb_set(snapshot, '{phases}', (SELECT jsonb_agg(CASE WHEN ph->>'position' = '1' THEN jsonb_set(ph, '{exercises}',
        (SELECT jsonb_agg(CASE WHEN (x->>'exerciseId')::int = $3 THEN x || '{"visitNote": null}'::jsonb ELSE x END) FROM jsonb_array_elements(ph->'exercises') x)) ELSE ph END)
      FROM jsonb_array_elements(snapshot->'phases') ph)) WHERE plan_id = $1 AND version = $2`, [plU.id, lastV, WALK]);
    await q(`ALTER TABLE physio_plan_versions ENABLE TRIGGER USER`);
    const pvOld = await call("GET", `/api/physio/plans/${plU.id}/plan-view`, S.sup);
    const shOld = await call("GET", `/api/physio/plans/${plU.id}/sheets/exercises`, S.sup);
    const oldEdit = await editU((e) => { e.phases[0].exercises.find((y: any) => y.exerciseId === PT).reps = 15; }, "تكرارٌ أكثر");
    same("ص.١٣ **القديمةُ بلا جرعة لا تنكسر**: العرضُ والورقةُ ٢٠٠، و«يحتاج تحديداً» على صفّ المشي بلا مانعٍ في التشخيص، وتعديلٌ مباشرٌ لا يمسّ المشي يُحفظ",
      [pvOld.status, shOld.status, walkRow(pvOld.json, "center")?.needs ?? null, (pvOld.json?.exec?.diagnosis?.blockers ?? []).length, oldEdit.sv.status],
      [200, 200, ["جرعةُ الزيارة تحتاج تحديداً قبل التنفيذ"], 0, 200]);
    //  المشي يخرج من البروتوكول كي لا يمسّ ما بعده.
    await q(`DELETE FROM physio_protocol_phase_exercises WHERE phase_id = $1 AND exercise_id = $2`, [protoPhS, WALK]);

    //  ص.٦ — زمنُ المراحل بنموذجٍ مزيّفٍ بطيء: أوّلُ رمزٍ بعد 40 مللي ثانية والردُّ بعد 120 — والعمودُ أرقامٌ وأسماءٌ ثابتة وحدها.
    const pT = await patient("زمن المراحل");
    await sign(pT, "ألم أسفل الظهر المزمن غير النوعي", plain());
    resetModel();
    const slow = (m: Anthropic.Message) => async (c: AgentModelCall) => { await new Promise((r) => setTimeout(r, 40)); c.onFirstToken?.(); await new Promise((r) => setTimeout(r, 80)); return m; };
    setAgentModelForTests(async (c) => {
      calls.push(JSON.parse(JSON.stringify({ role: c.role, body: c.body })));
      const step = queues[c.role].shift();
      if (!step) throw new Error(`no scripted response for ${c.role}`);
      return typeof step === "function" ? await (step as any)(c) : step;
    });
    queues.writer.push(slow(msg([tu("submit_plan", planS([...STRUCTURED_DOSES, { phase: 1, exercise_id: PT, sets: 2, reps: 10, hold_seconds: 3, rest_seconds: null, visit_note_ar: null,
      home: { times_per_day: 2, days_per_week: 7, note_ar: null } }]))])) as any);
    queues.reviewer.push(slow(pass()) as any);
    await runAgentOnce({ skipReconcile: true });
    const jT = (await q(`SELECT id, status, timing, started_at, finished_at FROM physio_agent_jobs WHERE patient_id = $1 ORDER BY id`, [pT]))[0];
    const tl = (jT?.timing ?? []) as any[];
    const tsum = summarizeTiming(tl);
    const procMs = new Date(jT.finished_at).getTime() - new Date(jT.started_at).getTime();
    const tJson = JSON.stringify(tl);
    const patientName = String((await q(`SELECT name FROM patients WHERE id = $1`, [pT]))[0].name);
    same("ص.٦ **زمنُ المراحل يُحفظ**: بدءُ التشغيل، ونداءُ الكاتب والمراجع بزمنٍ ≥ 120 وأوّلِ رمزٍ ≥ 40، وخطواتُ السياق والبوّابات والحفظ، والمجموعُ (بلا ذيل الحفظ بعد ختم الوظيفة) لا يتجاوز زمنَ التشغيل — فلا يُحسب زمنٌ مرّتين",
      [jT?.status, tl[0]?.k, tsum?.model.writer.calls, tsum?.model.reviewer.calls, (tsum?.model.writer.ms ?? 0) >= 120, (tsum?.model.writer.ttftMs ?? 0) >= 40,
        (tsum?.model.writer.ttftMs ?? 0) < (tsum?.model.writer.ms ?? 0), (tsum?.steps.context.n ?? 0) >= 1, (tsum?.steps.gates.n ?? 0) >= 1, tsum?.steps.save.n,
        (tsum?.modelMs ?? 0) + (tsum?.serverMs ?? 0) - (tsum?.steps.save.ms ?? 0) <= procMs + 50, tl.every((e) => e.k === "run" || (e.atMs >= 0 && e.atMs <= procMs + 50))],
      ["succeeded", "run", 1, 1, true, true, true, true, true, 1, true, true]);
    same("ص.٧ **ولا بياناتِ مريضٍ ولا نصَّ سريريّاً في العمود**: لا حرفَ عربيّاً ولا اسمَ المريض ولا رمزَ تمرينٍ ولا مفتاحَ خارج القائمة — والمنقّي يُسقط النصَّ المدسوس",
      [/[\u0600-\u06FF]/.test(tJson), tJson.includes(patientName), tJson.includes("pelvic"), /"(name|text|note|diagnosis|dose)/.test(tJson),
        Array.from(new Set(tl.flatMap((e) => Object.keys(e)))).every((k) => ["k", "resumed", "atMs", "role", "turn", "ms", "ttftMs", "attempts", "in", "out", "cr", "cw", "stop", "tools", "step", "tool"].includes(k)),
        sanitizeTimingEntry({ k: "call", role: "writer", turn: 0, atMs: 1, ms: 2, stop: "ألم أسفل الظهر", note: patientName, in: "x" }),
        sanitizeTimingEntry({ k: "step", step: "patient:" + patientName, atMs: 1, ms: 1 }), (sanitizeTimingEntry({ k: "step", step: "tool", tool: patientName, atMs: 1, ms: 1, role: "writer" }) as any)?.tool],
      [false, false, false, false, true,
        { k: "call", role: "writer", turn: 0, atMs: 1, ms: 2, ttftMs: null, attempts: 1, in: 0, out: 0, cr: 0, cw: 0, stop: "other", tools: 0 }, null, "other"]);
    const evS = (await call("GET", `/api/physio/opus-jobs/${jT.id}/eval-plan-view`, S.admin));
    same("ص.٨ **ووظيفةٌ ليست تجربة لا تُفتح عرضاً للتجربة** (العرضُ والوسيطُ للتجارب وحدها) — والتفصيلُ من `evalTiming` على أيّ وظيفة",
      [evS.status, evalTiming({ createdAt: new Date(0), startedAt: new Date(0), finishedAt: new Date(10), stages: [], timing: tl }).breakdown?.model.writer.calls,
        evalTiming({ createdAt: new Date(0), startedAt: new Date(0), finishedAt: new Date(10), stages: [] }).breakdown],
      [404, 1, null]);

    // ══ ي. جوابُ سليم Q8 (§4.iq): الركوعُ والقرفصاءُ والصلاةُ على الأرض و«أقصى ثنيٍ مسموح» تُطبَّق على الخطّة حتماً ═══════════════
    console.log("\n── ي. قيودُ الركبة والورك والصلاة (Q8) ──");
    {
      const K = (keys: string[], core: Record<string, unknown> = {}) => examConstraints({ core: { movementRestrictions: keys, ...core } }, []);
      const fromField = K(["no_kneeling", "no_deep_squat", "no_floor_prayer"], { kneeFlexionLimitDeg: 90, hipFlexionLimitDeg: 100 });
      const pv = parseExamV2(minimalExamV3({ core: { movementRestrictions: ["no_kneeling", "no_floor_prayer"], kneeFlexionLimitDeg: 90, hipFlexionLimitDeg: 100 } }), { today, diagnosis: "د" });
      const pvBad = parseExamV2(minimalExamV3({ core: { kneeFlexionLimitDeg: 200 } }), { today, diagnosis: "د" });
      same("ي.١ **الخانة**: الخياراتُ الثلاثة قيود، و«أقصى ثنيٍ مسموح» قيدٌ بحدّه ونصّه («لا ثنيَ للركبة فوق 90°»)، والمعاينةُ تحفظها وترفض ما فوق المدى، "
        + "والمفتاحُ الرقميّ لا يُكتب في خانة الخيارات",
        [fromField.map((c) => [c.key, c.limitDeg ?? null, c.source]), fromField.find((c) => c.key === "knee_flexion_limit")?.labelAr,
          pv.ok ? [pv.value.core.movementRestrictions, pv.value.core.kneeFlexionLimitDeg, pv.value.core.hipFlexionLimitDeg] : pv.error, pvBad.ok,
          K(["knee_flexion_limit"]).length],
        [[["no_kneeling", null, "exam_field"], ["no_deep_squat", null, "exam_field"], ["no_floor_prayer", null, "exam_field"], ["knee_flexion_limit", 90, "exam_field"], ["hip_flexion_limit", 100, "exam_field"]],
          "لا ثنيَ للركبة فوق 90°", [["no_kneeling", "no_floor_prayer"], 90, 100], false, 0]);
      const kh = (keys: string[], t: string, core: Record<string, unknown> = {}) =>
        Array.from(new Set(itemRequirementHits([{ field: "steps", labelAr: "s", text: t }], K(keys, core)).map((h) => h.constraint)));
      same("ي.٢ **النصّ**: الجثوُ والحبوُ للركوع (لا «يداك على ركبتيك» ولا الركوعُ في الصلاة)، والقرفصاءُ العميقةُ والمرحاضُ العربيّ (لا نصفُها)، "
        + "والسجودُ والجلوسُ على الأرض والقيامُ منها (لا «الكرسيّ بدل السجود»)",
        [kh(["no_kneeling"], "انزل على ركبتيك فوق وسادة"), kh(["no_kneeling"], "Quadruped position: on hands and knees"), kh(["no_kneeling"], "Place your hands on your knees and stand up"),
          kh(["no_kneeling"], "الركوع في الصلاة بثني الوركين"),
          kh(["no_deep_squat"], "انزل إلى القرفصاء العميقة"), kh(["no_deep_squat"], "استعمل المرحاض العربي"), kh(["no_deep_squat"], "نصف قرفصاء مستنداً إلى الحائط"), kh(["no_deep_squat"], "Mini squat to 45°"),
          kh(["no_floor_prayer"], "عودةٌ متدرّجة إلى السجود"), kh(["no_floor_prayer"], "الصلاة على الكرسيّ بدل السجود"), kh(["no_floor_prayer"], "الجلوس على الأرض متربّعاً"),
          kh(["no_floor_prayer"], "Getting up from the floor using a chair")],
        [["no_kneeling"], ["no_kneeling"], [], [], ["no_deep_squat"], ["no_deep_squat"], [], [], ["no_floor_prayer"], [], ["no_floor_prayer"], ["no_floor_prayer"]]);
      const lim = (t: string, core: Record<string, unknown>, fallback: "knee" | "hip" | null = null) =>
        itemRequirementHits([{ field: "steps", labelAr: "s", text: t }], K([], core), { fallbackJoint: fallback }).map((h) => h.constraint);
      same("ي.٣ **الزاويةُ المكتوبة بحدّها**: «١١٠° أو أكثر» و«105–110°» فوق 90 للركبة، و«حتى ٩٠°» متوافقة، وزاويةُ الورك لا تُحسب للركبة، "
        + "و«Stopping at 90° → continue to 110°» بلا ذكر مفصل لبطاقة الركبة وحدها، والكعبُ إلى الإلية والركبةُ إلى الصدر",
        [lim("اثنِ الركبة حتى ١١٠° أو أكثر", { kneeFlexionLimitDeg: 90 }), lim("Knee flexion to 105–110° by week 6", { kneeFlexionLimitDeg: 90 }),
          lim("اثنِ الركبة حتى ٩٠°", { kneeFlexionLimitDeg: 90 }), lim("Hip flexion to 110°", { kneeFlexionLimitDeg: 90 }), lim("Hip flexion to 110°", { hipFlexionLimitDeg: 100 }),
          lim("Stopping at 90° → continue to 110° or more", { kneeFlexionLimitDeg: 90 }, "knee"), lim("Stopping at 90° → continue to 110° or more", { kneeFlexionLimitDeg: 90 }),
          lim("Heels to buttocks in prone", { kneeFlexionLimitDeg: 120 }), lim("سحب الركبة إلى الصدر", { hipFlexionLimitDeg: 100 })],
        [["knee_flexion_limit"], ["knee_flexion_limit"], [], [], ["hip_flexion_limit"], ["knee_flexion_limit"], [], ["knee_flexion_limit"], ["hip_flexion_limit"]]);
      same("ي.٣ب **الحدُّ يمنع ما تزيد زاويتُه اللازمة عليه**: الركوعُ (≈100°) بحدّ 90 لا بحدّ 120، والقرفصاءُ والسجودُ (≈130°) بحدّ 120",
        [lim("انزل على ركبتيك فوق وسادة", { kneeFlexionLimitDeg: 90 }), lim("انزل على ركبتيك فوق وسادة", { kneeFlexionLimitDeg: 120 }),
          lim("عودةٌ متدرّجة إلى السجود", { kneeFlexionLimitDeg: 120 }), lim("عودةٌ متدرّجة إلى السجود", { hipFlexionLimitDeg: 120 })],
        [["knee_flexion_limit"], [], ["knee_flexion_limit"], []]);
      //  بطاقاتٌ بوسومٍ ومناطق — بلا قاعدة بيانات.
      const ex = (id: number, nameAr: string, steps: string, adaptedAr: string | null = null) =>
        ({ exerciseId: id, nameAr, nameEn: nameAr, doseNote: null, doseNoteEn: null, note: null, noteEn: null, adaptedAr, card: { steps, stepsEn: null } });
      const sv = (exercises: ReturnType<typeof ex>[], devices: ConstraintSnapshotView["devices"] = [], home: string | null = null, reviews: ConstraintSnapshotView["constraintReviews"] = []): ConstraintSnapshotView =>
        ({ devices, texts: { homeProgramAr: home, homeProgramEn: null }, constraintReviews: reviews,
          phases: [{ position: 1, nameAr: "م١", education: null, educationEn: null, notes: null, notesEn: null, exercises }] });
      const cardOf = (region: string, tags: string[] = [], steps = "تمرينٌ هادئ") => ({ nameAr: null, nameEn: null, startPosition: null, startPositionEn: null, steps, stepsEn: null,
        cues: null, cuesEn: null, easier: null, easierEn: null, harder: null, harderEn: null, equipment: null, equipmentEn: null, doseNote: null, doseNoteEn: null, region, movementTags: tags });
      const cards = new Map([[1, cardOf("lumbar", ["kneeling"])], [2, cardOf("knee", ["knee_flex_gt90"])], [3, cardOf("cervical")], [4, cardOf("shoulder")], [5, cardOf("knee")]]);
      const kinds = (v: ReturnType<typeof constraintVerdict>) => v.findings.map((f) => [f.target, f.kind]);
      const tagV = constraintVerdict(sv([ex(1, "القطة والجمل", "تمرينٌ هادئ"), ex(2, "شدّ الركبة", "تمرينٌ هادئ")]), K(["no_kneeling"], { kneeFlexionLimitDeg: 90 }), cards);
      same("ي.٤ **وسمُ البطاقة مخالفةٌ ولو سكت نصُّها** (الحبوُ لـ«لا ركوع»، وفوق 90° بحدّ 90) — وبتعليماتٍ معدَّلة «لم يُتحقَّق» للمراجعة، وبحدّ 120 لا يخالف وسمُ «فوق 90°»",
        [kinds(tagV), tagV.findings[0]?.hits.map((h) => h.field),
          kinds(constraintVerdict(sv([ex(1, "القطة والجمل", "تمرينٌ هادئ", "استلقِ على ظهرك وشدّ البطن")]), K(["no_kneeling"]), cards)),
          kinds(constraintVerdict(sv([ex(2, "شدّ الركبة", "تمرينٌ هادئ")]), K([], { kneeFlexionLimitDeg: 120 }), cards))],
        [[["exercise:1:1", "violation"], ["exercise:1:2", "violation"]], ["movementTags", "movementTags"], [["exercise:1:1", "unverified"]], [["exercise:1:2", "unverified"]]]);
      const scopeV = (keys: string[], core: Record<string, unknown>) => kinds(constraintVerdict(sv([ex(3, "الرقبة", "حرّك رأسك ببطء"), ex(4, "الكتف", "ارفع الذراع"), ex(5, "الركبة", "اثنِ الركبة ببطء"), ex(9, "بلا بطاقة", "تمرين")],
        [{ deviceCode: "electro", nameAr: "كهربائي", parameters: "15 دقيقة على الظهر" }, { deviceCode: "cpm", nameAr: "تحريك مستمر", parameters: "0-80" }], "المشي القصير يومياً"), K(keys, core), cards));
      same("ي.٥ **«لم يُتحقَّق» للقيود الجديدة في بنود الطرف السفليّ وحدها**: الرقبةُ والكتفُ والكهربائيُّ على الظهر والمشيُ متوافقة، والركبةُ والبطاقةُ المجهولة وجهازُ التحريك تُراجَع — "
        + "ومع قيدٍ قديم كلُّ بندٍ كما كان",
        [scopeV([], { kneeFlexionLimitDeg: 90 }), scopeV(["no_lifting"], { kneeFlexionLimitDeg: 90 }).length],
        [[["exercise:1:5", "unverified"], ["exercise:1:9", "unverified"], ["device:cpm", "unverified"]], 7]);
      const fpOf = (deg: number) => constraintVerdict(sv([ex(5, "الركبة", "اثنِ الركبة ببطء")]), K([], { kneeFlexionLimitDeg: deg }), cards).findings[0]?.fingerprint;
      const golden = constraintVerdict({ devices: [{ deviceCode: "electro", nameAr: "كهربائي", parameters: "15 دقيقة" }], texts: { homeProgramAr: "المشي يومياً", homeProgramEn: null },
        phases: [{ position: 1, nameAr: "م١", education: "تعليم", educationEn: null, notes: null, notesEn: null, exercises: [
          { exerciseId: 7, nameAr: "تنفّس", nameEn: "Breathing", doseNote: null, doseNoteEn: null, note: null, noteEn: null, card: { steps: "تنفّس ببطء", stepsEn: null } }] }] },
        examConstraints({ core: { movementRestrictions: ["no_lifting", "no_trunk_twist"] }, module: { weightBearing: "partial" } }, []), new Map());
      same("ي.٦ **البصمةُ بالحدّ**: تغييرُ «أقصى ثنيٍ مسموح» من 90 إلى 100 يُسقط المراجعة — **وبصماتُ القيود القديمة كما كانت قبل اليوم** (محسوبةٌ بشيفرة ed02f24)",
        [fpOf(90) !== fpOf(100), golden.findings.map((f) => f.fingerprint)],
        [true, ["959f13dbcc9eee89", "8e371fd79f8795e1", "e7cfbf8134ae8f8f", "78539792dc4aafe0"]]);
      const lines = agentConstraintRuleLines(K(["no_floor_prayer"], { kneeFlexionLimitDeg: 90 }), { floorPrayerHabit: true });
      same("ي.٧ **سطورُ القيود لكاتب الخطّة**: الحدُّ بدرجاته وما يمنعه، والصلاةُ على الكرسيّ إلزاميةٌ لمن يصلّي على الأرض",
        [lines.map((l) => [l.key, l.limitDeg ?? null]), /beyond 90° of flexion/.test(lines.find((l) => l.key === "knee_flexion_limit")?.rule ?? ""),
          /no kneeling, deep squat, floor prayer/.test(lines.find((l) => l.key === "knee_flexion_limit")?.rule ?? ""), /chair prayer .* mandatory/.test(lines.find((l) => l.key === "no_floor_prayer")?.rule ?? "")],
        [[["no_floor_prayer", null], ["knee_flexion_limit", 90]], true, true, true]);
      //  ي.٨ الوسومُ المزروعة (ترحيل ٢٣٤): كلُّ رمزٍ بطاقةٌ في المكتبة، وكلُّ وسمٍ معروفٌ للقاعدة، والقيدُ CHECK يرفض غيرَها.
      const seeded = (await q(`SELECT code, movement_tags FROM physio_exercises WHERE code = ANY($1::text[])`, [Object.keys(TAG_SEED)])).map((r) => [r.code, r.movement_tags]);
      let checkRejects = false;
      try { await q(`UPDATE physio_exercises SET movement_tags = '{bogus}' WHERE id = $1`, [CTA]); } catch { checkRejects = true; }
      same("ي.٨ **الوسومُ المزروعة**: كلُّ رمزٍ في الترحيل بطاقةٌ في المكتبة بوسومه، والوسومُ نفسُها في القاعدة والترحيل، والقيدُ يرفض وسماً مجهولاً",
        [seeded.length === Object.keys(TAG_SEED).length, seeded.every(([c, t]) => JSON.stringify(t) === JSON.stringify(TAG_SEED[c as string])),
          [...TAG_LIST].sort(), checkRejects], [true, true, [...MOVEMENT_TAGS].sort(), true]);
      //  ي.٩ — **على النقاط الحقيقية**: «أقصى ثنيٍ مسموح للركبة 90» و«لا صلاةَ على الأرض»، وفي المرحلة الأولى ركوعٌ بنصّه وبطاقةٌ موسومةٌ بالحبو وزاويةٌ فوق الحدّ.
      const CKN = await card("KN", "النزول إلى الركوع", "انزل على ركبتيك فوق وسادة ثم قم.", "whole_body");
      const CTG = await card("TG", "تمرينُ الحوض", "حرّك الحوض للأمام والخلف ببطء.", "lumbar");
      await q(`UPDATE physio_exercises SET movement_tags = '{kneeling}' WHERE id = $1`, [CTG]);
      const CAN = await card("AN", "ثنيُ الركبة بالخطوة", "اثنِ الركبة حتى ١١٠° أو أكثر.", "knee");
      const protoPh1 = Number((await q(`SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND position = 1`, [P]))[0].id);
      for (const [i, e] of [CKN, CTG, CAN].entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [protoPh1, e, 20 + i]);
      const pY = await patient("سالم ناجي");
      const sY = await sign(pY, "ما بعد جراحة الظهر — الجرّاح: لا تتجاوز الركبة 90 درجة ولا صلاة على الأرض", postOp({ movementRestrictions: ["no_floor_prayer"], kneeFlexionLimitDeg: 90 }));
      resetModel();
      //  وجرعةُ كلّ بطاقةٍ في المرحلة الأولى منظّمة (ومنها ما أضافه «ص.» إلى البروتوكول) — فلا يحجب الاعتمادَ إلّا القيود.
      const ph1Cards = (await q(`SELECT ppe.exercise_id FROM physio_protocol_phase_exercises ppe WHERE ppe.phase_id = $1`, [protoPh1])).map((r) => Number(r.exercise_id));
      const planY = { ...plan(HOME_OK), exercise_doses: [...STRUCTURED_DOSES, ...ph1Cards.filter((id) => !STRUCTURED_DOSES.some((d) => d.phase === 1 && d.exercise_id === id))
        .map((id) => ({ phase: 1, exercise_id: id, ...VISIT_NUMS, visit_note_ar: null, home: { times_per_day: 2, days_per_week: 7, note_ar: null } }))] };
      for (let i = 0; i < 3; i++) { queues.writer.push(msg([tu("submit_plan", planY)])); queues.reviewer.push(pass()); }
      await runAgentOnce({ skipReconcile: true });
      const jY = (await jobsOf(pY))[0];
      const plY = await planOfJob(Number(jY.id));
      const prY = await proposal(Number(plY.id));
      const violY = prY.constraintCheck.findings.filter((f: any) => f.kind === "violation").map((f: any) => f.target).sort();
      const writerSawLimit = calls.filter((c) => c.role === "writer").slice(1).every((c) => JSON.stringify(c.body).includes("exam_constraint_violation"));
      same("ي.٩ **على النقاط الحقيقية**: القيدان في «قيود المعاينة» والكاتبُ تُعاد إليه المخالفة، والبنودُ الثلاثة مخالفة (النصُّ والوسمُ والزاوية)، والكهربائيُّ لا يُراجَع",
        [sY.ask.status, jY.status, prY.constraintCheck.constraints.map((c: any) => [c.key, c.limitDeg ?? null]).sort(), writerSawLimit, violY,
          prY.constraintCheck.findings.some((f: any) => f.target === "device:electro")],
        [202, "succeeded", [["knee_flexion_limit", 90], ["no_floor_prayer", null]], true, [`exercise:1:${CAN}`, `exercise:1:${CKN}`, `exercise:1:${CTG}`].sort(), false]);
      const aY1 = await approve(Number(plY.id));
      const rmY = await fix(Number(plY.id), { removeExercises: [{ phase: 1, exerciseId: CKN }, { phase: 1, exerciseId: CTG }, { phase: 1, exerciseId: CAN }] });
      const rvY = await fix(Number(plY.id), { reviewTargets: (rmY.json?.findings ?? []).map((f: any) => f.target) });
      const aY2 = await approve(Number(plY.id));
      same("ي.١٠ **الاعتمادُ محجوبٌ بها** (٤٠٩)، و«أزِل» ثمّ مراجعةُ ما بقي ⟵ يُعتمد",
        [aY1.status, aY1.json?.code, rmY.status, (rmY.json?.findings ?? []).filter((f: any) => f.kind === "violation").length, rvY.status, aY2.status],
        [409, "proposal_gates_blocking", 200, 0, 200, 200]);
    }

    // ══ ل. جوابُ سليم Q7 (§4.iq): القيودُ الافتراضية بعد العمليات — بمدّتها من تاريخ العملية، ونطاقِ المراحل، وتعليماتِ الجرّاح ═══════════════
    console.log("\n── ل. القيودُ الافتراضية بعد العمليات (Q7) ──");
    {
      const D = addDaysYmd(today, -3);
      const pd = (core: Record<string, unknown>, module: Record<string, unknown> = {}, code: string | null = null, asOf = today) =>
        protocolDefaultConstraintsForCode(code, { core: { surgery: "yes", surgeryDate: D, ...core }, module }, { asOf });
      const brief = (r: ReturnType<typeof pd>) => r.constraints.map((c) => [c.key, c.limitDeg ?? null, c.untilDate ?? null, c.source]);
      same("ل.١ **استبدالُ الركبة**: لا ثنيَ فوق 90° أسبوعاً من تاريخ العملية (يُرفع في اليوم السابع)، ومنتهٍ يومَ الخطّة لا يُكتب، و«تسمح» ترفعه، "
        + "و«تمنع حتى» أبعدُ المدّتين، و«تمنع» بلا تاريخ بلا نهاية، وبلا تاريخ عمليةٍ بلا نهاية — ومن رمز البروتوكول وحده (الاستمارةُ الأولى بتاريخها)",
        [brief(pd({ surgeryType: "tka" })), pd({ surgeryType: "tka" }).constraints[0]?.labelAr, brief(pd({ surgeryType: "tka" }, {}, null, addDaysYmd(D, 7))),
          brief(pd({ surgeryType: "tka", surgeonDefaultOrder: "allows" })), brief(pd({ surgeryType: "tka", surgeonDefaultOrder: "forbids", surgeonOrderUntil: addDaysYmd(D, 20) })),
          brief(pd({ surgeryType: "tka", surgeonDefaultOrder: "forbids", surgeonOrderUntil: addDaysYmd(D, 2) })), brief(pd({ surgeryType: "tka", surgeonDefaultOrder: "forbids" })),
          brief(pd({ surgeryType: "tka", surgeryDate: null })), /تاريخُ العملية غير مسجَّل/.test(pd({ surgeryType: "tka", surgeryDate: null }).constraints[0]?.labelAr ?? ""),
          protocolDefaultConstraintsForCode("tka-geriatric", { surgeryDate: D }, { asOf: today }).constraints.map((c) => [c.key, c.untilDate])],
        [[["knee_flexion_limit", 90, addDaysYmd(D, 7), "protocol_default"]], `لا ثنيَ للركبة فوق 90° — حتى ${addDaysYmd(D, 7)} (أسبوعٌ من تاريخ العملية)`, [],
          [], [["knee_flexion_limit", 90, addDaysYmd(D, 21), "protocol_default"]], [["knee_flexion_limit", 90, addDaysYmd(D, 7), "protocol_default"]],
          [["knee_flexion_limit", 90, null, "protocol_default"]], [["knee_flexion_limit", 90, null, "protocol_default"]], true, [["knee_flexion_limit", addDaysYmd(D, 7)]]]);
      same("ل.٢ **خياطةُ الغضروف**: لا ثنيَ مع التحميل ستّةَ أسابيع (الأسوأ من ٤–٦) وتنبيهُ الثني بلا تحميل، والاستئصالُ والتنكّسيُّ بلا قيد، "
        + "و«عمليةُ غضروف» بلا مسار ⟵ الأسوأ، والرباطُ مع خياطة الغضروف ⟵ القيدُ نفسُه، و«تسمح» ترفعه",
        [brief(pd({}, { condition: "meniscal", meniscalTrack: "post_repair" })), pd({}, { condition: "meniscal", meniscalTrack: "post_repair" }).cautions.map((c) => c.key),
          brief(pd({ surgeryType: "meniscus" }, { condition: "meniscal", meniscalTrack: "post_meniscectomy" })), brief(pd({ surgery: "no" }, { condition: "meniscal", meniscalTrack: "degenerative" })),
          brief(pd({ surgeryType: "meniscus" })), /يُعامَل خياطةً/.test(pd({ surgeryType: "meniscus" }).constraints[0]?.evidenceAr ?? ""),
          brief(pd({}, { condition: "acl", aclStage: "postop", concurrentMeniscalRepair: "yes" })).map((x) => x[0]),
          brief(pd({ surgeonDefaultOrder: "allows" }, { condition: "meniscal", meniscalTrack: "post_repair" }))],
        [[["no_loaded_knee_flexion", null, addDaysYmd(D, 42), "protocol_default"]], ["meniscal_unloaded_flexion"], [], [],
          [["no_loaded_knee_flexion", null, addDaysYmd(D, 42), "protocol_default"]], true, ["no_loaded_knee_flexion"], []]);
      same("ل.٣ **الرباطُ الصليبيّ**: لا قيدَ افتراضيّاً — إلّا تورّمٌ شديد (3+) أو ألمٌ شديد (7 من 10) فلا ثنيَ فوق 90° بلا نهاية، أو منعُ الجرّاح؛ وقبل العملية لا شيء",
        [brief(pd({ surgeryType: "acl", painNow: 4 }, { condition: "acl", aclStage: "postop", swellingStroke: "2+" })),
          brief(pd({ surgeryType: "acl", painNow: 2 }, { condition: "acl", aclStage: "postop", swellingStroke: "3+" })),
          brief(pd({ surgeryType: "acl", painNow: 7 }, { condition: "acl", aclStage: "postop", swellingStroke: "1+" })),
          brief(pd({ surgeryType: "acl", surgeonDefaultOrder: "forbids", surgeonOrderUntil: addDaysYmd(today, 10) }, { condition: "acl", aclStage: "postop" })),
          brief(protocolDefaultConstraintsForCode("acl-reconstruction-adult", { core: { surgery: "no", painNow: 9 }, module: { condition: "acl", aclStage: "preop", swellingStroke: "3+" } }, { asOf: today }))],
        [[], [["knee_flexion_limit", 90, null, "protocol_default"]], [["knee_flexion_limit", 90, null, "protocol_default"]],
          [["knee_flexion_limit", 90, addDaysYmd(today, 11), "protocol_default"]], []]);
      const tha = (approach: string | null) => pd({ surgeryType: "tha" }, { condition: "tha", ...(approach ? { thaApproach: approach } : {}) });
      same("ل.٤ **استبدالُ الورك**: الخلفيّ ⟵ لا دورانَ داخليّاً والخارجيُّ الخفيف تنبيهٌ لا منع، والأماميّ ⟵ لا دورانَ خارجيّاً، والمجهولُ والفارغُ والوحشيّ ⟵ الاثنان — "
        + "ستّةَ أسابيع من العملية",
        [brief(tha("posterior")).map((x) => [x[0], x[2]]), tha("posterior").cautions.map((c) => c.key), brief(tha("anterior")).map((x) => x[0]), tha("anterior").cautions.length,
          brief(tha("unknown")).map((x) => x[0]), brief(tha(null)).map((x) => x[0]), brief(tha("lateral")).map((x) => x[0]),
          brief(pd({ surgeryType: "tha" }, { condition: "tha", thaApproach: "posterior" }, null, addDaysYmd(D, 42)))],
        [[["no_hip_internal_rotation", addDaysYmd(D, 42)]], ["tha_posterior_mild_er"], ["no_hip_external_rotation"], 0,
          ["no_hip_internal_rotation", "no_hip_external_rotation"], ["no_hip_internal_rotation", "no_hip_external_rotation"], ["no_hip_internal_rotation", "no_hip_external_rotation"], []]);
      same("ل.٥ **إصلاحُ الكفّة**: بلا تعليماتٍ واضحة ⟵ السلبيُّ والبندوليّ وحدهما بلا نهاية، و«تسمح» ترفعه، و«تمنع حتى» تاريخٌ ينهيه — ومن الحالة أو رمز البروتوكول",
        [brief(pd({ surgeryType: "rotator_cuff" })), brief(pd({ surgeryType: "rotator_cuff", surgeonDefaultOrder: "allows" })),
          brief(pd({ surgeryType: "rotator_cuff", surgeonDefaultOrder: "forbids", surgeonOrderUntil: addDaysYmd(today, 30) })),
          brief(pd({ surgery: "no" }, { condition: "cuff_repair" })).map((x) => x[0]),
          protocolDefaultConstraintsForCode("rotator-cuff-repair-adult", {}, { asOf: today }).constraints.map((c) => c.key),
          protocolDefaultConstraintsForCode("knee-meniscal-adult", {}, { asOf: today }).constraints.length],
        [[["shoulder_passive_only", null, null, "protocol_default"]], [], [["shoulder_passive_only", null, addDaysYmd(today, 31), "protocol_default"]],
          ["shoulder_passive_only"], ["shoulder_passive_only"], 0]);
      //  المطابقةُ بنصّ البطاقة ومنطقتها — بلا قاعدة بيانات.
      const exK = (id: number, nameAr: string, steps: string) => ({ exerciseId: id, nameAr, nameEn: nameAr, doseNote: null, doseNoteEn: null, note: null, noteEn: null, card: { steps, stepsEn: null } });
      const cardK = (region: string, steps: string, tags: string[] = []) => ({ nameAr: null, nameEn: null, startPosition: null, startPositionEn: null, steps, stepsEn: null,
        cues: null, cuesEn: null, easier: null, easierEn: null, harder: null, harderEn: null, equipment: null, equipmentEn: null, doseNote: null, doseNoteEn: null, region, movementTags: tags });
      const svK = (phases: { pos: number; from: number; ex: ReturnType<typeof exK>[] }[], home: string | null = null): ConstraintSnapshotView => ({ devices: [],
        texts: { homeProgramAr: home, homeProgramEn: null }, constraintReviews: [],
        phases: phases.map((p) => ({ position: p.pos, nameAr: `م${p.pos}`, sessionFrom: p.from, education: null, educationEn: null, notes: null, notesEn: null, exercises: p.ex })) });
      const kindsK = (v: ReturnType<typeof constraintVerdict>) => v.findings.map((f) => [f.target, f.kind]);
      const menisc = examConstraints({ core: { surgery: "yes", surgeryType: "meniscus", surgeryDate: D }, module: { condition: "meniscal", meniscalTrack: "post_repair" } }, [], { asOf: today });
      const mCards = new Map([[1, cardK("knee", "Mini squat to 45° holding a chair")], [2, cardK("knee", "اجلس على الكرسي ثم قم من الكرسي ببطء")], [3, cardK("knee", "استلقِ على ظهرك وازلق الكعب نحو الإلية حتى 60°")],
        [4, cardK("hip", "Step-ups onto a 10 cm box")], [5, cardK("lumbar", "حرّك الحوض ببطء", ["kneeling"])]]);
      same("ل.٦ **ثنيُ الركبة مع التحميل** (الغضروف): القرفصاءُ بأيّ عمق والجلوسُ والقيام والخطوةُ مخالفة، والثنيُ مستلقياً بلا تحميل «لم يُتحقَّق»، ووسمُ الحبو مخالفة",
        kindsK(constraintVerdict(svK([{ pos: 1, from: 1, ex: [1, 2, 3, 4, 5].map((i) => exK(i, `ب${i}`, mCards.get(i)!.steps)) }]), menisc, mCards)),
        [["exercise:1:1", "violation"], ["exercise:1:2", "violation"], ["exercise:1:3", "unverified"], ["exercise:1:4", "violation"], ["exercise:1:5", "violation"]]);
      const thaPost = examConstraints({ core: { surgery: "yes", surgeryType: "tha", surgeryDate: D }, module: { condition: "tha", thaApproach: "posterior" } }, [], { asOf: today });
      const thaAnt = examConstraints({ core: { surgery: "yes", surgeryType: "tha", surgeryDate: D }, module: { condition: "tha", thaApproach: "anterior" } }, [], { asOf: today });
      const hCards = new Map([[1, cardK("hip", "Clamshells: lie on the side and open the knees")], [2, cardK("hip", "اجلس ولا تضع ساقاً على ساق، ثم ضع ساق على ساق للراحة")],
        [3, cardK("shoulder", "دوران خارجي للكتف بالمطاط")], [4, cardK("hip", "Turn your foot inward while lying")]]);
      const hv = (c: typeof thaPost) => kindsK(constraintVerdict(svK([{ pos: 1, from: 1, ex: [1, 2, 3, 4].map((i) => exK(i, `ب${i}`, hCards.get(i)!.steps)) }]), c, hCards));
      same("ل.٧ **دورانُ الورك**: الخلفيّ يمنع التدويرَ للداخل وساقاً على ساق والصدفةُ «لم يُتحقَّق» (خارجيٌّ بحذر)، والأماميّ يمنع الصدفة؛ "
        + "و«دوران خارجي للكتف» ليس دورانَ الورك (بطاقةُ الكتف لا تُحكم)",
        [hv(thaPost), hv(thaAnt)],
        [[["exercise:1:1", "unverified"], ["exercise:1:2", "violation"], ["exercise:1:4", "violation"]], [["exercise:1:1", "violation"], ["exercise:1:2", "unverified"], ["exercise:1:4", "unverified"]]]);
      const rcr = examConstraints({ core: { surgery: "yes", surgeryType: "rotator_cuff", surgeryDate: D } }, [], { asOf: today });
      const sCards = new Map([[1, cardK("shoulder", "تمرين البندول: انحنِ قليلاً ودع الذراع تتدلّى وتتأرجح")], [2, cardK("shoulder", "Passive forward elevation by the therapist")],
        [3, cardK("shoulder", "ارفع ذراعك بالعصا فوق رأسك")], [4, cardK("shoulder", "External rotation with a resistance band")], [5, cardK("elbow", "ثني المرفق بالمطاط")],
        [6, cardK("shoulder", "تمرينٌ للكتف")], [7, cardK("wrist_hand", "اقبض اليد وافتحها")]]);
      same("ل.٨ **إصلاحُ الكفّة بلا تعليمات**: البندوليُّ والسلبيّ متوافقان، ورفعُ الذراع بالعصا والمطّاطُ للكتف مخالفة، والمرفقُ بالمطّاط واليدُ متوافقان (ليسا الكتف)، "
        + "وبطاقةُ كتفٍ لا يُعرف نوعُها «لم يُتحقَّق» — والبرنامجُ المنزليّ «ارفع ذراعك» مخالفة",
        [kindsK(constraintVerdict(svK([{ pos: 1, from: 1, ex: [1, 2, 3, 4, 5, 6, 7].map((i) => exK(i, `ب${i}`, sCards.get(i)!.steps)) }]), rcr, sCards)),
          kindsK(constraintVerdict(svK([], "ارفع ذراعك أمام المرآة عشر مرات"), rcr, sCards))],
        [[["exercise:1:3", "violation"], ["exercise:1:4", "violation"], ["exercise:1:6", "unverified"]], [["texts:home_program", "violation"]]]);
      //  نطاقُ المراحل — القيدُ ينتهي بعد ٤ أيّام (العمليةُ قبل ٣ أيّام): المرحلةُ الأولى (١) قد تقع قبله، والثانية (٧) لا تبدأ قبل اليوم السادس بجلسةٍ في اليوم.
      const tka = examConstraints({ core: { surgery: "yes", surgeryType: "tka", surgeryDate: D, kneeFlexionLimitDeg: 120 } }, [], { asOf: today });
      const tCards = new Map([[1, cardK("knee", "اثنِ الركبة حتى ١١٠°")], [2, cardK("knee", "اثنِ الركبة حتى ١٣٠°")]]);
      const tV = (timing: Parameters<typeof constraintVerdict>[3]) => constraintVerdict(svK([{ pos: 1, from: 1, ex: [exK(1, "ب1", "")] }, { pos: 2, from: 7, ex: [exK(1, "ب1", ""), exK(2, "ب2", "")] }]), tka, tCards, timing);
      const t0V = tV({ asOf: today });
      same("ل.٩ **نطاقُ المراحل**: قيدُ الأسبوع (90°) يحكم المرحلةَ التي قد تقع قبل نهايته ويقول ذلك، والتي تبدأ بعدها يقيناً تحكمها قيودُ المعاينة وحدها (120° — فـ110° متوافقة و130° مخالفة)؛ "
        + "وبعد ثلاث جلسات منفَّذة تقترب الثانية فتدخل، وبعد نهايته لا شيء منه",
        [kindsK(t0V), /قد تبدأ في .* قبل نهاية القيد/.test(t0V.findings[0]?.reasonAr ?? ""), kindsK(tV({ asOf: today, sessionsDone: 3 })),
          kindsK(tV({ asOf: addDaysYmd(today, 4) })), kindsK(tV({ asOf: today, startDay: addDaysYmd(today, 5) }))],
        [[["exercise:1:1", "violation"], ["exercise:2:1", "unverified"], ["exercise:2:2", "violation"]], true,
          [["exercise:1:1", "violation"], ["exercise:2:1", "violation"], ["exercise:2:2", "violation"]],
          [["exercise:1:1", "unverified"], ["exercise:2:1", "unverified"], ["exercise:2:2", "violation"]],
          [["exercise:1:1", "unverified"], ["exercise:2:1", "unverified"], ["exercise:2:2", "violation"]]]);
      const kl = agentConstraintRuleLines([...tka, ...tka]);
      same("ل.١٠ **سطورُ الكاتب**: قيدُ المعاينة (120°) والافتراضيّ (90° بنهايته) سطران لا يُطويان بالمفتاح، والافتراضيُّ يقول متى ينتهي وما يحكم — والهويّةُ تفصلهما في الاتّحاد",
        [kl.map((l) => [l.key, l.limitDeg ?? null, l.untilDate ?? null]), /Post-operative default restriction .* It ends on/.test(kl[1]?.rule ?? ""),
          constraintIdentity(tka[0]) !== constraintIdentity(tka[1])],
        [[["knee_flexion_limit", 120, null], ["knee_flexion_limit", 90, addDaysYmd(D, 7)]], true, true]);
      const pvTka = buildPlanView({ snapshot: { titleAr: "خطّة", mode: "library", totalSessions: 12, sessionsPerWeek: 6, sessionMinutes: 50, forbidden: [], measures: [],
        texts: { precautionsAr: null, stopRulesAr: null, homeProgramAr: null, goalsAr: null }, phases: [], devices: [] } as any, draft: true, version: null, versionAt: null, versionBy: null,
        protocolTitle: null, cards: new Map(), constraints: tka, startDay: today, urgentReferral: [], cautions: ["تنبيهٌ للاختبار"] });
      const sumTka = doctorSummary({ diagnosis: "د", chiefComplaint: null, measured: [], protocolTitle: null, mode: "library", agentAssumptions: [], missing: [], redFlags: [],
        constraints: tka, forbidden: [], findings: [], questionsPending: 0, doseChecks: [], hasPlan: true });
      const sumTha = doctorSummary({ diagnosis: "د", chiefComplaint: null, measured: [], protocolTitle: null, mode: "library", agentAssumptions: [], missing: [], redFlags: [],
        constraints: thaPost, forbidden: [], findings: [], questionsPending: 0, doseChecks: [], hasPlan: true });
      same("ل.١١ **الورقةُ وخلاصةُ الطبيب**: القيدُ الافتراضيّ بنهايته في «قيود المعاينة» والتنبيهُ في سطره، وفي «أهمُّ قيود السلامة» (الرقميُّ وغيرُ الرقميّ — لا اسمُه العامّ)",
        [pvTka.constraints, pvTka.cautions, (sumTka.find((p) => p.key === "safety")?.textAr ?? "").includes(`حتى ${addDaysYmd(D, 7)}`),
          (sumTha.find((p) => p.key === "safety")?.textAr ?? "").includes(`لا تدويرَ داخليّاً للورك (ولا ساقاً على ساق) — حتى ${addDaysYmd(D, 42)}`)],
        [["لا ثنيَ للركبة فوق 120°", `لا ثنيَ للركبة فوق 90° — حتى ${addDaysYmd(D, 7)} (أسبوعٌ من تاريخ العملية)`], ["تنبيهٌ للاختبار"], true, true]);
      const okOrder = parseExamV2(minimalExamV3({ core: { surgery: "yes", surgeryType: "tka", surgeryDate: D, surgeonInstructions: "yes", surgeonDefaultOrder: "forbids",
        surgeonOrderUntil: addDaysYmd(today, 20), surgeonOrderText: "لا ثني فوق 90 لثلاثة أسابيع" } }), { today, diagnosis: "د" });
      const badOrder = parseExamV2(minimalExamV3({ core: { surgery: "yes", surgeryType: "tka", surgeryDate: D, surgeonInstructions: "yes", surgeonDefaultOrder: "maybe" } }), { today, diagnosis: "د" });
      same("ل.١٢ **خانةُ تعليمات الجرّاح** تُحفظ (و«حتى» قد يكون في المستقبل)، وخيارٌ خارج القائمة يُرفض",
        [okOrder.ok ? [okOrder.value.core.surgeonDefaultOrder, okOrder.value.core.surgeonOrderUntil] : okOrder.error, badOrder.ok],
        [["forbids", addDaysYmd(today, 20)], false]);

      //  ل.١٣ — **على النقاط الحقيقية**: استبدالُ ركبةٍ قبل ثلاثة أيّام بلا «أقصى ثنيٍ مسموح» في المعاينة. المرحلةُ الأولى (بطاقاتُ ي.٩: الركوعُ والحبوُ و110°)
      //  مخالفةٌ للقيد الافتراضيّ، وبطاقةُ 120° في المرحلة الثانية (الجلسة ٧ — بعد نهاية القيد) حرّة.
      const cid = async (code: string) => Number((await q(`SELECT id FROM physio_exercises WHERE code = $1`, [`TEST-CONS-${code}`]))[0].id);
      const [kKN, kTG, kAN] = [await cid("KN"), await cid("TG"), await cid("AN")];
      const phaseIdK = async (pos: number) => Number((await q(`SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND position = $2`, [P, pos]))[0].id);
      const CP2 = await card("P2", "ثنيُ الركبة جالساً", "اثنِ الركبة حتى ١٢٠° جالساً.", "knee");
      await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, 30, 2, 10)`, [await phaseIdK(2), CP2]);
      const pK = await patient("كاظم جاسم");
      const sK = await sign(pK, "ما بعد استبدال مفصل الركبة", postOp({ surgeryType: "tka", surgeryDate: D }));
      resetModel();
      const ph1CardsK = (await q(`SELECT exercise_id FROM physio_protocol_phase_exercises WHERE phase_id = $1`, [await phaseIdK(1)])).map((r) => Number(r.exercise_id));
      const planK = { ...plan(HOME_OK), exercise_doses: [...STRUCTURED_DOSES, ...ph1CardsK.filter((id) => !STRUCTURED_DOSES.some((d) => d.phase === 1 && d.exercise_id === id))
        .map((id) => ({ phase: 1, exercise_id: id, ...VISIT_NUMS, visit_note_ar: null, home: { times_per_day: 2, days_per_week: 7, note_ar: null } }))] };
      for (let i = 0; i < 3; i++) { queues.writer.push(msg([tu("submit_plan", planK)])); queues.reviewer.push(pass()); }
      await runAgentOnce({ skipReconcile: true });
      const jK = (await jobsOf(pK))[0];
      const plK = await planOfJob(Number(jK.id));
      const prK = await proposal(Number(plK.id));
      const defK = (prK.constraintCheck.constraints as any[]).filter((c) => c.source === "protocol_default").map((c) => [c.key, c.limitDeg ?? null, c.untilDate ?? null]);
      const violK = (prK.constraintCheck.findings as any[]).filter((f) => f.kind === "violation").map((f) => f.target).sort();
      const firstWriter = JSON.stringify(calls.find((c) => c.role === "writer")?.body ?? {});
      const aK = await approve(Number(plK.id));
      const pvK = await call("GET", `/api/physio/plans/${plK.id}/plan-view`, S.sup);
      same("ل.١٣ **على النقاط الحقيقية**: القيدُ الافتراضيّ بمصدره ونهايته في «قيود المعاينة»، والكاتبُ يقرؤه بنهايته، وبنودُ المرحلة الأولى مخالفة "
        + "وبطاقةُ المرحلة الثانية بعد نهايته حرّة، والاعتمادُ محجوب (٤٠٩)، والورقةُ والخلاصةُ تقولانه بنهايته",
        [sK.ask.status, jK.status, defK, /Post-operative default restriction/.test(firstWriter) && firstWriter.includes(`It ends on ${addDaysYmd(D, 7)}`),
          violK, (prK.constraintCheck.findings as any[]).some((f) => f.target === `exercise:2:${CP2}`), aK.status,
          (pvK.json?.view?.constraints ?? []).includes(`لا ثنيَ للركبة فوق 90° — حتى ${addDaysYmd(D, 7)} (أسبوعٌ من تاريخ العملية)`),
          String((pvK.json?.summary ?? []).find((p: any) => p.key === "safety")?.textAr ?? "").includes(`حتى ${addDaysYmd(D, 7)}`)],
        [202, "succeeded", [["knee_flexion_limit", 90, addDaysYmd(D, 7)]], true, [`exercise:1:${kAN}`, `exercise:1:${kKN}`, `exercise:1:${kTG}`].sort(), false, 409, true, true]);

      //  ══ مراجعةٌ مستقلّة (§4.iq) ══
      //  ل.١٤ (البند ١) — «وضعيةُ الطفل» جثوٌ وقرفصاءٌ عميقة، والنصُّ الحرّ الذي يسمّي تمريناً «لم يُتحقَّق» للقيود الجديدة (فشلاً مغلقاً).
      const noKneel = examConstraints({ core: { movementRestrictions: ["no_kneeling"] } }, []);
      const noPray = examConstraints({ core: { movementRestrictions: ["no_floor_prayer"] } }, []);
      const homeK = (t: string, c: typeof noKneel) => kindsK(constraintVerdict(svK([], t), c, new Map()));
      const tka90 = examConstraints({ core: { surgery: "yes", surgeryType: "tka", surgeryDate: D } }, [], { asOf: today });
      same("ل.١٤ **«وضعيةُ الطفل» والنصُّ الحرّ**: وضعيةُ الطفل وchild's pose وbalasana مخالفةٌ للركوع والقرفصاء (وحدِّ الـ90° بعد استبدال الركبة)، "
        + "و«وضعُ الطفل على بطنه» وصفٌ لا تمرين؛ والبرنامجُ المنزليّ الذي يسمّي تمريناً بلا ذكرٍ للطرف السفليّ «لم يُتحقَّق»، وبلا تمرين لا شيء",
        [homeK("وضعية الطفل 30 ثانية × 3", noKneel), homeK("Child's pose stretch 30 s x3", noPray), homeK("Balasana hold", noKneel),
          homeK("وضعية الطفل 30 ثانية", tka90),
          homeK("وضع الطفل على بطنه للعب ١٠ دقائق", noKneel), homeK("تمطيط ٣٠ ثانية × ٣ مرات يومياً", noKneel), homeK("Cat-camel stretch, 10 reps", noPray),
          homeK("راجع الطبيب بعد أسبوعين ومعك الأشعة", noKneel)],
        [[["texts:home_program", "violation"]], [["texts:home_program", "violation"]], [["texts:home_program", "violation"]], [["texts:home_program", "violation"]],
          [], [["texts:home_program", "unverified"]], [["texts:home_program", "unverified"]], []]);

      //  ل.١٥ (البند ٠) — **المرحلةُ التي أعفاها تقديرُ الزمن وحده** تُعلَّم بأبكر يومٍ يُسمح فيه بها، و**التنفيذُ يومَ الجلسة** يمنع ما يخالف القيدَ النافذ.
      const exem = (timing: Parameters<typeof constraintVerdict>[3]) => timingExemptPhases(
        svK([{ pos: 1, from: 1, ex: [exK(1, "ب1", "")] }, { pos: 2, from: 7, ex: [exK(1, "ب1", ""), exK(2, "ب2", "")] }]), tka, tCards, timing).map((x) => [x.position, x.notBefore]);
      const blockOn = (day: string, ex = [exK(2, "ب2", "")]) => postOpSessionBlock(svK([{ pos: 2, from: 7, ex }]), tka, tCards, day);
      const b0 = blockOn(today);
      //  §4.iv (إعادةُ اختبار وكيل كروم) — **قيدُ المعاينة الصريح يحكم التنفيذ كلَّ يوم**: كان التنفيذُ يُصفّي القيودَ إلى الافتراضيّ وحده، فتمرينُ 130° يمرّ
      //  يومَ نهاية القيد الافتراضيّ وما بعده تحت «أقصى ثنيٍ مسموح 120°» في المعاينة. صار يُردّ بقيد المعاينة باسمه (لا «ما بعد العملية»)، و110° تمرّ.
      const bEnd = blockOn(addDaysYmd(D, 7));
      same("ل.١٥ **نطاقُ المراحل والتنفيذ**: المرحلةُ الثانية (130° بعد الجلسة ٧) أعفاها التقديرُ وحده فتُعلَّم بنهاية القيد، وبعد ثلاث جلساتٍ لا إعفاء (تُحكم بالقيد)؛ "
        + "والجلسةُ اليومَ بتمرين 130° مرفوضةٌ بالقيدين (الافتراضيّ بنهايته وقيدِ المعاينة)، و110° يومَ نهايته وبعدها تمرّ، "
        + "**و130° يومَ نهاية الافتراضيّ وبعده مرفوضةٌ بقيد المعاينة (120°) وحده** (§4.iv)",
        [exem({ asOf: today }), exem({ asOf: today, sessionsDone: 3 }), Boolean(b0), b0?.findings.map((f) => f.target),
          (b0?.textAr ?? "").includes(`نافذٌ حتى ${addDaysYmd(D, 7)}`), (b0?.textAr ?? "").includes("قيدَ المعاينة «لا ثنيَ للركبة فوق 120°»"),
          bEnd?.findings.map((f) => f.target) ?? null, (bEnd?.textAr ?? "").includes("قيدَ المعاينة «لا ثنيَ للركبة فوق 120°»"),
          /ما بعد العملية|نافذٌ حتى/.test(bEnd?.textAr ?? ""), blockOn(addDaysYmd(D, 30))?.findings.map((f) => f.target) ?? null,
          blockOn(today, [exK(1, "ب1", "")])?.findings.map((f) => f.target) ?? null, blockOn(addDaysYmd(D, 7), [exK(1, "ب1", "")])],
        [[[2, addDaysYmd(D, 7)]], [], true, ["exercise:2:2"], true, true, ["exercise:2:2"], true, false, ["exercise:2:2"], ["exercise:2:1"], null]);
      //  §4.iv — قيدٌ افتراضيّ نافذٌ بمفتاحٍ آخر لا يُخفي قيدَ المعاينة: كان التنفيذُ يفحص بالافتراضيّ وحده فيمرّ الركوعُ تحت «لا ركوع» في المعاينة.
      const kneelCards = new Map([[1, cardK("knee", "اجثُ على ركبتيك على الحصيرة ٣٠ ثانية")], [2, cardK("knee", "استلقِ على ظهرك وشدّ عضلة الفخذ ١٠ ثوانٍ")]]);
      const menKneel = [...examConstraints({ core: { surgery: "yes", surgeryType: "meniscus", surgeryDate: D, movementRestrictions: ["no_kneeling"] },
        module: { condition: "meniscal", meniscalTrack: "post_repair" } }, [], { asOf: today })];
      const kb = (cs: typeof menKneel, day: string, ids = [1, 2]) => postOpSessionBlock(svK([{ pos: 1, from: 1, ex: ids.map((i) => exK(i, `ك${i}`, "")) }]), cs, kneelCards, day);
      const exOnly = examConstraints({ core: { movementRestrictions: ["no_kneeling"] } }, []);
      same("ل.١٥ب **كلُّ قيدٍ صريح نافذ يحكم التنفيذ** (§4.iv): الجثوُ تحت «لا ركوع» في المعاينة يُردّ والقيدُ الافتراضيّ (لا ثنيَ مع التحميل) نافذٌ بمفتاحٍ آخر، "
        + "وبعد نهاية الافتراضيّ، وبلا عمليةٍ أصلاً؛ والسببُ «قيدَ المعاينة» لا «ما بعد العملية»؛ وتمرينٌ مستلقٍ يمرّ، وبلا قيودٍ لا شيء",
        [menKneel.map((c) => [c.key, c.source]), kb(menKneel, today)?.findings.map((f) => f.target) ?? null, kb(menKneel, addDaysYmd(D, 60))?.findings.map((f) => f.target) ?? null,
          kb(exOnly, today)?.findings.map((f) => f.target) ?? null, (kb(exOnly, today)?.textAr ?? "").includes("قيدَ المعاينة «"),
          /ما بعد العملية|تعليماتِ الجرّاح/.test(kb(exOnly, today)?.textAr ?? ""), (kb(exOnly, today)?.textAr ?? "").includes("عدّل القيدَ في معاينةٍ جديدة"),
          kb(exOnly, today, [2]), kb([], today)],
        [[["no_kneeling", "exam_field"], ["no_loaded_knee_flexion", "protocol_default"]], ["exercise:1:1"], ["exercise:1:1"], ["exercise:1:1"], true, false, true, null, null]);

      //  ل.١٦ (البند ٠) — **على النقاط الحقيقية**: تُصحَّح خطّةُ ل.١٣ وتُعتمد؛ فالمرحلةُ الثانية (بطاقةُ 120°) تُعلَّم في الخطّة والورقة بنهاية القيد،
      //  وجلسةُ اليوم بالمرحلة الثانية يختارها المعالج ⟵ ٤٠٩ `postop_restriction_in_force` ولا تُكتب جلسة، وبالبطاقة «لم يُنفَّذ» بسببها تمرّ.
      const rmK = await fix(Number(plK.id), { removeExercises: [{ phase: 1, exerciseId: kKN }, { phase: 1, exerciseId: kTG }, { phase: 1, exerciseId: kAN }] });
      await fix(Number(plK.id), { reviewTargets: (rmK.json?.findings ?? []).map((f: any) => f.target) });
      const aK2 = await approve(Number(plK.id));
      const pvK2 = await call("GET", `/api/physio/plans/${plK.id}/plan-view`, S.sup);
      const shK = await call("GET", `/api/physio/plans/${plK.id}/sheets/exercises`, S.sup);
      await call("PUT", `/api/physio/plans/${plK.id}/part-assignments`, S.sup, { devices: TECH, exercises: TECH });
      const verK = Number((await q(`SELECT opus_version FROM physio_plans WHERE id = $1`, [plK.id]))[0].opus_version);
      const ph2K = (await q(`SELECT e.exercise_id FROM physio_plan_phase_exercises e JOIN physio_plan_phases ph ON ph.id = e.phase_id
          WHERE ph.plan_id = $1 AND ph.position = 2 ORDER BY e.position, e.id`, [plK.id])).map((r) => Number(r.exercise_id));
      const runK = (exs: { exerciseId: number; done: boolean; note: string | null }[]) => call("POST", `/api/physio/plans/${plK.id}/sessions`, S.tech,
        { parts: ["exercises"], items: [], exercises: exs, phasePosition: 2, phaseManual: true, planVersion: verK, date: today, confirmSameDay: true });
      const xK1 = await runK(ph2K.map((id) => ({ exerciseId: id, done: true, note: null })));
      const nSessK = Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1`, [plK.id]))[0].n);
      const xK2 = await runK(ph2K.map((id) => ({ exerciseId: id, done: id !== CP2, note: id === CP2 ? "قيدُ ما بعد العملية" : null })));
      same("ل.١٦ **على النقاط الحقيقية**: الاعتماد بعد التصحيح، و«لا تُبدأ قبل» نهايةِ القيد على المرحلة الثانية في الخطّة وملخّص المعالج والورقة، "
        + "وجلسةٌ اليومَ بالمرحلة الثانية وبطاقة 120° «نُفّذ» ⟵ ٤٠٩ بالقيد ونهايته ولا جلسة، وبها «لم يُنفَّذ» بسببها ⟵ تُسجَّل",
        [aK2.status, (pvK2.json?.view?.phases ?? []).map((p: any) => [p.position, p.notBefore?.date ?? null]),
          String((pvK2.json?.brief?.phases ?? []).find((p: any) => p.position === 2)?.notBefore ?? "").includes(addDaysYmd(D, 7)),
          shK.status, (shK.json?.postOp?.constraints ?? []).length > 0, (shK.json?.postOp?.phaseNotBefore ?? []).map((x: any) => [x.position, x.notBefore]),
          ph2K.includes(CP2), xK1.status, xK1.json?.code, String(xK1.json?.error ?? "").includes(`نافذٌ حتى ${addDaysYmd(D, 7)}`), nSessK, xK2.status],
        [200, [[1, null], [2, addDaysYmd(D, 7)]], true, 200, true, [[2, addDaysYmd(D, 7)]], true, 409, "postop_restriction_in_force", true, 0, 200]);

      //  ل.١٧ (§4.iv — إعادةُ اختبار وكيل كروم) — **على النقاط الحقيقية، خطّةٌ يدوية بلا عملية**: المعاينةُ «لا ركوعَ على الركبة» صريحاً، والخطّةُ اليدوية
      //  على بروتوكولٍ فيه بطاقةُ جثو (لا بوّابةَ قيودٍ عند اعتماد اليدوية). كان التنفيذُ يعود بلا فحصٍ لأنْ لا قيدَ افتراضيّاً؛ فصار الجثوُ «نُفّذ» ⟵ ٤٠٩
      //  بقيد المعاينة ولا جلسة، وبه «لم يُنفَّذ» بسببه ⟵ تُسجَّل.
      const CKN = await card("MKN", "الجثوُ على الركبتين", "اجثُ على ركبتيك على الحصيرة وابقَ ٣٠ ثانية.", "knee");
      const PM = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes)
        VALUES ('TEST-CONS-MAN', 'بروتوكول يدوي للقيود', 'Manual constraints protocol', 'spine', 'adult', 'approved', 12, 12, 6, 50) RETURNING id`))[0].id);
      const phM = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, 1, 'واحدة', 'One', 1, 12) RETURNING id`, [PM]))[0].id);
      for (const [i, e] of [CKN, CTA].entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [phM, e, i]);
      await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, 'recommended', 20, '{}'::jsonb, 'core')`, [PM, devId.exercise]);
      const pM = await patient("منى يدوية");
      const sgM = await call("POST", `/api/medical/patients/${pM}/exams`, S.spec, { idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "",
        plan: "", notes: "", diagnosis: "ألم الركبة", prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] },
        assessment: minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no", movementRestrictions: ["no_kneeling"] }, module: { condition: "nonspecific" } }) });
      const mkM = await call("POST", `/api/patients/${pM}/physio-plans`, S.spec, { protocolId: PM });
      const planM = Number(mkM.json?.id);
      const actM = await call("POST", `/api/physio/plans/${planM}/activate`, S.spec);
      const runM = (doneKneel: boolean) => call("POST", `/api/physio/plans/${planM}/sessions`, S.tech, { items: [{ deviceId: devId.exercise, done: true, minutes: 20, note: null }], confirmSameDay: true, date: today,
        exercises: [{ exerciseId: CKN, done: doneKneel, note: doneKneel ? null : "لا ركوعَ في المعاينة" }, { exerciseId: CTA, done: true, note: null }] });
      const xM1 = await runM(true);
      const nM1 = Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1`, [planM]))[0].n);
      const xM2 = await runM(false);
      same("ل.١٧ **على النقاط الحقيقية — خطّةٌ يدوية وقيدُ المعاينة وحده** (§4.iv): الجثوُ «نُفّذ» تحت «لا ركوع» ⟵ ٤٠٩ بقيد المعاينة باسمه ولا جلسة، "
        + "والمصدرُ في التفاصيل، وبه «لم يُنفَّذ» بسببه ⟵ تُسجَّل",
        [sgM.status, mkM.status < 300, actM.status, xM1.status, xM1.json?.code, String(xM1.json?.error ?? "").includes("قيدَ المعاينة «لا ركوعَ على الركبة (لا جثوَ ولا وضعيةَ الحبو)»"),
          /ما بعد العملية/.test(String(xM1.json?.error ?? "")),
          JSON.stringify(xM1.json?.details ?? xM1.json ?? {}).includes("exam_field"), nM1, xM2.status],
        [200, true, 200, 409, "postop_restriction_in_force", true, false, true, 0, 200]);

      //  ل.١٨ (§4.iv التكملة — مراجعةُ التحقّق) — **العلامةُ الطارئة تمنع كلَّ مسار لا Bionic AI وحده**: معاينةٌ جديدة «اشتباهُ خثرة: نعم» ⟵ لا جلسةَ في الخطّة
      //  اليدوية القائمة، ولا «خطة جديدة»؛ وجلسةٌ بتاريخ أمس (قبل المعاينة الطارئة) تُسجَّل؛ ومعاينةٌ بعدها تُجاب فيها العلامة «لا» ⟵ تعود الجلسات.
      const exam = (rf: Record<string, string>) => call("POST", `/api/medical/patients/${pM}/exams`, S.spec, { idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "",
        clinicalFindings: "", plan: "", notes: "", diagnosis: "ألم الركبة", prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] },
        assessment: minimalExamV3({ core: { group: "lumbar", side: "axial", diabetes: "no", fasting: "no", movementRestrictions: ["no_kneeling"] }, module: { condition: "nonspecific" }, redFlags: rf as any }) });
      const sgE = await exam({ dvt_pe: "yes" });
      const nE0 = Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1`, [planM]))[0].n);
      const xE1 = await runM(false);
      const mkE = await call("POST", `/api/patients/${pM}/physio-plans`, S.spec, { protocolId: PM });
      const yesterday = addDaysYmd(today, -1);
      const xE2 = await call("POST", `/api/physio/plans/${planM}/sessions`, S.tech, { items: [{ deviceId: devId.exercise, done: true, minutes: 20, note: null }], confirmSameDay: true, date: yesterday,
        exercises: [{ exerciseId: CKN, done: false, note: "لا ركوع" }, { exerciseId: CTA, done: true, note: null }] });
      const nE1 = Number((await q(`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = $1`, [planM]))[0].n);
      const sgE2 = await exam({ dvt_pe: "no" });
      const xE3 = await runM(false);
      same("ل.١٨ **العلامةُ الطارئة إحالةٌ في كلّ مسار** (§4.iv): بعد معاينةٍ «اشتباهُ خثرة: نعم» ⟵ جلسةُ اليوم في الخطّة اليدوية ٤٠٩ `red_flag_emergency` بإجرائها ولا جلسة، "
        + "و«خطة جديدة» ٤٠٩ — وجلسةُ أمس (قبل المعاينة الطارئة) تُسجَّل، ومعاينةٌ بعدها «لا» ⟵ تعود الجلسة",
        [sgE.status, xE1.status, xE1.json?.code, String(xE1.json?.error ?? "").includes("لا تمرينَ"), mkE.status, mkE.json?.code, xE2.status, nE1 - nE0, sgE2.status, xE3.status],
        [200, 409, "red_flag_emergency", true, 409, "red_flag_emergency", 200, 1, 200, 200]);
    }

    console.log(`\n⏱️  مدّةُ سيناريو «أ» (بنموذجٍ مزيّف): ${((Date.now() - t0) / 1000).toFixed(1)} ث — لا تقيس زمنَ النموذج الحقيقيّ`);
  } finally {
    await q(`UPDATE physio_protocols SET code = 'TEST-CONS-LIB' WHERE id = $1`, [P]).catch(() => undefined);
    await q(`UPDATE physio_protocols SET code = 'lbp-chronic-adult' WHERE code = 'lbp-chronic-adult--cons'`).catch(() => undefined);
    for (const pid of (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id))) {
      await softDeletePatient({ patientId: pid, reason: "انتهى اختبار القيود", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any }).catch(() => undefined);
    }
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

function editBody(exOver: Record<string, unknown>, targets?: string[]) {
  return { totalSessions: 12, sessionsPerWeek: 6, sessionMinutes: 50, startingPhase: 1, devices: [],
    phases: [{ position: 1, nameAr: "م", sessionFrom: 1, sessionTo: 6, goals: null, progressCriteria: null, education: null, notes: null,
      exercises: [{ exerciseId: 1, sets: 2, reps: 10, holdSeconds: null, restSeconds: null, doseNote: null, ...exOver }] }],
    exerciseReasons: [], texts: { precautionsAr: null, stopRulesAr: null, homeProgramAr: null, goalsAr: null }, measures: null, keepSourceUrls: [], addSources: [],
    ...(targets !== undefined ? { constraintReviewTargets: targets } : {}) };
}

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id));
  await q(`DELETE FROM physio_agent_jobs WHERE patient_id = ANY($1::int[])`, [pts]);
  for (const id of pts) { try { await storage.deletePatient(id); } catch { /* */ } }
  await q(`DELETE FROM physio_protocols WHERE code IN ('TEST-CONS-LIB', 'TEST-CONS-MAN')`);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-CONS-%'`).catch(() => undefined);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = $1`, [B1]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
