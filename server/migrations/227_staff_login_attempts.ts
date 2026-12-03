// Migration 227: حدُّ محاولات دخول الموظّفين (قرارُ المالك ٢٠٢٦-١٢-٠٣ — §4.ie).
//  • `staff_login_attempts` — عدّادُ المحاولات الخاطئة لكلّ «اسمٍ وجهاز» (`user:…|ip:…`) وللاسم من كلّ الأجهزة (`acct:…`) ولكلّ جهاز (`ip:…`)، بلا مفتاحٍ أجنبيّ.
// تُعاد بلا أثر.
export const name = "227_staff_login_attempts";

export const sql = `
CREATE TABLE IF NOT EXISTS staff_login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ NULL,
  last_failed_at TIMESTAMPTZ NULL
);
ALTER TABLE staff_login_attempts ADD COLUMN IF NOT EXISTS last_failed_at TIMESTAMPTZ NULL;
`;
