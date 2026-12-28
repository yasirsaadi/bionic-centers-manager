// «أعِده إلى Opus» والتعديلُ بعد الاعتماد ونسخُ خطّة Opus المرقّمة (§4.hb — ترحيل ٢٠٠). `npm run test:physio-agent-revise`
// القواعدُ الصرفة (اللقطةُ والفرقُ والجسمُ الصارم وبوّاباتُ النسخة والخصوصية)، ثمّ النقاطُ الحقيقية والعاملُ على Postgres محلّي **بنموذجٍ مزيّف** — لا مفتاح.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-agent-revise-test-secret";
delete process.env.ANTHROPIC_API_KEY;

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import Anthropic from "@anthropic-ai/sdk";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import { applyProductionChecks } from "./test_fixtures/production_checks";
import { canEditOpusPlan, JOB_ERROR_TEXTS, normalizeSourceUrl, parseSubmittedPlan } from "@shared/physio_agent";
import { deviceSessionsFrom, draftDeviceSessions, setDeviceSessions, withDeviceSessions } from "@shared/physio_quick_edit";
import { planSchedule } from "@shared/physio_plan_schedule";
import { findAuthoredLeaks, patientIdentifierSet, redactDeep, stripNoteEcho } from "@shared/physio_agent_privacy";
import {
  applyPlanEdit, canonicalJson, snapshotContent, composePlanColumns, diffSnapshots, diffSummaryAr, editFromSnapshot, parsePlanEdit, snapshotFromAmendDelta, FORBIDDEN_LINE_PREFIX,
  type PlanSnapshot,
} from "@shared/physio_plan_versions";
import { applyEditGates, type EditGateContext } from "@shared/physio_plan_edit_gates";
import { extensionAtLastVisitText } from "@shared/physio_stale_visits";
import { toEnglishDigits } from "@shared/digits";
import type { GateProtocol } from "@shared/physio_agent_gates";
import { setAgentModelForTests, type AgentModelCall, authoredTextOf } from "./physio_agent/model";
import { REVISION_BLOCK_OPEN, setRetryDelaysForTests, withTruncationNote } from "./physio_agent/conversation";
import { recoverStale, runAgentOnce, setAgentTimingForTests } from "./physio_agent/worker";
import { softDeletePatient } from "./patients/trash_store";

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

const PORT = Number(process.env.PHYSIO_AGENT_REVISE_TEST_PORT) || 7043;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "زوزو-قيقي";
const B1 = 9951;
const B2 = 9952;
const ADMIN = 9961, SUP = 9962, SPEC = 9963, TECH = 9965, SPEC2 = 9966, REC = 9967;
const IDS = [ADMIN, SUP, SPEC, TECH, SPEC2, REC];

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
const pass = () => msg([tu("submit_review", { verdict: "pass", summary_ar: "سليمة", issues: [], checked: ["note"] })]);
const NICE = "https://www.nice.org.uk/guidance/ng59";

const dev = (code: string, over: Record<string, unknown> = {}) => ({ device_code: code, use: "core", minutes: 15, every_days: null, times: null, btl_model_id: null,
  //  §4.ia — الجهازُ المساعد بسببٍ خاصٍّ بالمريض وشرطِ إعادة النظر (يُعاد إلى الكاتب بدونهما).
  program: null, fallback: [], evidence: null, reason_ar: `سبب ${code} لهذا المريض تحديداً`, reason_en: "why", reassess_ar: "يُعاد النظر بعد 6 جلسات", ...over });

