// طبقةُ بيانات متابعة ما بعد المعاينة.
//
// ══ قاعدةُ هذا الملفّ ═══════════════════════════════════════════════════
// **كلّ انتقالٍ يقفل صفَّه ويشترط حالته الحالية.** الموظّفون يعملون على
// النظام الآن، فضغطتان متزامنتان على «اعتماد الشراء» ليستا فرضاً نظرياً.
// ولا `last-write-wins` صامت في أي مكان: مَن وصل ثانياً يُردّ بـ409 صريحة
// تطلب تحديث الصفحة، فلا يظنّ أن فعله نفذ وهو لم ينفذ.
//
// والحراسة طبقتان لا واحدة: قفلُ الصفّ + شرطُ الحالة في التطبيق، وفهارس
// التفرّد الجزئية في القاعدة (ترحيل ٠٥٣). فلو أخطأ التطبيق يوماً بقيت
// القاعدة ترفض.
//
// ══ وما لا يفعله هذا الملفّ ═════════════════════════════════════════════
// **لا يصنع شيئاً.** اعتمادُ الشراء ينادي `storage.assignManufacturing`
// نفسها — الباب القائم الوحيد للبيع — ويمرّر إليها معاملته فيصير الأمرُ
// وسجلُّ الاعتماد حدثاً واحداً. فلا منطقَ تصنيعٍ ثانٍ يُكتب هنا ولا ينحرف
// عن الأول لاحقاً.

import { notifyAwaitingDecision } from "../staff_telegram/notify";
import { normalizeExtraComponents, requestedItemLabel, requestedItemsOf } from "@shared/prosthetic_parts";
import { needsExpertOrder, parseSaleLines, storedSaleLines, type SaleLine } from "@shared/part_sale";
import { partPurchaseReason } from "@shared/attendance";
import { recordAttendanceVisitTx } from "../visits/attendance";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { storage, startReadyPartSaleTx, applyDeviceSaleFinancialsTx } from "../storage";
import { deviceDiscountRefs } from "@shared/discount";
import {
  computeCommercialPrice, isFollowupReason, isTerminal, TERMINAL_STATUS_SQL_LIST,
  type CommercialPriceChange, type FollowupReason, type FollowupStatus,
} from "@shared/followup";
import {
  computeCommercialOffer, deriveOfferFromDiscount, canOverwriteCommercialField,
  ownershipRefusal, parseFieldOwner, parsePriceKind, parsePurchaseDecision, saleState,
  missingLabel, NOT_BOUGHT_LEGACY_REASON, COMMERCIAL_FIELD_LABELS,
  type CommercialField, type CommercialSessionLike, type FieldOwner,
  type PriceKind, type PurchaseDecision,
} from "@shared/commercial";
import { DEVICE_PAYMENT_TAGS } from "@shared/device_attribution";
import type { Payment } from "@shared/schema";
import { scopeReachesPatient } from "../patients/branch_access";
import { PATIENT_IN_TRASH_ERROR } from "@shared/patient_trash";

/**
 * **فرعُ القرار ما دام يصل ملفَّ المريض** — وإلّا `null`، فيبقى المنادي على
 * سلوكه القائم بحرفه (فرعُ التسجيل للخبير، وفرعُ الحالة للجهاز).
 *
 * قرارُ المالك (٢٠٢٦-٠٩-٢٥): القرارُ لفرعه حصراً، فبيعُه يقع فيه — خبيرُه من
 * خبراء ذلك الفرع (وهم مَن تعرضهم البطاقةُ أصلاً)، وجهازُه يُفتَح فيه. وقرارٌ
 * لم يعد فرعُه يصل الملفَّ (إتاحةٌ سُحبت بعده) لا يُفتَح له جهازٌ خارج الملفّ.
 */
export async function decisionBranchReachingPatient(
  f: { branchId: number | null },
  patient: { id: number; branchId: number | null },
  tx?: { execute: (q: any) => Promise<any> },
): Promise<number | null> {
  if (f.branchId === null || f.branchId === undefined) return null;
  return (await scopeReachesPatient([f.branchId], patient, tx)) ? f.branchId : null;
}

/** خطأُ عملٍ بحالة HTTP — تُرجعها النقطة كما هي بدل 500. */
export class FollowupError extends Error {
  status: number;
  /** حقولٌ تصل الشاشةَ مع الرسالة (رمزٌ ومبلغ) — فتسأل المستخدمَ بدل أن تعرض نصّاً خاماً. */
  extra?: Record<string, unknown>;
  constructor(message: string, status = 409, extra?: Record<string, unknown>) {
    super(message);
    this.name = "FollowupError";
    this.status = status;
    this.extra = extra;
  }
}

const CONFLICT = "تغيّرت حالة المتابعة بواسطة مستخدم آخر. حدّث الصفحة وحاول مجدداً.";

export interface FollowupRow {
  id: number;
  patientId: number;
  caseId: number | null;
  deviceEpisodeId: number | null;
  medicalExamId: number | null;
  branchId: number | null;
  serviceType: "prosthetic" | "medical_support";
  status: FollowupStatus;
  approvedPrice: number;
  priceSource: string;
  selectedExpertUserId: number | null;
  nextFollowUpAt: string | null;
  noScheduledFollowUp: boolean;
  lastReason: string | null;
  lastNote: string | null;
  lastContactAt: string | null;
  closedReason: string | null;
  closedAt: string | null;
  convertedAt: string | null;
  convertedWorkOrderId: number | null;
  /** رايةُ الطبيب «يرغب بالشراء الآن» — `null` تعني «لا إشارة» لا «رفض». */
  purchaseInterestAt: string | null;
  purchaseInterestBy: number | null;
  purchaseInterestByName: string | null;
  // ══ التفاصيلُ التجارية ومالكُ كلٍّ منها (ترحيل ٠٦٦) ═════════════════════
  /** `null` = لم يُسعَّر بعد. و`approvedPrice` يبقى مصدرَ حقيقة المال وحده. */
  originalPrice: number | null;
  /** `normal`/`discount`/`free` — و`null` **لم يُسعَّر**، لا «مجّانيّ». */
  priceKind: PriceKind | null;
  priceOwner: FieldOwner | null;
  priceOwnerUserId: number | null;
  priceOwnerName: string | null;
  expertOwner: FieldOwner | null;
  expertOwnerUserId: number | null;
  expertOwnerName: string | null;
  /** `bought`/`not_bought` — واقعةٌ مسجَّلة تُحفَظ ولو نقص السعرُ أو الخبير. */
  purchaseDecision: PurchaseDecision | null;
  purchaseDecisionAt: string | null;
  purchaseDecisionOwner: FieldOwner | null;
  purchaseDecisionUserId: number | null;
  purchaseDecisionName: string | null;
  notBoughtReasonText: string | null;
  createdAt: string;
  updatedAt: string;
}

const toRow = (r: any): FollowupRow => ({
  id: Number(r.id),
  patientId: Number(r.patient_id),
  caseId: r.case_id === null ? null : Number(r.case_id),
  deviceEpisodeId: r.device_episode_id === null ? null : Number(r.device_episode_id),
  medicalExamId: r.medical_exam_id === null ? null : Number(r.medical_exam_id),
  branchId: r.branch_id === null ? null : Number(r.branch_id),
  serviceType: r.service_type,
  status: r.status,
  approvedPrice: Number(r.approved_price ?? 0),
  priceSource: r.price_source,
  selectedExpertUserId: r.selected_expert_user_id === null ? null
    : Number(r.selected_expert_user_id),
  nextFollowUpAt: r.next_follow_up_at ?? null,
  noScheduledFollowUp: Boolean(r.no_scheduled_follow_up),
  lastReason: r.last_reason ?? null,
  lastNote: r.last_note ?? null,
  lastContactAt: r.last_contact_at ?? null,
  closedReason: r.closed_reason ?? null,
  closedAt: r.closed_at ?? null,
  convertedAt: r.converted_at ?? null,
  convertedWorkOrderId: r.converted_work_order_id === null ? null : Number(r.converted_work_order_id),
  purchaseInterestAt: r.purchase_interest_at ?? null,
  purchaseInterestBy: r.purchase_interest_by === null || r.purchase_interest_by === undefined
    ? null : Number(r.purchase_interest_by),
  purchaseInterestByName: r.purchase_interest_by_name ?? null,
  originalPrice: r.original_price === null || r.original_price === undefined
    ? null : Number(r.original_price),
  priceKind: parsePriceKind(r.price_kind),
  priceOwner: parseFieldOwner(r.price_owner),
  priceOwnerUserId: r.price_owner_user_id === null || r.price_owner_user_id === undefined
    ? null : Number(r.price_owner_user_id),
  priceOwnerName: r.price_owner_name ?? null,
  expertOwner: parseFieldOwner(r.expert_owner),
  expertOwnerUserId: r.expert_owner_user_id === null || r.expert_owner_user_id === undefined
    ? null : Number(r.expert_owner_user_id),
  expertOwnerName: r.expert_owner_name ?? null,
  purchaseDecision: parsePurchaseDecision(r.purchase_decision),
  purchaseDecisionAt: r.purchase_decision_at ?? null,
  purchaseDecisionOwner: parseFieldOwner(r.purchase_decision_owner),
  purchaseDecisionUserId: r.purchase_decision_user_id === null
    || r.purchase_decision_user_id === undefined
    ? null : Number(r.purchase_decision_user_id),
  purchaseDecisionName: r.purchase_decision_name ?? null,
  notBoughtReasonText: r.not_bought_reason_text ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const SELECT_COLS = sql`id, patient_id, case_id, device_episode_id, medical_exam_id, branch_id,
  service_type, status, approved_price, price_source, selected_expert_user_id,
  next_follow_up_at,
  no_scheduled_follow_up, last_reason, last_note, last_contact_at, closed_reason,
  closed_at, converted_at, converted_work_order_id,
  purchase_interest_at, purchase_interest_by, purchase_interest_by_name,
  original_price, price_kind, price_owner, price_owner_user_id, price_owner_name,
  expert_owner, expert_owner_user_id, expert_owner_name,
  purchase_decision, purchase_decision_at, purchase_decision_owner,
  purchase_decision_user_id, purchase_decision_name, not_bought_reason_text,
  created_at, updated_at`;

export interface Actor {
  userId: number | null;
  userName: string | null;
  /**
   * **لقطةُ دورٍ اختياريّة** (المرحلة الخامسة) — تُقرأ من الجلسة الموقَّعة
   * لحظةَ الفعل نفسِه، لا من `system_users.role` لاحقاً (ذاك يتغيّر: محاسبٌ
   * يصير مديرَ فرع). تُكتب فقط في حمولة حدثِ الحسم النهائيّ
   * (`converted`/`closed_without_purchase`) — لا عمودَ جديداً ولا حالةً
   * تجاريةً جديدة، القسم 4.l.
   */
  role?: string | null;
}

/** يُلحق حدثاً. **يُنادى داخل معاملة المُستدعي دائماً** فلا ينفصل عن انتقاله. */
async function appendEvent(tx: any, params: {
  followupId: number; patientId: number; branchId: number | null;
  eventType: string; fromStatus?: string | null; toStatus?: string | null;
  reason?: string | null; note?: string | null;
  payload?: Record<string, unknown>; actor: Actor;
}): Promise<void> {
  await tx.execute(sql`
    INSERT INTO post_exam_followup_events
      (followup_id, patient_id, branch_id, event_type, from_status, to_status,
       reason, note, payload, actor_user_id, actor_name)
    VALUES (${params.followupId}, ${params.patientId}, ${params.branchId},
            ${params.eventType}, ${params.fromStatus ?? null}, ${params.toStatus ?? null},
            ${params.reason ?? null}, ${params.note ?? null},
            ${JSON.stringify(params.payload ?? {})}::jsonb,
            ${params.actor.userId}, ${params.actor.userName})
  `);
}

/**
 * يقفل المتابعة ويشترط أن تكون في إحدى الحالات المتوقَّعة.
 *
 * **نقطةُ التسلسل الوحيدة** لكل انتقال. `FOR UPDATE` يجعل الطلب الثاني
 * ينتظر الأول ثم يقرأ حالته الجديدة — فيُردّ بدل أن يكتب فوقه.
 */
async function lockFollowup(
  tx: any, followupId: number, expect: FollowupStatus[],
): Promise<FollowupRow> {
  const r = await tx.execute(sql`
    SELECT ${SELECT_COLS} FROM post_exam_followups WHERE id = ${followupId} FOR UPDATE
  `);
  const row = (r.rows ?? [])[0];
  if (!row) throw new FollowupError("المتابعة غير موجودة", 404);
  const cur = toRow(row);
  if (!expect.includes(cur.status)) throw new FollowupError(CONFLICT, 409);
  return cur;
}

/**
 * **حارسُ المالكية للكتّاب القدامى** (ترحيل ٠٦٦).
 *
 * `setCommercialPrice` و`selectExpert` و`closeWithoutPurchase` أبوابٌ قائمة
 * قبل هذه المرحلة، ولا يجوز أن تبقى ثقوباً في القاعدة الجديدة: مديرُ فرعٍ
 * يُردّ عن سعرٍ يملكه الطبيبُ من نافذةٍ ما، ثمّ يكتبه من نافذةٍ أخرى.
 *
 * **والحراسةُ في المخزن لا في النقطة**: النقطةُ قد تُنسى، والمخزنُ هو ما
 * يمرّ منه كلُّ كاتب. و`session` **إلزاميّ** فلا يسقط الحارسُ بالسهو.
 */
function assertMayOverwrite(
  cur: FollowupRow, field: CommercialField, session: CommercialSessionLike,
): void {
  const map = {
    price: [cur.priceOwner, cur.priceOwnerUserId, cur.priceOwnerName],
    expert: [cur.expertOwner, cur.expertOwnerUserId, cur.expertOwnerName],
    decision: [cur.purchaseDecisionOwner, cur.purchaseDecisionUserId,
      cur.purchaseDecisionName],
  } as const;
  const [owner, ownerUserId, ownerName] = map[field] as
    [FieldOwner | null, number | null, string | null];
  const ok = canOverwriteCommercialField({
    field: { owner, ownerUserId, ownerName }, session,
  });
  if (!ok) throw new FollowupError(ownershipRefusal(field, ownerName), 403);
}

// ── الإنشاء ──────────────────────────────────────────────────────────────

/**
 * يُنشئ متابعةً للمعاينة الموقَّعة — **idempotent بالبناء لا بالفحص**.
 *
 * يُنادى داخل معاملة `createExam`، فالمعاينة ومتابعتها يولدان معاً. والتكرار
 * يصطدم بفهرس التفرّد الجزئي (`uq_pef_active_*`) فيُبتلع بـ`ON CONFLICT DO
 * NOTHING`: إعادةُ فتح الصفحة أو ضغطتان متزامنتان تُنتجان صفّاً واحداً.
 *
 * **ولا يبدأ تصنيعاً ولا يغيّر حالة الحلقة ولا يلمس المعاينة.**
 *
 * ══ وليست كلُّ معاينةِ جهازٍ نيّةَ شراء ═══════════════════════════════════
 * النظام يسمح بمعاينةٍ روتينية لمريضٍ يحمل جهازاً سُلّم له سابقاً — فحصُ
 * ملاءمة، أو شكوى، أو متابعةٌ سريرية. وفتحُ «متابعة قرار شراء» لكل معاينةٍ
 * كان سيملأ طوابير الاستعلامات بمرضى لا يشترون شيئاً، فيُبتلع فيها مَن
 * ينتظر فعلاً.
 *
 * فالقاعدة حالتان لا واحدة:
 *   (أ) معاينةٌ **طالبت بحلقةِ جهازٍ تنتظر الفحص** ⟶ متابعةٌ لذلك الجهاز،
 *       فالحلقة نفسها إعلانُ نيّةِ شراءٍ صريح سجّله الاستعلامات.
 *   (ب) بلا حلقة ⟶ **الجهاز الأول وحده**: مريضٌ لم يسبق له أمرُ بناءٍ
 *       أوّليّ قطّ في هذه الخدمة. ومَن له أمرٌ سابق — **أيّاً كانت حالته،
 *       مكتملاً أو ملغى** — معاينتُه الجديدة روتينٌ سريري حتى يفتح
 *       الاستعلامات حلقةً صراحةً.
 *
 * ولذلك يُفحص التاريخ كلّه لا الأوامر الفعّالة وحدها: أمرٌ **مكتمل** دليلُ
 * جهازٍ مسلَّم — وهو بالضبط المريض الذي لا يجوز أن تُفتح له متابعةُ بيع.
 */
/**
 * **نقلُ المتابعات الحيّة إلى فرعٍ آخر** — داخل معاملة المُستدعي.
 *
 * المتابعةُ بعد المعاينة **جزءٌ من العملية المفتوحة**: هي القرارُ التجاريُّ
 * المعلَّق على الجهاز. فحين تُنقَل مسؤوليةُ العملية (ترحيل ٠٨٠) تنتقل معها،
 * وإلّا بقي «بانتظار الحسم» في طابور الفرع القديم بينما الجهازُ يُصنَع في
 * الجديد — صفٌّ ظاهرٌ لمن لا يملكه.
 *
 * **والمنتهيةُ لا تُمَسّ أبداً**: `converted` و«لم يشترِ» وأخواتُها وقائعُ
 * تاريخية وقعت في فرعها — وشرطُ الحالة في `UPDATE` نفسِه، فمتابعةٌ حُسمت
 * بين القراءة والكتابة لا تُنقَل بأثرٍ رجعيّ.
 *
 * **وبحلقةٍ أو بلا حلقة سواء**: متابعةٌ وُلدت عن معاينةٍ بلا طلب جهاز
 * (`device_episode_id IS NULL`، §4.r) قرارٌ حيٌّ كغيرها.
 */
export async function moveLiveFollowupsToBranchTx(
  tx: { execute: (q: any) => Promise<any> },
  params: {
    patientId: number;
    branchId: number;
    /**
     * **متابعاتٌ بعينها** — حين ينتقل بعضُ عمليات المريض دون بعض، تنتقل
     * متابعةُ كلِّ عمليةٍ مع عمليتها هي. وغيابُه يُبقي السلوكَ القديم
     * بحرفه: كلُّ متابعةٍ حيّةٍ للمريض.
     */
    followupIds?: number[];
  },
): Promise<number[]> {
  const only = params.followupIds;
  //  مصفوفةٌ فارغةٌ صريحة = «لا شيء ينتقل» — لا تُقرأ «الكلّ» بصمت.
  if (only !== undefined && only.length === 0) return [];
  const scope = only === undefined
    ? sql``
    : sql` AND id IN (${sql.join(only.map((i) => sql`${i}`), sql`, `)})`;
  const r = await tx.execute(sql`
    UPDATE post_exam_followups
       SET branch_id = ${params.branchId}, updated_at = NOW()
     WHERE patient_id = ${params.patientId}
       AND status NOT IN (${sql.raw(TERMINAL_STATUS_SQL_LIST)})
       AND branch_id IS DISTINCT FROM ${params.branchId}${scope}
    RETURNING id
  `);
  return ((r.rows ?? []) as Record<string, any>[]).map((x) => Number(x.id));
}

export async function ensureFollowupForSignedExam(tx: any, params: {
  patientId: number;
  caseId: number | null;
  deviceEpisodeId: number | null;
  medicalExamId: number;
  branchId: number | null;
  serviceType: "prosthetic" | "medical_support";
  deviceCost: number | null;
  proposedExpertUserId?: number | null;
  actor: Actor;
}): Promise<number | null> {
  const { patientId, deviceEpisodeId, serviceType } = params;

  if (deviceEpisodeId !== null) {
    // الجهاز الذي دخل التصنيع أو سُلّم: القرار اتُّخذ، فلا متابعةَ قرار.
    const ep = await tx.execute(sql`
      SELECT status FROM patient_device_episodes WHERE id = ${deviceEpisodeId}
    `);
    const st = String((ep.rows ?? [])[0]?.status ?? "");
    if (st === "in_manufacturing" || st === "delivered" || st === "cancelled") return null;
  } else {
    // بلا حلقة: **أيُّ أمرِ بناءٍ في التاريخ** يجعلها معاينةً روتينية.
    const wo = await tx.execute(sql`
      SELECT 1 FROM prosthetic_work_orders
       WHERE patient_id = ${patientId} AND service_type = ${serviceType}
         AND COALESCE(purpose, 'initial_build') = 'initial_build'
       LIMIT 1
    `);
    if ((wo.rows ?? []).length > 0) return null;
  }

  const seedPrice = typeof params.deviceCost === "number" && params.deviceCost > 0
    ? params.deviceCost : 0;
  //  خبيرُ الطبيب المقترَح يُبذَر هنا — والاستعلامات تُبقيه أو تغيّره.
  const seedExpert = typeof params.proposedExpertUserId === "number"
    ? params.proposedExpertUserId : null;

  const ins = await tx.execute(sql`
    INSERT INTO post_exam_followups
      (patient_id, case_id, device_episode_id, medical_exam_id, branch_id,
       service_type, status, approved_price, price_source,
       selected_expert_user_id, created_by)
    VALUES (${patientId}, ${params.caseId}, ${deviceEpisodeId}, ${params.medicalExamId},
            ${params.branchId}, ${serviceType}, 'awaiting_patient_decision',
            ${seedPrice}, 'exam', ${seedExpert}, ${params.actor.userId})
    ON CONFLICT DO NOTHING
    RETURNING id
  `);
  const created = (ins.rows ?? [])[0];
  if (!created) return null; // متابعةٌ حيّةٌ قائمة — وهذا هو التفرّد يعمل.
  //  **«بانتظار الحسم»** (§4.by) — تنبيهُ الاستقبال: عوين المريضُ ويُسأل يشتري أم لا.
  await notifyAwaitingDecision(tx, { patientId, branchId: params.branchId ?? null, actorUserId: params.actor.userId ?? null });

  await appendEvent(tx, {
    followupId: Number(created.id), patientId, branchId: params.branchId,
    eventType: "followup_created", toStatus: "awaiting_patient_decision",
    payload: {
      serviceType, approvedPrice: seedPrice, medicalExamId: params.medicalExamId,
      proposedExpertUserId: seedExpert,
    },
    actor: params.actor,
  });
  return Number(created.id);
}

// ── القراءة ──────────────────────────────────────────────────────────────

export async function getFollowup(id: number): Promise<FollowupRow | null> {
  const r = await db.execute(sql`SELECT ${SELECT_COLS} FROM post_exam_followups WHERE id = ${id}`);
  const row = (r.rows ?? [])[0];
  return row ? toRow(row) : null;
}

/**
 * متابعاتُ مريضٍ واحد — للبطاقة في صفحة المريض. الحيّة أولاً.
 *
 * ومعها **لقطاتُ العرض**: طبيبُ المعاينة وتاريخُها واسمُ الخبير المختار.
 * تُقرأ هنا بـjoin واحد بدل ثلاثة طلبات من الواجهة — وأسماءٌ لا أرقام،
 * فالموظّف يقرأ «د. فلان» لا `#9864`.
 */
export async function getFollowupsForPatient(patientId: number): Promise<
  (FollowupRow & {
    examDoctorName: string | null;
    examSignedAt: string | null;
    examNotes: string | null;
    selectedExpertName: string | null;
    requestedItem: string | null;
    /** الأجزاءُ الإضافيّة في الطلب نفسِه (§4.ct). */
    extraComponents: string[];
    episodeServicePath: string | null;
    /** **أيُصنع شيءٌ عند الخبير؟** (§4.cu) — وإلّا فالبيعُ جاهزٌ بلا خبيرٍ ولا أمر. */
    needsExpert: boolean;
    /** لحظةُ بيعٍ جاهزٍ سُلِّم بلا أمر (ترحيل ١١٧). */
    soldReadyAt: string | null;
    /** أسطرُ السعر لكلّ جزء كما بِيع (ترحيل ١١٧). */
    saleLines: SaleLine[];
  })[]
> {
  const r = await db.execute(sql`
    SELECT f.id, f.patient_id, f.case_id, f.device_episode_id, f.medical_exam_id,
           f.branch_id, f.service_type, f.status, f.approved_price, f.price_source,
           f.selected_expert_user_id, f.next_follow_up_at, f.no_scheduled_follow_up,
           f.last_reason, f.last_note, f.last_contact_at, f.closed_reason,
           f.closed_at, f.converted_at, f.converted_work_order_id,
           f.purchase_interest_at, f.purchase_interest_by, f.purchase_interest_by_name,
           f.original_price, f.price_kind, f.price_owner, f.price_owner_user_id,
           f.price_owner_name, f.expert_owner, f.expert_owner_user_id, f.expert_owner_name,
           f.purchase_decision, f.purchase_decision_at, f.purchase_decision_owner,
           f.purchase_decision_user_id, f.purchase_decision_name, f.not_bought_reason_text,
           f.created_at, f.updated_at,
           e.doctor_name AS exam_doctor_name, e.signed_at AS exam_signed_at,
           e.notes AS exam_notes,
           u.display_name AS selected_expert_name,
           de.requested_item, de.extra_components, de.service_path AS episode_service_path,
           de.sold_ready_at, de.sale_lines,
           cl.actor_name AS closed_by_name, cl.created_at AS closed_event_at,
           cl.note AS closed_note
      FROM post_exam_followups f
      LEFT JOIN medical_exams e ON e.id = f.medical_exam_id
      LEFT JOIN system_users u ON u.id = f.selected_expert_user_id
      LEFT JOIN patient_device_episodes de ON de.id = f.device_episode_id
      --  مَن سجّل «لم يشترِ» ومتى وبأي ملاحظة — من دفتر الأحداث نفسه.
      --  ولا جدولَ ملاحظاتٍ ثانٍ: دفترُ الأحداث يحمل الفاعل والسبب
      --  والملاحظة والزمن منذ 053، وإنشاءُ ثانٍ يجعلهما ينحرفان.
      LEFT JOIN LATERAL (
        SELECT actor_name, created_at, note FROM post_exam_followup_events
         WHERE followup_id = f.id
           AND event_type IN ('closed_without_purchase', 'administrative_reversal')
         ORDER BY id DESC LIMIT 1
      ) cl ON TRUE
     WHERE f.patient_id = ${patientId}
     ORDER BY (f.status NOT IN (${sql.raw(TERMINAL_STATUS_SQL_LIST)})) DESC, f.id DESC
  `);
  return (r.rows ?? []).map((x: any) => ({
    ...toRow(x),
    examDoctorName: x.exam_doctor_name ?? null,
    examSignedAt: x.exam_signed_at ?? null,
    //  ══ **ملاحظاتُ الطبيب — سياقٌ للبائع، لا حقيقةٌ مالية** (تصحيحٌ
    //  2026-08-28) ═══════════════════════════════════════════════════════
    //  `e` هي معاينةُ **هذه المتابعة بعينها** (`f.medical_exam_id` — العلاقةُ
    //  القانونية الوحيدة)، لا «آخرُ معاينةٍ للمريض»: مريضٌ بجهازين له
    //  معاينتان، ولكلٍّ متابعتُه ونصُّها. **ولا تُقرأ لتُشتقّ منها قيمةٌ
    //  ماليةٌ أبداً** — نصٌّ يُعرَض كما كُتب، والبيعُ الفعليُّ من حقول
    //  `/complete-sale` الصريحة وحدها.
    examNotes: x.exam_notes ?? null,
    //  **القرارُ يبقى مقروءاً بعد الإغلاق**: مَن سجّله ومتى وبأي ملاحظة.
    //  والملاحظةُ لا تختفي — هي في الحدث وفي `last_note` معاً.
    closedByName: x.closed_by_name ?? null,
    closedEventAt: x.closed_event_at ?? null,
    closedNote: x.closed_note ?? null,
    //  حسابٌ حُذف يترك رقماً بلا اسم — فيظهر الرقم ويختار الموظّف من جديد.
    selectedExpertName: x.selected_expert_name ?? null,
    requestedItem: x.requested_item ?? null,
    extraComponents: normalizeExtraComponents(x.requested_item, x.extra_components),
    //  **مسارُ العملية** (ترحيل ٠٦٥) — هو ما يفرّق العمليةَ المبسّطة عن
    //  الموروثة، فتُقرأ الأفعالُ والأقفال منه لا من الحالة وحدها.
    episodeServicePath: x.episode_service_path ?? null,
    //  **بلا حلقة** (مسارٌ موروث لجهازٍ كامل) ⟵ خبيرٌ كما كان.
    needsExpert: x.device_episode_id === null || x.device_episode_id === undefined
      ? true : needsExpertOrder(x.service_type, x.requested_item, x.extra_components),
    soldReadyAt: x.sold_ready_at ? new Date(x.sold_ready_at).toISOString() : null,
    saleLines: storedSaleLines(x.sale_lines),
  }));
}

/**
 * **أيحتاج بيعُ هذه المتابعة خبيراً وأمرَ تصنيع؟** (§4.cu) — من حلقتها: قالبٌ أو غلافٌ إسفنجيّ أو جهازٌ كامل ⟵ نعم، وأجزاءٌ
 * جاهزةٌ كلُّها ⟵ لا. **وبلا حلقة** (مسارٌ موروث يفتح عند البيع جهازاً كاملاً) ⟵ نعم.
 */
async function followupNeedsExpert(
  h: { execute: (q: any) => Promise<any> },
  f: { deviceEpisodeId: number | null; serviceType: string },
): Promise<boolean> {
  if (f.deviceEpisodeId === null || f.deviceEpisodeId === undefined) return true;
  const r = await h.execute(sql`
    SELECT requested_item, extra_components FROM patient_device_episodes WHERE id = ${f.deviceEpisodeId}
  `);
  const row = (r.rows ?? [])[0] as any;
  if (!row) return true;
  return needsExpertOrder(f.serviceType, row.requested_item, row.extra_components);
}

export async function getEvents(followupId: number): Promise<any[]> {
  const r = await db.execute(sql`
    SELECT id, event_type, from_status, to_status, reason, note, payload,
           actor_user_id, actor_name, created_at
      FROM post_exam_followup_events
     WHERE followup_id = ${followupId}
     ORDER BY id DESC
  `);
  return (r.rows ?? []).map((e: any) => ({
    id: Number(e.id), eventType: e.event_type, fromStatus: e.from_status,
    toStatus: e.to_status, reason: e.reason, note: e.note, payload: e.payload,
    actorUserId: e.actor_user_id === null ? null : Number(e.actor_user_id),
    actorName: e.actor_name, createdAt: e.created_at,
  }));
}

export async function getPriceRequests(followupId: number): Promise<any[]> {
  const r = await db.execute(sql`
    SELECT id, current_price, proposed_price, reason, note, status,
           requested_by, requested_by_name, requested_at,
           decided_by, decided_by_name, decided_at, decision_note
      FROM price_change_requests WHERE followup_id = ${followupId} ORDER BY id DESC
  `);
  return (r.rows ?? []).map((p: any) => ({
    id: Number(p.id), currentPrice: Number(p.current_price),
    proposedPrice: Number(p.proposed_price), reason: p.reason, note: p.note,
    status: p.status, requestedBy: p.requested_by === null ? null : Number(p.requested_by),
    requestedByName: p.requested_by_name, requestedAt: p.requested_at,
    decidedBy: p.decided_by === null ? null : Number(p.decided_by),
    decidedByName: p.decided_by_name, decidedAt: p.decided_at, decisionNote: p.decision_note,
  }));
}

/**
 * طلبُ سعرٍ بمعرّفه، ومعه فرعُ متابعته — **لفحص النطاق قبل أي كتابة**.
 *
 * الفرع يُقرأ من المتابعة لا من الطلب: طلبٌ من فرعٍ آخر يُردّ ولو ورد في
 * عنوانٍ صحيح.
 */
export async function getPriceRequestById(id: number): Promise<{
  id: number; followupId: number; branchId: number | null;
  currentPrice: number; proposedPrice: number; status: string;
} | null> {
  const r = await db.execute(sql`
    SELECT r.id, r.followup_id, r.current_price, r.proposed_price, r.status,
           f.branch_id
      FROM price_change_requests r
      JOIN post_exam_followups f ON f.id = r.followup_id
     WHERE r.id = ${id}
  `);
  const row = (r.rows ?? [])[0];
  if (!row) return null;
  return {
    id: Number(row.id), followupId: Number(row.followup_id),
    branchId: row.branch_id === null ? null : Number(row.branch_id),
    currentPrice: Number(row.current_price), proposedPrice: Number(row.proposed_price),
    status: String(row.status),
  };
}

/**
 * السعرُ المعتمد تجارياً لجهازٍ بعينه — أو `null` إن لا متابعةَ حيّة له.
 *
 * هذه هي النقطة التي تجعل الاعتماد **ذا أثر**: «تخصيص» يقرأ منها فيحجز
 * السعر المعتمد لا سعر المعاينة الأصلي. وبدونها كان اعتماد الطبيب لتخفيضٍ
 * حبراً على ورق يتجاوزه أول حفظِ تخصيص.
 */
export async function approvedPriceFor(params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  deviceEpisodeId: number | null;
}): Promise<number | null> {
  const r = await db.execute(sql`
    SELECT approved_price, price_source FROM post_exam_followups
     WHERE patient_id = ${params.patientId}
       AND service_type = ${params.serviceType}
       AND status NOT IN (${sql.raw(TERMINAL_STATUS_SQL_LIST)})
       AND (${params.deviceEpisodeId}::int IS NULL
            OR device_episode_id = ${params.deviceEpisodeId}::int)
     ORDER BY id DESC LIMIT 1
  `);
  const row = (r.rows ?? [])[0];
  if (!row) return null;
  const price = Number(row.approved_price ?? 0);
  return price > 0 ? price : null;
}

/** هل لهذا الجهاز متابعةٌ حيّة — أي أن طبقة الاعتماد تحكمه. */
export async function hasActiveFollowup(params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
}, tx?: any): Promise<boolean> {
  //  `tx` اختياريّ (§4.hh التكملة ٣): حارسُ قلم التكلفة يُقرأ داخل معاملة الكتابة وأقفالها.
  const r = await (tx ?? db).execute(sql`
    SELECT 1 FROM post_exam_followups
     WHERE patient_id = ${params.patientId} AND service_type = ${params.serviceType}
       AND status NOT IN (${sql.raw(TERMINAL_STATUS_SQL_LIST)})
     LIMIT 1
  `);
  return (r.rows ?? []).length > 0;
}

