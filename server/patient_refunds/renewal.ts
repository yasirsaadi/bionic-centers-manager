// **آخرُ تجديد** (قرارُ المالك ٢٠٢٦-١٢-٢٣، §4.hs التكملة ٦) — حسابٌ محض: من سجلّ القسم يُعرف متى اشترى المريضُ كلَّ نوع، وما دُفع لآخر شراء،
// وما حضره بعده. فالاسترجاعُ يُحسب عليه وحده: ما بقي قبل التجديد لا يُسترجع، وما حُضر قبله لا يُخصم.
//
// **والتجديدُ شراءٌ لا قسط**: الشراءُ يرفع كلفةَ القسم، والقسطُ يسدّد ديناً قائماً. فصفُّ دفعةٍ يحمل نوعاً وعدداً شراءٌ إن ارتفعت الكلفةُ في
// يومه أو لم يكن على القسم دينٌ يغطّيه، وإلّا فهو قسطٌ (نافذةُ الدفعة قبل ٢٠٢٦-١١-٣٠ كانت تُلزم القسطَ بنوعٍ وعدد — §4.hm).
import { physioRefundPrices, type PhysioRefundSessionRow, type PhysioRenewal, type ReturnedSessions } from "@shared/patient_refunds";
import { PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11, parsePlanFromText } from "@shared/pricing";
import { isNonSessionVisit } from "@shared/physio_sheet_view";
import type { PhysioSessionState } from "./session_state";

/** `at` لحظتُه في يومه (نصٌّ زمنيّ يُقارَن حرفياً) — تفصل استرجاعاً سبق شراءً في اليوم نفسِه. */
export interface RenewalInput {
  /** كلفةُ القسم الآن. */ caseCost: number;
  /** دفعاتُ القسم بترتيب التاريخ (والاسترجاعُ سالب)؛ `returned` ما أُرجع به من طلبه المعتمَد. */
  payments: readonly { type: string | null; sessions: number | null; free: boolean; returned: readonly ReturnedSessions[]; amount: number; day: string; at?: string }[];
  visits: readonly { treatmentType: string | null; details: string | null; notes: string | null; day: string; at?: string }[];
  /** قيودُ كلفة القسم. */
  costs: readonly { amount: number; source: string; notes: string | null; day: string; at?: string }[];
}

/** شراءٌ واحد: نوعٌ في يوم (شراءان للنوع نفسِه في اليوم نفسِه تجديدٌ واحد). `sessions = null` حين لا يقول السجلُّ العدد. */
interface Purchase { type: string; day: string; /** أوّلُ تسجيله. */ at?: string; sessions: number | null; value: number; paid: number; /** ما قُبض في يومه له. */ money: number }

/** أَسبق الاسترجاعُ (أو التخفيض) هذا الشراء؟ — باليوم ثمّ باللحظة، فاسترجاعُ البكج القديم صباحاً لا يأكل بكجاً اشتُري ظهراً (مراجعةُ Codex على #973). */
const precedes = (e: { day: string; at?: string }, p: { day: string; at?: string }) =>
  e.day < p.day || (e.day === p.day && !!e.at && !!p.at && e.at < p.at);
/** وهديةُ الصباح من البكج القديم — **إلّا ما كُتب مع الشراء نفسِه**: صفُّ الهدية قد يسبقه بلحظات (ساعةُ التطبيق غيرُ ساعة القاعدة)، فدقيقتان سماح. */
const SAME_SAVE_MS = 2 * 60_000;
const msOf = (at: string) => Date.parse(at.replace(" ", "T") + "Z");
const giftPrecedes = (e: { day: string; at?: string }, p: { day: string; at?: string }) =>
  e.day < p.day || (precedes(e, p) && msOf(p.at!) - msOf(e.at!) > SAME_SAVE_MS);
const earliest = (a: string | undefined, b: string | undefined) => (a && b ? (a < b ? a : b) : a || b);

