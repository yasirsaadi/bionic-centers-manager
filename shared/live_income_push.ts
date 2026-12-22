// **«الوارد المباشر» على شاشة قفل الهاتف** (طلبُ المالك ٢٠٢٦-١٢-٠٢ — §4.hu): إشعارٌ واحد يحلّ محلَّ سابقه، فيه الفروعُ كلُّها
// بترتيب العرض الواحد (§4.gt) ومجموعُها — الأرقامُ نفسُها التي تعرضها لوحةُ «الوارد المباشر اليوم» (`/api/dashboard/live-revenue`).
import { formatNumber } from "./digits";

export interface LiveIncomeSnapshot {
  date: string;
  /** `today` ما دخل وحده، و`refunded` ما رُدّ للمرضى (موجباً) — لا يُخصم منه (§4.ic التكملة ٣). */
  branches: { id: number; name: string; today: number; refunded?: number }[];
  total: number;
  refundedTotal?: number;
}

/** وسمُ الإشعار الثابت — الجديدُ يحلّ محلّ القديم بدل أن تتراكم. */
export const LIVE_INCOME_PUSH_TAG = "live-income";

const money = (n: number) => formatNumber(Math.round(Number(n) || 0));

/**
 * **رأسُ الإشعار المجموعُ، وتحته سطرٌ لكلّ فرع** بالترتيب الذي جاء به (ترتيبُ العرض الواحد)، والمبالغُ بأرقامٍ إنكليزية (§4.hg).
 * «الوارد المباشر · 2,315,000 د.ع» ثمّ «بغداد أطراف: 0» … «ذي قار: 2,315,000».
 */
export function liveIncomePushText(s: LiveIncomeSnapshot, asOf?: Date | string | null, change?: readonly LiveIncomeChange[] | null): { title: string; body: string } {
  const lines = s.branches.map((b) => `${String(b.name ?? "").trim()}: ${money(b.today)}`);
  //  **ومتى** (المراجعةُ المستقلّة): إشعارُ المساء يبقى على شاشة القفل حتى الصباح — فسطرُ الوقت واليوم يقول إن كان قديماً.
  const at = asOf ? baghdadStamp(asOf) : null;
  if (at) lines.push(`آخر تحديث: ${at}`);
  //  **ما الذي تغيّر** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٢ «يوهمني أنّ دفعةً أتت»): الرأسُ يقول المبلغَ الذي دخل أو نقص وفرعَه، والمجموعُ أوّلُ سطور النصّ.
  if (change && change.length) {
    const title = change.slice(0, 3).map((c) => `${c.delta > 0 ? "+" : "−"}${money(Math.abs(c.delta))} د.ع · ${c.name}`).join(" · ");
    const kind = change.every((c) => c.delta > 0) ? "وارد جديد" : change.every((c) => c.delta < 0) ? "تصحيح بالنقص" : "تغيّر الوارد";
    return { title: `${kind}: ${title}`, body: [`الوارد المباشر اليوم: ${money(s.total)} د.ع`, ...lines].join("\n") };
  }
  return { title: `الوارد المباشر اليوم · ${money(s.total)} د.ع`, body: lines.join("\n") };
}

export interface LiveIncomeChange { id: number; name: string; delta: number }
/** **فرقُ كلّ فرعٍ عن آخر ما أُرسل في اليوم نفسِه** — وبلا سابقٍ في اليوم نفسِه فالفرقُ ما قُبض كلُّه (أوّلُ دفعةٍ في اليوم). */
export function liveIncomeChange(prev: { date: string; amounts: Record<string, number> } | null, s: LiveIncomeSnapshot): LiveIncomeChange[] {
  const base = prev && prev.date === s.date ? prev.amounts : {};
  return s.branches.map((b) => ({ id: b.id, name: String(b.name ?? "").trim(), delta: Math.round(Number(b.today) || 0) - Math.round(Number(base[String(b.id)]) || 0) }))
    .filter((c) => c.delta !== 0);
}

/** «1:12 م · 2026-12-02» بتوقيت بغداد (+٣ ثابتة)، بأرقامٍ إنكليزية. */
export function baghdadStamp(at: Date | string): string | null {
  const clock = baghdadClock(at);
  if (!clock) return null;
  const b = new Date(new Date(at as any).getTime() + 3 * 60 * 60 * 1000);
  return `${clock} · ${b.toISOString().slice(0, 10)}`;
}

/** **ساعةُ بغداد** «1:12 م» بنظام ١٢ ساعة كساعة رأس القائمة (§4.es) — لسطور تفصيل الوارد (§4.ic) ولـ`baghdadStamp`. */
export function baghdadClock(at: Date | string): string | null {
  const d = new Date(at as any);
  if (Number.isNaN(d.getTime())) return null;
  const b = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  const h24 = b.getUTCHours();
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(b.getUTCMinutes()).padStart(2, "0");
  return `${h}:${mm} ${h24 < 12 ? "ص" : "م"}`;
}

/** بصمةُ اللقطة — يومُها ومبلغُ كلّ فرع: ما لم تتغيّر لا يُرسل إشعارٌ جديد. */
export function liveIncomeSignature(s: LiveIncomeSnapshot): string {
  return `${s.date}|${s.branches.map((b) => `${b.id}:${Math.round(Number(b.today) || 0)}`).join(",")}`;
}
