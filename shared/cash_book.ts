// **دفترُ القاصة اليوميّ** (قرارُ المالك ٢٠٢٦-١٠-٠٦، ترحيل ٠٩٨، §4.ca) — القواعدُ الخالصة في موضعٍ واحد،
// يقرؤها الخادمُ (الحارسُ الأخير) والصفحةُ معاً. نسخةٌ إلكترونية من ورقة الدفتر بأعمدتها وحقولها.
//
// قراراتُ المالك:
// • دفترا «أطراف ومساند» و«علاج طبيعي» لبغداد وذي قار، ودفترُ «أطراف ومساند» وحده لكربلاء والموصل.
// • نسبةُ الدكتور من وارد **كلّ دفترٍ على حدة**: بغداد ٢٠٪، وكربلاء وذي قار والموصل ١٠٪ — ثابتة، تُحسب ولا تُكتب.
//   **وأُلغيت من ٢٠٢٦-١٠-١١** (`RESERVES_START`): بدلها قاصةُ المواد وقاصةُ الرواتب والإيجار (§4.dj) — والنسبةُ باقيةٌ لما قبله.
// • نسبةُ المستشفى لذي قار وحدها ١٠٪ من وارد الدفتر — ثابتة. ونسبةُ العتبة لكربلاء وحدها — متغيّرة، يكتبها المحاسب.
// • نسبةُ الدكتور ليست مصروفاً (مالُ المالك كالتحويل)؛ ونسبتا المستشفى والعتبة مصروفٌ حقيقيّ لجهةٍ خارجية.
// • يكتب في الدفتر المحاسبُ ومديرُ الفرع والمسؤولُ وحدهم، وفي اليوم نفسِه وحدَه — والأيامُ الماضية للمسؤول.
// • ولا مجموعَ للتحويلات في أيّ مكان: الصادرُ رقمٌ واحد كما في الورقة.

import { hasRole } from "./user_roles";

/** **نصوصُ النسبة المخزَّنة بحرفها القديم** (§4.hg): تدخل بصمةَ ورقة الدفتر المطبوعة (`sheetFingerprint`) وتُكتب في الصفّ،
 *  فتبقى «٪» كما طُبعت — وإلّا عُلّمت كلُّ ورقةٍ قبل يوم القطع «عُدّلت بعد الطباعة» وما تغيّر فيها شيء. والعرضُ يحوّلها
 *  إلى «%» في ردّ الخادم (`installEnglishDigitsJson`). */
export const LEGACY_PCT_SIGN = "٪"; // keep-arabic-digits: بصمةُ ما طُبع
export const drRatioAutoNote = (pct: number | string | null) => `عزل — ${pct}${LEGACY_PCT_SIGN} من وارد اليوم`;
export const drRatioEntryNote = (pct: number | string | null) => `نسبة الدكتور ${pct}${LEGACY_PCT_SIGN} من وارد اليوم`;
export const hospitalRatioManualNote = (pct: number | string | null) => `نسبة المستشفى ${pct}${LEGACY_PCT_SIGN} من وارد اليوم`;
export const hospitalRatioAutoNote = (pct: number | string | null) => `نسبة مستشفى العين ${pct}${LEGACY_PCT_SIGN} من وارد اليوم — تُعزل تلقائياً`;

export type CashBook = "devices" | "physio";
export const CASH_BOOKS: readonly CashBook[] = ["devices", "physio"];
export const CASH_BOOK_LABELS: Record<CashBook, string> = {
  devices: "أطراف ومساند",
  physio: "علاج طبيعي",
};

/**
 * **اسمُ ملفّ ورقة الدفتر** (طلبُ المالك ٢٠٢٦-١٠-١٠): «أطراف ومساند - بايونك بغداد - 10-10-2026» — الدفترُ باسمه العربيّ ثمّ الفرعُ ثمّ اليومُ
 * والشهرُ والسنة، بدل «cash-book-1-devices-2026-10-10» الذي لا يُقرأ. والشهرُ «من … إلى …»، والورقةُ الفارغة «ورقة فارغة».
 * بلا امتداد — يُضاف «.pdf» للملفّ، ويصير الاسمُ نفسُه عنوانَ الصفحة فيقترحه «حفظ كملف PDF» في الحاسوب.
 */