//  القيدُ الافتتاحيّ كلفةٌ قديمة بلا يومٍ حقيقيّ، ونقلُ الفرع رصيدٌ لا بيع، و`session_backfill` دفعةٌ أُعطيت كلفتَها بترحيل ٠٣٤ فلا يُثبت شراءً.
const NOT_A_SALE = new Set(["opening", "branch_split", "session_backfill"]);
const SETTLE_TAGS = new Set(["", "علاج طبيعي", "غير محدد"]);
const priceFor = (type: string, day: string) =>
  physioRefundPrices(day, PHYSIO_KNOWN_TREATMENT_PRICES, PHYSIO_PRICES_BEFORE_2026_11)[type] ?? 0;
/** نوعُ جلساتٍ يُشترى — «استشارة طبية» وما لا سعرَ له ليس جلسات. */
const isSessionType = (t: string) => t !== "استشارة طبية" && (PHYSIO_KNOWN_TREATMENT_PRICES[t] ?? 0) > 0;

/** «جلسات علاج إضافية - روبوت (10 جلسة) (تكلفة: …)» — سطرُ «إضافة خدمة جديدة»؛ والهديةُ ليست شراءً، **ولا خدمةٌ أُهديت كلُّها** (كلفتُها صفر بلا كلمة «هدية» — مراجعةُ Codex على #973). */
function soldOfServiceVisit(v: { details: string | null; notes: string | null }): { type: string; n: number; cost: number | null } | null {
  if (v.details !== "خدمة جديدة" || !v.notes) return null;
  const m = v.notes.match(/^.*? - (.+?) \((\d+) جلسة( هدية)?\)(?: \(تكلفة: ([\d,]+) د\.ع\))?/);
  const cost = m?.[4] == null ? null : Number(m[4].replace(/,/g, ""));
  return m && !m[3] && cost !== 0 && isSessionType(m[1]) && Number(m[2]) > 0 ? { type: m[1], n: Number(m[2]), cost } : null;
}
/** «الكلفة والجلسات: روبوت (10 جلسات)، …» — والقديمُ بلا أعداد: لنوعٍ واحد تُقرأ من الكلفة إن قسمت على سعره، وإلّا مجهولة. */
function soldOfPricing(c: { amount: number; notes: string | null; day: string }): { type: string; n: number | null }[] {
  const text = String(c.notes ?? "").replace(/^الكلفة والجلسات:\s*/, "");
  const counted = parsePlanFromText(text).filter((e) => isSessionType(e.treatmentType));
  if (counted.length) return counted.map((e) => ({ type: e.treatmentType, n: e.sessionCount }));
  const types = Array.from(new Set(text.split("،").map((t) => t.trim()).filter(isSessionType)));
  const price = types.length === 1 ? priceFor(types[0], c.day) : 0;
  return types.map((type) => ({ type, n: price > 0 && c.amount % price === 0 ? c.amount / price : null }));
}

