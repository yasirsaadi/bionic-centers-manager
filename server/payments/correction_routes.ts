// نقاطُ قرار تصحيح الدفعات — للمسؤول العامّ حصراً.
//
// **مديرُ الفرع طالبٌ لا معتمِدٌ أبداً** (القسم B من مهمّة «تحكّمٌ في تصحيح
// الدفعات» 2026-08-29): يملك تقديمَ طلبٍ عبر `PATCH`/`DELETE
// /api/payments/:id` القائمتين — انظر `server/routes.ts` — لكنّ نقاط
// القرار هنا مقفلةٌ على `session.isAdmin` وحده. **وما مِن قدرةٍ دقيقة
// (`can*`) تفتحها**: هذه سلطةٌ تمسّ الحقيقةَ الماليةَ المحفوظة، ومنحُها
// بعلمٍ في صفّ مستخدمٍ يجعلها تُوزَّع بالخطأ (نفسُ مبدأ `admin_reversal`).
//
// **والاستثناءُ الوحيد — قرارُ المالك ٢٠٢٦-١٢-١٨ (§4.jy)**: طلبٌ لم يقرّره المسؤولُ خلال المهلة يتحوّل إلى مدير فرعه، فيقرّره
// المديرُ **بالتفويض** من هنا نفسِه (`escalationAuthority` — لا طلبَه هو ولا فرعاً أطفأه المالك؛ وحذفُ صفّ الجلسات يتحوّل بتنبيهه — قرارُ المالك ٢٠٢٦-١٢-١٨).
//
// لا شاشةَ اعتمادٍ في هذه المهمّة (القسم G — «No admin queue UI yet»): هذه
// النقاط الخام وحدها، جاهزةٌ لواجهةٍ لاحقة.

import type { Express } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { accessibleBranchesFor } from "../sessions_module/permissions";
import { escalationAuthority, noteEscalationDecided } from "../approval_escalation/authority";
import {
  approveCorrection, rejectCorrection, listCorrectionRequests, countPendingCorrections, listMyCorrectionRequests,
  CorrectionError,
} from "./correction_store";
import { parseOldCaseCostInput } from "@shared/old_case_cost";

/**
 * يُفعّل لحامل «طلب تصحيح المدفوعات» تنبيهَ «قرار طلبه» مرّةً حين يُشعَل المفتاح (§4.hh) — وما يطفئه المسؤولُ بعدها من
 * «تنبيهات الموظفين» يبقى مطفأً (نمطُ `enableRefundDecidedNotice`).
 */
export async function enablePaymentCorrectionDecidedNotice(userId: number) {
  await db.execute(sql`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES (${userId}, 'payment_correction_decided') ON CONFLICT DO NOTHING`);
}

type Req = any;

function actorOf(req: Req) {
  const s = (req.session as any)?.branchSession;
  return {
    userId: (s?.userId ?? null) as number | null,
    userName: (s?.displayName ?? null) as string | null,
    role: (s?.role ?? null) as string | null,
  };
}

function isGlobalAdmin(req: Req): boolean {
  return Boolean((req.session as any)?.branchSession?.isAdmin);
}

/** **رقمُ «طلبات تصحيح الدفعات» في الشريط** (§4.ii) — البابُ `/api/admin/payment-corrections/pending-count` و`/api/sidebar/badges`. `null` = ليس المسؤولَ العام. */
export async function paymentCorrectionsBadge(req: Req): Promise<number | null> {
  if (!isGlobalAdmin(req)) return null;
  return await countPendingCorrections();
}

