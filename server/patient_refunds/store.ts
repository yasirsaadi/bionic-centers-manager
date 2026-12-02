// **طلبُ استرجاع مبلغٍ لمريض** (ترحيل ١٩١، §4.fz) — طبقةُ البيانات.
//
// الاعتمادُ يكتب **حركةً مستقلّة** بالكاتب الواحد للردّ (`recordRefundPaymentTx` — صفٌّ سالبٌ في `payments` بيوم الاعتماد وقيدُه المرآة)،
// والدفعةُ الأصلية لا تُمَسّ. وكلُّ ما يقرّر المالَ يُعاد قراءتُه **تحت القفل** لحظةَ الاعتماد: الملفُّ قائمٌ لا في السلّة، والحالةُ للمريض نفسِه،
// والمبلغُ لا يتجاوز صافي ما دُفع لها الآن. وقفلُ المريض هو قفلُ إغلاق الحالة نفسُه (`919`)، فلا يتسابق استرجاعان ولا استرجاعٌ وإغلاق.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { recordRefundPaymentTx } from "../accounting/refund_payment";
import { CLOSURE_PAYMENT_TAG, type ClosureServiceType } from "@shared/case_closure";
import { PATIENT_IN_TRASH_ERROR } from "@shared/patient_trash";
import {
  REFUND_CASE_LABELS, REFUND_EXCEEDS_ERROR, REFUND_SESSIONS_REQUIRED_ERROR, refundReasonLabel, physioRefundGuide, physioRefundErrors,
  physioGiftCut, physioRefundPrices, returnedSessionsLine, type ReturnedSessions, type PhysioRefundGuide,
} from "@shared/patient_refunds";
import {
  PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11, describePhysioPlan, physioPlanKeyForPayment, resolvePurchasedSessions, type PhysioPlanEntry,
} from "@shared/pricing";
import { physioSessionRows } from "@shared/physio_sheet_view";

export class RefundError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type Tx = { execute: (q: any) => Promise<any> };

async function rows<T = Record<string, any>>(ex: Tx, q: any): Promise<T[]> {
  const r = await ex.execute(q);
  return (r.rows ?? []) as T[];
}

export interface RequestRow {
  id: number; patientId: number; caseId: number; caseType: string; branchId: number; amount: number;
  reason: string; detail: string; netPaidAtRequest: number | null; status: string;
  requestedBy: number | null; requestedByName: string | null; requestedAt: string;
  decidedBy: number | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
  deductHospital: boolean | null; reduceCost: boolean | null; costBefore: number | null; costAfter: number | null;
  paymentId: number | null; sessionsReturned: ReturnedSessions[] | null;
  companionName: string | null; nationalId: string | null;
  patientName?: string | null; patientCode?: string | null; branchName?: string | null;
}

const SELECT_ROW = sql`
  SELECT r.id, r.patient_id AS "patientId", r.case_id AS "caseId", r.case_type AS "caseType", r.branch_id AS "branchId",
         r.amount, r.reason, r.detail, r.net_paid_at_request AS "netPaidAtRequest", r.status,
         r.requested_by AS "requestedBy", r.requested_by_name AS "requestedByName", r.requested_at AS "requestedAt",
         r.decided_by AS "decidedBy", r.decided_by_name AS "decidedByName", r.decided_at AS "decidedAt",
         r.decision_note AS "decisionNote", r.deduct_hospital AS "deductHospital", r.reduce_cost AS "reduceCost",
         r.cost_before AS "costBefore", r.cost_after AS "costAfter", r.payment_id AS "paymentId", r.sessions_returned AS "sessionsReturned",
         r.companion_name AS "companionName", r.national_id AS "nationalId",
         p.name AS "patientName", p.patient_code AS "patientCode", b.name AS "branchName"
    FROM patient_refund_requests r
    JOIN patients p ON p.id = r.patient_id
    LEFT JOIN branches b ON b.id = r.branch_id`;

/** صافي ما دُفع للحالة (والاسترجاعُ السابق سالبٌ فيه)، وما استُرجع منها قبلُ موجباً — كما يقرؤه إغلاقُ الحالة. */
export async function caseMoneyTx(ex: Tx, caseId: number): Promise<{ net: number; refunded: number }> {
  const [r] = await rows<{ net: number; refunded: number }>(ex, sql`
    SELECT COALESCE(SUM(amount), 0)::int AS net,
           COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0)::int AS refunded
      FROM payments WHERE case_id = ${caseId}`);
  return { net: Number(r?.net ?? 0), refunded: Number(r?.refunded ?? 0) };
}

/** مجموعُ المعلَّق على الحالة (عدا طلبٍ بعينه). */
async function pendingOnCaseTx(ex: Tx, caseId: number, exceptId?: number): Promise<number> {
  const [r] = await rows<{ t: number }>(ex, sql`
    SELECT COALESCE(SUM(amount), 0)::int AS t FROM patient_refund_requests
     WHERE case_id = ${caseId} AND status = 'pending' AND id <> ${exceptId ?? 0}`);
  return Number(r?.t ?? 0);
}

