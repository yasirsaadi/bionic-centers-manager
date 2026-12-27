//  كم جلسةَ علاجٍ طبيعي غطّاها ما دفعه المريض فعلاً — قاعدةٌ واحدة لأداة المساعد (§4.ki) ولجدول «المرضى الجدد» (§4.kj التكملة).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { physioPaidGiftSplit } from "@shared/physio_paid_gift";
import { physioSessionStateFrom } from "../patient_refunds/session_state";

const rows = async (q: any): Promise<any[]> => ((await db.execute(q)) as any).rows ?? [];

/**
 * كم جلسةً غطّاها المال: المدفوعُ يمشي على الجلسات (بلا المهداة) **بترتيب شرائها وبسعر كلّ دفعة** (مراجعةُ Codex على #981) — فمَن اشترى قبل تبدّل
 * الأسعار وبعده لا تُقيَّم جلساتُه كلُّها بالسعر القديم. والثمنُ الأقلُّ من كلفة القسم وسعر جلساته: الخصمُ يُحسب لصاحبه، وكلفةُ خدمةٍ أخرى لا تُنقص جلساته.
 */
export function sessionsCoveredByMoney(p: { cost: number; paid: number; sessions: readonly { n: number; price: number | null }[] }): number {
  const total = p.sessions.reduce((s, x) => s + x.n, 0);
  if (total <= 0 || p.paid <= 0) return 0;
  const list = p.sessions.every((x) => x.price != null && x.price > 0) ? p.sessions.reduce((s, x) => s + x.n * x.price!, 0) : 0;
  if (list <= 0) return p.cost > 0 ? Math.min(total, Math.floor((total * p.paid) / p.cost + 1e-9)) : total;
  let money = p.cost > 0 && p.cost < list ? (p.paid * list) / p.cost : p.paid;
  let covered = 0;
  for (const x of p.sessions) {
    const k = Math.min(x.n, Math.floor(money / x.price! + 1e-9));
    covered += k; money -= k * x.price!;
    if (k < x.n) break;
  }
  return covered;
}

function groupBy(list: any[], key: string): Map<number, any[]> {
  const m = new Map<number, any[]>();
  for (const r of list) { const k = Number(r[key]), a = m.get(k); if (a) a.push(r); else m.set(k, [r]); }
  return m;
}

/** لكلّ مريضٍ له قسمُ علاجٍ طبيعي: الجلساتُ المسجَّلة له بلا المهداة، وما غطّاه مالُه منها. */
export async function physioSessionsOf(ids: number[]): Promise<Map<number, { recorded: number; covered: number }>> {
  const out = new Map<number, { recorded: number; covered: number }>();
  const inIds = sql.join(ids.map((i) => sql`${i}`), sql`, `);
  const cases = await rows(sql`
    SELECT c.id, c.patient_id, c.cost, p.physio_plan, p.treatment_type FROM patient_cases c JOIN patients p ON p.id = c.patient_id
     WHERE c.case_type = 'physiotherapy' AND c.patient_id IN (${inIds})`);
  if (!cases.length) return out;
  const inCases = sql.join(cases.map((c) => sql`${Number(c.id)}`), sql`, `);
  const [pays, returns] = await Promise.all([
    rows(sql`SELECT id, case_id, payment_treatment_type, session_count, is_free_sessions, returned_sessions, amount,
                    ((date + interval '3 hours')::date)::text AS day FROM payments WHERE case_id IN (${inCases}) ORDER BY date, id`),
    rows(sql`SELECT case_id, payment_id, sessions_returned FROM patient_refund_requests
              WHERE case_id IN (${inCases}) AND status = 'approved' AND payment_id IS NOT NULL AND sessions_returned IS NOT NULL`),
  ]);
  const paysOf = groupBy(pays, "case_id"), returnsOf = groupBy(returns, "case_id");
  for (const c of cases) {
    const payments = paysOf.get(Number(c.id)) ?? [];
    const { state } = physioSessionStateFrom({
      physioPlan: c.physio_plan, treatmentTypeText: c.treatment_type ?? null, caseCost: Number(c.cost ?? 0),
      firstPaidDay: payments.find((x) => Number(x.amount) > 0)?.day ?? null,
      payments, approvedReturns: returnsOf.get(Number(c.id)) ?? [], visits: [], pending: [],
    });
    const split = physioPaidGiftSplit(state);
    //  دفعاتُ الشراء بأسعارها وبترتيب تواريخها عبر الأنواع، ثمّ ما زاد عليها (خطّةٌ أو كلفة) بسعر القسم.
    const open = split.map((r, i) => ({ type: r.treatmentType, left: r.paid, price: state[i].price, lots: [...(state[i].lots ?? [])].reverse() }));
    const sessions: { n: number; price: number | null }[] = [];
    for (const x of payments) {
      if (x.is_free_sessions === true || Number(x.amount) <= 0) continue;
      const o = open.find((r) => r.type === String(x.payment_treatment_type ?? "").trim());
      let want = Math.min(o?.left ?? 0, Math.max(0, Math.floor(Number(x.session_count) || 0)));
      while (o && want > 0 && o.lots.length) {
        const lot = o.lots[0], n = Math.min(want, lot.n);
        sessions.push({ n, price: lot.price });
        want -= n; o.left -= n;
        if (n === lot.n) o.lots.shift(); else o.lots[0] = { ...lot, n: lot.n - n };
      }
    }
    for (const o of open) if (o.left > 0) sessions.push({ n: o.left, price: o.price });
    out.set(Number(c.patient_id), {
      recorded: sessions.reduce((s, x) => s + x.n, 0),
      covered: sessionsCoveredByMoney({ cost: Number(c.cost ?? 0), paid: payments.reduce((s, x) => s + Number(x.amount ?? 0), 0), sessions }),
    });
  }
  return out;
}
