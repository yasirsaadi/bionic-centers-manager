// Migration 232: **مرفقٌ بعد توقيع المعاينة واعتمادُه** (طلبُ المالك ٢٠٢٦-١٢-٠٤ — §4.im التكملة):
// «اجعل ممكناً إضافةَ مرفقٍ بعد التوقيع من قبل المختصّ أو سليم أو أنا، بشرط إن أضافه المختصّ نعتمده أنا أو سليم».
//  - `status`: `approved` (القائمُ كلُّه، وما يضيفه المسؤولُ والمشرفُ العام) · `pending` (أضافه الأخصائيّ — لا يصل Bionic AI قبل الاعتماد) ·
//    `rejected` (رُفض — يبقى في مستندات المريض، ويُزال من المعاينة بـ`removed_at`).
//  - `after_sign`: أُضيف على المعاينة الموقّعة (لا في مسوّدتها).
//  - القيدُ CHECK هنا (قالبُ `db:push` بلا قيود CHECK — §4.fl). ونوعا التنبيه للمعتمِد ولصاحب الطلب. يُعاد بلا أثر.
export const name = "232_physio_exam_attachment_approval";

export const sql = `
ALTER TABLE physio_exam_attachments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE physio_exam_attachments ADD COLUMN IF NOT EXISTS after_sign BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE physio_exam_attachments ADD COLUMN IF NOT EXISTS decided_by INTEGER NULL;
ALTER TABLE physio_exam_attachments ADD COLUMN IF NOT EXISTS decided_by_name TEXT NULL;
ALTER TABLE physio_exam_attachments ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ NULL;
ALTER TABLE physio_exam_attachments ADD COLUMN IF NOT EXISTS decision_note TEXT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_pea_status') THEN
    ALTER TABLE physio_exam_attachments ADD CONSTRAINT ck_pea_status CHECK (status IN ('pending', 'approved', 'rejected'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ix_pea_pending ON physio_exam_attachments (created_at) WHERE status = 'pending' AND removed_at IS NULL;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'physio_exam_attachment_pending' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND (u.role = 'admin' OR COALESCE(u.can_supervise_physio, false))
ON CONFLICT DO NOTHING;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'physio_exam_attachment_decided' FROM system_users u
 WHERE COALESCE(u.is_active, true)
   AND (u.role = 'admin' OR COALESCE(u.can_supervise_physio, false)
        OR u.role = 'physio_specialist' OR COALESCE(u.extra_roles, '[]'::jsonb) ? 'physio_specialist')
ON CONFLICT DO NOTHING;
`;
