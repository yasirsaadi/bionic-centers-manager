// Migration 224: «بوابة المريض» — كودُ الدخول وأجهزةُ المريض والمواعيدُ وصندوقُه وإشعاراتُ هاتفه (قراراتُ المالك ٢٠٢٦-١٢-٠٣).
//
//  • `patient_portal_access` — كودُ الدخول الحاليّ (خمسةُ أرقام، يُقرأ للاستقبال، ويتبدّل بعد كلّ دخولٍ ناجح).
//  • `patient_portal_devices` — كلُّ هاتفٍ دخل: بصمةُ الرمز (sha256) لا الرمزُ نفسُه، وانتهاءٌ يتجدّد بفتح التطبيق، وإخراجٌ بسبب.
//  • `patient_portal_attempts` — عدّادُ المحاولات الخاطئة لكلّ رقم هاتفٍ وعنوان (بلا مفتاحٍ أجنبيّ).
//  • `patient_appointments` — مواعيدُ يحدّدها الاستقبالُ ومديرُ الفرع، بقسمها ونوعها، وتذكيرٌ قبلها بيومٍ وفي يومها.
//  • `patient_inbox` — صندوقُ المريض داخل التطبيق (وبصمةُ عدم التكرار).
//  • `patient_push_subscriptions` — إشعاراتُ الهاتف لكلّ جهازٍ مسجَّل.
// كلُّها `IF NOT EXISTS` — تُعاد بلا أثر.
export const name = "224_patient_portal";

export const sql = `
CREATE TABLE IF NOT EXISTS patient_portal_access (
  patient_id INTEGER PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
  code TEXT NOT NULL CONSTRAINT ck_ppa_code CHECK (code ~ '^[0-9]{5}$'),
  code_issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  code_issued_by INTEGER NULL
);

CREATE TABLE IF NOT EXISTS patient_portal_devices (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  label TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by INTEGER NULL,
  revoke_reason TEXT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ppd_token_hash ON patient_portal_devices(token_hash);
CREATE INDEX IF NOT EXISTS idx_ppd_patient ON patient_portal_devices(patient_id);

CREATE TABLE IF NOT EXISTS patient_portal_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS patient_appointments (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  case_id INTEGER NULL REFERENCES patient_cases(id) ON DELETE SET NULL,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  department TEXT NOT NULL DEFAULT 'general'
    CONSTRAINT ck_pappt_department CHECK (department IN ('prosthetic','medical_support','physiotherapy','general')),
  kind TEXT NOT NULL CONSTRAINT ck_pappt_kind CHECK (kind IN
    ('doctor_review','cast','fitting','delivery','maintenance','training','physio_session','reassessment','other')),
  kind_note TEXT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  patient_note TEXT NULL CONSTRAINT ck_pappt_note_len CHECK (patient_note IS NULL OR char_length(patient_note) <= 300),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CONSTRAINT ck_pappt_status CHECK (status IN ('scheduled','attended','missed','cancelled')),
  status_reason TEXT NULL,
  created_by INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by INTEGER NULL,
  updated_at TIMESTAMPTZ NULL,
  reminded_day_before_at TIMESTAMPTZ NULL,
  reminded_same_day_at TIMESTAMPTZ NULL,
  CONSTRAINT ck_pappt_other_note CHECK (kind <> 'other' OR (kind_note IS NOT NULL AND btrim(kind_note) <> ''))
);
CREATE INDEX IF NOT EXISTS idx_pappt_branch_time ON patient_appointments(branch_id, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_pappt_patient_time ON patient_appointments(patient_id, scheduled_at);

CREATE TABLE IF NOT EXISTS patient_inbox (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  appointment_id INTEGER NULL,
  dedupe_key TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pinbox_dedupe ON patient_inbox(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_pinbox_patient ON patient_inbox(patient_id, id);

CREATE TABLE IF NOT EXISTS patient_push_subscriptions (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES patient_portal_devices(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ppush_endpoint ON patient_push_subscriptions(endpoint);
CREATE INDEX IF NOT EXISTS idx_ppush_device ON patient_push_subscriptions(device_id);
`;