export interface PhysioSessionState {
  treatmentType: string; bought: number; done: number; remaining: number;
  /** معلَّقٌ في طلباتِ استرجاعٍ أخرى على الحالة. */
  pending: number;
  /** ما يجوز إرجاعُه الآن: الباقي غيرُ المحضور ناقصاً المعلَّق. */
  available: number;
  price: number | null;
  /** قيمةُ المحضور بالسعر الثابت بدفعات الشراء (§4.hs). */ doneValue?: number;
  /** جلساتٌ مُهداة معروفة من سطر «مجاني». */ freeKnown?: number;
  /** دفعاتُ الشراء الباقية بأسعارها، الأحدثُ أوّلاً (§4.hs التكملة). */ lots?: { n: number; price: number }[];
}

/**
 * **جلساتُ قسم العلاج الطبيعي لكلّ نوع** — بقاعدة ملفّ المريض نفسِها (`resolvePurchasedSessions` ثمّ `physioSessionRows`):
 * **دفعاتُ الحالة وحدها** — قاعدةُ المال نفسُها (`caseMoneyTx`) وبطاقةُ القسم (`paymentCountsOnCase`، §4.hh): كانت تقرأ «ما بلا حالة»
 * أيضاً فتُحسب جلساتُ دفعةٍ لا يدخل مالُها صافيَ الحالة، فيخرج سعرُ الجلسة (المالُ ÷ الجلسات) ناقصاً. وما بلا حالة «بلا قسم» يُعرض
 * وحده ويُنسب بتصحيحه. والزياراتُ (الجلساتُ المحضورة — حقيقةٌ سريرية) بقاعدة تبويب الزيارات كما كانت، بلا حلقة جهاز.
 * والمُرجَعُ سابقاً مطروحٌ بالقاعدة نفسِها.
 */
