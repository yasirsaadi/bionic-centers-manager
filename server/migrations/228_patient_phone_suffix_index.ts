// Migration 228: بحثُ المريض بآخر أرقام هاتفه (فحصُ البطء — §4.ig).
//  • `ix_patients_phone_digits_rev` — فهرسٌ على مقلوب `phone_digits` (عمودُ ترحيل ٠٥٤ المخزَّن)، فـ«آخرُ أربعة أرقام» بادئةٌ في شجرة
//    (`reverse(phone_digits) LIKE '7654%'`) لا مسحٌ للجدول. فهرسٌ وحده: لا عمودَ ولا بيانات تتغيّر. تُعاد بلا أثر.
export const name = "228_patient_phone_suffix_index";

export const sql = `
CREATE INDEX IF NOT EXISTS ix_patients_phone_digits_rev
  ON patients (reverse(phone_digits) text_pattern_ops);
`;
