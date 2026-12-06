// **مَن كان في المركز اليوم** — تعريفٌ واحد لصفوف السجلّ ولعدّاده.
//
// ══ العطبُ الذي يغلقه (لاحظه المالك على الإنتاج) ═══════════════════════
// مرشِّح «مرضى اليوم» كان يسأل جدول الزيارات وحده. والزيارةُ **صفٌّ يُنشئه
// الموظّف بيده**، وكثيرٌ ممّا يقع في المركز لا يمرّ به:
//
//   • مريضٌ سُجِّل اليوم ولم تُفتح له زيارةٌ بعد.
//   • مريضٌ دفع دفعةً على حسابه.
//   • مريضٌ وقّع الطبيبُ معاينته.
//   • مريضٌ طلب جهازاً أو جزءاً جديداً.
//   • مريضٌ اشترى فبدأ تصنيعُه.
//   • مريضٌ فُتحت له صيانة.
//
// فيختفي من «مرضى اليوم» مَن جاء فعلاً واشترى ودفع. والموظّفُ الذي يرى ذلك
// **يخترع زيارةً** ليظهر المريض — فيتلوّث جدولُ الزيارات بصفوفٍ لا تصف
// زيارة، وتنحرف كلُّ إحصاءةٍ مبنيّةٍ عليه.
//
// ══ والحلُّ سؤالُ الجداول الأصلية لا اختراعُ صفوف ═══════════════════════
// النشاطُ يُقرأ من مصادره: التسجيل، والزيارة، والدفعة، والمعاينة الموقّعة،
// وطلبُ الجهاز، وأمرُ التصنيع (بناءً كان أو صيانة). **ولا يُنشأ صفٌّ واحد
// لأجل العرض** — القراءةُ لا تكتب.
//
// **ومجرّدُ فتحِ صفحة المريض ليس نشاطاً**: لا شيء هنا يُكتب بالتصفّح.
//
// ══ ولماذا `EXISTS` لكلّ مصدر ═════════════════════════════════════════
// لأن السؤال «هل وقع شيء» لا «كم وقع». فالمريضُ الذي دفع ثلاث دفعاتٍ وزار
// مرّتين **صفٌّ واحد** — و`EXISTS` تتوقّف عند أول تطابق، فلا ضربَ صفوفٍ
// يحتاج `DISTINCT` بعده. وهو ما يجعل العدّاد والصفوف يتّفقان بنيوياً:
// الشرطُ واحدٌ يمرّ على `patients` نفسها.

import { sql, type SQL } from "drizzle-orm";
import { patients } from "@shared/schema";
import { activeExamSql } from "./medical/active_exam";

/**
 * **يومُ بغداد** لعمودٍ بلا منطقة زمنية.
 *
 * القيمُ الساذجة في هذه القاعدة مكتوبةٌ بتوقيت UTC (`now()` على خادمٍ
 * بـUTC)، فتُفسَّر UTC ثم تُحوَّل. وبغيرها تُقرأ زيارةُ الساعة العاشرة
 * مساءً في اليوم السابق — وهي أكثرُ ساعةٍ يقع فيها الخلاف.
 */
const bgdNaive = (col: string) =>
  sql.raw(`((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Baghdad')::date`);

/** ويومُ بغداد لعمودٍ يحمل منطقته — تحويلٌ مباشر. */
const bgdTz = (col: string) =>
  sql.raw(`(${col} AT TIME ZONE 'Asia/Baghdad')::date`);

/**
 * **مصادرُ النشاط** — كلٌّ منها جدولٌ أصليّ لا مشتقّ.
 *
 * الترتيب يقصد الأرخص أوّلاً: `EXISTS` تتوقّف عند أول تطابق، فبدءُ السلسلة
 * بالتسجيل (عمودٌ على `patients` نفسها) يحسم أغلبَ مرضى اليوم بلا ضمّة.
 */
export const PATIENT_ACTIVITY_SOURCES = [
  "registered", "visit", "payment", "exam", "device_request", "work_order",
] as const;
export type PatientActivitySource = (typeof PATIENT_ACTIVITY_SOURCES)[number];

/**
 * شرطُ «هذا المريض كان نشطاً في يوم بغداد الفلاني».
 *
 * يُضاف إلى `conditions` نفسها التي تحمل تثبيتَ الفرع لغير المسؤول —
 * فالنشاطُ لا يُخرج موظّفاً من فرعه، تماماً كالبحث بالاسم.
 *
 * @param date `YYYY-MM-DD` — يومُ بغداد كما اختاره المستخدم.
 */
export function patientActiveOnDate(date: string, branchScope: number[] | null = null): SQL {
  return patientActiveBetween(date, date, branchScope);
}

