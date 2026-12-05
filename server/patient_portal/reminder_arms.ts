// **تسليحُ تذكيرات المواعيد لكلّ قاعدة** (§4.iu — مراجعة): كلُّ تغييرٍ يبدّل القواعدَ النافذة لموعدٍ قادم دون أن يمسّ وقتَه —
// إعدادُ المريض، وتخصيصُ الموعد، ودمجُ المريضين — يقرأ حالَ مواعيده قبله (`armingStatesTx`) ثمّ يعيد تسليحَها بعده (`rearmAppointmentsTx`):
// القاعدةُ الباقية بتسليحها القديم (فلا يُسقطها حفظٌ وقع بعد لحظتها وقبل أن يُرسلها المشغّل)، والجديدةُ «الآن» (فلا دفعةَ ماضية).
// والتأجيلُ (وقتٌ جديد) يمحو التسليحَ كلَّه — يُعاد من `reminders_armed_at` كما كان.
import { sql, type SQL } from "drizzle-orm";
import { carryReminderArms, type ReminderArmingState } from "@shared/appointment_reminders";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

export type ArmingRow = ReminderArmingState & { id: number };

const armingSelect = sql`
  SELECT a.id, a.scheduled_at, a.created_at, a.reminders_armed_at, a.reminder_rules, a.reminder_arms,
         s.enabled AS s_enabled, s.rules AS s_rules, s.updated_at AS s_updated_at, (s.patient_id IS NOT NULL) AS has_setting
    FROM patient_appointments a
    LEFT JOIN patient_reminder_settings s ON s.patient_id = a.patient_id`;

/** حالُ المواعيد المحدَّدة القادمة التي يحدّدها `where` (شرطٌ على `a`). */
export async function armingStatesTx(ex: Ex, where: SQL, now: Date): Promise<Map<number, ArmingRow>> {
  const rows = await rowsOf<ArmingRow>(ex, sql`${armingSelect} WHERE a.status = 'scheduled' AND a.scheduled_at > ${now} AND (${where}) ORDER BY a.id`);
  return new Map(rows.map((r) => [Number(r.id), { ...r, id: Number(r.id) }]));
}

/** يعيد تسليحَ ما قُرئ قبل التغيير بحاله بعده. (موعدٌ تغيّر وقتُه بينهما لا يُمسّ — التأجيلُ يسلّحه.) */
export async function rearmAppointmentsTx(ex: Ex, before: Map<number, ArmingRow>, now: Date): Promise<void> {
  if (!before.size) return;
  const ids = Array.from(before.keys());
  const after = await rowsOf<ArmingRow>(ex, sql`${armingSelect} WHERE a.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
  for (const a of after) {
    const b = before.get(Number(a.id));
    if (!b || new Date(b.scheduled_at).getTime() !== new Date(a.scheduled_at).getTime()) continue;
    const arms = carryReminderArms(b, a, now);
    if (JSON.stringify(arms) === JSON.stringify(a.reminder_arms ?? null)) continue;
    await ex.execute(sql`UPDATE patient_appointments SET reminder_arms = ${arms == null ? null : JSON.stringify(arms)}::jsonb WHERE id = ${Number(a.id)}`);
  }
}
