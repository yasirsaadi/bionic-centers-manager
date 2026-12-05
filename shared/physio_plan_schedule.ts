// **جدولُ الجلسات الفعليّ لخطّة علاجٍ طبيعيّ** (§4.ia — طلبُ المالك ٢٠٢٦-١٢-٠٢ بعد مراجعة التجربتين ٢٨ و٢٩):
//   مصدرٌ واحد لما سيُنفَّذ فعلاً في كلّ زيارة، بالقواعد القائمة في التنفيذ نفسِها لا بقواعدَ جديدة:
//   • الأساسيُّ غيرُ الدوريّ في كلّ زيارة؛ والمساعدون غيرُ الدوريّين **يتناوبون** — واحدٌ في كلّ زيارة بترتيبهم (`adjunctTurn`، ترحيل ١٢٢
//     بقرار المالك «جلساتنا ٥٠ دقيقة فقط») — فالبديلان لا يجتمعان في زيارة؛
//   • والدوريُّ (`everyDays` · `times`) يُطلب حين يحين (`scheduleState`): أوّلَ زيارة ثمّ بعد التباعد من آخر تطبيق؛
//   • ويومَ الموجات الصادمة لا حراريّ ولا أمواجَ فوق صوتية (`isOffOnShockwaveDay` — قرارُ سليم)؛
//   • والدوريُّ الباقي بعد آخر زيارة يُكمَل زياراتٍ وحده (`afterBlockOffDevices` — جوابُ سليم «أ») — **وصار يُكتب صراحةً على الجهاز** (`afterBlock`).
// ومنه: زمنُ كلّ زيارة من بنودها المنفَّذة فعلاً، ومدّةُ البرنامج كلِّه، وما يمنع الاعتماد. والشاشةُ والطباعةُ وملخّصُ التجربة يقرأن هذا وحده.
import { SHOCKWAVE_DEVICE_CODE, isOffOnShockwaveDay } from "./physio_plans";
import { deviceLineKey, deviceLineName } from "./physio_device_variant";

export interface ScheduleDevice {
  deviceCode: string; nameAr?: string | null; use: "core" | "adjunct"; minutes: number | null; everyDays: number | null; times: number | null;
  /** الدوريُّ الذي لا يتّسع له عددُ الزيارات يُكمَل بعدها زياراتٍ وحده — قرارٌ مكتوب على الجهاز. */
  afterBlock?: boolean | null;
  /** جرعةُ البروتوكول المرجعية (التباعدُ وعددُ المرّات) — والجرعةُ الفردية ما في `everyDays` · `times`. */
  protocolEveryDays?: number | null; protocolTimes?: number | null;
  /** **نطاقُ استعمال الجهاز بالزيارات** (طلبُ المالك بعد التجربة ٣١): يُطبَّق في الزيارات من `visitsFrom` إلى `visitsTo` وحدها
   *  (غيابُ أحدهما = أوّلُ الخطّة أو آخرُها). صريحٌ على الجهاز — لا يُستنتج من النصّ. */
  visitsFrom?: number | null; visitsTo?: number | null;
  /** §4.is — استعمالُ الجهاز (ترحيل ٢٣٣): الجدولُ **بالسطر** (`deviceLineKey`) — استعمالان للتحفيز يتناوبان كجهازين. والحجبُ يومَ الموجات بالرمز. */
  variantKey?: string | null; variantAr?: string | null;
}
export interface SchedulePlan { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null;
  devices: readonly (ScheduleDevice & { reasonAr?: string | null; reasonEn?: string | null; nameEn?: string | null })[];
  /** مراحلُ الخطّة بنطاق جلساتها — حين تُعطى يُفحص نصُّ كلّ جهازٍ مع نطاقه (`deviceRangeIssues`)، فالورقةُ والتقريرُ والبوّاباتُ من مصدرٍ واحد. */
  phases?: readonly { position: number; sessionFrom: number | null; sessionTo: number | null }[];
  /** تعليلُ الخطّة (الجرعةُ وسببُها) — جملُه التي تسمّي جهازاً تُقابَل بنطاقه. */
  texts?: { rationaleAr?: string | null; rationaleEn?: string | null } | null }

