// **«اقترح خطّة» بالمساعد** (ترحيل ١١٢، §4.co — المرحلةُ الخامسة). القواعدُ في `shared/physio_plans.ts`.
//
// خطوتان، وكلٌّ منهما نداءٌ واحد للمساعد بردٍّ كائنٍ واحد يتحقّق منه الخادم:
//   ١. **الاختيار**: حالةُ المريض + فهرسُ المكتبة (العنوانُ والفئةُ العمرية والملخّص) ⟵ ثلاثةُ بروتوكولاتٍ على الأكثر بأسبابها.
//   ٢. **التعديل**: حالةُ المريض + البروتوكولُ المختار بأجهزته الجائزة في فرع الخطّة وموانعه ⟵ حذفٌ ودقائقُ وجرعةٌ وملاحظات.
// **وحالةُ المريض بلا اسمٍ ولا هاتفٍ ولا رمز**: العمرُ وحالتُه المسجّلة ونصُّ آخر معاينة علاجٍ طبيعيّ غيرِ ملغاة وسطرُ الأخصائيّ —
// **ومعها التقييمُ الأوّليّ كاملاً** (§4.da المرحلة ٤: «على أساس هذه التقييمات تُختار الخطّة») و«سبب المراجعة» بكلمات المراجع.
import { centreUseOf } from "@shared/physio_protocols";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { medicalExams, patients, physioPlanSuggestions, physioProtocols, type PhysioPlanSuggestion } from "@shared/schema";
import {
  parseModelJson, validateAdjustments, validateChoices, type AllowedLine, type SuggestionChoice, type SuggestionResult,
} from "@shared/physio_plans";
import { aiComplete, aiErrorDetail, classifyAiError, isAiEnabled, type AiCompleteParams } from "../ai/provider";
import { getProtocol } from "../physio_protocols/store";
import { assessmentPlanLabels, readStoredAssessment } from "@shared/physio_initial_assessment";
import {
  anyAssessmentEnglishText, anyAssessmentSummaryAr, assessmentPainWorst, examCautionInputsMissing, examGroupConfirmed, examV2MissingLabel, forbiddenDevices, isExamV2,
  type ForbiddenDevice,
} from "@shared/physio_exam_v2";
import { baghdadTodayYmd } from "@shared/visit_date";
import { PlanError, type Actor } from "./store";
import { examAgentGate } from "../physio_exam_reviews/store";

export type Completer = (p: AiCompleteParams) => Promise<string>;
let testCompleter: Completer | null = null;
/** للاختبار وحده — مزوّدٌ مزيّف يعيد ردوداً جاهزة (لا مفتاحَ في بيئة التطوير). */
export function setSuggestCompleterForTests(fn: Completer | null): void { testCompleter = fn; }
export const EXAM_GROUP_UNCONFIRMED_TEXT = "أكمل مجموعةَ التشخيص وحالتَها في المعاينة";
/** §4.hd (المراجعة) — مدخلاتُ سلامة التمرين التي جعلتها الثانيةُ إلزاميةً تلزم «اقترح خطّة» وفتحَه كما تلزم Bionic AI — بأسمائها. */
export function examCautionText(keys: readonly string[], group: unknown): string {
  return `أكمل في المعاينة ما تحتاجه سلامةُ التمرين قبل الخطّة: ${keys.map((k) => examV2MissingLabel(k, group)).join("، ")}`;
}
export function suggestEnabled(): boolean { return Boolean(testCompleter) || isAiEnabled(); }

async function complete(p: AiCompleteParams): Promise<Record<string, any>> {
  let text: string;
  try {
    text = testCompleter ? await testCompleter(p) : await aiComplete(p);
  } catch (e) {
    const r = classifyAiError(e);
    //  **والسببُ يظهر للأخصائيّ** (واقعةُ ٢٠٢٦-١٠-٠٨، §4.co): «خطأ في خدمة الذكاء الاصطناعي» وحدها لا تقول شيئاً —
    //  الحالةُ ونوعُ الخطأ ورسالةُ الواجهة تُلحق بها، فتكفي صورةُ الشاشة للتشخيص بلا سجلّات Render.
    if (!r.ok) {
      const detail = r.reason === "api_error" ? aiErrorDetail(e) : null;
      throw new PlanError(r.reason === "disabled" ? 503 : r.reason === "rate_limit" ? 429 : 502, detail ? `${r.message} — ${detail}` : r.message);
    }
    throw e;
  }
  const v = parseModelJson(text);
  if (!v) throw new PlanError(502, "ردُّ المساعد غير مفهوم — أعد المحاولة");
  return v;
}

