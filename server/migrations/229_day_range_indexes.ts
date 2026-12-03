// Migration 229: فهارسُ «اليوم» (فحصُ البطء — §4.ih).
//  شروطُ «مرضى اليوم» و«الوارد اليومي» صارت مدىً على العمود (`col >= بدايةُ اليوم AND col < بدايةُ الغد`) بدل تحويله إلى يوم بغداد —
//  وهذه فهارسُها: لكلّ مصدرٍ عمودُ وقته. فهارسُ وحدها: لا عمودَ ولا بيانات تتغيّر. تُعاد بلا أثر.
export const name = "229_day_range_indexes";

export const sql = `
CREATE INDEX IF NOT EXISTS ix_visits_visit_date ON visits (visit_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_payments_date ON payments (date);
CREATE INDEX IF NOT EXISTS ix_patients_created_at ON patients (created_at);
CREATE INDEX IF NOT EXISTS ix_medical_exams_signed_at ON medical_exams (signed_at);
CREATE INDEX IF NOT EXISTS ix_pde_created_at ON patient_device_episodes (created_at);
CREATE INDEX IF NOT EXISTS ix_pwo_created_at ON prosthetic_work_orders (created_at);
`;