/** `key` (§4.is): مفتاحُ السطر — الرمزُ نفسُه للسطر الوحيد؛ ودوالُّ البحث أدناه تأخذه أو الرمز. */
export interface ScheduleItem { deviceCode: string; key?: string; nameAr: string; minutes: number | null }
export interface SessionTemplate { sessions: number[]; items: ScheduleItem[]; minutes: number; unknown: boolean; over: boolean }
export interface PeriodicSchedule {
  deviceCode: string; key?: string; nameAr: string; everyDays: number; times: number | null; protocolEveryDays: number | null; protocolTimes: number | null;
  /** زياراتُ الخطّة التي يُطبَّق فيها. */ inBlock: number[];
  /** ما يبقى بعد آخر زيارة (زياراتٌ له وحده بالتباعد نفسِه). */ afterBlock: number;
  afterBlockAllowed: boolean;
}
export interface ScheduleIssue { code: string; kind: "blocking" | "warning"; target: string; reasonAr: string }
export interface PlanSchedule {
  totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null;
  /** يومُ آخر زيارةٍ في الخطّة + ١ (من الزيارة الأولى). */ blockDays: number | null;
  /** مدّةُ البرنامج كلِّه بالأيّام — ومعها زياراتُ الدوريّ بعد الخطّة إن كُتبت. */ programDays: number | null;
  templates: SessionTemplate[]; periodic: PeriodicSchedule[];
  rotation: { deviceCode: string; key?: string; nameAr: string; sessions: number[] }[];
  /** الأجهزةُ ذاتُ النطاق: زياراتُ نطاقها، وما طُبِّق فيه فعلاً (غيرُ الدوريّ). */
  ranges: { deviceCode: string; key?: string; nameAr: string; from: number; to: number; sessions: number[] }[];
  /** **ما طُبِّق فعلاً** لكلّ جهاز (بعد حجب يوم الموجات) — مصدرُ القوائم والأعداد المختصرة. */
  applied: { deviceCode: string; key?: string; nameAr: string; sessions: number[] }[];
  /** زياراتٌ كان الجهازُ فيها (أساسيّاً أو دورَه أو حان موعدُه) فحُجب لأنّها يومُ الموجات الصادمة. */
  offOnShockwave: { deviceCode: string; key?: string; nameAr: string; sessions: number[] }[];
  maxMinutes: number | null; issues: ScheduleIssue[];
}

const ar = (n: number) => String(n);
const nameOf = (d: ScheduleDevice) => deviceLineName((d.nameAr && d.nameAr.trim()) || d.deviceCode, d.variantAr);
/** §4.is — مفتاحُ السطر في الجدول، ومفتاحُ المُخرَج (القديمُ بلا `key` مفتاحُه رمزُه). */
const K = (d: ScheduleDevice) => deviceLineKey(d.deviceCode, d.variantKey);
const EK = (x: { deviceCode: string; key?: string }) => x.key ?? x.deviceCode;
const periodicOf = (d: ScheduleDevice) => Number.isInteger(d.everyDays) && Number(d.everyDays) > 0;
/** يومُ الزيارة رقم `s` (١…) من الأولى: الأسبوعُ بعدد زياراته ثمّ يومُها فيه. */
export function sessionDay(s: number, perWeek: number): number {
  const i = s - 1;
  return Math.floor(i / perWeek) * 7 + (i % perWeek);
}
/** «الجلسات ١، ٣، ٥ … ١٧» — قائمةٌ مختصرة. */
/** «٣ زيارات» و«١٨ زيارة» — تمييزُ العدد بالعربية (الجمعُ من ٣ إلى ١٠). */
/** «1–6» داخل جملةٍ عربية ينقلب («6-1») — يُعزل باتّجاهه. */
export const visitSpan = (a: number | string, b: number | string) => `\u2066${a}–${b}\u2069`;
export const visitsAr = (n: number) => `${n} ${n >= 3 && n <= 10 ? "زيارات" : "زيارة"}`;

export function sessionsText(list: readonly number[]): string {
  if (!list.length) return "—";
  if (list.length <= 8) return list.join("، ");
  return `${list.slice(0, 4).join("، ")} … ${list.slice(-2).join("، ")} (${visitsAr(list.length)})`;
}

