// قيمةُ جلسات العلاج الطبيعي التي لم تُحضر ولم تُدفع، لكلّ المرضى دفعةً واحدة (§4.kg) — يطرحها `storage.getPatientBranchBalances` من الدين.
// الحسابُ من `physioSessionStateFrom` (قاعدةُ الاسترجاع نفسُها، §4.hs) و`physioUnattended`؛ وهنا القراءةُ وتوزيعُها على فروع القسم.
import { sql } from "drizzle-orm";
import { db } from "./db";
import { BALANCE_ONLY_COST_SOURCE, DEVICE_COST_SOURCES } from "@shared/cost_ledger";
import { physioSessionRows } from "@shared/physio_sheet_view";
import { PHYSIO_PRICE_SWITCH_DAY } from "@shared/patient_refunds";
import { physioUnattended, type PhysioUnattended } from "@shared/physio_unattended";
import { physioSessionStateFrom, type PhysioStateInput } from "./patient_refunds/session_state";

export interface PatientUnattended extends PhysioUnattended {
  caseId: number;
  /** حصّةُ كلّ فرعٍ بما عليه من كلفة القسم غير المدفوعة فيه. */ byBranch: Map<number, number>;
}

const list = async <T = any>(q: any): Promise<T[]> => ((await db.execute(q)) as any).rows ?? [];
function groupBy<T>(rows: T[], key: (r: T) => number): Map<number, T[]> {
  const m = new Map<number, T[]>();
  for (const r of rows) { const k = key(r); const a = m.get(k); if (a) a.push(r); else m.set(k, [r]); }
  return m;
}

