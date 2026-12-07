// نقاطُ التصحيح الإداريّ لعمليةِ جهازٍ خاطئة.
//
// ══ الصلاحية — سلطةٌ إدارية لا سريرية ولا تنفيذية ═══════════════════════
// **المسؤولُ العامّ**: كلُّ الفروع، وسلطتُه مطلقة — لا يُقال له «لا يمكنك
// تصحيح هذا». وهذا هو الغرضُ كلُّه: أن لا تحبسه ضغطةٌ خاطئة.
//
// **مديرُ الفرع**: ضمن فرعه وحده.
//
// **وما عداهما يُردّ**: الاستقبالُ لا يُبطل بيعاً سجّله، والمحاسبُ لا يُبطل
// عمليةً بحكم دوره، والخبيرُ منفّذٌ لا مصحِّح. **والطبيبُ الموقِّع كذلك**:
// له تصحيحُه السريريّ بقواعده القائمة، ولا تُمنَح له سلطةٌ تجارية لأنه
// وقّع معاينة — التوقيعُ شهادةٌ سريرية لا صلاحيةُ إبطالِ بيع.
//
// **والحجبُ في الشاشة ليس إذناً**: كلُّ نقطةٍ هنا تفحص بنفسها.

import type { Express } from "express";
import * as reversal from "./store";
import * as noExam from "./no_exam";
import { ReversalError } from "./store";
import {
  CORRECTION_INTENT_MODE, CORRECTION_INTENT_REASON,
  isCorrectionIntent, isReversalMode, isReversalReasonCode,
} from "@shared/administrative_reversal";
import { hasRole, rolesOf } from "@shared/user_roles";
import { managerActionMode } from "@shared/manager_approval";

type Req = any;

function getSession(req: Req) {
  const s = (req.session as any)?.branchSession;
  return {
    userId: (s?.userId ?? null) as number | null,
    userName: (s?.displayName ?? null) as string | null,
    role: (s?.role ?? "") as string,
    roles: rolesOf(s),
    isAdmin: Boolean(s?.isAdmin),
    branchId: (s?.branchId ?? null) as number | null,
    accessible: Array.isArray(s?.accessibleBranches) ? (s.accessibleBranches as number[]) : [],
  };
}

/**
 * **مَن يملك التصحيح الإداريّ** — المسؤول، أو مديرُ فرعٍ ضمن نطاقه.
 *
 * ولا قدرةَ دقيقة (`can*`) تفتحه: هذه سلطةُ إبطالٍ تمسّ المالَ والسجلَّ
 * السريريَّ معاً، ومنحُها بعلمٍ في صفّ مستخدمٍ يجعلها تُوزَّع بالخطأ.
 */
function mayReverse(req: Req, branchId: number | null): { ok: boolean; error?: string } {
  const s = getSession(req);
  if (s.isAdmin) return { ok: true };
  if (!hasRole(s, "branch_manager")) {
    return {
      ok: false,
      error: "تصحيح العمليات صلاحية إدارية — للمسؤول العام أو مدير الفرع فقط",
    };
  }
  const scope = s.accessible.length > 0 ? s.accessible : (s.branchId ? [s.branchId] : []);
  if (branchId !== null && !scope.includes(branchId)) {
    return { ok: false, error: "لا يمكنك تصحيح عملية في فرع آخر" };
  }
  return { ok: true };
}

/** هويّةُ العملية كما تصل من الشاشات الثلاث — واحدةٌ منها تكفي. */
function targetOf(src: any) {
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return {
    followupId: num(src?.followupId),
    workOrderId: num(src?.workOrderId),
    episodeId: num(src?.episodeId ?? src?.deviceEpisodeId),
  };
}