/** **الجدولُ الفعليّ** — دالّةٌ صرفة على أرقام الخطّة وأجهزتها بترتيبها. */
export function planSchedule(p: SchedulePlan): PlanSchedule {
  const total = p.totalSessions && p.totalSessions > 0 ? Math.trunc(p.totalSessions) : null;
  const perWeek = p.sessionsPerWeek && p.sessionsPerWeek > 0 ? Math.min(7, Math.trunc(p.sessionsPerWeek)) : null;
  const issues: ScheduleIssue[] = [];
  const out: PlanSchedule = { totalSessions: total, sessionsPerWeek: perWeek, sessionMinutes: p.sessionMinutes, blockDays: null, programDays: null,
    templates: [], periodic: [], rotation: [], ranges: [], applied: [], offOnShockwave: [], maxMinutes: null, issues };
  //  الجرعةُ الفردية لا تتجاوز المرجعية: التباعدُ لا يقصر (فترةُ التعافي) والمرّاتُ لا تزيد.
  for (const d of p.devices) {
    if (!periodicOf(d)) continue;
    if (d.protocolEveryDays && Number(d.everyDays) < d.protocolEveryDays) {
      issues.push({ code: "periodic_interval_below_protocol", kind: "blocking", target: `device:${K(d)}`,
        reasonAr: `${nameOf(d)}: التباعدُ كلَّ ${d.everyDays} أيّام أقصرُ من فترة التعافي في البروتوكول (كلَّ ${d.protocolEveryDays} أيّام)` });
    }
    if (d.protocolTimes && d.times != null && d.times > d.protocolTimes) {
      issues.push({ code: "periodic_times_above_protocol", kind: "blocking", target: `device:${K(d)}`,
        reasonAr: `${nameOf(d)}: ${d.times} مرّات أكثرُ من البروتوكول (${d.protocolTimes})` });
    }
  }
  if (!total || !perWeek) return out;
  //  نطاقُ الاستعمال: رقمٌ صحيح داخل الخطّة، والبدايةُ لا تتجاوز النهاية — وإلّا مانعٌ بنصّه (لا يُصحَّح بصمت).
  const rangeBad = new Set<string>();
  for (const d of p.devices) {
    if (d.visitsFrom == null && d.visitsTo == null) continue;
    const f = d.visitsFrom ?? 1, t = d.visitsTo ?? total;
    if (!Number.isInteger(f) || !Number.isInteger(t) || f < 1 || t > total || f > t) {
      rangeBad.add(K(d));
      issues.push({ code: "device_range_invalid", kind: "blocking", target: `device:${K(d)}`,
        reasonAr: `${nameOf(d)}: نطاقُ الاستعمال (الزيارات ${visitSpan(d.visitsFrom ?? "؟", d.visitsTo ?? "؟")}) خارجَ زيارات الخطّة (${visitSpan(1, total)}) — حدّده داخلها` });
    }
  }
  const fromOf = (d: ScheduleDevice) => (rangeBad.has(K(d)) ? 1 : d.visitsFrom ?? 1);
  const toOf = (d: ScheduleDevice) => (rangeBad.has(K(d)) ? total : d.visitsTo ?? total);
  const inRange = (d: ScheduleDevice, s: number) => s >= fromOf(d) && s <= toOf(d);
  const ranged = (d: ScheduleDevice) => fromOf(d) !== 1 || toOf(d) !== total;
  const lastDay = sessionDay(total, perWeek);
  out.blockDays = lastDay + 1;
  let programEnd = lastDay;

  const periodic = p.devices.filter(periodicOf);
  const plain = p.devices.filter((d) => !periodicOf(d));
  const core = plain.filter((d) => d.use !== "adjunct");
  const adj = plain.filter((d) => d.use === "adjunct");
  //  الدوريّ: يحين أوّلَ زيارة ثمّ بعد التباعد من آخر تطبيق — حتى يكتمل عددُه.
  const dueAt = new Map<string, Set<number>>();
  for (const d of periodic) {
    const every = Number(d.everyDays);
    const set = new Set<number>();
    let last: number | null = null;
    for (let s = fromOf(d); s <= toOf(d); s++) {
      if (d.times != null && set.size >= d.times) break;
      const day = sessionDay(s, perWeek);
      if (last === null || day >= last + every) { set.add(s); last = day; }
    }
    dueAt.set(K(d), set);
    const remaining = d.times != null ? Math.max(0, d.times - set.size) : 0;
    //  معروفٌ ومتروكٌ عمداً: `inBlock` و`remaining` قبل حجب يوم الموجات — فالجهازُ الحراريّ الدوريّ الذي حُجب يومَها يُعدّ هنا كأنه أُعطي، فينقص عن `times` مرّةً بلا تعويض.
    //  مراجعةُ Codex على #863: «يُكمَل بعد الزيارات» ينفّذه التنفيذُ للموجات الصادمة وحدها (`shockwaveRemaining` · `afterBlockOffDevices`) —
    //  فلغيرها وعدٌ بزياراتٍ لا تقع: لا يرفع المانع، ويُقال ذلك.
    //  ونطاقٌ ينتهي قبل آخر زيارة لا يُكمَل بعدها — الإكمالُ بعد الخطّة كلِّها وحده.
    const allowed = d.afterBlock === true && d.deviceCode === SHOCKWAVE_DEVICE_CODE && toOf(d) === total;
    out.periodic.push({ deviceCode: d.deviceCode, key: K(d), nameAr: nameOf(d), everyDays: every, times: d.times, protocolEveryDays: d.protocolEveryDays ?? null,
      protocolTimes: d.protocolTimes ?? null, inBlock: Array.from(set).sort((a, b) => a - b), afterBlock: remaining, afterBlockAllowed: allowed });
    if (remaining > 0) {
      const end = (last ?? 0) + remaining * every;
      if (allowed) programEnd = Math.max(programEnd, end);
      else {
        issues.push({ code: "periodic_exceeds_block", kind: "blocking", target: `device:${K(d)}`,
          reasonAr: `${nameOf(d)} كلَّ ${every} أيّام × ${d.times}: ${ranged(d) ? `نطاقُه (الزيارات ${visitSpan(fromOf(d), toOf(d))}) من ` : ""}${total} زيارة × ${perWeek} في الأسبوع (نحو ${lastDay + 1} يوماً) تتّسع لـ${set.size} مرّات بالتباعد نفسِه ويبقى ${remaining}`
            + (d.deviceCode === SHOCKWAVE_DEVICE_CODE
              ? ` — حدّد: عدداً فرديّاً لا يتجاوز ${set.size}، أو «يُكمَل بعد الزيارات» (${remaining} زيارات له وحده، والبرنامجُ نحو ${end + 1} يوماً)، أو عدّل عددَ الزيارات`
              : ` — حدّد: عدداً فرديّاً لا يتجاوز ${set.size}، أو عدّل عددَ الزيارات («يُكمَل بعد الزيارات» للموجات الصادمة وحدها في التنفيذ)`) });
      }
    }
  }
  out.programDays = programEnd + 1;
  //  زيارةً زيارة: الأساسيُّ ثمّ دورُ المساعد ثمّ الدوريُّ الذي حان — ويومَ الموجات لا حراريّ ولا أمواجَ فوق صوتية.
  const byKey = new Map<string, SessionTemplate>();
  const rot = new Map<string, number[]>(adj.map((d) => [K(d), []]));
  let unknownAny = false;
  //  §٢٠٢٦-١٢-٠٤ (تقريرُ وكيل المتصفّح، الحالة ٥): القوائمُ والأعدادُ تُسجَّل **بعد** حجب يوم الموجات — كانت قبله فتقول القائمةُ المختصرة
  //  «كلّ جلسة» للحراريّ والقالبُ يحجبه. والدورُ نفسُه لا يتغيّر (التنفيذُ يستهلكه)؛ ما يتغيّر ما يُقال إنّه طُبِّق.
  const used = new Map<string, number[]>(p.devices.map((d) => [K(d), []]));
  const off = new Map<string, number[]>(p.devices.map((d) => [K(d), []]));
  for (let s = 1; s <= total; s++) {
    //  المساعدون في نطاقهم وحده يتناوبون — والدورُ بعدد الزيارات قبلها، كالتنفيذ (`sessionAdjuncts` بالنطاق نفسِه).
    const adjS = adj.filter((d) => inRange(d, s));
    const turn = adjS.length ? adjS[(s - 1) % adjS.length] : null;
    const coreS = core.filter((d) => inRange(d, s));
    const due = periodic.filter((d) => dueAt.get(K(d))!.has(s));
    const swDay = due.some((d) => d.deviceCode === SHOCKWAVE_DEVICE_CODE);
    const items: ScheduleDevice[] = [];
    for (const d of [...coreS, ...(turn ? [turn] : []), ...due]) {
      if (swDay && isOffOnShockwaveDay(d.deviceCode)) { off.get(K(d))?.push(s); continue; }
      items.push(d);
      used.get(K(d))?.push(s);
      if (turn && d === turn) rot.get(K(turn))!.push(s);
    }
    const key = items.map((d) => K(d)).join("|");
    const t = byKey.get(key) ?? (() => {
      const minutes = items.reduce((a, d) => a + (d.minutes ?? 0), 0);
      const unknown = items.some((d) => d.minutes == null);
      const nt: SessionTemplate = { sessions: [], items: items.map((d) => ({ deviceCode: d.deviceCode, key: K(d), nameAr: nameOf(d), minutes: d.minutes })), minutes, unknown,
        over: p.sessionMinutes != null && minutes > p.sessionMinutes };
      byKey.set(key, nt);
      return nt;
    })();
    t.sessions.push(s);
    if (t.unknown) unknownAny = true;
  }
  out.templates = Array.from(byKey.values());
  out.rotation = adj.map((d) => ({ deviceCode: d.deviceCode, key: K(d), nameAr: nameOf(d), sessions: rot.get(K(d))! }));
  out.ranges = p.devices.filter(ranged).map((d) => ({ deviceCode: d.deviceCode, key: K(d), nameAr: nameOf(d), from: fromOf(d), to: toOf(d),
    sessions: used.get(K(d)) ?? [] }));
  out.applied = p.devices.map((d) => ({ deviceCode: d.deviceCode, key: K(d), nameAr: nameOf(d), sessions: used.get(K(d)) ?? [] }));
  out.offOnShockwave = p.devices.filter((d) => (off.get(K(d)) ?? []).length)
    .map((d) => ({ deviceCode: d.deviceCode, key: K(d), nameAr: nameOf(d), sessions: off.get(K(d))! }));
  if (p.phases) issues.push(...deviceRangeIssues(p.devices, { totalSessions: total, phases: p.phases },
    [p.texts?.rationaleAr, p.texts?.rationaleEn].filter((x): x is string => Boolean(x))));
  out.maxMinutes = out.templates.length ? Math.max(...out.templates.map((t) => t.minutes)) : null;
  for (const t of out.templates.filter((x) => x.over)) {
    issues.push({ code: "session_minutes_exceeded", kind: "blocking", target: "dose.session_minutes",
      reasonAr: `زمنُ الزيارة ${t.minutes} دقيقة أكثرُ من مدّة الجلسة (${p.sessionMinutes}) في الجلسات ${sessionsText(t.sessions)}: `
        + t.items.map((i) => `${i.nameAr} ${i.minutes ?? "؟"}`).join(" + ") });
  }
  if (unknownAny) {
    const names = Array.from(new Set(out.templates.flatMap((t) => t.items.filter((i) => i.minutes == null).map((i) => i.nameAr))));
    issues.push({ code: "device_minutes_unknown", kind: "warning", target: "devices",
      reasonAr: `لا دقائقَ مكتوبة لـ${names.join("، ")} — لا يُتحقَّق من زمن الزيارة كاملاً` });
  }
  return out;
}