function purchasesOf(input: RenewalInput): Purchase[] {
  type Seen = { rows: number | null; service: number | null; pricing: number | null; pricingUnknown: boolean; money: number; cost: number; at?: string; paidAt?: string };
  const seen = new Map<string, Seen>();
  const at = (type: string, day: string) => {
    const k = `${day}|${type}`;
    if (!seen.has(k)) seen.set(k, { rows: null, service: null, pricing: null, pricingUnknown: false, money: 0, cost: 0 });
    return seen.get(k)!;
  };
  const sales = input.costs.filter((c) => c.amount > 0 && !NOT_A_SALE.has(c.source));
  const typesSold = new Map<string, Set<string>>();
  const sold = (type: string, day: string) => typesSold.set(day, (typesSold.get(day) ?? new Set<string>()).add(type));
  for (const v of input.visits) {
    const s = soldOfServiceVisit(v);
    if (s) { const e = at(s.type, v.day); e.service = (e.service ?? 0) + s.n; e.cost += s.cost ?? 0; e.at = earliest(e.at, v.at); sold(s.type, v.day); }
  }
  for (const c of sales) {
    if (c.source !== "physio_pricing") continue;
    const list = soldOfPricing(c);
    const weight = (s: { type: string; n: number | null }) => (s.n ?? 1) * priceFor(s.type, c.day);
    const total = list.reduce((sum, s) => sum + weight(s), 0);
    for (const s of list) {
      const e = at(s.type, c.day);
      if (total > 0) e.cost += (c.amount * weight(s)) / total;
      if (s.n == null) e.pricingUnknown = true; else e.pricing = (e.pricing ?? 0) + s.n;
      e.at = earliest(e.at, c.at);
      sold(s.type, c.day);
    }
  }
  //  اشتُري النوعُ قبل هذا اليوم أو فيه؟ — وأوّلُ دفعةٍ لنوعٍ شراؤه الأوّل دائماً.
  const known = (type: string, day: string) => Array.from(seen.keys()).some((k) => k.endsWith(`|${type}`) && k.slice(0, k.indexOf("|")) <= day);
  let paidBefore = 0;
  for (const p of input.payments) {
    const type = String(p.type ?? "").trim();
    if (!p.free && p.amount >= 0 && Number(p.sessions) > 0 && isSessionType(type)) {
      //  كلفةُ القسم قبل يوم الدفعة: ما كُتب فيه أو بعده يخرج، فلا يُحسب ثمنُ الشراء نفسِه ديناً قبله.
      const costBefore = input.caseCost - input.costs.reduce((s, c) => s + (c.source !== "opening" && c.source !== "branch_split" && c.day >= p.day ? c.amount : 0), 0);
      const named = typesSold.get(p.day);
      const soldToday = named ? named.has(type) : sales.some((c) => c.day === p.day);
      if (soldToday || (p.amount > 0 && (!known(type, p.day) || costBefore - paidBefore < p.amount))) {
        const e = at(type, p.day);
        e.rows = (e.rows ?? 0) + Math.floor(Number(p.sessions));
        e.money += p.amount; e.paidAt = earliest(e.paidAt, p.at);
      }
    }
    paidBefore += p.amount;
  }
  const out = Array.from(seen, ([k, e]): Purchase => {
    const day = k.slice(0, k.indexOf("|")); const type = k.slice(k.indexOf("|") + 1);
    //  صفُّ الدفعة أصدق (يُصحَّح)، ثمّ سطرُ الخدمة؛ و«الكلفة والجلسات» بلا صفّ دفعة: تُجمع مع الخدمة، ولا تُجمع مع قسطٍ يحمل عددَها في يومها.
    const entry = e.rows ?? e.service;
    const sessions = e.service != null ? (entry ?? 0) + (e.pricing ?? 0)
      : e.pricing != null ? Math.max(e.pricing, entry ?? 0) : e.pricingUnknown ? null : entry;
    //  لحظةُ البيع من زيارته أو قيده (ساعةُ الخادم)، وتاريخُ الدفعة احتياطٌ لأنّه يُعدَّل.
    return { type, day, at: e.at ?? e.paidAt, sessions, value: e.cost, paid: 0, money: e.money };
  }).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  //  **ثمنُ كلّ شراء**: كلفتُه المكتوبة في زيارته أو قيده (فلكلّ نوعٍ خصمُه — مراجعةُ Codex على #973)، وما بقي من كلفة يومه على ما لا كلفةَ
  //  مكتوبةً له بالسعر الثابت، وبلا قيد كلفةٍ ما دُفع فيه أو سعرُه الثابت.
  for (const day of Array.from(new Set(out.map((p) => p.day)))) {
    const same = out.filter((p) => p.day === day);
    const fixed = (p: Purchase) => (p.sessions ?? 1) * priceFor(p.type, p.day);
    const cost = sales.filter((c) => c.day === day).reduce((s, c) => s + c.amount, 0);
    const known = same.reduce((s, p) => s + p.value, 0);
    if (cost > 0 && known > cost) for (const p of same) p.value *= cost / known;
    const rest = Math.max(0, cost - known);
    const bare = same.filter((p) => p.value <= 0);
    const target = bare.length ? bare : same;
    const total = target.reduce((s, p) => s + fixed(p), 0);
    for (const p of target) p.value += rest > 0 && total > 0 ? (rest * fixed(p)) / total : p.value > 0 ? 0 : p.money || fixed(p);
    for (const p of same) p.value = Math.round(p.value);
  }
  return out;
}

