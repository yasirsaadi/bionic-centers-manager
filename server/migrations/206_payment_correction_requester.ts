// Migration 206: «طلب تصحيح المدفوعات (بموافقة المسؤول)» — مفتاحٌ لكلّ مستخدم (§4.hh التكملة — طلبُ المالك ٢٠٢٦-١١-٢٩:
// «اجعل منتظر وغيره من موظّفي الاستعلامات يتمكّنون من التغيير مثل صلاحياتي كمسؤول بشرط أن يأتي اعتمادٌ لي أعتمده»).
//
//  • `system_users.can_request_payment_correction` — **مُطفأٌ لكلّ حسابٍ قائم**، يشعله المسؤولُ لموظّفٍ بعينه من نافذة المستخدم
//    (بسطر تدقيق، §4.ap). حاملُه يعدّل الدفعةَ أو يحذفها من كلّ موضعٍ يعدّلها منه المسؤول، **وكلُّ ما يغيّره طلبٌ** في
//    `financial_correction_requests` (المبلغ والتاريخ والوسم والمجّانيّ والملاحظة وعددُ الجلسات والحذف) — لا يُطبَّق شيءٌ قبل الاعتماد.
//  • ولا جدولَ جديد: الطلبُ صفٌّ في `financial_correction_requests` القائم (ترحيل ٠٧١ — طلبٌ معلَّقٌ واحد لكلّ دفعة بفهرسه الجزئيّ).
//  • ولا يُزرع اختيارُ تنبيه: «قرارُ طلبه لتصحيح دفعة» (`payment_correction_decided`) يُفعَّل لصاحب المفتاح حين يُشعَل (`enablePaymentCorrectionDecidedNotice`).
export const name = "206_payment_correction_requester";

export const sql = `
ALTER TABLE system_users ADD COLUMN IF NOT EXISTS can_request_payment_correction BOOLEAN NOT NULL DEFAULT false;
`;
