// طابورُ «بانتظار الحسم / تم الحسم» — طبقةُ القراءة. (المرحلة الخامسة)
//
// ══ نموذجُ قراءةٍ فوق حقائق قائمة — لا كتابةَ هنا أبداً ═══════════════════
// هذا الملفّ **لا يكتب شيئاً**. الكتابةُ الوحيدة تبقى عبر البابين القائمين
// (`completeReceptionSale`/`completeReceptionNotBought` في `./store.ts`،
// المرحلة الثانية) اللذين يُنادَيان من `/api/followups/:id/complete-sale`
// و`/api/followups/:id/not-bought` — هذا الملفّ يقرأ أثرَهما فقط.
//
// ══ لماذا ملفٌّ مستقلّ لا دوالٌّ تُضاف إلى `store.ts` ═══════════════════════
// `store.ts` (٢٦٠٠+ سطر) طبقةُ الحالة والانتقالات — كلُّ دالّةٍ فيه تقفل
// صفّاً وتكتب. وهذا طابورُ **قراءةٍ فقط**، بشكلٍ مختلف تماماً (فلترةٌ
// بالفرع والتصنيف، ترقيمٌ، عدٌّ دقيق) — فصله يُبقي كلَّ ملفٍّ على مسؤوليةٍ
// واحدة، ويمنع تضخّم `store.ts` أكثر.
//
// ══ يتيمةٌ (بلا حلقة) أو حلقتُها `service_path='exam'` — LEFT JOIN + شرطُ
// أهليّةٍ صريح، لا INNER JOIN (تصحيحٌ حيّ — شكلُ الإنتاج للمريض ٢٥٣٤) ══════
// `isExamPathFollowup` في `store.ts` تنضمّ إلى `patient_device_episodes`
// بـ`JOIN` داخليّ + `service_path='exam'` — فمتابعةٌ بلا حلقةٍ
// (`device_episode_id IS NULL`، ممكنةٌ فعلاً: `claimAwaitingEpisodeForExam`
// قد تُرجع `null` حين لا حلقةَ `awaiting_exam` منتظرة لحظةَ التوقيع) **ليست**
// على مسار المعاينة بذلك الفحص، رغم أن معاينةً حقيقية وقّعتها ومتابعةً حقيقية
// فتحها التوقيع — وهي **متابعةٌ حيّة غيرُ طرفيّة** بقيت غائبةً عن هذا الطابور
// تماماً، فبقيت غيرَ محسومة إلى الأبد ولا أحد يراها إلّا مَن يفتح ملفَّ
// المريض بنفسه. `isExamPathFollowup` نفسُها **لا تتغيّر** — الأبوابُ
// القانونية (`/complete-sale`, `/not-bought`) تبقى تردّ صفّاً يتيماً كهذا
// (409، مسارُه القديم) بحرفها؛ هذا الطابورُ وحده يتّسع ليُظهر الصفَّ **دون
// أن يعرض له أفعال المسار الحديث** (`examPath` أدناه، والحراسة في
// `routes.ts`).
//
// فالحدُّ صار: **يتيمةٌ (`device_episode_id IS NULL`) أو حلقتُها
// `service_path = 'exam'`** — حلقةٌ من مسارٍ آخر (`no_exam`) أو حلقةٌ
// موروثة (`service_path IS NULL`، ما قبل ترحيل ٠٦٥) تبقى مستبعدةً بحرفها،
// وهذا ما يفرضه شطرُ `de.service_path = 'exam'` وحده حين توجد حلقة.
//
// ══ العدُّ حيٌّ لا مشتقّاً من طول قائمة ═════════════════════════════════════
// كلُّ دالّة عدٍّ هنا `COUNT(*)` من القاعدة. **بلا `LIMIT` افتراضيّ صامت**:
// لو طُلب ترقيمٌ (`limit`/`offset`) يُطبَّق على صفوف العرض فقط، والعدُّ
// الإجماليُّ يبقى استعلاماً مستقلاً لا يتأثّر — فلا يُخفي طابورٌ طويلٌ مريضاً
// عن العدّاد لمجرّد أنه تجاوز صفحةً.