/** المالُ على الشراءات: دفعةُ يوم الشراء له، والقسطُ للأقدم ديناً أوّلاً، والاسترجاعُ وتخفيضُ الكلفة من الأحدث. */
function settle(input: RenewalInput, purchases: Purchase[]): Purchase {
  const reductions = input.costs.filter((c) => c.amount < 0 && c.source !== "branch_split");
  const base: Purchase = { type: "", day: "", sessions: null, paid: 0, money: 0,
    value: Math.max(0, input.caseCost - purchases.reduce((s, p) => s + p.value, 0) - reductions.reduce((s, c) => s + c.amount, 0)) };
  const all = [base, ...purchases];
  const takeNewest = (field: "value" | "paid", amount: number, e: { day: string; at?: string }, prefer: (p: Purchase) => boolean) => {
    let left = amount;
    const open = all.filter((p) => !precedes(e, p)).reverse();
    for (const p of [...open.filter(prefer), ...open.filter((x) => !prefer(x))]) {
      const k = Math.min(left, p[field]); p[field] -= k; left -= k;
    }
  };
  //  **الاسترجاعُ على أنواع جلساته بقيمتها** — مالاً وكلفةً معاً (مراجعةُ Codex على #973): لو نقصت كلفةُ نوعٍ ومالُ آخر لبدا دفعٌ زائدٌ وهميّ
  //  يُسترجع بلا جلسات. وتخفيضُ كلفته في معاملته نفسِها فلحظتُهما واحدة، والقديمُ بيومه ومبلغه.
  const takeRefund = (field: "value" | "paid", amount: number, e: RenewalInput["payments"][number]) => {
    const parts = e.returned.map((x) => ({ type: x.treatmentType, w: Math.max(0, (Number(x.sessionCount) || 0) - (Number(x.giftCut) || 0)) * priceFor(x.treatmentType, e.day) }))
      .filter((x) => x.w > 0);
    const total = parts.reduce((s, x) => s + x.w, 0);
    if (!parts.length) { takeNewest(field, amount, e, () => true); return; }
    let left = amount;
    parts.forEach((x, i) => {
      const k = i === parts.length - 1 ? left : Math.round((amount * x.w) / total);
      takeNewest(field, k, e, (p) => p.type === x.type); left -= k;
    });
  };
  const refunds = input.payments.filter((p) => p.amount < 0);
  for (const c of reductions) {
    const i = c.source !== "refund_cost_reduction" ? -1
      : [(p: typeof refunds[number]) => !!p.at && p.at === c.at, (p: typeof refunds[number]) => p.day === c.day && p.amount === c.amount]
        .reduce((found, same) => (found >= 0 ? found : refunds.findIndex(same)), -1);
    if (i >= 0) takeRefund("value", -c.amount, refunds.splice(i, 1)[0]);
    else takeNewest("value", -c.amount, c, () => true);
  }
  for (const p of input.payments) {
    if (p.amount < 0) {
      takeRefund("paid", -p.amount, p);
      continue;
    }
    if (p.amount === 0) continue;
    const type = String(p.type ?? "").trim();
    if (!SETTLE_TAGS.has(type) && !isSessionType(type)) { base.paid += p.amount; continue; }
    const own = Number(p.sessions) > 0 ? all.find((x) => x.type === type && x.day === p.day) : undefined;
    if (own) { own.paid += p.amount; continue; }
    let left = p.amount;
    const open = all.filter((x) => x.day <= p.day);
    for (const x of open) { const k = Math.min(left, Math.max(0, x.value - x.paid)); x.paid += k; left -= k; }
    open[open.length - 1].paid += left;
  }
  //  ما زاد على شراءٍ سدّد ما بعده — رصيدٌ قديم غطّى التجديدَ فهو ثمنُه.
  all.forEach((p, i) => {
    for (const x of all.slice(i + 1)) {
      const k = Math.min(Math.max(0, p.paid - p.value), Math.max(0, x.value - x.paid)); p.paid -= k; x.paid += k;
    }
  });
  return base;
}