export function registerPaymentCorrectionRoutes(app: Express, isAuthenticated: any) {
  //  ══ **طلباتي لتصحيح الدفعات** (§4.hh) — لكلّ حسابٍ طلباتُه هو وحده (المعلَّقة والمعتمدة والمرفوضة) بقرار المسؤول وملاحظته.
  //  الهويّةُ من الجلسة لا من الطلب، فلا يُقرأ طلبُ زميل؛ والمسؤولُ يقرأ الكلَّ من `/api/admin/payment-corrections`.
  //  **وبـ«عرض المدفوعات» وفي فروع السائل الآن** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩): الطلبُ يحمل مبلغَ الدفعة وملاحظتَها واسمَ المريض — فمَن نُزع عنه
  //  «عرض المدفوعات» أو نُقل من فرعه لا يبقى يقرؤها من طلباته القديمة.
  app.get("/api/payment-corrections/mine", isAuthenticated, async (req: Req, res) => {
    const bs = (req.session as any)?.branchSession;
    const userId = Number(bs?.userId);
    if (!Number.isInteger(userId) || userId <= 0) return res.json([]);
    if (!bs?.isAdmin && bs?.permissions?.canViewPayments !== true) {
      return res.status(403).json({ message: "طلباتُك لتصحيح الدفعات تُعرض لمن يملك «عرض المدفوعات»" });
    }
    const status = ["pending", "approved", "rejected"].includes(String(req.query.status))
      ? (req.query.status as "pending" | "approved" | "rejected")
      : undefined;
    try {
      res.json(await listMyCorrectionRequests(userId, status, accessibleBranchesFor(req)));
    } catch (err) {
      console.error("[payment-corrections] تعذّر جلب طلبات الموظّف:", err);
      res.status(500).json({ message: "تعذّر جلب طلباتك لتصحيح الدفعات — أعد المحاولة." });
    }
  });

  app.get("/api/admin/payment-corrections", isAuthenticated, async (req: Req, res) => {
    if (!isGlobalAdmin(req)) {
      return res.status(403).json({ message: "اعتمادُ التصحيح المالي للمسؤول العام فقط" });
    }
    const status = ["pending", "approved", "rejected"].includes(String(req.query.status))
      ? (req.query.status as "pending" | "approved" | "rejected")
      : undefined;
    const rows = await listCorrectionRequests(status);
    res.json(rows);
  });

  app.get("/api/admin/payment-corrections/pending-count", isAuthenticated, async (req: Req, res) => {
    const count = await paymentCorrectionsBadge(req);
    if (count === null) {
      return res.status(403).json({ message: "اعتمادُ التصحيح المالي للمسؤول العام فقط" });
    }
    res.json({ count });
  });

  app.post("/api/admin/payment-corrections/:id/approve", isAuthenticated, async (req: Req, res) => {
    //  المسؤولُ — أو مديرُ الفرع على طلبٍ تحوّل إليه بعد المهلة (§4.jy).
    const esc = await escalationAuthority(req, "fcr", Number(req.params.id));
    if (!esc.allowed) {
      return res.status(403).json({ message: esc.message ?? "اعتمادُ التصحيح المالي للمسؤول العام فقط" });
    }
    try {
      const out = await approveCorrection({
        requestId: Number(req.params.id),
        actor: actorOf(req),
        decisionNote: req.body?.decisionNote ?? null,
        oldCaseCost: parseOldCaseCostInput(req.body?.oldCaseCost), delegated: esc.delegated,
      });
      await noteEscalationDecided(req, "fcr", Number(req.params.id), "approved", esc.delegated);
      res.json(out);
    } catch (err: any) {
      if (err instanceof CorrectionError) return res.status(err.status).json({ message: err.message, ...(err.data ? { code: err.code, ...err.data } : {}) });
      //  ══ **ولا رفضٌ عارٍ يخرج من معالجٍ غيرِ متزامن** (§4.hh) ══
      //  `throw err` في Express 4 رفضٌ غيرُ ملتقَط: لا يصل الطلبَ ردٌّ وتدور شاشةُ المسؤول بلا نهاية. والاعتمادُ معاملةٌ واحدة ترتدّ
      //  كلُّها (الدفعةُ والقيدُ وحالةُ الطلب) — فـ«لم يتغيّر شيء» صادقة، والطلبُ باقٍ معلَّقاً.
      console.error("[payment-corrections] فشلٌ غيرُ متوقَّع في اعتماد طلب التصحيح:", err);
      return res.status(500).json({ message: "تعذّر اعتماد طلب التصحيح — لم يتغيّر شيء والطلبُ ما زال معلَّقاً. أعد المحاولة، وإن تكرّر فأبلغ الدعم." });
    }
  });

  app.post("/api/admin/payment-corrections/:id/reject", isAuthenticated, async (req: Req, res) => {
    //  المسؤولُ — أو مديرُ الفرع على طلبٍ تحوّل إليه بعد المهلة (§4.jy).
    const esc = await escalationAuthority(req, "fcr", Number(req.params.id));
    if (!esc.allowed) {
      return res.status(403).json({ message: esc.message ?? "اعتمادُ التصحيح المالي للمسؤول العام فقط" });
    }
    try {
      const out = await rejectCorrection({
        requestId: Number(req.params.id),
        actor: actorOf(req),
        decisionNote: req.body?.decisionNote ?? null,
      });
      await noteEscalationDecided(req, "fcr", Number(req.params.id), "rejected", esc.delegated);
      res.json(out);
    } catch (err: any) {
      if (err instanceof CorrectionError) return res.status(err.status).json({ message: err.message });
      console.error("[payment-corrections] فشلٌ غيرُ متوقَّع في رفض طلب التصحيح:", err);
      return res.status(500).json({ message: "تعذّر رفض طلب التصحيح — لم يتغيّر شيء والطلبُ ما زال معلَّقاً. أعد المحاولة." });
    }
  });
}
