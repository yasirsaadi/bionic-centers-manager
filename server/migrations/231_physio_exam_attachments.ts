// Migration 231: مرفقاتُ المعاينة لـ Bionic AI — تقريرٌ طبّيّ أو صورةُ رنينٍ أو أشعّة يدرسها مع المعاينة (طلبُ المالك ٢٠٢٦-١٢-٠٤ — §4.im).
//  الملفُّ نفسُه مستندُ مريضٍ عاديّ (`documents` + `document_files`) فيظهر في مستنداته؛ وهذا الجدول يربطه بمسوّدة المعاينة ثمّ بالمعاينة الموقّعة منها.
//  `kind` بقيد CHECK هنا (قالبُ `db:push` بلا قيود CHECK — §4.fl). والحذفُ النهائيّ للمريض يمحوه قبل المستندات (`deletePatientTx`)، والقيدُ على
//  المستند يمحوه معه كذلك. يُعاد بلا أثر.
export const name = "231_physio_exam_attachments";

export const sql = `
CREATE TABLE IF NOT EXISTS physio_exam_attachments (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  draft_id INTEGER NULL REFERENCES physio_exam_drafts(id) ON DELETE SET NULL,
  exam_id INTEGER NULL REFERENCES medical_exams(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  pages INTEGER NULL,
  sha256 TEXT NOT NULL,
  added_by INTEGER NULL,
  added_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ NULL,
  removed_by INTEGER NULL,
  CONSTRAINT ck_pea_kind CHECK (kind IN ('report', 'mri', 'xray', 'ct', 'ultrasound', 'other'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pea_document ON physio_exam_attachments (document_id);
CREATE INDEX IF NOT EXISTS ix_pea_draft ON physio_exam_attachments (draft_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_pea_exam ON physio_exam_attachments (exam_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_pea_patient ON physio_exam_attachments (patient_id);
`;
