// Migration 226: «مواعيدُ البكج تلقائياً» (قراراتُ المالك ٢٠٢٦-١٢-٠٣ — §4.id التكملة ٥).
//
//  • `patient_appointments.session_pay` — جلسةُ العلاج الطبيعيّ «مدفوعة» أم «مهداة» (المدفوعُ أوّلاً)، و`NULL` لما سواها وللقديم.
//  • `patient_appointments.series_key` — ما رُتّب معاً بنافذة البكج (إشعارٌ واحد للمريض).
// تُعاد بلا أثر.
export const name = "226_appointment_series";

export const sql = `
ALTER TABLE patient_appointments ADD COLUMN IF NOT EXISTS session_pay TEXT NULL;
ALTER TABLE patient_appointments ADD COLUMN IF NOT EXISTS series_key TEXT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_pappt_session_pay') THEN
    ALTER TABLE patient_appointments ADD CONSTRAINT ck_pappt_session_pay CHECK (session_pay IS NULL OR session_pay IN ('paid','gift'));
  END IF;
END $$;
`;
