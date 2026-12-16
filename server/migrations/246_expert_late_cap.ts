// Migration 246: سقفُ المتأخّرين لخبراء الأطراف والمساند (§4.jt — قراراتُ المالك ٢٠٢٦-١٢-١٧).
//
//  • `expert_late_cap_requests` — طلبُ إسنادٍ لخبيرٍ فوق الحدّ (`assign`) وطلبُ إخراج حالةٍ من العدّاد (`exclude`)، وقرارُ المالك.
//  • `expert_late_exclusion_acks` — إشارةُ مدير الفرع الأسبوعية «سأحلّ الأمر» على الحالة المستثناة.
//  • تنبيهُ «ينتظر اعتمادك» للمسؤولين النشطين، و«قرارُ طلبه» لمن يُسند أو يطلب (الاستقبال ومدير الفرع والخبراء).
// إضافيّ، idempotent، ولا يمسّ صفّاً قائماً.
export const name = "246_expert_late_cap";

export const sql = `
CREATE TABLE IF NOT EXISTS expert_late_cap_requests (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('assign', 'exclude')),
  work_order_id INTEGER NOT NULL REFERENCES prosthetic_work_orders(id),
  branch_id INTEGER,
  expert_user_id INTEGER NOT NULL,
  previous_expert_user_id INTEGER,
  late_count INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'lapsed')),
  requested_by INTEGER,
  requested_by_name TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by INTEGER,
  decided_by_name TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  replacement_expert_user_id INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_elcr_one_pending ON expert_late_cap_requests (work_order_id, kind) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS ix_elcr_status ON expert_late_cap_requests (status, kind);
CREATE INDEX IF NOT EXISTS ix_elcr_order ON expert_late_cap_requests (work_order_id);

CREATE TABLE IF NOT EXISTS expert_late_exclusion_acks (
  id SERIAL PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES expert_late_cap_requests(id),
  user_id INTEGER NOT NULL,
  user_name TEXT,
  acked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_elea_req_user ON expert_late_exclusion_acks (request_id, user_id, acked_at);

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'late_cap_pending' FROM system_users u
 WHERE COALESCE(u.is_active, true) AND u.role = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, 'late_cap_decided' FROM system_users u
 WHERE COALESCE(u.is_active, true)
   AND (u.role IN ('reception', 'branch_manager', 'prosthetics_expert')
        OR COALESCE(u.extra_roles, '[]'::jsonb) ?| ARRAY['reception', 'branch_manager', 'prosthetics_expert']
        OR COALESCE(u.can_work_as_expert, false))
ON CONFLICT DO NOTHING;
`;
