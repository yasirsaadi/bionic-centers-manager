// **تلغرام أُوقف كلُّه** (قرارُ المالك ٢٠٢٦-١٢-١٠ «الغي كل تلغرام» — متوقّفٌ في العراق): رسالةُ «مريض جديد» التي كان بوتُ المالك
// يرسلها صارت نوعاً في جرس التطبيق وإشعار الهاتف (`new_patient`). **فمَن كانت تصله تبقى تصله**: يُشعَل النوعُ للمسؤولين النشطين
// حين كان بوتُ المالك مربوطاً (معرّفُ المحادثة محفوظ) — كي لا يختفي تنبيهٌ اعتاده المالكُ يومَ النشر. والمسؤولُ يطفئه متى شاء.
// إضافيّ، idempotent (`ON CONFLICT DO NOTHING`)، ولا يمسّ إعدادات تلغرام المحفوظة ولا أيَّ صفٍّ قائم.

export const name = "243_new_patient_inbox_event";

export const sql = `
INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'new_patient'
  FROM system_users u
 WHERE u.role = 'admin'
   AND COALESCE(u.is_active, true) = true
   AND EXISTS (SELECT 1 FROM system_settings s
                WHERE s.setting_key = 'telegram_chat_id' AND COALESCE(btrim(s.setting_value), '') <> '')
ON CONFLICT DO NOTHING;
`;
