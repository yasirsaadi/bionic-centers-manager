// **أرقامُ الشريط الجانبيّ في طلبٍ واحد** (§4.ii) — `GET /api/sidebar/badges`.
//
// كان الشريطُ يطلق نحو ستّةَ عشرَ طلبَ عدٍّ مستقلّاً عند كلّ تحميلٍ وبعد كلّ إشارة تحديثٍ حيّ، وكلُّ طلبٍ يمرّ بالجلسة والصلاحيات
// من أوّله. فصار طلباً واحداً، **وكلُّ رقمٍ فيه من دالّة البابِ القديم نفسِه** (الحارسُ والنطاقُ والعدّ) — لا نسخةَ ثانية تنحرف:
// المفتاحُ يحضر لمن يحرسه بابُه وحده (ما كان يردّ ٤٠٣ أو صفراً لغير الأهل يغيب هنا)، وكلُّ رقمٍ مستقلّ: فشلُ واحدٍ يُسجَّل ويغيب
// مفتاحُه ولا يُسقط الباقي. والأبوابُ القديمة باقيةٌ كما هي لمن يقرؤها.
import type { Express } from "express";
import { deliveryAlertBadge, orderCancelRequestsBadge, socketRemakesBadge, trialCallsBadge } from "../manufacturing/routes";
import { lateCapBadge } from "../manufacturing/late_cap_routes";
import { legacyReviewBadge, returnedBadge } from "../pending_charges/routes";
import { trashBadge } from "../patients/trash_routes";
import { worklistBadge } from "../medical/routes";
import { returnedFromDoctorBadge } from "../medical_review/routes";
import { decisionQueueBadge } from "../followup/routes";
import { discountHistoryBadge } from "../discounts/routes";
import { paymentCorrectionsBadge } from "../payments/correction_routes";
import { moneyCorrectionsBadge } from "../money_corrections/routes";
import { reserveWithdrawalsBadge } from "../reserve_withdrawals/routes";
import { refundsBadge } from "../patient_refunds/routes";
import { hospitalDeliveriesBadge } from "../hospital_ratio/routes";
import { physioApprovalsBadge, physioApprover } from "../physio_exam_reviews/routes";
import { installmentsOverdueBadge } from "../installments/routes";
import { approvalEscalationsBadge } from "../approval_escalation/routes";
import { supervisorRequestsBadge } from "../supervisor_approvals/routes";

/** مفاتيحُ الردّ — وكلٌّ منها اختياريّ: يحضر لمن هو أهلُه وحده. */
export type SidebarBadges = Partial<Record<
  | "alertCount" | "returned" | "trash" | "worklist" | "returnedFromDoctor" | "decisionQueue" | "legacyReview"
  | "discountHistory" | "paymentCorrections" | "moneyCorrections" | "reserveWithdrawals" | "refunds"
  | "hospitalDeliveries" | "redFlags" | "installmentsOverdue" | "trialCalls" | "socketRemakes" | "orderCancelRequests" | "lateCap" | "approvalEscalations" | "supervisorRequests",
  number
>>;

type BadgeFn = (req: any) => Promise<number | null>;

/** كلُّ شارةٍ ودالّتُها. `null` = ليس أهلاً فيغيب المفتاح. */
export function badgeSources(since: string | null): Record<keyof SidebarBadges, BadgeFn> {
  return {
    alertCount: deliveryAlertBadge,
    //  الشريطُ يعرض عددَ الفرع (`branch`) لا «ما أنشأتُه» (`mine`).
    returned: async (req) => (await returnedBadge(req))?.branch ?? null,
    trash: (req) => trashBadge(req, since),
    worklist: worklistBadge,
    returnedFromDoctor: returnedFromDoctorBadge,
    decisionQueue: decisionQueueBadge,
    legacyReview: legacyReviewBadge,
    discountHistory: discountHistoryBadge,
    paymentCorrections: paymentCorrectionsBadge,
    moneyCorrections: moneyCorrectionsBadge,
    reserveWithdrawals: reserveWithdrawalsBadge,
    refunds: refundsBadge,
    hospitalDeliveries: hospitalDeliveriesBadge,
    //  رقمُ «اعتمادات العلاج الطبيعي» كما يقرؤه الشريط: `count` المجموع.
    redFlags: async (req) => (physioApprover(req) ? (await physioApprovalsBadge()).count : null),
    installmentsOverdue: installmentsOverdueBadge,
    trialCalls: trialCallsBadge,
    socketRemakes: socketRemakesBadge,
    orderCancelRequests: orderCancelRequestsBadge,
    lateCap: lateCapBadge,
    //  §4.jy — «طلبات محوّلة إليك»: لمدير الفرع وحده.
    approvalEscalations: approvalEscalationsBadge,
    //  §4.kk — أوامرُ المشرف العام للعلاج الطبيعي: للمسؤول وحده.
    supervisorRequests: supervisorRequestsBadge,
  };
}

export async function computeSidebarBadges(req: any, since: string | null): Promise<SidebarBadges> {
  const sources = badgeSources(since);
  const keys = Object.keys(sources) as (keyof SidebarBadges)[];
  const settled = await Promise.allSettled(keys.map((k) => sources[k](req)));
  const out: SidebarBadges = {};
  settled.forEach((r, i) => {
    const key = keys[i];
    if (r.status === "rejected") {
      console.error(`[sidebar-badges] ${key} failed:`, r.reason);
      return;
    }
    if (typeof r.value === "number" && Number.isFinite(r.value)) out[key] = r.value;
  });
  return out;
}

export function registerSidebarBadgeRoutes(app: Express, isAuthenticated: any) {
  app.get("/api/sidebar/badges", isAuthenticated, async (req: any, res) => {
    //  `since` كما كان الشريطُ يرسله لعدّاد السلّة: آخرُ زيارةٍ للسلّة على هذا الجهاز لهذا المستخدم.
    const since = typeof req.query.since === "string" ? req.query.since : null;
    res.json(await computeSidebarBadges(req, since));
  });
}
