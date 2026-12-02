// **«الوارد المباشر» على شاشة قفل الهاتف** (طلبُ المالك ٢٠٢٦-١٢-٠٢ — §4.hu): إشعارٌ واحد يحلّ محلَّ سابقه، فيه الفروعُ كلُّها
// بترتيب العرض الواحد (§4.gt) ومجموعُها — الأرقامُ نفسُها التي تعرضها لوحةُ «الوارد المباشر اليوم» (`/api/dashboard/live-revenue`).
import { formatNumber } from "./digits";

export interface LiveIncomeSnapshot {
  date: string;
  branches: { id: number; name: string; today: number }[];
  total: number;
}

/** وسمُ الإشعار الثابت — الجديدُ يحلّ محلّ القديم بدل أن تتراكم. */
export const LIVE_INCOME_PUSH_TAG = "live-income";

const money = (n: number) => formatNumber(Math.round(Number(n) || 0));

/**
 * **رأسُ الإشعار المجموعُ، وتحته سطرٌ لكلّ فرع** بالترتيب الذي جاء به (ترتيبُ العرض الواحد)، والمبالغُ بأرقامٍ إنكليزية (§4.hg).
 * «الوارد المباشر · 2,315,000 د.ع» ثمّ «بغداد أطراف: 0» … «ذي قار: 2,315,000».
 */
export function liveIncomePushText(s: LiveIncomeSnapshot): { title: string; body: string } {
  return {
    title: `الوارد المباشر اليوم · ${money(s.total)} د.ع`,
    body: s.branches.map((b) => `${String(b.name ?? "").trim()}: ${money(b.today)}`).join("\n"),
  };
}

/** بصمةُ اللقطة — يومُها ومبلغُ كلّ فرع: ما لم تتغيّر لا يُرسل إشعارٌ جديد. */
export function liveIncomeSignature(s: LiveIncomeSnapshot): string {
  return `${s.date}|${s.branches.map((b) => `${b.id}:${Math.round(Number(b.today) || 0)}`).join(",")}`;
}