/**
 * هل تحكم طبقةُ الاعتماد **محاولةَ الشراء الجارية** لهذا الجهاز؟
 *
 * ══ لماذا ليست `hasActiveFollowup` ═════════════════════════════════════
 * تلك تسأل «هل ثمّة مفاوضةٌ حيّة» — وهو السؤال الصحيح لحماية السعر. أمّا
 * هنا فالسؤال «هل يجوز بدء بناءٍ من نقطةٍ قديمة»، وجوابُه يختلف في حالةٍ
 * واحدة حاسمة: **`closed_without_purchase`**.
 *
 * إغلاقٌ بلا شراء يعني أن المريض **لم يشترِ**. فاعتبارُه «غير حيّ» كان
 * يفتح النقطتين القديمتين من جديد: يغلق الموظّف الملفّ ثم يبدأ بناءً
 * مباشرةً بلا موافقة مريضٍ ولا اعتماد طبيب — أي أن الإغلاق نفسه يصير
 * مفتاح التجاوز. والعودة الصحيحة: إعادةُ فتحٍ ⟶ قبول ⟶ اعتماد.
 *
 * و`converted` وحدها لا تحكم: ذلك الجهاز مرّ بالمسار الرسمي فعلاً وانتهى.
 *
 * ══ ولماذا ليست «أيُّ متابعةٍ تاريخية تمنع للأبد» ═══════════════════════
 * تلك قاعدةٌ ساذجة تحبس المريض إلى الأبد: مَن أُغلق ملفّه سنة ٢٠٢٤ لا يجوز
 * أن يُمنع جهازُه المستقلّ سنة ٢٠٢٦. فالحكم **لمحاولة الشراء الجارية
 * وحدها**:
 *   • جهازٌ حيٌّ له حلقة ⟶ تحكمه متابعةُ **تلك الحلقة** لا غير.
 *   • ولا حلقة ⟶ تحكمه **أحدثُ متابعةٍ بلا حلقة** لهذا الخيط.
 * فمريضٌ أُغلق ملفّه القديم ثم فتح الاستعلامات له حلقةَ جهازٍ جديد يخرج من
 * حكم القديمة فوراً — والحلقة نفسها هي إعلانُ المحاولة الجديدة.
 *
 * ومريضٌ **بلا متابعةٍ قطّ** لا تحكمه هذه الطبقة أصلاً: يمرّ بمساره القديم
 * حرفاً بحرف.
 */
export async function purchaseGovernedByFollowup(params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  /** الحلقة الحيّة إن وُجدت — يحلّها المُستدعي، ولا تُقرأ من العميل. */
  deviceEpisodeId: number | null;
}): Promise<{ governed: boolean; status: string | null }> {
  const r = params.deviceEpisodeId !== null
    ? await db.execute(sql`
        SELECT status FROM post_exam_followups
         WHERE patient_id = ${params.patientId}
           AND device_episode_id = ${params.deviceEpisodeId}
         ORDER BY id DESC LIMIT 1
      `)
    : await db.execute(sql`
        SELECT status FROM post_exam_followups
         WHERE patient_id = ${params.patientId}
           AND service_type = ${params.serviceType}
           AND device_episode_id IS NULL
         ORDER BY id DESC LIMIT 1
      `);
  const row = (r.rows ?? [])[0];
  if (!row) return { governed: false, status: null };
  const status = String(row.status);
  return { governed: status !== "converted", status };
}

// ── تصحيحُ الطبيب لسعره الأصلي ───────────────────────────────────────────

/**
 * **هل يجوز للطبيب أن يصحّح كلفة جهازه؟ وهل يتبعه السعرُ التجاري؟**
 *
 * ══ الواقعةُ التي بُنيت لها (لاحظها المالك على الإنتاج) ═══════════════════
 * كتب الطبيبُ ٦,٠٠٠,٠٠٠ ثم تبيّن أن الصحيح ٦,٥٠٠,٠٠٠. فتح «تعديل» على
 * معاينته وصحّحها — **ولم يتغيّر سعرُ المتابعة**. فاضطرّ المالك إلى
 * «تحديد السعر النهائي» ليصلح خطأً إملائياً في رقم.
 *
 * وهذا **خلطٌ مفهوميّ**: «تحديد السعر النهائي» قرارٌ تجاريّ لمدير الفرع —
 * «نبيعه لهذا المريض بكذا». وتصحيحُ الطبيبِ رقمَه قبل البيع ليس قراراً
 * تجارياً بل **تصحيحُ ما أراد قولَه أصلاً**.
 *
 * ══ والبيعُ وحدَه لم يعد يجمّد الرقم (تصحيحُ ٢٠٢٦-٠٨-٢٢) ═════════════════
 * الواقعةُ الثانية: وقّع الطبيبُ ١,٧٠٠,٠٠٠ وهو يقصد ١,٧٥٠,٠٠٠، فاشترى
 * المريضُ وبدأ التصنيع — ثمّ اكتُشف الخطأ. والقاعدةُ القديمة «بِيع ⟶
 * مجمَّد» كانت تقفل البابَ الصحيح وتترك المالكَ يصلح رقماً من شاشة تعديل
 * المريض العامّة، فيتحرّك مجموعُ المريض وحدَه ويبقى سعرُ المتابعة وسعرُ
 * الحلقة على الخطأ. **إخفاءُ البابِ لا يمنع التصحيح — يمنع أن يكون نظيفاً.**
 *
 * فالسؤالُ ليس «أبِيع أم لا» بل **«ممّن يأتي الرقمُ القائم؟»**:
 *   - `price_source = 'exam'` ⟶ الرقمُ ما زال رقمَ الطبيب، فتصحيحُه تصحيحُ
 *     مصدرِه — ويُنزَل على الحلقة والكلفة والمجموع والدفتر **بمعاملةٍ واحدة**.
 *   - `manager_set` / `discount_applied` / `approved_change` ⟶ **قرارٌ
 *     تجاريٌّ صريح** حلّ محلَّ رقم الطبيب. تُصحَّح المعاينةُ ولا يُمَسّ.
 *
 * ══ والشروطُ التي تُفحَص، كلٌّ منها يحمي شيئاً مختلفاً ═══════════════════
 *   ① **لا طلبَ خصمٍ معلَّق** على **هذا الجهاز بعينه**: الطلبُ محسوبٌ على
 *     الأصلي القديم، وتحريكُه تحته يغيّر ما سيوقّع عليه المعتمِد. **يُردّ.**
 *   ② **السعرُ ما زال أصلُه المعاينة** — وإلّا فالقرارُ التجاريّ سيّدُ نفسه،
 *     قبل البيع وبعده سواء. **وهذا الفحصُ يسبق فحصَ البيع** كي يقرأ الطبيبُ
 *     سببَه الحقيقيّ بدل أن يُخفيه «تم اعتماد البيع» خلفه.
 *   ③ **وبعد البيع تلزم حلقةُ جهازٍ يمكن تصحيحُها**: بلا `device_episode_id`
 *     لا هويّةَ للجهاز الذي يُصحَّح سعرُه — والمسارُ القديم (بلا حلقة) يبقى
 *     مجمَّداً بصدق، لأنه لا يملك أين يُنزِل الفرق.
 *
 * والنتائجُ ثلاثةُ أصناف: `sync` و`sync_after_sale` **تُنزلان** التصحيح ·
 * `keep_commercial` و`frozen` و`no_followup` **تُبقيان** السعرَ التجاري
 * ويمضي التصحيحُ على المعاينة وحدها · و`blocked` **تردّ**.
 */
export type ExamPriceVerdict =
  | { kind: "sync"; followupId: number; previousPrice: number }
  /**
   * بِيع الجهازُ وما زال سعرُه سعرَ المعاينة — يُصحَّح ويُنزَل على المال
   * كلِّه ذرّياً. ويحمل هويّةَ الحلقة كي لا يُبحَث عنها ثانيةً بـ(مريض+قسم).
   */
  | {
    kind: "sync_after_sale"; followupId: number; previousPrice: number;
    deviceEpisodeId: number; episodeStatus: string;
  }
  | { kind: "no_followup" }
  | { kind: "keep_commercial"; reason: string }
  | { kind: "frozen"; reason: string }
  | { kind: "blocked"; reason: string };

/** قائمةُ مراجعَ مُعلَّمةً — لا مصفوفةً يبنيها المحرّك سجلّاً لا نصّاً. */
const refList = (refs: string[]) => sql.join(refs.map((r) => sql`${r}`), sql`, `);

/** مراجعُ الجهاز من صفٍّ خام — نفسُ القاعدة المشتركة، بلا تحويلٍ كامل. */
function refsForRow(row: any): string[] {
  return deviceDiscountRefs({
    followupId: Number(row.id),
    deviceEpisodeId: row.device_episode_id === null || row.device_episode_id === undefined
      ? null : Number(row.device_episode_id),
    serviceType: String(row.service_type),
  });
}

/**
 * متابعةُ هذه المعاينة بعينها — **بأقوى هويّةٍ متاحة، بهذا الترتيب**:
 *
 *   ① `medical_exam_id` — الرابطُ الذي كتبه التوقيعُ نفسُه. لا شيءَ أقوى.
 *   ② `device_episode_id` — الجهازُ بعينه حين تُعرف هويّتُه.
 *   ③ (مريض + خدمة + بلا حلقة) — مخرجُ القديم الآمن، وهو الأضعف.
 *
 * ══ ولماذا صار الأول أوّلاً (بعد واقعة WB-02243) ═══════════════════════
 * المعاينةُ المختومة قد لا تحمل `device_episode_id` — والختمُ (٠٢٨) يمنع
 * فتحَها لملء هويّةٍ إدارية، ولا يجوز أن يُفتح لأجل ذلك. فحين تُصلَح
 * المتابعةُ بحلقة (ترحيلُ الإصلاح، أو المسارُ الحيّ)، تصير المعاينةُ
 * القديمة بلا حلقةٍ **عاجزةً عن إيجاد متابعتها** بالمسار ②، وتسقط إلى ③
 * الذي يشترط `device_episode_id IS NULL` فلا يجدها كذلك.
 *
 * والرابطُ `medical_exam_id` يعبر ذلك كلَّه: **معاينةٌ تجد متابعتَها ولو
 * لم تعرف جهازَها قطّ.**
 *
 * **ولا يُختار «آخرُ متابعةٍ للمريض والخدمة» ما دام الرابطُ الدقيق موجوداً**
 * — العائدُ يملك أكثر من جهاز، وأخذُ الأحدث يصيب غيرَ المقصود.
 */
async function followupForExamPrice(params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  deviceEpisodeId: number | null;
  medicalExamId?: number | null;
}): Promise<any> {
  const COLS = sql`id, status, approved_price, price_source, converted_work_order_id,
                   device_episode_id, service_type`;
  if (params.medicalExamId !== null && params.medicalExamId !== undefined) {
    const exact = await db.execute(sql`
      SELECT ${COLS} FROM post_exam_followups
       WHERE patient_id = ${params.patientId}
         AND medical_exam_id = ${params.medicalExamId}
       ORDER BY id DESC LIMIT 1
    `);
    const hit = (exact.rows ?? [])[0];
    if (hit) return hit;
  }
  if (params.deviceEpisodeId !== null) {
    const byEpisode = await db.execute(sql`
      SELECT ${COLS} FROM post_exam_followups
       WHERE patient_id = ${params.patientId}
         AND device_episode_id = ${params.deviceEpisodeId}
       ORDER BY id DESC LIMIT 1
    `);
    return (byEpisode.rows ?? [])[0];
  }
  const legacy = await db.execute(sql`
    SELECT ${COLS} FROM post_exam_followups
     WHERE patient_id = ${params.patientId}
       AND service_type = ${params.serviceType}
       AND device_episode_id IS NULL
     ORDER BY id DESC LIMIT 1
  `);
  return (legacy.rows ?? [])[0];
}

export async function classifyExamPriceChange(params: {
  patientId: number;
  serviceType: "prosthetic" | "medical_support";
  deviceEpisodeId: number | null;
  /** الرابطُ الأقوى — يُمرَّر دائماً من نقطة تعديل المعاينة. */
  medicalExamId?: number | null;
}): Promise<ExamPriceVerdict> {
  const row = await followupForExamPrice(params) as any;
  //  لا متابعة: معاينةٌ روتينية أو ملفٌّ قديم — لا شيء يُزامَن، ولا شيء
  //  يُمنَع. التصحيحُ يمضي على المعاينة وحدها.
  if (!row) return { kind: "no_followup" };

  // ④ **الطلبُ المعلَّق يردّ** — وهو الفحصُ الأسبق لأنه الوحيد الذي يمنع.
  //
  //  **ومرجعُ الجهاز بعينه لا المريضَ كلَّه**: العائدُ يملك أكثر من جهاز،
  //  وخصمٌ معلَّقٌ على طرفِه الأول لا علاقةَ له بتصحيح سعر الثاني. وكان
  //  الفحصُ بـ(مريض + قسم) يجمّد الجهاز الثاني بسبب الأول.
  const pend = await db.execute(sql`
    SELECT id FROM service_discount_requests
     WHERE patient_id = ${params.patientId}
       AND department = ${params.serviceType}
       AND status = 'pending'
       AND context_ref IN (${refList(refsForRow(row))})
     LIMIT 1
  `);
  if ((pend.rows ?? []).length > 0) {
    return {
      kind: "blocked",
      reason: "يوجد طلب خصم بانتظار الاعتماد محسوبٌ على السعر السابق —"
        + " احسم الطلب (اعتماداً أو رفضاً أو إلغاءً) ثم صحّح السعر."
        + " ويمكنك تعديل بقية المعاينة الآن بلا تغيير السعر.",
    };
  }

  // ② خصمٌ اعتُمد، أو قرارٌ تجاريٌّ صريح حلّ محلّ سعر المعاينة.
  //
  //  **وهذا يسبق فحصَ البيع عمداً**: القرارُ التجاريُّ سيّدُ نفسه قبل البيع
  //  وبعده سواء، وترتيبُه بعد البيع كان يُخفيه خلف «تم اعتماد البيع» —
  //  فيقرأ الطبيبُ سبباً غيرَ سببه ويظنّ أن البيعَ هو المانع.
  const source = String(row.price_source ?? "exam");
  if (source !== "exam") {
    //  **والعبارةُ تقول ما وقع وما لم يقع**: المستخدم يجب ألّا يظنّ أن
    //  السعرَ التجاري تحرّك وهو لم يتحرّك.
    return {
      kind: "keep_commercial",
      reason: "تم تصحيح سعر المعاينة، لكن السعر التجاري المعتمد بقي كما هو"
        + " لأنه عُدّل بقرار تجاري مستقل."
        + (source === "discount_applied" ? " (السعر الحالي خصمٌ معتمَد)" : ""),
    };
  }

  // ③ بِيع الجهازُ وسعرُه ما زال سعرَ المعاينة ⟶ **يُصحَّح ويُنزَل**.
  if (String(row.status) === "converted" || row.converted_work_order_id !== null) {
    //  **وهويّةُ الجهاز شرطٌ لا تحسين**: الفرقُ يُنزَل على حلقةٍ بعينها
    //  (§٥)، فبلا حلقةٍ لا مكانَ نظيفاً له. والمسارُ القديم يبقى مجمَّداً
    //  بصدق بدل أن يُخمَّن له جهازٌ بـ(مريض + قسم) فيُصاب غيرُ المقصود.
    const episodeId = row.device_episode_id === null || row.device_episode_id === undefined
      ? null : Number(row.device_episode_id);
    if (episodeId === null) {
      return {
        kind: "frozen",
        reason: "تم اعتماد البيع على مسار قديم بلا هويّة جهاز —"
          + " تصحيح السعر هنا لا يعرف أين يُنزل الفرق. راجع الإدارة.",
      };
    }
    const ep = await db.execute(sql`
      SELECT status FROM patient_device_episodes WHERE id = ${episodeId} LIMIT 1
    `);
    const st = (ep.rows ?? [])[0]?.status;
    const status = st === null || st === undefined ? null : String(st);
    //  والحلقةُ يجب أن تكون فعلاً في التصنيع أو مسلَّمة: `converted` مع
    //  حلقةٍ ملغاة أو تنتظر الفحص حالٌ غيرُ متّسقة، والتخمينُ فيها أسوأ
    //  من الردّ. ولا تُلمَس حالةُ الحلقة هنا ولا هناك — الغرضُ سعرُها.
    if (status !== "in_manufacturing" && status !== "delivered") {
      return {
        kind: "frozen",
        reason: "حالة طلب الجهاز لا تسمح بتصحيح السعر الآن —"
          + " حدّث الصفحة، وإن تكرّر فراجع الإدارة.",
      };
    }
    return {
      kind: "sync_after_sale", followupId: Number(row.id),
      previousPrice: Number(row.approved_price ?? 0),
      deviceEpisodeId: episodeId, episodeStatus: status,
    };
  }

  return {
    kind: "sync", followupId: Number(row.id),
    previousPrice: Number(row.approved_price ?? 0),
  };
}

