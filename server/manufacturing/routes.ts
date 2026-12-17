// Manufacturing module routes — /api/manufacturing/*.
//
// Authorization is enforced HERE, on the server, not in the UI:
//   - prosthetics_expert: sees/edits ONLY orders where expert_user_id === his id.
//   - branch_manager: scoped to his accessible branches.
//   - admin: everything.
//   - reception: may read the experts roster (for its branch) and change the
//     expert only BEFORE work has started; never opens the expert workspace.
//   - NO financial fields ever leave the server for any manufacturing route.

import type { Express } from "express";
import { storage } from "../storage";
import { logAudit } from "../accounting/ledger";
import * as store from "./store";
import { withLateCounts, isHeldForLateCap } from "./late_cap";
import {
  TRIAL_ALREADY_AWAITING_ERROR, TRIAL_NOT_ELIGIBLE_ERROR, TRIAL_DATE_ERROR, TRIAL_NOT_AWAITING_ERROR, TRIAL_CALL_NOTE_ERROR,
  canDeliverTrialSocket, isTrialAwaiting, isValidTrialDate,
} from "@shared/trial_socket";
import { baghdadTodayYmd, checkVisitDate, mayBackdateVisits } from "@shared/visit_date";
import * as followupStore from "../followup/store";
import {
  hasSignedExam, isLegacyPatient, latestDeviceCost, prescribedSpecs,
  hasSignedExamForEpisode, latestDeviceCostForEpisode, prescribedSpecsForEpisode,
} from "../medical/store";
import {
  getOpenDeviceEpisode, resolveIntendedOpenEpisode, listDeliveredEpisodes, DeviceEpisodeError,
} from "../device_episodes/store";
import {
  isValidFinalResult, isValidStageFor, DELIVERED_STAGE, isAtOrBeyondMoldStage,
  defaultNextStage, nextStages, reworkReturnStages, isHoldStatus, isValidHoldReason, STAGE_LABELS,
  MAINTENANCE_DONE_STAGES, REASON_CODE_LABELS, writtenHoldExcuse, countsAsRedAlert,
  MOLD_RETURN_NOT_ELIGIBLE_ERROR, moldReturnNote,
} from "@shared/manufacturing";
import { canConfirmPurchase } from "@shared/followup";
import { NO_EXAM_PENDING_BOUNDARY } from "@shared/service_path";
import * as discountStore from "../discounts/store";
import {
  episodeDiscountRef, serviceDiscountRef,
} from "@shared/discount";
import { discountAuditNote } from "../discounts/routes";
import {
  scopeReachesPatient, patientBranchIdsOf, resolveActingBranchId,
  adminMustChooseBranch, ADMIN_BRANCH_CHOICE_ERROR,
} from "../patients/branch_access";
import { hasRole, onlyRoles, rolesOf } from "@shared/user_roles";
import {
  SOCKET_REMAKE_NOT_ELIGIBLE_ERROR, SOCKET_REMAKE_REASON_ERROR, SOCKET_REMAKE_STATUS_LABELS, cleanSocketRemakeReason,
} from "@shared/socket_remake";
import { requestedItemLabel } from "@shared/prosthetic_parts";

type Req = any;

/** الفاعلُ كما يُكتب في صفّ الخصم — الاسمُ لقطةٌ تبقى بعد حذف الحساب. */
const discountActor = (req: Req) => {
  const s = (req.session as any)?.branchSession;
  return {
    userId: (s?.userId ?? null) as number | null,
    userName: (s?.displayName ?? null) as string | null,
  };
};

function getSession(req: Req) {
  const s = (req.session as any)?.branchSession;
  return {
    userId: s?.userId as number | undefined,
    role: s?.role as string | undefined,
    roles: rolesOf(s),
    isAdmin: Boolean(s?.isAdmin),
    branchId: s?.branchId as number | undefined,
    accessible: Array.isArray(s?.accessibleBranches) ? (s.accessibleBranches as number[]) : [],
    permissions: s?.permissions ?? {},
  };
}

/**
 * رسالةُ الردّ حين تحكم طبقةُ الاعتماد محاولةَ الشراء.
 *
 * الملفُّ المغلق يحتاج **إعادة فتح** أوّلاً، وغيرُه يحتاج اعتماد الشراء.
 * فالرسالة تدلّ على الخطوة التالية بعينها بدل «ممنوع» عامّة يقف عندها
 * الموظّف لا يعرف ما يفعل.
 */
function bypassMessage(status: string | null): string {
  return status === "closed_without_purchase"
    ? "ملفّ متابعة هذا المريض مغلق بلا شراء — أعِد فتحه من بطاقة «قرار المريض بعد المعاينة» ثم سجّل موافقته ليعتمد الطبيب الشراء"
    : "لهذا المريض متابعةُ ما بعد المعاينة — يُعتمد الشراء من بطاقة «قرار المريض بعد المعاينة» ليبدأ التصنيع";
}

//  ══ **نطاقا شارتَي الشريط** (§4.ii) — حارسُ النقطة ونطاقُها في دالّةٍ واحدة يستدعيها البابُ نفسُه و`/api/sidebar/badges`، فلا نسختان تنحرفان.
/** نطاقُ «التنبيهات» (`/api/manufacturing/notifications`) — `null` = ٤٠٣. الخبيرُ طلباتُه، والمسؤولُ الكلّ، والمديرُ فروعُه، وموظّفُ الفرع فرعُه. */
export function deliveryAlertFilters(req: Req): store.OrderFilters | null {
  const s = getSession(req);
  const filters: store.OrderFilters = {};
  if (onlyRoles(s, [store.EXPERT_ROLE])) {
    if (!s.userId) return null;
    filters.expertUserId = s.userId;
    filters.hideLateCapHeld = true;   // §4.jt — الأمرُ المحجوز للاعتماد لا يصل خبيرَه
  } else if (s.isAdmin) {
    // all branches
  } else if (hasRole(s, "branch_manager")) {
    filters.branchIds = s.accessible.length ? s.accessible : (s.branchId ? [s.branchId] : [-1]);
  } else if (s.branchId && (s.permissions?.canViewPatients || s.permissions?.canManageAccounting)) {
    filters.branchId = s.branchId;
  } else {
    return null;
  }
  return filters;
}

/** نطاقُ «القالب الاختباري» (`/api/manufacturing/trial-awaiting`) — `"forbidden"` = ٤٠٣، و`null` = كلُّ الفروع. */
export function trialAwaitingBranchIds(req: Req): number[] | null | "forbidden" {
  const s = getSession(req);
  if (onlyRoles(s, [store.EXPERT_ROLE])) return "forbidden";
  if (s.isAdmin) return null;
  if (hasRole(s, "branch_manager")) return s.accessible.length ? s.accessible : (s.branchId ? [s.branchId] : []);
  if (s.branchId && (s.permissions?.canViewPatients || s.permissions?.canAddPatients)) return [s.branchId];
  return "forbidden";
}

/** **رقمُ «طلبات التصحيح»** لطلبات «إعادة قالب» (§4.jq) — للمسؤول وحده. `null` = ليس المسؤول. */
/** شارةُ طلبات إلغاء أوامر التصنيع المعلَّقة — للمسؤول وحده، في رقم «طلبات التصحيح» (§4.gd التكملة). */
export async function orderCancelRequestsBadge(req: Req): Promise<number | null> {
  if (!getSession(req).isAdmin) return null;
  return await store.pendingCancelRequestCount();
}

export async function socketRemakesBadge(req: Req): Promise<number | null> {
  if (!getSession(req).isAdmin) return null;
  return await store.pendingSocketRemakeCount();
}

/** «اليوم» بتقويم بغداد كما تقرؤه «التنبيهات» منذ بُنيت — نصّ `YYYY-MM-DD`. */
export function deliveryAlertToday(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
}

/** بنودُ «التنبيهات» من أوامرٍ محمَّلة — **قراءةُ القائمة** التي تعرضها الصفحة؛ والشارةُ تُعدّ في القاعدة (`store.countRedDeliveryAlerts`) بالمعنى نفسِه. */
export function buildDeliveryAlertItems(orders: store.OrderCard[], today: string): any[] {
  const dayMs = 86_400_000;
  const daysUntil = (d: string) =>
    Math.round((new Date(d + "T00:00:00Z").getTime() - new Date(today + "T00:00:00Z").getTime()) / dayMs);

  const items: any[] = [];
  for (const o of orders) {
    if (!o.expectedDeliveryDate || o.status === "cancelled") continue;
    const days = daysUntil(o.expectedDeliveryDate);
    const excuse = writtenHoldExcuse(o.holdReasonCode);
    const base = {
      orderId: o.id, patientId: o.patientId, patientName: o.patientName,
      serviceType: o.serviceType,
      //  **معرّفانِ رقميّان لا اسمَين وحدهما** (تحكّمُ تباين تنبيهات
      //  التسليم، 2026-08-31) — الفلترةُ بالفرع والخبير في الشاشة تحتاج
      //  مفتاحاً مستقرّاً؛ اسمان قد يتطابقان (فرعان باسمٍ محليّ، خبيران
      //  بنفس الاسم الأوّل) فيختلط الفلتر.
      expertUserId: o.expertUserId, expertName: o.expertName,
      branchId: o.branchId, branchName: o.branchName,
      expectedDeliveryDate: o.expectedDeliveryDate, currentStage: o.currentStage,
      status: o.status, days,
      //  **العذرُ المكتوب — لتمييز «متأخّرٌ حقّاً» عن «متأخّرٌ بعذرٍ مسجَّل»**
      //  (نفسُ التصحيح). آخرُ سببٍ كُتب من «توقّف / مشكلة»، **ويبقى بعد
      //  استئناف العمل** حتى ينتهي الأمر أو يُكتب أحدثُ منه (٢٠٢٦-٠٩-٢٤)،
      //  ولا يُستنتَج من أيّ شيءٍ آخر — القيمةُ المخزَّنة نفسُها أو لا شيء.
      //  **والاسمُ بتعريف `writtenHoldExcuse` نفسِه** الذي تُقسِّم به الشاشةُ
      //  (٢٠٢٦-٠٩-٢٥): البياضُ وحده لا اسمَ له، فلا يحمل تنبيهٌ في قسم
      //  «متأخرة بدون عذر» سبباً يُعرَض.
      holdReasonCode: o.holdReasonCode ?? null,
      holdReasonLabel: excuse === null ? null : (REASON_CODE_LABELS[excuse] ?? excuse),
      holdNote: o.holdNote ?? null,
      //  §4.jt — حالُ طلب الإخراج من عدّاد المتأخرين: `pending` بانتظار المالك، `approved` خارج العدّاد.
      lateExclusion: o.lateExclusion ?? null,
    };
    if (o.status === "completed") {
      // "Show it as completed on the scheduled date" — green info inside
      // the alert window instead of an alert.
      if (days >= 0 && days <= 2) items.push({ ...base, kind: "completed" });
    } else if (days < 0) {
      items.push({ ...base, kind: "overdue" });
    } else if (days === 0) {
      items.push({ ...base, kind: "due_today" });
    } else if (days === 1) {
      items.push({ ...base, kind: "due_tomorrow" });
    } else if (days === 2) {
      items.push({ ...base, kind: "due_in_2_days" });
    }
  }

  const rank: Record<string, number> = { overdue: 0, due_today: 1, due_tomorrow: 2, due_in_2_days: 3, completed: 4 };
  items.sort((a, b) => (rank[a.kind] - rank[b.kind]) || a.days - b.days);
  return items;
}

/** **شارةُ «التنبيهات»** (§4.ii) — `alertCount` نفسُه الذي يُرجعه `/api/manufacturing/notifications`، بالعدّ في القاعدة. `null` = ٤٠٣. */
export async function deliveryAlertBadge(req: Req): Promise<number | null> {
  const filters = deliveryAlertFilters(req);
  if (!filters) return null;
  return await store.countRedDeliveryAlerts(filters, deliveryAlertToday());
}

/** **شارةُ «القالب الاختباري»** (§4.ii) — صفوفُ `/api/manufacturing/trial-awaiting` التي يُتّصل بها اليوم (`callState` غيرُ فارغ)، كما يعدّها الشريط. `null` = ٤٠٣. */
export async function trialCallsBadge(req: Req): Promise<number | null> {
  const branchIds = trialAwaitingBranchIds(req);
  if (branchIds === "forbidden") return null;
  return (await store.listTrialAwaiting(branchIds)).filter((r) => r.callState !== null).length;
}

