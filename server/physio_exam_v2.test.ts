// «معاينةُ العلاج الطبيعي الإلزامية `BC-PT-02` واعتمادُ العلامة الحمراء» (§4.gz — قرارُ المالك ٢٠٢٦-١١-٢٧، ترحيل ١٩٨).
// `npm run test:physio-exam-v2` — القواعدُ الصرفة، ثمّ النقاطُ الحقيقية على Postgres محلّي: التوقيعُ الإلزاميّ والتنقيحُ القديم،
// والعلامةُ الحمراء (مَن يطلب ومَن يقرّر والملاحظتان والمرفوض والاعتمادُ في الخطوة نفسِها)، وبوّابةُ الوكيل، والحذفُ والدمج، وسطورُ التدقيق.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-exam-v2-test-secret";

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { emptyInitialAssessment, readStoredAssessment, PT_FORM_CODE } from "@shared/physio_initial_assessment";
import {
  agentGateFor, emptyExamV2, emptyExamV3, examV2AgeConflict, examV2EnglishText, examV2Missing, forbiddenDevices, moduleFieldsOf, newestOtherExamReview, parseExamV2, PT_FORM_CODE_V2,
  redFlagQuestionsFor, redFlagsOf, V2_CORE_FIELDS, V2_MODULES, V2_RED_FLAGS, examV2Ctx, fieldApplies, type PhysioExamV2, type RedFlagReviewSummary,
  initialHideFor, pickV1, upgradeV1ToV3, canBeUnknown, examUnknownSet, examPrecautions, EXAM_UNKNOWN_VALUE, isNeverAskable,
} from "@shared/physio_exam_v2";
import { validateAnswers } from "@shared/physio_agent";
import { eligibleStaffEvents, REQUESTER_REPLY_EVENTS } from "@shared/staff_notifications";
import { examAgentGate } from "./physio_exam_reviews/store";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import {
  answerFollowUps, coreFieldsFor, examAskableFields, examCautionInputsMissing, examGateInputsMissing, examGroupConfirmed, examMustAskBeforePlan,
  examV2SummaryAr, GATE_INPUTS, HIGH_INTENSITY_PROTOCOLS, isNotRecordedReason, redFlagQuestionsOfExam, UNKNOWN_ONSET_REASON, V3_REQUIRED_CORE, type V2Value,
  onsetTextConflict, textStatesOnset, SHEET_UNKNOWN, SHEET_UNKNOWN_WORST, baseRulesCallsForTests, sheetUnknownKeys, exclusiveCodes, V2_ANTICOAG, V2_IMPLANTS, V2_BONE, V2_METAL_TYPES, type V2Values,
  examV2MissingToSign, redFlagsUnknownOf, sheetUnknownFreeSet, V2_SKIN, redFlagUnknownBlocksPlan,
} from "@shared/physio_exam_v2";
import { fastPathEligibility } from "@shared/physio_fast_path";
import { asSelect } from "../client/src/components/physio/ExamFields";
import { otherGroupTextConflicts, textSafetyHitsOf } from "@shared/physio_exam_text_safety";
import { readFileSync } from "fs";
import { db } from "./db";
import { newestV2ExamId } from "./physio_agent/context";
import { suggestPlan } from "./physio_plans/suggest";
import { setExamPatchRaceHookForTests } from "./medical/routes";
import { reviseExam } from "./medical/store";
import { prepareAssessmentForCreate, prepareAssessmentForRevise } from "./medical/physio_assessment_input";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 7037;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-معاينة-إلزامية";
const B1 = 9901, B2 = 9902;
const SPEC = 9911, SUP = 9912, ADMIN = 9913, THER = 9914, SPEC2 = 9915;
const IDS = [SPEC, SUP, ADMIN, THER, SPEC2];
const TODAY = "2026-11-27";