/**
 * **أساسُ الاسترجاع على آخر تجديد** — أو `null` حين لا تجديدَ في القسم (كلُّ نوعٍ اشتُري مرّةً واحدة) فيبقى الحسابُ كما كان.
 * آخرُ شراءٍ **لكلّ نوع**: من جدّد الروبوت وحده تبقى جلساتُ أجهزته بحسابها.
 */
export function physioRenewalFrom(input: RenewalInput, state: readonly PhysioSessionState[]): PhysioRenewal | null {
  let purchases = purchasesOf(input);
  //  **بيعٌ أُلغي** — لا دفعةَ له ولا بعده وخُفّضت الكلفةُ بعده بثمنه: ليس تجديداً. **وتخفيضُه يخرج معه** (مراجعةُ Codex على #973): وإلّا طُرح
  //  ثانيةً من ثمن الشراء الذي قبله فبدت دفعتُه دفعاً زائداً يُسترجع بلا جلسات. والأحدثُ أوّلاً، وكلُّ تخفيضٍ يُلغي بيعاً واحداً.
  const costs = input.costs.map((c) => ({ ...c }));
  for (const p of [...purchases].reverse()) {
    if (p.money > 0 || p.value <= 0 || input.payments.some((x) => x.amount > 0 && !precedes(x, p))) continue;
    const cuts = costs.filter((c) => c.amount < 0 && !precedes(c, p) && c.source !== "branch_split" && c.source !== "refund_cost_reduction");
    if (-cuts.reduce((s, c) => s + c.amount, 0) < p.value) continue;
    let left = p.value;
    for (const c of cuts) { const k = Math.min(left, -c.amount); c.amount += k; left -= k; }
    purchases = purchases.filter((x) => x !== p);
  }
  const last = new Map<string, string>();
  const count = new Map<string, number>();
  for (const p of purchases) { last.set(p.type, p.day); count.set(p.type, (count.get(p.type) ?? 0) + 1); }
  if (!Array.from(count.values()).some((n) => n > 1)) return null;
  const base = settle({ ...input, costs }, purchases);
  const live = purchases.filter((p) => last.get(p.type) === p.day);
  const renewed = (t: string) => (count.get(t) ?? 0) > 1;
  const latestDay = live.reduce((d, p) => (p.day > d ? p.day : d), "");
  //  كلفةٌ بلا يومِ شراءٍ معروف: للنوع الذي لم يُجدَّد إن كان أوّلَ ما اشتُري، وإلّا فهي ممّا قبل التجديد.
  const baseLive = purchases.filter((p) => p.day === purchases[0].day).every((p) => !renewed(p.type));

  /**
   * **المُهدى ممّا بقي قبل التجديد** (مراجعةُ Codex على #973): سطورُ «مجاني» المعروفة، أو ما لا يغطّيه ثمنُ الشراءات السابقة بالسعر الثابت بعد
   * محضورها — فهديةٌ سُجّلت خصماً («١٤ جلسة بـ٣٥٠ ألفاً») تُلغى كغيرها. والثمنُ لا المدفوع: ما اشتُري بالدَّين يبقى، وكلفةٌ بلا يومٍ معروف تُحسب للمريض.
   */
  const olderGiftsOf = (type: string, older: number, known: number, doneBefore: number): number => {
    const past = purchases.filter((p) => p.type === type && p.day !== last.get(type));
    const price = Math.min(...past.map((p) => priceFor(p.type, p.day)));
    if (!past.length || !(price > 0)) return Math.min(older, known);
    const covered = Math.floor((past.reduce((s, p) => s + p.value, 0) + base.value) / price);
    return Math.min(older, Math.max(known, older - Math.max(0, covered - doneBefore)));
  };

  const rows: PhysioRefundSessionRow[] = [];
  const items: PhysioRenewal["items"] = [];
  for (const r of state) {
    const p = live.find((x) => x.type === r.treatmentType);
    //  والجلسةُ التي سبقت التجديدَ في يومه من البكج القديم.
    const doneSince = (from: { day: string; at?: string }) => input.visits.filter((v) => !isNonSessionVisit(v) && (v.treatmentType || "غير محدد") === r.treatmentType && !precedes(v, from)).length;
    if (p && !renewed(p.type)) { rows.push(r); continue; }
    if (!p) {
      //  جلساتٌ بلا شراءٍ معروف لنوعها: يُخصم ما حُضر منها منذ آخر تجديد، وما بقي منها سابقٌ له فلا يُسترجع.
      const done = doneSince({ day: latestDay });
      rows.push({ treatmentType: r.treatmentType, bought: done, done, remaining: 0, pending: 0, available: 0, price: r.price, doneValue: done * (r.price ?? 0), freeKnown: 0, lots: [],
        olderRemaining: r.remaining, olderGifts: Math.min(r.remaining, r.freeKnown ?? 0) });
      continue;
    }
    const gifts = input.payments.filter((x) => !giftPrecedes(x, p)).reduce((s, x) => s + (x.free && String(x.type ?? "").trim() === r.treatmentType ? Math.max(0, Number(x.sessions) || 0) : 0), 0);
    const back = input.payments.filter((x) => !precedes(x, p)).flatMap((x) => x.returned).filter((x) => x.treatmentType === r.treatmentType);
    const returned = back.reduce((s, x) => s + Math.max(0, (Number(x.sessionCount) || 0) - (Number(x.olderGifts) || 0)), 0);
    const giftsBack = back.reduce((s, x) => s + Math.max(0, (Number(x.giftCut) || 0) - (Number(x.olderGifts) || 0)), 0);
    const attended = doneSince(p);
    const bought = p.sessions == null ? attended + r.remaining : Math.max(0, p.sessions + gifts - returned);
    //  ولا يُرجَع ما ليس في العدّاد: من حضر أكثرَ ممّا اشترى قبل التجديد فقد أخذ الزائدَ من جلسات تجديده.
    const remaining = Math.min(r.remaining, Math.max(0, bought - attended));
    const done = Math.max(attended, bought - remaining);
    const price = priceFor(p.type, p.day);
    const older = Math.max(0, r.remaining - remaining);
    const freeKnown = Math.min(bought, Math.max(0, gifts - giftsBack));
    rows.push({ treatmentType: r.treatmentType, bought, done, remaining, pending: r.pending, available: Math.max(0, remaining - r.pending),
      price, doneValue: done * price, freeKnown, lots: [],
      olderRemaining: older, olderGifts: olderGiftsOf(p.type, older, Math.max(0, (r.freeKnown ?? 0) - freeKnown), Math.max(0, r.done - attended)) });
    items.push({ treatmentType: p.type, day: p.day, sessions: p.sessions, gifts, paid: p.paid, cost: p.value });
  }
  return {
    items, rows,
    paid: live.reduce((s, p) => s + p.paid, 0) + (baseLive ? base.paid : 0),
    cost: live.reduce((s, p) => s + p.value, 0) + (baseLive ? base.value : 0),
  };
}
