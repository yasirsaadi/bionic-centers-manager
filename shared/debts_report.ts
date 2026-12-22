// «المديونيات» في النظام المحاسبي (§4.kf — طلبُ المالك ٢٠٢٦-١٢-٢٢): مصنَّفةً بالفرع، بالفترة، وتُطبع، ومطابقةً لملفّات المرضى.
//
// قاعدةٌ واحدة للشاشة والورقة والخادم. الأرصدةُ من `storage.getPatientBranchBalances` وحدها (§4.bc)، وهنا التاريخُ والملاحظةُ والمجاميع.
import { formatNumber } from "./digits";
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
}
export interface DebtBranchGroup { branchId: number; branchName: string; count: number; total: number; rows: DebtRow[] }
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
}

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

/**
 *  **متى بدأ الدينُ الباقي؟** الدفعاتُ تُسدّد الأقدمَ أوّلاً، فالباقي هو أحدثُ الكلف: نمشي من الأحدث حتى نغطّي المتبقي، ويومُ آخر كلفةٍ
 *  وصلنا إليها هو يومُ البداية. والقيدُ السالب (إلغاءٌ أو تخفيض) يُطرح من كلفة جهازه، ثمّ من كلفة قسمه، ثمّ من أحدث ما سبقه —
 *  فبيعٌ أُلغي لا يصير تاريخَ دَين. `moves` بترتيب الزمن.
 */
export function debtSince(moves: readonly CostMove[], remaining: number): string | null {
  if (remaining <= 0) return null;
  const pos: (CostMove & { left: number })[] = [];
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
    if (m.caseId) take((p) => p.caseId === m.caseId);
    take(() => true);
  }
  let need = remaining;
  let since: string | null = null;
  for (let i = pos.length - 1; i >= 0 && need > 0; i--) {
    if (pos[i].left <= 0) continue;
    need -= pos[i].left;
    since = pos[i].day;
  }
  return since;
}

/**
 *  قيودُ الفرع لحساب التاريخ: قيدُ نقل الرصيد بين فرعين (`branch_split`، §4.gq) ليس كلفةً جديدة، فيومُه يومُ أحدث كلفةٍ سبقته في القسم نفسِه
 *  — وإلّا صار كلُّ دَينٍ قديم انتقل إلى مركز العلاج الطبيعي «بدأ يومَ الفصل».
 */
export function branchMoves(all: readonly CostMove[], branchId: number): CostMove[] {
  return all.filter((m) => m.branchId === branchId).map((m) => {
    if (m.source !== BALANCE_ONLY_COST_SOURCE || m.amount <= 0) return m;
    const before = all.filter((x) => x.amount > 0 && x.source !== BALANCE_ONLY_COST_SOURCE && x.day <= m.day);
    const origin = before.filter((x) => m.caseId !== null && x.caseId === m.caseId).pop() ?? before.pop();
    return origin ? { ...m, day: origin.day } : m;
  });
}

/** ما يختلف به دَينُ الفرع عن المتبقي في ملفّ المريض — أو `null` حين يتطابقان. */
export function debtFileNote(r: Pick<DebtRow, "remaining" | "fileRemaining">): string | null {
  if (r.fileRemaining === r.remaining) return null;
  if (r.fileRemaining > r.remaining) return `وعليه في فرعٍ آخر ${formatNumber(r.fileRemaining - r.remaining)}`;
  const tail = "— له رصيدٌ في فرعٍ آخر";
  if (r.fileRemaining === 0) return `ملفُّه الكامل مسدَّد ${tail}`;
  if (r.fileRemaining < 0) return `ملفُّه الكامل مسدَّد وزيادة ${formatNumber(-r.fileRemaining)} ${tail}`;
  return `المتبقي في ملفّه الكامل ${formatNumber(r.fileRemaining)} ${tail}`;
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
