// **دينُ العلاج الطبيعي بما حُضر لا بما حُدّد** (قرارُ المالك ٢٠٢٦-١٢-٢٢، §4.kg): تُحدَّد له عشرُ جلسات فيدفع واحدةً ويأخذها ثمّ ينقطع —
// «وهو ليس دين فعلي مثل الأطراف». فقيمةُ الجلسات التي **لم يحضرها ولم يدفعها** تخرج من الديون وتُعرض وحدها. قراءةٌ محضة: الكلفةُ
// والمتبقي في ملفّه كما هما، فإن عاد أكمل جلساته ودخل ما يحضره في دينه.
import { PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11 } from "./pricing";

export interface UnattendedStateRow {
  treatmentType: string; bought: number; done: number; price: number | null;
  /** قيمةُ المحضور بالسعر الثابت. */ doneValue?: number;
  /** المُهدى المعروف — لا قيمةَ لباقيه. */ freeKnown?: number;
  /** ما ثبت شراؤه قبل تبدّل الأسعار: دُفع أو حُضر قبله. */ boughtBefore?: number;
}
export interface PhysioUnattended {
  /** قيمةُ ما لم يُحضر ولم يُدفع — خارج الدين. */ amount: number;
  /** عددُها. */ sessions: number;
  /** لا يُعرف كم جلسةً حُدّدت له، فدينُه على كلفته كلِّها كما كان. */ unknown: boolean;
}

/** نوعٌ واحد: ما اشتراه بلا المُهدى المعروف، والباقي منه، وما ثبت شراؤه قبل التبدّل، والسعران. */
interface Kind { paidFor: number; n: number; before: number; known: number; old: number }

/** ثمنُ نوعٍ مقسومٍ على الفترتين، وثمنُ فترةٍ لا تطابقها جلساتُها — بالدينار. */
const SPLIT_COST = 100_000, INEXACT_COST = 50_000;

/**
 * قيمةُ الجلسات الباقية والمحضورة: كم من كلّ نوعٍ اشتُري بالسعر الحاليّ؟ — التوزيعُ **الأقربُ إلى ما قُيّد** قبل تبدّل الأسعار وبعده: ما طابق
 * الفترتين تماماً أوّلاً (الأسعارُ ثابتة)، ثمّ الأقلُّ فرقاً ومعه ثمنٌ لكلّ نوعٍ مقسومٍ على الفترتين ولكلّ فترةٍ لم تطابق — فخدمةٌ في كلّ
 * فترة لا تخترع شراءً قديماً — ثمّ الأقلُّ قيمة. والثمنان اختيرا بمحاكاة شراءٍ بخدماتٍ وخصومات (§4.kg). فنوعٌ قديمٌ اكتمل لا يأخذ كلفةَ نوعٍ جديد (مراجعةُ Codex على #971).
 * وما دُفع أو حُضر قبل التبدّل (`before`) قديمٌ حتماً — فنوعان بالسعر نفسِه لا تتبادل فترتاهما.
 */
function valueSessions(kinds: readonly Kind[], newCost: number, oldCost: number): { left: number; done: number } {
  //  لا كلفةَ قبل التبدّل: كلُّها بالسعر الحاليّ.
  if (kinds.every((k) => k.old === k.known)) {
    return kinds.reduce((v, k) => ({ left: v.left + k.n * k.known, done: v.done + (k.paidFor - k.n) * k.known }), { left: 0, done: 0 });
  }
  //  نوعاً نوعاً، ولكلّ مجموعين أفضلُ توزيعٍ وحده — فالأنواعُ الكثيرة لا تضرب الاحتمالات.
  interface Alloc { atNew: number; atOld: number; split: number; value: number }
  let sums = new Map<number, Alloc>([[0, { atNew: 0, atOld: 0, split: 0, value: 0 }]]);
  for (const k of kinds) {
    const next = new Map<number, Alloc>();
    sums.forEach((s) => {
      for (let c = 0; c <= k.paidFor - k.before; c++) {
        const recent = Math.min(k.n, c); // المحضورُ من الأقدم
        const x: Alloc = { atNew: s.atNew + c * k.known, atOld: s.atOld + (k.paidFor - c) * k.old,
          split: s.split + (c > 0 && c < k.paidFor ? 1 : 0), value: s.value + recent * k.known + (k.n - recent) * k.old };
        const key = x.atNew * 1e8 + x.atOld, was = next.get(key);
        if (!was || x.split < was.split || (x.split === was.split && x.value < was.value)) next.set(key, x);
      }
    });
    sums = next;
  }
  let best: number[] | null = null, all = 0;
  sums.forEach((x) => {
    const gaps = [Math.abs(newCost - x.atNew), Math.abs(oldCost - x.atOld)];
    const off = gaps.filter((g) => g > 0).length;
    const score = [Math.min(1, off), gaps[0] + gaps[1] + SPLIT_COST * x.split + INEXACT_COST * off, x.value];
    const at = best ? score.findIndex((v, j) => v !== best![j]) : 0;
    if (at >= 0 && (!best || score[at] < best[at])) { best = score; all = x.atNew + x.atOld; }
  });
  return { left: best![2], done: all - best![2] };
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
  let doneValue = 0, left = 0; // المحضورُ بسعر يوم شرائه؛ والمُهدى المعروف بلا قيمة، وما حُضر فوق المشترى يُقيَّم.
  const kinds: Kind[] = [];
  for (const r of p.state) {
    const known = PHYSIO_KNOWN_TREATMENT_PRICES[r.treatmentType] ?? 0;
    if (known <= 0) { doneValue += Math.max(0, r.doneValue ?? r.done * (r.price ?? 0)); continue; }
    doneValue += Math.max(0, r.done - r.bought) * known;
    const paidFor = Math.max(0, r.bought - (r.freeKnown ?? 0));
    const n = Math.max(0, paidFor - r.done);
    left += n;
    if (paidFor > 0) kinds.push({ paidFor, n, before: Math.min(paidFor, r.boughtBefore ?? 0), known, old: (since < p.cost ? PHYSIO_PRICES_BEFORE_2026_11[r.treatmentType] : undefined) ?? known });
  }
  const { left: leftValue, done } = valueSessions(kinds, since, p.cost - since);
  doneValue += done;
  const amount = Math.max(0, Math.min(unpaid, p.cost - doneValue, leftValue));
  const sessions = amount > 0 ? Math.ceil(amount / (leftValue / left)) : 0;
  const unknown = p.source !== "plan" && p.source !== "cost" && unpaid - amount > Math.max(0, doneValue - p.paid);
  return { amount, sessions, unknown };
}

/** ما على المريض فعلاً — والسالبُ رصيدٌ له. */
export const owedOf = (b: { cost: number; paid: number; unattended: number }): number => b.cost - b.paid - b.unattended;
