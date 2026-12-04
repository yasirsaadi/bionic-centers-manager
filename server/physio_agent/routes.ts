// **نقاطُ وكيل Opus** (§4.ha الفقرة ٨). كلُّ كتابةٍ بسطر تدقيقٍ في معاملتها. والمعتمِدُ (`canApproveProtocols` — المسؤولُ والمشرفُ العام) على كلّ الفروع،
// وغيرُه بنطاق فروعه على ملفّ المريض (`scopeReachesPatient`).
//
//   POST /api/physio/exams/:examId/opus-plan        — «اكتب الخطّة بـ Opus» / «أعد»: كاتبُ معاينة العلاج الطبيعي في النطاق أو المعتمِد ⟵ ٢٠٢ {job}
//   GET  /api/physio/exams/:examId/opus-job         — حالُ الوظيفة (بلا نتيجتها الداخلية) وما يجوز للسائل
//   POST /api/physio/opus-jobs/:id/answers          — أجوبةُ الأسئلة ⟵ ٢٠٢ والوظيفةُ للطابور
//   POST /api/physio/opus-jobs/:id/cancel           — «إلغاء»
//   GET  /api/physio/plans/:id/opus-proposal        — «الخطّة المقترحة» للمعتمِد وحده
//   POST /api/physio/plans/:id/opus-discard         — حذفُ خطّة Opus منتظرة بيد معتمِد
//   GET  /api/physio/opus-plans?view=pending|stale|decided|proposals|unassigned — طابورُ خطط Opus للمعتمِد (و«بانتظار الإسناد» — §4.hc)
//   §4.he — للمسؤول وحده:
//   GET  /api/physio/ai-cost?month=YYYY-MM           — «تكلفة Bionic AI»: مجموعُ شهر بغداد وعددُ الوظائف ومتوسّطُ الخطّة وصفٌّ لكلّ وظيفة (C5)
//   PUT  /api/physio/ai-cost/cap {capUsd}            — الحدُّ الشهريّ الذي يضعه المالك
//   PUT  /api/physio/ai-cost/cycle-day {day}         — يومُ بداية الدورة الشهرية (١–٢٨، الافتراضُ ٤ — §4.he التكملة ٢)
//   POST /api/physio/opus-jobs/:id/eval              — «أعِد التجربة بالإعدادات الحالية» على معاينة الوظيفة (C6) ⟵ ٢٠٢ {job}
//   POST /api/physio/exams/:examId/eval              — التجربةُ على معاينةٍ موقّعة
//   GET  /api/physio/opus-jobs/:id/eval-compare      — الوظيفةُ وتجاربُها جنباً إلى جنب
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { scopeReachesPatient } from "../patients/branch_access";
import { storage } from "../storage";
import { canApproveProtocols } from "@shared/physio_protocols";
import { canReadPlans } from "@shared/physio_plans";
import { isActiveJobStatus } from "@shared/physio_agent";
import { doctorSpecialties } from "../medical/store";
import { agentEnabled } from "./model";
import * as store from "./store";
import * as plans from "./plans";
import { nudgeWorkerNow } from "./reconcile";
import { examSafetyTexts, loadExam } from "./context";
import { latencyReport } from "./latency";
import { fastPathEligibility } from "@shared/physio_fast_path";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { baghdadTodayYmd } from "@shared/visit_date";
import * as versions from "./versions";
import * as cost from "./cost";
import { aiContinuesJob, aiUseAuthTx, aiUseVerdict, requestView } from "../physio_ai_access/store";

const SKIP_STATUS: Record<string, number> = {
  disabled: 503, not_v2: 409, exam_cancelled: 409, patient_deleted: 409, not_newest: 409, gate_closed: 409, job_active: 409,
  has_active_plan: 409, opus_plan_pending: 409, branch_unavailable: 409, already_decided: 409, already_planned: 409, already_tried: 409, cost_cap: 409,
};

