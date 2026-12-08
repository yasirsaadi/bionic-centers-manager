// **تشغيلُ وظيفةٍ واحدة** (§4.ha الفقرة ٣.٥): يقرأ ⟵ يكتب (ويبحث) ⟵ البوّابات ⟵ المراجعُ المستقلّ ⟵ (خارج المكتبة: المدقّقُ المستقلّ) ⟵ يحفظ.
// الكاتبُ يُصلح جولتين بعد المراجع **للحرجة وحدها** (وملاحظةِ قيدٍ صريح)؛ والكبيرةُ والصغيرةُ لا تُعيده، وبعدها تبقى الملاحظاتُ «لم تُحلّ»: الحرجةُ تُفشل الوظيفة، والكبيرةُ يُقرّ بها المعتمِد، والصغيرةُ للعلم.
// ونقاطُ استئناف: بعد قبول الكاتب (والمراجع)، وقبل المدقّق، وقبل الحفظ — فإعادةُ النشر لا تُعيد الكاتب إن تجاوزه.
import { scheduleGateEntries } from "./schedule_gate";
import { exerciseDoseIssues } from "@shared/physio_exercise_dose";
import { sanitizeTimingEntry, type TimingEntry, type TimingStep } from "@shared/physio_agent_timing";
import { constraintCards, constraintGateEntries, examConstraintsOfRow, verdictOf } from "./constraints";
import { jobAuthBlocker } from "../physio_ai_access/auth";
import { isConstraintIssue } from "@shared/physio_constraint_gate";
import { sql } from "drizzle-orm";
import { db } from "../db";
import {
  AUTO_TRIGGERS, gatesStageNote, researchStageNote, reviewStageNote, MAX_WRITER_ROUNDS, OPUS_MODEL_ID, parseAudit, parseDecline, parseNewFinding, parseReview,
  parseSubmittedPlan, type AgentQuestion, type Audit, type Decline, type Issue, type NewFinding, type Review, type SubmittedPlan,
} from "@shared/physio_agent";
import { applyPlanGates, EXAM_CONFIRM_CODES, intensityInputsIssue, type ExamConfirmIssue, type GateLogEntry, type GatedPlan } from "@shared/physio_agent_gates";
import { examAgentGate } from "../physio_exam_reviews/store";
import { buildAgentContext, buildGateContext, examSafetyTexts, fingerprintOf, loadExam, loadSubject, newestAgentExamId, type AgentContext } from "./context";
import { fastPathEligibility, type FastPathVerdict } from "@shared/physio_fast_path";
import { shortlistForExam } from "./shortlist";
import type { ShortlistEntry } from "@shared/protocol_search";
import { baghdadTodayYmd } from "@shared/visit_date";
import { HIGH_INTENSITY_PROTOCOLS } from "@shared/physio_exam_v2";
import { runConversation, type RunCtx, type TerminalResult, type TraceEntry, type Usage } from "./conversation";
import { AgentFatal, AgentStop, agentModelIsSimulated, runEnvNow, type AgentRole } from "./model";
import { NO_QUESTIONS_ERROR, OOL_NEEDS_PASS_ERROR, oolPassNote, QUESTIONS_DISABLED_ERROR } from "./prompts";
import { turnUsageFromApi, type TurnUsage } from "@shared/ai_pricing";
import type { WebMode } from "@shared/physio_agent";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { hasActivePlan, type JobRecord } from "./store";
import { createPlanFromAgentTx, opusStaleness, replaceAwaitingPlanFromAgentTx } from "./plans";
import { amendCandidate, amendGate, buildRevisionInput, createAmendProposalTx, examConstraintsUnion, snapshotFromGatedTx, type RevisionInput } from "./versions";
import { diffSnapshots } from "@shared/physio_plan_versions";
import { findAuthoredLeaks, redactAuthoredText, redactDeep } from "@shared/physio_agent_privacy";
import { resumeRewriteNote } from "./questions";
import { examConfirmDetail, isOpusAwaiting } from "@shared/physio_agent";

export type Outcome =
  //  §4.it — `source: "server"`: أسئلةُ الخادم الحتمية بلا نموذج (`questions.ts`).
  | { kind: "questions"; questions: AgentQuestion[]; result: Record<string, any>; source?: "server" }
  | { kind: "declined"; decline: Decline; result: Record<string, any> }
  | { kind: "new_finding"; finding: NewFinding; result: Record<string, any> }
  | { kind: "succeeded"; planId: number }
  | { kind: "failed"; code: string; detail?: string | null; result?: Record<string, any> }
  | { kind: "cancelled"; code: string; result?: Record<string, any> }
  //  §4.he (C6) — التجربةُ انتهت بخطّةٍ مقبولة: لا تُحفظ، ويُكتب ملخّصُها على الوظيفة وحدها.
  | { kind: "eval_plan"; result: Record<string, any> }
  | { kind: "done" };

export interface Runtime {
  me: string;
  signal: AbortSignal;
  sleep(ms: number): Promise<void>;
  setStage(stage: string): Promise<void>;
  saveCheckpoint(cp: Record<string, any>): Promise<void>;
  /** ملاحظةٌ قصيرة على المرحلة الجارية تُعرض تحتها («حذفت البوّاباتُ جهازاً»). بلا محتوى الخطّة. */
  noteStage?(stage: string, noteAr: string): Promise<void>;
  onRetry(role: AgentRole, attempt: number, e: unknown): void;
  onPrivacyStop(kinds: string[], code?: "identifier_in_query" | "identifier_leak"): Promise<void>;
  /** §4.it — خطّةٌ سليمة أُنقذت بعد توقّف الخصوصية المتأخّر (تدقيقٌ؛ إخفاقُه لا يوقف الحفظ). */
  onPrivacySalvage?(info: PrivacySalvage): Promise<void>;
  /** §4.he (C4) — ما استهلكته الجولةُ لدورها، يُحفظ في الحال (إخفاقُه لا يوقف الوظيفة). */
  recordUsage?(role: AgentRole, usage: TurnUsage, sentAt: Date): Promise<void>;
  /** §4.ib — زمنُ المراحل (منقّىً بـ`sanitizeTimingEntry`) يُلحق بعمود `timing`؛ إخفاقُه لا يوقف الوظيفة. */
  recordTiming?(entries: TimingEntry[]): Promise<void>;
}

/** نقطةُ اختبارٍ بعد كلّ نقطة استئناف — تُطلق `AgentStop` فتُحاكي إعادةَ النشر في منتصف التشغيل. */
let hook: ((point: string) => void) | null = null;
export function setPipelineHookForTests(fn: ((point: string) => void) | null): void { hook = fn; }
/** §4.ix — حزمُ ما قبل «البروتوكول أوّلاً» تختبر وضعَ المكتبة نفسَه (البحثُ القليل وأدواتُه) فتطفئ المطابقةَ لها وحدها؛ والإنتاجُ دائماً يطابق. */
let protocolFirstEnabled = true;
export function setProtocolFirstForTests(on: boolean): void { protocolFirstEnabled = on; }

const emptyUsage = (): Usage => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0, turns: 0 });

