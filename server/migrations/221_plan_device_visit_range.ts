// Migration 221: نطاقُ استعمال جهاز الخطّة بالزيارات (§4.ia التكملة ٤ — ٢٠٢٦-١٢-٠٢).
//
// التجربة ٣١: سببُ التيكار «في المرحلة الأولى» (الزيارات ١–٦) والجدولُ «كلّ جلسة … ٢٠ زيارة». النطاقُ صار حقلاً صريحاً على الجهاز
// يحكم الجدولَ والورقةَ والتنفيذ معاً؛ `NULL` = من أوّل الخطّة / إلى آخرها — فكلُّ خطّةٍ قائمة كما كانت.
export const name = "221_plan_device_visit_range";

export const sql = `
ALTER TABLE physio_plan_devices ADD COLUMN IF NOT EXISTS visits_from INTEGER;
ALTER TABLE physio_plan_devices ADD COLUMN IF NOT EXISTS visits_to INTEGER;
`;