/**
 * **نشاطُ الفرع لا نشاطُ الملفّ** (طلبُ المالك ٢٠٢٦-١٢-٠٦): مريضٌ مُتاحٌ لكربلاء والناصرية أخذ جلسةً في الناصرية
 * كان يظهر في «مرضى اليوم» لكربلاء — لأنّ الشرطَ سأل «هل وقع شيءٌ لهذا الملفّ» لا «هل وقع شيءٌ **في هذا الفرع**».
 * فحين يُعطى نطاقٌ (`branchScope` — فرعُ جلسة الموظّف، أو الفرعُ الذي اختاره المسؤول) يُعدّ كلُّ مصدرٍ بفرع صفّه وحده:
 * التسجيلُ بفرع التسجيل، والزيارةُ والدفعةُ وأمرُ التصنيع بـ`branch_id` (إلزاميٌّ فيها)، والمعاينةُ وطلبُ الجهاز
 * بـ`branch_id` وما خلا منه (صفٌّ قديم) فبفرع تسجيل المريض — كما كان يُنسَب قبل أن يُكتب العمود.
 * و`null` = بلا نطاق (المسؤولُ على «كل الفروع») — الشرطُ كما كان حرفاً.
 */
function branchIn(col: string, pidCol: string, scope: number[] | null, nullable: boolean): SQL {
  if (scope === null) return sql`TRUE`;
  const list = scope.length ? sql.join(scope.map((b) => sql`${b}`), sql`, `) : sql`-1`;
  return nullable
    ? sql`COALESCE(${sql.raw(col)}, (SELECT pb.branch_id FROM patients pb WHERE pb.id = ${sql.raw(pidCol)})) IN (${list})`
    : sql`${sql.raw(col)} IN (${list})`;
}

/**
 * **النشاطُ في فترة** (تصديرُ السجلّ بالتاريخ — طلبُ المالك ٢٠٢٦-٠٩-٢٨): مصادرُ `patientActiveOnDate` الستّة نفسُها،
 * كلٌّ بين يومَي بغداد `from` و`to` شاملَين. واليومُ الواحد فترةٌ طرفاها واحد — فالشرطان شرطٌ واحد لا نسختان.
 */
export function patientActiveBetween(from: string, to: string, branchScope: number[] | null = null): SQL {
  //  ══ **مداً على العمود لا دالّةً عليه** (فحصُ البطء — §4.ih) ══
  //  كان كلُّ مصدرٍ يُحوِّل العمودَ إلى يوم بغداد (`bgdNaive(col) BETWEEN …`) فلا يخدمه فهرس، وكان الشرطُ `OR` من ستّة
  //  `EXISTS` مرتبطة — يمرّ على كلّ مريضٍ في القاعدة ويسأل ستَّ مرّات. والآن: مجموعةُ مرضى الفترة من مصادرها الستّة بمدىً
  //  يخدمه فهرسُ كلّ مصدر (ترحيل ٢٢٩)، والمريضُ فيها أو لا. **والمعنى نفسُه حرفاً**: يومُ بغداد [من، إلى] شاملاً =
  //  العمودُ في [بدايةِ «من» ، بدايةِ ما بعد «إلى») — `test:patient-activity` يقارن الصيغتين على حدود منتصف الليل.
  const R = (col: string, tz: boolean) => rangeSql(col, from, to, tz);
  const B = (col: string, pid: string, nullable = false) => branchIn(col, pid, branchScope, nullable);
  return sql`(${sql.raw("patients.id")} IN (
    -- ① سُجِّل في الفترة — ولو لم تُفتح له زيارةٌ بعد.
    SELECT pr.id FROM patients pr WHERE ${R("pr.created_at", false)} AND ${B("pr.branch_id", "pr.id")}
    -- ② زيارةٌ غيرُ محذوفة (الحذفُ الناعم يُحترَم كما في كل قراءة).
    UNION ALL SELECT v.patient_id FROM visits v WHERE v.deleted_at IS NULL AND ${R("v.visit_date", false)} AND ${B("v.branch_id", "v.patient_id")}
    -- ③ دفعةٌ على حسابه.
    UNION ALL SELECT pm.patient_id FROM payments pm WHERE ${R("pm.date", false)} AND ${B("pm.branch_id", "pm.patient_id")}
    -- ④ معاينةٌ وقّعها الطبيب — **الفعّالة وحدها** (الملغاةُ «للمريض الخطأ» لا تُثبت حضوراً — ترحيل 061).
    UNION ALL SELECT me.patient_id FROM medical_exams me WHERE ${R("me.signed_at", true)} AND ${activeExamSql("me")} AND ${B("me.branch_id", "me.patient_id", true)}
    -- ⑤ طلبُ جهازٍ أو جزءٍ جديد.
    UNION ALL SELECT de.patient_id FROM patient_device_episodes de WHERE ${R("de.created_at", true)} AND ${B("de.branch_id", "de.patient_id", true)}
    -- ⑥ أمرُ تصنيعٍ فُتح — بناءً كان أو صيانة.
    UNION ALL SELECT wo.patient_id FROM prosthetic_work_orders wo WHERE ${R("wo.created_at", true)} AND ${B("wo.branch_id", "wo.patient_id")}
  ))`;
}

