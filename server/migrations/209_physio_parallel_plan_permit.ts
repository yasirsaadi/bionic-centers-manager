// Migration 209: **خطّةٌ يدويةٌ موازية لخطّة Bionic AI نافذة** (§4.hi — الثغرةُ ١ من §4.hc، قرارُ المالك ٢٠٢٦-١١-٢٩ «نعم»).
//
//  • خمسةُ أعمدةٍ على `physio_plans` تقول **مَن سمح بخطّةٍ يدويةٍ والمريضُ له خطّةُ Bionic AI معتمَدة، ومتى ولماذا**، ورقمَ خطّة Bionic AI يومها.
//    بلاها لا تبدأ الخطّةُ اليدويةُ («بدء العلاج» · «اعتماد») ولا تُنفَّذ جلساتُها ما دامت خطّةُ Bionic AI نافذة (`parallelBlockOf` · `assertNotParallelTx` في `server/physio_plans/store.ts`).
//  • **ولا يقف شيءٌ يومَ النشر** (أقلُّ الخيارات إرباكاً): كلُّ خطّةٍ يدوية **تُنفَّذ الآن** (معتمَدة) لمريضٍ له خطّةُ Bionic AI معتمَدة تُعطى سماحاً
//    مكتوباً باسم هذا الترحيل وسببه، وسطرَ تدقيقٍ بالقديم والجديد — فتبقى تُنفَّذ، ويرى كلُّ مَن يفتحها «موازيةٌ لخطّة Bionic AI — سُمح بها:
//    كانت تُنفَّذ قبل القاعدة». والمسوّدةُ والمنتظرةُ تحت القاعدة من أوّل يوم (لم تبدأ — فلا يقف علاجٌ قائم).
//  • القيدُ: السماحُ كاملٌ أو غائب (وقتُه وسببُه معاً) — في نصّ الترحيل كي يصل الإنتاجَ (§4.fl).
//  • idempotent: `IF NOT EXISTS`، والقيدُ بفحص `pg_constraint`، والملءُ لصفوفٍ بلا سماحٍ وحدها.
export const name = "209_physio_parallel_plan_permit";

export const sql = `
ALTER TABLE physio_plans ADD COLUMN IF NOT EXISTS parallel_permit_at timestamptz;
ALTER TABLE physio_plans ADD COLUMN IF NOT EXISTS parallel_permit_by integer REFERENCES system_users(id);
ALTER TABLE physio_plans ADD COLUMN IF NOT EXISTS parallel_permit_by_name text;
ALTER TABLE physio_plans ADD COLUMN IF NOT EXISTS parallel_permit_reason text;
ALTER TABLE physio_plans ADD COLUMN IF NOT EXISTS parallel_permit_opus_plan_id integer;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_pp_parallel_permit') THEN
    ALTER TABLE physio_plans ADD CONSTRAINT ck_pp_parallel_permit CHECK (
      (parallel_permit_at IS NULL AND parallel_permit_reason IS NULL)
      OR (parallel_permit_at IS NOT NULL AND parallel_permit_reason IS NOT NULL AND length(btrim(parallel_permit_reason)) > 0));
  END IF;
END $$;

CREATE TEMP TABLE _pp_parallel ON COMMIT DROP AS
SELECT m.id, m.branch_id,
       (SELECT o.id FROM physio_plans o WHERE o.patient_id = m.patient_id AND o.origin = 'opus' AND o.status = 'approved' AND o.id <> m.id
         ORDER BY o.id DESC LIMIT 1) AS opus_id
FROM physio_plans m
WHERE m.origin <> 'opus' AND m.status = 'approved' AND m.parallel_permit_at IS NULL
  AND EXISTS (SELECT 1 FROM physio_plans o WHERE o.patient_id = m.patient_id AND o.origin = 'opus' AND o.status = 'approved' AND o.id <> m.id);

INSERT INTO audit_log (entity_type, entity_id, action, user_id, user_name, branch_id, old_values, new_values, notes)
SELECT 'physio_plan', id, 'parallel_permit', NULL, 'ترحيل 209', branch_id,
       json_build_object('parallelPermit', NULL)::text,
       json_build_object('parallelPermitReason', 'كانت تُنفَّذ قبل القاعدة (ترحيل 209)', 'parallelPermitOpusPlanId', opus_id)::text,
       'خطّةٌ يدوية تُنفَّذ والمريضُ له خطّةُ Bionic AI معتمَدة — بقيت تُنفَّذ يومَ القاعدة بسماحٍ باسم الترحيل'
FROM _pp_parallel;

UPDATE physio_plans p SET parallel_permit_at = now(), parallel_permit_by = NULL, parallel_permit_by_name = 'ترحيل 209',
       parallel_permit_reason = 'كانت تُنفَّذ قبل القاعدة (ترحيل 209)', parallel_permit_opus_plan_id = g.opus_id
FROM _pp_parallel g WHERE p.id = g.id;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM _pp_parallel;
  RAISE NOTICE '[209] خططٌ يدوية موازية بقيت تُنفَّذ بسماح الترحيل: %', n;
END $$;
`;
