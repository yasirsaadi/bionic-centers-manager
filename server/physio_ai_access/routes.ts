// **طلبُ استعمال Bionic AI من المسؤول** (ترحيل ٢٠٤، §4.hf). كلُّ كتابةٍ بسطر تدقيقٍ في معاملتها.
//
//   GET  /api/physio/ai-access?draftId=|examId=          — حكمُ السائل على هذا الهدف (`direct` · `approved` · `pending` · `rejected` · `needs_approval`) وطلبُه
//   POST /api/physio/ai-access/requests {draftId|examId, note?} — «اطلب الاعتماد» ⟵ ٢٠١
//   POST /api/physio/ai-access/requests/:id/withdraw     — «سحب الطلب» (طالبُه أو المسؤول)
//   POST /api/physio/ai-access/requests/:id/decide {decision, note?} — قرارُ **المسؤول العام أو المشرف العام** (وطلبُه هو أيضاً)
//   GET  /api/physio/ai-access/requests?view=pending|decided — قائمةُ «اعتمادات العلاج الطبيعي» (للمسؤول والمشرف العام)
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { scopeReachesPatient } from "../patients/branch_access";
import { storage } from "../storage";
import { canApproveProtocols } from "@shared/physio_protocols";
import { doctorSpecialties } from "../medical/store";
import * as store from "./store";

export function registerPhysioAiAccessRoutes(app: Express, isAuthenticated: any) {
  const sess = (req: any) => getSession(req) ?? ({} as any);
  const actorOf = (req: any): store.AiAccessActor => {
    const s = sess(req);
    return { userId: s.userId ?? null, name: s.displayName ?? null, isAdmin: Boolean(s.isAdmin), approver: canApproveProtocols(s), ip: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null };
  };
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const fail = (res: any, e: unknown) => {
    if (e instanceof store.AiAccessError) return res.status(e.status).json({ error: e.message, code: e.code, ...e.extra });
    console.error("[physio-ai-access]", e);
    return res.status(500).json({ error: "تعذّر تنفيذ الطلب" });
  };
  const writesPhysioExam = async (s: any) => (await doctorSpecialties(s.userId ?? null)).includes("physiotherapy");
  /** مَن يعمل على المعاينة: المعتمِد (كلّ الفروع)، أو كاتبُ معاينة العلاج الطبيعي في نطاق ملفّ المريض — القاعدةُ نفسُها في المسوّدة ولوح Bionic AI. */
  const mayWork = (req: any) => async (patientId: number) => {
    const s = sess(req);
    if (canApproveProtocols(s)) return true;
    if (!(await writesPhysioExam(s))) return false;
    const patient = await storage.getPatient(patientId);
    return Boolean(patient) && await scopeReachesPatient(accessibleBranchesFor(req), patient as any);
  };

  app.get("/api/physio/ai-access", isAuthenticated, async (req: any, res) => {
    const draftId = idOf(req.query?.draftId), examId = idOf(req.query?.examId);
    if ((draftId ? 1 : 0) + (examId ? 1 : 0) !== 1) return res.status(400).json({ error: "اختر المسوّدةَ أو المعاينة", code: "ai_access_target_required" });
    try {
      const row = draftId
        ? ((await db.execute(sql`SELECT patient_id FROM physio_exam_drafts WHERE id = ${draftId}`)) as any).rows?.[0]
        : ((await db.execute(sql`SELECT patient_id FROM medical_exams WHERE id = ${examId}`)) as any).rows?.[0];
      if (!row || !(await mayWork(req)(Number(row.patient_id)))) return res.status(404).json({ error: "غير موجود" });
      const v = await store.aiUseVerdict(db, sess(req), { patientId: Number(row.patient_id), draftId, examId });
      res.json({ verdict: v.verdict, request: store.requestView(v.request), canDecide: canApproveProtocols(sess(req)) });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/ai-access/requests", isAuthenticated, async (req: any, res) => {
    try {
      const r = await store.createRequest({ draftId: req.body?.draftId, examId: req.body?.examId, note: req.body?.note, session: sess(req),
        actor: actorOf(req), mayWork: mayWork(req) });
      res.status(201).json({ verdict: "pending", request: store.requestView(r) });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/ai-access/requests/:id/withdraw", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      res.json({ request: store.requestView(await store.withdrawRequest(id, actorOf(req))) });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/ai-access/requests/:id/decide", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      res.json({ request: store.requestView(await store.decideRequest(id, req.body ?? {}, actorOf(req))) });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/ai-access/requests", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "طلباتُ استعمال Bionic AI للمسؤول العام والمشرف العام", code: "ai_access_admin_only" });
    try {
      res.json({ rows: await store.listRequests(req.query?.view === "decided" ? "decided" : "pending", sess(req).userId ?? null) });
    } catch (e) { fail(res, e); }
  });
}
