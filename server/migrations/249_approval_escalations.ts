// Migration 249: تحويلُ الاعتماد المتأخّر إلى مدير الفرع (§4.jy — قرارُ المالك ٢٠٢٦-١٢-١٨).
//
// `approval_escalations` صفٌّ لكلّ طلبٍ ماليّ تحوّل إلى مدراء فرعه بعد المهلة: متى، ولمن، والتذكيرُ بعد ٦٠ دقيقة، ومَن قرّر وهل بالتفويض،
// ومتى دخل ملخّصَ المالك اليوميّ. **معرّفُ الطلب بلا مفتاحٍ أجنبيّ** (خمسةُ جداولَ مختلفة)، ولا مريضَ فيه فلا يمسّ كاسكيدَ الحذف.
// والإعدادُ في `system_settings` (المهلةُ ٣٠ والفروعُ كلُّها مُشعَلة) ومعه `since` = لحظةُ هذا الترحيل: لا يتحوّل طلبٌ أقدم منها.
// والتنبيهاتُ الثلاثة تُشعَل للمسؤولين ولمدراء الفروع النشطين. إضافيّ وidempotent، ولا يُكتب في صفٍّ قائم.
export const name = "249_approval_escalations";

export const sql = `
CREATE TABLE IF NOT EXISTS approval_escalations (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  request_id INTEGER NOT NULL,
  branch_id INTEGER NOT NULL,
  requested_by INTEGER,
  requested_at TIMESTAMPTZ NOT NULL,
  escalated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  manager_user_ids INTEGER[] NOT NULL DEFAULT '{}',
  reminded_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  decision TEXT,
  decided_by INTEGER,
  decided_by_name TEXT,
  delegated BOOLEAN NOT NULL DEFAULT false,
  summarized_at TIMESTAMPTZ,
  CONSTRAINT approval_escalations_kind_check CHECK (kind IN ('fcr', 'mcr', 'reserve', 'refund', 'hospital')),
  CONSTRAINT approval_escalations_decision_check CHECK (decision IS NULL OR decision IN ('approved', 'rejected'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_approval_escalations_request ON approval_escalations (kind, request_id);
CREATE INDEX IF NOT EXISTS ix_approval_escalations_open ON approval_escalations (branch_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_approval_escalations_digest ON approval_escalations (closed_at) WHERE delegated AND summarized_at IS NULL;

INSERT INTO system_settings (setting_key, setting_value)
VALUES ('approval_escalation', json_build_object('waitMinutes', 30, 'disabledBranchIds', json_build_array(), 'since', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))::text)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, e.event_type FROM system_users u
  CROSS JOIN (VALUES ('approval_escalated'), ('approval_escalation_reminder')) AS e(event_type)
 WHERE COALESCE(u.is_active, true)
   AND (u.role = 'branch_manager' OR COALESCE(u.extra_roles, '[]'::jsonb) @> '["branch_manager"]'::jsonb)
ON CONFLICT DO NOTHING;

INSERT INTO staff_notification_prefs (user_id, event_type)
SELECT u.id, e.event_type FROM system_users u
  CROSS JOIN (VALUES ('approval_escalation_reminder'), ('approval_delegated_digest')) AS e(event_type)
 WHERE COALESCE(u.is_active, true) AND u.role = 'admin'
ON CONFLICT DO NOTHING;
`;