export async function loadPhysioUnattended(): Promise<Map<number, PatientUnattended>> {
  const out = new Map<number, PatientUnattended>();
  //  مَن على قسمه الطبيعي باقٍ وحدهم.
  const cases = await list(sql`
    SELECT c.id, c.patient_id, c.cost, c.branch_id, p.branch_id AS home, p.physio_plan, p.treatment_type, COALESCE(y.paid, 0) AS paid,
           ((c.created_at + interval '3 hours')::date)::text AS opened
      FROM patient_cases c
      JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
      LEFT JOIN (SELECT case_id, SUM(amount) AS paid FROM payments WHERE case_id IS NOT NULL GROUP BY 1) y ON y.case_id = c.id
     WHERE c.case_type = 'physiotherapy' AND COALESCE(c.cost, 0) > COALESCE(y.paid, 0)`);
  if (!cases.length) return out;
  const caseIds = sql.join(cases.map((c) => sql`${Number(c.id)}`), sql`, `);
  const patientIds = sql.join(cases.map((c) => sql`${Number(c.patient_id)}`), sql`, `);
  const [pays, visits, returns, costs, loose] = await Promise.all([
    list(sql`
      SELECT id, case_id, branch_id, payment_treatment_type, session_count, is_free_sessions, returned_sessions, amount,
             ((date + interval '3 hours')::date)::text AS day FROM payments WHERE case_id IN (${caseIds}) ORDER BY date, id`),
    list(sql`
      SELECT patient_id, case_id, treatment_type, details, notes, ((visit_date + interval '3 hours')::date)::text AS day FROM visits
       WHERE patient_id IN (${patientIds}) AND deleted_at IS NULL AND device_episode_id IS NULL`),
    list(sql`
      SELECT case_id, payment_id, sessions_returned FROM patient_refund_requests
       WHERE case_id IN (${caseIds}) AND status = 'approved' AND payment_id IS NOT NULL AND sessions_returned IS NOT NULL`),
    list(sql`
      SELECT case_id, branch_id, SUM(amount) AS amt,
             COALESCE(SUM(amount) FILTER (WHERE source <> ${BALANCE_ONLY_COST_SOURCE} AND (created_at + interval '3 hours')::date >= ${PHYSIO_PRICE_SWITCH_DAY}::date), 0) AS recent,
             COALESCE(SUM(amount) FILTER (WHERE source <> ${BALANCE_ONLY_COST_SOURCE}), 0) AS dated,
             COALESCE(-SUM(amount) FILTER (WHERE source = 'refund_cost_reduction' AND (created_at + interval '3 hours')::date >= ${PHYSIO_PRICE_SWITCH_DAY}::date), 0) AS refunded
        FROM cost_entries WHERE case_id IN (${caseIds}) GROUP BY 1, 2`),
    //  كلفٌ قديمة بلا قسمٍ ولا جهاز — تحمل ما لم يُقيَّد على القسم.
    list(sql`
      SELECT patient_id, branch_id, SUM(amount) AS amt FROM cost_entries
       WHERE patient_id IN (${patientIds}) AND case_id IS NULL AND device_episode_id IS NULL
         AND source NOT IN (${sql.join(DEVICE_COST_SOURCES.map((x) => sql`${x}`), sql`, `)}) GROUP BY 1, 2`),
  ]);
  const looseOf = groupBy(loose, (r) => Number(r.patient_id));
  const paysOf = groupBy(pays, (r) => Number(r.case_id)), visitsOf = groupBy(visits, (r) => Number(r.patient_id));
  const returnsOf = groupBy(returns, (r) => Number(r.case_id)), costsOf = groupBy(costs, (r) => Number(r.case_id));
  for (const c of cases) {
    const id = Number(c.id), pid = Number(c.patient_id);
    const payments = (paysOf.get(id) ?? []) as (PhysioStateInput["payments"][number] & { branch_id: number | null })[];
    const attended = (visitsOf.get(pid) ?? []).filter((v) => v.case_id == null || Number(v.case_id) === id);
    const { state, source, oldReturnedLate } = physioSessionStateFrom({
      physioPlan: c.physio_plan, treatmentTypeText: c.treatment_type ?? null, caseCost: Number(c.cost),
      //  بلا دفعةٍ بعد: جدولُ أسعار يوم فتح القسم.
      firstPaidDay: payments.find((x) => Number(x.amount) > 0)?.day ?? c.opened ?? null,
      payments, approvedReturns: returnsOf.get(id) ?? [], pending: [],
      visits: attended,
    });
    //  ما دُفع (بلا المُرجَع) أو حُضر قبل تبدّل الأسعار اشتُري قبله.
    const doneBefore = new Map(physioSessionRows({}, attended.filter((v) => v.day < PHYSIO_PRICE_SWITCH_DAY)
      .map((v) => ({ treatmentType: v.treatment_type, details: v.details, notes: v.notes }))).map((r) => [r.type, r.done]));
    //  قيدُ فصل المركز رصيدٌ منقولٌ لا بيع، وما لا قيدَ مؤرَّخاً له على القسم يُؤرَّخ بفتح القسم أو أوّل دفعةٍ أيُّهما أسبق.
    const total = (k: "recent" | "dated" | "refunded") => (costsOf.get(id) ?? []).reduce((s, r) => s + Number(r[k]), 0);
    const start = [c.opened, payments.find((x) => Number(x.amount) > 0)?.day].filter(Boolean).sort()[0] ?? "";
    //  وتخفيضُ استرجاعٍ لجلساتٍ قديمة من كلفة الفترة القديمة لا من يوم كتابته.
    const undated = start >= PHYSIO_PRICE_SWITCH_DAY ? Math.max(0, Number(c.cost) - total("dated")) : 0;
    const u = physioUnattended({ cost: Number(c.cost), paid: Number(c.paid), source,
      state: state.map((r) => ({ ...r, boughtBefore: Math.max(r.boughtBefore ?? 0, doneBefore.get(r.treatmentType) ?? 0) })),
      costSinceSwitch: total("recent") + undated + Math.min(oldReturnedLate, total("refunded")) });
    if (u.amount <= 0 && !u.unknown) continue;
    const byBranch = new Map<number, number>();
    let left = u.amount;
    //  كلُّ مبلغٍ على الفرع الذي يحمله في `getPatientBranchBalances`: القيدُ بلا فرع وما لا قيدَ له على فرع التسجيل.
    const home = Number(c.home), unpaid = new Map<number, number>();
    const add = (br: number | null, n: number) => { const k = br == null ? home : Number(br); unpaid.set(k, (unpaid.get(k) ?? 0) + n); };
    let untagged = Number(c.cost);
    for (const r of costsOf.get(id) ?? []) { add(r.branch_id, Number(r.amt)); untagged -= Number(r.amt); }
    for (const r of untagged > 0 ? looseOf.get(pid) ?? [] : []) {
      const n = Math.min(untagged, Math.max(0, Number(r.amt)));
      add(r.branch_id, n); untagged -= n;
    }
    if (untagged > 0) add(null, untagged);
    for (const x of payments) if (x.branch_id != null) add(x.branch_id, -Number(x.amount));
    const own = Number(c.branch_id ?? c.home);
    for (const [br, n] of Array.from(unpaid).sort((a, b) => Number(b[0] === own) - Number(a[0] === own))) {
      const k = Math.min(left, Math.max(0, n));
      if (k > 0) { byBranch.set(br, k); left -= k; }
    }
    if (left > 0) byBranch.set(home, (byBranch.get(home) ?? 0) + left);
    out.set(pid, { ...u, caseId: id, byBranch });
  }
  return out;
}
