// Migration 251: طلبُ تغيير رقمٍ في قاصة ذمّة المستشفى (§4.jd التكملة ٤ — قرارُ المالك ٢٠٢٦-١٢-٢٤ «أعتمد القاعدتين»).
//
// المحاسبُ يطلب تغييرَ مبلغ «نهاية الوارد» أو أرقام تسويةٍ مع المستشفى بسببٍ مكتوب، ويرى تنبيهاً بأثره ثمّ «فهمت» —
// فيعتمده مديرُ الفرع ثمّ المسؤول، ولا يتغيّر رقمٌ قبل الاعتمادين. وطلبُ مدير الفرع يكفيه المسؤول.
// `stage`: manager (ينتظر المدير) · admin (ينتظر المسؤول) · approved · rejected. والهدفُ بلا مفتاحٍ أجنبيّ (سطرُ دفترٍ أو تسوية)،
// ولا مريضَ فيه فلا يمسّ كاسكيدَ الحذف. وطلبٌ مفتوحٌ واحد لكلّ هدف. إضافيّ وidempotent.
export const name = "251_custody_change_requests";

export const sql = `
CREATE TABLE IF NOT EXISTS custody_change_requests (
  id SERIAL PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  book TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  before_values JSONB NOT NULL,
  after_values JSONB NOT NULL,
  reason TEXT NOT NULL,
  stage TEXT NOT NULL,
  requested_by INTEGER,
  requested_by_name TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  manager_by INTEGER,
  manager_by_name TEXT,
  manager_at TIMESTAMPTZ,
  manager_note TEXT,
  decided_by INTEGER,
  decided_by_name TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  result_id INTEGER,
  CONSTRAINT ccr_target_type_check CHECK (target_type IN ('send', 'settlement')),
  CONSTRAINT ccr_stage_check CHECK (stage IN ('manager', 'admin', 'approved', 'rejected')),
  CONSTRAINT ccr_book_check CHECK (book IN ('devices', 'physio'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ccr_open_target ON custody_change_requests (target_type, target_id) WHERE stage IN ('manager', 'admin');
CREATE INDEX IF NOT EXISTS ix_ccr_open_branch ON custody_change_requests (branch_id, book) WHERE stage IN ('manager', 'admin');
`;
