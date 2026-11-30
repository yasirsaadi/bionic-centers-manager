// Migration 211: **الإشعاراتُ داخل التطبيق** — صندوقٌ لكلّ موظّف (قرارُ المالك ٢٠٢٦-١١-٣٠، «ذاكرتك» البند ١: تلغرام متوقّفٌ في العراق).
//
//  • `staff_inbox` — كلُّ تنبيهٍ يُكتب في `staff_notification_outbox` يصل صندوقَ كلِّ مَن يستلمه بالقاعدة نفسِها (اختيارُ المسؤول ودورُه وفرعُه)
//    **ولو لم يربط حسابَه بتلغرام**. صفٌّ لكلّ (تنبيه، موظّف) — `uq_staff_inbox_outbox_user` يجعل التسليمَ مرّةً واحدة ولو أُعيد.
//  • `staff_notification_outbox.inbox_at` — متى سُلِّم الصفُّ للصناديق؛ مستقلٌّ عن `status` (تلغرام) فلا ينتظر أحدُهما الآخر.
//    **والقديمُ قبل ساعةٍ تاريخٌ لا يُسلَّم** (لا يغرق صندوقُ موظّفٍ يومَ النشر بتنبيهات أسابيع) — وما كُتب في الساعة الأخيرة يُسلَّم.
//  • لا `patient_id`: يتبع الحسابَ (`ON DELETE CASCADE`). والمحوُ بعد تسعين يوماً كرونٌ يوميّ (`server/staff_inbox/cleanup.ts`).
export const name = "211_staff_inbox";

export const sql = `
CREATE TABLE IF NOT EXISTS staff_inbox (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES system_users(id) ON DELETE CASCADE,
  outbox_id   INTEGER REFERENCES staff_notification_outbox(id) ON DELETE SET NULL,
  event_type  TEXT    NOT NULL,
  text        TEXT    NOT NULL,
  link_path   TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_inbox_outbox_user ON staff_inbox(outbox_id, user_id) WHERE outbox_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_staff_inbox_user ON staff_inbox(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_staff_inbox_unread ON staff_inbox(user_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_inbox_created ON staff_inbox(created_at);

ALTER TABLE staff_notification_outbox ADD COLUMN IF NOT EXISTS inbox_at TIMESTAMPTZ;
UPDATE staff_notification_outbox SET inbox_at = now()
 WHERE inbox_at IS NULL AND created_at < now() - interval '1 hour';
CREATE INDEX IF NOT EXISTS idx_staff_outbox_inbox_pending ON staff_notification_outbox(id) WHERE inbox_at IS NULL;
`;
