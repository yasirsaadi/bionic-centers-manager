// جلساتُ قسم العلاج الطبيعي لكلّ نوعٍ وقيمةُ محضورها — **حسابٌ محض** من صفوفٍ مقروءة (§4.hs)، يقرؤه الاسترجاعُ لمريضٍ واحد
// (`physioSessionStateTx`) و«الديون» لكلّ المرضى دفعةً (`server/physio_debt.ts`، §4.kg) — فلا قاعدتان لقيمة ما حُضر.
import { PHYSIO_PRICE_SWITCH_DAY, physioRefundPrices, type ReturnedSessions } from "@shared/patient_refunds";
import { PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11, resolvePurchasedSessions } from "@shared/pricing";
import { physioSessionRows } from "@shared/physio_sheet_view";

export interface PhysioSessionState {
  treatmentType: string; bought: number; done: number; remaining: number;
  /** معلَّقٌ في طلباتِ استرجاعٍ أخرى على الحالة. */
  pending: number;
  /** ما يجوز إرجاعُه الآن: الباقي غيرُ المحضور ناقصاً المعلَّق. */
  available: number;
  price: number | null;
  /** قيمةُ المحضور بالسعر الثابت بدفعات الشراء (§4.hs). */ doneValue?: number;
  /** جلساتٌ مُهداة معروفة من سطر «مجاني». */ freeKnown?: number;
  /** دفعاتُ الشراء الباقية بأسعارها، الأحدثُ أوّلاً (§4.hs التكملة). */ lots?: { n: number; price: number }[];
  /** ما دُفع قبل تبدّل الأسعار ولم يُرجَع (§4.kg). */ boughtBefore?: number;
}

export interface PhysioStateInput {
  physioPlan: unknown; treatmentTypeText: string | null; caseCost: number;
  /** يومُ أوّل دفعةٍ موجبة للقسم — جدولُ أسعاره. */ firstPaidDay: string | null;
  /** دفعاتُ القسم بترتيب التاريخ. */
  payments: readonly { id: number; payment_treatment_type: string | null; session_count: number | null; is_free_sessions: boolean | null; returned_sessions: unknown;
    amount: number | null; day: string | null }[];
  visits: readonly { treatment_type: string | null; details: string | null; notes: string | null }[];
  approvedReturns: readonly { payment_id: number; sessions_returned: unknown }[];
  pending: readonly { sessions_returned: unknown }[];
}

