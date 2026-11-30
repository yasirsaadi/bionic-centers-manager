// **الأوراقُ المطبوعة لكلّ جزء ولافتةُ «نسخةٌ أحدث»** (ترحيل ٢١٠، §4.hj — المرحلةُ الخامسة، قرارا المالك ٨ و٩) — القواعدُ الصرفة المشتركة.
//
//  • ثلاثُ أوراقٍ من **لقطة النسخة النافذة** وحدها (`PlanSnapshot`): (أ) **نسخةُ الملفّ** بلوح الإسناد — للمعتمِد والأخصائيّ؛ (ب) **ورقةُ الأجهزة**
//    لحاملي جزء الأجهزة؛ (ج) **ورقةُ التمارين** لحاملي جزء التمارين. وكلُّ ورقةٍ تقول نسختَها وبصمتَها.
//  • **ما تغيّر في جزئك** — الفرقُ (`diffSnapshots`) مقصوراً على أقسام الجزء (`PART_DIFF_SECTIONS`)؛ فنسخةٌ لم تمسّ جزءاً لا تطلب إقرارَ حامله.
import type { PlanDiff, DiffSection } from "./physio_plan_versions";
import type { PlanPart } from "./physio_plan_assignment";

export const PLAN_SHEETS = ["file", "devices", "exercises"] as const;
export type PlanSheet = (typeof PLAN_SHEETS)[number];
export const isPlanSheet = (v: unknown): v is PlanSheet => typeof v === "string" && (PLAN_SHEETS as readonly string[]).includes(v);
export const SHEET_LABELS: Record<PlanSheet, string> = { file: "نسخة الملف", devices: "ورقة الأجهزة", exercises: "ورقة التمارين" };
export const SHEET_TITLES: Record<PlanSheet, string> = {
  file: "خطة العلاج الطبيعي — نسخة الملف",
  devices: "خطة العلاج الطبيعي — ورقة الأجهزة",
  exercises: "خطة العلاج الطبيعي — ورقة التمارين",
};
/** جزءُ الورقة — ونسخةُ الملفّ ليست لجزء. */
export const sheetPart = (s: PlanSheet): PlanPart | null => (s === "file" ? null : s);

/**
 * **أقسامُ الفرق التي تعني حاملَ كلّ جزء**. المشتركُ (الجرعةُ والمسارُ والاحتياطاتُ وقواعدُ التوقّف والممنوعُ وما لم يُسمَّ) يعني الاثنين؛
 * والأجهزةُ لحاملها، والمراحلُ وتمارينُها وبرنامجُ البيت لحامل التمارين. **ولا يطلب إقراراً** ما لا يغيّر التنفيذ: الأهدافُ والمبرّراتُ
 * ونصوصُ البروتوكول والمقاييسُ والمصادر (تُقرأ في «سجلّ النسخ»).
 */
const SHARED: DiffSection[] = ["dose", "track", "precautions", "stopRules", "forbidden", "other"];
export const PART_DIFF_SECTIONS: Record<PlanPart, DiffSection[]> = {
  devices: [...SHARED, "devices"],
  exercises: [...SHARED, "phases", "exercises", "homeProgram"],
};
export function diffForPart(d: PlanDiff, part: PlanPart): PlanDiff {
  const keep = PART_DIFF_SECTIONS[part];
  const sections = d.sections.filter((s) => keep.includes(s.key));
  return { empty: sections.length === 0, sections };
}

/** **أساسُ اللافتة** لحاملٍ: أعلى ما رآه — إقرارُه، أو بذرةُ حمله الجزء (الإسنادُ وفتحُه، أو اعتمادُ بديله). لا شيء ⟵ `null` (لا يُعرف — لا لافتة). */
export function bannerBaseline(seeds: readonly (number | null | undefined)[]): number | null {
  const xs = seeds.filter((x): x is number => typeof x === "number" && Number.isInteger(x) && x >= 1);
  return xs.length ? Math.max(...xs) : null;
}

export const PART_VERSION_UNACKED = "part_version_unacknowledged";
export const partVersionUnackedText = (partLabel: string, version: string) =>
  `عُدّل جزءُ «${partLabel}» في النسخة ${version} — اقرأ «ما تغيّر في جزئك» واضغط «قرأتُها» قبل تسجيله`;
