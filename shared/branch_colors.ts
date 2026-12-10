import { branchDisplayRank } from "./branch_order";

//  **لونٌ ثابت لكلّ فرع** (طلبُ المالك ٢٠٢٦-١٢-١٠ — §4.jn): في كلّ قائمةٍ يظهر فيها الفرع تذهب العينُ إليه مباشرةً.
//  الخيارُ «أ» الذي وافق عليه المالك: شارةٌ فاتحة بإطارٍ وكتابةٍ بلون الفرع.
//  اللونُ من **رتبة الاسم** في `branch_order.ts` — قاعدةٌ واحدة: إعادةُ التسمية لا تكسره، والفرعُ الجديد غيرُ المعروف رماديٌّ محايد.
//  والأحمرُ متروكٌ عمداً للتنبيهات، والأزرقُ والأخضرُ الفاتحان لنقاط الأقسام.

export interface BranchTone {
  /** لونُ الكتابة والإطار والنقطة. */
  fg: string;
  /** لونُ الخلفية الفاتحة. */
  bg: string;
}

//  بترتيب `RANKS`: بغداد أطراف · مركز بغداد للعلاج الطبيعي · كربلاء · ذي قار · الموصل.
const TONES: BranchTone[] = [
  { fg: "#6d28d9", bg: "#ede9fe" }, // بنفسجي
  { fg: "#0e7490", bg: "#cffafe" }, // فيروزي
  { fg: "#c2410c", bg: "#ffedd5" }, // برتقالي
  { fg: "#be185d", bg: "#fce7f3" }, // وردي غامق
  { fg: "#15803d", bg: "#dcfce7" }, // أخضر
];
/** الفرعُ غيرُ المعروف وكركوك المغلقُ مؤقتاً. */
export const NEUTRAL_BRANCH_TONE: BranchTone = { fg: "#475569", bg: "#f1f5f9" };

export function branchTone(name: string | null | undefined): BranchTone {
  return TONES[branchDisplayRank(name)] ?? NEUTRAL_BRANCH_TONE;
}