export function physioSessionStateFrom(input: PhysioStateInput) {
  const prices = physioRefundPrices(input.firstPaidDay, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11);
  //  **دفعاتُ الشراء بأسعار أيّامها** (مراجعةُ §4.hs): ما اشتُري في تشرين الأول بخمسةٍ وعشرين وفي تشرين الثاني بخمسةٍ وثلاثين — المحضورُ يُقيَّم
  //  بالأقدم أوّلاً، وما زاد على الدفعات (خطّةٌ أو كلفة) بسعر القسم. وسطرٌ بنوعين معاً لا يُقسم فلا يُعدّ دفعة.
  const lots: Record<string, { n: number; price: number; before: boolean }[]> = {};
  const freeKnown: Record<string, number> = {};
  //  قيمةُ ما اشتُري قبل تبدّل الأسعار وأُرجع بعده — تخفيضُه من كلفة الفترة القديمة (§4.kg).
  let oldReturnedLate = 0;
  const returnedByPayment = new Map<number, unknown>(input.approvedReturns.map((r) => [Number(r.payment_id), r.sessions_returned]));
  for (const x of input.payments) {
    //  **المُرجَعُ سابقاً** (المدفوعُ منه بلا المُهدى الملغى) يخرج من أحدث دفعةٍ كانت قائمةً يومَ استرجاعه (مراجعةُ Codex على #835).
    const back0 = returnedByPayment.has(Number(x.id)) ? returnedByPayment.get(Number(x.id)) : x.returned_sessions;
    for (const e of (Array.isArray(back0) ? back0 : []) as ReturnedSessions[]) {
      let back = Math.max(0, (Number(e?.sessionCount) || 0) - (Number(e?.giftCut) || 0));
      //  **الهديةُ الملغاة لا تبقى هدية** (مراجعةُ Codex على #838): ما أُلغي من المُهدى مع استرجاعٍ سابق يخرج من سطور «مجاني» المعروفة.
      //  **والملغى يخرج ممّا كان مُهدىً يومَ الاسترجاع وحده** (مراجعةُ Codex على #839): الدفعاتُ هنا بترتيب تواريخها، فهديةٌ تُمنح بعده
      //  لا يأكلها إلغاءٌ سبقها — كان يُطرح من مجموع الهدايا آخراً، فهديةٌ جديدة تُقرأ مدفوعةً حتى «يُستنفد» إلغاءٌ قديم لهديةٍ مقدَّرة.
      if (e?.treatmentType) freeKnown[e.treatmentType] = Math.max(0, (freeKnown[e.treatmentType] ?? 0) - Math.max(0, Math.floor(Number(e?.giftCut) || 0)));
      const ls = e?.treatmentType ? lots[e.treatmentType] ?? [] : [];
      for (let i = ls.length - 1; i >= 0 && back > 0; i--) { 
        const k = Math.min(back, ls[i].n); ls[i].n -= k; back -= k;
        if (ls[i].before && x.day != null && x.day >= PHYSIO_PRICE_SWITCH_DAY) oldReturnedLate += k * ls[i].price;
      }
    }
    const t = String(x.payment_treatment_type ?? "").trim();
    const n = Math.max(0, Math.floor(Number(x.session_count) || 0));
    if (!t || n <= 0) continue;
    if (x.is_free_sessions === true) { freeKnown[t] = (freeKnown[t] ?? 0) + n; continue; }
    if (Number(x.amount) <= 0) continue;
    const table = physioRefundPrices(x.day, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11);
    if (table[t] == null) continue;
    (lots[t] ??= []).push({ n, price: table[t], before: x.day != null && x.day < PHYSIO_PRICE_SWITCH_DAY });
  }
  const plan = Array.isArray(input.physioPlan) ? (input.physioPlan as any[]) : null;
  const bought = resolvePurchasedSessions({
    plan, treatmentTypeText: input.treatmentTypeText,
    caseCost: input.caseCost,
    paymentSessions: input.payments.map((x) => ({
      treatmentType: x.payment_treatment_type, sessionCount: x.session_count, isFree: x.is_free_sessions === true,
      returned: Array.isArray(x.returned_sessions) ? (x.returned_sessions as any[]) : null,
    })),
  });
  const pendingBy: Record<string, number> = {};
  for (const r of input.pending) {
    for (const x of (Array.isArray(r.sessions_returned) ? r.sessions_returned : []) as ReturnedSessions[]) {
      pendingBy[x.treatmentType] = (pendingBy[x.treatmentType] ?? 0) + (Number(x.sessionCount) || 0);
    }
  }
  const state: PhysioSessionState[] = physioSessionRows(bought.byType,
    input.visits.map((v) => ({ treatmentType: v.treatment_type, details: v.details, notes: v.notes })))
    .map((r) => {
      const remaining = Math.max(0, r.remaining);
      const pending = pendingBy[r.type] ?? 0;
      return { treatmentType: r.type, bought: r.bought, done: r.done, remaining, pending,
        available: Math.max(0, remaining - pending), price: prices[r.type] ?? null } as PhysioSessionState;
    });
  //  **نوعٌ بلا سعرٍ ثابت** («غير محدد» وما لا يُعرف) يأخذ أعلى سعرٍ ثابت بين أنواع القسم المشتراة، أو أدنى سعرٍ في الجدول —
  //  لا ما دفعه ÷ ما اشتراه (المشترى يضمّ الهدية فيُخفّض السعرَ ويفتح الاسترجاع).
  const pricedBought = state.filter((r) => r.price != null && r.price > 0 && r.bought > 0).map((r) => r.price as number);
  const tableMin = Math.min(...Object.values(prices).filter((v) => v > 0));
  for (const r of state) {
    if (r.price == null || r.price <= 0) r.price = pricedBought.length ? Math.max(...pricedBought) : (Number.isFinite(tableMin) ? tableMin : null);
    let d = Math.max(0, r.done);
    let v = 0;
    const left: { n: number; price: number }[] = [];
    for (const lot of lots[r.treatmentType] ?? []) {
      const k = Math.min(d, lot.n); v += k * lot.price; d -= k;
      if (lot.n - k > 0) left.push({ n: lot.n - k, price: lot.price });
    }
    r.doneValue = v + d * (r.price ?? 0);
    r.freeKnown = freeKnown[r.treatmentType] ?? 0;
    //  **الباقي بسعر دفعاته غير المستهلكة** (مراجعتا Codex على #834 و#835): من اشترى عشراً بـ٢٥ ألفاً وعشراً بـ٣٥ وحضر ثماني عشرة
    //  فالجلستان الباقيتان من دفعة ٣٥ — لا بسعر أوّل دفعة ولا بمتوسّطٍ مقرَّب. المُرجَعُ سابقاً خرج من دفعاته أعلاه، والمحضورُ من الأقدم، وما بقي يُعطى دفعاتٍ بأسعارها الأحدثُ أوّلاً؛ وما زاد على الدفعات (هديةٌ أو خطّة) بسعر القسم كما كان.
    r.lots = left.reverse();
    r.boughtBefore = (lots[r.treatmentType] ?? []).reduce((s, l) => s + (l.before ? l.n : 0), 0);
  }
  return { state, hasPlan: bought.source === "plan", source: bought.source, oldReturnedLate };
}
