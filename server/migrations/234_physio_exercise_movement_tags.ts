// Migration 234: **وسومُ الحركة المنظّمة على بطاقات التمارين** (جوابُ سليم Q8 — §4.iq): «لا ركوعَ على الركبة» و«لا قرفصاء» و«لا صلاةَ على الأرض»
// و«أقصى ثنيٍ مسموح للركبة/للورك» قيودٌ تُطبَّق على الخطّة حتماً (`shared/physio_constraint_gate.ts`). والنصُّ وحده قد يفوته ما تتطلّبه البطاقةُ بنفسها
// (الحبو في «القطة-الجمل»، والسجودُ في مسار الصلاة)، فلكلّ بطاقةٍ وسومٌ تقول ذلك صراحةً — والبطاقةُ الموسومة ضدّ قيدها مخالفةٌ لا يرفعها إقرار
// (إلّا بتعليماتٍ معدَّلة تُراجَع).
//  - `movement_tags text[] NOT NULL DEFAULT '{}'` وقيدُ CHECK بالوسوم المعروفة (`MOVEMENT_TAGS`) — القيدُ هنا لأنّ قالبَ `db:push` بلا قيود CHECK (§4.fl).
//  - الزرعُ بالرمز لما يتطلّب الحركةَ بنفسه وحده (القائمةُ لسليم أن يراجعها)، ولا يكتب فوق وسمٍ عدّله المشرف (`WHERE movement_tags = '{}'`).
//  يُعاد بلا أثر.
export const name = "234_physio_exercise_movement_tags";

/** الوسومُ المعروفة — مطابقةٌ لـ`MOVEMENT_TAGS` في `shared/physio_constraint_gate.ts` (يتحقّق منها `test:physio-clinical-constraints`). */
export const TAGS = ["kneeling", "deep_squat", "floor_prayer", "floor_transfer", "knee_flex_gt90", "hip_flex_gt90"] as const;

/** البطاقةُ ⟵ وسومُها. */
export const SEED: Readonly<Record<string, readonly (typeof TAGS)[number][]>> = {
  "kneeling-floor-transfer": ["kneeling", "floor_transfer", "knee_flex_gt90"],
  "knee-flexion-step-stretch": ["knee_flex_gt90"],
  "prayer-kneeling-after-acl": ["kneeling", "floor_prayer"],
  "prayer-deep-flexion-meniscus": ["floor_prayer", "knee_flex_gt90"],
  "prayer-progression-hip": ["floor_prayer", "hip_flex_gt90"],
  "prayer-floor-sitting-hip-oa": ["floor_prayer", "hip_flex_gt90"],
  "prayer-bent-knee-ruku": ["floor_prayer"],
  "prayer-hemiparesis-pathway": ["floor_prayer"],
  "rcr-prayer-staged-return": ["floor_prayer"],
  "jia-prayer-floor-sitting-squat-toilet": ["floor_prayer", "deep_squat"],
  "ach-prayer-floor-squat-insertional": ["floor_prayer", "deep_squat"],
  "quadruped-rock-back": ["kneeling", "hip_flex_gt90"],
  "cat-camel": ["kneeling"],
  "bird-dog": ["kneeling"],
  "rcr-closed-chain-weight-shift": ["kneeling"],
  "single-knee-to-chest": ["knee_flex_gt90", "hip_flex_gt90"],
  "floor-rise-hemiparesis": ["floor_transfer"],
  "floor-to-stand-recovery": ["floor_transfer"],
  "osteo-floor-rise": ["floor_transfer"],
};

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export const sql = `
ALTER TABLE physio_exercises ADD COLUMN IF NOT EXISTS movement_tags TEXT[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_physio_exercises_movement_tags') THEN
    ALTER TABLE physio_exercises ADD CONSTRAINT ck_physio_exercises_movement_tags
      CHECK (movement_tags <@ ARRAY[${TAGS.map(lit).join(", ")}]::text[]);
  END IF;
END $$;
${Object.entries(SEED).map(([code, tags]) =>
  `UPDATE physio_exercises SET movement_tags = ARRAY[${tags.map(lit).join(", ")}]::text[] WHERE code = ${lit(code)} AND movement_tags = '{}';`).join("\n")}
`;
