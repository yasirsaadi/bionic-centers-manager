// **الدفعُ بالكي كارت** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.je): الدفعُ في الفروع كلِّها نقدٌ أو حوالةٌ على كي كارت.
//
// • جدولُ البطاقات `qi_cards`: اسمُها كما يعرفه المالك والفروعُ التي تستلم عليها — يعدّلها المالكُ متى شاء، ولا تُحذف بل تُطفأ
//   (دفعةٌ قديمة تبقى تقول بطاقتَها).
// • `payments.qi_card_id`: البطاقةُ التي وصلها المبلغ — `NULL` نقدٌ (كلُّ صفٍّ قائم نقدٌ كما كان). معرّفٌ صرف بلا مفتاحٍ أجنبيّ
//   (كـ`visit_id` و`created_by`) فلا يمسّ كاسكيدَ حذف المريض.
// • البذرةُ «البطاقاتُ نفسُها» بقول المالك: حساباتُ قاصة الدكتور (`drBoxAccountLabel`) — بغداد «كي كارت 2009» (والمركزُ معها)،
//   ذي قار «كي كارت 4325»، كربلاء «حساب السوبر». تُزرع مرّةً حين يكون الجدولُ فارغاً.
// إضافيّ، idempotent، بلا لمسِ صفٍّ قائم.

export const name = "241_qi_cards";

export const sql = `
CREATE TABLE IF NOT EXISTS qi_cards (
  id SERIAL PRIMARY KEY,
  label TEXT NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  branch_ids INTEGER[] NOT NULL DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE payments ADD COLUMN IF NOT EXISTS qi_card_id INTEGER;
CREATE INDEX IF NOT EXISTS ix_payments_qi_card ON payments (qi_card_id) WHERE qi_card_id IS NOT NULL;

INSERT INTO qi_cards (label, branch_ids)
SELECT s.label, s.ids FROM (
  SELECT 'كي كارت 2009' AS label, ARRAY(SELECT id FROM branches WHERE name LIKE '%بغداد%' ORDER BY id) AS ids, 1 AS ord
  UNION ALL SELECT 'كي كارت 4325', ARRAY(SELECT id FROM branches WHERE name LIKE '%ذي قار%' ORDER BY id), 2
  UNION ALL SELECT 'حساب السوبر', ARRAY(SELECT id FROM branches WHERE name LIKE '%كربلاء%' ORDER BY id), 3
) s
WHERE NOT EXISTS (SELECT 1 FROM qi_cards) AND cardinality(s.ids) > 0
ORDER BY s.ord;
`;