/** رموزُ تعارض النصّ والنطاق — مانعةٌ لاعتماد الاقتراح، وتنبيهٌ في تعديل نسخةٍ معتمَدة قديمة لم يكن فيها النطاق. */
export const DEVICE_RANGE_TEXT_CODES = new Set(["device_range_conflict", "device_range_unresolved"]);

/** **تكرارُ الجهاز كما سيُنفَّذ** — نصٌّ واحد للشاشة والطباعة وملخّص التجربة. */
export function deviceFrequencyAr(deviceCode: string, sch: PlanSchedule, opts: { after?: boolean } = {}): string {
  const offs = offOnShockwaveOf(deviceCode, sch);
  const offText = offs.length ? ` عدا أيام الموجات (الجلسات ${sessionsText(offs)})` : "";
  const per = sch.periodic.find((x) => EK(x) === deviceCode);
  if (per) {
    const base = `كلَّ ${per.everyDays} أيّام${per.times != null ? ` × ${per.times}` : ""}`;
    const ref = per.protocolTimes != null && per.times != null && per.times !== per.protocolTimes ? ` (البروتوكول × ${per.protocolTimes})` : "";
    const shown = offs.length ? appliedOf(deviceCode, sch) : per.inBlock;
    const inBlock = shown.length ? ` — في الجلسات ${sessionsText(shown)}` : "";
    const after = opts.after === false ? "" : per.afterBlock > 0 ? (per.afterBlockAllowed ? `، ثمّ ${per.afterBlock} زيارات له وحده بعد الخطّة` : ` — ويبقى ${per.afterBlock} لا تتّسع لها الخطّة`) : "";
    return `${base}${ref}${inBlock}${offText}${after}`;
  }
  const rot = sch.rotation.find((x) => EK(x) === deviceCode);
  const rg = sch.ranges.find((x) => EK(x) === deviceCode);
  const span = rg ? ` في الزيارات ${visitSpan(rg.from, rg.to)}` : "";
  if (rot) {
    const others = deviceAlternates(deviceCode, sch);
    //  دورُه يومَ الموجات لا يُعطى فيه — يُقال بجانب ما طُبِّق فعلاً.
    const offTurn = offs.length ? ` — ودورُه يومَ الموجات لا يُعطى (الجلسات ${sessionsText(offs)})` : "";
    return others.length ? `بالتناوب مع ${others.join(" و")} — الجلسات ${sessionsText(rot.sessions)}${offTurn}`
      : `كلّ جلسة${rg ? span : offs.length ? "" : " (المساعدُ الوحيد)"}${offText}`;
  }
  return `كلّ جلسة${span}${offText}`;
}
/** زياراتُ الجهاز المطبَّقة فعلاً (بعد حجب يوم الموجات). */
export function appliedOf(deviceCode: string, sch: PlanSchedule): number[] {
  return sch.applied.find((x) => EK(x) === deviceCode)?.sessions ?? [];
}
/** زياراتٌ حُجب فيها الجهازُ لأنّها يومُ الموجات الصادمة. */
export function offOnShockwaveOf(deviceCode: string, sch: PlanSchedule): number[] {
  return sch.offOnShockwave.find((x) => EK(x) === deviceCode)?.sessions ?? [];
}

