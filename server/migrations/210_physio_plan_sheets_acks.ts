// Migration 210: **الأوراقُ المطبوعة لكلّ جزء ولافتةُ «نسخةٌ أحدث» وإقرارُها** — المرحلةُ الخامسة من «المعاينة ⟵ خطّة Bionic AI»
// (قرارا المالك ٨ و٩، §4.hj — ٢٠٢٦-١١-٢٩: «نعم ابنيها»).
//
//  • `physio_plan_sheet_prints` — سجلُّ الطباعة: كلُّ ورقةٍ طُبعت (`file` نسخةُ الملفّ · `devices` ورقةُ الأجهزة · `exercises` ورقةُ التمارين)
//    تشير إلى النسخة التي طُبعت منها (`version_id` و`snapshot_hash`) ومَن طبعها ومتى؛ فالورقةُ في يد المعالج تُعرف نسختُها بعد أشهر.
//  • `physio_plan_part_acks` — **الإقرارُ** على `(plan_id, part, user_id, version)`: حاملُ الجزء قرأ النسخةَ ن («قرأتُها») أو طبع ورقةَ جزئه منها.
//    واللافتةُ تُقاس على آخر إقرارٍ له (وبذرتُها إسنادُه `assigned_version` وفتحُه `seen_at`، أو اعتمادُ بديله) — لا على ما قبل حمله الجزء.
//  • **لا `patient_id`** فيهما: يتبعان الخطّةَ والنسخة (`ON DELETE CASCADE`) — فالدمجُ لا يعيد توجيهَ شيء؛ و`deletePatient` يحذفهما صراحةً.
// والقيودُ CHECK مكتوبةٌ هنا (قالبُ `db:push` بلاها — §4.fl) بحارس `pg_constraint`، فالإعادةُ لا تفعل شيئاً.
export const name = "210_physio_plan_sheets_acks";

const ck = (table: string, cname: string, expr: string) => `
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${cname}') THEN
    ALTER TABLE ${table} ADD CONSTRAINT ${cname} CHECK (${expr});
  END IF;`;

export const sql = `
CREATE TABLE IF NOT EXISTS physio_plan_sheet_prints (
  id              SERIAL PRIMARY KEY,
  plan_id         INTEGER NOT NULL REFERENCES physio_plans(id) ON DELETE CASCADE,
  version_id      INTEGER NOT NULL REFERENCES physio_plan_versions(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  snapshot_hash   TEXT    NOT NULL,
  sheet           TEXT    NOT NULL,
  printed_by      INTEGER REFERENCES system_users(id),
  printed_by_name TEXT,
  printed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$ BEGIN
${ck("physio_plan_sheet_prints", "ck_ppsh_sheet", "sheet IN ('file','devices','exercises')")}
${ck("physio_plan_sheet_prints", "ck_ppsh_version", "version >= 1")}
END $$;
CREATE INDEX IF NOT EXISTS idx_ppsh_plan ON physio_plan_sheet_prints(plan_id, printed_at);

CREATE TABLE IF NOT EXISTS physio_plan_part_acks (
  plan_id         INTEGER NOT NULL REFERENCES physio_plans(id) ON DELETE CASCADE,
  part            TEXT    NOT NULL,
  user_id         INTEGER NOT NULL REFERENCES system_users(id),
  version         INTEGER NOT NULL,
  version_id      INTEGER NOT NULL REFERENCES physio_plan_versions(id) ON DELETE CASCADE,
  how             TEXT    NOT NULL,
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id, part, user_id, version)
);
DO $$ BEGIN
${ck("physio_plan_part_acks", "ck_ppack_part", "part IN ('devices','exercises')")}
${ck("physio_plan_part_acks", "ck_ppack_how", "how IN ('read','printed')")}
${ck("physio_plan_part_acks", "ck_ppack_version", "version >= 1")}
END $$;
CREATE INDEX IF NOT EXISTS idx_ppack_user ON physio_plan_part_acks(user_id);
`;
