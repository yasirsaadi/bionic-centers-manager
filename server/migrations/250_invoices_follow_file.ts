// Migration 250: الفاتورةُ تتبع ملفَّ المريض (§4.ke التكملة — قرارُ المالك ٢٠٢٦-١٢-٢٢).
//
// `file_paid` ما في `paid_amount` جاء من دفعاتٍ سُجّلت في الملفّ بعد الفاتورة، و`follow_after_payment_id` آخرُ دفعةٍ كانت قبلها، و`follow_all` فاتورةٌ
// بإجمالي الكلفة تتبع كلَّ الأقسام. **والفواتيرُ القائمة تتبع ما يُسجَّل بعد هذا الترحيل وحده** — لا مبلغَ يتغيّر بالترحيل نفسِه.
// معرّفٌ صرف بلا مفتاحٍ أجنبيّ (كـ`payments.invoice_id`)، فلا يمسّ كاسكيدَ الحذف. إضافيّ وidempotent.
export const name = "250_invoices_follow_file";

export const sql = `
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS file_paid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS follow_after_payment_id INTEGER;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS follow_all BOOLEAN NOT NULL DEFAULT false;
UPDATE invoices SET follow_after_payment_id = (SELECT COALESCE(MAX(id), 0) FROM payments) WHERE follow_after_payment_id IS NULL;
`;