export function registerPhysioAgentRoutes(app: Express, isAuthenticated: any) {
  const sess = (req: any) => getSession(req) ?? ({} as any);
  const actorOf = (req: any): store.Actor => {
    const s = sess(req);
    return { userId: s.userId ?? null, name: s.displayName ?? null, ip: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null, isAdmin: Boolean(s.isAdmin) };
  };
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const fail = (res: any, e: unknown) => {
    if (e instanceof store.AgentJobError) return res.status(e.status).json({ error: e.message, code: e.code, ...e.extra });
    if (e instanceof plans.OpusPlanError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("[physio-agent]", e);
    return res.status(500).json({ error: "تعذّر تنفيذ الطلب" });
  };
  const writesPhysioExam = async (s: any) => (await doctorSpecialties(s.userId ?? null)).includes("physiotherapy");
  /** في نطاق السائل؟ — المعتمِدُ على كلّ الفروع. */
  const reaches = async (req: any, patientId: number) => {
    const s = sess(req);
    if (canApproveProtocols(s)) return true;
    const patient = await storage.getPatient(patientId);
    return Boolean(patient) && await scopeReachesPatient(accessibleBranchesFor(req), patient as any);
  };
  /** **مَن يجيب ويُلغي**: كاتبُ معاينة العلاج الطبيعي في النطاق، أو المعتمِد. */
  const mayAnswer = (req: any) => async (j: store.JobRecord) => canApproveProtocols(sess(req)) || ((await writesPhysioExam(sess(req))) && (await reaches(req, j.patientId)));

  app.post("/api/physio/exams/:examId/opus-plan", isAuthenticated, async (req: any, res) => {
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const s = sess(req);
    const approver = canApproveProtocols(s);
    try {
      if (!agentEnabled()) return res.status(503).json({ error: "وكيلُ Bionic AI غيرُ مفعّل (لا مفتاحَ لخدمة Bionic AI)", code: "disabled" });
      const exam = await loadExam(db, examId);
      if (!exam) return res.status(404).json({ error: "المعاينةُ غير موجودة", code: "exam_not_found" });
      if (!approver && !(await writesPhysioExam(s))) return res.status(403).json({ error: "يطلبها كاتبُ معاينة العلاج الطبيعي أو المعتمِد", code: "not_writer" });
      if (!(await reaches(req, exam.patientId))) return res.status(403).json({ error: "لا يمكنك العمل على مريضٍ خارج فروعك", code: "branch_scope" });
      const discardPlanId = approver ? idOf(req.body?.discardPlanId) : null;
      const r = await db.transaction(async (tx) => {
        await store.lockPatientAgent(tx, exam.patientId);
        //  §4.hf — المسؤولُ أو حاملُ المفتاح أو اعتمادُ المسؤول لهذه المعاينة (أو لمسوّدتها) — والمريضُ من صفّ المعاينة.
        const access = await aiUseAuthTx(tx, s, { patientId: exam.patientId, examId });
        if (access.denial) throw new store.AgentJobError(access.denial.status, access.denial.error, access.denial.code, access.denial.extra);
        return store.enqueueTx(tx, { examId, trigger: "manual", actor: actorOf(req), discardPlanId, auth: access.auth });
      });
      if ("skipped" in r) return res.status(SKIP_STATUS[r.skipped] ?? 409).json({ error: r.reason, code: r.skipped, job: r.existing ? store.jobView(r.existing) : null });
      nudgeWorkerNow();
      await store.signalJob(r.job);
      res.status(202).json({ job: store.jobView(r.job) });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/exams/:examId/opus-job", isAuthenticated, async (req: any, res) => {
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const s = sess(req);
    try {
      const writer = await writesPhysioExam(s);
      if (!canReadPlans(s) && !writer) return res.status(403).json({ error: "لقسم العلاج الطبيعي" });
      const exam = await loadExam(db, examId);
      if (!exam || !(await reaches(req, exam.patientId))) return res.status(404).json({ error: "المعاينةُ غير موجودة" });
      const job = await store.latestJobOfExam(examId);
      const approver = canApproveProtocols(s);
      const answerer = approver || writer;
      const planId = job ? await store.planIdOfJob(job.id) : null;
      //  حالُ الخطّة وحدها (منتظرة أم اعتُمدت) — فيقول اللوحُ لغير المعتمِد «بانتظار الاعتماد» أو «اعتُمدت» بلا ما فيها.
      const planStatus = planId ? ((await db.execute(sql`SELECT status FROM physio_plans WHERE id = ${planId}`)) as any).rows?.[0]?.status ?? null : null;
      const active = Boolean(job && isActiveJobStatus(job.status));
      //  ما يردّ به الخادمُ «اكتب» الآن — فلا يُعرض زرٌّ يردّه ٤٠٩ (معاينةٌ أقدم، خطّةٌ قائمة، خطّةُ Opus تنتظر…)، ويُقال السببُ مكانه.
      //  §4.he (C5) — والحدُّ الشهريّ لغير المسؤول يُقال مكانَ الزرّ كذلك.
      const runBlocked = answerer && !active ? ((await store.runBlocker(db, examId)) ?? (await cost.costCapBlock(Boolean(s.isAdmin)))) : null;
      //  قيدُ المعتمِد على هذه المعاينة (ملاحظةُ اعتماد العلامة الحمراء) — أوّلُ ما يقرؤه Opus، فيُقال على اللوح.
      const approval = ((await db.execute(sql`SELECT decision_note FROM physio_exam_red_flag_reviews WHERE exam_id = ${examId} AND status = 'approved'
          ORDER BY decided_at DESC NULLS LAST, id DESC LIMIT 1`)) as any).rows?.[0];
      //  §4.hb — وظيفةُ «تعديل» طلبُ معتمِد: يلغيها معتمِدٌ وحده، وملاحظتُه لا تُعرض لغيره.
      const revise = job?.kind === "revise";
      //  §4.hd — مَن يجيب عن **خانة المعاينة** من اللوح: كاتبُها أو أخصائيّو فرعها (الخادمُ يحكم في `answerQuestions` — هنا ما يُعرض وحده).
      const uid = s.userId ?? null;
      const canAnswerExamFields = Boolean(job && job.status === "needs_answers" && answerer && !revise && uid != null
        && (exam.doctorId === uid || (await store.physioWritersOfBranch(db, exam.branchId ?? job.branchId)).includes(uid)));
      //  §4.hf — حكمُ السائل على Bionic AI لهذه المعاينة (الزرُّ «اطلب خطّة» مباشرةً أو «اطلب الاعتماد» أو حالُ الطلب).
      const access = await aiUseVerdict(db, s, { patientId: exam.patientId, examId });
      res.json({
        aiAccess: { verdict: access.verdict, request: requestView(access.request), continues: await aiContinuesJob(db, s, job) },
        job: job ? store.jobView(job, planId, { approver }) : null, planStatus,
        approvalNote: approval?.decision_note ? String(approval.decision_note) : null,
        enabled: agentEnabled(), canRun: answerer && !active && !runBlocked, runBlocked,
        canAnswer: Boolean(job && job.status === "needs_answers" && answerer && !revise),
        canAnswerExamFields,
        canCancel: Boolean(job && isActiveJobStatus(job.status) && (revise ? approver : answerer)),
        canSeeProposal: approver,
      });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/opus-jobs/:id/answers", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const job = await store.answerQuestions(id, req.body?.answers, actorOf(req), mayAnswer(req), async (tx, t, j) => (await aiUseAuthTx(tx, sess(req), t, { resume: { patientId: j.patientId, draftId: j.draftId,
        examId: j.draftId ? null : j.examId, aiAuthUserId: j.aiAuthUserId, aiAuthRequestId: j.aiAuthRequestId } })).denial ?? null);
      nudgeWorkerNow();
      res.status(202).json({ job: store.jobView(job, null, { approver: canApproveProtocols(sess(req)) }) });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/opus-jobs/:id/cancel", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const approver = canApproveProtocols(sess(req));
      res.json({ job: store.jobView(await store.cancelJob(id, actorOf(req), mayAnswer(req), approver), null, { approver }) });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/plans/:id/opus-proposal", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "«الخطّة المقترحة» للمسؤول والمشرف العام" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const p = await plans.opusProposal(id);
      if (!p) return res.status(404).json({ error: "الخطّة غير موجودة" });
      //  واقعةُ ٣٢٩٠ — قيودُ المعاينة على المرشَّح الذي يُعتمد: القيودُ والبنودُ المخالفة وما لم يُتحقَّق منه وطريقُ تصحيحه.
      res.json({ ...p, constraintCheck: await versions.proposalConstraintCheck(id) });
    } catch (e) { fail(res, e); }
  });
  app.post("/api/physio/plans/:id/opus-proposal/constraint-fix", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "يصحّح الاقتراحَ المسؤولُ أو المشرفُ العام", code: "approver_only" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const r = await versions.correctProposalConstraints(id, req.body, actorOf(req));
      if (!r.ok) return refusedRes(res, r);
      res.json(r);
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/plans/:id/opus-discard", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "يحذفها المسؤولُ أو المشرفُ العام" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      await plans.discardOpusPlan(id, actorOf(req));
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/opus-plans", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "خططُ Bionic AI للمسؤول والمشرف العام" });
    try {
      //  §4.hb — «تعديلاتٌ مقترحة»: اقتراحاتُ Opus المنتظرة على خططٍ معتمَدة قائمة.
      if (req.query?.view === "proposals") return res.json({ view: "proposals", rows: await plans.listOpusProposals() });
      //  §4.hc — «بانتظار الإسناد»: خططُ Bionic AI المعتمَدة بجزءٍ مطلوبٍ بلا مُسنَدٍ مؤهَّل.
      if (req.query?.view === "unassigned") return res.json({ view: "unassigned", rows: await (await import("../physio_plans/assignment")).listUnassignedOpusPlans(null) });
      const view = req.query?.view === "stale" ? "stale" : req.query?.view === "decided" ? "decided" : "pending";
      res.json({ view, rows: await plans.listOpusPlans(view) });
    } catch (e) { fail(res, e); }
  });

  // ══ §4.he — كلفةُ Bionic AI والتجربة (للمسؤول وحده) ═════════════════════════════════════════════════
  const adminOnly = (req: any, res: any) => {
    if (sess(req).isAdmin) return true;
    res.status(403).json({ error: "للمسؤول وحده", code: "admin_only" });
    return false;
  };
  app.get("/api/physio/ai-cost", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    try {
      //  `month` = الدورةُ بشهر بدايتها (`YYYY-MM`)؛ وبلاه الدورةُ الحاليّة.
      const month = typeof req.query?.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
      const r = await cost.costReport(month);
      if (!r) return res.status(400).json({ error: "شهرٌ غير صالح", code: "month_invalid" });
      res.json(r);
    } catch (e) { fail(res, e); }
  });
  app.put("/api/physio/ai-cost/cap", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    try {
      const before = await cost.monthlyCapUsd();
      const capUsd = await cost.setMonthlyCapUsd(req.body?.capUsd).catch(() => null);
      if (capUsd === null) return res.status(400).json({ error: "اكتب حدّاً بالدولار أكبرَ من صفر", code: "cap_invalid" });
      const { logAudit } = await import("../accounting/ledger");
      const a = actorOf(req);
      await logAudit({ entityType: "system_setting", entityId: 0, action: "update", userId: a.userId, userName: a.name, branchId: null,
        oldValues: { physioAgentMonthlyCapUsd: before }, newValues: { physioAgentMonthlyCapUsd: capUsd }, notes: "الحدُّ الشهريّ لكلفة Bionic AI",
        ipAddress: a.ip ?? null, userAgent: a.userAgent ?? null });
      res.json({ capUsd });
    } catch (e) { fail(res, e); }
  });
  app.put("/api/physio/ai-cost/cycle-day", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    try {
      const before = await cost.cycleDay();
      const day = await cost.setCycleDay(req.body?.day).catch(() => null);
      if (day === null) return res.status(400).json({ error: "اكتب يوماً من 1 إلى 28", code: "cycle_day_invalid" });
      const { logAudit } = await import("../accounting/ledger");
      const a = actorOf(req);
      await logAudit({ entityType: "system_setting", entityId: 0, action: "update", userId: a.userId, userName: a.name, branchId: null,
        oldValues: { physioAgentCostCycleDay: before }, newValues: { physioAgentCostCycleDay: day }, notes: "يومُ بداية الدورة الشهرية لكلفة Bionic AI",
        ipAddress: a.ip ?? null, userAgent: a.userAgent ?? null });
      res.json({ day });
    } catch (e) { fail(res, e); }
  });
  const startEval = async (req: any, res: any, examId: number, baseJobId: number | null) => {
    //  §4.hz — المسارُ السريع تجربةٌ وحدها (`ck_paj_fast_eval`)، والأهليةُ تُفحص في `enqueueEvalTx` بأسبابها.
    const fast = req.body?.fast === true;
    const exam = await loadExam(db, examId);
    if (!exam) return res.status(404).json({ error: "المعاينةُ غير موجودة", code: "exam_not_found" });
    const job = await db.transaction(async (tx) => {
      await store.lockPatientAgent(tx, exam.patientId);
      return store.enqueueEvalTx(tx, { examId, baseJobId, actor: actorOf(req), fast });
    });
    nudgeWorkerNow();
    res.status(202).json({ job: store.jobView(job, null, { approver: true }) });
  };
  app.post("/api/physio/opus-jobs/:id/eval", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const j = await store.getJob(id);
      if (!j) return res.status(404).json({ error: "الوظيفةُ غير موجودة" });
      //  وظيفةُ مسوّدة ⟵ على المعاينة التي وُقّعت منها (لا تجربةَ على ما لم يُوقَّع).
      const examId = j.draftId
        ? Number(((await db.execute(sql`SELECT signed_exam_id FROM physio_exam_drafts WHERE id = ${j.draftId}`)) as any).rows?.[0]?.signed_exam_id ?? 0)
        : j.examId;
      if (!examId) return res.status(409).json({ error: "لم تُوقَّع معاينةُ هذه الوظيفة بعد", code: "no_signed_exam" });
      await startEval(req, res, examId, j.kind === "eval" ? j.baseJobId : j.id);
    } catch (e) { fail(res, e); }
  });
  app.post("/api/physio/exams/:examId/eval", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const base = await store.latestJobOfExam(examId);
      await startEval(req, res, examId, base?.id ?? null);
    } catch (e) { fail(res, e); }
  });
  //  §4.hz — أهليةُ المعاينة للمسار السريع بأسبابها (للمسؤول — قبل أن يضغط التجربة).
  app.get("/api/physio/exams/:examId/fast-path", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const exam = await loadExam(db, examId);
      if (!exam) return res.status(404).json({ error: "المعاينةُ غير موجودة", code: "exam_not_found" });
      if (exam.attachments?.length) return res.json({ eligible: false, pathway: null, protocolCode: null, entry: [], exits: [{ code: "has_attachments", ar: "للمعاينة مرفقاتٌ يدرسها المسارُ الكامل" }] });
      res.json(fastPathEligibility(readStoredAssessment(exam.assessment), { today: baghdadTodayYmd(), texts: examSafetyTexts(exam) }));
    } catch (e) { fail(res, e); }
  });
  //  §4.hz — زمنُ الخطّة: الوسيطُ والمئينُ ٩٥ لكلّ مسارٍ وبيئةٍ ونموذج، من التجارب وحدها.
  app.get("/api/physio/fast-path/latency", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    try { res.json(await latencyReport()); } catch (e) { fail(res, e); }
  });
  app.get("/api/physio/opus-jobs/:id/eval-compare", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      //  تجربةٌ ⟵ تُقارن بأصلها (فرابطُ التجربة من بطاقة المعاينة يعرض الأصلَ وتجاربَه معاً).
      const j0 = await store.getJob(id);
      const r = await cost.evalComparison(j0?.kind === "eval" && j0.baseJobId ? j0.baseJobId : id);
      if (!r) return res.status(404).json({ error: "الوظيفةُ غير موجودة" });
      //  اسمُ البروتوكول للمقارنة جنباً إلى جنب (النتيجةُ تحمل رقمَه وحده).
      for (const x of [r.original, ...r.evals]) {
        const pid = Number(x.outcome?.plan?.protocolId);
        if (!pid) continue;
        const p = ((await db.execute(sql`SELECT code, title_ar FROM physio_protocols WHERE id = ${pid}`)) as any).rows?.[0];
        if (p) Object.assign(x.outcome.plan, { protocolCode: p.code ?? null, protocolTitleAr: p.title_ar ?? null });
      }
      res.json(r);
    } catch (e) { fail(res, e); }
  });

  //  §4.hz التكملة ٤ — **مقترحُ التجربة كاملاً للقراءة** بوسم «تجربة — لا تُنفّذ»: من نتيجتها المحفوظة وحدها، قراءةٌ بلا أيّ كتابة، وللمسؤول وحده.
  app.get("/api/physio/opus-jobs/:id/eval-plan-view", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const { evalPlanView, EvalViewError } = await import("./eval_view");
      try { res.json(await evalPlanView(id)); }
      catch (e) { if (e instanceof EvalViewError) return res.status(e.status).json({ error: e.message, code: e.code }); throw e; }
    } catch (e) { fail(res, e); }
  });

  // ══ §4.hb — التعديلُ بعد الاعتماد: حالُه واقتراحُ Opus (المعتمِد وحده) ═════════════════════════════════
  const refusedRes = (res: any, r: versions.Refused) => res.status(r.status).json({ error: r.error, code: r.code, ...(r.extra ?? {}) });
  app.get("/api/physio/plans/:id/opus-revision", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "تعديلُ خطّة Bionic AI للمسؤول والمشرف العام" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const v = await versions.opusRevisionView(id);
      if (!v) return res.status(404).json({ error: "الخطّة غير موجودة" });
      res.json(v);
    } catch (e) { fail(res, e); }
  });
  app.post("/api/physio/opus-jobs/:id/proposal/save", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "يحفظ اقتراحَ Bionic AI المسؤولُ أو المشرفُ العام", code: "approver_only" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const r = await versions.acceptProposal(id, req.body, actorOf(req));
      if (!r.ok) return refusedRes(res, r);
      //  §4.hc — جزءٌ أضافته النسخةُ بلا إسناد ⟵ تفتح الشاشةُ «إسناد».
      res.json({ version: r.version, plan: r.plan, needsAssignment: await (await import("../physio_plans/assignment")).unassignedPartsOf(db, Number(r.plan.id)) });
    } catch (e) { fail(res, e); }
  });
  app.post("/api/physio/opus-jobs/:id/proposal/discard", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "يتجاهل اقتراحَ Bionic AI المسؤولُ أو المشرفُ العام", code: "approver_only" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const r = await versions.discardProposal(id, req.body, actorOf(req));
      if (!r.ok) return refusedRes(res, r);
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });
}