import { sql } from "drizzle-orm";
import { normalizeExtraComponents } from "@shared/prosthetic_parts";
import { db } from "../db";
import { TERMINAL_STATUSES } from "@shared/followup";
import { parseFieldOwner, type FieldOwner } from "@shared/commercial";

export type DecisionQueueServiceType = "prosthetic" | "medical_support";
export type DecisionQueueResultKind = "bought" | "not_bought";

export interface DecisionQueueScopeFilter {
  /** `null` = مسؤول، كلّ الفروع. مصفوفةٌ فارغة = لا فرعَ يصله (يُردّ صفراً). */
  scope: number[] | null;
  /** فلترةٌ صريحة بفرعٍ واحد — تُفحَص مطابقتُها لـ`scope` في طبقة النقاط. */
  branchId?: number | null;
  serviceType?: DecisionQueueServiceType | null;
  limit?: number;
  offset?: number;
}

const scopeClause = (scope: number[] | null) =>
  scope === null
    ? sql`TRUE`
    : scope.length === 0
      ? sql`FALSE`
      : sql`f.branch_id IN (${sql.join(scope.map((b) => sql`${b}`), sql`, `)})`;

const filterClause = (f: DecisionQueueScopeFilter) => {
  const parts = [scopeClause(f.scope)];
  if (f.branchId != null) parts.push(sql`f.branch_id = ${f.branchId}`);
  if (f.serviceType) parts.push(sql`f.service_type = ${f.serviceType}`);
  return sql.join(parts, sql` AND `);
};

const limitOffsetClause = (f: DecisionQueueScopeFilter) =>
  f.limit != null ? sql`LIMIT ${f.limit} OFFSET ${f.offset ?? 0}` : sql``;

//  «بانتظارٌ» = ليست إحدى الحالات الطرفيّة — نفسُ `isWaitingStatus`
//  (`shared/decision_queue.ts`) لكن كشرطِ SQL: يستحيل تمرير قائمة JS إلى
//  محرّك القاعدة هنا، فتُكتب حرفياً IN (...) بنفس القائمة المصدر الواحد.
const NOT_TERMINAL = sql`f.status NOT IN (${sql.join(
  TERMINAL_STATUSES.map((s) => sql`${s}`), sql`, `,
)})`;

//  «يتيمةٌ أو على مسار المعاينة» — شرطُ الأهليّة المشترك بين الطابورين
//  (راجع الشرحَ أعلى الملفّ). يُستعمَل في `WHERE` بعد `LEFT JOIN
//  patient_device_episodes de` — لا يصلح مع `INNER JOIN`.
const EXAM_PATH_OR_ORPHAN = sql`(f.device_episode_id IS NULL OR de.service_path = 'exam')`;