/** **هل تُشغَّل؟** — البوّابةُ والبصمةُ وأنّها الأحدث والمريضُ حيّ، وللتلقائيّ: لا خطّةَ قائمة. صفرُ نداءٍ للنموذج إن لا. */
export async function assertRunnable(job: JobRecord, ex: any = db): Promise<string | null> {
  //  §4.hf (مراجعةُ المرحلة) — **الإذنُ يُعاد فحصُه عند التشغيل** (والإعادةُ بعد إخفاقٍ منه): أُطفئ المفتاحُ أو لم يعد مسؤولاً أو سقط الاعتماد ⟵ لا نداء.
  { const revoked = await jobAuthBlocker(ex, job); if (revoked) return revoked; }
  if (job.draftId) return (await import("../physio_exam_drafts/store")).draftJobBlocker(ex, job);
  //  §4.he (C6) — التجربةُ على المعاينة كما هي الآن: موجودةٌ والمريضُ حيّ و**البوّابةُ مفتوحة** (العلامةُ الحمراء لا تُتجاوز لتجربة). لا بصمةَ ولا «الأحدث».
  if (job.kind === "eval") {
    const exam = await loadExam(ex, job.examId);
    //  المراجعة — معاينةٌ مُلغاة لا تُجرَّب عليها (كالوظيفة الحقيقية).
    if (!exam || exam.cancelled) return "exam_cancelled";
    const p = ((await ex.execute(sql`SELECT deleted_at FROM patients WHERE id = ${job.patientId}`)).rows ?? [])[0] as any;
    if (!p || p.deleted_at) return "patient_deleted";
    if (!(await examAgentGate(job.examId, ex)).allowed) return "gate_closed";
    return null;
  }
  const exam = await loadExam(ex, job.examId);
  if (!exam || exam.cancelled) return "exam_cancelled";
  const p = ((await ex.execute(sql`SELECT deleted_at FROM patients WHERE id = ${job.patientId}`)).rows ?? [])[0] as any;
  if (!p || p.deleted_at) return "patient_deleted";
  if (fingerprintOf(exam) !== job.examFingerprint) return "exam_changed";
  if ((await newestAgentExamId(ex, job.patientId)) !== job.examId) return "superseded_by_newer_exam";
  if (!(await examAgentGate(job.examId, ex)).allowed) return "gate_closed";
  if (AUTO_TRIGGERS.includes(job.trigger) && await hasActivePlan(ex, job.patientId)) return "has_active_plan";
  //  §4.hb — وظيفةُ «تعديل»: الإعادةُ على خطّةٍ ما زالت منتظرةً على وظيفة الأساس (والقِدَمُ بممنوعٍ الآن مسموح)، والطلبُ على نسخته الأساس.
  if (job.kind === "revise") {
    const plan = job.planId ? ((await ex.execute(sql`SELECT * FROM physio_plans WHERE id = ${job.planId}`)).rows ?? [])[0] as any : null;
    if (job.reviseScope === "return") {
      if (!plan) return "plan_discarded";
      if (!isOpusAwaiting({ origin: plan.origin, status: plan.status }) || Number(plan.agent_job_id) !== job.baseJobId) return "plan_not_awaiting";
      const st = await opusStaleness(ex, plan);
      if (st && st !== "forbidden_now") return st;
      if (await hasActivePlan(ex, job.patientId)) return "has_active_plan";
    } else {
      if (!plan) return "plan_deleted";
      if (plan.status !== "approved") return "plan_closed";
      if (Number(plan.opus_version) !== job.baseVersion) return "base_version_changed";
    }
  }
  return null;
}

/** (الكلفة) هل تُعيد ملاحظاتُ المراجع الكاتبَ؟ الحرجةُ وحدها — وملاحظةٌ عن قيدٍ صريح في المعاينة (لا يرفعها إقرارُ المعتمِد، `isConstraintIssue`).
 *  **وفي «أعِده إلى Bionic AI» والتعديل (`revision`) كلُّ كبيرة**: المراجعُ يضع جزءَ ملاحظة المعتمِد الذي لم يُنفَّذ والتغييرَ غيرَ المطلوب «كبيرةً»
 *  (prompts.ts)، ولو ذهبت إلى المعتمِد «لم تُحلّ» لحُفظت خطّةٌ تتجاهل ملاحظتَه — وهو ما طلب الإعادةَ لأجله.
 *  والباقي يذهب إلى المعتمِد «لم تُحلّ» كما بعد الجولة الأخيرة. */
export function reviewNeedsRewrite(issues: Issue[], examHasConstraints: boolean, revision = false): boolean {
  return issues.some((i) => i.severity === "critical" || (revision && i.severity === "major") || (examHasConstraints && isConstraintIssue(i)));
}

/** §4.it — ما يُكتب على الوظيفة حين أُنقذت خطّتُها بعد توقّف الخصوصية. */
export interface PrivacySalvage { code: "identifier_in_query" | "identifier_leak"; kinds: string[]; stage: string; round: number }
/** آخرُ خطّةٍ مرّت البوّاباتِ بلا مانع ولم تطلب مراجعتُها إعادةَ كتابة — المرشّحةُ للإنقاذ. */
interface SoundDraft {
  plan: SubmittedPlan; gated: GatedPlan; round: number; reviewer: Issue[]; auditor: Issue[];
  /** خطّةُ «خارج المكتبة» لا تُنقذ قبل أن يدقّقها المدقّق. */ audited: boolean;
  /** §4.it (البند ٣ من المراجعة) — أتمّ المراجعُ المستقلّ مراجعتَها: لا إنقاذَ لخطّةٍ لم يرها مراجع (نقطةٌ أقدم بلا الحقل ⟵ لم تُراجَع). */ reviewed?: boolean;
}
interface State {
  drafts: GatedPlan[]; reviews: (Review & { round: number })[]; audits: (Audit & { round: number })[]; gateLog: GateLogEntry[];
  unresolved: { reviewer: Issue[]; auditor: Issue[] }; submissions: number; auditFixUsed: boolean; auditPending: boolean;
  accepted: SubmittedPlan | null; acceptedGated: GatedPlan | null; decline?: Decline; newFinding?: NewFinding;
  sound: SoundDraft | null; privacySalvage?: PrivacySalvage;
  /** §4.iy — قُبلت الخطّةُ بالبوّابات الحتمية وحدها لأنّها على بروتوكولٍ من القائمة القصيرة في «البروتوكول أوّلاً» (قرارُ المالك ٢٠٢٦-١٢-٠٥). */
  reviewSkipped?: "matched";
}

export async function runJob(job: JobRecord, rt: Runtime): Promise<Outcome> {
  //  §4.ib — زمنُ المراحل: كلُّ مدخلٍ يُنقّى ثمّ يُلحق بالترتيب، ويُنتظر آخرُها قبل أن تُختم الوظيفة (`finishRun` يغيّر حالتها فلا يُلحق بعده).
  const t0 = Date.now();
  let chain: Promise<void> = Promise.resolve();
  let accounted = 0;
  const tm: Timer = {
    mark: () => accounted,
    rec: (e) => {
      const x = sanitizeTimingEntry({ ...e, atMs: typeof e.atMs === "number" ? Math.max(0, e.atMs - t0) : 0 });
      if (!x) return;
      if (x.k !== "run") accounted += x.ms;
      if (!rt.recordTiming) return;
      chain = chain.then(() => rt.recordTiming!([x])).catch((err) => console.error(`[physio-agent] job ${job.id} timing record failed:`, err));
    },
    step: async (step, fn, role = null) => {
      const a = Date.now();
      try { return await fn(); } finally { tm.rec({ k: "step", step, role, atMs: a, ms: Date.now() - a }); }
    },
  };
  tm.rec({ k: "run", resumed: Boolean(job.checkpoint?.stage) });
  try { return await runJobTimed(job, rt, tm); } finally { await chain; }
}
interface Timer {
  mark(): number;
  rec(e: Record<string, unknown>): void;
  step<T>(step: TimingStep, fn: () => Promise<T>, role?: AgentRole | null): Promise<T>;
}

