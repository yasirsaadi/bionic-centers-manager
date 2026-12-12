// **نقاطُ مسوّدة معاينة العلاج الطبيعي وBionic AI داخل الاستمارة** (ترحيل ٢٠٢، §4.he). مَن يعمل عليها: كاتبُ معاينة العلاج الطبيعي في نطاق
// فروعه على ملفّ المريض، أو المعتمِد (`canApproveProtocols`) على كلّ الفروع. ويتجاهلها كاتبُها أو المعتمِد.
//
//   GET  /api/physio/patients/:patientId/exam-draft   — المسوّدةُ المفتوحة ووظيفتُها واقتراحُها و«تغيّرت بعده» وما يجوز للسائل
//   POST /api/physio/patients/:patientId/exam-draft   — إنشاؤها (أوّلُ تعديل) ⟵ ٢٠١، ومفتوحةٌ قائمة ⟵ ٤٠٩ `draft_exists` بها
//   PUT  /api/physio/exam-drafts/:id                  — الحفظُ التلقائيّ بـ`baseVersion` — **بلا إشارةٍ للجميع** (`BROADCAST_EXEMPT`)
//   POST /api/physio/exam-drafts/:id/discard          — «تجاهلها وابدأ من جديد»
//   POST /api/physio/exam-drafts/:id/opus             — «استعن بـ Bionic AI للمعاينة والخطّة» — **البابُ الوحيد لوظيفة المسوّدة** ⟵ ٢٠٢ {job}
//   POST /api/physio/exam-drafts/:id/opus/continue    — «أكمل — أرسل لـ Bionic AI» بعد أسئلته ⟵ ٢٠٢ {job}
//   GET  /api/physio/exam-drafts/open                 — المسوّداتُ المفتوحة في نطاق السائل («متابعة المعاينة» في «معايناتي»)
//   POST /api/physio/exam-drafts/:id/attachments      — §4.im: رفعُ تقريرٍ أو رنينٍ أو أشعّة لـ Bionic AI (ملفٌّ ونوعُه) ⟵ ٢٠١ {attachment}
//   POST /api/physio/exam-drafts/:id/attachments/:attachmentId/remove — إزالتُه من المعاينة (يبقى في مستندات المريض)
//   والإلغاءُ: `POST /api/physio/opus-jobs/:id/cancel` القائم.
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { scopeReachesPatient } from "../patients/branch_access";
import { storage } from "../storage";
import { canApproveProtocols } from "@shared/physio_protocols";
import { isActiveJobStatus } from "@shared/physio_agent";
import { doctorSpecialties } from "../medical/store";
import { agentEnabled } from "../physio_agent/model";
import { jobView, type Actor } from "../physio_agent/store";
import { costCapBlock } from "../physio_agent/cost";
import * as drafts from "./store";
import { aiContinuesJob, aiDirect, aiUseAuthTx, aiUseVerdict, requestView } from "../physio_ai_access/store";
import multer from "multer";
import { draftAttachments } from "../physio_exam_attachments/store";
import { ATTACHMENT_LIMITS } from "@shared/physio_exam_attachments";

//  §4.im — الملفُّ في الذاكرة بحدّ أكبر الأنواع (PDF)؛ والحدُّ الأدقّ لكلّ نوعٍ في `checkNewAttachment`.
const attachmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ATTACHMENT_LIMITS.maxUploadBytes, files: 1 } });