export async function physioSessionStateTx(ex: Tx, patientId: number, caseId: number, exceptRequestId?: number) {
  const [pt] = await rows<{ physio_plan: unknown; treatment_type: string | null; total_cost: number | null }>(ex, sql`
    SELECT physio_plan, treatment_type, total_cost FROM patients WHERE id = ${patientId}`);
  const [c] = await rows<{ cost: number | null }>(ex, sql`SELECT cost FROM patient_cases WHERE id = ${caseId}`);
  const pays = await rows<{ id: number; payment_treatment_type: string | null; session_count: number | null; is_free_sessions: boolean | null; returned_sessions: unknown;
    amount: number | null; day: string | null }>(ex, sql`
    SELECT id, payment_treatment_type, session_count, is_free_sessions, returned_sessions, amount,
           ((date + interval '3 hours')::date)::text AS day FROM payments
     WHERE patient_id = ${patientId} AND case_id = ${caseId} ORDER BY date, id`);
  const visits = await rows<{ treatment_type: string | null; details: string | null; notes: string | null }>(ex, sql`
    SELECT treatment_type, details, notes FROM visits
     WHERE patient_id = ${patientId} AND deleted_at IS NULL AND device_episode_id IS NULL
       AND (case_id = ${caseId} OR case_id IS NULL)`);
  //  **السعرُ الثابت بفترة الشراء** (§4.hs): أوّلُ دفعةٍ موجبة للقسم قبل تبدّل الأسعار ⟵ أسعارُ ما قبله.
  const [first] = await rows<{ day: string | null }>(ex, sql`
    SELECT MIN((date + interval '3 hours')::date)::text AS day FROM payments WHERE case_id = ${caseId} AND amount > 0`);
  const prices = physioRefundPrices(first?.day ?? null, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11);
  //  **دفعاتُ الشراء بأسعار أيّامها** (مراجعةُ §4.hs): ما اشتُري في تشرين الأول بخمسةٍ وعشرين وفي تشرين الثاني بخمسةٍ وثلاثين — المحضورُ يُقيَّم
  //  بالأقدم أوّلاً، وما زاد على الدفعات (خطّةٌ أو كلفة) بسعر القسم. وسطرٌ بنوعين معاً لا يُقسم فلا يُعدّ دفعة.
  const lots: Record<string, { n: number; price: number }[]> = {};
  const freeKnown: Record<string, number> = {};
  //  **ما أُرجع بكلّ استرجاعٍ معتمَد** من طلبه (مراجعةُ Codex على #836): الاعتمادُ يكتب المُرجَعَ على صفّ الدفعة حين تحكم الدفعاتُ وحدها،
  //  وعلى الخطّة حين تحكم الخطّةُ أو الكلفة — والطلبُ يحمله في الحالات كلِّها مربوطاً بدفعة الاسترجاع، فهو المصدرُ الواحد.
  const approvedReturns = await rows<{ payment_id: number; sessions_returned: unknown }>(ex, sql`
    SELECT payment_id, sessions_returned FROM patient_refund_requests
     WHERE case_id = ${caseId} AND status = 'approved' AND payment_id IS NOT NULL AND sessions_returned IS NOT NULL`);
  const returnedByPayment = new Map<number, unknown>(approvedReturns.map((r) => [Number(r.payment_id), r.sessions_returned]));
  for (const x of pays) {
    //  **المُرجَعُ سابقاً** (المدفوعُ منه بلا المُهدى الملغى) يخرج من أحدث دفعةٍ كانت قائمةً يومَ استرجاعه (مراجعةُ Codex على #835).
    const back0 = returnedByPayment.has(Number(x.id)) ? returnedByPayment.get(Number(x.id)) : x.returned_sessions;
    for (const e of (Array.isArray(back0) ? back0 : []) as ReturnedSessions[]) {
      let back = Math.max(0, (Number(e?.sessionCount) || 0) - (Number(e?.giftCut) || 0));
      //  **الهديةُ الملغاة لا تبقى هدية** (مراجعةُ Codex على #838): ما أُلغي من المُهدى مع استرجاعٍ سابق يخرج من سطور «مجاني» المعروفة.
      //  **والملغى يخرج ممّا كان مُهدىً يومَ الاسترجاع وحده** (مراجعةُ Codex على #839): الدفعاتُ هنا بترتيب تواريخها، فهديةٌ تُمنح بعده
      //  لا يأكلها إلغاءٌ سبقها — كان يُطرح من مجموع الهدايا آخراً، فهديةٌ جديدة تُقرأ مدفوعةً حتى «يُستنفد» إلغاءٌ قديم لهديةٍ مقدَّرة.
      if (e?.treatmentType) freeKnown[e.treatmentType] = Math.max(0, (freeKnown[e.treatmentType] ?? 0) - Math.max(0, Math.floor(Number(e?.giftCut) || 0)));
      const ls = e?.treatmentType ? lots[e.treatmentType] ?? [] : [];
      for (let i = ls.length - 1; i >= 0 && back > 0; i--) { const k = Math.min(back, ls[i].n); ls[i].n -= k; back -= k; }
    }
    const t = String(x.payment_treatment_type ?? "").trim();
    const n = Math.max(0, Math.floor(Number(x.session_count) || 0));
    if (!t || n <= 0) continue;
    if (x.is_free_sessions === true) { freeKnown[t] = (freeKnown[t] ?? 0) + n; continue; }
    if (Number(x.amount) <= 0) continue;
    const table = physioRefundPrices(x.day, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11);
    if (table[t] == null) continue;
    (lots[t] ??= []).push({ n, price: table[t] });
  }
  const plan = Array.isArray(pt?.physio_plan) ? (pt!.physio_plan as any[]) : null;
  const bought = resolvePurchasedSessions({
    plan, treatmentTypeText: pt?.treatment_type ?? null,
    caseCost: c ? Number(c.cost ?? 0) : Number(pt?.total_cost ?? 0),
    paymentSessions: pays.map((x) => ({
      treatmentType: x.payment_treatment_type, sessionCount: x.session_count, isFree: x.is_free_sessions === true,
      returned: Array.isArray(x.returned_sessions) ? (x.returned_sessions as any[]) : null,
    })),
  });
  const pendingRows = await rows<{ sessions_returned: unknown }>(ex, sql`
    SELECT sessions_returned FROM patient_refund_requests
     WHERE case_id = ${caseId} AND status = 'pending' AND id <> ${exceptRequestId ?? 0}`);
  const pendingBy: Record<string, number> = {};
  for (const r of pendingRows) {
    for (const x of (Array.isArray(r.sessions_returned) ? r.sessions_returned : []) as ReturnedSessions[]) {
      pendingBy[x.treatmentType] = (pendingBy[x.treatmentType] ?? 0) + (Number(x.sessionCount) || 0);
    }
  }
  const state: PhysioSessionState[] = physioSessionRows(bought.byType,
    visits.map((v) => ({ treatmentType: v.treatment_type, details: v.details, notes: v.notes })))
    .map((r) => {
      const remaining = Math.max(0, r.remaining);
      const pending = pendingBy[r.type] ?? 0;
      return { treatmentType: r.type, bought: r.bought, done: r.done, remaining, pending,
        available: Math.max(0, remaining - pending), price: prices[r.type] ?? null } as PhysioSessionState;
    });
  //  **نوعٌ بلا سعرٍ ثابت** («غير محدد» وما لا يُعرف) يأخذ أعلى سعرٍ ثابت بين أنواع القسم المشتراة، أو أدنى سعرٍ في الجدول —
  //  لا ما دفعه ÷ ما اشتراه (المشترى يضمّ الهدية فيُخفّض السعرَ ويفتح الاسترجاع).
  const pricedBought = state.filter((r) => r.price != null && r.price > 0 && r.bought > 0).map((r) => r.price as number);
  const tableMin = Math.min(...Object.values(prices).filter((v) => v > 0));
  for (const r of state) {
    if (r.price == null || r.price <= 0) r.price = pricedBought.length ? Math.max(...pricedBought) : (Number.isFinite(tableMin) ? tableMin : null);
    let d = Math.max(0, r.done);
    let v = 0;
    const left: { n: number; price: number }[] = [];
    for (const lot of lots[r.treatmentType] ?? []) {
      const k = Math.min(d, lot.n); v += k * lot.price; d -= k;
      if (lot.n - k > 0) left.push({ n: lot.n - k, price: lot.price });
    }
    r.doneValue = v + d * (r.price ?? 0);
    r.freeKnown = freeKnown[r.treatmentType] ?? 0;
    //  **الباقي بسعر دفعاته غير المستهلكة** (مراجعتا Codex على #834 و#835): من اشترى عشراً بـ٢٥ ألفاً وعشراً بـ٣٥ وحضر ثماني عشرة
    //  فالجلستان الباقيتان من دفعة ٣٥ — لا بسعر أوّل دفعة ولا بمتوسّطٍ مقرَّب. المُرجَعُ سابقاً خرج من دفعاته أعلاه، والمحضورُ من الأقدم، وما بقي يُعطى دفعاتٍ بأسعارها الأحدثُ أوّلاً؛ وما زاد على الدفعات (هديةٌ أو خطّة) بسعر القسم كما كان.
    r.lots = left.reverse();
  }
  return { state, hasPlan: bought.source === "plan", source: bought.source };
}

