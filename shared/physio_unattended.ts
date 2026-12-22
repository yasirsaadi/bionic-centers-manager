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
 * ثلاثةُ حدود، والأصغرُ يحكم:
 *  - **غيرُ المدفوع** (الكلفةُ ناقصاً ما دُفع) — لا يخرج من الدين أكثرُ منه؛
 *  - **الكلفةُ ناقصاً قيمةَ ما حضره** — فما حضره ولم يدفعه يبقى ديناً ولو كان في البكج هدايا؛
 *  - **قيمةُ الجلسات الباقية** — فكلفةٌ ليست جلسات (استشارة، خدمة) تبقى ديناً. والنوعُ بلا سعرٍ معروف لا يُقدَّر.
 *
 * **والباقيةُ بسعر يوم شرائها** (مراجعةُ Codex على #971): `costSinceSwitch` ما قُيّد على القسم منذ تبدّل الأسعار (٢٠٢٦-١١-٠١)، وغيابُه
 * يعني الكلفةَ كلَّها. فالمحضورُ من الأقدم، وما تغطّيه الكلفةُ الجديدة من الباقية بالسعر الحاليّ وما قبله بسعره القديم — وإلّا
 * محت زيادةُ السعر دينَ خدمةٍ أخرى. والأنواعُ الأقلُّ فرقاً أوّلاً، فلا يخرج من الدين أكثرُ ممّا يُعرف.
 */
export function physioUnattended(p: { cost: number; paid: number; state: readonly UnattendedStateRow[]; source: string; costSinceSwitch?: number }): PhysioUnattended {
  const unpaid = p.cost - p.paid;
  if (unpaid <= 0) return { amount: 0, sessions: 0, unknown: false };
  const since = Math.min(p.cost, Math.max(0, p.costSinceSwitch ?? p.cost));
  let budget = since;
  const oldPrice = (t: string) => (since < p.cost ? PHYSIO_PRICES_BEFORE_2026_11[t] : undefined) ?? PHYSIO_KNOWN_TREATMENT_PRICES[t] ?? 0;
  const uplift = (t: string) => (PHYSIO_KNOWN_TREATMENT_PRICES[t] ?? 0) - oldPrice(t);
  let doneValue = 0, leftValue = 0, left = 0;
  for (const r of [...p.state].sort((a, b) => uplift(a.treatmentType) - uplift(b.treatmentType))) {
    doneValue += Math.max(0, r.doneValue ?? r.done * (r.price ?? 0));
    const known = PHYSIO_KNOWN_TREATMENT_PRICES[r.treatmentType] ?? 0;
    if (known <= 0) continue;
    const paidFor = Math.max(0, r.bought - (r.freeKnown ?? 0));
    const n = Math.max(0, paidFor - r.done);
    const recent = Math.min(paidFor, Math.floor(budget / known));
    budget -= recent * known;
    const atNew = Math.min(n, recent);
    left += n; leftValue += atNew * known + (n - atNew) * oldPrice(r.treatmentType);
  }
  const amount = Math.max(0, Math.min(unpaid, p.cost - doneValue, leftValue));
  const sessions = amount > 0 ? Math.ceil(amount / (leftValue / left)) : 0;
  const unknown = p.source !== "plan" && p.source !== "cost" && unpaid - amount > Math.max(0, doneValue - p.paid);
  return { amount, sessions, unknown };
}

/** ما على المريض فعلاً — والسالبُ رصيدٌ له. */
export const owedOf = (b: { cost: number; paid: number; unattended: number }): number => b.cost - b.paid - b.unattended;