export function registerAdminReversalRoutes(app: Express, isAuthenticated: any) {
  // ── ما سيقع، قبل أن يقع ────────────────────────────────────────────────
  //  **ولا تُترك الشاشةُ تستنتجه**: قاعدتان للأثر تنحرفان يوماً، فتَعِد
  //  الشاشةُ بما لا ينفّذه الخادم.
  app.post("/api/admin/operation-reversal/preview", isAuthenticated, async (req: Req, res) => {
    try {
      const target = targetOf(req.body);
      if (target.followupId === null && target.workOrderId === null && target.episodeId === null) {
        return res.status(400).json({ error: "حدّد العملية المطلوب تصحيحها" });
      }
      //  **وأمرُ الصيانة وبيعُ الجزء «بلا معاينة» بابُهما `no_exam.ts`** (واقعةُ دموع جاسم عطية، ٢٠٢٦-٠٩-٣٠):
      //  لا متابعةَ لهما، فكان التصحيحُ القائم يجيب «العملية غير موجودة».
      const preview = await previewOperation(target);
      if (!preview) return res.status(404).json({ error: "العملية غير موجودة" });

      const perm = mayReverse(req, await branchOf(preview.patientId));
      if (!perm.ok) return res.status(403).json({ error: perm.error });

      res.json(preview);
    } catch (err: any) {
      if (err instanceof ReversalError) {
        return res.status(err.status).json({ error: err.message });
      }
      //  **ولا رسالةَ داخلية تصل الشاشة**: نصُّ خطأ Postgres يكشف بنيةً
      //  ولا يفيد موظّفاً.
      console.error("[admin-reversal] preview failed:", err);
      res.status(500).json({ error: "تعذّر قراءة أثر التصحيح" });
    }
  });

  // ── التنفيذ ────────────────────────────────────────────────────────────
  //  **مديرُ الفرع يطلب ولا ينفّذ** (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧): النافذةُ نفسُها والجسمُ نفسُه، فيُجرَّب التصحيحُ كاملاً تحت أقفاله
  //  ثمّ يُرجَع (فيُردّ ما سيُردّ عند الاعتماد الآن)، ويُحفظ طلباً في «طلبات التصحيح» يعتمده المسؤولُ فيُنفَّذ بهذه الدالّة نفسِها.
  app.post("/api/admin/operation-reversal/execute", isAuthenticated, async (req: Req, res) => {
    try {
      const s = getSession(req);
      const mode = managerActionMode(s);
      if (!mode) {
        return res.status(403).json({
          error: "تصحيح العمليات صلاحية إدارية — للمسؤول العام أو مدير الفرع فقط",
        });
      }
      const ctx: ReversalRunContext = {
        authz: {
          isAdmin: s.isAdmin, role: s.role, roles: s.roles,
          scope: s.accessible.length > 0 ? s.accessible : (s.branchId ? [s.branchId] : []),
        },
        actor: { userId: s.userId, userName: s.userName },
        audit: { ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null },
      };
      if (mode === "request") {
        const { requestOperationReversal } = await import("../manager_approvals/store");
        const out = await requestOperationReversal({ body: req.body ?? {}, ctx, role: s.role });
        return res.status(202).json({ status: "pending", request: out.request });
      }
      res.json(await runOperationReversal(req.body ?? {}, ctx));
    } catch (err: any) {
      if (err instanceof ReversalError || err?.name === "ReversalError") {
        return res.status(err.status ?? 409).json({ error: err.message });
      }
      if (err?.name === "ExamCancelError" || err?.name === "DeviceEpisodeError" || err?.name === "CorrectionError") {
        return res.status(err.status ?? 409).json({ error: err.message });
      }
      console.error("[admin-reversal] execute failed:", err);
      res.status(500).json({ error: "تعذّر تنفيذ التصحيح" });
    }
  });
}

export interface ReversalRunContext {
  authz: reversal.ReversalAuthz;
  actor: { userId: number | null; userName: string | null };
  audit: { ipAddress: string | null; userAgent: string | null };
  /** اعتمادُ طلب مدير الفرع أو تجربتُه — في آخر معاملة التصحيح (§4.jh). */
  onCommitTx?: (tx: any, outcome: reversal.ReversalOutcome) => Promise<void>;
}

/**
 * **تنفيذُ التصحيح من جسم النافذة** — البابُ المباشر للمسؤول واعتمادُ طلب مدير الفرع (§4.jh) ينادِيانه هو، فلا نسخةٌ ثانية.
 * أخطاءُ الإدخال `ReversalError` بـ٤٠٠.
 */