export function cashBookFileBase(p: { book: CashBook; branchName?: string | null; from?: string | null; to?: string | null; blank?: boolean }): string {
  const dmy = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}-${ymd.slice(0, 4)}`;
  //  ما لا يصلح في اسم ملفٍّ على أيّ جهاز يُحذف من اسم الفرع.
  const branch = String(p.branchName ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  const from = p.from && isYmd(p.from) ? p.from : null;
  const to = p.to && isYmd(p.to) ? p.to : from;
  const when = p.blank || !from ? "ورقة فارغة" : to && to !== from ? `${dmy(from)} إلى ${dmy(to)}` : dmy(from);
  return [CASH_BOOK_LABELS[p.book], branch, when].filter(Boolean).join(" - ");
}

/** قسمُ المصروف (`expenses.section`) الذي يقابل كلَّ دفتر. */
export const BOOK_EXPENSE_SECTION: Record<CashBook, "prosthetic" | "physio"> = {
  devices: "prosthetic",
  physio: "physio",
};

/** ما يُكتب في جدول الدفتر نفسِه — ما ليس مصروفاً. والسحبُ من القاصتين (١٢٧) سحبُ المالك، لا مصروفٌ ثانٍ. */
export type CashEntryKind = "income_other" | "dr_transfer" | "dr_ratio" | "ratio_received" | "materials_withdrawn" | "payroll_withdrawn"
  //  قاصةُ ذمّة المستشفى (ترحيل ٢٣٩، §4.jd)
  | "custody_out" | "custody_return";
export const CASH_ENTRY_KINDS: readonly CashEntryKind[] = [
  "income_other", "dr_transfer", "dr_ratio", "ratio_received", "materials_withdrawn", "payroll_withdrawn", "custody_out", "custody_return",
];

//  ══ قاصةُ المواد وقاصةُ الرواتب والإيجار بدل «نسبة الدكتور» (قرارُ المالك ٢٠٢٦-١٠-١١، ترحيل ١٢٧، §4.dj) ══════════════
//  «ألغِ نسبة الدكتور … وبدلها ضع أجور مواد»: المحاسبُ يختار باب «أجور مواد» أو «رواتب وإيجار» ويكتب القيمة فتنزل مصروفاً عاديّاً،
//  ومجموعُ البابين يتراكم كلٌّ في قاصته — «حين يأتي موعد طلب المواد نكون قد عزلنا سعرها، وكذلك الإيجار والرواتب».
//  • **من هذا اليوم لا تُعزَل نسبةُ الدكتور** — وما قبله يبقى كما طُبع، وما بقي منها يُرى ويُستلَم حتى يصفر.
//  • **القاصتان لكلّ دفتر** كمربّع النسبة، وتبدآن من هذا اليوم (أو من بداية الدفتر إن جاءت بعده) برصيدٍ يضعه المالكُ وحده (صفرٌ افتراضاً).
//  • **والسحبُ منهما للمالك وحده** — لا يمسّ نقدَ اليوم، فالمالُ خرج يومَ كُتب مصروفاً. والزيادةُ على الرصيد تظهر حمراء ولا تُمنع.
//  • **وهدفٌ شهريّ لقاصة الرواتب والإيجار** يضعه المالك: كم عُزل هذا الشهر وكم بقي عليه.
//  • **وبابا «رواتب» و«إيجارات» يتقاعدان** من نوافذ الكتابة — فلا يُكتب الراتبُ مرّتين في بابين؛ والقديمُ بهما باقٍ مقروءاً.

/** يومُ القطع — أوّلُ يومٍ بلا «نسبة الدكتور» وأوّلُ يومٍ للقاصتين. */
export const RESERVES_START = "2026-10-11";

/**
 * هل نسبةُ الدكتور قائمةٌ في هذا اليوم؟ — للأيام قبل يوم القطع وحدها: تُعزَل من واردها، ويُستلَم منها، ويُحمل رصيدُها.
 * **ومن يوم القطع لا شيءَ منها** (قرارُ المالك ٢٠٢٦-١٠-١٧ بعد استلامٍ خاطئ من بقيّتها: «ملغيةٌ أصلاً … صفّرها وألغِ المربّع نهائياً»):
 * رصيدُها صفر، ولا مربّعَ لها في الورقة، ولا استلامَ يُكتب، وما كُتب منها بعد القطع لا يُقرأ في أيّ حساب.
 */
export function drRatioApplies(day: string): boolean {
  return day < RESERVES_START;
}

/** ردُّ الخادم على استلامٍ من النسبة في يومٍ بعد القطع. */
export const DR_RATIO_RETIRED_ERROR = "نسبةُ الدكتور أُلغيت من يوم 11/10/2026 وصُفّر ما بقي منها — لا يُستلَم منها شيءٌ بعده";

/** أوّلُ يومٍ للقاصتين في دفترٍ ما: يومُ القطع، أو بدايةُ الدفتر إن جاءت بعده. وبلا بدايةٍ للدفتر: لا قاصة. */
export function reserveStartOf(openingDate: string | null | undefined): string | null {
  if (!openingDate) return null;
  return openingDate > RESERVES_START ? openingDate : RESERVES_START;
}

export type ReserveKey = "materials" | "payroll";
export const RESERVE_KEYS: readonly ReserveKey[] = ["materials", "payroll"];
/** بابُ الصرف الذي يملأ كلَّ قاصة — يُخزَّن في `expenses.category`. */
export const RESERVE_CATEGORY: Record<ReserveKey, string> = { materials: "materials_reserve", payroll: "payroll_rent" };
/** نوعُ سطر السحب في جدول الدفتر. */
export const RESERVE_WITHDRAW_KIND: Record<ReserveKey, "materials_withdrawn" | "payroll_withdrawn"> = {
  materials: "materials_withdrawn", payroll: "payroll_withdrawn",
};
export const RESERVE_LABELS: Record<ReserveKey, { box: string; category: string; withdraw: string }> = {
  materials: { box: "قاصة المواد", category: "أجور مواد", withdraw: "سحب المالك من قاصة المواد" },
  payroll: { box: "قاصة الرواتب والإيجار", category: "رواتب وإيجار", withdraw: "سحب المالك من قاصة الرواتب والإيجار" },
};
export function reserveOfCategory(category: string | null | undefined): ReserveKey | null {
  return RESERVE_KEYS.find((k) => RESERVE_CATEGORY[k] === category) ?? null;
}
export function reserveOfWithdrawKind(kind: string | null | undefined): ReserveKey | null {
  return RESERVE_KEYS.find((k) => RESERVE_WITHDRAW_KIND[k] === kind) ?? null;
}

/** بابا الصرف المتقاعدان — لا يُختاران في مصروفٍ جديد ولا يُنقَل إليهما مصروف؛ والمكتوبُ بهما قبلُ يبقى ويُعدَّل. */
export const RETIRED_EXPENSE_CATEGORIES: readonly string[] = ["salaries", "rent"];
export const RETIRED_CATEGORY_ERROR = "بابا «رواتب» و«إيجارات» تقاعدا — اختر «رواتب وإيجار» فيُعزَل المبلغُ في قاصة الرواتب والإيجار";

/** مربّعُ القاصة: الباقي من أمس + ما عُزل اليوم − ما سحبه المالكُ اليوم. */
export function reserveBox(prev: number, todayIn: number, withdrawnToday: number) {
  return { today: todayIn, prev, withdrawn: withdrawnToday, remaining: prev + todayIn - withdrawnToday };
}

/** هدفُ الشهر: ما عُزل هذا الشهر من الهدف وما بقي عليه (لا أقلَّ من صفر). */
export function monthlyTargetLine(setAside: number, target: number | null) {
  if (!target || target <= 0) return null;
  return { target, setAside, left: Math.max(0, target - setAside) };
}

/** أنواعُ الصادر كما يختارها الموظّف — ثلاثةٌ منها صفوفُ مصاريف حقيقية. */
export type OutflowKind = "expense" | "dr_transfer" | "dr_ratio" | "hospital_ratio" | "atabah_ratio";

export const OUTFLOW_LABELS: Record<OutflowKind, string> = {
  expense: "مصاريف",
  dr_transfer: "تحويل إلى قاصة الدكتور",
  dr_ratio: "نسبة الدكتور",
  hospital_ratio: "نسبة المستشفى",
  atabah_ratio: "نسبة العتبة",
};
export const INCOME_OTHER_LABEL = "وارد آخر";

/**
 * **«سحب من قاصة الدكتور» يسجّله الفرعُ من دفتره** (قرارُ المالك ٢٠٢٦-١٠-١٤، §4.cb تكملةٌ ثالثة): «أحياناً أحوّل لهم مبالغ لحساباتهم
 * مثل رواتب وأنسى أن أسحبها من قاصتي — والموظّفُ لن ينسى حين أرسل له الإيصال». فالمحاسبُ أو مديرُ الفرع يختاره في نوع السطر ويكتب
 * المبلغ والملاحظة، **فيُسحب من قاصة الدكتور لفرع الدفتر**: صفٌّ في `dr_box_expenses` بهذا الباب — لا في الدفتر، فلا يمسّ نقدَ
 * القاصة ولا مجموعَ اليوم ولا تقاريرَ المحاسبة (المالُ خرج من حساب المالك لا من قاصة الفرع). والملاحظةُ إلزامية: ما هو السحب.
 * ويرى الفرعُ سطرَه بمبلغه وملاحظته (كتبهما هو)، وما صرفه المالكُ بنفسه يبقى بابَه وحده.
 */
export const DR_BOX_WITHDRAWAL_CATEGORY = "branch_withdrawal";
export const DR_BOX_WITHDRAWAL_LABEL = "سحب من قاصة الدكتور";
export const DR_BOX_WITHDRAWAL_NOTE_ERROR = "اكتب ما هو السحب في الملاحظات — مثلاً: رواتب شهر 9";

/** فئتا المصروف للنسبتين — `shrine_percentage` قائمةٌ أصلاً في فئات المصاريف («نسبة العتبة»). */
export const HOSPITAL_RATIO_CATEGORY = "hospital_percentage";
export const ATABAH_RATIO_CATEGORY = "shrine_percentage";

/** إعدادُ الفرع — من اسمه، بنمط «نسبة العتبة لكربلاء» القائم في نافذة المصاريف. */
export interface BranchCashConfig {
  books: CashBook[];
  drRatioPct: number | null;
  hospitalRatioPct: number | null;
  hasAtabahRatio: boolean;
  /** الدفترُ الذي تفتح عليه الصفحة — ذي قار على «علاج طبيعي» لأنه الأكثر فيها (قرارُ المالك ٢٠٢٦-١٠-٠٦). */
  defaultBook: CashBook;
}

/** فرعٌ للعلاج الطبيعي وحده — «مركز بغداد للعلاج الطبيعي» (§4.gq). القاعدةُ بالاسم كأخواتها. */
export function isPhysioCenterName(branchName: string | null | undefined): boolean {
  return String(branchName ?? "").includes("للعلاج الطبيعي");
}

export function branchCashConfig(branchName: string | null | undefined): BranchCashConfig {
  const n = String(branchName ?? "");
  //  **مركزُ العلاج الطبيعي المستقلّ** (فصلُ بغداد ٢٠٢٦-١١-٢١، §4.gq) — يسبق قاعدةَ «بغداد» لأنّ اسمَه يحملها: دفترُ «علاج طبيعي» وحده،
  //  بلا نسبة دكتور (تقاعدت يومَ القطع — §4.dj) ولا نسبة مستشفى. وكلُّ ماله في دفتره الوحيد (`paymentBookFilter`).
  if (isPhysioCenterName(n)) return { books: ["physio"], drRatioPct: null, hospitalRatioPct: null, hasAtabahRatio: false, defaultBook: "physio" };
  if (n.includes("بغداد")) return { books: ["devices", "physio"], drRatioPct: 20, hospitalRatioPct: null, hasAtabahRatio: false, defaultBook: "devices" };
  if (n.includes("ذي قار")) return { books: ["devices", "physio"], drRatioPct: 10, hospitalRatioPct: 10, hasAtabahRatio: false, defaultBook: "physio" };
  if (n.includes("كربلاء")) return { books: ["devices"], drRatioPct: 10, hospitalRatioPct: null, hasAtabahRatio: true, defaultBook: "devices" };
  if (n.includes("الموصل")) return { books: ["devices"], drRatioPct: 10, hospitalRatioPct: null, hasAtabahRatio: false, defaultBook: "devices" };
  //  فرعٌ لم يقرّر له المالكُ نسبةً (كركوك المغلقُ مؤقتاً): دفترٌ واحد بلا نسب — لا تُخترع نسبة.
  return { books: ["devices"], drRatioPct: null, hospitalRatioPct: null, hasAtabahRatio: false, defaultBook: "devices" };
}

/**
 * **الدفترُ الذي تبقى عليه الصفحة** (واقعةُ ٢٠٢٦-١١-٢٥: «مركز بغداد للعلاج الطبيعي» فتح على «أطراف ومساند» وقال «بلا دفتر»): الحاليُّ إن كان
 * للفرع، وإلّا دفترُ الفرع الافتتاحيّ، وإلّا أوّلُ دفاتره — **لا «أطراف ومساند» ثابتاً**، فالمركزُ لا دفترَ أطرافٍ له.
 */
export function pickCashBook(current: CashBook | null, cfg: Pick<BranchCashConfig, "books" | "defaultBook">): CashBook {
  if (current && cfg.books.includes(current)) return current;
  return cfg.books.includes(cfg.defaultBook) ? cfg.defaultBook : cfg.books[0];
}

/** رسالةُ دفترٍ ليس للفرع — باسم الدفتر المطلوب، لا «علاج طبيعي» دائماً. */
export function missingCashBookMessage(book: CashBook): string {
  return `هذا الفرع بلا دفتر «${CASH_BOOK_LABELS[book]}»`;
}

/** النسبةُ من وارد الدفتر — بالدينار الصحيح، والنصفُ يُجبَر للأعلى. */
export function ratioAmount(income: number, pct: number | null): number {
  if (!pct || !Number.isFinite(income) || income <= 0) return 0;
  return Math.round((income * pct) / 100);
}

/** مَن يكتب في الدفتر: المحاسبُ ومديرُ الفرع والمسؤولُ — لا غيرُهم. */
export function canWriteCashBook(s: { isAdmin?: boolean | null; role?: string | null; roles?: readonly string[] | null } | null | undefined): boolean {
  if (!s) return false;
  return Boolean(s.isAdmin) || hasRole(s, "branch_manager") || hasRole(s, "accountant");
}

/** يومٌ مفتوحٌ للكتابة: اليومُ نفسُه للموظّف، وأيُّ يومٍ للمسؤول — ولا يومَ قبل الرصيد الافتتاحيّ. */
export function canWriteDay(
  s: { isAdmin?: boolean | null } | null | undefined, day: string, today: string, openingDate: string | null,
): boolean {
  if (!openingDate || day < openingDate || day > today) return false;
  return Boolean(s?.isAdmin) || day === today;
}

/** حسابُ آخر اليوم بالضبط كما في الورقة. */
export interface DayTotals {
  income: number;
  outflow: number;
  dayNet: number;
  prevRemaining: number;
  remaining: number;
}
export function dayTotals(income: number, outflow: number, prevRemaining: number): DayTotals {
  const dayNet = income - outflow;
  return { income, outflow, dayNet, prevRemaining, remaining: prevRemaining + dayNet };
}

/** مربّعُ نسبة العزل: نسبةُ اليوم + المتبقي من نسبة أمس − ما استلمه المالكُ اليوم. */
export function ratioBox(todayRatio: number, prevRatio: number, receivedToday: number) {
  return { today: todayRatio, prev: prevRatio, received: receivedToday, remaining: prevRatio + todayRatio - receivedToday };
}

const DAY_NAMES = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
/** اسمُ اليوم لتاريخ `YYYY-MM-DD` — من التاريخ وحده، بلا ساعة الجهاز. */
export function dayNameOf(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : DAY_NAMES[d.getUTCDay()];
}

export function isYmd(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function isCashBook(v: unknown): v is CashBook {
  return v === "devices" || v === "physio";
}

/** مبلغٌ صحيحٌ موجب — بالدينار، بلا كسور. */
export function parseAmount(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.replace(/[,\s]/g, "")) : Number(v);
  return Number.isInteger(n) && n > 0 && n <= 10_000_000_000 ? n : null;
}

/** حسابُ قاصة الدكتور لكلّ فرع كما يسمّيه المالكُ في تطبيق «كي كارت» على هاتفه (قرارُه ٢٠٢٦-١٠-٠٦، §4.cb):
 *  آخرُ أربعة أرقام من الحساب، أو اسمُه — ليميّز الحسابات. وفرعٌ لم يُسمِّ له حساباً: لا شيء، ولا يُخترع. */
export function drBoxAccountLabel(branchName: string | null | undefined): string | null {
  const n = String(branchName ?? "");
  if (n.includes("بغداد")) return "كي كارت 2009";
  if (n.includes("ذي قار")) return "كي كارت 4325";
  if (n.includes("كربلاء")) return "حساب السوبر";
  return null;
}

/**
 * **تقطيعُ ورقة الطباعة بالارتفاع المقيس لا بعددٍ ثابت** (شكوى الموظّفين ٢٠٢٦-١٠-٠٧: «تُطبع ورقةٌ إضافية دون الحاجة لها»).
 * كان الحدُّ ١٤ سطراً للصفحة الأخيرة لأسوأ حال، فيومٌ بخمسة عشر سطراً قصيراً يطبع ورقتين: الثانيةُ سطرٌ واحد والمجموع.
 * والآن: `heights` ارتفاعُ كلّ سطرٍ كما رسمه المتصفّح، و`full` ما يتّسع له جدولُ صفحةٍ وسطى، و`last` ما يبقى للسطور في الأخيرة
 * بعد المجموع والمربّعين. **فما يتّسع في صفحةٍ واحدة يبقى فيها**، والأخيرةُ لا تخلو من سطرٍ مع المجموع.
 * يُرجع عددَ السطور في كلّ صفحة.
 */
/**
 * **نصُّ ملاحظة المصروف بلا تكرار** (ملاحظةُ المالك ٢٠٢٦-١٠-٠٨: «المصاريف في دفتر القاصة تُكتب مرّتين بلا داعٍ»): المصروفُ من باب «أخرى»
 * يُحفظ وصفُه في خانتين (`subcategory` لتقارير المحاسبة و`description`) فكان السطرُ يقول «أخرى — قرطاسية — قرطاسية». فالأجزاءُ تُجمع
 * **مميَّزةً** — ما يساوي جزءاً قبله (بعد تهذيب المسافات) لا يُكتب ثانيةً، ولا ما يساوي اسمَ الباب. قراءةٌ لا كتابة، فالقديمُ يُصلَح معه.
 */
export function distinctNoteParts(parts: readonly (string | null | undefined)[], exclude: readonly (string | null | undefined)[] = []): string[] {
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  const seen = new Set(exclude.filter((x): x is string => typeof x === "string" && x.trim() !== "").map(norm));
  const out: string[] = [];
  for (const p of parts) {
    if (typeof p !== "string") continue;
    const t = norm(p);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export function packSheetPages(heights: number[], full: number, last: number): number[] {
  const counts: number[] = [];
  let i = 0;
  const rest = (from: number) => heights.slice(from).reduce((s, h) => s + h, 0);
  while (rest(i) > last) {
    let used = 0, n = 0;
    while (i + n < heights.length - 1 && used + heights[i + n] <= full) { used += heights[i + n]; n++; }
    if (n === 0) n = 1;
    if (i + n >= heights.length) break;
    counts.push(n);
    i += n;
  }
  counts.push(heights.length - i);
  return counts;
}
