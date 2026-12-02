// Migration 219: التعليماتُ المعدَّلة لتمرين الخطّة (واقعةُ المقترح ١٣ للسجلّ الاصطناعي ٣٢٩٠ — ٢٠٢٦-١٢-٠٢).
//
// الجرّاحُ منع الانحناء وفي البطاقة «يساعد اليدُ القدم» — فالمعتمِدُ يكتب تعليماتٍ تحلّ محلَّ تعليمات البطاقة لهذا المريض وحده
// (`PlanSnapshot.phases[].exercises[].adaptedAr`، وتُفحص بقيود المعاينة)، وتُنسخ إلى الصفّ الحيّ ليطبعها ورقُ البيت والمنفّذ بدل نصّ البطاقة.
// عمودٌ فارغٌ لكلّ صفٍّ قائم — لا يتغيّر شيءٌ في خطّةٍ قائمة.
export const name = "219_plan_exercise_adapted_text";

export const sql = `
ALTER TABLE physio_plan_phase_exercises ADD COLUMN IF NOT EXISTS adapted_ar TEXT;
`;
