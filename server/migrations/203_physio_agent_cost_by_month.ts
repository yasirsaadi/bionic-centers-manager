// Migration 203: كلفةُ Bionic AI بشهر الإنفاق لا بشهر إنشاء الوظيفة (مراجعةُ Codex على #782 — §4.he التكملة).
//
// `monthSpendUsd` كان يجمع مجموعَ كلّ وظيفةٍ (`cost_usd`) بشهر `created_at` — فوظيفةٌ بدأت آخرَ الشهر وأنفقت بعد منتصف ليل بغداد تُنسب كلُّها إلى
// الشهر الماضي، والحدُّ الشهريّ يُتجاوز في الجديد. فالآن `cost_by_month` (`{"YYYY-MM": usd}`) يُجمع **في جملة `UPDATE` نفسِها** التي تجمع الجولة
// (`addJobUsageDelta`)، بشهر بغداد لحظةَ الكتابة؛ و`cost_usd` مجموعُ الوظيفة كما كان. عمودٌ على صفّ الوظيفة لا جدولٌ: لا مفتاحَ أجنبيّ جديد
// (فلا كاسكيدَ ولا دمجَ يتغيّر) والجمعُ ذرّيٌّ مع الجولة.
// والقائمُ: ما له `cost_usd` يُنسب كلُّه إلى شهر إنشائه (ما كان يُقرأ به) — والإعادةُ لا تمسّ صفّاً كُتب عمودُه. وما قبل ٢٠٢ (`cost_usd` فارغ)
// يبقى فارغاً ويُقرأ تقديراً بشهر إنشائه كما كان. والقيدُ CHECK هنا (قالبُ `db:push` بلاه — §4.fl).
export const name = "203_physio_agent_cost_by_month";

export const sql = `
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS cost_by_month JSONB;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paj_cost_by_month') THEN
    ALTER TABLE physio_agent_jobs ADD CONSTRAINT ck_paj_cost_by_month CHECK (cost_by_month IS NULL OR jsonb_typeof(cost_by_month) = 'object');
  END IF;
END $$;
UPDATE physio_agent_jobs
   SET cost_by_month = jsonb_build_object(to_char((created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM'), cost_usd)
 WHERE cost_by_month IS NULL AND cost_usd IS NOT NULL;
`;
