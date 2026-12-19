// نقاط REST لمتابعة ما بعد المعاينة واعتماد البيع.
//
// ══ الصلاحيات — مفروضةٌ هنا لا في الواجهة ═══════════════════════════════
//
//   قراءةُ الملفّ                — استقبال · محاسب · مدير فرع · طبيب · مسؤول
//   المتابعة التجارية (الصفوفُ    — استقبال · مدير فرع · **طبيبٌ مخوَّل** · مسؤول
//   الموروثة — `service_path`
//   ≠ `exam` فقط)
//   (تأجيل · إغلاق · إعادة فتح · تواصل · إسناد خبير · تأكيد شراء ·
//    تحديد السعر التجاري)
//   إشارةُ «يرغب بالشراء الآن»   — طبيبٌ مخوَّل · مسؤول
//   حسمُ طلبِ سعرٍ قديمٍ معلَّق    — طبيبٌ مخوَّل · مسؤول (توافقٌ رجعي)
//
// ══ ⚠ **مسارُ المعاينة الجديد (`service_path = 'exam'`) — المرحلة الثانية،
//    وتصحيحُها 2026-08-28** ═══════════════════════════════════════════════
//
//   إتمامُ البيع / «لم يشترِ»    — **استقبال · محاسب · مدير فرع · مسؤول
//   (`/complete-sale`, `/not-bought`)  عام — ولا الطبيبُ إطلاقاً**
//   (`canCompleteReceptionSale`، مصدرُ الحقيقة الواحد — والبابان الجديدان
//   يتحقّقان صراحةً من `service_path = 'exam'` قبل أيّ كتابة).
//
//   **وكلُّ بابٍ تجاريٍّ قديم — `/expert`, `/commercial`,
//   `/commercial-price`, `/confirm-purchase`, `/approve-purchase`, `/close`،
//   ومعها `/defer`, `/accept-price`, `/purchase-interest` — متقاعدٌ على
//   هذا المسار للجميع بلا استثناءٍ للدور، ولو كان مسؤولاً عاماً.**
//   `retiredOnExamPath` هي الحارسُ الواحد لكلّها: **عقدُ مسارٍ لا قيدُ
//   صلاحية** — الردُّ ٤٠٩ لا ٤٠٣، لأن المشكلة «هذا البابُ ليس بابَ هذه
//   العملية» لا «أنت لا تملك صلاحية».
//
// **والقاعدةُ في سطر لهذا المسار**: لا سلطةَ تجاريةً للطبيب إطلاقاً على
// الإطلاق — لا من الأبواب الجديدة ولا من القديمة (القسم 4.h/4.f/4.i في
// CLAUDE.md). **والمحاسبُ كالاستقبال تماماً هنا** — كلاهما يكلّم المريض
// ويقرّر البيع، وهذا خلاف بابِ «تحديد السعر التجاري» القديم (مديرُ الفرع/
// المسؤول حصراً) الذي **بقي محصوراً بحرفه للصفوف الموروثة وحدها** (ولا
// يجوز أن يُستعمَل على مسار المعاينة إطلاقاً بعد اليوم — مثله كمثل بقية
// الأبواب القديمة). الاستعلاماتُ (استقبالٌ أو محاسبٌ أو مديرُ فرع) تختار
// الخبيرَ وتُدخل السعرَ الأصليّ ومقدارَ الخصم، والخادمُ يشتقّ الباقي ويبيع
// ذرّياً. **وصفوفُ المسار القديم لا تُمَسّ**: تبقى على قاعدة الصلاحيات
// الموروثة أعلاه بحرفها — بما فيها الطبيب.
//
// **وسلطةُ المسؤول تُفحَص أوّلاً** في كل بوّابة، فلا يقيّدها دورٌ عاديّ —
// ومَن يحمل `isAdmin` يمرّ **بهذه السلطة لا بدوره**، طبيباً كان أم غيره.
// **والطبيبُ المسؤولُ الفعليّ في النظام القائم يحمل `isAdmin`**، فسلطتُه
// التجاريةُ الكاملة تمرّ من هنا — لا من دورٍ طبّيٍّ خاص، ولا من هويّةٍ
// مكتوبةٍ في الكود.
//
// ونطاقُ الفرع مفروضٌ في كل نقطة: يُقرأ فرع المتابعة من صفّها لا من الطلب.

import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { db } from "../db";
import { createJournalForPayment } from "../accounting/auto_journal";
import { storage } from "../storage";
import * as store from "./store";
import { FollowupError } from "./store";
import * as decisionQueue from "./decision_queue_store";
import { scopeReachesPatient } from "../patients/branch_access";
import { DeviceEpisodeError } from "../device_episodes/store";
import {
  canActCommercially, canCancelDecision, canCorrectSalePrice, canConfirmPurchase,
  canDecideLegacyPriceRequest, canSetCommercialPrice, canSignalPurchaseInterest,
  canViewFollowup, allowedActions, isTerminal,
} from "@shared/followup";
import {
  saleState, missingLabel, PURCHASE_DECISION_LABELS, PRICE_KIND_LABELS,
  COMMERCIAL_FIELD_LABELS, canOverwriteCommercialField, ownerLabel,
  examPathActions, examPathStatusLine, canCompleteReceptionSale,
  type CommercialField,
} from "@shared/commercial";
import {
  LOCK_CONFLICT_CODE, LOCK_CONFLICT_ERROR, isLockConflictError,
} from "@shared/lock_conflict";
import * as discountStore from "../discounts/store";
import { followupDiscountRef } from "@shared/discount";
import { discountAuditNote } from "../discounts/routes";
import { actorRoleSnapshotOf, isDecisionQueueState } from "@shared/decision_queue";
import * as returnToPurchase from "./return_to_purchase_store";
import { canCreateReview } from "@shared/medical_review";
import { specialtyLabel } from "@shared/medical";
import { rolesOf } from "@shared/user_roles";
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
    permissions: (s?.permissions ?? {}) as Record<string, any>,
  };
}

/** الفروع التي يصلها المستخدم. `null` = مسؤول، أي كل الفروع. */
function branchScope(req: Req): number[] | null {
  const s = getSession(req);
  if (s.isAdmin) return null;
  if (s.accessible.length > 0) return s.accessible;
  return s.branchId ? [s.branchId] : [];
}

/** **شارةُ «بانتظار الحسم»** (§4.ii) — البابُ `/api/followups/decision-queue/count` و`/api/sidebar/badges`. `null` = ليس أهلاً. */
export async function decisionQueueBadge(req: Req): Promise<number | null> {
  if (!canCompleteReceptionSale(getSession(req))) return null;
  return await decisionQueue.countDecisionQueueWaiting(branchScope(req));
}

function canReachBranch(req: Req, branchId: number | null): boolean {
  const scope = branchScope(req);
  if (scope === null) return true;
  if (branchId === null) return false;
  return scope.includes(branchId);
}

const actorOf = (req: Req) => {
  const s = getSession(req);
  //  **لقطةُ الدور** (المرحلة الخامسة) — تُقرأ من الجلسة الموقَّعة لحظةَ
  //  الفعل نفسِه. `actorRoleSnapshotOf` تفحص `isAdmin` أوّلاً وبلا شرط —
  //  مسؤولٌ يحمل دوراً آخر يُختَم `global_admin` بسلطته لا بدوره.
  return { userId: s.userId, userName: s.userName, role: actorRoleSnapshotOf(s) };
};

/**
 * الجلسةُ كما يقرؤها حارسُ المالكية (ترحيل ٠٦٦) — **من الجلسة الموقَّعة لا
 * من الطلب**. تُمرَّر إلى كلّ كاتبٍ تجاريّ في المخزن، والمُترجِمُ يُلزم بها
 * في التوقيع فلا يسقط الحارسُ بالسهو.
 */
const ownerSessionOf = (req: Req) => {
  const s = getSession(req);
  return {
    userId: s.userId, role: s.role, roles: s.roles, isAdmin: s.isAdmin, permissions: s.permissions,
  };
};

/**
 * **الأبوابُ المتقاعدة على مسار المعاينة — للجميع بلا استثناءٍ للدور**
 * (المرحلة الثانية، وتصحيحُها 2026-08-28).
 *
 * `defer` · «قبل السعر» · «يرغب بالشراء» · **«إغلاقٌ بلا شراء» القديم**
 * (`/close`) — ومعها الآن `/expert` و`/commercial` و`/commercial-price`
 * و`/confirm-purchase`/`/approve-purchase` — كانت خطواتٍ حول واقعةٍ واحدة
 * صار يُسجّلها الموظّفُ مباشرة: اشترى (`/complete-sale`) أو لم يشترِ
 * (`/not-bought`، سببٌ حرٌّ إلزاميّ لا رمزٌ من قائمةٍ ثابتة). فتُردّ على
 * العمليات الجديدة برسالةٍ تدلّ على البابِ الواحد.
 *
 * **وهذا عقدُ مسارٍ لا قيدُ صلاحية** — الردُّ ٤٠٩ لا ٤٠٣، وللجميع بلا
 * استثناء: **الاستقبالُ والمحاسبُ ومديرُ الفرع والمسؤولُ العام يُردّون عن
 * هذه الأبواب على عمليةٍ من المسار الجديد بعينه تماماً كالطبيب** — لا لأنهم
 * لا يملكون الصلاحية (يملكونها، عبر `/complete-sale` و`/not-bought`)، بل
 * لأن البابَ القديم نفسَه تقاعد على هذا المسار. **تصحيحٌ عن تصميمٍ أوّل** كان
 * يستثني الاستقبالَ ومديرَ الفرع والمسؤولَ من هذا التقاعد بحارسٍ دوريٍّ منفصل
 * (`blockedOnNewExamPath`، مُزال) — فبابان فقط يُتمّان البيعَ على هذا
 * المسار، ولا ثالثَ ولو لمسؤولٍ عام.
 *
 * **والصفوفُ القديمة لا تُمَسّ**: حلقةٌ بلا مسار (`service_path IS NULL`) أو
 * متابعةٌ بلا حلقة تبقى على أفعالها كلِّها حتى تنفد — فلا يُحبَس ملفٌّ في
 * حالةٍ لا زرَّ لها، وتبقى `/expert`/`/commercial`/`/commercial-price`/
 * `/confirm-purchase`/`/close` مفتوحةً لها بقاعدة الصلاحيات الموروثة أعلاه
 * بحرفها — بما فيها الطبيب.
 */
async function retiredOnExamPath(res: any, followupId: number): Promise<boolean> {
  if (!(await store.isExamPathFollowup(followupId))) return false;
  res.status(409).json({
    error: "هذه العملية على المسار المبسّط — سجّل «اشترى» أو «لم يشترِ»"
      + " من «إتمام البيع» مباشرة في بطاقة المريض.",
  });
  return true;
}