async function runJobTimed(job: JobRecord, rt: Runtime, tm: Timer): Promise<Outcome> {
  await rt.setStage("reading");
  const notRunnable = await assertRunnable(job);
  if (notRunnable) return { kind: "cancelled", code: notRunnable };
  const cp = job.checkpoint ?? {};
  const web = webCountsOf(cp.webCounts);
  const rev: RevisionInput | null = job.kind === "revise" ? await buildRevisionInput(db, job) : null;
  const amend = rev?.scope === "amend" ? rev : null;
  //  §4.hz — أين قيس وبأيّ نموذج: لا يُخلط قياسٌ محلّيّ أو مزيّف بقياس الخادم المنشور.
  //  والنموذجُ كذلك — فلا يُخلط زمنُ نموذجين في وسيطٍ واحد (مراجعةُ Codex على #858).
  const runMeta = { runEnv: runEnvNow(), simulated: agentModelIsSimulated(), model: OPUS_MODEL_ID };
  //  §4.hz — المسارُ السريع (تجربةٌ وحدها — `ck_paj_fast_eval`): الأهليةُ تُعاد على المعاينة كما هي الآن قبل أيّ نداءٍ للنموذج.
  let fast: FastPathVerdict | null = null;
  if (job.fastPath) {
    const subj = job.kind === "eval" ? await loadSubject(db, job) : null;
    //  §4.im — **معاينةٌ بمرفقات خارجَ المسار السريع**: الكاتبُ الواحد بلا مراجعٍ لا يدرس تقريراً أو صورة.
    fast = subj?.attachments?.length ? { eligible: false, pathway: null, protocolCode: null, entry: [], exits: [{ code: "has_attachments", ar: "للمعاينة مرفقاتٌ يدرسها المسارُ الكامل" }] } as FastPathVerdict
      : subj ? fastPathEligibility(readStoredAssessment(subj.assessment), { today: baghdadTodayYmd(), texts: examSafetyTexts(subj, job.qa) })
      : { eligible: false, pathway: null, protocolCode: null, entry: [], exits: [{ code: "not_eval", ar: "المسارُ السريع للتجربة وحدها" }] };
    if (!fast.eligible) return { kind: "failed", code: "fast_path_ineligible", detail: fast.exits.map((x) => x.code).join(","), result: { fastPath: fast, ...runMeta } };
  }
  //  §4.ix — **«البروتوكول أوّلاً»** (طلبُ المالك ٢٠٢٦-١٢-٠٥): لكتابةٍ جديدة (لا «تعديل» ولا المسارُ السريع) يطابق الخادمُ المعاينةَ ببروتوكولات المكتبة
  //  قبل الكاتب؛ فإن وُجد ما يلائم بدأ الكاتبُ في وضع «matched» بلا بحثٍ وأوّلُها في سياقه، وإلّا وضعُ المكتبة كما كان.
  //  واستئنافٌ من نقطة `submitted` في وضعٍ آخر (قبل هذه الميزة أو بعد «لا بروتوكولَ يناسب») يبقى على وضعه وسياقه.
  let shortlist: ShortlistEntry[] = [];
  //  §4.ix (المراجعة) — **بعد «لا بروتوكولَ يناسب» لا عودةَ إلى سياق «البروتوكول أوّلاً»**: الاستئنافُ (عند `submitted` أو المدقّق أو الحفظ) بعد الانتقال
  //  إلى «خارج المكتبة» يبني السياقَ بلا القائمة، والقائمةُ الأولى ووضعُ البداية من نقطة الاستئناف (`pf`) لسجلّ الطريق.
  const resumedOtherMode = (cp.stage === "submitted" && typeof cp.writerMode === "string" && cp.writerMode !== "matched") || cp.pf?.switchedToOol === true;
  if (protocolFirstEnabled && !fast && !rev && !resumedOtherMode) {
    shortlist = await tm.step("shortlist", async () => { const subj = await loadSubject(db, job); return subj ? shortlistForExam(db, subj) : []; });
  }
  const pfCandidates: ShortlistEntry[] = shortlist.length ? shortlist : Array.isArray(cp.pf?.candidates) ? cp.pf.candidates : [];
  const pfStartMode: string | null = typeof cp.pf?.startMode === "string" ? cp.pf.startMode : null;
  const ctxA: AgentContext = await tm.step("context", () => buildAgentContext(job, db, web.writer, rev, fast?.protocolCode ? { protocolCode: fast.protocolCode } : null,
    shortlist.length ? { shortlist } : null));
  //  §4.ix (المراجعة) — **سياقُ «خارج المكتبة» بعد الانتقال من «البروتوكول أوّلاً»**: بلا القائمة ولا البروتوكول المُدرَج ولا «لا بحثَ في هذه الجولة»
  //  (`rules.protocolFirst` · `webResearchAvailable:false` · `library.protocolDetail`) — يُبنى مرّةً عند الانتقال، والكاتبُ والمراجعُ والمدقّقُ يقرؤونه.
  let ctxText = ctxA.initialUser;
  const leaveMatchedContext = async () => {
    if (!shortlist.length) return;
    ctxText = (await tm.step("context", () => buildAgentContext(job, db, web.writer, rev, null, null))).initialUser;
  };
  //  تقريرُ وكيل كروم (D2) — **مدخلاتُ الشدّة قبل محادثةٍ تحتاجها لا بعدها**: «خارج المكتبة» يلزمه
  //  حاصراتُ بيتا والرجفانُ والوزن، والكاتبُ لا يملك خانةَ معاينة — فكانت البوّابةُ تعيده «راجِع» جولةً بعد جولة حتى الأخيرة (٧٫٦ دقيقة).
  //  الآن تقف الوظيفةُ `exam_confirmation_needed` بالبند نفسِه وأسماء الخانات قبل أيّ نداءٍ للنموذج لتلك المحادثة. المعاينةُ كما تقرؤها البوّابات.
  const intensityPrecheck = async (plan: { protocolCode: string | null; outOfLibrary: boolean }): Promise<ExamConfirmIssue | null> => {
    const exam = job.draftId ? ctxA.exam : await loadExam(db, job.examId);
    return exam ? intensityInputsIssue(readStoredAssessment(exam.assessment), plan) : null;
  };
  const examinerOutcome = (issues: readonly { code: string; target: string | null }[]): Outcome =>
    ({ kind: "failed", code: "exam_confirmation_needed", detail: examConfirmDetail(issues), result: resultOf() });
  const fastProtocolId = fast ? ctxA.library.find((l) => l.code === fast!.protocolCode)?.id ?? null : null;
  if (fast && !fastProtocolId) return { kind: "failed", code: "fast_path_protocol_missing", detail: fast.protocolCode, result: { fastPath: fast, ...runMeta } };
  let asksInRevision = 0;
  const runCtx: RunCtx = {
    ids: ctxA.ids, signal: rt.signal, sleep: rt.sleep,
    checkpoint: () => { if (rt.signal.aborted) { const r = (rt.signal as any).reason; throw r instanceof AgentStop ? r : new AgentStop("cancel"); } },
    usage: { writer: emptyUsage(), reviewer: emptyUsage(), auditor: emptyUsage(), ...(cp.usage ?? {}) }, web,
    fetched: new Set<string>(cp.fetchedUrls ?? []), searched: new Set<string>(cp.searchedUrls ?? []), trace: [] as TraceEntry[],
    onResearch: () => { if (stageNow === "writing") { stageNow = "research"; rt.setStage("research").catch(() => {}); } },
    onRetry: rt.onRetry, onPrivacyStop: rt.onPrivacyStop,
    onRefusal: (role, details) => { refusalsSeen.push({ role, category: (details as any)?.category ?? null }); },
    //  §4.he (C4) — كلُّ جولةٍ تُحسب وتُحفظ فور وصولها، فإخفاقٌ بعد آخر نقطة استئنافٍ لا يُسقطها من الكلفة.
    onTurn: async (role, usage, sentAt) => {
      if (!rt.recordUsage) return;
      try { await rt.recordUsage(role, turnUsageFromApi(usage), sentAt); } catch (e) { console.error(`[physio-agent] job ${job.id} usage record failed:`, e); }
    },
    onTiming: (e) => tm.rec(e), timingMark: () => tm.mark(),
  };
  const refusalsSeen: { role: AgentRole; category: string | null }[] = [];
  //  §4.ix — وضعُ محادثة الكاتب الجارية (يحكم أدواتِ المراجع) وهل انتقل إلى «خارج المكتبة».
  //  ويُحفظان في كلّ نقطة استئناف (`pf`) — فالاستئنافُ عند المدقّق أو الحفظ يكتب الطريقَ الصحيح.
  let passMode: WebMode = fast ? "fast" : (cp.pf?.passMode === "matched" || cp.pf?.passMode === "out_of_library") ? cp.pf.passMode : "library";
  let switchedToOol = cp.pf?.switchedToOol === true;
  //  تُنتظر قبل المرحلة التالية، وعلى مرحلتها بعينها (`noteStage` في العامل) — وإخفاقُها لا يوقف الوظيفة.
  const note = async (stage: string, noteAr: string) => { await rt.noteStage?.(stage, noteAr).catch(() => {}); };
  let stageNow = "reading";
  const st: State = {
    drafts: cp.drafts ?? [], reviews: cp.reviews ?? [], audits: cp.audits ?? [], gateLog: cp.gateLog ?? [],
    unresolved: cp.unresolved ?? { reviewer: [], auditor: [] }, submissions: 0, auditFixUsed: false, auditPending: false,
    accepted: cp.accepted ?? null, acceptedGated: cp.acceptedGated ?? null, sound: cp.sound ?? null,
    //  §4.iy — يعبر نقاطَ الاستئناف بعد القبول («saving») ونقطةَ التبنّي: الخطّةُ المقبولة بلا مراجعٍ تبقى كذلك في السجلّ.
    ...(cp.reviewSkipped === "matched" ? { reviewSkipped: "matched" as const } : {}),
  };
  const resultOf = (): Record<string, any> => ({
    drafts: st.drafts, reviews: st.reviews, audits: st.audits, gateLog: st.gateLog, unresolved: st.unresolved,
    ...(st.decline ? { decline: st.decline } : {}), ...(st.newFinding ? { newFinding: st.newFinding } : {}),
    sources: st.acceptedGated?.sources ?? [], fetchedUrls: Array.from(runCtx.fetched), searchedUrls: Array.from(runCtx.searched).slice(0, 500),
    usage: { ...runCtx.usage, web, webSearches: web.writer.searches + web.reviewer.searches + web.auditor.searches,
      webFetches: web.writer.fetches + web.reviewer.fetches + web.auditor.fetches }, trace: runCtx.trace.slice(0, 400),
    ...(refusalsSeen.length ? { refusals: refusalsSeen } : {}),
    ...(st.privacySalvage ? { privacySalvage: st.privacySalvage } : {}),
    //  §4.iy — المراجعُ الثاني لم يُستدعَ بقصد (لا لعطل): لصفحة الكلفة وقياس الزمن.
    ...(st.reviewSkipped ? { reviewSkipped: st.reviewSkipped } : {}),
    ...runMeta, ...(fast ? { fastPath: fast } : {}),
    //  §4.ix — أيُّ طريقٍ كُتبت به الخطّة (للفرق في الزمن والكلفة): رموزٌ ودرجاتٌ وحدها، لا نصَّ من المعاينة.
    ...(job.kind !== "revise" ? { protocolFirst: {
      candidates: pfCandidates.map((m) => ({ code: m.code, score: m.score, approved: m.approved, origin: m.origin, hint: m.hint })),
      startMode: fast ? "fast" : pfStartMode ?? (pfCandidates.length ? "matched" : "library"), switchedToOol: switchedToOol,
      chosenCode: (() => { const g = st.acceptedGated as any; const id = g?.mode === "library" ? g.protocolId : null;
        return id ? ctxA.library.find((l) => l.id === id)?.code ?? null : null; })(),
      path: fast ? "fast" : passMode,
    } } : {}),
  });
  //  §4.it — `extra`: ما تحتاجه نقطةُ `submitted` وحدها (التقديمُ المعلَّق ووضعُ الكاتب) — والنقاطُ بعدها لا تحمله.
  const checkpointNow = async (stage: string, extra: Record<string, unknown> = {}) => {
    await tm.step("checkpoint", () => rt.saveCheckpoint({ stage, accepted: st.accepted, acceptedGated: st.acceptedGated, drafts: st.drafts, reviews: st.reviews, audits: st.audits,
      gateLog: st.gateLog, unresolved: st.unresolved, fetchedUrls: Array.from(runCtx.fetched), searchedUrls: Array.from(runCtx.searched),
      webCounts: web, usage: runCtx.usage, sound: st.sound, ...(st.reviewSkipped ? { reviewSkipped: st.reviewSkipped } : {}),
      pf: { passMode, switchedToOol, startMode: fast ? "fast" : pfStartMode ?? (pfCandidates.length ? "matched" : "library"),
        candidates: pfCandidates.map((m) => ({ id: m.id, code: m.code, score: m.score, approved: m.approved, origin: m.origin, hint: m.hint, matchedOn: [] })) }, ...extra }));
    hook?.(`after_checkpoint_${stage}`);
  };
  type GateResult = { plan: GatedPlan; log: GateLogEntry[]; blocking: GateLogEntry[]; diff?: unknown };
  const gateFor = (plan: SubmittedPlan, final: boolean, round: number): Promise<GateResult> => tm.step("gates", () => gateForRaw(plan, final, round), "writer");
  const gateForRaw = async (plan: SubmittedPlan, final: boolean, round: number): Promise<GateResult> => {
    //  §4.hb — تعديلُ Opus بعد الاعتماد: البوّاباتُ على النسخة كاملةً (`opus_amend`) — والخطّةُ هنا لقطةٌ لا `GatedPlan`.
    if (amend && amend.base) {
      const r = await amendGate(db, amend.plan, amend.base, plan, runCtx.fetched, job.examId);
      return { plan: r.plan as any, log: r.log, blocking: r.blocking, diff: redactDeep(r.diff, ctxA.ids) };
    }
    const g = await buildGateContext(db, { patientId: job.patientId, examId: job.examId, branchId: job.branchId,
      protocolId: plan.mode === "library" ? plan.protocolId : null,
      exerciseIds: [...plan.phases.flatMap((p) => p.exercises.map((x) => x.exerciseId ?? 0)), ...plan.exerciseChanges.map((c) => c.toExerciseId ?? 0)],
      fetched: runCtx.fetched, searched: runCtx.searched, final, at: `round_${round}`, qa: job.qa,
      //  §4.he — وظيفةُ المسوّدة: البوّابةُ على لقطتها، والسياقُ منها.
      agentGate: job.draftId ? await (await import("../physio_exam_drafts/store")).draftJobGate(db, job) : await examAgentGate(job.examId),
      subject: job.draftId ? ctxA.exam : null,
      //  §4.iz — مسوّدةٌ بلا مجموعة تصحّ مع «غير ذلك» أو مجموعةٍ أخرى **إن طابقها التشخيص**: في القائمة القصيرة لهذه الوظيفة، أو بروتوكولُ الخطّة في «أعِده».
      acceptedProtocolCodes: rev ? [ctxA.library.find((l) => l.id === Number(rev.plan?.protocol_id))?.code].filter((c): c is string => Boolean(c))
        : pfCandidates.map((m) => m.code) });
    //  «أعِده إلى Opus»: الممنوعُ اتّحادُ كلّ ما منعه المعتمِدون (D10).
    //  مفاتيحُ قيود المعاينة لما يُعدّ جهازاً مسموحاً في «الأجهزةُ إلزامية» — جهازٌ يخالفها ليس بديلاً يُطلب.
    //  سليم Q7 — ومعها القيودُ الافتراضية بعد العملية برمز البروتوكول المكتوب.
    const pdCode = g.protocol?.code ?? null;
    const constraintKeys = examConstraintsOfRow(ctxA.exam, job.qa, { protocolCode: pdCode }).map((c) => c.key);
    const res = applyPlanGates(plan, { ...(rev ? { ...g, forbidden: rev.forbidden.map((f) => ({ deviceCode: f.deviceCode, reasonAr: f.reasonAr, source: f.source })) } : g), constraintKeys });
    //  واقعةُ ٣٢٩٠ — **بندٌ يخالف قيداً صريحاً في المعاينة** (الانحناءُ والالتواءُ والرفعُ والتحمّل): في الجولات يُعاد إلى الكاتب ليستبدله، وفي الأخيرة
    //  يبقى الاقتراحُ للمراجعة والتصحيح ويُكتب في سجلّه — والاعتمادُ يُحجب حتى يُصحَّح (`applyEditGates`)، لا بإقرار.
    {
      const constraints = examConstraintsOfRow(ctxA.exam, job.qa, { protocolCode: pdCode });
      if (constraints.length) {
        const snap = await snapshotFromGatedTx(db, res.plan, { patientId: job.patientId, branchId: job.branchId, exam: ctxA.exam, forbidden: [] });
        const ids = snap.phases.flatMap((p) => p.exercises.map((x) => x.exerciseId));
        const entries = constraintGateEntries(verdictOf(snap, constraints, await constraintCards(db, ids)), { violationsOnly: true });
        if (entries.length) {
          if (!final) { res.blocking.push(...entries); res.log.push(...entries); }
          else res.log.push(...entries.map((e) => ({ ...e, kind: "warning" as const, reasonAr: `يمنع الاعتمادَ حتى يُصحَّح: ${e.reasonAr}` })));
        }
      }
    }
    //  §4.ib — **جرعةُ الزيارة وتكرارُ البيت قرارٌ منظّم** — على اللقطة (نصُّ البطاقة معها): في الجولات يُعاد إلى الكاتب ليكتب القرار، وفي الأخيرة
    //  يبقى الاقتراحُ للتصحيح ويُكتب في سجلّه — والاعتمادُ يُحجب بالقاعدة نفسِها (`applyEditGates`).
    {
      const snap = await snapshotFromGatedTx(db, res.plan, { patientId: job.patientId, branchId: job.branchId, exam: ctxA.exam, forbidden: [] });
      const entries = exerciseDoseIssues(snap.phases).map((i) => ({ code: i.code, kind: "blocking" as const, target: i.target, reasonAr: i.reasonAr }));
      if (entries.length) {
        if (!final) { res.blocking.push(...entries); res.log.push(...entries); }
        else res.log.push(...entries.map((e) => ({ ...e, kind: "warning" as const, reasonAr: `يمنع الاعتمادَ حتى يُصحَّح: ${e.reasonAr}` })));
      }
    }
    //  §4.ia — **الجدولُ الفعليّ** (التناوبُ والدوريُّ ويومُ الموجات): زمنُ الزيارة ومدّةُ البرنامج، وسببُ كلّ جهازٍ مساعد وشرطُ إعادة النظر فيه.
    //  في الجولات يُعاد إلى الكاتب ليصحّحه، وفي الأخيرة يبقى الاقتراحُ للتصحيح ويُكتب في سجلّه — والاعتمادُ يُحجب بالجدول نفسِه (`applyEditGates`).
    {
      const entries = scheduleGateEntries(res.plan);
      if (entries.length) {
        if (!final) { res.blocking.push(...entries); res.log.push(...entries); }
        //  §4.jk — الاعتمادُ لا يُحجب بالجدول بعد اليوم: تنبيهٌ يراه المعتمِد.
        else res.log.push(...entries.map((e) => ({ ...e, kind: "warning" as const, reasonAr: `تنبيه: ${e.reasonAr}` })));
      }
    }
    if (rev && rev.previousSnapshot) {
      const now = await snapshotFromGatedTx(db, res.plan, { patientId: job.patientId, branchId: job.branchId, exam: ctxA.exam, forbidden: rev.forbidden });
      return { ...res, diff: redactDeep(diffSnapshots(rev.previousSnapshot, now, res.log, "writer"), ctxA.ids) };
    }
    return res;
  };
  //  §4.hb — المراجعُ والمدقّقُ يقرآن «التعديل» كالكاتب: **ملاحظةُ المعتمِد في «كتلة التعديل» آخرَ كتلة نصٍّ في الرسالة الأولى** (`finalBlocks`) — فكتلةٌ
  //  مزوّرة في نصّ المعاينة داخل CONTEXT تبقى بياناً عندهم أيضاً — و`revision` (منقّىً) في CONTEXT مرّةً واحدة، والفرقُ هنا وحده.
  //  وكلُّ نصٍّ في الخطّة منقّى (المعتمِدُ قد كتب اسمَ المريض في احتياط).
  const revisionText = (diff: unknown) => rev ? `\nDIFF:\n${JSON.stringify(diff ?? null)}` : "";
  const revisionBlocks = ctxA.revisionBlock ? [ctxA.revisionBlock] : [];
  //  §4.it — منقّى **في كلّ وظيفة**: رقمٌ في نصّ الكاتب يشبه رمزَ المريض لا يوقف المراجعَ بـ`identifier_leak` بعد خطّةٍ سليمة.
  const planText = (plan: unknown) => JSON.stringify(redactDeep(plan, ctxA.ids));
  //  §4.it (البند ٣ من المراجعة) — **وسجلُّ البوّابات منقّى كذلك** إلى المراجع والكاتب: فيه نصٌّ كتبه الكاتب (سببُ تبديل التمرين أو إسقاط الهدف)،
  //  فرقمٌ فيه يشبه الهاتفَ أو الرمز لا يوقف المراجعَ ولا جولةَ الإصلاح. والمحفوظُ في `st.gateLog` كما هو.
  //  §4.iq (البند ٤ من المراجعة) — رمزُ بروتوكول الخطّة (للقيود الافتراضية بعد العملية) كما تقرؤه البوّاباتُ والاعتماد.
  const protocolCodeOf = async (protocolId: number | null | undefined): Promise<string | null> => protocolId
    ? (((await db.execute(sql`SELECT code FROM physio_protocols WHERE id = ${protocolId}`)) as any).rows?.[0]?.code ?? null) : null;
  const gateLogText = (log: unknown) => JSON.stringify(redactDeep(log, ctxA.ids));
  const reviseText = (payload: Record<string, unknown>) => JSON.stringify(redactDeep(payload, ctxA.ids));
  let lastDiff: unknown = null;
  //  (الكلفة) السياقُ كتلةٌ ثابتة قبل نصّ الجولة (`cachedContext`) — فجولةُ المراجع التالية تقرؤه من المخزّن؛ وما يتغيّر كلَّ جولةٍ بعده.
  const contextBlock = () => `CONTEXT (JSON) — the examination context the writer had:\n${ctxText}`;
  const reviewInput = (plan: GatedPlan, gateLog: GateLogEntry[], round: number) =>
    `REVIEW TASK — round ${round}. The examination context the writer had is CONTEXT (JSON, above). The plan after the deterministic gates is PLAN (JSON); GATE_LOG lists what the code removed or clamped.\nPLAN:\n${planText(plan)}\nGATE_LOG:\n${gateLogText(gateLog)}${revisionText(lastDiff)}`;
  const auditInput = (plan: GatedPlan, round: number) =>
    `AUDIT TASK — out-of-library plan, round ${round}. CONTEXT (JSON, above) is the examination context; PLAN (JSON) is the plan after the gates; FETCHED lists the URLs the writer opened.\nPLAN:\n${planText(plan)}\nFETCHED:\n${JSON.stringify(Array.from(runCtx.fetched))}`;

  type Sub = { kind: "review"; review: Review } | { kind: "audit"; audit: Audit } | { kind: "declined"; decline: Decline } | { kind: "new_finding"; finding: NewFinding };
  //  §4.he (C1) — أدواتُ المراجع وميزانيّتُه بنوع الخطّة التي يراجعها (يُعرف قبل أن تبدأ محادثتُه، فهي ثابتةٌ فيها).
  //  §4.ix — خطّةُ مكتبةٍ كُتبت في «البروتوكول أوّلاً» يراجعها المراجعُ بلا بحثٍ كذلك («matched») — §4.iy: وهي على بروتوكولٍ من خارج القائمة وحدها.
  const planMode = (plan: unknown): WebMode => (plan as any)?.mode === "out_of_library" ? "out_of_library" : passMode === "matched" ? "matched" : "library";
  const runReviewer = async (plan: GatedPlan, gateLog: GateLogEntry[], round: number): Promise<Sub> => {
    stageNow = "review"; await rt.setStage("review");
    return await runConversation("reviewer", reviewInput(plan, gateLog, round), runCtx, async (name, input): Promise<TerminalResult> => {
      if (name === "submit_review") { const r = parseReview(input); return r.ok ? { kind: "done", outcome: { kind: "review", review: r.value } } : { kind: "continue", isError: true, content: JSON.stringify({ errors: r.errors }) }; }
      if (name === "decline_plan") { const r = parseDecline(input, "reviewer"); return r.ok ? { kind: "done", outcome: { kind: "declined", decline: r.value } } : { kind: "continue", isError: true, content: JSON.stringify({ errors: r.errors }) }; }
      const r = parseNewFinding(input); return r.ok ? { kind: "done", outcome: { kind: "new_finding", finding: r.value } } : { kind: "continue", isError: true, content: JSON.stringify({ errors: r.errors }) };
    }, revisionBlocks, { mode: planMode(plan), attachments: ctxA.attachmentBlocks, cachedContext: contextBlock() }) as Sub;
  };
  const runAuditor = async (plan: GatedPlan, round: number): Promise<Sub> => {
    stageNow = "audit"; await rt.setStage("audit");
    return await runConversation("auditor", auditInput(plan, round), runCtx, async (name, input): Promise<TerminalResult> => {
      if (name === "submit_audit") { const r = parseAudit(input); return r.ok ? { kind: "done", outcome: { kind: "audit", audit: r.value } } : { kind: "continue", isError: true, content: JSON.stringify({ errors: r.errors }) }; }
      const r = parseNewFinding(input); return r.ok ? { kind: "done", outcome: { kind: "new_finding", finding: r.value } } : { kind: "continue", isError: true, content: JSON.stringify({ errors: r.errors }) };
    }, revisionBlocks, { attachments: ctxA.attachmentBlocks, cachedContext: contextBlock() }) as Sub;
  };
  const subOutcome = (s: Sub): Outcome | null => {
    if (s.kind === "declined") { st.decline = s.decline; return { kind: "declined", decline: s.decline, result: resultOf() }; }
    if (s.kind === "new_finding") { st.newFinding = s.finding; return { kind: "new_finding", finding: s.finding, result: resultOf() }; }
    return null;
  };

  try {
    try {
      return await runStages();
    } catch (e) {
      //  §4.it — **توقّفُ الخصوصية بعد خطّةٍ سليمة لا يُسقطها**: تُحفظ منقّاةً وملاحظةٌ كبيرة يُقرّ بها المعتمِد (لم تكتمل المراجعة).
      if (e instanceof AgentFatal && (e.code === "identifier_in_query" || e.code === "identifier_leak")) {
        if (e.code === "identifier_leak") await rt.onPrivacyStop((e.detail ?? "").split(",").filter(Boolean), "identifier_leak").catch(() => {});
        const saved = await salvageAfterPrivacyStop(e);
        if (saved) return saved;
      }
      throw e;
    }
  } catch (e) {
    //  الإخفاقُ النهائيّ يحمل ما جرى حتى لحظته (المسوّدات والمراجعات والاستهلاك والأثر) — فلا يمحو السجلَّ.
    if (e instanceof AgentFatal) e.result = resultOf();
    else if (e && typeof e === "object" && !(e instanceof AgentStop)) (e as any).agentResult = resultOf();
    throw e;
  }

  /** §4.it — الإنقاذ: لا لوظيفة «تعديل»، ولا بلا خطّةٍ سليمة، ولا «خارج المكتبة» قبل المدقّق، ولا إن بقي في الخطّة المنقّاة ما يكشف هويّة. */
  async function salvageAfterPrivacyStop(e: AgentFatal): Promise<Outcome | null> {
    const cand = st.sound;
    if (job.kind === "revise" || !cand) return null;
    //  §4.it (البند ٣ من المراجعة) — **لا إنقاذَ يتخطّى المراجعةَ المستقلّة**: خطّةٌ توقّف حارسُ الخصوصية قبل أن يُتمّ مراجعُها مراجعتَها تفشل
    //  كما كانت (مدخلُ المراجع وسجلُّ البوّابات منقّيان، فالتوقّفُ هنا من نصٍّ لم يكتبه الكاتب). والإنقاذُ لما راجعه المراجع (ودقّقه المدقّق لـ«خارج المكتبة»).
    if (cand.reviewed !== true) return null;
    if (cand.plan.mode === "out_of_library" && !cand.audited) return null;
    const plan = redactDeep(cand.plan, ctxA.ids), gated = redactDeep(cand.gated, ctxA.ids);
    if (findAuthoredLeaks(JSON.stringify(plan), ctxA.ids).length || findAuthoredLeaks(JSON.stringify(gated), ctxA.ids).length) return null;
    const inAudit = stageNow === "audit";
    const stop: Issue = { id: "privacy_stop", severity: "major", area: "privacy",
      problemEn: "Independent review did not complete: the privacy guard stopped the job",
      problemAr: "لم تكتمل المراجعةُ المستقلّة: أوقف حارسُ الخصوصية الوظيفة — راجع الخطّة كاملةً قبل الاعتماد", fixEn: "" };
    const unresolved = { reviewer: [...cand.reviewer, ...(inAudit ? [] : [stop])], auditor: [...cand.auditor, ...(inAudit ? [stop] : [])] };
    if ([...unresolved.reviewer, ...unresolved.auditor].some((i) => i.severity === "critical")) return null;
    st.unresolved = unresolved;
    st.accepted = plan; st.acceptedGated = gated;
    st.privacySalvage = { code: e.code as PrivacySalvage["code"], kinds: (e.detail ?? "").split(",").filter(Boolean).slice(0, 10), stage: stageNow, round: cand.round };
    await rt.onPrivacySalvage?.(st.privacySalvage).catch(() => {});
    stageNow = "saving"; await rt.setStage("saving");
    runCtx.checkpoint();
    return tm.step("save", saveNow);
  }

  async function runStages(): Promise<Outcome> {
    let outcome: Outcome | null = null;
    //  §4.iw — **لا أسئلةَ قبل الخطّة** (قرارُ المالك ٢٠٢٦-١٢-٠٥): ما كان يُسأل (المجموعةُ ومدخلاتُ الموانع والحذر وبدايةُ الأعراض) يصير
    //  تنبيهاً قصيراً أوّلَ الخطّة (`examConfirmAlerts` في البوّابات)، والموانعُ تحسب المجهولَ بأسوأ قيمه. والعلاماتُ الحمراء بوّابةٌ قبل الوظيفة كما كانت.
    // ══ الكاتب (ما لم يتجاوزه الاستئناف) ══
    if (!st.accepted) {
      stageNow = "writing"; await rt.setStage("writing");
      //  §4.he (C1) — الكاتبُ يبدأ في وضع المكتبة (وطلبُ «تعديل» بوضع خطّته)، و«لا بروتوكولَ يناسب» ⟵ محادثةٌ جديدة بميزانية «خارج المكتبة» (`tools.ts`).
      let writerMode: WebMode = fast ? "fast" : rev ? (((rev.base?.snapshot as any)?.mode ?? (rev.previousSnapshot as any)?.mode) === "out_of_library" ? "out_of_library" : "library")
        : shortlist.length ? "matched" : "library";
      passMode = writerMode;
      let oolReason: string | null = null;
      const writerHandler = async (name: string, input: unknown): Promise<TerminalResult> => {
        const err = (errors: string[]): TerminalResult => ({ kind: "continue", isError: true, content: JSON.stringify({ errors }) });
        if (name === "request_out_of_library_research") {
          const reason = typeof (input as any)?.reason_en === "string" ? String((input as any).reason_en).trim() : "";
          return { kind: "done", outcome: { kind: "switch_ool", reason: reason || "no library protocol fits" } };
        }
        if (name === "ask_questions") {
          //  §4.iw — الأسئلةُ معطّلة: الأداةُ ليست في قائمة الكاتب؛ ومَن يناديها يُردّ مرّةً بالبديل (`alerts_ar`)، والثانيةُ تُنهي الوظيفة.
          //  §4.hb D8 — وفي «التعديل» كما كانت.
          if (asksInRevision++ >= 1) throw new AgentFatal(rev ? "questions_in_revision" : "questions_disabled");
          return { kind: "continue", isError: true, content: rev ? QUESTIONS_DISABLED_ERROR : NO_QUESTIONS_ERROR };
        }
        if (name === "decline_plan") {
          const d = parseDecline(input, "writer");
          if (!d.ok) return err(d.errors);
          st.decline = d.value; return { kind: "done", outcome: { kind: "declined", decline: d.value, result: resultOf() } };
        }
        if (name === "report_new_finding") {
          const f = parseNewFinding(input);
          if (!f.ok) return err(f.errors);
          st.newFinding = f.value; return { kind: "done", outcome: { kind: "new_finding", finding: f.value, result: resultOf() } };
        }
        // ── submit_plan ──
        const parsed = parseSubmittedPlan(input, amend?.base ? { mode: amend.base.snapshot.mode, protocolId: amend.base.snapshot.protocolId } : null);
        if (!parsed.ok) return err(parsed.errors);
        const plan = parsed.value;
        if ((writerMode === "library" || writerMode === "matched") && plan.mode === "out_of_library") return { kind: "continue", isError: true, content: OOL_NEEDS_PASS_ERROR };
        //  §4.hz — المسارُ السريع على بروتوكوله وحده: غيرُه خطأٌ يُصحَّح ولا يُحسب تقديماً.
        if (writerMode === "fast" && (plan.mode !== "library" || plan.protocolId !== fastProtocolId)) {
          return { kind: "continue", isError: true, content: JSON.stringify({ errors: [`Fast path: submit a library plan on protocol_id ${fastProtocolId} only.`] }) };
        }
        //  §4.it — **نقطةُ `submitted`**: التقديمُ محفوظٌ قبل البوّابات والمراجع — فإعادةُ النشر في أثنائهما تستأنف منه لا من أوّل الكتابة.
        //  والمسوّداتُ وسجلُّ البوّابات فيها ما قبل هذا التقديم، فالإعادةُ لا تكرّرهما.
        await checkpointNow("submitted", { pendingInput: input, submissionsBefore: st.submissions, writerMode, oolReason,
          auditFixUsed: st.auditFixUsed, auditPending: st.auditPending });
        st.submissions += 1;
        const round = st.submissions;
        const auditRound = st.auditPending;
        const final = round >= 1 + MAX_WRITER_ROUNDS || auditRound;
        if (runCtx.fetched.size) await note(stageNow, researchStageNote(runCtx.fetched.size));
        stageNow = "gates"; await rt.setStage("gates");
        const g = await gateFor(plan, final, round);
        lastDiff = g.diff ?? null;
        st.gateLog.push(...g.log);
        st.drafts.push(g.plan);
        { const byGate = (g.plan.removed ?? []).filter((r) => r.by === "gate").length;
          const changed = g.log.filter((e) => e.kind === "removed" || e.kind === "clamped").length;
          await note("gates", gatesStageNote(byGate, Math.max(0, changed - byGate))); }
        //  §4.hd (المراجعة) — ما لا يصلحه الكاتبُ بل الفاحصُ في المعاينة: تناقضُ النصّ وورقةِ السلامة دائماً، وكلُّ ما يلزم المعاينةَ في «التعديل»
        //  (لا أسئلةَ فيه) ⟵ تنتهي الوظيفةُ `exam_confirmation_needed` بالخانات — لا «بوّاباتٌ مانعة» مبهمة.
        //  D2 — وخطّةُ «خارج المكتبة» بلا مدخلات الشدّة: لا بروتوكولَ يُبدَّل إليه ولا خانةَ يكتبها الكاتب ⟵ للفاحص في الحال، لا «راجِع».
        const examinerFix = g.blocking.filter((b) => b.code === "exam_text_safety_conflict" || (rev && EXAM_CONFIRM_CODES.has(b.code) && b.code !== "library_protocol_outside_group")
          //  §4.iz — **وبروتوكولُ الشدّة العالية من المكتبة كذلك** (المراجعة): الكاتبُ لا يملك الخانة، و«راجِع» تدفعه إلى بروتوكولٍ لا يناسب التشخيص.
          || b.code === "exam_caution_safety_missing");
        if (examinerFix.length || (final && g.blocking.length && g.blocking.every((b) => EXAM_CONFIRM_CODES.has(b.code)))) {
          const list = examinerFix.length ? examinerFix : g.blocking;
          return { kind: "done", outcome: { kind: "failed", code: "exam_confirmation_needed", detail: examConfirmDetail(list), result: resultOf() } };
        }
        if (g.blocking.length) {
          if (!final) return { kind: "continue", isError: false, content: reviseText({ status: "revise", round, blockingGateIssues: g.blocking, reviewerIssues: [], auditorIssues: [], gateLog: g.log }) };
          const code = g.blocking.some((b) => b.code === "empty_plan") ? "empty_plan" : "gates_blocking";
          return { kind: "done", outcome: { kind: "failed", code, detail: g.blocking.map((b) => b.code).join(","), result: resultOf() } };
        }
        //  §4.it — خطّةٌ مرّت البوّاباتِ بلا مانع: المرشّحةُ للإنقاذ إن أوقف حارسُ الخصوصية مراجعتَها.
        //  وفي جولة المدقّق تبقى ملاحظاتُ مدقّقه الأوّل معها (لم يُرَ التعديلُ بعد).
        st.sound = { plan, gated: g.plan, round, reviewer: [], auditor: auditRound ? (st.audits.at(-1)?.issues ?? []) : [], audited: false };
        //  §4.hz — المسارُ السريع: البوّاباتُ الحتمية هي المراجع — لا مراجعَ مستقلّ ولا مدقّق.
        if (writerMode === "fast") { st.accepted = plan; st.acceptedGated = g.plan; return { kind: "done", outcome: { kind: "done" } }; }
        //  §4.iy — **«البروتوكول أوّلاً» بلا مراجعٍ ثانٍ** (قرارُ المالك ٢٠٢٦-١٢-٠٥ «استغنِ عن المراجع الثاني»): خطّةُ مكتبةٍ على بروتوكولٍ
        //  من القائمة القصيرة (التي طابقها الخادمُ بالتشخيص والمنطقة والعمر) تُقبل بالبوّابات الحتمية وحدها — وكلُّ مانعٍ فيها أوقفها أعلاه.
        //  وخطّةٌ على بروتوكولٍ اختاره الكاتبُ من خارج القائمة (لم يُطابَق عمرُه ولا منطقتُه) يراجعها المراجعُ كما كان؛ و«خارج المكتبة» كما كان.
        //  §4.iy (المراجعة) — **ومعاينةٌ بمرفقات تبقى للمراجع** (قاعدةُ §4.im/§4.hz): البوّاباتُ لا تقرأ تقريراً ولا صورة، فلا يكون الكاتبُ وحده قارئَها.
        if (writerMode === "matched" && plan.mode === "library" && !ctxA.attachmentBlocks?.length && shortlist.some((m) => m.id === plan.protocolId)) {
          st.accepted = plan; st.acceptedGated = g.plan; st.reviewSkipped = "matched";
          await note("gates", "طابق بروتوكولاً من المكتبة — البوّاباتُ الحتمية تكفي، بلا مراجعٍ ثانٍ");
          return { kind: "done", outcome: { kind: "done" } };
        }
        const rv = await runReviewer(g.plan, g.log, round);
        const so = subOutcome(rv);
        if (so) return { kind: "done", outcome: so };
        const review = (rv as { kind: "review"; review: Review }).review;
        st.reviews.push({ ...review, round });
        if (st.sound) { st.sound.reviewer = review.verdict === "revise" ? review.issues : []; st.sound.reviewed = true; }
        await note("review", reviewStageNote(review.verdict, review.issues.length, "reviewer"));
        if (auditRound) {
          //  جولةُ المدقّق: المراجعُ مرّةً على التعديل، ثمّ المدقّقُ مرّةً أخيرة — وما بقي «لم يُحلّ».
          st.auditPending = false;
          st.unresolved.reviewer = review.verdict === "revise" ? review.issues : [];
          const au = await runAuditor(g.plan, round);
          const ao = subOutcome(au);
          if (ao) return { kind: "done", outcome: ao };
          const audit = (au as { kind: "audit"; audit: Audit }).audit;
          st.audits.push({ ...audit, round });
          await note("audit", reviewStageNote(audit.verdict, audit.issues.length, "auditor"));
          st.unresolved.auditor = audit.verdict === "concerns" ? audit.issues : [];
          st.accepted = plan; st.acceptedGated = g.plan;
          return { kind: "done", outcome: { kind: "done" } };
        }
        //  (الكلفة) **الحرجةُ وحدها تُعيد الكاتب** (وما لا يرفعه إقرار: ملاحظةُ قيدٍ صريح في المعاينة) — والكبيرةُ والصغيرةُ للمعتمِد «لم تُحلّ».
        if (review.verdict === "revise" && round < 1 + MAX_WRITER_ROUNDS && reviewNeedsRewrite(review.issues,
          //  قيودُ المعاينة من المصدر الذي يحجب به الاعتمادُ (`examConstraintsUnion` — الحيّةُ وأحدثُ معاينةٍ بأيّ استمارة).
          //  §4.iq (البند ٤ من المراجعة) — برمز بروتوكول الخطّة: القيدُ الافتراضيّ بعد العملية الذي يحجب الاعتمادَ يُعيد الكاتبَ كذلك.
          (await examConstraintsUnion(db, job.patientId, ctxA.exam, job.qa, await protocolCodeOf(g.plan.mode === "library" ? g.plan.protocolId : null))).length > 0, !!rev)) {
          //  §4.it — ملاحظةٌ تُعيد الكاتب: الخطّةُ ليست سليمة، فلا تُنقذ إن توقّفت جولةُ الإصلاح.
          st.sound = null;
          return { kind: "continue", isError: false, content: reviseText({ status: "revise", round, blockingGateIssues: [], reviewerIssues: review.issues, auditorIssues: [], gateLog: g.log }) };
        }
        st.unresolved.reviewer = review.verdict === "revise" ? review.issues : [];
        st.accepted = plan; st.acceptedGated = g.plan;
        if (plan.mode === "out_of_library" && st.audits.length === 0) {
          await checkpointNow("audit");
          const au = await runAuditor(g.plan, round);
          const ao = subOutcome(au);
          if (ao) return { kind: "done", outcome: ao };
          const audit = (au as { kind: "audit"; audit: Audit }).audit;
          st.audits.push({ ...audit, round });
          await note("audit", reviewStageNote(audit.verdict, audit.issues.length, "auditor"));
          if (st.sound) { st.sound.audited = true; st.sound.auditor = audit.verdict === "concerns" ? audit.issues : []; }
          if (audit.verdict === "concerns" && !st.auditFixUsed) {
            st.auditFixUsed = true; st.auditPending = true; st.accepted = null; st.acceptedGated = null;
            return { kind: "continue", isError: false, content: reviseText({ status: "revise", round, blockingGateIssues: [], reviewerIssues: [], auditorIssues: audit.issues, gateLog: g.log }) };
          }
          st.unresolved.auditor = audit.verdict === "concerns" ? audit.issues : [];
        }
        return { kind: "done", outcome: { kind: "done" } };
      };
      let writerOut: any = null;
      //  §4.it — **الاستئنافُ من نقطة `submitted`**: التقديمُ المحفوظ يُعاد على البوّابات (طازجةً — قد تغيّر سياقُها) والمراجع بلا كاتب؛
      //  وإن طلب ذلك إصلاحاً بدأ الكاتبُ محادثتَه بتقديمه السابق وردِّ الخادم عليه (`resumeRewriteNote`) لا من الصفر.
      let resumeNote: string | null = null;
      if (cp.stage === "submitted" && cp.pendingInput !== undefined && cp.pendingInput !== null) {
        if (!fast && (cp.writerMode === "library" || cp.writerMode === "out_of_library" || (cp.writerMode === "matched" && shortlist.length))) writerMode = cp.writerMode;
        passMode = writerMode;
        if (writerMode === "out_of_library" && !rev) switchedToOol = true;
        oolReason = typeof cp.oolReason === "string" ? cp.oolReason : null;
        st.submissions = Math.max(0, Number(cp.submissionsBefore) || 0);
        st.auditFixUsed = cp.auditFixUsed === true; st.auditPending = cp.auditPending === true;
        const r = await writerHandler("submit_plan", cp.pendingInput);
        if (r.kind === "done") writerOut = r.outcome;
        else resumeNote = resumeRewriteNote(redactDeep(cp.pendingInput, ctxA.ids), redactAuthoredText(r.content, ctxA.ids));
      }
      //  §4.iz — **قبل أوّل نداءٍ للكاتب في «البروتوكول أوّلاً»**: إن كانت القائمةُ القصيرة كلُّها بروتوكولاتِ شدّةٍ عالية (الجلطةُ المزمنة، باركنسون…)
      //  فمدخلاتُ الشدّة لازمةٌ لكلّ خطّةٍ تلائم التشخيص — فتُطلب من الفاحص الآن بلا نداءٍ واحد للنموذج.
      if (writerOut === null && writerMode === "matched" && !cp.pendingInput && shortlist.length && shortlist.every((m) => HIGH_INTENSITY_PROTOCOLS.includes(m.code))) {
        const missing = await intensityPrecheck({ protocolCode: shortlist[0].code, outOfLibrary: false });
        if (missing) return examinerOutcome([missing]);
      }
      while (writerOut === null) {
        const base = writerMode === "out_of_library" && oolReason !== null ? `${ctxText}\n\n${oolPassNote(oolReason)}` : ctxText;
        const first = resumeNote ? `${base}\n\n${resumeNote}` : base;
        resumeNote = null;
        writerOut = await runConversation("writer", first, runCtx, writerHandler, revisionBlocks, { mode: writerMode, attachments: ctxA.attachmentBlocks });
        if (writerOut?.kind === "switch_ool" && (writerMode === "library" || writerMode === "matched")) {
          writerMode = "out_of_library"; passMode = writerMode; switchedToOol = true; oolReason = String(writerOut.reason);
          //  D2 — قبل محادثة «خارج المكتبة» وبحثِها: ما ينقص المعاينةَ لها يُطلب الآن.
          const missing = await intensityPrecheck({ protocolCode: null, outOfLibrary: true });
          if (missing) return examinerOutcome([missing]);
          await leaveMatchedContext();
          await note("writing", "لا بروتوكولَ في المكتبة يناسب — يبحث في الإرشادات");
          writerOut = null;
          continue;
        }
        break;
      }
      if (writerOut?.kind === "switch_ool") throw new AgentFatal("no_submission", undefined, "switch_ool twice");
      if (writerOut.kind !== "done") return writerOut as Outcome;
      await checkpointNow("saving");
    } else if (cp.stage === "audit" && st.acceptedGated && st.audits.length === 0) {
      //  الاستئنافُ عند المدقّق: محادثةٌ جديدة، ولا جولةَ إصلاحٍ بعدها (محادثةُ الكاتب لم تُحفظ).
      const au = await runAuditor(st.acceptedGated, st.reviews.length);
      const ao = subOutcome(au);
      if (ao) return ao;
      const audit = (au as { kind: "audit"; audit: Audit }).audit;
      st.audits.push({ ...audit, round: st.reviews.length });
      await note("audit", reviewStageNote(audit.verdict, audit.issues.length, "auditor"));
      st.unresolved.auditor = audit.verdict === "concerns" ? audit.issues : [];
      await checkpointNow("saving");
    }
    void outcome;
    // ══ ما لم يُحلّ ══
    const critical = [...st.unresolved.reviewer, ...st.unresolved.auditor].filter((i) => i.severity === "critical");
    if (critical.length) return { kind: "failed", code: "unresolved_critical", detail: critical.map((i) => i.id).join(","), result: resultOf() };
    // ══ الحفظ ══
    stageNow = "saving"; await rt.setStage("saving");
    runCtx.checkpoint();
    return tm.step("save", saveNow);
  }
  async function saveNow(): Promise<Outcome> {
    //  §4.he (C6) — التجربةُ لا تحفظ خطّةً ولا نسخةً ولا تكتب في المعاينة: ملخّصُها على وظيفتها وحدها.
    if (job.kind === "eval") return { kind: "eval_plan", result: { ...resultOf(), proposal: { accepted: st.accepted, acceptedGated: st.acceptedGated } } };
    if (job.kind === "revise" && job.reviseScope === "amend") {
      hook?.("before_save_amend");
      const accepted = st.accepted!;
      const r = await createAmendProposalTx(job, rt.me, async (tx, base) => ({ candidate: await amendCandidate(tx, base, accepted), fetched: runCtx.fetched }), resultOf());
      return r.kind === "succeeded" ? { kind: "succeeded", planId: job.planId ?? 0 } : { kind: "done" };
    }
    //  §4.he — وظيفةُ المسوّدة لا تحفظ خطّة: تحفظ **اقتراحَها** على الوظيفة، ويُتبنّى حين تُوقَّع المعاينةُ بالمحتوى نفسِه.
    if (job.draftId) {
      await (await import("../physio_exam_drafts/store")).finishDraftProposal(job, rt.me, st.accepted!, st.acceptedGated, resultOf());
      return { kind: "done" };
    }
    const saved = job.kind === "revise"
      ? await replaceAwaitingPlanFromAgentTx(job, rt.me, st.accepted!, resultOf(), { fetched: runCtx.fetched, searched: runCtx.searched })
      : await createPlanFromAgentTx(job, rt.me, st.accepted!, resultOf(), { fetched: runCtx.fetched, searched: runCtx.searched });
    if (saved.kind === "succeeded") return { kind: "succeeded", planId: saved.planId };
    return { kind: "done" };
  }
}

/** عدّاداتُ البحث لكلّ دور من نقطة الاستئناف — والشكلُ القديم (عدّادٌ واحد) يُقرأ للكاتب. */
export function webCountsOf(raw: any): Record<AgentRole, { searches: number; fetches: number }> {
  const one = (x: any) => ({ searches: Number(x?.searches ?? 0) || 0, fetches: Number(x?.fetches ?? 0) || 0 });
  if (raw && (raw.writer || raw.reviewer || raw.auditor)) return { writer: one(raw.writer), reviewer: one(raw.reviewer), auditor: one(raw.auditor) };
  return { writer: one(raw), reviewer: one(null), auditor: one(null) };
}