//  ══ **«بانتظار الحسم» لمن لم يُبَع جهازُه فعلاً — لا لمن بِيع** ═══════════
//  الشرطُ كان الحالةَ وحدها (`NOT_TERMINAL`). و«حُسم» يكتبه `confirmPurchase`
//  ذرّياً مع البيع، فالقاعدتان تتطابقان **ما دام كلُّ بيعٍ يمرّ به**. ولا
//  يمرّ به دائماً: الشكلُ المُعادُ إنتاجُه حيّاً على النقاط الحقيقية —
//  معاينةٌ تُوقَّع **قبل** أن يفتح الاستقبالُ طلبَ جهاز (متابعةٌ يتيمة،
//  `device_episode_id IS NULL` — شكلُ الإنتاج الموصوف أعلى هذا الملفّ)،
//  ثمّ يبيع الاستقبالُ جزءاً حقيقياً من بابِ «بلا معاينة»
//  (`POST /api/no-exam/device-sale`): أمرُ بناءٍ مفتوح، وحلقةٌ في التصنيع،
//  ومالٌ مقيَّد — **والمتابعةُ اليتيمةُ باقيةٌ في الطابور ومحسوبةٌ في الشارة**،
//  تعرض «اشترى» على مريضٍ اشترى بالفعل.
//
//  ولهذا الشكلِ بعينه قاعدةٌ مكتوبةٌ في المستودع أصلاً:
//  `ensureFollowupForSignedExam` **ترفض إنشاءَ** متابعةٍ يتيمة حين يوجد
//  «أيُّ أمرِ بناءٍ في التاريخ» لهذا (المريض، الخدمة). لكنّ البيعَ هنا وقع
//  **بعد** الإنشاء، فلم يرَه حارسُ الإنشاء قطّ — فتُطبَّق القاعدةُ نفسُها
//  عند القراءة.
//
//  ══ ما هو «البيعُ الفعليّ القائم» — مفرداتُ المستودع لا تعريفٌ جديد ══════
//  نفسُ زوج `server/medical/cancel_exam.ts` بحرفه (حارسُ «بِيع فلا تُلغى
//  المعاينة»): **حالةُ الحلقة** `in_manufacturing`/`delivered`، **أو** أمرُ
//  بناءٍ قائم — «الحالةُ لقطةٌ قد تتأخّر، والأمرُ واقعةٌ لا تُنكَر».
//
//  ══ والمُبطَلُ إدارياً ليس بيعاً قائماً ═════════════════════════════════
//  «تراجعٌ عن الشراء فقط» (٤.n) يعكس الكلفة ويُبطل الأمر
//  (`admin_void_reversal_id`) ويعيد الحلقةَ `examined` والمتابعةَ
//  `awaiting_patient_decision` — **عمداً ليُعاد حسمُها**. فاستثناؤه شرطُ
//  صحّةٍ لا تساهل: بدونه يختفي صفٌّ أُعيد للطابور بقرارٍ صريح.
//  والحدُّ هو **هل عاد المال**: الإبطالُ الإداريّ يعكس القيد، و`cancelOrder`
//  العاديّ لا يعكسه صراحةً («ولا عكسٌ مالي هنا») — فذاك بيعٌ وقع ويبقى.
const NO_STANDING_SALE = sql`(
  CASE WHEN f.device_episode_id IS NULL THEN
    --  يتيمةٌ بلا هويّة جهاز: قاعدةُ ensureFollowupForSignedExam نفسُها.
    NOT EXISTS (
      SELECT 1 FROM prosthetic_work_orders wo
       WHERE wo.patient_id = f.patient_id
         AND wo.service_type = f.service_type
         AND COALESCE(wo.purpose, 'initial_build') = 'initial_build'
         AND wo.admin_void_reversal_id IS NULL
    )
  ELSE
    --  ولها حلقةٌ ⟶ **حلقتُها هي وحدها**، لا (مريض + قسم): العائدُ يملك
    --  أكثر من جهاز، ونسبةُ بيعِ أحدِهما إلى طلبِ الآخر هي بعينها ما يمنعه
    --  قطارُ الإصلاح (4.p/4.q).
    de.status NOT IN ('in_manufacturing', 'delivered')
    AND NOT EXISTS (
      SELECT 1 FROM prosthetic_work_orders wo
       WHERE wo.device_episode_id = f.device_episode_id
         AND COALESCE(wo.purpose, 'initial_build') = 'initial_build'
         AND wo.admin_void_reversal_id IS NULL
    )
  END
)`;

//  ══ **«اشترى جزءاً من «شراء جزء» بعد هذه المعاينة»** (§4.jz — واقعةُ سليمة صباح فرحان ٢٠٢٦-١٢-١٩) ══
//  الطبيبُ وقّع، ثمّ بِيع الجزءُ من بابِ «بلا معاينة» بدل «إتمام البيع» — فصار للمريض جهازٌ ثانٍ عليه البيع، وبقي
//  جهازُ المعاينة «لم يُبَع» والصفُّ هنا. **لا يُخفى الصفّ** (العائدُ يملك أكثر من جهاز، و`NO_STANDING_SALE` يبقى
//  لحلقته وحدها)؛ بل يُقال على البطاقة أوّلُ بيعٍ كهذا: حلقةٌ `no_exam` بجزءٍ (`component`) في القسم نفسِه، فُتحت منذ
//  التوقيع، **وبيعُها قائم** بالزوج نفسِه الذي في `NO_STANDING_SALE`. فيعرف الموظّفُ أنّ المخرجَ «إلغاء الحسم» لا بيعٌ ثانٍ.
const LATER_PART_SALE_AT = sql`(
  SELECT MIN(de2.created_at)
    FROM patient_device_episodes de2
    JOIN patient_cases pc2 ON pc2.id = de2.case_id
   WHERE de2.patient_id = f.patient_id
     AND pc2.case_type = f.service_type
     AND de2.service_path = 'no_exam'
     AND de2.component IS NOT NULL
     AND de2.id IS DISTINCT FROM f.device_episode_id
     AND de2.created_at >= COALESCE(e.signed_at, f.created_at)
     AND (
       de2.status IN ('in_manufacturing', 'delivered')
       OR EXISTS (
         SELECT 1 FROM prosthetic_work_orders wo2
          WHERE wo2.device_episode_id = de2.id
            AND COALESCE(wo2.purpose, 'initial_build') = 'initial_build'
            AND wo2.admin_void_reversal_id IS NULL
       )
     )
)`;

