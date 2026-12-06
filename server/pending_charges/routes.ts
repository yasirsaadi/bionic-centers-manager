/**
 * نقاط REST لعملياتِ **«بلا معاينة»** — بيعُ جزءٍ من طرفٍ صناعي، **والصيانةُ
 * المبسّطة**، وطابورُ إكمالِ صفوفٍ موروثة سبقت الاثنين.
 *
 * ══ بيعُ الجزء — قاعدةٌ مبسّطة (المرحلة الرابعة، ٢٠٢٦-٠٨-٢٨) ═══════════════
 * **جزءٌ ⟵ خبيرٌ ⟵ سعرٌ أصليّ وخصمٌ ⟵ حفظٌ واحد.** لا طبيبَ، لا مراجعةَ
 * استرجاعية، لا طابورَ اعتماد — الحلقةُ وأمرُ العمل والمبلغُ النهائيّ
 * يُقيَّدان معاً في المعاملة نفسِها. `/api/no-exam/device-sale` هو البابُ
 * الوحيد (يُلغي عقدَه القديم ذا النداءين وسجلَّ المراجعة الاسترجاعية معاً).
 *
 * ══ الصيانةُ — قاعدةٌ مطابقة (المرحلة الثالثة، ٢٠٢٦-٠٨-٢٨) ═══════════════
 * **جهازٌ ⟵ جزءٌ إن لزم ⟵ خبيرٌ ⟵ سعرٌ أصليّ وخصمٌ ⟵ حفظٌ واحد.** لا مراجعةَ
 * لاحقة ولا طبيبَ ولا طابور — الأمرُ يُفتَح والمبلغُ النهائيّ يُقيَّد معاً
 * في المعاملة نفسِها. `/api/no-exam/maintenance` هو البابُ الوحيد.
 *
 * ══ الصلاحيات — مفروضةٌ هنا لا في الواجهة ═══════════════════════════════
 *   إنشاءُ بيع الجزء **ومبلغِه**   — استقبال · محاسب · مدير فرع · مسؤول (ضمن الفرع)
 *   إتمامُ الصيانة **ومبلغِها**    — استقبال · محاسب · مدير فرع · مسؤول (ضمن الفرع)
 *   إكمالُ صفٍّ موروثٍ معلَّق      — استقبال · مدير فرع · مسؤول (ضمن الفرع)
 *
 * **ولا معتمِدَ طبّيٌّ للمال في أيٍّ منها، ولا في أيّ صيغةٍ**: لا بيعُ الجزء
 * ولا الصيانةُ يُخبران الطبيبَ بعد اليوم — لا حيّاً ولا استرجاعياً. الطلبان
 * الجديدان بلا سلطةٍ طبّيةٍ عليهما من أوّلهما، والحيّةُ منهما فقط —
 * الاستقبالُ والمحاسبُ ومديرُ الفرع والمسؤول.
 *
 * **ولا صلاحيةَ طبيةٍ تُمنَح لأحد**: اختيارُ المسار توجيهٌ تشغيليّ (٠٦٥)،
 * ولا `medical_exams` تُنشأ ولا `service_path` يتغيّر.
 *
 * **ونطاقُ الفرع يُقرأ من صفّ المريض/العملية** لا مما يعلنه الطلب.
 *
 * **والطابورُ الموروث (② أدناه) لا يتغيّر بحرف**: صفوفٌ سُجِّلت أيّامَ كان
 * الطبيبُ معتمِداً تبقى تُقرأ وتُنهى بمسارها القائم — والقيمةُ `approved`
 * باقيةٌ في القاعدة كما هي.
 */

import { refuseSaleIfExamPending } from "../medical/pending_exam_sale_block";
import { notePortalInvite } from "../patient_portal/invite_notice";
import { baghdadMomentOn, baghdadTodayYmd, checkVisitDate, mayBackdateVisits } from "@shared/visit_date";
import { MAINTENANCE_PAID_ON_REQUIRED_MESSAGE } from "@shared/maintenance";
import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { createJournalForPayment } from "../accounting/auto_journal";
import * as store from "./store";
import { ChargeError } from "./store";
import * as mfg from "../manufacturing/store";
import {
  canCorrectReturned, canFinalizeLegacyCharge,
} from "@shared/pending_charge";
import {
  parseComponent, componentLabel, parseRequestedItems, requestedItemLabel, FULL_DEVICE,
  type ProstheticComponent, type RequestedItem,
} from "@shared/prosthetic_parts";
import {
  parseSaleLines, partsNeedExpert, saleLinesText, READY_SALE_SUCCESS_MESSAGE, type SaleLine,
} from "@shared/part_sale";
import {
  canCompleteMaintenance, parseMaintenanceDeviceTarget, deriveMaintenanceTerms,
  parseMaintenancePaidNow, MAINTENANCE_SUCCESS_MESSAGE, MAINTENANCE_DUPLICATE_MESSAGE,
  MAINTENANCE_TOKEN_REQUIRED_MESSAGE, MAINTENANCE_WARRANTY_LABEL,
  MAINTENANCE_FOLLOWUP_FLAG_ERROR, MAINTENANCE_FOLLOWUP_NO_MONEY_ERROR,
} from "@shared/maintenance";
import {
  canCompleteComponentSale, deriveComponentSaleOffer, parseComponentSaleComponent,
  parseComponentSalePaidNow, COMPONENT_SALE_SUCCESS_MESSAGE,
  COMPONENT_SALE_DUPLICATE_MESSAGE, COMPONENT_SALE_TOKEN_REQUIRED_MESSAGE,
} from "@shared/component_sale";
import { rolesOf } from "@shared/user_roles";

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
    permissions: (s?.permissions ?? {}) as Record<string, any>,
  };
}

/** الفروع التي يصلها المستخدم. `null` = مسؤول، أي كلّ الفروع. */
import {
  scopeReachesPatient, patientBranchIdsOf, resolveActingBranchId, adminMustChooseBranch, ADMIN_BRANCH_CHOICE_ERROR,
} from "../patients/branch_access";

function branchScope(req: Req): number[] | null {
  const s = getSession(req);
  if (s.isAdmin) return null;
  if (s.accessible.length > 0) return s.accessible;
  return s.branchId ? [s.branchId] : [];
}

function canReachBranch(req: Req, branchId: number | null): boolean {
  const scope = branchScope(req);
  if (scope === null) return true;
  if (branchId === null) return false;
  return scope.includes(branchId);
}

const actorOf = (req: Req) => {
  const s = getSession(req);
  return { userId: s.userId, userName: s.userName };
};

/**
 * الجلسةُ كما يقرؤها حارسُ الصلاحية — **من الجلسة الموقَّعة لا من الطلب**.
 *
 * وبوّابةُ الإنشاء هي بوّابةُ «خدمة جديدة» و«بدء جهاز» نفسُها حرفاً بحرف:
 * `canAddPatients` هو ما يعنيه «استقبال» في هذا النظام.
 */
const chargeSession = (req: Req) => {
  const s = getSession(req);
  return { userId: s.userId, isAdmin: s.isAdmin, permissions: s.permissions, role: s.role, roles: s.roles };
};

//  ══ **شارتا الشريط** (§4.ii) — الحارسُ والنطاقُ والعدُّ في دالّةٍ واحدة يستدعيها البابُ نفسُه و`/api/sidebar/badges`. `null` = ليس أهلاً.
/** «الطابور الموروث» (`/api/no-exam/review/count`). */
export async function legacyReviewBadge(req: Req): Promise<number | null> {
  if (!canFinalizeLegacyCharge(chargeSession(req))) return null;
  return await store.legacyOpenCount(branchScope(req));
}
/** «مُعادة للتصحيح» (`/api/no-exam/returned/count`) — `branch` عددُ الفرع و`mine` ما أنشأه صاحبُ الجلسة. */
export async function returnedBadge(req: Req): Promise<{ branch: number; mine: number } | null> {
  if (!canCorrectReturned(chargeSession(req))) return null;
  return await store.returnedCounts({ scope: branchScope(req), userId: getSession(req).userId });
}