/** **البديلُ في التناوب**: مساعدٌ يلتقي نطاقُه بنطاق الجهاز — لا مَن يُطبَّق في زياراتٍ أخرى. مصدرٌ واحد للورقة ونصّ التكرار. */
export function deviceAlternates(deviceCode: string, sch: PlanSchedule): string[] {
  if (!sch.rotation.some((x) => EK(x) === deviceCode)) return [];
  const a = spanOf(sch, deviceCode);
  return sch.rotation.filter((x) => EK(x) !== deviceCode && (() => { const o = spanOf(sch, EK(x)); return o.from <= a.to && a.from <= o.to; })())
    .map((x) => x.nameAr);
}
/** نطاقُ الجهاز بالزيارات (بلا نطاقٍ = الخطّةُ كلُّها). */
function spanOf(sch: PlanSchedule, code: string): { from: number; to: number } {
  const r = sch.ranges.find((x) => EK(x) === code);
  return r ? { from: r.from, to: r.to } : { from: 1, to: sch.totalSessions ?? Number.MAX_SAFE_INTEGER };
}

/** **عددُ مرّات الجهاز في الخطّة كلِّها** (ومعه ما بعد الزيارات أو ما لا يتّسع) — عمودُ «العدد» في الورقة وملخّص التجربة من هنا وحده،
 *  ونصُّ التكرار بجانبه بلا ما بعد الزيارات (`after: false`) فلا يُقال مرّتين. */