// ── بانتظار الحسم ─────────────────────────────────────────────────────────

export interface DecisionQueueWaitingRow {
  followupId: number;
  patientId: number;
  patientCode: string | null;
  patientName: string;
  branchId: number | null;
  branchName: string | null;
  serviceType: DecisionQueueServiceType;
  examDoctorName: string | null;
  examSignedAt: string | null;
  /** ملاحظاتُ الطبيب من معاينة **هذه المتابعة بعينها** — `null`/فارغة تُخفى. */
  examNotes: string | null;
  // ── تعبئةٌ مسبقة لنافذة «إتمام البيع» — نادرةٌ لكن لا تُطمَس ──────────
  //  صفٌّ لُمس من بابٍ قديم (طلبِ سعرٍ موروث مثلاً) قد يحمل هذه القيم قبل
  //  أن يصل هذا الطابور. **نفسُ حقول `Followup` في `PostExamDecisionCard`**
  //  — لا عقدَ بياناتٍ ثانياً بين الشاشتين اللتين تعرضان الحوارَ نفسَه.
  originalPrice: number | null;
  approvedPrice: number;
  priceKind: string | null;
  selectedExpertUserId: number | null;
  selectedExpertName: string | null;
  // ── لحساب `examPathActions` في طبقة النقاط — **نفسُ الدالّة الحارسة** ──
  //  لا حسابَ ثانياً هنا: هذا الملفّ قراءةٌ خالصة، والحراسةُ تبقى في
  //  `shared/commercial.ts` وحدها. الحقولُ الخام تُمرَّر كما هي — والثلاثةُ
  //  معاً (تصحيحٌ لاحق): `complete_sale` يلزم السعرَ والخبيرَ والقرارَ
  //  معاً، لا القرارَ وحده.
  status: string;
  priceOwner: FieldOwner | null;
  priceOwnerUserId: number | null;
  priceOwnerName: string | null;
  expertOwner: FieldOwner | null;
  expertOwnerUserId: number | null;
  expertOwnerName: string | null;
  purchaseDecisionOwner: FieldOwner | null;
  purchaseDecisionUserId: number | null;
  purchaseDecisionName: string | null;
  /**
   * **هل هذه المتابعةُ على مسار المعاينة فعلياً** (حلقتُها
   * `service_path = 'exam'`)؟ `false` ليتيمةٍ بلا حلقة (`device_episode_id
   * IS NULL`) — نفسُ معنى `episodeServicePath === "exam"` في
   * `getFollowupsForPatient`. **والحراسةُ في `routes.ts`**: أفعالُ المسار
   * الحديث (`complete_sale`/`not_bought`) لا تُحسَب إلّا حين هذا الحقلُ
   * `true` — صفٌّ يتيم يبقى ظاهراً بلا تلك الأفعال، والحسمُ له من ملفّ
   * المريض بمساره القديم كما كان.
   */
  examPath: boolean;
  /** لحظةُ أوّل بيعِ جزءٍ من «شراء جزء» في القسم نفسِه بعد هذه المعاينة — `null` إن لم يقع (§4.jz). */
  laterPartSaleAt: string | null;
}