const fail = (res: any, err: unknown, fallback: string) => {
  if (err instanceof ChargeError) return res.status(err.status).json({ error: err.message });
  const e = err as any;
  //  أخطاءُ الطبقات القائمة تمرّ برموزها — فلا تصير كلُّها ٥٠٠ عمياء.
  if (e?.status && typeof e?.message === "string" && e.status < 500) {
    return res.status(e.status).json({ error: e.message });
  }
  if (e?.name === "ActiveOrderError" || e?.name === "ActiveAssignmentError") {
    return res.status(409).json({ error: e.message ?? "لدى المريض أمر نشط" });
  }
  console.error(`[no-exam] ${fallback}:`, err);
  return res.status(500).json({ error: fallback });
};

async function patientRow(patientId: number) {
  const { db } = await import("../db");
  const { sql } = await import("drizzle-orm");
  const r = await db.execute<{
    id: number; name: string | null; branch_id: number | null;
    is_amputee: boolean | null; is_medical_support: boolean | null;
  }>(sql`
    SELECT id, name, branch_id, is_amputee, is_medical_support
      FROM patients WHERE id = ${patientId} AND deleted_at IS NULL
  `);
  return (r.rows ?? [])[0] ?? null;
}

/**
 * **هويّةُ عمليةِ الصيانة — مصدرٌ واحد لبابَيها.**
 *
 * نقطةُ التسجيل ونقطةُ **تنبيه التشابه** تسألان السؤالَ نفسَه: أيُّ مريض، في
 * أيّ فرعٍ تقع الحركة، وأيُّ نوعِ خدمة. فلو كُتب الجوابُ مرّتين لانحرف
 * أحدُهما يوماً — فيُنبَّه على تشابهٍ في خيطٍ غيرِ الذي سيُكتب فيه فعلاً.
 *
 * **والرسائلُ والرموزُ هي هي بحرفها** (٤٠٠ «بيانات ناقصة» · ٤٠٤ · ٤٠٣ ·
 * رسائلُ النوع)، فلا يتغيّر ما يقرؤه الموظّفُ على المسار القائم.
 *
 * **ولا يُفحَص الخبيرُ هنا**: التنبيهُ لا يحتاجه أصلاً (التشابهُ لا يشمله)،
 * وفحصُه يبقى في نقطة التسجيل **في موضعه القائم بالضبط** — فلا يتبدّل أيُّ
 * خطأٍ يُردّ به طلبٌ ناقصٌ من وجهين.
 */
async function maintenanceContext(req: Req): Promise<
  | { ok: false; status: number; error: string }
  | {
    ok: true;
    patientId: number;
    patient: NonNullable<Awaited<ReturnType<typeof patientRow>>>;
    opBranchId: number | null;
    serviceType: "prosthetic" | "medical_support";
  }
> {
  const patientId = Number(req.body?.patientId);
  if (!Number.isFinite(patientId)) {
    return { ok: false, status: 400, error: "بيانات ناقصة" };
  }
  const patient = await patientRow(patientId);
  if (!patient) return { ok: false, status: 404, error: "المريض غير موجود" };
  //  فرعُ التسجيل **أو** فرعٌ أُتيح له الملفّ (ترحيل ٠٨٠).
  if (!(await scopeReachesPatient(branchScope(req),
    { id: patientId, branchId: patient.branch_id ?? null }))) {
    return { ok: false, status: 403, error: "غير مصرح لك بهذا الفرع" };
  }
  //  **وفرعُ الحركة**: فرعُ الموظّف إن كان يصل هذا الملفّ، وإلّا فرعُ
  //  التسجيل — فعمليةُ ذي قار تُفتَح وتُقيَّد في ذي قار.
  const patientBranchIds = await patientBranchIdsOf(
    { id: patientId, branchId: patient.branch_id ?? null });
  //  **المسؤولُ العامّ يختار الفرعَ لمريضٍ بفرعين** (§4.ay).
  if (adminMustChooseBranch({
    isAdmin: branchScope(req) === null, sessionBranchId: getSession(req).branchId ?? null, patientBranchIds,
  })) {
    return { ok: false, status: 409, error: ADMIN_BRANCH_CHOICE_ERROR };
  }
  const opBranchId = resolveActingBranchId({
    scope: branchScope(req),
    sessionBranchId: getSession(req).branchId ?? null,
    homeBranchId: patient.branch_id ?? null,
    patientBranchIds,
  });

  //  **أيُّ جهازٍ يُصان؟** — قاعدةُ الصيانة القائمة بحرفها: صاحبُ نوعٍ
  //  واحد يبقى تلقائياً، وصاحبُ الاثنين يُصرِّح، والصمتُ يُردّ لا يُخمَّن.
  const owned = [
    patient.is_amputee ? "prosthetic" : null,
    patient.is_medical_support ? "medical_support" : null,
  ].filter(Boolean) as ("prosthetic" | "medical_support")[];
  if (owned.length === 0) {
    return { ok: false, status: 400, error: "الصيانة لمرضى الأطراف والمساند فقط" };
  }
  const requested = req.body?.serviceType;
  let serviceType: "prosthetic" | "medical_support";
  if (typeof requested === "string" && requested) {
    if (!owned.includes(requested as any)) {
      return { ok: false, status: 400, error: "هذا النوع غير مفعّل على ملف المريض" };
    }
    serviceType = requested as "prosthetic" | "medical_support";
  } else if (owned.length === 1) {
    serviceType = owned[0];
  } else {
    return {
      ok: false, status: 400,
      error: "المريض يحمل طرفاً ومسنداً — حدّد نوع الجهاز المراد صيانته",
    };
  }
  return { ok: true, patientId, patient, opBranchId, serviceType };
}

/**
 * **الجهازُ والجزءُ — فحصُ شكلٍ مشتركٌ بين البابين** بالدالّتين القائمتين
 * نفسيهما (`parseComponent` · `parseMaintenanceDeviceTarget`)؛ والحسمُ
 * الدقيق يبقى تحت القفل في `resolveDeviceTargetTx` كما كان.
 */
function maintenanceItem(req: Req, serviceType: "prosthetic" | "medical_support"):
  | { ok: false; error: string }
  | { ok: true; component: string | null; deviceEpisodeId: number | null;
    legacyUnrecordedDevice: boolean } {
  //  **والجزءُ من القائمة القائمة وحدها** (ترحيل ٠٦٠) — ولا قائمةَ
  //  ثانية تُخترَع ولا حقلٌ حرٌّ يُفرغها من معناها.
  const comp = parseComponent(req.body?.maintenanceComponent);
  if (!comp.ok) return { ok: false, error: comp.error! };
  if (serviceType === "prosthetic" && !comp.value) {
    return { ok: false, error: "حدّد الجزء المراد صيانته" };
  }
  //  ══ **الجهازُ — نيّةٌ صريحة، لا افتراض** ══════════════════════════
  const target = parseMaintenanceDeviceTarget({
    deviceEpisodeId: req.body?.deviceEpisodeId,
    legacyUnrecordedDevice: req.body?.legacyUnrecordedDevice,
  });
  if (!target.ok) return { ok: false, error: target.error! };
  return {
    ok: true, component: comp.value,
    deviceEpisodeId: target.deviceEpisodeId,
    legacyUnrecordedDevice: target.legacyUnrecordedDevice,
  };
}

/**
 * **أهليّةُ إكمال صفٍّ موروث** — تُفحَص **تحت قفل الصفّ**.
 *
 * ══ ولا اختصاصَ طبّياً يُسأل عنه ═══════════════════════════════════════
 * كانت الأهليّةُ «طبيبٌ باختصاص الجهاز × فرع العملية». وقد خرج الطبيبُ من
 * سلطة المال (قرارُ المالك)، فبقي **الفرعُ وحده** حاكماً — والبوّابةُ هي
 * بوّابةُ الإنشاء نفسُها: مَن يسجّل عمليةً ومبلغَها اليوم يُنهي مبلغَ
 * عمليةٍ سُجِّلت أمس.
 *
 * **والفرعُ من صفّ العملية نفسِه** لا مما يعلنه الطلب — والفحصُ تحت القفل
 * لأن المريضَ قد يُنقَل بين قراءة النقطة وكتابة المعاملة.
 */
