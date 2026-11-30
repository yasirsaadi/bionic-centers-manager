// Migration 212: **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — قرارُ المالك ٢٠٢٦-١١-٣٠ «نعم ابدأ»، §4.hl).
//
//  • `staff_push_subscriptions` — جهازٌ لكلّ صفّ: عنوانُ خدمة الدفع (`endpoint` فريد) ومفتاحا التشفير، ولصاحب الحساب الذي فعّلها عليه.
//    الجهازُ نفسُه بحسابٍ آخر ينتقل إليه (`ON CONFLICT (endpoint)`)، والخروجُ يفكّه، وما ترفضه خدمةُ الدفع (٤٠٤/٤١٠) يُمحى عند الإرسال.
//  • لا `patient_id`: يتبع الحسابَ (`ON DELETE CASCADE`).
//  • مفتاحا VAPID في `system_settings` (`web_push_vapid`) — يولّدهما الخادمُ مرّةً عند أوّل حاجة، فلا متغيّرَ بيئة ولا مفتاحَ يُطلب من المالك.
export const name = "212_staff_push_subscriptions";

export const sql = `
CREATE TABLE IF NOT EXISTS staff_push_subscriptions (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES system_users(id) ON DELETE CASCADE,
  endpoint        TEXT    NOT NULL,
  p256dh          TEXT    NOT NULL,
  auth            TEXT    NOT NULL,
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at TIMESTAMPTZ,
  failures        INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_push_endpoint ON staff_push_subscriptions(endpoint);
CREATE INDEX IF NOT EXISTS idx_staff_push_user ON staff_push_subscriptions(user_id);
`;
