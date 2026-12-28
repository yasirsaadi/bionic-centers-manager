// **إشارةُ التحديث الحيّ بالموضوع** (§4.ij — ٢٠٢٦-١٢-٠٣). جدولٌ واحد يقرؤه الخادمُ والواجهةُ والاختبار.
//
// كانت كلُّ كتابةٍ ناجحة إشارةً واحدة «تغيّر شيء» لكلّ صفحةٍ مفتوحة في الفروع كلِّها، وكلُّ صفحةٍ تُعيد جلبَ **كلِّ** ما تعرضه.
// فصارت الإشارةُ تحمل **مواضيعَ** (`topics`): الخادمُ يقول أيَّ مواضيع قد تمسّها الكتابة — **إغلاقاً** لا موضعَها وحده
// (الدفعةُ تمسّ ملفَّ المريض والمال والتقارير والعلاجَ الطبيعيّ والتصنيع…) — والواجهةُ تُعيد جلبَ ما يقع تحتها وحده.
//
// **وثلاثُ قواعد أمانٍ لا تُكسر**:
//   ١. كتابةٌ **لا قاعدةَ لها** ⟵ `"*"` (كلُّ شيء) — نقطةٌ جديدة لا تتوقّف عن تحديث غيرها بصمت (والحارسُ في `test:live-updates`
//      يُفشل الحزمةَ حتى تُقرَّر قاعدتُها).
//   ٢. **مفتاحُ قراءةٍ لا موضوعَ له** يُعاد مع **كلّ** إشارة — نسيانُ ربطه يكلّف طلباً زائداً لا شاشةً بائتة.
//   ٣. **«دائماً»**: الشاراتُ وحسابُ المستخدم تُعاد مع كلّ إشارة؛ و**«أبداً»** ما له إشارتُه الخاصّة (التحيّةُ والصندوقُ والترتيبُ والطقس).

export const LIVE_ALL = "*";

export const LIVE_TOPICS = [
  "patients", "money", "medical", "manufacturing", "physio", "appointments", "reports", "sessions", "surveys",
  "ai", "training", "admin",
] as const;
export type LiveTopic = (typeof LIVE_TOPICS)[number];

/**
 * **إغلاقُ كتابةٍ تمسّ مريضاً أو مالَه** — ملفُّه وأقسامُه وشاراتُه، والمالُ والتقارير و«الوارد المباشر»، والمعايناتُ والتصنيعُ والعلاجُ الطبيعيّ،
 * والمواعيدُ وعدّاداتُ الجلسات والاستبيانات. (ما يبقى خارجَه: المساعدُ والتدريبُ وإعداداتُ المسؤول.)
 */
export const PATIENT_CLOSURE: readonly LiveTopic[] = [
  "patients", "money", "medical", "manufacturing", "physio", "appointments", "reports", "sessions", "surveys",
];
const MONEY: readonly LiveTopic[] = ["money", "reports"];

/**
 * **مواضيعُ مربوطةٌ بمريض** — كتابةٌ فيها لا يُعرف مريضُها ⟵ تصل الفروعَ كلَّها (`server/live/scope.ts`)، فملفٌّ مُتاحٌ لفرعٍ آخر لا يبقى بائتاً فيه.
 * وما سواها (المالُ والتقاريرُ والجلساتُ والمساعدُ والتدريب) يصل فروعَ الكاتب.
 */
export const PATIENT_SCOPED_TOPICS: ReadonlySet<string> = new Set(["patients", "medical", "manufacturing", "physio", "appointments", "surveys"]);

export interface LiveWriteRule { id: string; re: RegExp; topics: readonly string[] }