/** يترجم خطأ العمل إلى ردٍّ صريح — والسباق يُقال للمستخدم لا يُبتلع. */
function fail(res: any, err: unknown): boolean {
  if (err instanceof FollowupError) {
    res.status(err.status).json({ error: err.message, ...(err.extra ?? {}) });
    return true;
  }
  //  ══ **وتعارضُ الأقفال خطأُ عملٍ أيضاً** ═════════════════════════════
  //   إلغاءُ معاينةٍ يجري على الملفّ نفسِه في اللحظة نفسِها يُنتج جموداً
  //   حقيقياً، فتُسقط القاعدةُ إحدى المعاملتين **كاملةً**. وبلا هذه
  //   الترجمة كان المنادي يرمي من معالجٍ غيرِ متزامن، فلا يصل الطلبَ ردٌّ
  //   إطلاقاً — يبقى الموظّفُ أمام دوّارةٍ لا يعرف أوقع البيعُ أم لا.
  //
  //   **ولا إعادةَ تلقائية**: القرارُ له، والرسالةُ تقول إن شيئاً لم يقع.
  if (isLockConflictError(err)) {
    res.status(409).json({ error: LOCK_CONFLICT_ERROR, code: LOCK_CONFLICT_CODE });
    return true;
  }
  //  ══ **وأخطاءُ طبقة الحلقات تُقال أيضاً** (٢٠٢٦-٠٩-٢٤) ═════════════════
  //   البيعُ يمرّ بـ`assignManufacturing` داخل المعاملة، وحارسُها يرمي
  //   `DeviceEpisodeError` بحالته ورسالته العربية. وكان يصعد من هنا فيُرمى
  //   من معالجٍ غيرِ متزامن — **فلا يصل الطلبَ ردٌّ إطلاقاً** والموظّفُ أمام
  //   دوّارة (مُعادٌ حيّاً). والمعاملةُ تراجعت كاملةً أصلاً.
  if (err instanceof DeviceEpisodeError) {
    res.status(err.status).json({ error: err.message });
    return true;
  }
  //   وضغطةٌ متزامنة سبقت إلى أمر البناء — حارسُ «تخصيص» القائم نفسُه.
  if ((err as any)?.name === "ActiveAssignmentError") {
    res.status(409).json({ error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — حدّث الصفحة" });
    return true;
  }
  return false;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/**
 * رسالةُ الردّ لمن ليس من مسؤولي المتابعة.
 *
 * **تقول مَن يفعلها لا «غير مصرح» عارية**: مَن يقرأ ردّاً عارياً يظنّ حسابَه
 * معطّلاً ويتّصل بالدعم. وهي تصيب المحاسبَ والمعالجَ وخبيرَ الأطراف —
 * أمّا الطبيبُ المخوَّل فيمرّ.
 */
const COMMERCIAL_ONLY =
  "متابعة ما بعد المعاينة للاستقبال ومدير الفرع والطبيب المخوَّل والمسؤول العام";

export function registerFollowupRoutes(app: Express, isAuthenticated: any) {
  /**
   * يقرأ المتابعة ويفرض نطاق الفرع **قبل أي شيء آخر**.
   *
   * والفرع يُقرأ من صفّ المتابعة نفسه لا من جسم الطلب — فمعرّفٌ من فرعٍ
   * آخر يُردّ ولو ورد في عنوانٍ صحيح.
   */
  async function loadInScope(req: Req, res: any): Promise<store.FollowupRow | null> {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "معرّف غير صالح" });
      return null;
    }
    const f = await store.getFollowup(id);
    if (!f) {
      res.status(404).json({ error: "المتابعة غير موجودة" });
      return null;
    }
    if (!canReachBranch(req, f.branchId)) {
      res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      return null;
    }
    return f;
  }

  // ── قراءة: متابعات مريض + تاريخها ────────────────────────────────────
  /** خاناتُ الجهاز الإلزامية لـ«اشترى»: قيمُها (الوصفةُ أوّلاً ثمّ ما حُفظ على الحلقة) وما ينقص منها — أو `null` بلا حلقة. */
  async function saleSpecsOf(f: { deviceEpisodeId: number | null; serviceType: string }) {
    const ds = await import("@shared/device_specs");
    if (f.deviceEpisodeId === null || !ds.isDeviceKind(f.serviceType)) return null;
    const rxm = await import("../medical/episode_prescription");
    const exam = await rxm.effectiveExamForEpisode(f.deviceEpisodeId, undefined, f.serviceType);
    const fromExam = exam ? rxm.deviceSpecsFromPrescription(f.serviceType, exam.prescription) : {};
    const merged = ds.mergeDeviceSpecs(fromExam, await rxm.storedEpisodeSpecs(f.deviceEpisodeId));
    const kind = f.serviceType;
    //  **الخاناتُ بحسب بتر هذا الجهاز** (§4.de): تحت الركبة بلا ركبة، والسليكونيُّ بلا قدم، ولمبتور الطرفين خاناتُ كلّ جهة.
    return {
      //  **ولكلّ خانةٍ قائمتُها وحقلُها الحرّ** (§4.dw) — بنوع طرفها.
      fields: ds.saleSpecFieldsFor(f.serviceType, merged).map((x) => ({
        key: x.key, label: x.label, value: ds.specResolved(merged, x.key) || null, fromDoctor: Boolean(ds.specResolved(fromExam, x.key)),
        ...ds.saleSpecFieldExtras(kind, merged, x.key),
      })),
      missing: ds.missingSaleSpecs(f.serviceType, merged),
      //  **ونوعُ الطرف مبنيّاً** (§4.dw التكملة ٢) — يُعرض ولا يُطلب: الاسمُ نفسُه في الاستمارة وأمر التصنيع.
      typeName: kind === "prosthetic" ? (await import("@shared/limb_specs")).prostheticTypeText(merged) || null : null,
      //  **وأطرافُه المصنوعة** (§4.de (ب)) — لسعرٍ لكلّ طرف أو سعرٍ واحد في نافذة البيع.
      ...ds.saleLimbsFor(f.serviceType, merged),
    };
  }

  app.get("/api/followups/patient/:patientId", isAuthenticated, async (req: Req, res) => {
    //  ملفُّ المتابعة يحمل السعر المعتمد وهاتفَ المريض وسببَ تردّده — فقراءتُه
    //  لمسؤولي المتابعة وحدهم. وخبيرُ الأطراف والمحاسب خارجها.
    if (!canViewFollowup(getSession(req))) return res.status(403).json({ error: "غير مصرح" });
    const patientId = Number(req.params.patientId);
    if (!Number.isFinite(patientId)) return res.status(400).json({ error: "معرّف غير صالح" });
    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    //  فرعُ التسجيل **أو** فرعٌ أُتيح له الملفّ (ترحيل ٠٨٠).
    if (!(await scopeReachesPatient(branchScope(req), patient))) {
      return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    }
    //  ══ **القرارُ المنتظر لفرعه وللمسؤول وحدهما** (قرارُ المالك
    //  ٢٠٢٦-٠٩-٢٥) ═══════════════════════════════════════════════════════
    //  «لا منطقَ من رؤية فرعٍ آخر القرار، لأن الفرعَ الآخر لم ولن يعرف أن
    //  اشترى المريضُ أو لم يشترِ». فملفٌّ مُتاحٌ لعدّة فروع يعرض لكلّ فرعٍ
    //  قراراتِه المنتظرة وحدها، والمحسومُ تاريخٌ يقرؤه الجميعُ كما كان.
    //  والشرطُ شرطُ الأفعال نفسُه (`canReachBranch` في `loadInScope`): ما
    //  لا يُعرَض هو بعينه ما كان الخادمُ سيردّه ٤٠٣ عند الضغط.
    const rows = (await store.getFollowupsForPatient(patientId))
      .filter((f) => isTerminal(f.status) || canReachBranch(req, f.branchId));
    const s = getSession(req);
    const owner = ownerSessionOf(req);
    //  **انحرافُ كلفة القسم بعد البيع** لكلّ بيعٍ يُصحَّح (§4.gh) — فتقوله نافذةُ التصحيح من أوّل فتحها، ويُطوى بموافقة.
    const caseOfFollowup = new Map<number, number>();
    if (canCorrectSalePrice(s)) {
      for (const x of await store.salePriceCorrectablesForPatient(patientId)) caseOfFollowup.set(x.followupId, x.caseId);
    }
    const driftByCase = new Map<number, Awaited<ReturnType<typeof store.saleCostDriftForCase>>>();
    for (const cid of Array.from(new Set(Array.from(caseOfFollowup.values())))) driftByCase.set(cid, await store.saleCostDriftForCase(db, cid));
    const withDetail = await Promise.all(rows.map(async (f) => {
      //  ══ **الشاشةُ تقرأ ما يقرؤه الخادم** (المرحلة ٢) ══════════════════
      //  ما بقي ناقصاً · وأيُّ حقلٍ مقفولٌ على مَن · والأفعالُ المتاحة —
      //  كلُّها من الدوالّ التي تحرس النقاط نفسِها، فلا يظهر زرٌّ يُردّ ولا
      //  يُخفى زرٌّ يُقبَل.
      const examPath = f.episodeServicePath === "exam";
      const st = saleState({
        priceKind: f.priceKind, expertUserId: f.selectedExpertUserId,
        expertRequired: f.needsExpert,
      });
      //  **صلاحيةُ المسار الجديد لا القديمة**: البيعُ على مسار المعاينة
      //  بابان فقط (`/complete-sale`, `/not-bought`)، ومَن يفتحهما
      //  `canCompleteReceptionSale` — لا `canConfirmPurchase` الموروثة
      //  (تشمل الطبيبَ لصفوفٍ قديمة لا علاقة لها بهذا المسار).
      const mayAct = canCompleteReceptionSale(owner);
      //  ثلاثةُ حقولٍ مملوكة — تُبنى مرّةً وتُستعمَل في الأفعال والأقفال
      //  والتسميات معاً، فلا ثلاثُ نسخٍ من الشكل نفسه تنحرف يوماً.
      const priceField = {
        owner: f.priceOwner, ownerUserId: f.priceOwnerUserId, ownerName: f.priceOwnerName,
      };
      const expertField = {
        owner: f.expertOwner, ownerUserId: f.expertOwnerUserId, ownerName: f.expertOwnerName,
      };
      const decisionField = {
        owner: f.purchaseDecisionOwner, ownerUserId: f.purchaseDecisionUserId,
        ownerName: f.purchaseDecisionName,
      };
      return {
        ...f,
        examPath,
        missing: st.missing,
        missingLabel: missingLabel(st.missing),
        statusLine: examPath
          ? examPathStatusLine({
            status: f.status, decision: f.purchaseDecision, missing: st.missing,
          })
          : null,
        //  ══ **`complete_sale` يلزم الحقولَ الثلاثة لا القرارَ وحده**
        //  (تصحيحٌ لاحق) ═══════════════════════════════════════════════
        //  `setCommercialFields` تكتب السعرَ والخبيرَ والقرارَ معاً — فزرٌّ
        //  يظهر من فحص القرار وحده كان يُردّه الخادمُ ٤٠٣ إن كان السعرُ أو
        //  الخبيرُ مملوكاً للطبيب على صفٍّ موروث. `not_bought` لا يلزم إلا
        //  القرار، فقد تُعرَض وحدها.
        actions: examPath
          ? examPathActions({
            session: owner, status: f.status,
            decisionField, priceField, expertField, mayAct,
          })
          : null,
        //  ══ **«إلغاء الحسم» سلطةٌ إدارية مستقلّة** (ترحيل ٠٨١) ══════════
        //  **لا تُطوى في `actions`**: تلك أفعالُ البيع، بوّابتُها
        //  `canCompleteReceptionSale` وحُرّاسُ المالكية التجارية. وهذه
        //  بوّابتُها أضيقُ (مسؤولٌ أو مديرُ فرع) ولا تحرسها مالكيةُ حقلٍ
        //  إطلاقاً — فلا تكتب حقلاً تجارياً أصلاً. وخلطُهما كان يجعل
        //  الطبيبَ يراها (لو وُسِّعت) أو يحجبها عن مديرِ فرعٍ لصفٍّ موروثٍ
        //  سعرُه مملوكٌ للطبيب — والحالتان خطأ.
        //
        //  **والمنتهيةُ لا تُلغى**: الشاشةُ تعرف من الحالة، والخادمُ يردّ
        //  ٤٠٩ على أيّ حال.
        mayCancelDecision: canCancelDecision(s) && !isTerminal(f.status),
        //  **«تصحيح سعر البيع»** (§4.ge) — لبيعٍ تمّ بجهازٍ مرتبط، للمسؤول ومدير الفرع؛ والخادمُ يعيد الشروطَ كلَّها تحت القفل.
        //  والجهازُ نفسُه قيد التصنيع أو مسلَّم وغيرُ مُبطَل — فلا يظهر زرٌّ يردّه الخادمُ دائماً (أمرٌ أُلغي فأُلغي جهازُه).
        //  **ومن فرعٍ يصله السائل** (مراجعة Codex على #719): الملفُّ المشترك يعرض المنتهيةَ من فروعٍ أخرى، و`loadInScope` يردّها ٤٠٣.
        mayCorrectSalePrice: canCorrectSalePrice(s) && f.status === "converted" && f.deviceEpisodeId !== null
          && canReachBranch(req, f.branchId)
          && await store.episodeAllowsSalePriceCorrection(f.deviceEpisodeId),
        saleCostDrift: caseOfFollowup.has(f.id) ? driftByCase.get(caseOfFollowup.get(f.id)!) ?? null : null,
        //  **الأقفالُ يقولها الخادم** — والشاشةُ تعرضها ولا تخترعها.
        locks: {
          price: !canOverwriteCommercialField({ field: priceField, session: owner }),
          expert: !canOverwriteCommercialField({ field: expertField, session: owner }),
          decision: !canOverwriteCommercialField({ field: decisionField, session: owner }),
        },
        ownerLabels: {
          price: ownerLabel(priceField),
          expert: ownerLabel(expertField),
          decision: ownerLabel(decisionField),
        },
        events: await store.getEvents(f.id),
        priceRequests: await store.getPriceRequests(f.id),
        //  **خاناتُ الجهاز لنافذة «إتمام البيع»** (§4.cq): ما كتبه الطبيبُ يُعرَض، وما ينقص يُملأ هناك قبل «اشترى».
        deviceSpecs: await saleSpecsOf(f),
        //  **الحسمُ المُلغى والعملُ على جهازٍ آخر** (§4.jz التكملة): أمرُ التصنيع وخبيرُه على الجهاز الذي فتحه البيع — للعلم.
        elsewhereWorkOrders: f.status === "closed_decision_cancelled"
          ? await decisionQueue.workOrdersElsewhereAfterCancelledDecision(f.id)
          : [],
      };
    }));
    res.json(withDetail);
  });

  // ── شاشة «متابعة ما بعد المعاينة» ────────────────────────────────────
  app.get("/api/followups", isAuthenticated, async (req: Req, res) => {
    if (!canViewFollowup(getSession(req))) return res.status(403).json({ error: "غير مصرح" });
    const rows = await store.listFollowups({
      scope: branchScope(req),
      filter: typeof req.query.filter === "string" ? req.query.filter : "all",
    });
    res.json(rows);
  });

  // ══ طابورُ «بانتظار الحسم / تم الحسم» — قراءةٌ فقط (المرحلة الخامسة) ═════
  //
  // ══ لا حقيقةَ تجاريةً جديدة هنا ═══════════════════════════════════════
  // هذان البابان **لا يكتبان شيئاً** — نموذجُ قراءةٍ فوق `post_exam_followups`
  // و`post_exam_followup_events` القائمتين. الكتابةُ تبقى حصراً عبر
  // `/complete-sale` و`/not-bought` أعلاه، فلا حالةَ تجاريةً ثانية ولا
  // `isResolved` يُخترَع.
  //
  // **والبوّابةُ `canCompleteReceptionSale` نفسُها** — مَن يقدر أن يحسم هو
  // مَن يرى الطابور: لا الطبيب، ولا قائمةَ أدوارٍ جديدة.
  //
  // ══ صفٌّ يتيم (`examPath=false`) ⟶ أفعالُ المسار الموروث ذاتُها (تصحيحٌ
  // حيّ) ══════════════════════════════════════════════════════════════════
  // متابعةٌ بلا حلقة `service_path='exam'` تُحسَم من ملفّ المريض بـ«اشترى»/
  // «لم يشترِ» — `/confirm-purchase`/`/close` بحراستهما القائمة
  // (`canConfirmPurchase`/`canActCommercially`). هذا الطابورُ يُظهر
  // الأفعالَ نفسَها (`allowedActions`) فيُتمّ الحسمُ منه مباشرةً، بلا بابٍ
  // ثالث ولا حراسةٍ ثانية — الكتابةُ الفعلية تبقى في نقطتيها القديمتين
  // بحرفهما.

  /**
   * **الطابور** — `state=waiting` (الافتراضي) أو `state=resolved`.
   *
   * `branchId` فلترةٌ صريحة **ضمن نطاق الجلسة فقط** — طلبٌ لفرعٍ خارج
   * النطاق يُردّ ٤٠٣ لا يُوسَّع صامتاً. و`serviceType` فلترةٌ ثلاثيةٌ
   * (طرف/مسند/الكل — غيابُها يعني الكل).
   */
  app.get("/api/followups/decision-queue", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canCompleteReceptionSale(s)) return res.status(403).json({ error: "غير مصرح" });

    const stateParam = typeof req.query.state === "string" ? req.query.state : "waiting";
    if (!isDecisionQueueState(stateParam)) {
      return res.status(400).json({ error: "قيمة state غير صالحة" });
    }

    let branchId: number | null = null;
    if (typeof req.query.branchId === "string" && req.query.branchId.trim() !== "") {
      const parsed = Number(req.query.branchId);
      if (!Number.isFinite(parsed)) return res.status(400).json({ error: "فرعٌ غير صالح" });
      if (!canReachBranch(req, parsed)) {
        return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      }
      branchId = parsed;
    }

    const serviceTypeParam = typeof req.query.serviceType === "string"
      ? req.query.serviceType : null;
    const serviceType = serviceTypeParam === "prosthetic" || serviceTypeParam === "medical_support"
      ? serviceTypeParam : null;

    const limitParam = Number(req.query.limit);
    const offsetParam = Number(req.query.offset);
    const filter = {
      scope: branchScope(req), branchId, serviceType,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? Math.floor(limitParam) : undefined,
      offset: Number.isFinite(offsetParam) && offsetParam >= 0 ? Math.floor(offsetParam) : undefined,
    };

    try {
      if (stateParam === "waiting") {
        const out = await decisionQueue.listDecisionQueueWaiting(filter);
        const owner = ownerSessionOf(req);
        const mayAct = canCompleteReceptionSale(owner);
        //  ══ **الأفعالُ من الدالّة الحارسة نفسِها — ولمسار المعاينة وحده**
        //  ═══════════════════════════════════════════════════════════════
        //  نفسُ `examPathActions` التي تحرس `/complete-sale`/`/not-bought` —
        //  فلا يظهر زرٌّ سيردّه الخادمُ (مثلاً حقلُ قرارٍ مملوكٌ لغير الفاعل
        //  على صفٍّ موروثٍ نادر). لا حراسةَ ثانية تُخترَع هنا.
        //  ══ **الحقولُ الثلاثة معاً** (تصحيحٌ لاحق) ═════════════════════════
        //  `complete_sale` يكتب السعرَ والخبيرَ والقرارَ معاً — فيلزم فحصُ
        //  مالكية الثلاثة، لا القرارِ وحده، وإلّا ظهر زرٌّ سيردّه الخادمُ ٤٠٣.
        //  ══ **صفٌّ يتيمٌ (`examPath === false`) ⟶ أفعالُ المسار الموروث**
        //  (تصحيحٌ حيّ) ═══════════════════════════════════════════════════
        //  `examPathActions`/`assertExamPathFollowup` تردّان ٤٠٩ لصفٍّ بلا
        //  حلقة `service_path='exam'` — فحسابُ أفعال المسار الحديث له كان
        //  سيعرض زرّاً يردّه البابُ الحقيقيّ دائماً. لكنّ ملفَّ المريض يعرض
        //  له «اشترى»/«لم يشترِ» من `allowedActions` **نفسِها** (المسارُ
        //  الموروث القائم منذ ما قبل هذه المرحلة) — فهذا الطابورُ يستعملها
        //  حرفياً بدل تفريغ الصفّ من أفعاله. **ولا حراسةَ ثانية تُخترَع**:
        //  `/confirm-purchase`/`/close` هما مَن يفحصان الصلاحيةَ فعلياً،
        //  وهذه القائمةُ عرضٌ لا إذن.
        const rows = out.rows.map((r) => ({
          ...r,
          actions: r.examPath
            ? examPathActions({
              session: owner, status: r.status, mayAct,
              decisionField: {
                owner: r.purchaseDecisionOwner, ownerUserId: r.purchaseDecisionUserId,
                ownerName: r.purchaseDecisionName,
              },
              priceField: {
                owner: r.priceOwner, ownerUserId: r.priceOwnerUserId, ownerName: r.priceOwnerName,
              },
              expertField: {
                owner: r.expertOwner, ownerUserId: r.expertOwnerUserId, ownerName: r.expertOwnerName,
              },
            })
            : allowedActions(owner, r.status),
          //  **«إلغاء الحسم» — نفسُ حساب بطاقة المريض بحرفه** (ترحيل ٠٨١).
          //  والطابورُ لا يعرض إلّا الحيّ، فالشرطُ الثاني تحصيلُ حاصلٍ هنا
          //  ويُكتب مع ذلك: مصدرُ الحقيقة واحدٌ لا فرضٌ على القارئ.
          mayCancelDecision: canCancelDecision(s) && !isTerminal(r.status),
        }));
        res.json({ rows, total: out.total });
      } else {
        const out = await decisionQueue.listDecisionQueueResolved(filter);
        res.json(out);
      }
    } catch (err) {
      console.error("[decision-queue] تعذّر تحميل الطابور:", err);
      res.status(500).json({ error: "تعذّر تحميل الطابور" });
    }
  });

  /**
   * **شارةُ الشريط الجانبيّ** — عددُ «بانتظار الحسم» ضمن نطاق الجلسة **كاملاً**
   * بلا فلترةٍ محليّة: مسؤولٌ يفلتر الصفحةَ بفرعٍ واحد يبقى عدّادُه كلَّ
   * الفروع — الشارةُ تعني «كم ينتظر أحداً» لا «كم يطابق فلتري الحاليّ».
   */
  app.get("/api/followups/decision-queue/count", isAuthenticated, async (req: Req, res) => {
    try {
      res.json({ count: (await decisionQueueBadge(req)) ?? 0 });
    } catch (err) {
      console.error("[decision-queue] تعذّر قراءة العدّاد:", err);
      res.status(500).json({ error: "تعذّر قراءة العدّاد" });
    }
  });

  // ── «بانتظار موافقتي» — **بقايا المسار القديم وحدها** ────────────────
  //  لم يعد شيءٌ يدخل هذا الطابور: تغييرُ السعر صار قرارَ مديرِ الفرع لا
  //  طلباً. فهو يفرغ ولا يمتلئ، ويبقى كي لا يتجمّد ما كان معلَّقاً لحظةَ
  //  النشر. وحين يفرغ يختفي من الشاشة من تلقائه.
  app.get("/api/followups/approvals", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canDecideLegacyPriceRequest(s)) {
      //  قائمةٌ فارغة لا 403: الشاشة تُعرض للجميع وتخلو لمن لا يحسم.
      return res.json({ priceApprovals: [], mayApprove: false });
    }
    const out = await store.listPendingApprovals(branchScope(req));
    res.json({ ...out, mayApprove: true, legacyOnly: true });
  });

  // ── الخدماتُ التي يحكمها ملفُّ متابعةٍ حيّ — **لإخفاء الباب المكرَّر** ──
  //  سجلُّ المرضى يسأل هذه أوّلاً فلا يعرض «تخصيص وإسناد خبير» لخدمةٍ
  //  سيردّها الخادم. وهي **قراءةٌ محضة**: الحارسُ في `assign-manufacturing`
  //  لم يُمسّ، وهذا إخفاءُ زرٍّ لا استبدالُ حراسة.
  app.get("/api/followups/governed", isAuthenticated, async (req: Req, res) => {
    if (!canViewFollowup(getSession(req))) return res.json({ governed: {} });
    res.json({ governed: await store.governedServices(branchScope(req)) });
  });

  // ── تأجيل ────────────────────────────────────────────────────────────
  app.post("/api/followups/:id/defer", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canActCommercially(s)) return res.status(403).json({ error: COMMERCIAL_ONLY });
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;
    try {
      const updated = await store.recordDeferral({
        followupId: f.id,
        reason: String(req.body?.reason ?? ""),
        note: str(req.body?.note),
        nextFollowUpAt: str(req.body?.nextFollowUpAt),
        noScheduledFollowUp: req.body?.noScheduledFollowUp === true,
        actor: actorOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `تأجيل متابعة #${f.id} — ${req.body?.reason}`,
      });
      res.json(updated);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── تسجيل تواصل بلا تغيير حالة ───────────────────────────────────────
  app.post("/api/followups/:id/contact", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canActCommercially(s)) return res.status(403).json({ error: COMMERCIAL_ONLY });
    const f = await loadInScope(req, res);
    if (!f) return;
    try {
      res.json(await store.recordContact({
        followupId: f.id, note: str(req.body?.note), actor: actorOf(req),
      }));
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── «وافق المريض على السعر» ⟶ `purchase_approval_pending` ────────────
  //  **مسارٌ متروك — للتوافق الرجعي وحده.** لا تناديه الواجهة بعد اليوم،
  //  وبابُ العمل صار `/confirm-purchase`. وتبقى هنا كي لا تنكسر نافذةٌ
  //  مفتوحةٌ منذ ما قبل النشر — وما تُنتجه قابلٌ للاستئناف بضغطةٍ واحدة.
  app.post("/api/followups/:id/accept-price", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canActCommercially(s)) return res.status(403).json({ error: COMMERCIAL_ONLY });
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;
    try {
      const updated = await store.recordPatientAcceptedPrice({
        followupId: f.id, note: str(req.body?.note), actor: actorOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `المريض وافق على السعر المعتمد (${f.approvedPrice.toLocaleString("en-US")} د.ع) — بانتظار اعتماد الشراء`,
      });
      res.json(updated);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── إغلاق بلا شراء — **متقاعدٌ على مسار المعاينة** (المرحلة الثانية) ──
  app.post("/api/followups/:id/close", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canActCommercially(s)) return res.status(403).json({ error: COMMERCIAL_ONLY });
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;
    try {
      const updated = await store.closeWithoutPurchase({
        followupId: f.id, reason: String(req.body?.reason ?? ""),
        note: str(req.body?.note), actor: actorOf(req),
        //  حارسُ المالكية: لا يُقلَب قرارُ الطبيب «اشترى» إلى إغلاق.
        session: ownerSessionOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `إغلاق متابعة #${f.id} بلا شراء — ${req.body?.reason}`,
      });
      res.json(updated);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── إعادة الفتح — حدثٌ جديد لا تصحيحُ قديم ───────────────────────────
  app.post("/api/followups/:id/reopen", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canActCommercially(s)) return res.status(403).json({ error: COMMERCIAL_ONLY });
    const f = await loadInScope(req, res);
    if (!f) return;
    // ══ **الطريقُ العامّ لا يتجاوز «عاد للشراء» على مسار المعاينة**
    // (ترحيل ٠٧٢) ══════════════════════════════════════════════════════
    //  `reopen` العامّة بُنيت لمريضٍ لم يشترِ **بلا حاجةٍ سريرية جديدة** —
    //  الوقتُ مرّ والقرارُ باقٍ. لكنّ متابعةً على مسار المعاينة مرساتُها
    //  حلقةُ جهازٍ حقيقية (`isExamPathFollowup`) تعني **طلبَ جهازٍ فعليّاً
    //  عايَنه طبيب** — وإعادةُ فتحها مباشرةً إلى حالةٍ تجارية تتجاوز شرطَ
    //  المعاينة الثانية الذي بُني لهذا التدفّق بعينه. فتُردّ ٤٠٩ **عقدَ
    //  مسارٍ لا قيدَ صلاحية** (نفسُ مبدأ `retiredOnExamPath`، برسالةٍ
    //  مختلفة: هذا البابُ لم يكن يوماً من الأبواب المتقاعدة، ولا معنى
    //  لرسالتها هنا) — وتدلّ على البابِ الصحيح: «عاد للشراء».
    //
    //  **والصفوفُ الموروثة لا تُمَسّ**: متابعةٌ بلا حلقة أو حلقةٌ بمسارٍ
    //  غير `exam` تبقى على `reopen` كما كانت بحرفها — `isExamPathFollowup`
    //  تردّ `false` لها فلا يصلها هذا الحارس أصلاً.
    if (await store.isExamPathFollowup(f.id)) {
      return res.status(409).json({
        error: "هذه متابعةُ جهازٍ على مسار المعاينة — لا تُعاد فتحها مباشرةً. "
          + "استعمل «ما سبب حضور المريض اليوم؟» ⟵ «عاد للشراء» لإرساله لمعاينةٍ طبية جديدة.",
      });
    }
    const to = req.body?.toStatus === "follow_up" ? "follow_up" : "awaiting_patient_decision";
    try {
      const updated = await store.reopen({
        followupId: f.id, toStatus: to, note: str(req.body?.note),
        nextFollowUpAt: str(req.body?.nextFollowUpAt),
        noScheduledFollowUp: req.body?.noScheduledFollowUp === true,
        actor: actorOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `إعادة فتح متابعة #${f.id} ⟶ ${to}`,
      });
      res.json(updated);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ══ «عاد للشراء» (ترحيل ٠٧٢) ═══════════════════════════════════════════
  //  مريضٌ طلب جهازاً، عايَنه طبيب، سجّل الاستقبالُ «لم يشترِ»، ثمّ عاد
  //  يريد **الجهازَ نفسَه**. القدرةُ نفسُها التي تُنشئ طلباتِ المراجعة
  //  أصلاً (`canCreateReview`) — لا قدرةٌ رابعة: هذا الفعلُ توجيهٌ إلى
  //  الطبيب بعينه، لا قرارٌ تجاريّ.

  // ── قراءة: الحلقاتُ المؤهَّلة لهذا المريض ─────────────────────────────
  app.get(
    "/api/followups/patient/:patientId/return-to-purchase-eligible",
    isAuthenticated,
    async (req: Req, res) => {
      const s = getSession(req);
      if (!canCreateReview(s)) return res.json({ rows: [] });
      const patientId = Number(req.params.patientId);
      if (!Number.isFinite(patientId)) return res.status(400).json({ error: "معرّف غير صالح" });
      try {
        const rows = await returnToPurchase.listEligibleReturnToPurchase({
          patientId, branchIds: branchScope(req),
        });
        res.json({ rows });
      } catch (err: any) {
        console.error("[followup] return-to-purchase eligibility failed:", err);
        res.status(500).json({ error: "تعذّر تحميل الأجهزة المؤهَّلة" });
      }
    },
  );

  // ── التنفيذ — إعادةُ الحلقة وطلبُ المعاينة الكاملة معاً ────────────────
  app.post("/api/followups/return-to-purchase", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canCreateReview(s)) {
      return res.status(403).json({ error: "غير مصرح لك بإرسال طلب مراجعة" });
    }
    const patientId = Number(req.body?.patientId);
    //  **مرساتان لا واحدة**: جهازٌ بعينه، أو — لقرارٍ سابقٍ بلا حلقة —
    //  المتابعةُ نفسُها. والغيابُ الصريح وحده يفتح الثانية، فقيمةٌ مشوَّهة
    //  في `deviceEpisodeId` تُردّ ولا تُقرأ «بلا جهاز» بصمت.
    const rawEpisode = req.body?.deviceEpisodeId;
    const hasEpisode = rawEpisode !== undefined && rawEpisode !== null && rawEpisode !== "";
    const deviceEpisodeId = hasEpisode ? Number(rawEpisode) : null;
    const rawFollowup = req.body?.followupId;
    const followupId = rawFollowup === undefined || rawFollowup === null || rawFollowup === ""
      ? null : Number(rawFollowup);
    if (!Number.isFinite(patientId)
      || (hasEpisode && !Number.isFinite(deviceEpisodeId as number))
      || (!hasEpisode && !Number.isFinite(followupId as number))) {
      return res.status(400).json({ error: "بيانات الطلب غير صالحة" });
    }
    try {
      const out = await returnToPurchase.executeReturnToPurchase({
        patientId, deviceEpisodeId, followupId,
        receptionNote: req.body?.receptionNote,
        createdBy: s.userId, branchIds: branchScope(req), sessionBranchId: s.branchId,
      });
      await logAudit({
        entityType: "medical_review_request", entityId: out.reviewRequest.id, action: "create",
        userId: s.userId, userName: s.userName, branchId: out.reviewRequest.branchId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        newValues: out.reviewRequest as any,
        notes: `عاد للشراء — مريض #${patientId} (${specialtyLabel(out.serviceType)})`
          + (out.episodeId === null
            ? " — عمليةٌ سابقة بلا حلقة جهاز: طلبُ معاينةٍ كاملة بلا مرساة"
            : ` — الجهاز #${out.episodeId} أُعيد إلى بانتظار المعاينة`),
      });
      res.status(201).json({
        ok: true, reviewRequestId: out.reviewRequest.id, episodeId: out.episodeId,
        serviceType: out.serviceType,
      });
    } catch (err: any) {
      if (err instanceof FollowupError) return res.status(err.status).json({ error: err.message });
      console.error("[followup] return-to-purchase failed:", err);
      res.status(500).json({ error: "تعذّر إرسال المريض لمعاينةٍ جديدة" });
    }
  });

  // ── اختيار الخبير — **عملُ الاستعلامات، وقبل التصنيع** ───────────────
  //  الطبيب اقترحه في معاينته، والفرع يقرّر. ولا تصنيعَ يبدأ من هنا.
  app.post("/api/followups/:id/expert", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    //  ══ **بوّابةٌ واحدة لاختيار الخبير** — هنا وفي نافذة «اشترى» سواء ══
    //  و`canSelectExpert` المشتركة شرطان: **مَن** (`canConfirmPurchase`)
    //  و**متى** (الملفُّ حيّ). والخادم يفصلهما عمداً كي **لا يكذب رمزُ
    //  الردّ**: مَن لا يملك الصلاحية يُردّ ٤٠٣، وملفٌّ تحوّل أو أُغلق يُردّ
    //  ٤٠٩ من حارس المخزن — فهي حالةُ الصفّ لا صفةُ الطالب. وحارسُ المخزن
    //  يقبل الحالات الخمس الحيّة نفسَها حرفاً، فلا ثغرةَ بين النصفين.
    if (!canConfirmPurchase(s)) {
      return res.status(403).json({ error: COMMERCIAL_ONLY });
    }
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;
    const expertUserId = Number(req.body?.expertUserId);
    if (!Number.isFinite(expertUserId)) {
      return res.status(400).json({ error: "معرّف الخبير مطلوب" });
    }
    const patient = await storage.getPatient(f.patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    //  نفس تحقّق «تخصيص»: فعّالٌ وفي فرع القرار — لا قائمة خبراء ثانية.
    const v = await validateExpert(expertUserId, await expertBranchOf(f, patient));
    if (!v.ok) return res.status(400).json({ error: v.reason });
    try {
      const updated = await store.selectExpert({
        followupId: f.id, expertUserId, actor: actorOf(req),
        session: ownerSessionOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        oldValues: { selectedExpertUserId: f.selectedExpertUserId },
        newValues: { selectedExpertUserId: expertUserId },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `اختيار خبير لمتابعة #${f.id}: #${f.selectedExpertUserId ?? "—"} ⟶ #${expertUserId}`,
      });
      res.json(updated);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── إشارةُ الطبيب «المريض يرغب بالشراء الآن» — **تسليمٌ لا بيع** ──────
  //  لا حالةَ تتغيّر ولا ديناراً يتحرّك: رايةٌ ترفع الملفَّ إلى رأس طابور
  //  الاستعلامات. وتركُها **لا يعني أن المريض رفض**.
  app.post("/api/followups/:id/purchase-interest", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canSignalPurchaseInterest(s)) {
      return res.status(403).json({
        error: "إشارة رغبة الشراء يرفعها الطبيب المخوَّل أو المسؤول العام",
      });
    }
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;
    try {
      const out = await store.signalPurchaseInterest({
        followupId: f.id, note: str(req.body?.note), actor: actorOf(req),
      });
      //  والضغطةُ المكرّرة لا تُنتج سطرَ تدقيقٍ ثانياً كما لا تُنتج حدثاً.
      if (!out.alreadySignaled) {
        await logAudit({
          entityType: "post_exam_followup", entityId: f.id, action: "update",
          userId: s.userId, userName: s.userName, branchId: f.branchId,
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: `إشارة رغبة الشراء لمتابعة #${f.id} — بلا أثرٍ مالي`,
        });
      }
      res.json(out);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── **تفاصيلُ البيع: بابٌ واحد** (المرحلة الثانية، ترحيل ٠٦٦) ─────────
  //
  //  سعرٌ · خبيرٌ · قرارٌ — في نداءٍ واحد ومعاملةٍ واحدة. ومَن يُدخل آخرَ
  //  حقلٍ ناقصٍ **يُتمّ البيعَ في المعاملة نفسِها**، فلا يُسأل «اشترى؟» ثانيةً.
  //
  //  **ولا اعتمادَ خصمٍ ولا طابورَ موافقات**: سعرٌ أو خصمٌ أو مجّانيّةٌ
  //  يُدخلها مخوَّلٌ نافذةٌ فوراً. والطلباتُ القديمة المعلَّقة تبقى بمسارها.
  //
  //  **والمالكيةُ في المخزن**: مَن يجوز له الكتابةُ فوق حقلٍ يُحسَم من
  //  الجلسة الموقَّعة تحت قفل الصفّ — لا من الشاشة ولا من جسم الطلب.
  app.post("/api/followups/:id/commercial", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canConfirmPurchase(s)) return res.status(403).json({ error: COMMERCIAL_ONLY });
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;
    try {
      const out = await store.setCommercialFields({
        followupId: f.id,
        patch: {
          price: req.body?.price ?? null,
          expertUserId: req.body?.expertUserId,
          decision: req.body?.decision,
          notBoughtReason: req.body?.notBoughtReason,
          note: str(req.body?.note),
        },
        actor: actorOf(req),
        session: ownerSessionOf(req),
        //  ══ **مَن يكتب «بوصفه الطبيب»** ═══════════════════════════════
        //  صاحبُ معاينةِ هذه المتابعة بعينه. فطبيبٌ آخر — ولو بنفس
        //  الاختصاص — يكتب بوصفه موظّفاً، ولا يُقفِل حقلاً على زميله.
        asDoctor: await store.isExamDoctorOf(f.id, s.userId),
        validateExpert,
        expertLabel: async (id: number) => {
          const m = await import("../medical/store");
          return (await m.userNames([id]))[id] ?? null;
        },
      });
      //  ══ التدقيق: **حقلٌ حقلاً، بقيمته القديمة والجديدة** ═════════════
      for (const field of out.changed) {
        const label = COMMERCIAL_FIELD_LABELS[field as CommercialField];
        const oldV = field === "price" ? f.approvedPrice
          : field === "expert" ? f.selectedExpertUserId : f.purchaseDecision;
        const newV = field === "price" ? out.followup.approvedPrice
          : field === "expert" ? out.followup.selectedExpertUserId
            : out.followup.purchaseDecision;
        await logAudit({
          entityType: "post_exam_followup", entityId: f.id, action: "update",
          userId: s.userId, userName: s.userName, branchId: f.branchId,
          oldValues: { [field]: oldV }, newValues: { [field]: newV },
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: `تفاصيل البيع — ${label} لمتابعة #${f.id}: ${String(oldV ?? "غير محدد")}`
            + ` ⟶ ${String(newV ?? "غير محدد")}`
            + (field === "price" && out.followup.priceKind
              ? ` (${PRICE_KIND_LABELS[out.followup.priceKind]})` : ""),
        });
      }
      if (out.converted) {
        await logAudit({
          //  **وبيعٌ جاهزٌ بلا أمر** (§4.cu) كيانُه الجهاز — لا أمرَ رقمُه صفر.
          entityType: out.workOrderId !== null ? "prosthetic_work_order" : "ready_part_sale",
          entityId: out.workOrderId ?? out.followup.deviceEpisodeId ?? 0,
          action: "create", userId: s.userId, userName: s.userName, branchId: f.branchId,
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: (out.workOrderId !== null ? `تم الشراء وبدأ التصنيع — متابعة #${f.id}`
            : `تم الشراء وسُلِّمت الأجزاء الجاهزة بلا أمر تصنيع — متابعة #${f.id}`)
            + ` بسعر ${out.followup.approvedPrice.toLocaleString("en-US")} د.ع`
            + (out.followup.priceKind === "free" ? " (مجاني)" : ""),
        });
      }
      res.json({
        ...out.followup,
        converted: out.converted,
        workOrderId: out.workOrderId,
        closed: out.closed,
        missing: out.missing,
        //  ورسالةٌ تقول ما بقي بالعربية — لا رمزَ حقلٍ إنجليزيّ.
        missingLabel: missingLabel(out.missing),
        decisionLabel: out.followup.purchaseDecision
          ? PURCHASE_DECISION_LABELS[out.followup.purchaseDecision] : null,
      });
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ══════════════════════════════════════════════════════════════════════
  //  **إتمامُ البيع المبسّط — بابٌ واحد** (المرحلة الثانية)
  //
  //  الاستقبالُ يختار الخبير ويُدخل السعرَ الأصليّ ومقدارَ الخصم فقط.
  //  **لا `finalPrice` ولا `priceKind` ولا قرارَ شراء يُقبَل من العميل** —
  //  الثلاثةُ تُشتَقّ في الخادم (`deriveOfferFromDiscount`) ثمّ تُسلَّم إلى
  //  `setCommercialFields` القانونية بوصفها بياناتِ السيرفر لا الطلب. وحفظٌ
  //  واحد = بيعٌ كامل: لا خطوةَ «تفاصيل البيع» ثم خطوةَ «اشترى» منفصلتين —
  //  الحفظُ **هو** قرارُ «اشترى»، ويبدأ التصنيعُ في المعاملة نفسِها عبر
  //  `storage.assignManufacturing` (المسارُ القانونيُّ الوحيد، بلا نسخةٍ
  //  ثانية من المحاسبة).
  // ══════════════════════════════════════════════════════════════════════
  app.post("/api/followups/:id/complete-sale", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canCompleteReceptionSale(s)) {
      return res.status(403).json({
        error: "إتمامُ البيع يحتاج مفتاح «إضافة مدفوعات» — راجع المسؤول",
      });
    }
    const f = await loadInScope(req, res);
    if (!f) return;
    try {
      const out = await store.completeReceptionSale({
        followupId: f.id,
        originalPrice: req.body?.originalPrice,
        discountAmount: req.body?.discountAmount,
        //  سعرٌ لكلّ جزء (§4.cu) — والمخزنُ يتحقّق ويشتقّ المجموع.
        lines: req.body?.lines,
        expertUserId: req.body?.expertUserId,
        //  اختياريّ محضٌ — راجع `parsePaidNow` في المخزن. لا يُشتقّ من
        //  السعر ولا الخصم، وغيابُه لا يعني شيئاً غير «لم يُقبَض الآن».
        paidNow: req.body?.paidNow,
        note: str(req.body?.note),
        //  خاناتُ الجهاز الناقصة من نافذة البيع (§4.cq) — والمخزنُ يردّ «اشترى» ما دام فيها فراغ.
        deviceSpecs: req.body?.deviceSpecs,
        actor: actorOf(req),
        session: ownerSessionOf(req),
        validateExpert,
        expertLabel: async (id: number) => {
          const m = await import("../medical/store");
          return (await m.userNames([id]))[id] ?? null;
        },
      });
      const discountAmount = (out.followup.originalPrice ?? 0) - out.followup.approvedPrice;
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        oldValues: {
          approvedPrice: f.approvedPrice, priceKind: f.priceKind,
          selectedExpertUserId: f.selectedExpertUserId, purchaseDecision: f.purchaseDecision,
        },
        newValues: {
          originalPrice: out.followup.originalPrice, approvedPrice: out.followup.approvedPrice,
          priceKind: out.followup.priceKind, selectedExpertUserId: out.followup.selectedExpertUserId,
          purchaseDecision: "bought",
        },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `إتمامُ بيعٍ مبسّط لمتابعة #${f.id} — سعرٌ أصليّ`
          + ` ${out.followup.originalPrice?.toLocaleString("en-US") ?? "—"} د.ع`
          + ` وخصمٌ ${discountAmount.toLocaleString("en-US")} د.ع`
          + ` ⟶ نهائيّ ${out.followup.approvedPrice.toLocaleString("en-US")} د.ع`
          + (out.followup.priceKind === "free" ? " (مجاني)" : ""),
      });
      await logAudit({
        entityType: out.workOrderId !== null ? "prosthetic_work_order" : "ready_part_sale",
        entityId: out.workOrderId ?? out.followup.deviceEpisodeId ?? 0,
        action: "create", userId: s.userId, userName: s.userName, branchId: f.branchId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: (out.workOrderId !== null ? `تم الشراء وبدأ التصنيع — متابعة #${f.id} بسعر`
          : `تم الشراء وسُلِّمت الأجزاء الجاهزة بلا أمر تصنيع — متابعة #${f.id} بسعر`)
          + ` ${out.followup.approvedPrice.toLocaleString("en-US")} د.ع`
          + (out.followup.priceKind === "free" ? " (مجاني)" : ""),
      });
      // ══ القبضُ الاختياري — **بعد** نجاح المعاملة، خارجها تماماً ═══════
      //  نفسُ نمط كلّ نقطةِ دفعةٍ أخرى في هذا الريبو: القيدُ اليوميّ
      //  والتدقيقُ يقعان بعد الالتزام، لا داخل معاملة المخزن — فشلُ أيٍّ
      //  منهما لا يمسّ الدفعةَ المحفوظة فعلاً (`createJournalForPayment`
      //  «آمنٌ للفشل» بتصميمه). ولا محاسبةَ ثانية تُخترَع هنا.
      if (out.payment) {
        await createJournalForPayment(out.payment, s.userId);
        await logAudit({
          entityType: "payment",
          entityId: out.payment.id,
          action: "create",
          userId: s.userId, userName: s.userName,
          branchId: out.payment.branchId,
          newValues: out.payment,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent") ?? null,
        });
      }
      res.json({
        ...out.followup,
        converted: out.converted,
        workOrderId: out.workOrderId,
        decisionLabel: PURCHASE_DECISION_LABELS.bought,
        payment: out.payment,
      });
    } catch (e) {
      if (fail(res, e)) return;
      //  **والفشلُ يُقال لا يُترك معلَّقاً** (درسُ ٤.c): `throw` من معالجٍ غيرِ
      //  متزامن لا يصل الطلبَ معه ردٌّ إطلاقاً.
      console.error("[followup] complete-sale failed:", e);
      res.status(500).json({
        error: "تعذّر إتمام البيع — حدّث الصفحة لترى حالة الملف قبل إعادة المحاولة.",
      });
    }
  });

  // ── «لم يشترِ» — فعلٌ منفصل، بسببٍ حرٍّ إلزاميّ (المرحلة الثانية) ─────
  //  يُغلق الملفَّ بلا تصنيعٍ ولا كلفةٍ ولا دينار. السببُ نصٌّ حرٌّ يُكتب كما
  //  قاله المريض — لا رمزٌ من قائمةٍ ثابتة كما كان البابُ القديم `/close`.
  app.post("/api/followups/:id/not-bought", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canCompleteReceptionSale(s)) {
      return res.status(403).json({
        error: "«لم يشترِ» يحتاج مفتاح «إضافة مدفوعات» — راجع المسؤول",
      });
    }
    const f = await loadInScope(req, res);
    if (!f) return;
    try {
      const updated = await store.completeReceptionNotBought({
        followupId: f.id,
        reason: req.body?.reason,
        note: str(req.body?.note),
        actor: actorOf(req),
        session: ownerSessionOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        oldValues: { status: f.status },
        newValues: { status: "closed_without_purchase", reason: str(req.body?.reason) },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `«لم يشترِ» — متابعة #${f.id}: ${str(req.body?.reason) ?? ""}`,
      });
      res.json({ ...updated, decisionLabel: PURCHASE_DECISION_LABELS.not_bought });
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── إلغاءُ الحسم — **الصفُّ يخرج من الطابور ولا يُقال عن المريض شيء** ──
  //  (ترحيل ٠٨١) صفٌّ دخل «بانتظار الحسم» بالخطأ: لا بيعَ ينتظره ولا قرارَ
  //  مريضٍ يُنتظَر. فيُخرَج بقرارٍ إداريٍّ مدقَّق — **بلا بيعٍ يُنشأ، وبلا
  //  «لم يشترِ» تُسجَّل، وبلا دينارٍ أو جهازٍ أو معاينةٍ تُمَسّ**.
  app.post("/api/followups/:id/cancel-decision", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    //  **سلطةٌ إدارية** — لا لكلّ موظّف: الاستقبالُ والمحاسبُ يقرّران ما
    //  شهداه (اشترى / لم يشترِ)، وإخراجُ صفٍّ من الطابور بلا قرارِ مريضٍ
    //  إطلاقاً حكمٌ على صحّة الطابور نفسِه.
    if (!canCancelDecision(s)) {
      return res.status(403).json({
        error: "«إلغاء الحسم» للمسؤول العام ومدير الفرع — لا الاستقبال ولا المحاسب ولا الطبيب",
      });
    }
    //  ونطاقُ الفرع يُقرأ من صفّ المتابعة لا من الطلب: مديرُ فرعٍ آخر يُردّ.
    const f = await loadInScope(req, res);
    if (!f) return;
    const reason = str(req.body?.reason);
    if (!reason) return res.status(400).json({ error: "سبب إلغاء الحسم مطلوب" });
    try {
      //  ══ **والتدقيقُ في المعاملة نفسِها** (درسُ ٤.t) ══════════════════
      //  `logAudit` بلا `tx` يبتلع خطأه — فيخرج الصفُّ من الطابور بلا
      //  شاهدٍ يقول مَن أخرجه ولماذا، وهو أوّلُ ما يُسأل عنه بعد شهر.
      //  و«يُسجَّل التدقيقُ والسبب» ضمانةٌ لا نيّة: إمّا الاثنان معاً وإمّا
      //  يبقى الصفُّ في الطابور كما كان. (وسطرُ `post_exam_followup_events`
      //  مكتوبٌ في المعاملة نفسِها أصلاً من `appendEvent`.)
      const updated = await db.transaction(async (tx) => {
        const row = await store.cancelDecision({
          followupId: f.id, reason, actor: actorOf(req), tx,
        });
        await logAudit({
          entityType: "post_exam_followup", entityId: f.id, action: "update",
          userId: s.userId, userName: s.userName, branchId: f.branchId,
          oldValues: { status: f.status },
          newValues: { status: "closed_decision_cancelled", cancelReason: reason },
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: `إلغاء الحسم — متابعة #${f.id}: ${reason}`,
          tx,
        });
        return row;
      });
      res.json(updated);
    } catch (e) {
      if (fail(res, e)) return;
      //  **والفشلُ يُقال لا يُترك معلَّقاً** (درسُ ٤.c بالحرف): `throw` من
      //  معالجٍ غيرِ متزامن لا يصل الطلبَ ردٌّ إطلاقاً — يبقى الموظّفُ أمام
      //  دوّارةٍ لا يعرف أخرج الصفُّ من الطابور أم لا. والمعاملةُ تراجعت
      //  كاملةً أصلاً، فالرسالةُ تقول الحقيقةَ: لم يقع شيء.
      console.error("[cancel-decision] failed:", e);
      res.status(500).json({
        error: "تعذّر إلغاء الحسم — لم يتغيّر شيء. أعد المحاولة أو راجع المسؤول.",
      });
    }
  });

  // ── تحديدُ السعر التجاري — **قرارُ مديرِ الفرع لا طلبٌ يُعتمَد** ──────
  //  الطبيبُ يملك القرار السريري، والفرعُ يملك القرار التجاري. فلا صفَّ
  //  طلبٍ يُنشأ ولا حالةَ انتظارٍ تُحتجَز ولا طابورَ يمتلئ.
  // ── «تصحيح سعر البيع» بعد إتمامه (§4.ge) ─────────────────────────────
  //  السعرُ الأصليّ ومقدارُ الخصم كـ«إتمام البيع» نفسِه، وسببٌ مكتوب؛ والأمرُ وخبيرُه ومراحلُه باقية.
  app.post("/api/followups/:id/correct-sale-price", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canCorrectSalePrice(s)) {
      return res.status(403).json({ error: "تصحيح سعر البيع للمسؤول العام أو مدير الفرع" });
    }
    const f = await loadInScope(req, res);
    if (!f) return;
    //  **مديرُ الفرع يطلب ولا ينفّذ** (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧): النافذةُ نفسُها، فيُجرَّب التصحيحُ كاملاً ثمّ يُرجَع ويُحفظ طلباً
    //  يعتمده المسؤولُ من «طلبات التصحيح» فيُنفَّذ بالكاتب نفسِه.
    if (managerActionMode(s) === "request") {
      try {
        const { requestSalePriceCorrection } = await import("../manager_approvals/store");
        const out = await requestSalePriceCorrection({
          followupId: f.id, body: req.body ?? {}, actor: { ...actorOf(req), role: (s as any).role ?? null },
          audit: { ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null },
        });
        return res.status(202).json({ status: "pending", request: out.request });
      } catch (e: any) {
        if (e?.name === "CorrectionError") return res.status(e.status ?? 409).json({ error: e.message });
        if (!fail(res, e)) throw e;
        return;
      }
    }
    try {
      const out = await store.correctSalePriceAfterConversion({
        followupId: f.id,
        originalPrice: req.body?.originalPrice,
        discountAmount: req.body?.discountAmount ?? 0,
        reason: str(req.body?.reason) ?? "",
        absorbCaseCostEdit: Number.isFinite(Number(req.body?.absorbCaseCostEdit)) && req.body?.absorbCaseCostEdit !== null
          ? Number(req.body.absorbCaseCostEdit) : null,
        actor: actorOf(req),
        audit: { ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null },
      });
      res.json(out);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  app.post("/api/followups/:id/commercial-price", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!canSetCommercialPrice(s)) {
      return res.status(403).json({
        error: "تحديد السعر النهائي لمدير الفرع أو المسؤول العام — الاستقبال يبيع بالسعر المحفوظ",
      });
    }
    //  ونطاقُ الفرع يُقرأ من صفّ المتابعة: مديرُ فرعٍ آخر يُردّ هنا.
    const f = await loadInScope(req, res);
    if (!f) return;
    //  وهذا البابُ متقاعدٌ كذلك على مسار المعاينة — القسم 4.i: تحديدُ السعر
    //  التجاري القديم يبقى محصوراً بالصفوف الموروثة وحدها.
    if (await retiredOnExamPath(res, f.id)) return;
    if (req.body?.finalPrice === undefined || req.body?.finalPrice === null) {
      return res.status(400).json({ error: "السعر النهائي مطلوب" });
    }
    try {
      const out = await store.setCommercialPrice({
        session: ownerSessionOf(req),
        followupId: f.id, finalPrice: Number(req.body.finalPrice),
        reason: str(req.body?.reason), note: str(req.body?.note),
        actor: actorOf(req),
      });
      const c = out.change;
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        oldValues: { approvedPrice: c.previousPrice, priceSource: f.priceSource },
        newValues: {
          approvedPrice: c.finalPrice, priceSource: "manager_set",
          difference: c.difference, percentageDifference: c.percentageDifference,
          reason: str(req.body?.reason), note: str(req.body?.note),
        },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: c.changed
          ? `تحديد السعر التجاري لمتابعة #${f.id}: ${c.previousPrice.toLocaleString("en-US")} ⟶ ${c.finalPrice.toLocaleString("en-US")} د.ع (${c.difference > 0 ? "+" : ""}${c.difference.toLocaleString("en-US")}، ${c.percentageDifference}%)`
          : `تثبيت السعر التجاري لمتابعة #${f.id} كما هو: ${c.finalPrice.toLocaleString("en-US")} د.ع`,
      });
      res.json(out);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── الطلبُ القديم — **بابٌ مغلق، ومعه الطريق** ───────────────────────
  //  لا يُنشأ طلبُ تعديل سعرٍ جديد بعد اليوم. والنافذةُ المفتوحة منذ ما قبل
  //  النشر تُردّ برسالةٍ تقول **ما تغيّر ومَن يفعلها الآن** — لا 404 عارية
  //  ولا صمتٌ يجعل الموظّف يظنّ النظامَ معطّلاً.
  app.post("/api/followups/:id/price-request", isAuthenticated, async (req: Req, res) => {
    return res.status(400).json({
      error: "لم يعد تغييرُ السعر طلباً يُعتمَد — يحدّده مديرُ الفرع مباشرة. حدّث الصفحة.",
    });
  });

  // ── حسمُ طلبٍ قديمٍ معلَّق — **توافقٌ رجعي حتى ينفد** ─────────────────
  //  يُحسَم بقانون يومه: طبيبٌ مخوَّل أو المسؤول. ومديرُ الفرع يُردّ عنه كما
  //  كان يُردّ — فقد يكون رفعَ سعرٍ وقّع الطبيبُ على أصله.
  app.post("/api/price-requests/:requestId/decide", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    //  الحارس أوّلاً وقبل أي قراءة: مديرُ الفرع يُردّ هنا صراحةً.
    if (!canDecideLegacyPriceRequest(s)) {
      return res.status(403).json({
        error: "هذا طلبٌ قديم — يحسمه الطبيب المخوَّل أو المسؤول العام حصراً",
      });
    }
    const requestId = Number(req.params.requestId);
    if (!Number.isFinite(requestId)) return res.status(400).json({ error: "معرّف غير صالح" });
    const decision = req.body?.decision === "approve" ? "approve" : "reject";

    //  نطاق الفرع يُفحص من متابعة الطلب — قبل أي كتابة.
    const reqs = await store.getPriceRequestById(requestId);
    if (!reqs) return res.status(404).json({ error: "طلب تعديل السعر غير موجود" });
    if (!canReachBranch(req, reqs.branchId)) {
      return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    }

    try {
      const out = await store.decidePriceChange({
        requestId, decision, note: str(req.body?.note), actor: actorOf(req),
      });
      await logAudit({
        entityType: "price_change_request", entityId: requestId, action: "update",
        userId: s.userId, userName: s.userName, branchId: reqs.branchId,
        oldValues: { approvedPrice: reqs.currentPrice },
        newValues: { approvedPrice: out.followup.approvedPrice, decision },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: decision === "approve"
          ? `اعتماد تعديل السعر #${requestId}: ${reqs.currentPrice.toLocaleString("en-US")} ⟶ ${out.followup.approvedPrice.toLocaleString("en-US")} د.ع`
          : `رفض تعديل السعر #${requestId} — السعر المعتمد بقي ${out.followup.approvedPrice.toLocaleString("en-US")} د.ع`,
      });
      res.json(out);
    } catch (e) { if (!fail(res, e)) throw e; }
  });

  // ── تأكيد الشراء وبدء التصنيع ────────────────────────────────────────
  //  **الاستقبالُ ومديرُ الفرع والطبيبُ المخوَّل والمسؤول العام.**
  //
  //  ومشاركةُ الطبيب هنا **اختيارٌ لا واجب**: يسجّلها إن وقف المريضُ أمامه
  //  والاستعلامات مشغول، ولا يقف عليه بيعٌ أبداً — الاستقبالُ ومديرُ الفرع
  //  يُتمّان المسارَ وحدهما، ولا حالةَ فيه تنتظر طبيباً.
  //
  //  **وسلطةُ المسؤول تسبق الدور**: `canConfirmPurchase` تفحص `isAdmin`
  //  أوّلاً، فحسابٌ دورُه عاديٌّ ويحمل السلطة يمرّ بها لا بدوره.
  //
  //  ينادي `storage.assignManufacturing` في معاملةٍ واحدة مع سجلّ التأكيد.
  //  ولا مسارَ تصنيعٍ ثانٍ: الباب هو الباب، والمتغيّر حارسُه وحده.
  async function confirmPurchaseHandler(req: Req, res: any) {
    const s = getSession(req);
    if (!canConfirmPurchase(s)) {
      return res.status(403).json({ error: COMMERCIAL_ONLY });
    }
    const f = await loadInScope(req, res);
    if (!f) return;
    if (await retiredOnExamPath(res, f.id)) return;

    const patient = await storage.getPatient(f.patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    //  **فرعُ القرار يحسم الخبير** (قرارُ المالك ٢٠٢٦-٠٩-٢٥) — مرّةً واحدة
    //  للاختيار أدناه وللتحقّق من المحفوظ معاً.
    const expertBranch = await expertBranchOf(f, patient);

    // ══ الخبيرُ الناقص يُختار **هنا**، والموجودُ لا يُستبدَل ═════════════
    //
    // كان الحقلُ لا يُقرأ من الجسم إطلاقاً، والزرُّ يُعطَّل حتى يُختار
    // الخبيرُ من نقطةٍ أخرى. فصار على الموظّف أن يخرج ويختار ويعود ويضغط —
    // ثلاثُ خطواتٍ لسؤالٍ واحد. والنافذةُ الآن تسأله في مكانه.
    //
    // **والأمانُ لم يضعف، بل تحدّد**:
    //   • رقمٌ من الجسم يُقرأ **فقط** حين لا خبيرَ محفوظاً — فالموجودُ
    //     اختاره أحدٌ صراحةً ولا يُبدَّل من باب البيع.
    //   • ويُكتب بنقطة الاختيار نفسها (`store.selectExpert`) بحدثها
    //     وتدقيقها — لا كتابةً جانبية.
    //   • ويُتحقَّق منه بـ`validateExpertForBranch` نفسها: فرعُ المريض،
    //     حسابٌ فعّال، صفةُ خبير.
    //   • وبوّابتُه `canSelectExpert` — «مَن يُتمّ البيع يختار خبيرَه».
    let workingFollowup = f;
    if (f.selectedExpertUserId === null) {
      const rawExpert = req.body?.expertUserId;
      const askedExpert = rawExpert === undefined || rawExpert === null || rawExpert === ""
        ? null : Number(rawExpert);
      if (askedExpert === null || !Number.isFinite(askedExpert) || !Number.isInteger(askedExpert)
        || askedExpert <= 0) {
        return res.status(400).json({
          error: "لم يُختَر خبير لهذا الجهاز — اختر الخبير المسؤول لإتمام البيع",
        });
      }
      //  ولا بوّابةَ ثانية هنا: `canConfirmPurchase` فُحصت في رأس المعالج،
      //  وهي **نصفُ `canSelectExpert` الأوّل بعينه**. وحياةُ الملفّ — نصفُها
      //  الثاني — يحرسها `store.selectExpert` بـ٤٠٩، فلا يُكتب خبيرٌ على
      //  ملفٍّ تحوّل أو أُغلق.
      const okExpert = await validateExpert(askedExpert, expertBranch);
      if (!okExpert.ok) return res.status(400).json({ error: okExpert.reason });
      try {
        workingFollowup = await store.selectExpert({
          session: ownerSessionOf(req),
          followupId: f.id, expertUserId: askedExpert, actor: actorOf(req),
        });
        await logAudit({
          entityType: "post_exam_followup", entityId: f.id, action: "update",
          userId: s.userId, userName: s.userName, branchId: f.branchId,
          oldValues: { selectedExpertUserId: null },
          newValues: { selectedExpertUserId: askedExpert },
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: `اختيار الخبير #${askedExpert} ضمن نافذة «اشترى»`,
        });
      } catch (e) { if (!fail(res, e)) throw e; return; }
    }

    //  ويُتحقَّق من الخبير **المحفوظ**: قد يكون غادر الفرع أو عُطّل حسابُه
    //  منذ اختياره.
    const v = await validateExpert(workingFollowup.selectedExpertUserId!, expertBranch);
    if (!v.ok) return res.status(400).json({ error: v.reason });

    // ══ أولُ سعرٍ حين سكتت المعاينة — **ليس خصماً** ════════════════════
    // الطبيبُ قد يترك كلفةَ الجهاز فارغة، فلا يكون للجهاز سعرٌ أصليٌّ قطّ.
    // وأولُ رقمٍ يُكتب حينها هو **السعر الطبيعي** لا تخفيضٌ لشيء — فيُدخله
    // مَن يُتمّ البيع بلا اعتماد، ولا يقف المريضُ على مدير الفرع لسهوِ حقل.
    //
    // **والحارسُ شرطٌ لا دور**: المخزن يرفض الكتابة إن كان السعر موجباً
    // أصلاً (يفحصه تحت القفل)، فمتى وُجد سعرٌ صار تخفيضُه خصماً يمرّ ببابه.
    if (workingFollowup.approvedPrice <= 0) {
      const raw = req.body?.originalPrice;
      const asked = raw === undefined || raw === null || raw === "" ? null : Number(raw);
      if (asked === null || !Number.isFinite(asked) || !Number.isInteger(asked) || asked <= 0) {
        return res.status(400).json({
          error: "لم يحدّد الطبيب كلفة الجهاز — أدخل السعر الأصلي لإتمام البيع",
        });
      }
      try {
        workingFollowup = await store.setInitialCommercialPrice({
          session: ownerSessionOf(req),
          followupId: f.id, originalPrice: asked, actor: actorOf(req),
        });
        await logAudit({
          entityType: "post_exam_followup", entityId: f.id, action: "update",
          userId: s.userId, userName: s.userName, branchId: f.branchId,
          oldValues: { approvedPrice: f.approvedPrice, priceSource: f.priceSource },
          newValues: { approvedPrice: asked, priceSource: "reception_set" },
          ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
          notes: `تحديد السعر الأصلي لأول مرّة (المعاينة بلا كلفة): ${asked.toLocaleString("en-US")} د.ع`,
        });
      } catch (e) { if (!fail(res, e)) throw e; return; }
    }

    // ══ خصمٌ أو تبرّع؟ ⟶ بابُ الاعتماد. وإلّا فالمسارُ كما هو حرفاً ══════
    // **والسعرُ الأصلي هو السعرُ المحفوظ على الصفّ** — كلفةُ المعاينة، أو
    // قرارُ مدير الفرع، أو أولُ سعرٍ كُتب قبل سطرين. ولا رقمَ من الطلب.
    //
    // ولا يتحوّل الملفُّ ولا يُنشأ أمرُ تصنيعٍ ولا تُقيَّد كلفةٌ قبل الاعتماد:
    // `confirmPurchase` تُنادى من `applyApproved` وحدها بعده.
    const dsc = req.body?.discount;
    const wantsFree = dsc?.isFree === true;
    const wantsCut = dsc && dsc.finalPrice !== undefined && dsc.finalPrice !== null
      && dsc.finalPrice !== "" && Number(dsc.finalPrice) !== workingFollowup.approvedPrice;
    if (wantsFree || wantsCut) {
      try {
        //  ══ ورايةُ «يرغب بالشراء» تُرفع **قبل** التطبيق — لا بعده ══════
        //  (تصحيحٌ: كانت تُرفَع بعد `applyDiscountImmediately`، فتصطدم
        //  دائماً بحالة `converted` التي بلغها الملفُّ للتوّ — فلا تُرفَع
        //  أبداً عملياً. `signalPurchaseInterest` تشترط حالةً «حيّة» ما
        //  تزال `awaiting_patient_decision`، وهي حالةُ الملفّ الآن بالضبط،
        //  قبل أن يحوّله التطبيقُ الفوريّ.) البيعُ سيقع فعلاً بعد سطورٍ،
        //  فالرايةُ توثّق واقعةً حقيقية لا نيّة معلَّقة. idempotent وفشلُها
        //  لا يُفشل شيئاً — هي ترتيبُ طابورٍ لا مال؛ وضغطةٌ ثانية على ملفٍّ
        //  تحوّل بالفعل تصطدم بهذا السطر ذاته فتمضي بصمتٍ إلى الحارس
        //  الحقيقيّ داخل `applyDiscountImmediately` (٤٠٩ بلا نصفِ أثر).
        try {
          await store.signalPurchaseInterest({ followupId: f.id, actor: actorOf(req) });
        } catch (e) {
          console.error("[followup] purchase-interest signal failed:", e);
        }
        //  **التطبيقُ فوريّ دائماً** — `canConfirmPurchase` فُحصت في رأس
        //  المعالج بالفعل (نفسُ بوّابة إتمام البيع كاملِ السعر تماماً)،
        //  فلا فحصَ ثانياً هنا. وهذا البابُ لصفوفٍ موروثةٍ فقط أصلاً
        //  (`retiredOnExamPath` يردّ مسارَ المعاينة قبل أن يصل الطلبُ هنا).
        const out = await discountStore.applyDiscountImmediately({
          patientId: f.patientId, department: f.serviceType as any,
          branchId: f.branchId, contextRef: followupDiscountRef(f.id),
          originalPrice: workingFollowup.approvedPrice,
          finalPrice: wantsFree ? 0 : Number(dsc.finalPrice),
          isFree: wantsFree,
          reason: String(dsc?.reason ?? ""), note: str(dsc?.note),
          //  **الخبيرُ من الصفّ العامل لا من صورته الأولى**: قد يكون اختير
          //  قبل سطورٍ داخل هذه النافذة نفسها، و`f` لقطةٌ سبقت ذلك. وقراءتُها
          //  هنا كانت تُفشل أشدَّ الحالات وقوعاً — «لا سعرَ ولا خبيرَ ثم خصم»
          //  — برسالةٍ تطلب خبيراً **اختير فعلاً في النداء نفسه**.
          payload: {
            followupId: f.id, expertUserId: workingFollowup.selectedExpertUserId,
          },
          actor: actorOf(req),
          //  **سطرُ التدقيق داخل المعاملة** — فلا يتحرّك مالٌ بإذنٍ لا أثرَ له.
          audit: {
            ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
            note: (row) => discountAuditNote(row, "تطبيقٌ فوريّ"),
          },
        });
        return res.json({
          ok: true,
          discountRequestId: out.request.id,
          workOrderId: out.applied?.workOrderId ?? null,
          followup: out.applied?.followup ?? workingFollowup,
        });
      } catch (e: any) {
        if (e?.name === "DiscountError") return res.status(e.status).json({ error: e.message });
        if (fail(res, e)) return;
        if (e?.name === "ActiveAssignmentError" || e?.code === "23505") {
          return res.status(409).json({
            error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — حدّث الصفحة",
          });
        }
        throw e;
      }
    }

    try {
      const out = await store.confirmPurchase({
        followupId: f.id, note: str(req.body?.note), actor: actorOf(req),
      });
      await logAudit({
        entityType: "post_exam_followup", entityId: f.id, action: "update",
        userId: s.userId, userName: s.userName, branchId: f.branchId,
        oldValues: { status: f.status },
        newValues: {
          status: "converted", workOrderId: out.workOrderId,
          approvedPrice: workingFollowup.approvedPrice,
        },
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        notes: `تأكيد الشراء لمتابعة #${f.id} بسعر ${workingFollowup.approvedPrice.toLocaleString("en-US")} د.ع — `
          + (out.workOrderId !== null ? `أمر تصنيع #${out.workOrderId}` : "أجزاء جاهزة سُلِّمت بلا أمر تصنيع"),
      });
      res.json(out);
    } catch (e) {
      if (fail(res, e)) return;
      //  حارسُ «تخصيص» القائم: ضغطةٌ متزامنة سبقتنا إلى أمر البناء.
      if ((e as any)?.name === "ActiveAssignmentError" || (e as any)?.code === "23505") {
        return res.status(409).json({
          error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — حدّث الصفحة",
        });
      }
      if ((e as any)?.status && (e as any)?.message) {
        return res.status((e as any).status).json({ error: (e as any).message });
      }
      throw e;
    }
  }

  app.post("/api/followups/:id/confirm-purchase", isAuthenticated, confirmPurchaseHandler);
  //  الاسمُ القديم يبقى مسنَداً إلى المعالج نفسه: نافذةٌ مفتوحةٌ منذ ما قبل
  //  النشر تصيبه، ولا يجوز أن تُردّ بـ404 وهي تفعل الصواب.
  app.post("/api/followups/:id/approve-purchase", isAuthenticated, confirmPurchaseHandler);
}

/**
 * **الفرعُ الذي يُتحقَّق فيه خبيرُ القرار** — فرعُ القرار ما دام يصل ملفَّ
 * المريض، وإلّا فرعُ التسجيل كما كان (قرارُ المالك ٢٠٢٦-٠٩-٢٥).
 *
 * قرارٌ أرسلته بغداد يُحسَم في بغداد، والبطاقةُ تعرض خبراءَ فرع القرار — فكان
 * الخادمُ يردّ خبيرَ بغداد لأنه ليس في فرع التسجيل، والقائمةُ لا تعرض غيرَه.
 */
async function expertBranchOf(
  f: { branchId: number | null },
  patient: { id: number; branchId: number | null },
): Promise<number | null> {
  return (await store.decisionBranchReachingPatient(f, patient)) ?? patient.branchId;
}

/** يعيد استعمال تحقّق «تخصيص» نفسه — لا قائمة خبراء ثانية تنحرف عنها. */
async function validateExpert(
  expertUserId: number, branchId: number | null,
): Promise<{ ok: boolean; reason?: string }> {
  if (branchId === null) return { ok: false, reason: "المريض بلا فرع — لا يمكن إسناد خبير" };
  const m = await import("../manufacturing/store");
  return await m.validateExpertForBranch(expertUserId, branchId);
}