/**
 * **يُنزل تصحيحَ الطبيب على السعر التجاري** — بحدثٍ يقرأه الجميع.
 *
 * ══ يُنادى **داخل معاملة تنقيح المعاينة نفسها** ═══════════════════════
 * كان يُنادى بعدها: تُحفَظ النسخةُ الجديدة أوّلاً، ثم يُحاوَل التزامن. وسقوطُ
 * الثانية كان يترك النظام في حالٍ لا يجوز أن توجد — معاينةٌ تقول ٦,٥٠٠,٠٠٠
 * ومتابعةٌ تقول ٦,٠٠٠,٠٠٠، والاستعلاماتُ تقبض على الثانية. فصارتا معاملةً
 * واحدة: تنجحان معاً أو تسقطان معاً، ويبقى الرقمُ القديم في الاثنين.
 *
 * ══ ويُعيد فحصَ الشروط **تحت القفل** ═══════════════════════════════════
 * التصنيفُ (`classifyExamPriceChange`) لقطةٌ بلا قفل، وبينها وبين الكتابة
 * قد يعتمد أحدٌ خصماً أو يؤكّد شراءً أو **يطبَّق خصمٌ فوريّ محسوبٌ على
 * الرقم القديم**. والقفلُ على صفّ المتابعة هو نقطةُ التسلسل التي يشترك
 * فيها البابان: `applyDiscountImmediately` (تصحيحٌ تشغيليّ ٢٠٢٦-٠٨-٢٨ —
 * كانت `requestDiscount`) يأخذه أيضاً قبل أن يكتب صفَّه.
 *
 * **ويُرمى ولا يُرجَع `null`**: النداءُ داخل معاملةٍ تحمل تنقيحَ المعاينة،
 * فالرميُ وحده يُرجِعها — و«لم أفعل شيئاً» بصمتٍ كان يترك النسخةَ محفوظة.
 */
export async function applyExamPriceCorrection(params: {
  followupId: number; newPrice: number; actor: Actor; tx?: any;
}): Promise<FollowupRow> {
  const price = Number(params.newPrice);
  if (!Number.isInteger(price) || price <= 0) {
    throw new FollowupError("كلفة الجهاز يجب أن تكون مبلغاً موجباً بالدينار الصحيح", 400);
  }
  const DRIFT = "تغيّرت حالة الملفّ التجاري أثناء الحفظ — لم يُعدَّل شيء. حدّث الصفحة وأعد المحاولة.";
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, PRICEABLE);
    //  **الشروطُ تُعاد تحت القفل**: التصنيفُ لقطةٌ قد تشيخ.
    if (cur.priceSource !== "exam" || cur.convertedWorkOrderId !== null) {
      throw new FollowupError(DRIFT, 409);
    }
    if (cur.approvedPrice === price) throw new FollowupError(DRIFT, 409);
    //  **وطلبُ الخصم المعلَّق يُفحَص هنا** لا في التصنيف وحده: هو الطرفُ
    //  الآخر من السباق، وقد وُلد بعد التصنيف وقبل هذا السطر. وتحريكُ
    //  الأصلِ تحته يجعل خصماً معتمَداً يُحسَب على رقمٍ لم يعد قائماً.
    //  **وبمرجع هذه المتابعة وحدها** — لا بكلّ طلبات المريض: العائدُ يملك
    //  أكثر من جهاز، والخصمُ على أحدهما لا يمسّ الآخر.
    const pend = await tx.execute(sql`
      SELECT id FROM service_discount_requests
       WHERE patient_id = ${cur.patientId}
         AND department = ${cur.serviceType}
         AND status = 'pending'
         AND context_ref IN (${refList(deviceDiscountRefs({
           followupId: cur.id, deviceEpisodeId: cur.deviceEpisodeId,
           serviceType: cur.serviceType,
         }))})
       LIMIT 1
    `);
    if ((pend.rows ?? []).length > 0) {
      throw new FollowupError(
        "فُتح طلب خصم على السعر السابق أثناء الحفظ — لم يُعدَّل شيء."
        + " احسم الطلب ثم صحّح السعر.", 409,
      );
    }
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET approved_price = ${price}, updated_at = NOW()
       WHERE id = ${cur.id} AND status = ${cur.status}
         AND price_source = 'exam' AND converted_work_order_id IS NULL
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(DRIFT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      //  **نوعٌ خاصٌّ به لا `commercial_price_set`**: ذاك قرارُ مديرٍ
      //  تجاريّ، وهذا تصحيحُ طبيبٍ لرقمه. وخلطُهما كان سيجعل التقرير يقرأ
      //  تصحيحاً إملائياً قراراً تجارياً.
      eventType: "exam_price_corrected",
      fromStatus: cur.status, toStatus: cur.status,
      payload: {
        previousPrice: cur.approvedPrice, finalPrice: price,
        previousPriceSource: cur.priceSource,
        setByUserId: params.actor.userId, setByName: params.actor.userName,
      },
      actor: params.actor,
    });
    return toRow(row);
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **تصحيحُ سعر جهازٍ بِيع فعلاً — بمعاملةٍ واحدة تشمل المالَ كلَّه.**
 *
 * ══ الواقعة ═════════════════════════════════════════════════════════════
 * وقّع الطبيبُ ١,٧٠٠,٠٠٠ وهو يقصد ١,٧٥٠,٠٠٠. اشترى المريضُ وبدأ التصنيع،
 * ثمّ اكتُشف الخطأ. والبابُ الصحيح كان مقفلاً، فصُحّح الرقمُ من شاشة تعديل
 * المريض العامّة: تحرّك `patients.total_cost` وحدَه، وبقيت المتابعةُ
 * والحلقةُ وكلفةُ الخيط على الرقم الخطأ. **بابٌ مقفلٌ لا يمنع التصحيح —
 * يمنع أن يقع في مكانٍ واحد.**
 *
 * ══ ستّةُ مواضعَ تتحرّك معاً أو لا يتحرّك شيء ════════════════════════════
 * المتابعة · الحلقة · كلفةُ الخيط · مجموعُ المريض · قيدُ الدفتر · الحدث.
 * والمعاينةُ وتدقيقُها من المُستدعي **داخل المعاملة نفسها** — فالسبعةُ
 * ذرّةٌ واحدة. وسقوطُ أيّها يُرجِع الجميعَ إلى الرقم القديم المتّسق.
 *
 * ══ والفروقُ تُضاف ولا تُكتب فوق ═══════════════════════════════════════
 * `patient_cases.cost` تراكمُ الخيط كلِّه و`patients.total_cost` تراكمُ
 * الملفّ كلِّه: كتابةُ سعر الجهاز عليهما تبتلع كلَّ ما قبله. فيُحسب الفرقُ
 * ويُضاف — وهو مبدأُ `assignManufacturing` نفسُه، مُعاداً استعمالُه لا
 * منسوخاً: تلك تبيع، وهذه تصحّح رقماً مباعاً.
 *
 * ══ ولا يُخمَّن اتّساقُ ما لم نكتبه نحن ═════════════════════════════════
 * الشرطُ الوحيد هو **تطابقُ سعر المتابعة وسعر الحلقة** — وهما رقمان
 * يكتبهما مسارُ البيع نفسه في معاملةٍ واحدة، فاختلافُهما خللٌ تاريخيّ
 * يُردّ ليراه إنسان. أمّا `total_cost` فلا يُقارَن بشيء: المالكُ صحّح ملفّاتٍ
 * يدوياً من الشاشة العامّة، ومريضٌ صحيحُ الحلقة لا يجوز أن يُمنَع لأن
 * مجموعَه لا يطابق فرضاً. **يُضاف الفرقُ ولا يُدّعى علمٌ بالماضي.**
 */
export async function applyExamPriceCorrectionAfterSale(params: {
  followupId: number;
  /** المعاينةُ التي يُصحَّح سعرُها — تُطابَق بالهويّة تحت القفل. */
  medicalExamId: number;
  examDeviceEpisodeId: number | null;
  newPrice: number;
  /** إلزاميٌّ: تصحيحُ مالٍ بعد البيع لا يقع بلا سببٍ مكتوب. */
  reason: string;
  actor: Actor;
  tx: any;
}): Promise<{ followup: FollowupRow; delta: number; deviceEpisodeId: number }> {
  const price = Number(params.newPrice);
  if (!Number.isInteger(price) || price <= 0) {
    throw new FollowupError("كلفة الجهاز يجب أن تكون مبلغاً موجباً بالدينار الصحيح", 400);
  }
  const reason = (params.reason ?? "").trim();
  if (reason.length === 0) {
    throw new FollowupError(
      "تصحيح سعر جهاز بعد البيع يتطلّب سبباً مكتوباً — اكتب سبب التصحيح ثم أعد المحاولة", 400,
    );
  }
  const DRIFT = "تغيّرت حالة الملفّ التجاري أثناء الحفظ — لم يُعدَّل شيء. حدّث الصفحة وأعد المحاولة.";
  const tx = params.tx;
  const {
    lockEpisodeForPriceCorrection, correctEpisodeAgreedCost, PRICE_CORRECTABLE_STATUSES,
  } = await import("../device_episodes/store");

  // ① المتابعةُ تُقفَل **بلا شرط حالة**: البيعُ هو الحالُ المقصود هنا،
  //    و`PRICEABLE` تستثنيه عمداً لأنها للتسعير قبل البيع.
  const r = await tx.execute(sql`
    SELECT ${SELECT_COLS} FROM post_exam_followups WHERE id = ${params.followupId} FOR UPDATE
  `);
  const curRow = (r.rows ?? [])[0];
  if (!curRow) throw new FollowupError("المتابعة غير موجودة", 404);
  const cur = toRow(curRow);

  // ② **وأنها متابعةُ هذه المعاينة بعينها** — لا أوّلُ متابعةٍ للمريض.
  const belongs = (cur.medicalExamId !== null && cur.medicalExamId === params.medicalExamId)
    || (params.examDeviceEpisodeId !== null && cur.deviceEpisodeId === params.examDeviceEpisodeId);
  if (!belongs) throw new FollowupError(DRIFT, 409);

  // ③ الشروطُ تُعاد **تحت القفل**: التصنيفُ لقطةٌ قد تشيخ.
  if (cur.priceSource !== "exam") throw new FollowupError(DRIFT, 409);
  const sold = cur.status === "converted" || cur.convertedWorkOrderId !== null;
  if (!sold) throw new FollowupError(DRIFT, 409);
  if (cur.deviceEpisodeId === null) throw new FollowupError(DRIFT, 409);
  if (cur.approvedPrice === price) throw new FollowupError(DRIFT, 409);

  // ④ الحلقةُ تُقفَل ويُتحقَّق انتماؤها — مريضاً وخيطاً وحالة.
  const ep = await lockEpisodeForPriceCorrection(tx, cur.deviceEpisodeId);
  if (!ep) throw new FollowupError(DRIFT, 409);
  if (ep.patientId !== cur.patientId || (cur.caseId !== null && ep.caseId !== cur.caseId)) {
    throw new FollowupError(DRIFT, 409);
  }
  if (!(PRICE_CORRECTABLE_STATUSES as readonly string[]).includes(ep.status)) {
    throw new FollowupError(DRIFT, 409);
  }

  // ⑤ **ولا يُصحَّح ملفٌّ رقماه مختلفان أصلاً**: المتابعةُ والحلقةُ يكتبهما
  //    مسارُ البيع في معاملةٍ واحدة، فاختلافُهما خللٌ سابق. وإضافةُ فرقٍ
  //    فوق خللٍ تُنتج رقماً ثالثاً لا يفسّره أحد.
  if (ep.agreedCost !== cur.approvedPrice) {
    throw new FollowupError(
      "سعر المتابعة وسعر طلب الجهاز غير متطابقين في هذا الملفّ"
      + ` (${cur.approvedPrice.toLocaleString("en-US")} مقابل ${ep.agreedCost.toLocaleString("en-US")} د.ع)`
      + " — يحتاج مراجعة إدارية قبل التصحيح.", 409,
    );
  }

  // ⑥ وطلبُ الخصم المعلَّق **بمرجع هذا الجهاز وحده** — الطرفُ الآخر من
  //    السباق: قد وُلد بعد التصنيف وقبل هذا السطر.
  const pend = await tx.execute(sql`
    SELECT id FROM service_discount_requests
     WHERE patient_id = ${cur.patientId}
       AND department = ${cur.serviceType}
       AND status = 'pending'
       AND context_ref IN (${refList(deviceDiscountRefs({
         followupId: cur.id, deviceEpisodeId: cur.deviceEpisodeId,
         serviceType: cur.serviceType,
       }))})
     LIMIT 1
  `);
  if ((pend.rows ?? []).length > 0) {
    throw new FollowupError(
      "فُتح طلب خصم على السعر السابق أثناء الحفظ — لم يُعدَّل شيء."
      + " احسم الطلب ثم صحّح السعر.", 409,
    );
  }

  const delta = price - cur.approvedPrice;

  // ⑦ المتابعة — بشرطٍ في `WHERE` يمنع الكتابةَ فوق تغيّرٍ متزامن.
  const upd = await tx.execute(sql`
    UPDATE post_exam_followups
       SET approved_price = ${price}, updated_at = NOW()
     WHERE id = ${cur.id} AND status = ${cur.status}
       AND price_source = 'exam' AND approved_price = ${cur.approvedPrice}
    RETURNING ${SELECT_COLS}
  `);
  const row = (upd.rows ?? [])[0];
  if (!row) throw new FollowupError(DRIFT, 409);

  // ⑧ الحلقة — سعرُها وحدَه. **ولا حالةَ تُلمَس**: جهازٌ سُلِّم يبقى مسلَّماً.
  const moved = await correctEpisodeAgreedCost(tx, {
    episodeId: ep.id, agreedCost: price, expectStatus: ep.status,
  });
  if (!moved) throw new FollowupError(DRIFT, 409);

  // ⑨ كلفةُ الخيط ومجموعُ المريض — **زيادةٌ ذرّية في القاعدة** لا كتابةُ
  //    قيمةٍ قُرئت سلفاً: خيطان يتحرّكان معاً لا يمحو أحدُهما الآخر.
  if (delta !== 0) {
    if (cur.caseId !== null) {
      await tx.execute(sql`
        UPDATE patient_cases
           SET cost = GREATEST(0, COALESCE(cost, 0) + ${delta}),
               cost_source = 'manual', updated_at = NOW()
         WHERE id = ${cur.caseId}
      `);
    }
    await tx.execute(sql`
      UPDATE patients
         SET total_cost = GREATEST(0, COALESCE(total_cost, 0) + ${delta})
       WHERE id = ${cur.patientId}
    `);
    // ⑩ قيدٌ **مؤرَّخٌ موقَّع** — والأصلُ لا يُعاد كتابتُه ولا يُحذف: بيعُ
    //    الأمس وقع بسعره، وتصحيحُ اليوم حدثُ اليوم. فيقرأ التقريرُ الاثنين.
    await tx.execute(sql`
      INSERT INTO cost_entries
        (patient_id, branch_id, amount, source, case_id, device_episode_id, notes)
      VALUES (${cur.patientId}, ${cur.branchId}, ${delta}, 'exam_price_correction',
              ${cur.caseId}, ${ep.id}, ${"تصحيح سعر المعاينة بعد البيع — " + reason})
    `);
  }

  // ⑪ الحدثُ نفسُه الذي يقرأه الجميع، موسوماً بأنه وقع بعد البيع.
  await appendEvent(tx, {
    followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
    eventType: "exam_price_corrected",
    fromStatus: cur.status, toStatus: cur.status,
    note: reason,
    payload: {
      previousPrice: cur.approvedPrice, finalPrice: price, delta,
      previousPriceSource: cur.priceSource,
      afterSale: true, deviceEpisodeId: ep.id, episodeStatus: ep.status,
      correctionReason: reason,
      setByUserId: params.actor.userId, setByName: params.actor.userName,
    },
    actor: params.actor,
  });

  return { followup: toRow(row), delta, deviceEpisodeId: ep.id };
}

/** الجهازُ يقبل «تصحيح سعر البيع»: قيد التصنيع أو مسلَّم، وغيرُ مُبطَلٍ إدارياً — للشاشة وحدها، والكتابةُ تعيده تحت القفل. */
export async function episodeAllowsSalePriceCorrection(episodeId: number): Promise<boolean> {
  const r = await db.execute(sql`
    SELECT 1 FROM patient_device_episodes
     WHERE id = ${episodeId} AND status IN ('in_manufacturing', 'delivered') AND admin_void_reversal_id IS NULL
  `);
  return (r.rows ?? []).length > 0;
}

/**
 * **بيوعُ الحالة التي يُصحَّح سعرُها** (§4.gh): متابعةٌ «تم الشراء» بجهازٍ قيد التصنيع أو مسلَّم وغيرِ مُبطَل — والحالةُ حالةُ المتابعة
 * أو حالةُ جهازها. فمتى وُجد منها شيءٌ في حالةٍ **فقلمُ كلفتها هو «تصحيح سعر البيع»** لا كتابةٌ حرّة فوق الكلفة: مكانٌ واحد يحرّك
 * السعرَ والجهازَ والحالةَ والمريضَ معاً (قرارُ المالك ٢٠٢٦-١١-١٠). للشاشة وللحارس معاً، والكتابةُ تعيد شروطَها تحت القفل.
 */
export async function salePriceCorrectablesForPatient(patientId: number, tx?: any): Promise<Array<{
  caseId: number; caseStatus: string | null; followupId: number; branchId: number; deviceEpisodeId: number;
  sequenceNumber: number | null; approvedPrice: number; originalPrice: number | null; requestedItem: string | null;
}>> {
  const h = tx ?? db;
  const r = await h.execute(sql`
    SELECT COALESCE(f.case_id, e.case_id) AS case_id, pc.status AS case_status, f.id AS followup_id, f.branch_id,
           e.id AS episode_id, e.sequence_number, f.approved_price, f.original_price, e.requested_item
      FROM post_exam_followups f
      JOIN patient_device_episodes e ON e.id = f.device_episode_id
      LEFT JOIN patient_cases pc ON pc.id = COALESCE(f.case_id, e.case_id)
     WHERE f.patient_id = ${patientId} AND f.status = 'converted'
       AND e.patient_id = ${patientId}
       AND e.status IN ('in_manufacturing', 'delivered') AND e.admin_void_reversal_id IS NULL
       AND COALESCE(f.case_id, e.case_id) IS NOT NULL
     ORDER BY e.id
  `);
  return (r.rows ?? []).map((x: any) => ({
    caseId: Number(x.case_id), caseStatus: x.case_status ?? null,
    followupId: Number(x.followup_id), branchId: Number(x.branch_id),
    deviceEpisodeId: Number(x.episode_id),
    sequenceNumber: x.sequence_number === null || x.sequence_number === undefined ? null : Number(x.sequence_number),
    approvedPrice: Number(x.approved_price ?? 0),
    originalPrice: x.original_price === null || x.original_price === undefined ? null : Number(x.original_price),
    requestedItem: x.requested_item ?? null,
  }));
}

export interface SaleCostDriftEntry { id: number; amount: number; source: string; createdAt: string; notes: string | null }
export interface SaleCostDrift { net: number; bySource: Record<string, number>; entries: SaleCostDriftEntry[] }

/** المصادرُ التي تحرّك كلفةَ القسم بعد البيع بلا سعره ولا جهازه — فتُطوى في «تصحيح سعر البيع» بموافقة (§4.gh). */
export const SALE_COST_DRIFT_SOURCES = ["case_cost_edit", "refund_cost_reduction"] as const;

/**
 * **ما حرّك كلفةَ القسم بعد بيعه بلا سعرٍ ولا جهاز** (§4.gh): قلمُ الكلفة (`case_cost_edit`) والتخفيضُ مع الاسترجاع
 * (`refund_cost_reduction`) — كلاهما يكتب الفرقَ نفسَه على القسم والإجماليّ معاً، فيُعكسان بدقّة.
 *
 * • **الحدُّ أوّلُ بيعٍ في القسم** لا بيعُ الجهاز المصحَّح (مراجعةٌ مستقلّة): قسمٌ بجهازين، والقلمُ بين بيعيهما — لو قاس كلُّ جهازٍ
 *   من بيعه لرأى الثاني عكسَ الطيّ دون أصله فأعاده. ولحظةُ البيع `converted_at` (يكتبها بابُ البيع NOW()، فلا يُزيحها قيدُ صيانةٍ
 *   مؤرَّخٌ بيوم زيارته — #721/#722)، وأوّلُ قيدٍ للجهاز احتياطٌ لصفٍّ موروثٍ بلاها.
 * • **و«تعديل مريض» (`manual_edit`) خارجها عمداً** (مراجعةٌ مستقلّة): يكتب الإجماليَّ فرقاً لكنّه يكتب القسمَ الوحيد **قيمةً مطلقة**،
 *   فعكسُ قيده لا يعكس ما فعله بالقسم. وصار بابُه يردّ تغييرَ كلفة مريضٍ له بيع، فلا يُكتب منه جديد.
 * • والصافي وحده يحكم: ما نزل ثمّ رجع لا أثرَ له (واقعةُ محمد علي محسن).
 */
export async function saleCostDriftForCase(h: any, caseId: number): Promise<SaleCostDrift> {
  const r = await h.execute(sql`
    WITH sales AS (
      SELECT COALESCE(f.converted_at,
               (SELECT MIN(ce2.created_at) FROM cost_entries ce2
                 WHERE ce2.device_episode_id = f.device_episode_id AND ce2.patient_id = f.patient_id)) AS at
        FROM post_exam_followups f
        JOIN patient_device_episodes e ON e.id = f.device_episode_id
       WHERE f.status = 'converted' AND f.device_episode_id IS NOT NULL
         AND COALESCE(f.case_id, e.case_id) = ${caseId}
         --  **البيعُ الحيّ وحده** (المراجعةُ الثانية): جهازٌ أُلغي أمرُه (المتابعةُ تبقى «تم الشراء») أو أُبطل لا مالَ له يُطوى فيه —
         --  وقلمٌ أزال مالَه بعده تصحيحٌ مشروع، فلو بدأ الحدُّ منه لطلب تصحيحُ الجهاز الحيّ إعادةَ مال الملغى.
         AND e.status IN ('in_manufacturing', 'delivered') AND e.admin_void_reversal_id IS NULL
    )
    SELECT ce.id, ce.amount, ce.source, ce.created_at, ce.notes
      FROM cost_entries ce
     WHERE ce.case_id = ${caseId} AND ce.source IN ('case_cost_edit', 'refund_cost_reduction') AND ce.amount <> 0
       AND ce.created_at >= COALESCE((SELECT MIN(at) FROM sales), '-infinity'::timestamptz)
     ORDER BY ce.created_at, ce.id
  `);
  const bySource: Record<string, number> = {};
  const entries: SaleCostDriftEntry[] = [];
  for (const x of (r.rows ?? []) as any[]) {
    const amount = Number(x.amount ?? 0);
    bySource[x.source] = (bySource[x.source] ?? 0) + amount;
    entries.push({
      id: Number(x.id), amount, source: String(x.source),
      createdAt: x.created_at instanceof Date ? x.created_at.toISOString() : String(x.created_at), notes: x.notes ?? null,
    });
  }
  const net = Object.values(bySource).reduce((a, b) => a + b, 0);
  //  **ما يقرؤه المستخدم: ما بقي بلا عكس** — قيدٌ ألغاه قيدٌ مثلُه بالعكس (قلمٌ نزل ثمّ رجع، أو طيٌّ سابق) لا يُعرض.
  const open: SaleCostDriftEntry[] = [];
  for (const e of entries) {
    const k = open.findIndex((o) => o.source === e.source && o.amount === -e.amount);
    if (k >= 0) open.splice(k, 1); else open.push(e);
  }
  return { net, bySource, entries: net === 0 ? [] : open };
}

/**
 * **«تصحيح سعر البيع» بعد إتمام البيع** (§4.ge — واقعةُ بيداء كريم محمد، ٢٠٢٦-١١-٠٨).
 *
 * سُجّل البيعُ بسعرٍ خطأ (١٩٬٠٠٠٬٠٠٠ بخصم ٧٬٠٠٠٬٠٠٠) وبدأ التصنيع، والصحيحُ ٤٬٣٥٠٬٠٠٠ بخصم ٣٥٠٬٠٠٠. وتعديلُ نصّ المعاينة لا يحرّك مالاً
 * (السعرُ في المعاينة نصٌّ حرّ، والطبيبُ بلا سلطةٍ تجارية — §4.h)، و«التصحيح الإداريّ» يُبطل أمرَ التصنيع ليُعاد البيع. فهذا البابُ
 * **يصحّح السعرَ وحده ويُبقي الأمرَ وخبيرَه ومراحلَه** — للمسؤول ومدير الفرع (قرارُ المالك)، أثناء التصنيع وبعد التسليم، بسببٍ مكتوب.
 *
 * ══ المواضعُ كلُّها تتحرّك معاً أو لا يتحرّك شيء ═════════════════════════
 * المتابعةُ (السعرُ الأصليّ ونوعُه والنهائيّ — فتقول البطاقةُ الأصليَّ والخصمَ الجديدين) · الحلقةُ (`agreed_cost`، وأسطرُ الأجزاء تُمحى
 * لأنها لا تطابق المجموعَ الجديد) · كلفةُ الخيط ومجموعُ المريض بالفرق · قيدٌ موقَّع في `cost_entries` بهويّة الجهاز (فيقرؤه أيُّ تصحيحٍ
 * إداريٍّ بعده — §4.am) · حدثُ المتابعة. وكلُّ شرطٍ يُعاد تحت القفل، والكتابةُ بشرط السعر القديم فلا تكتب فوق تغيّرٍ متزامن.
 *
 * ══ والدفعُ الزائد لا يمنع (قرارُ المالك) ═════════════════════════════════
 * يُعاد `creditBalance` = ما دُفع على الخيط فوق كلفته الجديدة، فتقول الشاشةُ «رصيدٌ للمريض — اطلب استرجاعاً» (§4.fz) ولا تخترع ردّاً.
 */