export function registerPhysioExamDraftRoutes(app: Express, isAuthenticated: any) {
  const sess = (req: any) => getSession(req) ?? ({} as any);
  const actorOf = (req: any): Actor => {
    const s = sess(req);
    return { userId: s.userId ?? null, name: s.displayName ?? s.userName ?? null, ip: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null, isAdmin: Boolean(s.isAdmin) };
  };
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const fail = (res: any, e: unknown) => {
    if (e instanceof drafts.DraftError) return res.status(e.status).json({ error: e.message, code: e.code, ...e.extra });
    console.error("[physio-exam-drafts]", e);
    return res.status(500).json({ error: "تعذّر تنفيذ الطلب" });
  };
  const writesPhysioExam = async (s: any) => (await doctorSpecialties(s.userId ?? null)).includes("physiotherapy");
  const reaches = async (req: any, patientId: number) => {
    const patient = await storage.getPatient(patientId);
    return Boolean(patient) && await scopeReachesPatient(accessibleBranchesFor(req), patient as any);
  };
  /** **مَن يعمل على المسوّدة**: المعتمِد، أو كاتبُ معاينة العلاج الطبيعي في نطاق ملفّ المريض. */
  const mayWork = async (req: any, patientId: number) => canApproveProtocols(sess(req)) || ((await writesPhysioExam(sess(req))) && (await reaches(req, patientId)));
  const mayEdit = (req: any) => async (d: drafts.DraftRecord) => mayWork(req, d.patientId);
  const mayDiscard = (req: any) => async (d: drafts.DraftRecord) => canApproveProtocols(sess(req))
    || (d.authorId != null && d.authorId === sess(req).userId && (await mayWork(req, d.patientId)));

  async function stateOf(req: any, d: drafts.DraftRecord | null) {
    const approver = canApproveProtocols(sess(req));
    const job = d ? await drafts.latestJobOfDraft(d.id) : null;
    const proposal = drafts.proposalSummary(job);
    //  اسمُ البروتوكول للعرض في ملخّص الاقتراح (الاقتراحُ يحمل رقمَه وحده).
    if (proposal?.protocolId) {
      const p = ((await db.execute(sql`SELECT code, title_ar FROM physio_protocols WHERE id = ${Number(proposal.protocolId)}`)) as any).rows?.[0];
      if (p) Object.assign(proposal, { protocolCode: p.code ?? null, protocolTitleAr: p.title_ar ?? null });
    }
    //  أسماءُ الأجهزة من جدول `devices` كصفحة الخطّة (`deviceNames`) — «exercise» وغيرُه كانت تظهر رموزاً في الملخّص.
    if (proposal) {
      const codes = Array.from(new Set([...proposal.devices.map((d: any) => d.deviceCode), ...proposal.removed.map((r: any) => r.target)]
        .filter((c): c is string => typeof c === "string" && c.length > 0)));
      const names: Record<string, string> = {};
      if (codes.length) {
        const rs = ((await db.execute(sql`SELECT code, name_ar FROM devices WHERE code IN (${sql.join(codes.map((c) => sql`${c}`), sql`, `)})`)) as any).rows ?? [];
        for (const r of rs) names[String(r.code)] = String(r.name_ar);
      }
      proposal.deviceNames = names;
    }
    return {
      draft: d ? drafts.draftView(d) : null,
      job: job ? jobView(job, null, { approver }) : null,
      proposal,
      //  §4.he (C5) — الحدُّ الشهريّ بلغ ⟵ الزرُّ معطَّلٌ بسببه لغير المسؤول (والخادمُ يردّ ٤٠٩ `cost_cap` على أيّ حال).
      costCap: await costCapBlock(Boolean(sess(req).isAdmin)),
      stale: d ? await drafts.draftStale(d, job) : false,
      //  §4.im — مرفقاتُ المسوّدة لـ Bionic AI (بلا بايتات؛ الملفُّ برابطه في مستندات المريض).
      attachments: d ? (await draftAttachments(db, d.id)).map(({ sha256: _s, ...a }) => a) : [],
      enabled: agentEnabled(),
      canEdit: Boolean(d && d.status === "open"),
      canDiscard: Boolean(d && d.status === "open" && (await mayDiscard(req)(d))),
      canCancelJob: Boolean(job && isActiveJobStatus(job.status)),
      //  §4.hf — حكمُ السائل على Bionic AI لهذه المسوّدة: الزرُّ يفتح القسمَ مباشرةً (`direct` · `approved`) أو يطلب الاعتماد أو يقول حالَ الطلب.
      aiAccess: d
        ? await (async () => { const v = await aiUseVerdict(db, sess(req), { patientId: d.patientId, draftId: d.id });
            //  `continues` — وظيفتُه النشطة باعتماده تكمل بأجوبته («أكمل») بلا طلبٍ جديد؛ والاعتمادُ لاستعمالٍ واحد فبدءُ وظيفةٍ أخرى يحتاج طلباً.
            return { verdict: v.verdict, request: requestView(v.request), continues: await aiContinuesJob(db, sess(req), job) }; })()
        : { verdict: aiDirect(sess(req)) ? "direct" : "needs_approval", request: null, continues: false },
    };
  }

  //  §4.hy — **الخطّةُ كاملةً قبل التوقيع**: اقتراحُ Bionic AI على لقطة المسوّدة مرتّباً بالمراحل، وخلاصةُ الطبيب بخمس نقاط — مسوّدةٌ لا تُنفَّذ.
  app.get("/api/physio/exam-drafts/:id/plan-view", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const d = await drafts.getDraft(id);
      if (!d) return res.status(404).json({ error: "المسوّدةُ غير موجودة", code: "draft_not_found" });
      if (!(await mayWork(req, d.patientId))) return res.status(403).json({ error: "لكاتب معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", code: "draft_forbidden" });
      const job = await drafts.latestJobOfDraft(d.id);
      const g = job?.status === "succeeded" ? (job.result?.proposal?.acceptedGated ?? null) : null;
      if (!job || !g) return res.status(409).json({ error: "لا خطّةَ مقترحة بعد على هذه المسوّدة", code: "no_proposal" });
      const { subjectFromSnapshot } = await import("../physio_agent/context");
      const { snapshotFromGatedTx } = await import("../physio_agent/versions");
      const { planViewPayload } = await import("../physio_plans/plan_view");
      const { baghdadTodayYmd } = await import("@shared/visit_date");
      const exam = subjectFromSnapshot(job as any);
      const snapshot = await snapshotFromGatedTx(db, g, { patientId: d.patientId, branchId: job.branchId, exam, forbidden: [], gateCode: null, sources: { fetchedInJob: job.id } });
      const payload = await planViewPayload(db, { snapshot, draft: true, version: null, versionAt: null, versionBy: null, exam, qa: job.qa ?? [], patientId: d.patientId,
        branchId: job.branchId, startDay: baghdadTodayYmd(), forDoctor: true, assumptions: Array.isArray(g.assumptions) ? g.assumptions : [],
        questionsPending: 0 });
      res.json({ ...payload, draftId: d.id, jobId: job.id, stale: await drafts.draftStale(d, job) });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/exam-drafts/open", isAuthenticated, async (req: any, res) => {
    try {
      const s = sess(req);
      const approver = canApproveProtocols(s);
      if (!approver && !(await writesPhysioExam(s))) return res.status(403).json({ error: "لكاتب معاينة العلاج الطبيعي", code: "draft_forbidden" });
      const list = ((await db.execute(sql`SELECT d.id, d.patient_id, d.author_id, d.author_name, d.updated_at, d.created_at
          FROM physio_exam_drafts d JOIN patients p ON p.id = d.patient_id AND p.deleted_at IS NULL WHERE d.status = 'open' ORDER BY d.updated_at DESC LIMIT 500`)) as any).rows ?? [];
      const out: Record<string, unknown>[] = [];
      for (const r of list) {
        if (!approver && !(await reaches(req, Number(r.patient_id)))) continue;
        out.push({ draftId: Number(r.id), patientId: Number(r.patient_id), authorId: r.author_id == null ? null : Number(r.author_id),
          authorName: r.author_name, updatedAt: r.updated_at, createdAt: r.created_at });
      }
      res.json({ rows: out });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/patients/:patientId/exam-draft", isAuthenticated, async (req: any, res) => {
    const patientId = idOf(req.params.patientId);
    if (!patientId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      if (!(await mayWork(req, patientId))) return res.status(403).json({ error: "لكاتب معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", code: "draft_forbidden" });
      res.json(await stateOf(req, await drafts.openDraftOfPatient(patientId)));
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/patients/:patientId/exam-draft", isAuthenticated, async (req: any, res) => {
    const patientId = idOf(req.params.patientId);
    if (!patientId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      if (!(await mayWork(req, patientId))) return res.status(403).json({ error: "لكاتب معاينة العلاج الطبيعي في فرع المريض أو المعتمِد", code: "draft_forbidden" });
      const d = await drafts.createDraft({ patientId, examRequestId: req.body?.examRequestId, payload: req.body?.payload, actor: actorOf(req) });
      res.status(201).json(await stateOf(req, d));
    } catch (e) { fail(res, e); }
  });

  app.put("/api/physio/exam-drafts/:id", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const d = await drafts.saveDraft(id, req.body ?? {}, actorOf(req), mayEdit(req));
      //  لا يُعاد المحتوى: الشاشةُ لا تستبدل حالَها بما حفظه الخادم (فمجموعةٌ أُلغيت تبقى ملغاة).
      res.json({ id: d.id, version: d.version, updatedAt: d.updatedAt });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-drafts/:id/discard", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      res.json({ draft: drafts.draftView(await drafts.discardDraft(id, actorOf(req), mayDiscard(req), req.body?.reason)) });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-drafts/:id/opus", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const job = await drafts.enqueueDraftJob(id, req.body?.baseVersion, actorOf(req), mayEdit(req), (tx, t, resume) => aiUseAuthTx(tx, sess(req), t, { resume }));
      res.status(202).json({ job: jobView(job, null, { approver: canApproveProtocols(sess(req)) }) });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-drafts/:id/attachments", isAuthenticated, (req: any, res: any, next: any) => {
    attachmentUpload.single("file")(req, res, (err: any) => {
      if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: `الملفُّ أكبرُ من ${Math.round(ATTACHMENT_LIMITS.maxUploadBytes / 1024 / 1024)} ميغابايت`, code: "attachment_size" });
      if (err) return res.status(400).json({ error: "تعذّر قراءة الملفّ", code: "attachment_unreadable" });
      next();
    });
  }, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    if (!req.file) return res.status(400).json({ error: "لم يُختر ملفّ", code: "attachment_missing_file" });
    try {
      //  (المراجعة) **بقاعدة زرّ Bionic AI نفسِها**: المرفقُ لـ Bionic AI — لمن يستعمله بلا اعتماد أو باعتماد المسؤول لهذه المسوّدة.
      const pre = await drafts.getDraft(id);
      if (pre) {
        const v = await aiUseVerdict(db, sess(req), { patientId: pre.patientId, draftId: pre.id });
        if (v.verdict !== "direct" && v.verdict !== "approved") return res.status(403).json({ error: "المرفقاتُ لمن يستعمل Bionic AI في هذه المعاينة", code: "ai_approval_required" });
      }
      const a = await drafts.addDraftAttachment(id, req.file, req.body?.kind, actorOf(req), mayEdit(req));
      const { sha256: _s, ...view } = a;
      res.status(201).json({ attachment: view });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-drafts/:id/attachments/:attachmentId/remove", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id), attId = idOf(req.params.attachmentId);
    if (!id || !attId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      await drafts.removeDraftAttachment(id, attId, actorOf(req), mayEdit(req));
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-drafts/:id/opus/continue", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const job = await drafts.continueDraftJob(id, req.body ?? {}, actorOf(req), mayEdit(req), (tx, t, resume) => aiUseAuthTx(tx, sess(req), t, { resume }));
      res.status(202).json({ job: jobView(job, null, { approver: canApproveProtocols(sess(req)) }) });
    } catch (e) { fail(res, e); }
  });
}