export function deviceCountAr(deviceCode: string, sch: PlanSchedule): string {
  const per = sch.periodic.find((x) => EK(x) === deviceCode);
  const rot = sch.rotation.find((x) => EK(x) === deviceCode);
  const offs = offOnShockwaveOf(deviceCode, sch);
  if (per) {
    //  الدوريُّ المحجوبُ يومَ الموجات: عددُ ما طُبِّق فعلاً.
    const n = offs.length ? appliedOf(deviceCode, sch).length : per.inBlock.length;
    return per.afterBlock > 0
      ? (per.afterBlockAllowed ? `${n + per.afterBlock} مرّات (${n} في الخطّة + ${per.afterBlock} بعدها)` : `${n} في الخطّة — ويبقى ${per.afterBlock} لا تتّسع لها`)
      : `${n} مرّات`;
  }
  const rg = sch.ranges.find((x) => EK(x) === deviceCode);
  if (offs.length) return visitsAr(appliedOf(deviceCode, sch).length);
  return rot ? visitsAr(rot.sessions.length) : rg ? visitsAr(rg.sessions.length) : sch.totalSessions ? visitsAr(sch.totalSessions) : "—";
}

/** سطورُ قوالب الزيارة للعرض: «الجلسات ١، ٣ …: تمارين ٣٥ + تيكار ١٥ = ٥٠ دقيقة». */
export function templateLinesAr(sch: PlanSchedule): string[] {
  return sch.templates.map((t) => `الجلسات ${sessionsText(t.sessions)}: ${t.items.map((i) => `${i.nameAr} ${i.minutes ?? "؟"}`).join(" + ")} = ${t.minutes}${t.unknown ? "+؟" : ""} دقيقة`
    + (t.over ? ` — أكثرُ من ${sch.sessionMinutes}` : ""));
}
export const blockingScheduleIssues = (sch: PlanSchedule) => sch.issues.filter((i) => i.kind === "blocking");
export { ar as scheduleNum };

/**
 * **ما يلزم الجهازَ المساعد لهذا المريض** (طلبُ المالك: «لا تملأ الخطّة بالأجهزة المساعدة لمجرّد أنّها متاحة»): سببٌ خاصٌّ به وشرطٌ يُعاد
 * عنده النظر. مانعٌ في جولات الكاتب **وعند اعتماد الاقتراح** (مراجعةُ Codex على #863 — كان يُكتب «يمنع الاعتماد» ولا يمنعه).
 */
export const ADJUNCT_REASON_MIN = 12;
export function adjunctMetadataIssues(devices: readonly { deviceCode: string; variantKey?: string | null; use: string; reasonAr?: string | null; reassessAr?: string | null; nameAr?: string | null }[]): ScheduleIssue[] {
  const out: ScheduleIssue[] = [];
  for (const d of devices) {
    if (d.use !== "adjunct" || d.deviceCode === "exercise") continue;
    const name = d.nameAr || d.deviceCode;
    if ((d.reasonAr ?? "").trim().length < ADJUNCT_REASON_MIN) {
      out.push({ code: "adjunct_reason_missing", kind: "blocking", target: `device:${deviceLineKey(d.deviceCode, d.variantKey)}`, reasonAr: `${name}: جهازٌ مساعد بلا سببٍ خاصٍّ بهذا المريض — اكتبه أو أزل الجهاز` });
    }
    if (!(d.reassessAr ?? "").trim()) {
      out.push({ code: "adjunct_reassess_missing", kind: "blocking", target: `device:${deviceLineKey(d.deviceCode, d.variantKey)}`, reasonAr: `${name}: متى يُعاد النظرُ فيه — اكتبه أو أزل الجهاز` });
    }
  }
  return out;
}

