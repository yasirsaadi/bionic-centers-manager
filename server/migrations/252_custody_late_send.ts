// Migration 252: «نهاية الوارد» ليومٍ فات بطلبٍ يُعتمد (§4.jd التكملة ٥ — طلبُ المالك ٢٠٢٦-١٢-٢٤:
// «وارد البارحة ٢٠٠ الف في ذي قار ارادوا ارساله الان … اقترح جعله ممكن لكن بتنبيه ثم اعتماد»).
// نوعُ هدفٍ ثالث `late_send` في `custody_change_requests`، وهدفُه اليومُ رقماً (yyyymmdd) — فالطلبُ المفتوحُ الواحد
// يصير لكلّ فرعٍ ودفترٍ وهدف (كان لكلّ هدف وحده، والسطرُ والتسويةُ رقمان فريدان فلا يتغيّر معناه لهما). إضافيّ وidempotent.
export const name = "252_custody_late_send";

export const sql = `
ALTER TABLE custody_change_requests DROP CONSTRAINT IF EXISTS ccr_target_type_check;
ALTER TABLE custody_change_requests ADD CONSTRAINT ccr_target_type_check CHECK (target_type IN ('send', 'settlement', 'late_send'));
DROP INDEX IF EXISTS uq_ccr_open_target;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ccr_open_target2 ON custody_change_requests (branch_id, book, target_type, target_id) WHERE stage IN ('manager', 'admin');
`;
