// §4.hr — **جلستان من النوع نفسِه للمريض في اليوم نفسِه** (قرارُ سليم ٢٠٢٦-١٢-٠١، الخيار أ): تنبيهٌ يُؤكَّد لا منع.
// النوعُ نوعُ علاج الزيارة (`visits.treatment_type`) من أنواع العلاج الطبيعي، و«استشارة طبية» ليست جلسة. وجلستان من نوعين (تمارين وروبوت) بلا تنبيه.
// الخادمُ يردّ ٤٠٩ `same_day_same_type` بالجلسة الموجودة، والشاشةُ تسأل «متأكّد؟» وتعيد الإرسال بـ`confirmSameDay: true`.
import { PHYSIO_KNOWN_TREATMENT_TYPES } from "./pricing";
import { toEnglishDigits } from "./digits";

export const SAME_DAY_SAME_TYPE = "same_day_same_type";

/** أنواعُ الجلسات التي يُنبَّه على تكرارها — أنواعُ العلاج الطبيعي (الحاليّةُ والمتقاعدة) بلا «استشارة طبية». */
export const SAME_DAY_SESSION_TYPES: readonly string[] = PHYSIO_KNOWN_TREATMENT_TYPES.filter((t) => t !== "استشارة طبية");

export const isSameDaySessionType = (t: string | null | undefined): boolean => SAME_DAY_SESSION_TYPES.includes(String(t ?? "").trim());

export interface SameDayExisting { visitId: number; treatmentType: string; time: string | null; byName: string | null; fromPlan: boolean }

/** نصُّ التنبيه: «اليوم» لجلسةٍ بتاريخ اليوم، وإلّا التاريخ. */
export function sameDaySameTypeText(treatmentType: string, day: string, today: string): string {
  const when = day === today ? "اليوم" : `يومَ ${toEnglishDigits(day)}`;
  return `سُجّلت للمريض ${when} جلسةُ «${treatmentType}» — من النوع نفسِه. متأكّدٌ أنّها جلسةٌ ثانية؟`;
}
