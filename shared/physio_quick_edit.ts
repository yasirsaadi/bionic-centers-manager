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

/** عددُ مرّات الجهاز في الخطّة كما يقع فعلاً: زياراتُه في الجدول وما يُكمَل له بعد آخر جلسة (حين يُسمح). بلا عددٍ كلّيّ أو بلا تواتر ⟵ `null`. */
export function deviceSessionsFrom(sch: PlanSchedule, key: string): number | null {
  //  §4.iw (المراجعة) — بلا «جلسات في الأسبوع» لا جدولَ فعليّاً (`planSchedule` يعود فارغاً) ⟵ لا عدد، لا «0 جلسة».
  if (!sch.totalSessions || sch.sessionsPerWeek == null) return null;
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

/** ما تغيّر عددُه من الأجهزة الأخرى بتعديل جهاز — يُقال تحت كلٍّ منها. */
export interface SessionsKnockOn { key: string; before: number | null; after: number | null }
export type SetDeviceSessionsResult =
  | { ok: true; edit: PlanEdit; others: SessionsKnockOn[]; warningAr?: string }
  | { ok: false; messageAr: string; max: number | null };

/**
 * §4.iw (المراجعة) — **«N جلسة» يعطي N فعلاً** ولو كان الجهازُ مساعداً بالتناوب: نطاقُ الزيارات يُختار بالجدول الفعليّ (`planSchedule`)
 * حتى يقع للجهاز N مرّة — يبدأ من بدايته، ثمّ من الأولى؛ وما لا يقع بأيّ نطاقٍ يُردّ برسالةٍ قصيرة بأقصى الممكن.
 * والأجهزةُ الأخرى التي تغيّر عددُها بالتناوب معه تُعاد بأسمائها (`others`) — لا يتغيّر عددُ جهازٍ لم يُلمس بصمت.
 */
export function setDeviceSessions(base: PlanSnapshot, e: PlanEdit, index: number, n: number): SetDeviceSessionsResult {
  const d = e.devices[index];
  if (!d) return { ok: false, messageAr: "الجهازُ غيرُ موجود", max: null };
  const count = Math.max(1, Math.trunc(n));
  const key = deviceLineKey(d.deviceCode, d.variantKey);
  const before = draftDeviceSessions(base, e);
  const withDev = (nd: PlanEditDevice): PlanEdit => ({ ...e, devices: e.devices.map((x, j) => (j === index ? nd : x)) });
  const done = (edit: PlanEdit): Extract<SetDeviceSessionsResult, { ok: true }> => {
    const after = draftDeviceSessions(base, edit);
    const others: SessionsKnockOn[] = [];
    after.forEach((v, k) => { if (k !== key && before.has(k) && before.get(k) !== v) others.push({ key: k, before: before.get(k) ?? null, after: v }); });
    return { ok: true, edit, others };
  };
  const total = e.totalSessions;
  //  بلا تواترٍ لا جدولَ فعليّاً ⟵ نطاقٌ بطول العدد كما كان.
  if (isPeriodic(d) || !total || !e.sessionsPerWeek) return done(withDev(withDeviceSessions(d, count, total)));
  let max: number | null = null;
  const tryFrom = (start: number): PlanEdit | null => {
    for (let end = start; end <= total; end++) {
      const nd: PlanEditDevice = start === 1 && end === total ? { ...d, visitsFrom: null, visitsTo: null } : { ...d, visitsFrom: start, visitsTo: end };
      const edit = withDev(nd);
      const got = draftDeviceSessions(base, edit).get(key) ?? null;
      if (got !== null) max = Math.max(max ?? 0, got);
      if (got === count) return edit;
      if (got !== null && got > count) return null;
    }
    return null;
  };
  const from = d.visitsFrom ?? 1;
  const hit = tryFrom(from) ?? (from !== 1 ? tryFrom(1) : null);
  if (hit) return done(hit);
  //  §4.jm التكملة ٣ — **لا قيد** (قولُ المالك «لاتخلي اي قيود اطلاقا … فخليه براحتنا مع تنبيه بسيط»): ما لا يقع بالتناوب يصير الجهازُ
  //  «كلَّ جلسة»، وما فوق جلسات الخطّة يرفع عددَها — بتنبيهٍ يقول ما تغيّر، لا بمنع. وما تغيّر من غيره يُحسب على المسوّدة الأصلية (`done`).
  if (d.use === "adjunct") {
    const r = setDeviceSessions(base, { ...e, devices: e.devices.map((x, j) => (j === index ? { ...d, use: "core" } : x)) }, index, count);
    if (r.ok) return { ...done(r.edit), warningAr: [`صار «كلَّ جلسة» بدل التناوب ليقع له ${count} جلسة`, r.warningAr].filter(Boolean).join(" — ") };
  }
  if (count > total) {
    const r = setDeviceSessions(base, { ...e, totalSessions: count }, index, count);
    if (r.ok) return { ...done(r.edit), warningAr: [`زاد عددُ جلسات الخطّة من ${total} إلى ${count}`, r.warningAr].filter(Boolean).join(" — ") };
  }
  return { ok: false, max, messageAr: max !== null && count > max
    ? `أقصى ما يقع لهذا الجهاز ${max} جلسة${d.use === "adjunct" ? " لأنّه بالتناوب مع غيره — اجعله كلَّ جلسة أو قلّل غيرَه" : " في هذه الخطّة"}`
    : `لا يقع لهذا الجهاز ${count} جلسة بالتناوب — جرّب رقماً قريباً` };
}
