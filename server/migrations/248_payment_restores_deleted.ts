// Migration 248: دفعةٌ تعيد جلساتِ دفعةٍ حُذفت (§4.jx — طلبُ المالك ٢٠٢٦-١٢-١٧، تتمّةُ واقعة جهاد محمد).
//
// `restores_payment_id` معرّفُ الدفعة المحذوفة التي أعادت هذه الدفعةُ جلساتِها — معرّفٌ صرف بلا مفتاحٍ أجنبيّ (المحذوفةُ ليست في
// الجدول). والفهرسُ الفريد الجزئيّ يمنع إعادةَ الجلسات نفسِها مرّتين ولو تزامن طلبان. إضافيّ وidempotent، ولا يُكتب في صفٍّ قائم.
export const name = "248_payment_restores_deleted";

export const sql = `
ALTER TABLE payments ADD COLUMN IF NOT EXISTS restores_payment_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_restores_payment_id ON payments (restores_payment_id)
  WHERE restores_payment_id IS NOT NULL;
`;
