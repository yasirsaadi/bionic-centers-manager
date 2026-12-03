// **ما دفعه المريض وما أُهدي له من جلسات العلاج الطبيعي** — لصفحة المريض (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ١١).
//
// «دفعتَ ثمن N جلسة» و«لديك M جلسة مجانية مهداة من الدكتور ياسر الساعدي»، **والمدفوعُ يُستهلك أوّلاً ثمّ الهدية**، والباقي منهما منفصلاً.
// الحسابُ نفسُه في نصّ «استهلك ما دفعه» (`consumedPaidText` في `shared/patient_refunds.ts`) لكلّ نوعٍ وحده: الهديةُ = min(المشترى، سطورُ «مجاني»
// المعروفة)، والمدفوعُ = المشترى − الهدية، والمحضورُ يأكل المدفوعَ ثمّ الهدية.
// **وبلا سطور «مجاني» لا هديةَ تُقال للمريض** — لا تقديرَ من المال (ذاك تقديرٌ للموظّف لا حقيقةٌ تُعرض للمريض).
// المدخلُ صفوفُ `physioSessionStateTx` (server/patient_refunds/store.ts): المشترى صافٍ من المُرجَع، والهديةُ الملغاة خارجةٌ من `freeKnown`.

export interface PhysioPaidGiftInput { treatmentType: string; bought: number; done: number; freeKnown?: number | null }

export interface PhysioPaidGiftRow {
  treatmentType: string;
  /** المشترى كلُّه (مدفوعٌ ومهدى). */ bought: number;
  /** المهدى منه. */ gifted: number;
  /** المدفوع منه. */ paid: number;
  /** المحضورُ كلُّه. */ done: number;
  /** ما حُضر من المدفوع. */ paidDone: number;
  /** ما حُضر من المهدى. */ giftDone: number;
  /** الباقي من المدفوع. */ paidRemaining: number;
  /** الباقي من المهدى. */ giftRemaining: number;
  /** ما حُضر فوق المشترى. */ over: number;
}

export interface PhysioPaidGiftTotals {
  bought: number; gifted: number; paid: number; done: number; paidDone: number; giftDone: number;
  paidRemaining: number; giftRemaining: number; over: number;
}

const n0 = (v: unknown): number => Math.max(0, Math.floor(Number(v) || 0));

export function physioPaidGiftSplit(rows: readonly PhysioPaidGiftInput[]): PhysioPaidGiftRow[] {
  return rows.map((r) => {
    const bought = n0(r.bought);
    const done = n0(r.done);
    const gifted = Math.min(bought, n0(r.freeKnown));
    const paid = bought - gifted;
    const paidDone = Math.min(done, paid);
    const giftDone = Math.min(gifted, Math.max(0, done - paid));
    return {
      treatmentType: String(r.treatmentType ?? ""),
      bought, gifted, paid, done, paidDone, giftDone,
      paidRemaining: paid - paidDone,
      giftRemaining: gifted - giftDone,
      over: Math.max(0, done - bought),
    };
  });
}

export function physioPaidGiftTotals(rows: readonly PhysioPaidGiftRow[]): PhysioPaidGiftTotals {
  const t: PhysioPaidGiftTotals = { bought: 0, gifted: 0, paid: 0, done: 0, paidDone: 0, giftDone: 0, paidRemaining: 0, giftRemaining: 0, over: 0 };
  for (const r of rows) for (const k of Object.keys(t) as (keyof PhysioPaidGiftTotals)[]) t[k] += r[k];
  return t;
}

/** «جلسة واحدة» · «جلستين» · «٣ جلسات» · «١١ جلسة» — بأرقامٍ إنكليزية. */
export function sessionsPhrase(n: number): string {
  const k = n0(n);
  if (k === 1) return "جلسة واحدة";
  if (k === 2) return "جلستين";
  if (k >= 3 && k <= 10) return `${k} جلسات`;
  return `${k} جلسة`;
}

/**
 * العددُ مع الصفتين بعد «لديك» (مرفوعٌ): «جلسة واحدة مجانية مهداة» · «جلستان مجانيتان مهداتان» · «3 جلسات مجانية مهداة» · «11 جلسة مجانية مهداة».
 * (`sessionsPhrase` منصوبةٌ لـ«دفعتَ ثمن…»؛ والمثنّى بعد «لديك» يُرفع وتتبعه الصفتان.)
 */
export function giftPhrase(n: number): string {
  const k = n0(n);
  if (k === 1) return "جلسة واحدة مجانية مهداة";
  if (k === 2) return "جلستان مجانيتان مهداتان";
  return `${sessionsPhrase(k)} مجانية مهداة`;
}

/** سطرا المالك بحرفه — والهديةُ لا تُقال إن لم تُعرف. */
export function physioPaidGiftLines(t: PhysioPaidGiftTotals): { paid: string | null; gift: string | null } {
  return {
    paid: t.paid > 0 ? `دفعتَ ثمن ${sessionsPhrase(t.paid)}` : null,
    gift: t.gifted > 0 ? `لديك ${giftPhrase(t.gifted)} من الدكتور ياسر الساعدي` : null,
  };
}
