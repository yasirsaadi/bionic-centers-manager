// Migration 245: طلبُ الخبير إلغاءَ أمر تصنيع يصل المالك (§4.gd التكملة — ٢٠٢٦-١٢-١١).
//
// قولُ المالك: «حين يعطي الخبير أمر إلغاء لطرف ويحتاج اعتمادي لا يصلني إشعار». كان التنبيهُ بنوع «توقّف أو إعادة عمل» (`order_hold_rework`)
// ولم يُشعَل لأحدٍ افتراضاً. فصار نوعاً مستقلّاً `order_cancel_request` يُشعَل هنا للمسؤولين النشطين، ولكلّ مَن كان يتابع النوعَ القديم
// (مدراءُ فروعٍ أشعلوه) فلا يفقد أحدٌ ما كان يصله. إضافيّ، idempotent، ولا يمسّ صفّاً قائماً.
export const name = "245_order_cancel_request_notify";

export const sql = `
INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'order_cancel_request' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND u.role = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT p.user_id, 'order_cancel_request' FROM staff_notification_prefs p
 WHERE p.event_type = 'order_hold_rework'
ON CONFLICT DO NOTHING;
`;