async function main() {
  // ══ ق. الصرفة ══════════════════════════════════════════════════════════════════════════════════════
  console.log("\n── ق. القواعدُ الصرفة ──");
  const proto = (over: Partial<GateProtocol> = {}): GateProtocol => ({
    id: 77, code: "t", status: "approved", origin: "library", isArchived: false, totalSessions: 12, maxTotalSessions: 18, sessionsPerWeek: 6, sessionMinutes: 50,
    devices: [
      { deviceCode: "electro", centreUse: "core", evidence: "recommended", minutes: 20, everyDays: null, times: null, params: {}, parameters: "P-electro", parametersEn: null, note: null, noteEn: null },
      { deviceCode: "tecar", centreUse: "adjunct", evidence: "optional", minutes: 10, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null },
      { deviceCode: "ultrasound", centreUse: "not_used", evidence: "not_recommended", minutes: null, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null },
    ],
    phases: [
      { position: 1, nameAr: "أولى", nameEn: "One", sessionFrom: 1, sessionTo: 6, timeframe: null, timeframeEn: null, goals: null, goalsEn: null, education: null, educationEn: null,
        progressCriteria: null, progressCriteriaEn: null, notes: null, notesEn: null,
        exercises: [{ exerciseId: 1, sets: 2, reps: 10, holdSeconds: null, restSeconds: null, doseNote: null, doseNoteEn: null, note: null, noteEn: null }] },
      { position: 2, nameAr: "ثانية", nameEn: "Two", sessionFrom: 7, sessionTo: 12, timeframe: null, timeframeEn: null, goals: null, goalsEn: null, education: null, educationEn: null,
        progressCriteria: null, progressCriteriaEn: null, notes: null, notesEn: null,
        exercises: [{ exerciseId: 2, sets: 3, reps: 12, holdSeconds: null, restSeconds: null, doseNote: null, doseNoteEn: null, note: null, noteEn: null }] },
    ],
    ...over,
  });
  const ex = (id: number, nameAr = `تمرين ${id}`) => ({ exerciseId: id, nameAr, nameEn: `Ex ${id}`, sets: 2, reps: 10, holdSeconds: null, restSeconds: null, doseNote: null,
    doseNoteEn: null, note: null, noteEn: null, card: { steps: `خطوات ${id}`, stepsEn: null, stopIf: null, stopIfEn: null, images: [], updatedAt: null } });
  const baseSnap = (): PlanSnapshot => ({
    schema: 1, mode: "library", protocolId: 77, draftProtocolId: null, protocolCode: "t", titleAr: "خطّة", titleEn: "Plan", track: null, startingPhase: 1,
    totalSessions: 12, sessionsPerWeek: 6, sessionMinutes: 50,
    texts: { goalsAr: null, goalsEn: null, precautionsAr: "احتياط", precautionsEn: null, stopRulesAr: "توقّف إذا", stopRulesEn: null, homeProgramAr: null, homeProgramEn: null,
      rationaleAr: "لأنّ", rationaleEn: null },
    protocolTexts: { goals: null, goalsEn: null, exercises: null, exercisesEn: null, contraindications: "موانعُ البروتوكول", contraindicationsEn: null, precautions: null, precautionsEn: null },
    forbidden: [{ deviceCode: "shockwaves", nameAr: "الموجات الصادمة", reasonAr: "الوارفارين", source: "exam" }],
    devices: [{ deviceCode: "electro", nameAr: "التحفيز", nameEn: "Electro", use: "core", minutes: 15, everyDays: null, times: null, parameters: "P-electro", parametersEn: null,
      note: "سبب", noteEn: null, evidence: "recommended", reasonAr: "سبب", reasonEn: "", btl: { modelId: "btl-4825s-electro", modelNameEn: "BTL-4825S", program: null,
        fallback: [{ key: "frequency_hz", labelEn: "Frequency", value: 100, unit: "Hz", source: "https://x.org/a" }], flags: [] }, protocolParams: {} }],
    phases: [
      { position: 1, nameAr: "أولى", nameEn: "One", sessionFrom: 1, sessionTo: 6, timeframe: null, timeframeEn: null, goals: null, goalsEn: null, education: null, educationEn: null,
        progressCriteria: null, progressCriteriaEn: null, notes: null, notesEn: null, exercises: [ex(1)] },
      { position: 2, nameAr: "ثانية", nameEn: "Two", sessionFrom: 7, sessionTo: 12, timeframe: null, timeframeEn: null, goals: null, goalsEn: null, education: null, educationEn: null,
        progressCriteria: null, progressCriteriaEn: null, notes: null, notesEn: null, exercises: [ex(2)] },
    ],
    exerciseChanges: [], phaseNotes: [], measuresOwn: false, measures: [], sources: [], removed: [],
    basis: { examId: 1, examFingerprint: "f", gateCode: "clear", redFlagReviewIds: [], approverConstraintReviewIds: [], branchId: 1, protocolUpdatedAt: null },
  });
  const exMap = new Map([[1, { archived: false, status: "approved", kind: "strength", region: "lumbar" }], [2, { archived: false, status: "approved", kind: "strength", region: "lumbar" }],
    [3, { archived: false, status: "approved", kind: "strength", region: "lumbar" }], [4, { archived: false, status: "draft", kind: "strength", region: "lumbar" }]]);
  const ectx = (over: Partial<EditGateContext> = {}): EditGateContext => ({
    agentGate: { allowed: true, code: "clear", reason: "" }, forbidden: baseSnap().forbidden, knownDeviceCodes: new Set(["electro", "tecar", "ultrasound", "shockwaves", "laser"]),
    branchAvailable: new Set(["electro", "tecar", "ultrasound", "shockwaves"]), protocol: proto(), exercises: exMap, fetchedUrls: new Set(), sessionsDone: 0, baseVersion: 1, ...over,
  });
  const lookups = { cards: new Map([[3, { nameAr: "تمرين ٣", nameEn: "Ex 3", card: { steps: "خ٣", stepsEn: null, stopIf: null, stopIfEn: null, images: [], updatedAt: null } }]]),
    deviceLabels: new Map([["tecar", { nameAr: "التيكار", nameEn: "Tecar" }], ["electro", { nameAr: "التحفيز", nameEn: "Electro" }]]), protocolLines: new Map(proto().devices.map((d) => [d.deviceCode, d])) };
  const edited = (fn: (e: ReturnType<typeof editFromSnapshot>) => void) => { const e = editFromSnapshot(baseSnap()); fn(e); return applyPlanEdit(baseSnap(), e, lookups); };
  const dgate = (c: PlanSnapshot, over: Partial<EditGateContext> = {}) => applyEditGates(c, ectx(over), "direct_edit", baseSnap());
  /** **تغطيةُ الأوراق**: كلُّ ورقةٍ في محتوى `make()` تُغيَّر وحدها إلى علامةٍ فريدة، ويُطلب أن تظهر العلامةُ في الفرق عن `from()`
   *  (والمنطقيُّ يكفيه فرقٌ غيرُ فارغ). `only` يحصر الأوراقَ المفحوصة. */
  const leafCoverage = (make: () => PlanSnapshot, _id: (b: PlanSnapshot) => PlanSnapshot, only?: (path: (string | number)[]) => boolean, from: () => PlanSnapshot = make) => {
    const paths: (string | number)[][] = [];
    const walk = (v: any, path: (string | number)[]) => {
      if (v !== null && typeof v === "object") { for (const k of Object.keys(v)) walk(v[k], [...path, Array.isArray(v) ? Number(k) : k]); return; }
      paths.push(path);
    };
    walk(JSON.parse(JSON.stringify(snapshotContent(make()))), []);
    const missed: string[] = []; let n = 0;
    for (const path of paths) {
      if (path[0] === "schema" || (only && !only(path))) continue;
      const b = make() as any; let o = b; for (const k of path.slice(0, -1)) o = o[k];
      const k = path.at(-1)!; const v = o[k]; n++;
      if (typeof v === "boolean") { o[k] = !v; if (diffSnapshots(from(), b).empty) missed.push(path.join(".")); continue; }
      const mark = typeof v === "number" ? 900000 + n : `MARK${n}`;
      o[k] = mark;
      if (!JSON.stringify(diffSnapshots(from(), b)).includes(String(mark))) missed.push(path.join("."));
    }
    return { many: n > 30, missed };
  };

  same("P.1 البصمةُ لا يغيّرها ترتيبُ المفاتيح", canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
  same("P.2 **سطرُ الممنوع يُعاد تركيبُه دائماً** — مسحُ الاحتياطات لا يُسقطه، وجهازٌ ممنوعٌ بسببين مرّةً بسببيه", (() => {
    const s = baseSnap(); s.texts.precautionsAr = null; s.forbidden.push({ deviceCode: "shockwaves", nameAr: "الموجات الصادمة", reasonAr: "بقرار المعتمِد: لا", source: "approver" });
    const p = composePlanColumns(s).precautions ?? ""; return [p.includes(FORBIDDEN_LINE_PREFIX), (p.match(/الموجات الصادمة/g) ?? []).length, p.startsWith("موانعُ البروتوكول")]; })(), [true, 1, true]);
  same("P.3 الفرقُ بالأقسام ومَن أحدثه (`gate` حين لمسه سطرُ بوّابة)", (() => {
    const a = baseSnap(); const b = baseSnap(); b.totalSessions = 10; b.devices[0].minutes = 20; b.texts.precautionsAr = "جديد";
    const d = diffSnapshots(a, b, [{ target: "device:electro", kind: "clamped" }], "approver");
    return d.sections.map((s) => [s.key, s.changes.map((c) => c.by)]); })(), [["dose", ["approver"]], ["devices", ["gate"]], ["precautions", ["approver"]]]);
  same("P.4 ملخّصُ الفرق: أربعٌ ثمّ «و… أخرى» بالأرقام الهنديّة", (() => {
    const a = baseSnap(); const b = baseSnap(); b.totalSessions = 10; b.sessionsPerWeek = 5; b.sessionMinutes = 40; b.startingPhase = 2; b.texts.precautionsAr = "x"; b.texts.stopRulesAr = "y"; b.texts.rationaleAr = "z";
    return diffSummaryAr(diffSnapshots(a, b)).endsWith("و3 تغييرات أخرى"); })(), true);
  same("P.5 **جسمُ التعديل صارم** — مفتاحٌ مجهول في كلّ مستوى خطأ، وناقصٌ خطأ، والصحيحُ يُقبل", (() => {
    const good = editFromSnapshot(baseSnap());
    const r = (x: any) => parsePlanEdit(x).ok;
    return [r(good), r({ ...good, extra: 1 }), r({ ...good, devices: [{ ...good.devices[0], hack: 1 }] }), r({ ...good, devices: [{ ...good.devices[0], fallback: [{ ...good.devices[0].fallback[0], unit: "Hz" }] }] }),
      r({ ...good, phases: [{ ...good.phases[0], exercises: [{ ...good.phases[0].exercises[0], name: "x" }] }] }), r({ ...good, texts: { ...good.texts, forbidden: "x" } }),
      r((() => { const { measures: _m, ...rest } = good; return rest; })())]; })(), [true, false, false, false, false, false, false]);
  same("P.6 **قفلُ تعديل Bionic AI**: الوضعُ والبروتوكولُ مقفلان، والمكتبةُ بلا مراحل، وخارجَها بلا `exercise_changes`", (() => {
    const lock = { mode: "library" as const, protocolId: 77 };
    const lib = { mode: "library", protocol_id: 77, starting_phase: 1, dose: {}, devices: [], phases: [], exercise_changes: [] };
    return [parseSubmittedPlan(lib, lock).ok, parseSubmittedPlan({ ...lib, protocol_id: 78 }, lock).ok, parseSubmittedPlan({ ...lib, mode: "out_of_library" }, lock).ok,
      parseSubmittedPlan({ ...lib, phases: [{ name_ar: "x", exercises: [] }] }, lock).ok,
      parseSubmittedPlan({ mode: "out_of_library", protocol_id: null, phases: [{ name_ar: "x", exercises: [] }], exercise_changes: [{ phase: 1, from_exercise_id: 1, to_exercise_id: 2, reason_ar: "x" }] },
        { mode: "out_of_library", protocolId: null }).ok]; })(), [true, false, false, false, false]);
  same("P.7tf **تعديلُ العدد أو التواتر يعيد حسابَ توقيت المرحلة** ونصُّ البروتوكول باقٍ، **وتصحيحُ النطاقات في البوّابة كذلك**، والتعديلُ الذي لم يمسّهما لا يلمسه", (() => {
    const iso = (t: string | null) => String(t ?? "").replace(/[\u2066\u2069]/g, "");
    const b = baseSnap();
    b.phases[0].timeframe = "الزيارات 1–6 ≈ الأسبوع 1 بمعدّل 6 في الأسبوع — نحو الأسبوع الأوّل";
    b.phases[1].timeframe = "نحو الأسبوع الثاني";
    const run = (fn: (e: ReturnType<typeof editFromSnapshot>) => void) => { const e = editFromSnapshot(b); fn(e); return applyPlanEdit(b, e, lookups); };
    const spw = run((e) => { e.sessionsPerWeek = 3; });
    const same0 = run(() => {});
    const total = run((e) => { e.totalSessions = 18; });
    const g = applyEditGates(total, ectx({ protocol: proto({ maxTotalSessions: 24 }) }), "opus_amend", b);
    return [spw.phases.map((p) => iso(p.timeframe)), same0.phases.map((p) => p.timeframe), g.snapshot.phases.map((p) => [p.sessionFrom, p.sessionTo, iso(p.timeframe)])]; })(),
    [["الزيارات 1–6 ≈ الأسبوعان 1–2 بمعدّل 3 في الأسبوع — نحو الأسبوع الأوّل", "الزيارات 7–12 ≈ الأسبوعان 3–4 بمعدّل 3 في الأسبوع — نحو الأسبوع الثاني"],
      ["الزيارات 1–6 ≈ الأسبوع 1 بمعدّل 6 في الأسبوع — نحو الأسبوع الأوّل", "نحو الأسبوع الثاني"],
      [[1, 9, "الزيارات 1–9 ≈ الأسبوعان 1–2 بمعدّل 6 في الأسبوع — نحو الأسبوع الأوّل"], [10, 18, "الزيارات 10–18 ≈ الأسبوعان 2–3 بمعدّل 6 في الأسبوع — نحو الأسبوع الثاني"]]]);
  //  §4.iv (إعادةُ اختبار وكيل كروم: «تمديد» عند الزيارة ٢٤ في خطّة كتفٍ من ١٦) — **EG11c في كلّ نسخة**: خطّةٌ أقصرُ من بروتوكولها بلا زيارةٍ بعد آخرها.
  same("P.7st **لا زيارةَ بعد آخر الخطّة في نصّ المرحلة**: الاعتمادُ بعددٍ أقلّ من البروتوكول يحفظها مصحَّحة (سطرٌ في السجلّ لا مانع)، والتعديلُ المباشر "
    + "الذي ينقص العددَ مانعٌ باقتراحٍ يحذفها ويمرّ بعده، وما كتبه المعتمِد («في الزيارة ٢٠») يُحذف كذلك، وبعدد البروتوكول يبقى التمديدُ بحرفه", (() => {
    const EXT = "في الجلسة ٢٤: تمديدٌ واحد بستّ جلسات (حتى ٣٠) إن تحسّن؛ والألمُ حتى ٥ من ١٠";
    const p24 = proto({ totalSessions: 24, maxTotalSessions: 30, phases: proto().phases.map((ph, i) => ({ ...ph, sessionFrom: i ? 13 : 1, sessionTo: i ? 24 : 12,
      progressCriteria: i ? EXT : null })) });
    const b24 = (): PlanSnapshot => { const b = baseSnap(); b.totalSessions = 24; b.phases = b.phases.map((ph, i) => ({ ...ph, sessionFrom: i ? 13 : 1, sessionTo: i ? 24 : 12,
      progressCriteria: i ? EXT : null })); return b; };
    const cut16 = (): PlanSnapshot => { const c = b24(); c.totalSessions = 16; c.phases[0].sessionTo = 8; c.phases[1].sessionFrom = 9; c.phases[1].sessionTo = 16; return c; };
    const ctx = ectx({ protocol: p24 });
    const ap = applyEditGates(cut16(), ctx, "approval", null);
    const st = ap.log.filter((e) => e.code === "stale_visit_reference");
    const de = applyEditGates(cut16(), ctx, "direct_edit", b24());
    const after = de.suggestedEdit ? applyPlanEdit(b24(), de.suggestedEdit, lookups) : null;
    const typed = cut16(); typed.phases[1].progressCriteria = null; typed.phases[0].notes = "راجِع المعتمِدَ في الزيارة ٢٠ للتمديد";
    const ty = applyEditGates(typed, ctx, "approval", null);
    const full = applyEditGates(b24(), ctx, "approval", null);
    return [st.map((e) => [e.kind, e.target]), ap.blocking.some((b) => b.code === "stale_visit_reference"), ap.snapshot.phases[1].progressCriteria,
      de.blocking.some((b) => b.code === "stale_visit_reference"), after ? applyEditGates(after, ctx, "direct_edit", b24()).blocking.some((b) => b.code === "stale_visit_reference") : "no-suggestion",
      after?.phases[1].progressCriteria ?? null, ty.snapshot.phases[0].notes, full.snapshot.phases[1].progressCriteria, full.log.some((e) => e.code === "stale_visit_reference")];
  })(),
    [[["clamped", "phase:2"]], false, `والألمُ حتى ٥ من ١٠\n${extensionAtLastVisitText(16, "ar")}`, true, false, `والألمُ حتى ٥ من ١٠\n${extensionAtLastVisitText(16, "ar")}`,
      extensionAtLastVisitText(16, "ar"), "في الجلسة ٢٤: تمديدٌ واحد بستّ جلسات (حتى ٣٠) إن تحسّن؛ والألمُ حتى ٥ من ١٠", false]);
  same("P.7a **التعديلُ المباشر لا يغيّر شيئاً بصمت** — بلا مانعٍ اللقطةُ هي المرشَّح بعينه", (() => {
    const c = edited((e) => { e.texts.precautionsAr = "احتياطٌ آخر"; }); c.forbidden = ectx().forbidden.slice(); c.basis = baseSnap().basis;
    const r = dgate(c); return [r.blocking.length, canonicalJson(r.snapshot) === canonicalJson(c), r.suggestedEdit]; })(), [0, true, null]);
  same("P.7b **الممنوعُ وغيرُ البروتوكول والدقائقُ فوق الحدّ ⟵ مانعٌ بتصحيحٍ مقترح**، والتصحيحُ يمرّ", (() => {
    const c = edited((e) => { e.devices.push({ deviceCode: "shockwaves", use: "core", minutes: 10, everyDays: null, times: null, noteAr: null, btlModelId: "rswt-elite", program: null, fallback: [] },
      { deviceCode: "laser", use: "core", minutes: 10, everyDays: null, times: null, noteAr: null, btlModelId: null, program: null, fallback: [] }); e.devices[0].minutes = 45; });
    const r = dgate(c);
    const fixed = applyPlanEdit(baseSnap(), r.suggestedEdit!, lookups);
    return [r.blocking.map((b) => b.code).sort(), r.suggestedEdit?.devices.map((d) => [d.deviceCode, d.minutes]), dgate(fixed).blocking.length]; })(),
    [["forbidden", "minutes_clamped", "unavailable_in_branch"], [["electro", 20]], 0]);
  same("P.7c **EG0 مانعٌ لكلّ رمز بوّابةٍ مغلقة، وبلا معاينةٍ حيّة**", ["red_flag_pending", "red_flag_rejected", "incomplete"].map((code) =>
    dgate(edited(() => {}), { agentGate: { allowed: false, code, reason: "x" } }).blocking.some((b) => b.code === "gate_closed")).concat([dgate(edited(() => {}), { agentGate: null }).blocking.some((b) => b.code === "no_live_exam")]),
    [true, true, true, true]);
  same("P.7d **EG3**: سطرٌ لم يتغيّر صار غيرَ متوفّرٍ ⟵ تنبيهٌ ويبقى؛ والمعدَّلُ غيرُ المتوفّر ⟵ مانع", (() => {
    const avail = new Set(["tecar"]);
    const a = dgate(edited((e) => { e.texts.precautionsAr = "x"; }), { branchAvailable: avail });
    const b = dgate(edited((e) => { e.devices[0].minutes = 10; }), { branchAvailable: avail });
    //  وحذفُ الجهاز الوحيد يترك الخطّةَ بلا جهاز ⟵ «no_device» **تنبيهاً** (قاعدةُ سليم ٢٠٢٦-١٢-٠٣، و§4.jj: تنبيهٌ لا منع) — والتيكارُ متوفّرٌ مسموح.
    return [a.blocking.length, a.warnings.map((w) => w.code), b.blocking.map((x) => x.code).sort(), b.warnings.some((w) => w.code === "no_device")]; })(), [0, ["unavailable_kept"], ["unavailable_in_branch"], true]);
  same("P.7d2 **الأجهزةُ مطلوبة في كلّ نسخة** (EG14b — §4.jj تنبيهٌ لا منع): حذفُ الجهاز الوحيد ⟵ «no_device» تنبيهٌ والمسموحُ التيكار، والاعتمادُ لا يُحجب؛ وكلُّ المسموح ممنوعٌ ⟵ «no_device_allowed»", (() => {
    const a = dgate(edited((e) => { e.devices = []; }));
    const b = dgate(edited((e) => { e.devices = []; }), { branchAvailable: new Set(["ultrasound", "shockwaves"]) });
    const ap = applyEditGates(edited((e) => { e.devices = []; }), ectx(), "approval", null);
    return [a.warnings.find((x) => x.code === "no_device")?.after, a.blocking.some((x) => x.code === "no_device"), b.blocking.length, b.warnings.map((w) => w.code),
      ap.blocking.some((x) => x.code === "no_device"), ap.warnings.some((x) => x.code === "no_device")]; })(),
    [["electro", "tecar"], false, 0, ["no_device_allowed"], false, true]);
  same("P.7d3 **الجهازُ الذي يخالف قيدَ المعاينة ليس مسموحاً** (مراجعةُ الفرع): «بلا تحميل» والروبوتُ وحده متوفّر ⟵ إزالتُه لا تحجب «no_device» بل تنبيه", (() => {
    const nwb = [{ key: "non_weight_bearing" as const, labelAr: "بلا تحميل", source: "exam_field" as const, evidenceAr: "x" }];
    const avail = new Set(["robotik"]);
    const known = new Set(["electro", "tecar", "robotik"]);
    const pr = proto({ devices: [{ deviceCode: "robotik", centreUse: "core", evidence: "optional", minutes: 20, everyDays: null, times: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null }] });
    const withC = dgate(edited((e) => { e.devices = []; }), { branchAvailable: avail, knownDeviceCodes: known, protocol: pr, constraints: nwb });
    const noC = dgate(edited((e) => { e.devices = []; }), { branchAvailable: avail, knownDeviceCodes: known, protocol: pr });
    return [withC.blocking.some((b) => b.code === "no_device"), withC.warnings.some((w) => w.code === "no_device_allowed"), noC.warnings.find((b) => b.code === "no_device")?.after]; })(),
    [false, true, ["robotik"]]);
  //  §4.ir — **EG14c: الأجهزةُ بترتيب الدليل في كلّ نسخة** (قرارُ سليم ١): المغناطيسُ «غيرُ موصى به» في البروتوكول.
  {
    const mgLine = { deviceCode: "megnatik", centreUse: "adjunct" as const, evidence: "not_recommended", minutes: 10, everyDays: null, times: null, params: {}, parameters: null,
      parametersEn: null, note: null, noteEn: null };
    const prM = proto({ devices: [...proto().devices, mgLine] });
    const ev = (over: Partial<EditGateContext> = {}) => ectx({ protocol: prM, knownDeviceCodes: new Set(["electro", "tecar", "ultrasound", "shockwaves", "laser", "megnatik"]),
      branchAvailable: new Set(["electro", "tecar", "ultrasound", "shockwaves", "megnatik"]), ...over });
    const mg = { ...baseSnap().devices[0], deviceCode: "megnatik", nameAr: "المغناطيس", nameEn: "Magnetic", use: "adjunct" as const, evidence: "not_recommended", minutes: 10,
      btl: { modelId: "sis-elite", modelNameEn: "BTL-6000 Super Inductive System Elite", modelNameAr: "مغناطيس BTL-6000 Super Inductive System Elite", program: null, fallback: [], flags: [] },
      parameters: null, reasonAr: "سبب", reassessAr: "بعد 6 جلسات" } as PlanSnapshot["devices"][number];
    const withMg = (): PlanSnapshot => ({ ...baseSnap(), devices: [...baseSnap().devices, mg] });
    const onlyMg = (): PlanSnapshot => ({ ...baseSnap(), devices: [mg] });
    same("P.7ir1 **EG14c**: مغناطيسٌ «غيرُ موصى به» يُضاف بجانب التحفيز ⟵ في التعديل المباشر مانعٌ بتصحيحٍ مقترح بلاه، وفي تعديل Bionic AI يُحذف بسطرٍ في السجلّ", (() => {
      const d = applyEditGates(withMg(), ev(), "direct_edit", baseSnap());
      const o = applyEditGates(withMg(), ev(), "opus_amend", baseSnap());
      return [d.blocking.map((x) => x.code).filter((c) => c.startsWith("against_")), d.suggestedEdit?.devices.map((x) => x.deviceCode),
        o.blocking.some((x) => x.code.startsWith("against_")), o.snapshot.devices.map((x) => x.deviceCode), o.snapshot.removed.map((x) => x.code), o.changed]; })(),
      [["against_evidence_device"], ["electro"], false, ["electro"], ["against_evidence_device"], true]);
    same("P.7ir2 **ونسخةٌ قديمة فيها المغناطيسُ لم يمسّه التعديل ⟵ تنبيهٌ `against_evidence_kept` ويبقى** (الخطّةُ المعتمَدة قبل القاعدة لا تتجمّد)", (() => {
      const kept = applyEditGates({ ...withMg(), texts: { ...withMg().texts, precautionsAr: "x" } }, ev(), "direct_edit", withMg());
      const amend = applyEditGates(withMg(), ev(), "opus_amend", withMg());
      return [kept.blocking.map((x) => x.code), kept.warnings.map((w) => w.code), amend.snapshot.devices.map((x) => x.deviceCode), amend.blocking.length]; })(),
      [[], ["against_evidence_kept"], ["electro", "megnatik"], 0]);
    same("P.7ir3 **المغناطيسُ وحده والتحفيزُ والتيكارُ مسموحان بلا سبب ⟵ تنبيهٌ في كلّ سياسة** (§4.jk — كان مانعاً لاعتماد الاقتراح وتعديل Bionic AI)، "
      + "وما يسنده الدليلُ ممنوعٌ كلُّه ⟵ لا شيء", (() => {
      const ap = applyEditGates(onlyMg(), ev(), "approval", null);
      const am = applyEditGates(onlyMg(), ev(), "opus_amend", baseSnap());
      const de = applyEditGates(onlyMg(), ev(), "direct_edit", baseSnap());
      const forb = applyEditGates(onlyMg(), ev({ forbidden: [...baseSnap().forbidden, { deviceCode: "electro", nameAr: "التحفيز", reasonAr: "منظّم", source: "exam" },
        { deviceCode: "tecar", nameAr: "التيكار", reasonAr: "معدن", source: "exam" }] }), "approval", null);
      return [ap.warnings.find((x) => x.code === "against_device_preferred_exists")?.after, [ap, am, de].map((r) => r.blocking.some((x) => x.code.startsWith("against_"))),
        am.warnings.some((w) => w.code === "against_device_preferred_exists"), de.warnings.some((w) => w.code === "against_device_preferred_exists"),
        [...forb.blocking, ...forb.warnings].filter((x) => x.code.startsWith("against_")).map((x) => x.code)]; })(),
      [["electro", "tecar"], [false, false, false], true, true, []]);
    //  §4.ir × §4.is (الدمج): EG14c **بالسطر** — استعمالُ التحفيز الذي ضدّه الدليلُ يُحذف وحده، ويبقى استعمالُه الذي يسنده الدليل.
    same("P.7irVK **EG14c بالسطر**: electro#tens «غيرُ موصى به» بجانب electro#fes الموصى به ⟵ يُحذف tens وحده", (() => {
      const el = proto().devices.find((d) => d.deviceCode === "electro")!;
      const prV = proto({ devices: [...proto().devices.filter((d) => d.deviceCode !== "electro"),
        { ...el, variantKey: "fes", variantAr: "fes", variantEn: "fes", evidence: "recommended" }, { ...el, variantKey: "tens", variantAr: "tens", variantEn: "tens", evidence: "not_recommended" }] });
      const e0 = baseSnap().devices[0];
      const cand: PlanSnapshot = { ...baseSnap(), devices: [{ ...e0, variantKey: "fes" }, { ...e0, variantKey: "tens" }] };
      const o = applyEditGates(cand, ectx({ protocol: prV }), "opus_amend", baseSnap());
      return [o.snapshot.devices.map((x) => `${x.deviceCode}#${x.variantKey ?? ""}`), o.snapshot.removed.filter((x) => x.code === "against_evidence_device").map((x) => x.deviceCode)]; })(),
      [["electro#fes"], ["electro"]]);
    //  ترحيلا ٢٣٣/٢٣٥ — **لقطةٌ من قبل الفصل**: سطرُ التحفيز بلا استعمال، والبروتوكولُ الآن استعمالان فقط (لا سطرَ `''`).
    same("P.7VKL **السطرُ القديم بلا استعمال لجهازٍ فُصل بعده يبقى كما هو** (علمُ «فُصل في البروتوكول») في التعديل المباشر وتعديل Bionic AI واعتماد الاقتراح المحفوظ، "
      + "ويُستبدل باستعمالٍ مسمّى، والمضافُ الجديد بلا استعمال يُحذف", (() => {
      const el = proto().devices.find((d) => d.deviceCode === "electro")!;
      const prS = proto({ devices: [...proto().devices.filter((d) => d.deviceCode !== "electro"),
        { ...el, variantKey: "fes", variantAr: "للقدم", variantEn: "foot" }, { ...el, variantKey: "tens", variantAr: "للألم", variantEn: "pain" }] });
      const legacy = baseSnap();   // electro بلا variantKey — كما كُتب قبل ٢٣٣
      const keepDirect = applyEditGates(edited((e) => { e.texts.precautionsAr = "x"; }), ectx({ protocol: prS }), "direct_edit", legacy);
      const keepAmend = applyEditGates({ ...legacy, totalSessions: 10 }, ectx({ protocol: prS }), "opus_amend", legacy);
      const keepApprove = applyEditGates(legacy, ectx({ protocol: prS }), "approval", null);
      const replaced = applyEditGates(edited((e) => { e.devices[0].variantKey = "fes"; e.devices[0].fallback[0].source = "approver"; }), ectx({ protocol: prS }), "direct_edit", legacy);
      const noElectro: PlanSnapshot = { ...legacy, devices: [{ ...legacy.devices[0], deviceCode: "tecar", nameAr: "التيكار", use: "adjunct", minutes: 10, btl: null, reasonAr: "سببٌ خاصٌّ بالمريض", reassessAr: "بعد ٦" }] };
      const fresh = applyEditGates({ ...noElectro, devices: [...noElectro.devices, legacy.devices[0]] }, ectx({ protocol: prS }), "direct_edit", noElectro);
      const lk = (s: PlanSnapshot) => s.devices.map((x) => `${x.deviceCode}#${x.variantKey ?? ""}`);
      return [keepDirect.blocking.map((b) => b.code), keepDirect.log.some((x) => x.code === "device_split_legacy"),
        keepAmend.blocking.map((b) => b.code), lk(keepAmend.snapshot), keepAmend.snapshot.removed.length,
        keepApprove.blocking.map((b) => b.code), lk(keepApprove.snapshot),
        replaced.blocking.map((b) => b.code), lk(replaced.snapshot),
        fresh.blocking.some((b) => b.code === "not_in_protocol")]; })(),
      [[], true, [], ["electro#"], 0, [], ["electro#"], [], ["electro#fes"], true]);
  }
  same("P.7e **EG9b**: قيمةٌ موروثة بمصدرها تبقى، والمعدَّلةُ برابطٍ موروث تُمنع، و«approver» تُقبل", (() => {
    const kept = dgate(edited((e) => { e.texts.precautionsAr = "x"; }));
    const changed = dgate(edited((e) => { e.devices[0].fallback[0].value = 80; }));
    const approver = dgate(edited((e) => { e.devices[0].fallback[0].value = 80; e.devices[0].fallback[0].source = "approver"; }));
    return [kept.blocking.length, changed.blocking.map((b) => b.code), approver.blocking.length]; })(), [0, ["param_unsourced"], 0]);
  //  §4.hd (المراجعة) — **تعديلُ الخطّة بعد اعتمادها على معاينة التشخيص الحرّ** يمرّ بما تمرّ به كتابتُها الأولى (`examConfirmIssues`).
  //  §4.iw — ومعلومةُ الحذر الناقصة صارت **تنبيهاً قصيراً لا مانعاً** (قرارُ المالك ٢٠٢٦-١٢-٠٥)، والبروتوكولُ من غير المجموعة مانعٌ كما كان.
  //  §4.iw (المراجعة) — **إلّا كبتَ المناعة مع الإبر**: لا موانعَ تقرؤه، فيبقى مانعاً (`exam_caution_safety_missing`) ولا يصير تنبيهاً.
  same("P.7v3 **إضافةُ الإبر بتعديلٍ مباشر وكبتُ المناعة لم يُسجَّل ⟵ مانعٌ مسمّى** (§4.iw المراجعة)، وبتسجيله يمرّ، **وبروتوكولٌ من غير المجموعة ⟵ تنبيه** (§4.jl)", (() => {
    const v3e = (core: Record<string, unknown> = {}) => minimalExamV3({ core: { group: "lumbar", side: "right", diabetes: "no", fasting: "no", ...core } as any,
      module: { condition: "nonspecific" } });
    const b = { ...baseSnap(), protocolCode: "lbp-chronic-adult" };
    const withNeedle = { ...b, devices: [...b.devices, { ...b.devices[0], deviceCode: "needle", btl: null }] };
    const ex = (c: PlanSnapshot, exam: unknown) => applyEditGates(c, ectx({ examConfirm: { exam } }), "direct_edit", b).blocking.map((x) => x.code).filter((x) => /^(exam_|library_)/.test(x));
    const warn = (c: PlanSnapshot, exam: unknown) => applyEditGates(c, ectx({ examConfirm: { exam } }), "direct_edit", b).log
      .filter((x) => x.kind === "warning" && x.code === "exam_caution_inputs_missing").map((x) => x.reasonAr);
    return [ex(withNeedle, v3e()), warn(withNeedle, v3e()), warn(withNeedle, v3e({ immunosuppressed: "no" })),
      ex({ ...b, protocolCode: "stroke-chronic-adult" }, v3e({ betaBlocker: "no", atrialFibrillation: "no", weightKg: 70 })), ex(withNeedle, completeExamV2())];
  })(), [["exam_caution_safety_missing"], [], [], [], []]); // §4.jl — البروتوكولُ من غير المجموعة تنبيهٌ لا مانع
  //  §4.jl — **وفي التعديل والاعتماد تُطبَّق موانعُ حالة البروتوكول**: الجلطةُ على معاينة ظهرٍ بلا FAC ⟵ الروبوتُ يُحذف بسببها، وعلى معاينة الجلطة بـFAC ١ يبقى.
  same("P.7v3ب §4.jl **بروتوكولُ الجلطة على معاينة ظهر ⟵ الروبوتُ ممنوعٌ «بحالة البروتوكول»**، وعلى الجلطة نفسِها بـFAC ١ لا", (() => {
    const b = { ...baseSnap(), protocolCode: "stroke-chronic-adult" };
    const withRobot = { ...b, devices: [...b.devices, { ...b.devices[0], deviceCode: "robotik", btl: null }] };
    const core = { side: "right", diabetes: "no", fasting: "no", betaBlocker: "no", atrialFibrillation: "no", weightKg: 70, immunosuppressed: "no" };
    const run = (exam: unknown) => applyEditGates(withRobot, ectx({ knownDeviceCodes: new Set(["electro", "robotik"]), branchAvailable: new Set(["electro", "robotik"]),
      examConfirm: { exam, today: "2026-12-08" } }), "direct_edit", b).log.filter((x) => x.code === "forbidden" && x.target === "device:robotik").map((x) => /بحالة البروتوكول/.test(x.reasonAr));
    return [run(minimalExamV3({ core: { group: "lumbar", ...core } as any, module: { condition: "nonspecific" } })),
      run(minimalExamV3({ core: { group: "neuro_adult", fac: "1", botox: "no", fallsLastYear: "no", ...core } as any, module: { condition: "stroke" } }))];
  })(), [[true], []]);
  //  §4.ib — **الجرعةُ المنظّمة لا ترفع مانعاً آخر**: في الاعتماد تُحجب الجرعةُ المختلطة بلا قرار، والقرارُ المنظّم يزيل مانعَها وحده —
  //  ومعلومةُ الحذر الناقصة (كبتُ المناعة مع الإبر) تبقى مانعةً معه. والتعديلُ المباشر لخطّةٍ قديمة لا يُحجب بنصّها الموروث.
  //  §4.iw — ونقصُ معلومة الحذر تنبيهٌ لا مانع في الاعتماد والتعديل كليهما.
  //  §4.iw (المراجعة) — وكبتُ المناعة مع الإبر عاد مانعاً (لا تقرؤه الموانع): يبقى مع الجرعة المنظّمة كما كان قبل §4.iw.
  same("P.7ib **الاعتمادُ: الجرعةُ المختلطة مانع، والمنظّمةُ تزيله وحده، وكبتُ المناعة الناقص مع الإبر يبقى مانعاً**", (() => {
    const v3e = minimalExamV3({ core: { group: "lumbar", side: "right", diabetes: "no", fasting: "no" } as any, module: { condition: "nonspecific" } });
    const b = { ...baseSnap(), protocolCode: "lbp-chronic-adult" };
    const mixed: PlanSnapshot = { ...b, devices: [...b.devices, { ...b.devices[0], deviceCode: "needle", btl: null }],
      phases: b.phases.map((p, i) => (i === 0 ? { ...p, exercises: [{ ...p.exercises[0], doseNote: "مرّتان يومياً." }] } : p)) };
    const structured: PlanSnapshot = { ...mixed, phases: mixed.phases.map((p, i) => (i === 0 ? { ...p, exercises: [{ ...p.exercises[0], doseNote: null,
      doseStructured: true, visitNote: null, home: { timesPerDay: 2, daysPerWeek: 7, noteAr: null } }] } : p)) };
    const visitMixed: PlanSnapshot = { ...structured, phases: structured.phases.map((p, i) => (i === 0 ? { ...p, exercises: [{ ...p.exercises[0], visitNote: "ثلاث مرّات في البيت" }] } : p)) };
    const codes = (c: PlanSnapshot, policy: "approval" | "direct_edit") => applyEditGates(c, ectx({ examConfirm: { exam: v3e } }), policy, b).blocking
      .map((x) => x.code).filter((x) => /^(exam_caution|exercise_)/.test(x)).sort();
    return [codes(mixed, "approval"), codes(structured, "approval"), codes(visitMixed, "approval"), codes(mixed, "direct_edit")];
  })(), [["exam_caution_safety_missing", "exercise_dose_unstructured"], ["exam_caution_safety_missing"], ["exam_caution_safety_missing", "exercise_visit_dose_mixed"], ["exam_caution_safety_missing"]]);
  //  مراجعةُ Codex على #872: **نصُّ جرعةٍ جديد على تمرينٍ منظّم يُسقط القرار** (وإلّا حُفظ النصُّ وتجاهلته العروض)، وتعديلٌ لا يمسّ النصَّ يُبقيه.
  same("P.7id **تعديلُ نصّ الجرعة على تمرينٍ منظّم**: النصُّ الجديد هو الجرعة والقرارُ يسقط، وتغييرُ الأرقام وحدها يُبقي القرار", (() => {
    const st: PlanSnapshot = { ...baseSnap(), phases: baseSnap().phases.map((p, i) => (i === 0 ? { ...p, exercises: [{ ...p.exercises[0],
      doseStructured: true, visitNote: "ببطء", home: { timesPerDay: 2, daysPerWeek: 7, noteAr: null } }] } : p)) };
    const run = (fn: (e: ReturnType<typeof editFromSnapshot>) => void) => { const e = editFromSnapshot(st); fn(e); const x = applyPlanEdit(st, e, lookups).phases[0].exercises[0];
      return [x.doseNote ?? null, Boolean(x.doseStructured), x.visitNote ?? null, x.home?.timesPerDay ?? null]; };
    return [run((e) => { e.phases[0].exercises[0].doseNote = "3 × 10 ببطء في الزيارة"; }), run((e) => { e.phases[0].exercises[0].sets = 3; })];
  })(), [["3 × 10 ببطء في الزيارة", false, null, null], [null, true, "ببطء", 2]]);
  //  مراجعةُ Codex على #872: **تعديلُ Bionic AI بعد الاعتماد يُفحص فيما أدخله أو غيّره** — والجرعةُ المختلطة الموروثة كما هي لا تُمسّ.
  same("P.7ic **التعديلُ والقبول: الجرعةُ المختلطة الجديدة أو المغيَّرة مانع، والموروثةُ كما هي تمرّ، والمنظّمةُ تمرّ**", (() => {
    const legacy: PlanSnapshot = { ...baseSnap(), phases: baseSnap().phases.map((p, i) => (i === 0 ? { ...p, exercises: [{ ...p.exercises[0], doseNote: "مرّتان يومياً." }] } : p)) };
    const withEx = (c: PlanSnapshot, patch: Record<string, unknown>) => ({ ...c, phases: c.phases.map((p, i) => (i === 0
      ? { ...p, exercises: [{ ...p.exercises[0], ...patch }] } : p)) }) as PlanSnapshot;
    const codes = (c: PlanSnapshot, policy: "opus_amend" | "accept" | "direct_edit") => applyEditGates(c, ectx(), policy, legacy).blocking
      .map((x) => `${x.code}@${x.target}`).filter((x) => x.startsWith("exercise_dose") || x.startsWith("exercise_visit") || x.startsWith("exercise_home")).sort();
    return [codes(legacy, "opus_amend"), codes(withEx(legacy, { doseNote: "ثلاث مرّات يومياً." }), "opus_amend"),
      codes({ ...legacy, phases: legacy.phases.map((p, i) => (i === 1 ? { ...p, exercises: [{ ...p.exercises[0], doseNote: "في البيت مرّتين." }] } : p)) }, "accept"),
      codes(withEx(legacy, { doseNote: null, doseStructured: true, visitNote: null, home: { timesPerDay: 3, daysPerWeek: 7, noteAr: null } }), "opus_amend"),
      codes(withEx(legacy, { doseNote: "ثلاث مرّات يومياً." }), "direct_edit")];
  })(), [[], ["exercise_dose_unstructured@exercise:1:1"], ["exercise_dose_unstructured@exercise:2:2"], [], []]);
  //  §4.hg — **ما خُزّن بأرقامٍ هنديّة يعود من الواجهة لاتينياً** (ردُّ الخادم يحوّله، والواجهةُ تعيده كما قرأته): التعديلُ الذي لم يمسّه ليس تعديلاً.
  const digitsSnap = (): PlanSnapshot => {
    const b = baseSnap();
    b.texts = { ...b.texts, precautionsAr: "راقب الضغط ٣ مرّات", precautionsEn: "Check BP 3 times", stopRulesAr: "توقّف فوق ٧", stopRulesEn: "Stop above 7",
      homeProgramAr: "مشيٌ ٢٠ دقيقة", homeProgramEn: "Walk 20 min", goalsAr: "ألمٌ أقلّ من ٣", goalsEn: "Pain below 3" };
    b.devices[0].note = "تحفيزٌ ١٥ دقيقة"; b.devices[0].noteEn = "Electro 15 min";
    b.phases[0] = { ...b.phases[0], nameAr: "مرحلة ١", nameEn: "Phase one", goals: "هدف ٢", goalsEn: "Goal 2", education: "تعليم ٣", educationEn: "Edu 3",
      progressCriteria: "معيار ٤", progressCriteriaEn: "Crit 4", notes: "ملاحظة ٥", notesEn: "Note 5" };
    b.phases[0].exercises[0] = { ...b.phases[0].exercises[0], doseNote: "ثبات ٥ ثوانٍ", doseNoteEn: "Hold 5 s" };
    b.exerciseChanges = [{ kind: "add", phase: 1, fromId: null, toId: 1, reasonAr: "لأنّه أسهل بـ٢", by: "approver" }];
    b.measuresOwn = true; b.measures = [{ code: "nprs", nameAr: "الألم ٠–١٠", nameEn: "NPRS", unitAr: null, unitEn: null, min: 0, max: 10, higherIsBetter: false }];
    return b;
  };
  const echoed = (b: PlanSnapshot) => JSON.parse(toEnglishDigits(JSON.stringify(editFromSnapshot(b))));
  const protoDigits = (nameAr: string) => proto({ phases: proto().phases.map((p, i) => (i === 0 ? { ...p, nameAr } : p)) });
  same("P.7hg **تعديلٌ لم يمسّ شيئاً ونصوصُه «٣» مخزَّنةً و«3» مرسَلة ⟵ المرشَّحُ هو الأساسُ بحرفه**: النصوصُ والجهازُ والمراحلُ والتمارينُ وأسبابُها والمقاييس، والإنكليزيُّ باقٍ، ولا فرق", (() => {
    const b = digitsSnap(); const c = applyPlanEdit(b, echoed(b), lookups);
    const cj = (x: unknown) => canonicalJson(x);
    return [cj(c.texts) === cj(b.texts), cj(c.devices) === cj(b.devices), cj(c.phases.map(({ exercises: _e, ...p }) => p)) === cj(b.phases.map(({ exercises: _e, ...p }) => p)),
      cj(c.phases[0].exercises) === cj(b.phases[0].exercises), cj(c.exerciseChanges) === cj(b.exerciseChanges), cj(c.measures) === cj(b.measures),
      [c.texts.precautionsEn, c.texts.stopRulesEn, c.texts.homeProgramEn, c.texts.goalsEn, c.devices[0].noteEn, c.phases[0].nameEn, c.phases[0].goalsEn, c.phases[0].educationEn,
        c.phases[0].progressCriteriaEn, c.phases[0].notesEn, c.phases[0].exercises[0].doseNoteEn], diffSnapshots(b, c).empty];
  })(), [true, true, true, true, true, true,
    ["Check BP 3 times", "Stop above 7", "Walk 20 min", "Pain below 3", "Electro 15 min", "Phase one", "Goal 2", "Edu 3", "Crit 4", "Note 5", "Hold 5 s"], true]);
  same("P.7hg2 **والتغييرُ الحقيقيّ يُكتب كما كان**: نصٌّ غُيّر يسقط إنكليزيُّه وحده", (() => {
    const b = digitsSnap(); const e = echoed(b); e.texts.homeProgramAr = "مشيٌ 30 دقيقة";
    const c = applyPlanEdit(b, e, lookups);
    return [c.texts.homeProgramAr, c.texts.homeProgramEn, c.texts.precautionsAr, c.texts.precautionsEn]; })(),
    ["مشيٌ 30 دقيقة", null, "راقب الضغط ٣ مرّات", "Check BP 3 times"]);
  same("P.7hg3 **EG3 بمعنى الأرقام**: جهازٌ لم يتغيّر إلّا شكلُ أرقام ملاحظته وصار غيرَ متوفّر ⟵ تنبيهٌ لا مانع", (() => {
    const b = digitsSnap(); const c = JSON.parse(JSON.stringify(b)) as PlanSnapshot; c.devices[0].note = toEnglishDigits(c.devices[0].note!); c.texts.homeProgramAr = "x";
    const r = applyEditGates(c, ectx({ branchAvailable: new Set(["tecar"]), protocol: protoDigits("مرحلة ١") }), "direct_edit", b);
    return [r.blocking.map((x) => x.code), r.warnings.map((w) => w.code)]; })(), [[], ["unavailable_kept"]]);
  same("P.7hg4 **EG16 بمعنى الأرقام**: بروتوكولٌ أُعيد حفظُه فصارت «مرحلة ١» فيه «مرحلة 1» لا يمنع تعديلَ خطّةٍ نُسخت منه قبلُ", (() => {
    const b = digitsSnap(); const e = echoed(b); e.texts.homeProgramAr = "x";
    const r = applyEditGates(applyPlanEdit(b, e, lookups), ectx({ protocol: protoDigits("مرحلة 1") }), "direct_edit", b);
    return r.blocking.map((x) => x.code); })(), []);
  same("P.7e2 **وقيمةٌ «protocol» موروثة كما هي تبقى** ولو لم يكتبها البروتوكولُ الآن (كانت تنبيهاً في كتابة Bionic AI)", (() => {
    const b = baseSnap(); b.devices[0].btl!.fallback[0].source = "protocol";
    const e = editFromSnapshot(b); e.texts.precautionsAr = "x";
    const c = applyPlanEdit(b, e, lookups);
    return applyEditGates(c, ectx(), "direct_edit", b).blocking.length; })(), 0);
  same("P.7f **EG9b لتعديل Bionic AI**: القيمةُ كما في الأساس تبقى بمصدرها، والمعدَّلةُ بلا رابطٍ فُتح تُحذف", (() => {
    const s1 = edited((e) => { e.texts.precautionsAr = "x"; }); const s2 = edited((e) => { e.devices[0].fallback[0].value = 80; });
    const a = applyEditGates(s1, ectx(), "opus_amend", baseSnap()); const b = applyEditGates(s2, ectx(), "opus_amend", baseSnap());
    return [a.snapshot.devices[0].btl?.fallback.length, b.snapshot.devices[0].btl?.fallback.length, b.log.some((x) => x.code === "param_unsourced" && x.kind === "removed")]; })(), [1, 0, true]);
  same("P.7j **مراجعةُ الفرع — رقمُ البروتوكول صرفٌ أو مدى** (`protocolNumberRange`): المدى يقبل ما داخله، والنصُّ المختلط لا يُنتزع منه رقم", (() => {
    const withParam = (frequencyHz: string) => proto({ devices: proto().devices.map((d) => (d.deviceCode === "electro" ? { ...d, params: { frequencyHz } } : d)) });
    const asProto = (value: number) => edited((e) => { e.devices[0].fallback[0].value = value; e.devices[0].fallback[0].source = "protocol"; });
    const kept = (r: ReturnType<typeof dgate>) => r.blocking.some((b) => b.code === "param_unsourced");
    return [kept(dgate(asProto(100), { protocol: withParam("80–120") })), kept(dgate(asProto(130), { protocol: withParam("80–120") })),
      kept(dgate(asProto(100), { protocol: withParam("100 للمزمن أو 50 للحادّ") })), kept(dgate(asProto(100), { protocol: withParam("100") }))]; })(),
    [false, true, true, false]);
  same("P.7k **مراجعةُ الفرع — الاحتياطاتُ الإلزامية في كلّ نسخة**: تُكتب في تعديل Bionic AI، ويُنبَّه بها التعديلُ المباشر، وخاصّةُ جهازٍ غائبٍ لا تُكتب", (() => {
    const pr = [{ key: "skin_outside", deviceCode: null, ar: "جرحٌ خارج المنطقة — العجز", en: "Wound outside — sacrum" },
      { key: "robot_wound", deviceCode: "robotik", ar: "الروبوت مع القرحة", en: "Robot with ulcer" }];
    const am = applyEditGates(edited((e) => { e.texts.homeProgramAr = "x"; }), ectx({ examPrecautions: pr }), "opus_amend", baseSnap());
    const dr = dgate(edited((e) => { e.texts.homeProgramAr = "x"; }), { examPrecautions: pr });
    return [am.snapshot.texts.precautionsAr, am.snapshot.texts.precautionsEn, dr.warnings.map((w) => w.code), dr.blocking.length, dr.snapshot.texts.precautionsAr]; })(),
    ["احتياط\nجرحٌ خارج المنطقة — العجز", "Wound outside — sacrum", ["exam_precaution_missing"], 0, "احتياط"]);
  same("P.7g **EG16**: بطاقةٌ خارجَ مرحلة البروتوكول بلا سبب ⟵ مانع، وبسببٍ ⟵ تنبيه", (() => {
    const no = dgate(edited((e) => { e.phases[0].exercises.push({ exerciseId: 3, sets: 1, reps: 5, holdSeconds: null, restSeconds: null, doseNote: null }); }));
    const yes = dgate(edited((e) => { e.phases[0].exercises.push({ exerciseId: 3, sets: 1, reps: 5, holdSeconds: null, restSeconds: null, doseNote: null });
      e.exerciseReasons.push({ phase: 1, exerciseId: 3, reasonAr: "لأنّ المريض لا يستطيع" }); }));
    return [no.blocking.map((b) => b.code), yes.blocking.length, yes.warnings.map((w) => w.code)]; })(), [["exercise_off_protocol"], 0, ["exercise_off_protocol_reasoned"]]);
  same("P.7h **EG17**: حدٌّ ضاق منذ النسخة (السقفُ نزل) ⟵ مانعٌ بنصّ «تغيّر حدٌّ منذ النسخة ١» وإن لم يُمسّ العدد", (() => {
    const r = dgate(edited((e) => { e.texts.precautionsAr = "x"; }), { protocol: proto({ totalSessions: 8, maxTotalSessions: 8 }) });
    return [r.blocking.map((b) => b.code), r.blocking.every((b) => /تغيّر حدٌّ منذ النسخة 1/.test(b.reasonAr))]; })(), [["sessions_clamped", "phase_ranges_fixed"], true]);
  same("P.7i والعددُ دون ما نُفّذ مانعٌ في كلّ سياسة", [dgate(edited((e) => { e.totalSessions = 3; e.phases[0].sessionTo = 2; e.phases[1].sessionFrom = 3; e.phases[1].sessionTo = 3; }), { sessionsDone: 5 }).blocking.some((b) => b.code === "total_below_done"),
    applyEditGates(edited((e) => { e.totalSessions = 3; }), ectx({ sessionsDone: 5 }), "opus_amend", baseSnap()).blocking.some((b) => b.code === "total_below_done")], [true, true]);
  same("P.8 **تعديلُ Bionic AI في المكتبة فرقٌ على النسخة النافذة**: التبديلُ على مراحلها والنطاقاتُ بنسبة العدد", (() => {
    const sub = parseSubmittedPlan({ mode: "library", protocol_id: 77, starting_phase: 1, dose: { total_sessions: 6 }, devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })], phases: [],
      exercise_changes: [{ phase: 1, from_exercise_id: 1, to_exercise_id: 3, reason_ar: "أسهل" }] }, { mode: "library", protocolId: 77 });
    if (!sub.ok) throw new Error(sub.errors.join());
    const s = snapshotFromAmendDelta(baseSnap(), sub.value, lookups);
    return [s.phases.map((p) => [p.sessionFrom, p.sessionTo, p.exercises.map((x) => x.exerciseId)]), s.exerciseChanges.map((c) => [c.kind, c.by]), s.phases[0].exercises[0].card?.steps]; })(),
    [[[1, 3, [3]], [4, 6, [2]]], [["substitute", "opus"]], "خ٣"]);
  same("P.8hg **تعديلُ Bionic AI يعيد المخزَّنَ بأرقامٍ إنكليزية ⟵ ليس تعديلاً** (§4.hg R1): ملاحظةُ المعتمِد على الجهاز والسببُ والنصوصُ وإنكليزيُّها كما هي، والنصوصُ كما هي", (() => {
    const base = baseSnap();
    base.devices[0] = { ...base.devices[0], reasonAr: "ألمٌ ٧ من ١٠", reasonEn: "pain 7/10", note: "ملاحظةُ المعتمِد: ١٥ دقيقة فقط", noteEn: "approver: 15 min only" };
    base.texts = { ...base.texts, precautionsAr: "لا حرارة فوق ٤٠ درجة", precautionsEn: "no heat above 40", goalsAr: "المشي ٢٠٠ متر", goalsEn: "walk 200 m" };
    const sub = parseSubmittedPlan({ mode: "library", protocol_id: 77, starting_phase: 1, dose: { total_sessions: base.totalSessions },
      devices: [dev("electro", { btl_model_id: "btl-4825s-electro", reason_ar: "ألمٌ 7 من 10", reason_en: null })], phases: [], exercise_changes: [],
      precautions_ar: "لا حرارة فوق 40 درجة", precautions_en: null, goals_ar: "المشي 200 متر", goals_en: null }, { mode: "library", protocolId: 77 });
    if (!sub.ok) throw new Error(sub.errors.join());
    const s = snapshotFromAmendDelta(base, sub.value, lookups);
    const d = s.devices.find((x) => x.deviceCode === "electro")!;
    return [d.note, d.noteEn, d.reasonAr, s.texts.precautionsAr, s.texts.precautionsEn, s.texts.goalsEn, canonicalJson(s.texts) === canonicalJson(base.texts)]; })(),
    ["ملاحظةُ المعتمِد: ١٥ دقيقة فقط", "approver: 15 min only", "ألمٌ ٧ من ١٠", "لا حرارة فوق ٤٠ درجة", "no heat above 40", "walk 200 m", true]);
  same("P.9 **التنقيةُ في العمق** تبلغ النصوصَ المتداخلة", (() => {
    const ids = patientIdentifierSet({ name: "علي حسين كاظم" });
    return JSON.stringify(redactDeep({ a: [{ b: "المريض علي حسين يشكو" }], n: 3 }, ids)).includes("علي حسين"); })(), false);
  same("P.10 **لا صدى لملاحظة المعتمِد** عند الفاحص (ستُّ كلماتٍ متتالية)",
    [stripNoteEcho("وجدت علامة. قلّل الجلسات إلى عشر لأن المريض يسافر قريبا جدا. افحص الضغط.", "قلّل الجلسات إلى عشر لأن المريض يسافر قريبا"),
      stripNoteEcho("نصٌّ آخر تماماً", "قلّل الجلسات إلى عشر لأن المريض يسافر")], ["وجدت علامة. افحص الضغط.", "نصٌّ آخر تماماً"]);
  same("P.10b **والملاحظةُ القصيرة** (أقلُّ من ستّ كلمات) تُطابَق بطولها — لا تمرّ بلا فحص",
    stripNoteEcho("طلب المعتمِد أن أزل الليزر لوجود ورم. افحص الضغط.", "أزل الليزر لوجود ورم"), "افحص الضغط.");
  same("P.12 **الإضافةُ في الفرق بإعدادها** — التمرينُ المضاف بجرعته، والجهازُ المضاف بموديله وقيمه",
    (() => { const a = baseSnap(); const b = baseSnap(); b.phases[0].exercises.push({ ...ex(3), sets: 3, reps: 12 }); const d0 = b.devices[0];
      b.devices.push({ ...d0, deviceCode: "tecar", nameAr: "تيكار", use: "adjunct", minutes: 10 });
      const d = diffSnapshots(a, b, [], "writer"); const ch = d.sections.flatMap((x) => x.changes).filter((c) => c.kind === "added");
      return ch.map((c) => c.after); })(),
    [{ use: "adjunct", minutes: 10, everyDays: null, times: null, modelId: "btl-4825s-electro", program: null, fallback: [["frequency_hz", 100, "https://x.org/a"]] },
      { dose: [3, 12, null, null, null] }]);
  //  مراجعةُ Codex على #775: كلُّ حقلٍ محفوظ يغيّر الفرق — لا «لا تغيير» يحفظ نصّاً لم يُرَ (الإنكليزيُّ منه خاصّة).
  same("P.13 **كلُّ حقلٍ في المحتوى يظهر في الفرق بقيمته** — كلُّ ورقةٍ في اللقطة تُغيَّر وحدها بعلامةٍ فتظهر العلامةُ في الفرق (لا اسمٌ عربيٌّ مكانها)", (() => {
    const rich = (): PlanSnapshot => { const s = baseSnap(); s.measuresOwn = true;
      s.measures = [{ code: "pain", nameAr: "الألم", nameEn: "Pain", unitAr: null, unitEn: null, min: 0, max: 10, higherIsBetter: false }];
      s.sources = [{ title: "مصدر", url: "https://x.org/a", org: "X", year: 2024, usedFor: "y", addedBy: "opus", fetchedInJob: 1 } as any];
      s.phaseNotes = [{ phase: 1, noteAr: "م", noteEn: null }]; s.track = { nameAr: "م", nameEn: "T", whyEn: "w" }; return s; };
    return leafCoverage(rich, (b) => b);
  })(), { many: true, missed: [] });
  //  مراجعةُ Codex على #776: المضافُ (مرحلةٌ بتمارينها، جهاز، تمرين، مقياس، مصدر، ممنوع) يُعرض بكلّ ما فيه — لا اسمُه وحده.
  same("P.15 **كلُّ ما في العنصر المضاف يظهر في الفرق بقيمته**", (() => {
    const base = (): PlanSnapshot => baseSnap();
    const grow = (b: PlanSnapshot): PlanSnapshot => {
      const ph = JSON.parse(JSON.stringify(b.phases[1])); ph.position = 3; ph.nameAr = "ثالثة"; ph.nameEn = "Three"; ph.sessionFrom = 13; ph.sessionTo = 18;
      ph.goals = "هدف"; ph.goalsEn = "G"; ph.education = "ت"; ph.notes = "ن"; ph.exercises = [{ ...ex(3), sets: 2, reps: 8, note: "م", noteEn: "N", doseNoteEn: "D" }];
      b.phases.push(ph);
      b.phases[0].exercises.push({ ...ex(2), sets: 3, reps: 10, note: "م٢", noteEn: "N2" });
      b.devices.push({ ...b.devices[0], deviceCode: "tecar", nameAr: "تيكار", nameEn: "Tecar", parameters: "p", parametersEn: "pe", note: "n", noteEn: "ne", reasonAr: "ر", reasonEn: "r" });
      b.measuresOwn = true; b.measures = [{ code: "rom", nameAr: "المدى", nameEn: "ROM", unitAr: "درجة", unitEn: "deg", min: 0, max: 180, higherIsBetter: true }];
      b.sources = [{ title: "مصدر", url: "https://x.org/b", org: "X", year: 2023, usedFor: "u", addedBy: "approver", fetchedInJob: null } as any];
      b.forbidden.push({ deviceCode: "laser", nameAr: "الليزر", reasonAr: "حمل", source: "approver" });
      return b; };
    //  الأوراقُ داخل المضاف وحده: ما يختلف بين اللقطتين قبل التغيير.
    return leafCoverage(() => grow(base()), (b) => b, (path) => {
      const [k, i] = path as [string, number];
      return (k === "phases" && i === 2) || (k === "phases" && i === 0 && path[2] === "exercises" && path[3] === 1) || (k === "devices" && i === 1)
        || k === "measures" || k === "sources" || (k === "forbidden" && i === 1);
    }, base);
  })(), { many: true, missed: [] });
  same("P.13ب **الاسمُ الإنكليزيّ للمرحلة يُسمّى في الفرق** «بالإنكليزية»", (() => {
    const a = baseSnap(); const b = baseSnap(); b.phases[0].nameEn = "One — new"; b.phases[0].goalsEn = "Goal";
    return diffSnapshots(a, b).sections.flatMap((x) => x.changes).map((c) => c.labelAr); })(), ["أولى — الأهدافُ بالإنكليزية", "أولى — الاسمُ بالإنكليزية"]);
  same("P.14 **مقياسٌ جديد باسمَيه يمرّ في التعديل المباشر** وبلا الإنكليزيّ تحذفه البوّابة", (() => {
    const m = { code: "mnew", nameAr: "الألم", nameEn: "Pain", unitAr: null, unitEn: null, min: 0, max: 10, higherIsBetter: false };
    const run = (nameEn: string) => dgate(edited((e) => { e.measures = [{ ...m, nameEn }]; })).log.some((g: any) => g.code === "measure_dropped");
    return [run("Pain"), run("")]; })(), [false, true]);
  same("P.11 **«اختصر» بعد انقطاع الرسالة الأولى يُدرج قبل «كتلة التعديل»** فتبقى آخرَ كتلة، وفي غيرها آخراً",
    [(withTruncationNote([{ role: "user", content: [{ type: "text", text: "{}" }, { type: "text", text: `${REVISION_BLOCK_OPEN}\nnote: x` }] }] as any)[0].content as any[])
      .map((b: any) => b.text.startsWith(REVISION_BLOCK_OPEN) ? "R" : b.text === "{}" ? "C" : "T"),
     (withTruncationNote([{ role: "user", content: [{ type: "text", text: "{}" }] }, { role: "assistant", content: [{ type: "text", text: "a" }] },
       { role: "user", content: [{ type: "text", text: "x" }] }] as any).at(-1)!.content as any[]).map((b: any) => b.text === "x" ? "X" : "T")],
    [["C", "T", "R"], ["X", "T"]]);

  // ══ النقاطُ الحقيقية ═════════════════════════════════════════════════════════════════════════════════
  await applyProductionChecks(pool);
  await cleanup();
  setRetryDelaysForTests([1, 1, 1, 1]);
  setAgentTimingForTests({ heartbeatMs: 40, staleMs: 5 * 60_000, runCapMs: 60_000 });
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع تعديل Bionic AI')`, [B1]);
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع آخر لتعديل Bionic AI')`, [B2]);
  for (const [id, role, extra] of [[ADMIN, "admin", {}], [SUP, "branch_manager", { can_supervise_physio: true }], [SPEC, "physio_specialist", {}], [TECH, "therapist", {}]] as const) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `opusrev-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  //  §4.iw الجزء ٣ — أخصائيٌّ في فرعٍ آخر، والاستقبال.
  for (const [id, role, br] of [[SPEC2, "physio_specialist", B2], [REC, "reception", B1]] as const) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `opusrev-${id}`, `مستخدم ${id}`, role, br, JSON.stringify([br])]);
  }
  //  §4.hf — **مَن يستعمل Bionic AI بلا اعتماد** صار مفتاحاً لكلّ مستخدم (والمسؤولُ بسلطته): هذه الحزمةُ تختبر الوكيلَ لا الإذن، فمستخدموها
  //  يحملونه؛ وطلبُ الاعتماد ورفضُ مَن لا يحمله في `test:physio-ai-access`.
  await q(`UPDATE system_users SET can_use_bionic_ai = true WHERE id = ANY($1::int[])`, [[ADMIN, SUP, SPEC, TECH]]);
  for (const u of [ADMIN, SUP, SPEC, TECH]) for (const ev of ["physio_opus_plan_ready", "physio_opus_questions", "physio_opus_plan_versioned"]) {
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [u, ev]);
  }
  const devId = Object.fromEntries((await q(`SELECT id, code FROM devices`)).map((d) => [d.code, Number(d.id)]));
  for (const c of ["electro", "shockwaves", "ultrasound", "tecar", "exercise", "megnatik"]) {
    await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1, $2, true) ON CONFLICT (device_id, branch_id) DO UPDATE SET available = true`, [devId[c], B1]);
  }
  const mkEx = async (code: string) => Number((await q(`INSERT INTO physio_exercises (code, name_ar, name_en, kind, region, status, steps) VALUES ($1, $1, $1, 'strength', 'lumbar', 'approved', $2) RETURNING id`,
    [`TEST-OPREV-${code}`, `خطوات ${code}`]))[0].id);
  const EX1 = await mkEx("A"), EX2 = await mkEx("B"), EX3 = await mkEx("C");
  const P = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, max_total_sessions, sessions_per_week, session_minutes, contraindications)
    VALUES ('test-oprev-lib', 'بروتوكول تعديل Bionic AI', 'Bionic AI revise protocol', 'spine', 'adult', 'approved', 12, 18, 6, 50, 'موانعُ البروتوكول') RETURNING id`))[0].id);
  for (const [code, use, ev] of [["electro", "core", "recommended"], ["tecar", "adjunct", "optional"], ["ultrasound", "not_used", "not_recommended"]] as const) {
    await q(`INSERT INTO physio_protocol_devices (protocol_id, device_id, evidence, minutes, params, centre_use) VALUES ($1, $2, $3, 20, '{}'::jsonb, $4)`, [P, devId[code], ev, use]);
  }
  for (const [pos, from, to, exs] of [[1, 1, 6, [EX1]], [2, 7, 12, [EX2]]] as const) {
    const ph = Number((await q(`INSERT INTO physio_protocol_phases (protocol_id, position, name_ar, name_en, session_from, session_to) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [P, pos, `مرحلة ${pos}`, `Phase ${pos}`, from, to]))[0].id);
    for (const [i, e] of exs.entries()) await q(`INSERT INTO physio_protocol_phase_exercises (phase_id, exercise_id, position, sets, reps) VALUES ($1, $2, $3, 2, 10)`, [ph, e, i]);
  }
  const sess = (id: number, role: string, perms: Record<string, unknown> = {}) => hdr({ userId: id, displayName: `م ${id}`, role, roles: [role], branchId: B1,
    accessibleBranches: [B1], isAdmin: role === "admin", permissions: { canViewPatients: true, ...perms } });
  const S = { admin: sess(ADMIN, "admin"), sup: sess(SUP, "branch_manager", { canSupervisePhysio: true }), spec: sess(SPEC, "physio_specialist"), tech: sess(TECH, "therapist"),
    //  §4.iw الجزء ٣ — أخصائيٌّ في فرعٍ آخر، والاستقبال.
    spec2: hdr({ userId: SPEC2, displayName: `م ${SPEC2}`, role: "physio_specialist", roles: ["physio_specialist"], branchId: B2, accessibleBranches: [B2], isAdmin: false,
      permissions: { canViewPatients: true } }),
    rec: hdr({ userId: REC, displayName: "استقبال", role: "reception", roles: ["reception"], branchId: B1, accessibleBranches: [B1], isAdmin: false, permissions: { canViewPatients: true } }) };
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
  const call = async (method: string, p: string, session: string, body?: unknown) => {
    const r = await fetch(`${BASE}${p}`, { method, headers: { "content-type": "application/json", "x-test-session": session }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null; try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  /** §4.kk — حذفُ المشرف طلبٌ (٤٠٩) ينفّذه اعتمادُ المسؤول. */
  const deleteViaOwner = async (path: string, session: string) => {
    const r = await fetch(`${BASE}${path}`, { method: "DELETE", headers: { "content-type": "application/json", "x-test-session": session, "x-approval-reason": encodeURIComponent("خطأ في الإدخال") } });
    const sent: any = await r.json().catch(() => null);
    const owner = Buffer.from(JSON.stringify({ userId: null, displayName: "المسؤول", role: "admin", branchId: B1, isAdmin: true, permissions: {} })).toString("base64");
    return call("POST", `/api/supervisor-requests/${sent?.requestId}/approve`, owner, {});
  };
  let seq = 0;
  async function patient(name: string) {
    seq += 1;
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight, medical_condition, branch_id, is_physiotherapy, total_cost,
        patient_classification, governorate, address, injury_cause, injury_date, presenting_complaint)
      VALUES ($1, $2, 'من شخص آخر', $3, '46', '172', '88', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'الجلوس', '2026-05-01', 'ألم الظهر') RETURNING id`,
      [`${name} ${MARK}`, `0772${String(4000000 + seq * 7919).slice(0, 7)}`, MARK, B1]))[0].id);
    await storage.syncPatientCases(pid);
    return pid;
  }
  async function sign(pid: number, over: Record<string, unknown> = {}) {
    const r = await call("POST", `/api/medical/patients/${pid}/exams`, S.spec, { idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "", plan: "",
      notes: "ملاحظة الفاحص", diagnosis: "ألم أسفل الظهر المزمن", prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] }, assessment: completeExamV2(), ...over });
    if (r.status !== 200) throw new Error(`sign failed ${r.status} ${JSON.stringify(r.json)}`);
    //  §4.he — تحديثُ المالك: لا وظيفةَ تلقائية — الفاحصُ يطلب الخطّةَ بالزرّ (وردُّه لا يُشترط هنا).
    await call("POST", `/api/physio/exams/${r.json.id}/opus-plan`, S.spec, {});
    return Number(r.json.id);
  }
  const lib = (over: Record<string, unknown> = {}) => ({
    mode: "library", protocol_id: P, track: { name_ar: "المسار", name_en: "Main", why_en: "fits" }, starting_phase: 1,
    dose: { total_sessions: 12, sessions_per_week: 6, session_minutes: 50, why_en: null }, phase_notes: [], phases: [],
    devices: [dev("electro", { btl_model_id: "btl-4825s-electro" })], removed_devices: [], exercise_changes: [], proposed_cards: [], library_protocol: null,
    precautions_ar: "احتياط", precautions_en: null, stop_rules_ar: "توقّف إذا", stop_rules_en: null, home_program_ar: "برنامج", home_program_en: null, measures: [],
    goals_ar: null, goals_en: null, rationale_ar: "لأنّ", rationale_en: null, alternatives: [], assumptions: [], sources: [], ...over,
  });
  const jobsOf = async (pid: number) => q(`SELECT * FROM physio_agent_jobs WHERE patient_id = $1 ORDER BY id`, [pid]);
  const lastJob = async (pid: number) => (await jobsOf(pid)).at(-1);
  const planRow = async (id: number) => (await q(`SELECT * FROM physio_plans WHERE id = $1`, [id]))[0];
  const maxOutbox = async () => Number((await q(`SELECT COALESCE(max(id),0) AS m FROM staff_notification_outbox`))[0].m);
  const outbox = async (event: string, since: number) => q(`SELECT target_user_ids, exclude_user_id, text FROM staff_notification_outbox WHERE event_type = $1 AND id > $2 ORDER BY id`, [event, since]);
  const approveBody = async (planId: number, s = S.sup) => {
    const pr = (await call("GET", `/api/physio/plans/${planId}/opus-proposal`, s)).json;
    return { fromProposal: true, acknowledgedIssueIds: pr?.majorsToAcknowledge ?? [], agentJobId: pr?.agentJobId, proposalHash: pr?.proposalHash };
  };
  const versionsOf = async (planId: number) => q(`SELECT * FROM physio_plan_versions WHERE plan_id = $1 ORDER BY version`, [planId]);
  async function writePlan(pid: number, over: Record<string, unknown> = {}) {
    for (let i = 0; i < 60 && !(await jobsOf(pid)).some((j) => j.status === "queued"); i++) await wait(50);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", lib(over))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const j = await lastJob(pid);
    return { job: j, plan: (await q(`SELECT * FROM physio_plans WHERE agent_job_id = $1`, [j.id]))[0] };
  }

  try {
    console.log("\n── م. الترحيل ٢٠٠ ──");
    same("M.0 **القيودُ والقادحان والفهرسان**",
      [(await q(`SELECT conname FROM pg_constraint WHERE conname LIKE 'ck_ppv_%' OR conname IN ('ck_paj_trigger_v3','ck_paj_revise','ck_paj_scope','ck_paj_trig_kind','ck_paj_amend_base','ck_paj_proposal','ck_paj_saved','ck_pp_opus_version','ck_pps_plan_version','ck_paj_trigger') ORDER BY 1`)).length,
        (await q(`SELECT tgname FROM pg_trigger WHERE tgname IN ('trg_ppv_immutable','trg_ppv_nodelete')`)).length,
        (await q(`SELECT indexname FROM pg_indexes WHERE indexname IN ('uq_ppv_plan_version','uq_paj_pending_proposal')`)).length], [15, 2, 2]);
    const { sql: m200 } = await import("./migrations/200_physio_plan_versions");
    //  §4.he — ٢٠٢ بعده يُسقط قيدَ المُطلِق الذي يعيده ٢٠٠ (`ck_paj_trigger_v2` ⟵ `ck_paj_trigger_v3`).
    const { sql: m202 } = await import("./migrations/202_physio_exam_drafts");
    let rerun = ""; try { await pool.query(m200); await pool.query(m202); } catch (e: any) { rerun = String(e?.message ?? e); }
    same("M.0b إعادةُ الترحيل لا تفعل شيئاً", [rerun, Number((await q(`SELECT count(*) FROM pg_constraint WHERE conname = 'ck_paj_trigger_v2'`))[0].count)], ["", 0]);

    console.log("\n── أ. «أعِده إلى Bionic AI» قبل الاعتماد ──");
    const pA = await patient("علي حسين");
    const eA = await sign(pA, { assessment: completeExamV2({ core: { anticoagulant: ["warfarin"] } }) });
    const { job: jA0, plan: planA0 } = await writePlan(pA);
    same("RT.0 خطّةُ Bionic AI تنتظر الاعتماد", [jA0.status, planA0?.status, planA0?.total_sessions], ["succeeded", "pending", 12]);
    const planA = Number(planA0.id);
    const oldBody = await approveBody(planA);
    same("RT.2 **غيرُ المعتمِد لا يعيدها** (٤٠٤ — لا يرى الخطّة)، والملاحظةُ إلزامية",
      [(await call("POST", `/api/physio/plans/${planA}/opus-return`, S.spec, { note: "x y z" })).status, (await call("POST", `/api/physio/plans/${planA}/opus-return`, S.sup, { note: " " })).json?.code],
      [404, "note_required"]);
    const before1 = await maxOutbox();
    const NOTE = "قلّل الجلسات إلى عشر لأن المريض يسافر قريبا جدا";
    const rt = await call("POST", `/api/physio/plans/${planA}/opus-return`, S.sup, { note: NOTE });
    const jR = await lastJob(pA);
    same("RT.1 **الإعادة ⟵ ٢٠٢ ووظيفةُ «تعديل» على الخطّة نفسِها** بنطاقها وملاحظتها ووظيفة أساسها، وسطرُ تدقيق",
      [rt.status, jR.kind, jR.trigger, jR.revise_scope, Number(jR.plan_id), jR.revise_note, Number(jR.base_job_id),
        (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'physio_agent_job' AND entity_id = $1 AND action = 'enqueue_revise'`, [jR.id]))[0].n],
      [202, "revise", "approver_return", "return", planA, NOTE, Number(jA0.id), 1]);
    same("RT.3 **طلبٌ ثانٍ ⟵ ٤٠٩ `job_active`، والاعتمادُ أثناءه ⟵ ٤٠٩ `opus_revision_running`**",
      [(await call("POST", `/api/physio/plans/${planA}/opus-return`, S.sup, { note: "ملاحظة أخرى" })).json?.code,
        (await call("POST", `/api/physio/plans/${planA}/approve`, S.sup, await approveBody(planA))).json?.code], ["job_active", "opus_revision_running"]);
    const exJob = (await call("GET", `/api/physio/exams/${eA}/opus-job`, S.spec)).json;
    same("RT.10 **الفاحصُ يرى الحالَ وحدها**: نوعُ الوظيفة وخطّتُها بلا ملاحظة، ولا يلغيها (٤٠٣) — والمعتمِدُ يرى الملاحظة",
      [exJob?.job?.kind, exJob?.job?.planId, "reviseNote" in (exJob?.job ?? {}), exJob?.canCancel, (await call("POST", `/api/physio/opus-jobs/${jR.id}/cancel`, S.spec)).status,
        (await call("GET", `/api/physio/exams/${eA}/opus-job`, S.sup)).json?.job?.reviseNote], ["revise", planA, false, false, 403, NOTE]);
    resetModel();
    queues.writer.push(msg([tu("ask_questions", { questions: [{ id: "q1", text_ar: "هل يسافر المريض قريباً جداً؟", why_en: "x", affects: "preference" }] })]),
      msg([tu("submit_plan", lib({ dose: { total_sessions: 10, sessions_per_week: 5, session_minutes: 50, why_en: null }, assumptions: ["CHANGE: 10 sessions — note"] }))]));
    queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const jR2 = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [jR.id]))[0];
    const w0 = calls.filter((c) => c.role === "writer")[0]?.body as any;
    const first = w0?.messages?.[0]?.content ?? [];
    const payload = JSON.parse(first[0]?.text ?? "{}");
    same("RT.5 **كتلةُ التعديل آخرُ كتلةٍ في الرسالة الأولى وحدها، والمهمّةُ مهمّةُ التعديل، ولا أسئلة**",
      [first.length, /^<<REVISION BLOCK — issued by the server>>/.test(first.at(-1)?.text ?? ""), (first.at(-1)?.text ?? "").includes(NOTE), payload.task, payload.rules?.questionsAvailable,
        JSON.stringify(payload).includes(NOTE), Boolean(payload.revision?.previousPlan?.gated)],
      [2, true, true, "Revise the existing plan as instructed by the REVISION block.", false, false, true]);
    same("RT.5c **السؤالُ الأوّل خطأٌ للنموذج** (وتُكمل الوظيفة)", JSON.parse(JSON.stringify(calls.filter((c) => c.role === "writer")[1]?.body.messages.at(-1)))?.content?.[0]?.is_error, true);
    const rv0 = calls.find((c) => c.role === "reviewer")?.body as any;
    const rvFirst = rv0?.messages?.[0]?.content ?? [];
    //  (الكلفة) السياقُ كتلةٌ ثابتة قبل نصّ الجولة — فما قبل «كتلة التعديل» يُقرأ نصّاً واحداً.
    const rvBody = rvFirst.slice(0, -1).map((b: any) => String(b.text ?? "")).join("\n");
    same("RT.5e **المراجعُ يقرأ «التعديل» والفرقَ — والملاحظةُ في «كتلة التعديل» آخرَ رسالته الأولى لا في JSON**، و`revision` في CONTEXT مرّةً واحدة",
      [/DIFF:/.test(rvBody), /^<<REVISION BLOCK — issued by the server>>/.test(rvFirst.at(-1)?.text ?? ""), (rvFirst.at(-1)?.text ?? "").includes(NOTE),
        rvBody.includes(NOTE), (rvBody.match(/"previousPlan"/g) ?? []).length],
      [true, true, true, false, 1]);
    const pA1 = await planRow(planA);
    same("RT.6 **نجحت ⟵ الخطّةُ نفسُها أُعيدت كتابتُها** (العدد ١٠) وبقيت تنتظر، ووظيفتُها الجديدة، وتنبيهُ المعتمِدين وحدهم",
      [jR2.status, pA1.status, pA1.total_sessions, Number(pA1.agent_job_id), pA1.opus_stale_reason,
        (await outbox("physio_opus_plan_ready", before1)).some((o) => /أعاد Bionic AI كتابةَ الخطّة/.test(o.text)), (await outbox("physio_opus_questions", before1)).length],
      ["succeeded", "pending", 10, Number(jR.id), null, true, 0]);
    same("RT.14 **الاعتمادُ ببصمة الاقتراح القديم ⟵ ٤٠٩ `proposal_changed`**", (await call("POST", `/api/physio/plans/${planA}/approve`, S.sup, oldBody)).json?.code, "proposal_changed");
    const prop = (await call("GET", `/api/physio/plans/${planA}/opus-proposal`, S.sup)).json;
    same("RT.9 «جولاتُ الإعادة» بفرقها", [prop.returnRounds?.length, prop.returnRounds?.[0]?.status, /الجرعة/.test(prop.returnRounds?.[0]?.diffSummaryAr ?? "")], [1, "succeeded", true]);

    console.log("\n── ن. النسخةُ ١ عند الاعتماد ──");
    const ap = await call("POST", `/api/physio/plans/${planA}/approve`, S.sup, await approveBody(planA));
    const v1 = (await versionsOf(planA))[0];
    const pA2 = await planRow(planA);
    same("V.1 **الاعتمادُ يكتب النسخةَ ١** (`approval`) ورقمَها على الخطّة، والصفوفُ من اللقطة",
      [ap.status, ap.json?.opusVersion, pA2.opus_version, v1?.version, v1?.how, v1?.snapshot?.totalSessions, Number(v1?.job_id), v1?.snapshot?.basis?.examId,
        composePlanColumns(v1.snapshot).precautions === pA2.precautions], [200, 1, 1, 1, "approval", 10, Number(jR.id), eA, true]);
    same("V.6 **اللقطةُ تجمّد نصَّ البطاقة**", v1.snapshot.phases[0].exercises[0].card?.steps, "خطوات A");
    await q(`UPDATE physio_exercises SET steps = 'تغيّرت' WHERE id = $1`, [EX1]);
    same("V.6b وتعديلُ البطاقة بعدها لا يمسّ النسخة", [(await versionsOf(planA))[0].snapshot.phases[0].exercises[0].card?.steps, (await versionsOf(planA))[0].snapshot_hash], ["خطوات A", v1.snapshot_hash]);
    let imm = ""; try { await q(`UPDATE physio_plan_versions SET reason = 'x' WHERE id = $1`, [v1.id]); } catch (e: any) { imm = e.message; }
    let immSnap = ""; try { await q(`UPDATE physio_plan_versions SET snapshot = '{}'::jsonb WHERE id = $1`, [v1.id]); } catch (e: any) { immSnap = e.message; }
    let delV = ""; try { await q(`DELETE FROM physio_plan_versions WHERE id = $1`, [v1.id]); } catch (e: any) { delV = e.message; }
    let okPid = ""; try { await q(`UPDATE physio_plan_versions SET patient_id = patient_id, job_id = NULL WHERE id = $1`, [v1.id]); } catch (e: any) { okPid = e.message; }
    same("V.3 **النسخةُ لا تتغيّر ولا تُحذف** — إلّا `patient_id` للدمج و`job_id` ⟵ فارغ", [/immutable/.test(imm), /immutable/.test(immSnap), /cannot be deleted/.test(delV), okPid], [true, true, true, ""]);
    same("V.4 **سجلُّ النسخ لقارئ الخطّة** (المعالج)، والنسخةُ ورقمٌ غيرُ موجود ٤٠٤",
      [(await call("GET", `/api/physio/plans/${planA}/versions`, S.tech)).json?.versions?.map((v: any) => [v.version, v.how]), (await call("GET", `/api/physio/plans/${planA}/versions/1`, S.tech)).status,
        (await call("GET", `/api/physio/plans/${planA}/versions/9`, S.tech)).status], [[[1, "approval"]], 200, 404]);

    console.log("\n── ت. التعديلُ المباشر ──");
    const snap1 = (await call("GET", `/api/physio/plans/${planA}/versions/1`, S.sup)).json.snapshot as PlanSnapshot;
    const editPrec = () => { const e = editFromSnapshot(snap1); e.texts.precautionsAr = "علي حسين يحتاج مراقبة الضغط"; return e; };
    const countV = async () => (await versionsOf(planA)).length;
    const auditN = async () => Number((await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1`, [planA]))[0].n);
    const a0 = await auditN();
    const pv = await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: editPrec() });
    same("DE.1 **المعاينةُ قراءةٌ وحدها**: الفرقُ والبوّابات بلا كتابةٍ ولا تدقيق", [pv.status, pv.json?.blocking?.length, /الاحتياطات/.test(pv.json?.diffSummaryAr ?? ""), await countV(), await auditN()],
      [200, 0, true, 1, a0]);
    same("DE.5 **المنفّذُ لا يعدّل** (٤٠٣ — والأخصائيُّ في فرعها يعدّل منذ §4.iw الجزء ٣، قسم «تع»)، و**أبوابُ التعديل القديمة ٤٠٩ لأيّ أحد** على خطّة Bionic AI المعتمَدة",
      [(await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.tech, { baseVersion: 1, edit: editPrec() })).status,
        (await call("PUT", `/api/physio/plans/${planA}`, S.sup, { titleAr: "x", devices: [] })).json?.code,
        (await call("PUT", `/api/physio/plans/${planA}/phases`, S.sup, { phases: [] })).json?.code, (await call("DELETE", `/api/physio/plans/${planA}`, S.spec)).json?.code],
      [403, "opus_plan_versioned", "opus_plan_versioned", "opus_delete_approver_only"]);
    same("DE.3 **بلا سبب ٤٠٠ · أساسٌ قديم ٤٠٩ · بصمةُ المعاينة تغيّرت ٤٠٩**",
      [(await call("POST", `/api/physio/plans/${planA}/opus-edit`, S.sup, { baseVersion: 1, edit: editPrec(), gateHash: pv.json.gateHash })).json?.code,
        (await call("POST", `/api/physio/plans/${planA}/opus-edit`, S.sup, { baseVersion: 2, edit: editPrec(), reason: "سبب واضح", gateHash: pv.json.gateHash })).json?.code,
        (await call("POST", `/api/physio/plans/${planA}/opus-edit`, S.sup, { baseVersion: 1, edit: editPrec(), reason: "سبب واضح", gateHash: "x" })).json?.code],
      ["reason_required", "version_conflict", "gates_changed"]);
    {
      const e = editFromSnapshot(snap1);
      e.devices.push({ deviceCode: "shockwaves", use: "adjunct", minutes: 10, everyDays: null, times: null, noteAr: null, btlModelId: "rswt-elite", program: null, fallback: [] });
      e.devices[0].minutes = 45;
      const bad = await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: e });
      const fix = await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: { ...bad.json.suggestedEdit, texts: editPrec().texts } });
      //  §4.jm التكملة ٢ (قولُ المالك «لاتجعله يمنع وانما يحذر ونحن نقرر»): في حفظ المعتمِد تنبيهٌ لا مانع — الجهازُ الممنوع يبقى كما كتبه
      //  ويُكتب في `forbiddenKept` بسببه، والتصحيحُ المقترح باقٍ لمن شاء.
      same("DE.4 **الممنوعُ (الوارفارين) والدقائقُ فوق الحدّ ⟵ تنبيهٌ لا مانع** في حفظ المعتمِد، والممنوعُ يبقى بسببه، والتصحيحُ المقترح بلا تنبيه",
        [bad.json?.blocking?.length, bad.json?.warnings?.map((b: any) => b.code).filter((c: string) => c === "forbidden" || c === "minutes_clamped").sort(),
          bad.json?.snapshot?.devices?.some((d: any) => d.deviceCode === "shockwaves"), bad.json?.snapshot?.forbiddenKept?.map((f: any) => f.deviceCode),
          fix.json?.blocking?.length, fix.json?.warnings?.some((w: any) => w.code === "forbidden")],
        [0, ["forbidden", "minutes_clamped"], true, ["shockwaves"], 0, false]);
    }
    const b2 = await maxOutbox();
    const pv2 = await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: editPrec() });
    const sv = await call("POST", `/api/physio/plans/${planA}/opus-edit`, S.sup, { baseVersion: 1, edit: editPrec(), reason: "إضافة احتياط الضغط", gateHash: pv2.json.gateHash });
    const v2 = (await versionsOf(planA))[1];
    const pA3 = await planRow(planA);
    const ob = await outbox("physio_opus_plan_versioned", b2);
    same("DE.2 **الحفظُ ⟵ النسخة ٢** بسببها ومَن، والصفوفُ الحيّة، وسطرُ تدقيق، وتنبيهُ الفاحص والمعتمِدين بلا كاتب التعديل",
      [sv.status, sv.json?.version, v2?.how, v2?.reason, pA3.opus_version, /مراقبة الضغط/.test(pA3.precautions ?? ""), (pA3.precautions ?? "").includes(FORBIDDEN_LINE_PREFIX),
        (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'opus_version'`, [planA]))[0].n,
        ob.length, (ob[0]?.target_user_ids ?? []).map(Number).includes(SPEC), Number(ob[0]?.exclude_user_id), /النسخة 2/.test(ob[0]?.text ?? "")],
      [200, 2, "direct_edit", "إضافة احتياط الضغط", 2, true, true, 1, 1, true, SUP, true]);
    same("DE.3b **بلا تغيير ⟵ ٤٠٠ `no_change`**", (await call("POST", `/api/physio/plans/${planA}/opus-edit`, S.sup, { baseVersion: 2, edit: editPrec(), reason: "لا شيء",
      gateHash: (await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 2, edit: editPrec() })).json.gateHash })).json?.code, "no_change");
    {
      const e = editPrec(); e.texts.precautionsAr = null;
      const p = (await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 2, edit: e })).json;
      same("DE.4g **مسحُ الاحتياطات لا يُسقط سطرَ الممنوع** من الأعمدة", composePlanColumns(p.snapshot).precautions?.includes(FORBIDDEN_LINE_PREFIX), true);
    }
    await q(`UPDATE physio_device_branches SET available = false WHERE device_id = $1 AND branch_id = $2`, [devId.electro, B1]);
    {
      const e = editPrec(); e.texts.stopRulesAr = "توقّف إذا ارتفع الضغط";
      const p = (await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 2, edit: e })).json;
      same("DE.4e **سطرٌ لم يتغيّر صار غيرَ متوفّر ⟵ تنبيهٌ ويبقى**", [p.blocking?.length, p.warnings?.map((w: any) => w.code)], [0, ["unavailable_kept"]]);
    }
    await q(`UPDATE physio_device_branches SET available = true WHERE device_id = $1 AND branch_id = $2`, [devId.electro, B1]);
    await q(`UPDATE physio_protocols SET total_sessions = 8, max_total_sessions = 8 WHERE id = $1`, [P]);
    {
      const e = editPrec(); e.texts.stopRulesAr = "توقّف إذا ارتفع الضغط";
      const p = (await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 2, edit: e })).json;
      const w = (p.warnings ?? []).find((x: any) => x.code === "sessions_clamped");
      same("DE.4f **السقفُ نزل منذ النسخة ⟵ تنبيهٌ «تغيّر حدٌّ منذ النسخة 2»** (§4.jm التكملة ٢ — لا مانع في حفظ المعتمِد)", [p.blocking?.length, /تغيّر حدٌّ منذ النسخة 2/.test(w?.reasonAr ?? "")],
        [0, true]);
    }
    await q(`UPDATE physio_protocols SET total_sessions = 12, max_total_sessions = 18 WHERE id = $1`, [P]);

    console.log("\n── س. الجلسةُ بالنسخة ──");
    //  §4.hc — خطّةُ Bionic AI ينفّذها مُسنَدُ جزئها: المشرفُ يُسند الأجهزةَ للمعالج، وهو يسجّل جزءَه.
    await call("PUT", `/api/physio/plans/${planA}/part-assignments`, S.sup, { devices: TECH });
    const exec = (planVersion?: number) => call("POST", `/api/physio/plans/${planA}/sessions`, S.tech, { parts: ["devices"], items: [{ deviceId: devId.electro, done: true }], ...(planVersion === undefined ? {} : { planVersion }) });
    const s0 = await exec();
    const s1 = await exec(1);
    const s2 = await exec(2);
    same("S.4 **بلا نسخة أو بنسخةٍ قديمة ⟵ ٤٠٩ `plan_version_changed`، وبالنافذة ⟵ تُسجَّل الجلسةُ عليها**",
      [s0.json?.code, s1.json?.code, s2.status, s2.json?.planVersion, (await q(`SELECT plan_version FROM physio_plan_sessions WHERE plan_id = $1`, [planA])).map((r) => r.plan_version)],
      ["plan_version_changed", "plan_version_changed", 200, 2, [2]]);
    same("S.3 والجلساتُ تقول نسختَها، والسجلُّ عددَ جلسات كلّ نسخة",
      [(await call("GET", `/api/physio/plans/${planA}/sessions`, S.tech)).json?.sessions?.[0]?.planVersion,
        (await call("GET", `/api/physio/plans/${planA}/versions`, S.tech)).json?.versions?.map((v: any) => v.sessionsOnVersion)], [2, [0, 1]]);

    console.log("\n── ط. «اطلب من Bionic AI تعديلاً» بعد الاعتماد ──");
    same("AM.2 **أساسٌ قديم ٤٠٩ · غيرُ المعتمِد ٤٠٣ · بلا طلب ٤٠٠**",
      [(await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "أضف تمريناً", baseVersion: 1 })).json?.code,
        (await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.spec, { request: "أضف تمريناً", baseVersion: 2 })).status,
        (await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "", baseVersion: 2 })).json?.code], ["version_conflict", 403, "note_required"]);
    const REQ = "أضف التمرين C في المرحلة الأولى بدل A";
    const am = await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: REQ, baseVersion: 2 });
    const jM = await lastJob(pA);
    same("AM.1 **الطلبُ ⟵ ٢٠٢ ووظيفةُ «تعديل» على أحدث معاينة بنسختها الأساس**", [am.status, jM.revise_scope, jM.trigger, jM.base_version, Number(jM.exam_id)], [202, "amend", "approver_request", 2, eA]);
    resetModel();
    queues.writer.push(msg([tu("submit_plan", lib({ dose: { total_sessions: 10, sessions_per_week: 5, session_minutes: 50, why_en: null },
      exercise_changes: [{ phase: 1, from_exercise_id: EX1, to_exercise_id: EX3, reason_ar: "طلب المعتمِد" }] }))]));
    queues.reviewer.push(pass());
    const b3 = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    const jM2 = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [jM.id]))[0];
    const wM = JSON.parse((calls.find((c) => c.role === "writer")?.body as any)?.messages?.[0]?.content?.[0]?.text ?? "{}");
    const idsA = patientIdentifierSet({ name: `علي حسين ${MARK}` });
    same("AM.3 **الكاتبُ يقرأ النسخةَ النافذة** (٢) بأسبابها", [wM.revision?.currentVersion?.version, wM.revision?.versionsSoFar?.map((v: any) => v.how)], [2, ["approval", "direct_edit"]]);
    same("AM.13 **اسمُ المريض الذي كتبه المعتمِد في احتياطٍ لا يصل النموذج** — والوظيفةُ نجحت",
      [jM2.status, calls.every((c) => findAuthoredLeaks(authoredTextOf(c.body as any), idsA).length === 0), JSON.stringify(calls).includes("علي حسين")], ["succeeded", true, false]);
    const live = async () => (await q(`SELECT pe.exercise_id FROM physio_plan_phase_exercises pe JOIN physio_plan_phases ph ON ph.id = pe.phase_id WHERE ph.plan_id = $1 AND ph.position = 1`, [planA]))
      .map((r) => Number(r.exercise_id));
    same("AM.4 **اقتراحٌ منتظر — والنسخةُ النافذة تبقى تُنفَّذ** (الصفوفُ والرقمُ كما هما)، وتنبيهُ المعتمِدين",
      [jM2.proposal_status, (await planRow(planA)).opus_version, await live(), (await outbox("physio_opus_plan_ready", b3)).some((o) => /اقترح Bionic AI تعديلاً/.test(o.text))],
      ["pending", 2, [EX1], true]);
    const rev = (await call("GET", `/api/physio/plans/${planA}/opus-revision`, S.sup)).json;
    same("AM.4b «حالُ التعديل» للمعتمِد: الاقتراحُ بفرقه وبصمته، ولغيره ٤٠٣",
      [rev?.proposal?.jobId, rev?.proposal?.baseVersion, rev?.proposal?.diff?.sections?.map((s: any) => s.key).includes("exercises"), typeof rev?.proposal?.proposalHash,
        (await call("GET", `/api/physio/plans/${planA}/opus-revision`, S.spec)).status], [Number(jM.id), 2, true, "string", 403]);
    same("N.3 **الشارةُ تجمع الاقتراحات**", (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json?.opusProposals, 1);
    same("AM.7 **بصمةٌ قديمة ⟵ ٤٠٩**، وغيرُ المعتمِد ٤٠٣",
      [(await call("POST", `/api/physio/opus-jobs/${jM.id}/proposal/save`, S.sup, { proposalHash: "x", acknowledgedIssueIds: [] })).json?.code,
        (await call("POST", `/api/physio/opus-jobs/${jM.id}/proposal/save`, S.spec, { proposalHash: rev.proposal.proposalHash, acknowledgedIssueIds: [] })).status], ["proposal_changed", 403]);
    const saveP = await call("POST", `/api/physio/opus-jobs/${jM.id}/proposal/save`, S.sup, { proposalHash: rev.proposal.proposalHash, acknowledgedIssueIds: [], note: "موافق" });
    const v3 = (await versionsOf(planA))[2];
    const jM3 = (await q(`SELECT * FROM physio_agent_jobs WHERE id = $1`, [jM.id]))[0];
    same("AM.6 **الحفظُ ⟵ النسخة ٣ «تعديلٌ من Bionic AI»** سببُها الطلب، والوظيفةُ «حُفظ»، والصفوفُ من الاقتراح",
      [saveP.status, saveP.json?.version, v3?.how, v3?.reason, v3?.approval_note, Number(v3?.job_id), jM3.proposal_status, jM3.saved_version, (await planRow(planA)).opus_version, await live()],
      [200, 3, "opus_revision", REQ, "موافق", Number(jM.id), "accepted", 3, 3, [EX3]]);
    {
      const forTech = (await call("GET", `/api/physio/plans/${planA}/versions`, S.tech)).json?.versions?.[2];
      const forSup = (await call("GET", `/api/physio/plans/${planA}/versions`, S.sup)).json?.versions?.[2];
      const oneTech = (await call("GET", `/api/physio/plans/${planA}/versions/3`, S.tech)).json;
      same("VIS.1 **نصُّ طلب المعتمِد إلى Bionic AI للمعتمِدين وحدهم** — المعالجُ يرى سبباً ثابتاً بلا ملاحظة الحفظ، والمعتمِدُ يرى الطلب",
        [forTech?.reason, forTech?.approvalNote, oneTech?.reason, oneTech?.approvalNote, forSup?.reason, forSup?.approvalNote],
        ["تعديلٌ من Bionic AI بطلب المعتمِد", null, "تعديلٌ من Bionic AI بطلب المعتمِد", null, REQ, "موافق"]);
    }
    same("AM.8 **الحفظُ مرّةً ثانية ⟵ ٤٠٩ `not_pending`**", (await call("POST", `/api/physio/opus-jobs/${jM.id}/proposal/save`, S.sup, { proposalHash: rev.proposal.proposalHash })).json?.code, "not_pending");

    //  AM.1b — طلبٌ أحدث يفشل لا يمسّ الاقتراحَ المنتظر قبله.
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "خفّف الجلسات إلى تسع", baseVersion: 3 });
    const jA2 = await lastJob(pA);
    resetModel(); queues.writer.push(msg([tu("submit_plan", lib({ dose: { total_sessions: 9, sessions_per_week: 5, session_minutes: 50, why_en: null },
      exercise_changes: [] }))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "أوقف كلّ الأجهزة نهائياً", baseVersion: 3 });
    const jB = await lastJob(pA);
    resetModel(); queues.writer.push(msg([tu("decline_plan", { reason_ar: "لا يجوز إيقاف كلّ شيء", reason_en: "no", recommended_action_ar: "راجِع الطبيب" })]));
    await runAgentOnce({ skipReconcile: true });
    same("AM.1b/AM.9 **رفضُ Bionic AI ⟵ `revision_declined`، والاقتراحُ المنتظر قبله باقٍ**",
      [(await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [jB.id]))[0], (await q(`SELECT proposal_status FROM physio_agent_jobs WHERE id = $1`, [jA2.id]))[0].proposal_status],
      [{ status: "failed", error_code: "revision_declined" }, "pending"]);
    {
      const forSpec = (await call("GET", `/api/physio/exams/${eA}/opus-job`, S.spec)).json?.job;
      const forSup = (await call("GET", `/api/physio/exams/${eA}/opus-job`, S.sup)).json?.job;
      same("VIS.2 **رفضُ Bionic AI لطلب التعديل لا يصل الفاحصَ بنصّه** (قد يعيد ملاحظةَ المعتمِد) — نصٌّ ثابت، والمعتمِدُ يرى السبب",
        [Number(forSpec?.id), forSpec?.error, /لا يجوز/.test(forSpec?.error ?? ""), forSpec?.newFinding, /لا يجوز/.test(forSup?.error ?? "")],
        [Number(jB.id), JOB_ERROR_TEXTS.revision_declined, false, null, true]);
    }
    {
      const e = editFromSnapshot((await call("GET", `/api/physio/plans/${planA}/versions/3`, S.sup)).json.snapshot); e.texts.homeProgramAr = "المشي يومياً";
      const p = (await call("POST", `/api/physio/plans/${planA}/opus-edit/preview`, S.sup, { baseVersion: 3, edit: e })).json;
      await call("POST", `/api/physio/plans/${planA}/opus-edit`, S.sup, { baseVersion: 3, edit: e, reason: "برنامج منزلي", gateHash: p.gateHash });
    }
    const pend = (await q(`SELECT proposal_status, proposal_reason, result FROM physio_agent_jobs WHERE id = $1`, [jA2.id]))[0];
    same("DE.8 **تعديلٌ مباشر ⟵ الاقتراحُ المنتظر يقدُم**، وحفظُه ٤٠٩",
      [pend.proposal_status, pend.proposal_reason, (await call("POST", `/api/physio/opus-jobs/${jA2.id}/proposal/save`, S.sup, { proposalHash: pend.result.final.revision.proposalHash })).json?.code],
      ["stale", "edited_directly", "not_pending"]);

    console.log("\n── م٣. مراجعةُ المرحلة الثالثة ──");
    //  FX.1 — حفظُ اقتراحٍ منتظر يلغي طلبَ «تعديل» جارياً على الخطّة (أساسُه قدُم)، ويُقال لطالبه.
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "زد دقائق التحفيز إلى عشرين", baseVersion: 4 });
    const jF1 = await lastJob(pA);
    resetModel(); queues.writer.push(msg([tu("submit_plan", lib({ dose: { total_sessions: 11, sessions_per_week: 5, session_minutes: 50, why_en: null } }))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const wF1 = JSON.parse((calls.find((c) => c.role === "writer")?.body as any)?.messages?.[0]?.content?.[0]?.text ?? "{}");
    const earlierF1 = (wF1.revision?.earlierNotes ?? []).map((n: any) => n.note);
    same("FX.2 **الملاحظاتُ السابقة الملزمة ما أُخذ بنتيجته وحده** — الإعادةُ الناجحة والاقتراحُ المحفوظ، لا المتجاهَلُ ولا القديمُ ولا المرفوض",
      [earlierF1.includes(NOTE), earlierF1.includes(REQ), earlierF1.includes("خفّف الجلسات إلى تسع"), earlierF1.includes("أوقف كلّ الأجهزة نهائياً")], [true, true, false, false]);
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "أضف المشي في البيت", baseVersion: 4 });
    const jF2 = await lastJob(pA);
    const pF1 = (await call("GET", `/api/physio/plans/${planA}/opus-revision`, S.sup)).json?.proposal;
    const bF = await maxOutbox();
    const svF1 = await call("POST", `/api/physio/opus-jobs/${jF1.id}/proposal/save`, S.sup, { proposalHash: pF1?.proposalHash, acknowledgedIssueIds: [] });
    same("FX.1 **حفظُ الاقتراح ⟵ النسخة ٥ ويُلغى طلبُ «تعديل» قائمٌ على النسخة ٤** (`base_version_changed`) ويُقال للمعتمِدين",
      [svF1.status, svF1.json?.version, (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [jF2.id]))[0],
        (await outbox("physio_opus_plan_ready", bF)).some((o) => /حُفظت نسخةٌ أحدث من الخطّة فأُلغي طلبُك/.test(o.text))],
      [200, 5, { status: "cancelled", error_code: "base_version_changed" }, true]);
    //  FX.3 — حارسُ الأساس في الحفظ: نسخةٌ أحدث كُتبت بطريقٍ لا يُقدِم الاقتراح ⟵ الحفظُ يقدُمه هو ولا يكتب فوق النسخة الأحدث.
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "خفّف جلسات الأسبوع إلى أربع", baseVersion: 5 });
    const jF3 = await lastJob(pA);
    resetModel(); queues.writer.push(msg([tu("submit_plan", lib({ dose: { total_sessions: 11, sessions_per_week: 4, session_minutes: 50, why_en: null } }))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    const hF3 = (await call("GET", `/api/physio/plans/${planA}/opus-revision`, S.sup)).json?.proposal?.proposalHash;
    await q(`INSERT INTO physio_plan_versions (plan_id, patient_id, version, how, reason, snapshot, snapshot_hash, gate_log, created_by_name)
      SELECT plan_id, patient_id, 6, 'direct_edit', 'نسخةٌ للاختبار', snapshot, snapshot_hash, gate_log, 'اختبار' FROM physio_plan_versions WHERE plan_id = $1 AND version = 5`, [planA]);
    await q(`UPDATE physio_plans SET opus_version = 6 WHERE id = $1`, [planA]);
    const svF3 = await call("POST", `/api/physio/opus-jobs/${jF3.id}/proposal/save`, S.sup, { proposalHash: hF3, acknowledgedIssueIds: [] });
    same("FX.3 **أساسُ الاقتراح قدُم ⟵ ٤٠٩ `proposal_stale` ويقدُم الاقتراح** (`base_version_changed`)، ولا نسخةَ سابعة",
      [svF3.json?.code, (await q(`SELECT proposal_status, proposal_reason FROM physio_agent_jobs WHERE id = $1`, [jF3.id]))[0], (await versionsOf(planA)).length],
      ["proposal_stale", { proposal_status: "stale", proposal_reason: "base_version_changed" }, 6]);
    //  FX.8 — اقتراحٌ منتظر على معاينةٍ لم تعد الأحدث يقدُم عند التوقيع، لا عند محاولة حفظه.
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "أضف تمرين توازن", baseVersion: 6 });
    const jF4 = await lastJob(pA);
    resetModel(); queues.writer.push(msg([tu("submit_plan", lib({ dose: { total_sessions: 12, sessions_per_week: 4, session_minutes: 50, why_en: null } }))])); queues.reviewer.push(pass());
    await runAgentOnce({ skipReconcile: true });
    same("FX.8a الاقتراحُ ينتظر ويُعدّ في الشارة", [(await q(`SELECT proposal_status FROM physio_agent_jobs WHERE id = $1`, [jF4.id]))[0].proposal_status,
      (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json?.opusProposals], ["pending", 1]);
    await sign(pA);
    for (let i = 0; i < 40 && (await q(`SELECT proposal_status FROM physio_agent_jobs WHERE id = $1`, [jF4.id]))[0].proposal_status === "pending"; i++) await wait(50);
    same("FX.8 **معاينةٌ أحدث ⟵ الاقتراحُ المنتظر يقدُم الآن** (`superseded_by_newer_exam`) ويخرج من الشارة",
      [(await q(`SELECT proposal_status, proposal_reason FROM physio_agent_jobs WHERE id = $1`, [jF4.id]))[0], (await call("GET", `/api/physio/red-flag-reviews/pending-count`, S.sup)).json?.opusProposals],
      [{ proposal_status: "stale", proposal_reason: "superseded_by_newer_exam" }, 0]);
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', finished_at = now(), error_code = 'cancelled_by_user', error = 'x' WHERE patient_id = $1 AND status = 'queued'`, [pA]);
    //  FX.6 — طلبُ «تعديل» ينتهي بنفاد المحاولات (العاملُ الضائع) لا يموت صامتاً.
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "راجع الأجهزة", baseVersion: 6 });
    const jF6 = await lastJob(pA);
    await q(`UPDATE physio_agent_jobs SET status = 'running', locked_by = 'ghost', locked_at = now(), heartbeat_at = now() - interval '1 hour', failures = max_failures - 1 WHERE id = $1`, [jF6.id]);
    const bF6 = await maxOutbox();
    await recoverStale();
    same("FX.6 **نفادُ المحاولات في «تعديل» ⟵ `worker_lost` ويُنبَّه المعتمِدون**",
      [(await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [jF6.id]))[0], (await outbox("physio_opus_plan_ready", bF6)).some((o) => /لم يُكمل Bionic AI طلبَ التعديل/.test(o.text))],
      [{ status: "failed", error_code: "worker_lost" }, true]);
    //  FX.10 — قرارُ «تعديل» في تقييمٍ على خطّة Opus يُبلغ المعتمِدين (المعالجُ لا يفتح المحرّر).
    const bF10 = await maxOutbox();
    const asF = await call("POST", `/api/physio/plans/${planA}/assessments`, S.spec, { assessedOn: (await q(`SELECT (now() AT TIME ZONE 'Asia/Baghdad')::date::text AS d`))[0].d,
      pain: 4, notes: "ألمٌ جديد في الركبة", decision: "modify", scores: [], goals: [] });
    same("FX.10 **«تعديل» في تقييم خطّة Bionic AI ⟵ المعتمِدون يُنبَّهون بالقرار**",
      [asF.status, (await outbox("physio_opus_plan_ready", bF10)).some((o) => /تحتاج تعديلاً/.test(o.text) && /ألمٌ جديد في الركبة/.test(o.text))], [200, true]);

    //  AM.11 — الإيقافُ يلغي طلبَ التعديل.
    await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "عدّل الجرعة", baseVersion: 6 });
    const jC = await lastJob(pA);
    const st = await call("POST", `/api/physio/plans/${planA}/stop`, S.spec, { reason: "سافر المريض" });
    same("AM.11 **الإيقافُ (بيد الأخصائيّ) يلغي طلبَ التعديل** `plan_closed`، والتعديلُ بعده ٤٠٩",
      [st.status, (await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [jC.id]))[0], (await call("POST", `/api/physio/plans/${planA}/opus-amend`, S.sup, { request: "x y z", baseVersion: 6 })).json?.code],
      [200, { status: "cancelled", error_code: "plan_closed" }, "plan_closed"]);

    console.log("\n── ق٢. أسئلةٌ مرّتين ⟵ إخفاق، والإلغاءُ بالمعاينة ──");
    const pB = await patient("باقر جاسم");
    await sign(pB);
    const { plan: planB0 } = await writePlan(pB);
    await call("POST", `/api/physio/plans/${planB0.id}/opus-return`, S.sup, { note: "أعد النظر في الأجهزة" });
    const jRB = await lastJob(pB);
    resetModel();
    const askQ = () => msg([tu("ask_questions", { questions: [{ id: "q1", text_ar: "هل لدى المريض حساسية من الجل؟", why_en: "x", affects: "preference" }] })]);
    queues.writer.push(askQ(), askQ());
    const b4 = await maxOutbox();
    await runAgentOnce({ skipReconcile: true });
    same("RT.5c **السؤالُ الثاني ⟵ `questions_in_revision`، والخطّةُ كما هي، والمعتمِدون يُنبَّهون**",
      [(await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [jRB.id]))[0], Number((await planRow(planB0.id)).agent_job_id) === Number(planB0.agent_job_id),
        (await outbox("physio_opus_plan_ready", b4)).length >= 1, (await outbox("physio_opus_questions", b4)).length], [{ status: "failed", error_code: "questions_in_revision" }, true, true, 0]);
    await call("POST", `/api/physio/plans/${planB0.id}/opus-return`, S.sup, { note: "أعد النظر في الأجهزة مرّة أخرى" });
    const jRB2 = await lastJob(pB);
    const b5 = await maxOutbox();
    await sign(pB);   // معاينةٌ أحدث ⟵ المصالحة تلغي وظيفةَ «أعِده»
    await wait(300);
    same("RT.15 **معاينةٌ أحدث ⟵ طلبُ الإعادة يُلغى ويُقال للمعتمِدين ليعيدوا طلبَهم**",
      [(await q(`SELECT status, error_code FROM physio_agent_jobs WHERE id = $1`, [jRB2.id]))[0].error_code, (await outbox("physio_opus_plan_ready", b5)).some((o) => /أُلغي طلبُك إلى Bionic AI/.test(o.text))],
      ["superseded_by_newer_exam", true]);

    //  وظيفةُ الكتابة التلقائية للمعاينة الأحدث لا تُشغَّل هنا (تأخذ دورَ المريض التالي في العامل).
    await q(`UPDATE physio_agent_jobs SET status = 'cancelled', finished_at = now(), error_code = 'cancelled_by_user', error = 'x' WHERE patient_id = $1 AND status = 'queued'`, [pB]);
    console.log("\n── ح. السلّة والقيود والبنية والحذف ──");
    const pC = await patient("كاظم مهدي");
    await sign(pC);
    const { plan: planC0 } = await writePlan(pC);
    await call("POST", `/api/physio/plans/${planC0.id}/opus-return`, S.sup, { note: "ملاحظة للسلّة" });
    const jRC = await lastJob(pC);
    await softDeletePatient({ patientId: pC, reason: "اختبار السلّة مع طلب تعديل", actor: { userId: ADMIN, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });
    same("M.3 **السلّةُ تلغي طلبَ «التعديل»**", (await q(`SELECT status FROM physio_agent_jobs WHERE id = $1`, [jRC.id]))[0].status, "cancelled");
    const ck = async (sqlText: string) => { try { await q(sqlText); return "ok"; } catch (e: any) { return String(e.constraint ?? e.message).replace(/^.*(ck_\w+).*$/, "$1"); } };
    same("CK. **قيودُ الترحيل ٢٠٠ مكتوبة** (المُطلِقُ والنوعُ والنطاقُ والاقتراحُ والنسخة ١ والسبب)", [
      await ck(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint) VALUES (${pB}, ${eA}, ${B1}, 'write', 'approver_return', 'x')`),
      await ck(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, status, finished_at, error_code, error) VALUES (${pB}, ${eA}, ${B1}, 'revise', 'approver_return', 'x', 'failed', now(), 'x', 'x')`),
      await ck(`INSERT INTO physio_agent_jobs (patient_id, exam_id, branch_id, kind, trigger, exam_fingerprint, revise_scope, revise_note, status, finished_at, error_code, error) VALUES (${pB}, ${eA}, ${B1}, 'revise', 'approver_request', 'x', 'amend', ' ', 'failed', now(), 'x', 'x')`),
      await ck(`UPDATE physio_agent_jobs SET saved_version = 2 WHERE id = ${jB.id}`),
      await ck(`INSERT INTO physio_plan_versions (plan_id, patient_id, version, how, reason, snapshot, snapshot_hash) VALUES (${planA}, ${pA}, 1, 'direct_edit', 'سبب', '{}'::jsonb, 'h')`),
      await ck(`INSERT INTO physio_plan_versions (plan_id, patient_id, version, how, snapshot, snapshot_hash) VALUES (${planA}, ${pA}, 9, 'direct_edit', '{}'::jsonb, 'h')`)],
      ["ck_paj_trig_kind", "ck_paj_revise", "ck_paj_scope", "ck_paj_saved", "ck_ppv_v1", "ck_ppv_reason"]);
    {
      const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(f) && !/\.test\.ts$/.test(f) ? [p] : []; });
      const hits = walk(path.resolve(process.cwd(), "server")).filter((f) => !/migrations/.test(f)).flatMap((f) => (readFileSync(f, "utf8").match(/INSERT INTO physio_plan_versions|insert\(physioPlanVersions\)/g) ?? []).map(() => path.basename(f)));
      same("ST.1 **بابٌ واحد لكتابة نسخة** (`writeVersionTx` في `versions.ts`)", hits, ["versions.ts"]);
    }
    same("C.0 الطلبُ المنتظر يُعرض في «تعديلاتٌ مقترحة» على خطّته", (await call("GET", `/api/physio/opus-plans?view=proposals`, S.sup)).json?.rows?.length, 0);

    console.log("\n── ج١. «أقصى عدد جلسات» في البروتوكول ──");
    const C1 = Number((await q(`INSERT INTO physio_protocols (code, title_ar, title_en, category, age_group, status, total_sessions, sessions_per_week) VALUES ('test-oprev-c1', 'بروتوكول ج١', 'C1', 'spine', 'adult', 'draft', 12, 3) RETURNING id`))[0].id);
    const body = (over: Record<string, unknown> = {}) => ({ code: "test-oprev-c1", titleAr: "بروتوكول ج١", titleEn: "C1", category: "spine", ageGroup: "adult", totalSessions: 12, sessionsPerWeek: 3, devices: [], references: [], ...over });
    const r1 = await call("PUT", `/api/physio/protocols/${C1}`, S.sup, body({ maxTotalSessions: 10 }));
    const r2 = await call("PUT", `/api/physio/protocols/${C1}`, S.sup, body({ maxTotalSessions: 301 }));
    const r3 = await call("PUT", `/api/physio/protocols/${C1}`, S.sup, body({ maxTotalSessions: 18 }));
    const r4 = await call("PUT", `/api/physio/protocols/${C1}`, S.sup, body({ totalSessions: 20 }));
    const r5 = await call("PUT", `/api/physio/protocols/${C1}`, S.sup, body({ totalSessions: 14 }));
    same("C.1 **أقصى العدد: دون العدد ٤٠٠ · فوق ٣٠٠ ٤٠٠ · الصحيحُ يُحفظ بسطر تدقيق · رفعُ العدد فوقه ٤٠٠ · والغائبُ يبقى**",
      [r1.status, r1.json?.error, r2.status, r3.status, r3.json?.maxTotalSessions, (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'physio_protocol' AND entity_id = $1 AND action = 'max_total_sessions'`, [String(C1)]))[0].n,
        r4.status, r4.json?.error, r5.status, (await q(`SELECT max_total_sessions FROM physio_protocols WHERE id = $1`, [C1]))[0].max_total_sessions],
      [400, "أقصى عدد الجلسات بين عدد الجلسات و300", 400, 200, 18, 1, 400, "عددُ الجلسات فوق الأقصى المكتوب — يرفعه المسؤولُ أو المشرفُ العام", 200, 18]);

    console.log("\n── هـ. إعادةُ البوّابات عند الاعتماد، والتزامن، وحذفُ الخطّة ──");
    const pD = await patient("سجاد عباس");
    await sign(pD);
    const { plan: planD0 } = await writePlan(pD, { devices: [dev("electro", { btl_model_id: "btl-4825s-electro" }), dev("tecar", { use: "adjunct" })] });
    const planD = Number(planD0.id);
    await q(`UPDATE physio_protocol_devices SET centre_use = 'not_used' WHERE protocol_id = $1 AND device_id = $2`, [P, devId.tecar]);
    const bodyD = await approveBody(planD);
    const apD1 = await call("POST", `/api/physio/plans/${planD}/approve`, S.sup, bodyD);
    const jobD = (await q(`SELECT result FROM physio_agent_jobs WHERE id = $1`, [planD0.agent_job_id]))[0];
    const bodyD2 = await approveBody(planD);
    same("V.1b **البروتوكولُ تغيّر بعد الكتابة ⟵ ٤٠٩ `proposal_changed` والاقتراحُ المصحَّح محفوظٌ بعد الردّ**، وبصمتُه جديدة",
      [apD1.status, apD1.json?.code, (jobD.result?.final?.regated?.snapshot?.devices ?? []).map((d: any) => d.deviceCode), (await planRow(planD)).status, bodyD2.proposalHash !== bodyD.proposalHash],
      [409, "proposal_changed", ["electro"], "pending", true]);
    const apD2 = await call("POST", `/api/physio/plans/${planD}/approve`, S.sup, bodyD2);
    same("V.1c والاعتمادُ ببصمته الجديدة ينجح — النسخةُ ١ بلا الجهاز الذي صار «لا يُستخدم»",
      [apD2.status, (await versionsOf(planD))[0]?.snapshot?.devices?.map((d: any) => d.deviceCode),
        (await q(`SELECT d.code FROM physio_plan_devices l JOIN devices d ON d.id = l.device_id WHERE l.plan_id = $1`, [planD])).map((r) => r.code)], [200, ["electro"], ["electro"]]);
    await q(`UPDATE physio_protocol_devices SET centre_use = 'adjunct' WHERE protocol_id = $1 AND device_id = $2`, [P, devId.tecar]);
    {
      const sn = (await call("GET", `/api/physio/plans/${planD}/versions/1`, S.sup)).json.snapshot;
      const mk = (t: string) => { const e = editFromSnapshot(sn); e.texts.homeProgramAr = t; return e; };
      const [pa, pb] = await Promise.all([mk("أ"), mk("ب")].map((e) => call("POST", `/api/physio/plans/${planD}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: e })));
      const rs = await Promise.all([[mk("أ"), pa], [mk("ب"), pb]].map(([e, p]: any) => call("POST", `/api/physio/plans/${planD}/opus-edit`, S.sup, { baseVersion: 1, edit: e, reason: "تزامن", gateHash: p.json.gateHash })));
      same("CC.1 **حفظان متزامنان على النسخة نفسِها ⟵ واحدٌ يكتب النسخة ٢ والآخر ٤٠٩ `version_conflict`**",
        [rs.map((r) => r.status).sort(), rs.map((r) => r.json?.code).filter(Boolean), (await versionsOf(planD)).length], [[200, 409], ["version_conflict"], 2]);
    }
    const dl = await deleteViaOwner(`/api/physio/plans/${planD}`, S.sup);
    const delAudit = (await q(`SELECT old_values FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'delete' ORDER BY id DESC LIMIT 1`, [planD]))[0]?.old_values;
    same("M.5 **حذفُ خطّة Bionic AI (المعتمِد، بلا جلسات) ⟵ نسخُها في صورة التدقيق، وتُحذف معها** (القادحُ يسمح حين ذهب الأب)",
      [dl.status, (JSON.parse(typeof delAudit === "string" ? delAudit : JSON.stringify(delAudit ?? {})).opusVersions ?? []).length, (await versionsOf(planD)).length], [200, 2, 0]);

    console.log("\n── و. خطّةٌ اعتُمدت قبل نظام النسخ ──");
    const pE = await patient("مريم يوسف");
    await sign(pE);
    const { plan: planE0 } = await writePlan(pE);
    const planE = Number(planE0.id);
    await call("POST", `/api/physio/plans/${planE}/approve`, S.sup, await approveBody(planE));
    {
      const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL bcm.allow_plan_version_delete = 'on'"); await c.query(`DELETE FROM physio_plan_versions WHERE plan_id = $1`, [planE]);
        await c.query(`UPDATE physio_plans SET opus_version = NULL WHERE id = $1`, [planE]); await c.query("COMMIT"); } finally { c.release(); }
    }
    const gv = (await call("GET", `/api/physio/plans/${planE}/versions`, S.tech)).json;
    same("V.5c **السجلُّ يُحسب ولا يُكتب** لخطّةٍ بلا نسخ (افتراضيّ)", [gv.virtual, gv.versions?.map((v: any) => [v.version, v.how, v.backfilled]), (await versionsOf(planE)).length],
      [true, [[1, "approval", true]], 0]);
    {
      const sn = (await call("GET", `/api/physio/plans/${planE}/versions/1`, S.sup)).json.snapshot;
      const e = editFromSnapshot(sn); e.texts.goalsAr = "هدفٌ جديد";
      const p = (await call("POST", `/api/physio/plans/${planE}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: e })).json;
      const sv = await call("POST", `/api/physio/plans/${planE}/opus-edit`, S.sup, { baseVersion: 1, edit: e, reason: "هدف", gateHash: p.gateHash });
      const vs = await versionsOf(planE);
      same("V.5 **أوّلُ كتابةٍ تكتب النسخةَ ١ (مؤرَّخة «قبل نظام النسخ») ثمّ ٢**، وسطرُ التدقيق",
        [sv.status, vs.map((v) => [v.version, v.how, v.backfilled]),
          (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action IN ('version_backfill','version_backfill_divergent')`, [planE]))[0].n],
        [200, [[1, "approval", true], [2, "direct_edit", false]], 1]);
    }

    //  FX.9 — خطّةٌ اعتُمدت قبل نظام النسخ ثمّ عُدّلت صفوفُها: النسخةُ المعروضة ٢ (محسوبة)، والتنفيذُ يكتب النسختين ثمّ يختم الجلسةَ بالثانية.
    {
      const pF = await patient("زينب علي");
      await sign(pF);
      const { plan: planF0 } = await writePlan(pF);
      const planF = Number(planF0.id);
      await call("POST", `/api/physio/plans/${planF}/approve`, S.sup, await approveBody(planF));
      const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL bcm.allow_plan_version_delete = 'on'"); await c.query(`DELETE FROM physio_plan_versions WHERE plan_id = $1`, [planF]);
        await c.query(`UPDATE physio_plans SET opus_version = NULL, total_sessions = 11 WHERE id = $1`, [planF]); await c.query("COMMIT"); } finally { c.release(); }
      await call("PUT", `/api/physio/plans/${planF}/part-assignments`, S.sup, { devices: TECH });
      const pv = (await call("GET", `/api/physio/plans/${planF}`, S.tech)).json;
      const ex1 = await call("POST", `/api/physio/plans/${planF}/sessions`, S.tech, { parts: ["devices"], items: [{ deviceId: devId.electro, done: true }], planVersion: 1 });
      const ex2 = await call("POST", `/api/physio/plans/${planF}/sessions`, S.tech, { parts: ["devices"], items: [{ deviceId: devId.electro, done: true }], planVersion: pv?.executionVersion });
      same("FX.9 **قبل نظام النسخ ومعدَّلة: المعروضُ = المُرسَل (٢)، والقديمُ ٤٠٩، والجلسةُ تُختم بالنسخة ٢ بعد كتابة النسختين**",
        [pv?.opusVersion, pv?.executionVersion, ex1.json?.code, ex2.status, ex2.json?.planVersion, (await versionsOf(planF)).map((v) => [v.version, v.backfilled]), Number((await planRow(planF)).opus_version)],
        [2, 2, "plan_version_changed", 200, 2, [[1, true], [2, true]], 2]);
    }
    //  FX.7 — «أعِده إلى Opus» بعد أن صحّحت البوّاباتُ الاقتراحَ عند الاعتماد: الأساسُ ما رآه المعتمِد (المصحَّح)، لا الأصل.
    {
      const pG = await patient("حسن كريم");
      await sign(pG);
      const { plan: planG0 } = await writePlan(pG, { devices: [dev("electro", { btl_model_id: "btl-4825s-electro" }), dev("tecar", { use: "adjunct" })] });
      const planG = Number(planG0.id);
      await q(`UPDATE physio_protocol_devices SET centre_use = 'not_used' WHERE protocol_id = $1 AND device_id = $2`, [P, devId.tecar]);
      const apG = await call("POST", `/api/physio/plans/${planG}/approve`, S.sup, await approveBody(planG));
      await call("POST", `/api/physio/plans/${planG}/opus-return`, S.sup, { note: "اجعل الجلسات عشراً" });
      resetModel(); queues.writer.push(msg([tu("submit_plan", lib({ dose: { total_sessions: 10, sessions_per_week: 6, session_minutes: 50, why_en: null } }))])); queues.reviewer.push(pass());
      await runAgentOnce({ skipReconcile: true });
      const wG = JSON.parse((calls.find((c) => c.role === "writer")?.body as any)?.messages?.[0]?.content?.[0]?.text ?? "{}");
      const rvG = ((calls.find((c) => c.role === "reviewer")?.body as any)?.messages?.[0]?.content ?? []).find((b: any) => String(b.text ?? "").includes("DIFF:\n"))?.text ?? "";
      const dG = JSON.parse(rvG.slice(rvG.indexOf("DIFF:\n") + 6) || "null");
      same("FX.7 **الإعادةُ بعد تصحيح البوّابات تقرأ المصحَّح** (`correctedByGates` بلا الجهاز المحذوف)، والفرقُ لا يذكر حذفَه ثانيةً",
        [apG.json?.code, wG.revision?.previousPlan?.correctedByGates, (wG.revision?.previousPlan?.plan?.devices ?? []).map((d: any) => d.deviceCode),
          JSON.stringify(dG ?? {}).includes("device:tecar")], ["proposal_changed", true, ["electro"], false]);
      await q(`UPDATE physio_protocol_devices SET centre_use = 'adjunct' WHERE protocol_id = $1 AND device_id = $2`, [P, devId.tecar]);
    }

    //  (الكلفة) RV.1 — **في «أعِده إلى Bionic AI» الكبيرةُ تُعيد الكاتب**: ملاحظةُ المعتمِد لم تُنفَّذ (المراجعُ يضعها «كبيرة») ⟵ جولةُ كاتبٍ ثانية،
    //  لا خطّةٌ تتجاهل الملاحظةَ تُحفظ و«لم تُحلّ» للمعتمِد.
    {
      const pM = await patient("مراد سالم");
      await sign(pM);
      const { plan: planM0 } = await writePlan(pM);
      const planM = Number(planM0.id);
      await call("POST", `/api/physio/plans/${planM}/opus-return`, S.sup, { note: "اجعلها ثلاثاً في الأسبوع" });
      resetModel();
      queues.writer.push(msg([tu("submit_plan", lib())]), msg([tu("submit_plan", lib({ dose: { total_sessions: 12, sessions_per_week: 3, session_minutes: 50, why_en: null } }))]));
      queues.reviewer.push(msg([tu("submit_review", { verdict: "revise", summary_ar: "لم تُنفَّذ الملاحظة",
        issues: [{ id: "n1", severity: "major", area: "dose", problem_en: "approver note unmet", problem_ar: "ملاحظةُ المعتمِد لم تُنفَّذ", fix_en: "3/week" }], checked: ["note"] })]), pass());
      await runAgentOnce({ skipReconcile: true });
      const jM = await lastJob(pM);
      same("RV.1 **«أعِده» والمراجعُ يقول «الملاحظةُ لم تُنفَّذ» (كبيرة) ⟵ جولةُ كاتبٍ ثانية ومراجعٌ ثانٍ**، والخطّةُ بالملاحظة، ولا «لم تُحلّ»",
        [jM.kind, jM.status, calls.filter((c) => c.role === "writer").length, calls.filter((c) => c.role === "reviewer").length, (await planRow(planM)).sessions_per_week,
          (jM.result?.unresolved?.reviewer ?? []).length], ["revise", "succeeded", 2, 2, 3, 0]);
    }

    //  §4.hg — **على النقاط الحقيقية: خطّةٌ مخزَّنة بأرقامٍ هنديّة والواجهةُ تعيدها لاتينية** (ردُّ الخادم يحوّلها): التعديلُ الذي لم يمسّ شيئاً ⟵ `no_change`
    //  بلا فرق، والإنكليزيُّ يبقى، ومراحلُ البروتوكول بأرقامها لا تمنع، وسطرٌ لم يُمسّ صار غيرَ متوفّرٍ تنبيهٌ والحفظُ يمرّ.
    {
      await q(`UPDATE physio_protocol_phases SET name_ar = 'مرحلة ١', goals = 'هدف ٢', goals_en = 'Goal 2' WHERE protocol_id = $1 AND position = 1`, [P]);
      await q(`UPDATE physio_protocol_phase_exercises SET dose_note = 'ثبات ٥ ثوانٍ', dose_note_en = 'Hold 5 s'
                WHERE phase_id = (SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND position = 1)`, [P]);
      const pH = await patient("سارة حميد");
      await sign(pH);
      const { plan: planH0 } = await writePlan(pH, { precautions_ar: "راقب الضغط ٣ مرّات", precautions_en: "Check BP 3 times", stop_rules_ar: "توقّف إذا تجاوز الألم ٧",
        stop_rules_en: "Stop if pain above 7", home_program_ar: "مشيٌ ٢٠ دقيقة", home_program_en: "Walk 20 min", goals_ar: "ألمٌ أقلّ من ٣", goals_en: "Pain below 3",
        devices: [dev("electro", { btl_model_id: "btl-4825s-electro", reason_ar: "تحفيزٌ ١٥ دقيقة" })] });
      const planH = Number(planH0.id);
      const apH = await call("POST", `/api/physio/plans/${planH}/approve`, S.sup, await approveBody(planH));
      const snH = (await call("GET", `/api/physio/plans/${planH}/versions/1`, S.sup)).json.snapshot as PlanSnapshot;
      const echo = () => JSON.parse(toEnglishDigits(JSON.stringify(editFromSnapshot(snH))));
      same("DG.0 النسخةُ ١ مخزَّنةٌ بأرقامها الهنديّة (أساسُ ما يلي)", [apH.status, snH.texts.precautionsAr, snH.phases[0].nameAr, snH.phases[0].goals, snH.phases[0].exercises[0]?.doseNote,
        /١٥/.test(snH.devices[0]?.note ?? "")], [200, "راقب الضغط ٣ مرّات", "مرحلة ١", "هدف ٢", "ثبات ٥ ثوانٍ", true]);
      const pv0 = (await call("POST", `/api/physio/plans/${planH}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: echo() })).json;
      const sv0 = await call("POST", `/api/physio/plans/${planH}/opus-edit`, S.sup, { baseVersion: 1, edit: echo(), reason: "لا شيء", gateHash: pv0.gateHash });
      same("DG.1 **التعديلُ الذي لم يمسّ شيئاً ⟵ بلا فرقٍ ولا مانع، والحفظُ ٤٠٠ `no_change`**، والإنكليزيُّ باقٍ في المرشَّح",
        [pv0.noChange, pv0.diff?.empty, pv0.blocking?.map((b: any) => b.code), sv0.json?.code,
          [pv0.snapshot?.texts?.precautionsEn, pv0.snapshot?.texts?.stopRulesEn, pv0.snapshot?.texts?.homeProgramEn, pv0.snapshot?.texts?.goalsEn, pv0.snapshot?.phases?.[0]?.goalsEn,
            pv0.snapshot?.phases?.[0]?.exercises?.[0]?.doseNoteEn, pv0.snapshot?.devices?.[0]?.noteEn !== null]],
        [true, true, [], "no_change", ["Check BP 3 times", "Stop if pain above 7", "Walk 20 min", "Pain below 3", "Goal 2", "Hold 5 s", true]]);
      await q(`UPDATE physio_device_branches SET available = false WHERE device_id = $1 AND branch_id = $2`, [devId.electro, B1]);
      const b3 = await maxOutbox();
      const eH = () => { const e = echo(); e.texts.homeProgramAr = "مشيٌ 30 دقيقة"; return e; };
      const pv1 = (await call("POST", `/api/physio/plans/${planH}/opus-edit/preview`, S.sup, { baseVersion: 1, edit: eH() })).json;
      const sv1 = await call("POST", `/api/physio/plans/${planH}/opus-edit`, S.sup, { baseVersion: 1, edit: eH(), reason: "مدّة المشي", gateHash: pv1.gateHash });
      const v2H = (await versionsOf(planH))[1]?.snapshot as PlanSnapshot | undefined;
      const obH = await outbox("physio_opus_plan_versioned", b3);
      same("DG.2 **تغييرٌ واحد وسطرُ الجهاز لم يُمسّ وصار غيرَ متوفّر ⟵ تنبيهٌ والحفظُ يمرّ**، والفرقُ والتنبيهُ يقولان البرنامجَ المنزليّ وحده، والإنكليزيُّ يسقط للمغيَّر وحده",
        [pv1.blocking?.map((b: any) => b.code), pv1.warnings?.map((w: any) => w.code), pv1.diff?.sections?.map((x: any) => x.key), sv1.status, v2H?.devices?.map((d) => d.deviceCode),
          v2H?.texts?.homeProgramEn, v2H?.texts?.precautionsEn, v2H?.texts?.precautionsAr, v2H?.phases?.[0]?.goalsEn, obH.length, /الاحتياطات|الجهاز|الأجهزة/.test(obH[0]?.text ?? "")],
        [[], ["unavailable_kept"], ["homeProgram"], 200, ["electro"], null, "Check BP 3 times", "راقب الضغط ٣ مرّات", "Goal 2", 1, false]);
      await q(`UPDATE physio_device_branches SET available = true WHERE device_id = $1 AND branch_id = $2`, [devId.electro, B1]);
      await q(`UPDATE physio_protocol_phases SET name_ar = 'مرحلة 1', goals = NULL, goals_en = NULL WHERE protocol_id = $1 AND position = 1`, [P]);
      await q(`UPDATE physio_protocol_phase_exercises SET dose_note = NULL, dose_note_en = NULL WHERE phase_id = (SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND position = 1)`, [P]);
    }

    console.log("\n── تع. «تعديل سريع» — المعتمِدُ وأخصائيُّ فرع الخطّة (§4.iw الجزء ٣) ──");
    {
      const SP = { isAdmin: false, roles: ["physio_specialist"], role: "physio_specialist", permissions: {} } as any;
      same("تع.١ **مَن يعدّل** (`canEditOpusPlan`): المعتمِدُ في أيّ فرع، والأخصائيُّ في فرع الخطّة وحده، والمنفّذُ والاستقبالُ لا",
        [canEditOpusPlan({ isAdmin: true } as any, B1, null), canEditOpusPlan({ isAdmin: false, permissions: { canSupervisePhysio: true } } as any, B1, [B2]),
          canEditOpusPlan(SP, B1, [B1]), canEditOpusPlan(SP, B1, [B2]), canEditOpusPlan(SP, B1, null), canEditOpusPlan(SP, B1, []),
          canEditOpusPlan({ isAdmin: false, roles: ["therapist"], role: "therapist", permissions: {} } as any, B1, [B1]),
          canEditOpusPlan({ isAdmin: false, roles: ["reception"], role: "reception", permissions: {} } as any, B1, [B1])],
        [true, true, true, false, false, false, false, false]);
      const d0 = { deviceCode: "electro", use: "core" as const, minutes: 15, everyDays: null, times: null, noteAr: null, btlModelId: null, program: null, fallback: [] };
      same("تع.٢ **«N جلسة» بلا حقلٍ جديد** (`withDeviceSessions`): ٧ من ١٢ ⟵ ١–٧، والخطّةُ كلُّها ⟵ لا نطاق، والبدايةُ تتقدّم لتسع العدد، والدوريُّ مرّاتُه",
        [[withDeviceSessions(d0, 7, 12).visitsFrom, withDeviceSessions(d0, 7, 12).visitsTo], [withDeviceSessions(d0, 12, 12).visitsFrom, withDeviceSessions(d0, 30, 12).visitsTo],
          [withDeviceSessions({ ...d0, visitsFrom: 10, visitsTo: 12 }, 7, 12).visitsFrom, withDeviceSessions({ ...d0, visitsFrom: 10, visitsTo: 12 }, 7, 12).visitsTo],
          withDeviceSessions({ ...d0, everyDays: 7, times: 3 }, 2, 12).times, withDeviceSessions({ ...d0, everyDays: 7, times: 3 }, 2, 12).visitsTo],
        [[1, 7], [null, null], [6, 12], 2, undefined]);
      same("تع.٣ **نطاقُ الجهاز في جسم التعديل رقمٌ صحيح** — غيرُه ٤٠٠ بنصّه (لا يُتجاهل)",
        [parsePlanEdit({ ...editFromSnapshot({ totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 50, startingPhase: 1, devices: [], phases: [], exerciseChanges: [],
          texts: {}, measuresOwn: false, measures: [], sources: [] } as any), devices: [{ ...d0, visitsFrom: 0, visitsTo: 7 }] }).ok],
        [false]);

      const pQ = await patient("قاسم حسين");
      await sign(pQ);
      const { plan: q0 } = await writePlan(pQ);
      const planQ = Number(q0.id);
      await call("POST", `/api/physio/plans/${planQ}/approve`, S.sup, await approveBody(planQ));
      const v1 = (await call("GET", `/api/physio/plans/${planQ}/versions/1`, S.sup)).json.snapshot as PlanSnapshot;
      const pageSpec = (await call("GET", `/api/physio/plans/${planQ}`, S.spec)).json;
      const pageTech = (await call("GET", `/api/physio/plans/${planQ}`, S.tech)).json;
      same("تع.٤ **صفحةُ الخطّة**: الأخصائيُّ في فرعها يعدّل ولا يطلب من Bionic AI، والمنفّذُ لا هذا ولا ذاك، والمعتمِدُ الاثنان",
        [pageSpec?.canOpusEdit, pageSpec?.canOpusAmend, pageTech?.canOpusEdit, pageTech?.canOpusAmend,
          (await call("GET", `/api/physio/plans/${planQ}`, S.sup)).json?.canOpusEdit, (await call("GET", `/api/physio/plans/${planQ}`, S.sup)).json?.canOpusAmend],
        [true, false, false, false, true, true]);

      //  الأخصائيُّ: الكهربائيُّ ٧ جلسات ١٠ دقائق — نسخةٌ جديدة باسمه، والتدقيقُ مَن ومتى، والمعتمِدُ يُنبَّه.
      const quick = () => { const e = editFromSnapshot(v1); e.devices = e.devices.map((d) => (d.deviceCode === "electro" ? { ...withDeviceSessions(d, 7, e.totalSessions), minutes: 10 } : d)); return e; };
      const b0 = await maxOutbox();
      const pvS = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec, { baseVersion: 1, edit: quick() });
      const svS = await call("POST", `/api/physio/plans/${planQ}/opus-edit`, S.spec, { baseVersion: 1, edit: quick(), reason: "تعديلٌ سريع", gateHash: pvS.json?.gateHash });
      const vs = await versionsOf(planQ);
      const v2 = vs[1]?.snapshot as PlanSnapshot | undefined;
      const el = v2?.devices.find((d) => d.deviceCode === "electro");
      const au = (await q(`SELECT user_id, user_name, created_at FROM audit_log WHERE entity_type = 'physio_plan' AND entity_id = $1 AND action = 'opus_version' ORDER BY id DESC LIMIT 1`, [planQ]))[0];
      const ob = await outbox("physio_opus_plan_versioned", b0);
      same("تع.٥ **الأخصائيُّ في فرعها يحفظ** «الكهربائيّ ٧ جلسات ١٠ دقائق»: النسخةُ ٢ باسمه، والنطاقُ ١–٧ والعددُ الفعليّ ٧، والتدقيقُ مَن ومتى، والمعتمِدُ يُنبَّه",
        [pvS.status, pvS.json?.blocking?.length, svS.status, svS.json?.version, vs.length, Number(vs[1]?.created_by), vs[1]?.how, [el?.visitsFrom, el?.visitsTo, el?.minutes],
          v2 ? draftDeviceSessions(v2, editFromSnapshot(v2)).get("electro") : null, Number(au?.user_id), Boolean(au?.created_at),
          ob.some((o: any) => (o.target_user_ids ?? []).map(Number).includes(SUP))],
        [200, 0, 200, 2, 2, SPEC, "direct_edit", [1, 7, 10], 7, SPEC, true, true]);

      const v2e = () => editFromSnapshot(v2!);
      same("تع.٦ **مَن لا يعدّل**: المنفّذُ ٤٠٣ والاستقبالُ ٤٠٣ (معاينةً وحفظاً)، والأخصائيُّ لا يطلب من Bionic AI (٤٠٣)",
        [(await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.tech, { baseVersion: 2, edit: v2e() })).json?.code,
          (await call("POST", `/api/physio/plans/${planQ}/opus-edit`, S.tech, { baseVersion: 2, edit: v2e(), reason: "x x x", gateHash: "x" })).json?.code,
          (await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.rec, { baseVersion: 2, edit: v2e() })).status,
          (await call("POST", `/api/physio/plans/${planQ}/opus-amend`, S.spec, { baseVersion: 2, request: "قلّل الجلسات" })).status],
        ["opus_edit_forbidden", "opus_edit_forbidden", 403, 403]);

      //  أخصائيُّ فرعٍ آخر: بلا إتاحة الملفّ لا يرى الخطّة؛ وبإتاحته لفرعه يراها ولا يعدّلها — فرعُ الخطّة لا فرعُ الملفّ.
      const unshared = (await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec2, { baseVersion: 2, edit: v2e() })).status;
      await q(`INSERT INTO patient_branch_access (patient_id, branch_id) VALUES ($1, $2)`, [pQ, B2]);
      const sharedPv = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec2, { baseVersion: 2, edit: v2e() });
      const sharedSv = await call("POST", `/api/physio/plans/${planQ}/opus-edit`, S.spec2, { baseVersion: 2, edit: v2e(), reason: "x x x", gateHash: "x" });
      const page2 = (await call("GET", `/api/physio/plans/${planQ}`, S.spec2)).json;
      same("تع.٧ **أخصائيُّ فرعٍ آخر** لا يعدّل ولو أُتيح له الملفّ: بلا إتاحةٍ ٤٠٤، وبها يرى الخطّة (`canOpusEdit` لا) والتعديلُ ٤٠٣",
        [unshared, page2?.canOpusEdit, sharedPv.status, sharedPv.json?.code, sharedSv.json?.code, (await versionsOf(planQ)).length],
        [404, false, 403, "opus_edit_forbidden", "opus_edit_forbidden", 2]);
      await q(`DELETE FROM patient_branch_access WHERE patient_id = $1`, [pQ]);

      //  البوّاباتُ على تعديل الأخصائيّ كتعديل المعتمِد: تمرينٌ بلا جرعة ⟵ مانعٌ مسمّى، ولا نسخة.
      const noDose = () => { const e = v2e(); e.phases = e.phases.map((p, i) => (i === 0 ? { ...p, exercises: p.exercises.map((x) => ({ ...x, sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null })) } : p)); return e; };
      const pvB = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec, { baseVersion: 2, edit: noDose() });
      const svB = await call("POST", `/api/physio/plans/${planQ}/opus-edit`, S.spec, { baseVersion: 2, edit: noDose(), reason: "تعديلٌ سريع", gateHash: pvB.json?.gateHash });
      //  وجهازٌ ممنوعٌ في الفرع (غيرُ متوفّر) يُضاف ⟵ يُردّ كذلك.
      await q(`UPDATE physio_device_branches SET available = false WHERE device_id = $1 AND branch_id = $2`, [devId.megnatik, B1]);
      const addUnavail = () => { const e = v2e(); e.devices = [...e.devices, { deviceCode: "megnatik", use: "core", minutes: 10, everyDays: null, times: null, noteAr: null, btlModelId: null, program: null, fallback: [] }]; return e; };
      const pvU = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec, { baseVersion: 2, edit: addUnavail() });
      await q(`UPDATE physio_device_branches SET available = true WHERE device_id = $1 AND branch_id = $2`, [devId.megnatik, B1]);
      same("تع.٨ **البوّاباتُ على تعديل الأخصائيّ**: تمرينٌ بلا جرعة ⟵ مانعٌ مسمّى والحفظُ ٤٠٩، وجهازٌ غيرُ متوفّرٍ في الفرع ⟵ مانع — ولا نسخةَ جديدة",
        [pvB.json?.blocking?.some((b: any) => b.code === "exercise_dose_units_missing"), svB.json?.code, (pvU.json?.blocking ?? []).length > 0, (await versionsOf(planQ)).length],
        [true, "edit_gates_blocking", true, 2]);

      //  §4.iw (المراجعة) — **مراجعةُ القيد للمعتمِد وحده** (§4.hx): الأخصائيُّ لا يرفع بإقراره بنداً «لم يُتحقَّق» — ٤٠٣ معاينةً وحفظاً، ولا نسخة؛
      //  وبلا بنود (أو قائمةٍ فارغة) يمرّ كما كان، والمعتمِدُ لا يُردّ بهذا.
      const rvT = ["exercise:1:999"];
      const pvR = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec, { baseVersion: 2, edit: { ...v2e(), constraintReviewTargets: rvT } });
      const svR = await call("POST", `/api/physio/plans/${planQ}/opus-edit`, S.spec, { baseVersion: 2, edit: { ...v2e(), constraintReviewTargets: rvT }, reason: "تعديلٌ سريع", gateHash: "x" });
      const pvE = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.spec, { baseVersion: 2, edit: { ...v2e(), constraintReviewTargets: [] } });
      const pvSup = await call("POST", `/api/physio/plans/${planQ}/opus-edit/preview`, S.sup, { baseVersion: 2, edit: { ...v2e(), constraintReviewTargets: rvT } });
      same("تع.٩ **الأخصائيُّ لا يراجع قيدَ المعاينة**: `constraintReviewTargets` ⟵ ٤٠٣ `constraint_review_approver_only` (معاينةً وحفظاً) ولا نسخة، والفارغةُ تمرّ، والمعتمِدُ يمرّ الحارسَ (وبندُه المجهول يُردّ بسببه)",
        [pvR.status, pvR.json?.code, svR.status, svR.json?.code, (await versionsOf(planQ)).length, pvE.status, pvSup.json?.code === "constraint_review_approver_only", pvSup.json?.code],
        [403, "constraint_review_approver_only", 403, "constraint_review_approver_only", 2, 200, false, "constraint_review_unknown"]);

      //  §4.iw (المراجعة) — **«N جلسة» لمساعدٍ بالتناوب تعطي N فعلاً**، والجهازُ الآخر الذي تغيّر يُسمّى (`setDeviceSessions`).
      const adj = (code: string) => ({ deviceCode: code, use: "adjunct" as const, minutes: 10, everyDays: null, times: null, noteAr: null, btlModelId: null, program: null, fallback: [] });
      const baseAB = { ...v2!, totalSessions: 12, sessionsPerWeek: 3,
        devices: [{ ...v2!.devices[0], ...adj("electro"), visitsFrom: null, visitsTo: null }, { ...v2!.devices[0], ...adj("megnatik"), visitsFrom: null, visitsTo: null }] } as PlanSnapshot;
      const eAB = editFromSnapshot(baseAB);
      const before = draftDeviceSessions(baseAB, eAB);
      const r4 = setDeviceSessions(baseAB, eAB, 0, 4);
      const after4 = r4.ok ? draftDeviceSessions(baseAB, r4.edit) : null;
      const old4 = draftDeviceSessions(baseAB, { ...eAB, devices: [withDeviceSessions(eAB.devices[0], 4, 12), eAB.devices[1]] });
      same("تع.١٠ **مساعدان بالتناوب، ١٢ × ٣: «الكهربائيّ ٤»** ⟵ يقع ٤ فعلاً (كان ٢ بالنطاق وحده)، والمغناطيسُ الذي تغيّر معه يُسمّى بعدده قبل وبعد",
        [[before.get("electro"), before.get("megnatik")], old4.get("electro"), r4.ok, after4?.get("electro"),
          r4.ok ? r4.others.map((o) => [o.key, o.before, o.after]) : null],
        [[6, 6], 2, true, 4, [["megnatik", 6, 8]]]);
      const r7 = setDeviceSessions(baseAB, eAB, 0, 7);
      const r20 = setDeviceSessions(baseAB, eAB, 0, 20);
      //  §4.jm التكملة ٣ (قولُ المالك «لاتخلي اي قيود اطلاقا … مع تنبيه بسيط»): ما لا يقع بالتناوب يصير «كلَّ جلسة» بتنبيه، وما فوق الخطّة يرفع عددَها.
      same("تع.١١ **عددٌ لا يقع بالتناوب ⟵ يقع بتنبيه لا بمنع**: ٧ من مساعدَين في ١٢ ⟵ «كلَّ جلسة» ويقع ٧؛ و٢٠ ⟵ الخطّةُ ٢٠ ويقع ٢٠",
        [r7.ok, r7.ok ? draftDeviceSessions(baseAB, r7.edit).get("electro") : null, r7.ok && /كلَّ جلسة/.test(r7.warningAr ?? ""),
          r20.ok, r20.ok ? r20.edit.totalSessions : null, r20.ok ? draftDeviceSessions(baseAB, r20.edit).get("electro") : null, r20.ok && /زاد عددُ جلسات الخطّة/.test(r20.warningAr ?? ""),
          //  مراجعةُ Codex على #934 — المغناطيسُ الذي تغيّر بالتحويل يُسمّى (قبلُه من المسوّدة الأصلية).
          r7.ok ? r7.others.map((o) => [o.key, o.before]) : null, r20.ok ? r20.others.map((o) => [o.key, o.before]) : null],
        [true, 7, true, true, 20, 20, true, [["megnatik", 6]], [["megnatik", 6]]]);

      //  §4.iw (المراجعة) — **بلا «جلسات في الأسبوع» لا جدولَ فعليّاً ⟵ لا عدد** (لا «0 جلسة»)، و«N جلسة» نطاقٌ بطوله كما كان.
      const noSpw = { ...baseAB, sessionsPerWeek: null } as PlanSnapshot;
      const schNo = planSchedule({ totalSessions: 12, sessionsPerWeek: null, sessionMinutes: 50, phases: [], devices: [{ deviceCode: "laser", nameAr: "ليزر", use: "core", minutes: 10 } as any] });
      const rNo = setDeviceSessions(noSpw, editFromSnapshot(noSpw), 0, 5);
      same("تع.١٢ **بلا تواتر**: `deviceSessionsFrom` ⟵ null لا ٠، والمسوّدةُ بلا عدد، و«٥ جلسات» ⟵ النطاقُ ١–٥",
        [deviceSessionsFrom(schNo, "laser"), draftDeviceSessions(noSpw, editFromSnapshot(noSpw)).get("electro"),
          rNo.ok ? [rNo.edit.devices[0].visitsFrom, rNo.edit.devices[0].visitsTo] : null],
        [null, null, [1, 5]]);
    }

    console.log("\n── د. حذفُ المريض كاملاً ──");
    let delErr = "";
    try { await storage.deletePatient(pA); } catch (e: any) { delErr = e.message; }
    same("M.1 **حذفُ مريضٍ له نسخٌ ووظائفُ «تعديل» وجلسات** ينجح، ولا يبقى له شيء", [delErr, (await q(`SELECT count(*)::int n FROM physio_plan_versions WHERE patient_id = $1`, [pA]))[0].n,
      (await q(`SELECT count(*)::int n FROM physio_agent_jobs WHERE patient_id = $1`, [pA]))[0].n], ["", 0, 0]);
  } catch (e) {
    check(false, `استثناءٌ في الاختبار: ${(e as Error)?.stack ?? e}`);
  } finally {
    await cleanup().catch((e) => console.error("cleanup", e));
    httpServer.close();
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
  const protos = (await q(`SELECT id FROM physio_protocols WHERE code LIKE 'test-oprev-%'`)).map((r) => Number(r.id));
  await q(`DELETE FROM physio_protocols WHERE id = ANY($1::int[])`, [protos]);
  await q(`DELETE FROM physio_exercises WHERE code LIKE 'TEST-OPREV-%'`);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = $1`, [B1]);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type LIKE 'physio_%' AND (exclude_user_id = ANY($1::int[]) OR target_user_ids && $1::int[] OR target_user_ids IS NULL)`, [IDS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[]) OR branch_id = $2`, [IDS, B1]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM patient_branch_access WHERE branch_id = $1`, [B2]);
  await q(`DELETE FROM supervisor_action_requests WHERE branch_id = ANY($1::int[])`, [[B1, B2]]);
  await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [[B1, B2]]);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