const WAITING_FROM = sql`
    FROM post_exam_followups f
    --  ⚠ LEFT JOIN عمداً — راجع تعليقَ EXAM_PATH_OR_ORPHAN أعلى الملفّ.
    LEFT JOIN patient_device_episodes de ON de.id = f.device_episode_id
    JOIN patients p ON p.id = f.patient_id AND p.deleted_at IS NULL
    LEFT JOIN branches b ON b.id = f.branch_id
    LEFT JOIN medical_exams e ON e.id = f.medical_exam_id
    LEFT JOIN system_users u ON u.id = f.selected_expert_user_id
`;

const toWaitingRow = (x: any): DecisionQueueWaitingRow => ({
  followupId: Number(x.followup_id),
  patientId: Number(x.patient_id),
  patientCode: x.patient_code ?? null,
  patientName: x.patient_name,
  branchId: x.branch_id === null || x.branch_id === undefined ? null : Number(x.branch_id),
  branchName: x.branch_name ?? null,
  serviceType: x.service_type,
  examDoctorName: x.exam_doctor_name ?? null,
  examSignedAt: x.exam_signed_at ?? null,
  examNotes: x.exam_notes ?? null,
  originalPrice: x.original_price === null || x.original_price === undefined
    ? null : Number(x.original_price),
  approvedPrice: Number(x.approved_price ?? 0),
  priceKind: x.price_kind ?? null,
  selectedExpertUserId: x.selected_expert_user_id === null
    || x.selected_expert_user_id === undefined
    ? null : Number(x.selected_expert_user_id),
  selectedExpertName: x.expert_name ?? null,
  status: x.status,
  priceOwner: parseFieldOwner(x.price_owner),
  priceOwnerUserId: x.price_owner_user_id === null || x.price_owner_user_id === undefined
    ? null : Number(x.price_owner_user_id),
  priceOwnerName: x.price_owner_name ?? null,
  expertOwner: parseFieldOwner(x.expert_owner),
  expertOwnerUserId: x.expert_owner_user_id === null || x.expert_owner_user_id === undefined
    ? null : Number(x.expert_owner_user_id),
  expertOwnerName: x.expert_owner_name ?? null,
  purchaseDecisionOwner: parseFieldOwner(x.purchase_decision_owner),
  purchaseDecisionUserId: x.purchase_decision_user_id === null
    || x.purchase_decision_user_id === undefined
    ? null : Number(x.purchase_decision_user_id),
  purchaseDecisionName: x.purchase_decision_name ?? null,
  examPath: x.episode_service_path === "exam",
  laterPartSaleAt: x.later_part_sale_at ? new Date(x.later_part_sale_at).toISOString() : null,
});

/**
 * **طابورُ «بانتظار الحسم»** — الأقدمُ توقيعاً أوّلاً (`f.id` كاسرَ تعادل).
 *
 * والفرزُ من **الحالة الحيّة** (`NOT_TERMINAL`) لا من `purchase_decision`
 * المخزَّنة: صفٌّ أُعيد فتحه بعد «لم يشترِ» يعود بانتظاراً حقيقياً هنا، لا
 * لقطةَ قرارٍ قديمة.
 *
 * **ومعها `NO_STANDING_SALE`**: مَن بِيع جهازُه فعلاً لا ينتظر حسماً — راجع
 * شرحَها أعلاه. والصفُّ المحجوب لا يُنقَل إلى «تم الحسم» (شرطُه
 * `converted`/`closed_without_purchase` بحرفه ولم يُمَسّ) — يبقى مقروءاً
 * وقابلاً للحسم من **ملفّ المريض** بمساره كما كان دائماً.
 */
export async function listDecisionQueueWaiting(
  f: DecisionQueueScopeFilter,
): Promise<{ rows: DecisionQueueWaitingRow[]; total: number }> {
  const where = sql`${NOT_TERMINAL} AND ${EXAM_PATH_OR_ORPHAN} AND ${NO_STANDING_SALE}
    AND ${filterClause(f)}`;
  const countR = await db.execute(sql`SELECT COUNT(*)::int AS n ${WAITING_FROM} WHERE ${where}`);
  const total = Number((countR.rows ?? [])[0]?.n ?? 0);

  const r = await db.execute(sql`
    SELECT f.id AS followup_id, f.patient_id, f.branch_id, f.service_type, f.status,
           p.patient_code, p.name AS patient_name, b.name AS branch_name,
           e.doctor_name AS exam_doctor_name, e.signed_at AS exam_signed_at,
           e.notes AS exam_notes,
           f.original_price, f.approved_price, f.price_kind,
           f.selected_expert_user_id, u.display_name AS expert_name,
           f.price_owner, f.price_owner_user_id, f.price_owner_name,
           f.expert_owner, f.expert_owner_user_id, f.expert_owner_name,
           f.purchase_decision_owner, f.purchase_decision_user_id, f.purchase_decision_name,
           de.service_path AS episode_service_path,
           ${LATER_PART_SALE_AT} AS later_part_sale_at
    ${WAITING_FROM}
    WHERE ${where}
    ORDER BY e.signed_at ASC NULLS LAST, f.id ASC
    ${limitOffsetClause(f)}
  `);
  return { rows: (r.rows ?? []).map(toWaitingRow), total };
}