/**
 * **يومُ بغداد مدىً على العمود** (§4.ih): `col` بين بداية يوم `from` وبداية اليوم التالي لـ`to` بتوقيت بغداد —
 * فيخدمه فهرسُ العمود. والعمودُ الساذج (`tz = false`) مكتوبٌ بـUTC، فالحدّان يُحوَّلان إلى UTC ساذجاً.
 * يساوي `bgdNaive(col) BETWEEN from AND to` (أو `bgdTz`) حرفاً.
 */
export function rangeSql(col: string, from: string, to: string, tz: boolean): SQL {
  return rangeBetweenSql(col, sql`${from}::date`, sql`${to}::date`, tz);
}

/** كـ`rangeSql` بيومين تعبيرَين في SQL (مثلُ `COALESCE(${'$'}{target}::date, اليوم)`). */
export function rangeBetweenSql(col: string, fromDay: SQL, toDay: SQL, tz: boolean): SQL {
  const lo = sql`(${fromDay})::timestamp AT TIME ZONE 'Asia/Baghdad'`;
  const hi = sql`((${toDay}) + 1)::timestamp AT TIME ZONE 'Asia/Baghdad'`;
  const c = sql.raw(col);
  return tz
    ? sql`(${c} >= (${lo}) AND ${c} < (${hi}))`
    : sql`(${c} >= ((${lo}) AT TIME ZONE 'UTC') AND ${c} < ((${hi}) AT TIME ZONE 'UTC'))`;
}

/**
 * الشرطُ نفسه، مقيَّداً بمصدرٍ واحد — **للاختبار وحده**.
 *
 * يُثبِت أن كلَّ مصدرٍ يُدخل المريضَ **بمفرده**: نجاحُ المجموع لا يُثبت أن
 * السادس يعمل، فقد يكون الأوّلُ هو مَن أدخله في كل حالة.
 */
export function patientActiveOnDateBySource(
  date: string, source: PatientActivitySource,
): SQL {
  const P = "patients.id";
  switch (source) {
    case "registered":
      return sql`(${bgdNaive("patients.created_at")} = ${date}::date)`;
    case "visit":
      return sql`EXISTS (SELECT 1 FROM visits v WHERE v.patient_id = ${sql.raw(P)}
        AND v.deleted_at IS NULL AND ${bgdNaive("v.visit_date")} = ${date}::date)`;
    case "payment":
      return sql`EXISTS (SELECT 1 FROM payments pm WHERE pm.patient_id = ${sql.raw(P)}
        AND ${bgdNaive("pm.date")} = ${date}::date)`;
    case "exam":
      return sql`EXISTS (SELECT 1 FROM medical_exams me WHERE me.patient_id = ${sql.raw(P)}
        AND ${bgdTz("me.signed_at")} = ${date}::date AND ${activeExamSql("me")})`;
    case "device_request":
      return sql`EXISTS (SELECT 1 FROM patient_device_episodes de WHERE de.patient_id = ${sql.raw(P)}
        AND ${bgdTz("de.created_at")} = ${date}::date)`;
    case "work_order":
      return sql`EXISTS (SELECT 1 FROM prosthetic_work_orders wo WHERE wo.patient_id = ${sql.raw(P)}
        AND ${bgdTz("wo.created_at")} = ${date}::date)`;
  }
}

//  يُبقي `patients` مستوردةً كي يبقى اسمُ الجدول مرتبطاً بالمخطّط: لو
//  أُعيدت تسميتُه انكسر البناءُ هنا بدل أن يسقط الاستعلامُ وقتَ التشغيل.
void patients;

// ══ **الترشيحُ بالقسم** — تصديرُ «علاج طبيعي» أو «أطراف» أو «مساند» وحدها (طلبُ المالك ٢٠٢٦-٠٩-٢٧) ══
export const PATIENT_SERVICES = ["physiotherapy", "prosthetic", "medical_support"] as const;
export type PatientService = (typeof PATIENT_SERVICES)[number];
export function isPatientService(v: unknown): v is PatientService {
  return typeof v === "string" && (PATIENT_SERVICES as readonly string[]).includes(v);
}
const SERVICE_FLAG: Record<PatientService, string> = {
  physiotherapy: "is_physiotherapy", prosthetic: "is_amputee", medical_support: "is_medical_support",
};