/**
 * **فحصُ الاسترجاع في قسم العلاج الطبيعي — منعٌ لا تنبيه** (قرارُ المالك ٢٠٢٦-١٢-٠٢، §4.hs): لقسم العلاج الطبيعي مصفوفةٌ إلزامية
 * (والفارغةُ «لا جلسات»)، ولغيره لا شيء. وكلُّ نوعٍ من أنواع الحالة، **والمبلغُ لا يتجاوز صافي ما دفعه ناقصاً قيمةَ ما حضره بالسعر الثابت**،
 * والجلساتُ لا تتجاوز الباقي ولا تتجاوز قيمتُها الحدّ — وإلّا ٤٠٩ بأسبابه.
 * عند الطلب يُطرح المعلَّقُ في طلباتٍ أخرى (مالاً وجلسات)؛ وعند الاعتماد لا (`atApproval`): كلُّ اعتمادٍ يُنقص الصافيَ فيُفحص الذي بعده عليه.
 */
export async function checkReturnedSessionsTx(ex: Tx, p: {
  patientId: number; caseId: number; caseType: string; list: ReturnedSessions[] | null; exceptRequestId?: number;
  amount: number; net: number; pendingMoney: number; atApproval?: boolean;
  /** كلفةُ القسم — ما فوقها دفعٌ زائد يُسترجع بلا جلسات. */ caseCost: number | null;
}): Promise<{ list: ReturnedSessions[] | null; hasPlan: boolean; source: string; state: PhysioSessionState[]; guide: PhysioRefundGuide | null }> {
  if (p.caseType !== "physiotherapy") {
    if (p.list && p.list.length) throw new RefundError(400, "الجلساتُ تُرجَع مع قسم العلاج الطبيعي وحده");
    return { list: null, hasPlan: false, source: "none", state: [], guide: null };
  }
  if (!p.list) throw new RefundError(400, REFUND_SESSIONS_REQUIRED_ERROR);
  const { state, hasPlan, source } = await physioSessionStateTx(ex, p.patientId, p.caseId, p.exceptRequestId);
  for (const x of p.list) {
    if (!state.some((r) => r.treatmentType === x.treatmentType)) {
      throw new RefundError(409, `لا جلساتِ «${x.treatmentType}» في هذا القسم — لم يتغيّر شيء`);
    }
  }
  const rowsNow = p.atApproval ? state.map((r) => ({ ...r, pending: 0, available: r.remaining })) : state;
  const guide = physioRefundGuide(p.net, rowsNow, p.atApproval ? 0 : p.pendingMoney, p.caseCost);
  const errors = physioRefundErrors(p.amount, p.list, rowsNow, guide);
  if (errors.length) throw new RefundError(409, errors.join(" — ") + " — لم يتغيّر شيء");
  return { list: p.list, hasPlan, source, state: rowsNow, guide };
}

/**
 * **إنقاصُ الخطّة لصاحبها** — بقاعدة `adjustPhysioPlanForGift` (المفتاحُ والقفلُ والنصّ)، **إلّا أنّ الخطّة لا تُفرَّغ**:
 * ما يبلغ الصفرَ كلُّه يبقى مُعلَّماً `depleted` فيبقى العدّادُ على الخطّة لا على الكلفة والدفعات (مراجعةُ Codex).
 */
async function returnFromPlanTx(tx: Tx, patientId: number, list: ReturnedSessions[]) {
  const [row] = await rows<{ physio_plan: unknown }>(tx, sql`SELECT physio_plan FROM patients WHERE id = ${patientId} FOR UPDATE`);
  const current = Array.isArray(row?.physio_plan) ? (row!.physio_plan as PhysioPlanEntry[]) : [];
  const byType: Record<string, number> = {};
  for (const e of current) {
    const t = String(e?.treatmentType ?? "").trim();
    if (t) byType[t] = (byType[t] ?? 0) + Math.max(0, Math.floor(Number(e?.sessionCount) || 0));
  }
  await writePlanTx(tx, patientId, minusReturned(byType, list));
}

function minusReturned(byType: Record<string, number>, list: ReturnedSessions[]): Record<string, number> {
  const out = { ...byType };
  for (const x of list) {
    const key = physioPlanKeyForPayment(x.treatmentType, 1) ?? x.treatmentType;
    out[key] = Math.max(0, (out[key] ?? 0) - x.sessionCount);
  }
  return out;
}

/**
 * **عدّادٌ مشتقٌّ من الكلفة يُجمَّد خطّةً عند الاسترجاع** (مراجعةُ Codex الثانية — كسابقة ترحيل ١٨٨): الاشتقاقُ من الكلفة هشّ،
 * وتخفيضُ الكلفة مع الاسترجاع يُسقطه (٣٤٠ ألفاً لا تُقسم على ٣٥ ألفاً فيرجع العدّادُ إلى جلستي الأقساط). فيُكتب «قبل − المُرجَع»
 * خطّةً حاكمة، والهدايا المحسوبة فيه تُوسَم `plan_credited` كما وسمها ١٨٨ — فحذفُها لاحقاً يُنقص الخطّة.
 */