export async function correctSalePriceAfterConversion(params: {
  followupId: number;
  originalPrice: unknown;
  discountAmount: unknown;
  /** إلزاميٌّ: تصحيحُ مالٍ بعد البيع لا يقع بلا سببٍ مكتوب. */
  reason: string;
  /** موافقةٌ صريحة على طيّ تعديلات الكلفة بعد البيع — صافيها بعينه كما قاله الخادم (§4.gh)، وغيرُه يُردّ. */
  absorbCaseCostEdit?: number | null;
  actor: Actor;
  /** سطرُ التدقيق يُكتب **في المعاملة نفسِها** (مراجعة Codex على #717) — بعنوان الجهاز ومتصفّحه من الطلب. */
  audit?: { ipAddress: string | null; userAgent: string | null };
  /**
   * **سعرُ البيع كما رآه طالبُ التصحيح** (§4.jh — طلبُ مدير الفرع): يُقارَن تحت القفل عند الاعتماد، فبيعٌ تغيّر سعرُه بعد الطلب يُردّ ٤٠٩
   * ولا يُكتب فوقه ما لم يره صاحبُه.
   */
  expected?: { approvedPrice: number; originalPrice: number | null } | null;
  /** خطّافٌ في آخر المعاملة — اعتمادُ طلب مدير الفرع أو تجربتُه قبل حفظه (§4.jh). رميُه يُرجع كلَّ شيء. */
  onCommitTx?: (tx: any) => Promise<void>;
}): Promise<{
  followup: FollowupRow; delta: number; deviceEpisodeId: number;
  previous: { originalPrice: number | null; approvedPrice: number; priceKind: PriceKind | null };
  creditBalance: number;
  absorbedCaseCostEdit: number;
}> {
  const reason = (params.reason ?? "").trim();
  if (reason.length === 0) {
    throw new FollowupError("تصحيح سعر البيع يتطلّب سبباً مكتوباً — اكتب سبب التصحيح ثم أعد المحاولة", 400);
  }
  const offer = deriveOfferFromDiscount({
    originalPrice: params.originalPrice, discountAmount: params.discountAmount,
  });
  if (!offer.ok || offer.finalPrice === null || offer.originalPrice === null || offer.kind === null) {
    throw new FollowupError(offer.error ?? "السعر غير صالح", 400);
  }
  const price = offer.finalPrice;
  const DRIFT = "تغيّرت حالة البيع أثناء الحفظ — لم يُعدَّل شيء. حدّث الصفحة وأعد المحاولة.";

  return await db.transaction(async (tx: any) => {
    const {
      lockEpisodeForPriceCorrection, correctEpisodeAgreedCost, setEpisodeSaleLinesTx, PRICE_CORRECTABLE_STATUSES,
    } = await import("../device_episodes/store");

    // ⓪ **المريضُ أوّلاً — بترتيب أقفال إخوته** (مراجعةٌ مستقلّة): قفلُ ٩١٩ ثمّ صفُّ المريض، كالاسترجاع والتصحيح الإداريّ ومزامنة
    //    الحالات، فلا جمودَ بينها على المريض نفسِه. والمريضُ يُقرأ من المتابعة بلا قفل ثمّ يُعاد التحقّقُ منه تحت قفلها.
    const pre = await tx.execute(sql`SELECT patient_id FROM post_exam_followups WHERE id = ${params.followupId}`);
    const prePatient = Number((pre.rows ?? [])[0]?.patient_id ?? 0);
    if (!prePatient) throw new FollowupError("المتابعة غير موجودة", 404);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${prePatient})`);
    const pr = await tx.execute(sql`SELECT deleted_at FROM patients WHERE id = ${prePatient} FOR UPDATE`);
    const prow = (pr.rows ?? [])[0];
    if (!prow) throw new FollowupError("المريض غير موجود", 404);
    //  **ومريضُ السلّة لا يُمسّ مالُه** — يُستعاد أوّلاً.
    if (prow.deleted_at) throw new FollowupError(PATIENT_IN_TRASH_ERROR, 409);

    // ① المتابعةُ تحت القفل — **بيعٌ تمّ** وحده.
    const r = await tx.execute(sql`
      SELECT ${SELECT_COLS} FROM post_exam_followups WHERE id = ${params.followupId} FOR UPDATE
    `);
    const curRow = (r.rows ?? [])[0];
    if (!curRow) throw new FollowupError("المتابعة غير موجودة", 404);
    const cur = toRow(curRow);
    if (cur.patientId !== prePatient) throw new FollowupError(DRIFT, 409);
    if (cur.status !== "converted") {
      throw new FollowupError("تصحيح سعر البيع لبيعٍ تمّ وحده — هذا الملفّ لم يُبَع بعد، فالسعرُ يُكتب عند «إتمام البيع».", 409);
    }
    if (cur.deviceEpisodeId === null) throw new FollowupError(DRIFT, 409);
    if (params.expected && (Number(params.expected.approvedPrice) !== cur.approvedPrice
      || (params.expected.originalPrice ?? null) !== (cur.originalPrice ?? null))) {
      throw new FollowupError("تغيّر سعرُ البيع منذ تقديم الطلب — لم يُعدَّل شيء. راجِع الطلب أو ارفضه.", 409);
    }
    //  **والسعرُ نفسُه يمرّ إن كان على القسم ما يُطوى** (§4.gh — مراجعةٌ مستقلّة): سعرُ البيع صحيحٌ والكلفةُ وحدها انحرفت بقلمٍ قديم —
    //  فالحفظُ «مطابقةُ الكلفة لسعر البيع» لا أكثر. ويُحكم عليه بعد قياس الانحراف (④أ).
    //  والأصليُّ الفارغ (بيعٌ موروث) هو النهائيُّ نفسُه — كما تفهمه النافذة (المراجعةُ الثانية)، فلا تُكتب «مطابقةُ الكلفة» تصحيحاً للسعر.
    const priceChanged = !(cur.approvedPrice === price && (cur.originalPrice ?? cur.approvedPrice) === offer.originalPrice);

    // ② الحلقةُ تحت القفل — لهذا المريض وهذا الخيط، قيد التصنيع أو مسلَّمة، وغيرُ مُبطَلةٍ إدارياً.
    const ep = await lockEpisodeForPriceCorrection(tx, cur.deviceEpisodeId);
    if (!ep) throw new FollowupError(DRIFT, 409);
    if (ep.patientId !== cur.patientId || (cur.caseId !== null && ep.caseId !== cur.caseId)) {
      throw new FollowupError(DRIFT, 409);
    }
    //  **حالةُ الجهاز حين لا تحملها المتابعة** (مراجعة Codex على #717): متابعةٌ موروثة بلا `case_id` وجهازُها مربوطٌ بحالته (ترحيل ٠٦٣)
    //  — فالحالةُ حالةُ الجهاز، وإلّا تحرّك كلُّ شيءٍ إلّا كلفة الحالة وتخطّى حارسا الأقساط والرصيد.
    const caseId: number | null = cur.caseId ?? ep.caseId ?? null;
    if (!(PRICE_CORRECTABLE_STATUSES as readonly string[]).includes(ep.status)) {
      throw new FollowupError("لا يُصحَّح سعرُ جهازٍ ليس قيد التصنيع ولا مسلَّماً (ألغي أو أُبطل)", 409);
    }
    const voided = await tx.execute(sql`
      SELECT 1 FROM patient_device_episodes WHERE id = ${ep.id} AND admin_void_reversal_id IS NOT NULL
    `);
    if ((voided.rows ?? []).length > 0) {
      throw new FollowupError("هذه العملية أُبطلت بتصحيحٍ إداريّ — لا سعرَ يُصحَّح عليها", 409);
    }

    // ③ ولا يُصحَّح ملفٌّ رقماه مختلفان أصلاً — الفرقُ فوق خللٍ يُنتج رقماً ثالثاً لا يفسّره أحد.
    if (ep.agreedCost !== cur.approvedPrice) {
      throw new FollowupError(
        "سعر المتابعة وسعر طلب الجهاز غير متطابقين في هذا الملفّ"
        + ` (${cur.approvedPrice.toLocaleString("en-US")} مقابل ${ep.agreedCost.toLocaleString("en-US")} د.ع)`
        + " — يحتاج مراجعة إدارية قبل التصحيح.", 409,
      );
    }

    // ④ وطلبُ خصمٍ معلَّق على هذا الجهاز يُحسم أوّلاً.
    const pend = await tx.execute(sql`
      SELECT id FROM service_discount_requests
       WHERE patient_id = ${cur.patientId}
         AND department = ${cur.serviceType}
         AND status = 'pending'
         AND context_ref IN (${refList(deviceDiscountRefs({
           followupId: cur.id, deviceEpisodeId: cur.deviceEpisodeId, serviceType: cur.serviceType,
         }))})
       LIMIT 1
    `);
    if ((pend.rows ?? []).length > 0) {
      throw new FollowupError("على هذا الجهاز طلبُ خصمٍ معلَّق — احسمه ثم صحّح السعر.", 409);
    }

    // ④أ **وكلفةُ القسم بعد البيع بيدٍ أخرى** (مراجعة Codex على #717، وواقعةُ محمد علي محسن ٢٠٢٦-١١-١٠ — §4.gh): قلمُ الكلفة والتخفيضُ
    //    مع الاسترجاع لا يحملان هويّةَ الجهاز ولا يمسّان سعرَه — فإضافةُ فرق البيع فوقهما تطرح المبلغَ مرّتين (بيعٌ ٥ ملايين ثمّ تخفيضُ ٢
    //    ثمّ تصحيحٌ إلى ٣ كان يكتب −٢ فوق ٣ = ١). وكان يُردّ لوجود أيّ قيدٍ منهما — ولو صافيه صفر — فيُقفل التصحيحُ إلى الأبد.
    //    • **صافيه صفر ⟵ يمرّ.**
    //    • **وغيرُ صفر يُطوى بموافقةٍ صريحة على مبلغه بعينه** (`absorbCaseCostEdit` = ما قاله الخادم): تُكتب قيودٌ تعكس صافي كلِّ مصدر
    //      وتعود الكلفةُ والمجموعُ إلى ما قبلها، ثمّ يقع فرقُ البيع مرّةً واحدة. فالمستخدمُ يقول السعرَ الصحيح، وما انحرف قبله يُطوى فيه
    //      (قرارُ المالك: «عدّلتُ من أيّ مكانٍ يتعدّل في كلّ مكان»). **والدفعاتُ لا تُمسّ**: الاسترجاعُ نفسُه يبقى.
    let absorbed = 0;
    let absorbedBySource: Record<string, number> = {};
    if (caseId !== null) {
      const drift = await saleCostDriftForCase(tx, caseId);
      if (drift.net !== 0) {
        if (params.absorbCaseCostEdit !== drift.net) {
          throw new FollowupError(
            `كلفةُ هذا القسم عُدّلت بعد البيع بـ ${drift.net > 0 ? "+" : "−"}${Math.abs(drift.net).toLocaleString("en-US")} د.ع`
            + " (قلمُ الكلفة أو تخفيضٌ مع استرجاع) — يُلغى ذلك ويحلّ محلَّه هذا التصحيح. أكّد ثمّ احفظ.", 409,
            { code: "case_cost_edit_absorb", caseCostEditAmount: drift.net, entries: drift.entries },
          );
        }
        //  ولا يُطوى ما يُنزل الكلفةَ أو المجموعَ تحت الصفر — رقمٌ لا يفسّره أحد (الطيُّ يعكس قيوداً بدقّة، والقصُّ يكسرها).
        const cc = await tx.execute(sql`
          SELECT (SELECT COALESCE(cost, 0) FROM patient_cases WHERE id = ${caseId}) AS c,
                 (SELECT COALESCE(total_cost, 0) FROM patients WHERE id = ${cur.patientId}) AS t
        `);
        const c0 = (cc.rows ?? [])[0] ?? {};
        //  **ومعه فرقُ البيع** (المراجعةُ الثانية): الحدُّ للنتيجة كلِّها، فلا يقصّ `GREATEST` في ⑦ ما يكتبه القيدُ كاملاً.
        const d0 = priceChanged ? price - cur.approvedPrice : 0;
        if (Number(c0.c ?? 0) - drift.net + d0 < 0 || Number(c0.t ?? 0) - drift.net + d0 < 0) {
          throw new FollowupError("طيُّ تعديلات الكلفة بعد البيع يُنزل الكلفةَ تحت الصفر — يحتاج مراجعة إدارية.", 409);
        }
        absorbed = drift.net;
        absorbedBySource = drift.bySource;
      }
    }
    if (!priceChanged && absorbed === 0) {
      throw new FollowupError("السعر الجديد هو السعر المسجَّل نفسُه — لا شيء يُصحَّح", 400);
    }

    // ④ب **وخطّةُ أقساطٍ نشطة على الحالة تُعدَّل أوّلاً** (مراجعةٌ مستقلّة، كحارس الاسترجاع): مجموعُها ثابتٌ منذ فُتحت، فخفضُ السعر
    //    يُبقي أقساطاً وتذكيراتٍ بمالٍ لم يعد على المريض، ورفعُه يُنهيها والدَّينُ باقٍ.
    if (caseId !== null) {
      const plan = await tx.execute(sql`
        SELECT id FROM installment_plans WHERE case_id = ${caseId} AND status = 'active' LIMIT 1
      `);
      if ((plan.rows ?? []).length > 0) {
        throw new FollowupError("لهذه الحالة خطّةُ أقساطٍ نشطة — عدّلها أو ألغِها من «الأقساط» أوّلاً، ثمّ صحّح سعر البيع.", 409);
      }
    }

    const delta = price - cur.approvedPrice;

    // ⑤ المتابعة — الأصليُّ ونوعُه والنهائيّ، بشرط السعر القديم. **ومصدرُ السعر يصير قرارَ إدارة** (`manager_set`): وإلّا بقي «من
    //    المعاينة» فيكتب تعديلُ الطبيب لسعر معاينته فوق هذا التصحيح (`classifyExamPriceChange` ⟵ `sync_after_sale`) أو يُردّ حفظُه —
    //    وهو بلا سلطةٍ تجارية (§4.h). (مراجعةٌ مستقلّة.)
    //     وسعرٌ لم يتغيّر (مطابقةُ الكلفة وحدها) لا يمسّ المتابعةَ ولا الجهازَ ولا أسطرَ أجزائه.
    let row: any = curRow;
    if (priceChanged) {
      const upd = await tx.execute(sql`
        UPDATE post_exam_followups
           SET approved_price = ${price}, original_price = ${offer.originalPrice},
               price_kind = ${offer.kind}, price_source = 'manager_set', updated_at = NOW()
         WHERE id = ${cur.id} AND status = 'converted' AND approved_price = ${cur.approvedPrice}
        RETURNING ${SELECT_COLS}
      `);
      row = (upd.rows ?? [])[0];
      if (!row) throw new FollowupError(DRIFT, 409);

      // ⑥ الحلقة — سعرُها وحدَه، ولا حالةَ تُلمَس؛ وأسطرُ الأجزاء القديمة تُمحى (مجموعُها لم يعد السعر).
      const moved = await correctEpisodeAgreedCost(tx, {
        episodeId: ep.id, agreedCost: price, expectStatus: ep.status,
      });
      if (!moved) throw new FollowupError(DRIFT, 409);
      await setEpisodeSaleLinesTx(tx, { episodeId: ep.id, lines: null });
    }

    // ⑥أ **طيُّ قلم الكلفة بعد البيع** (§4.gh): قيدٌ يعكس صافيه بالمصدر نفسِه، فيصير صافي القلم بعد البيع صفراً (فلا يمنع تصحيحاً
    //    بعده)، وتعود الكلفةُ والمجموعُ إلى ما كانا عليه قبله — ثمّ يقع فرقُ البيع فوقهما مرّةً واحدة.
    //     **بمصدر كلِّ قيدٍ نفسِه** — فيبقى تقريرُ «التخفيض مع الاسترجاع» صادقاً (أُلغي التخفيضُ لا الاسترجاع)، وصافي كلّ مصدرٍ بعد البيع صفر.
    if (absorbed !== 0 && caseId !== null) {
      await tx.execute(sql`
        UPDATE patient_cases SET cost = COALESCE(cost, 0) - ${absorbed}, cost_source = 'manual', updated_at = NOW()
         WHERE id = ${caseId}
      `);
      await tx.execute(sql`
        UPDATE patients SET total_cost = COALESCE(total_cost, 0) - ${absorbed} WHERE id = ${cur.patientId}
      `);
      const cb = await tx.execute(sql`SELECT branch_id FROM patients WHERE id = ${cur.patientId}`);
      const cbBranch = Number((cb.rows ?? [])[0]?.branch_id ?? cur.branchId);
      for (const [source, amount] of Object.entries(absorbedBySource)) {
        if (amount === 0) continue;
        await tx.execute(sql`
          INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, notes)
          VALUES (${cur.patientId}, ${cbBranch}, ${-amount}, ${source}, ${caseId},
                  ${"إلغاء تعديل الكلفة بعد البيع — حلّ محلَّه تصحيح سعر البيع: " + reason})
        `);
      }
    }

    // ⑦ كلفةُ الخيط ومجموعُ المريض بالفرق — زيادةٌ ذرّية — وقيدٌ موقَّع بهويّة الجهاز.
    if (delta !== 0) {
      if (caseId !== null) {
        await tx.execute(sql`
          UPDATE patient_cases
             SET cost = GREATEST(0, COALESCE(cost, 0) + ${delta}),
                 cost_source = 'manual', updated_at = NOW()
           WHERE id = ${caseId}
        `);
      }
      await tx.execute(sql`
        UPDATE patients
           SET total_cost = GREATEST(0, COALESCE(total_cost, 0) + ${delta})
         WHERE id = ${cur.patientId}
      `);
      //  **فرعُ القيد فرعُ البيع نفسِه** (مراجعةٌ مستقلّة): قيدُ البيع كُتب بفرع العملية، وفرعُ المتابعة قد يختلف — فالتقريرُ بالفرع
      //  كان سيقسم الجهازَ الواحد بين فرعين. يُقرأ من أوّل قيدٍ لهذا الجهاز، وإلّا ففرعُ المتابعة.
      const sb = await tx.execute(sql`
        SELECT branch_id FROM cost_entries
         WHERE device_episode_id = ${ep.id} AND patient_id = ${cur.patientId} AND branch_id IS NOT NULL
         ORDER BY id LIMIT 1
      `);
      const saleBranch = Number((sb.rows ?? [])[0]?.branch_id ?? cur.branchId);
      await tx.execute(sql`
        INSERT INTO cost_entries
          (patient_id, branch_id, amount, source, case_id, device_episode_id, notes)
        VALUES (${cur.patientId}, ${saleBranch}, ${delta}, 'sale_price_correction',
                ${caseId}, ${ep.id}, ${"تصحيح سعر البيع — " + reason})
      `);
    }

    // ⑧ الحدث.
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "sale_price_corrected",
      fromStatus: cur.status, toStatus: cur.status,
      note: reason,
      payload: {
        previousPrice: cur.approvedPrice, finalPrice: price, delta,
        previousOriginalPrice: cur.originalPrice, originalPrice: offer.originalPrice,
        discountAmount: offer.discountAmount, priceKind: offer.kind,
        deviceEpisodeId: ep.id, episodeStatus: ep.status, correctionReason: reason,
        ...(absorbed !== 0 ? { absorbedCaseCostEdit: absorbed } : {}),
        setByUserId: params.actor.userId, setByName: params.actor.userName,
      },
      actor: params.actor,
    });

    // ⑨ ما دُفع على الخيط فوق كلفته الجديدة — رصيدٌ للمريض يُستردّ بطلب استرجاع (§4.fz)، لا يُخترع ردّ.
    let creditBalance = 0;
    if (caseId !== null) {
      const b = await tx.execute(sql`
        SELECT COALESCE((SELECT cost FROM patient_cases WHERE id = ${caseId}), 0) AS cost,
               COALESCE((SELECT SUM(amount) FROM payments WHERE case_id = ${caseId}), 0) AS paid
      `);
      const bb = (b.rows ?? [])[0] ?? {};
      creditBalance = Math.max(0, Number(bb.paid ?? 0) - Number(bb.cost ?? 0));
    }

    //  ⑩ **التدقيقُ في المعاملة نفسِها** — فلا يتحرّك مالٌ بلا أثر، ويسقط التصحيحُ كلُّه إن سقط السطر.
    const { logAudit } = await import("../accounting/ledger");
    await logAudit({
      tx, entityType: "post_exam_followup", entityId: cur.id, action: "update",
      userId: params.actor.userId, userName: params.actor.userName, branchId: cur.branchId,
      oldValues: { originalPrice: cur.originalPrice, approvedPrice: cur.approvedPrice, priceKind: cur.priceKind },
      newValues: {
        originalPrice: offer.originalPrice, approvedPrice: price, priceKind: offer.kind,
        delta, deviceEpisodeId: ep.id, reason, ...(absorbed !== 0 ? { absorbedCaseCostEdit: absorbed } : {}),
      },
      ipAddress: params.audit?.ipAddress ?? null, userAgent: params.audit?.userAgent ?? null,
      notes: `تصحيح سعر البيع لمتابعة #${cur.id}: ${cur.approvedPrice.toLocaleString("en-US")} ⟶ ${price.toLocaleString("en-US")} د.ع`
        + ` (${delta > 0 ? "+" : ""}${delta.toLocaleString("en-US")})`
        + (absorbed !== 0 ? ` — وأُلغي تعديلُ الكلفة بعد البيع (${absorbed.toLocaleString("en-US")})` : "")
        + ` — ${reason}`,
    });

    if (params.onCommitTx) await params.onCommitTx(tx);
    return {
      followup: toRow(row), delta, deviceEpisodeId: ep.id,
      previous: { originalPrice: cur.originalPrice, approvedPrice: cur.approvedPrice, priceKind: cur.priceKind },
      creditBalance, absorbedCaseCostEdit: absorbed,
    };
  });
}

// ── الانتقالات ───────────────────────────────────────────────────────────

/** تأجيل: سببٌ منظَّم + موعدٌ أو استثناءٌ صريح. */
export async function recordDeferral(params: {
  followupId: number; reason: string; note?: string | null;
  nextFollowUpAt?: string | null; noScheduledFollowUp?: boolean; actor: Actor;
}): Promise<FollowupRow> {
  if (!isFollowupReason(params.reason)) throw new FollowupError("سبب غير معروف", 400);
  const noSchedule = params.noScheduledFollowUp === true;
  const next = params.nextFollowUpAt ?? null;
  //  «مؤجَّل» بلا موعدٍ ولا استثناء حالةٌ ميتة — تُردّ هنا وتُردّ في القاعدة.
  if (!noSchedule && !next) {
    throw new FollowupError("موعد المتابعة مطلوب، أو اختر «بلا موعد متابعة» صراحةً", 400);
  }
  if (noSchedule && next) {
    throw new FollowupError("لا يجتمع موعدُ متابعةٍ مع «بلا موعد متابعة»", 400);
  }

  return await db.transaction(async (tx) => {
    const cur = await lockFollowup(tx, params.followupId, [
      "awaiting_patient_decision", "follow_up", "price_approved_waiting_patient",
    ]);
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = 'follow_up', last_reason = ${params.reason},
             last_note = ${params.note ?? null}, last_contact_at = NOW(),
             next_follow_up_at = ${next}::timestamptz,
             no_scheduled_follow_up = ${noSchedule}, updated_at = NOW()
       WHERE id = ${params.followupId} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "patient_deferred", fromStatus: cur.status, toStatus: "follow_up",
      reason: params.reason, note: params.note ?? null,
      payload: { nextFollowUpAt: next, noScheduledFollowUp: noSchedule },
      actor: params.actor,
    });
    return toRow(row);
  });
}

/** «تواصلتُ معه» بلا تغيير حالة — أثرٌ في التاريخ لا انتقال. */
export async function recordContact(params: {
  followupId: number; note?: string | null; actor: Actor;
}): Promise<FollowupRow> {
  return await db.transaction(async (tx) => {
    const cur = await lockFollowup(tx, params.followupId, [
      "awaiting_patient_decision", "follow_up", "price_approval_pending",
      "price_approved_waiting_patient", "purchase_approval_pending",
    ]);
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups SET last_contact_at = NOW(), updated_at = NOW()
       WHERE id = ${params.followupId} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "contact_recorded", fromStatus: cur.status, toStatus: cur.status,
      note: params.note ?? null, actor: params.actor,
    });
    return toRow(row);
  });
}

/**
 * «وافق المريض على السعر المعتمد» ⟶ `purchase_approval_pending`.
 *
 * ══ مسارٌ متروك — للتوافق الرجعي وحده ═════════════════════════════════
 * **لا تناديه الواجهة بعد اليوم**، وبابُ العمل صار `confirmPurchase`:
 * الموظّف يسجّل الشراء فيقع البيع في الحال. وهذه تبقى لأن نافذةً مفتوحةً
 * منذ ما قبل النشر قد تُرسل إليها، ولأن حذفها كان سيكسر عميلاً قديماً بلا
 * فائدة.
 *
 * وما تُنتجه **ليس طريقاً مسدوداً**: `purchase_approval_pending` صارت
 * ضمن `CONFIRMABLE`، فالموظّف يستأنف منها بضغطةٍ واحدة.
 */
export async function recordPatientAcceptedPrice(params: {
  followupId: number; note?: string | null; actor: Actor;
}): Promise<FollowupRow> {
  return await db.transaction(async (tx) => {
    const cur = await lockFollowup(tx, params.followupId, [
      "awaiting_patient_decision", "follow_up", "price_approved_waiting_patient",
    ]);
    if (cur.approvedPrice <= 0) {
      throw new FollowupError(
        "لا يوجد سعر معتمد لهذا الجهاز — يحدّده الطبيب في المعاينة، أو يُدخله الاستعلامات عند تأكيد الشراء", 409);
    }
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = 'purchase_approval_pending', last_contact_at = NOW(),
             last_note = ${params.note ?? null}, updated_at = NOW()
       WHERE id = ${params.followupId} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "patient_accepted_price", fromStatus: cur.status,
      toStatus: "purchase_approval_pending", note: params.note ?? null,
      payload: { acceptedPrice: cur.approvedPrice, priceSource: cur.priceSource },
      actor: params.actor,
    });
    return toRow(row);
  });
}