/**
 * **معايناتُ المريض الموقَّعة التي تنتظر الحسم** — للافتة «شراء جزء» الصفراء (§4.jz). الطابورُ نفسُه بشروطه الثلاثة
 * (`NOT_TERMINAL` · `EXAM_PATH_OR_ORPHAN` · `NO_STANDING_SALE`) لمريضٍ واحد في قسمٍ واحد، **بلا نطاق فرع**: معاينةٌ في
 * فرعٍ آخر تجعل البيعَ هنا تكراراً أيضاً. قراءةٌ وتنبيهٌ لا منع.
 */
export async function pendingDecisionsForPatient(
  patientId: number, serviceType: DecisionQueueServiceType,
): Promise<{ followupId: number; signedAt: string | null; requestedItem: string | null; extraComponents: string[] }[]> {
  const r = await db.execute(sql`
    SELECT f.id AS followup_id, e.signed_at, de.requested_item, de.extra_components
    ${WAITING_FROM}
    WHERE ${NOT_TERMINAL} AND ${EXAM_PATH_OR_ORPHAN} AND ${NO_STANDING_SALE}
      AND f.patient_id = ${patientId} AND f.service_type = ${serviceType}
    ORDER BY e.signed_at ASC NULLS LAST, f.id ASC
  `);
  return (r.rows ?? []).map((x: any) => ({
    followupId: Number(x.followup_id),
    signedAt: x.signed_at ? new Date(x.signed_at).toISOString() : null,
    requestedItem: x.requested_item ?? null,
    extraComponents: normalizeExtraComponents(x.requested_item, x.extra_components),
  }));
}

/**
 * **أوامرُ التصنيع على جهازٍ آخر بعد حسمٍ مُلغى** (§4.jz التكملة — واقعةُ سليمة صباح فرحان): المعاينةُ على جهاز، والبيعُ
 * «شراء جزء» فتح جهازاً ثانياً بأمره وخبيره، ثمّ «إلغاء الحسم» أغلق الأوّل — فبطاقتُه كانت تقول «الخبير: لم يُختَر بعد» والعملُ
 * قائمٌ عند خبيرٍ على الجهاز الآخر. يُعرض للعلم وحده: أوامرُ بناءٍ غيرُ ملغاة للمريض والقسم نفسَيهما على جهازٍ غيرِ جهاز المتابعة،
 * أُنشئت بعد المتابعة. لا شيءَ يُكتب.
 */
export async function workOrdersElsewhereAfterCancelledDecision(followupId: number): Promise<{
  orderId: number; expertUserId: number; expertName: string | null; stage: string; status: string; createdAt: string;
}[]> {
  const r = await db.execute(sql`
    SELECT w.id, w.expert_user_id, u.display_name AS expert_name, w.current_stage, w.status, w.created_at
      FROM post_exam_followups f
      JOIN prosthetic_work_orders w
        ON w.patient_id = f.patient_id AND w.service_type = f.service_type
       AND w.device_episode_id IS DISTINCT FROM f.device_episode_id
       AND w.status <> 'cancelled'
       AND COALESCE(w.purpose, 'initial_build') = 'initial_build'
       AND w.created_at >= f.created_at
      LEFT JOIN system_users u ON u.id = w.expert_user_id
     WHERE f.id = ${followupId} AND f.status = 'closed_decision_cancelled'
     ORDER BY w.created_at ASC, w.id ASC
     LIMIT 3
  `);
  return (r.rows ?? []).map((x: any) => ({
    orderId: Number(x.id),
    expertUserId: Number(x.expert_user_id),
    expertName: x.expert_name ?? null,
    stage: String(x.current_stage),
    status: String(x.status),
    createdAt: new Date(x.created_at).toISOString(),
  }));
}

