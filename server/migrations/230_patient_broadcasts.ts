// Migration 230: رسائلُ المالك الجماعية للمرضى (طلبُ المالك ٢٠٢٦-١٢-٠٣ — §4.il).
//  سجلُّ كلّ إرسال: النصُّ ومَن أرسله ومتى، وعددُ المستلمين وما وصل هواتفَهم. والرسالةُ نفسُها صفٌّ في `patient_inbox` لكلّ عائلة (`kind = 'broadcast'`).
//  بلا مفتاحٍ إلى `patients` فلا يمسّ كاسكيدَ الحذف. يُعاد بلا أثر.
export const name = "230_patient_broadcasts";

export const sql = `
CREATE TABLE IF NOT EXISTS patient_broadcasts (
  id SERIAL PRIMARY KEY,
  text TEXT NOT NULL,
  created_by INTEGER NULL,
  created_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  recipients INTEGER NOT NULL DEFAULT 0,
  inbox_rows INTEGER NOT NULL DEFAULT 0,
  pushed INTEGER NULL,
  finished_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS ix_patient_broadcasts_created ON patient_broadcasts (created_at DESC);
`;
