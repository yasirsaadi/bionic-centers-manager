// «المديونيات» في النظام المحاسبي (§4.kf — طلبُ المالك ٢٠٢٦-١٢-٢٢): مصنَّفةً بالفرع، بالفترة، وتُطبع، ومطابقةً لملفّات المرضى.
//
// قاعدةٌ واحدة للشاشة والورقة والخادم. الأرصدةُ من `storage.getPatientBranchBalances` وحدها (§4.bc)، وهنا التاريخُ والملاحظةُ والمجاميع.
import { formatNumber } from "./digits";
import { countPhrase } from "./staff_greeting";
import { BALANCE_ONLY_COST_SOURCE } from "./cost_ledger";

export const DEBTS_REPORT_API = "/api/accounting/debts-report";
export const DEBTS_PRINT_PATH = "/accounting/debts/print";

export interface DebtRow {
  patientId: number;
  patientName: string;
  patientCode: string | null;
  phone: string | null;
  cost: number;
  paid: number;
  remaining: number;
  /** يومُ بغداد الذي بدأ فيه الدينُ الباقي — `null` لا يُعرف. */
  since: string | null;
  lastPaymentDate: string | null;
  /** المتبقي في ملفّ المريض كلِّه (كلُّ الفروع) كما تعرضه صفحتُه — والسالبُ رصيدٌ له. */
  fileRemaining: number;
  /** منه الدينُ وحدَه بعد إخراج ما لم يُحضر — ما يُقارَن بدين الفرع. */
  fileDebt: number;
  /** قيمةُ جلسات علاجٍ طبيعي لم يحضرها ولم يدفعها في الفرع وعددُها — خارج الدين (§4.kg). */
  unattended: number;
  unattendedSessions: number;
  /** لا يُعرف كم جلسةً حُدّدت له، فدينُه على كلفته كلِّها. */
  sessionsUnknown: boolean;
}
export interface DebtBranchGroup {
  branchId: number; branchName: string; count: number; total: number; rows: DebtRow[];
  /** لا دينَ عليهم، ولهم جلساتٌ محدَّدة لم تُحضر — بلا فترةٍ وحدها (لا يومَ لدينٍ لم يقع). */
  idle: DebtRow[];
}
export interface DebtsReport {
  branchId: number | null;
  branchName: string | null;
  from: string | null;
  to: string | null;
  groups: DebtBranchGroup[];
  /** عددُ المرضى بلا تكرار — مريضٌ عليه دينٌ في فرعين يُعدّ مرّة. */
  patients: number;
  total: number;
  /** مجموعُ المتبقي في ملفّات المدينين كلِّها («الديون» في لوحة المحاسبة) — لكلّ الفروع بلا فترة وحدها. */
  filesTotal: number | null;
  /** ما لم يُحضر من جلسات العلاج الطبيعي في المعروض كلِّه — خارج `total`. */
  unattended: { patients: number; total: number };
}
/** «لم يحضر 9 جلسات بقيمة 315,000» — نصٌّ واحد للشاشة والورقة. */
export function unattendedText(r: Pick<DebtRow, "unattended" | "unattendedSessions">): string | null {
  if (r.unattended <= 0) return null;
  const n = countPhrase(r.unattendedSessions, { one: "جلسة واحدة", two: "جلستين", few: "جلسات", many: "جلسة", other: "جلسة" });
  return `لم يحضر ${n} بقيمة ${formatNumber(r.unattended)} — ليست ديناً`;
}
export const SESSIONS_UNKNOWN_NOTE = "عددُ جلساته غير محدَّد — دينُه محسوبٌ على كلفته كلِّها";

export interface CostMove {
  id: number;
  branchId: number | null;
  amount: number;
  source: string;
  episodeId: number | null;
  caseId: number | null;
  /** يومُ بغداد. */
  day: string;
}

type Lot = CostMove & { left: number };

/** قيودٌ للأجهزة قطعاً ولو كُتبت قبل أن يحمل القيدُ قسمَه. */
const DEVICE_COST_SOURCES: readonly string[] = ["assign_manufacturing", "maintenance"];

/**
 *  الكلفُ وما بقي من كلٍّ منها بعد القيود السالبة: السالبُ (إلغاءٌ أو تخفيض) يُطرح من كلفة جهازه، ثمّ من كلفة قسمه، ثمّ من كلفةٍ بلا قسمٍ ولا جهاز، ثمّ من أحدث ما سبقه —
 *  فبيعٌ أُلغي لا يصير تاريخَ دَين. `moves` بترتيب الزمن.
 */
function openLots(moves: readonly CostMove[]): Lot[] {
  const pos: Lot[] = [];
  for (const m of moves) {
    if (m.amount > 0) { pos.push({ ...m, left: m.amount }); continue; }
    let off = -m.amount;
    const take = (match: (p: CostMove) => boolean) => {
      for (let i = pos.length - 1; i >= 0 && off > 0; i--) {
        if (!match(pos[i])) continue;
        const n = Math.min(off, pos[i].left);
        pos[i].left -= n; off -= n;
      }
    };
    if (m.episodeId) take((p) => p.episodeId === m.episodeId);
    if (m.caseId) {
      take((p) => p.caseId === m.caseId);
      take((p) => p.caseId === null && p.episodeId === null && !DEVICE_COST_SOURCES.includes(p.source));
    }
    take(() => true);
  }
  return pos.filter((p) => p.left > 0);
}