const clip = (v: unknown, n: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

/** **ما يراه المساعدُ عن المريض** — بلا اسمٍ ولا هاتفٍ ولا رمز. */
export async function patientContext(patientId: number) {
  const [pt] = await db.select({ age: patients.age, medicalCondition: patients.medicalCondition, presentingComplaint: patients.presentingComplaint })
    .from(patients).where(eq(patients.id, patientId));
  const [ex] = await db.select({
    id: medicalExams.id, signedAt: medicalExams.signedAt, chiefComplaint: medicalExams.chiefComplaint, clinicalFindings: medicalExams.clinicalFindings,
    diagnosis: medicalExams.diagnosis, plan: medicalExams.plan, notes: medicalExams.notes, assessment: medicalExams.assessment,
  }).from(medicalExams)
    .where(and(eq(medicalExams.patientId, patientId), eq(medicalExams.caseType, "physiotherapy"),
      sql`NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = ${medicalExams.id})`))
    .orderBy(desc(medicalExams.signedAt), desc(medicalExams.id)).limit(1);
  const assessed = ex ? readStoredAssessment(ex.assessment) : null;
  const exam = ex ? {
    date: new Date(new Date(ex.signedAt).getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10),
    chiefComplaint: clip(ex.chiefComplaint, 1500), clinicalFindings: clip(ex.clinicalFindings, 1500),
    diagnosis: clip(ex.diagnosis, 1500), plan: clip(ex.plan, 1500), notes: clip(ex.notes, 1500),
    //  **التقييمُ الأوّليّ نصّاً بالإنجليزية كالورقة** — الألمُ والقوةُ والتشنّجُ والوظيفةُ وبنودُ خطّة العلاج التي أشّرها الفاحص.
    //  **والثانيةُ (`BC-PT-02`، §4.gz) كلُّ خاناتها**: النواةُ ووحدةُ المجموعة والعلاماتُ الحمراء بأجوبتها والموانعُ الحتمية — بحدٍّ أوسع.
    initialAssessment: clip(anyAssessmentEnglishText(assessed, { today: baghdadTodayYmd() }), isExamV2(assessed) ? 16000 : 4000),
  } : null;
  const examHasText = Boolean(exam && (exam.chiefComplaint || exam.clinicalFindings || exam.diagnosis || exam.plan || exam.notes || exam.initialAssessment));
  return {
    //  **أيُّ معاينةٍ يقرؤها المساعد** — وبها تُفحص بوّابةُ العلامة الحمراء للإلزامية (§4.gz).
    examId: ex ? Number(ex.id) : null, examIsV2: isExamV2(assessed),
    //  §4.hd — مجموعةُ التشخيص في معاينة التشخيص الحرّ: بلا تأكيدها لا يُختار بروتوكول (ولا أسئلةَ في هذا الباب).
    groupConfirmed: examGroupConfirmed(assessed), assessed,
    //  **الأجهزةُ الممنوعة بالمعاينة** (مصفوفةُ الموانع الحتمية) — تُطبَّق في الشيفرة لا في النموذج (مراجعةُ Codex على #770).
    forbidden: ex ? forbiddenDevices(assessed, { today: baghdadTodayYmd() }) : ([] as ForbiddenDevice[]),
    age: clip(pt?.age, 40), medicalCondition: clip(pt?.medicalCondition, 300), presentingComplaint: clip(pt?.presentingComplaint, 1000),
    exam: examHasText ? exam : null,
    //  للشاشة لا للمساعد: سطرُ التقييم بالعربية وبنودُ الخطّة وأسوأُ الألم — تُعرَض بجانب اختيار البروتوكول.
    assessmentView: examHasText && assessed ? {
      summary: anyAssessmentSummaryAr(assessed, { diagnosis: ex?.diagnosis }), planItems: assessmentPlanLabels(assessed, "ar"), painWorst: assessmentPainWorst(assessed),
    } : null,
  };
}

const SYSTEM_COMMON = `You assist a physiotherapy specialist in an Iraqi rehabilitation centre. You never see the patient's name, phone or file code.
You work ONLY from the centre's own protocol library given to you — never invent a protocol, a device, a dose or a contraindication.
Answer with ONE JSON object and nothing else. Every reason is short, concrete, and tied to the patient's age, the physiotherapy exam text
(including its structured initial assessment — pain, sensation, muscle strength, spasticity, function and the examiner's plan of treatment),
the patient's own reason for the visit, the specialist's note, or the protocol's own contraindications/precautions. Give each reason in Arabic (reasonAr) and English (reasonEn).`;

const SYSTEM_CHOOSE = `${SYSTEM_COMMON}
TASK: choose the protocols from the library that best fit this patient — at most 3, best first. Respect the age group (pediatric / adult / geriatric / all).
Output: {"choices":[{"protocolId":<id from the library>,"reasonAr":"…","reasonEn":"…"}],"noMatchReasonAr":"…"}
If nothing in the library fits, return {"choices":[],"noMatchReasonAr":"<why, in Arabic>"}.`;

const SYSTEM_ADJUST = `${SYSTEM_COMMON}
TASK: adapt the chosen protocol to THIS patient. The plan starts with exactly the protocol devices listed (minutes as listed) and the protocol dose.
Each device has the centre's own use: "core" runs every session; "adjunct" devices ROTATE — one adjunct per session (sessions are 50 minutes).
Adjuncts are chosen PER PATIENT (the centre's rule): keep at most the two adjuncts that best fit THIS patient's exam findings and remove the
others, each with a short patient-specific reason — so each kept adjunct reaches the patient often enough to matter.
"evidence" is the guideline grade only; the centre's use decides what is in the plan.
You may ONLY:
  • remove a listed device that does not suit this patient (e.g. the exam mentions one of its contraindications) — with a reason;
  • LOWER a device's minutes (never above the listed minutes; 1–60 when none is listed) — with a reason;
  • LOWER the dose (sessionsPerWeek / durationWeeks / sessionMinutes; never above the protocol value) — with a reason;
  • write short patient-specific notes for the therapists (notesAr / notesEn) and a one-paragraph rationale (rationaleAr / rationaleEn).
You may NOT add a device. Change nothing without a patient-specific reason — an empty list is a valid answer.
Output: {"remove":[{"deviceId":n,"reasonAr":"…","reasonEn":"…"}],"minutes":[{"deviceId":n,"minutes":n,"reasonAr":"…","reasonEn":"…"}],
"dose":[{"field":"sessionsPerWeek|durationWeeks|sessionMinutes","value":n,"reasonAr":"…","reasonEn":"…"}],
"notesAr":"…","notesEn":"…","rationaleAr":"…","rationaleEn":"…"}`;

type LibraryRow = { id: number; titleAr: string; titleEn: string; ageGroup: string; category: string; status: string; summary: string | null; summaryEn: string | null };

async function library(): Promise<LibraryRow[]> {
  return db.select({
    id: physioProtocols.id, titleAr: physioProtocols.titleAr, titleEn: physioProtocols.titleEn, ageGroup: physioProtocols.ageGroup,
    category: physioProtocols.category, status: physioProtocols.status, summary: physioProtocols.summary, summaryEn: physioProtocols.summaryEn,
  }).from(physioProtocols).where(eq(physioProtocols.isArchived, false)).orderBy(physioProtocols.id);
}

export interface SuggestInput {
  patientId: number; branchId: number; note: string | null; protocolId: number | null; fromSuggestionId: number | null; actor: Actor;
}

/** **الاقتراح** — يُحفَظ صفّاً ويُعاد بأسماء البروتوكولات والأجهزة. لا يُنشئ خطّة: القبولُ وحده يفعل. */
export async function suggestPlan(p: SuggestInput) {
  const ctx = await patientContext(p.patientId);
  if (!ctx.exam && !p.note) throw new PlanError(400, "لا معاينةَ علاجٍ طبيعيّ في ملفّه — اكتب سطراً عن حالته");
  //  **بوّابةُ العلامة الحمراء** (§4.gz، مراجعةُ المرحلة الأولى): المعاينةُ الإلزامية بعلامةٍ لم تُعتمد، أو مرفوضة، أو معلَّقٌ على معاينةٍ
  //  سابقة ⟵ لا يُرسَل شيءٌ إلى المساعد. والمعتمَدةُ تحمل ملاحظةَ الاعتماد قيداً على الاقتراح.
  let redFlagApprovalNote: string | null = null;
  if (ctx.examId !== null && ctx.examIsV2) {
    const gate = await examAgentGate(ctx.examId);
    if (!gate.allowed) throw new PlanError(409, `لا يُقترح خطّةٌ على هذه المعاينة — ${gate.reason}`);
    redFlagApprovalNote = gate.decisionNote;
    if (!ctx.groupConfirmed) throw new PlanError(409, EXAM_GROUP_UNCONFIRMED_TEXT, "exam_group_unconfirmed");
  }
  const patient = {
    age: ctx.age, registeredCondition: ctx.medicalCondition, reasonForVisit: ctx.presentingComplaint, physiotherapyExam: ctx.exam, specialistNote: p.note,
    ...(redFlagApprovalNote ? { redFlagApprovalNote } : {}),
  };
  const lib = await library();
  const libIds = new Set(lib.map((r) => r.id));

  let choices: SuggestionChoice[];
  if (p.protocolId) {
    //  «جرّب هذا» من البدائل — بلا خطوة اختيارٍ ثانية: البدائلُ تُحمل من الاقتراح السابق للمريض نفسِه.
    if (!libIds.has(p.protocolId)) throw new PlanError(404, "البروتوكول غير موجود");
    let prev: SuggestionChoice[] = [];
    if (p.fromSuggestionId) {
      const [s] = await db.select().from(physioPlanSuggestions).where(eq(physioPlanSuggestions.id, p.fromSuggestionId));
      if (s && s.patientId === p.patientId) prev = (s.choices as any[]).map((c) => ({ protocolId: c.protocolId, reasonAr: c.reasonAr ?? null, reasonEn: c.reasonEn ?? null }));
    }
    const picked = prev.find((c) => c.protocolId === p.protocolId) ?? { protocolId: p.protocolId, reasonAr: "اختاره الأخصائيّ", reasonEn: "Chosen by the specialist" };
    choices = [picked, ...prev.filter((c) => c.protocolId !== p.protocolId && libIds.has(c.protocolId))].slice(0, 3);
  } else {
    const raw = await complete({
      system: SYSTEM_CHOOSE, model: "sonnet", maxTokens: 1500,
      user: JSON.stringify({ step: "choose", patient, library: lib.map((r) => ({
        id: r.id, titleEn: r.titleEn, titleAr: r.titleAr, ageGroup: r.ageGroup, category: r.category, summary: clip(r.summaryEn ?? r.summary, 240) })) }),
    });
    choices = validateChoices(raw, libIds);
    if (!choices.length) {
      throw new PlanError(422, clip(raw.noMatchReasonAr, 400) ?? "لم يجد المساعدُ في المكتبة بروتوكولاً يناسب هذه الحالة — اختر يدوياً");
    }
  }

  const chosen = await getProtocol(choices[0].protocolId);
  if (!chosen || chosen.isArchived) throw new PlanError(404, "البروتوكول غير موجود");
  //  «استعمالُ المركز» يحكم (ترحيل ١٢٢): «لا يُستخدم» لا يراه المساعد — والأساسيُّ والمساعدُ بدورهما.
  const usable = chosen.devices.filter((d) => centreUseOf(d) !== "not_used" && d.availableBranchIds.includes(p.branchId));
  //  **البوّابةُ الحتمية بعد المعاينة** (§4.gz، مراجعةُ Codex على #770): ما تمنعه المعاينةُ لا يراه المساعدُ ولا يدخل الخطّة —
  //  يُحذف هنا بسببه، ويُكتب في «التعديلات» حذفاً من الخادم لا من المساعد.
  const forbiddenWhy = new Map(ctx.forbidden.map((f) => [f.deviceCode, f.reasonAr]));
  const blockedRows = usable.filter((d) => forbiddenWhy.has(d.code));
  //  §4.is — **الاقتراحُ بالجهاز لا بالاستعمال**: جهازٌ فُصل إلى استعمالات سطرٌ واحد عند المساعد (أوّلُها)، وقبولُ الاقتراح يُدخل استعمالاتِه كلَّها
  //  (`createPlanFromSuggestion` يطابق برقم الجهاز) — فلا يتكرّر رقمٌ في `validateAdjustments`.
  const allowedRows = usable.filter((d, i, xs) => !forbiddenWhy.has(d.code) && xs.findIndex((x) => Number(x.deviceId) === Number(d.deviceId)) === i);
  if (usable.length && !allowedRows.length) {
    throw new PlanError(422, "أجهزةُ هذا البروتوكول كلُّها ممنوعةٌ لهذا المريض بالمعاينة — اختر بروتوكولاً آخر");
  }
  if (ctx.examId !== null && ctx.examIsV2) {
    const cm = examCautionInputsMissing(ctx.assessed, { deviceCodes: allowedRows.map((d) => d.code), protocolCode: chosen.code ?? null });
    if (cm.length) throw new PlanError(409, examCautionText(cm, (ctx.assessed as any)?.core?.group), "exam_caution_inputs_missing");
  }
  const allowed: AllowedLine[] = allowedRows.map((d) => ({ deviceId: Number(d.deviceId), minutes: d.minutes, nameAr: d.nameAr, nameEn: d.nameEn }));
  const dose = { sessionsPerWeek: chosen.sessionsPerWeek, durationWeeks: chosen.durationWeeks, sessionMinutes: chosen.sessionMinutes };
  const rawAdj = await complete({
    system: SYSTEM_ADJUST, model: "sonnet", maxTokens: 3000,
    user: JSON.stringify({ step: "adjust", patient, protocol: {
      id: chosen.id, titleEn: chosen.titleEn, titleAr: chosen.titleAr, ageGroup: chosen.ageGroup, dose,
      goals: clip(chosen.goalsEn ?? chosen.goals, 1500), contraindications: clip(chosen.contraindicationsEn ?? chosen.contraindications, 2000),
      precautions: clip(chosen.precautionsEn ?? chosen.precautions, 2000),
      devices: allowedRows.map((d) => ({ deviceId: Number(d.deviceId), nameEn: d.nameEn, nameAr: d.nameAr, evidence: d.evidence,
        centreUse: centreUseOf(d), minutes: d.minutes,
        parameters: clip(d.parametersEn ?? d.parameters, 300), note: clip(d.noteEn ?? d.note, 300) })),
    } }),
  });
  const result: SuggestionResult = validateAdjustments(rawAdj, allowed, dose);
  for (const d of blockedRows.filter((d, i, xs) => xs.findIndex((x) => Number(x.deviceId) === Number(d.deviceId)) === i)) {
    result.changes.unshift({ kind: "remove", deviceId: Number(d.deviceId), nameAr: d.nameAr, nameEn: d.nameEn,
      reasonAr: `ممنوعٌ بالمعاينة: ${forbiddenWhy.get(d.code)}`, reasonEn: "Contraindicated by the structured exam" });
  }

  const titleOf = new Map(lib.map((r) => [r.id, r]));
  const richChoices = choices.map((c) => ({ ...c, titleAr: titleOf.get(c.protocolId)?.titleAr ?? null, titleEn: titleOf.get(c.protocolId)?.titleEn ?? null,
    status: titleOf.get(c.protocolId)?.status ?? null, ageGroup: titleOf.get(c.protocolId)?.ageGroup ?? null }));
  const [row] = await db.insert(physioPlanSuggestions).values({
    patientId: p.patientId, branchId: p.branchId, protocolId: chosen.id,
    input: patient, choices: richChoices, result: { ...result, protocolDevices: allowed.length + blockedRows.length },
    createdBy: p.actor.userId, createdByName: p.actor.name,
  }).returning();
  return present(row, allowed);
}

/** الاقتراحُ كما يُعرض: البروتوكولُ المختار، والبدائل، وأجهزةُ الخطّة بأسمائها، والتعديلاتُ وأسبابُها، وما رُفض. */
export function present(row: PhysioPlanSuggestion, allowed?: AllowedLine[]) {
  const result = row.result as SuggestionResult & { protocolDevices?: number };
  const names = new Map((allowed ?? []).map((l) => [l.deviceId, l]));
  const choices = row.choices as any[];
  return {
    id: row.id, patientId: row.patientId, planId: row.planId, createdByName: row.createdByName, createdAt: row.createdAt,
    protocol: choices.find((c) => c.protocolId === row.protocolId) ?? { protocolId: row.protocolId },
    alternatives: choices.filter((c) => c.protocolId !== row.protocolId),
    devices: result.devices.map((d) => ({ ...d, nameAr: names.get(d.deviceId)?.nameAr ?? null, nameEn: names.get(d.deviceId)?.nameEn ?? null })),
    dose: result.dose, changes: result.changes, rejected: result.rejected,
    notesAr: result.notesAr, notesEn: result.notesEn, rationaleAr: result.rationaleAr, rationaleEn: result.rationaleEn,
  };
}

export async function getSuggestion(id: number): Promise<PhysioPlanSuggestion | null> {
  const [s] = await db.select().from(physioPlanSuggestions).where(eq(physioPlanSuggestions.id, id));
  return s ?? null;
}

/** اقتراحُ الخطّة إن فُتحت منه — لشارة «مقترحة بالمساعد» في صفحتها. */
export async function suggestionOfPlan(planId: number) {
  const [s] = await db.select().from(physioPlanSuggestions).where(eq(physioPlanSuggestions.planId, planId))
    .orderBy(desc(physioPlanSuggestions.id)).limit(1);
  return s ? present(s) : null;
}
