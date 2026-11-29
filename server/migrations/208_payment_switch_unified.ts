// Migration 208: **مفتاحٌ واحد لتصحيح المدفوعات** (§4.hh التكملة ٤ — طلبُ المالك ٢٠٢٦-١١-٢٩: «نحذف الخياران اعلاه ونبقي خيار التعديل هو
// نفسه حذف واعطيه لمن اريد لكن يبقى باعتمادي حصرا»).
//
//  • «تعديل المدفوعات» (`can_edit_payments`) و«حذف المدفوعات» (`can_delete_payments`) **خرجا من نافذة المستخدم ولا يمنحان شيئاً** بعد اليوم
//    (`shared/payment_correction_access.ts`)؛ والعمودان **باقيان** في القاعدة تاريخاً — لا `DROP` (القسم ٨).
//  • **ولا يتغيّر أحدٌ يومَ الدمج إلّا بقدر القرار** (كترحيل ٠٩٠): كلُّ حسابٍ حمل أحدَهما يُشعَل له «طلب تصحيح المدفوعات وتكلفة الأقسام
//    (بموافقة المسؤول)» (`can_request_payment_correction`) — فالمديرُ يعدّل ويحذف كما كان، **وكلُّ ما يغيّره طلبٌ** (كانت الملاحظةُ وعددُ الجلسات
//    مباشرين له، فصارا طلباً بقرار المالك «باعتمادي حصرا»).
//  • **ولا يُشعَل «عرض المدفوعات»** لمن لا يحمله: المفتاحُ لا يعمل بلاه (`canRequestPaymentCorrection`)، وهو كذلك قبل اليوم في الواقع —
//    الخادمُ يحجب الدفعاتِ عمّن لا يعرضها (`GET /api/patients/:id`) فلا صفَّ يُضغط تعديلُه. فإشعالُه توسيعٌ لم يُطلب؛ والمالكُ يشعله لمن شاء.
//  • **وصفُّ المسؤول العام لا يُمَسّ** (`role = 'admin'`): يصحّح مباشرةً ولا يطلب (الجلسةُ تُطفئ له المفتاحَ أصلاً).
//  • **وسطرٌ في `audit_log` لكلّ حسابٍ تغيّر** قبل التحديث، بالقديم والجديد (اصطلاحُ ٠٩٠ و§4.ap). وتنبيهُ «قرارُ طلبه لتصحيح دفعة»
//    (`payment_correction_decided`) يُفعَّل له كما يُفعَّل حين يُشعَل المفتاحُ من النافذة (`enablePaymentCorrectionDecidedNotice`).
//  • idempotent: التشغيلُ الثاني لا يجد حساباً مطفأَ المفتاح يحمل أحدَهما (ولا يُعاد أصلاً بعد تسجيله في `_migrations` — فإطفاءُ المالك
//    بعده لا يُعاد تشغيلُه). والجلسةُ تتبع من الطلب التالي (`applyFreshUser` يقرأ الصفَّ في كلّ طلب).
export const name = "208_payment_switch_unified";

export const sql = `
CREATE TEMP TABLE _pay_switch ON COMMIT DROP AS
SELECT id, branch_id, can_edit_payments IS TRUE AS had_edit, can_delete_payments IS TRUE AS had_delete,
       can_view_payments IS TRUE AS has_view
FROM system_users
WHERE role <> 'admin'
  AND can_request_payment_correction IS NOT TRUE
  AND (can_edit_payments IS TRUE OR can_delete_payments IS TRUE);

INSERT INTO audit_log (entity_type, entity_id, action, user_id, user_name, branch_id, old_values, new_values, notes)
SELECT 'system_user', id, 'update', NULL, 'ترحيل 208', branch_id,
       json_build_object('canRequestPaymentCorrection', false)::text,
       json_build_object('canRequestPaymentCorrection', true)::text,
       'مفتاحٌ واحد لتصحيح المدفوعات (ترحيل 208): كان يحمل '
         || CASE WHEN had_edit AND had_delete THEN '«تعديل المدفوعات» و«حذف المدفوعات»'
                 WHEN had_edit THEN '«تعديل المدفوعات»' ELSE '«حذف المدفوعات»' END
         || ' فأُشعل له «طلب تصحيح المدفوعات وتكلفة الأقسام (بموافقة المسؤول)» — وكلُّ ما يغيّره طلبٌ يعتمده المسؤول'
         || CASE WHEN has_view THEN '' ELSE '. ولا يعمل حتى يُشعَل له «عرض المدفوعات»' END
FROM _pay_switch;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT id, 'payment_correction_decided' FROM _pay_switch
ON CONFLICT DO NOTHING;

UPDATE system_users u SET can_request_payment_correction = TRUE
FROM _pay_switch g WHERE u.id = g.id;

DO $$
DECLARE n int; nv int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE NOT has_view) INTO n, nv FROM _pay_switch;
  RAISE NOTICE '[208] أُشعل «طلب تصحيح المدفوعات» لـ % حساباً (منها % بلا «عرض المدفوعات»)', n, nv;
END $$;
`;