/** قواعدُ الكتابة — **أوّلُ ما يطابق يحكم**، فالأخصُّ قبل الأعمّ. `"*"` هنا قرارٌ مكتوب لا سقوط. */
export const LIVE_WRITE_RULES: readonly LiveWriteRule[] = [
  //  ── تغيّر الصلاحياتِ والفروعَ وأسماءها في كلّ شاشة (نادرة) ⟵ كلُّ شيءٍ لكلّ أحد.
  { id: "admin-scope", re: /^\/api\/admin\/(users|branches|settings|staff-notifications|greeting)(\/|$)/, topics: [LIVE_ALL] },
  //  §4.kk — الاعتمادُ ينفّذ أيَّ أمرٍ من قائمته (دمجٌ، حذفُ ملفّ، دفترُ القاصة) — كلُّ شيء.
  { id: "supervisor-requests", re: /^\/api\/supervisor-requests\//, topics: [LIVE_ALL] },
  { id: "admin-reversal", re: /^\/api\/admin\/operation-reversal\/execute$/, topics: [LIVE_ALL] },
  { id: "admin-merge", re: /^\/api\/admin\/patients\/merge$/, topics: [LIVE_ALL] },
  { id: "admin-targets", re: /^\/api\/admin\/performance-targets$/, topics: ["reports", "admin"] },
  { id: "admin-backup", re: /^\/api\/admin\/send-backup$/, topics: ["admin"] },
  //  §4.jm — تجربةُ واتساب المرضى تختم وقتَها فتتبدّل لوحةُ الإعدادات وعلامةُ «لم يُفعّل» في الملفّ.
  { id: "admin-patient-whatsapp", re: /^\/api\/admin\/patient-whatsapp\/test-send$/, topics: ["admin"] },
  //  §4.il — زينةُ المواسم ورسائلُ المالك للمرضى: لوحةُ المسؤول وحدها (والزينةُ تُقرأ عند فتح الصفحة التالي).
  { id: "admin-seasonal", re: /^\/api\/admin\/seasonal-decor$/, topics: ["admin"] },
  { id: "admin-patient-broadcasts", re: /^\/api\/admin\/patient-broadcasts$/, topics: ["admin"] },
  { id: "admin-payment-corrections", re: /^\/api\/admin\/payment-corrections\//, topics: PATIENT_CLOSURE },
  //  ── ويب هوك تلغرام: الموظّفُ يربط حسابَه (صفحةُ التنبيهات)، والمريضُ يربط ملفَّه.
  { id: "tg-staff", re: /^\/api\/integrations\/telegram\/staff\/webhook$/, topics: ["admin"] },
  { id: "tg-patient", re: /^\/api\/integrations\/telegram\/patient\/webhook$/, topics: ["patients"] },
  //  ── مكتبةُ العلاج الطبيعي (التمارين والبروتوكولات وتوفّرُ الأجهزة) — تُقرأ في الخطط وصفحاتها.
  { id: "physio-library", re: /^\/api\/physio\/(exercises|protocols|devices)(\/|$)/, topics: ["physio", "patients"] },
  { id: "physio-ai-cost", re: /^\/api\/physio\/ai-cost\//, topics: ["physio"] },
  //  ── الخطط والجلسات (تكتب زيارة) والمعاينةُ ووكيلُها — إغلاقُ المريض.
  { id: "physio", re: /^\/api\/physio\//, topics: PATIENT_CLOSURE },
  {
    id: "patient",
    re: /^\/api\/(patients|patient-trash|patient-refunds|payments|visits|installment-plans|installments|discounts|followups|follow-ups|price-requests|no-exam|medical|medical-review|manufacturing|socket-remakes|late-cap|appointments|documents|treatment-plans|invoices|payment-corrections)(\/|$)/,
    topics: PATIENT_CLOSURE,
  },
  //  ── المالُ وحده: المصروفُ وسطرُ الدفتر (مصدرُه «entry» أو «expense» لا دفعة) والمشترياتُ والقاصات والتصحيحُ الماليّ والمحاسبة.
  { id: "money", re: /^\/api\/(accounting|cash-book|expenses|expense-categories|purchases|vendors|dr-box|reserve-withdrawals|money-corrections|hospital-ratio|anomalies)(\/|$)/, topics: MONEY },
  //  §4.je — بطاقاتُ الكي كارت: تُقرأ في نوافذ الدفع ولوحة المسؤول.
  { id: "qi-cards", re: /^\/api\/qi-cards(\/|$)/, topics: ["money", "admin"] },
  { id: "custom-stats", re: /^\/api\/custom-stats(\/|$)/, topics: ["reports"] },
  { id: "sessions", re: /^\/api\/session-tracking(\/|$)/, topics: ["sessions", "reports"] },
  { id: "surveys", re: /^\/api\/survey-responses(\/|$)/, topics: ["surveys", "patients", "reports"] },
  { id: "ai", re: /^\/api\/(ai|ai-notes)(\/|$)/, topics: ["ai"] },
  { id: "training", re: /^\/api\/training(\/|$)/, topics: ["training"] },
];

function cleanPath(rawPath: string): string {
  return String(rawPath ?? "").split("?")[0].split("#")[0];
}

/** **قاعدةُ الكتابة** — أو `null` (لا قاعدة ⟵ `"*"`). */
export function liveWriteRuleFor(rawPath: string): LiveWriteRule | null {
  const p = cleanPath(rawPath);
  return LIVE_WRITE_RULES.find((r) => r.re.test(p)) ?? null;
}

/** **مواضيعُ الكتابة** — ما لا قاعدةَ له `["*"]`. */
export function writeTopics(rawPath: string): string[] {
  const r = liveWriteRuleFor(rawPath);
  return r ? Array.from(r.topics) : [LIVE_ALL];
}

/** اتّحادُ مواضيع — و`"*"` يبتلع الباقي. وما ليس مصفوفةَ نصوص (إشارةٌ قديمة بلا مواضيع) ⟵ `"*"`. */
export function unionTopics(...lists: unknown[]): string[] {
  const out = new Set<string>();
  for (const l of lists) {
    if (!Array.isArray(l) || l.length === 0) return [LIVE_ALL];
    for (const t of l) {
      if (typeof t !== "string" || t === LIVE_ALL) return [LIVE_ALL];
      out.add(t);
    }
  }
  return Array.from(out).sort();
}

// ══ الواجهة: الموضوع ⟵ بداياتُ مفاتيح القراءة ════════════════════════════════════════════════════════════════

export const TOPIC_KEY_PREFIXES: Readonly<Record<LiveTopic, readonly string[]>> = {
  patients: [
    "/api/patients", "/api/patient-trash", "/api/patient-refunds", "/api/discounts", "/api/followups", "/api/follow-ups", "/api/no-exam",
    "/api/installments", "/api/payment-corrections", "/api/admin/payment-corrections", "/api/admin/operation-reversal", "/api/documents",
    "/api/treatment-plans",
  ],
  money: [
    "/api/accounting", "/api/cash-book", "/api/expenses", "/api/expense-categories", "/api/invoices", "/api/invoice-items", "/api/purchases",
    "/api/vendors", "/api/dr-box", "/api/reserve-withdrawals", "/api/money-corrections", "/api/hospital-ratio", "/api/dashboard",
    "/api/anomalies", "/api/guidance", "/api/qi-cards",
  ],
  reports: ["/api/reports", "/api/statistics", "/api/custom-stats", "/api/daily-review", "/api/admin/employee-accuracy"],
  medical: ["/api/medical", "/api/medical-review"],
  manufacturing: ["/api/manufacturing", "/api/socket-remakes", "/api/late-cap"],
  physio: ["/api/physio"],
  appointments: ["/api/appointments"],
  sessions: ["/api/session-tracking"],
  surveys: ["/api/survey-templates", "/api/survey-responses", "/api/survey-results"],
  ai: ["/api/ai", "/api/ai-notes"],
  training: ["/api/training"],
  admin: [
    "/api/admin/users", "/api/admin/settings", "/api/admin/branches", "/api/admin/greeting", "/api/admin/backup-status",
    "/api/admin/staff-notifications", "/api/admin/performance-targets", "/api/branches", "/api/branch-settings",
    "/api/admin/patient-broadcasts", "/api/admin/patient-whatsapp", "/api/patient-whatsapp", "/api/supervisor-requests",
  ],
};

/** **تُعاد مع كلّ إشارة** — حسابُ المستخدم والشاراتُ وما في الشريط (صغيرةٌ وتعبر المواضيع). */
export const ALWAYS_KEY_PREFIXES: readonly string[] = [
  "/api/auth/user", "/api/sidebar/badges", "/api/manufacturing/notifications", "/api/manufacturing/trial-awaiting",
  "/api/patient-trash/count", "/api/no-exam/returned/count", "/api/medical-review/returned/count",
  //  §4.jy — «طلبات محوّلة إليك»: تقرأ الطلباتِ الماليّة الخمسة (مالٌ ومرضى معاً)، فتُعاد مع كلّ إشارة.
  "/api/approval-escalations",
];

/** **لا تُعاد مع إشارة موضوع** — لكلٍّ إشارتُه الخاصّة أو هو لصاحبه وحده (و`"*"` يُعيدها كما كان، إلّا التحيّة — `refreshesOnBroadcast`). */
export const NEVER_KEY_PREFIXES: readonly string[] = ["/api/greeting", "/api/weather", "/api/sidebar-order", "/api/inbox", "/api/live-income-push"];

/** بدايةٌ على حدّ مقطع: `/api/medical` تطابق `/api/medical/x` لا `/api/medical-review`. */
export function keyHasPrefix(key0: string, prefix: string): boolean {
  return key0 === prefix || key0.startsWith(prefix + "/") || key0.startsWith(prefix + "?");
}

/** مواضيعُ مفتاح القراءة — فارغةٌ لما لا موضوعَ له. */
export function keyTopics(key0: string): string[] {
  return (Object.keys(TOPIC_KEY_PREFIXES) as LiveTopic[]).filter((t) => TOPIC_KEY_PREFIXES[t].some((p) => keyHasPrefix(key0, p)));
}

/** «شارة»: مفتاحٌ ثانيه «count» أو ينتهي بـ«-count» (`["/api/medical/worklist", "count"]`). */
function isBadgeKey(queryKey: readonly unknown[]): boolean {
  return typeof queryKey[1] === "string" && /(^|-)count$/.test(queryKey[1]);
}

export function isAlwaysKey(queryKey: readonly unknown[]): boolean {
  const k = typeof queryKey[0] === "string" ? queryKey[0] : "";
  return ALWAYS_KEY_PREFIXES.some((p) => keyHasPrefix(k, p)) || isBadgeKey(queryKey);
}

export function isNeverKey(queryKey: readonly unknown[]): boolean {
  const k = typeof queryKey[0] === "string" ? queryKey[0] : "";
  return NEVER_KEY_PREFIXES.some((p) => keyHasPrefix(k, p));
}

/**
 * **أيُعاد هذا المفتاح لإشارةٍ بهذه المواضيع؟** — `"*"` (أو إشارةٌ بلا مواضيع) ⟵ نعم؛ «أبداً» ⟵ لا؛ «دائماً» ⟵ نعم؛
 * ومفتاحٌ لا موضوعَ له (أو ليس نصّاً) ⟵ **نعم** (الشمولُ أصلٌ)؛ وإلّا تقاطعُ المواضيع.
 */
export function keyRefreshesForTopics(queryKey: readonly unknown[], topics: unknown): boolean {
  const t = unionTopics(topics);
  if (t.includes(LIVE_ALL)) return true;
  if (isNeverKey(queryKey)) return false;
  if (isAlwaysKey(queryKey)) return true;
  if (typeof queryKey[0] !== "string") return true;
  const mine = keyTopics(queryKey[0]);
  if (mine.length === 0) return true;
  return mine.some((x) => t.includes(x));
}