async function freezeCostPlanTx(tx: Tx, patientId: number, caseId: number, before: PhysioSessionState[], list: ReturnedSessions[]) {
  await rows(tx, sql`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`);
  const byType: Record<string, number> = {};
  for (const r of before) if (r.bought > 0) byType[r.treatmentType] = r.bought;
  await writePlanTx(tx, patientId, minusReturned(byType, list));
  await tx.execute(sql`
    UPDATE payments SET plan_credited = true
     WHERE patient_id = ${patientId} AND case_id = ${caseId}
       AND COALESCE(is_free_sessions, false) AND session_count > 0 AND COALESCE(payment_treatment_type, '') <> 'استشارة طبية'`);
}

async function writePlanTx(tx: Tx, patientId: number, byType: Record<string, number>) {
  const live = Object.keys(byType).filter((t) => byType[t] > 0).map((t) => ({ treatmentType: t, sessionCount: byType[t] }));
  const next: PhysioPlanEntry[] = live.length > 0 ? live
    : Object.keys(byType).map((t) => ({ treatmentType: t, sessionCount: 0, depleted: true }));
  await tx.execute(sql`UPDATE patients SET physio_plan = ${JSON.stringify(next)}::jsonb,
                              treatment_type = COALESCE(NULLIF(${describePhysioPlan(next)}, ''), treatment_type)
                        WHERE id = ${patientId}`);
}

