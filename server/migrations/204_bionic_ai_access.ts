// Migration 204: «استعن بـ Bionic AI لكتابة الخطة العلاجية» — مفتاحٌ لكلّ مستخدم وطلبُ اعتمادٍ من المسؤول (§4.hf — قرارُ المالك ٢٠٢٦-١١-٢٩).
//
//  • `system_users.can_use_bionic_ai` — «استخدام Bionic AI بلا اعتماد»: يشعله المسؤولُ لموظّفٍ بعينه (سليم مثلاً) فيستعمل الزرّ بلا طلب؛ ولا يمنحه دور.
//  • `physio_ai_access_requests` — طلبُ مَن لا يحمل المفتاح: صفٌّ لكلّ طلب على **مسوّدةٍ أو معاينة** (لا الاثنين)، وطلبٌ معلَّقٌ واحد لكلّ هدف،
//    والقرارُ للمسؤول العام وحده؛ والاعتمادُ لهدفه وحده لا منحةٌ دائمة. والمعلَّقُ يسقط (`lapsed`) بتجاهل المسوّدة أو توقيعها بلا Bionic AI
//    أو السلّة أو الدمج أو إلغاء المعاينة.
//  والقيودُ CHECK هنا وحدها (قالبُ `db:push` بلاها — §4.fl). وتنبيهُ «طلبُ استعمال Bionic AI» للمسؤول، وقرارُه لصاحب الطلب.
export const name = "204_bionic_ai_access";

export const sql = `
ALTER TABLE system_users ADD COLUMN IF NOT EXISTS can_use_bionic_ai BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS physio_ai_access_requests (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  draft_id INTEGER REFERENCES physio_exam_drafts(id),
  exam_id INTEGER REFERENCES medical_exams(id),
  branch_id INTEGER REFERENCES branches(id),
  requested_by INTEGER NOT NULL REFERENCES system_users(id),
  requested_by_name TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by INTEGER REFERENCES system_users(id),
  decided_by_name TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  lapse_reason TEXT,
  consumed_at TIMESTAMPTZ
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paar_target') THEN
    ALTER TABLE physio_ai_access_requests ADD CONSTRAINT ck_paar_target CHECK ((draft_id IS NOT NULL) <> (exam_id IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paar_status') THEN
    ALTER TABLE physio_ai_access_requests ADD CONSTRAINT ck_paar_status CHECK (status IN ('pending','approved','rejected','withdrawn','lapsed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paar_decided') THEN
    ALTER TABLE physio_ai_access_requests ADD CONSTRAINT ck_paar_decided CHECK (status NOT IN ('approved','rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_paar_pending_draft ON physio_ai_access_requests(draft_id) WHERE status = 'pending' AND draft_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_paar_pending_exam ON physio_ai_access_requests(exam_id) WHERE status = 'pending' AND exam_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_paar_status ON physio_ai_access_requests(status, requested_at);
CREATE INDEX IF NOT EXISTS ix_paar_patient ON physio_ai_access_requests(patient_id, id);

-- مراجعةُ المرحلة — **مَن أذن لكلّ وظيفة**: مباشرٌ (المستخدمُ وحده) أو طلبٌ معتمَد (ورقمُه وطالبُه)؛ يُعاد فحصُه عند التشغيل، والتلقائيُّ يرثه من سلسلته.
-- بلا مفتاحٍ أجنبيّ عمداً: لا يغيّر ترتيبَ حذف المريض (الطلباتُ تُحذف قبل المسوّدات، والوظائفُ في مكانها).
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS ai_auth_user_id INTEGER;
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS ai_auth_request_id INTEGER;
CREATE INDEX IF NOT EXISTS ix_paj_ai_auth_request ON physio_agent_jobs(ai_auth_request_id) WHERE ai_auth_request_id IS NOT NULL;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'physio_ai_access_pending' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND u.role = 'admin'
ON CONFLICT DO NOTHING;
INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'physio_ai_access_decided' FROM system_users u
 WHERE COALESCE(u.is_active, true)
   AND (u.role = 'physio_specialist' OR COALESCE(u.extra_roles, '[]'::jsonb) ? 'physio_specialist' OR COALESCE(u.can_supervise_physio, false)
        OR (COALESCE(u.can_write_medical_exam, false) AND COALESCE(u.medical_specialties, '[]'::jsonb) ? 'physiotherapy'))
ON CONFLICT DO NOTHING;
`;