// ── إلغاءُ طلبِ سعرٍ موروثٍ ما زال معلَّقاً — حارسُ تناسقٍ مشترك ─────────────
//
// ══ لماذا هذه الدالّة (تصحيحٌ لاحق، المرحلة الخامسة) ═══════════════════════
// صفٌّ حُسم — بيعاً أو إغلاقاً — لا يجوز أن يترك خلفه طلبَ سعرٍ حقيقياً
// `pending`: تاريخٌ مستحيل يقول «المتابعة محسومة» و«طلبُ سعرها ما زال ينتظر
// اعتماداً» معاً. كانت `closeWithoutPurchase` وحدها تحرس هذا — و`CONFIRMABLE`
// حين قبلت `price_approval_pending` (المرحلة الخامسة، لفتح بابِ إتمامٍ
// مباشر لصفوفٍ موروثة) فتحت طريقاً ثانياً للحسم **بلا** هذا الحارس: بيعٌ
// عبر `completeReceptionSale` على صفٍّ يحمل طلبَ سعرٍ حقيقيّاً معلَّقاً.
//
// فصار الحارسُ دالّةً واحدة يستدعيها الطرفان — لا نسختين تنحرفان.
/**
 * **`cancelled` لا `rejected`**: لم يرفض أحدٌ السعرَ — الطلبُ صار بلا موضوع
 * لأن الحسمَ وقع بمسارٍ آخر (بيعٌ أو إغلاق). و`rejected` يبقى **حصراً** من
 * `decidePriceChange` بيد مَن يعتمد فعلاً — خرقُ هذه القاعدة في السجلّ كان
 * سيُظهر موظّفاً رفض سعراً ليست له صلاحيةُ رفضه.
 *
 * **تُنادى دائماً داخل معاملة المُستدعي** — والمُستدعي مسؤولٌ أن يكون الحسمُ
 * نفسُه قد كُتب فعلاً (أو سيُكتب) في المعاملة ذاتها: فشلُ أيّ خطوةٍ لاحقة
 * يُسقط الإلغاءَ معه تلقائياً — لا صفَّ يُلغى وحسمٌ يتراجع.
 */
async function cancelPendingPriceRequestsTx(tx: any, params: {
  followupId: number; patientId: number; branchId: number | null;
  fromStatus: string | null; toStatus: string;
  decisionNote: string; eventNote: string; reason?: string | null;
  actor: Actor;
}): Promise<void> {
  const cancelled = await tx.execute(sql`
    UPDATE price_change_requests
       SET status = 'cancelled', decided_at = NOW(), decided_by = ${params.actor.userId},
           decided_by_name = ${params.actor.userName},
           decision_note = ${params.decisionNote}
     WHERE followup_id = ${params.followupId} AND status = 'pending'
    RETURNING id, current_price, proposed_price
  `);
  for (const req of (cancelled.rows ?? [])) {
    await appendEvent(tx, {
      followupId: params.followupId, patientId: params.patientId, branchId: params.branchId,
      eventType: "price_request_cancelled", fromStatus: params.fromStatus,
      toStatus: params.toStatus, reason: params.reason ?? null,
      note: params.eventNote,
      payload: {
        requestId: Number(req.id),
        currentPrice: Number(req.current_price),
        proposedPrice: Number(req.proposed_price),
      },
      actor: params.actor,
    });
  }
}

/** إغلاقٌ بلا شراء — **بقرار إنسان دائماً**. لا كرون يغلق أحداً. */
export async function closeWithoutPurchase(params: {
  followupId: number; reason: string; note?: string | null; actor: Actor;
  /**
   * **النصُّ الحرّ** حين يكون الإغلاق «لم يشترِ» بالمسار الجديد (ترحيل ٠٦٦).
   *
   * والرمزُ الموروث يبقى في `closed_reason` — القاعدةُ والتقاريرُ تقرؤه —
   * لكنّ الواقعةَ الإنسانية هي هذا النصّ.
   */
  notBoughtReasonText?: string | null;
  /** قرارُ «لم يشترِ» يُختَم على الصفّ في المعاملة نفسِها، ومعه مالكُه. */
  decisionOwner?: FieldOwner | null;
  /**
   * حارسُ المالكية (ترحيل ٠٦٦) — **اختياريٌّ عمداً**: المنادي الداخليّ
   * (`setCommercialFields` وإغلاقُ التصحيح الإداريّ) قد فحصها سلفاً أو يعمل
   * بسلطةٍ أعلى، أمّا **نقطةُ REST فتمرّرها دائماً**.
   */
  session?: CommercialSessionLike;
  tx?: any;
}): Promise<FollowupRow> {
  if (!isFollowupReason(params.reason)) throw new FollowupError("سبب الإغلاق مطلوب", 400);
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, [
      "awaiting_patient_decision", "follow_up", "price_approved_waiting_patient",
      "price_approval_pending", "purchase_approval_pending",
    ]);
    //  ══ **ولا يُقلَب قرارُ الطبيب «اشترى» إلى إغلاق** (ترحيل ٠٦٦) ═══════
    //  الطبيبُ سجّل أن المريضَ اشترى، والبيعُ ينتظر استكمالَ بياناته.
    //  وإغلاقُه من موظّفٍ يمحو قراراً لم يملكه — فيُردّ، ويبقى الإغلاقُ
    //  لصاحبه أو للمسؤول العام.
    if (params.session && cur.purchaseDecision === "bought") {
      assertMayOverwrite(cur, "decision", params.session);
    }
    // ══ الطلب المعلَّق يُلغى **ولا يُرفض** ═══════════════════════════════
    // «مرفوض» حكمٌ على السعر لا يملكه إلا طبيبٌ أو مسؤول. وكان الإغلاق
    // يسمه `rejected` ويضع الاستعلامات أو مديرَ الفرع في `decided_by` —
    // فيظهر في التاريخ موظّفٌ ردَّ سعراً ليست له صلاحية ردّه، وهو خرقٌ
    // للقاعدة في السجلّ نفسه لا في الواجهة فقط.
    //
    // فـ`cancelled` أثرُ إغلاق الملفّ، و`rejected` يبقى **حصراً** من
    // `decidePriceChange` بيد مَن يعتمد. والمُلغي مسجَّلٌ بمن هو ولماذا.
    // (الآليّةُ مشتركةٌ مع `completeReceptionSale` — `cancelPendingPriceRequestsTx` أعلاه.)
    await cancelPendingPriceRequestsTx(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      fromStatus: cur.status, toStatus: "closed_without_purchase",
      decisionNote: "أُلغي تلقائياً بإغلاق ملفّ المتابعة بلا شراء",
      eventNote: "أُلغي بإغلاق ملفّ المتابعة — لا يُعدّ رفضاً للسعر",
      reason: params.reason, actor: params.actor,
    });
    //  **وقرارُ «لم يشترِ» يُختَم مع الإغلاق لا بعده** (ترحيل ٠٦٦): صفٌّ
    //  مغلقٌ بلا قرارٍ مسجَّل كان يجعل الشاشةَ تعرض «لم يشترِ» بلا مالكٍ
    //  يحرسه — فيقلبه أيُّ موظّف. والمالكيةُ تُكتب **مرّةً** ولا تُعاد.
    const stampDecision = parseFieldOwner(params.decisionOwner);
    const reasonText = String(params.notBoughtReasonText ?? "").trim() || null;
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = 'closed_without_purchase', closed_reason = ${params.reason},
             closed_at = NOW(), last_reason = ${params.reason},
             last_note = ${params.note ?? null}, last_contact_at = NOW(),
             purchase_decision = CASE WHEN ${stampDecision}::text IS NULL
               THEN purchase_decision ELSE 'not_bought' END,
             purchase_decision_at = CASE WHEN ${stampDecision}::text IS NULL
               THEN purchase_decision_at ELSE NOW() END,
             purchase_decision_owner = CASE WHEN ${stampDecision}::text IS NULL
               THEN purchase_decision_owner ELSE ${stampDecision}::text END,
             purchase_decision_user_id = CASE WHEN ${stampDecision}::text IS NULL
               THEN purchase_decision_user_id ELSE ${params.actor.userId}::int END,
             purchase_decision_name = CASE WHEN ${stampDecision}::text IS NULL
               THEN purchase_decision_name ELSE ${params.actor.userName}::text END,
             not_bought_reason_text = COALESCE(${reasonText}::text, not_bought_reason_text),
             updated_at = NOW()
       WHERE id = ${params.followupId} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "closed_without_purchase", fromStatus: cur.status,
      toStatus: "closed_without_purchase", reason: params.reason,
      note: reasonText ?? params.note ?? null,
      payload: {
        ...(reasonText ? { notBoughtReasonText: reasonText } : {}),
        actorRole: params.actor.role ?? null,
      },
      actor: params.actor,
    });
    return toRow(row);
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **إلغاءُ الحسم** — الصفُّ يخرج من الطابور، ولا يُقال عن المريض شيء.
 *
 * ══ الواقعة (قرارُ المالك ٢٠٢٦-٠٩-١٥) ═══════════════════════════════════
 * صفٌّ دخل «بانتظار الحسم» **بالخطأ**: لا بيعَ ينتظره ولا قرارَ مريضٍ
 * يُنتظَر — وجودُه هناك هو العطب. ولم يكن للموظّف مخرجٌ إلّا أن يكذب:
 * «لم يشترِ» تكتب رفضاً لم يقع، و«إتمام البيع» تكتب بيعاً لم يقع.
 *
 * ══ وما لا تفعله هذه الدالّة — وهو جوهرُها ══════════════════════════════
 * **لا تلمس شيئاً غير حالة الصفّ**: لا سعرَ ولا خصمَ ولا نوعَ سعرٍ ولا
 * خبيرَ ولا `purchase_decision` ولا مالكيةَ حقلٍ ولا `not_bought_reason_text`
 * · **ولا دفعةً ولا كلفةً ولا قيدَ دفتر** · **ولا حلقةَ جهازٍ ولا أمرَ
 * تصنيعٍ ولا مرحلة** · **ولا معاينةً ولا نسخةً ولا ملحقاً ولا شاهدةَ إلغاء**
 * · ولا طلبَ خصمٍ أو سعرٍ معلَّقاً (**عمداً**: `closeWithoutPurchase` تُلغيها
 * لأن الملفَّ حُسم بلا شراء فصار طلبُ سعره بلا موضوع؛ وهنا **لم يُحسَم شيء**
 * — الصفُّ خرج من طابورٍ لم يكن له، وطلبُه القائم يبقى لصاحبه).
 *
 * **والصفُّ لا يُحذَف**: نهايةٌ محايدةٌ مسمّاة `closed_decision_cancelled`
 * («أُلغي الحسم») وحدثٌ يقول مَن ولماذا ومتى — لا محوَ ولا كتابةَ فوق.
 *
 * ══ والسببُ إلزاميّ — ويعيش في الحدث والتدقيق لا فوق ملاحظةِ غيره ══════
 * نصٌّ حرّ (لا رمزٌ من `FOLLOWUP_REASONS`: تلك أسبابُ **المريض** لعدم
 * الشراء، وهذا ليس ذاك). ويُكتب في `post_exam_followup_events` وفي
 * `audit_log` — **ولا يُكتب في `last_note`**: ذاك آخرُ ما قيل عن المريض،
 * وسحبُ مهمّةٍ من طابورٍ لا يمحو ما قاله زميلٌ قبل أسبوع.
 *
 * **و`last_contact_at` لا يتحرّك**: إلغاءُ الحسم **ليس اتصالاً بالمريض** —
 * تحريكُه يجعل ملفّاً لم يُكلَّم صاحبُه منذ شهر يُقرأ «تُوبع اليوم».
 *
 * **و`closed_reason` يبقى `NULL`**: عمودٌ معناه «لماذا لم يشترِ»، وملؤه
 * هنا يدّعي سبباً لم يُقَل.
 *
 * ══ والمنتهيةُ لا تُلمَس ════════════════════════════════════════════════
 * `lockFollowup` بالحالات الحيّة وحدها ⟶ ٤٠٩ لكلّ طرفيّة. فضغطتان
 * متزامنتان: الثانيةُ تنتظر القفل ثمّ تقرأ حالةً صارت طرفيّةً فتُردّ —
 * **نتيجةٌ واحدة وحدثٌ واحد**، ولا حسمَ يُقلَب بعد وقوعه.
 */
export async function cancelDecision(params: {
  followupId: number;
  /** **نصٌّ حرٌّ إلزاميّ** — يُفرَض هنا لا في الشاشة وحدها. */
  reason: string;
  actor: Actor;
  tx?: any;
}): Promise<FollowupRow> {
  const reason = String(params.reason ?? "").trim();
  if (!reason) throw new FollowupError("سبب إلغاء الحسم مطلوب", 400);
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, [
      "awaiting_patient_decision", "follow_up", "price_approved_waiting_patient",
      "price_approval_pending", "purchase_approval_pending",
    ]);
    //  ══ **ثلاثةُ أعمدةٍ لا أكثر** — وهي كلُّ ما تستلزمه إنهاءُ المهمّة ══
    //  الحالةُ الطرفيّة · ختمُ الإغلاق · ختمُ التحديث. ولا عمودَ تجاريّ ولا
    //  قرارَ مريضٍ يُكتب أو يُمحى، **ولا `last_note`** (آخرُ ما قيل عن
    //  المريض — لا يُكتب فوقه سببُ سحبِ مهمّة)، **ولا `last_contact_at`**
    //  (إلغاءُ الحسم ليس اتصالاً).
    //  وشرطُ الحالة في `UPDATE` نفسِه هو حارسُ السباق الثاني بعد القفل.
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = 'closed_decision_cancelled', closed_at = NOW(),
             updated_at = NOW()
       WHERE id = ${params.followupId} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "closed_decision_cancelled", fromStatus: cur.status,
      toStatus: "closed_decision_cancelled", note: reason,
      payload: { cancelReason: reason, actorRole: params.actor.role ?? null },
      actor: params.actor,
    });
    return toRow(row);
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * إعادةُ الفتح — **حدثٌ جديد لا تصحيحُ قديم**.
 *
 * الصفّ نفسه يعود حيّاً وتبقى أحداثه كلّها، ويُلحق به `reopened`.
 *
 * ══ ولا بوّابةَ طبيبٍ هنا — وهذا مقصود ══════════════════════════════════
 * مريضٌ لم يشترِ في آذار وعاد في أيّار **لا يحتاج معاينةً جديدة لأن الوقت
 * مرّ**. معاينتُه في تاريخه، والجهازُ هو الجهاز. فالموظّف يعيد فتح الملفّ،
 * ومديرُ الفرع يحدّث السعر إن تغيّر، والاستقبال يبيع. ولا مرحلةَ زمنيةٍ
 * تُسقِط قراراً سريرياً صحيحاً.
 *
 * وإن كان هناك **سببٌ سريريّ فعلي** — جهازٌ آخر، أو حالةٌ تبدّلت — فذلك
 * مسارٌ سريريٌّ يبدأ صراحةً بمعاينةٍ جديدة، لا بابٌ يفتحه مرورُ الأيام.
 *
 * **ورايةُ «يرغب بالشراء الآن» تُنزَع**: دورةٌ جديدة تبدأ بلا إشارةٍ من
 * دورةٍ انتهت — وإلّا ظهر الملفُّ في رأس طابور الاستعلامات برغبةٍ قالها
 * المريضُ قبل شهرين وعدل عنها.
 */
export async function reopen(params: {
  followupId: number; toStatus: "awaiting_patient_decision" | "follow_up";
  note?: string | null; nextFollowUpAt?: string | null;
  noScheduledFollowUp?: boolean; actor: Actor;
}): Promise<FollowupRow> {
  const next = params.nextFollowUpAt ?? null;
  const noSchedule = params.noScheduledFollowUp === true;
  if (params.toStatus === "follow_up" && !next && !noSchedule) {
    throw new FollowupError("موعد المتابعة مطلوب، أو اختر «بلا موعد متابعة» صراحةً", 400);
  }
  return await db.transaction(async (tx) => {
    const cur = await lockFollowup(tx, params.followupId, ["closed_without_purchase"]);
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = ${params.toStatus}, closed_reason = NULL, closed_at = NULL,
             next_follow_up_at = ${params.toStatus === "follow_up" ? next : null}::timestamptz,
             no_scheduled_follow_up = ${params.toStatus === "follow_up" ? noSchedule : false},
             purchase_interest_at = NULL, purchase_interest_by = NULL,
             purchase_interest_by_name = NULL,
             last_note = ${params.note ?? null}, updated_at = NOW()
       WHERE id = ${params.followupId} AND status = 'closed_without_purchase'
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "reopened", fromStatus: "closed_without_purchase",
      toStatus: params.toStatus, note: params.note ?? null,
      payload: { previousClosedReason: cur.closedReason },
      actor: params.actor,
    });
    return toRow(row);
  });
}

// ── الخبير ───────────────────────────────────────────────────────────────

/**
 * يغيّر الخبير المختار — **قبل التحويل فقط، وبلا أي تصنيع**.
 *
 * الاستعلامات صاحبة هذا الاختيار كما كانت دائماً: الطبيب يقترح والموظّف
 * يقرّر. ولذلك يُسمح به في كل حالةٍ حيّة — حتى وهي بانتظار اعتماد الشراء —
 * فقد يكون الخبير المقترَح في إجازة والقرار قرارُ الفرع.
 *
 * وبعد `converted` **لا يُغيَّر من هنا**: صار للجهاز أمرُ تصنيعٍ حقيقي،
 * وتحويلُ خبيره قرارُ تصنيعٍ يمرّ بنقطة إعادة الإسناد بحُرّاسها هي.
 */
export async function selectExpert(params: {
  followupId: number; expertUserId: number; actor: Actor;
  /** **إلزاميّ** — حارسُ المالكية يُقرأ منها لا من الطلب (ترحيل ٠٦٦). */
  session: CommercialSessionLike;
  tx?: any;
}): Promise<FollowupRow> {
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, [
      "awaiting_patient_decision", "follow_up", "price_approval_pending",
      "price_approved_waiting_patient", "purchase_approval_pending",
    ]);
    //  خبيرٌ أسنَده الطبيبُ في معاينته لا يُبدِّله استقبالٌ ولا مديرُ فرع.
    assertMayOverwrite(cur, "expert", params.session);
    const keepOwner = cur.expertOwner !== null;
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET selected_expert_user_id = ${params.expertUserId},
             expert_owner = ${keepOwner ? cur.expertOwner : "staff"},
             expert_owner_user_id = ${keepOwner ? cur.expertOwnerUserId : params.actor.userId},
             expert_owner_name = ${keepOwner ? cur.expertOwnerName : params.actor.userName},
             updated_at = NOW()
       WHERE id = ${params.followupId} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "expert_selected", fromStatus: cur.status, toStatus: cur.status,
      //  القيمتان معاً: «كان فلاناً فصار فلاناً» يُقرأ من سطرٍ واحد.
      payload: {
        oldExpertUserId: cur.selectedExpertUserId,
        newExpertUserId: params.expertUserId,
      },
      actor: params.actor,
    });
    return toRow(row);
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ── إشارةُ الطبيب ────────────────────────────────────────────────────────

/** الحالاتُ الحيّة التي تُرفع فيها الراية — والمنتهيتان خارجها بداهةً. */
//  **هي الحالاتُ الحيّة الثلاث بعينها** التي تعرض فيها `allowedActions`
//  الزرّ — فلا يقبل الخادمُ ما لا تعرضه الشاشة ولا العكس.
const SIGNALABLE: FollowupStatus[] = [
  "awaiting_patient_decision", "follow_up", "price_approved_waiting_patient",
];

/**
 * «المريض يرغب بالشراء الآن» — **رايةُ تسليمٍ إلى الاستعلامات**.
 *
 * ══ ولا تفعل شيئاً غير ذلك ══════════════════════════════════════════════
 * لا حالةَ تتغيّر · لا سعرَ يتحرّك · لا كلفةَ تُقيَّد · لا تصنيعَ يبدأ · لا
 * دفعةَ تُنشأ. الملفُّ يبقى **بانتظار قرار المريض** كما كان، ويظهر في
 * طابور الاستعلامات مرفوعَ الراية فيُتَّصَل به أوّلاً.
 *
 * ══ ولماذا لا تُرفع مرّتين ═════════════════════════════════════════════
 * الضغطةُ المكرّرة **لا تُنشئ حدثاً ثانياً** ولا تغيّر صاحبَ الراية: أوّلُ
 * مَن رفعها هو مَن رفعها. فلا يمتلئ التاريخ بضجيجِ نقرات، ولا ينسب
 * السجلُّ الإشارةَ إلى آخر مَن مرّ عليها.
 *
 * وتُنزَع عند إعادة الفتح: دورةٌ تجاريةٌ جديدة تبدأ بلا رايةٍ من دورةٍ
 * انتهت قبل شهرين.
 */
export async function signalPurchaseInterest(params: {
  followupId: number; note?: string | null; actor: Actor;
}): Promise<{ followup: FollowupRow; alreadySignaled: boolean }> {
  return await db.transaction(async (tx) => {
    const cur = await lockFollowup(tx, params.followupId, SIGNALABLE);
    //  مرفوعةٌ من قبل: تُعاد كما هي بلا حدثٍ ثانٍ — idempotent صريحة.
    if (cur.purchaseInterestAt !== null) {
      return { followup: cur, alreadySignaled: true };
    }
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET purchase_interest_at = NOW(),
             purchase_interest_by = ${params.actor.userId},
             purchase_interest_by_name = ${params.actor.userName},
             updated_at = NOW()
       WHERE id = ${cur.id} AND status = ${cur.status}
         AND purchase_interest_at IS NULL
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      //  **والحالةُ لا تتغيّر**: `fromStatus === toStatus` عمداً، فالحدث
      //  يقول «وقع شيء» لا «انتقل الملفّ».
      eventType: "purchase_interest_signaled",
      fromStatus: cur.status, toStatus: cur.status, note: params.note ?? null,
      payload: { approvedPrice: cur.approvedPrice, priceSource: cur.priceSource },
      actor: params.actor,
    });
    return { followup: toRow(row), alreadySignaled: false };
  });
}

// ── السعر التجاري ────────────────────────────────────────────────────────

/** الحالاتُ الحيّة التي يُحدَّد فيها السعر التجاري. */
const PRICEABLE: FollowupStatus[] = [
  "awaiting_patient_decision", "follow_up",
  //  توافقٌ رجعي: صفوفٌ حُسمت أو احتُجزت بالمسار القديم يبقى الفرعُ قادراً
  //  على تسعيرها — وإلّا تجمّدت بانتظار مسارٍ لم يعد قائماً.
  "price_approved_waiting_patient", "purchase_approval_pending",
];

/**
 * **تحديدُ السعر التجاري النهائي — قرارٌ لا طلب.**
 *
 * ══ ما زال ══════════════════════════════════════════════════════════════
 * صفُّ طلبٍ يُنشأ · حالةٌ `price_approval_pending` تُحتجز · طابورٌ ينتظر
 * طبيباً · واعتمادٌ يُضغط. كلُّ ذلك كان يقف بين المريض وقرارٍ **تجاريّ**
 * اتّخذه مديرُ الفرع أصلاً في المكالمة نفسها.
 *
 * ══ وما بقي ═════════════════════════════════════════════════════════════
 * كتابةٌ واحدةٌ تحت القفل: `approved_price` و`price_source = manager_set`.
 * وحدثٌ واحد يحمل **كلّ ما يحتاجه المراجع بعد سنة**: السعرين والفرقَ
 * ونسبتَه والسببَ والملاحظةَ والفاعلَ ورقمَه واسمَه وزمنَه. ولا جدولَ
 * ثانٍ: `post_exam_followup_events` هو دفترُ هذا الملفّ منذ ٠٥٣، وحقيقةٌ
 * ماليةٌ ثانيةٌ تنحرف عن الأولى يوماً.
 *
 * ══ ولا دينارَ يتحرّك هنا ═══════════════════════════════════════════════
 * **لا كلفةَ مريض ولا كلفةَ حالة ولا قيدَ دفتر ولا دفعةَ ولا أمرَ تصنيع.**
 * السعرُ رقمٌ محفوظٌ ينتظر أن يقول المريضُ نعم؛ وحين يقولها يؤكّد الموظّف
 * الشراءَ فيصير الرقمُ مالاً — في تلك اللحظة وحدها.
 */
export async function setCommercialPrice(params: {
  followupId: number; finalPrice: number; reason?: string | null;
  note?: string | null; actor: Actor;
  /** **إلزاميّ** — حارسُ المالكية يُقرأ منها (ترحيل ٠٦٦). */
  session: CommercialSessionLike;
}): Promise<{ followup: FollowupRow; change: CommercialPriceChange }> {
  const reason = (params.reason ?? "").trim();
  return await db.transaction(async (tx) => {
    const cur = await lockFollowup(tx, params.followupId, PRICEABLE);
    //  ══ **ومديرُ الفرع ليس فوق توقيع الطبيب** (ترحيل ٠٦٦) ══════════════
    //  هذه النقطةُ بابُ مدير الفرع لتحديد السعر التجاري، وكانت مطلقةً.
    //  فسعرٌ أدخله الطبيبُ في معاينته صار يُقفَل عليه: يعدّله صاحبُه أو
    //  المسؤولُ العام. وبلا هذا السطر كان الحارسُ الجديد نافذةً تُغلَق
    //  وبجوارها نافذةٌ مفتوحة.
    assertMayOverwrite(cur, "price", params.session);

    //  **الحسابُ تحت القفل على السعر المقفول**: لو حُسب قبله لأمكن أن
    //  يُسجَّل فرقٌ نُسب إلى سعرٍ تغيّر بينهما.
    const change = computeCommercialPrice({
      previousPrice: cur.approvedPrice, finalPrice: Number(params.finalPrice),
    });
    if (!change.ok) throw new FollowupError(change.error ?? "السعر غير صالح", 400);
    //  والسببُ إلزاميٌّ **عند التغيير وحده**: تأكيدُ الرقم كما هو ليس قراراً
    //  يُبرَّر، وتغييرُه مالٌ يُسأل عنه.
    if (change.changed && !reason) {
      throw new FollowupError("سبب تغيير السعر مطلوب", 400);
    }

    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET approved_price = ${change.finalPrice},
             price_source = 'manager_set',
             last_contact_at = NOW(), updated_at = NOW()
       WHERE id = ${cur.id} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);

    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      //  نوعٌ جديد ولا يُعاد استعمال `price_approved`: القديم يعني «اعتمده
      //  طبيبٌ بعد طلب»، والجديد يعني «قرّره مديرُ الفرع». وخلطُهما تحت اسمٍ
      //  واحد كان سيجعل تاريخ ما قبل التبسيط يُقرأ كتاريخ ما بعده.
      eventType: "commercial_price_set",
      fromStatus: cur.status, toStatus: cur.status,
      reason: reason || null, note: params.note ?? null,
      payload: {
        previousPrice: change.previousPrice,
        finalPrice: change.finalPrice,
        difference: change.difference,
        percentageDifference: change.percentageDifference,
        changed: change.changed,
        previousPriceSource: cur.priceSource,
        setByUserId: params.actor.userId,
        setByName: params.actor.userName,
      },
      actor: params.actor,
    });
    return { followup: toRow(row), change };
  });
}