// ══ نطاقُ الجهاز ونصُّه (طلبُ المالك بعد التجربة ٣١) ═══════════════════════════════════════════════════════════
//  في التجربة ٣١ قال سببُ التيكار «يُعطى قبل التمرين لتسهيل الحركة في المرحلة الأولى» (الزيارات ١–٦) والجدولُ يطبّقه «كلّ جلسة … ٢٠ زيارة».
//  النطاقُ صريحٌ على الجهاز (`visitsFrom` · `visitsTo`) لا يُستنتج من النصّ: هذا الفحصُ يقرأ ما يقوله النصُّ عن زيارات الاستعمال ويقابله بالنطاق —
//  فإن اختلفا أو لم تُحسم الدلالة فمانعٌ بنصّه يطلب التصحيح، ولا يُفترض نطاقٌ تلقائياً.
const AR_ORDINAL: Record<string, number> = { "الاولي": 1, "الاولى": 1, "الثانيه": 2, "الثانية": 2, "الثالثه": 3, "الثالثة": 3, "الرابعه": 4, "الرابعة": 4, "الخامسه": 5, "الخامسة": 5 };
const EN_ORDINAL: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
function normRangeText(t: string): string {
  return t.replace(/[ً-ْٰـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[–—−]/g, "-");
}
const QUALIFIER = /(?:^|\s)(?:بعد|حتي|حتى|من|الي|الى|قبل|منذ|after|until|till|from|before|beyond|since)\s*$/i;
export interface RangeMention { from: number; to: number; text: string; qualified: boolean; unresolvedPhase?: number }
/** ما يقوله النصُّ عن زيارات الاستعمال: مراحلُ (بنطاقها في الخطّة) أو زياراتٌ صريحة — و«كلّ جلسة». */
export function rangeMentions(text: string, phases: readonly { position: number; sessionFrom: number | null; sessionTo: number | null }[]):
  { mentions: RangeMention[]; everySession: string | null } {
  const t = normRangeText(text);
  const mentions: RangeMention[] = [];
  const phaseRange = (n: number, raw: string, at: number): RangeMention => {
    const ph = phases.slice().sort((a, b) => a.position - b.position)[n - 1] ?? phases.find((p) => p.position === n);
    const qualified = QUALIFIER.test(t.slice(Math.max(0, at - 12), at));
    const label = `المرحلة ${n}`;
    return ph?.sessionFrom && ph?.sessionTo ? { from: ph.sessionFrom, to: ph.sessionTo, text: label, qualified } : { from: 0, to: 0, text: label, qualified, unresolvedPhase: n };
  };
  for (const m of Array.from(t.matchAll(/المرحل(?:ة|ه|تين|تان)\s+(الاولي|الاولى|الثانيه|الثانية|الثالثه|الثالثة|الرابعه|الرابعة|الخامسه|الخامسة|\d)(?:\s*(?:و|-|الي|الى)\s*(?:ال)?(الاولي|الاولى|الثانيه|الثانية|الثالثه|الثالثة|الرابعه|الرابعة|الخامسه|الخامسة|\d))?/g))) {
    const a = AR_ORDINAL[m[1]] ?? Number(m[1]); const b = m[2] ? AR_ORDINAL[m[2]] ?? AR_ORDINAL["ال" + m[2]] ?? Number(m[2]) : null;
    for (const n of b ? [a, b] : [a]) mentions.push(phaseRange(n, m[0], m.index ?? 0));
  }
  for (const m of Array.from(t.matchAll(/\bphases?\s+(\d)(?:\s*(?:and|-|to)\s*(\d))?|\b(first|second|third|fourth|fifth)\s+phase\b/gi))) {
    const a = m[1] ? Number(m[1]) : EN_ORDINAL[m[3].toLowerCase()]; const b = m[2] ? Number(m[2]) : null;
    for (const n of b ? [a, b] : [a]) mentions.push(phaseRange(n, m[0], m.index ?? 0));
  }
  for (const m of Array.from(t.matchAll(/(?:الزيارات|الجلسات|زيارات|جلسات|visits|sessions)\s*(\d+)\s*(?:-|الي|الى|to)\s*(\d+)/gi))) {
    mentions.push({ from: Number(m[1]), to: Number(m[2]), text: `الزيارات ${visitSpan(m[1], m[2])}`, qualified: QUALIFIER.test(t.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0)) });
  }
  for (const m of Array.from(t.matchAll(/(?:اول|first)\s+(\d+)\s*(?:جلسات|زيارات|جلسة|زيارة|sessions|visits)/gi))) {
    mentions.push({ from: 1, to: Number(m[1]), text: `أوّل ${m[1]} زيارات`, qualified: QUALIFIER.test(t.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0)) });
  }
  const every = /(?:كل|في كل)\s+(?:جلسه|جلسة|زياره|زيارة|الجلسات|الزيارات)|\b(?:every|each|all)\s+(?:session|visit|sessions|visits)\b/i.exec(t);
  return { mentions, everySession: every ? (/^[a-z]/i.test(every[0]) ? every[0] : "كلّ جلسة") : null };
}

export interface RangeCheckDevice { deviceCode: string; variantKey?: string | null; nameAr?: string | null; nameEn?: string | null; reasonAr?: string | null; reasonEn?: string | null;
  visitsFrom?: number | null; visitsTo?: number | null; everyDays?: number | null }