/** قفلُ المريض — قفلُ إغلاق الحالة نفسُه — والملفُّ قائمٌ لا في السلّة. */
async function lockPatientTx(tx: Tx, patientId: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${patientId})`);
  const [p] = await rows<{ id: number; deleted_at: string | null; name: string | null }>(tx, sql`
    SELECT id, deleted_at, name FROM patients WHERE id = ${patientId} FOR UPDATE`);
  if (!p) throw new RefundError(404, "المريض غير موجود");
  if (p.deleted_at) throw new RefundError(409, PATIENT_IN_TRASH_ERROR);
  return p;
}

async function caseOfPatientTx(tx: Tx, patientId: number, caseId: number) {
  const [c] = await rows<{ id: number; case_type: string; cost: number | null }>(tx, sql`
    SELECT id, case_type, cost FROM patient_cases WHERE id = ${caseId} AND patient_id = ${patientId} FOR UPDATE`);
  if (!c) throw new RefundError(409, "الحالة لم تعد في ملفّ هذا المريض — لم يتغيّر شيء");
  return c;
}

/** ما يُعرض في نافذة الطلب: كلُّ حالةٍ للمريض بكلفتها وصافي ما دُفع لها وما استُرجع والمعلَّق والمتاح. */
export async function refundOptions(patientId: number) {
  const cases = await rows<{ id: number; case_type: string; cost: number | null }>(db as any, sql`
    SELECT id, case_type, cost FROM patient_cases WHERE patient_id = ${patientId} ORDER BY id`);
  const out = [];
  for (const c of cases) {
    const m = await caseMoneyTx(db as any, c.id);
    const pending = await pendingOnCaseTx(db as any, c.id);
    const physioState = c.case_type === "physiotherapy" ? await physioSessionStateTx(db as any, patientId, c.id) : null;
    out.push({
      caseId: c.id, caseType: c.case_type, label: REFUND_CASE_LABELS[c.case_type] ?? c.case_type,
      cost: Number(c.cost ?? 0), netPaid: m.net, refundedBefore: m.refunded, pending,
      available: Math.max(0, m.net - pending),
      sessions: physioState ? physioState.state : null,
    });
    const last = out[out.length - 1];
    //  **ما يجوز استرجاعُه** (§4.hs): صافي ما دفعه − ما حضره بالسعر الثابت − المعلَّق — والنافذةُ تمنع ما فوقه.
    (last as any).physioGuide = last.sessions ? physioRefundGuide(m.net, last.sessions, pending, Number(c.cost ?? 0)) : null;
  }
  return out;
}

/** أوّلُ دفعةٍ موجبةٍ للحالة في يوم بغداد — لاقتراح «أيُخصم من نسبة المستشفى»: ما دُفع قبل بداية المربّع لم تُعزل نسبتُه فيه. */
export async function caseHasPaymentSince(caseId: number, day: string): Promise<boolean> {
  const [r] = await rows<{ n: number }>(db as any, sql`
    SELECT COUNT(*)::int AS n FROM payments
     WHERE case_id = ${caseId} AND amount > 0 AND (date + interval '3 hours')::date >= ${day}::date`);
  return Number(r?.n ?? 0) > 0;
}

export async function create(p: {
  patientId: number; caseId: number; branchId: number; amount: number; reason: string; detail: string;
  userId: number | null; userName: string | null;
  /** لقسم العلاج الطبيعي: الجلساتُ المُرجَعة لكلّ نوع (`parseReturnedSessions`) — وإلّا `null`. */
  sessionsReturned: ReturnedSessions[] | null;
  /** «استمارة استرداد مبلغ» (ترحيل ١٩٥) — غيرُ إلزاميَّين. */
  companionName?: string | null; nationalId?: string | null;
}, after: (tx: Tx, row: RequestRow, money: { net: number; refunded: number; pending: number; caseType: string }) => Promise<void>,
  /** للمسؤول: الاعتمادُ في المعاملة نفسِها — فشلُه يُسقط الطلبَ معه. */
  andThen?: (tx: Tx, row: RequestRow) => Promise<RequestRow>): Promise<RequestRow> {
  return await db.transaction(async (tx: any) => {
    await lockPatientTx(tx, p.patientId);
    const c = await caseOfPatientTx(tx, p.patientId, p.caseId);
    const m = await caseMoneyTx(tx, p.caseId);
    const pending = await pendingOnCaseTx(tx, p.caseId);
    if (m.net <= 0) throw new RefundError(409, "لا مبلغَ مدفوعاً لهذه الحالة يُسترجع منه");
    if (p.amount > m.net - pending) {
      throw new RefundError(409, pending > 0
        ? `${REFUND_EXCEEDS_ERROR} بعد المعلَّق عليها — المتاح الآن ${(m.net - pending).toLocaleString("en-US")}`
        : REFUND_EXCEEDS_ERROR);
    }
    //  المكرّرُ وحده يُردّ: الطالبُ نفسُه والحالةُ والمبلغُ والتفصيلُ نفسُها معلَّقةٌ قبلُ — ضغطتان على «إرسال».
    const [dup] = await rows<{ id: number }>(tx, sql`
      SELECT id FROM patient_refund_requests
       WHERE case_id = ${p.caseId} AND status = 'pending' AND amount = ${p.amount} AND detail = ${p.detail}
         AND requested_by IS NOT DISTINCT FROM ${p.userId}`);
    if (dup) throw new RefundError(409, `طلبٌ بالمبلغ والتفصيل نفسيهما معلَّقٌ قبلُ (رقم ${dup.id}) — بانتظار المسؤول`);
    const sessions = await checkReturnedSessionsTx(tx, { patientId: p.patientId, caseId: p.caseId, caseType: c.case_type, list: p.sessionsReturned,
      amount: p.amount, net: m.net, pendingMoney: pending, caseCost: c.cost == null ? null : Number(c.cost) });
    const [ins] = await rows<{ id: number }>(tx, sql`
      INSERT INTO patient_refund_requests
        (patient_id, case_id, case_type, branch_id, amount, reason, detail, net_paid_at_request, requested_by, requested_by_name,
         sessions_returned, companion_name, national_id)
      VALUES (${p.patientId}, ${p.caseId}, ${c.case_type}, ${p.branchId}, ${p.amount}, ${p.reason}, ${p.detail}, ${m.net},
              ${p.userId}, ${p.userName}, ${sessions.list === null ? null : JSON.stringify(sessions.list)}::jsonb,
              ${p.companionName ?? null}, ${p.nationalId ?? null})
      RETURNING id`);
    const row = (await rows<RequestRow>(tx, sql`${SELECT_ROW} WHERE r.id = ${ins.id}`))[0];
    await after(tx, row, { ...m, pending, caseType: c.case_type });
    return andThen ? await andThen(tx, row) : row;
  });
}

export async function getRequest(id: number): Promise<RequestRow | null> {
  return (await rows<RequestRow>(db as any, sql`${SELECT_ROW} WHERE r.id = ${id}`))[0] ?? null;
}

export async function listRequests(p: {
  status?: string | null; branchId?: number | null; requestedBy?: number | null; patientId?: number | null; limit?: number;
}): Promise<RequestRow[]> {
  return await rows<RequestRow>(db as any, sql`${SELECT_ROW}
    WHERE (${p.status ?? null}::text IS NULL OR r.status = ${p.status ?? null})
      AND (${p.branchId ?? null}::int IS NULL OR r.branch_id = ${p.branchId ?? null})
      AND (${p.requestedBy ?? null}::int IS NULL OR r.requested_by = ${p.requestedBy ?? null})
      AND (${p.patientId ?? null}::int IS NULL OR r.patient_id = ${p.patientId ?? null})
    ORDER BY r.requested_at DESC, r.id DESC
    LIMIT ${Math.min(Math.max(p.limit ?? 200, 1), 500)}`);
}

export async function pendingCount(): Promise<number> {
  const [r] = await rows<{ n: number }>(db as any, sql`SELECT COUNT(*)::int AS n FROM patient_refund_requests WHERE status = 'pending'`);
  return Number(r?.n ?? 0);
}

/** طلبٌ لم يُحسم بعد على الحالة نفسِها — للبطاقة: «طلباتٌ أخرى معلَّقة». */
export async function otherPendingOnCase(caseId: number, exceptId: number) {
  const [r] = await rows<{ n: number; t: number }>(db as any, sql`
    SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::int AS t FROM patient_refund_requests
     WHERE case_id = ${caseId} AND status = 'pending' AND id <> ${exceptId}`);
  return { count: Number(r?.n ?? 0), amount: Number(r?.t ?? 0) };
}

/**
 * **الاعتماد** — في معاملةٍ واحدة: يُحجَز الطلب (ضغطتان ⟵ واحدة تنجح)، ثمّ يُقفَل المريض ويُعاد فحصُ كلِّ ما يقرّر المال،
 * ثمّ — إن اختار المسؤول — تنقص كلفةُ الحالة بالمبلغ (بقيدٍ في دفتر الكلف كقلم الكلفة)، ثمّ تُكتب دفعةُ الاسترجاع بقيدها.
 * وأيُّ فشلٍ يُسقط كلَّ شيء فيبقى الطلبُ معلَّقاً كأن شيئاً لم يقع.
 */
export interface ApproveInput {
  userId: number | null; userName: string | null; note: string | null;
  deductHospital: boolean | null; reduceCost: boolean;
  /** حارسُ متابعة البيع الحيّة قبل تخفيض كلفة جهاز — يُمرَّر من النقطة (قراءةٌ بلا قفل، كقلم الكلفة). */
  hasActiveFollowup: (patientId: number, caseType: string) => Promise<boolean>;
}
type AfterApprove = (tx: Tx, row: RequestRow, done: { paymentId: number; journalPosted: boolean }) => Promise<void>;

/** ما يُفحص قبل معاملة الاعتماد — متابعةُ بيعٍ حيّة تمنع تخفيضَ كلفة الجهاز (كقلم الكلفة). */
export async function approvePrecheck(p: { patientId: number; caseType: string; reduceCost: boolean;
  hasActiveFollowup: ApproveInput["hasActiveFollowup"] }) {
  if (p.reduceCost && (p.caseType === "prosthetic" || p.caseType === "medical_support")
    && await p.hasActiveFollowup(p.patientId, p.caseType)) {
    throw new RefundError(409, "لهذا القسم جهازٌ ينتظر قرار البيع — احسمه أوّلاً، أو اعتمد الاسترجاع بلا تخفيض الكلفة");
  }
}

export async function approve(id: number, p: ApproveInput, after: AfterApprove): Promise<RequestRow> {
  const cur = await getRequest(id);
  if (!cur) throw new RefundError(404, "الطلب غير موجود");
  if (cur.status !== "pending") throw new RefundError(409, "حُسم هذا الطلبُ قبلُ");
  await approvePrecheck({ patientId: cur.patientId, caseType: cur.caseType, reduceCost: p.reduceCost, hasActiveFollowup: p.hasActiveFollowup });
  return await db.transaction(async (tx: any) => approveTx(tx, id, p, after));
}

/**
 * **كتابةُ الاعتماد في معاملةٍ قائمة** — من نقطة الاعتماد، ومن استرجاع المسؤول المباشر داخل معاملة إنشاء الطلب نفسِها
 * (فلا يبقى طلبٌ معلَّقٌ يتيم إن فشل الاعتماد — مراجعةُ ٢٠٢٦-١١-٠٦).
 */
export async function approveTx(tx: Tx, id: number, p: ApproveInput, after: AfterApprove): Promise<RequestRow> {
  const claimed = await rows<{ id: number }>(tx, sql`
    UPDATE patient_refund_requests SET status = 'approved', decided_by = ${p.userId}, decided_by_name = ${p.userName},
           decided_at = now(), decision_note = ${p.note}
     WHERE id = ${id} AND status = 'pending' RETURNING id`);
  if (!claimed.length) throw new RefundError(409, "حُسم هذا الطلبُ قبلُ");
  const cur = (await rows<RequestRow>(tx, sql`${SELECT_ROW} WHERE r.id = ${id}`))[0];
  await lockPatientTx(tx, cur.patientId);
  const c = await caseOfPatientTx(tx, cur.patientId, cur.caseId);
  const m = await caseMoneyTx(tx, cur.caseId);
  if (cur.amount > m.net) {
    throw new RefundError(409, `${REFUND_EXCEEDS_ERROR} الآن (${m.net.toLocaleString("en-US")}) — لم يتغيّر شيء`);
  }
  //  **خطّةُ أقساطٍ نشطة على الحالة** (مراجعةُ ٢٠٢٦-١١-٠٦): الدفعةُ السالبة تُنقص «ما دُفع نحوها» فتُظهر أقساطاً متأخّرة لا يستحقّها المريض —
  //  فلا استرجاعَ قبل أن تُعدَّل الخطّةُ أو تُلغى من صفحة «الأقساط».
  const [plan] = await rows<{ id: number }>(tx, sql`
    SELECT id FROM installment_plans WHERE case_id = ${cur.caseId} AND status = 'active' LIMIT 1`);
  if (plan) {
    throw new RefundError(409, "لهذه الحالة خطّةُ أقساطٍ نشطة — عدّلها أو ألغِها من «الأقساط» أوّلاً، ثمّ اعتمد الاسترجاع");
  }
  //  **الجلساتُ المُرجَعة تُعاد فحصاً تحت القفل** — زيارةٌ سُجّلت بعد الطلب تُنقص ما يجوز استرجاعُه، فيُردّ الاعتمادُ (§4.hs).
  const sessions = await checkReturnedSessionsTx(tx, {
    patientId: cur.patientId, caseId: cur.caseId, caseType: c.case_type,
    list: c.case_type === "physiotherapy" ? (cur.sessionsReturned ?? []) : null, exceptRequestId: cur.id,
    amount: cur.amount, net: m.net, pendingMoney: 0, atApproval: true, caseCost: c.cost == null ? null : Number(c.cost),
  });
  let costBefore: number | null = null;
  let costAfter: number | null = null;
  if (p.reduceCost) {
    //  فرعُ القسم لا فرعُ التسجيل (§4.gq) — دينُ القسم هناك؛ وبلا فرعٍ للحالة ⟵ فرعُ التسجيل كما كان.
    const [pt] = await rows<{ branch_id: number }>(tx, sql`
      SELECT COALESCE(pc.branch_id, p.branch_id) AS branch_id
        FROM patients p LEFT JOIN patient_cases pc ON pc.id = ${cur.caseId} AND pc.patient_id = p.id
       WHERE p.id = ${cur.patientId}`);
    costBefore = Number(c.cost ?? 0);
    costAfter = Math.max(0, costBefore - cur.amount);
    const delta = costAfter - costBefore;
    if (delta !== 0) {
      await tx.execute(sql`UPDATE patient_cases SET cost = ${costAfter}, cost_source = 'manual', updated_at = now()
                            WHERE id = ${cur.caseId} AND patient_id = ${cur.patientId}`);
      await tx.execute(sql`UPDATE patients SET total_cost = COALESCE(total_cost, 0) + ${delta} WHERE id = ${cur.patientId}`);
      await tx.execute(sql`
        INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, notes)
        VALUES (${cur.patientId}, ${Number(pt?.branch_id ?? cur.branchId)}, ${delta}, 'refund_cost_reduction', ${cur.caseId},
                ${`تخفيض كلفة الحالة مع الاسترجاع — سند ${cur.id}`})`);
    }
  }
  //  **والهديةُ تُلغى مع الاسترجاع** (§4.hs): حين تُرجَع جلساتٌ يبقى للمريض من كلّ أنواع القسم ما يغطّيه الصافي بعد الاسترجاع بالسعر الثابت
  //  (والدَّينُ قبله لمن اشترى بالدَّين) — والزائدُ جلساتٌ مُهداة تُطرح معه. والدفعُ الزائد بلا جلساتٍ لا يمسّ العدّاد.
  const applied = sessions.guide
    ? physioGiftCut(sessions.state, sessions.list, (m.net - cur.amount) - sessions.guide.consumedValue + Math.max(0, Number(c.cost ?? 0) - m.net), sessions.guide)
    : [];
  const service = c.case_type as ClosureServiceType;
  const written = await recordRefundPaymentTx(tx, {
    patientId: cur.patientId, branchId: cur.branchId, caseId: cur.caseId, amount: cur.amount,
    paymentTreatmentType: CLOSURE_PAYMENT_TAG[service] ?? null,
    //  «سند ن — السبب: التفصيل» — والدفترُ يكتب قبلها «استرجاع: الاسم»، وجدولُ الدفعات يسمها «استرجاع» بالأحمر.
    notes: `سند ${cur.id} — ${refundReasonLabel(cur.reason)}: ${cur.detail}`
      + (applied.length ? ` — أُرجع ${returnedSessionsLine(applied)}` : ""),
    actorUserId: p.userId,
  });
  //  **والعدّادُ ينقص بما أُرجع** بحسب مصدره: الخطّةُ تُنقَص (والعدّادُ يقرؤها وحدها فلا يُطرح مرّتين)، والمشتقُّ من الكلفة يُجمَّد
  //  خطّةً بـ«قبل − المُرجَع» (فلا يُسقطه تخفيضُ الكلفة ولا يُطرح فوقه)، والدفعاتُ يُكتب على صفّ الاسترجاع فيطرحه `resolvePurchasedSessions`.
  //  **وما يُطرح هو `applied`**: المطلوبُ والهديةُ الملغاة معاً (§4.hs).
  if (applied.length) {
    if (sessions.hasPlan) {
      await returnFromPlanTx(tx, cur.patientId, applied);
    } else if (sessions.source === "cost") {
      await freezeCostPlanTx(tx, cur.patientId, cur.caseId, sessions.state, applied);
    } else {
      //  من الدفعات: الكلفةُ لا تمسّها، فيُكتب العددُ كاملاً على صفّ الاسترجاع ويطرحه العدّاد.
      await tx.execute(sql`UPDATE payments SET returned_sessions = ${JSON.stringify(applied)}::jsonb WHERE id = ${written.paymentId}`);
    }
  }
  //  **والطلبُ يحمل ما نقص من العدّاد** — المطلوبُ والهديةُ الملغاة منفصلةً (`giftCut`)، فالاستمارةُ والبطاقةُ تقولانهما.
  const appliedJson = sessions.list === null ? null : JSON.stringify(applied);
  await tx.execute(sql`
    UPDATE patient_refund_requests SET payment_id = ${written.paymentId}, deduct_hospital = ${p.deductHospital},
           reduce_cost = ${p.reduceCost}, cost_before = ${costBefore}, cost_after = ${costAfter},
           sessions_returned = COALESCE(${appliedJson}::jsonb, sessions_returned)
     WHERE id = ${id}`);
  const row = (await rows<RequestRow>(tx, sql`${SELECT_ROW} WHERE r.id = ${id}`))[0];
  await after(tx, row, { paymentId: written.paymentId, journalPosted: written.journalPosted });
  return row;
}

export async function reject(id: number, p: { userId: number | null; userName: string | null; note: string },
  after: (tx: Tx, row: RequestRow) => Promise<void>): Promise<RequestRow> {
  return await db.transaction(async (tx: any) => {
    const claimed = await rows<{ id: number }>(tx, sql`
      UPDATE patient_refund_requests SET status = 'rejected', decided_by = ${p.userId}, decided_by_name = ${p.userName},
             decided_at = now(), decision_note = ${p.note}
       WHERE id = ${id} AND status = 'pending' RETURNING id`);
    if (!claimed.length) {
      const cur = await getRequest(id);
      throw new RefundError(cur ? 409 : 404, cur ? "حُسم هذا الطلبُ قبلُ" : "الطلب غير موجود");
    }
    const row = (await rows<RequestRow>(tx, sql`${SELECT_ROW} WHERE r.id = ${id}`))[0];
    await after(tx, row);
    return row;
  });
}
