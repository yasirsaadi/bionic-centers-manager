// **اعتمادُ العلامة الحمراء في معاينة العلاج الطبيعي** (ترحيل ١٩٨، §4.gz) — النقاط. كلُّ كتابةٍ بسطر تدقيقٍ في معاملتها.
//
//   POST /api/physio/exams/:examId/red-flag-review   — «أرسل للاعتماد» (كاتبُ المعاينة أو معتمِد، وملاحظةُ الفاحص إلزامية)؛
//                                                       ومعتمِدٌ يقرّر في الخطوة نفسِها بـ`decision` و`decisionNote` (إلزامية) —
//                                                       وعلى معاينة غيره قرارٌ مباشر بملاحظة القرار وحدها
//   POST /api/physio/red-flag-reviews/:id/decide       — قرارُ المعتمِد: `decision` (approve|reject) و`note` إلزامية
//   GET  /api/physio/red-flag-reviews?view=pending|decided — صفحةُ «اعتمادات العلاج الطبيعي» (للمعتمِد)
//   GET  /api/physio/red-flag-reviews/pending-count    — شارةُ الشريط (للمعتمِد)
// والمعتمِدُ `canApproveProtocols`: المسؤولُ والمشرفُ العام (سليم) بصلاحياتٍ واحدة، وعلى كلّ الفروع (§4.cg).
import type { Express } from "express";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { scopeReachesPatient } from "../patients/branch_access";
import { canApproveProtocols } from "@shared/physio_protocols";
import * as store from "./store";
import { pendingOpusCount, pendingProposalCount, staleOpusCount } from "../physio_agent/plans";

/** حارسُ الشارة (§4.ii): المعتمِدُ — المسؤولُ والمشرفُ العام (`canApproveProtocols`) — من الجلسة. */
export function physioApprover(req: any): boolean {
  return canApproveProtocols(getSession(req) ?? ({} as any));
}

/**
 * **شارةُ «اعتمادات العلاج الطبيعي»** (§4.ii) — ما يعدّه البابُ `/api/physio/red-flag-reviews/pending-count` للمعتمِد، ويقرؤه
 * `/api/sidebar/badges` بعد الحارس نفسِه (`canApproveProtocols`). والعددُ يجمع العلاماتِ الحمراء وخططَ Opus المنتظرة الطازجة (§4.ha)
 * واقتراحاتِه على المعتمَدة (§4.hb) و«بانتظار الإسناد» وطلباتِ البديل (§4.hc) وطلباتِ استعمال Bionic AI (§4.hf)؛ و`opusStale` للعلم لا للعدد.
 * قراءاتٌ مستقلّة فتجري معاً.
 */
export async function physioApprovalsBadge(): Promise<{
  count: number; redFlags: number; opusPlans: number; opusProposals: number; opusUnassigned: number;
  substitutes: number; aiAccess: number; opusStale: number; attachments: number;
}> {
  const { unassignedOpusCount, pendingSubstituteCount } = await import("../physio_plans/assignment");
  const { pendingRequestCount } = await import("../physio_ai_access/store");
  //  §4.im التكملة — المرفقُ الذي أضافه الأخصائيُّ بعد التوقيع ينتظر الاعتماد.
  const { pendingAttachmentCount } = await import("../physio_exam_attachments/after_sign");
  const [redFlags, opusPlans, opusProposals, opusUnassigned, substitutes, aiAccess, opusStale, attachments] = await Promise.all([
    store.pendingCount(), pendingOpusCount(), pendingProposalCount(), unassignedOpusCount(), pendingSubstituteCount(),
    pendingRequestCount(), staleOpusCount(), pendingAttachmentCount(),
  ]);
  return {
    count: redFlags + opusPlans + opusProposals + opusUnassigned + substitutes + aiAccess + attachments,
    redFlags, opusPlans, opusProposals, opusUnassigned, substitutes, aiAccess, opusStale, attachments,
  };
}

export function registerPhysioExamReviewRoutes(app: Express, isAuthenticated: any) {
  const sess = (req: any) => getSession(req) ?? ({} as any);
  const actorOf = (req: any): store.ReviewActor => {
    const s = sess(req);
    return { userId: s.userId ?? null, name: s.displayName ?? null, isApprover: canApproveProtocols(s), isAdmin: Boolean(s.isAdmin), ip: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null };
  };
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const fail = (res: any, e: unknown) => {
    if (e instanceof store.ReviewError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("[physio-exam-reviews]", e);
    return res.status(500).json({ error: "تعذّر تنفيذ الطلب" });
  };

  app.post("/api/physio/exams/:examId/red-flag-review", isAuthenticated, async (req: any, res) => {
    const examId = idOf(req.params.examId);
    if (!examId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const actor = actorOf(req);
    try {
      const review = await store.requestReview({
        examId, actor, examinerNote: req.body?.examinerNote, decision: req.body?.decision, decisionNote: req.body?.decisionNote,
        forbiddenDevices: req.body?.forbiddenDevices,
        //  المعتمِدُ على كلّ الفروع؛ والفاحصُ بنطاق فروعه على فرع المعاينة أو ما يصل ملفَّ المريض.
        branchScopeOk: async (e) => {
          if (actor.isApprover) return true;
          const scope = accessibleBranchesFor(req);
          if (scope === null || (e.branchId !== null && scope.includes(e.branchId))) return true;
          //  **بفرع تسجيل المريض** (`patients.branch_id`) لا بفرع المعاينة — والفروعُ المُتاحُ لها الملفّ تُقرأ داخلها (§4.t).
          return scopeReachesPatient(scope, { id: e.patientId, branchId: e.patientBranchId });
        },
      });
      res.status(201).json(review);
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/red-flag-reviews/:id/decide", isAuthenticated, async (req: any, res) => {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      res.json(await store.decideReview({ reviewId: id, actor: actorOf(req), decision: req.body?.decision, note: req.body?.note,
        forbiddenDevices: req.body?.forbiddenDevices }));
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/red-flag-reviews", isAuthenticated, async (req: any, res) => {
    if (!canApproveProtocols(sess(req))) return res.status(403).json({ error: "اعتمادُ العلامات الحمراء للمسؤول والمشرف العام" });
    try {
      res.json({ rows: await store.listReviews(req.query?.view === "decided" ? "decided" : "pending") });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/red-flag-reviews/pending-count", isAuthenticated, async (req: any, res) => {
    if (!physioApprover(req)) return res.status(403).json({ error: "اعتمادُ العلامات الحمراء للمسؤول والمشرف العام" });
    try {
      res.json(await physioApprovalsBadge());
    } catch (e) { fail(res, e); }
  });
}
