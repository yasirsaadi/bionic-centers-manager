// **طابورُ جلسات العلاج الطبيعيّ القادمة وفرزُه** (مواعيدُ البكج — قراراتُ المالك ٢٠٢٦-١٢-٠٣؛ ومراجعةُ الفرع المستقلّة).
// الحقيقةُ واحدة: المدفوعُ يُستهلك قبل المهدى (`physioPaidGiftSplit`). فالمواعيدُ القادمة المحدَّدة **بترتيب الزمن** تأخذ الباقي:
// أوّلُها مدفوعٌ بعدد المدفوع الباقي، ثمّ المهدى، وما زاد عليهما بلا فرز — **مهما كان ترتيبُ إنشائها** (بكجٌ جديد قبل هديةٍ قديمة، أو موعدٌ عُدّل وقتُه).
// وموعدُ اليوم الذي سُجّلت جلستُه قبل وقته لا يُحسب في الطابور (لا تُعدّ الجلسةُ مرّتين).
// يُعاد الفرزُ بعد كلّ ما يغيّر الطابور: جدولُ البكج، والموعدُ الواحد، والتعديل، والحالة — تحت قفل المريض.
import { sql } from "drizzle-orm";
import { baghdadParts, baghdadMoment } from "@shared/patient_portal";
import { type SessionPay } from "@shared/appointment_series";
export { toScheduleOf } from "@shared/appointment_series";
import { physioCaseOfTx, physioPaidGiftTotalsTx } from "./view";
import { portalNow } from "./store";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

import type { PhysioQueue } from "@shared/appointment_series";
export type { PhysioQueue };

export async function physioQueueTx(ex: Ex, patientId: number): Promise<PhysioQueue | null> {
  const c = await physioCaseOfTx(ex, patientId);
  if (!c) return null;
  const totals = await physioPaidGiftTotalsTx(ex, patientId, c.id);
  const now = portalNow();
  const rows = await rowsOf<{ id: number; scheduled_at: string; session_pay: string | null; branch_id: number; patient_note: string | null }>(ex, sql`
    SELECT id, scheduled_at, session_pay, branch_id, patient_note FROM patient_appointments
     WHERE patient_id = ${patientId} AND kind = 'physio_session' AND status = 'scheduled' AND scheduled_at >= ${now}
     ORDER BY scheduled_at, id`);
  //  جلساتُ اليوم المسجَّلة قبل مواعيدها: تُسقط من أوائل مواعيد اليوم.
  const today = baghdadParts(now).ymd;
  const dayStart = baghdadMoment(today, "00:00")!;
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);
  const todayRows = rows.filter((r) => new Date(r.scheduled_at).getTime() < dayEnd.getTime()).length;
  let consumed = 0;
  if (todayRows > 0) {
    const [v] = await rowsOf<{ n: number }>(ex, sql`
      SELECT COUNT(*)::int AS n FROM visits
       WHERE patient_id = ${patientId} AND deleted_at IS NULL AND device_episode_id IS NULL
         AND (case_id = ${c.id} OR case_id IS NULL) AND visit_date >= ${dayStart} AND visit_date < ${dayEnd}`);
    consumed = Math.min(todayRows, Number(v?.n ?? 0));
  }
  const paid = totals.paidRemaining, gift = totals.giftRemaining;
  const queue = rows.slice(consumed).map((r, i) => ({
    id: Number(r.id), current: r.session_pay ?? null,
    scheduledAt: new Date(r.scheduled_at).toISOString(), branchId: Number(r.branch_id), patientNote: r.patient_note ?? null,
    pay: (i < paid ? "paid" : i < paid + gift ? "gift" : null) as SessionPay | null,
  }));
  return { caseId: c.id, caseBranchId: c.branchId, caseClosed: c.status === "closed", paidRemaining: paid, giftRemaining: gift, queue };
}

/** يكتب الفرزَ على ما تغيّر وحده ويُرجع ما تغيّر (للتدقيق). المُنادي يحمل قفلَ المريض. */
export async function relabelPhysioQueueTx(ex: Ex, patientId: number): Promise<{ id: number; from: string | null; to: string | null }[]> {
  const q = await physioQueueTx(ex, patientId);
  if (!q) return [];
  const changed = q.queue.filter((r) => r.current !== r.pay).map((r) => ({ id: r.id, from: r.current, to: r.pay }));
  for (const c of changed) await ex.execute(sql`UPDATE patient_appointments SET session_pay = ${c.to} WHERE id = ${c.id}`);
  return changed;
}
