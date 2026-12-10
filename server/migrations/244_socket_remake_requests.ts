// Migration 244: «إعادة قالب» (§4.jq — ٢٠٢٦-١٢-١٠).
//
// طلبُ موظّفي الاستعلامات عبر المالك: مريضُ أطرافٍ لم يُسلَّم جهازُه يعود لإعادة القالب. الاستعلاماتُ يطلب بسببٍ واحد ويختار الخبير،
// والمسؤولُ وحده يعتمد — وعند الاعتماد يُلغى القالبُ الحاليّ داخل الأمر ويصل الخبيرَ التنبيه.
//  • `socket_remake_requests` — الطلبُ وقرارُه، وطلبٌ معلَّقٌ واحد لكلّ أمر.
//  • تنبيهُ «طلب إعادة قالب ينتظر القرار» يُشعَل للمسؤولين النشطين، و«قرارُ طلبه» لمن يقف أمام المريض (الاستقبالُ ومديرُ الفرع).
// إضافيّ، idempotent، ولا يمسّ صفّاً قائماً.
export const name = "244_socket_remake_requests";

export const sql = `
CREATE TABLE IF NOT EXISTS socket_remake_requests (
  id SERIAL PRIMARY KEY,
  work_order_id INTEGER NOT NULL REFERENCES prosthetic_work_orders(id),
  branch_id INTEGER,
  reason TEXT NOT NULL,
  expert_user_id INTEGER NOT NULL,
  current_expert_user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by INTEGER,
  requested_by_name TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by INTEGER,
  decided_by_name TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_srr_one_pending ON socket_remake_requests (work_order_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS ix_srr_status ON socket_remake_requests (status);

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'socket_remake_pending' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND u.role = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'socket_remake_decided' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND u.role IN ('reception', 'branch_manager')
ON CONFLICT DO NOTHING;
`;