export function registerManufacturingRoutes(app: Express, isAuthenticated: any) {
  // A PURE expert: their primary job is expert. Drives the restrictions
  // (financial lock-out, "experts use the order page", hidden dashboard).
  //  حصر (§4.ch): «الخبير» هنا مَن لا دورَ له غيره — قيودُه (طلباتُه وحدها، لا مالَ، لا إسناد) لا تضيّق على مديرٍ هو خبيرٌ أيضاً.
  const isExpert = (s: ReturnType<typeof getSession>) => onlyRoles(s, [store.EXPERT_ROLE]);
  // Anyone who may OPERATE the manufacturing board: a pure expert OR a user
  // carrying the expert capability flag (accountant/manager who also does mold
  // work). This is additive to their base role — it never removes access.
  const worksAsExpert = (s: ReturnType<typeof getSession>) =>
    hasRole(s, store.EXPERT_ROLE) || Boolean(s.permissions?.canWorkAsExpert);
  const isManager = (s: ReturnType<typeof getSession>) => hasRole(s, "branch_manager");

  // Can this manager/admin session act on `branchId`?
  const branchInScope = (s: ReturnType<typeof getSession>, branchId: number) =>
    s.isAdmin || s.accessible.includes(branchId);

  //  **مَن يصل هذا الملفّ** (ترحيل ٠٨٠) — فرعُ التسجيل **أو** فرعٌ أُتيح له.
  const reachesPatient = async (
    s: ReturnType<typeof getSession>, patient: { id: number; branchId: number | null },
  ): Promise<boolean> => {
    if (s.isAdmin) return true;
    const scope = s.accessible.length > 0 ? s.accessible : (s.branchId ? [s.branchId] : []);
    return await scopeReachesPatient(scope, patient as any);
  };

  /**
   * **وأمرُ العمل يُفتَح بفرعه أو بإتاحةِ ملفّ صاحبه** (§4.t، ٢٠٢٦-٠٩-٢٢).
   *
   * لوحةُ التصنيع صارت تُظهر للفرع المُتاح له الملفُّ عملَ صاحبه، فكان يرى
   * الصفَّ ويُردّ ٤٠٣ على الضغطة — نصفُ إصلاحٍ أسوأُ من غيابه.
   *
   * **واتّحادٌ لا استبدال**: فرعُ الأمر يبقى كافياً وحدَه، ولا يُقرأ صفُّ
   * المريض إلّا حين لا يكفي. **والقياسُ بالملفّ كاملاً** — فرعُ التسجيل
   * **أو** إتاحةٌ صريحة — لا بالإتاحة وحدها: أمرٌ فُتح في الفرع المضاف
   * يبقى مرئياً لفرع التسجيل. وملفٌّ في السلّة يُردّ كما كان
   * (`storage.getPatient` تُرجع الفعّالَ وحده).
   */
  const reachesOrderPatient = async (
    s: ReturnType<typeof getSession>, raw: { branchId: number; patientId: number },
  ): Promise<boolean> => {
    if (branchInScope(s, raw.branchId)) return true;
    const patient = await storage.getPatient(raw.patientId);
    return patient ? await reachesPatient(s, patient as any) : false;
  };

  // ---- experts roster for a branch (for reception's patient form + admin) ----
  app.get("/api/manufacturing/experts", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    // Experts don't assign experts. Everyone else who can add/manage patients may read.
    //  **ومَن يُتمّ البيع يقرأ القائمة**: نافذة «اشترى» تختار الخبير الناقص
    //  في مكانها، فحاجبُ القائمة عن أحد مَن يُتمّ البيع كان يعطيه قائمةً
    //  فارغة وزرّاً لا يعمل — منعاً بلا رسالة. والقائمةُ أسماءُ خبراء الفرع
    //  لا مال، ولا يمرّ منها رقمٌ ماليّ إطلاقاً.
    if (isExpert(s)) return res.status(403).json({ error: "غير مصرح" });
    const canRead = s.isAdmin || isManager(s) || canConfirmPurchase(s)
      || s.permissions?.canAddPatients || s.permissions?.canViewPatients;
    if (!canRead) return res.status(403).json({ error: "غير مصرح" });

    // Non-admins are pinned to a branch they can access; admins pass ?branchId=.
    let branchId: number | undefined;
    if (s.isAdmin) {
      branchId = req.query.branchId ? parseInt(String(req.query.branchId)) : undefined;
      if (!branchId || Number.isNaN(branchId)) return res.status(400).json({ error: "يجب تحديد الفرع" });
    } else {
      const requested = req.query.branchId ? parseInt(String(req.query.branchId)) : undefined;
      branchId = requested && !Number.isNaN(requested) ? requested : s.branchId;
      //  ══ **فرعٌ خارج نطاق الموظّف ⟵ خبراءُ فرعه هو، لا رفض** (واقعةُ استقبال بغداد ٢٠٢٦-٠٩-٢٩) ══
      //  النوافذُ تطلب القائمةَ بفرع **تسجيل** المريض؛ ومريضُ كربلاء المُتاحُ لبغداد كان يردّ ٤٠٣ «تعذّر تحميل قائمة
      //  الخبراء» فيقف البيع. والعمليةُ تُسجَّل في **فرع الحركة** (`resolveActingBranchId` — فرعُ جلسة الموظّف حين
      //  يصل الملفّ، ترحيل ٠٨٠)، والخبيرُ يُفحَص عند الحفظ على ذلك الفرع — فخبراءُ فرعه هم القائمةُ الصحيحة. والقائمةُ
      //  أسماءٌ لا مال، والحفظُ يبقى الحارسَ الحقيقيّ.
      //  ══ **إلّا قائمةَ تحويل أمرٍ قائم** (§4.bt) — `?orderId=` ══
      //  التحويلُ يفحص الخبيرَ على **فرع الأمر** (`validateExpertForBranch`)، لا على فرع الجلسة. فمديرٌ وصل الأمرَ
      //  عبر ملفٍّ مُتاحٍ لفرعه كان يُعطى خبراءَ فرعه فيُردّ كلُّ اختيار ٤٠٠. فحين يصل الأمرَ (القاعدةُ نفسُها التي
      //  يحرس بها `reassign`) تُعطى قائمةُ فرع الأمر.
      const orderId = req.query.orderId ? parseInt(String(req.query.orderId)) : NaN;
      if (Number.isFinite(orderId)) {
        const raw = await store.getRawOrder(orderId);
        if (raw && (isManager(s) || raw.branchId === s.branchId) && await reachesOrderPatient(s, raw)) {
          return res.json(await withLateCounts(await store.getExpertsForBranch(raw.branchId)));
        }
      }
      if (branchId === undefined || !branchInScope(s, branchId)) branchId = s.branchId;
      if (branchId === undefined || branchId === null || !branchInScope(s, branchId)) {
        return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      }
    }
    const experts = await store.getExpertsForBranch(branchId);
    //  §4.jt — عدّادُ المتأخّرين بجانب كلّ اسم، و`overCap` لمن تجاوز الحدّ (يُسنَد باعتماد المالك).
    res.json(await withLateCounts(experts));
  });

  // ---- expert's own orders ---------------------------------------------------
  app.get("/api/manufacturing/my-orders", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!worksAsExpert(s) || !s.userId) return res.status(403).json({ error: "غير مصرح" });
    // Optional branch filter must be one of the expert's own branches.
    let branchId: number | undefined;
    if (req.query.branchId) {
      branchId = parseInt(String(req.query.branchId));
      if (Number.isNaN(branchId) || !s.accessible.includes(branchId)) {
        return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      }
    }
    const orders = await store.listOrders({
      expertUserId: s.userId,        // HARD isolation — never trust a client id
      hideLateCapHeld: true,         // §4.jt — المحجوزُ لاعتماد المالك لا يظهر لخبيره
      branchId,
      serviceType: strOrU(req.query.serviceType),
      purpose: purposeOrU(req.query.purpose),
      stage: strOrU(req.query.stage),
      status: strOrU(req.query.status),
      completed: boolOrU(req.query.completed),
      search: strOrU(req.query.search),
    });
    res.json(orders);
  });

  // ---- §4.ju — ما حُوِّل من الخبير إلى غيره (للقراءة وحدها) -------------------
  app.get("/api/manufacturing/my-transfers-out", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!worksAsExpert(s) || !s.userId) return res.status(403).json({ error: "غير مصرح" });
    res.json(await store.listTransfersFromExpert(s.userId));   // الخبيرُ من الجلسة وحدها
  });

  // ---- admin / manager order list -------------------------------------------
  app.get("/api/manufacturing/orders", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!(s.isAdmin || isManager(s))) return res.status(403).json({ error: "غير مصرح" });
    const filters: store.OrderFilters = {
      serviceType: strOrU(req.query.serviceType),
      purpose: purposeOrU(req.query.purpose),
      stage: strOrU(req.query.stage),
      status: strOrU(req.query.status),
      completed: boolOrU(req.query.completed),
      search: strOrU(req.query.search),
    };
    if (req.query.expertUserId) filters.expertUserId = parseInt(String(req.query.expertUserId));
    if (s.isAdmin) {
      if (req.query.branchId) {
        const b = parseInt(String(req.query.branchId));
        if (!Number.isNaN(b)) filters.branchId = b;
      }
    } else {
      // Manager: pinned to accessible branches; a requested branch must be inside.
      if (req.query.branchId) {
        const b = parseInt(String(req.query.branchId));
        if (Number.isNaN(b) || !s.accessible.includes(b)) return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
        filters.branchId = b;
      } else {
        filters.branchIds = s.accessible.length ? s.accessible : (s.branchId ? [s.branchId] : [-1]);
      }
    }
    res.json(await store.listOrders(filters));
  });

  // ---- single order detail (scope-checked, no leaks) -------------------------
  app.get("/api/manufacturing/orders/:id", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "معرّف غير صالح" });
    const raw = await store.getRawOrder(id);
    if (!raw) return res.status(404).json({ error: "الأمر غير موجود" });

    // Authorization BEFORE any patient data is loaded. Access is the UNION of
    // the caller's roles: admin (all), manager (own branches), and anyone who
    // works as an expert may open an order ASSIGNED to them. This lets a
    // manager-expert keep branch-wide access and an accountant-expert reach
    // their own assigned orders.
    //  §4.jt — الأمرُ المحجوز لاعتماد المالك (خبيرٌ فوق حدّ المتأخّرين) ليس للخبير بعد.
    const assignedToMe = worksAsExpert(s) && raw.expertUserId === s.userId && !(await isHeldForLateCap(raw.id));
    if (s.isAdmin) {
      // all
    } else if (isManager(s) && await reachesOrderPatient(s, raw)) {
      // own branch — or a branch the patient's file is shared with (§4.t)
    } else if (assignedToMe) {
      // own assigned order
    } else {
      return res.status(403).json({ error: "غير مصرح" });
    }
    //  **وأمرُ ملفٍّ في السلّة لا يُفتَح** (ترحيل ٠٦٨): الأمرُ باقٍ بسجلّه
    //  ويعود بعينه عند الاستعادة، لكنّ صفحتَه لا تُعرَض على خبيرٍ ليعمل
    //  عليها الآن — و`getOrderDetail` تعود `null` حين يغيب مريضُه الفعّال.
    const detail = await store.getOrderDetail(id);
    if (!detail) return res.status(404).json({ error: "الأمر غير موجود" });
    res.json(detail);
  });

  // ---- create an order for an EXISTING patient --------------------------------
  // Admin / manager anywhere in their scope; reception may also start
  // manufacturing for a patient of ITS OWN branch (the examined-then-decided
  // -to-buy flow: the patient was registered without cost/expert, came back
  // and committed).
  app.post("/api/manufacturing/orders", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    // Reception (استعلامات) may assign an expert too — but this endpoint
    // WRITES (creates a work order), so it requires the add-patients
    // capability. canViewPatients alone stays read-only (roster/lists) and
    // must never mutate patients or orders.
    //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): «إن كان الزرّ مطفأً
    //  على أيٍّ كان — مدير أو موظّف — فلا يتمكّن؛ وإن كان مفعّلاً فيتمكّن». والمسؤولُ العامّ وحده فوقه.
    const mayWrite = s.isAdmin || (!isExpert(s) && Boolean(s.permissions?.canAddPatients));
    if (!mayWrite) return res.status(403).json({ error: "غير مصرح" });
    const patientId = parseInt(req.body?.patientId);
    const expertUserId = parseInt(req.body?.expertUserId);
    // The delivery date is NO LONGER set at assignment. The expert commits to it
    // later, when they reach the mold stage.
    //  **البند ٢٣ (§4.bj): ولا يُقبَل هنا أصلاً** — موعدٌ يُكتب عند الإنشاء كان يُحفظ كأنه وعدُ الخبير، فلا يُسأل عند
    //  القالب ويُحاسَب على ما لم يقطعه (٦٠ أمراً حتى ٢٠٢٦-٠٨-١٠). فيُتجاهَل ما يصل، ويبقى الموعدُ بيد الخبير عند القالب.
    const expectedDeliveryDate = null;
    // Order purpose: a first build or a later maintenance episode.
    // **الصيانة لها بابٌ واحد.** هذه النقطة تنشئ أمراً مجرَّداً: بلا جهازٍ
    // مقصود، وبلا زيارة، وبلا أجرةٍ مقيَّدة. فقبولُها للصيانة يفتح طريقاً
    // ثانياً يتجاوز النظام كلّه ويُنتج صيانةً بلا هوية ولا أثر مالي.
    if (req.body?.purpose === "maintenance") {
      return res.status(400).json({
        error: "الصيانة تُفتح من «صيانة طرف/مسند» — فهي تسجّل الزيارة والأجور وتحدّد الجهاز",
      });
    }
    const purpose = "initial_build" as const;
    if (Number.isNaN(patientId) || Number.isNaN(expertUserId)) {
      return res.status(400).json({ error: "بيانات ناقصة" });
    }
    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    // Only prosthetic / medical-support patients. A dual-flag patient may pass
    // an explicit serviceType matching one of their flags.
    const requestedSt = strOrU(req.body?.serviceType);
    let serviceType: "prosthetic" | "medical_support" | null = null;
    if (requestedSt === "prosthetic" && patient.isAmputee) serviceType = "prosthetic";
    else if (requestedSt === "medical_support" && patient.isMedicalSupport) serviceType = "medical_support";
    else if (!requestedSt) serviceType = patient.isAmputee ? "prosthetic" : patient.isMedicalSupport ? "medical_support" : null;
    if (!serviceType) return res.status(400).json({ error: "هذه الميزة لمرضى الأطراف الصناعية والمساند الطبية فقط" });
    // Branch scope.
    if (!(await reachesPatient(s, patient))) return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    // Expert must be valid for the patient's branch.
    const v = await store.validateExpertForBranch(expertUserId, patient.branchId);
    if (!v.ok) return res.status(400).json({ error: v.reason });

    // بناءٌ أوليٌّ واحد مفتوح لكل (مريض، خدمة). وصيانةُ جهازٍ قديم لا
    // تزاحمه: عملان على جهازين مختلفين.
    if (await store.hasOpenOrder({ patientId, serviceType, purpose })) {
      return res.status(409).json({
        error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — أكمِله أو ألغِه أولاً",
      });
    }

    // Workflow order: an INITIAL build needs the doctor's signed exam first —
    // it is the exam that says which device to build. A maintenance episode is
    // exempt: the device already exists and was prescribed once.
    // Legacy patients (registered before the exam system) are exempt: their
    // devices were prescribed under the old workflow, and holding routine
    // work hostage to a retroactive exam served no one.
    //
    // **ولا يُلتفّ على الجهاز الحيّ من هنا.** هذه النقطة تنشئ بناءً أولياً
    // مباشرةً بلا بيعٍ ولا سعر، فلو مرّت ومريضُها يحمل حلقةً مفتوحة
    // لأنتجت أمراً يتيماً: تبقى الحلقة «مُعايَنة» للأبد، ويُصنَع الجهاز بلا
    // سعرٍ مقيَّد ولا هويّة. المسار الصحيح واحد — «تخصيص وإسناد خبير».
    // ══ لا التفافَ على اعتماد الشراء (ترحيل ٠٥٣) ═══════════════════════
    // متابعةٌ حيّة تعني أن هذا الجهاز تحت طبقة الاعتماد: بيعُه يمرّ بموافقة
    // المريض ثم باعتماد طبيبٍ أو المسؤول. وبدء بناءٍ من هنا كان يُنتج
    // تصنيعاً بلا اعتماد وبلا سجلٍّ يفسّره — أي إلغاءَ الطبقة كلّها بضغطة.
    //
    // **ولا استثناءَ لأحد، ولا للمسؤول**: صلاحيةُ الاعتماد لا تعني تخطّي
    // المسار، فمَن يملك الاعتماد يعتمد من بابه ويترك أثره.
    //  الحلقة تُحلّ **قبل** الحارس: حكمُ الطبقة على محاولة الشراء الجارية،
    //  وهويّتها هي الحلقة حين توجد.
    const live = await getOpenDeviceEpisode(patientId, serviceType);
    const gov = await followupStore.purchaseGovernedByFollowup({
      patientId, serviceType, deviceEpisodeId: live?.id ?? null,
    });
    if (gov.governed) {
      return res.status(409).json({ error: bypassMessage(gov.status) });
    }
    if (live) {
      //  **والرسالةُ تقول مسارَ هذا الطلب بعينه** (ترحيل ٠٦٥): إحالةُ صاحبِ
      //  طلبٍ «بلا معاينة» إلى «بعد المعاينة» تدلّه على بابٍ لن يُفتَح له.
      return res.status(409).json({
        error: live.servicePath === "no_exam"
          ? NO_EXAM_PENDING_BOUNDARY
          : "لدى المريض طلب جهاز جديد قيد الإجراء — أكمِله عبر «إتمام البيع» بعد المعاينة",
      });
    }

    // ══ **ولا جهازَ ثانٍ من هذا الباب بعد أن سُلِّم الأوّل** ═════════════
    //  هذه النقطة اختصارٌ موروث لمريضٍ **سُجِّل للمعاينة فقط**: لا كلفة ولا
    //  خبير ولا أمر — ثم قرّر الشراء. وحارسُها كان «لا أمرَ نشط»، فمتى
    //  اكتمل أمرُه الأول صار «غيرَ نشط» فعاد الاختصارُ يظهر — واختصارٌ يبدأ
    //  جهازاً ثانياً **بلا حلقةٍ ولا معاينةٍ جديدة ولا سعر**.
    //
    //  والمريضُ العائد بابُه واحد: «إضافة خدمة جديدة» ⟶ حلقةٌ ومعاينةٌ
    //  وسعرٌ واعتماد. فالاختصارُ يبقى لمن **لم يكن له جهازٌ قطّ** وحده.
    //
    //  **ولا يُمَسّ تاريخُه**: الأمرُ المكتمل وخبيرُه يبقيان كما هما — هذا
    //  منعُ بابٍ لا حذفُ سجلّ.
    const prior = await store.hasPriorDevice({ patientId, serviceType });
    if (prior) {
      return res.status(409).json({
        error: "لهذا المريض جهاز سابق — الجهاز أو الجزء الجديد يبدأ من «إضافة خدمة جديدة»",
      });
    }

    if (!(await hasSignedExam(patientId, serviceType))
        && !(await isLegacyPatient(patientId))) {
      return res.status(409).json({
        error: serviceType === "prosthetic"
          ? "لا يمكن بدء التصنيع قبل معاينة الطبيب — المريض بانتظار معاينة أطراف صناعية"
          : "لا يمكن بدء التصنيع قبل معاينة الطبيب — المريض بانتظار معاينة مساند طبية",
      });
    }

    //  **المسؤولُ العامّ يختار الفرعَ لمريضٍ بفرعين** (§4.ay).
    if (adminMustChooseBranch({
      isAdmin: s.isAdmin, sessionBranchId: s.branchId ?? null,
      patientBranchIds: await patientBranchIdsOf(patient as any),
    })) {
      return res.status(409).json({ error: ADMIN_BRANCH_CHOICE_ERROR });
    }
    try {
      //  **فرعُ الحركة** (§4.ax) — بقاعدة «تخصيص الطرف» أدناه نفسِها، لا فرعُ تسجيل المريض.
      const actingBranchId = resolveActingBranchId({
        scope: s.isAdmin ? null : (s.accessible.length > 0 ? s.accessible : (s.branchId ? [s.branchId] : [])),
        sessionBranchId: s.branchId ?? null,
        homeBranchId: patient.branchId,
        patientBranchIds: await patientBranchIdsOf(patient as any),
      }) ?? patient.branchId;
      const order = await store.createWorkOrderForExisting({
        patientId, branchId: actingBranchId, serviceType, expertUserId,
        expectedDeliveryDate, assignedBy: s.userId ?? null, purpose,
      });
      await audit(req, "prosthetic_work_order", order.id, "create", patient.branchId,
        `إنشاء أمر تصنيع لمريض موجود #${patientId} للخبير #${expertUserId}`);
      res.status(201).json(order);
    } catch (err: any) {
      // حلقةٌ وُلدت بعد فحص النقطة — الجواب من داخل المعاملة، لا 500.
      if (err instanceof DeviceEpisodeError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (err instanceof store.ActiveOrderError || err?.code === "23505") {
        return res.status(409).json({ error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — أكمِله أو ألغِه أولاً" });
      }
      throw err;
    }
  });

  // ---- "تخصيص الطرف/المسند": device specs + price + expert, in ONE step -------
  // The post-exam step: the doctor decided the specs and the patient agreed to
  // buy, so reception records the device details + the agreed price + assigns
  // the expert together. No delivery date (the expert commits to it at the mold
  // stage). Same authorization as assigning an expert.
  app.post("/api/patients/:id/assign-manufacturing", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    // WRITE endpoint (mutates flags/cost/total_cost + creates the order):
    // requires canAddPatients. canViewPatients alone is read-only by design.
    //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠، تدقيقُ لوحة الصلاحيات): «إن كان الزرّ مطفأً
    //  على أيٍّ كان — مدير أو موظّف — فلا يتمكّن؛ وإن كان مفعّلاً فيتمكّن». والمسؤولُ العامّ وحده فوقه.
    const mayWrite = s.isAdmin || (!isExpert(s) && Boolean(s.permissions?.canAddPatients));
    if (!mayWrite) return res.status(403).json({ error: "غير مصرح" });

    const patientId = parseInt(req.params.id);
    const expertUserId = parseInt(req.body?.expertUserId);
    if (Number.isNaN(patientId) || Number.isNaN(expertUserId)) return res.status(400).json({ error: "بيانات ناقصة" });
    const cost = Math.max(0, Number(req.body?.cost) || 0);

    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    // A patient can carry BOTH flags (طرف + مسند). The dialog then sends an
    // explicit serviceType; it must match a flag the patient actually has —
    // otherwise fall back to prosthetic-first.
    const requested = strOrU(req.body?.serviceType);
    let serviceType: "prosthetic" | "medical_support" | null = null;
    if (requested === "prosthetic" && patient.isAmputee) serviceType = "prosthetic";
    else if (requested === "medical_support" && patient.isMedicalSupport) serviceType = "medical_support";
    else if (!requested) serviceType = patient.isAmputee ? "prosthetic" : patient.isMedicalSupport ? "medical_support" : null;
    if (!serviceType) return res.status(400).json({ error: "هذه الميزة لمرضى الأطراف والمساند فقط" });
    if (!(await reachesPatient(s, patient))) return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    const v = await store.validateExpertForBranch(expertUserId, patient.branchId);
    if (!v.ok) return res.status(400).json({ error: v.reason });

    // بناءٌ أوليٌّ واحد مفتوح لكل (مريض، خدمة). وصيانةُ جهازٍ قديم لا
    // تمنع بناء الجديد: عملان على جهازين مختلفين.
    if (await store.hasOpenOrder({ patientId, serviceType, purpose: "initial_build" })) {
      return res.status(409).json({ error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — أكمِله أو ألغِه أولاً" });
    }

    // Workflow order: no expert before the doctor. تخصيص is always an
    // INITIAL build, and assigning an expert to an unexamined patient has no
    // clinical basis — the exam is what says which device to build.
    // (Maintenance is exempt by construction: it runs through its own
    // endpoint, /api/manufacturing/maintenance-visit.)
    // Legacy patients (registered before the exam system) are exempt — see
    // the identical rule on the orders endpoint above.
    // ══ وضعان ═════════════════════════════════════════════════════════
    // حلقةٌ مفتوحة ⟶ جهازٌ حيّ له هويّته: كل ما يُقرأ يُقرأ منها هي.
    // لا حلقة ⟶ المسار القديم بحرفه، فأغلب المرضى عليه.
    //
    // ══ والحلقةُ **لم تعد** تُحسم بـ«المفتوحة» وحدها (ترحيل ٠٧٣) ════════
    // كان الخادمُ يحلّها من (المريض، نوع الخدمة) بلا قبول معرّفٍ من العميل
    // إطلاقاً — صحيحٌ ما دام `uq_pde_case_open` يضمن حلقةً مفتوحةً واحدة
    // على الأكثر. رُفع ذلك الفهرس (قرارُ المالك: عملياتٌ متوازية مستقلّة)،
    // فقد يحمل الخيطُ حلقتين مفتوحتين معاً — واختيارُ إحداهما ضمناً
    // (`LIMIT 1` بلا ترتيب) صار تخميناً على أيُّ جهازٍ يُخصَّص.
    //
    // `resolveIntendedOpenEpisode` تحسم الالتباس: معرّفٌ صريح
    // (`req.body.deviceEpisodeId`) يُتحقَّق منه وحده؛ حلقةٌ واحدة مفتوحة
    // ⟶ تُستعمل كما كانت دائماً (توافقٌ تامّ مع كلّ ملفٍّ اليوم)؛ حلقتان
    // فأكثر بلا معرّفٍ صريح ⟶ ٤٠٩ يطلب التحديد — **لا يُختار أيٌّ منهما
    // أبداً**. **وبلا ثغرة**: أيّ حلقةٍ تُختار — صريحةً أو وحيدة — تمرّ
    // بنفس حراسة ما بعدها بحرفها (حالتُها `examined`، ومعاينةٌ موقّعة
    // **لها هي بعينها**، وسعرُها ومواصفاتُها من معاينتها هي) — فلا طريق
    // لتوجيه بيعٍ إلى حلقةٍ لم يفحصها الطبيب.
    let liveEpisode: Awaited<ReturnType<typeof resolveIntendedOpenEpisode>>;
    try {
      liveEpisode = await resolveIntendedOpenEpisode({
        patientId, serviceType, requestedEpisodeId: req.body?.deviceEpisodeId,
      });
    } catch (err: any) {
      if (err instanceof DeviceEpisodeError) {
        return res.status(err.status).json({ error: err.message });
      }
      throw err;
    }
    // ══ لا التفافَ على اعتماد الشراء (ترحيل ٠٥٣) ═══════════════════════
    // متابعةٌ حيّة تعني أن هذا الجهاز تحت طبقة الاعتماد: بيعُه يمرّ بموافقة
    // المريض ثم باعتماد طبيبٍ أو المسؤول. وبدء بناءٍ من هنا كان يُنتج
    // تصنيعاً بلا اعتماد وبلا سجلٍّ يفسّره — أي إلغاءَ الطبقة كلّها بضغطة.
    //
    // **ولا استثناءَ لأحد، ولا للمسؤول**: صلاحيةُ الاعتماد لا تعني تخطّي
    // المسار، فمَن يملك الاعتماد يعتمد من بابه ويترك أثره.
    const governed = await followupStore.purchaseGovernedByFollowup({
      patientId, serviceType, deviceEpisodeId: liveEpisode?.id ?? null,
    });
    if (governed.governed) {
      return res.status(409).json({ error: bypassMessage(governed.status) });
    }

    const legacyExempt = await isLegacyPatient(patientId);
    if (liveEpisode) {
      // ══ **الحدُّ المؤقّت للمسار بلا معاينة** (ترحيل ٠٦٥) ═══════════════
      //  الطلبُ يُفتَح ويُعرَف ويُوثَّق — وذاك كلُّ ما بُني له في هذه المرحلة.
      //  أمّا تسعيرُه واعتمادُه المالي فطبقةٌ لم تُبنَ بعد، فلا يُفتَح له بابُ
      //  التخصيص. **ولا يُمرَّر عبر إعفاء «المريض القديم»**: المرورُ من هناك
      //  كان سيُنتج جهازاً مصنَّعاً بسعرٍ لم يعتمده أحد وبلا معاينةٍ ولا
      //  مراجعة — وهو بالضبط ما جاءت هذه المرحلة لتفصله.
      //
      //  **ولا أثرَ مالياً**: يُردّ قبل أيّ كتابة — لا أمرَ ولا كلفةَ ولا قيد.
      if (liveEpisode.servicePath === "no_exam") {
        return res.status(409).json({ error: NO_EXAM_PENDING_BOUNDARY });
      }
      // الإعفاء التاريخي **لا يسري هنا**: مريضٌ قديم طلب جهازاً جديداً
      // صراحةً يمرّ بمعاينة ذلك الجهاز، وإلّا خصّصنا جهازاً لم يره طبيب.
      if (liveEpisode.status !== "examined") {
        return res.status(409).json({
          error: liveEpisode.status === "awaiting_exam"
            ? "الجهاز الجديد بانتظار معاينة الطبيب — لا يمكن تخصيصه بعد"
            : "طلب الجهاز ليس في حالة تسمح بالتخصيص",
        });
      }
      if (!(await hasSignedExamForEpisode(liveEpisode.id))) {
        return res.status(409).json({
          error: "لا توجد معاينة موقّعة لهذا الطلب بالذات — يفحصه الطبيب أولاً",
        });
      }
    } else if (await store.hasCompletedPriorBuild({ patientId, serviceType })) {
      // ══ **ولا جهازَ ثانٍ من المعاينة القديمة** (البند ٩ — §4.ar) ══════
      //  بلا حلقةٍ حيّة كان يكفي «معاينةٌ موقّعة في أيّ وقت» — ومعاينةُ
      //  الجهاز الأوّل المسلَّم تبقى موقّعةً للأبد، فيُصنَع جهازٌ ثانٍ
      //  بمواصفات الأوّل وسعرِه ولم يرَ الطبيبُ المريض. والقاعدةُ نفسُها
      //  التي يطبّقها «بدء التصنيع» أعلاه: الجديدُ من «إضافة خدمة جديدة».
      //  **ولا إعفاءَ للمريض القديم هنا** — جهازُه الأوّل وحده المعفى.
      return res.status(409).json({
        error: "لهذا المريض جهاز سابق — الجهاز أو الجزء الجديد يبدأ من «إضافة خدمة جديدة»",
      });
    } else if (!legacyExempt && !(await hasSignedExam(patientId, serviceType))) {
      return res.status(409).json({
        error: serviceType === "prosthetic"
          ? "لا يمكن تخصيص خبير قبل معاينة الطبيب — المريض بانتظار معاينة أطراف صناعية"
          : "لا يمكن تخصيص خبير قبل معاينة الطبيب — المريض بانتظار معاينة مساند طبية",
      });
    }

    // Only the device-spec fields the doctor decides pass through (whitelist).
    const allowed = serviceType === "prosthetic"
      ? ["prostheticType", "siliconType", "siliconSize", "suspensionSystem", "footType", "footSize", "kneeJointType"] as const
      : ["supportType"] as const;
    // Clinical spec fields follow the registration-form rule: only managers,
    // doctors and the admin may WRITE them (the legacy escape for gaps the
    // doctor left blank). A reception session's spec values are dropped at the
    // source — its UI shows a read-only summary and sends none, and this makes
    // that real for a hand-crafted request too.
    const mayWriteClinical = s.isAdmin || isManager(s)
      || hasRole(s, "doctor") || Boolean(s.permissions?.canWriteMedicalExam);
    const fields: any = {};
    // Legacy patients have no doctor decision to protect: reception completes
    // the specs directly, exactly as the pre-exam workflow always worked —
    // but a live episode HAS a decision, so the exemption stops there.
    if (mayWriteClinical || (legacyExempt && !liveEpisode)) {
      for (const f of allowed) if (typeof req.body?.[f] === "string" && req.body[f]) fields[f] = req.body[f];
    }

    // The PRICE follows the same split: reception CONFIRMS the doctor's
    // proposed price, it does not type one — whatever number the request
    // carries is ignored and the exam's proposal is booked verbatim. Managers
    // and the admin may still override (negotiations happen), and that
    // override is theirs to answer for in the audit log.
    let effectiveCost = cost;

    // ══ السعرُ المعتمد يسبق الجميع — بما فيهم المدير (ترحيل ٠٥٣) ═══════
    // متابعةٌ حيّة تعني أن هذا الجهاز تحت طبقة الاعتماد: سعرُه ما اعتمده
    // الطبيب، سواءٌ كان سعر معاينته الأصلي أو تعديلاً اعتُمد بعد مساومة.
    //
    // وفرضُه هنا هو ما يجعل الاعتماد **ذا أثر**: بدونه كان أول حفظِ تخصيص
    // من مديرٍ يكتب رقماً آخر فيتجاوز الطبيبَ والتاريخَ معاً — وهو بالضبط
    // الالتفاف الذي تحرسه هذه المرحلة. ومديرُ الفرع **ليس مستثنى**: السعر
    // قرارٌ وقّعه الطبيب، وتعديلُه يمرّ بطلبٍ يعتمده طبيبٌ أو المسؤول.
    //
    // ولا يمسّ المرضى القدامى ولا العلاج الطبيعي: مَن لا متابعةَ حيّة له
    // يمرّ بالمنطق القائم أدناه حرفاً بحرف.
    const approvedPrice = await followupStore.approvedPriceFor({
      patientId, serviceType, deviceEpisodeId: liveEpisode?.id ?? null,
    });
    if (approvedPrice !== null) {
      effectiveCost = approvedPrice;
    } else if (!mayWriteClinical) {
      // سعرُ **هذا الجهاز** من معاينته هو، لا أحدثُ سعرٍ للمريض في هذا
      // الاختصاص: جهازٌ سابق بسعرٍ آخر لا يسعّر الجديد.
      const proposed = liveEpisode
        ? await latestDeviceCostForEpisode(liveEpisode.id)
        : await latestDeviceCost(patientId, serviceType);
      if (proposed !== null) {
        effectiveCost = proposed;
      } else if (liveEpisode) {
        // ولا رجوع إلى سعرٍ قديم حين تسكت معاينة هذا الطلب.
        return res.status(409).json({
          error: "لم يحدّد الطبيب كلفة هذا الجهاز في معاينته — تُستكمل في المعاينة أو يعتمد المدير التخصيص",
        });
      } else if (!legacyExempt) {
        return res.status(409).json({
          error: "لم يحدّد الطبيب كلفة الجهاز في المعاينة — تُستكمل الكلفة في المعاينة أو يعتمد المدير التخصيص",
        });
      }
      // legacyExempt with no doctor price: reception's entered cost stands —
      // there is no exam proposal to confirm, exactly as before the system.
    }
    // The doctor's signed specs are not anyone's to change: whatever the
    // exam prescribes overrides the request body, field by field — and for a
    // live device it is THAT device's exam, never an older one.
    // Failure to read the exam must not block the assignment — it degrades to
    // trusting the (already role-filtered) body.
    try {
      Object.assign(fields, liveEpisode
        ? await prescribedSpecsForEpisode(liveEpisode.id, serviceType)
        : await prescribedSpecs(patientId, serviceType));
    } catch (err) {
      console.error("[manufacturing] reading prescribed specs failed:", err);
    }

    // ══ خصمٌ أو تبرّع؟ ⟶ بابُ الاعتماد. وإلّا فالمسارُ كما هو حرفاً ══════
    // **والسعرُ الأصلي هو `effectiveCost`** — أي ما حسبه الخادمُ قبل قليل من
    // معاينة الطبيب الموقّعة، لا رقمٌ يعلنه العميل. فلو قُبل «الأصلي» من
    // الطلب لأمكن تضخيمُه ليبدو الخصمُ صغيراً وهو كبير.
    //
    // ولا شيءَ يُنفَّذ قبل الاعتماد: لا أمرَ تصنيع ولا كلفةَ ولا قيد.
    const dsc = req.body?.discount;
    const wantsFree = dsc?.isFree === true;
    const wantsCut = dsc && dsc.finalPrice !== undefined && dsc.finalPrice !== null
      && dsc.finalPrice !== "" && Number(dsc.finalPrice) !== effectiveCost;
    if (wantsFree || wantsCut) {
      try {
        //  **التطبيقُ فوريّ دائماً** — فحصُ الصلاحية أعلاه (قبل هذا الشرط)
        //  هو نفسُ فحص التخصيص كامل السعر تماماً، فلا فحصَ ثانياً هنا.
        const out = await discountStore.applyDiscountImmediately({
          patientId, department: serviceType, branchId: patient.branchId,
          contextRef: liveEpisode
            ? episodeDiscountRef(liveEpisode.id) : serviceDiscountRef(serviceType),
          originalPrice: effectiveCost,
          finalPrice: wantsFree ? 0 : Number(dsc.finalPrice),
          isFree: wantsFree,
          reason: String(dsc?.reason ?? ""), note: strOrU(dsc?.note) ?? null,
          //  الخبيرُ والمواصفاتُ يُحفظان ليُستأنف التخصيصُ بلا إعادة إدخال.
          //  **والحلقةُ المحسومة أعلاه بعينها** (ترحيل ٠٧٣) — لا يُعاد
          //  حلُّها داخل `applyDiscountImmediately` بـ`getOpenDeviceEpisode`
          //  ثانيةً، وإلّا أمكن أن يختلف ما اختاره هذا المعالجُ عمّا
          //  يُخصَّص فعلاً حين تتعدّد الحلقاتُ المفتوحة.
          payload: { expertUserId, fields, serviceType, deviceEpisodeId: liveEpisode?.id ?? null },
          actor: discountActor(req),
          //  **سطرُ التدقيق داخل المعاملة** — فلا أمرُ تصنيعٍ يُولَد بإذنٍ
          //  لا أثرَ له.
          audit: {
            ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
            note: (row: any) => discountAuditNote(row, "تطبيقٌ فوريّ"),
          },
        });
        return res.status(201).json({
          ok: true,
          discountRequestId: out.request.id,
          workOrderId: out.applied?.workOrderId ?? null,
        });
      } catch (e: any) {
        if (e?.name === "DiscountError") return res.status(e.status).json({ error: e.message });
        if (e?.name === "ActiveAssignmentError" || e?.code === "23505") {
          return res.status(409).json({ error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — أكمِله أو ألغِه أولاً" });
        }
        throw e;
      }
    }

    //  **المسؤولُ العامّ يختار الفرعَ لمريضٍ بفرعين** (§4.ay).
    if (adminMustChooseBranch({
      isAdmin: s.isAdmin, sessionBranchId: s.branchId ?? null,
      patientBranchIds: await patientBranchIdsOf(patient as any),
    })) {
      return res.status(409).json({ error: ADMIN_BRANCH_CHOICE_ERROR });
    }
    try {
      //  **والعمليةُ تُنسَب لفرع الحركة** (ترحيل ٠٨٠) — لا لفرع تسجيل
      //  المريض حين يخصّصها موظّفُ فرعٍ أُتيح له الملفّ.
      const actingBranchId = resolveActingBranchId({
        scope: s.isAdmin ? null : (s.accessible.length > 0 ? s.accessible : (s.branchId ? [s.branchId] : [])),
        sessionBranchId: s.branchId ?? null,
        homeBranchId: patient.branchId,
        patientBranchIds: await patientBranchIdsOf(patient as any),
      });
      const { workOrderId } = await storage.assignManufacturing({
        patientId, serviceType, fields, cost: effectiveCost, expertUserId, assignedBy: s.userId ?? null,
        deviceEpisodeId: liveEpisode?.id ?? null,
        actingBranchId,
        recordAttendance: true,
      });
      await audit(req, "prosthetic_work_order", workOrderId, "create", patient.branchId,
        `تخصيص ${serviceType === "prosthetic" ? "طرف" : "مسند"} + إسناد الخبير #${expertUserId} لمريض #${patientId} (كلفة ${effectiveCost}${mayWriteClinical ? "" : " — سعر الطبيب المعتمد"})`);
      res.status(201).json({ ok: true, workOrderId });
    } catch (err: any) {
      // The episode re-check under the row lock: a concurrent click already
      // took this device into manufacturing. A business answer, not a fault.
      if (err instanceof DeviceEpisodeError) {
        return res.status(err.status).json({ error: err.message });
      }
      // In-tx guard or the partial unique index: someone beat us to it.
      if (err?.name === "ActiveAssignmentError" || err?.code === "23505") {
        return res.status(409).json({ error: "لدى المريض أمر تصنيع نشط لهذه الخدمة — أكمِله أو ألغِه أولاً" });
      }
      throw err;
    }
  });

  // ---- maintenance visit — RETIRED for normal actors (المرحلة الثالثة) -------
  // كانت الصيانةُ تُفتَح من هنا بأجرها الكامل مباشرةً، أو تمرّ بنظام الخصم
  // القديم (طلبٌ معلَّق يعتمده مديرُ فرعٍ أو المسؤول)، ثمّ تُوجَّه إلزامياً
  // إلى مراجعة الطبيب. **البابُ الموحَّد الآن** `/api/no-exam/maintenance`
  // (`server/pending_charges/routes.ts`): جهازٌ ⟵ جزءٌ إن لزم ⟵ خبيرٌ ⟵
  // سعرٌ أصليّ وخصمٌ ⟵ حفظٌ واحد، بلا طبيبٍ وبلا طابور.
  //
  // **ولا شاشةَ حيّةٍ تصل هذه النقطة أصلاً** — راجع تعليق `VisitModal.tsx`
  // أعلى الملفّ: الصيانةُ بابُها «ما سبب حضور المريض اليوم؟» منذ توحيد
  // ٠٦٥، وهذه النقطةُ بقيت حيّةً وقتها **لخدمة اعتماد الخصم الموروث فقط**.
  //
  // **والكاتبُ القانونيّ `createMaintenanceOrderWithVisit` باقٍ بلا تغييرٍ
  // في تعريفه القديم** — `server/discounts/store.ts` ينادِيه مباشرةً (لا
  // عبر هذه النقطة) لتنفيذ خصمٍ موروثٍ مُعتمَد، فتقاعدُ هذا البابِ الواحد
  // لا يمسّ ذلك المسار بحرف.
  app.post("/api/manufacturing/maintenance-visit", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    const isReceptionish = !s.isAdmin && !isManager(s) && !isExpert(s) && Boolean(s.permissions?.canAddPatients);
    if (!(s.isAdmin || isManager(s) || isReceptionish)) return res.status(403).json({ error: "غير مصرح" });
    return res.status(409).json({
      error: "هذه النقطة تقاعدت — سجّل الصيانة من «ما سبب حضور المريض اليوم؟» ⟵ صيانة"
        + " (POST /api/no-exam/maintenance)",
    });
  });

  // Resolves an order + checks the caller may WRITE to it (assigned expert,
  // admin, or manager in-branch). Returns the raw order or sends the response.
  /**
   * تعارضٌ بين قراءة الطلب وتنفيذه: الأمر تحرّك تحت أيدينا. يُردّ ٤٠٩ ومعه
   * حالُه الحقيقي، فتُحدِّث الواجهة نفسها ويقرّر المستخدم على ما هو قائم.
   * يُرجع `true` إن كان الخطأ تعارضاً وقد رُدّ عليه.
   */
  function handledConflict(res: any, e: unknown): boolean {
    //  (مراجعة Codex على ٤٠٥) أُسنِد الأمرُ إلى خبيرٍ آخر بين إذن الطلب وقفله، فلم
    //  يعد لصاحبه أن يكتب عليه. ويُقرأ **قبل** أبيه: «حدّث وأعد المحاولة» كذبٌ هنا،
    //  فالمحاولةُ مردودةٌ أصلاً — والأمرُ لم يعد أمرَه.
    if (e instanceof store.WorkOrderReassignedError) {
      res.status(403).json({ error: "أُسنِد هذا الأمرُ إلى خبيرٍ آخر أثناء طلبك — لم يُكتب شيء." });
      return true;
    }
    if (e instanceof store.WorkOrderConflictError) {
      res.status(409).json({
        error: "تغيّر أمر التصنيع بواسطة مستخدم آخر. حدّث الصفحة وحاول مجدداً.",
        currentStage: e.currentStage,
        status: e.status,
      });
      return true;
    }
    return false;
  }

  //  `loadWritable` تُرجع مع الأمر **أساسَ الإذن** (`WriteAuthority`) فيحمله الطلبُ إلى
  //  الكاتب، ويُحكَم عليه هناك تحت القفل (مراجعة Codex على ٤٠٥): إذنُ الخبير هو الإسنادُ
  //  نفسُه، والإسنادُ قد يتغيّر بين هذه القراءة والقفل. ولا يُبنى الأساسُ في غيرها.
  async function loadWritable(
    req: Req, res: any,
  ): Promise<{ raw: any; authority: store.WriteAuthority } | null> {
    const s = getSession(req);
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) { res.status(400).json({ error: "معرّف غير صالح" }); return null; }
    const raw = await store.getRawOrder(id);
    if (!raw) { res.status(404).json({ error: "الأمر غير موجود" }); return null; }
    // Same union model as the read path: admin, manager-in-branch, or anyone
    // working as the assigned expert may WRITE to the order.
    //  §4.jt — الأمرُ المحجوز لاعتماد المالك (خبيرٌ فوق حدّ المتأخّرين) ليس للخبير بعد.
    const assignedToMe = worksAsExpert(s) && raw.expertUserId === s.userId && !(await isHeldForLateCap(raw.id));
    let authority: store.WriteAuthority;
    if (s.isAdmin) {
      // all
      authority = { via: "role" };
    } else if (isManager(s) && await reachesOrderPatient(s, raw)) {
      // own branch — or a branch the patient's file is shared with (§4.t)
      authority = { via: "role" };
    } else if (assignedToMe) {
      // own assigned order — the assignment IS the authority, rechecked under the lock
      authority = { via: "assignment", expertUserId: raw.expertUserId };
    } else {
      res.status(403).json({ error: "غير مصرح" }); return null;
    }
    return { raw, authority };
  }

  // ---- advance to the NEXT stage --------------------------------------------
  // زرّ الخبير الرئيسي. **لا تنقّل عشوائي**: الوجهة الوحيدة المقبولة هي
  // المرحلة التالية في الترتيب (ولمسند لا يحتاج قالباً: تخطّي القالب إلى
  // التصنيع). الرجوع للخلف ليس هنا إطلاقاً — مساره «إعادة عمل فني».
  app.patch("/api/manufacturing/orders/:id/advance", isAuthenticated, async (req: Req, res) => {
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    if (raw.status === "completed" || raw.status === "cancelled") {
      return res.status(409).json({ error: "الأمر منتهٍ — لا يمكن نقله" });
    }
    const allowed = nextStages(raw.serviceType, raw.currentStage, raw.purpose);
    if (allowed.length === 0) {
      return res.status(409).json({ error: "لا توجد مرحلة تالية — الأمر في نهاية المسار" });
    }
    // الافتراضية إن لم تُطلب وجهة، وإلا يجب أن تكون ضمن المسموح.
    const requested = strOrU(req.body?.toStage);
    const toStage = requested ?? defaultNextStage(raw.serviceType, raw.currentStage, raw.purpose)!;
    if (!allowed.includes(toStage)) {
      return res.status(400).json({ error: "لا يمكن الانتقال إلى هذه المرحلة — المسموح هو المرحلة التالية فقط" });
    }

    const delivered = toStage === DELIVERED_STAGE;
    let finalResult: string | undefined;
    if (delivered) {
      finalResult = strOrU(req.body?.finalResult);
      if (!finalResult || !isValidFinalResult(finalResult)) {
        return res.status(400).json({ error: "نتيجة التصنيع والملاءمة إلزامية عند التسليم" });
      }
    }
    // بلوغ القالب (أو تخطّيه إلى ما بعده) يستدعي التزاماً بموعد التسليم،
    // ما لم يكن قد التُزم به سابقاً — فيبقى مثبَّتاً لقياس دقّة التسليم.
    let deliveryDate: string | null = null;
    if (isAtOrBeyondMoldStage(raw.serviceType, toStage, raw.purpose) && !raw.expectedDeliveryDate) {
      deliveryDate = strOrU(req.body?.expectedDeliveryDate) ?? null;
      if (!deliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) {
        return res.status(400).json({ error: "تاريخ التسليم المتوقّع إلزامي عند هذه المرحلة" });
      }
    }
    try {
      const updated = await store.updateStage({
        order: raw, authority, toStage,
        notes: strOrU(req.body?.notes) ?? null,
        deliveryDate,
        // التقدّم يعيد الأمر إلى العمل: توقّفٌ سابق ينتهي بمجرّد المضيّ قُدُماً.
        // **والعذرُ المكتوب يبقى** — لا يمحوه التقدّم (قرارُ المالك ٢٠٢٦-٠٩-٢٤).
        newStatus: MAINTENANCE_DONE_STAGES.has(toStage) || delivered ? null : "active",
        finalResult: finalResult ?? null,
        finalNotes: strOrU(req.body?.finalNotes) ?? null,
        performedBy: getSession(req).userId ?? null,
      });
      if (delivered) {
        await audit(req, "prosthetic_work_order", raw.id, "deliver", raw.branchId, `تسليم — النتيجة ${finalResult}`);
      }
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      throw e;
    }
  });

  // ---- ADMIN escape hatch: set any valid stage -------------------------------
  // ليس واجهة الخبير. مخرج إداري للمدير والمسؤول وحدهما حين تحتاج البيانات
  // تصحيحاً، ويُدقَّق في كل مرّة.
  app.patch("/api/manufacturing/orders/:id/stage", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!(s.isAdmin || isManager(s))) {
      return res.status(403).json({ error: "تعديل المرحلة مباشرةً للإدارة — استعمل «الانتقال للمرحلة التالية»" });
    }
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    const toStage = strOrU(req.body?.toStage);
    if (!toStage || !isValidStageFor(raw.serviceType, toStage, raw.purpose)) {
      return res.status(400).json({ error: "المرحلة غير صالحة لهذا النوع" });
    }
    const reason = (strOrU(req.body?.reason) ?? "").trim();
    if (!reason) return res.status(400).json({ error: "سبب التعديل الإداري إلزامي" });

    const delivered = toStage === DELIVERED_STAGE;
    let finalResult: string | undefined;
    if (delivered) {
      finalResult = strOrU(req.body?.finalResult);
      if (!finalResult || !isValidFinalResult(finalResult)) {
        return res.status(400).json({ error: "نتيجة التصنيع والملاءمة إلزامية عند التسليم" });
      }
    }
    //  ══ **التصحيحُ لا يتجاوز قواعد التقدّم** (البند ٢٢، §4.ar) ══════════════
    //  (١) بلوغُ القالب أو ما بعده بلا موعدٍ ملتزَمٍ به يطلب الموعدَ كما يطلبه «الانتقال للمرحلة التالية» —
    //  كان التصحيحُ يقفز فوقه فيبقى الأمرُ بلا موعدٍ تُقاس عليه دقّةُ التسليم.
    let deliveryDate: string | null = null;
    if (isAtOrBeyondMoldStage(raw.serviceType, toStage, raw.purpose) && !raw.expectedDeliveryDate) {
      deliveryDate = strOrU(req.body?.expectedDeliveryDate) ?? null;
      if (!deliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) {
        return res.status(400).json({ error: "تاريخ التسليم المتوقّع إلزامي عند هذه المرحلة — الأمر بلا موعد" });
      }
    }
    try {
      const updated = await store.updateStage({
        order: raw, authority, toStage,
        notes: `تعديل إداري — ${reason}`,
        deliveryDate,
        //  (٢) والتوقّفُ ينتهي كما ينتهي بالتقدّم — كان الأمرُ يتحرّك ويبقى «موقوفاً». والعذرُ المكتوب يبقى.
        newStatus: MAINTENANCE_DONE_STAGES.has(toStage) || delivered ? null : "active",
        finalResult: finalResult ?? null,
        performedBy: s.userId ?? null,
        //  (٣) ولا واتساب عن مرحلةٍ صحّحها المكتب — الحدثُ يُكتب والرسالةُ لا تُستحقّ.
        silentStageEvent: true,
      });
      await audit(req, "prosthetic_work_order", raw.id, "update", raw.branchId,
        `تعديل إداري للمرحلة من ${raw.currentStage} إلى ${toStage} — السبب: ${reason}`);
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      throw e;
    }
  });

  // ---- ADMIN: correct the order's assignment date (§4.ck) --------------------
  // الموظّفُ أسند الأمرَ يومَ الدفع والقالبُ أُخذ بعده: المسؤولُ وحده يصحّح تاريخَ الإسناد ما دام الأمرُ قيد العمل،
  // بسببٍ مكتوب، ويُدقَّق — والدفعةُ لا تُمسّ.
  app.patch("/api/manufacturing/orders/:id/assignment-date", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!s.isAdmin) return res.status(403).json({ error: "تعديل تاريخ الإسناد للمسؤول وحده" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "رقم الأمر غير صالح" });
    const date = strOrU(req.body?.date) ?? "";
    const reason = (strOrU(req.body?.reason) ?? "").trim();
    if (!reason) return res.status(400).json({ error: "سبب التعديل إلزامي" });
    try {
      const r = await store.changeAssignmentDate({ orderId: id, newDay: date, reason, performedBy: s.userId ?? null });
      await audit(req, "prosthetic_work_order", r.orderId, "assignment_date_change", r.branchId,
        `تعديل تاريخ إسناد الأمر من ${r.fromDay} إلى ${r.toDay} — السبب: ${reason}`);
      res.json(r);
    } catch (e) {
      if (e instanceof store.AssignmentDateError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  });

  // ---- hold: stop the work WITHOUT moving the stage --------------------------
  app.post("/api/manufacturing/orders/:id/hold", isAuthenticated, async (req: Req, res) => {
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    if (raw.status === "completed" || raw.status === "cancelled") {
      return res.status(409).json({ error: "الأمر منتهٍ" });
    }
    const status = strOrU(req.body?.status);
    if (!status || !isHoldStatus(status)) return res.status(400).json({ error: "نوع التوقّف غير صالح" });
    const reasonCode = strOrU(req.body?.reasonCode);
    if (!isValidHoldReason(status, reasonCode)) return res.status(400).json({ error: "السبب غير صالح لهذا النوع" });
    const note = strOrU(req.body?.note) ?? null;

    // إعادة العمل الفني وحدها تحرّك المرحلة — إلى الخلف، وبمرحلة يختارها
    // الخبير من المراحل السابقة فقط.
    if (status === "technical_rework") {
      const returnToStage = strOrU(req.body?.returnToStage);
      const allowed = reworkReturnStages(raw.serviceType, raw.currentStage, raw.purpose);
      if (!returnToStage || !allowed.includes(returnToStage)) {
        return res.status(400).json({ error: "اختر مرحلة سابقة للرجوع إليها" });
      }
      try {
        const updated = await store.reworkToStage({
          order: raw, authority, returnToStage, reasonCode: reasonCode!, note,
          performedBy: getSession(req).userId ?? null,
        });
        await audit(req, "prosthetic_work_order", raw.id, "rework", raw.branchId,
          `إعادة عمل فني — رجوع إلى ${returnToStage} — السبب: ${reasonCode}`);
        return res.json(updated);
      } catch (e) {
        if (handledConflict(res, e)) return;
        throw e;
      }
    }

    try {
      const updated = await store.holdOrder({
        order: raw, authority, status, reasonCode: reasonCode!, note,
        performedBy: getSession(req).userId ?? null,
      });
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      throw e;
    }
  });

  // ---- hold-reason: write the reason of a stop that ALREADY exists -----------
  //  (مراجعة Codex على ٤٠٤) أمرٌ متوقّفٌ بلا سببٍ مكتوب — الشكلُ الموروث من
  //  ترحيلَي ٠٤٥ و٠٤٦ — يُكتب عذرُه هنا: **النوعُ نوعُه والمرحلةُ مرحلتُه**.
  //  و`/hold` أعلاه يُنشئ توقّفاً جديداً — وإعادةُ العمل الفنّي فيه ترجع بمرحلة،
  //  فكانت كتابةُ سبب إعادة عملٍ موروثة تُرجعها مرّةً ثانية. والفحوصُ هنا ردٌّ
  //  مبكّرٌ برسالةٍ واضحة، والحكمُ الأخير تحت القفل في `documentHoldReason`.
  app.post("/api/manufacturing/orders/:id/hold-reason", isAuthenticated, async (req: Req, res) => {
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    if (raw.status === "completed" || raw.status === "cancelled") {
      return res.status(409).json({ error: "الأمر منتهٍ" });
    }
    const status = strOrU(req.body?.status);
    if (!status || !isHoldStatus(status)) return res.status(400).json({ error: "نوع التوقّف غير صالح" });
    const reasonCode = strOrU(req.body?.reasonCode);
    if (!isValidHoldReason(status, reasonCode)) return res.status(400).json({ error: "السبب غير صالح لهذا النوع" });
    const note = strOrU(req.body?.note) ?? null;
    if (!isHoldStatus(raw.status)) {
      return res.status(409).json({ error: "الأمر يعمل ولا توقّفَ قائمٌ يُكتب سببُه — سجّل التوقّف من «توقّف / مشكلة»" });
    }
    if (writtenHoldExcuse(raw.holdReasonCode) !== null) {
      return res.status(409).json({
        error: "لهذا التوقّف سببٌ مكتوب — لتغييره: «إلغاء التوقّف ومتابعة العمل» ثمّ «توقّف / مشكلة»",
      });
    }
    try {
      const updated = await store.documentHoldReason({
        order: raw, authority, status, reasonCode: reasonCode!, note,
        performedBy: getSession(req).userId ?? null,
      });
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      //  لا رميَ من معالجٍ غير متزامن (Express 4 لا يلتقطه فيبقى الطلبُ بلا ردّ).
      //  والكتابةُ معاملةٌ واحدة ترتدّ كاملةً، فـ«لم يتغيّر شيء» صادقةٌ هنا.
      console.error("[manufacturing] hold-reason failed:", e);
      res.status(500).json({ error: "تعذّر حفظ سبب التوقّف — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  // ---- resume: back to active, stage untouched -------------------------------
  app.post("/api/manufacturing/orders/:id/resume", isAuthenticated, async (req: Req, res) => {
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    if (raw.status === "completed" || raw.status === "cancelled") {
      return res.status(409).json({ error: "الأمر منتهٍ" });
    }
    if (raw.status === "active") return res.status(409).json({ error: "الأمر يعمل أصلاً" });
    try {
      const updated = await store.resumeOrder({
        order: raw, authority, note: strOrU(req.body?.note) ?? null,
        performedBy: getSession(req).userId ?? null,
      });
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      throw e;
    }
  });

  // ══ القالبُ الاختباري (ترحيل ٠٩٧، §4.bz) ══════════════════════════════════
  //  الخبيرُ يسلّمه من صفحة أمره، والاستعلاماتُ **وحدها** تتّصل بالمريض وتسجّل عودتَه للنهائي.

  // ---- trial-socket: الخبيرُ سلّم قالباً اختبارياً — لا تسليمَ ولا إغلاق ---------
  app.post("/api/manufacturing/orders/:id/trial-socket", isAuthenticated, async (req: Req, res) => {
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    if (isTrialAwaiting(raw)) return res.status(409).json({ error: TRIAL_ALREADY_AWAITING_ERROR });
    if (!canDeliverTrialSocket(raw)) return res.status(409).json({ error: TRIAL_NOT_ELIGIBLE_ERROR });
    const finalDate = strOrU(req.body?.finalDate);
    if (!isValidTrialDate(finalDate, baghdadTodayYmd())) return res.status(400).json({ error: TRIAL_DATE_ERROR });
    const note = (strOrU(req.body?.note) ?? "").trim() || null;
    try {
      const updated = await store.deliverTrialSocket({
        order: raw, authority, finalDate, note, performedBy: getSession(req).userId ?? null,
      });
      await audit(req, "prosthetic_work_order", raw.id, "trial_socket", raw.branchId,
        `تسليم قالب اختباري — موعد القالب النهائي ${finalDate}`);
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      console.error("[manufacturing] trial-socket failed:", e);
      res.status(500).json({ error: "تعذّر حفظ القالب الاختباري — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  //  مَن يتّصل ويسجّل العودة: الاستعلاماتُ والإدارة — **لا الخبير** (قرارُ المالك: «الاستعلامات حصراً يتّصل»).
  async function loadTrialFrontDesk(req: Req, res: any, need: "call" | "return") {
    const s = getSession(req);
    if (isExpert(s)) { res.status(403).json({ error: "الاتصال بالمريض وتسجيل عودته للاستعلامات" }); return null; }
    const allowed = s.isAdmin || isManager(s)
      || (need === "return" ? Boolean(s.permissions?.canAddPatients) : Boolean(s.permissions?.canViewPatients || s.permissions?.canAddPatients));
    if (!allowed) { res.status(403).json({ error: "غير مصرح" }); return null; }
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) { res.status(400).json({ error: "معرّف غير صالح" }); return null; }
    const raw = await store.getRawOrder(id);
    if (!raw) { res.status(404).json({ error: "الأمر غير موجود" }); return null; }
    if (!(await reachesOrderPatient(s, raw))) { res.status(403).json({ error: "غير مصرح" }); return null; }
    if (!isTrialAwaiting(raw)) { res.status(409).json({ error: TRIAL_NOT_AWAITING_ERROR }); return null; }
    return { s, raw };
  }

  // ---- trial-return: عاد المريضُ للقالب النهائي — الأمرُ نفسُه يعود إلى خبيره ------
  app.post("/api/manufacturing/orders/:id/trial-return", isAuthenticated, async (req: Req, res) => {
    const l = await loadTrialFrontDesk(req, res, "return");
    if (!l) return;
    const { s, raw } = l;
    try {
      const updated = await store.returnFromTrial({
        orderId: raw.id, actingBranchId: s.branchId && s.branchId > 0 ? s.branchId : null, performedBy: s.userId ?? null,
      });
      await audit(req, "prosthetic_work_order", raw.id, "trial_return", raw.branchId, "عاد المريض للقالب النهائي");
      res.json(updated);
    } catch (e) {
      if (e instanceof store.TrialNotAwaitingError) return res.status(409).json({ error: TRIAL_NOT_AWAITING_ERROR });
      console.error("[manufacturing] trial-return failed:", e);
      res.status(500).json({ error: "تعذّر تسجيل العودة — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  // ---- mold-return: عاد المريضُ لأخذ القالب (§4.cl) — على أمره القائم، بلا مالٍ ولا أمرٍ جديد ----
  //  مَن يسجّله مَن يسجّل العودةَ للقالب النهائي: الاستعلاماتُ والإدارة، لا الخبير. والتاريخُ بقاعدة الزيارات (`checkVisitDate`).
  app.post("/api/manufacturing/orders/:id/mold-return", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (isExpert(s)) return res.status(403).json({ error: "تسجيل حضور المريض للاستعلامات" });
    if (!(s.isAdmin || isManager(s) || s.permissions?.canAddPatients)) return res.status(403).json({ error: "غير مصرح" });
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "معرّف غير صالح" });
    const raw = await store.getRawOrder(id);
    if (!raw) return res.status(404).json({ error: "الأمر غير موجود" });
    if (!(await reachesOrderPatient(s, raw))) return res.status(403).json({ error: "غير مصرح" });
    const today = baghdadTodayYmd();
    const day = strOrU(req.body?.date) ?? today;
    const v = checkVisitDate(day, mayBackdateVisits(s));
    if (!v.ok) return res.status(v.status).json({ error: v.message });
    const note = (strOrU(req.body?.note) ?? "").trim() || null;
    try {
      const updated = await store.recordMoldReturn({
        orderId: raw.id, day, note,
        actingBranchId: s.branchId && s.branchId > 0 ? s.branchId : null, performedBy: s.userId ?? null,
      });
      await audit(req, "prosthetic_work_order", raw.id, "mold_return", raw.branchId, moldReturnNote(day, note));
      res.json(updated);
    } catch (e) {
      if (e instanceof store.MoldReturnNotEligibleError) return res.status(409).json({ error: MOLD_RETURN_NOT_ELIGIBLE_ERROR });
      console.error("[manufacturing] mold-return failed:", e);
      res.status(500).json({ error: "تعذّر تسجيل الحضور — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  // ---- «إعادة قالب» (§4.jq، ترحيل ٢٤٤): الاستعلاماتُ يطلب، والمسؤولُ وحده يعتمد أو يرفض ------------------------
  //  قولُ المالك ٢٠٢٦-١٢-١٠: «لا يصل للخبير تنبيه من موظف الاستعلامات. أوّلاً يصلني اعتماد، وحين أضغط اعتماد يصل تنبيه للخبير … بشرط أن
  //  يكتب الموظف السبب» و«إعادة تصنيع بدون مال». فالطلبُ سببٌ واحد إلزاميّ وخبيرٌ يختاره الطالب، والاعتمادُ يُلغي القالبَ الحاليّ داخل الأمر.
  const socketRemakeFail = (res: any, e: unknown): boolean => {
    if (e instanceof store.SocketRemakeError) {
      res.status(e.status).json({ error: e.message === "NOT_ELIGIBLE" ? SOCKET_REMAKE_NOT_ELIGIBLE_ERROR : e.message });
      return true;
    }
    return false;
  };
  const presentRemake = (r: any) => ({
    id: Number(r.id), workOrderId: Number(r.work_order_id), patientId: Number(r.patient_id),
    patientName: r.patient_name, patientCode: r.patient_code, branchName: r.branch_name ?? null,
    deviceLabel: requestedItemLabel(r.requested_item, "prosthetic", r.extra_components)
      + (r.sequence_number && Number(r.sequence_number) > 1 ? ` — الجهاز ${r.sequence_number}` : ""),
    stageLabel: STAGE_LABELS[r.current_stage] ?? r.current_stage, orderStatus: r.order_status,
    reason: r.reason, expertUserId: Number(r.expert_user_id), expertName: r.expert_name ?? null,
    currentExpertName: r.current_expert_name ?? null,
    changedExpert: r.current_expert_user_id != null && Number(r.current_expert_user_id) !== Number(r.expert_user_id),
    status: r.status, statusLabel: SOCKET_REMAKE_STATUS_LABELS[r.status] ?? r.status,
    requestedByName: r.requested_by_name ?? null, requestedAt: r.requested_at,
    decidedByName: r.decided_by_name ?? null, decidedAt: r.decided_at ?? null, decisionNote: r.decision_note ?? null,
  });
  //  بمعرّفه لا بالأحدث — الطلبُ القديم يُعرض بعد اعتماده أو رفضه كالجديد.
  const loadRemake = async (id: number) => (await store.listSocketRemakeRequests({ status: null, requestedBy: null, workOrderId: null, id, limit: 1 }))[0];

  app.post("/api/manufacturing/orders/:id/socket-remake", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (isExpert(s)) return res.status(403).json({ error: "طلبُ إعادة القالب للاستعلامات والإدارة" });
    if (!(s.isAdmin || isManager(s) || s.permissions?.canAddPatients)) return res.status(403).json({ error: "غير مصرح" });
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "معرّف غير صالح" });
    const raw = await store.getRawOrder(id);
    if (!raw) return res.status(404).json({ error: "الأمر غير موجود" });
    if (!(await reachesOrderPatient(s, raw))) return res.status(403).json({ error: "غير مصرح" });
    const reason = cleanSocketRemakeReason(req.body?.reason);
    if (!reason) return res.status(400).json({ error: SOCKET_REMAKE_REASON_ERROR });
    const expertUserId = req.body?.expertUserId == null || req.body.expertUserId === "" ? raw.expertUserId : Number(req.body.expertUserId);
    if (!Number.isInteger(expertUserId) || expertUserId <= 0) return res.status(400).json({ error: "اختر الخبير" });
    const sess = (req.session as any)?.branchSession;
    try {
      const row = await store.createSocketRemakeRequest({
        orderId: raw.id, reason, expertUserId,
        actingBranchId: s.branchId && s.branchId > 0 ? s.branchId : null,
        userId: s.userId ?? null, userName: sess?.displayName ?? null,
      }, async () => {});
      await audit(req, "socket_remake_request", row.id, "create", raw.branchId,
        `طلب إعادة قالب لأمر التصنيع رقم ${raw.id} — ${reason}${expertUserId !== raw.expertUserId ? ` — خبير آخر #${expertUserId}` : ""}`);
      res.json(presentRemake(await loadRemake(row.id)));
    } catch (e) {
      if (socketRemakeFail(res, e)) return;
      console.error("[manufacturing] socket-remake failed:", e);
      res.status(500).json({ error: "تعذّر إرسال الطلب — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  //  المسؤولُ: كلُّ الطلبات (أو بحالة)؛ وغيرُه: طلباتُه هو.
  app.get("/api/socket-remakes", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (isExpert(s)) return res.status(403).json({ error: "غير مصرح" });
    const status = ["pending", "approved", "rejected"].includes(String(req.query.status)) ? String(req.query.status) : null;
    try {
      const rows = await store.listSocketRemakeRequests({ status, requestedBy: s.isAdmin ? null : (s.userId ?? -1), workOrderId: null, limit: 200 });
      res.json(rows.map(presentRemake));
    } catch (e) {
      console.error("[socket-remakes] list failed:", e);
      res.status(500).json({ error: "تعذّر تحميل طلبات إعادة القالب" });
    }
  });

  app.get("/api/socket-remakes/pending-count", isAuthenticated, async (req: Req, res) => {
    const n = await socketRemakesBadge(req).catch(() => null);
    if (n === null) return res.status(403).json({ error: "للمسؤول وحده" });
    res.json({ count: n });
  });

  //  طلباتُ المريض المعلَّقة — لنافذة «إعادة قالب» («على هذا الأمر طلبٌ ينتظر»).
  app.get("/api/socket-remakes/patient/:patientId/pending", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (isExpert(s)) return res.status(403).json({ error: "غير مصرح" });
    const patientId = parseInt(req.params.patientId);
    if (Number.isNaN(patientId)) return res.status(400).json({ error: "معرّف غير صالح" });
    const patient = await storage.getPatient(patientId);
    if (!patient || !(await reachesPatient(s, patient))) return res.status(403).json({ error: "غير مصرح" });
    res.json((await store.pendingSocketRemakesForPatient(patientId)).map((r) => ({
      id: Number(r.id), workOrderId: Number(r.work_order_id), reason: r.reason, requestedAt: r.requested_at, requestedByName: r.requested_by_name ?? null,
    })));
  });

  app.post("/api/socket-remakes/:id/approve", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!s.isAdmin) return res.status(403).json({ error: "اعتمادُ إعادة القالب للمسؤول وحده" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "طلب غير صالح" });
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 500) : null;
    const sess = (req.session as any)?.branchSession;
    try {
      const r = await store.approveSocketRemake(id, { userId: s.userId ?? null, userName: sess?.displayName ?? null, note }, async () => {});
      await audit(req, "socket_remake_request", id, "approve", r.order.branchId,
        `اعتماد إعادة قالب لأمر التصنيع رقم ${r.order.id} — ${r.request.reason}`);
      res.json(presentRemake(await loadRemake(id)));
    } catch (e) {
      if (socketRemakeFail(res, e)) return;
      console.error("[socket-remakes] approve failed:", e);
      res.status(500).json({ error: "تعذّر الاعتماد — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  app.post("/api/socket-remakes/:id/reject", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!s.isAdmin) return res.status(403).json({ error: "رفضُ إعادة القالب للمسؤول وحده" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "طلب غير صالح" });
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 500) : null;
    const sess = (req.session as any)?.branchSession;
    try {
      const r = await store.rejectSocketRemake(id, { userId: s.userId ?? null, userName: sess?.displayName ?? null, note }, async () => {});
      await audit(req, "socket_remake_request", id, "reject", r.order.branchId,
        `رفض طلب إعادة قالب لأمر التصنيع رقم ${r.order.id}${note ? ` — ${note}` : ""}`);
      res.json(presentRemake(await loadRemake(id)));
    } catch (e) {
      if (socketRemakeFail(res, e)) return;
      console.error("[socket-remakes] reject failed:", e);
      res.status(500).json({ error: "تعذّر الرفض — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  // ---- trial-call: اتّصلت الاستعلاماتُ — النتيجةُ وموعدٌ جديد ---------------------
  app.post("/api/manufacturing/orders/:id/trial-call", isAuthenticated, async (req: Req, res) => {
    const note = (strOrU(req.body?.note) ?? "").trim();
    const nextDate = strOrU(req.body?.nextDate);
    const l = await loadTrialFrontDesk(req, res, "call");
    if (!l) return;
    const { s, raw } = l;
    if (!note) return res.status(400).json({ error: TRIAL_CALL_NOTE_ERROR });
    if (!isValidTrialDate(nextDate, baghdadTodayYmd())) return res.status(400).json({ error: TRIAL_DATE_ERROR });
    try {
      const updated = await store.recordTrialCall({ orderId: raw.id, note, nextDate, performedBy: s.userId ?? null });
      await audit(req, "prosthetic_work_order", raw.id, "trial_call", raw.branchId,
        `اتصال بشأن القالب النهائي — ${note} — الموعد ${nextDate}`);
      res.json(updated);
    } catch (e) {
      if (e instanceof store.TrialNotAwaitingError) return res.status(409).json({ error: TRIAL_NOT_AWAITING_ERROR });
      console.error("[manufacturing] trial-call failed:", e);
      res.status(500).json({ error: "تعذّر حفظ الاتصال — لم يتغيّر شيء. أعد المحاولة." });
    }
  });

  // ---- trial-awaiting: مَن ينتظر القالبَ النهائي، ومَن يُتّصل به اليوم ----------------
  app.get("/api/manufacturing/trial-awaiting", isAuthenticated, async (req: Req, res) => {
    const branchIds = trialAwaitingBranchIds(req);
    if (branchIds === "forbidden") return res.status(403).json({ error: "غير مصرح" });
    //  لا رميَ من معالجٍ غير متزامن (Express 4 لا يلتقطه فيسقط الخادم).
    try {
      res.json(await store.listTrialAwaiting(branchIds));
    } catch (e) {
      console.error("[manufacturing] trial-awaiting failed:", e);
      res.status(500).json({ error: "تعذّر تحميل قائمة القالب الاختباري" });
    }
  });

  // ---- طلبُ الإلغاء: الخبيرُ يطلب والمديرُ أو المسؤولُ يقرّر (ترحيل ١٩٤، §4.gd) ------------------
  //  قولُ المالك ٢٠٢٦-١١-٠٨: «ممكن أن يلغي لكن بمصادقة المدير». فالخبيرُ لا يلغي، يطلب بسببه والأمرُ قائم؛ والمديرُ والمسؤولُ يلغيان
  //  مباشرةً من «إلغاء الأمر» (وهي الموافقةُ نفسُها حين يكون طلبٌ معلَّق) أو يرفضان.
  const cancelRequestError = (res: any, e: unknown): boolean => {
    if (e instanceof store.CancelRequestError) { res.status(e.status).json({ error: e.message }); return true; }
    return handledConflict(res, e);
  };
  //  القائمةُ في «طلبات التصحيح» للمسؤول — والقرارُ في صفحة الأمر.
  app.get("/api/manufacturing/cancel-requests", isAuthenticated, async (req: Req, res) => {
    if (!getSession(req).isAdmin) return res.status(403).json({ error: "للمسؤول وحده" });
    try {
      const rows = await store.listPendingCancelRequests();
      res.json(rows.map((r: any) => ({
        workOrderId: Number(r.work_order_id), patientId: Number(r.patient_id),
        patientName: r.patient_name, patientCode: r.patient_code ?? null, branchName: r.branch_name ?? null,
        deviceLabel: requestedItemLabel(r.requested_item, "prosthetic", r.extra_components)
          + (r.sequence_number && Number(r.sequence_number) > 1 ? ` — الجهاز ${r.sequence_number}` : ""),
        stageLabel: STAGE_LABELS[r.current_stage] ?? r.current_stage,
        expertName: r.expert_name ?? null, requestedByName: r.requested_by_name ?? null,
        requestedAt: r.cancel_requested_at, note: r.cancel_request_note ?? "",
      })));
    } catch (e) {
      console.error("[manufacturing] cancel-requests list failed:", e);
      res.status(500).json({ error: "تعذّر تحميل طلبات الإلغاء" });
    }
  });
  app.get("/api/manufacturing/cancel-requests/pending-count", isAuthenticated, async (req: Req, res) => {
    const n = await orderCancelRequestsBadge(req).catch(() => null);
    if (n === null) return res.status(403).json({ error: "للمسؤول وحده" });
    res.json({ count: n });
  });
  app.post("/api/manufacturing/orders/:id/cancel-request", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (s.isAdmin || isManager(s)) return res.status(400).json({ error: "للمدير والمسؤول «إلغاء الأمر» مباشرةً — الطلبُ للخبير" });
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    try {
      const updated = await store.requestOrderCancel({
        order: raw, authority, note: String(req.body?.note ?? ""), performedBy: s.userId ?? null,
      });
      await audit(req, "prosthetic_work_order", raw.id, "cancel_request", raw.branchId, `طلب إلغاء أمر التصنيع — ${String(req.body?.note ?? "").trim()}`);
      res.json(updated);
    } catch (e) {
      if (cancelRequestError(res, e)) return;
      throw e;
    }
  });
  app.post("/api/manufacturing/orders/:id/cancel-request/reject", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!(s.isAdmin || isManager(s))) return res.status(403).json({ error: "قرارُ طلب الإلغاء للمدير والمسؤول" });
    const w = await loadWritable(req, res);
    if (!w) return;
    try {
      const updated = await store.clearOrderCancelRequest({
        order: w.raw, note: strOrU(req.body?.note) ?? null, performedBy: s.userId ?? null, withdraw: false,
      });
      await audit(req, "prosthetic_work_order", w.raw.id, "cancel_request_rejected", w.raw.branchId, "رفض طلب إلغاء أمر التصنيع");
      res.json(updated);
    } catch (e) {
      if (cancelRequestError(res, e)) return;
      throw e;
    }
  });
  app.post("/api/manufacturing/orders/:id/cancel-request/withdraw", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    const w = await loadWritable(req, res);
    if (!w) return;
    try {
      const updated = await store.clearOrderCancelRequest({
        order: w.raw, performedBy: s.userId ?? null, withdraw: true,
      });
      await audit(req, "prosthetic_work_order", w.raw.id, "cancel_request_withdrawn", w.raw.branchId, "سحب طلب إلغاء أمر التصنيع");
      res.json(updated);
    } catch (e) {
      if (cancelRequestError(res, e)) return;
      throw e;
    }
  });
  //  **إعادةُ فتح أمرٍ ملغى** — للمسؤول وحده بسببٍ مكتوب (واقعةُ قحطان ياسين علوان).
  app.post("/api/manufacturing/orders/:id/reopen", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!s.isAdmin) return res.status(403).json({ error: "إعادةُ فتح الأمر للمسؤول وحده" });
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "معرّف غير صالح" });
    const raw = await store.getRawOrder(id);
    if (!raw) return res.status(404).json({ error: "الأمر غير موجود" });
    try {
      const reason = String(req.body?.reason ?? "");
      const assignmentDay = req.body?.assignmentDay ? String(req.body.assignmentDay) : null;
      const updated = await store.reopenCancelledOrder({ orderId: id, reason, performedBy: s.userId ?? null, assignmentDay });
      await audit(req, "prosthetic_work_order", id, "reopen", raw.branchId, `إعادة فتح أمر التصنيع بعد إلغائه — ${reason.trim()}`
        + (assignmentDay ? ` — تاريخ الإسناد: ${assignmentDay}` : ""));
      res.json(updated);
    } catch (e: any) {
      if (cancelRequestError(res, e)) return;
      if (e?.code === "23505") return res.status(409).json({ error: "لهذا الجهاز أمرٌ آخر قيد العمل — لا يُفتح أمران له" });
      throw e;
    }
  });

  // ---- cancel ----------------------------------------------------------------
  app.post("/api/manufacturing/orders/:id/cancel", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!(s.isAdmin || isManager(s))) return res.status(403).json({ error: "إلغاء الأمر للإدارة" });
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    if (raw.status === "cancelled") return res.status(409).json({ error: "الأمر ملغى أصلاً" });
    try {
      const updated = await store.cancelOrder({
        order: raw, authority, note: strOrU(req.body?.note) ?? null, performedBy: s.userId ?? null,
      });
      await audit(req, "prosthetic_work_order", raw.id, "cancel", raw.branchId, "إلغاء أمر التصنيع");
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      throw e;
    }
  });

  // ---- expected delivery date update ------------------------------------------
  // مَن يملك تحريك الوعد؟ `loadWritable` وحدها تقرّر، وهي ثلاثة بالضبط:
  // **الخبير المسنَد** (هو مَن يعرف واقع الورشة)، و**مدير الفرع** ضمن فروعه
  // المخوّلة، و**الإدارة**. وخبيرٌ آخر — ولو في الفرع نفسه — لا يمسّ وعد
  // زميله، وموظّف الاستقبال لا يمسّه إطلاقاً (٤٠٣ من `loadWritable`).
  //
  // وأول تحديد ليس تغييراً: لا موعد سابق يُبرَّر تركُه، فلا سبب. أما تحريك
  // موعدٍ قائم فسببه إلزامي — عليه تُقاس دقّة التسليم، فلا يتحرّك صامتاً.
  // وفي الحالتين يُكتب سطر في سجلّ الأمر بمَن فعل ومتى.
  app.patch("/api/manufacturing/orders/:id/delivery-date", isAuthenticated, async (req: Req, res) => {
    const w = await loadWritable(req, res);
    if (!w) return;
    const { raw, authority } = w;
    const date = strOrU(req.body?.expectedDeliveryDate);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: "تاريخ غير صالح" });
    }
    // إلزام السبب يُقاس على **صفّ الخادم** لا على ما يدّعيه الطلب، وإلّا
    // لَأسقطه عميلٌ بادّعاء «لا موعد سابق». (وادّعاؤه ذاك يُردّ ٤٠٩ تحت
    // القفل على أي حال.)
    const isChange = !!raw.expectedDeliveryDate;
    const reason = (strOrU(req.body?.reason) ?? "").trim();
    if (isChange && !reason) {
      return res.status(400).json({ error: "سبب تغيير تاريخ التسليم إلزامي — اذكر لماذا تغيّر الموعد" });
    }
    // ما كان معروضاً أمام المستخدم حين قرّر. ترسله الواجهة، وغيابه يُقاس
    // على لقطة الخادم — والفحص الحاسم يقع تحت القفل داخل المعاملة.
    const hasBase = Object.prototype.hasOwnProperty.call(req.body ?? {}, "ifCurrentDate");
    const believed = hasBase
      ? (strOrU(req.body?.ifCurrentDate) ?? null)
      : (raw.expectedDeliveryDate ? String(raw.expectedDeliveryDate).slice(0, 10) : null);
    // «تغييرٌ» إلى الموعد نفسه ليس تغييراً: سطرٌ يقول «من ٢٥ إلى ٢٥» ضجيج
    // في سجلٍّ وُضع ليُقرأ. ويُقاس على ما رآه المستخدم وعلى صفّ الخادم معاً.
    if (believed === date || (isChange && String(raw.expectedDeliveryDate).slice(0, 10) === date)) {
      return res.status(400).json({ error: "التاريخ الجديد مطابق للحالي" });
    }
    try {
      const updated = await store.updateDeliveryDate({
        order: raw, authority, expectedDeliveryDate: date,
        performedBy: getSession(req).userId ?? null,
        reason: isChange ? reason : null,
        ...(hasBase ? { ifCurrentDate: strOrU(req.body?.ifCurrentDate) ?? null } : {}),
      });
      await audit(req, "prosthetic_work_order", raw.id, "update", raw.branchId,
        isChange
          ? `تغيير موعد التسليم من ${raw.expectedDeliveryDate} إلى ${date} — السبب: ${reason}`
          : `تحديد موعد التسليم المتوقع: ${date}`);
      res.json(updated);
    } catch (e: any) {
      // الأمر انتهى بينما ننتظر القفل — تعارضُ حالٍ لا تعارضُ موعد.
      if (handledConflict(res, e)) return;
      // سبقَنا كاتبٌ آخر. لا كتابة ولا سطر ولا تدقيق — والمستخدم يرى ما
      // صار إليه الموعد فعلاً ليقرّر من جديد على أرضٍ صلبة.
      if (e instanceof store.DeliveryDateConflictError) {
        return res.status(409).json({
          error: "تغيّر موعد التسليم بواسطة مستخدم آخر. حدّث الصفحة وحاول مجدداً.",
          currentDate: e.currentDate,
        });
      }
      throw e;
    }
  });

  // ---- reassign expert -------------------------------------------------------
  app.patch("/api/manufacturing/orders/:id/reassign", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "معرّف غير صالح" });
    const raw = await store.getRawOrder(id);
    if (!raw) return res.status(404).json({ error: "الأمر غير موجود" });

    const newExpertUserId = parseInt(req.body?.newExpertUserId);
    const reason = strOrU(req.body?.reason);
    if (Number.isNaN(newExpertUserId) || !reason || !reason.trim()) {
      return res.status(400).json({ error: "سبب التحويل ومعرّف الخبير الجديد مطلوبان" });
    }

    // WHO may reassign:
    if (isExpert(s)) {
      return res.status(403).json({ error: "لا يمكن للخبير تغيير الإسناد" });
    } else if (s.isAdmin) {
      // any branch
    } else if (isManager(s)) {
      //  فرعُ الأمر أو الفرعُ المُتاح له الملفّ (§4.t) — والخبيرُ المسنَد
      //  قد يكون من الفرع المضاف نفسِه، فمديرُه هو مَن يعيد إسنادَه.
      if (!(await reachesOrderPatient(s, raw))) return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
    } else {
      // reception: only its own branch AND only before work has started.
      if (raw.branchId !== s.branchId) return res.status(403).json({ error: "غير مصرح لك بهذا الفرع" });
      if (store.hasStarted(raw)) return res.status(409).json({ error: "لا يمكن تغيير الخبير بعد بدء العمل" });
      if (!(s.permissions?.canAddPatients || s.permissions?.canEditPatients)) {
        return res.status(403).json({ error: "غير مصرح" });
      }
    }

    // New expert must be valid for the order's branch.
    const v = await store.validateExpertForBranch(newExpertUserId, raw.branchId);
    if (!v.ok) return res.status(400).json({ error: v.reason });

    try {
      const updated = await store.reassignExpert({
        order: raw, newExpertUserId, reason, performedBy: s.userId ?? null,
        // الاستقبال وحده مقيَّد بـ«قبل بدء العمل» — يُعاد فحصه تحت القفل.
        requireNotStarted: !(s.isAdmin || isManager(s)),
      });
      await audit(req, "prosthetic_work_order", raw.id, "reassign", raw.branchId,
        `تحويل من #${raw.expertUserId} إلى #${newExpertUserId} — ${reason}`);
      res.json(updated);
    } catch (e) {
      if (handledConflict(res, e)) return;
      throw e;
    }
  });

  // ---- admin / manager overview ---------------------------------------------
  app.get("/api/manufacturing/overview", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (!(s.isAdmin || isManager(s))) return res.status(403).json({ error: "غير مصرح" });
    let branchIds: number[] | null = null;
    if (!s.isAdmin) branchIds = s.accessible.length ? s.accessible : (s.branchId ? [s.branchId] : [-1]);
    else if (req.query.branchId) {
      const b = parseInt(String(req.query.branchId));
      if (!Number.isNaN(b)) branchIds = [b];
    }
    res.json(await store.getOverview({ branchIds }));
  });

  // ---- delivery alerts (التنبيهات) --------------------------------------------
  // Computed on the fly from work orders — no cron, no stored notifications.
  // Windows: D-2, D-1, D-0 for un-finished orders, plus OVERDUE after the
  // date; completed orders show as green info inside the same window instead
  // of an alert. Scope follows the caller: expert → own orders only,
  // manager → own branches, admin → all, reception/accountant → own branch.
  app.get("/api/manufacturing/notifications", isAuthenticated, async (req: Req, res) => {
    const filters = deliveryAlertFilters(req);
    if (!filters) return res.status(403).json({ error: "غير مصرح" });

    const orders = await store.listOrders(filters);
    const today = deliveryAlertToday();
    const items = buildDeliveryAlertItems(orders, today);
    //  **الشارةُ للأحمر وحده** (طلبُ المالك ٢٠٢٦-١١-١٧): «متأخرة بدون عذر» — بتعريف `writtenHoldExcuse` الذي تقسم به الصفحة.
    //  فيذهب الرقمُ حين يكتمل الأمرُ أو يُلغى، أو يُكتب له عذر، أو يُؤجَّل موعدُه؛ وما يقترب موعدُه يبقى في الصفحة بلا عدد.
    //  والعددُ من القاعدة (§4.ii) — `countRedDeliveryAlerts` بمعنى `countsAsRedAlert` على هذه البنود حرفاً، يقرؤه الشريطُ بلا تحميل الأوامر كلِّها.
    const alertCount = await store.countRedDeliveryAlerts(filters, today);
    res.json({ alertCount, items });
  });

  // ---- patient-page summary card (authorized NON-expert users) ---------------
  app.get("/api/manufacturing/patient/:patientId/summary", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (isExpert(s)) return res.status(403).json({ error: "غير مصرح" }); // experts use the order page
    const patientId = parseInt(req.params.patientId);
    if (Number.isNaN(patientId)) return res.status(400).json({ error: "معرّف غير صالح" });
    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    // Branch scope for non-admins.
    if (!(await reachesPatient(s, patient))) return res.status(403).json({ error: "غير مصرح" });
    const canView = s.isAdmin || isManager(s) || s.permissions?.canViewPatients;
    if (!canView) return res.status(403).json({ error: "غير مصرح" });
    res.json(await store.getActiveOrderSummaryForPatient(patientId));
  });

  // ---- patient-page FULL manufacturing history (all orders over time) --------
  // Each returning visit that needed work is its own order with its own expert
  // and service type, so the patient page can show the whole story instead of
  // only the latest order.
  app.get("/api/manufacturing/patient/:patientId/orders", isAuthenticated, async (req: Req, res) => {
    const s = getSession(req);
    if (isExpert(s)) return res.status(403).json({ error: "غير مصرح" }); // experts use the order page
    const patientId = parseInt(req.params.patientId);
    if (Number.isNaN(patientId)) return res.status(400).json({ error: "معرّف غير صالح" });
    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
    if (!(await reachesPatient(s, patient))) return res.status(403).json({ error: "غير مصرح" });
    const canView = s.isAdmin || isManager(s) || s.permissions?.canViewPatients;
    if (!canView) return res.status(403).json({ error: "غير مصرح" });
    //  ══ **والمالُ خلف بوّابته لا خلف بوّابة الملفّ** ═══════════════════
    //  هذه النقطة محروسةٌ بـ`canViewPatients`، ومالُ الجهاز يحرسه
    //  `canViewPayments` في كلّ سطحٍ آخر. فيُقرَّر هنا ولا يُترَك للدالّة.
    const includeMoney = Boolean(s.isAdmin || s.permissions?.canViewPayments);
    res.json(await store.getAllOrdersForPatient(patientId, { includeMoney }));
  });
}

// ---- small helpers -----------------------------------------------------------

/** «تصنيعٌ كامل» أو «صيانة» — وغيرُهما يُهمَل (لا ترشيح) بدل أن يُفرغ القائمة. */
function purposeOrU(v: unknown): "initial_build" | "maintenance" | "followup" | undefined {
  return v === "initial_build" || v === "maintenance" || v === "followup" ? v : undefined;
}
function strOrU(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function boolOrU(v: unknown): boolean | undefined {
  if (v === "true" || v === true) return true;
  if (v === "false" || v === false) return false;
  return undefined;
}
async function audit(req: any, entityType: string, entityId: number, action: string, branchId: number, notes: string) {
  const s = (req.session as any)?.branchSession;
  await logAudit({
    entityType, entityId, action,
    userId: s?.userId ?? null, userName: s?.displayName ?? null, branchId,
    ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null, notes,
  });
}