/**
 * **تثبيتُ السعر المعتمد بعد اعتماد خصم** — يناديه مسارُ الخصم وحده.
 *
 * ══ ولماذا لا يُعاد استعمالُ `setCommercialPrice` ═══════════════════════
 * لأن ذاك بابُ **قرارِ مديرِ الفرع** بحرّاسه: سببٌ إلزاميّ عند التغيير،
 * ومصدرٌ `manager_set`، ورفضُ الصفر. والخصمُ المعتمد سبقه سببُه المنظَّم
 * وموافقةُ معتمِدٍ مخوَّل، وقد يكون صفراً حين يكون تبرّعاً. فخلطُ البابين
 * كان سيعني إمّا إضعافَ حُرّاسِ التسعير اليدوي، وإمّا منعَ التبرّع.
 *
 * ══ ولا دينارَ يتحرّك هنا ═══════════════════════════════════════════════
 * **لا كلفةَ مريض ولا كلفةَ حالة ولا قيدَ دفتر ولا دفعةَ ولا أمرَ تصنيع.**
 * هذه كتابةُ رقمٍ ينتظر `confirmPurchase` — وهي وحدها مَن يصيّره مالاً.
 *
 * والخبيرُ يُكتب هنا حين أرسله الطلبُ الأصلي: الموظّف اختاره قبل أن يطلب
 * الخصم، فلا يُطلب منه اختيارُه ثانيةً بعد أيامٍ من الاعتماد.
 */
export async function setApprovedPriceForDiscount(params: {
  followupId: number; finalPrice: number; expertUserId?: number | null;
  actor: Actor;
  /** معاملةُ المُستدعي — اعتمادُ الخصم يكتب السعرَ ويبيع في حدثٍ واحد. */
  tx?: any;
}): Promise<FollowupRow> {
  const price = Number(params.finalPrice);
  if (!Number.isInteger(price) || price < 0) {
    throw new FollowupError("السعر المعتمد غير صالح", 400);
  }
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, PRICEABLE);
    //  خبيرُ الطلب إن وُجد، وإلّا فالمختارُ سابقاً كما هو — **ولا يُمحى**.
    const expertUserId = params.expertUserId ?? cur.selectedExpertUserId;
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET approved_price = ${price},
             price_source = 'approved_change',
             selected_expert_user_id = ${expertUserId},
             last_contact_at = NOW(), updated_at = NOW()
       WHERE id = ${cur.id} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "discount_price_applied",
      fromStatus: cur.status, toStatus: cur.status,
      payload: {
        previousPrice: cur.approvedPrice, finalPrice: price,
        previousPriceSource: cur.priceSource,
        expertUserId, setByUserId: params.actor.userId,
        setByName: params.actor.userName,
      },
      actor: params.actor,
    });
    return toRow(row);
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **أولُ سعرٍ للجهاز حين سكتت المعاينة** — يكتبه الاستعلامات، بلا اعتماد.
 *
 * ══ لماذا ليس خصماً ولا قرارَ مدير ═══════════════════════════════════════
 * الطبيبُ **قد** يكتب كلفةَ الجهاز في معاينته، وقد يتركها. وحين يتركها لم
 * يكن للجهاز سعرٌ أصليٌّ قطّ — فأولُ رقمٍ يُكتب ليس تخفيضاً لشيء، بل هو
 * **إعلانُ السعر الطبيعي** نفسه. وإيقافُ البيع على مدير الفرع لأن الطبيب
 * نسي حقلاً عقوبةٌ للمريض على سهوٍ لا شأن له به.
 *
 * ══ والحارسُ في الشرط لا في الدور ═══════════════════════════════════════
 * تعمل **فقط حين يكون السعر المعتمد صفراً** — أي «غير مسعَّر». فمتى وُجد
 * سعرٌ موجب (من المعاينة أو من مديرٍ أو من أوّل كتابةٍ كهذه) صار تخفيضُه
 * خصماً يمرّ ببابه. فلا تصير هذه النقطةُ باباً خلفياً لخفض سعرٍ قائم.
 *
 * ولا دينارَ يتحرّك هنا: رقمٌ ينتظر تأكيدَ الشراء كسعر المعاينة تماماً.
 */
export async function setInitialCommercialPrice(params: {
  followupId: number; originalPrice: number; actor: Actor; tx?: any;
  /** **إلزاميّ** — حارسُ المالكية يُقرأ منها (ترحيل ٠٦٦). */
  session: CommercialSessionLike;
}): Promise<FollowupRow> {
  const price = Number(params.originalPrice);
  if (!Number.isInteger(price) || price <= 0) {
    throw new FollowupError("السعر الأصلي يجب أن يكون مبلغاً موجباً بالدينار الصحيح", 400);
  }
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, PRICEABLE);
    //  ══ **والصفرُ لم يبقَ مرادفاً لـ«غير مسعَّر»** (ترحيل ٠٦٦) ══════════
    //  جهازٌ تبرَّع به المركزُ صراحةً (`price_kind = 'free'`) سعرُه المعتمد
    //  صفرٌ — وهذا الشرطُ كان سيقرؤه «لم يُسعَّر بعد» فيسمح لأيّ موظّفٍ أن
    //  يكتب فوق تبرّعٍ قرّره غيرُه رقماً موجباً. **فالنوعُ هو الدليل**.
    if (cur.priceKind !== null) {
      throw new FollowupError(
        "لهذا الجهاز سعر معتمد بالفعل — يُعدَّل من «تفاصيل البيع»", 409);
    }
    //  **الشرطُ يُفحَص تحت القفل**: بين قراءة الشاشة وهذه اللحظة قد يكون
    //  مديرٌ سعّره، فلا يُكتب فوق سعرٍ صار موجباً.
    if (cur.approvedPrice > 0) {
      throw new FollowupError(
        "لهذا الجهاز سعر معتمد بالفعل — تخفيضه يمرّ بطلب خصم، ورفعه لمدير الفرع", 409);
    }
    assertMayOverwrite(cur, "price", params.session);
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET approved_price = ${price}, price_source = 'reception_set',
             original_price = ${price}, price_kind = 'normal',
             price_owner = 'staff', price_owner_user_id = ${params.actor.userId},
             price_owner_name = ${params.actor.userName},
             last_contact_at = NOW(), updated_at = NOW()
       WHERE id = ${cur.id} AND status = ${cur.status}
         AND approved_price <= 0 AND price_kind IS NULL
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "initial_price_set", fromStatus: cur.status, toStatus: cur.status,
      payload: {
        previousPrice: cur.approvedPrice, finalPrice: price,
        previousPriceSource: cur.priceSource,
        setByUserId: params.actor.userId, setByName: params.actor.userName,
      },
      actor: params.actor,
    });
    return toRow(row);
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * اعتمادُ التعديل أو رفضه — **طبيبٌ أو مسؤول** (تفرضه النقطة).
 *
 * والاعتماد **لا يعني شراءً**: ينقل إلى «بانتظار تأكيد المريض»، فيبقى أن
 * يوافق المريض فعلاً على السعر الجديد. والرفض يعيد المتابعة إلى حالةٍ حيّة
 * يستطيع فيها الموظّف قبول السعر الحالي أو التأجيل أو الإغلاق — لا حالةً
 * ميّتة لا مخرج منها.
 *
 * والسعرُ القديم **لا يُمحى**: لقطتُه في الطلب، وقيمتاه في الحدث.
 */
export async function decidePriceChange(params: {
  requestId: number; decision: "approve" | "reject";
  note?: string | null; actor: Actor;
}): Promise<{ followup: FollowupRow; requestId: number }> {
  return await db.transaction(async (tx) => {
    // القفلُ على الطلب أوّلاً: هو محلّ السباق (اعتمادان، أو اعتمادٌ ورفض).
    const rq = await tx.execute(sql`
      SELECT id, followup_id, status, current_price, proposed_price
        FROM price_change_requests WHERE id = ${params.requestId} FOR UPDATE
    `);
    const req = (rq.rows ?? [])[0];
    if (!req) throw new FollowupError("طلب تعديل السعر غير موجود", 404);
    if (String(req.status) !== "pending") {
      throw new FollowupError("هذا الطلب حُسم بالفعل بواسطة مستخدم آخر. حدّث الصفحة.", 409);
    }
    const followupId = Number(req.followup_id);
    const proposed = Number(req.proposed_price);

    const cur = await lockFollowup(tx, followupId, ["price_approval_pending"]);
    const approving = params.decision === "approve";

    const updReq = await tx.execute(sql`
      UPDATE price_change_requests
         SET status = ${approving ? "approved" : "rejected"}, decided_at = NOW(),
             decided_by = ${params.actor.userId}, decided_by_name = ${params.actor.userName},
             decision_note = ${params.note ?? null}
       WHERE id = ${params.requestId} AND status = 'pending'
      RETURNING id
    `);
    if ((updReq.rows ?? []).length === 0) throw new FollowupError(CONFLICT, 409);

    //  الرفض يعيدها حيّةً — والوجهة `awaiting_patient_decision` لأنها الحالة
    //  التي تسمح بكل الخيارات: قبول السعر الحالي، أو تأجيل، أو إغلاق.
    const nextStatus = approving ? "price_approved_waiting_patient" : "awaiting_patient_decision";
    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = ${nextStatus},
             approved_price = ${approving ? proposed : cur.approvedPrice},
             price_source = ${approving ? "approved_change" : cur.priceSource},
             updated_at = NOW()
       WHERE id = ${followupId} AND status = 'price_approval_pending'
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);

    await appendEvent(tx, {
      followupId, patientId: cur.patientId, branchId: cur.branchId,
      eventType: approving ? "price_approved" : "price_rejected",
      fromStatus: "price_approval_pending", toStatus: nextStatus,
      note: params.note ?? null,
      //  القيمتان معاً في الحدث: «كان كذا فصار كذا» يُقرأ من سطرٍ واحد.
      payload: {
        requestId: params.requestId,
        oldPrice: cur.approvedPrice,
        newApprovedPrice: approving ? proposed : cur.approvedPrice,
        proposedPrice: proposed,
      },
      actor: params.actor,
    });
    return { followup: toRow(row), requestId: params.requestId };
  });
}

// ── تأكيد الشراء ─────────────────────────────────────────────────────────

/** الحالاتُ الحيّة التي يجوز فيها تأكيد الشراء. */
const CONFIRMABLE: FollowupStatus[] = [
  "awaiting_patient_decision",
  "follow_up",
  "price_approved_waiting_patient",
  //  توافقٌ رجعي: صفوفٌ احتُجزت قبل هذا التبسيط تُستأنف من مكانها.
  "purchase_approval_pending",
  //  توافقٌ رجعي (المرحلة الخامسة): صفوفٌ أقدم توقّفت عند اعتماد السعر —
  //  كانت `COMMERCIAL_EDITABLE` تقبلها فتدخل هذه الدالّة، لكنّ هذه القائمة
  //  كانت تنساها فتُردّ ٤٠٩ لطابور «بانتظار الحسم» رغم أنها حيّةٌ فعلاً.
  "price_approval_pending",
];

/**
 * تأكيدُ الشراء — **الاستقبال ومديرُ الفرع**، وهو ما يبدأ البيع فعلاً.
 *
 * ══ ما تغيّر ولماذا ══════════════════════════════════════════════════
 * كان الطريق خطوتين: يسجّل الموظّف موافقة المريض ⟶ `purchase_approval_pending`،
 * ثم يعتمدها طبيبٌ أو مسؤول ⟶ `converted`. والخطوة الثانية كانت **تصنيفاً
 * خاطئاً**: المريض قَبِل السعر المعتمد نفسه بلا تغيير حرف، فلا شيء
 * يُعتمَد — إنما تُسجَّل واقعة. وثمنُها كان: ملفٌّ واقفٌ بلا زرٍّ بيد
 * الموظّف، ودفعةٌ تُردّ لأن الكلفة لم تُقيَّد بعد.
 *
 * فصارت خطوةً واحدة من الحالة الحيّة مباشرةً إلى `converted`.
 *
 * ══ وما لم يتغيّر — وهو الأهمّ ═══════════════════════════════════════
 * • **السعر يُقرأ من الصفّ تحت القفل** لا من الطلب. فلا يُهرَّب رقم.
 * • **الخبير كذلك**: يُقرأ من `selected_expert_user_id` لا من الجسم.
 * • **الباب واحد**: `storage.assignManufacturing` بمعاملة المُستدعي — لا
 *   مسارَ تصنيعٍ ثانٍ يُكتب هنا.
 * • **الذرّية**: `converted` بلا تصنيع كذبةٌ في الشاشة، وتصنيعٌ بلا سجلٍّ
 *   ثقبٌ في التدقيق. فينجحان معاً أو لا يبقى منهما شيء.
 *
 * ══ وطبقتا حمايةٍ من الضغطة المزدوجة ══════════════════════════════════
 * ١. قفلُ المتابعة + شرطُ الحالة: الثاني ينتظر الأول ثم يقرأ `converted`
 *    فيُردّ بـ409.
 * ٢. وحارسُ `assignManufacturing` القائم (فحصٌ داخل المعاملة + الفهرس
 *    الجزئي من ترحيل ٠٢١/٠٥١): أمرُ بناءٍ فعّالٌ واحد لكل (مريض، خدمة).
 * فلو سقطت الأولى يوماً بقيت الثانية تمنع أمرين.
 */
export async function confirmPurchase(params: {
  followupId: number; note?: string | null; actor: Actor;
  /**
   * **البابُ الوحيد للصفر** — يرفعه مسارُ الخصم لصفٍّ اعتُمدت مجّانيتُه
   * صراحةً، ولا يصل من جسم طلبٍ قطّ.
   *
   * الحارسُ أدناه يقول «صفرٌ = غيرُ مسعَّر»، وهو صحيحٌ لكلّ مَن يناديه
   * اليوم. لكنّ التبرّعَ المعتمَد صفرٌ **قرّره معتمِدٌ مخوَّل** وسُجّل سببُه
   * ومَن أذن به. فلو بقي الحارسُ مطلقاً لَما أمكن التبرّعُ بجهاز؛ ولو
   * أُسقط لعاد كلُّ ملفٍّ لم يُسعَّر بعدُ يمرّ إلى التصنيع بلا سعر.
   */
  allowFreeDonation?: boolean;
  /**
   * معاملةُ المُستدعي — اعتمادُ الخصم يقرّر ويبيع في **معاملةٍ واحدة**، فلا
   * تبقى لحظةٌ يكون فيها الطلبُ «معتمَداً» والبيعُ لم يقع.
   */
  tx?: any;
}): Promise<{ followup: FollowupRow; workOrderId: number | null }> {
  const body = async (tx: any) => {
    const cur = await lockFollowup(tx, params.followupId, CONFIRMABLE);
    //  ══ **أجزاءٌ جاهزة ⟵ بلا خبيرٍ ولا أمر** (§4.cu) — من حلقة المتابعة لا من الطلب. ══
    const ready = !(await followupNeedsExpert(tx, cur));
    if (cur.approvedPrice <= 0 && params.allowFreeDonation !== true) {
      throw new FollowupError(
        "لا يوجد سعر معتمد لهذا الجهاز — يحدّده الطبيب في المعاينة، أو يُدخله الاستعلامات عند تأكيد الشراء", 409);
    }
    //  وحتى مع الإذن: **سالبٌ لا يمرّ**. التبرّعُ صفرٌ لا خصمٌ فوق السعر.
    if (cur.approvedPrice < 0) {
      throw new FollowupError("السعر المعتمد غير صالح", 409);
    }

    // ══ الخبير يُقرأ من الصفّ **تحت القفل** لا من الطلب ═════════════════
    // اختيارُ الخبير عملُ الاستعلامات، والمعتمِد يعتمد ما اختاروه لا ما
    // يرسله متصفّحه. فلو قُبل رقمٌ من الجسم لصار الاعتماد باباً خلفياً
    // يسند الجهاز لخبيرٍ لم يقرّره أحد — وهذا ما يمنعه هذا السطر.
    const expertUserId = ready ? null : cur.selectedExpertUserId;
    if (!ready && expertUserId === null) {
      throw new FollowupError(
        "لم يُختَر خبير لهذا الجهاز — يختاره الاستعلامات قبل اعتماد الشراء", 409);
    }

    //  سجلُّ التأكيد يُكتب **قبل** البيع وفي معاملته: فلا أمرُ تصنيعٍ
    //  يوجد يوماً بلا السطر الذي يفسّر لماذا وُجد.
    //
    //  ونوعُ الحدث جديد (`purchase_confirmed`) ولا يُعاد استعمال
    //  `purchase_approved`: القديم يعني «اعتمده طبيب»، والجديد يعني «سجّله
    //  الموظّف». وخلطُهما تحت اسمٍ واحد كان سيجعل تاريخ ما قبل التبسيط
    //  يُقرأ كتاريخ ما بعده. والصفوف القديمة تبقى باسمها كما كُتبت.
    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "purchase_confirmed", fromStatus: cur.status,
      toStatus: "converted", note: params.note ?? null,
      payload: {
        approvedPrice: cur.approvedPrice, priceSource: cur.priceSource,
        expertUserId, ready,
      },
      actor: params.actor,
    });

    // ══ **هويّةُ الجهاز تُماديَ هنا إن لم تكن** (بعد واقعة WB-02243) ══
    //  ترحيلُ ٠٥٠ ملأ التاريخَ مرّةً واحدة، والمسارُ الحيّ ظلّ يبيع
    //  **الجهازَ الأول** بلا حلقة حين لا يفتح له الاستعلاماتُ طلباً
    //  صريحاً. فصفٌّ يولد اليوم كان يصير «تاريخياً» لحظةَ ولادته، ويُردّ
    //  عليه تصحيحُ السعر بعد البيع بحجّة «مسارٌ قديم بلا هويّة جهاز».
    //
    //  وهذه أضيقُ نقطةٍ يَعلم فيها النظامُ يقيناً أن **هذه المتابعةَ
    //  بعينها** تتحوّل إلى **هذا البيع بعينه** — لا رايةُ بترٍ على ملفّ.
    //
    //  **والمريضُ العائد لا يُمَسّ**: متابعتُه تحمل حلقتَها من «طلب جهاز
    //  جديد»، فتمضي كما هي ولا تُفتح ثانية.
    let episodeId = cur.deviceEpisodeId;
    const eps = await import("../device_episodes/store");
    if (episodeId === null && eps.isDeviceServiceType(cur.serviceType)) {
      //  **والجهازُ يُفتَح في فرع القرار** (قرارُ المالك ٢٠٢٦-٠٩-٢٥): قرارٌ
      //  أرسلته بغداد يُباع في بغداد — فأمرُه وكلفتُه هناك لا في فرع الحالة.
      const pr = await tx.execute(sql`SELECT branch_id FROM patients WHERE id = ${cur.patientId}`);
      const home = (pr.rows ?? [])[0]?.branch_id;
      const saleBranchId = await decisionBranchReachingPatient(cur, {
        id: cur.patientId, branchId: home === null || home === undefined ? null : Number(home),
      }, tx);
      const ep = await eps.ensureFirstDeviceEpisodeForSale(tx, {
        patientId: cur.patientId,
        serviceType: cur.serviceType,
        createdBy: params.actor.userId,
        branchId: saleBranchId,
      });
      //  لا خيطَ لهذا الاختصاص ⟶ `null`، فيمضي البيعُ على مساره القديم
      //  بلا كسر. ورفضُه هنا كان سيوقف بيعاً صحيحاً لأجل هويّةٍ إدارية.
      if (ep) {
        episodeId = ep.id;
        //  **والمتابعةُ تُربَط قبل الإسناد**: `assignManufacturing` تكتب
        //  الهويّةَ على الأمر وعلى قيد الكلفة، وربطُ المتابعة يجعل
        //  الثلاثةَ تشير إلى الجهاز نفسه في المعاملة الواحدة.
        await tx.execute(sql`
          UPDATE post_exam_followups
             SET device_episode_id = ${ep.id}, updated_at = NOW()
           WHERE id = ${cur.id} AND device_episode_id IS NULL
        `);
      }
    }

    // ══ **البيعُ في فرع الجهاز نفسِه — لا ينتقل شيء** (٢٠٢٦-٠٩-٢٤) ═════════
    //  كان الأمرُ يُفتَح دائماً بفرع تسجيل المريض. وجهازٌ فتحه الفرعُ المُتاحُ
    //  له الملفّ (٤٠٧) حلقتُه في ذلك الفرع، فيصطدم البيعُ بحارس «لا أمرَ في
    //  فرعٍ وحلقتُه في آخر» ويُرمى من معالجٍ غير متزامن — **فلا يصل الطلبَ
    //  ردٌّ إطلاقاً** ولا يُكتب شيء. مُعادٌ حيّاً قبل الإصلاح.
    //
    //  **والقاعدةُ المتّفقُ عليها**: كلُّ فرعٍ يسجّل عملياتِه عنده. فالعمليةُ
    //  تبقى في فرع جهازها كما فُتح — أمرُها وكلفتُها ودفعتُها هناك — **ولا
    //  تُنقَل متابعةٌ ولا حلقةٌ ولا مالٌ من فرعٍ إلى آخر**. وبلا جهازٍ يبقى
    //  السلوكُ القائم بحرفه (فرعُ التسجيل).
    let operationBranchId: number | null = null;
    if (episodeId !== null) {
      const eb = await tx.execute(sql`
        SELECT branch_id FROM patient_device_episodes WHERE id = ${episodeId}
      `);
      const b = (eb.rows ?? [])[0]?.branch_id;
      operationBranchId = b === null || b === undefined ? null : Number(b);
    }

    let workOrderId: number | null = null;
    if (ready && episodeId !== null) {
      //  ══ **بيعٌ جاهز: يُسلَّم اليوم بلا أمر** (§4.cu) — النصفُ الماليُّ نفسُه، وزيارةُ «شراء جزء» بأجزائه. ══
      const basis = await startReadyPartSaleTx(tx, {
        patientId: cur.patientId, deviceEpisodeId: episodeId, expectServicePath: "exam",
        actingBranchId: operationBranchId,
      });
      const label = requestedItemLabel(basis.requestedItem, cur.serviceType, basis.extraComponents);
      await applyDeviceSaleFinancialsTx(tx, {
        operation: basis, cost: cur.approvedPrice, notes: `بيع ${label} — جاهز بلا أمر تصنيع`,
      });
      await recordAttendanceVisitTx(tx, {
        patientId: cur.patientId, caseId: basis.caseId, branchId: basis.branchId,
        deviceEpisodeId: episodeId, reason: partPurchaseReason(label),
        notes: "جاهز — سُلِّم اليوم بلا أمر تصنيع", createdBy: params.actor.userId,
      });
    } else {
      //  **المسار الرسمي القائم بحرفه** — لا نسخةَ منه هنا.
      ({ workOrderId } = await storage.assignManufacturing({
        patientId: cur.patientId,
        serviceType: cur.serviceType,
        fields: {},
        cost: cur.approvedPrice,
        expertUserId: expertUserId as number,
        assignedBy: params.actor.userId,
        deviceEpisodeId: episodeId,
        actingBranchId: operationBranchId,
        tx,
        recordAttendance: true,
      }));
    }

    const upd = await tx.execute(sql`
      UPDATE post_exam_followups
         SET status = 'converted', converted_at = NOW(),
             converted_work_order_id = ${workOrderId},
             last_contact_at = NOW(), last_note = ${params.note ?? null}, updated_at = NOW()
       WHERE id = ${cur.id} AND status = ${cur.status}
      RETURNING ${SELECT_COLS}
    `);
    const row = (upd.rows ?? [])[0];
    if (!row) throw new FollowupError(CONFLICT, 409);

    await appendEvent(tx, {
      followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
      eventType: "converted", fromStatus: cur.status,
      toStatus: "converted",
      payload: {
        workOrderId, approvedPrice: cur.approvedPrice, ready,
        actorRole: params.actor.role ?? null,
      },
      actor: params.actor,
    });
    return { followup: toRow(row), workOrderId };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ── التفاصيلُ التجارية: بابٌ واحد، ومالكٌ لكلّ حقل (ترحيل ٠٦٦) ───────────
//
// ══ لماذا بابٌ واحد ═════════════════════════════════════════════════════
// كان لكلّ حقلٍ نقطتُه: سعرٌ من `commercial-price`، وخبيرٌ من `expert`،
// وقرارٌ من `confirm-purchase` أو `close`. فمَن يُدخل الثلاثة يمرّ بثلاث
// معاملات، ويستحيل أن يقع «آخرُ ناقصٍ يُتمّ البيع» ذرّياً — لأن الجهوزيّة
// تُقاس بين معاملتين لا داخل واحدة.
//
// فصار بابٌ واحد يقفل الصفَّ مرّةً، ويفحص مالكيةَ كلّ حقلٍ يُلمَس، ويكتب،
// **ثمّ يُتمّ البيعَ في المعاملة نفسِها إن اكتمل**. فضغطتان متزامنتان على
// آخرِ حقلٍ ناقص تُنتجان **تحويلاً واحداً وقيدَ كلفةٍ واحداً**: الثانيةُ
// تنتظر القفل، ثمّ تقرأ `converted` فتُردّ ٤٠٩.
//
// ══ وما لا يفعله ════════════════════════════════════════════════════════
// **لا ينشئ طلبَ اعتمادِ خصمٍ إطلاقاً** (`service_discount_requests`): على
// مسار المعاينة، سعرٌ أو خصمٌ أو مجّانيّةٌ يُدخلها مخوَّلٌ **نافذةٌ فوراً**.
// والطلباتُ القديمة المعلَّقة تبقى مقروءةً وقابلةً للحسم بمسارها.
//
// **ولا مسارَ تصنيعٍ ثانٍ**: الإتمامُ ينادي `confirmPurchase` نفسَها بمعاملته.

