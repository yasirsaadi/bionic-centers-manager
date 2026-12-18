// **تحويلُ الاعتماد المتأخّر إلى مدير الفرع** (§4.jy — قرارُ المالك ٢٠٢٦-١٢-١٨).
//
// كلُّ طلبٍ ماليّ يخصّ فرعاً يبدأ عند المسؤول كما كان، فإن لم يُقرَّر خلال المهلة (الافتراضُ ٣٠ دقيقة) صار مديرُ ذلك الفرع يقرّره أيضاً،
// ويصله تنبيهٌ في الحال. والمسؤولُ يقرّر متى شاء، وأوّلُ مَن يقرّر يُغلق الطلب. وأجوبةُ المالك على الأسئلة الثلاثة:
//   ١- بلا سقفٍ ماليّ.  ٢- المهلةُ لا تتوقّف ليلاً — يتحوّل في أيّ ساعة.  ٣- بعد ٦٠ دقيقة من التحويل بلا قرار ⟵ تذكيرٌ للاثنين،
//   والطلبُ يبقى معلَّقاً ولا يُعتمد تلقائياً أبداً.
// ولا يعتمد أحدٌ طلبَه: مديرُ الفرع الذي قدّم الطلب لا يُحوَّل إليه. وحذفُ صفّ دفعةٍ يحمل جلساتٍ يبقى للمسؤول وحده (واقعةُ جهاد محمد، §4.jv).

/** أنواعُ الطلبات التي تتحوّل — كلُّها صفوفٌ بأعمدة `branch_id · status · requested_by · requested_at · decided_by`. */
export const ESCALATION_KINDS = ["fcr", "mcr", "reserve", "refund", "hospital"] as const;
export type EscalationKind = (typeof ESCALATION_KINDS)[number];

export const ESCALATION_TABLES: Record<EscalationKind, string> = {
  fcr: "financial_correction_requests",
  mcr: "money_correction_requests",
  reserve: "reserve_withdrawal_requests",
  refund: "patient_refund_requests",
  hospital: "hospital_ratio_deliveries",
};

export const ESCALATION_KIND_LABELS: Record<EscalationKind, string> = {
  fcr: "تصحيح دفعة أو تكلفة أو بيع",
  mcr: "تصحيح صرف أو سطر في الدفتر",
  reserve: "سحب من القاصات",
  refund: "استرجاع مبلغ لمريض",
  hospital: "تسليم لمستشفى العين",
};

export const isEscalationKind = (k: unknown): k is EscalationKind =>
  typeof k === "string" && (ESCALATION_KINDS as readonly string[]).includes(k);

/** بابا القرار القائمان لكلّ نوع — المديرُ يقرّر من البابين نفسَيهما بحرّاسهما وتدقيقهما. */
export function escalationDecisionPath(kind: EscalationKind, id: number, decision: "approve" | "reject"): string {
  switch (kind) {
    case "fcr": return `/api/admin/payment-corrections/${id}/${decision}`;
    case "mcr": return `/api/money-corrections/${id}/${decision}`;
    case "reserve": return `/api/reserve-withdrawals/${id}/${decision}`;
    case "refund": return `/api/patient-refunds/${id}/${decision}`;
    case "hospital": return `/api/hospital-ratio/deliveries/${id}/${decision}`;
  }
}

/** مفتاحُ الملاحظة في جسم الطلب — `decisionNote` للدفعات و`note` للباقي. */
export const escalationNoteKey = (kind: EscalationKind): "decisionNote" | "note" => (kind === "fcr" ? "decisionNote" : "note");

export const DEFAULT_ESCALATION_WAIT_MINUTES = 30;
export const ESCALATION_REMIND_AFTER_MINUTES = 60;
export const ESCALATION_WAIT_MIN = 5;
export const ESCALATION_WAIT_MAX = 24 * 60;
/** مفتاحُ `system_settings`. */
export const ESCALATION_SETTINGS_KEY = "approval_escalation";

export interface EscalationSettings {
  waitMinutes: number;
  /** الفروعُ المطفأة — وغيرُها مُشعَلٌ افتراضاً (والفرعُ الجديد مُشعَل). */
  disabledBranchIds: number[];
  /** لا يتحوّل طلبٌ قُدِّم قبل هذه اللحظة — يومُ تشغيل الميزة، فلا تُغرَق المدراءُ بطلباتٍ قديمة. */
  since: string | null;
}

export function normalizeEscalationSettings(raw: unknown): EscalationSettings {
  let o: any = raw;
  if (typeof raw === "string") {
    try { o = JSON.parse(raw); } catch { o = {}; }
  }
  if (!o || typeof o !== "object") o = {};
  const w = Math.floor(Number(o.waitMinutes));
  const waitMinutes = Number.isFinite(w) && w >= ESCALATION_WAIT_MIN && w <= ESCALATION_WAIT_MAX ? w : DEFAULT_ESCALATION_WAIT_MINUTES;
  const disabled = Array.isArray(o.disabledBranchIds)
    ? Array.from(new Set(o.disabledBranchIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))) as number[]
    : [];
  const since = typeof o.since === "string" && !Number.isNaN(Date.parse(o.since)) ? o.since : null;
  return { waitMinutes, disabledBranchIds: disabled.sort((a, b) => a - b), since };
}

export const escalationBranchEnabled = (s: EscalationSettings, branchId: number): boolean =>
  !s.disabledBranchIds.includes(Number(branchId));

/** نصُّ المهلة للمالك: «30 دقيقة» · «ساعة» · «ساعة و30 دقيقة». */
export function waitText(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const hours = h === 0 ? "" : h === 1 ? "ساعة" : h === 2 ? "ساعتين" : `${h} ساعات`;
  if (!hours) return `${m} دقيقة`;
  return m ? `${hours} و${m} دقيقة` : hours;
}
