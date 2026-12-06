// **مستحقّ على المستشفى عن الاسترجاع** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jd التكملة):
// الاسترجاعُ يخرج من قاصة المركز كاملاً، ونسبةُ المستشفى منه (١٠٪) دَينٌ على المستشفى يُحصَّل في التسوية.
//
// • عمودٌ ثالث في التسوية: `refund_share_received` — ما استلمه منتظر من المستشفى عن الاسترجاع، يدخل قاصةَ المركز وينقص المستحقّ،
//   ولا يمسّ رصيدَ الذمّة (ليس ممّا أُرسل إليها).
// • القيدُ «مجموعُ الرقمين > ٠» يصير «مجموعُ الثلاثة > ٠» — فتسويةٌ بمستحقّ الاسترجاع وحده جائزة.
// إضافيّ، idempotent، بلا مفتاحٍ إلى `patients`، وبلا لمسِ صفٍّ قائم (الافتراضُ صفر).

export const name = "240_custody_refund_share";

export const sql = `
ALTER TABLE hospital_custody_settlements ADD COLUMN IF NOT EXISTS refund_share_received INTEGER NOT NULL DEFAULT 0;
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'hospital_custody_settlements'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%received_amount + hospital_share%'
              AND pg_get_constraintdef(oid) NOT LIKE '%refund_share_received%'
  LOOP
    EXECUTE format('ALTER TABLE hospital_custody_settlements DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE hospital_custody_settlements DROP CONSTRAINT IF EXISTS hcs_refund_share_nonneg;
ALTER TABLE hospital_custody_settlements ADD CONSTRAINT hcs_refund_share_nonneg CHECK (refund_share_received >= 0);
ALTER TABLE hospital_custody_settlements DROP CONSTRAINT IF EXISTS hcs_total_positive;
ALTER TABLE hospital_custody_settlements ADD CONSTRAINT hcs_total_positive
  CHECK (received_amount + hospital_share + refund_share_received > 0);
`;