/**
 * **شارةُ الشريط الجانبيّ** — عدٌّ خفيف بلا جلب صفوف، وبلا فلترةٍ محليّة
 * (خدمة/فرع): «عددُ ما ينتظر ضمن نطاقي» فقط — نفسُ نمط شارات المحذوفات
 * والمُعادات للتصحيح.
 */
export async function countDecisionQueueWaiting(scope: number[] | null): Promise<number> {
  const r = await db.execute(sql`
    SELECT COUNT(*)::int AS n
      FROM post_exam_followups f
      LEFT JOIN patient_device_episodes de ON de.id = f.device_episode_id
      JOIN patients p ON p.id = f.patient_id AND p.deleted_at IS NULL
     WHERE ${NOT_TERMINAL} AND ${EXAM_PATH_OR_ORPHAN} AND ${NO_STANDING_SALE}
       AND ${scopeClause(scope)}
  `);
  return Number((r.rows ?? [])[0]?.n ?? 0);
}

// ── تم الحسم ──────────────────────────────────────────────────────────────

export interface DecisionQueueResolvedRow {
  followupId: number;
  patientId: number;
  patientCode: string | null;
  patientName: string;
  branchId: number | null;
  branchName: string | null;
  serviceType: DecisionQueueServiceType;
  result: DecisionQueueResultKind;
  /** مَن حسم — **من آخر حدثٍ مطابق**، لا من عمود المالكية المخزَّن. */
  resolvedByName: string | null;
  /** لقطةُ الدور — `null` لحدثٍ سابقٍ للمرحلة الخامسة (تُعرَض «—»). */
  resolvedByRole: string | null;
  resolvedAt: string | null;
  // ── تفاصيلُ «تم الشراء» — `null` لصفٍّ نتيجتُه «لم يشترِ» ─────────────
  originalPrice: number | null;
  approvedPrice: number;
  priceKind: string | null;
  selectedExpertUserId: number | null;
  selectedExpertName: string | null;
  // ── تفاصيلُ «لم يشترِ» ────────────────────────────────────────────────
  notBoughtReasonText: string | null;
  /**
   * **المطلوب** (`patient_device_episodes.requested_item`) — لقطةٌ للعرض
   * لا سلطة (نفسُ مبدأ ٤.b في بطاقة مراجعة الطبيب). امتدادُ نموذجِ قراءةٍ
   * فقط — `de` مُنضمّةٌ إلى هذا الاستعلام أصلاً (`RESOLVED_FROM`)، فلا
   * `JOIN` جديد ولا مسّ لمنطق الحسم.
   */
  requestedItem: string | null;
  /** الأجزاءُ الإضافيّة في الطلب نفسِه (§4.ct). */
  extraComponents: string[];
  /** **بيعٌ جاهزٌ بلا أمر تصنيع** (§4.cu) — لا خبيرَ يُنتظَر له. */
  soldReady: boolean;
}

const RESOLVED_FROM = sql`
    FROM post_exam_followups f
    --  ⚠ LEFT JOIN عمداً — راجع تعليقَ EXAM_PATH_OR_ORPHAN أعلى الملفّ.
    --  فمتابعةٌ يتيمةٌ حُسمت بمسارها القديم (إغلاقٌ/تأكيدُ شراءٍ من ملفّ
    --  المريض) لا تختفي من تاريخ هذا الطابور لمجرّد أنها بلا حلقة.
    LEFT JOIN patient_device_episodes de ON de.id = f.device_episode_id
    JOIN patients p ON p.id = f.patient_id AND p.deleted_at IS NULL
    LEFT JOIN branches b ON b.id = f.branch_id
    LEFT JOIN system_users u ON u.id = f.selected_expert_user_id
    --  == الحاسمُ الفعليّ -- آخرُ حدثٍ مطابقٍ للحالة الحالية ==============
    --  لا purchase_decision_owner/purchase_decision_name: تلك تُكتب مرّةً
    --  واحدة بحكم القاعدة (066) ولا تتحرّك عند إعادة فتحٍ وحسمٍ ثانٍ --
    --  فتكذب على مَن يقرأ "مَن حسم" بعد إعادة فتح. ونوعُ الحدث يطابق
    --  الحالةَ الحاليّة حرفياً (converted/closed_without_purchase هما
    --  نفسُ نصّ الحالة) فلا حاجةَ لخريطة تحويل.
    LEFT JOIN LATERAL (
      SELECT actor_name, payload, created_at
        FROM post_exam_followup_events
       WHERE followup_id = f.id AND event_type = f.status
       ORDER BY id DESC LIMIT 1
    ) ev ON TRUE
`;

