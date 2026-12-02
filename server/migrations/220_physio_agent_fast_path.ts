// Migration 220: المسارُ السريع لـ Bionic AI — وضعُ الاختبار (§4.hz — ٢٠٢٦-١٢-٠٢).
//
// علَمٌ على الوظيفة: كاتبٌ واحد بلا بحثٍ ولا أسئلة على بروتوكول المكتبة المختار، والبوّاباتُ هي المراجع.
// **والقيدُ يجعله للتجربة وحدها** (`kind = 'eval'`): وظيفةٌ تكتب خطّةً لمريضٍ حقيقيّ لا تحمله — فلا يصل مريضاً قبل التحقّق السريريّ.
// عمودٌ بقيمةٍ افتراضية `false` — لا تتغيّر وظيفةٌ قائمة.
export const name = "220_physio_agent_fast_path";

export const sql = `
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS fast_path BOOLEAN NOT NULL DEFAULT false;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paj_fast_eval') THEN
    ALTER TABLE physio_agent_jobs ADD CONSTRAINT ck_paj_fast_eval CHECK (NOT fast_path OR kind = 'eval');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ix_paj_eval_finished ON physio_agent_jobs (fast_path, finished_at) WHERE kind = 'eval' AND finished_at IS NOT NULL;
`;