function finalizeGate(req: Req) {
  return async (charge: store.ChargeRow): Promise<{ ok: boolean; reason?: string }> => {
    if (!canFinalizeLegacyCharge(chargeSession(req))) {
      return { ok: false, reason: "إكمال المبالغ السابقة للاستقبال ومدير الفرع والمسؤول" };
    }
    if (!canReachBranch(req, charge.branchId)) {
      return { ok: false, reason: "غير مصرح لك بعمليات فرع آخر" };
    }
    return { ok: true };
  };
}

export function registerPendingChargeRoutes(app: Express, isAuthenticated: any) {
  // ══ ① إنشاءُ عملية «بلا معاينة» ════════════════════════════════════════

  /**
   * **بيعُ جزءٍ من طرفٍ صناعي، مبسّطاً — حفظٌ واحد.** (المرحلة الرابعة،
   * ٢٠٢٦-٠٨-٢٨ — تُلغي عقدَ «افتح الحلقة أوّلاً ثمّ بِعها» ذا النداءين.)
   *
   * جزءٌ ⟵ خبيرٌ ⟵ سعرٌ أصليّ وخصمٌ ⟵ سعرٌ نهائيّ يشتقّه الخادم ⟵ حفظٌ واحد
   * يفتح الحلقةَ (أو يستأنف حلقةً موروثة بمعرّفها الصريح) وأمرَ العمل ويقيّد
   * المبلغ معاً في معاملةٍ واحدة — **بلا طبيبٍ، بلا مراجعةٍ استرجاعية، بلا
   * خطوتَي إنشاءٍ ثمّ بيع**. الاستقبالُ والمحاسبُ ومديرُ الفرع والمسؤولُ
   * متكافئون تماماً هنا؛ الطبيبُ ليس منهم إطلاقاً (`canCompleteComponentSale`،
   * `shared/component_sale.ts`).
   *
   * **جزءٌ من طرفٍ صناعي وحده** — الجهازُ الكاملُ (طرفاً كان أو مسنداً)
   * قرارٌ سريريٌّ يبقى يمرّ بمسار المعاينة، ولا هذا البابَ.
   */
  app.post("/api/no-exam/device-sale", isAuthenticated, async (req: Req, res) => {
    try {
      if (!canCompleteComponentSale(chargeSession(req))) {
        return res.status(403).json({
          error: "بيع جزء من طرف صناعي يحتاج مفتاح «إضافة مدفوعات» — راجع المسؤول",
        });
      }

      //  ══ **العقدُ القديم مرفوضٌ صراحةً** ═══════════════════════════════
      //  عميلٌ بائتٌ يرسل `charged`/`amount` (عقدُ ما قبل هذه المرحلة —
      //  مبلغٌ نهائيّ يُدخَل يدوياً بلا خصمٍ مُشتقّ) يستحقّ رسالةً تدلّه على
      //  العقد الجديد — لا أن يُقرأ بصمت فيصير مبلغٌ قديم سعراً نهائياً
      //  لعمليةٍ لم تُشتقّ.
      if (req.body?.charged !== undefined || req.body?.amount !== undefined) {
        return res.status(400).json({
          error: "هذا العقدُ قديم — أرسل originalPrice وdiscountAmount بدل charged/amount",
        });
      }

      //  ══ **تذكرةُ الإرسال إلزاميةٌ** — كالصيانة بحرفها (§4.bx) ══════════
      //  كان بيعان بالجسم نفسِه يُقيَّدان كلاهما (فهرسُ ٠٧٣ الذي كان يمنعه
      //  عَرَضاً رُفع). والحجزُ نفسُه داخل معاملة `createComponentSaleOperation`.
      const submissionToken = typeof req.body?.submissionToken === "string"
        ? req.body.submissionToken.trim().slice(0, 100)
        : "";
      if (!submissionToken) {
        return res.status(400).json({ error: COMPONENT_SALE_TOKEN_REQUIRED_MESSAGE });
      }

      const patientId = Number(req.body?.patientId);
      if (!Number.isFinite(patientId)) {
        return res.status(400).json({ error: "بيانات ناقصة" });
      }
      const patient = await patientRow(patientId);
      if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
      //  فرعُ التسجيل **أو** فرعٌ أُتيح له الملفّ (ترحيل ٠٨٠).
      if (!(await scopeReachesPatient(branchScope(req),
        { id: patientId, branchId: patient.branch_id ?? null }))) {
        return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      }
      //  ══ **لا بيعَ لمريضٍ ينتظر معاينةَ الطبيب** (§4.jc — واقعةُ السليكون المكرَّر ٢٠٢٦-١٢-٠٦) ══
      if (await refuseSaleIfExamPending(res, patientId)) return;
      //  **وفرعُ الحركة**: فرعُ الموظّف إن كان يصل هذا الملفّ، وإلّا فرعُ
      //  التسجيل — فعمليةُ ذي قار تُفتَح وتُقيَّد في ذي قار.
      const patientBranchIds = await patientBranchIdsOf(
        { id: patientId, branchId: patient.branch_id ?? null });
      //  **المسؤولُ العامّ يختار الفرعَ لمريضٍ بفرعين** (§4.ay).
      if (adminMustChooseBranch({
        isAdmin: branchScope(req) === null, sessionBranchId: getSession(req).branchId ?? null, patientBranchIds,
      })) {
        return res.status(409).json({ error: ADMIN_BRANCH_CHOICE_ERROR });
      }
      const opBranchId = resolveActingBranchId({
        scope: branchScope(req),
        sessionBranchId: getSession(req).branchId ?? null,
        homeBranchId: patient.branch_id ?? null,
        patientBranchIds,
      });

      //  ══ **ثلاثةُ أوضاع — حلقةٌ جديدة، استئنافُ حلقةٍ موروثة، أو إلحاقٌ
      //  صريحٌ بجهازٍ قيد التصنيع** ═══════════════════════════════════════
      //  والنافذةُ لا تُرسل أكثرَ من واحدٍ منها أبداً. `existingEpisodeId`
      //  مخرجُ الحلقات اليتيمة التي فتحها الشكلُ القديم ذو النداءين ولم
      //  يكتمل بيعُها — والجزءُ حينها **يُشتقّ من الحلقة المقفولة لاحقاً
      //  داخل المعاملة** لا من هذا الطلب. و`attachToDeviceEpisodeId` يصل
      //  فقط حين أجاب الموظّفُ «نعم» عن سؤال الإلحاق الصريح على الشاشة —
      //  والخادمُ **لا يثق به وحده**: يُعاد التحقّق الكامل تحت القفل داخل
      //  المعاملة (`storage.ts: loadInManufacturingDeviceOperationTx`)،
      //  فمعرّفٌ بائتٌ أو لجهازٍ لم يعد `in_manufacturing` يُرفَض ٤٠٩.
      const rawExisting = req.body?.existingEpisodeId;
      const hasExisting = rawExisting !== null && rawExisting !== undefined && rawExisting !== "";
      const rawAttach = req.body?.attachToDeviceEpisodeId;
      const hasAttach = !hasExisting
        && rawAttach !== null && rawAttach !== undefined && rawAttach !== "";
      let existingEpisodeId: number | null = null;
      let attachToDeviceEpisodeId: number | null = null;
      let component: ReturnType<typeof parseComponentSaleComponent>["value"] = null;
      let extraComponents: ProstheticComponent[] = [];
      //  ══ **أجزاءٌ عدّة في بيعٍ واحد** (§4.cu): `components` قائمةٌ، أو `component` واحدٌ (عميلٌ قديم). أجزاءٌ وحدها —
      //  الجهازُ الكاملُ يمرّ بالمعاينة — وبترتيب الورقة: الأوّلُ `component` والباقي `extraComponents`. ══
      const parseParts = (): string | null => {
        const raw = Array.isArray(req.body?.components) ? req.body.components : req.body?.component;
        const parsed = parseRequestedItems(raw, "prosthetic");
        if (!parsed.ok) return parsed.error ?? "حدّد الجزء المراد بيعه — اختر من القائمة";
        if (parsed.requestedItem === FULL_DEVICE) return "الطرف الكامل يحتاج معاينة الطبيب — لا يُباع من «شراء جزء»";
        const comp = parseComponentSaleComponent(parsed.requestedItem);
        if (!comp.ok) return comp.error ?? "حدّد الجزء المراد بيعه — اختر من القائمة";
        component = comp.value;
        extraComponents = parsed.extraComponents;
        return null;
      };
      if (hasExisting) {
        const id = Number(rawExisting);
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: "معرّف جهاز غير صالح" });
        }
        existingEpisodeId = id;
      } else if (hasAttach) {
        const id = Number(rawAttach);
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: "معرّف الجهاز قيد التصنيع غير صالح" });
        }
        attachToDeviceEpisodeId = id;
        const err = parseParts();
        if (err) return res.status(400).json({ error: err });
      } else {
        const err = parseParts();
        if (err) return res.status(400).json({ error: err });
      }
      const parts: ProstheticComponent[] = component ? [component, ...extraComponents] : [];

      //  ══ **الخبيرُ — حين يُصنع شيءٌ عنده وحده** (§4.cu) ══════════════════════
      //  الإلحاقُ لا يُسنِد خبيراً جديداً؛ يشتقّه من أمر العمل القائم
      //  (`storage.ts: loadInManufacturingDeviceOperationTx`). **وأجزاءٌ جاهزةٌ كلُّها** (لا قالبَ ولا غلافَ إسفنجيّ) تُسلَّم
      //  اليوم بلا أمر — فلا يُسأل عن خبير ولا يُقرأ ما وصل. والاستئنافُ يُحسم في المخزن تحت القفل (أجزاؤه من الحلقة).
      let expertUserId: number | null = Number(req.body?.expertUserId);
      //  **«يحتاج تركيباً عند الخبير»** (§4.go) — لبيعٍ جديد وحده: الجاهزُ يصير أمرَ عملٍ بخبيره. والاستئنافُ والإلحاقُ لا يقرآنه.
      const expertInstall = req.body?.expertInstall === true && !hasExisting && !hasAttach;
      const expertNeeded = hasExisting ? null : (partsNeedExpert(parts) || expertInstall);
      if (hasAttach || expertNeeded === false) {
        expertUserId = null;
      } else if (expertNeeded === null && !(Number.isInteger(expertUserId) && expertUserId > 0)) {
        expertUserId = null;   // استئنافٌ بلا خبير — المخزنُ يطلبه إن كانت الحلقةُ تحتاجه.
      } else {
        //  **فحصٌ مبكّرٌ سريع للردّ الفوري**؛ الكتابةُ الفعليةُ تراجعه تحت
        //  قفل المعاملة لا تثق بهذا وحده.
        if (!Number.isInteger(expertUserId) || (expertUserId as number) <= 0) {
          return res.status(400).json({ error: "اختر الخبير المسؤول عن التنفيذ" });
        }
        const v = await mfg.validateExpertForBranch(expertUserId as number, opBranchId as number);
        if (!v.ok) return res.status(400).json({ error: v.reason });
      }

      //  ══ **السعرُ — يُشتقّ في الخادم، لكلّ جزءٍ سطرُه** (§4.cu) ══════════════
      //  `lines` سطرٌ لكلّ جزء (أصليٌّ وخصم)، ومجموعُها هو البيع. وعميلٌ قديم بلا `lines` يرسل أصلاً وخصماً واحداً —
      //  يُقبل لجزءٍ واحد كما كان. والعميلُ لا يُرسل سعراً نهائياً ولا نوعَ سعرٍ أبداً — وإن أرسلهما **يُتجاهَلان تماماً**.
      let lines: SaleLine[] | null = null;
      let offer: { ok: boolean; error?: string; originalPrice: number | null; discountAmount: number | null; finalPrice: number | null; kind: "normal" | "discount" | "free" | null };
      if (Array.isArray(req.body?.lines) && !hasExisting) {
        const parsedLines = parseSaleLines(req.body.lines, parts as RequestedItem[], "prosthetic");
        if (!parsedLines.ok) return res.status(400).json({ error: parsedLines.error });
        lines = parsedLines.lines;
        const t = parsedLines.totals;
        offer = { ok: true, originalPrice: t.originalPrice, discountAmount: t.discountAmount, finalPrice: t.finalPrice, kind: t.kind };
      } else {
        if (parts.length > 1) {
          return res.status(400).json({ error: "أدخل سعر كلّ جزء — حدّث الصفحة إن لم تظهر خاناتُه" });
        }
        offer = deriveComponentSaleOffer({
          originalPrice: req.body?.originalPrice, discountAmount: req.body?.discountAmount,
        }) as typeof offer;
        if (!offer.ok) return res.status(400).json({ error: offer.error });
        if (component) {
          lines = [{ item: component, originalPrice: offer.originalPrice!, discountAmount: offer.discountAmount!, finalPrice: offer.finalPrice! }];
        }
      }

      //  ══ **«المبلغ المدفوع الآن» — إلزاميٌّ صراحةً، لا يُخمَّن من السعر**
      //  ═══════════════════════════════════════════════════════════════════
      //  `offer.finalPrice` هو الحدُّ الأعلى — نفسُ الرقم الذي سيُقيَّد فعلاً.
      const paidNowResult = parseComponentSalePaidNow({
        raw: req.body?.paidNow, finalPrice: offer.finalPrice!,
      });
      if (!paidNowResult.ok) return res.status(400).json({ error: paidNowResult.error });

      const note = typeof req.body?.note === "string" ? req.body.note.trim() || null : null;

      const out = await store.createComponentSaleOperation({
        patientId, branchId: opBranchId, expertUserId,
        originalPrice: offer.originalPrice!, priceKind: offer.kind!,
        finalPrice: offer.finalPrice!, paidNow: paidNowResult.amount,
        note, actor: actorOf(req), component, extraComponents, lines, expertInstall,
        existingEpisodeId, attachToDeviceEpisodeId,
        submissionToken,
      });

      //  **الرمزُ نفسُه وصل مرّتين ⟶ نجاحٌ آمن، وصفرُ كتابة** — قبل التدقيق والقيد اليوميّ.
      if ("duplicate" in out) {
        return res.json({ ok: true, duplicate: true, message: COMPONENT_SALE_DUPLICATE_MESSAGE });
      }

      const soldLabel = requestedItemLabel(out.component, "prosthetic", out.extraComponents);
      await logAudit({
        //  **والبيعُ الجاهزُ بلا أمرٍ له كيانُه** (§4.cu): `no_exam_operation` معرّفُه رقمُ الأمر (ومنه تقرأ الصيانةُ دفعتَها)، فلا
        //  يُكتب فيه رقمُ جهاز يصادف رقمَ أمرٍ آخر.
        entityType: out.ready ? "ready_part_sale" : "no_exam_operation",
        entityId: out.ready ? out.deviceEpisodeId : out.workOrderId!, action: "create",
        userId: getSession(req).userId, userName: getSession(req).userName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        //  **حقيقةٌ مُهيكَلة كاملة** — لا نصَّ تدقيقٍ وحده: الجزءُ والخبيرُ
        //  والأصليُّ والخصمُ والنهائيُّ والنوعُ، وهويّةُ الحلقة والأمر، ومَن
        //  ومتى. **والخبيرُ من الاستجابة** (`out.expertUserId`) لا من
        //  الطلب — فالإلحاقُ يُنسَب لخبير أمر العمل الفعليّ لا لقيمةٍ
        //  لم تُقرَأ أصلاً.
        newValues: {
          patientId, workOrderId: out.workOrderId, serviceType: "prosthetic",
          operationKind: out.ready ? "ready_part_sale" : "device_sale",
          component: out.component, extraComponents: out.extraComponents, ready: out.ready,
          lines, deviceEpisodeId: out.deviceEpisodeId,
          existingEpisodeId, attachToDeviceEpisodeId, expertUserId: out.expertUserId,
          originalPrice: offer.originalPrice, discountAmount: offer.discountAmount,
          finalPrice: offer.finalPrice, priceKind: offer.kind,
          //  **حقيقةُ القبض — لا تُستنتَج من السعر**: كم دُفع الآن، وكم
          //  تبقّى ديناً على هذه العمليةِ بعينها (لا على المريض كلِّه).
          paidNow: out.paidNow, paymentId: out.paymentId,
          remainingUnpaid: offer.finalPrice! - out.paidNow,
          note,
        },
        notes: (offer.kind === "free"
          ? `بيع جزء (${soldLabel}) — مجّاني`
            + ` (أصلُه ${offer.originalPrice!.toLocaleString("en-US")} د.ع)`
          : `بيع جزء (${soldLabel}) —`
            + ` ${offer.finalPrice!.toLocaleString("en-US")} د.ع`
            + (offer.kind === "discount"
              ? ` (بعد خصم ${offer.discountAmount!.toLocaleString("en-US")}`
                + ` من ${offer.originalPrice!.toLocaleString("en-US")})`
              : ""))
          + (lines && lines.length > 1 ? ` [${saleLinesText(lines, "prosthetic")}]` : "")
          + (out.ready ? " — جاهز، سُلِّم بلا أمر تصنيع" : "")
          //  **وسطرُ القبض** — دَينٌ أو دفعٌ جزئيّ أو كامل، بصياغةٍ يقرؤها
          //  الموظّف بلا فتح صفّ الدفعة.
          + (offer.kind === "free" ? ""
            : out.paidNow <= 0 ? " — دَينٌ كامل، لم يُدفَع شيء الآن"
              : out.paidNow >= offer.finalPrice!
                ? ` — دُفع بالكامل الآن (${out.paidNow.toLocaleString("en-US")} د.ع)`
                : ` — دُفع جزئياً الآن (${out.paidNow.toLocaleString("en-US")} د.ع،`
                  + ` تبقّى ${(offer.finalPrice! - out.paidNow).toLocaleString("en-US")} د.ع)`),
      });

      //  ══ القبضُ — القيدُ اليوميّ والتدقيقُ **بعد** الالتزام، خارج معاملة
      //  المخزن تماماً (تصحيحٌ لاحق، المرحلة السادسة) ═══════════════════════
      //  نفسُ نمط كلّ نقطةِ دفعةٍ أخرى في هذا الريبو (`server/followup/
      //  routes.ts` مع إتمام البيع على مسار المعاينة): الدفعةُ نفسُها كُتبت
      //  **داخل** معاملة البيع (`createPaidNowPaymentTx`، أعلى قِسمَي
      //  الذرّية) فهي محفوظةٌ بالفعل؛ القيدُ والتدقيقُ لاحقان — فشلُ أيٍّ
      //  منهما لا يمسّ الدفعةَ المحفوظة فعلاً (`createJournalForPayment`
      //  «آمنٌ للفشل» بتصميمه). ولا محاسبةَ ثانية تُخترَع هنا.
      if (out.payment) {
        await createJournalForPayment(out.payment, getSession(req).userId);
        await logAudit({
          entityType: "payment",
          entityId: out.payment.id,
          action: "create",
          userId: getSession(req).userId, userName: getSession(req).userName ?? null,
          branchId: out.payment.branchId,
          newValues: out.payment,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent") ?? null,
        });
      }

      //  **بلا مراجعةٍ استرجاعية** — لا `routeRetrospectiveReview` هنا:
      //  قرارُ المالك (المرحلة الرابعة) لا يُبقي دوراً للطبيب في بيع الجزء
      //  إطلاقاً، لا حيّاً ولا استرجاعياً.
      return res.status(201).json({
        ok: true, workOrderId: out.workOrderId, deviceEpisodeId: out.deviceEpisodeId,
        component: out.component, extraComponents: out.extraComponents, ready: out.ready, lines,
        //  **خبيرُ العملية الفعليّ** — للإلحاق هو خبيرُ أمر العمل القائم،
        //  لا مُدخَلاً من هذا الطلب.
        expertUserId: out.expertUserId,
        originalPrice: offer.originalPrice, discountAmount: offer.discountAmount,
        finalPrice: offer.finalPrice, priceKind: offer.kind,
        paidNow: out.paidNow, paymentId: out.paymentId,
        remainingUnpaid: offer.finalPrice! - out.paidNow,
        message: out.ready ? READY_SALE_SUCCESS_MESSAGE : COMPONENT_SALE_SUCCESS_MESSAGE,
      });
    } catch (err) {
      fail(res, err, "تعذّر تسجيل بيع الجزء");
    }
  });

  /**
   * **تنبيهُ الصيانة المشابهة — قراءةٌ فقط، ولا تمنع شيئاً** (المرحلةُ
   * الثانية من تبسيط الصيانة، ٢٠٢٦-٠٩-١٨).
   *
   * تُسأل **قبل الحفظ** فتقول: أثمّة أمرُ صيانةٍ مفتوحٌ مشابه؟ ثمّ يقرّر
   * الموظّف: رجوعٌ (صفرُ كتابة) أو متابعةٌ تفتح أمراً مستقلّاً كاملاً.
   *
   * ══ **وليست حارساً** ═══════════════════════════════════════════════════
   * ترحيلُ ٠٨٢ رفع «صيانةٌ مفتوحةٌ واحدة لكلّ جهاز» عن قصد، **ولا شيءَ هنا
   * يعيده**: لا تُنادى من نقطة التسجيل، ولا يقرأ نتيجتَها حارس، ولا تردّ
   * طلباً. مَن تخطّاها — عميلٌ قديم أو نداءٌ مباشر — يُسجَّل كما كان تماماً.
   *
   * ══ **ولا تلمس تذكرةَ الإرسال** ════════════════════════════════════════
   * لا تحجزها ولا تقرؤها ولا تطلبها أصلاً؛ فالمتابعةُ تمضي **بالتذكرة
   * الحالية نفسِها** — ضغطةٌ واحدة تبقى عمليةً واحدة.
   *
   * **والصلاحيةُ والنطاقُ كما في التسجيل بالضبط**: مَن لا يسجّل صيانةً لا
   * يقرأ صيانةَ مريضٍ ليس في نطاقه.
   */
  app.post("/api/no-exam/maintenance/similar", isAuthenticated, async (req: Req, res) => {
    try {
      if (!canCompleteMaintenance(chargeSession(req))) {
        return res.status(403).json({
          error: "إتمام الصيانة يحتاج مفتاح «إضافة مدفوعات» — راجع المسؤول",
        });
      }
      const ctx = await maintenanceContext(req);
      if (!ctx.ok) return res.status(ctx.status).json({ error: ctx.error });
      const item = maintenanceItem(req, ctx.serviceType);
      if (!item.ok) return res.status(400).json({ error: item.error });

      const similar = await store.listSimilarOpenMaintenance({
        patientId: ctx.patientId,
        serviceType: ctx.serviceType,
        deviceEpisodeId: item.deviceEpisodeId,
        legacyUnrecordedDevice: item.legacyUnrecordedDevice,
        maintenanceComponent: item.component,
      });
      return res.json({ ok: true, similar });
    } catch (err) {
      fail(res, err, "تعذّر التحقّق من الصيانات المفتوحة");
    }
  });

  /**
   * **الصيانةُ المبسّطة — بابٌ واحد، حفظةٌ واحدة، بلا مراجعة لاحقة.**
   * (المرحلة الثالثة، ٢٠٢٦-٠٨-٢٨ — تُلغي «الأجرُ ينتظر الطبيب».)
   *
   * جهازٌ ⟵ جزءٌ إن لزم ⟵ خبيرٌ ⟵ سعرٌ أصليّ وخصمٌ ⟵ حفظٌ واحد يفتح أمرَ
   * العمل ويقيّد المبلغَ النهائيّ معه في المعاملة نفسِها. **بلا اعتمادٍ
   * لاحق ولا مراجعةٍ طبية ولا طابور**: الاستقبالُ والمحاسبُ ومديرُ الفرع
   * والمسؤولُ متكافئون تماماً — والطبيبُ بلا سلطةٍ هنا إطلاقاً، ولو نادى
   * النقطةَ مباشرةً.
   *
   * والسعرُ يُشتقّ بـ`deriveMaintenanceOffer` (= `deriveOfferFromDiscount`
   * من المرحلة الثانية) — لا حسابَ ثانٍ. والجهازُ يُحسَم بـ
   * `resolveDeviceTargetTx` القانونيّة (داخل `createMaintenanceOrderWithVisit`).
   */
  app.post("/api/no-exam/maintenance", isAuthenticated, async (req: Req, res) => {
    try {
      if (!canCompleteMaintenance(chargeSession(req))) {
        return res.status(403).json({
          error: "إتمام الصيانة يحتاج مفتاح «إضافة مدفوعات» — راجع المسؤول",
        });
      }
      //  ══ **الحقولُ القديمة تُرفَض صراحةً** ══════════════════════════════
      //  عميلٌ بائتٌ يرسل `charged`/`amount`/`deviceOrigin` (العقدُ الذي
      //  تقاعد مع هذه المرحلة) يستحقّ رسالةً تدلّه على العقد الجديد — لا
      //  أن تُقرأ بصمت فيصير مبلغٌ قديم سعراً نهائياً لعمليةٍ لم تُشتقّ.
      if (req.body?.charged !== undefined || req.body?.amount !== undefined
        || req.body?.deviceOrigin !== undefined) {
        return res.status(400).json({
          error: "هذا العقدُ قديم — أرسل originalPrice وdiscountAmount بدل"
            + " charged/amount/deviceOrigin",
        });
      }
      //  ══ **تذكرةُ الإرسال — إلزاميةٌ على هذه النقطة** ═══════════════════
      //  ضغطةٌ واحدة = عمليةُ صيانةٍ واحدة. نافذةُ الصيانة تسكّ التذكرةَ عند
      //  كلّ فتح ولا تُفعِّل زرَّ الحفظ قبلها، **فطلبٌ يصل بلا رمزٍ عميلٌ
      //  بائتٌ** لا موظّفٌ أخطأ — ويُردّ بمخرجه لا بلومه.
      //
      //  **وهنا — قبل كلّ شيء** (بعد الصلاحية والعقد المتقاعد وحدهما): لا
      //  قفلَ يُؤخَذ، ولا أمرَ عملٍ، ولا زيارةَ، ولا قيدَ كلفةٍ، ولا دفعةَ،
      //  ولا سطرَ تدقيق. **صفرُ كتابةٍ تشغيليةٍ أو مالية.**
      //
      //  **والحجزُ نفسُه يبقى حيث هو** — **داخل معاملة**
      //  `createMaintenanceOperation` قبل أيّ كتابة: فشلٌ في أيّ خطوةٍ بعده
      //  يُرجع الرمزَ معه، فتُعاد المحاولةُ بالرمز عينه وتنجح. وهذا حارسُ
      //  **عقدٍ** يسبقه، لا بديلٌ عنه.
      //
      //  **والحقلُ يبقى اختيارياً في المخزن** — لمُنادٍ داخليّ يتجاوز هذه
      //  النقطة؛ والإلزامُ عقدُ البابِ العامّ وحده.
      const submissionToken = typeof req.body?.submissionToken === "string"
        ? req.body.submissionToken.trim().slice(0, 100)
        : "";
      if (!submissionToken) {
        return res.status(400).json({ error: MAINTENANCE_TOKEN_REQUIRED_MESSAGE });
      }

      const expertUserId = Number(req.body?.expertUserId);
      if (!Number.isInteger(expertUserId) || expertUserId <= 0) {
        return res.status(400).json({ error: "بيانات ناقصة" });
      }
      //  **هويّةُ العملية — بالمصدر المشترك** مع نقطة تنبيه التشابه، فلا
      //  يُنبَّه على خيطٍ غيرِ الذي سيُكتب فيه فعلاً. والرسائلُ والرموزُ
      //  والترتيبُ كما كانت بحرفها.
      const ctx = await maintenanceContext(req);
      if (!ctx.ok) return res.status(ctx.status).json({ error: ctx.error });
      const { patientId, opBranchId, serviceType } = ctx;

      const v = await mfg.validateExpertForBranch(expertUserId, opBranchId as number);
      if (!v.ok) return res.status(400).json({ error: v.reason });

      const item = maintenanceItem(req, serviceType);
      if (!item.ok) return res.status(400).json({ error: item.error });

      //  ══ **السعرُ وعلمُ الضمان — يُشتقّان في الخادم** (٠٦٩ + ٠٨٣) ═══════
      //  والعميلُ لا يُرسل سعراً نهائياً ولا نوعَ سعرٍ أبداً. و«ضمن الضمان»
      //  **حالةٌ مستقلّة**: الأصليُّ يبقى محفوظاً، والنهائيُّ صفر، ولا خصمَ
      //  معها — ولا تُقرأ من `kind === "free"` بعد اليوم.
      //  ══ **«متابعة» لا صيانة** (قرارُ المالك ٢٠٢٦-١٠-٠٥، ترحيل ٠٩٦) — عملُ الخبير بلا أجور: لا سعرَ ولا ضمانَ
      //  ولا قبض، والأمرُ بلا أرقامٍ أصلاً. ومالٌ يُرسَل معها يُردّ لا يُبتلَع.
      const followupRaw = req.body?.followup;
      if (followupRaw !== undefined && followupRaw !== null && typeof followupRaw !== "boolean") {
        return res.status(400).json({ error: MAINTENANCE_FOLLOWUP_FLAG_ERROR });
      }
      const isFollowup = followupRaw === true;
      if (isFollowup) {
        const moneySent = [req.body?.originalPrice, req.body?.discountAmount, req.body?.paidNow]
          .some((v) => v !== undefined && v !== null && v !== "" && Number(v) !== 0);
        if (moneySent || req.body?.underWarranty === true) {
          return res.status(400).json({ error: MAINTENANCE_FOLLOWUP_NO_MONEY_ERROR });
        }
      }
      const offer = isFollowup
        ? { ok: true as const, kind: "free" as const, originalPrice: null, finalPrice: 0, discountAmount: 0, underWarranty: false, error: undefined }
        : deriveMaintenanceTerms({
          originalPrice: req.body?.originalPrice, discountAmount: req.body?.discountAmount,
          underWarranty: req.body?.underWarranty,
        });
      if (!offer.ok) return res.status(400).json({ error: offer.error });

      //  ══ **لا صيانةَ مدفوعةً لمريضٍ ينتظر معاينةَ الطبيب** (§4.jc) — الصيانةُ قد تبدّل جزءاً (السليكون مثلاً)
      //  فتكرّر ما ستبيعه المعاينة. و«متابعة» والضمانُ بلا مال فلا بيعَ فيهما فيمرّان.
      if (!isFollowup && !offer.underWarranty && await refuseSaleIfExamPending(res, patientId as number)) return;

      //  ══ **«المبلغ المدفوع الآن» — إلزاميٌّ صراحةً، لا يُخمَّن من السعر**
      //  (نفسُ قاعدة بيع الجزء بحرفها) ═══════════════════════════════════════
      const paidNowResult = parseMaintenancePaidNow({
        raw: req.body?.paidNow, finalPrice: offer.finalPrice!,
      });
      if (!paidNowResult.ok) return res.status(400).json({ error: paidNowResult.error });

      //  ══ **صيانةٌ حدثت في يومٍ سابق** (طلبُ المالك ٢٠٢٦-٠٩-٣٠) ══════════════
      //  بقاعدة «تسجيل زيارة» نفسِها (`checkVisitDate`): لا مستقبل، وأقدمُ من ٣ أيام للمسؤول ولحامل `canBackdateVisits` (§4.fr). والزيارةُ
      //  وقيدُ الكلفة بتاريخ الصيانة. **والمقبوضُ يُسأل عنه صراحةً** حين يوجد: دُفع يومَ الصيانة ⟵ بتاريخها،
      //  أو دُفع اليوم ⟵ يدخل صندوقَ اليوم. والمجّانيُّ والضمانُ والدَّينُ بلا مقبوضٍ فلا سؤال.
      const rawVisitDate = typeof req.body?.visitDate === "string" ? req.body.visitDate.trim() : "";
      const visitYmd = rawVisitDate && rawVisitDate !== baghdadTodayYmd() ? rawVisitDate : null;
      let visitAt: Date | undefined;
      let paymentAtWall: string | undefined;
      if (visitYmd) {
        const dv = checkVisitDate(visitYmd, mayBackdateVisits(getSession(req)));
        if (!dv.ok) return res.status(dv.status).json({ error: dv.message });
        const moment = baghdadMomentOn(visitYmd);
        visitAt = moment.at;
        if (paidNowResult.amount > 0) {
          const paidOn = req.body?.paidOn;
          if (paidOn !== "visit_day" && paidOn !== "today") {
            return res.status(400).json({ error: MAINTENANCE_PAID_ON_REQUIRED_MESSAGE });
          }
          if (paidOn === "visit_day") paymentAtWall = moment.wall;
        }
      }

      const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";

      const out = await store.createMaintenanceOperation({
        patientId, branchId: opBranchId, serviceType, expertUserId,
        maintenanceComponent: item.component,
        deviceEpisodeId: item.deviceEpisodeId,
        legacyUnrecordedDevice: item.legacyUnrecordedDevice,
        originalPrice: offer.originalPrice, priceKind: offer.kind!, finalPrice: offer.finalPrice!,
        //  **وعلمُ الضمان** (ترحيل ٠٨٣) — مُشتقٌّ سلفاً، يُحفَظ على الأمر.
        underWarranty: offer.underWarranty,
        isFollowup,
        paidNow: paidNowResult.amount,
        visitAt, paymentAtWall,
        visitNotes: note || (isFollowup ? "متابعة لدى الخبير" : "صيانة طرف/مسند"),
        actor: actorOf(req),
        submissionToken,
      });

      //  ══ **الرمزُ نفسُه وصل مرّتين ⟶ نجاحٌ آمن، وصفرُ كتابة** ═════════════
      //  **قبل كلّ ما يلي**: لا سطرَ تدقيقٍ ثانٍ، ولا قيدَ يوميةٍ ثانٍ، ولا
      //  تدقيقَ دفعةٍ ثانٍ — والمعاملةُ نفسُها لم تكتب أمراً ولا زيارةً ولا
      //  قيدَ كلفةٍ ولا دفعة. و٢٠٠ لا ٢٠١: لم يُنشَأ شيءٌ في هذه المرّة.
      if (out.duplicate) {
        return res.json({ ok: true, duplicate: true, message: MAINTENANCE_DUPLICATE_MESSAGE });
      }

      await logAudit({
        entityType: "no_exam_operation",
        entityId: out.workOrderId, action: "create",
        userId: getSession(req).userId, userName: getSession(req).userName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        //  **حقيقةٌ مُهيكَلة كاملة** — لا نصَّ تدقيقٍ وحده: الجهازُ (أو
        //  الإقرارُ الصريح بعدم التسجيل)، والجزءُ، والخبيرُ، والأصليُّ
        //  والخصمُ والنهائيُّ والنوعُ، ومَن ومتى ورقمُ الأمر.
        newValues: {
          patientId, workOrderId: out.workOrderId, serviceType,
          operationKind: "maintenance",
          maintenanceComponent: item.component,
          deviceEpisodeId: out.deviceEpisodeId,
          legacyUnrecordedDevice: item.legacyUnrecordedDevice,
          expertUserId,
          originalPrice: offer.originalPrice, discountAmount: offer.discountAmount,
          finalPrice: offer.finalPrice, priceKind: offer.kind,
          //  **وسببُ صفرِ الأجر يُقال صريحاً** — التزامُ ضمانٍ سابق أم
          //  تبرّعٌ جديد. ولا يُقرأ أحدُهما من الآخر.
          underWarranty: offer.underWarranty,
          isFollowup,
          //  **حقيقةُ القبض — لا تُستنتَج من السعر**: كم دُفع الآن، وكم
          //  تبقّى ديناً على هذه العمليةِ بعينها (لا على المريض كلِّه).
          paidNow: out.paidNow, paymentId: out.paymentId,
          remainingUnpaid: offer.finalPrice! - out.paidNow,
          note: note || null,
        },
        notes: isFollowup ? "متابعة لدى الخبير — بلا أجور" : (offer.underWarranty
          ? `صيانة — ${MAINTENANCE_WARRANTY_LABEL}، بلا أجور`
            + (offer.originalPrice !== null
              ? ` (القيمة الاسمية ${offer.originalPrice.toLocaleString("en-US")} د.ع)` : "")
          : offer.kind === "free"
          ? `صيانة — مجّاني (أصلُه ${offer.originalPrice!.toLocaleString("en-US")} د.ع)`
          : `صيانة — ${offer.finalPrice!.toLocaleString("en-US")} د.ع`
            + (offer.kind === "discount"
              ? ` (بعد خصم ${offer.discountAmount!.toLocaleString("en-US")}`
                + ` من ${offer.originalPrice!.toLocaleString("en-US")})`
              : ""))
          //  **وسطرُ القبض** — دَينٌ أو دفعٌ جزئيّ أو كامل.
          + (offer.kind === "free" ? ""
            : out.paidNow <= 0 ? " — دَينٌ كامل، لم يُدفَع شيء الآن"
              : out.paidNow >= offer.finalPrice!
                ? ` — دُفع بالكامل الآن (${out.paidNow.toLocaleString("en-US")} د.ع)`
                : ` — دُفع جزئياً الآن (${out.paidNow.toLocaleString("en-US")} د.ع،`
                  + ` تبقّى ${(offer.finalPrice! - out.paidNow).toLocaleString("en-US")} د.ع)`),
      });

      //  ══ القبضُ — القيدُ اليوميّ والتدقيقُ بعد الالتزام (نفسُ نمط بيع
      //  الجزء أعلاه بحرفه، المرحلة السادسة) ═══════════════════════════════
      if (out.payment) {
        await createJournalForPayment(out.payment, getSession(req).userId);
        await logAudit({
          entityType: "payment",
          entityId: out.payment.id,
          action: "create",
          userId: getSession(req).userId, userName: getSession(req).userName ?? null,
          branchId: out.payment.branchId,
          newValues: out.payment,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent") ?? null,
        });
      }

      //  صيانةٌ شراء ⟵ «نزّل التطبيق للمريض» إن كان مؤهَّلاً بلا جهاز (بوابةُ المريض).
      notePortalInvite(patientId);
      //  **بلا مراجعةٍ لاحقة** — لا `routeRetrospectiveReview` هنا: الطبيبُ
      //  بلا سلطةٍ على هذا المسار من أوّله، فلا حاجةَ لإخباره.
      return res.status(201).json({
        ok: true, workOrderId: out.workOrderId, deviceEpisodeId: out.deviceEpisodeId,
        originalPrice: offer.originalPrice, discountAmount: offer.discountAmount,
        finalPrice: offer.finalPrice, priceKind: offer.kind,
        underWarranty: offer.underWarranty,
        paidNow: out.paidNow, paymentId: out.paymentId,
        remainingUnpaid: offer.finalPrice! - out.paidNow,
        message: MAINTENANCE_SUCCESS_MESSAGE,
      });
    } catch (err) {
      fail(res, err, "تعذّر تسجيل الصيانة");
    }
  });

  // ══ ② الطابورُ الموروث — إكمالُ مبالغَ سُجِّلت قبل التغيير ═══════════════
  //
  //  **ولا صفَّ جديد يدخله**: العملياتُ الجديدة تُقيَّد مبالغُها لحظتَها.
  //  وما بقي هنا مالٌ حقيقيٌّ لعملياتٍ وقعت، ينتظر إنساناً يُنهيه — والإنسانُ
  //  هو الاستقبالُ ومديرُ الفرع والمسؤول، لا طبيب.

  /**
   * **طابورُ الإكمال الموروث** — بنطاق الفرع وحده.
   *
   * ولا يُقصَر على اختصاصٍ طبّيّ بعد اليوم: الطبيبُ خرج من سلطة المال،
   * فقصرُ القائمة على اختصاصاته كان سيُخفي صفوفاً عمّن صار يملك إنهاءها.
   */
  app.get("/api/no-exam/review", isAuthenticated, async (req: Req, res) => {
    try {
      if (!canFinalizeLegacyCharge(chargeSession(req))) return res.json({ rows: [] });
      res.json({ rows: await store.listLegacyOpen(branchScope(req)) });
    } catch (err) {
      fail(res, err, "تعذّر تحميل المبالغ السابقة");
    }
  });

  /**
   * **شارةُ الطابور الموروث** (المرحلة الخامسة) — فيُعرَف أن هناك ما ينتظر
   * بلا فتح الصفحة، تماماً كشارة «مُعادة للتصحيح». `count` وحده — لا حاجةَ
   * لتفريق «لي» هنا: لا مالكَ شخصياً لصفٍّ موروث كهذا.
   */
  app.get("/api/no-exam/review/count", isAuthenticated, async (req: Req, res) => {
    try {
      res.json({ count: (await legacyReviewBadge(req)) ?? 0 });
    } catch (err) {
      fail(res, err, "تعذّر قراءة عدّاد المبالغ السابقة");
    }
  });

  /** **الإكمال** — ويُقيَّد المبلغُ مرّةً واحدة بالضبط بالكاتب القانونيّ. */
  app.post("/api/no-exam/charges/:id/approve", isAuthenticated, async (req: Req, res) => {
    try {
      const chargeId = Number(req.params.id);
      if (!Number.isFinite(chargeId)) return res.status(400).json({ error: "معرّف غير صالح" });
      //  ردٌّ مبكّر لمن ليس مخوَّلاً أصلاً — والحارسُ الأخير تحت القفل.
      if (!canFinalizeLegacyCharge(chargeSession(req))) {
        return res.status(403).json({
          error: "إكمال المبالغ السابقة للاستقبال ومدير الفرع والمسؤول",
        });
      }
      //  **ولا لقطةَ قبل القفل**: الخبيرُ والهويّةُ يُقرآن من الصفّ المقفول
      //  داخل المعاملة ويُعاد التحقّق منهما هناك — فما قُرئ قبل القفل قد
      //  يشيخ قبل أن يُكتب دينار.
      const out = await store.approveCharge({
        chargeId, actor: actorOf(req), eligible: finalizeGate(req),
      });
      await logAudit({
        entityType: "pending_service_charge", entityId: chargeId, action: "update",
        userId: getSession(req).userId, userName: getSession(req).userName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        oldValues: { status: "pending_review", amount: out.charge.amount },
        newValues: {
          status: "approved", amount: out.charge.amount, workOrderId: out.workOrderId,
        },
        notes: `إكمال مبلغ سابق بلا معاينة — ${out.charge.amount} د.ع`,
      });
      res.json({ ok: true, charge: out.charge, workOrderId: out.workOrderId });
    } catch (err) {
      fail(res, err, "تعذّر اعتماد المبلغ");
    }
  });

  /** **الإعادةُ للتصحيح** — بسببٍ إلزاميّ، ولا شيءَ يُهدَم ولا دينارَ يتحرّك. */
  app.post("/api/no-exam/charges/:id/return", isAuthenticated, async (req: Req, res) => {
    try {
      const chargeId = Number(req.params.id);
      if (!Number.isFinite(chargeId)) return res.status(400).json({ error: "معرّف غير صالح" });
      if (!canFinalizeLegacyCharge(chargeSession(req))) {
        return res.status(403).json({
          error: "إكمال المبالغ السابقة للاستقبال ومدير الفرع والمسؤول",
        });
      }
      const charge = await store.returnCharge({
        chargeId, reason: String(req.body?.reason ?? ""),
        actor: actorOf(req), eligible: finalizeGate(req),
      });
      await logAudit({
        entityType: "pending_service_charge", entityId: chargeId, action: "update",
        userId: getSession(req).userId, userName: getSession(req).userName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        oldValues: { status: "pending_review" },
        newValues: { status: "returned", returnReason: charge.returnReason },
        notes: `إعادة مبلغ للتصحيح — ${charge.returnReason}`,
      });
      res.json({ ok: true, charge });
    } catch (err) {
      fail(res, err, "تعذّر إعادة العملية");
    }
  });

  // ══ ③ طابورُ الاستقبال — المُعادات ═════════════════════════════════════

  app.get("/api/no-exam/returned", isAuthenticated, async (req: Req, res) => {
    try {
      if (!canCorrectReturned(chargeSession(req))) return res.json({ rows: [] });
      res.json({ rows: await store.listReturned(branchScope(req)) });
    } catch (err) {
      fail(res, err, "تعذّر تحميل المُعادات");
    }
  });

  /**
   * **الشارةُ** — فيُعرَف أن هناك ما ينتظر بلا فتحِ الصفحة.
   *
   * `branch` هو الرقمُ الحاكم (المهمّةُ للفرع)، و`mine` تبليغٌ شخصيٌّ لمن
   * أنشأها — **ولا يقفل التصحيحَ عليه** فقد يكون غائباً.
   */
  app.get("/api/no-exam/returned/count", isAuthenticated, async (req: Req, res) => {
    try {
      res.json((await returnedBadge(req)) ?? { branch: 0, mine: 0 });
    } catch (err) {
      fail(res, err, "تعذّر قراءة عدّاد المُعادات");
    }
  });

  /** **التصحيحُ وإعادةُ الإرسال — على الصفّ نفسِه** ولا صفَّ ثانٍ يُستنسَخ. */
  app.post("/api/no-exam/charges/:id/resubmit", isAuthenticated, async (req: Req, res) => {
    try {
      const chargeId = Number(req.params.id);
      if (!Number.isFinite(chargeId)) return res.status(400).json({ error: "معرّف غير صالح" });
      if (!canCorrectReturned(chargeSession(req))) {
        return res.status(403).json({ error: "غير مصرح" });
      }
      const charge = await store.resubmitCharge({
        chargeId, amount: Number(req.body?.amount),
        note: typeof req.body?.note === "string" ? req.body.note.trim() || null : null,
        actor: actorOf(req),
        //  الفرعُ يُقرأ من صفّ العملية **تحت القفل** لا من الطلب.
        reachable: (c) => canReachBranch(req, c.branchId),
      });
      await logAudit({
        entityType: "pending_service_charge", entityId: chargeId, action: "update",
        userId: getSession(req).userId, userName: getSession(req).userName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        oldValues: { status: "returned" },
        newValues: { status: "pending_review", amount: charge.amount },
        notes: `تصحيح وإعادة إرسال — ${charge.amount} د.ع`,
      });
      res.json({ ok: true, charge });
    } catch (err) {
      fail(res, err, "تعذّر إعادة الإرسال");
    }
  });

  // ══ ④ القراءةُ على الملفّ ══════════════════════════════════════════════

  app.get("/api/patients/:patientId/pending-charges", isAuthenticated, async (req: Req, res) => {
    try {
      const patientId = Number(req.params.patientId);
      if (!Number.isFinite(patientId)) return res.status(400).json({ error: "معرّف غير صالح" });
      const patient = await patientRow(patientId);
      if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
      //  فرعُ التسجيل **أو** فرعٌ أُتيح له الملفّ (ترحيل ٠٨٠).
      if (!(await scopeReachesPatient(branchScope(req),
        { id: patientId, branchId: patient.branch_id ?? null }))) {
        return res.status(403).json({ error: "لا يمكنك الاطّلاع على مرضى فرع آخر" });
      }
      //  **وفرعُ الحركة**: فرعُ الموظّف إن كان يصل هذا الملفّ، وإلّا فرعُ
      //  التسجيل — فعمليةُ ذي قار تُفتَح وتُقيَّد في ذي قار.
      const opBranchId = resolveActingBranchId({
        scope: branchScope(req),
        sessionBranchId: getSession(req).branchId ?? null,
        homeBranchId: patient.branch_id ?? null,
        patientBranchIds: await patientBranchIdsOf(
          { id: patientId, branchId: patient.branch_id ?? null }),
      });
      res.json({ rows: await store.listForPatient(patientId) });
    } catch (err) {
      fail(res, err, "تعذّر تحميل مبالغ المريض المعلّقة");
    }
  });

  /** **الرحلةُ كاملةً** — فلا يمحو سببُ إعادةٍ سبباً قبله. */
  app.get("/api/no-exam/charges/:id/events", isAuthenticated, async (req: Req, res) => {
    try {
      const chargeId = Number(req.params.id);
      if (!Number.isFinite(chargeId)) return res.status(400).json({ error: "معرّف غير صالح" });
      const charge = await store.getCharge(chargeId);
      if (!charge) return res.status(404).json({ error: "العملية غير موجودة" });
      if (!canReachBranch(req, charge.branchId)) {
        return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      }
      res.json({ charge, events: await store.getChargeEvents(chargeId) });
    } catch (err) {
      fail(res, err, "تعذّر تحميل سجل العملية");
    }
  });
}
