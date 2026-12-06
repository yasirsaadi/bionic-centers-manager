// **قاصةُ ذمّة المستشفى — ذي قار** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jd).
//
// • نوعان جديدان في جدول الدفتر: `custody_out` (نهايةُ الوارد — من قاصة المركز إلى قاصة الذمّة) و`custody_return`
//   (ما تعيده التسويةُ إلى قاصة المركز). ليسا مصروفاً ولا وارداً من مريض — فيُوسَّع قيدُ النوع وحده.
// • جدولُ التسويات: الرقمان (المستلَم ونسبةُ المستشفى) والأيّامُ المؤشَّرة ويومُ التسوية، وما كتبته معها (سطرُ الدفتر ومصروفُ
//   النسبة وتسليمُ المربّع)، وحذفٌ ناعمٌ للمسؤول.
// إضافيّ، idempotent، بلا مفتاحٍ إلى `patients` (فلا يمسّ كاسكيدَ حذف المريض)، وبلا لمسِ صفٍّ قائم.

export const name = "239_hospital_custody";

export const sql = `
ALTER TABLE cash_book_entries DROP CONSTRAINT IF EXISTS cash_book_entries_kind_check;
ALTER TABLE cash_book_entries ADD CONSTRAINT cash_book_entries_kind_check
  CHECK (kind IN ('income_other', 'dr_transfer', 'dr_ratio', 'ratio_received', 'materials_withdrawn', 'payroll_withdrawn',
                  'custody_out', 'custody_return'));

CREATE TABLE IF NOT EXISTS hospital_custody_settlements (
  id SERIAL PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  book TEXT NOT NULL CHECK (book IN ('devices', 'physio')),
  settled_on DATE NOT NULL,
  from_day DATE NOT NULL,
  to_day DATE NOT NULL,
  received_amount INTEGER NOT NULL CHECK (received_amount >= 0),
  hospital_share INTEGER NOT NULL CHECK (hospital_share >= 0),
  sent_in_range INTEGER NOT NULL DEFAULT 0,
  pct INTEGER,
  note TEXT,
  return_entry_id INTEGER REFERENCES cash_book_entries(id),
  share_expense_id INTEGER,
  delivery_id INTEGER,
  created_by INTEGER REFERENCES system_users(id),
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  deleted_by INTEGER REFERENCES system_users(id),
  CHECK (received_amount + hospital_share > 0),
  CHECK (from_day <= to_day AND to_day <= settled_on)
);
CREATE INDEX IF NOT EXISTS ix_hcs_branch_book ON hospital_custody_settlements (branch_id, book, settled_on) WHERE deleted_at IS NULL;
`;
