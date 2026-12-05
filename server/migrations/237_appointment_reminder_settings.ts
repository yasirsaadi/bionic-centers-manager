// Migration 237: **التحكّمُ بتذكيرات المواعيد لكلّ مريض** (طلبُ المالك ٢٠٢٦-١٢-٠٥، §4.iu).
//
//  • `patient_reminder_settings` — إعدادُ المريض لمواعيده القادمة كلِّها: مطفأٌ، أو قواعدُه (`rules`)، أو `rules = NULL` الافتراضيّ.
//    ويبقى الصفُّ بعد «الافتراضيّ» (لا يُحذف) — `updated_at` وقتُ آخر تغيير: لا يُطلَق بعده تذكيرٌ فاتت لحظتُه قبله (لا دفعةَ تذكيراتٍ ماضية).
//  • `patient_appointments.reminder_rules` — تخصيصُ موعدٍ بعينه يغلب إعدادَ المريض (`NULL` يرث، و`[]` بلا تذكير).
//  • `patient_appointments.reminders_armed_at` — آخرُ تغييرٍ لوقت الموعد أو لتذكيراته: ما فاتت لحظتُه قبله لا يُطلَق.
//  • `patient_appointments.reminder_arms` — تسليحُ كلّ قاعدةٍ وحدها بعد تغيير التذكيرات أو الدمج (مفتاحُ القاعدة ⟵ وقتُه): الباقيةُ بوقتها
//    القديم والجديدةُ بوقت التغيير، فلا يُسقط الحفظُ قاعدةً حانت ولم تُرسَل بعد. `NULL` ⟵ `reminders_armed_at` كما فوق (والتأجيلُ يمحوه).
//  • `patient_appointment_reminder_sends` — «أُرسل» لكلّ (موعد، قاعدة، وقت الموعد) مرّةً واحدة؛ والتأجيلُ وقتٌ جديد فيُعاد التسليح.
//    ويُبذر من عمودَي `reminded_*` (القاعدتان القديمتان) فلا يُذكَّر مَن ذُكّر قبل النشر.
// كلُّها `IF NOT EXISTS` / `ON CONFLICT DO NOTHING` — تُعاد بلا أثر.
export const name = "237_appointment_reminder_settings";

export const sql = `
CREATE TABLE IF NOT EXISTS patient_reminder_settings (
  patient_id INTEGER PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  rules JSONB NULL,
  updated_by INTEGER NULL,
  updated_by_name TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_prs_rules_array CHECK (rules IS NULL OR jsonb_typeof(rules) = 'array')
);

ALTER TABLE patient_appointments ADD COLUMN IF NOT EXISTS reminder_rules JSONB NULL;
ALTER TABLE patient_appointments ADD COLUMN IF NOT EXISTS reminders_armed_at TIMESTAMPTZ NULL;
ALTER TABLE patient_appointments ADD COLUMN IF NOT EXISTS reminder_arms JSONB NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_pappt_reminder_rules_array') THEN
    ALTER TABLE patient_appointments ADD CONSTRAINT ck_pappt_reminder_rules_array
      CHECK (reminder_rules IS NULL OR jsonb_typeof(reminder_rules) = 'array');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS patient_appointment_reminder_sends (
  id SERIAL PRIMARY KEY,
  appointment_id INTEGER NOT NULL REFERENCES patient_appointments(id) ON DELETE CASCADE,
  rule_key TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  skipped BOOLEAN NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pars_appt_rule_time ON patient_appointment_reminder_sends(appointment_id, rule_key, scheduled_at);

INSERT INTO patient_appointment_reminder_sends (appointment_id, rule_key, scheduled_at, sent_at)
SELECT id, 'd1@19:00', scheduled_at, reminded_day_before_at FROM patient_appointments WHERE reminded_day_before_at IS NOT NULL
ON CONFLICT DO NOTHING;
INSERT INTO patient_appointment_reminder_sends (appointment_id, rule_key, scheduled_at, sent_at)
SELECT id, 'd0@08:00', scheduled_at, reminded_same_day_at FROM patient_appointments WHERE reminded_same_day_at IS NOT NULL
ON CONFLICT DO NOTHING;
`;