/**
 * **نصُّ الجهاز ونطاقُه متّسقان؟** — سببُ الجهاز (بالعربية والإنكليزية) ومعه جملُ نصوص الخطّة التي تسمّيه (`texts` — تعليلُ الجرعة):
 *   • يذكر مرحلةً أو زياراتٍ والنطاقُ غيرُها ⟵ `device_range_conflict`؛
 *   • يقول «كلّ جلسة» والنطاقُ بعضُ الخطّة، أو يقول «كلّ جلسة» ومرحلةً معاً ⟵ `device_range_conflict`؛
 *   • ذكرٌ مقيَّد («بعد المرحلة الأولى» · «حتى…») أو مرحلةٌ بلا نطاق جلسات أو مراحلُ غيرُ متّصلة ⟵ `device_range_unresolved`.
 * لا يكتب نطاقاً ولا يغيّر نصّاً — يقول التعارضَ ويطلب التصحيح (النطاقُ أو النصّ).
 */
export function deviceRangeIssues(devices: readonly RangeCheckDevice[], plan: { totalSessions: number | null;
  phases: readonly { position: number; sessionFrom: number | null; sessionTo: number | null }[] }, texts: readonly string[] = []): ScheduleIssue[] {
  const total = plan.totalSessions && plan.totalSessions > 0 ? Math.trunc(plan.totalSessions) : null;
  if (!total) return [];
  const out: ScheduleIssue[] = [];
  const sentences = texts.flatMap((x) => String(x ?? "").split(/[.!؟?\n؛;]+/)).map((x) => x.trim()).filter(Boolean);
  for (const d of devices) {
    if (d.deviceCode === "exercise") continue;
    const name = (d.nameAr && d.nameAr.trim()) || d.deviceCode;
    const from: number = d.visitsFrom ?? 1, to: number = d.visitsTo ?? total;
    //  الاسمُ قبل القوس («تيكار (…)» ⟵ «تيكار») ورمزُ الجهاز للإنكليزية.
    const names = [d.nameAr, d.nameEn, d.deviceCode].map((x) => normRangeText(String(x ?? "").split(/[(（]/)[0]).trim().toLowerCase()).filter((x) => x.length >= 3);
    const own = [d.reasonAr, d.reasonEn].filter((x): x is string => Boolean(x && x.trim()));
    const named = sentences.filter((sn) => { const n = normRangeText(sn).toLowerCase(); return names.some((nm) => n.includes(nm)); });
    const target = `device:${deviceLineKey(d.deviceCode, d.variantKey)}`;
    for (const src of [...own, ...named]) {
      const { mentions, everySession } = rangeMentions(src, plan.phases);
      const quote = src.trim().length > 140 ? `${src.trim().slice(0, 140)}…` : src.trim();
      const bad = mentions.find((m) => m.qualified || m.unresolvedPhase);
      if (bad) {
        out.push({ code: "device_range_unresolved", kind: "blocking", target,
          reasonAr: `${name}: النصُّ «${quote}» يذكر ${bad.unresolvedPhase ? `المرحلة ${bad.unresolvedPhase} وليس لها نطاقُ جلسات` : `«${bad.text}» بقيدٍ لا يُحدِّد الزيارات`} — اكتب نطاقَ الاستعمال بالزيارات أو صحّح النصّ` });
        continue;
      }
      if (mentions.length) {
        const lo = Math.min(...mentions.map((m) => m.from)), hi = Math.max(...mentions.map((m) => m.to));
        const covered = new Set<number>(); for (const m of mentions) for (let s = m.from; s <= m.to; s++) covered.add(s);
        if (covered.size !== hi - lo + 1) {
          out.push({ code: "device_range_unresolved", kind: "blocking", target,
            reasonAr: `${name}: النصُّ «${quote}» يذكر زياراتٍ غيرَ متّصلة (${mentions.map((m) => visitSpan(m.from, m.to)).join(" و")}) — النطاقُ واحدٌ متّصل: صحّح النصّ أو الجدول` });
          continue;
        }
        if (everySession) {
          out.push({ code: "device_range_conflict", kind: "blocking", target,
            reasonAr: `${name}: النصُّ «${quote}» يقول «${everySession}» ويذكر الزيارات ${visitSpan(lo, hi)} معاً — حدّد أيّهما المقصود` });
          continue;
        }
        if (lo !== from || hi !== to) {
          out.push({ code: "device_range_conflict", kind: "blocking", target,
            reasonAr: `${name}: النصُّ «${quote}» يقصره على الزيارات ${visitSpan(lo, hi)}، والجدولُ يطبّقه في الزيارات ${visitSpan(from, to)} — صحّح نطاقَ الاستعمال أو النصّ` });
        }
        continue;
      }
      if (everySession && (from !== 1 || to !== total)) {
        out.push({ code: "device_range_conflict", kind: "blocking", target,
          reasonAr: `${name}: النصُّ «${quote}» يقول «${everySession}» والنطاقُ الزيارات ${visitSpan(from, to)} من ${total} — صحّح النصّ أو النطاق` });
      }
    }
  }
  //  جهازٌ واحد بأكثر من نصٍّ متعارض: يكفي سطرٌ لكلّ نصّ — والتكرارُ الحرفيّ يُحذف.
  const seen = new Set<string>();
  return out.filter((i) => { const k = `${i.code}|${i.reasonAr}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