/** للمريض هذا القسم — عَلَمُ ملفّه أو خيطُ قسمٍ قائم (الاثنان ما يعرضه عمودُ «الحالة الطبية»). */
export function patientHasService(service: PatientService): SQL {
  return patientHasServiceAs("patients", service);
}

/**
 * **تعريفُ «مريض القسم» الواحد** (§4.ar البند ١١) — العَلَمُ **أو** صفُّ حالةٍ من النوع، مغلقاً كان أو نشطاً.
 * كانت لوحةُ التحكم تعدّ بالعَلَم وحده، والإحصاءاتُ والسجلّ بالعَلَم أو القسم — فمريضٌ له قسمٌ بلا عَلَم يُعدّ هنا
 * ولا يُعدّ هناك. و`alias` اسمُ جدول المرضى في الاستعلام المنادي (`patients` أو `p`).
 */
export function patientHasServiceAs(alias: string, service: PatientService): SQL {
  const a = sql.raw(alias);
  return sql`(
    ${a}.${sql.raw(SERVICE_FLAG[service])} = TRUE
    OR EXISTS (SELECT 1 FROM patient_cases pc_hs
                WHERE pc_hs.patient_id = ${a}.id AND pc_hs.case_type = ${service})
  )`;
}

/**
 * **نشاطُ اليوم من هذا القسم وحده** — مصادرُ `patientActiveOnDate` الستّة نفسُها، كلٌّ مقيَّدٌ بقسمه:
 * الزيارةُ والدفعةُ والطلبُ بقسم خيطها (`case_id`)، والمعاينةُ باختصاصها، وأمرُ التصنيع بخدمته، والتسجيلُ
 * بأقسام الملفّ. فمريضٌ بقسمين جاء البارحة لقياس طرفٍ وحده **لا يظهر** تحت «علاج طبيعي».
 */
export function patientActiveOnDateForService(date: string, service: PatientService, branchScope: number[] | null = null): SQL {
  return patientActiveBetweenForService(date, date, service, branchScope);
}

/** **نشاطُ الفترة من هذا القسم وحده** — كـ`patientActiveOnDateForService` بين يومَي بغداد شاملَين. */
export function patientActiveBetweenForService(from: string, to: string, service: PatientService, branchScope: number[] | null = null): SQL {
  //  مدىً على العمود كـ`patientActiveBetween` (§4.ih)، وكلُّ مصدرٍ مقيَّدٌ بقسمه كما كان.
  const R = (col: string, tz: boolean) => rangeSql(col, from, to, tz);
  //  والحالةُ حالةُ صاحب الصفّ نفسِه (من المراجعة المستقلّة): كان الشرطُ القديم يقصرها على حالات المريض — فصفٌّ موسومٌ بحالة مريضٍ آخر لا يُدخله.
  const B = (col: string, pid: string, nullable = false) => branchIn(col, pid, branchScope, nullable);
  const caseIs = (col: string, pid: string) => sql`${sql.raw(col)} IN (SELECT pc.id FROM patient_cases pc WHERE pc.patient_id = ${sql.raw(pid)} AND pc.case_type = ${service})`;
  return sql`(
    (${R("patients.created_at", false)} AND ${patientHasService(service)} AND ${B("patients.branch_id", "patients.id")})
    OR ${sql.raw("patients.id")} IN (
      SELECT v.patient_id FROM visits v WHERE v.deleted_at IS NULL AND ${R("v.visit_date", false)} AND ${caseIs("v.case_id", "v.patient_id")} AND ${B("v.branch_id", "v.patient_id")}
      UNION ALL SELECT pm.patient_id FROM payments pm WHERE ${R("pm.date", false)} AND ${caseIs("pm.case_id", "pm.patient_id")} AND ${B("pm.branch_id", "pm.patient_id")}
      UNION ALL SELECT me.patient_id FROM medical_exams me WHERE ${R("me.signed_at", true)} AND me.case_type = ${service} AND ${activeExamSql("me")} AND ${B("me.branch_id", "me.patient_id", true)}
      UNION ALL SELECT de.patient_id FROM patient_device_episodes de WHERE ${R("de.created_at", true)} AND ${caseIs("de.case_id", "de.patient_id")} AND ${B("de.branch_id", "de.patient_id", true)}
      UNION ALL SELECT wo.patient_id FROM prosthetic_work_orders wo WHERE ${R("wo.created_at", true)} AND wo.service_type = ${service} AND ${B("wo.branch_id", "wo.patient_id")}
    )
  )`;
}