export async function runOperationReversal(body: any, ctx: ReversalRunContext): Promise<reversal.ReversalOutcome> {
  const target = targetOf(body);
  if (target.followupId === null && target.workOrderId === null && target.episodeId === null) {
    throw new ReversalError("حدّد العملية المطلوب تصحيحها", 400);
  }
  const intent = body?.intent;
  const mode = isCorrectionIntent(intent)
    ? CORRECTION_INTENT_MODE[intent] : body?.mode;
  if (!isReversalMode(mode)) {
    throw new ReversalError("اختر نوع التصحيح", 400);
  }
  const reasonCode = isCorrectionIntent(intent)
    ? CORRECTION_INTENT_REASON[intent] : body?.reasonCode;
  if (!isReversalReasonCode(reasonCode)) {
    throw new ReversalError("اختر سبب التصحيح", 400);
  }
  const reasonNote = typeof body?.reasonNote === "string" ? body.reasonNote.trim() : "";
  if (!reasonNote) throw new ReversalError("اكتب سبب التصحيح", 400);

  //  ══ **الاستبدالُ بلا بديلٍ ليس استبدالاً** ═══════════════════════
  //   وابتلاعُه بصمت كان سيُنفّذ إلغاءً كاملاً بلا الطلب الجديد الذي
  //   اختاره المسؤول — فيخرج المريضُ بلا عمليةٍ وبلا بديل.
  const rawReplacement = typeof body?.replacementRequestedItem === "string"
    ? body.replacementRequestedItem.trim() : "";
  if (intent === "replace_requested_item" && rawReplacement === "") {
    throw new ReversalError("اختر الجهاز أو الجزء الصحيح", 400);
  }

  const readyNoFollowup = target.episodeId !== null && target.workOrderId === null && target.followupId === null
    && await noExam.isReadySaleWithoutFollowup(target.episodeId);
  if (readyNoFollowup || (target.workOrderId !== null && target.followupId === null
    && await noExam.isNoExamOrder(target.workOrderId))) {
    if (mode !== "full_operation") {
      throw new ReversalError("هذه العملية تُلغى بالكامل فقط", 400);
    }
    const out = await noExam.executeNoExamReversal({
      ...(readyNoFollowup ? { episodeId: target.episodeId } : { orderId: target.workOrderId }),
      reasonCode, reasonNote,
      expectedStamp: typeof body?.stateStamp === "string" ? body.stateStamp : "",
      authz: ctx.authz, actor: ctx.actor, audit: ctx.audit, onCommitTx: ctx.onCommitTx,
      refundAnswer: body?.refundAnswer,
    });
    return out;
  }

  const outcome = await reversal.executeReversal({
    target, mode, reasonCode, reasonNote,
    expectedStamp: typeof body?.stateStamp === "string" ? body.stateStamp : "",
    authz: ctx.authz, actor: ctx.actor, audit: ctx.audit, onCommitTx: ctx.onCommitTx,
    //  **والبديلُ لا يُقبل إلّا مع نيّة الاستبدال**: قيمةٌ عالقةٌ في جسم
    //  الطلب لا تفتح طلباً لم يطلبه أحد.
    replacementRequestedItem: intent === "replace_requested_item" ? rawReplacement : null,
    //  ══ **جوابُ إرجاع المبلغ يُمرَّر خامّاً ولا يُفحَص هنا** ═══════════
    //   لأن الحكمَ يحتاج **المبلغَ المقبوض**، وهو لا يُعرَف إلّا بقراءةِ
    //   العملية تحت القفل. ففحصُه هنا بلقطةٍ قبل المعاملة نافذةٌ مفتوحة:
    //   دفعةٌ تُقبَض بينهما فيمضي إلغاءٌ بلا جواب. والمنسّقُ يردّ ٤٠٠
    //   قبل أن يكتب حرفاً — للصمت `REFUND_ANSWER_REQUIRED_ERROR`،
    //   ولـ«لا» `REFUND_NOT_DONE_ERROR`: قرارٌ بعدم الردّ يُلغي المحاولة.
    //
    //   **ولا يُصفَّر لغير الإلغاء الكامل**: `refundQuestionRequired`
    //   هناك تُسقطه بنفسها لـ«التراجع عن الشراء»، فتصفيرُه هنا نسخةٌ
    //   ثانية من الشرط تنحرف يوماً.
    refundAnswer: body?.refundAnswer,
  });
  return outcome;
}

/** **أثرُ التصحيح قبل وقوعه** — للنافذة، ولقطةُ طلب مدير الفرع (§4.jh). `null` = لا عمليةَ بهذه الهويّة. */
export async function previewOperation(target: ReturnType<typeof targetOf>) {
  return await reversal.previewReversal(target)
    ?? (target.workOrderId !== null ? await noExam.previewNoExamReversal(target.workOrderId) : null)
    //  **وبيعُ الأجزاء الجاهزة «بلا معاينة»** (§4.cu): لا أمرَ ولا متابعة — هويّتُه جهازُه.
    ?? (target.episodeId !== null && target.workOrderId === null && target.followupId === null
      ? await noExam.previewReadySaleReversal(target.episodeId) : null);
}

/** هويّةُ العملية من جسم النافذة — مصدَّرةٌ لطلب مدير الفرع (§4.jh). */
export const operationTargetOf = (src: any) => targetOf(src);

/** فرعُ المريض من صفّه — مصدرُ الحقيقة للنطاق. */
async function branchOf(patientId: number): Promise<number | null> {
  const { db } = await import("../db");
  const { sql } = await import("drizzle-orm");
  const r = await db.execute<{ branch_id: number | null }>(sql`
    SELECT branch_id FROM patients WHERE id = ${patientId} AND deleted_at IS NULL
  `);
  const v = (r.rows ?? [])[0]?.branch_id;
  return v === null || v === undefined ? null : Number(v);
}
