// **دينُ العلاج الطبيعي بما حُضر لا بما حُدّد** (قرارُ المالك ٢٠٢٦-١٢-٢٢، §4.kg): تُحدَّد له عشرُ جلسات فيدفع واحدةً ويأخذها ثمّ ينقطع —
// «وهو ليس دين فعلي مثل الأطراف». فقيمةُ الجلسات التي **لم يحضرها ولم يدفعها** تخرج من الديون وتُعرض وحدها. قراءةٌ محضة: الكلفةُ
// والمتبقي في ملفّه كما هما، فإن عاد أكمل جلساته ودخل ما يحضره في دينه.
import { PHYSIO_KNOWN_TREATMENT_PRICES } from "./pricing";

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
 */
export function physioUnattended(p: { cost: number; paid: number; state: readonly UnattendedStateRow[]; source: string }): PhysioUnattended {
  const unpaid = p.cost - p.paid;
  if (unpaid <= 0) return { amount: 0, sessions: 0, unknown: false };
  let doneValue = 0, leftValue = 0, left = 0;
  for (const r of p.state) {
    doneValue += Math.max(0, r.doneValue ?? r.done * (r.price ?? 0));
    const known = PHYSIO_KNOWN_TREATMENT_PRICES[r.treatmentType] ?? 0;
    if (known <= 0) continue;
    const n = Math.max(0, r.bought - (r.freeKnown ?? 0) - r.done);
    //  أعلى السعرين: من اشترى بالجديد بعد دفعةٍ بالقديم لا يبقى فرقُ السعر ديناً عليه — والحدّان الآخران يمنعان الزيادة.
    left += n; leftValue += n * Math.max(known, r.price ?? 0);
  }
  const amount = Math.max(0, Math.min(unpaid, p.cost - doneValue, leftValue));
  const sessions = amount > 0 ? Math.ceil(amount / (leftValue / left)) : 0;
  const unknown = p.source !== "plan" && p.source !== "cost" && unpaid - amount > Math.max(0, doneValue - p.paid);
  return { amount, sessions, unknown };
}

/** ما على المريض فعلاً — والسالبُ رصيدٌ له. */
export const owedOf = (b: { cost: number; paid: number; unattended: number }): number => b.cost - b.paid - b.unattended;
