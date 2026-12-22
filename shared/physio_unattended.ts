// **دينُ العلاج الطبيعي بما حُضر لا بما حُدّد** (قرارُ المالك ٢٠٢٦-١٢-٢٢، §4.kg): تُحدَّد له عشرُ جلسات فيدفع واحدةً ويأخذها ثمّ ينقطع —
// «وهو ليس دين فعلي مثل الأطراف». فقيمةُ الجلسات التي **لم يحضرها ولم يدفعها** تخرج من الديون وتُعرض وحدها. قراءةٌ محضة: الكلفةُ
// والمتبقي في ملفّه كما هما، فإن عاد أكمل جلساته ودخل ما يحضره في دينه.
import { PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11 } from "./pricing";

export interface UnattendedStateRow {
  treatmentType: string; bought: number; done: number; price: number | null;
  /** قيمةُ المحضور بالسعر الثابت. */ doneValue?: number;
  /** المُهدى المعروف — لا قيمةَ لباقيه. */ freeKnown?: number;
}
export interface PhysioUnattended {
  /** قيمةُ ما لم يُحضر ولم يُدفع — خارج الدين. */ amount: number;
  /** عددُها. */ sessions: number;
  /** لا يُعرف كم جلسةً حُدّدت له، فدينُه على كلفته كلِّها كما كان. */ unknown: boolean;
}

/**
 * قيمةُ الجلسات الباقية: كم من كلّ نوعٍ اشتُري بالسعر الحاليّ؟ — التوزيعُ **الأقربُ إلى ما قُيّد** قبل تبدّل الأسعار وبعده: ما طابق
 * إحدى الفترتين تماماً أوّلاً (الأسعارُ ثابتة)، ثمّ الأقلُّ فرقاً، ثمّ الأقلُّ أنواعاً مقسومةً على الفترتين، ثمّ الأقلُّ قيمة. فنوعٌ قديمٌ اكتمل لا يأخذ كلفةَ نوعٍ جديد (مراجعةُ Codex على #971).
 */
function remainingValue(kinds: readonly { paidFor: number; n: number; known: number; old: number }[], newCost: number, oldCost: number): number {
  //  أنواعٌ كثيرة بأعدادٍ كبيرة: النوعُ كلُّه قديمٌ أو كلُّه جديد.
  const whole = kinds.reduce((m, k) => m * (k.paidFor + 1), 1) > 20_000;
  let best: number[] | null = null;
  const walk = (i: number, atNew: number, atOld: number, split: number, value: number): void => {
    if (i === kinds.length) {
      const gaps = [Math.abs(newCost - atNew), Math.abs(oldCost - atOld)];
      const score = [gaps.filter((g) => g > 0).length, gaps[0] + gaps[1], split, value];
      const at = best ? score.findIndex((v, j) => v !== best![j]) : 0;
      if (at >= 0 && (!best || score[at] < best[at])) best = score;
      return;
    }
    const k = kinds[i];
    for (let c = 0; c <= k.paidFor; c += whole ? k.paidFor : 1) {
      const recent = Math.min(k.n, c); // المحضورُ من الأقدم
      walk(i + 1, atNew + c * k.known, atOld + (k.paidFor - c) * k.old, split + (c > 0 && c < k.paidFor ? 1 : 0), value + recent * k.known + (k.n - recent) * k.old);
    }
  };
  walk(0, 0, 0, 0, 0);
  return best![3];
}

/**
 * ثلاثةُ حدود، والأصغرُ يحكم:
 *  - **غيرُ المدفوع** (الكلفةُ ناقصاً ما دُفع) — لا يخرج من الدين أكثرُ منه؛
 *  - **الكلفةُ ناقصاً قيمةَ ما حضره** — فما حضره ولم يدفعه يبقى ديناً ولو كان في البكج هدايا؛
 *  - **قيمةُ الجلسات الباقية** — فكلفةٌ ليست جلسات (استشارة، خدمة) تبقى ديناً. والنوعُ بلا سعرٍ معروف لا يُقدَّر.
 *
 * **والباقيةُ بسعر يوم شرائها** (مراجعةُ Codex على #971): `costSinceSwitch` ما قُيّد على القسم منذ تبدّل الأسعار (٢٠٢٦-١١-٠١)، وغيابُه
 * يعني الكلفةَ كلَّها. فالمحضورُ من الأقدم، وما تغطّيه الكلفةُ الجديدة من الباقية بالسعر الحاليّ وما قبله بسعره القديم — وإلّا
 * محت زيادةُ السعر دينَ خدمةٍ أخرى.
 */
export function physioUnattended(p: { cost: number; paid: number; state: readonly UnattendedStateRow[]; source: string; costSinceSwitch?: number }): PhysioUnattended {
  const unpaid = p.cost - p.paid;
  if (unpaid <= 0) return { amount: 0, sessions: 0, unknown: false };
  const since = Math.min(p.cost, Math.max(0, p.costSinceSwitch ?? p.cost));
  let doneValue = 0, left = 0;
  const kinds: { paidFor: number; n: number; known: number; old: number }[] = [];
  for (const r of p.state) {
    doneValue += Math.max(0, r.doneValue ?? r.done * (r.price ?? 0));
    const known = PHYSIO_KNOWN_TREATMENT_PRICES[r.treatmentType] ?? 0;
    if (known <= 0) continue;
    const paidFor = Math.max(0, r.bought - (r.freeKnown ?? 0));
    const n = Math.max(0, paidFor - r.done);
    left += n;
    if (paidFor > 0) kinds.push({ paidFor, n, known, old: (since < p.cost ? PHYSIO_PRICES_BEFORE_2026_11[r.treatmentType] : undefined) ?? known });
  }
  const leftValue = remainingValue(kinds, since, p.cost - since);
  const amount = Math.max(0, Math.min(unpaid, p.cost - doneValue, leftValue));
  const sessions = amount > 0 ? Math.ceil(amount / (leftValue / left)) : 0;
  const unknown = p.source !== "plan" && p.source !== "cost" && unpaid - amount > Math.max(0, doneValue - p.paid);
  return { amount, sessions, unknown };
}

/** ما على المريض فعلاً — والسالبُ رصيدٌ له. */
export const owedOf = (b: { cost: number; paid: number; unattended: number }): number => b.cost - b.paid - b.unattended;
