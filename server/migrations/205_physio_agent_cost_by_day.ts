// Migration 205: كلفةُ Bionic AI بيوم الإنفاق — فالدورةُ الشهرية تبدأ أيَّ يومٍ يضبطه المالك (§4.he التكملة ٢، قرارُه ٢٠٢٦-١١-٢٩).
//
// الحدُّ والتنبيهُ وصفحةُ «تكلفة Bionic AI» صارت تقرأ **دورةً** تبدأ يومَ D من الشهر بتوقيت بغداد (الافتراضُ ٤ — يومُ تجدّد الرصيد الترويجيّ)
// لا الشهرَ التقويميّ. ومفتاحُ الشهر (`cost_by_month`، ترحيل ٢٠٣) لا يُقسم على حدٍّ في منتصفه، ومفتاحُ الدورة يفسد إن غيّر المالكُ اليوم.
// فـ`cost_by_day` (`{"YYYY-MM-DD": usd}` بيوم بغداد) يُجمع **في جملة `UPDATE` نفسِها** التي تجمع الجولة (`addJobUsageDelta`) — والدورةُ أيّاً
// كان يومُها مجموعُ أيّامها بدقّة. عمودٌ على صفّ الوظيفة كـ٢٠٣: لا مفتاحَ أجنبيّ، فلا كاسكيدَ ولا دمجَ يتغيّر.
//
// **القائمُ تقريبيّ** (لا يومَ محفوظاً قبل اليوم): حصّةُ شهر الإنشاء ⟵ يومُ الإنشاء، وحصّةُ شهرٍ بعده ⟵ **آخرُ يومٍ ممكن فيه** (اليومُ إن كان
// الشهرَ الجاري، وإلّا آخرُه): ما بعد شهر الإنشاء جولاتٌ جُمعت بعد ترحيل ٢٠٣ (٢٠٢٦-١١-٢٩) فهي أقربُ إلى اليوم، وأوّلُ الشهر كان يرميها
// في الدورة السابقة ليوم ٤ فينقص الدورةَ الجارية (مراجعةُ المرحلة). وما قبل ٢٠٢ (`cost_usd` فارغ) يبقى فارغاً ويُقرأ تقديراً بيوم إنشائه. والإعادةُ لا تمسّ صفّاً كُتب عمودُه.
// والقيدُ CHECK هنا (قالبُ `db:push` بلاه — §4.fl).
export const name = "205_physio_agent_cost_by_day";

export const sql = `
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS cost_by_day JSONB;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paj_cost_by_day') THEN
    ALTER TABLE physio_agent_jobs ADD CONSTRAINT ck_paj_cost_by_day CHECK (cost_by_day IS NULL OR jsonb_typeof(cost_by_day) = 'object');
  END IF;
END $$;
UPDATE physio_agent_jobs j
   SET cost_by_day = COALESCE((
     SELECT jsonb_object_agg(s.k, s.v) FROM (
       SELECT CASE WHEN e.key = to_char((j.created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM')
                   THEN to_char((j.created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM-DD')
                   ELSE LEAST(to_char((now() AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM-DD'),
                              to_char((e.key || '-01')::date + interval '1 month' - interval '1 day', 'YYYY-MM-DD')) END AS k,
              SUM(e.value::numeric) AS v
         FROM jsonb_each_text(j.cost_by_month) e GROUP BY 1) s), '{}'::jsonb)
 WHERE j.cost_by_day IS NULL AND j.cost_by_month IS NOT NULL;
UPDATE physio_agent_jobs
   SET cost_by_day = jsonb_build_object(to_char((created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM-DD'), cost_usd)
 WHERE cost_by_day IS NULL AND cost_usd IS NOT NULL;
`;
