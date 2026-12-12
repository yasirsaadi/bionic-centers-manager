// **مرفقٌ بعد توقيع المعاينة** (ترحيل ٢٣٢، §4.im التكملة) — النقاط:
//   GET  /api/physio/exams/:examId/attachments            — مرفقاتُ المعاينة (المعتمَدُ والمنتظرُ والمرفوض) و`canAdd` · `isApprover`
//   POST /api/physio/exams/:examId/attachments            — رفعُ ملفٍّ ونوعِه: المعتمِدُ ⟵ معتمَدٌ في الحال، والأخصائيُّ ⟵ ينتظر الاعتماد
//   POST /api/physio/exam-attachments/:id/decide          — قرارُ المعتمِد: `decision` (approve|reject) و`note` (إلزاميةٌ للرفض)
//   POST /api/physio/exam-attachments/:id/remove          — إزالتُه من المعاينة (يبقى في مستندات المريض)
//   GET  /api/physio/exam-attachments?view=pending|decided — طابورُ «اعتمادات العلاج الطبيعي» للمعتمِد
// والمعتمَدُ (إضافةً أو اعتماداً أو إزالةً) يغيّر المعاينة ⟵ `onExamRevised` بعد الالتزام: ما بُني عليها ولم يُعتمد يقدُم.
import type { Express } from "express";
import multer from "multer";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { scopeReachesPatient } from "../patients/branch_access";
import { canApproveProtocols, canReadProtocols, canWritePatientPlans } from "@shared/physio_protocols";
import { ATTACHMENT_LIMITS } from "@shared/physio_exam_attachments";
import { doctorSpecialties } from "../medical/store";
import { db } from "../db";
import * as store from "./after_sign";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ATTACHMENT_LIMITS.maxUploadBytes, files: 1 } });

export function registerPhysioExamAttachmentRoutes(app: Express, isAuthenticated: any) {
  const sess = (req: any) => getSession(req) ?? ({} as any);
  const actorOf = (req: any): store.AttachActor => {
    const s = sess(req);
    return { userId: s.userId ?? null, name: s.displayName ?? s.userName ?? null, isApprover: canApproveProtocols(s), ip: req.ip ?? null,
      userAgent: req.get?.("user-agent") ?? null };
  };
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const fail = (res: any, e: unknown) => {
    if (e instanceof store.AttachmentError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("[physio-exam-attachments]", e);
    return res.status(500).json({ error: "تعذّر تنفيذ الطلب" });
  };
  /** **مَن يضيف**: المعتمِد، وكاتبُ خطط العلاج الطبيعي (الأخصائيّ)، وكاتبُ معاينة العلاج الطبيعي. */
  const mayAdd = async (req: any) => {
    const s = sess(req);
    return canApproveProtocols(s) || canWritePatientPlans(s) || (await doctorSpecialties(s.userId ?? null)).includes("physiotherapy");
  };
  /** المعتمِدُ على كلّ الفروع، وغيرُه بفرعٍ يصل ملفَّ المريض (أو فرعِ المعاينة). */
  const scopeOk = (req: any) => async (e: store.SignedExam) => {
    if (canApproveProtocols(sess(req))) return true;
    const scope = accessibleBranchesFor(req);
    if (scope === null || (e.branchId !== null && scope.includes(e.branchId))) return true;
    return scopeReachesPatient(scope, { id: e.patientId, branchId: e.patientBranchId });
  };
  /** بعد الالتزام: المعتمَدُ غيّر المعاينة ⟵ ما بُني عليها ولم يُعتمد يقدُم، والمصالحة. */
  const afterRevise = async (examId: number, patientId: number, req: any) => {
    const a = actorOf(req);
    const { onExamRevised } = await import("../physio_agent/reconcile");
    await onExamRevised(examId, patientId, { userId: a.userId, name: a.name, ip: a.ip, userAgent: a.userAgent, isAdmin: Boolean(sess(req).isAdmin) } as any);
  };

  app.get("/api/physio/exams/:examId/attachments", isAuthenticated, async (req: any, res) => {
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const s = sess(req);
      if (!canReadProtocols(s) && !(await mayAdd(req))) return res.status(403).json({ error: "غيرُ مسموح", code: "forbidden" });
      const e = await store.signedExam(db, examId);
      if (!e) return res.status(404).json({ error: "المعاينة غير موجودة" });
      if (!(await scopeOk(req)(e))) return res.status(403).json({ error: "المعاينةُ خارج فروعك", code: "branch_forbidden" });
      res.json({ attachments: await store.listExamAttachments(db, examId), canAdd: e.caseType === "physiotherapy" && (await mayAdd(req)),
        isApprover: canApproveProtocols(s), viewerId: s.userId ?? null });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exams/:examId/attachments", isAuthenticated, (req: any, res: any, next: any) => {
    upload.single("file")(req, res, (err: any) => {
      if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: `الملفُّ أكبرُ من ${Math.round(ATTACHMENT_LIMITS.maxUploadBytes / 1024 / 1024)} ميغابايت`, code: "attachment_size" });
      if (err) return res.status(400).json({ error: "تعذّر قراءة الملفّ", code: "attachment_unreadable" });
      next();
    });
  }, async (req: any, res) => {
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    if (!req.file) return res.status(400).json({ error: "لم يُختر ملفّ", code: "attachment_missing_file" });
    try {
      if (!(await mayAdd(req))) return res.status(403).json({ error: "يضيفه الأخصائيُّ أو المشرفُ العام أو المسؤول", code: "forbidden" });
      const r = await store.addExamAttachment(examId, req.file, req.body?.kind, actorOf(req), scopeOk(req));
      if (r.revised) await afterRevise(examId, r.attachment.patientId, req);
      res.status(201).json({ attachment: r.attachment });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-attachments/:id/decide", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const r = await store.decideExamAttachment(id, req.body?.decision, req.body?.note, actorOf(req));
      if (r.revised && r.attachment.examId) await afterRevise(r.attachment.examId, r.attachment.patientId, req);
      res.json({ attachment: r.attachment });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/exam-attachments/:id/remove", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const r = await store.removeExamAttachment(id, actorOf(req), scopeOk(req));
      if (r.revised) await afterRevise(r.examId, r.patientId, req);
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/exam-attachments", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "للمسؤول والمشرف العام", code: "approver_only" });
    try {
      const view = req.query?.view === "decided" ? "decided" : "pending";
      res.json({ rows: await store.approvalList(view) });
    } catch (e) { fail(res, e); }
  });
}
