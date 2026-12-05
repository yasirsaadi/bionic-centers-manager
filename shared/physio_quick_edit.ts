// **التعديلُ السريع لخطّة Bionic AI** (§4.iw الجزء ٣ — قرارُ المالك ٢٠٢٦-١٢-٠٥: «قابلةٌ للتعديل والحذف والإضافة»).
//
// الطبيبُ يفكّر بـ«الليزر ٧ جلسات ١٠ دقائق» — لا بالأساسيّ والمساعد والتناوب. و«كم جلسة» ليس حقلاً مخزَّناً: الجهازُ يعمل كلَّ جلسة (أساسيّ)
// أو بالتناوب (مساعد) أو بموعدٍ دوريّ (`everyDays` · `times`) أو في نطاق زياراتٍ (`visitsFrom` · `visitsTo` — §4.ia التكملة ٤). فهنا قاعدتان:
//   • **العددُ الفعليّ** من الجدول الفعليّ (`planSchedule.applied` وما يُكمَل بعد الخطّة) — الرقمُ نفسُه في الخطّة المختصرة وفي النموذج؛
//   • **كتابةُ «N جلسة»** بلا حقلٍ جديد: الدوريُّ مرّاتُه (`times`)، وغيرُه نطاقُ زياراتٍ من بدايته (والخطّةُ كلُّها ⟵ لا نطاق).
// ولا يتغيّر شيءٌ إلّا بالحفظ في الخادم وبوّاباته (`saveOpusEdit`).
import { deviceLineKey } from "./physio_device_variant";
import { planSchedule, type PlanSchedule, type SchedulePlan } from "./physio_plan_schedule";
import type { PlanEdit, PlanEditDevice, PlanSnapshot } from "./physio_plan_versions";

/** سببُ النسخة حين لا يكتب المعدِّلُ سبباً — والتدقيقُ (مَن ومتى) باقٍ كما هو. */
export const QUICK_EDIT_DEFAULT_REASON = "تعديلٌ سريع";

/** عددُ مرّات الجهاز في الخطّة كما يقع فعلاً: زياراتُه في الجدول وما يُكمَل له بعد آخر جلسة (حين يُسمح). بلا عددٍ كلّيّ ⟵ `null`. */
export function deviceSessionsFrom(sch: PlanSchedule, key: string): number | null {
  if (!sch.totalSessions) return null;
  const applied = sch.applied.find((x) => (x.key ?? x.deviceCode) === key)?.sessions ?? [];
  const per = sch.periodic.find((x) => (x.key ?? x.deviceCode) === key);
  return applied.length + (per && per.afterBlockAllowed ? per.afterBlock : 0);
}

const isPeriodic = (d: Pick<PlanEditDevice, "everyDays">) => d.everyDays != null && d.everyDays > 0;

/** **المسوّدةُ مرشَّحاً للجدول** — أسطرُ الأساس (اسمُه وحدودُ البروتوكول ويومُ الموجات) وفوقها ما كتبه المعدِّل، لعرض العدد الفعليّ قبل الحفظ. */
export function draftSchedulePlan(base: PlanSnapshot, e: PlanEdit): SchedulePlan {
  const baseOf = (d: PlanEditDevice) => base.devices.find((b) => deviceLineKey(b.deviceCode, b.variantKey) === deviceLineKey(d.deviceCode, d.variantKey)) ?? null;
  return {
    totalSessions: e.totalSessions, sessionsPerWeek: e.sessionsPerWeek, sessionMinutes: e.sessionMinutes, phases: e.phases,
    devices: e.devices.map((d) => {
      const b = baseOf(d);
      return { ...(b ?? {}), deviceCode: d.deviceCode, nameAr: b?.nameAr ?? d.deviceCode, use: d.use, minutes: d.minutes, everyDays: d.everyDays, times: d.times,
        afterBlock: "afterBlock" in d ? d.afterBlock ?? null : b?.afterBlock ?? null, variantKey: d.variantKey ?? null,
        visitsFrom: "visitsFrom" in d ? d.visitsFrom ?? null : b?.visitsFrom ?? null, visitsTo: "visitsTo" in d ? d.visitsTo ?? null : b?.visitsTo ?? null };
    }),
  };
}

/** العددُ الفعليّ لكلّ سطرٍ في المسوّدة (بمفتاح السطر). */
export function draftDeviceSessions(base: PlanSnapshot, e: PlanEdit): Map<string, number | null> {
  const sch = planSchedule(draftSchedulePlan(base, e));
  return new Map(e.devices.map((d) => { const k = deviceLineKey(d.deviceCode, d.variantKey); return [k, deviceSessionsFrom(sch, k)]; }));
}

/**
 * **«N جلسة» لجهاز** — الدوريُّ مرّاتُه، وغيرُه نطاقُ زياراتٍ يبدأ من بدايته (أو الأولى) ويمتدّ N زيارة داخل الخطّة؛
 * والخطّةُ كلُّها من الأولى ⟵ يُمحى النطاق. والمساعدُ يبقى بالتناوب داخل نطاقه (فيُعرض عددُه الفعليّ بجانبه).
 */
export function withDeviceSessions(d: PlanEditDevice, n: number, total: number | null): PlanEditDevice {
  const count = Math.max(1, Math.trunc(n));
  if (isPeriodic(d)) return { ...d, times: count };
  const from = d.visitsFrom ?? 1;
  if (!total) return { ...d, visitsFrom: from, visitsTo: from + count - 1 };
  if (from === 1 && count >= total) return { ...d, visitsFrom: null, visitsTo: null };
  //  لا يتجاوز آخرَ الخطّة: البدايةُ تتقدّم بقدر ما يلزم ليسع العدد (والعددُ فوق الخطّة ⟵ الخطّةُ كلُّها).
  if (count >= total) return { ...d, visitsFrom: null, visitsTo: null };
  const start = Math.max(1, Math.min(from, total - count + 1));
  return { ...d, visitsFrom: start, visitsTo: start + count - 1 };
}