const toResolvedRow = (x: any): DecisionQueueResolvedRow => ({
  followupId: Number(x.followup_id),
  patientId: Number(x.patient_id),
  patientCode: x.patient_code ?? null,
  patientName: x.patient_name,
  branchId: x.branch_id === null || x.branch_id === undefined ? null : Number(x.branch_id),
  branchName: x.branch_name ?? null,
  serviceType: x.service_type,
  result: x.status === "converted" ? "bought" : "not_bought",
  resolvedByName: x.resolved_by_name ?? null,
  resolvedByRole: x.resolved_payload && typeof x.resolved_payload === "object"
    && typeof (x.resolved_payload as any).actorRole === "string"
    ? (x.resolved_payload as any).actorRole
    : null,
  resolvedAt: x.resolved_at ?? null,
  originalPrice: x.original_price === null || x.original_price === undefined
    ? null : Number(x.original_price),
  approvedPrice: Number(x.approved_price ?? 0),
  priceKind: x.price_kind ?? null,
  selectedExpertUserId: x.selected_expert_user_id === null
    || x.selected_expert_user_id === undefined
    ? null : Number(x.selected_expert_user_id),
  selectedExpertName: x.expert_name ?? null,
  notBoughtReasonText: x.not_bought_reason_text ?? null,
  requestedItem: x.requested_item ?? null,
    extraComponents: normalizeExtraComponents(x.requested_item, x.extra_components),
  soldReady: x.sold_ready_at !== null && x.sold_ready_at !== undefined,
});

/**
 * **طابورُ «تم الحسم»** — الأحدثُ حسماً أوّلاً.
 *
 * `converted`/`closed_without_purchase` **حصراً** — لا `closed_exam_cancelled`
 * ولا `closed_admin_void`: تينك واقعتان تاريخيّتان/إداريّتان لا قرارَ شراءٍ
 * من المريض (`shared/decision_queue.ts: RESOLVED_STATUSES`).
 */
export async function listDecisionQueueResolved(
  f: DecisionQueueScopeFilter,
): Promise<{ rows: DecisionQueueResolvedRow[]; total: number }> {
  const where = sql`
    f.status IN ('converted', 'closed_without_purchase')
    AND ${EXAM_PATH_OR_ORPHAN} AND ${filterClause(f)}
  `;
  const countR = await db.execute(sql`SELECT COUNT(*)::int AS n ${RESOLVED_FROM} WHERE ${where}`);
  const total = Number((countR.rows ?? [])[0]?.n ?? 0);

  const r = await db.execute(sql`
    SELECT f.id AS followup_id, f.patient_id, f.branch_id, f.service_type, f.status,
           p.patient_code, p.name AS patient_name, b.name AS branch_name,
           f.original_price, f.approved_price, f.price_kind,
           f.selected_expert_user_id, u.display_name AS expert_name,
           f.not_bought_reason_text, de.requested_item, de.extra_components, de.sold_ready_at,
           ev.actor_name AS resolved_by_name, ev.payload AS resolved_payload,
           COALESCE(ev.created_at, f.converted_at, f.closed_at) AS resolved_at
    ${RESOLVED_FROM}
    WHERE ${where}
    ORDER BY COALESCE(ev.created_at, f.converted_at, f.closed_at) DESC, f.id DESC
    ${limitOffsetClause(f)}
  `);
  return { rows: (r.rows ?? []).map(toResolvedRow), total };
}
