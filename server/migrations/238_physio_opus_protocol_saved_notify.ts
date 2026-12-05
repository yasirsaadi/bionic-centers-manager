// Migration 238: **«بروتوكولٌ جديد اقترحه Bionic AI حُفظ في المكتبة»** (قرارُ المالك ٢٠٢٦-١٢-٠٥ «نبّه سليم» — §4.iy).
// نوعُ تنبيهٍ جديد (`physio_opus_protocol_saved`) مفعَّلٌ افتراضاً لمعتمِدي البروتوكولات القائمين: المسؤولُ والمشرفُ العام
// (`canApproveProtocols`)، والمسؤولُ يطفئه لمن شاء من «تنبيهات الموظفين». ونوعُ الحدث نصٌّ بلا قيد CHECK (ترحيل ٠٩٥) فلا قيدَ يوسَّع.
// ومَن يصير معتمِداً بعد اليوم يُشعَل له من «تنبيهات الموظفين» كأخواته. يُعاد بلا أثر.
export const name = "238_physio_opus_protocol_saved_notify";

export const sql = `
INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'physio_opus_protocol_saved' FROM system_users u
 WHERE COALESCE(u.is_active, true)
   AND (u.role = 'admin' OR COALESCE(u.extra_roles, '[]'::jsonb) ? 'admin' OR COALESCE(u.can_supervise_physio, false))
ON CONFLICT DO NOTHING;
`;