/** ما يجوز لمسِه — والمنتهيةُ خارجها، بابُها نظامُ التصحيح الإداريّ. */
const COMMERCIAL_EDITABLE: FollowupStatus[] = [
  "awaiting_patient_decision", "follow_up", "price_approved_waiting_patient",
  "price_approval_pending", "purchase_approval_pending",
];

const SEALED_MESSAGE = "تمّ البيع وبدأ التصنيع — لا تُعدَّل تفاصيله من هنا."
  + " التصحيحُ من «تصحيح / إلغاء العملية».";
const CLOSED_MESSAGE = "العملية مغلقة — أعد فتحها أوّلاً إن عاد المريض.";

export interface CommercialPatch {
  /** `{kind, originalPrice, finalPrice?}` — والغيابُ يعني «لا تلمس السعر». */
  price?: { kind?: unknown; originalPrice?: unknown; finalPrice?: unknown } | null;
  expertUserId?: unknown;
  decision?: unknown;
  /** إلزاميّ مع `not_bought` — الواقعةُ الإنسانية. */
  notBoughtReason?: unknown;
  note?: string | null;
}

export interface CommercialResult {
  followup: FollowupRow;
  /** ما بقي ناقصاً لإتمام البيع — فارغةٌ تعني «مكتمل». */
  missing: CommercialField[];
  converted: boolean;
  workOrderId: number | null;
  closed: boolean;
  /** الحقولُ التي تغيّرت فعلاً — للتدقيق وللرسالة. */
  changed: CommercialField[];
}

/**
 * **يكتب ما لُمِس، ويُتمّ البيعَ إن اكتمل** — في معاملةٍ واحدة.
 *
 * `asDoctor` تقول إن الكاتبَ يكتب **بوصفه طبيبَ هذه المعاينة** (توقيعُها،
 * أو تصحيحُ صاحبها لاحقاً). وما يُكتب حينها مالكُه `doctor` فيُقفَل على
 * غيره. وما يكتبه الموظّفون مالكُه `staff` ويبقى لهم.
 *
 * **والمالكيةُ تُكتب مرّةً واحدة**: تصحيحُ المسؤولِ لسعرٍ يملكه الطبيبُ
 * **لا يحوّله إلى `staff`** — وإلّا صار كلُّ تصحيحٍ إداريّ باباً يُسلّم
 * القرارَ السريريَّ للاستقبال بلا أن ينتبه أحد. والمُصحِّحُ مسجَّلٌ في الحدث.
 */
