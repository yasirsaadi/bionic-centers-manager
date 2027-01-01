// Migration 254: فشلُ إرسال النسخة الاحتياطية أو تقرير الدخل يصل المالك (§4.km — ٢٠٢٧-٠١-٠١).
//
// انقطعت النسخةُ البريدية من ٢٠٢٦-٠٩-١٩ ولم يعلم أحد: الفشلُ كان في سجلّ الخادم وحده. فصار نوعاً في جرس التطبيق وإشعار الهاتف
// (`backup_failed`) يُشعَل هنا للمسؤولين النشطين. إضافيّ، idempotent، ولا يمسّ صفّاً قائماً.
export const name = "254_backup_failed_notify";

export const sql = `
INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'backup_failed' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND (u.role = 'admin' OR COALESCE(u.extra_roles, '[]'::jsonb) ? 'admin')
ON CONFLICT DO NOTHING;
`;
