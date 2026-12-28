// Migration 253: أوامرُ المشرف العام للعلاج الطبيعي باعتماد المسؤول (§4.kk — ٢٠٢٦-١٢-٢٨).
//
// قرارُ المالك: مديرُ الفرع المشرفُ العام يطلب في فروع العلاج الطبيعي كلَّ أمرٍ للمسؤول، وما يحذفه أو يلغيه أو يخصمه ينتظر اعتمادَه.
//  • `supervisor_action_requests` — الأمرُ كما أُرسل (الطريقةُ والمسارُ والجسم) ومعه وصفُه وبصمةُ ما يمسّه، وقرارُ المسؤول.
//  • طلبٌ واحدٌ مفتوح لكلّ أمرٍ على الهدف نفسِه. و`executing` لحظةُ التنفيذ — فلا يُنفَّذ طلبٌ مرّتين.
// إضافيّ، idempotent، ولا يمسّ صفّاً قائماً.
export const name = "253_supervisor_action_requests";

export const sql = `
CREATE TABLE IF NOT EXISTS supervisor_action_requests (
  id SERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  target_key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  body JSONB NOT NULL DEFAULT '{}'::jsonb,
  patient_id INTEGER REFERENCES patients(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  title TEXT NOT NULL,
  lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason TEXT,
  stamp TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executing', 'approved', 'rejected')),
  executing_at TIMESTAMPTZ,
  requested_by INTEGER,
  requested_by_name TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by INTEGER,
  decided_by_name TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  last_error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sar_one_open ON supervisor_action_requests (action, target_key) WHERE status IN ('pending', 'executing');
CREATE INDEX IF NOT EXISTS ix_sar_status ON supervisor_action_requests (status, requested_at);
CREATE INDEX IF NOT EXISTS ix_sar_patient ON supervisor_action_requests (patient_id);
`;