export async function setCommercialFields(params: {
  followupId: number;
  patch: CommercialPatch;
  actor: Actor;
  session: CommercialSessionLike;
  asDoctor: boolean;
  /** يتحقّق أن الخبير **فعّالٌ في فرع المريض** — ويُمرَّر فتبقى الطبقةُ نقيّة. */
  validateExpert: (
    expertUserId: number, branchId: number | null,
  ) => Promise<{ ok: boolean; reason?: string }>;
  /** لقطةُ اسمٍ للخبير — للعرض في السجلّ لا للقرار. */
  expertLabel?: (expertUserId: number) => Promise<string | null>;
  tx?: any;
}): Promise<CommercialResult> {
  const patch = params.patch ?? {};
  const touchesPrice = patch.price !== undefined && patch.price !== null;
  const touchesExpert = patch.expertUserId !== undefined && patch.expertUserId !== null
    && patch.expertUserId !== "";
  const decision = parsePurchaseDecision(patch.decision);
  const touchesDecision = patch.decision !== undefined && patch.decision !== null
    && patch.decision !== "";
  if (touchesDecision && decision === null) {
    throw new FollowupError("قرار الشراء يجب أن يكون «اشترى» أو «لم يشترِ»", 400);
  }
  if (!touchesPrice && !touchesExpert && !touchesDecision) {
    throw new FollowupError("لا يوجد ما يُحفَظ", 400);
  }

  const body = async (tx: any): Promise<CommercialResult> => {
    //  قفلٌ واحد للصفّ كلِّه — نقطةُ التسلسل لكلّ حقلٍ فيه.
    const r = await tx.execute(sql`
      SELECT ${SELECT_COLS} FROM post_exam_followups
       WHERE id = ${params.followupId} FOR UPDATE
    `);
    const raw = (r.rows ?? [])[0];
    if (!raw) throw new FollowupError("المتابعة غير موجودة", 404);
    const cur = toRow(raw);
    //  **والمنتهيةُ تُردّ برسالةٍ تدلّ على البابِ الصحيح** لا بـ«تغيّرت الحالة».
    if (cur.status === "converted") throw new FollowupError(SEALED_MESSAGE, 409);
    if (isTerminal(cur.status)) throw new FollowupError(CLOSED_MESSAGE, 409);
    if (!COMMERCIAL_EDITABLE.includes(cur.status)) {
      throw new FollowupError(CONFLICT, 409);
    }

    // ── ① المالكيةُ تُفحَص **قبل أيّ كتابة** ─────────────────────────────
    const guard = (field: CommercialField, owner: FieldOwner | null,
      ownerUserId: number | null, ownerName: string | null) => {
      const allowed = canOverwriteCommercialField({
        field: { owner, ownerUserId, ownerName }, session: params.session,
      });
      if (!allowed) throw new FollowupError(ownershipRefusal(field, ownerName), 403);
    };
    if (touchesPrice) guard("price", cur.priceOwner, cur.priceOwnerUserId, cur.priceOwnerName);
    if (touchesExpert) guard("expert", cur.expertOwner, cur.expertOwnerUserId, cur.expertOwnerName);
    if (touchesDecision) {
      guard("decision", cur.purchaseDecisionOwner, cur.purchaseDecisionUserId,
        cur.purchaseDecisionName);
    }

    // ── ② التحقّق ─────────────────────────────────────────────────────────
    let offer: ReturnType<typeof computeCommercialOffer> | null = null;
    if (touchesPrice) {
      offer = computeCommercialOffer({
        kind: patch.price?.kind,
        originalPrice: patch.price?.originalPrice,
        finalPrice: patch.price?.finalPrice,
      });
      if (!offer.ok) throw new FollowupError(offer.error ?? "سعر غير صالح", 400);
    }
    let expertId: number | null = null;
    let expertName: string | null = null;
    if (touchesExpert) {
      expertId = Number(patch.expertUserId);
      if (!Number.isInteger(expertId) || expertId <= 0) {
        throw new FollowupError("الخبير غير صالح", 400);
      }
      //  **والفرعُ من صفّ المريض لا من الطلب**: `cur.branchId` هويّةٌ رسمية
      //  كُتبت عند فتح المتابعة، ولا يُقبل فرعٌ يعلنه العميل.
      const v = await params.validateExpert(expertId, cur.branchId);
      if (!v.ok) throw new FollowupError(v.reason ?? "الخبير غير صالح لهذا الفرع", 400);
      expertName = params.expertLabel ? await params.expertLabel(expertId) : null;
    }
    const reasonText = String(patch.notBoughtReason ?? "").trim();
    if (decision === "not_bought" && !reasonText) {
      throw new FollowupError("سبب عدم الشراء مطلوب", 400);
    }

    // ── ③ الكتابة ────────────────────────────────────────────────────────
    //  **المالكيةُ تُكتب مرّةً**: الفارغُ يأخذ مالكَه الآن، والمملوكُ يبقى.
    const newOwner = (existing: FieldOwner | null): FieldOwner =>
      existing ?? (params.asDoctor ? "doctor" : "staff");
    const changed: CommercialField[] = [];
    const sets: any[] = [];

    if (offer) {
      changed.push("price");
      const owner = newOwner(cur.priceOwner);
      const keepOwner = cur.priceOwner !== null;
      sets.push(sql`original_price = ${offer.originalPrice}`);
      sets.push(sql`price_kind = ${offer.kind}`);
      sets.push(sql`approved_price = ${offer.finalPrice}`);
      //  `priceSource` القائم يبقى مصدرَ العرض القديم — والجديدُ يقول
      //  «من المعاينة» للطبيب و«أُدخل عند إتمام البيع» للموظّفين، بلا
      //  قيمةٍ جديدة في العمود فلا ينكسر قارئٌ قديم.
      sets.push(sql`price_source = ${owner === "doctor" ? "exam" : "reception_set"}`);
      if (!keepOwner) {
        sets.push(sql`price_owner = ${owner}`);
        sets.push(sql`price_owner_user_id = ${params.actor.userId}`);
        sets.push(sql`price_owner_name = ${params.actor.userName}`);
      }
    }
    if (expertId !== null) {
      changed.push("expert");
      const owner = newOwner(cur.expertOwner);
      sets.push(sql`selected_expert_user_id = ${expertId}`);
      if (cur.expertOwner === null) {
        sets.push(sql`expert_owner = ${owner}`);
        sets.push(sql`expert_owner_user_id = ${params.actor.userId}`);
        sets.push(sql`expert_owner_name = ${params.actor.userName}`);
      }
    }
    //  قرارُ «اشترى» يُختَم هنا. و«لم يشترِ» يُختَم مع الإغلاق أدناه، فلا
    //  يوجد صفٌّ لحظةً واحدة يقول «لم يشترِ» وهو مفتوح.
    if (decision === "bought") {
      changed.push("decision");
      const owner = newOwner(cur.purchaseDecisionOwner);
      sets.push(sql`purchase_decision = 'bought'`);
      sets.push(sql`purchase_decision_at = NOW()`);
      if (cur.purchaseDecisionOwner === null) {
        sets.push(sql`purchase_decision_owner = ${owner}`);
        sets.push(sql`purchase_decision_user_id = ${params.actor.userId}`);
        sets.push(sql`purchase_decision_name = ${params.actor.userName}`);
      }
      //  عودةٌ عن «لم يشترِ» تمسح سببَه: نصٌّ يقول «اختار مركزاً آخر» على
      //  صفٍّ اشترى فيه المريضُ كذبٌ يبقى في السجلّ.
      sets.push(sql`not_bought_reason_text = NULL`);
    }

    let row = raw;
    if (sets.length > 0) {
      const upd = await tx.execute(sql`
        UPDATE post_exam_followups
           SET ${sql.join(sets, sql`, `)}, updated_at = NOW()
         WHERE id = ${cur.id} AND status = ${cur.status}
        RETURNING ${SELECT_COLS}
      `);
      row = (upd.rows ?? [])[0];
      if (!row) throw new FollowupError(CONFLICT, 409);
    }
    let next = toRow(row);

    // ── ④ الحدث: **حقلٌ حقلاً، بقيمته القديمة والجديدة** ─────────────────
    for (const field of changed) {
      const payload: Record<string, unknown> = { field, asDoctor: params.asDoctor };
      if (field === "price") {
        payload.oldApprovedPrice = cur.approvedPrice;
        payload.oldPriceKind = cur.priceKind;
        payload.originalPrice = next.originalPrice;
        payload.finalPrice = next.approvedPrice;
        payload.priceKind = next.priceKind;
        payload.owner = next.priceOwner;
      } else if (field === "expert") {
        payload.oldExpertUserId = cur.selectedExpertUserId;
        payload.newExpertUserId = next.selectedExpertUserId;
        payload.expertName = expertName;
        payload.owner = next.expertOwner;
      } else {
        payload.oldDecision = cur.purchaseDecision;
        payload.decision = "bought";
        payload.owner = next.purchaseDecisionOwner;
      }
      await appendEvent(tx, {
        followupId: cur.id, patientId: cur.patientId, branchId: cur.branchId,
        eventType: "commercial_field_set", fromStatus: cur.status, toStatus: cur.status,
        note: patch.note ?? null, payload, actor: params.actor,
      });
    }

    // ── ⑤ «لم يشترِ» ⟶ إغلاقٌ بلا تصنيعٍ ولا كلفةٍ ولا دينار ──────────────
    if (decision === "not_bought") {
      const closed = await closeWithoutPurchase({
        followupId: cur.id,
        //  الرمزُ الموروث محايدٌ عمداً — لا يدّعي سبباً لم يُقَل.
        reason: NOT_BOUGHT_LEGACY_REASON,
        note: patch.note ?? null,
        notBoughtReasonText: reasonText,
        decisionOwner: newOwner(cur.purchaseDecisionOwner),
        actor: params.actor, tx,
      });
      return {
        followup: closed, missing: [], converted: false, workOrderId: null,
        closed: true, changed: [...changed, "decision"],
      };
    }

    // ── ⑥ اكتمل ⟶ **يُتمّ البيعَ بالدالّة القانونية نفسِها** ─────────────
    const state = saleState({
      priceKind: next.priceKind, expertUserId: next.selectedExpertUserId,
      expertRequired: await followupNeedsExpert(tx, next),
    });
    if (next.purchaseDecision === "bought" && state.ready) {
      const out = await confirmPurchase({
        followupId: cur.id, note: patch.note ?? null, actor: params.actor,
        //  **البابُ الصريحُ للصفر**: `free` قرارٌ له صاحبٌ وسعرٌ أصليّ —
        //  لا ملفٌّ لم يُسعَّر. والنوعُ هو ما يفرّق، لا الرقم.
        allowFreeDonation: next.priceKind === "free",
        tx,
      });
      return {
        followup: out.followup, missing: [], converted: true,
        workOrderId: out.workOrderId, closed: false, changed,
      };
    }

    return {
      followup: next, missing: state.missing, converted: false,
      workOrderId: null, closed: false, changed,
    };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **هل هذا الفاعلُ هو طبيبُ معاينةِ هذه المتابعة بعينها؟**
 *
 * وهو الشرطُ الذي يجعل الكتابةَ «بوصفِ الطبيب» فتُقفَل على غيره. وطبيبٌ
 * آخر — ولو بنفس الاختصاص — يكتب بوصفه موظّفاً: توقيعُ زميله ليس مسوّدةً
 * له، ولا يجوز أن يُقفِل هو حقلاً على صاحب المعاينة.
 *
 * **ويُقرأ من `medical_exams.doctor_id`** — الرابطُ الذي كتبه التوقيع، لا
 * من دورٍ في الجلسة.
 */
export async function isExamDoctorOf(
  followupId: number, userId: number | null,
): Promise<boolean> {
  if (typeof userId !== "number") return false;
  const r = await db.execute(sql`
    SELECT 1 FROM post_exam_followups f
      JOIN medical_exams e ON e.id = f.medical_exam_id
     WHERE f.id = ${followupId} AND e.doctor_id = ${userId}
     LIMIT 1
  `);
  return (r.rows ?? []).length > 0;
}

/**
 * **مسارُ العملية** لهذه المتابعة — `exam` / `no_exam` / `null`.
 *
 * يُقرأ من حلقة الجهاز (ترحيل ٠٦٥). و`null` تعني «حلقةٌ سابقةٌ للترحيل أو
 * لا حلقة» — وتلك تبقى على أفعالها القديمة كلِّها فلا يُحبَس ملفٌّ قديم.
 */
export async function followupServicePath(followupId: number): Promise<string | null> {
  const r = await db.execute(sql`
    SELECT e.service_path FROM post_exam_followups f
      JOIN patient_device_episodes e ON e.id = f.device_episode_id
     WHERE f.id = ${followupId}
  `);
  const v = (r.rows ?? [])[0]?.service_path;
  return typeof v === "string" ? v : null;
}

/** هل هذه المتابعةُ على مسار المعاينة الجديد؟ */
export async function isExamPathFollowup(followupId: number): Promise<boolean> {
  return (await followupServicePath(followupId)) === "exam";
}

// ── إتمامُ البيع المبسّط — بابٌ واحد (المرحلة الثانية) ────────────────────
//
// ══ لماذا دالّتان صغيرتان لا منطقٌ جديد ═══════════════════════════════════
// «حفظ» يساوي «اشترى» الآن، فلا خطوةَ ثانية. لكنّ الكتابةَ الفعلية —
// المالكيةَ، والقفلَ، والذرّيةَ مع `assignManufacturing` — **هي نفسُها**
// `setCommercialFields`/`closeWithoutPurchase` بحرفهما. فهاتان الدالّتان
// تشتقّان العرضَ التجاريّ من الخصم ثم تسلّمان الأمرَ للبابين القائمين، ولا
// تكتبان صفاً واحداً بنفسهما.

/**
 * **بابا مسار المعاينة وحده — لا بابٌ عامٌّ لكلّ متابعة** (تصحيحٌ
 * 2026-08-28). عقدُ البيع المبسّط (خبيرٌ + سعرٌ أصليّ + خصمٌ = بيعٌ ذرّيّ)
 * صيغَ لمسار المعاينة (`service_path = 'exam'`) بعينه؛ صفٌّ موروثٌ —
 * متابعةٌ بلا حلقة، أو حلقةٌ من قبل ترحيل ٠٦٥ بلا `service_path` — له
 * قواعدُه القديمة الخاصّة (تفاصيلُ البيع القديمة، أو تأكيدُ الشراء المباشر)
 * ولا يجوز أن يُقرأ عبر هذا الباب الجديد ولو صادف نجاحاً شكلياً.
 *
 * فالتحقّقُ هنا **أوّلُ ما يقع، قبل أيّ اشتقاقِ سعرٍ أو قفلِ صفّ** — صفرُ
 * كتابةٍ على صفٍّ ليس له هذا الباب.
 */
async function assertExamPathFollowup(followupId: number): Promise<void> {
  if (!(await isExamPathFollowup(followupId))) {
    throw new FollowupError(
      "هذه العمليةُ ليست على مسار المعاينة المبسّط — تُستكمَل من نقاطها"
      + " القديمة المناسبة لهذا الصفّ.",
      409,
    );
  }
}

/**
 * **المبلغُ المدفوعُ الآن** — اختياريٌّ محضٌ، ويُفحَص **بعد** اشتقاق السعر
 * النهائي (`offer.finalPrice`) لأن سقفه هو ذلك الرقم بعينه.
 *
 * البيعُ والقبضُ واقعتان مختلفتان تماماً: البيعُ يُثبَّت دائماً بصرف النظر
 * عن هذا الحقل، والقبضُ **لا يُستنتَج من شيء** — لا من السعر الأصلي، ولا
 * من النهائي، ولا من الخصم. فراغٌ أو صفرٌ يعني «لم يُقبَض الآن» بدقّة، لا
 * تخميناً؛ والموظّفُ حرٌّ أن يسجّل الدفعةَ لاحقاً من نافذتها المعتادة.
 */
function parsePaidNow(raw: unknown, finalPrice: number): number {
  if (raw === undefined || raw === null || raw === "") return 0;
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    throw new FollowupError("المبلغ المدفوع الآن يجب أن يكون بالدينار الصحيح", 400);
  }
  if (n < 0) {
    throw new FollowupError("المبلغ المدفوع الآن لا يمكن أن يكون سالباً", 400);
  }
  if (n > finalPrice) {
    throw new FollowupError(
      finalPrice === 0
        ? "لا يمكن تسجيل مبلغٍ مدفوع لبيعٍ مجّانيّ"
        : "المبلغ المدفوع الآن لا يمكن أن يتجاوز السعر النهائي للبيع",
      400,
    );
  }
  return n;
}

/**
 * **إتمامُ بيعٍ مبسّط**: خبيرٌ + سعرٌ أصليّ + مقدارُ خصم = بيعٌ كامل.
 *
 * لا `priceKind` ولا `finalPrice` ولا `purchaseDecision` تُقبَل من العميل —
 * الثلاثةُ تُشتَقّ هنا (`deriveOfferFromDiscount`) ثم تُمرَّر لِ
 * `setCommercialFields` بوصفها بيانات السيرفر لا الطلب. وهي **تلمس الحقولَ
 * الثلاثة معاً دائماً** فتكتمل الجهوزيّةُ بهذا الحفظ نفسِه ذرّياً — لا حفظٌ
 * ينتظر حقلاً ثانياً.
 *
 * **وليست بوصف الطبيب أبداً** (`asDoctor: false`): هذا بابُ الاستقبال
 * والإدارة وحده، فما يُكتب هنا مالكُه `staff` دائماً حين لا مالكَ سابقاً —
 * وحارسُ المالكية القائم في `setCommercialFields` يرفض الكتابةَ فوق حقلٍ
 * يملكه الطبيبُ من صفٍّ سابقٍ لهذا التبسيط دون أن يُطلَب منه شيء إضافيّ هنا.
 *
 * **والقبضُ الاختياريّ (`paidNow`) يذرّ مع البيع نفسِه** — لا نقطةَ نداءٍ
 * ثانية ولا كاتبَ دفعةٍ جديد: البيعُ يُتمّ أوّلاً في هذه المعاملة، ثم — إن
 * كان `paidNow` موجباً — تُكتب دفعةٌ واحدة بـ`storage.createPayment`
 * القانونية **داخل المعاملة نفسِها**، بهويّةٍ من الصفّ الذي أثبته البيعُ
 * للتوّ لا من الطلب. فالبيعُ والقبضُ ينجحان معاً أو يسقطان معاً.
 */
export async function completeReceptionSale(params: {
  followupId: number;
  originalPrice: unknown;
  discountAmount: unknown;
  /**
   * **سعرٌ لكلّ جزء** (§4.cu): `[{item, originalPrice, discountAmount}]` سطرٌ لكلّ بندٍ مطلوب — ومجموعُها هو البيع.
   * إلزاميٌّ حين يتعدّد ما طُلب؛ وبندٌ واحد يقبل الأصلَ والخصمَ وحدهما كما كان.
   */
  lines?: unknown;
  expertUserId: unknown;
  /** اختياريّ محضٌ — راجع `parsePaidNow`. */
  paidNow?: unknown;
  note?: string | null;
  actor: Actor;
  session: CommercialSessionLike;
  validateExpert: (
    expertUserId: number, branchId: number | null,
  ) => Promise<{ ok: boolean; reason?: string }>;
  expertLabel?: (expertUserId: number) => Promise<string | null>;
  /** خاناتُ الجهاز التي تركها الطبيبُ فارغة — يملؤها الاستعلاماتُ في نافذة البيع (§4.cq). */
  deviceSpecs?: unknown;
  tx?: any;
}): Promise<CommercialResult & { payment: Payment | null }> {
  await assertExamPathFollowup(params.followupId);

  //  ══ **ما طُلب، ومَن يصنعه** (§4.cu) — من حلقة المتابعة: أسطرُ السعر سطرٌ لكلّ بند، والخبيرُ للقالب والغلاف الإسفنجيّ
  //  والجهاز الكامل وحدها. قراءةٌ بلا قفل للتحقّق المبكّر؛ والبيعُ نفسُه يعيد القراءةَ تحت القفل (`confirmPurchase`). ══
  const epr = await db.execute(sql`
    SELECT f.service_type, f.device_episode_id, e.requested_item, e.extra_components
      FROM post_exam_followups f LEFT JOIN patient_device_episodes e ON e.id = f.device_episode_id
     WHERE f.id = ${params.followupId}
  `);
  const ep0 = (epr.rows ?? [])[0] as any;
  const saleEpisodeId: number | null = ep0?.device_episode_id === null || ep0?.device_episode_id === undefined
    ? null : Number(ep0.device_episode_id);
  const saleItems = saleEpisodeId === null ? [] : requestedItemsOf(ep0.requested_item, ep0.extra_components);
  const expertNeeded = saleEpisodeId === null
    ? true : needsExpertOrder(ep0?.service_type, ep0?.requested_item, ep0?.extra_components);

  //  **وأطرافُ الجهاز الكامل المصنوعة في هذا الطلب** (§4.de (ب)) — سعرٌ لكلّ طرف أو سعرٌ واحد. من وصفة المعاينة الفعّالة وما حُفظ على الحلقة
  //  (القاعدةُ التي تقرؤها نافذةُ البيع نفسُها — `saleLimbsFor`)؛ قراءةٌ بلا قفلٍ للتحقّق كقراءة الطلب أعلاه.
  let saleLimbs: string[] = [];
  if (saleEpisodeId !== null && ep0?.service_type === "prosthetic" && saleItems.includes("full_device") && Array.isArray(params.lines)) {
    const ds = await import("@shared/device_specs");
    const rxm = await import("../medical/episode_prescription");
    const exam = await rxm.effectiveExamForEpisode(saleEpisodeId, undefined, "prosthetic");
    const fromExam = exam ? rxm.deviceSpecsFromPrescription("prosthetic", exam.prescription) : {};
    const merged = ds.mergeDeviceSpecs(fromExam, await rxm.storedEpisodeSpecs(saleEpisodeId));
    saleLimbs = ds.saleLimbsFor("prosthetic", merged).limbs.map((l) => l.key);
  }

  let lines: SaleLine[] | null = null;
  let offer: { ok: boolean; error?: string; kind: PriceKind | null; originalPrice: number | null; finalPrice: number | null };
  if (Array.isArray(params.lines)) {
    const parsed = parseSaleLines(params.lines, saleItems, ep0?.service_type, saleLimbs);
    if (!parsed.ok) throw new FollowupError(parsed.error, 400);
    lines = parsed.lines;
    offer = { ok: true, kind: parsed.totals.kind, originalPrice: parsed.totals.originalPrice, finalPrice: parsed.totals.finalPrice };
  } else {
    if (saleItems.length > 1) {
      throw new FollowupError("أدخل سعر كلّ جزء — حدّث الصفحة إن لم تظهر خاناتُه", 400);
    }
    const one = deriveOfferFromDiscount({
      originalPrice: params.originalPrice, discountAmount: params.discountAmount,
    });
    if (!one.ok) throw new FollowupError(one.error ?? "سعر غير صالح", 400);
    offer = one;
    if (saleItems.length === 1) {
      lines = [{ item: saleItems[0], originalPrice: one.originalPrice!, discountAmount: one.discountAmount!, finalPrice: one.finalPrice! }];
    }
  }

  //  **بعد** اشتقاق العرض التجاريّ — سقفُه `offer.finalPrice` بعينه. رفضٌ
  //  هنا يسقط الطلبَ **قبل** أن تُفتح أيّ معاملة — صفرُ كتابةٍ على قيمةٍ
  //  غير صالحة.
  const paidNow = parsePaidNow(params.paidNow, offer.finalPrice ?? 0);

  //  **والخبيرُ لما يُصنع وحده** — أجزاءٌ جاهزة لا يُسأل لها خبير، ولا يُكتب ما وصل منه.
  const expertId = Number(params.expertUserId);
  if (expertNeeded && (!Number.isInteger(expertId) || expertId <= 0)) {
    throw new FollowupError("الخبير مطلوب لإتمام البيع", 400);
  }

  //  ══ **معاملةٌ واحدة تشمل البيعَ وإلغاءَ أيّ طلبِ سعرٍ موروثٍ معلَّق**
  //  (تصحيحٌ لاحق) ═══════════════════════════════════════════════════════
  //  صفٌّ موروثٌ في `price_approval_pending` (`CONFIRMABLE` قبِلته في هذه
  //  المرحلة) قد يحمل طلبَ سعرٍ حقيقياً `pending` لم يُعتمَد بعد. فلا يجوز
  //  أن يتحوّل الملفُّ فعلاً ويبقى ذلك الطلبُ معلَّقاً — تاريخٌ مستحيل يقول
  //  «حُسم» و«ينتظر اعتماداً» معاً. **والإلغاءُ لا يقع إلا بعد أن يثبت البيعُ
  //  فعلاً** (`result.converted === true`) وفي المعاملة نفسِها: فشلُ البيع
  //  (أو أيّ خطوةٍ بعده) يُسقط الإلغاءَ معه — لا نصفَ أثر.
  const body = async (tx: any): Promise<CommercialResult & { payment: Payment | null }> => {
    //  لقطةٌ وصفيّة للحالة قبل الكتابة — **للسجلّ فقط**، لا حارسَ تزامنٍ:
    //  الحارسُ الحقيقيّ هو قفل `setCommercialFields` أدناه (`FOR UPDATE`).
    const peek = await tx.execute(sql`
      SELECT status FROM post_exam_followups WHERE id = ${params.followupId}
    `);
    const beforeStatus = (peek.rows ?? [])[0]?.status ?? null;

    let specsWrite: { epId: number; specs: Record<string, unknown> } | null = null;
    //  ══ **لا «اشترى» قبل أن تمتلئ خاناتُ الجهاز** (قرارُ المالك ٢٠٢٦-١٠-٠٨، §4.cq) ══
    //  الطبيبُ يملؤها في وصفته أو الاستعلاماتُ هنا؛ وما لا يخصّ الجهاز «لا ينطبق». **وقبل أيّ كتابة** — فالرفضُ لا يترك أثراً،
    //  وما يُملأ هنا يُحفظ على الحلقة في المعاملة نفسِها فيسقط معها إن سقط البيع. وكلمةُ الطبيب تغلب (`mergeDeviceSpecs`).
    {
      const fr = await tx.execute(sql`SELECT device_episode_id, service_type FROM post_exam_followups WHERE id = ${params.followupId}`);
      const epRaw = (fr.rows ?? [])[0]?.device_episode_id;
      const kind = (fr.rows ?? [])[0]?.service_type;
      const ds = await import("@shared/device_specs");
      if (epRaw !== null && epRaw !== undefined && ds.isDeviceKind(kind)) {
        const epId = Number(epRaw);
        const rxm = await import("../medical/episode_prescription");
        const stored = await rxm.storedEpisodeSpecs(epId, tx);
        const exam = await rxm.effectiveExamForEpisode(epId, tx, kind);
        const fromExam = exam ? rxm.deviceSpecsFromPrescription(kind, exam.prescription) : {};
        //  **وما كتبه الطبيبُ لا يُكتب فوقه ولا تُحفظ له نسخةٌ ثانية** — النافذةُ تملأ الفراغَ وحده.
        //  **وبالجهة** (§4.de): خانةُ جهةٍ كتبها الطبيبُ لجهتها أو للطرفين معاً لا تُكتب فوقها (`specResolved`).
        const incoming = Object.fromEntries(Object.entries(ds.cleanSaleSpecsInput(params.deviceSpecs, kind)).filter(([k]) => !ds.specResolved(fromExam, k)));
        const nextStored = { ...stored, ...incoming };
        const merged = ds.mergeDeviceSpecs(fromExam, nextStored);
        //  **وما يُملأ هنا من قائمته** (قرارُ المالك ٢٠٢٦-١٠-١٢، §4.dw) — وما حُفظ على الجهاز من قبل يبقى مقبولاً.
        const badChoice = ds.saleSpecChoiceProblems(kind, incoming, merged, stored);
        if (badChoice.length) {
          const { specChoiceMessage } = await import("@shared/limb_specs");
          throw new FollowupError(specChoiceMessage(badChoice), 400);
        }
        const missing = ds.missingSaleSpecs(kind, merged);
        if (missing.length) throw new FollowupError(ds.saleSpecsMessage(kind, missing), 400);
        //  **والكتابةُ بعد البيع لا قبله** — قراءةٌ هنا بلا قفل، والحلقةُ تُقفَل في ترتيبها القائم داخل البيع نفسِه
        //  (`assignManufacturing`)، فلا يتغيّر ترتيبُ الأقفال الذي يحرسه `test:lock-conflict-race`.
        if (Object.keys(incoming).length) specsWrite = { epId, specs: nextStored };
      }
    }

    const result = await setCommercialFields({
      followupId: params.followupId,
      patch: {
        price: { kind: offer.kind, originalPrice: offer.originalPrice, finalPrice: offer.finalPrice },
        ...(expertNeeded ? { expertUserId: expertId } : {}),
        decision: "bought",
        note: params.note ?? null,
      },
      actor: params.actor,
      session: params.session,
      asDoctor: false,
      validateExpert: params.validateExpert,
      expertLabel: params.expertLabel,
      tx,
    });

    //  السعرُ والخبيرُ والقرارُ الثلاثة تُلمَس معاً دائماً في هذا الباب،
    //  فناقصةً بعد هذا الحفظ تناقضٌ منطقيّ لا حالةً شرعية — تُقال صراحةً
    //  بدل أن يعود البيعُ «معلَّقاً» بصمت. **وهذا الرميُ يُسقط المعاملةَ
    //  كلَّها** فلا يُلغى طلبُ سعرٍ لبيعٍ لم يقع. **والضغطةُ المزدوجة**
    //  (إعادةُ إرسالٍ بعد بيعٍ نجح فعلاً) تصطدم بحارس `setCommercialFields`
    //  نفسِه أعلاه (`status === 'converted'` ⟶ ٤٠٩) — فلا قبضٌ ثانٍ يُكتب.
    if (!result.converted) {
      throw new FollowupError(
        "تعذّر إتمام البيع" + (result.missing.length
          ? ` — بيانات ناقصة: ${missingLabel(result.missing)}`
          : ""),
        409,
      );
    }

    if (specsWrite) {
      const { setEpisodeDeviceSpecsTx } = await import("../device_episodes/store");
      await setEpisodeDeviceSpecsTx(tx, { episodeId: specsWrite.epId, specs: specsWrite.specs });
    }
    //  ══ **وسعرُ كلّ جزء على الجهاز** (ترحيل ١١٧) — في معاملة البيع، ومجموعُها ما قُيِّد. ══
    if (lines && result.followup.deviceEpisodeId !== null) {
      const { setEpisodeSaleLinesTx } = await import("../device_episodes/store");
      await setEpisodeSaleLinesTx(tx, { episodeId: result.followup.deviceEpisodeId, lines });
    }

    await cancelPendingPriceRequestsTx(tx, {
      followupId: params.followupId, patientId: result.followup.patientId,
      branchId: result.followup.branchId,
      fromStatus: beforeStatus, toStatus: "converted",
      decisionNote: "أُلغي تلقائياً بإتمام البيع عبر المسار المبسّط",
      eventNote: "أُلغي بإتمام البيع عبر المسار المبسّط — لا يُعدّ رفضاً للسعر",
      actor: params.actor,
    });

    // ══ القبضُ الاختياريّ — **بعد** أن يثبت البيعُ فعلاً، وفي المعاملة
    // نفسِها ═══════════════════════════════════════════════════════════
    //  `paidNow === 0` ⟶ لا دفعةَ إطلاقاً — لا صفراً ملفَّقاً ولا دفعةً
    //  فارغة. والهويّةُ كلُّها من `result.followup` — الصفّ الذي أثبته
    //  البيعُ للتوّ تحت القفل، لا من جسم الطلب.
    let payment: Payment | null = null;
    if (paidNow > 0) {
      const sold = result.followup;
      //  ══ **هويّةُ الجهاز المباع بعينه — لا رصيدَ غيرَ مخصَّص هنا**
      //  (تصحيحٌ لاحق) ═══════════════════════════════════════════════════
      //  هذه ليست نافذةَ الدفعة العامّة ولا تسويةَ رصيدٍ تاريخيّ — هذا قبضٌ
      //  يُدخله الموظّفُ **في لحظة إتمام بيع جهازٍ بعينه**. فدفعتُه يجب أن
      //  تُنسَب إلى **تلك الحلقة بعينها**، لا «رصيدٌ غيرُ مخصَّص» يبتلع
      //  هويّتها — فخلافاً لنافذة الدفعة العامّة (التي تبقي سلوكَها القديم
      //  للرصيد غير المخصَّص كما هو، بلا مساس)، `deviceEpisodeId === null`
      //  هنا التباسٌ لا واقعةٌ صحيحة، ويُردّ كبقيّة الهويّة الناقصة. وسقوطُ
      //  أيٍّ من الثلاثة يُسقط المعاملةَ كلَّها — **البيعُ معها** — فلا
      //  تُكتب دفعةٌ لا يُعرَف صاحبُها.
      if (sold.caseId === null || sold.branchId === null || sold.deviceEpisodeId === null) {
        throw new FollowupError(
          "تعذّر إتمام البيع مع تسجيل الدفعة لأن هوية الجهاز غير مكتملة —"
          + " لم تُحفظ العملية. حدّث الملف وحاول مرة أخرى.",
          409,
        );
      }
      payment = await storage.createPayment({
        patientId: sold.patientId,
        branchId: sold.branchId,
        caseId: sold.caseId,
        deviceEpisodeId: sold.deviceEpisodeId,
        amount: paidNow,
        paymentTreatmentType: DEVICE_PAYMENT_TAGS[sold.serviceType],
        notes: "دفعة عند إتمام البيع",
      } as any, tx);
    }

    return { ...result, payment };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **«لم يشترِ» — فعلٌ منفصل، بسببٍ حرٍّ إلزاميّ.**
 *
 * يُغلق الملفَّ بلا تصنيعٍ ولا كلفةٍ ولا دينار عبر `closeWithoutPurchase`
 * نفسِها (الرمزُ الموروثُ المحايد `other` في `closed_reason`، والواقعةُ
 * الإنسانية الحقيقية في `not_bought_reason_text`).
 *
 * **ومالكيةُ القرار تُحفَظ إن وُجدت** — نفسُ قاعدة «تُكتب مرّةً واحدة»: صفٌّ
 * قرارُه محفوظٌ سلفاً (نادراً: صفٌّ عبَره طريقٌ قديم قبل هذا التبسيط) يبقي
 * مالكَه القائم، ولا يصير كلُّ استخدامٍ لهذا الباب يسلّم الملكيةَ للاستقبال
 * بصمت. وحارسُ `closeWithoutPurchase` الداخليّ (`assertMayOverwrite`) يرفض
 * قلبَ قرارٍ مملوكٍ لغير صاحبه أو للمسؤول العام.
 */
export async function completeReceptionNotBought(params: {
  followupId: number;
  reason: unknown;
  note?: string | null;
  actor: Actor;
  session: CommercialSessionLike;
  tx?: any;
}): Promise<FollowupRow> {
  await assertExamPathFollowup(params.followupId);

  const reasonText = String(params.reason ?? "").trim();
  if (!reasonText) throw new FollowupError("سبب عدم الشراء مطلوب", 400);

  const body = async (tx: any) => {
    const peek = await tx.execute(sql`
      SELECT purchase_decision_owner FROM post_exam_followups WHERE id = ${params.followupId}
    `);
    const existingOwner = parseFieldOwner((peek.rows ?? [])[0]?.purchase_decision_owner);
    return closeWithoutPurchase({
      followupId: params.followupId,
      reason: NOT_BOUGHT_LEGACY_REASON,
      note: params.note ?? null,
      notBoughtReasonText: reasonText,
      decisionOwner: existingOwner ?? "staff",
      session: params.session,
      actor: params.actor,
      tx,
    });
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ── الطوابير ─────────────────────────────────────────────────────────────

const scopeClause = (scope: number[] | null) =>
  scope === null ? sql`TRUE`
    : scope.length === 0 ? sql`FALSE`
      : sql`f.branch_id IN (${sql.join(scope.map((b) => sql`${b}`), sql`, `)})`;

/** شاشةُ «متابعة ما بعد المعاينة». `scope === null` = مسؤول، كل الفروع. */
export async function listFollowups(params: {
  scope: number[] | null;
  filter?: string;
}): Promise<any[]> {
  const f = params.filter ?? "all";
  const filterClause =
    f === "due_today" ? sql`f.status IN ('awaiting_patient_decision','follow_up')
        AND f.next_follow_up_at IS NOT NULL
        AND f.next_follow_up_at::date <= (NOW() AT TIME ZONE 'Asia/Baghdad')::date`
      : f === "overdue" ? sql`f.status IN ('awaiting_patient_decision','follow_up')
        AND f.next_follow_up_at IS NOT NULL
        AND f.next_follow_up_at::date < (NOW() AT TIME ZONE 'Asia/Baghdad')::date`
        : f === "awaiting_patient_decision" ? sql`f.status = 'awaiting_patient_decision'`
        //  **«يرغب بالشراء»**: قرارُ المريض سُجّل والبيعُ لم يُتمّ بعد. وهو
        //  طابورُ عملِ الاستعلامات الحقيقي — لا حالةٌ في آلة حالات.
        : f === "wants_purchase" ? sql`f.purchase_interest_at IS NOT NULL
            AND f.status NOT IN ('converted', 'closed_without_purchase')`
          //  **سلّةُ القديم**: الحالات الثلاث الموروثة في مرشِّحٍ واحد،
          //  فلا تتصدّر الشاشةَ بأسماءٍ لا يفهمها الموظّف.
          : f === "legacy" ? sql`f.status IN ('price_approval_pending',
              'price_approved_waiting_patient', 'purchase_approval_pending')`
            : f === "price_approval_pending" ? sql`f.status = 'price_approval_pending'`
              : f === "price_approved_waiting_patient" ? sql`f.status = 'price_approved_waiting_patient'`
                : f === "purchase_approval_pending" ? sql`f.status = 'purchase_approval_pending'`
                  : f === "follow_up" ? sql`f.status = 'follow_up'`
                    : f === "closed_without_purchase" ? sql`f.status = 'closed_without_purchase'`
                      : sql`f.status NOT IN ('converted')`;

  const r = await db.execute(sql`
    SELECT f.id, f.patient_id, f.branch_id, f.service_type, f.status,
           f.approved_price, f.price_source, f.next_follow_up_at,
           f.no_scheduled_follow_up, f.last_reason, f.last_note, f.last_contact_at,
           f.closed_reason, f.created_at,
           f.purchase_interest_at, f.purchase_interest_by_name,
           p.name AS patient_name, p.patient_code, p.phone,
           b.name AS branch_name,
           e.signed_at AS exam_signed_at, e.doctor_name AS exam_doctor_name
      FROM post_exam_followups f
      JOIN patients p ON p.id = f.patient_id
      LEFT JOIN branches b ON b.id = f.branch_id
      LEFT JOIN medical_exams e ON e.id = f.medical_exam_id
     -- **والمحذوفُ يخرج من قائمة المتابعات** (ترحيل 068): صفُّها باقٍ
     -- ويعود بعينه عند الاستعادة، ولا يُتَّصَل بمريضٍ أُخرج من النظام.
     WHERE p.deleted_at IS NULL AND ${scopeClause(params.scope)} AND ${filterClause}
     ORDER BY
       --  **الرايةُ ترفع الملفَّ إلى الرأس**: مريضٌ قال للطبيب «أريده
       --  اليوم» يُتَّصَل به قبل مَن ينتظر موعدَ متابعةٍ بعد أسبوع.
       CASE WHEN f.purchase_interest_at IS NULL THEN 1 ELSE 0 END,
       CASE WHEN f.next_follow_up_at IS NULL THEN 1 ELSE 0 END,
       f.next_follow_up_at ASC, f.id DESC
     LIMIT 500
  `);
  return (r.rows ?? []).map((x: any) => ({
    id: Number(x.id), patientId: Number(x.patient_id),
    patientCode: x.patient_code, patientName: x.patient_name, phone: x.phone,
    branchId: x.branch_id === null ? null : Number(x.branch_id),
    branchName: x.branch_name, serviceType: x.service_type, status: x.status,
    approvedPrice: Number(x.approved_price ?? 0), priceSource: x.price_source,
    nextFollowUpAt: x.next_follow_up_at, noScheduledFollowUp: Boolean(x.no_scheduled_follow_up),
    lastReason: x.last_reason, lastNote: x.last_note, lastContactAt: x.last_contact_at,
    closedReason: x.closed_reason, createdAt: x.created_at,
    purchaseInterestAt: x.purchase_interest_at ?? null,
    purchaseInterestByName: x.purchase_interest_by_name ?? null,
    examSignedAt: x.exam_signed_at, examDoctorName: x.exam_doctor_name,
  }));
}

/**
 * «بانتظار موافقتي» — للطبيب والمسؤول. **تعديلاتُ السعر وحدها**.
 *
 * وكانت تحمل معها طابورَ «اعتماد الشراء»: مهامٌّ روتينية لا قرارَ سريرياً
 * فيها، تُغرق شاشة الطبيب وتحبس الفرع حتى يفرغ لها. فخرجت — والاعتماد
 * الباقي اعتمادٌ حقيقي: رقمٌ وقّعه الطبيب يُطلب تغييرُه.
 */
export async function listPendingApprovals(scope: number[] | null): Promise<{
  priceApprovals: any[];
}> {
  const prices = await db.execute(sql`
    SELECT f.id AS followup_id, f.patient_id, f.service_type, f.branch_id, f.approved_price,
           p.name AS patient_name, p.patient_code, b.name AS branch_name,
           r.id AS request_id, r.current_price, r.proposed_price, r.reason,
           r.note, r.requested_by_name, r.requested_at
      FROM price_change_requests r
      JOIN post_exam_followups f ON f.id = r.followup_id
      JOIN patients p ON p.id = f.patient_id
      LEFT JOIN branches b ON b.id = f.branch_id
     WHERE r.status = 'pending' AND p.deleted_at IS NULL AND ${scopeClause(scope)}
     ORDER BY r.requested_at ASC LIMIT 200
  `);
  return {
    priceApprovals: (prices.rows ?? []).map((x: any) => ({
      followupId: Number(x.followup_id), requestId: Number(x.request_id),
      patientId: Number(x.patient_id),
      patientCode: x.patient_code, patientName: x.patient_name,
      branchId: x.branch_id === null ? null : Number(x.branch_id),
      branchName: x.branch_name, serviceType: x.service_type,
      currentPrice: Number(x.current_price), proposedPrice: Number(x.proposed_price),
      reason: x.reason, note: x.note, requestedByName: x.requested_by_name,
      requestedAt: x.requested_at,
    })),
  };
}

/**
 * **مرضى هذا الطبيب الذين اشتروا مؤخّراً — قراءةٌ محضة، بلا فعلٍ مطلوب.**
 *
 * ══ لماذا لا نظامَ تنبيهاتٍ عامّ ═══════════════════════════════════════
 * في الريبو قناتان: تلغرام للمالك، وصندوقُ رسائلِ المرضى. وليست فيه بنيةُ
 * تنبيهاتٍ داخلية للموظّفين — وبناءُ واحدةٍ لأجل سطرٍ يقرأه الطبيب مرّةً
 * في اليوم كلفةٌ لا تُسترَدّ. فالمعلومة تُوضَع **حيث يقف الطبيب أصلاً**:
 * قائمةُ عمله. لا صندوقَ يُقرأ ولا رايةَ تُطفأ ولا شيءَ يُضغط.
 *
 * وكلُّ سطرٍ يجيب عن أسئلته الأربعة: **مَن اشترى · ماذا · بكم · ومَن حدّد
 * ذلك السعر**. فإن رأى رقماً يخالف ما كتبه في معاينته عرف مَن يسأل — بلا
 * أن يملك حقَّ الاعتراض عليه، لأن القرار التجاري ليس قراره.
 *
 * والفاعلان يُقرآن من **دفتر الأحداث** لا من أعمدةٍ جديدة: `converted` لا
 * يحمل مَن أكّده، والحدثُ يحمله. فلا عمودَ يُضاف ليكرّر ما هو مكتوب.
 */
export async function recentPurchasesForDoctor(params: {
  doctorUserId: number; scope: number[] | null; days?: number; limit?: number;
}): Promise<any[]> {
  const days = Number.isFinite(params.days) ? Number(params.days) : 30;
  const limit = Number.isFinite(params.limit) ? Number(params.limit) : 50;
  const r = await db.execute(sql`
    SELECT f.id, f.patient_id, f.service_type, f.branch_id, f.approved_price,
           f.price_source, f.converted_at, f.converted_work_order_id,
           p.name AS patient_name, p.patient_code,
           b.name AS branch_name,
           e.case_type, e.device_cost AS exam_device_cost,
           conf.actor_name AS confirmed_by_name,
           pset.actor_name AS price_set_by_name,
           pset.created_at AS price_set_at,
           pset.payload AS price_payload
      FROM post_exam_followups f
      JOIN medical_exams e ON e.id = f.medical_exam_id
      JOIN patients p ON p.id = f.patient_id
      LEFT JOIN branches b ON b.id = f.branch_id
      LEFT JOIN LATERAL (
        SELECT actor_name FROM post_exam_followup_events
         WHERE followup_id = f.id
           AND event_type IN ('purchase_confirmed', 'purchase_approved')
         ORDER BY id DESC LIMIT 1
      ) conf ON TRUE
      LEFT JOIN LATERAL (
        SELECT actor_name, created_at, payload FROM post_exam_followup_events
         WHERE followup_id = f.id AND event_type = 'commercial_price_set'
         ORDER BY id DESC LIMIT 1
      ) pset ON TRUE
     WHERE e.doctor_id = ${params.doctorUserId}
       AND p.deleted_at IS NULL
       AND f.status = 'converted'
       AND f.converted_at IS NOT NULL
       AND f.converted_at >= NOW() - (${days} || ' days')::interval
       AND ${scopeClause(params.scope)}
     ORDER BY f.converted_at DESC
     LIMIT ${limit}
  `);
  return (r.rows ?? []).map((x: any) => ({
    followupId: Number(x.id), patientId: Number(x.patient_id),
    patientName: x.patient_name, patientCode: x.patient_code,
    branchId: x.branch_id === null ? null : Number(x.branch_id),
    branchName: x.branch_name,
    serviceType: x.service_type, caseType: x.case_type,
    finalPrice: Number(x.approved_price ?? 0), priceSource: x.price_source,
    //  سعرُ المعاينة كما وقّعه هو — فيرى الفرقَ بلا حساب.
    examDeviceCost: x.exam_device_cost === null || x.exam_device_cost === undefined
      ? null : Number(x.exam_device_cost),
    purchasedAt: x.converted_at, workOrderId: x.converted_work_order_id === null
      ? null : Number(x.converted_work_order_id),
    confirmedByName: x.confirmed_by_name ?? null,
    //  **ولا يُذكَر مَن حدّد السعر إلّا إن حُدِّد فعلاً**: ملفٌّ بيع بسعر
    //  المعاينة بلا تدخّل يبقى حقلُه فارغاً لا «—» ملفَّقاً.
    priceSetByName: x.price_set_by_name ?? null,
    priceSetAt: x.price_set_at ?? null,
    priceChange: x.price_payload ?? null,
  }));
}

/**
 * **الخدماتُ التي يحكمها ملفُّ متابعةٍ حيّ** — خريطةُ (مريض ⟶ خدمات).
 *
 * ══ الباب المكرَّر الذي تغلقه ═══════════════════════════════════════════
 * سجلُّ المرضى كان يعرض «تخصيص وإسناد خبير» لكلّ خدمةٍ قرّرها الطبيب ولا
 * أمرَ بناءٍ لها — **بلا أن يعرف أن للمريض ملفَّ متابعةٍ حيّاً يحكمها**.
 * فيضغطه الموظّف، ويردّه الخادمُ بـ409 «لديه متابعة حيّة». بابان ظاهران،
 * وأحدُهما ينتهي دائماً برسالة خطأ.
 *
 * فالشاشةُ تسأل هذه النقطةَ أوّلاً وتُخفي البابَ الذي سيُردّ. **والحارسُ في
 * الخادم لم يُمسّ**: هو الحقيقة، وهذا إخفاءُ زرٍّ لا استبدالُ حراسة.
 *
 * والمنتهيتان خارجها: المُحوَّل صار له أمرُ تصنيع، والمغلق لا يحكم شيئاً —
 * فيعود بابُ التخصيص القديم مشروعاً لمن أُغلق ملفُّه ثم أُعيد فتحُ خدمته
 * بمسارٍ آخر.
 */
export async function governedServices(
  scope: number[] | null,
): Promise<Record<number, string[]>> {
  const r = await db.execute(sql`
    SELECT f.patient_id, f.service_type
      FROM post_exam_followups f
     WHERE f.status NOT IN ('converted', 'closed_without_purchase')
       AND ${scopeClause(scope)}
     LIMIT 5000
  `);
  const out: Record<number, string[]> = {};
  for (const x of (r.rows ?? []) as any[]) {
    const pid = Number(x.patient_id);
    (out[pid] ||= []).push(String(x.service_type));
  }
  return out;
}

export { isTerminal };
export type { FollowupReason, FollowupStatus };