const q = (t: string, p: any[] = []) => pool.query(t, p);
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");
const fd = (a: unknown, today = TODAY) => forbiddenDevices(a, { today }).map((d) => d.deviceCode);

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).rows.map((r) => Number(r.id));
  //  (الحذفُ نفسُه يُختبر في و.٢ — هنا تنظيفٌ لا يسقط إن عُطّل الكاسكيد في المراجعة العكسية.)
  await q(`DELETE FROM physio_exam_red_flag_reviews WHERE patient_id = ANY($1::int[])`, [pts]);
  for (const id of pts) await storage.deletePatient(id);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type LIKE 'physio_exam_red_flag_%' AND (exclude_user_id = ANY($1::int[]) OR target_user_ids && $1::int[])`, [IDS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [[B1, B2]]);
}

async function main() {
  // ══ ق. القواعدُ الصرفة ══
  console.log("\n── ق. القواعد ──");
  const empty = parseExamV2(emptyExamV2(), { today: TODAY, diagnosis: "" });
  check(empty.ok && empty.missing.includes("diagnosis") && empty.missing.includes("core.group") && empty.missing.includes("sensation")
    && empty.missing.filter((k) => k.startsWith("redFlags.")).length === 8,
    "ق.١ **الفارغةُ تُقبل شكلاً وكلُّ إلزاميّها ناقص**: التشخيصُ والمجموعةُ والإحساسُ والعلاماتُ العامّةُ الثماني", JSON.stringify(empty));
  const full = parseExamV2(completeExamV2(), { today: TODAY, diagnosis: "ألم أسفل الظهر" });
  same("ق.٢ والكاملةُ بلا ناقص — ورمزُها وإصدارُها", [full.ok, full.ok ? full.missing : null, full.ok ? full.value.form : null, full.ok ? full.value.version : null],
    [true, [], PT_FORM_CODE_V2, 2]);
  const missOf = (a: PhysioExamV2) => { const r = parseExamV2(a, { today: TODAY, diagnosis: "د" }); return r.ok ? r.missing : [`ERR:${r.error}`]; };
  same("ق.٣ **الحملُ للأنثى في سنّ الإنجاب وحدها**: رجل ⟵ لا يُسأل، وامرأةٌ في الثلاثين ⟵ الحملُ والإرضاع، وفي الستّين ⟵ لا",
    [missOf(completeExamV2()).filter((k) => /pregnan|breast/.test(k)),
      missOf(completeExamV2({ core: { sex: "female", ageYears: 30 } })).filter((k) => /pregnan|breast/.test(k)),
      missOf(completeExamV2({ core: { sex: "female", ageYears: 60 } })).filter((k) => /pregnan|breast/.test(k))],
    [[], ["core.pregnant", "core.breastfeeding"], []]);
  same("ق.٣ب وحاملٌ ⟵ شهرُ الحمل إلزاميّ",
    missOf(completeExamV2({ core: { sex: "female", ageYears: 30, pregnant: "yes", breastfeeding: "no" } })), ["core.pregnancyMonth"]);
  same("ق.٤ **سكّرُ الأساس لمريض الإنسولين وحده** — والحبوبُ تسأل عن اعتلال الأعصاب وحده",
    [missOf(completeExamV2({ core: { diabetes: "insulin" } })), missOf(completeExamV2({ core: { diabetes: "oral" } }))],
    [["core.neuropathy", "core.glucoseMgdl"], ["core.neuropathy"]]);
  same("ق.٥ **العمليةُ تفتح نوعَها وتاريخَها وتعليماتِ الجرّاح والمعدن** — وبلا عمليةٍ لا يُسأل المعدنُ في الظهر",
    [missOf(completeExamV2({ core: { surgery: "yes" } })), missOf(completeExamV2()).filter((k) => k.includes("metal"))],
    [["core.surgeryType", "core.surgeryDate", "core.surgeonInstructions", "core.metalInField"], []]);
  same("ق.٥ب والبترُ يسأل المعدنَ بلا عملية", missOf(completeExamV2({ core: { group: "amputation" }, module: {} })).includes("core.metalInField"), true);
  same("ق.٦ الرضيعُ دون السنتين ⟵ العمرُ المصحَّح إلزاميّ", missOf(completeExamV2({ core: { ageYears: 1 } })), ["core.correctedAgeMonths"]);
  same("ق.٧ **وحدةُ المجموعة**: الحالةُ إلزامية، والتضيّقُ يفتح نبضَ القدم ومسافةَ المشي",
    [missOf(completeExamV2({ module: { condition: null } })).filter((k) => k.startsWith("module.")),
      missOf(completeExamV2({ module: { condition: "stenosis" } })).filter((k) => k.startsWith("module."))],
    [["module.condition"], ["module.footPulses", "module.walkToSymptomsM"]]);
  const stripped = parseExamV2(completeExamV2({ core: { pregnant: "yes", surgeryType: "tka" }, module: { footPulses: "normal" } }), { today: TODAY, diagnosis: "د" });
  same("ق.٨ **ما لا ينطبق يُمحى ولا يُخزَّن**: حملٌ لرجل ونوعُ عمليةٍ بلا عملية ونبضُ قدمٍ لغير التضيّق",
    stripped.ok ? [stripped.value.core.pregnant, stripped.value.core.surgeryType, stripped.value.module.footPulses] : stripped.error, [null, null, null]);
  const badFac = parseExamV2(completeExamV2({ core: { fac: "9" } }), { today: TODAY });
  same("ق.٩ قيمةٌ غيرُ صالحة تُردّ وتُسمّى", badFac.ok ? null : badFac.missing, ["core.fac"]);
  const badPain = parseExamV2(completeExamV2({ core: { painNow: 9, painWorstWeek: 4 } }), { today: TODAY });
  same("ق.٩ب والألمُ الآن لا يزيد على الأسوأ في الأسبوع", badPain.ok ? null : badPain.missing, ["core.painNow"]);
  same("ق.٩ج والتاريخُ لا يكون في المستقبل", (parseExamV2(completeExamV2({ core: { onsetDate: "2099-01-01" } }), { today: TODAY }) as any).missing, ["core.onsetDate"]);
  same("ق.٩هـ **ويومٌ لا يوجد في التقويم يُردّ** (٣١ شباط و٣١ نيسان — مراجعةُ Codex على #770)، والسنةُ الكبيسة تمرّ",
    ["2025-02-31", "2025-04-31", "2024-02-29"].map((d) => (parseExamV2(completeExamV2({ core: { onsetDate: d } }), { today: TODAY }) as any).missing ?? "ERR"),
    [["core.onsetDate"], ["core.onsetDate"], []]);
  same("ق.٩د والأرقامُ العربية تُقرأ (٤٧ ⟵ 47)", (parseExamV2(completeExamV2({ core: { ageYears: "٤٧" as any } }), { today: TODAY }) as any).value?.core?.ageYears, 47);
  same("ق.١٠ **العلاماتُ العامّة ثمانٍ لكلّ مريض**، وما يخصّ المجموعة فوقها، والمقيَّدةُ بحالةٍ مع حالتها",
    [redFlagQuestionsFor("lumbar", null).filter((f) => f.groups === null).length, redFlagQuestionsFor("lumbar", null).length,
      redFlagQuestionsFor("neuro_adult", "sci").some((f) => f.key === "autonomic_dysreflexia"),
      redFlagQuestionsFor("neuro_adult", "ms").some((f) => f.key === "autonomic_dysreflexia")],
    [8, 11, true, false]);
  same("ق.١٠ب «لا جواب» علامةٌ ناقصة", missOf(completeExamV2({ redFlags: { cauda_equina: undefined as any } })), ["redFlags.cauda_equina"]);
  same("ق.١١ «نعم» بالأشدّ أوّلاً ومع كلٍّ إجراؤه",
    redFlagsOf(completeExamV2({ redFlags: { visceral: "yes", cauda_equina: "yes", infection: "yes" } })).map((h) => [h.key, h.urgency]),
    [["cauda_equina", "emergency"], ["infection", "same_day"], ["visceral", "urgent"]]);
  same("ق.١١ب ولكلّ علامةٍ مجموعاتٌ معروفة ومستوى", V2_RED_FLAGS.every((f) => (f.groups ?? []).every((g) => V2_MODULES.some((m) => m.group === g))
    && ["emergency", "same_day", "urgent", "routine"].includes(f.urgency) && f.actionAr.length > 5), true);
  same("ق.١٣ **العمرُ يطابق الملفّ حين يعبر الفرقُ حدَّ سلامة** (٢ · ١٢ · ١٨ · ٥٦) — وفرقُ سنةٍ أو فرقٌ لا يعبر حدّاً مقبول، والملفُّ غيرُ الرقميّ لا يُقارَن",
    [examV2AgeConflict(15, "46") !== null, examV2AgeConflict(60, "٣٠") !== null, examV2AgeConflict(19, "17") !== null, examV2AgeConflict(47, "46"),
      examV2AgeConflict(50, "46"), examV2AgeConflict(18, "17"), examV2AgeConflict(30, "غير معروف")],
    [true, true, true, null, null, null, null]);
  same("ق.١٢ **المجموعاتُ أربعَ عشرة وبروتوكولاتُها الأربعة والأربعون كلُّها**",
    [V2_MODULES.length, new Set(V2_MODULES.flatMap((m) => m.protocols)).size], [14, 44]);

  console.log("\n── م. مصفوفةُ الموانع الحتمية ──");
  same("م.١ منظّمُ الضربات ⟵ الكهربائيّ والمغناطيسُ والتيكارُ والموجات", fd(completeExamV2({ core: { implants: ["pacemaker"] } })), ["electro", "megnatik", "tecar", "shockwaves"]);
  same("م.٢ **الوارفارين يمنع الموجاتِ والإبر وحدهما — ولا قاعدةَ INR**، والأسبرينُ وحده لا يمنع",
    [fd(completeExamV2({ core: { anticoagulant: ["warfarin"] } })), fd(completeExamV2({ core: { anticoagulant: ["aspirin"] } }))], [["shockwaves", "needle"], []]);
  same("م.٣ الحملُ في أسفل الظهر ⟵ ومعه التحفيزُ فوق البطن والحوض",
    fd(completeExamV2({ core: { sex: "female", ageYears: 30, pregnant: "yes", pregnancyMonth: 5, breastfeeding: "no" } })),
    ["electro", "megnatik", "tecar", "traction", "shockwaves"]);
  same("م.٤ الإحساسُ الضعيف ⟵ الحرارةُ والموجات، والمعدومُ ⟵ والتحفيز",
    [fd(completeExamV2({ top: { sensation: "impaired", sensationRegions: "Left leg" } })), fd(completeExamV2({ top: { sensation: "absent", sensationRegions: "Left leg" } }))],
    [["tecar", "ultrasound", "shockwaves", "hot_pack", "wax", "infrared"], ["electro", "tecar", "ultrasound", "shockwaves", "hot_pack", "wax", "infrared"]]);
  const stroke = (fac: string, condition = "stroke") => completeExamV2({ core: { group: "neuro_adult", fac }, module: condition === "stroke"
    ? { condition, strokeType: "ischemic", doctorClearance: "yes" } : { condition, sciLevel: "T10", ais: "C", pressureUlcer: "none" } });
  same("م.٥ **الروبوتُ ممنوعٌ لمن يمشي في الجلطة وحدها** — والحبلُ الشوكيّ بقاعدة بروتوكوله (نقدُ التصميم §أ.٥)",
    [fd(stroke("4")).includes("robotik"), fd(stroke("1")).includes("robotik"), fd(stroke("4", "sci")).includes("robotik")], [true, false, false]);
  same("م.٦ المعدنُ ⟵ التيكار، والمفصلُ الصناعيّ ⟵ والأمواج",
    fd(completeExamV2({ core: { surgery: "yes", surgeryType: "tka", surgeryDate: "2026-01-01", surgeonInstructions: "yes", metalInField: "yes", metalTypes: ["joint_replacement"] } })),
    ["tecar", "ultrasound"]);
  const achilles = (tendonType: string, steroid?: string) => completeExamV2({
    core: { group: "foot_ankle", ...(steroid ? { steroidInjection: "yes", steroidInjectionDate: steroid } : { steroidInjection: "no" }) },
    module: { condition: "achilles", tendonType, priorRupture: "no" } });
  same("م.٧ الوترُ الارتكازيّ ⟵ لا موجات، وحقنةٌ قبل أسبوعين ⟵ لا موجات، وقبل شهرين تُسمح",
    [fd(achilles("insertional")), fd(achilles("midportion", "2026-11-13")), fd(achilles("midportion", "2026-09-27"))], [["shockwaves"], ["shockwaves"], []]);
  same("م.٨ **دون ١٨ سنة** ⟵ الموجاتُ والأمواجُ والليزر (صفائحُ النموّ)", fd(completeExamV2({ core: { ageYears: 15 } })), ["laser", "ultrasound", "shockwaves"]);
  //  ══ تقريرُ وكيل المتصفّح (قراراتُ المالك ٢٠٢٦-١١-٣٠) ══
  {
    const v3 = (core: Record<string, any> = {}, module: Record<string, any> = {}) => {
      const p = parseExamV2(minimalExamV3({ core, module }), { today: TODAY, diagnosis: "ألم" });
      if (!p.ok) throw new Error(p.error);
      return p.value;
    };
    same("م.٩ب **جرحٌ خارجَ المنطقة المعالَجة لا يمنع الجهاز** — داخلُها أو بلا جوابٍ يمنع كما كان، والثانيةُ القديمة كما كانت",
      [["electro", "hot_pack", "compression"].filter((d) => fd(minimalExamV3({ core: { group: "lumbar", side: "right", skin: ["ulcer"], skinLocation: "outside", skinSite: "العجز" }, module: { condition: "nonspecific" } })).includes(d)), fd(v3({ skin: ["ulcer"], skinLocation: "in_area", skinSite: "الساق" })).includes("electro"),
        fd(minimalExamV3({ core: { skin: ["ulcer"] } })).includes("electro"), fd(completeExamV2({ core: { skin: ["ulcer"] } })).includes("electro")],
      [[], true, true, true]);
    same("م.٩ج **«أين الجرح» و«موضعه» إلزاميّان مع الجرح في الثالثة** — ولا يُطلبان بلا جرح",
      [examV2Missing(v3({ skin: ["ulcer"] }), "ألم").filter((k) => k.startsWith("core.skin")), examV2Missing(v3(), "ألم").filter((k) => k.startsWith("core.skin"))],
      [["core.skinLocation", "core.skinSite"], []]);
    //  مجموعةٌ مؤكَّدة بلا ضغطٍ في أسوأ قيمها (أسفلُ الظهر) — فالضغطُ يُمنع بالجلطة وحدها.
    const cmp = (core: Record<string, any>) => fd(minimalExamV3({ core: { group: "lumbar", side: "right", ...core }, module: { condition: "nonspecific" } })).includes("compression");
    same("م.٢٨ **الجلطةُ الوريدية السابقة: الضغطُ بإذن الطبيب المشرف وحده** (جوابُ سليم ٢٠٢٦-١٢-٠١ — لا مدّةَ بالأيّام): «نعم، الإذنُ مكتوب» يفتح، و«لا» و«لم يُطلب بعد» وبلا جواب تمنع، والمجهولُ وبلا جوابٍ عن الجلطة يمنعان، و«لا يوجد» لا يمنع",
      [cmp({ vteHistory: "dvt", vteDate: "2026-09-30", vteClearance: "yes" }), cmp({ vteHistory: "pe", vteClearance: "yes", vteClearanceDate: "2026-11-01" }),
        cmp({ vteHistory: "dvt", vteClearance: "no" }), cmp({ vteHistory: "pe", vteClearance: "pending" }), cmp({ vteHistory: "dvt", vteClearance: null }),
        cmp({ vteHistory: "unknown" }), cmp({ vteHistory: null }), cmp({ vteHistory: "none" }),
        examV2Missing(v3({ vteHistory: null }), "ألم").includes("core.vteHistory")],
      [false, false, true, true, true, true, true, false, true]);
    const vteWhy = (core: Record<string, any>) => forbiddenDevices(minimalExamV3({ core: { group: "lumbar", side: "right", ...core }, module: { condition: "nonspecific" } }), { today: TODAY })
      .find((d) => d.deviceCode === "compression")?.reasonAr ?? "";
    same("م.٢٨أ **سببُ المنع يقول الإذن** — «لم يأذن» و«لم يُطلب بعد»، وبلا جوابٍ «لم يُسجَّل بعد»",
      [vteWhy({ vteHistory: "dvt", vteClearance: "no" }).includes("لم يأذن"), vteWhy({ vteHistory: "dvt", vteClearance: "pending" }).includes("لم يُطلب"),
        isNotRecordedReason(vteWhy({ vteHistory: "pe", vteClearance: null })), vteWhy({ vteHistory: "pe", vteClearance: null }).includes("إذنُ الطبيب المشرف")],
      [true, true, true, true]);
    same("م.٢٨ج **«إذنُ الطبيب المشرف» في ورقة السلامة**: إلزاميٌّ مع الخثار أو الانصمام وحدهما، ولا يُسأل عنه Bionic AI، وتاريخُه مع «نعم» وحدها ويُمحى بغيرها",
      [examV2Missing(v3({ vteHistory: "dvt" }), "ألم").includes("core.vteClearance"), examV2Missing(v3({ vteHistory: "none" }), "ألم").includes("core.vteClearance"),
        examV2Missing(v3({ vteHistory: "unknown" }), "ألم").includes("core.vteClearance"), canBeUnknown("core.vteClearance"), isNeverAskable("core.vteClearance"),
        (() => { const p = parseExamV2(v3({ vteHistory: "dvt", vteClearance: "no", vteClearanceDate: "2026-11-01" }), { today: TODAY, diagnosis: "ألم" }); return p.ok ? p.value.core.vteClearanceDate : "x"; })(),
        (() => { const p = parseExamV2(v3({ vteHistory: "none", vteClearance: "yes" }), { today: TODAY, diagnosis: "ألم" }); return p.ok ? p.value.core.vteClearance : "x"; })()],
      [true, false, false, false, true, null, null]);
    //  تقريرُ وكيل المتصفّح الأخير (قرارُ المالك ٢٠٢٦-١٢-٠١): «هل نقصُ الإحساس داخل منطقة العلاج؟».
    const sensV = (sensation: string, core: Record<string, any> = {}, rev = 4) => {
      const p = parseExamV2({ ...minimalExamV3({ core: { group: "lumbar", side: "right", ...core }, module: { condition: "nonspecific" } }), sensation, sensationRegions: sensation === "intact" ? null : "L5 الساق اليمنى", sheetRev: rev },
        { today: TODAY, diagnosis: "ألم" });
      if (!p.ok) throw new Error(p.error);
      return p.value;
    };
    const heat = (a: any) => ["hot_pack", "tecar", "ultrasound", "shockwaves"].filter((d) => fd(a).includes(d));
    same("ح.١ **نقصُ الإحساس «خارج منطقة العلاج» لا يمنع الحرارة** — و«داخلها» وبلا جواب يمنعان، والمعدومُ داخلَها يمنع التحفيز",
      [heat(sensV("impaired", { sensationInArea: "no" })), heat(sensV("impaired", { sensationInArea: "yes" })).length, heat(sensV("impaired")).length,
        fd(sensV("absent", { sensationInArea: "yes" })).includes("electro"), fd(sensV("absent", { sensationInArea: "no" })).includes("electro")],
      [[], 4, 4, true, false]);
    same("ح.٢ **السؤالُ إلزاميٌّ مع الإحساس الناقص في الإصدار ٤ وحده** — ولا يُطلب مع السليم ولا في الإصدار ٣، ويُمحى مع السليم، ولا يسأل عنه Bionic AI",
      [sensV("impaired").sheetRev, examV2Missing(sensV("impaired"), "ألم").includes("core.sensationInArea"), examV2Missing(sensV("intact"), "ألم").includes("core.sensationInArea"),
        examV2Missing(sensV("impaired", {}, 3), "ألم").includes("core.sensationInArea"), sensV("intact", { sensationInArea: "no" }).core.sensationInArea ?? null,
        isNeverAskable("core.sensationInArea")],
      [4, true, false, false, null, true]);
    const sensPre = examPrecautions(sensV("impaired", { sensationInArea: "no" }));
    same("ح.٣ **وسطرُ احتياطٍ بموضعه** لكلّ خطّة — ولا سطرَ داخلَ المنطقة",
      [sensPre.map((x) => [x.key, x.deviceCode]), sensPre[0]?.ar.includes("L5 الساق اليمنى"), examPrecautions(sensV("impaired", { sensationInArea: "yes" })).length],
      [[["sensation_outside", null]], true, 0]);
    const vtePre = examPrecautions(v3({ vteHistory: "pe", vteClearance: "yes", vteClearanceDate: "2026-11-01" }));
    same("م.٢٨د **وبالإذن سطرُ احتياطٍ على الضغط** بالإذن وتاريخه وعلاماتِ التوقّف — ولا سطرَ بلا إذن",
      [vtePre.map((x) => [x.key, x.deviceCode]), vtePre[0]?.ar.includes("2026-11-01"), vtePre[0]?.ar.includes("انصمامٌ رئويّ"), vtePre[0]?.en.includes("written clearance"),
        examPrecautions(v3({ vteHistory: "dvt", vteClearance: "pending" })).length],
      [[["vte_clearance", "compression"]], true, true, true, 0]);
    same("م.٢٨ب والثانيةُ القديمة لا تُسأل عن الجلطة ولا تمنع بها", [fd(completeExamV2()), examV2Missing(completeExamV2(), "ألم").includes("core.vteHistory")], [[], false]);
    const pre = examPrecautions(v3({ skin: ["ulcer"], skinLocation: "outside", skinSite: "العجز" }));
    const sci = examPrecautions(v3({ group: "neuro_adult", skin: ["none"] }, { condition: "sci", pressureUlcer: "2" }));
    same("م.ح **احتياطاتُ الخطّة الإلزامية**: الجرحُ خارج المنطقة بموضعه، والروبوتُ مع القرحة (سطرٌ لا منع)",
      [pre.map((x) => [x.key, x.deviceCode]), pre[0].ar.includes("العجز"), sci.map((x) => [x.key, x.deviceCode]), fd(v3({ group: "neuro_adult" }, { condition: "sci", pressureUlcer: "4" })).includes("robotik"),
        examPrecautions(completeExamV2({ core: { skin: ["ulcer"] } }))],
      [[["skin_outside", null], ["robot_wound", "robotik"]], true, [["robot_wound", "robotik"]], false, []]);
    //  «غير معروف / لم يُقَس»
    const ach = (unknownFields: string[], module: Record<string, any> = {}) => {
      const p = parseExamV2({ ...minimalExamV3({ core: { group: "foot_ankle" }, module: { condition: "achilles", ...module } }), unknownFields }, { today: TODAY, diagnosis: "ألم" });
      if (!p.ok) throw new Error(p.error);
      return p.value;
    };
    same("غ.١ **«غير معروف» يجوز لخانات Bionic AI وحدها** — لا المجموعةُ ولا حالتُها ولا ورقةُ السلامة ولا العلامات",
      [canBeUnknown("module.tendonType"), canBeUnknown("core.diabetes"), canBeUnknown("core.group"), canBeUnknown("module.condition"), canBeUnknown("core.skin"), canBeUnknown("redFlags.dvt_pe"), canBeUnknown("core.vteHistory")],
      [true, true, false, false, false, false, false]);
    const u = ach(["module.tendonType", "core.group", "core.diabetes"]);
    same("غ.٢ **يُحفظ ما يجوز ويُسقط ما لا يجوز**، ولا يُطلب ثانيةً قبل الخطّة — **والموانعُ بأسوأ القيم كما هي**",
      [u.unknownFields, examGateInputsMissing(u).includes("module.tendonType"), examCautionInputsMissing(u).includes("core.diabetes"), fd(u).includes("shockwaves"),
        examGateInputsMissing(ach([])).includes("module.tendonType")],
      [["module.tendonType", "core.diabetes"], false, false, true, true]);
    same("غ.٣ **والخانةُ التي مُلئت تُسقط «غير معروف»**", [ach(["module.tendonType"], { tendonType: "midportion" }).unknownFields, [...examUnknownSet(ach(["module.tendonType"], { tendonType: "midportion" }))]], [undefined, []]);
    const qs = [{ id: "a", textAr: "نوعُ الوتر؟", whyEn: "x", affects: "exam_field" as const, examFields: ["module.tendonType"] },
      { id: "b", textAr: "المجموعة؟", whyEn: "x", affects: "exam_field" as const, examFields: ["core.group"] }];
    const okA = validateAnswers([qs[0]], [{ id: "a", fields: { "module.tendonType": EXAM_UNKNOWN_VALUE } }]);
    const badB = validateAnswers([qs[1]], [{ id: "b", fields: { "core.group": EXAM_UNKNOWN_VALUE } }]);
    same("غ.٤ **«غير معروف» جوابٌ تامّ** — لا يُكتب قيمةً ويُسجَّل في الجولة، ولا يجوز للمجموعة",
      [okA.ok, okA.ok && okA.examPatch, okA.ok && okA.examUnknown, okA.ok && okA.answers[0].unknown, badB.ok, !badB.ok && badB.code],
      [true, null, ["module.tendonType"], ["module.tendonType"], false, "answer_fields_missing"]);
    //  مراجعةُ الفرع — سببُ المنع لخانةٍ «غير معروف»، ولا تُسأل ثانيةً، والمفروضُ بالجواب يجوز فيه «غير معروف».
    const lym = (unknownFields: string[]) => {
      const p = parseExamV2({ ...minimalExamV3({ core: { group: "lymphedema", side: "right" }, module: {} }), unknownFields }, { today: TODAY, diagnosis: "وذمة" });
      if (!p.ok) throw new Error(p.error);
      return p.value;
    };
    const lymU = lym(["module.limb", "module.abi", "module.heartFailure"]);
    const cmpWhy = forbiddenDevices(lymU, { today: TODAY }).find((d) => d.deviceCode === "compression")?.reasonAr ?? "";
    same("غ.٥ **الخانةُ «غير معروف» تمنع بأسوأ قيمها وتُسمّى بسببها** — لا سببَ الورك الخاطئ",
      [Boolean(cmpWhy), isNotRecordedReason(cmpWhy), cmpWhy.includes("غير معروف"), cmpWhy.includes("الورك"), cmpWhy.includes("قصورُ القلب")],
      [true, true, true, false, true]);
    same("غ.٦ **ولا يُسأل عنها ثانيةً** (`examAskableFields`)", examAskableFields(lymU).map((f) => f.key).filter((k) => ["module.limb", "module.abi", "module.heartFailure"].includes(k)), []);
    const okF = validateAnswers([{ id: "g", textAr: "المجموعة؟", whyEn: "x", affects: "exam_field" as const, examFields: ["core.group"] }],
      [{ id: "g", fields: { "core.group": "lymphedema", "module.abi": EXAM_UNKNOWN_VALUE, "module.limb": "leg" } }]);
    same("غ.٧ **والمفروضُ بالجواب (مؤشّرُ الكاحل) يجوز فيه «غير معروف»**", [okF.ok, okF.ok && okF.examUnknown, okF.ok && okF.examPatch], [true, ["module.abi"], { "core.group": "lymphedema", "module.limb": "leg" }]);
    //  مراجعةُ الفرع — **المعاينةُ الثالثة الموقَّعة قبل خانات الجلطة والجرح** (بلا `sheetRev`) ليست ناقصة، والضغطُ ممنوعٌ «لم يُسجَّل بعد».
    const legacy = (() => { const e = minimalExamV3({ core: { group: "lumbar", side: "right", vteHistory: null, skin: ["ulcer"] }, module: { condition: "nonspecific" } }); delete (e as any).sheetRev; return e; })();
    const legacyParsed = parseExamV2(legacy, { today: TODAY, diagnosis: "ألم" });
    const nowParsed = parseExamV2({ ...legacy, sheetRev: 2 }, { today: TODAY, diagnosis: "ألم" });
    //  جوابُ سليم (٢٠٢٦-١٢-٠١) — **الموقَّعةُ بالإصدار ٢ قبل سؤال الإذن** ليست ناقصةً به، والضغطُ ممنوعٌ «لم يُسجَّل بعد»؛ والإصدارُ ٣ يُلزمه.
    const rev2 = minimalExamV3({ core: { group: "lumbar", side: "right", vteHistory: "dvt" }, module: { condition: "nonspecific" } });
    const rev2Parsed = parseExamV2({ ...rev2, sheetRev: 2 }, { today: TODAY, diagnosis: "ألم" });
    const rev3Parsed = parseExamV2({ ...rev2, sheetRev: 3 }, { today: TODAY, diagnosis: "ألم" });
    same("ق.٣ **الإصدارُ ٢ يبقى إصدارَه وكاملاً بلا الإذن** والضغطُ «لم يُسجَّل بعد»؛ **والإصدارُ ٣ يطلبه**، وإصدارٌ مجهول يُقرأ كالأوّل",
      [rev2Parsed.ok && rev2Parsed.missing, rev2Parsed.ok && (rev2Parsed.value as any).sheetRev, isNotRecordedReason(vteWhy({ vteHistory: "dvt" })),
        rev3Parsed.ok && rev3Parsed.missing, rev3Parsed.ok && (rev3Parsed.value as any).sheetRev,
        (() => { const p = parseExamV2({ ...rev2, sheetRev: 9 }, { today: TODAY, diagnosis: "ألم" }); return p.ok ? [p.missing, (p.value as any).sheetRev ?? null] : "x"; })()],
      [[], 2, true, ["core.vteClearance"], 3, [[], null]]);
    same("ق.١ **الموقَّعةُ قبل الخانات الجديدة كاملة** (البوّابةُ تفتح) — **والموانعُ بأسوأها** (الضغطُ والجهازُ على الجلد)؛ وبالإصدار الحاليّ ناقصة",
      [legacyParsed.ok && legacyParsed.missing, legacyParsed.ok && (legacyParsed.value as any).sheetRev, agentGateFor({ assessment: legacy, diagnosis: "ألم", cancelled: false, review: null }).allowed,
        fd(legacy).includes("compression"), fd(legacy).includes("electro"), nowParsed.ok && nowParsed.missing],
      [[], undefined, true, true, true, ["core.skinLocation", "core.skinSite", "core.vteHistory"]]);
    const signNew = prepareAssessmentForCreate("physiotherapy", { assessment: legacy, diagnosis: "ألم" });
    const reviseKeep = prepareAssessmentForRevise("physiotherapy", { diagnosis: "ألم" }, legacy);
    const reviseForm = prepareAssessmentForRevise("physiotherapy", { assessment: legacy, diagnosis: "ألم" }, legacy);
    same("ق.٢ **الخادمُ يختم الإصدارَ الحاليّ في التوقيع وفي التنقيح من الاستمارة** (فتلزم الخاناتُ الجديدة)، والتنقيحُ بلا استمارةٍ يُبقيها كاملة",
      [!signNew.ok && signNew.missing, reviseKeep.ok, !reviseForm.ok && reviseForm.missing,
        (prepareAssessmentForCreate("physiotherapy", { assessment: { ...minimalExamV3({ core: { group: "lumbar", side: "right" }, module: { condition: "nonspecific" } }), sheetRev: undefined }, diagnosis: "ألم" }) as any).value?.sheetRev],
      [["core.skinLocation", "core.skinSite", "core.vteHistory"], true, ["core.skinLocation", "core.skinSite", "core.vteHistory"], 5]);
  }
  same("م.٩ الصرعُ غيرُ المضبوط ⟵ التحفيز، والمضبوطُ لا", [fd(completeExamV2({ core: { epilepsy: "uncontrolled" } })), fd(completeExamV2({ core: { epilepsy: "controlled" } }))], [["electro"], []]);
  const ms = completeExamV2({ core: { group: "neuro_adult" }, module: { condition: "ms", edss: 4.5, heatSensitive: "yes" } });
  same("م.١٠ التصلّبُ اللويحيّ مع الحرارة ⟵ أجهزةُ الحرارة", fd(ms), ["tecar", "ultrasound", "hot_pack", "wax", "infrared"]);
  const cuff = (surgeryDate: string) => completeExamV2({ core: { group: "shoulder", surgery: "yes", surgeryType: "rotator_cuff", surgeryDate, surgeonInstructions: "yes", metalInField: "no", steroidInjection: "no" },
    module: { condition: "cuff_repair", passiveErAffected: 30, passiveErOther: 80, activeElevation: 90, nightPain: 3, tearSize: "medium", subscapRepair: "no" } });
  same("م.١١ إصلاحُ الكفّة قبل الأسبوع ١٢ ⟵ لا موجات، وبعده تُسمح", [fd(cuff("2026-10-01")), fd(cuff("2026-06-01"))], [["shockwaves"], []]);
  same("م.١٣ **وأيُّ جهازٍ مزروع يمنع الموجاتِ الصادمة** (CONTRA ترحيل ١٣١: «a pacemaker or implanted device») — لا المنظّمُ والمزيلُ وحدهما",
    [fd(completeExamV2({ core: { implants: ["dbs"] } })), fd(completeExamV2({ core: { implants: ["spinal_stim"] } })), fd(completeExamV2({ core: { implants: ["other"], implantsOther: "مضخّة" } }))],
    [["electro", "megnatik", "tecar", "ultrasound", "shockwaves"], ["megnatik", "shockwaves"], ["shockwaves"]]);
  const heel = (steroidDate: string) => completeExamV2({ core: { group: "foot_ankle", steroidInjection: "yes", steroidInjectionDate: steroidDate }, module: { condition: "plantar_heel" } });
  same("م.١٤ **وموضعُ حقنة الكورتيزون بلا مهلةٍ مكتوبة لحالته يمنع الموجات** (CONTRA ١٣١: «a site of corticosteroid injection») — ولو قبل سنة",
    [fd(heel("2026-11-20")), fd(heel("2025-11-01"))], [["shockwaves"], ["shockwaves"]]);
  same("م.١٢ والنظيفُ بلا مانع، ولكلّ ممنوعٍ سببُه بالعربية",
    [fd(completeExamV2()), forbiddenDevices(completeExamV2({ core: { implants: ["dbs"] } }), { today: TODAY }).every((d) => /[؀-ۿ]/.test(d.reasonAr))], [[], true]);

  console.log("\n── ك. البوّابةُ والنصّ والقراءة ──");
  const okA = completeExamV2();
  //  §4.iv — العلامةُ الطارئة لا تفتح البوّابةَ باعتماد (إحالةٌ لا خطّة — ط.١ وما بعده)، فمسارُ الاعتماد هنا بعلامةٍ في اليوم نفسه (العدوى).
  const flagged = completeExamV2({ redFlags: { infection: "yes" } });
  const appr: RedFlagReviewSummary = { id: 1, status: "approved", flags: [{ key: "infection", questionAr: "", actionAr: "", urgency: "same_day" }], examinerNote: "x", decisionNote: "بلا شدّ", requestedById: null, requestedByName: null, requestedAt: null, decidedByName: null, decidedAt: null };
  same("ك.١ **بوّابةُ الوكيل**: كاملةٌ بلا علامة ⟵ مسموح · بعلامةٍ بلا طلب ⟵ لا · معتمَدةٌ تغطّيها ⟵ مسموح · مرفوضة ⟵ لا · تغيّرت ⟵ لا · الأولى ⟵ لا · ملغاة ⟵ لا",
    [agentGateFor({ assessment: okA, diagnosis: "د", cancelled: false, review: null }).code,
      agentGateFor({ assessment: flagged, diagnosis: "د", cancelled: false, review: null }).code,
      agentGateFor({ assessment: flagged, diagnosis: "د", cancelled: false, review: appr }).allowed,
      agentGateFor({ assessment: flagged, diagnosis: "د", cancelled: false, review: { ...appr, status: "rejected" } }).code,
      agentGateFor({ assessment: completeExamV2({ redFlags: { infection: "yes", cancer_suspicion: "yes" } }), diagnosis: "د", cancelled: false, review: appr }).code,
      agentGateFor({ assessment: emptyInitialAssessment(), diagnosis: "د", cancelled: false, review: null }).code,
      agentGateFor({ assessment: okA, diagnosis: "د", cancelled: true, review: null }).code,
      agentGateFor({ assessment: okA, diagnosis: "", cancelled: false, review: null }).code],
    ["clear", "red_flag_unreviewed", true, "red_flag_rejected", "red_flag_changed", "not_v2", "exam_cancelled", "incomplete"]);
  same("ك.١ب **المعلَّقُ والمرفوضُ يوقفانها ولو مُحيت العلامات بتنقيح** (مراجعةُ المرحلة الأولى) — والمعتمَدُ ثمّ المحوُ يفتحها",
    [agentGateFor({ assessment: okA, diagnosis: "د", cancelled: false, review: { ...appr, status: "pending", decisionNote: null } }).code,
      agentGateFor({ assessment: okA, diagnosis: "د", cancelled: false, review: { ...appr, status: "rejected" } }).code,
      agentGateFor({ assessment: okA, diagnosis: "د", cancelled: false, review: appr }).code],
    ["red_flag_pending", "red_flag_rejected", "clear"]);
  const rv = (id: number, status: RedFlagReviewSummary["status"]): RedFlagReviewSummary => ({ ...appr, id, status });
  same("ك.١ج **وعلى مستوى المريض**: الأحدثُ معلَّقاً أو مرفوضاً على معاينةٍ أخرى يوقف معاينةً نظيفة، والأحدثُ معتمَداً أو على المعاينة نفسِها لا",
    [newestOtherExamReview(new Map([[10, rv(5, "rejected")]]), 11), newestOtherExamReview(new Map([[10, rv(5, "rejected")], [11, rv(7, "approved")]]), 11),
      newestOtherExamReview(new Map([[10, rv(8, "approved")]]), 11), newestOtherExamReview(new Map([[11, rv(9, "pending")]]), 11),
      agentGateFor({ assessment: okA, diagnosis: "د", cancelled: false, review: null, otherExamReview: { examId: 10, status: "rejected" } }).code],
    [{ examId: 10, status: "rejected" }, null, null, null, "red_flag_other_exam"]);
  const rich = completeExamV2({ core: { surgery: "yes", surgeryType: "spine", surgeryDate: "2025-01-01", surgeonInstructions: "yes", metalInField: "yes", metalTypes: ["spinal_fixation"] } });
  const text = examV2EnglishText(rich, { today: TODAY });
  const ctx = examV2Ctx(rich);
  const absent = [...V2_CORE_FIELDS.filter((f) => fieldApplies(f, ctx)).map((f) => f.en), ...moduleFieldsOf("lumbar").filter((f) => fieldApplies(f, ctx)).map((f) => f.en),
    ...redFlagQuestionsFor("lumbar", "nonspecific").map((f) => f.key)].filter((label) => !text.includes(label));
  same("ك.٢ **النصُّ الإنجليزيّ للوكيل فيه كلُّ خانةٍ ظاهرة** (النواةُ ووحدةُ المجموعة والعلاماتُ بأجوبتها) والموانعُ والأقسامُ المُعادة",
    [absent, text.includes("Deterministic contraindications"), text.includes("Sensation: Intact"), /Derived acuity: Chronic/.test(text)], [[], true, true, true]);
  same("ك.٣ **`readStoredAssessment` يقرأ الاستمارتين**", [readStoredAssessment(okA)?.form, readStoredAssessment(emptyInitialAssessment())?.form, readStoredAssessment({ form: "X" })],
    [PT_FORM_CODE_V2, PT_FORM_CODE, null]);
  same("ك.٤ **تنبيهُ العلامة الحمراء للمعتمِد، وقرارُها لكاتب المعاينة** — والقرارُ ردٌّ يصل طالبه",
    [eligibleStaffEvents({ role: "branch_manager", canSupervisePhysio: true }).filter((k) => k.startsWith("physio_exam_red_flag")),
      eligibleStaffEvents({ role: "physio_specialist" }).filter((k) => k.startsWith("physio_exam_red_flag")),
      eligibleStaffEvents({ role: "therapist" }).filter((k) => k.startsWith("physio_exam_red_flag")),
      REQUESTER_REPLY_EVENTS.includes("physio_exam_red_flag_decided")],
    [["physio_exam_red_flag_pending", "physio_exam_red_flag_decided"], ["physio_exam_red_flag_decided"], [], true]);


  // ══ ث. الإصدارُ الثالث — «تشخيصٌ حرّ + ورقةُ سلامةٍ قصيرة» (§4.hd) ══
  console.log("\n── ث. الإصدارُ الثالث: القواعد ──");
  const p3x = (a: PhysioExamV2, dx = "ألمٌ في الكعب منذ شهرين") => parseExamV2(a, { today: TODAY, diagnosis: dx });
  const m3 = p3x(minimalExamV3());
  same("ث.١ **التشخيصُ الحرّ وورقةُ السلامة والعلاماتُ «لا» تكفي** — الإصدارُ ٣ ولا مجموعةَ ولا خانةً اختيارية",
    [m3.ok, m3.ok ? m3.missing : null, m3.ok ? m3.value.version : null, m3.ok ? m3.value.core.group : "?", m3.ok ? m3.value.core.weightKg : "?"], [true, [], 3, null, null]);
  const miss3 = (a: PhysioExamV2, dx?: string) => { const r = p3x(a, dx); return r.ok ? r.missing : [`ERR:${r.error}`]; };
  same("ث.٢ **ورقةُ السلامة إلزامية**: المعدنُ والحقنةُ يُسألان بلا مجموعة، والإحساس — بمفاتيحها",
    miss3(minimalExamV3({ core: { metalInField: null, steroidInjection: null }, top: { sensation: null } as any })), ["sensation", "core.metalInField", "core.steroidInjection"]);
  same("ث.٢ب وأبناؤها المشروطون (المعدنُ ⟵ نوعُه، والحقنةُ ⟵ تاريخُها، والورمُ ⟵ موضعُه، والأنثى في سنّ الإنجاب ⟵ الحمل)",
    miss3(minimalExamV3({ core: { metalInField: "yes", steroidInjection: "yes", cancer: "past", sex: "female", ageYears: 30 } })),
    ["core.metalTypes", "core.pregnant", "core.cancerInField", "core.steroidInjectionDate"]);
  same("ث.٣ **والتشخيصُ نصّاً إلزاميّ**", miss3(minimalExamV3(), " "), ["diagnosis"]);
  //  §4.hd (المراجعة) — كانت الأربعون كلُّها إلزامية فكانت «لا شيء ممّا يلي» تكتب «لا» لما لم يُرَ. صارت: العامّةُ دائماً، وعلاماتُ المجموعة حين تُعرف.
  const generalFlags = V2_RED_FLAGS.filter((f) => f.groups === null).length;
  const noFlags = (over: Parameters<typeof minimalExamV3>[0] = {}) => { const a = minimalExamV3(over); a.redFlags = {}; return a; };
  same("ث.٤ **العلاماتُ الإلزامية في الثالثة: العامّةُ الثماني بلا مجموعة، وعلاماتُ المجموعة معها حين تُختار** — وعلامةُ القدم في مريض الظهر اختيارية",
    [redFlagQuestionsOfExam(minimalExamV3()).length, miss3(noFlags()).length, miss3(minimalExamV3({ core: { group: "lumbar" }, redFlags: { quinolones: undefined as any } })),
      miss3(minimalExamV3({ core: { group: "lumbar" }, redFlags: { visceral: undefined as any } }))],
    [generalFlags, generalFlags, [], ["redFlags.visceral"]]);
  const fd3 = (a: PhysioExamV2) => forbiddenDevices(a, { today: TODAY });
  const ws = fd3(minimalExamV3());
  same("ث.٥ **المجهولُ أسوأُ قيمه**: بلا مجموعة ⟵ الشدُّ والروبوتُ والموجاتُ ممنوعةٌ «لم يُسجَّل بعد»",
    ["traction", "robotik", "shockwaves"].map((d) => isNotRecordedReason(ws.find((x) => x.deviceCode === d)?.reasonAr ?? "")), [true, true, true]);
  const pm = fd3(minimalExamV3({ core: { implants: ["pacemaker"] } }));
  same("ث.٥ب والمنظّمُ يمنع بسببه المسجَّل (لا «لم يُسجَّل»)",
    ["electro", "megnatik", "tecar"].map((d) => /منظّمُ ضربات/.test(pm.find((x) => x.deviceCode === d)?.reasonAr ?? "")), [true, true, true]);
  const ach = (mod: Record<string, V2Value>) => fd3(minimalExamV3({ core: { group: "foot_ankle" }, module: { condition: "achilles", ...mod } }));
  same("ث.٦ **التأكيدُ يقصّر القائمة**: عرقوبٌ لم يُسجَّل نوعُه ⟵ الموجاتُ «لم يُسجَّل»، ومنتصفُ الوتر بلا تمزّق ⟵ تُباح، والارتكازيّ ⟵ يمنعها بسببه",
    [ach({}).find((x) => x.deviceCode === "shockwaves")?.reasonAr.startsWith("لم يُسجَّل بعد: نوعُ الاعتلال"),
      ach({ tendonType: "midportion", priorRupture: "no" }).some((x) => x.deviceCode === "shockwaves"),
      ach({ tendonType: "insertional", priorRupture: "no" }).find((x) => x.deviceCode === "shockwaves")?.reasonAr],
    [true, false, "اعتلالٌ ارتكازيّ في وتر العرقوب"]);
  same("ث.٦ب **والجلطةُ بلا مستوى مشي ⟵ الروبوتُ ممنوع حتى يُسجَّل**، وFAC ٠ يبيحه",
    [fd3(minimalExamV3({ core: { group: "neuro_adult" }, module: { condition: "stroke" } })).some((x) => x.deviceCode === "robotik"),
      fd3(minimalExamV3({ core: { group: "neuro_adult", fac: "0" }, module: { condition: "stroke" } })).some((x) => x.deviceCode === "robotik")], [true, false]);
  // ث.٧ — اختبارُ الخاصّية: لكلّ مجموعةٍ وحالة، كلُّ خانةٍ ليست في ورقة السلامة ولا مدخلاً لبوّابة نطاقها لا تغيّر الموانع أيّاً كانت قيمتُها.
  const violations: string[] = [];
  const scopes = V2_MODULES.flatMap((m) => (m.conditions?.length ? m.conditions.map((c) => ({ g: m.group, c: c.code as string | null })) : [{ g: m.group, c: null as string | null }]));
  scopes.push({ g: "other", c: null });
  const sampleValues = (f: { kind: string; options?: readonly { code: string }[]; min?: number; max?: number }): V2Value[] => {
    if (f.kind === "choice" || f.kind === "yesno") return (f.options ?? []).map((o) => o.code);
    if (f.kind === "multi") return (f.options ?? []).map((o) => [o.code]);
    if (f.kind === "int" || f.kind === "num") return [f.min ?? 0, f.max ?? 100];
    if (f.kind === "date") return [TODAY, "2025-01-01"];
    return ["x"];
  };
  for (const sc of scopes) {
    const gate = GATE_INPUTS.filter((gi) => (gi.scope.group === undefined || gi.scope.group === sc.g) && (gi.scope.condition === undefined || gi.scope.condition === sc.c));
    const best: Record<string, V2Value> = Object.fromEntries(gate.map((gi) => [gi.key, gi.best]));
    const mk = (extra: Record<string, V2Value>) => {
      const core: Record<string, V2Value> = { group: sc.g, side: "right" };
      const mod: Record<string, V2Value> = sc.c ? { condition: sc.c } : {};
      for (const [k, v] of Object.entries({ ...best, ...extra })) { const [p, kk] = k.split("."); (p === "core" ? core : mod)[kk] = v; }
      //  بالتطبيع كما يُخزَّن (ما لا ينطبق يُمحى) — فالخاصّيةُ على ما يصل القواعدَ فعلاً.
      const r = parseExamV2(minimalExamV3({ core, module: mod }), { today: TODAY, diagnosis: "د" });
      return r.ok ? r.value : minimalExamV3({ core, module: mod });
    };
    const base = JSON.stringify(fd3(mk({})).map((x) => x.deviceCode));
    const fields = [...V2_CORE_FIELDS.map((f) => ({ key: `core.${f.key}`, f })), ...moduleFieldsOf(sc.g).filter((f) => f.key !== "condition").map((f) => ({ key: `module.${f.key}`, f }))];
    for (const { key, f } of fields) {
      const k = key.split(".")[1];
      if ((key.startsWith("core.") && (V3_REQUIRED_CORE.has(k) || k === "group")) || gate.some((gi) => gi.key === key)) continue;
      for (const v of sampleValues(f)) {
        const got = JSON.stringify(fd3(mk({ [key]: v })).map((x) => x.deviceCode));
        if (got !== base) { violations.push(`${sc.g}/${sc.c}: ${key}=${JSON.stringify(v)}`); break; }
      }
    }
  }
  same("ث.٧ **خاصّية**: لا خانةَ اختيارية تغيّر الموانعَ — كلُّ ما تقرؤه القواعدُ في ورقة السلامة أو مدخلٌ لبوّابة نطاقه", violations, []);
  const v2c = parseExamV2(completeExamV2(), { today: TODAY, diagnosis: "د" });
  same("ث.٨ **الثانيةُ كما كانت**: الكاملةُ إصدارُها ٢ وعلاماتُها بمجموعتها، وبلا مجموعةٍ ناقصة",
    [v2c.ok && v2c.value.version, redFlagQuestionsOfExam(completeExamV2()).length < V2_RED_FLAGS.length, miss3(completeExamV2({ core: { group: null } })).includes("core.group")], [2, true, true]);
  same("ث.٨ب وفي الثانية لا «لم يُسجَّل» ولا «غير ذلك»",
    [fd3(completeExamV2()).some((x) => isNotRecordedReason(x.reasonAr)), parseExamV2(completeExamV2({ core: { group: "other" } }), { today: TODAY }).ok], [false, false]);
  const t3 = examV2EnglishText(m3.ok ? m3.value : minimalExamV3(), { today: TODAY });
  same("ث.١١ **النصُّ الإنجليزيّ يقول «NOT RECORDED»** لكلّ ما يُسأل، و«المجموعةُ غيرُ مؤكَّدة»، والسطرُ العربيّ يبدأ بالتشخيص",
    [/Diagnosis group: NOT CONFIRMED/.test(t3), /Diabetes: NOT RECORDED/.test(t3), /Fasting now \(Ramadan or other\): NOT RECORDED/.test(t3), /v3 \(free-text diagnosis/.test(t3),
      examV2SummaryAr(minimalExamV3(), { diagnosis: "ألمٌ في الكعب" }).startsWith("ألمٌ في الكعب")], [true, true, true, true, true]);
  //  تقريرُ وكيل المتصفّح — «الجهةُ المصابة» سألها Bionic AI للركبة وهي مطويّةٌ في «تفاصيل اختيارية»: تُعرض بجانب المجموعة لكلّ مجموعة طرف،
  //  والقفزُ إلى خانةٍ في قسمٍ مطويّ يفتحه. والقاعدةُ المشتركة كما هي (الجهةُ تُسأل للركبة لأنّها تنطبق).
  {
    const v3src = readFileSync(new URL("../client/src/components/physio/ExamV3Form.tsx", import.meta.url), "utf8");
    const dlg = readFileSync(new URL("../client/src/components/medical/NewExamDialog.tsx", import.meta.url), "utf8");
    //  §4.in نقل القفزَ إلى `client/src/lib/exam_missing.ts` (`openFolds` في `revealElement`) والنافذةُ تستورد `focusExamField` منه.
    const jump = readFileSync(new URL("../client/src/lib/exam_missing.ts", import.meta.url), "utf8");
    const knee = minimalExamV3({ core: { group: "hip_knee", side: null, diabetes: "no", fasting: "no" } });
    same("ث.٢٠ب **الجهةُ بجانب المجموعة** لكلّ مجموعةٍ غير «غير ذلك» (`sideBesideGroup`)، والقفزُ يفتح المطويّ، وهي تُسأل للركبة",
      [/sideBesideGroup = Boolean\(ctx\.group && ctx\.group !== V3_OTHER_GROUP\)/.test(v3src), /\{sideBesideGroup && /.test(v3src),
        /el\.parentElement\?\.closest\("details"\)/.test(jump) && /export async function revealElement[\s\S]{0,120}openFolds\(el\)/.test(jump)
          && /export async function focusExamField[\s\S]*?await revealElement\(el\)/.test(jump) && /\bfocusExamField\b[^;]*from "@\/lib\/exam_missing"/.test(dlg),
        examAskableFields(knee).some((f) => f.key === "core.side")], [true, true, true, true]);
  }
  const src = readFileSync(new URL("../shared/physio_exam_v2.ts", import.meta.url), "utf8");
  same("ث.١٣ **لا يقرأ `.version` في الاستمارة غيرُ `examRuleset`**", (src.match(/\.version\b/g) ?? []).length, 1);
  same("ث.١٥ **ما يُسأل قبل الخطّة**: المجموعةُ وحالتُها والسكّريُّ والصيام — ثمّ بعد تأكيد العرقوب مدخلاتُه",
    [examMustAskBeforePlan(minimalExamV3()), examMustAskBeforePlan(minimalExamV3({ core: { group: "foot_ankle", diabetes: "no", fasting: "no" }, module: { condition: "achilles" } }))],
    [["core.group", "module.condition", "core.diabetes", "core.fasting"], ["module.tendonType", "module.priorRupture"]]);
  const ask = examAskableFields(minimalExamV3()).map((f) => f.key);
  same("ث.١٦ **ما يجوز السؤالُ عنه**: المجموعةُ والحالةُ والاختياريّ — لا ورقةَ السلامة ولا الجنسَ والعمرَ ولا العلامات، **ولا خانةَ وحدةٍ قبل المجموعة**",
    [ask.includes("core.group"), ask.includes("module.condition"), ask.includes("module.tendonType"), ask.includes("core.diabetes"),
      ask.some((k) => k === "core.sex" || k === "core.ageYears" || k === "core.metalInField" || k.startsWith("redFlags.")),
      ask.filter((k) => k.startsWith("module.") && k !== "module.condition")], [true, true, false, true, false, []]);
  //  تقريرُ وكيل المتصفّح (الإعادة ٢): مسوّدةُ خشونة ركبة بلا مجموعةٍ بعد سُئلت «الصلاة على الأرض» (`module.floorPrayer` — وحدةُ الاستبدال وحدها)،
  //  فرُدّ جوابُها «غير معروف». الآن: لا تُعرض قبل المجموعة، ولا في الركبة بعدها، وتُعرض لاستبدال الركبة.
  {
    const askOf = (a: unknown) => examAskableFields(a).map((f) => f.key);
    same("ث.١٦ب **«الصلاة على الأرض» لا تُسأل قبل المجموعة ولا لخشونة الركبة، وتُسأل لاستبدال الركبة**",
      [askOf(minimalExamV3({ core: { diabetes: "no", fasting: "no" } })).includes("module.floorPrayer"),
        askOf(minimalExamV3({ core: { group: "hip_knee", diabetes: "no", fasting: "no" } })).includes("module.floorPrayer"),
        askOf(minimalExamV3({ core: { group: "hip_knee", diabetes: "no", fasting: "no" }, module: { condition: "knee_oa" } })).includes("module.floorPrayer"),
        askOf(minimalExamV3({ core: { group: "joint_replacement", diabetes: "no", fasting: "no" }, module: { condition: "tka" } })).includes("module.floorPrayer")],
      [false, false, false, true]);
  }
  same("ث.١٧ **ما يفرضه الجوابُ على نفسه**: المجموعةُ ⟵ حالتُها، والعرقوبُ ⟵ نوعُه وتمزّقُه، والسكّريُّ ⟵ اعتلالُ القدم",
    [answerFollowUps(minimalExamV3(), minimalExamV3({ core: { group: "foot_ankle" } }), ["core.group"]),
      answerFollowUps(minimalExamV3(), minimalExamV3({ core: { group: "foot_ankle" }, module: { condition: "achilles" } }), ["core.group", "module.condition"]),
      answerFollowUps(minimalExamV3(), minimalExamV3({ core: { diabetes: "oral" } }), ["core.diabetes"])],
    [["module.condition"], ["module.tendonType", "module.priorRupture"], ["core.neuropathy"]]);
  same("ث.١٨ **مدخلاتُ الحذر مع الخطّة**: الإبرُ ⟵ كبتُ المناعة، وبروتوكولُ الشدّة العالية ⟵ بيتا والرجفانُ والوزن",
    [examCautionInputsMissing(minimalExamV3({ core: { diabetes: "no", fasting: "no" } }), { deviceCodes: ["needle"] }),
      examCautionInputsMissing(minimalExamV3({ core: { diabetes: "no", fasting: "no" } }), { protocolCode: "stroke-chronic-adult" })],
    [["core.immunosuppressed"], ["core.betaBlocker", "core.atrialFibrillation", "core.weightKg"]]);
  // ── قرارُ المالك ٢٠٢٦-١٢-٠١ — «بدايةُ الأعراض» غير معروف والتشخيصُ يذكر مدّة ⟵ يسأل عنها Bionic AI (`onsetTextConflict`)
  {
    const unk = minimalExamV3({ core: { onsetKind: "unknown", onsetDate: null, diabetes: "no", fasting: "no" } });
    const pos = ["ألم أسفل الظهر منذ ٦ أشهر", "ألم منذ شهرين", "يعاني من 3 سنوات", "قبل اسبوعين بدأ الألم", "لمدة ثلاث سنوات", "منذ الولادة",
      "low back pain for 6 months", "since 2 weeks", "pain started 6 months ago", "2-year history"];
    const neg = ["عمره 40 سنة", "ألم 6/10", "3 جلسات أسبوعياً", "مريض عمره ٦٠ عاماً", "45 years old", "pain 6 out of 10", "منذ العملية", "", null];
    same("ع.١ **النصُّ يذكر مدّة** بالعربية والإنكليزية وبالأرقام العربية — كلُّها", pos.filter((t) => !textStatesOnset(t)), []);
    same("ع.٢ **ولا يُحسب رقمٌ بلا وحدة ولا العمرُ ولا الشدّة**", neg.filter((t) => textStatesOnset(t)), []);
    same("ع.٣ **التناقضُ**: «غير معروف» والنصُّ يذكر مدّة ⟵ نعم؛ وبتاريخ ⟵ لا؛ وبلا مدّةٍ في النصّ ⟵ لا؛ والثانيةُ ⟵ لا",
      [onsetTextConflict(unk, ["ألم منذ ٦ أشهر"]), onsetTextConflict(unk, [null, "low back pain for 6 months"]),
        onsetTextConflict(minimalExamV3({ core: { diabetes: "no", fasting: "no" } }), ["ألم منذ ٦ أشهر"]), onsetTextConflict(unk, ["ألم أسفل الظهر"]),
        onsetTextConflict(completeExamV2({ core: { onsetKind: "unknown", onsetDate: null } }), ["ألم منذ ٦ أشهر"])], [true, true, false, false, false]);
    const confirmed: PhysioExamV2 = { ...unk, fieldSources: { "core.onsetKind": { by: 1, byName: "x", jobId: 1, round: 1, version: 2, at: "2026-12-01T00:00:00Z" } } };
    same("ع.٤ **وما أكّده الفاحصُ بجواب** (`fieldSources[\"core.onsetKind\"]`) لا يُسأل ثانيةً", onsetTextConflict(confirmed, ["ألم منذ ٦ أشهر"]), false);
    same("ع.٥ **ما يُسأل قبل الخطّة**: بداية الأعراض مع التناقض وحده — وبلا نصوصٍ كما كانت",
      [examMustAskBeforePlan(unk, ["ألم منذ ٦ أشهر"]).includes("core.onsetKind"), examMustAskBeforePlan(unk, ["ألم أسفل الظهر"]).includes("core.onsetKind"),
        examMustAskBeforePlan(unk).includes("core.onsetKind"), JSON.stringify(examMustAskBeforePlan(unk)) === JSON.stringify(examMustAskBeforePlan(unk, ["ألم أسفل الظهر"])),
        examMustAskBeforePlan(confirmed, ["ألم منذ ٦ أشهر"]).includes("core.onsetKind")], [true, false, false, true, false]);
    const askK = (a: unknown, t?: string[]) => examAskableFields(a, t).map((f) => f.key);
    const onsetF = examAskableFields(unk, ["ألم منذ ٦ أشهر"]).find((f) => f.key === "core.onsetKind");
    same("ع.٦ **ما يجوز السؤالُ عنه**: نوعُ بداية الأعراض مع التناقض وحده (وتاريخُها يفرضه «بتاريخ» — مراجعةُ Codex على #818) (بخياراتها)، وبلا نصوصٍ كما كانت، وبقيّةُ ورقة السلامة لا",
      [askK(unk, ["ألم منذ ٦ أشهر"]).filter((k) => k.startsWith("core.onset")), askK(unk, ["ألم أسفل الظهر"]).filter((k) => k.startsWith("core.onset")),
        JSON.stringify(askK(unk)) === JSON.stringify(askK(unk, ["ألم أسفل الظهر"])), onsetF?.options?.map((o) => o.code) ?? null,
        askK(unk, ["ألم منذ ٦ أشهر"]).some((k) => k === "core.sex" || k === "core.metalInField" || k === "core.vteHistory"), isNeverAskable("core.onsetKind")],
      [["core.onsetKind"], [], true, ["date", "congenital", "unknown"], false, true]);
    same("ع.٧ **«بتاريخ» جواباً يفرض تاريخَه في الجواب نفسِه**، و«منذ الولادة» لا",
      [answerFollowUps(unk, minimalExamV3({ core: { onsetKind: "date", onsetDate: null, diabetes: "no", fasting: "no" } }), ["core.onsetKind"]).includes("core.onsetDate"),
        answerFollowUps(unk, minimalExamV3({ core: { onsetKind: "congenital", onsetDate: null, diabetes: "no", fasting: "no" } }), ["core.onsetKind"]).includes("core.onsetDate")],
      [true, false]);
  }

  // ── قرارُ المالك ٢٠٢٦-١٢-٠٤ — «غير معروف — يُعامَل بالأسوأ» في ورقة السلامة (تقريرُ وكيل المتصفّح: خانةٌ لا يعرفها الفاحصُ فيخترع قيمتَها)
  {
    //  §4.iq — ومرحلةُ الالتهاب (الإصدار ٥) ثامنتُها: «غير معروف» حادّ.
    const KEYS = ["anticoagulant", "implants", "boneHealth", "canReportHeat", "metalInField", "pregnant", "epilepsy", "inflammationStage"];
    same("غم.١ **الخاناتُ السبع** فيها الخيار بنصّه، وكلُّها في ورقة السلامة ولا يُسأل عنها Bionic AI ولا تدخل `unknownFields`",
      [Object.keys(SHEET_UNKNOWN_WORST).filter((k) => KEYS.includes(k)).sort(), KEYS.map((k) => V2_CORE_FIELDS.find((f) => f.key === k)?.options?.find((o) => o.code === SHEET_UNKNOWN)?.ar ?? null),
        KEYS.filter((k) => !V3_REQUIRED_CORE.has(k) || !isNeverAskable(`core.${k}`) || canBeUnknown(`core.${k}`))],
      [[...KEYS].sort(), KEYS.map(() => "غير معروف — يُعامَل بالأسوأ"), []]);
    //  §4.iv — وبقيّةُ خانات الاختيار في ورقة السلامة (ط.*): المجموعةُ كلُّها بلا زيادةٍ ولا نقص.
    same("غم.١ب **خاناتُ «غير معروف» في ورقة السلامة**: الثماني ثمّ التسعُ التي أضافها §4.iv — ولا غيرها",
      Object.keys(SHEET_UNKNOWN_WORST).sort(), [...KEYS, "irritability", "surgery", "cancer", "cancerInField", "skin", "skinLocation", "steroidInjection", "sensationInArea", "metalTypes"].sort());
    const fem = { sex: "female", ageYears: 30, breastfeeding: "no" };
    const allUnk = minimalExamV3({ core: { ...fem, anticoagulant: [SHEET_UNKNOWN], implants: [SHEET_UNKNOWN], boneHealth: [SHEET_UNKNOWN], canReportHeat: SHEET_UNKNOWN,
      metalInField: SHEET_UNKNOWN, pregnant: SHEET_UNKNOWN, epilepsy: SHEET_UNKNOWN, inflammationStage: SHEET_UNKNOWN } });
    const pr = parseExamV2(allUnk, { today: TODAY, diagnosis: "د" });
    same("غم.٢ **يملأ الإلزام**: المعاينةُ بالسبع «غير معروف» بلا ناقصٍ منها، وتُحفظ كما هي (ولا شهرَ حملٍ يُطلب)",
      [pr.ok, pr.ok ? pr.missing.filter((k) => KEYS.some((x) => k === `core.${x}`) || k === "core.pregnancyMonth" || k === "core.metalTypes") : null,
        pr.ok ? KEYS.map((k) => JSON.stringify(pr.value.core[k])) : null, sheetUnknownKeys(allUnk.core).sort(), examAskableFields(allUnk).filter((f) => KEYS.includes(f.key.slice(5))).length],
      [true, [], ['["unknown"]', '["unknown"]', '["unknown"]', '"unknown"', '"unknown"', '"unknown"', '"unknown"', '"unknown"'], [...KEYS].sort(), 0]);
    const norm = (raw: string[]) => { const r = parseExamV2(minimalExamV3({ core: { anticoagulant: raw } }), { today: TODAY, diagnosis: "د" }); return r.ok ? r.value.core.anticoagulant : r.error; };
    same("غم.٣ **«غير معروف» و«لا شيء» لا يجتمعان مع غيرهما** — والأسوأُ يغلب حين يُرسَلان معاً",
      [norm(["warfarin", SHEET_UNKNOWN]), norm(["none", SHEET_UNKNOWN]), norm(["none", "warfarin"]), norm(["doac", "aspirin"]), exclusiveCodes(V2_CORE_FIELDS.find((f) => f.key === "implants")!)],
      [[SHEET_UNKNOWN], [SHEET_UNKNOWN], ["none"], ["doac", "aspirin"], [SHEET_UNKNOWN, "none"]]);
    //  **الخاصّية**: لكلّ خانةٍ ولكلّ سياق — ما تمنعه أيُّ قيمةٍ حقيقية يمنعه «غير معروف».
    const subsets = (codes: string[]): string[][] => codes.reduce<string[][]>((acc, c) => acc.concat(acc.map((x) => [...x, c])), [[]]);
    const concrete = (opts: readonly { code: string }[]) => opts.map((x) => x.code).filter((c) => c !== "none" && c !== SHEET_UNKNOWN);
    const valuesOf: Record<string, Record<string, unknown>[]> = {
      anticoagulant: [["none"], ...subsets(concrete(V2_ANTICOAG)).filter((x) => x.length)].map((v) => ({ anticoagulant: v })),
      implants: [["none"], ...subsets(concrete(V2_IMPLANTS)).filter((x) => x.length)].map((v) => ({ implants: v })),
      boneHealth: [["none"], ...subsets(concrete(V2_BONE)).filter((x) => x.length)].map((v) => ({ boneHealth: v })),
      canReportHeat: [{ canReportHeat: "yes" }, { canReportHeat: "no" }],
      metalInField: [{ metalInField: "no" }, ...subsets(concrete(V2_METAL_TYPES)).map((t) => ({ metalInField: "yes", metalTypes: t }))],
      pregnant: [{ pregnant: "no" }, { pregnant: "yes", pregnancyMonth: 4 }],
      epilepsy: [{ epilepsy: "none" }, { epilepsy: "controlled" }, { epilepsy: "uncontrolled" }],
      inflammationStage: [{ inflammationStage: "acute" }, { inflammationStage: "chronic" }],
    };
    const ctxs: [string, (core: V2Values) => PhysioExamV2][] = [
      ["الثالثة بلا مجموعة", (core) => minimalExamV3({ core: { ...fem, ...core } })],
      ["الثالثة أسفل الظهر", (core) => minimalExamV3({ core: { ...fem, group: "lumbar", side: "axial", ...core }, module: { condition: "nonspecific" } })],
      ["الثالثة خشونة الركبة", (core) => minimalExamV3({ core: { ...fem, group: "hip_knee", side: "right", ...core }, module: { condition: "knee_oa" } })],
      ["الثالثة الكتف التكلّسيّ", (core) => minimalExamV3({ core: { ...fem, group: "shoulder", side: "right", ...core }, module: { condition: "calcific", acuteAttack: "no" } })],
      ["الثانية أسفل الظهر", (core) => completeExamV2({ core: { ...fem, ...core } })],
    ];
    const bad: string[] = [];
    let compared = 0;
    for (const key of KEYS) for (const [name, mk] of ctxs) {
      const unk = new Set(fd(mk({ [key]: Array.isArray((valuesOf[key][0] as any)[key]) ? [SHEET_UNKNOWN] : SHEET_UNKNOWN })));
      for (const v of valuesOf[key]) {
        compared++;
        const miss = fd(mk(v as V2Values)).filter((d) => !unk.has(d));
        if (miss.length) bad.push(`${name} · ${key}=${JSON.stringify(v)} ⟵ ${miss.join(",")}`);
      }
    }
    same(`غم.٤ **الخاصّية: الموانعُ مع «غير معروف» ⊇ الموانعَ مع أيّ قيمةٍ حقيقية** — سبعُ خاناتٍ في خمسة سياقات (${compared > 1500 ? "أكثرُ من ١٥٠٠ مقارنة" : compared})`,
      [bad.slice(0, 5), compared > 1500], [[], true]);
    const why = (core: V2Values, dev: string) => forbiddenDevices(minimalExamV3({ core: { ...fem, ...core } }), { today: TODAY }).find((d) => d.deviceCode === dev)?.reasonAr ?? null;
    same("غم.٥ **سببُ المنع يسمّي الخانةَ المجهولة** — ولا «لم يُسجَّل بعد» (ليست ناقصة)",
      [why({ anticoagulant: [SHEET_UNKNOWN] }, "needle"), why({ canReportHeat: SHEET_UNKNOWN }, "hot_pack"), why({ pregnant: SHEET_UNKNOWN }, "megnatik"),
        why({ implants: [SHEET_UNKNOWN] }, "electro"), why({ boneHealth: [SHEET_UNKNOWN] }, "traction"), why({ epilepsy: SHEET_UNKNOWN }, "electro")],
      ["«مضادّاتُ التخثّر أو اضطرابُ نزف» غير معروف — يُعامَل بالأسوأ", "«يستطيع أن يقول «حارّ» أو «يؤلم» في وقته» غير معروف — يُعامَل بالأسوأ",
        "«حامل» غير معروف — يُعامَل بالأسوأ", "«أجهزةٌ مزروعة» غير معروف — يُعامَل بالأسوأ", "«هشاشةُ العظام أو الكورتيزون الفمويّ» غير معروف — يُعامَل بالأسوأ",
        "«الصرع» غير معروف — يُعامَل بالأسوأ"]);
    same("غم.٦ و«غير معروف» لا يحوّل «نعم / لا» إلى قائمةٍ منسدلة (`asSelect`)",
      ["canReportHeat", "metalInField", "pregnant", "epilepsy"].map((k) => asSelect(V2_CORE_FIELDS.find((f) => f.key === k)!)), [false, false, false, false]);
    const fp = fastPathEligibility(minimalExamV3({ core: { group: "hip_knee", side: "right", ageYears: 60, diabetes: "no", fasting: "no", anticoagulant: [SHEET_UNKNOWN] },
      module: { condition: "knee_oa" } }), { today: TODAY, texts: [] });
    same("غم.٧ **والمسارُ السريع يخرج** حين في ورقة السلامة «غير معروف»", fp.exits.some((x) => x.code === "sheet_unknown"), true);
    //  غم.٨ (مراجعةُ الفرع — السرعة): القواعدُ مع المجهول تُقرأ **مرّةً لكلّ خانةٍ مجهولة** لا لكلّ جهازٍ إضافيّ. العدُّ لا الوقت (الوقتُ يتذبذب تحت الحِمل):
    //  نفسُ المعاينة بقيمٍ حقيقية تعطي عددَ مرّات قراءة القواعد (مرّةٌ لكلّ إكمال)، والسبعُ المجهولة لا تزيد على ١ + ٧ + ١ لكلّ قراءة.
    const known = minimalExamV3({ core: { ...fem, anticoagulant: ["none"], implants: ["none"], boneHealth: ["none"], canReportHeat: "yes", metalInField: "no", pregnant: "no", epilepsy: "none" } });
    const callsOf = (x: PhysioExamV2) => { const b = baseRulesCallsForTests(); forbiddenDevices(x, { today: TODAY }); return baseRulesCallsForTests() - b; };
    const reads = callsOf(known), unkCalls = callsOf(allUnk);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) forbiddenDevices(allUnk, { today: TODAY });
    const avgMs = (performance.now() - t0) / 20;
    same(`غم.٨ **السبعُ المجهولة بلا مجموعة**: قراءةُ القواعد ≤ ٩ لكلّ إكمال (${unkCalls} لـ${reads} إكمالاً، ومتوسّطُ الوقت ${avgMs.toFixed(2)} مللي ثانية — للعلم)`,
      [reads > 10, unkCalls <= reads * (1 + KEYS.length + 1)], [true, true]);
  }
  // ── §4.iv (طلبُ المالك ٢٠٢٦-١٢-٠٥ — إعادةُ اختبار وكيل كروم): «غير معروف» ليس «لا»، والعلامةُ الطارئة إحالةٌ لا خطّة
  {
    console.log("\n── ط. المجهولُ والطارئ (§4.iv) ──");
    const DXQ = "low back pain";
    //  حالةُ الاختبار الرابعة كما وصفها الوكيل: ذيلُ الفرس «نعم» والتشخيصُ، والورقةُ فارغة إلّا الجنسَ والعمرَ من الملفّ.
    const case4: PhysioExamV2 = { ...emptyExamV3(), core: { ...emptyExamV3().core, sex: "male", ageYears: 46 }, redFlags: { cauda_equina: "yes" } };
    const p4 = parseExamV2(case4, { today: TODAY, diagnosis: DXQ });
    const appr4: RedFlagReviewSummary = { id: 9, status: "approved", flags: [{ key: "cauda_equina", questionAr: "", actionAr: "", urgency: "emergency" }], examinerNote: "أُحيل",
      decisionNote: "أُحيل إلى الطوارئ", requestedById: null, requestedByName: null, requestedAt: null, decidedByName: null, decidedAt: null };
    const g4 = agentGateFor({ assessment: case4, diagnosis: DXQ, cancelled: false, review: null });
    same("ط.١ **حالةُ الاختبار الرابعة**: الإلزامُ الكامل ≥ ٢٢ جواباً، والتوقيعُ لا يطلب شيئاً (التشخيصُ والجنسُ والعمرُ مكتوبة) — والبوّابةُ «طارئة» لا «ناقصة»، ونصُّها الإحالة",
      [examV2Missing(case4, DXQ).length >= 22, examV2MissingToSign(case4, DXQ), p4.ok && p4.missing, g4.allowed, g4.code, /إحالةٌ طارئة/.test(g4.reason), /لا خطّةَ علاجية/.test(g4.reason)],
      [true, [], [], false, "red_flag_emergency", true, true]);
    same("ط.٢ **والاعتمادُ لا يفتحها**، ولا المعلَّقُ ولا المرفوضُ يسبقانها (الطارئةُ أوّلاً)",
      [agentGateFor({ assessment: case4, diagnosis: DXQ, cancelled: false, review: appr4 }).code,
        agentGateFor({ assessment: case4, diagnosis: DXQ, cancelled: false, review: { ...appr4, status: "pending" } }).code,
        agentGateFor({ assessment: completeExamV2({ redFlags: { dvt_pe: "yes" } }), diagnosis: "د", cancelled: false, review: { ...appr4, flags: [{ key: "dvt_pe", questionAr: "", actionAr: "", urgency: "emergency" }] } }).code],
      ["red_flag_emergency", "red_flag_emergency", "red_flag_emergency"]);
    const noDx = examV2MissingToSign(case4, "");
    const noSex = examV2MissingToSign({ ...case4, core: { ...case4.core, sex: null, ageYears: null } }, DXQ);
    same("ط.٣ **ويبقى للتوقيع التشخيصُ والجنسُ والعمر** — وبلا الطارئة يعود الإلزامُ كلُّه (العلامةُ في اليوم نفسه لا تختصره)",
      [noDx, noSex, examV2MissingToSign({ ...case4, redFlags: { cauda_equina: "no" } }, DXQ).length >= 22,
        JSON.stringify(examV2MissingToSign({ ...case4, redFlags: { infection: "yes" } }, DXQ)) === JSON.stringify(examV2Missing({ ...case4, redFlags: { infection: "yes" } }, DXQ))],
      [["diagnosis"], ["core.sex", "core.ageYears"], true, true]);
    same("ط.٤ **والثانيةُ لا تُختصر** (الإلزامُ كما كان) — وبوّابتُها تقول الطارئةَ كذلك",
      [examV2MissingToSign({ ...emptyExamV2(), redFlags: { cauda_equina: "yes" } }, DXQ).length > 3,
        agentGateFor({ assessment: { ...emptyExamV2(), redFlags: { cauda_equina: "yes" } }, diagnosis: DXQ, cancelled: false, review: null }).code],
      [true, "red_flag_emergency"]);

    //  «غير معروف — لم يُفحص» للعلامة الحمراء: جوابٌ لا فراغ، وليس «لا» ولا «نعم».
    const unkDvt = minimalExamV3({ redFlags: { dvt_pe: "unknown" } });
    const pU = parseExamV2(unkDvt, { today: TODAY, diagnosis: DXQ });
    const pV2 = parseExamV2(completeExamV2({ redFlags: { infection: "unknown" } }), { today: TODAY, diagnosis: DXQ });
    same("ط.٥ **العلامةُ «غير معروف — لم يُفحص»** تُقبل في الثالثة وتُحفظ كما هي ولا تنقص — والثانيةُ «نعم» أو «لا» وحدها — والفراغُ يبقى ناقصاً لا «لا»",
      [pU.ok, pU.ok && pU.value.redFlags.dvt_pe, pU.ok && pU.missing, pV2.ok, !pV2.ok && pV2.error,
        examV2Missing(minimalExamV3({ redFlags: { dvt_pe: undefined as any } }), DXQ), redFlagsOf(unkDvt).length, redFlagsUnknownOf(unkDvt).map((q) => q.key)],
      [true, "unknown", [], false, "جوابُ العلامة الحمراء «نعم» أو «لا»", ["redFlags.dvt_pe"], 0, ["dvt_pe"]]);
    const fdDvt = (a: "yes" | "no" | "unknown") => fd(minimalExamV3({ redFlags: { dvt_pe: a } }));
    const whyDvt = forbiddenDevices(unkDvt, { today: TODAY }).find((d) => d.deviceCode === "compression")?.reasonAr ?? "";
    same("ط.٦ **وأجهزتُها تُمنع كأنّها «نعم»** بسببٍ يسمّيها «لم تُفحص» — و«لا» لا تمنع",
      [fdDvt("unknown"), JSON.stringify(fdDvt("unknown")) === JSON.stringify(fdDvt("yes")), JSON.stringify(fdDvt("no")) === JSON.stringify(fd(minimalExamV3())),
        fdDvt("unknown").length > fdDvt("no").length, /لم تُفحص/.test(whyDvt), /اشتباهُ خثرة/.test(whyDvt)],
      [fdDvt("yes"), true, true, true, true, true]);
    const gU = agentGateFor({ assessment: unkDvt, diagnosis: DXQ, cancelled: false, review: null });
    //  §4.iv التكملة (مراجعةُ التحقّق): الورمُ «لم يُفحص» كان يسمح بالخطّة وإجراؤه «إيقافُ البرنامج حتى يراه الطبيب» — صار يمنعها كالطارئة (`UNKNOWN_BLOCKS_PLAN_KEYS`)؛
    //  والعاجلةُ التي تمنع تقنيةً وحدها (الضعفُ المتزايد: «لا تحميلَ للجذر») تبقى سطراً في الخطّة.
    const unkCancer = minimalExamV3({ redFlags: { cancer_suspicion: "unknown" } });
    const unkWeak = minimalExamV3({ redFlags: { progressive_weakness: "unknown" } });
    const gWeak = agentGateFor({ assessment: unkWeak, diagnosis: DXQ, cancelled: false, review: null });
    same("ط.٧ **الطارئةُ وفي اليوم نفسه «لم تُفحص» تمنع الخطّةَ وتسمّي الفحص**، والعاجلةُ التي يمنع إجراؤها كلَّ تمرين كذلك، والعاجلةُ الأخرى تسمح وتُكتب في كلّ خطّة سطراً "
      + "(ولا تقول «بلا علاماتٍ حمراء») — ولا تصير طارئةً ولا تُرسَل للاعتماد",
      [gU.code, gU.reason.includes(V2_RED_FLAGS.find((q) => q.key === "dvt_pe")!.questionAr),
        agentGateFor({ assessment: minimalExamV3({ redFlags: { infection: "unknown" } }), diagnosis: DXQ, cancelled: false, review: null }).code,
        agentGateFor({ assessment: unkCancer, diagnosis: DXQ, cancelled: false, review: null }).code,
        gWeak.code, /بلا علاماتٍ حمراء/.test(gWeak.reason), /لم تُفحص/.test(gWeak.reason),
        examPrecautions(unkWeak).filter((p) => p.key === "rf_unknown_progressive_weakness").map((p) => [p.deviceCode, /لم تُفحص/.test(p.ar)]),
        examPrecautions(minimalExamV3()).some((p) => p.key.startsWith("rf_unknown_"))],
      ["red_flag_unknown", true, "red_flag_unknown", "red_flag_unknown", "clear", false, true, [[null, true]], false]);
    const urgentStops = V2_RED_FLAGS.filter((q) => q.urgency === "urgent" && redFlagUnknownBlocksPlan(q)).map((q) => q.key).sort();
    same("ط.٧ب **العاجلةُ التي يمنع إجراؤها كلَّ تمرينٍ أو تحميل** («قبل أيّ تحميل أو تمرين» · «قبل أيّ فحصٍ للمدى أو تمرين» · «إيقافُ البرنامج» · «قبل البرنامج») "
      + "تمنع الخطّةَ مجهولةً — كلٌّ منها في `agentGateFor`",
      [urgentStops, urgentStops.map((k) => agentGateFor({ assessment: minimalExamV3({ redFlags: { [k]: "unknown" } as any }),
        diagnosis: DXQ, cancelled: false, review: null }).code)],
      [["cancer_suspicion", "cspine_rule", "fracture", "scoliosis_flags"], ["red_flag_unknown", "red_flag_unknown", "red_flag_unknown", "red_flag_unknown"]]);
    same("ط.٨ **وتُقرأ في النصّ والملخّص بأنّها لم تُفحص** — لا «no»، ولا «بلا علاماتٍ حمراء» بجانبها (§4.iv التكملة)",
      [/\[UNKNOWN — not examined \(never a negative\)\] dvt_pe/.test(examV2EnglishText(unkDvt, { today: TODAY })),
        /علاماتٌ لم تُفحص: 1/.test(examV2SummaryAr(unkDvt)) && !/بلا علاماتٍ حمراء/.test(examV2SummaryAr(unkDvt)) && /بلا علاماتٍ حمراء/.test(examV2SummaryAr(minimalExamV3())),
        answerFollowUps(minimalExamV3({ core: { group: undefined as any } }), minimalExamV3({ core: { group: "neck", side: "right" }, module: { condition: "mechanical" }, redFlags: { arterial: "unknown", cspine_rule: "unknown", myelopathy: "unknown", bppv: "unknown" } }), ["core.group"]).filter((k) => k.startsWith("redFlags."))],
      [true, true, []]);

    {
      const src = (await import("node:fs")).readFileSync(new URL("../client/src/components/physio/ExamV3Form.tsx", import.meta.url), "utf8");
      const rest = src.slice(src.indexOf('tid("rf-rest")'), src.indexOf('tid("rf-rest")') + 400);
      same("ط.٨ب **عرضُ المعاينة لا يقول «كلُّها: لا» وفيها ما لم يُفحص** (§4.iv التكملة — كورقة الطباعة)",
        [/hits\.length \|\| unknownFlags\.length \? `باقي العلامات/.test(rest)], [true]);
    }
    //  خاناتُ ورقة السلامة النصّيةُ والتواريخ: «غير معروف / لم يُقَس» في `sheetUnknown`.
    const surgUnkDate = minimalExamV3({ core: { surgery: "yes", surgeryType: "other", surgeryTypeOther: "عملية", metalInField: "no" }, top: { sheetUnknown: ["surgeryDate"] } });
    const pS = parseExamV2(surgUnkDate, { today: TODAY, diagnosis: DXQ });
    const pS2 = parseExamV2({ ...surgUnkDate, core: { ...surgUnkDate.core, surgeryDate: "2026-10-01" } }, { today: TODAY, diagnosis: DXQ });
    const pS3 = parseExamV2({ ...surgUnkDate, sheetUnknown: ["surgeryDate", "painNow", "core.x"] }, { today: TODAY, diagnosis: DXQ });
    same("ط.٩ **تاريخُ العملية «غير معروف»** يملأ الإلزام ويُحفظ — ويسقط حين يُكتب التاريخ، ولا يُقبل لغير خانات القائمة، ولا في الثانية",
      [pS.ok && pS.missing, pS.ok && pS.value.sheetUnknown, examV2Missing({ ...surgUnkDate, sheetUnknown: [] }, DXQ), pS2.ok && pS2.value.sheetUnknown,
        pS3.ok && pS3.value.sheetUnknown, Array.from(sheetUnknownFreeSet({ ...completeExamV2({ core: { surgery: "yes" } }), sheetUnknown: ["surgeryDate"] }))],
      [[], ["surgeryDate"], ["core.surgeryDate"], undefined, ["surgeryDate"], []]);
    const sensUnk = minimalExamV3({ top: { sensation: null, sheetUnknown: ["sensation"] } });
    same("ط.١٠ **والإحساسُ «غير معروف»** يملأ الإلزامَ ويُعامَل معدوماً داخلَ المنطقة (الحرارةُ والتحفيز) بسببٍ يسمّيه",
      [examV2Missing(sensUnk, DXQ), fd(sensUnk).filter((d) => ["hot_pack", "electro", "tecar"].includes(d)),
        /«الإحساس في منطقة العلاج» غير معروف/.test(forbiddenDevices(sensUnk, { today: TODAY }).find((d) => d.deviceCode === "electro")?.reasonAr ?? "")],
      [[], ["electro", "tecar", "hot_pack"], true]);

    //  **الخاصّية** للخانات الجديدة: ما تمنعه أيُّ قيمةٍ حقيقية يمنعه «غير معروف».
    const days = (n: number) => new Date(Date.parse(TODAY) - n * 86400000).toISOString().slice(0, 10);
    const subsetsOf = (codes: string[]): string[][] => codes.reduce<string[][]>((acc, c) => acc.concat(acc.map((x) => [...x, c])), [[]]).filter((x) => x.length);
    const conc = (opts: readonly { code: string }[]) => opts.map((x) => x.code).filter((c) => c !== "none" && c !== SHEET_UNKNOWN);
    type Patch = { core?: V2Values; top?: Partial<PhysioExamV2> };
    const NEW: Record<string, { unknown: Patch; values: Patch[] }> = {
      irritability: { unknown: { core: { irritability: SHEET_UNKNOWN } }, values: ["high", "moderate", "low"].map((v) => ({ core: { irritability: v } })) },
      surgery: { unknown: { core: { surgery: SHEET_UNKNOWN } },
        values: [{ core: { surgery: "no" } }, ...[0, 20, 50, 100, 400].map((n) => ({ core: { surgery: "yes", surgeryType: "other", surgeryTypeOther: "x", surgeryDate: days(n) } }))] },
      surgeryDate: { unknown: { core: { surgery: "yes", surgeryType: "other", surgeryTypeOther: "x" }, top: { sheetUnknown: ["surgeryDate"] } },
        values: [0, 20, 50, 100, 400].map((n) => ({ core: { surgery: "yes", surgeryType: "other", surgeryTypeOther: "x", surgeryDate: days(n) } })) },
      cancer: { unknown: { core: { cancer: SHEET_UNKNOWN } },
        values: [{ core: { cancer: "no" } }, ...["past", "current"].flatMap((c) => ["yes", "no"].map((f) => ({ core: { cancer: c, cancerInField: f } })))] },
      cancerInField: { unknown: { core: { cancer: "past", cancerInField: SHEET_UNKNOWN } }, values: ["yes", "no"].map((f) => ({ core: { cancer: "past", cancerInField: f } })) },
      skin: { unknown: { core: { skin: [SHEET_UNKNOWN] } },
        values: [{ core: { skin: ["none"] } }, ...subsetsOf(conc(V2_SKIN)).flatMap((sk) => ["in_area", "outside"].map((l) => ({ core: { skin: sk, skinLocation: l, skinSite: "x" } })))] },
      skinLocation: { unknown: { core: { skin: ["ulcer", "dermatitis"], skinLocation: SHEET_UNKNOWN, skinSite: "x" } },
        values: ["in_area", "outside"].map((l) => ({ core: { skin: ["ulcer", "dermatitis"], skinLocation: l, skinSite: "x" } })) },
      steroidInjection: { unknown: { core: { steroidInjection: SHEET_UNKNOWN } },
        values: [{ core: { steroidInjection: "no" } }, ...[0, 10, 35, 60, 120, 400].map((n) => ({ core: { steroidInjection: "yes", steroidInjectionDate: days(n) } }))] },
      steroidInjectionDate: { unknown: { core: { steroidInjection: "yes" }, top: { sheetUnknown: ["steroidInjectionDate"] } },
        values: [0, 10, 35, 60, 120, 400].map((n) => ({ core: { steroidInjection: "yes", steroidInjectionDate: days(n) } })) },
      sensationInArea: { unknown: { core: { sensationInArea: SHEET_UNKNOWN }, top: { sensation: "absent", sensationRegions: "x" } },
        values: ["yes", "no"].map((v) => ({ core: { sensationInArea: v }, top: { sensation: "absent", sensationRegions: "x" } })) },
      sensation: { unknown: { top: { sensation: null, sheetUnknown: ["sensation"] } },
        values: [{ top: { sensation: "intact" } }, ...["impaired", "absent", "hypersensitive"].flatMap((s) => ["yes", "no"].map((v) => ({ core: { sensationInArea: v }, top: { sensation: s, sensationRegions: "x" } })))] },
      metalTypes: { unknown: { core: { metalInField: "yes", metalTypes: [SHEET_UNKNOWN] } },
        values: subsetsOf(conc(V2_METAL_TYPES)).map((t) => ({ core: { metalInField: "yes", metalTypes: t } })) },
      implantsOther: { unknown: { core: { implants: ["other"] }, top: { sheetUnknown: ["implantsOther"] } },
        values: [...subsetsOf(conc(V2_IMPLANTS)).filter((x) => x.length <= 2).map((im) => ({ core: { implants: im, implantsOther: "x" } }))] },
    };
    const ctxs2: [string, V2Values, V2Values][] = [
      ["بلا مجموعة", {}, {}],
      ["أسفل الظهر", { group: "lumbar", side: "axial" }, { condition: "nonspecific" }],
      ["الكتف بعد إصلاح الكفّة", { group: "shoulder", side: "right" }, { condition: "cuff_repair", tearSize: "small", subscapRepair: "no" }],
      ["مرفق التنس", { group: "elbow_hand", side: "right" }, { condition: "lateral_elbow" }],
      ["ما بعد استبدال الورك", { group: "joint_replacement", side: "right" }, { condition: "tha" }],
    ];
    const build = (core: V2Values, module: V2Values, p: Patch) => minimalExamV3({ core: { ...core, ...(p.core ?? {}) }, module, top: p.top });
    const bad2: string[] = [];
    let compared2 = 0;
    for (const [key, spec] of Object.entries(NEW)) for (const [name, core, module] of ctxs2) {
      const unkSet = new Set(fd(build(core, module, spec.unknown)));
      for (const v of spec.values) {
        compared2++;
        const miss = fd(build(core, module, v)).filter((d) => !unkSet.has(d));
        if (miss.length) bad2.push(`${name} · ${key}=${JSON.stringify(v)} ⟵ ${miss.join(",")}`);
      }
    }
    //  والعلاماتُ الحمراء: «لم تُفحص» ⊇ «نعم» و«لا» لكلّ علامة.
    for (const q of V2_RED_FLAGS) for (const [name, core, module] of ctxs2) {
      const unkSet = new Set(fd(minimalExamV3({ core, module, redFlags: { [q.key]: "unknown" } })));
      for (const a of ["yes", "no"] as const) {
        compared2++;
        const miss = fd(minimalExamV3({ core, module, redFlags: { [q.key]: a } })).filter((d) => !unkSet.has(d));
        if (miss.length) bad2.push(`${name} · redFlags.${q.key}=${a} ⟵ ${miss.join(",")}`);
      }
    }
    same(`ط.١١ **الخاصّية: الموانعُ مع «غير معروف» ⊇ الموانعَ مع أيّ قيمةٍ حقيقية** — ثلاثَ عشرةَ خانةً جديدة والعلاماتُ الأربعون في خمسة سياقات (${compared2 > 1000 ? "أكثرُ من ١٠٠٠ مقارنة" : compared2})`,
      [bad2.slice(0, 5), compared2 > 1000], [[], true]);
    const why2 = (p: Patch, dev: string) => forbiddenDevices(minimalExamV3({ core: p.core, top: p.top }), { today: TODAY }).find((d) => d.deviceCode === dev)?.reasonAr ?? null;
    same("ط.١٢ **سببُ المنع يسمّي الخانةَ المجهولة**",
      [why2({ core: { irritability: SHEET_UNKNOWN } }, "traction"), why2({ core: { cancer: SHEET_UNKNOWN } }, "laser"), why2({ core: { skin: [SHEET_UNKNOWN] } }, "needle"),
        why2({ core: { steroidInjection: SHEET_UNKNOWN } }, "shockwaves")],
      ["«درجةُ التهيّج» غير معروف — يُعامَل بالأسوأ", "«ورمٌ أو سرطان» غير معروف — يُعامَل بالأسوأ", "«الجلدُ في منطقة العلاج» غير معروف — يُعامَل بالأسوأ",
        "«حقنةُ كورتيزون في المنطقة» غير معروف — يُعامَل بالأسوأ"]);
    const skU = parseExamV2(minimalExamV3({ core: { skin: [SHEET_UNKNOWN] } }), { today: TODAY, diagnosis: DXQ });
    same("ط.١٣ **الجلدُ «غير معروف» لا يسأل أين الجرح** (ليس ضرراً مسجَّلاً)، ولا يكتب سطرَ «خارج المنطقة»، ويغلب «سليم» حين يجتمعان",
      [skU.ok && skU.missing, examPrecautions(minimalExamV3({ core: { skin: [SHEET_UNKNOWN] } })).map((p) => p.key),
        (() => { const r = parseExamV2(minimalExamV3({ core: { skin: ["none", SHEET_UNKNOWN] } }), { today: TODAY, diagnosis: DXQ }); return r.ok && r.value.core.skin; })()],
      [[], [], [SHEET_UNKNOWN]]);
    same("ط.١٤ **والمسارُ السريع يخرج** بالعلامة التي لم تُفحص وبالتاريخ المجهول",
      [fastPathEligibility(minimalExamV3({ core: { group: "hip_knee", side: "right", ageYears: 60, diabetes: "no", fasting: "no" }, module: { condition: "knee_oa" }, redFlags: { cancer_suspicion: "unknown" } }),
        { today: TODAY, texts: [] }).exits.some((x) => x.code === "sheet_unknown")], [true]);
  }
  same("ث.١٩ وكلُّ بروتوكولٍ في قائمة الشدّة العالية موجودٌ في المجموعات",
    HIGH_INTENSITY_PROTOCOLS.filter((c) => !V2_MODULES.some((m) => m.protocols.includes(c))), []);
  same("ث.٢٠ «غير ذلك» تؤكّد المجموعةَ في الثالثة وحدها، والمجموعةُ بلا حالةٍ غيرُ مؤكَّدة",
    [examGroupConfirmed(minimalExamV3({ core: { group: "other" } })), examGroupConfirmed(minimalExamV3({ core: { group: "foot_ankle" } })),
      examGroupConfirmed(minimalExamV3({ core: { group: "lymphedema" } })), coreFieldsFor("v3")[0].options!.some((o) => o.code === "other"),
      examGateInputsMissing(minimalExamV3({ core: { group: "lymphedema" } }))], [true, false, true, true, ["module.limb", "module.heartFailure"]]);

  // ══ §4.hd (المراجعة) — ما أضافته مراجعةُ السلامة ══
  const onsetUnknown = fd3(minimalExamV3({ core: { group: "lymphedema", onsetKind: "unknown", onsetDate: null }, module: { limb: "arm", heartFailure: "none" } }));
  const onsetUnknownRev4 = fd3({ ...minimalExamV3({ core: { group: "lymphedema", onsetKind: "unknown", onsetDate: null }, module: { limb: "arm", heartFailure: "none" } }), sheetRev: 4 });
  same("ث.٢١ **بدايةُ الأعراض «غير معروف» تُعامَل حادّةً وفي أيّامها الأولى** (المجهولُ أسوأُ قيمه) — والتاريخُ القديم لا؛ "
    + "**ومن الإصدار ٥ الموجاتُ الصادمة بمرحلة الالتهاب** («مزمن» في المعاينة — جوابُ سليم Q4)، والإصدارُ ٤ كما كان",
    [["traction", "shockwaves", "needle"].map((d) => onsetUnknown.find((x) => x.deviceCode === d)?.reasonAr === UNKNOWN_ONSET_REASON),
      fd3(minimalExamV3({ core: { group: "lymphedema" }, module: { limb: "arm", heartFailure: "none" } })).filter((x) => ["traction", "shockwaves", "needle"].includes(x.deviceCode)).length,
      ["traction", "shockwaves", "needle"].map((d) => onsetUnknownRev4.find((x) => x.deviceCode === d)?.reasonAr === UNKNOWN_ONSET_REASON)],
    [[true, false, true], 0, [true, true, true]]);
  const otherWith = (dx: string) => { const r = parseExamV2(minimalExamV3({ core: { group: "other" } }), { today: TODAY, diagnosis: dx }); return r.ok ? "ok" : r.missing; };
  same("ث.٢٢ **«غير ذلك» لا تصحّ والتشخيصُ يذكر حالةً من المكتبة** (موانعُها لا تسقط بضغطة) — والنفيُ والنصُّ المحايد يمرّان",
    [otherWith("بعد تبديل مفصل الورك قبل ثلاثة أسابيع"), otherWith("Post hip replacement 3 weeks"), otherWith("جلطه دماغيه قديمه"),
      otherWith("ألم في الفك منذ شهر"), otherWith("ألم في الفك، لا يوجد ألم ظهر")],
    [["core.group"], ["core.group"], ["core.group"], "ok", "ok"]);
  const gen = minimalExamV3(); gen.redFlags = Object.fromEntries(Object.entries(gen.redFlags).filter(([k]) => V2_RED_FLAGS.find((f) => f.key === k)?.groups === null));
  const genNeck = { ...gen, core: { ...gen.core, group: "neck", side: "right" }, module: {} } as PhysioExamV2;
  same("ث.٢٣ **علاماتُ المجموعة التي يؤكّدها الجوابُ يفرضها الجوابُ نفسُه** (`answerFollowUps`) — ولا تُفرض ما كانت مُجابة",
    [answerFollowUps(gen, genNeck, ["core.group"]).filter((k) => k.startsWith("redFlags.")).sort(),
      answerFollowUps(minimalExamV3(), { ...minimalExamV3(), core: { ...minimalExamV3().core, group: "neck", side: "right" } }, ["core.group"]).filter((k) => k.startsWith("redFlags."))],
    [V2_RED_FLAGS.filter((f) => f.groups?.includes("neck")).map((f) => `redFlags.${f.key}`).sort(), []]);
  const ackOf = (a: unknown) => { const r = parseExamV2(a, { today: TODAY }); return r.ok ? r.value.textSafetyAck ?? null : "ERR"; };
  same("ث.٢٤ **تأكيدُ الفاحص لتنبيه النصّ** يُحفظ بمفاتيحَ معروفة وحدها، وفي الثالثة وحدها",
    [ackOf({ ...minimalExamV3(), textSafetyAck: ["core.anticoagulant", "core.anticoagulant", "core.x", 5] }), ackOf({ ...completeExamV2(), textSafetyAck: ["core.anticoagulant"] })],
    [["core.anticoagulant"], null]);
  same("ث.٢٥ **«نعم» خارج مجموعة المعاينة تُحسب في الثالثة** (علامةٌ اختيارية علّمها الفاحص)، ولا تُعدّ ناقصةً بلا جواب",
    [redFlagsOf(minimalExamV3({ core: { group: "lumbar" }, redFlags: { arterial: "yes" } })).map((h) => h.key), miss3({ ...gen, redFlags: { ...gen.redFlags } }).length],
    [["arterial"], 0]);
  //  §4.hd (مراجعة Codex) — **كلماتُ النصّ الحرّ لا تلتقط مفرداتِ الشكوى اليومية**: «حرقان» ألمٌ لا حرق، و«الصفائح» دمٌ لا معدن…
  //  ولكلّ نمطٍ ضُيّق: ما لا يُحسب بعد التضييق، وما يبقى يُحسب (المانعُ الحقيقيّ لا يفلت).
  const safetyOn = minimalExamV3({ core: { pregnant: "no" } });
  const hitKeys = (t: string) => textSafetyHitsOf(safetyOn, [t]).map((h) => h.key);
  const libHits = (t: string) => otherGroupTextConflicts([t]);
  same("ث.٢٦ **الجلد: «حرقان» و«burning pain» وصفُ ألم لا حرق** — والحرقُ والحروقُ وندبةُ الحرق تبقى",
    [hitKeys("حرقان في القدم"), hitKeys("burning pain in the sole"), hitKeys("حرقة المعدة بعد الأكل"), hitKeys("حرقة بالبول"), hitKeys("burning sensation at night"), hitKeys("حرقه في الساق عند المشي"), hitKeys("حرقة بالرجل والتنميل")],
    [[], [], [], [], [], [], []]);
  same("ث.٢٦ب الجلد: ما يبقى مانعاً",
    [hitKeys("حرق من الدرجة الثانية"), hitKeys("حروق قديمة في اليد"), hitKeys("burn scar on the forearm"), hitKeys("burns on the leg"), hitKeys("انحرقت ايده بالماء"),
      hitKeys("جروحه ما التأمت"), hitKeys("قرحة سكرية بالقدم"), hitKeys("diabetic foot ulcer")],
    [["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"]]);
  //  (المراجعة الثانية) — **«حرق» بلواحقه وسوابقه حرقٌ**، و"burned"/"burnt" كذلك؛ و«حرقة» وحدها حرقٌ بمصدرها في الجملة («من المدفأة»، «بالشاي») وإلّا فألمٌ عصبيّ.
  same("ث.٢٦ج الجلد: صيغُ الحرق كلُّها تبقى مانعة",
    ["burned hand last week", "burnt skin over the knee", "حرقت ايدها بالشاي", "اثار حرقها على الساق", "وبالحرق جلد رقيق", "للحرق اثار", "حرقين بالساق",
      "حرقه بالفخذ من المدفئه", "حرقة بالشاي على الساعد"].map(hitKeys),
    Array(9).fill(["core.skin"]));
  same("ث.٢٧ الجلد: **قرحةُ المعدة والاثني عشر والقولون ليست جلداً**",
    [hitKeys("قرحة بالمعدة من المسكنات"), hitKeys("قرحه الاثنى عشر"), hitKeys("peptic ulcer history"), hitKeys("ulcerative colitis")], [[], [], [], []]);
  same("ث.٢٨ المعدن: **الصفائحُ الدموية وصفيحةُ النموّ والتعويضُ الهرمونيّ ومسمارُ اللحم ليست معدناً** — والصفيحةُ والاستبدالُ والمسمارُ في العظم تبقى",
    [hitKeys("low platelets"), hitKeys("near the growth plate"), hitKeys("hormone replacement therapy"), hitKeys("vitamin d replacement"), hitKeys("مسمار لحم بالقدم"),
      hitKeys("plate fixation of tibia"), hitKeys("knee replacement 2023"), hitKeys("مسمار بالعظم")],
    [[], [], [], [], [], ["core.metalInField"], ["core.metalInField"], ["core.metalInField"]]);
  same("ث.٢٩ ذيلُ الفرس: **«السلسلة» و«احتباس السوائل» وسرجُ الدراجة ليست أعراضَه** — والسلسُ واحتباسُ البول وخدرُ السرج تبقى",
    [hitKeys("ألم في السلسلة الظهرية"), hitKeys("احتباس السوائل بالساقين"), hitKeys("saddle height adjusted"),
      hitKeys("سلس بول جديد"), hitKeys("احتباس بول منذ أمس"), hitKeys("saddle anaesthesia")],
    [[], [], [], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"]]);
  //  واقعةُ المعاينة الاختبارية ٣٢٩٠ — **النفيُ يسري على قائمةٍ معطوفة**، وما أُثبت بعده أو استُدرك يبقى مانعاً.
  const flagsNo = minimalExamV3({ redFlags: { cauda_equina: "no", cardiac: "no", dvt_pe: "no" } });
  const fk = (t: string) => textSafetyHitsOf(flagsNo, [t]).map((h) => h.key).filter((k) => k.startsWith("redFlags."));
  same("ث.٢٩ب **«لا يوجد خدر حول الشرج أو سلس أو احتباس بول ولا ألم صدر» منفيّةٌ كلُّها** — و«ما عنده» و«ينفي» والإنكليزية",
    ["لا يوجد خدر حول الشرج أو سلس أو احتباس بول ولا ألم صدر", "لا يوجد حمى او احتباس بول", "ما عنده تعب او ألم صدر", "لا خدر في العجان ولا سلس ولا احتباس، ولا ألم في الصدر",
      "denies saddle anaesthesia or incontinence or chest pain", "المريض ينفي اي سلس او احتباس",
      "the patient denies saddle anesthesia or urinary retention"].map(fk), [[], [], [], [], [], [], []]);
  same("ث.٢٩ج **وما أُثبت يبقى مانعاً**: بعد «لكن» و«يشكو» و«يعاني»، وبعد فاصلة، وقائمةٌ أطول من أربعة بنود، وذكرٌ بلا نفي",
    ["لا يوجد ألم صدر لكن يوجد احتباس بول", "لا ألم صدر ويشكو من احتباس بول", "لا يوجد ألم صدر ويعاني سلس", "لا حمى، احتباس بول منذ أمس",
      "لا يوجد حمى او قيء او ورم او نزيف او تورم او احتباس", "احتباس بول بعد العملية", "ألم في الصدر عند المشي"].map(fk),
    [["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cardiac"]]);
  //  (المراجعة المستقلّة) — **نفيُ فعلٍ لا يمتدّ إلى عرَضٍ بعده**، و«ما زال» و«ما بين» ليستا نفياً، و«و» و"and" و"no" وحدها لا تفتح قائمة.
  same("ث.٢٩هـ **ما يبقى مانعاً بعد نفي فعل**: «لا يستطيع المشي و سلس»، «لا يتحكم بالبراز و احتباس»، «ما زال الألم و سلس»، «ما بين الكتفين أو ألم بالصدر»، «not able to walk and …»",
    ["لا يستطيع المشي و سلس بول منذ أمس", "لا يتحكم بالبراز و احتباس بول", "لا يستطيع المشي او سلس", "لم يتحسن الألم أو احتباس البول منذ العملية",
      "ما زال الألم و سلس البول مستمر", "ألم ما بين الكتفين أو ألم بالصدر عند الجهد", "لا ينام بالليل أو ألم صدر", "not able to walk and chest pain since yesterday",
      "patient not able to walk and incontinent of urine", "no saddle anesthesia or urinary retention",
      "لا يوجد حمى و احتباس بول منذ أمس", "ما عنده غير ألم صدر أو إغماء", "ما عنده بس سلس أو احتباس بول", "بدون علاج هسه سلس او احتباس",
      "بدون مسكن الألم يزيد او اغماء", "صعب نفي احتباس البول", "يحتاج نفي جلطة في الساق", "لا يوجد علاج هسه سلس او احتباس", "بدون علاج منذ يومين او سلس بول"].map((t) => fk(t).length > 0), Array(19).fill(true));
  same("ث.٢٩و **والحملُ كذلك**: «not on any medication and pregnant 12 weeks» مانع", textSafetyHitsOf(minimalExamV3({ core: { pregnant: "no" } }), ["not on any medication and pregnant 12 weeks"]).map((h) => h.key), ["core.pregnant"]);
  {
    const { jobErrorDetailAr, examConfirmDetail } = await import("@shared/physio_agent");
    const d = examConfirmDetail([{ code: "exam_text_safety_conflict", target: "redFlags.cauda_equina,redFlags.cardiac" }]);
    const t = jobErrorDetailAr("exam_confirmation_needed", d) ?? "";
    const legacy = jobErrorDetailAr("exam_confirmation_needed", "redFlags.cauda_equina,redFlags.cardiac") ?? "";
    same("ث.٢٩د **التناقضُ لا يُسمّى «بلا جواب»**: «text:» بمفتاحه، والرسالةُ تسمّي الخانةَ وطريقَ حلّها — والتفصيلُ القديم بلا البادئة كذلك",
      [d, t.includes("بلا جواب"), t.includes("أعراضُ ذيل الفرس") && t.includes("ألمُ الصدر أو الإغماء") && t.includes("راجعتُها"),
        legacy.includes("بلا جواب"), legacy.includes("أعراضُ ذيل الفرس")],
      ["text:redFlags.cauda_equina,text:redFlags.cardiac", false, true, false, true]);
  }
  same("ث.٣٠ الخثرة: **نقصُ الصفيحات وحالُّ الخثرة والجلطةُ الانصماميّة الدماغية ليست خثرةَ ساقٍ أو رئة** — والخثارُ والانصمامُ الرئويّ يبقيان",
    [hitKeys("thrombocytopenia"), hitKeys("received thrombolysis"), hitKeys("cardioembolic stroke"), hitKeys("embolic stroke 2024"),
      hitKeys("pulmonary embolism"), hitKeys("thrombosis left calf")],
    [[], [], [], [], ["redFlags.dvt_pe"], ["redFlags.dvt_pe"]]);
  same("ث.٣١ **«منبّهات» (القهوة) ليست جهازاً مزروعاً، و«جلطة نزفية» ليست مضادَّ تخثّر، و«ورمت رجله» تورّمٌ لا ورم** — والمنبّهُ والنزفُ والورمُ تبقى",
    [hitKeys("يشرب منبهات كثيرة"), hitKeys("جلطة نزفية قبل سنة"), hitKeys("ورمت رجله بعد المشي"),
      hitKeys("منبه دماغي مزروع"), hitKeys("اضطراب نزفي"), hitKeys("نزف دماغي"), hitKeys("ورم في الفخذ")],
    [[], [], [], ["core.implants"], ["core.anticoagulant"], ["core.anticoagulant"], ["core.cancer"]]);
  same("ث.٣١ب **«السكر منظم» و«الضغط منظم» انضباطٌ لا منظّمُ ضربات** — و«عنده منظم ضربات» يبقى",
    [hitKeys("السكر منظم والضغط منظم"), hitKeys("سكري منظم"), hitKeys("ارتفاع الضغط منظم بالعلاج"), hitKeys("عنده منظم ضربات"), hitKeys("منظم ضربات القلب منذ ٢٠٢٠")],
    [[], [], [], ["core.implants"], ["core.implants"]]);
  //  مراجعةُ Codex على #780 — **الاستثناءان لا يُفلتان مانعاً حقيقيّاً**: «منظّم» يتبعه القلبُ جهازٌ ولو سبقه السكر، و«حرقة» بسببٍ أيّاً كانت صيغتُه حرقٌ.
  same("ث.٣١ج **«السكر عنده منظم ضربات القلب» جهازٌ** — والاستثناءُ للانضباط الملاصق وحده",
    [hitKeys("السكر عنده منظم ضربات القلب"), hitKeys("الضغط منظم القلب مزروع"), hitKeys("السكر عنده منظم"), hitKeys("مريض سكري منظم ضربات"),
      hitKeys("بطارية بالقلب"), hitKeys("عنده جهاز تنظيم ضربات القلب"), hitKeys("DM, HTN, PPM"), hitKeys("AICD 2019"), hitKeys("السكري منظمه ضربات"),
      hitKeys("السكر صار منظم"), hitKeys("سكر الدم منظم"), hitKeys("ضغطها عندها منظم")],
    [["core.implants"], ["core.implants"], [], ["core.implants"], ["core.implants"], ["core.implants"], ["core.implants"], ["core.implants"], ["core.implants"], [], [], []]);
  same("ث.٢٦د **«حرقة» بسببٍ مذكور حرقٌ بأيّ صيغة**، وبلا سببٍ ولا وصفٍ عصبيّ تُنبَّه، وبوصفٍ عصبيّ بلا سبب لا",
    [hitKeys("حرقه بسبب الماء الحار"), hitKeys("حرقة سببها المدفأة"), hitKeys("حرقه بالشوربة"), hitKeys("حرقة من المدفأة مع تنميل بعدها"), hitKeys("حرقة في الساق"),
      hitKeys("حرقة كالكهرباء بالقدم ليلا"), hitKeys("حرقهم بالنار"), hitKeys("حرقة درجة ثانية مع خدر حولها"), hitKeys("حرقة قديمة بالساعد تؤلمه بالليل"),
      hitKeys("حرقة بالقدمين بسبب السكري"), hitKeys("حرقة بالساق من الديسك"), hitKeys("مريض حرقة، مع خدر"), hitKeys("ندبة حرقة بالساعد مع تنميل")],
    [["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], [], ["core.skin"], ["core.skin"], ["core.skin"], [], [], [], ["core.skin"]]);
  //  مراجعةُ Codex على #781 — (أ) **الوصفُ العصبيّ قبل «حرقة» في الجملة نفسِها كبعدها**، والعصبيُّ وحده (لا «مع ألم») والمنفيُّ لا يُحسب.
  same("ث.٢٦هـ **«تنميل وحرقة» وصفٌ عصبيّ** — و«لا يوجد تنميل وحرقة» و«مع ألم وحرقة بالجلد» و«تنميل وحرقة من الماء الحار» حرق",
    [hitKeys("تنميل وحرقة بالساق"), hitKeys("خدر مع حرقة بالقدم"), hitKeys("وخز ثم حرقة بالقدمين"), hitKeys("اعتلال اعصاب وحرقة بالقدم"),
      hitKeys("لا يوجد تنميل وحرقة بالساعد"), hitKeys("مع الم وحرقة بالجلد"), hitKeys("تنميل وحرقة من الماء الحار"), hitKeys("ما عنده تنميل، حرقة بالساق")],
    [[], [], [], [], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"]]);
  //  (ب) **«أثر» كلمةٌ كاملة** — «تأثّر» ليست أثرَ حرق.
  same("ث.٢٦و **«حرقة بسبب تأثر الأعصاب» عصبيّ** — و«أثر حرقة» و«حرقة وأثرها» و«الآثار» و«لأثر» حرق",
    [hitKeys("حرقة بسبب تأثر الأعصاب"), hitKeys("حرقة متأثرة بالسكري"), hitKeys("اثر حرقة بالساعد"), hitKeys("حرقة واثرها باق"), hitKeys("حرقة تركت اثارا"),
      hitKeys("حرقة بقيت الاثار"), hitKeys("حرقة ولاثرها لون")],
    [[], [], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"], ["core.skin"]]);
  same("ث.٣٢ **ما أضافه التدقيق**: «ألم بالصدر» و«كسور» تُحسب (كانت تفلت)",
    [hitKeys("ألم بالصدر عند الجهد"), hitKeys("كسور متعددة بالحادث"), hitKeys("مكسور من سنة")], [["redFlags.cardiac"], ["redFlags.fracture"], ["redFlags.fracture"]]);
  same("ث.٣٣ **حالاتُ المكتبة لا تُلتقط من غير معناها** (عنقُ الفخذ وعنقُ الرحم، وضربةُ الشمس، و«بعد الظهر»، والملّي ثانية، و«شلل بلا»، والتنكّس، والعقدُ اللمفية، وقرصُ الفكّ)",
    [libHits("كسر عنق الفخذ"), libHits("fracture neck of femur"), libHits("سرطان عنق الرحم"), libHits("heat stroke"), libHits("يأتي بعد الظهر"), libHits("pulse 100 ms"),
      libHits("شلل بلا سبب"), libHits("تنكس الفقار العنقي").filter((x) => x !== "الرقبة"), libHits("تضخم العقد الليمفاوية"), libHits("TMJ disc displacement")],
    [[], [], [], [], [], [], [], [], [], []]);
  same("ث.٣٣ب وما يبقى حالةً من المكتبة",
    [libHits("ألم في الرقبة"), libHits("stroke 2024"), libHits("ألم الظهر"), libHits("MS relapse"), libHits("شلل بل"), libHits("التهاب الفقار اللاصق"),
      libHits("وذمة ليمفاوية بالذراع"), libHits("lumbar disc")],
    [["الرقبة"], ["الجلطة الدماغية"], ["أسفل الظهر والجذر القطنيّ"], ["التصلّب اللويحيّ"], ["شلل العصب الوجهيّ"], ["التهاب الفقار المحوريّ"], ["الوذمة اللمفية"],
      ["أسفل الظهر والجذر القطنيّ"]]);
  //  تقريرُ وكيل كروم (٢٠٢٦-١٢-٠٥) — **الجذرُ لا يُلتقط داخل كلمةٍ أطول**: «متلازمة الشريط الحرقفي الظنبوبي» أوقفت Bionic AI بتناقض «حرقٍ جلديّ»
  //  والجلدُ سليم. «الحرقفي/الحرقفة/حرقفية» عظمُ الحوض، و«محروقات» وقود، و«حركة سلسة» ليست سلساً، و«صداع عنقودي» ليس رقبة، و«مكسرات» ليست كسراً.
  const skinAndFlags = minimalExamV3({ core: { pregnant: "no" }, redFlags: { fracture: "no", cauda_equina: "no" } });
  const allKeys = (t: string) => textSafetyHitsOf(skinAndFlags, [t]).map((h) => h.key);
  same("ث.٣٤ **«الحرقفي» ليس حرقاً** — والتشخيصُ كما كتبه الفاحص لا يصادم ورقةَ السلامة",
    ["متلازمة الشريط الحرقفي الظنبوبي عند العدّائين", "متلازمة الشريط الحرقفي الظنبوبي", "ألم الحرقفة اليمنى", "كدمة على الشوكة الحرقفية", "التهاب المفصل العجزي الحرقفي",
      "حرقفية", "والحرقفي", "بالحرقفة", "iliotibial band syndrome", "محروقات", "حركة سلسة بعد الجلسة", "مشي سلسا", "صداع عنقودي", "حساسية من المكسرات"].map(allKeys),
    Array(14).fill([]));
  same("ث.٣٤ب **وصيغُ الحرق والحروق والسلس والكسر الحقيقية تبقى مانعة** بسوابقها ولواحقها",
    ["حرق بالساق", "الحرق قديم", "وحرق بالساعد", "حرقت ايده", "حرقها الشاي", "حرقوا ايده", "حرقين بالساق", "انحرقت", "يحرق جلده", "حروق بالقدم", "الحروق قديمة",
      "وبالحروق", "محروق الجلد", "جلد محروقة", "حرقة بالشاي"].map(allKeys),
    Array(15).fill(["core.skin"]));
  //  §4.iz — **قائمةُ اللواحق المسمّاة أسقطت حروقاً حقيقية** (المراجعةُ المستقلّة): الاستثناءُ بالاسم وحده («ف» بعد الجذر، و«محروقات»).
  same("ث.٣٤ب٢ **أفعالُ الحرق بضمائرها وجموعُ الحروق بسوابقها ولواحقها تبقى مانعة**",
    ["حرقني الماء الحار على الساق", "حرقتني المكواة على اليد", "يحرقني", "حرقوها بالزيت", "حرقناه", "حرقتهن", "حرقتيه", "حرقك", "حرقكم",
      "حروقاتها", "حروقهما", "حروقك", "آثار كحروق قديمة", "محروقون", "محروقتان", "محروقتين", "كالمحروق"].map(allKeys),
    Array(17).fill(["core.skin"]));
  same("ث.٣٤ج **السلسُ والكسرُ لا يفلتان بالتضييق**",
    [allKeys("سلس بول"), allKeys("سلسه البول"), allKeys("سلس"), allKeys("زاد سلسه بعد العملية"), allKeys("سلسه الليلي"), allKeys("كسر بالكاحل"), allKeys("ايده مكسره"), allKeys("مكسور من سنة")],
    [["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.cauda_equina"], ["redFlags.fracture"], ["redFlags.fracture"], ["redFlags.fracture"]]);
  same("ث.٣٤د **«عنقودي» ليست رقبة** — و«العنق» و«عنقي» تبقى", [libHits("صداع عنقودي"), libHits("ألم العنق"), libHits("ألم عنقي")], [[], ["الرقبة"], ["الرقبة"]]);

  // ══ النقاطُ الحقيقية ══
  await cleanup();
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع المعاينة الإلزامية'), ($2, 'فرعٌ آخر للمعاينة')`, [B1, B2]);
  const users: [number, string, Record<string, unknown>][] = [
    [SPEC, "physio_specialist", {}], [SPEC2, "physio_specialist", {}],
    [SUP, "branch_manager", { can_supervise_physio: true }], [ADMIN, "admin", {}], [THER, "therapist", {}],
  ];
  for (const [id, role, extra] of users) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true, true)`, [id, `pev2-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
    for (const [k, v] of Object.entries(extra)) await q(`UPDATE system_users SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  const sess = (id: number, role: string, perms: Record<string, unknown> = {}) => hdr({
    userId: id, displayName: `م ${id}`, role, roles: [role], branchId: B1, accessibleBranches: [B1], isAdmin: role === "admin",
    permissions: { canViewPatients: true, ...perms },
  });
  const S = {
    spec: sess(SPEC, "physio_specialist"), spec2: sess(SPEC2, "physio_specialist"),
    sup: sess(SUP, "branch_manager", { canSupervisePhysio: true }), admin: sess(ADMIN, "admin"), ther: sess(THER, "therapist"),
  };

  const app = express();
  app.use(express.json({ limit: "2mb" }));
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

  let seq = 0;
  async function physioPatient(label: string) {
    seq += 1;
    const pid = (await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight, medical_condition,
        branch_id, is_physiotherapy, total_cost, patient_classification, governorate, address, injury_cause, injury_date, presenting_complaint)
      VALUES ($1, $2, 'من شخص آخر', $3, '46', '172', '88', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'الجلوس', '2026-05-01', 'ألم الظهر') RETURNING id`,
      [`${label} ${MARK}`, `0773${String(5000000 + seq * 7919).slice(0, 7)}`, MARK, B1])).rows[0].id;
    await storage.syncPatientCases(pid);
    return Number(pid);
  }
  const examBody = (over: Record<string, unknown> = {}) => ({
    idempotencyKey: randomUUID(), caseType: "physiotherapy", chiefComplaint: "", clinicalFindings: "", plan: "", notes: "ملاحظة الفاحص",
    diagnosis: "ألم أسفل الظهر المزمن غير النوعي",
    prescription: { treatments: [{ treatmentType: "تمارين تأهيلية", sessionCount: 12 }] },
    assessment: completeExamV2(),
    ...over,
  });
  const examCount = async (pid: number) => Number((await q(`SELECT count(*) FROM medical_exams WHERE patient_id = $1`, [pid])).rows[0].count);
  const examsOf = async (pid: number, s = S.spec) => (await call("GET", `/api/medical/patients/${pid}/exams`, s)).json;
  const audits = async (entityId: number) => (await q(`SELECT action, user_id FROM audit_log WHERE entity_type = 'physio_exam_red_flag_review' AND entity_id = $1 ORDER BY id`, [entityId])).rows
    .map((r) => [r.action, Number(r.user_id)]);
  const outbox = async (event: string, since: number) => (await q(`SELECT target_user_ids, exclude_user_id, link_path, text FROM staff_notification_outbox
      WHERE event_type = $1 AND id > $2 ORDER BY id`, [event, since])).rows;
  const maxOutbox = async () => Number((await q(`SELECT COALESCE(max(id), 0) AS m FROM staff_notification_outbox`)).rows[0].m);

  try {
    console.log("\n── ب. التوقيع: الجديدةُ إلزامية ──");
    const p1 = await physioPatient("علي");
    //  §4.hf — **قرارُ المالك ٢٠٢٦-١١-٢٩ («أ»)**: التوقيعُ بلا Bionic AI يعود إلى الاستمارة الأولى بلا إلزام (§4.da) — فتُقبل الأولى ناقصةً، وبلا استمارة كما كان؛
    //  والثالثةُ (قسمُ Bionic AI) إلزاميةٌ كما هي: فارغةً ⟵ ٤٠٠ يسمّي المعدنَ الذي يُسأل فيه دائماً، لا مجموعةَ التشخيص الاختيارية.
    const p0 = await physioPatient("الأولى بلا مساعد");
    const v1Sign = await call("POST", `/api/medical/patients/${p0}/exams`, S.spec, examBody({ assessment: { ...emptyInitialAssessment(), painBest: 2, painWorst: 6, sensation: "intact", plan: ["rom"] } }));
    const v1Row = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [v1Sign.json?.id ?? 0])).rows[0];
    same("ب.١ **الاستمارةُ الأولى في توقيعٍ جديد ⟵ تُقبل بلا إلزام** (`BC-PT-01`، «لم يستخدم المساعد الذكي»، ما كتبه الفاحصُ محفوظ)",
      [v1Sign.status, v1Row?.assessment?.form, v1Row?.assessment?.aiAssisted, v1Row?.assessment?.painWorst], [200, "BC-PT-01", false, 6]);
    const noAssess = await call("POST", `/api/medical/patients/${p0}/exams`, S.spec, examBody({ assessment: undefined }));
    same("ب.٢ وبلا استمارة (عميلٌ قديم) ⟵ تُقبل بلا تقييم كما كانت (§4.da)", [noAssess.status, (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [noAssess.json?.id ?? 0])).rows[0]?.assessment ?? null],
      [200, null]);
    const v3Empty = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, examBody({ assessment: { ...emptyExamV3() } }));
    same("ب.٢ب **والثالثةُ (قسمُ Bionic AI) فارغةً ⟵ ٤٠٠ `assessment_incomplete`** يسمّي المعدن لا المجموعة، ولا صفّ",
      [v3Empty.status, v3Empty.json?.code, Array.isArray(v3Empty.json?.missing) && v3Empty.json.missing.includes("core.metalInField")
        && !v3Empty.json.missing.includes("core.group"), await examCount(p1)], [400, "assessment_incomplete", true, 0]);
    const partial = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, examBody({ assessment: completeExamV2({ core: { weightKg: null, sex: "female", ageYears: 30 } }) }));
    same("ب.٣ **والناقصُ يُسمّى بمفتاحه واسمه العربيّ**", [partial.status, partial.json?.code, partial.json?.missing, partial.json?.missingLabels],
      [400, "assessment_incomplete", ["core.pregnant", "core.breastfeeding", "core.weightKg"], ["حامل", "ترضع", "الوزن"]]);
    const noDx = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, examBody({ diagnosis: " " }));
    same("ب.٣ب **والتشخيصُ نصّاً إلزاميّ** (كان لا يمنع في الأولى)", [noDx.status, noDx.json?.missing], [400, ["diagnosis"]]);
    const invalid = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, examBody({ assessment: completeExamV2({ core: { fac: "7" } }) }));
    same("ب.٤ وقيمةٌ غيرُ صالحة ⟵ `assessment_invalid`", [invalid.status, invalid.json?.code, invalid.json?.missing, await examCount(p1)], [400, "assessment_invalid", ["core.fac"], 0]);
    const youngTyped = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, examBody({ assessment: completeExamV2({ core: { ageYears: 15 } }) }));
    same("ب.٤ب **والعمرُ يخالف عمرَ الملفّ عبر حدّ سلامة** (١٥ والملفُّ ٤٦ — صفائحُ النموّ) ⟵ ٤٠٠ يسمّي العمر، ولا صفّ",
      [youngTyped.status, youngTyped.json?.code, youngTyped.json?.missing, /عمرَ الملفّ/.test(youngTyped.json?.error ?? ""), await examCount(p1)],
      [400, "assessment_invalid", ["core.ageYears"], true, 0]);

    const key = randomUUID();
    const body = examBody({ idempotencyKey: key, assessment: completeExamV2({ core: { pregnant: "yes" } }) });
    const ok = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, body);
    const row = (await q(`SELECT assessment, diagnosis FROM medical_exams WHERE id = $1`, [ok.json?.id])).rows[0];
    same("ب.٥ **الكاملةُ تُوقَّع**: الرمزُ والنواةُ والوحدةُ والعلاماتُ مختومةٌ مع المعاينة، وما لا ينطبق ممحوّ",
      [ok.status, row?.assessment?.form, row?.assessment?.core?.group, row?.assessment?.module?.startBack, row?.assessment?.redFlags?.cauda_equina,
        row?.assessment?.core?.pregnant, row?.assessment?.painBest, Boolean(row?.assessment?.onsetAtSigning)],
      [200, PT_FORM_CODE_V2, "lumbar", "medium", "no", null, null, true]);
    const replay = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, body);
    same("ب.٦ إعادةُ الإرسال بالمفتاح نفسِه ⟵ الصفُّ نفسُه", [replay.status, replay.json?.id, replay.json?.created, await examCount(p1)], [200, ok.json?.id, false, 1]);
    const conflict = await call("POST", `/api/medical/patients/${p1}/exams`, S.spec, { ...body, assessment: completeExamV2({ core: { painNow: 2 } }) });
    same("ب.٧ **والمفتاحُ نفسُه بمحتوى ثانيةٍ آخر تعارضٌ** — المحتوى الإلزاميّ جزءٌ من بصمة التطابق", [conflict.status, conflict.json?.code], [409, "idempotency_conflict"]);
    const g1 = await examsOf(p1);
    same("ب.٨ ملفُّ المريض يقرأ الثانيةَ وبوّابتَها: «بلا علاماتٍ حمراء» ولا طلب",
      [g1?.exams?.[0]?.assessment?.form, g1?.exams?.[0]?.agentGate?.code, g1?.exams?.[0]?.redFlagReview, g1?.canApproveRedFlags], [PT_FORM_CODE_V2, "clear", null, false]);
    const sheet = (await call("GET", `/api/patients/${p1}/physio-sheet`, S.admin)).json;
    same("ب.٩ **وورقةُ العلاج الطبيعي تقرأ الثانية** بسطرها", [sheet?.exams?.[0]?.assessment?.form, /أسفل الظهر/.test(sheet?.exams?.[0]?.assessmentSummary ?? "")], [PT_FORM_CODE_V2, true]);

    console.log("\n── ج. التنقيح: القديمُ كما كان، والثانيةُ كاملة ──");
    const p2 = await physioPatient("قديم");
    const caseId = Number((await q(`SELECT id FROM patient_cases WHERE patient_id = $1 AND case_type = 'physiotherapy'`, [p2])).rows[0].id);
    const oldV1 = { ...emptyInitialAssessment(), painBest: 2, painWorst: 6, sensation: "intact", plan: ["rom"] };
    const v1Id = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment)
      VALUES ($1, $2, 'physiotherapy', $3, $4, 'أخصائيّ', 'قديم', '{}'::jsonb, $5::jsonb) RETURNING id`, [p2, caseId, B1, SPEC, JSON.stringify(oldV1)])).rows[0].id);
    const reV1 = await call("PATCH", `/api/medical/exams/${v1Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "قديم", prescription: {},
      assessment: { ...oldV1, sensation: null, plan: [] } });
    same("ج.١ **معاينةٌ قديمة (`BC-PT-01`) تُنقَّح كما كانت بلا إلزام**", [reV1.status, (await q(`SELECT version, assessment FROM medical_exams WHERE id = $1`, [v1Id])).rows.map((r) => [r.version, r.assessment.form, r.assessment.sensation])[0]],
      [200, [2, PT_FORM_CODE, null]]);
    const upgradeBad = await call("PATCH", `/api/medical/exams/${v1Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "قديم", prescription: {}, assessment: completeExamV2({ core: { group: null } }) });
    same("ج.٢ ومَن رقّاها إلى الثانية يُفحَص بإلزامها", [upgradeBad.status, upgradeBad.json?.code], [400, "assessment_incomplete"]);
    const upgrade = await call("PATCH", `/api/medical/exams/${v1Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "قديم", prescription: {}, assessment: completeExamV2() });
    same("ج.٣ والكاملةُ ترقّيها", [upgrade.status, (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [v1Id])).rows[0].assessment.form], [200, PT_FORM_CODE_V2]);
    const v2Id = Number(ok.json?.id);
    const down = await call("PATCH", `/api/medical/exams/${v2Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, assessment: oldV1 });
    same("ج.٤ **والثانيةُ لا تعود إلى الأولى** — ٤٠٠ بلا نسخة", [down.status, down.json?.code, (await q(`SELECT version FROM medical_exams WHERE id = $1`, [v2Id])).rows[0].version],
      [400, "assessment_invalid", 1]);
    const v2Partial = await call("PATCH", `/api/medical/exams/${v2Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, assessment: completeExamV2({ core: { botox: null } }) });
    same("ج.٥ والثانيةُ ناقصةً في التنقيح ⟵ ٤٠٠", [v2Partial.status, v2Partial.json?.missing], [400, ["core.botox"]]);
    const v2Rev = await call("PATCH", `/api/medical/exams/${v2Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, assessment: completeExamV2({ core: { painNow: 3 } }) });
    same("ج.٦ وكاملةً تُنقَّح والنسخةُ السابقة محفوظة", [v2Rev.status, (await q(`SELECT version, assessment FROM medical_exams WHERE id = $1`, [v2Id])).rows[0].assessment.core.painNow,
      (await q(`SELECT assessment FROM medical_exam_revisions WHERE exam_id = $1 ORDER BY version DESC LIMIT 1`, [v2Id])).rows[0].assessment.core.painNow], [200, 3, 5]);
    const noDxRev = await call("PATCH", `/api/medical/exams/${v2Id}`, S.spec, { caseType: "physiotherapy", notes: "x", prescription: {} });
    same("ج.٧ **وتنقيحٌ بلا تقييمٍ يُبقي المخزَّن لا يمحو التشخيصَ الإلزاميّ** — ٤٠٠ يسمّيه، بلا نسخةٍ جديدة",
      [noDxRev.status, noDxRev.json?.code, noDxRev.json?.missing, (await q(`SELECT version, diagnosis FROM medical_exams WHERE id = $1`, [v2Id])).rows.map((r) => [r.version, r.diagnosis])[0]],
      [400, "assessment_incomplete", ["diagnosis"], [2, "د"]]);

    console.log("\n── د. العلامةُ الحمراء: الطلبُ والقرار ──");
    const p3 = await physioPatient("ذيل الفرس");
    //  §4.iv — دورةُ الاعتماد بعلامةٍ في اليوم نفسه (العدوى): الطارئةُ إحالةٌ لا يفتحها اعتماد (ط.*).
    const red = await call("POST", `/api/medical/patients/${p3}/exams`, S.spec, examBody({ assessment: completeExamV2({ redFlags: { infection: "yes" } }) }));
    const redId = Number(red.json?.id);
    same("د.١ **معاينةٌ بعلامةٍ حمراء تُحفظ** — والوكيلُ موقوف بلا طلب", [red.status, (await examsOf(p3))?.exams?.[0]?.agentGate?.code], [200, "red_flag_unreviewed"]);
    const byTher = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.ther, { examinerNote: "قديم" });
    const bySpec2 = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec2, { examinerNote: "قديم" });
    same("د.٢ **لا يرسلها للاعتماد إلّا كاتبُها أو معتمِد**: المعالجُ وأخصائيٌّ آخر ⟵ ٤٠٣", [byTher.status, byTher.json?.code, bySpec2.status, bySpec2.json?.code],
      [403, "not_examiner", 403, "not_examiner"]);
    const noNote = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec, { examinerNote: "  " });
    same("د.٣ **ملاحظةُ الفاحص إلزامية**", [noNote.status, noNote.json?.code], [400, "examiner_note_required"]);
    const specSelf = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec, { examinerNote: "قديم", decision: "approve", decisionNote: "x" });
    same("د.٤ وكاتبٌ ليس معتمِداً لا يقرّر في الخطوة نفسِها", [specSelf.status, specSelf.json?.code], [403, "not_approver"]);
    const before = await maxOutbox();
    const req1 = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec, { examinerNote: "الخدر قديم منذ العملية ولم يتغيّر، ولا احتباس." });
    const pendingRows = await outbox("physio_exam_red_flag_pending", before);
    same("د.٥ **«أرسل للاعتماد»** ⟵ طلبٌ معلَّق بلقطة العلامات، وسطرُ تدقيق، وتلغرامُ المعتمِدين عامّاً بلا الفاحص وإلى صفحة الاعتمادات",
      [req1.status, req1.json?.status, req1.json?.flags?.map((f: any) => f.key), await audits(req1.json?.id),
        pendingRows.length, pendingRows[0]?.exclude_user_id, pendingRows[0]?.link_path, /الخدر قديم/.test(pendingRows[0]?.text ?? ""), (await examsOf(p3))?.exams?.[0]?.agentGate?.code],
      [201, "pending", ["infection"], [["request", SPEC]], 1, SPEC, "/physio/approvals", true, "red_flag_pending"]);
    const again = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec, { examinerNote: "ثانية" });
    same("د.٦ **طلبٌ مفتوحٌ واحد لكلّ معاينة**", [again.status, again.json?.code], [409, "review_pending"]);
    const listTher = await call("GET", "/api/physio/red-flag-reviews", S.ther);
    const listSup = await call("GET", "/api/physio/red-flag-reviews", S.sup);
    const count = await call("GET", "/api/physio/red-flag-reviews/pending-count", S.sup);
    same("د.٧ القائمةُ والشارةُ للمعتمِد وحده", [listTher.status, (listSup.json?.rows ?? []).some((r: any) => r.examId === redId), count.json?.count >= 1,
      (await call("GET", "/api/physio/red-flag-reviews/pending-count", S.ther)).status], [403, true, true, 403]);
    const decTher = await call("POST", `/api/physio/red-flag-reviews/${req1.json?.id}/decide`, S.ther, { decision: "approve", note: "x" });
    const decSpec = await call("POST", `/api/physio/red-flag-reviews/${req1.json?.id}/decide`, S.spec, { decision: "approve", note: "x" });
    same("د.٨ **القرارُ للمعتمِد وحده** — المعالجُ والفاحصُ نفسُه ⟵ ٤٠٣", [decTher.status, decSpec.status, decSpec.json?.code], [403, 403, "not_approver"]);
    const decNoNote = await call("POST", `/api/physio/red-flag-reviews/${req1.json?.id}/decide`, S.sup, { decision: "approve", note: " " });
    same("د.٩ **ملاحظةُ الاعتماد إلزامية**", [decNoNote.status, decNoNote.json?.code], [400, "decision_note_required"]);
    const b2 = await maxOutbox();
    const approve = await call("POST", `/api/physio/red-flag-reviews/${req1.json?.id}/decide`, S.sup, { decision: "approve", note: "رنين قبل شهر بلا انضغاط. بلا شدّ ولا تقويم." });
    const decided = await outbox("physio_exam_red_flag_decided", b2);
    const gate = await examAgentGate(redId);
    same("د.١٠ **الاعتماد** ⟵ سطرُ تدقيق، وتلغرامٌ موجَّهٌ إلى الفاحص وحده، والبوّابةُ تفتح وملاحظةُ الاعتماد قيدٌ للوكيل",
      [approve.status, approve.json?.status, await audits(req1.json?.id), decided.map((r) => r.target_user_ids), gate.allowed, gate.code, gate.decisionNote],
      [200, "approved", [["request", SPEC], ["approve", SUP]], [[SPEC]], true, "red_flag_approved", "رنين قبل شهر بلا انضغاط. بلا شدّ ولا تقويم."]);
    const twice = await call("POST", `/api/physio/red-flag-reviews/${req1.json?.id}/decide`, S.sup, { decision: "reject", note: "x" });
    same("د.١١ والمحسومُ لا يُحسم ثانيةً", [twice.status, twice.json?.code], [409, "review_decided"]);
    const already = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec, { examinerNote: "ثانية" });
    same("د.١٢ والمعتمَدةُ لا تُطلب ثانيةً ما لم تتغيّر العلامات", [already.status, already.json?.code], [409, "already_approved"]);
    const clean = await call("POST", `/api/physio/exams/${v2Id}/red-flag-review`, S.spec, { examinerNote: "لا شيء" });
    same("د.١٣ وبلا علامةٍ حمراء لا طلب", [clean.status, clean.json?.code], [409, "no_red_flags"]);

    //  التنقيحُ يضيف علامةً ⟵ الاعتمادُ القديم لا يغطّيها.
    await call("PATCH", `/api/medical/exams/${redId}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {},
      assessment: completeExamV2({ redFlags: { infection: "yes", cancer_suspicion: "yes" } }) });
    same("د.١٤ **علامةٌ أُضيفت بتنقيحٍ بعد الاعتماد** ⟵ «تغيّرت» والوكيلُ موقوفٌ حتى اعتمادٍ جديد", (await examAgentGate(redId)).code, "red_flag_changed");
    const reReq = await call("POST", `/api/physio/exams/${redId}/red-flag-review`, S.spec, { examinerNote: "حمّى جديدة" });
    same("د.١٤ب ويُطلب اعتمادُها", [reReq.status, reReq.json?.flags?.map((f: any) => f.key)], [201, ["infection", "cancer_suspicion"]]);
    const cleared = await call("PATCH", `/api/medical/exams/${redId}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, assessment: completeExamV2() });
    same("د.١٥ **«لا» بتنقيحٍ والطلبُ معلَّق لا تفتح البوّابة** (مراجعةُ المرحلة الأولى) — يقرّر المعتمِدُ وحده",
      [cleared.status, (await examAgentGate(redId)).code], [200, "red_flag_pending"]);
    const countBefore = (await call("GET", "/api/physio/red-flag-reviews/pending-count", S.sup)).json?.count;
    const cancelled = await call("POST", `/api/medical/exams/${redId}/cancel`, S.spec, { reason: "معاينةٌ على المريض الخطأ" });
    same("د.١٦ **ومعاينةٌ أُلغيت وطلبُها معلَّق تخرج من «اعتمادات العلاج الطبيعي» وشارتها** — لا يبقى ما لا يُحسم",
      [cancelled.status < 300, ((await call("GET", "/api/physio/red-flag-reviews", S.sup)).json?.rows ?? []).some((r: any) => r.examId === redId),
        (await call("GET", "/api/physio/red-flag-reviews/pending-count", S.sup)).json?.count, (await examAgentGate(redId)).code],
      [true, false, countBefore - 1, "exam_cancelled"]);

    console.log("\n── هـ. الرفض والاعتمادُ في الخطوة نفسِها ──");
    const p4 = await physioPatient("رفض");
    const red2 = await call("POST", `/api/medical/patients/${p4}/exams`, S.spec, examBody({ assessment: completeExamV2({ redFlags: { cancer_suspicion: "yes" } }) }));
    const r2 = await call("POST", `/api/physio/exams/${red2.json?.id}/red-flag-review`, S.spec, { examinerNote: "نقص وزن" });
    const rej = await call("POST", `/api/physio/red-flag-reviews/${r2.json?.id}/decide`, S.admin, { decision: "reject", note: "إلى الطبيب أوّلاً" });
    same("هـ.١ **الرفض** ⟵ تتوقّف والبوّابةُ مغلقة", [rej.status, rej.json?.status, (await examAgentGate(Number(red2.json?.id))).code], [200, "rejected", "red_flag_rejected"]);
    const reAfterRej = await call("POST", `/api/physio/exams/${red2.json?.id}/red-flag-review`, S.spec, { examinerNote: "ثانية" });
    same("هـ.٢ **والمرفوضُ لا يعود بيد الفاحص**", [reAfterRej.status, reAfterRej.json?.code], [403, "rejected_needs_approver"]);
    const red2Id = Number(red2.json?.id);
    const unflag = await call("PATCH", `/api/medical/exams/${red2Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, assessment: completeExamV2() });
    same("هـ.٢ب **وقلبُ «نعم» إلى «لا» بعد الرفض لا يفتحها** (مراجعةُ المرحلة الأولى)", [unflag.status, (await examAgentGate(red2Id)).code], [200, "red_flag_rejected"]);
    const fresh = await call("POST", `/api/medical/patients/${p4}/exams`, S.spec, examBody());
    same("هـ.٢ج **ولا معاينةٌ جديدة كلُّ أجوبتها «لا»** — الرفضُ على مستوى المريض، في البوّابة وفي ملفّه",
      [fresh.status, (await examAgentGate(Number(fresh.json?.id))).code, (await examsOf(p4))?.exams?.find((e: any) => e.id === Number(fresh.json?.id))?.agentGate?.code],
      [200, "red_flag_other_exam", "red_flag_other_exam"]);
    const b4 = await maxOutbox();
    const supRe = await call("POST", `/api/physio/exams/${red2Id}/red-flag-review`, S.sup, { examinerNote: "لا تُنسب إليه", decision: "approve", decisionNote: "سليمٌ بعد الفحوص" });
    same("هـ.٣ **ويعود بيد معتمِد** — قرارٌ مباشر بملاحظة قراره وحدها (لا «ملاحظةَ فاحص» عن غيره) ولو مُحيت العلامات، والفاحصُ يعلم، والمعاينتان تُفتحان",
      [supRe.status, supRe.json?.status, supRe.json?.examinerNote, (await outbox("physio_exam_red_flag_decided", b4)).map((r) => r.target_user_ids),
        (await examAgentGate(red2Id)).allowed, (await examAgentGate(Number(fresh.json?.id))).code],
      [201, "approved", null, [[SPEC]], true, "clear"]);

    const p5 = await physioPatient("سليم يفحص");
    const bySup = await call("POST", `/api/medical/patients/${p5}/exams`, S.sup, examBody({ assessment: completeExamV2({ redFlags: { suicide: "yes" } }) }));
    const supNoDec = await call("POST", `/api/physio/exams/${bySup.json?.id}/red-flag-review`, S.sup, { examinerNote: "أفكار عابرة", decision: "approve", decisionNote: "" });
    same("هـ.٤ **المعتمِدُ الفاحصُ يقرّر في الخطوة نفسِها بملاحظةٍ إلزامية**", [bySup.status, supNoDec.status, supNoDec.json?.code], [200, 400, "decision_note_required"]);
    const b3 = await maxOutbox();
    const supSelf = await call("POST", `/api/physio/exams/${bySup.json?.id}/red-flag-review`, S.sup, { examinerNote: "أفكار عابرة", decision: "approve", decisionNote: "أُبلغ الطبيب، لا خطّة لإيذاء" });
    same("هـ.٥ وبها يكفي اعتمادُه — بلا انتظارٍ ولا تنبيهِ انتظار، وسطرُ تدقيقٍ واحد",
      [supSelf.status, supSelf.json?.status, (await outbox("physio_exam_red_flag_pending", b3)).length, await audits(supSelf.json?.id), (await examAgentGate(Number(bySup.json?.id))).allowed],
      [201, "approved", 0, [["request_and_approve", SUP]], true]);
    let dbGuard = "";
    try { await q(`INSERT INTO physio_exam_red_flag_reviews (exam_id, patient_id, flags, status, examiner_note) VALUES ($1, $2, '[]'::jsonb, 'approved', 'x')`, [bySup.json?.id, p5]); }
    catch (e: any) { dbGuard = String(e?.constraint ?? e?.message); }
    let oneOpen = "";
    try {
      await q(`INSERT INTO physio_exam_red_flag_reviews (exam_id, patient_id, flags, examiner_note) VALUES ($1, $2, '[]'::jsonb, 'x'), ($1, $2, '[]'::jsonb, 'y')`, [bySup.json?.id, p5]);
    } catch (e: any) { oneOpen = String(e?.constraint ?? e?.message); }
    same("هـ.٦ **والقاعدةُ تحرس**: قرارٌ بلا ملاحظة يُردّ، ومعلَّقان لمعاينةٍ واحدة يُردّان", [dbGuard, oneOpen], ["ck_pefr_decided", "uq_pefr_one_open"]);
    let noNotePending = "";
    try { await q(`INSERT INTO physio_exam_red_flag_reviews (exam_id, patient_id, flags) VALUES ($1, $2, '[]'::jsonb)`, [bySup.json?.id, p5]); }
    catch (e: any) { noNotePending = String(e?.constraint ?? e?.message); }
    same("هـ.٦ب ولا معلَّقَ بلا ملاحظة مرسِله", noNotePending, "ck_pefr_pending_note");

    const p6 = await physioPatient("نيابة");
    const red6 = await call("POST", `/api/medical/patients/${p6}/exams`, S.spec, examBody({ assessment: completeExamV2({ redFlags: { infection: "yes" } }) }));
    const onBehalf = await call("POST", `/api/physio/exams/${red6.json?.id}/red-flag-review`, S.sup, { examinerNote: "أرسلها عنه — حمّى خفيفة" });
    const b6 = await maxOutbox();
    const dec6 = await call("POST", `/api/physio/red-flag-reviews/${onBehalf.json?.id}/decide`, S.admin, { decision: "reject", note: "إلى الطبيب اليوم" });
    same("هـ.٧ **معتمِدٌ أرسلها عن الفاحص ⟵ القرارُ يصل الاثنين** (مراجعةُ المرحلة الأولى: كان يصل المرسِلَ وحده)",
      [onBehalf.status, dec6.status, (await outbox("physio_exam_red_flag_decided", b6)).map((r) => [...r.target_user_ids].sort((a: number, b: number) => a - b))],
      [201, 200, [[SUP, SPEC].sort((a, b) => a - b)]]);

    //  **النطاقُ بفرع تسجيل المريض** — معاينةٌ في فرعٍ آخر لمريضٍ من فرع الفاحص يرسلها فاحصُها.
    const p7 = await physioPatient("فرع المعاينة");
    const case7 = Number((await q(`SELECT id FROM patient_cases WHERE patient_id = $1 AND case_type = 'physiotherapy'`, [p7])).rows[0].id);
    const ex7 = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment)
      VALUES ($1, $2, 'physiotherapy', $3, $4, 'أخصائيّ', 'د', '{}'::jsonb, $5::jsonb) RETURNING id`,
      [p7, case7, B2, SPEC, JSON.stringify(completeExamV2({ redFlags: { cardiac: "yes" } }))])).rows[0].id);
    const scoped = await call("POST", `/api/physio/exams/${ex7}/red-flag-review`, S.spec, { examinerNote: "خفقانٌ عند الجهد" });
    same("هـ.٨ **النطاقُ بفرع تسجيل المريض لا بفرع المعاينة** — فاحصُ فرع المريض يرسلها", [scoped.status, scoped.json?.status], [201, "pending"]);

    console.log("\n── طخ. الطارئةُ والمجهولُ على الخادم (§4.iv) ──");
    {
      //  حالةُ الاختبار الرابعة على الخادم: ذيلُ الفرس «نعم» والورقةُ فارغة ⟵ تُوقَّع، وتُرسَل للاعتماد (توثيقُ الإحالة)، والوكيلُ موقوفٌ بالإحالة ولو اعتُمدت.
      const pE = await physioPatient("طارئة");
      const sparse: PhysioExamV2 = { ...emptyExamV3(), core: { ...emptyExamV3().core, sex: "male", ageYears: 46 }, redFlags: { cauda_equina: "yes" } };
      const sE = await call("POST", `/api/medical/patients/${pE}/exams`, S.spec, examBody({ diagnosis: "ألم أسفل الظهر مع خدر العجان", assessment: sparse }));
      const eId = Number(sE.json?.id);
      const stored = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [eId])).rows[0]?.assessment;
      same("طخ.١ **معاينةٌ بعلامةٍ طارئة تُوقَّع بالتشخيص والجنس والعمر** — والعلامةُ محفوظة، والوكيلُ موقوفٌ بالإحالة لا بـ«ناقصة»",
        [sE.status, stored?.redFlags?.cauda_equina, (await examAgentGate(eId)).code, (await examsOf(pE))?.exams?.[0]?.agentGate?.code], [200, "yes", "red_flag_emergency", "red_flag_emergency"]);
      const rq = await call("POST", `/api/physio/exams/${eId}/red-flag-review`, S.spec, { examinerNote: "أُحيل إلى طوارئ مستشفى فيه رنين الساعة ١٠:٣٠" });
      const ap = await call("POST", `/api/physio/red-flag-reviews/${rq.json?.id}/decide`, S.sup, { decision: "approve", note: "وُثّقت الإحالة" });
      same("طخ.٢ **وتُرسَل للاعتماد بلا خانات علاج** (توثيقُ الإحالة) — **والاعتمادُ لا يفتح الخطّة**",
        [rq.status, rq.json?.flags?.map((f: any) => f.key), ap.status, (await examAgentGate(eId)).code, (await examAgentGate(eId)).allowed],
        [201, ["cauda_equina"], 200, "red_flag_emergency", false]);
      const unflag = await call("PATCH", `/api/medical/exams/${eId}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, baseVersion: 1,
        assessment: { ...sparse, redFlags: { cauda_equina: "no" } } });
      const revDx = await call("PATCH", `/api/medical/exams/${eId}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "ذيل الفرس — أُحيل", prescription: {}, baseVersion: 1 });
      same("طخ.٣ **ورفعُ الطارئة بتنقيحٍ يعيد الإلزامَ كلَّه** (٤٠٠ بأسمائه) — وتنقيحُ التشخيص وحده بلا تقييمٍ يمرّ والطارئةُ باقية",
        [unflag.status, unflag.json?.code, (unflag.json?.missing ?? []).length >= 20, revDx.status], [400, "assessment_incomplete", true, 200]);
      const pS = await physioPatient("ناقصٌ بلا طارئة");
      const sS = await call("POST", `/api/medical/patients/${pS}/exams`, S.spec, examBody({ assessment: { ...sparse, redFlags: { infection: "yes" } } }));
      same("طخ.٤ **وعلامةٌ غيرُ طارئة لا تختصر الإلزام**", [sS.status, sS.json?.code], [400, "assessment_incomplete"]);
      //  المجهول: العلامةُ «لم تُفحص» والتاريخُ «غير معروف» يُحفظان، والوكيلُ يسمّي الفحص.
      const pU = await physioPatient("مجهول");
      const aU = minimalExamV3({ core: { steroidInjection: "yes" }, redFlags: { dvt_pe: "unknown", cancer_suspicion: "unknown" }, top: { sheetUnknown: ["steroidInjectionDate"] } });
      const sU = await call("POST", `/api/medical/patients/${pU}/exams`, S.spec, examBody({ assessment: aU }));
      const stU = (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [sU.json?.id])).rows[0]?.assessment;
      const gU = await examAgentGate(Number(sU.json?.id));
      same("طخ.٥ **«غير معروف — لم يُفحص» و«غير معروف / لم يُقَس» تُحفظان كما هما** (لا تصيران «لا») — والبوّابةُ تسمّي فحصَ الخثرة",
        [sU.status, stU?.redFlags?.dvt_pe, stU?.redFlags?.cancer_suspicion, stU?.sheetUnknown, stU?.core?.steroidInjectionDate ?? null, gU.code,
          gU.reason.includes("اشتباهُ خثرة")], [200, "unknown", "unknown", ["steroidInjectionDate"], null, "red_flag_unknown", true]);
      const noReview = await call("POST", `/api/physio/exams/${sU.json?.id}/red-flag-review`, S.spec, { examinerNote: "x" });
      same("طخ.٦ **والعلامةُ التي لم تُفحص لا تُرسَل للاعتماد** (ليست «نعم») — تُفحص وتُجاب", [noReview.status, noReview.json?.code], [409, "no_red_flags"]);
    }

    console.log("\n── و. الدمجُ والحذف ──");
    const src = await physioPatient("مصدر");
    const dst = await physioPatient("هدف");
    const srcExam = await call("POST", `/api/medical/patients/${src}/exams`, S.spec, examBody({ assessment: completeExamV2({ redFlags: { dvt_pe: "yes" } }) }));
    const srcReq = await call("POST", `/api/physio/exams/${srcExam.json?.id}/red-flag-review`, S.spec, { examinerNote: "ساقٌ متورّمة" });
    let mergeErr = "";
    try { await storage.mergePatients(src, dst); } catch (e: any) { mergeErr = String(e?.message ?? e); }
    same("و.١ **الدمجُ ينقل الطلبَ مع معاينته إلى الملفّ الهدف** — والمعلَّقُ يبقى معلَّقاً",
      [mergeErr, (await q(`SELECT patient_id, status FROM physio_exam_red_flag_reviews WHERE id = $1`, [srcReq.json?.id])).rows.map((r) => [Number(r.patient_id), r.status])],
      ["", [[dst, "pending"]]]);
    let delErr = "";
    try { await storage.deletePatient(dst); } catch (e: any) { delErr = String(e?.message ?? e); }
    same("و.٢ **حذفُ المريض كاملاً يحذف طلباته قبل معايناته** — بلا عطب مفتاح",
      [delErr, Number((await q(`SELECT count(*) FROM physio_exam_red_flag_reviews WHERE id = $1`, [srcReq.json?.id])).rows[0].count),
        Number((await q(`SELECT count(*) FROM patients WHERE id = $1`, [dst])).rows[0].count)], ["", 0, 0]);

    console.log("\n── ث. الإصدارُ الثالث على الخادم ──");
    const pV3 = await physioPatient("كعب");
    const v3Body = (a: PhysioExamV2, over: Record<string, unknown> = {}) => examBody({ diagnosis: "ألمٌ في الكعب الأيمن منذ شهرين، يسوء صباحاً", assessment: a, ...over });
    const s3 = await call("POST", `/api/medical/patients/${pV3}/exams`, S.spec, v3Body(minimalExamV3(), { redFlagsBulkNo: true }));
    const r3 = (await q(`SELECT version, assessment FROM medical_exams WHERE id = $1`, [s3.json?.id])).rows[0];
    same("ث.٩ **تُوقَّع بالتشخيص الحرّ وورقة السلامة وحدهما** — الإصدارُ ٣ مختوم، و«لا شيء ممّا يلي» في التدقيق",
      [s3.status, r3?.assessment?.version, r3?.assessment?.core?.group, Object.keys(r3?.assessment?.redFlags ?? {}).length,
        Boolean((await q(`SELECT 1 FROM audit_log WHERE entity_type = 'medical_exam' AND entity_id = $1 AND action = 'create' AND (new_values::jsonb) ? 'redFlagsBulkNo'`, [String(s3.json?.id)])).rows.length),
        (await examsOf(pV3))?.exams?.[0]?.agentGate?.code], [200, 3, null, V2_RED_FLAGS.length, true, "clear"]);
    const s3bad = await call("POST", `/api/medical/patients/${pV3}/exams`, S.spec, v3Body(minimalExamV3({ core: { metalInField: null, anticoagulant: [] } })));
    same("ث.٩ب **بندٌ ناقص من ورقة السلامة ⟵ ٤٠٠ بمفتاحه واسمه** ولا صفّ",
      [s3bad.status, s3bad.json?.code, s3bad.json?.missing, s3bad.json?.missingLabels, await examCount(pV3)],
      [400, "assessment_incomplete", ["core.metalInField", "core.anticoagulant"], ["معدنٌ في منطقة العلاج", "مضادّاتُ التخثّر أو اضطرابُ نزف"], 1]);
    const id3 = Number(s3.json?.id);
    const pat3 = (over: Record<string, unknown>) => ({ caseType: "physiotherapy", notes: "ملاحظة", diagnosis: "ألمٌ في الكعب الأيمن", prescription: {}, ...over });
    const noBase = await call("PATCH", `/api/medical/exams/${id3}`, S.spec, pat3({ assessment: minimalExamV3({ core: { diabetes: "no" } }) }));
    const stale = await call("PATCH", `/api/medical/exams/${id3}`, S.spec, pat3({ baseVersion: 7, assessment: minimalExamV3({ core: { diabetes: "no" } }) }));
    const good = await call("PATCH", `/api/medical/exams/${id3}`, S.spec, pat3({ baseVersion: 1, assessment: minimalExamV3({ core: { diabetes: "no" } }) }));
    same("ث.١٠ **تنقيحُ الثالثة يحمل نسختَه**: بلا رقمٍ ⟵ ٤٠٠، وقديمٌ ⟵ ٤٠٩، والصحيحُ ⟵ ٢٠٠ والنسخةُ ٢",
      [noBase.status, noBase.json?.code, stale.status, stale.json?.code, good.status, good.json?.version], [400, "base_version_required", 409, "exam_version_changed", 200, 2]);
    //  §4.hd (مراجعة Codex على #779) — **النسخةُ والقسمُ ذرّةٌ واحدة**: تعديلٌ آخر (أو جوابٌ لـ Bionic AI) يلتزم بعد فحوص ما قبل الكتابة
    //  وقبل أن تُكتب الوصفة ⟵ ٤٠٩، **ولا شيءَ تحرّك** — لا ملفُّ المريض ولا قسمُه. (كان `applyDecision` يلتزم بالقسم ثمّ يردّ `reviseExam`.)
    const pRace = await physioPatient("سباقُ النسخة");
    const sRace = await call("POST", `/api/medical/patients/${pRace}/exams`, S.spec, v3Body(minimalExamV3(), { redFlagsBulkNo: true }));
    const idRace = Number(sRace.json?.id);
    const fileOf = async () => (await q(`SELECT p.disease_type, p.treatment_type, (SELECT details::text FROM patient_cases c WHERE c.patient_id = p.id AND c.case_type = 'physiotherapy') AS details
      FROM patients p WHERE p.id = $1`, [pRace])).rows[0];
    const fileBefore = await fileOf();
    const raceRx = { diseaseType: "ألمُ الكعب المزمن", treatments: [{ treatmentType: "روبوت", sessionCount: 3 }] };
    let hookRan = 0;
    setExamPatchRaceHookForTests(async (examId) => {
      if (examId !== idRace) return;
      hookRan++;
      const cur = (await q(`SELECT * FROM medical_exams WHERE id = $1`, [examId])).rows[0];
      await reviseExam(examId, { caseType: "physiotherapy", prescription: cur.prescription ?? {}, deviceCost: cur.device_cost, proposedExpertUserId: cur.proposed_expert_user_id,
        chiefComplaint: cur.chief_complaint, clinicalFindings: cur.clinical_findings, diagnosis: cur.diagnosis, plan: cur.plan, notes: "تعديلٌ آخر في اللحظة نفسِها" },
        { userId: SPEC, userName: "أخصائيّ" });
    });
    let raced: Awaited<ReturnType<typeof call>>;
    try { raced = await call("PATCH", `/api/medical/exams/${idRace}`, S.spec, pat3({ baseVersion: 1, prescription: raceRx, assessment: minimalExamV3({ core: { diabetes: "no" } }) })); }
    finally { setExamPatchRaceHookForTests(null); }
    const rowRace = (await q(`SELECT version, notes FROM medical_exams WHERE id = $1`, [idRace])).rows[0];
    same("ث.١٠د **نسخةٌ تغيّرت بين الفحص والكتابة ⟵ ٤٠٩ ولا كتابةَ جزئية**: ملفُّ المريض وقسمُه كما كانا، والمعاينةُ على التعديل الآخر وحده",
      [hookRan, raced.status, raced.json?.code, raced.json?.currentVersion, await fileOf(), Number(rowRace.version), rowRace.notes],
      [1, 409, "exam_version_changed", 2, fileBefore, 2, "تعديلٌ آخر في اللحظة نفسِها"]);
    const raceOk = await call("PATCH", `/api/medical/exams/${idRace}`, S.spec, pat3({ baseVersion: 2, prescription: raceRx, assessment: minimalExamV3({ core: { diabetes: "no" } }) }));
    const fileAfter = await fileOf();
    same("ث.١٠هـ وعلى النسخة الصحيحة يُكتب القرارُ والتنقيحُ معاً", [raceOk.status, raceOk.json?.version, fileAfter.disease_type, /روبوت/.test(fileAfter.treatment_type ?? "")],
      [200, 3, "ألمُ الكعب المزمن", true]);
    //  (المراجعة الثانية) — **ترتيبُ الأقفال: ٩١٩ قبل صفّ المريض**: كاتبٌ آخر بترتيب البيت (الخدمةُ الجديدة والدفعُ والاسترجاع: ٩١٩ ثمّ
    //  صفُّ المريض) يمسك ٩١٩ والتعديلُ يبدأ، ثمّ يطلب صفَّ المريض. بالترتيب المعكوس يتبادلان الانتظار، وضحيّتُه نقطةُ حفظٍ تُبلَع فيعود
    //  ٢٠٠ والوصفةُ لم تُكتب — أو يسقط الكاتبُ الآخر. والصحيح: ينتظر التعديلُ ٩١٩، ثمّ يكتب الاثنان.
    let otherErr: unknown = "لم يجرِ";
    let otherDone: Promise<void> = Promise.resolve();
    setExamPatchRaceHookForTests(async (examId) => {
      if (examId !== idRace) return;
      const c = await pool.connect();
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(919, $1)", [pRace]);
      otherDone = (async () => {
        try {
          await new Promise((r) => setTimeout(r, 400));
          await c.query("UPDATE patients SET name = name WHERE id = $1", [pRace]);
          await c.query("COMMIT");
          otherErr = null;
        } catch (e) { otherErr = (e as Error).message; await c.query("ROLLBACK").catch(() => {}); }
        finally { c.release(); }
      })();
    });
    let lockRace: Awaited<ReturnType<typeof call>>;
    try {
      lockRace = await call("PATCH", `/api/medical/exams/${idRace}`, S.spec, pat3({ baseVersion: 3, prescription: { ...raceRx, diseaseType: "ألمُ الكعب بعد ٩١٩" },
        assessment: minimalExamV3({ core: { diabetes: "no" } }) }));
      await otherDone;
    } finally { setExamPatchRaceHookForTests(null); }
    same("ث.١٠و **التعديلُ يأخذ ٩١٩ قبل صفّ المريض** — لا جمودَ مع كاتبٍ بترتيب البيت، ولا ٢٠٠ بلا وصفته",
      [otherErr, lockRace.status, lockRace.json?.version, (await fileOf()).disease_type], [null, 200, 4, "ألمُ الكعب بعد ٩١٩"]);
    const toV2 = await call("PATCH", `/api/medical/exams/${id3}`, S.spec, pat3({ baseVersion: 2, assessment: completeExamV2() }));
    const v2ToV3 = await call("PATCH", `/api/medical/exams/${v2Id}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "د", prescription: {}, assessment: minimalExamV3() });
    same("ث.١٠ب **الإصدارُ لا يتبدّل**: الثالثةُ لا تصير ثانية، والثانيةُ لا تصير ثالثة (وبلا `baseVersion` في الثانية كما كان)",
      [toV2.status, toV2.json?.code, v2ToV3.status, v2ToV3.json?.code], [400, "assessment_invalid", 400, "assessment_invalid"]);
    const pOld = await physioPatient("قديمٌ يرقّى");
    const oldCase = Number((await q(`SELECT id FROM patient_cases WHERE patient_id = $1 AND case_type = 'physiotherapy'`, [pOld])).rows[0].id);
    const oldId = Number((await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id, doctor_name, diagnosis, prescription, assessment)
      VALUES ($1, $2, 'physiotherapy', $3, $4, 'أخصائيّ', 'قديم', '{}'::jsonb, $5::jsonb) RETURNING id`, [pOld, oldCase, B1, SPEC, JSON.stringify({ ...emptyInitialAssessment(), sensation: "intact" })])).rows[0].id);
    const up3 = await call("PATCH", `/api/medical/exams/${oldId}`, S.spec, { caseType: "physiotherapy", notes: "x", diagnosis: "قديم", prescription: {}, assessment: minimalExamV3() });
    same("ث.١٠ج والأولى تُرقّى إلى الثالثة", [up3.status, (await q(`SELECT assessment FROM medical_exams WHERE id = $1`, [oldId])).rows[0].assessment.version], [200, 3]);
    const pYes = await physioPatient("علامة");
    const sYes = await call("POST", `/api/medical/patients/${pYes}/exams`, S.spec, v3Body(minimalExamV3({ redFlags: { quinolones: "yes" } })));
    const omit = minimalExamV3(); delete (omit.redFlags as any).quinolones;
    const omitRev = await call("PATCH", `/api/medical/exams/${sYes.json?.id}`, S.spec, pat3({ baseVersion: 1, assessment: omit }));
    same("ث.١٢ **«نعم» في علامةٍ خارج المجموعة توقف الوكيل**، وتنقيحٌ يُسقطها بلا «لا» صريحة ⟵ ٤٠٠ والبوّابةُ مغلقة",
      [sYes.status, (await examsOf(pYes))?.exams?.[0]?.agentGate?.code, omitRev.status, omitRev.json?.missing, (await examAgentGate(Number(sYes.json?.id))).code],
      [200, "red_flag_unreviewed", 400, ["redFlags.quinolones"], "red_flag_unreviewed"]);
    const sheet3 = (await call("GET", `/api/patients/${pV3}/physio-sheet`, S.admin)).json;
    same("ث.١٢ب **ورقةُ العلاج الطبيعي تقرأ الثالثة** وسطرُها يبدأ بالتشخيص الحرّ",
      [sheet3?.exams?.[0]?.assessment?.version, /^ألمٌ في الكعب/.test(sheet3?.exams?.[0]?.assessmentSummary ?? "")], [3, true]);
    let sgErr: any = null;
    try { await suggestPlan({ patientId: pV3, branchId: B1, note: null, protocolId: null, fromSuggestionId: null, actor: { userId: SPEC, name: "x" } as any }); }
    catch (e) { sgErr = e; }
    same("ث.١٢ج **«اقترح خطّة» على ثالثةٍ بلا مجموعةٍ مؤكَّدة ⟵ ٤٠٩ `exam_group_unconfirmed`**", [sgErr?.status, sgErr?.code], [409, "exam_group_unconfirmed"]);
    //  §4.hd (المراجعة) — ومدخلاتُ سلامة التمرين تلزم «اقترح خطّة» كما تلزم Bionic AI.
    const pCau = await physioPatient("حذرٌ قبل الاقتراح");
    await call("POST", `/api/medical/patients/${pCau}/exams`, S.spec, v3Body(minimalExamV3({ core: { group: "lumbar", side: "right" }, module: { condition: "nonspecific" } })));
    const lbpId = Number((await q(`SELECT id FROM physio_protocols WHERE code = 'lbp-chronic-adult'`)).rows[0]?.id);
    let cauErr: any = null;
    try { await suggestPlan({ patientId: pCau, branchId: B1, note: null, protocolId: lbpId, fromSuggestionId: null, actor: { userId: SPEC, name: "x" } as any }); }
    catch (e) { cauErr = e; }
    same("ث.١٢د **«اقترح خطّة» ومدخلاتُ الحذر لم تُسجَّل ⟵ ٤٠٩ `exam_caution_inputs_missing`** بأسمائها",
      [cauErr?.status, cauErr?.code, /السكّري/.test(cauErr?.message ?? "")], [409, "exam_caution_inputs_missing", true]);
    const pNew = await physioPatient("أحدث");
    await call("POST", `/api/medical/patients/${pNew}/exams`, S.spec, examBody());
    const newer = await call("POST", `/api/medical/patients/${pNew}/exams`, S.spec, v3Body(minimalExamV3()));
    same("ث.١٤ **أحدثُ معاينةٍ للوكيل تشمل الثالثة** (الرمزُ نفسُه `BC-PT-02`)", await newestV2ExamId(db, pNew), Number(newer.json?.id));
    // ── §4.hf — الثالثةُ المفتوحةُ فوق الأولى تحمل الأولى كاملةً، وتُعرض أقسامُها كلُّها (`carriesV1`)
    {
      const up = upgradeV1ToV3({ ...emptyInitialAssessment(), sectionANa: true, painBest: 3, painWorst: 7, surgeryDate: "2026-01-02" });
      const pr = parseExamV2(up, { today: "2026-11-29" });
      same("ح.١ الثالثةُ فوق الأولى تُبقي «لا ينطبق» والألمَ وتاريخَ العملية ووسمَ الحمل",
        pr.ok ? [pr.value.sectionANa, pr.value.painBest, pr.value.painWorst, pr.value.surgeryDate, pr.value.carriesV1, initialHideFor(pr.value).length] : pr.error,
        [true, 3, 7, "2026-01-02", true, 0]);
      const legacy = parseExamV2({ ...emptyExamV3(), painBest: 3 }, { today: "2026-11-29" });
      same("ح.٢ الثالثةُ القديمة بلا الوسم تُخفي ما في النواة كما كانت", legacy.ok ? [legacy.value.carriesV1 ?? null, initialHideFor(legacy.value).length] : legacy.error, [null, 5]);
      const v2 = parseExamV2({ ...emptyExamV2(), carriesV1: true, painBest: 3 }, { today: "2026-11-29" });
      same("ح.٣ الثانيةُ لا تحمل الوسم ولا الألمَ (كما كانت)", v2.ok ? [v2.value.carriesV1 ?? null, v2.value.painBest] : v2.error, [null, null]);
      const back = pickV1(up);
      same("ح.٤ «إغلاق القسم» يعيد الأولى بخاناتها وحدها", [back.form, (back as any).core, (back as any).carriesV1, back.painBest, initialHideFor(back).length], [PT_FORM_CODE, undefined, undefined, 3, 0]);
    }
    // ══ §4.iq — جوابُ سليم Q4: **الموجاتُ الصادمة بمرحلة الالتهاب كما يحدّدها المعالج** (الإصدار ٥) ══
    {
      const st = (stage: string | null, core: V2Values = {}, rev: number | null = 5) => {
        const e = minimalExamV3({ core: { group: "foot_ankle", side: "right", inflammationStage: stage, ...core }, module: { condition: "plantar_heel", } });
        if (rev === null) delete (e as any).sheetRev; else (e as any).sheetRev = rev;
        return e;
      };
      const parsed = (e: PhysioExamV2) => { const p = parseExamV2(e, { today: TODAY, diagnosis: "ألم الكعب" }); if (!p.ok) throw new Error(p.error); return p; };
      const why = (e: PhysioExamV2, d: string) => forbiddenDevices(e, { today: TODAY }).find((x) => x.deviceCode === d)?.reasonAr ?? null;
      const twoWeeks = "2026-11-13";
      same("Q4.١ **إلزاميةٌ في الإصدار ٥ وحده**: ناقصةٌ بلا قيمة، والإصدارُ ٤ والقديمةُ لا تطلبها وتُمحى منهما، والثانيةُ بلا الخانة",
        [parsed(st(null)).missing.includes("core.inflammationStage"), parsed(st(null, {}, 4)).missing.includes("core.inflammationStage"),
          parsed(st("acute", {}, 4)).value.core.inflammationStage ?? null, parsed(st("acute", {}, null)).value.core.inflammationStage ?? null,
          fieldApplies(V2_CORE_FIELDS.find((f) => f.key === "inflammationStage")!, examV2Ctx(completeExamV2({ core: { inflammationStage: "acute" } })))],
        [true, false, null, null, false]);
      same("Q4.٢ **«حادّ» يمنع الموجاتِ الصادمة** بسببه — ولو كان التاريخُ قديماً",
        [why(st("acute"), "shockwaves"), fd(st("acute")).includes("traction")], ["التهابٌ حادّ بتقدير المعالج", false]);
      same("Q4.٣ **«مزمن» يسمح بها ولو كانت البدايةُ قبل أسبوعين** — والشدُّ يبقى ممنوعاً بالأسابيع",
        [fd(st("chronic", { onsetDate: twoWeeks })).includes("shockwaves"), why(st("chronic", { onsetDate: twoWeeks }), "traction")],
        [false, "المرحلةُ الحادّة (أقلّ من 6 أسابيع)"]);
      same("Q4.٤ **«غير معروف» حادّ** (أسوأُ قيمه) ويُسمّى في السبب، وفي خانات «غير معروف» — وفارغُها «لم يُسجَّل بعد»",
        [why(st(SHEET_UNKNOWN), "shockwaves"), sheetUnknownKeys(st(SHEET_UNKNOWN).core).includes("inflammationStage"), isNotRecordedReason(why(st(null), "shockwaves") ?? "")],
        ["«مرحلةُ الالتهاب — يحدّدها المعالج» غير معروف — يُعامَل بالأسوأ", true, true]);
      same("Q4.٥ **الإصدارُ ٤ على قاعدة الأسابيع كما كان**: بدايةٌ قبل أسبوعين تمنع الموجات، والقديمةُ كذلك",
        [why(st(null, { onsetDate: twoWeeks }, 4), "shockwaves"), why(st(null, { onsetDate: twoWeeks }, null), "shockwaves")],
        ["المرحلةُ الحادّة (أقلّ من 6 أسابيع)", "المرحلةُ الحادّة (أقلّ من 6 أسابيع)"]);
      const unkOnset = st("chronic", { onsetKind: "unknown", onsetDate: null });
      same("Q4.٦ **البدايةُ المجهولة مع «مزمن»**: الشدُّ والإبرُ بسببها، والموجاتُ لا — وفي الإصدار ٤ الثلاثةُ كما كانت",
        [["traction", "needle", "shockwaves"].map((d) => why(unkOnset, d) === UNKNOWN_ONSET_REASON),
          ["traction", "needle", "shockwaves"].map((d) => why(st(null, { onsetKind: "unknown", onsetDate: null }, 4), d) === UNKNOWN_ONSET_REASON)],
        [[true, true, false], [true, true, true]]);
      same("Q4.٧ **لا يسأل عنها Bionic AI** (ورقةُ السلامة) ولا تدخل `unknownFields`",
        [isNeverAskable("core.inflammationStage"), canBeUnknown("core.inflammationStage"), examAskableFields(st(null)).some((f) => f.key === "core.inflammationStage"),
          V3_REQUIRED_CORE.has("inflammationStage")], [true, false, false, true]);
      same("Q4.٨ **ما يمنع الموجاتِ غيرُها باقٍ مع «مزمن»**: النوبةُ التكلّسية والتهيّجُ العالي",
        [fd(minimalExamV3({ core: { group: "shoulder", side: "right", inflammationStage: "chronic" }, module: { condition: "calcific", acuteAttack: "yes" } })).includes("shockwaves"),
          why(st("chronic", { irritability: "high" }), "shockwaves")], [true, "تهيّجٌ عالٍ"]);
    }
  } finally {
    httpServer.close();
    await cleanup();
  }
  console.log(`\n${failures === 0 ? "✅ كلُّ التأكيدات نجحت" : `❌ ${failures} تأكيداً سقط`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* */ }
  process.exit(1);
});
