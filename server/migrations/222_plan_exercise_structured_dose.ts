// Migration 222: جرعةُ التمرين في المركز وتكرارُه في البيت قرارٌ منظّم (§4.ib — ٢٠٢٦-١٢-٠٢).
//
// كانت الجرعةُ نصّاً واحداً (`dose_note`) يجمع الزيارةَ والبيت فيُقسم بالعبارات. في الخطط الجديدة: `dose_structured` وملاحظةُ الزيارة وحدها
// (`visit_note`) وتكرارُ البيت أرقاماً (`home_times_per_day` · `home_days_per_week`) وملاحظتُه (`home_note`) — وقرارٌ بلا شيءٍ للبيت = «لا بيت».
// كلُّ صفٍّ قائم `false` فيُقرأ كما كان.
export const name = "222_plan_exercise_structured_dose";

export const sql = `
ALTER TABLE physio_plan_phase_exercises ADD COLUMN IF NOT EXISTS dose_structured BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE physio_plan_phase_exercises ADD COLUMN IF NOT EXISTS visit_note TEXT;
ALTER TABLE physio_plan_phase_exercises ADD COLUMN IF NOT EXISTS home_times_per_day INTEGER;
ALTER TABLE physio_plan_phase_exercises ADD COLUMN IF NOT EXISTS home_days_per_week INTEGER;
ALTER TABLE physio_plan_phase_exercises ADD COLUMN IF NOT EXISTS home_note TEXT;
`;
