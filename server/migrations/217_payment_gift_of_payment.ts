// Migration 217: **صفُّ «منها مهداة» يعرف دفعتَه** (§4.ht التكملة ٣ — المراجعةُ المستقلّة): الهديةُ التي تكتبها «تعديل الدفعة» صفٌّ مستقلّ،
// و`gift_of_payment_id` يربطه بالدفعة التي خرج منها — فلا تُكتب له هديةٌ ثانية بتعديلٍ مكرَّر أو باعتماد طلبٍ بعد تعديلٍ مباشر، وتعرف النافذةُ
// أنّ للدفعة هديةً مسجّلة. معرّفٌ صرف بلا مفتاحٍ أجنبيّ (كـ`visit_id`): حذفُ المريض يحذف الدفعات بترتيبه ولا يكسره قيد.
export const name = "217_payment_gift_of_payment";

export const sql = `
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gift_of_payment_id integer;
CREATE INDEX IF NOT EXISTS idx_payments_gift_of_payment ON payments(gift_of_payment_id) WHERE gift_of_payment_id IS NOT NULL;
`;
