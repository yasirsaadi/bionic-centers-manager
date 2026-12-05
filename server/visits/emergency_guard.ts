// §4.iv التكملة ٢ — **العلامةُ الطارئة تمنع جلسةَ العلاج الطبيعي من «تسجيل زيارة» كما تمنعها من الخطّة** (واقعةُ وكيل كروم على WB-03323:
// معاينةٌ وُقّعت بذيل الفرس «نعم» فرُدّت الخطّة، وقُبلت «تسجيل زيارة جلسة علاج طبيعي ⟵ تمارين تأهيلية» وسُجّلت «تجاوز بـ 1»).
// القاعدةُ قاعدةُ الخطّة نفسُها (`assertNoEmergencyRedFlagTx`): آخرُ معاينة علاجٍ طبيعيّ حيّة موقَّعة في يوم الزيارة أو قبله فيها طارئةٌ «نعم» ⟵ ٤٠٩
// `red_flag_emergency`، ويرفعها معاينةٌ أحدث تُجاب فيها العلامة. **والجلسةُ** نوعُ علاجٍ طبيعيّ (`isSameDaySessionType` — بلا «استشارة طبية»)
// في زيارةٍ ليست سجلَّ شراء («خدمة جديدة» · «إضافة نوع حالة»): فالاستشارةُ وطلبُ المعاينة الجديدة والدفعُ والشراءُ والحذفُ وزياراتُ الأجهزة تبقى.
import { isSameDaySessionType } from "@shared/same_day_session";
import { NON_ATTENDANCE_VISIT_DETAILS } from "@shared/daily_report_scope";
import { assertNoEmergencyRedFlagTx } from "../physio_plans/store";

/** زيارةٌ تُعدّ جلسةَ علاجٍ طبيعيّ — النوعُ والتفاصيل. */
export function isPhysioSessionVisit(v: { treatmentType?: string | null; details?: string | null }): boolean {
  if (!isSameDaySessionType(v.treatmentType)) return false;
  return !(NON_ATTENDANCE_VISIT_DETAILS as readonly string[]).includes(String(v.details ?? "").trim());
}

/** يرمي `PlanError` ٤٠٩ `red_flag_emergency` لجلسة علاجٍ طبيعيّ والمعاينةُ النافذة يومَها طارئة. `day`: يومُ الزيارة ببغداد (YYYY-MM-DD). */
export async function assertNoEmergencyForPhysioVisitTx(ex: any, patientId: number,
  v: { treatmentType?: string | null; details?: string | null }, day: string): Promise<void> {
  if (!isPhysioSessionVisit(v)) return;
  await assertNoEmergencyRedFlagTx(ex, patientId, day);
}