/**
 *  **متى بدأ الدينُ الباقي؟** الدفعاتُ تُسدّد الأقدمَ أوّلاً، فالباقي هو أحدثُ الكلف: نمشي من الأحدث حتى نغطّي المتبقي، ويومُ آخر كلفةٍ
 *  وصلنا إليها هو يومُ البداية.
 */
export function debtSince(moves: readonly CostMove[], remaining: number): string | null {
  const lots = openLots(moves);
  let need = remaining;
  let since: string | null = null;
  for (let i = lots.length - 1; i >= 0 && need > 0; i--) {
    need -= lots[i].left;
    since = lots[i].day;
  }
  return since;
}

/**
 *  قيودُ الفرع لحساب التاريخ: قيدُ نقل الرصيد بين فرعين (`branch_split`، §4.gq) ليس كلفةً جديدة بل **ما بقي من كلفٍ سبقته**، فيُوزَّع عليها
 *  من الأحدث (كلفُ القسم نفسِه أوّلاً) وكلُّ جزءٍ بيومه الأصليّ — لا كلُّه بيوم الفصل ولا كلُّه بيوم آخر كلفة.
 */
export function branchMoves(all: readonly CostMove[], branchId: number): CostMove[] {
  return all.flatMap((m, at) => {
    if (m.branchId !== branchId) return [];
    if (m.source !== BALANCE_ONLY_COST_SOURCE || m.amount <= 0) return [m];
    const lots = openLots(all.slice(0, at).filter((x) => x.source !== BALANCE_ONLY_COST_SOURCE));
    const parts = new Map<Lot, number>();
    let need = m.amount;
    const cover = (match: (l: Lot) => boolean) => {
      for (let i = lots.length - 1; i >= 0 && need > 0; i--) {
        if (parts.has(lots[i]) || !match(lots[i])) continue;
        const n = Math.min(need, lots[i].left);
        parts.set(lots[i], n); need -= n;
      }
    };
    if (m.caseId !== null) cover((l) => l.caseId === m.caseId);
    cover(() => true);
    const out = lots.filter((l) => parts.has(l)).map((l) => ({ ...m, amount: parts.get(l)!, day: l.day }));
    //  ما لا كلفةَ تفسّره يبقى بيوم القيد.
    return need > 0 ? [...out, { ...m, amount: need }] : out;
  });
}

/** ما يختلف به دَينُ الفرع عن المتبقي في ملفّ المريض — أو `null` حين يتطابقان. */
export function debtFileNote(r: Pick<DebtRow, "remaining" | "fileDebt">): string | null {
  if (r.fileDebt === r.remaining) return null;
  if (r.fileDebt > r.remaining) return `وعليه في فرعٍ آخر ${formatNumber(r.fileDebt - r.remaining)}`;
  const tail = "— له رصيدٌ في فرعٍ آخر";
  if (r.fileDebt === 0) return `ملفُّه الكامل بلا دين ${tail}`;
  if (r.fileDebt < 0) return `ملفُّه الكامل مسدَّد وزيادة ${formatNumber(-r.fileDebt)} ${tail}`;
  return `الدينُ في ملفّه الكامل ${formatNumber(r.fileDebt)} ${tail}`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** الفترةُ اختيارية بطرفيها: فارغةٌ ⟵ كلُّ التواريخ. */
export function debtsRangeError(from: string, to: string): string | null {
  for (const d of [from, to]) {
    if (d && (!DAY.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)))) return "التاريخ غير صالح";
  }
  return from && to && from > to ? "تاريخُ البداية بعد تاريخ النهاية" : null;
}
export function sinceInRange(since: string | null, from: string | null, to: string | null): boolean {
  if (!from && !to) return true;
  return since !== null && (!from || since >= from) && (!to || since <= to);
}

export const dmy = (ymd: string | null | undefined) => (ymd ? ymd.slice(0, 10).split("-").reverse().join("/") : "—");
/** «كل التواريخ» أو «التي بدأت من … إلى …» — نصٌّ واحد للشاشة والورقة. */
export function debtsPeriodText(from: string | null, to: string | null): string {
  if (!from && !to) return "كل التواريخ";
  return ["الديون التي بدأت", from ? `من ${dmy(from)}` : "", to ? `${from ? "إلى" : "حتى"} ${dmy(to)}` : ""].filter(Boolean).join(" ");
}

export function debtsQuery(p: { branchId: string | null; from: string; to: string }): string {
  const q = new URLSearchParams();
  if (p.branchId && p.branchId !== "all") q.set("branchId", p.branchId);
  if (p.from) q.set("from", p.from);
  if (p.to) q.set("to", p.to);
  const s = q.toString();
  return s ? `?${s}` : "";
}
