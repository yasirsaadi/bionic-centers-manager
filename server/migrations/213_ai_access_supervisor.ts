// Migration 213: **المشرفُ العام يعتمد طلباتِ استعمال Bionic AI** (قرارُ المالك ٢٠٢٦-١٢-٠١ بجواب سليم — §4.hf التكملة ٢).
//
//  • لا جدولَ ولا عمود: القرارُ في الشيفرة (`canApproveProtocols`). وهنا وحده تفعيلُ تنبيه «طلبُ استعمال Bionic AI» لمن يعتمد اليوم
//    من المشرفين العامّين — كما فعل ٢٠٤ للمسؤول — فيصلهم في التطبيق وفي تلغرام (لمن ربط حسابَه). ويطفئه المالكُ لمن شاء من «تنبيهات الموظفين».
//  • متكرّرُ التشغيل بلا أثر (`ON CONFLICT DO NOTHING`).
export const name = "213_ai_access_supervisor";

export const sql = `
INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'physio_ai_access_pending' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND COALESCE(u.can_supervise_physio, false)
ON CONFLICT DO NOTHING;
`;
