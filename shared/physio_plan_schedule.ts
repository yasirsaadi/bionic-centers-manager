// **جدولُ الجلسات الفعليّ لخطّة علاجٍ طبيعيّ** (§4.ia — طلبُ المالك ٢٠٢٦-١٢-٠٢ بعد مراجعة التجربتين ٢٨ و٢٩):
//   مصدرٌ واحد لما سيُنفَّذ فعلاً في كلّ زيارة، بالقواعد القائمة في التنفيذ نفسِها لا بقواعدَ جديدة:
//   • الأساسيُّ غيرُ الدوريّ في كلّ زيارة؛ والمساعدون غيرُ الدوريّين **يتناوبون** — واحدٌ في كلّ زيارة بترتيبهم (`adjunctTurn`، ترحيل ١٢٢
//     بقرار المالك «جلساتنا ٥٠ دقيقة فقط») — فالبديلان لا يجتمعان في زيارة؛
//   • والدوريُّ (`everyDays` · `times`) يُطلب حين يحين (`scheduleState`): أوّلَ زيارة ثمّ بعد التباعد من آخر تطبيق؛
//   • ويومَ الموجات الصادمة لا حراريّ ولا أمواجَ فوق صوتية (`isOffOnShockwaveDay` — قرارُ سليم)؛
//   • والدوريُّ الباقي بعد آخر زيارة يُكمَل زياراتٍ وحده (`afterBlockOffDevices` — جوابُ سليم «أ») — **وصار يُكتب صراحةً على الجهاز** (`afterBlock`).
// ومنه: زمنُ كلّ زيارة من بنودها المنفَّذة فعلاً، ومدّةُ البرنامج كلِّه، وما يمنع الاعتماد. والشاشةُ والطباعةُ وملخّصُ التجربة يقرأن هذا وحده.
import { SHOCKWAVE_DEVICE_CODE, isOffOnShockwaveDay } from "./physio_plans";

export interface ScheduleDevice {
  deviceCode: string; nameAr?: string | null; use: "core" | "adjunct"; minutes: number | null; everyDays: number | null; times: number | null;
  /** الدوريُّ الذي لا يتّسع له عددُ الزيارات يُكمَل بعدها زياراتٍ وحده — قرارٌ مكتوب على الجهاز. */
  afterBlock?: boolean | null;
  /** جرعةُ البروتوكول المرجعية (التباعدُ وعددُ المرّات) — والجرعةُ الفردية ما في `everyDays` · `times`. */
  protocolEveryDays?: number | null; protocolTimes?: number | null;
}
export interface SchedulePlan { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null; devices: readonly ScheduleDevice[] }

export interface ScheduleItem { deviceCode: string; nameAr: string; minutes: number | null }
export interface SessionTemplate { sessions: number[]; items: ScheduleItem[]; minutes: number; unknown: boolean; over: boolean }
export interface PeriodicSchedule {
  deviceCode: string; nameAr: string; everyDays: number; times: number | null; protocolEveryDays: number | null; protocolTimes: number | null;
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
  rotation: { deviceCode: string; nameAr: string; sessions: number[] }[];
  maxMinutes: number | null; issues: ScheduleIssue[];
}

const ar = (n: number) => String(n);
const nameOf = (d: ScheduleDevice) => (d.nameAr && d.nameAr.trim()) || d.deviceCode;
const periodicOf = (d: ScheduleDevice) => Number.isInteger(d.everyDays) && Number(d.everyDays) > 0;
/** يومُ الزيارة رقم `s` (١…) من الأولى: الأسبوعُ بعدد زياراته ثمّ يومُها فيه. */
export function sessionDay(s: number, perWeek: number): number {
  const i = s - 1;
  return Math.floor(i / perWeek) * 7 + (i % perWeek);
}
/** «الجلسات ١، ٣، ٥ … ١٧» — قائمةٌ مختصرة. */
/** «٣ زيارات» و«١٨ زيارة» — تمييزُ العدد بالعربية (الجمعُ من ٣ إلى ١٠). */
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
    templates: [], periodic: [], rotation: [], maxMinutes: null, issues };
  //  الجرعةُ الفردية لا تتجاوز المرجعية: التباعدُ لا يقصر (فترةُ التعافي) والمرّاتُ لا تزيد.
  for (const d of p.devices) {
    if (!periodicOf(d)) continue;
    if (d.protocolEveryDays && Number(d.everyDays) < d.protocolEveryDays) {
      issues.push({ code: "periodic_interval_below_protocol", kind: "blocking", target: `device:${d.deviceCode}`,
        reasonAr: `${nameOf(d)}: التباعدُ كلَّ ${d.everyDays} أيّام أقصرُ من فترة التعافي في البروتوكول (كلَّ ${d.protocolEveryDays} أيّام)` });
    }
    if (d.protocolTimes && d.times != null && d.times > d.protocolTimes) {
      issues.push({ code: "periodic_times_above_protocol", kind: "blocking", target: `device:${d.deviceCode}`,
        reasonAr: `${nameOf(d)}: ${d.times} مرّات أكثرُ من البروتوكول (${d.protocolTimes})` });
    }
  }
  if (!total || !perWeek) return out;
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
    for (let s = 1; s <= total; s++) {
      if (d.times != null && set.size >= d.times) break;
      const day = sessionDay(s, perWeek);
      if (last === null || day >= last + every) { set.add(s); last = day; }
    }
    dueAt.set(d.deviceCode, set);
    const remaining = d.times != null ? Math.max(0, d.times - set.size) : 0;
    //  مراجعةُ Codex على #863: «يُكمَل بعد الزيارات» ينفّذه التنفيذُ للموجات الصادمة وحدها (`shockwaveRemaining` · `afterBlockOffDevices`) —
    //  فلغيرها وعدٌ بزياراتٍ لا تقع: لا يرفع المانع، ويُقال ذلك.
    const allowed = d.afterBlock === true && d.deviceCode === SHOCKWAVE_DEVICE_CODE;
    out.periodic.push({ deviceCode: d.deviceCode, nameAr: nameOf(d), everyDays: every, times: d.times, protocolEveryDays: d.protocolEveryDays ?? null,
      protocolTimes: d.protocolTimes ?? null, inBlock: Array.from(set).sort((a, b) => a - b), afterBlock: remaining, afterBlockAllowed: allowed });
    if (remaining > 0) {
      const end = (last ?? 0) + remaining * every;
      if (allowed) programEnd = Math.max(programEnd, end);
      else {
        issues.push({ code: "periodic_exceeds_block", kind: "blocking", target: `device:${d.deviceCode}`,
          reasonAr: `${nameOf(d)} كلَّ ${every} أيّام × ${d.times}: ${total} زيارة × ${perWeek} في الأسبوع (نحو ${lastDay + 1} يوماً) تتّسع لـ${set.size} مرّات بالتباعد نفسِه ويبقى ${remaining}`
            + (d.deviceCode === SHOCKWAVE_DEVICE_CODE
              ? ` — حدّد: عدداً فرديّاً لا يتجاوز ${set.size}، أو «يُكمَل بعد الزيارات» (${remaining} زيارات له وحده، والبرنامجُ نحو ${end + 1} يوماً)، أو عدّل عددَ الزيارات`
              : ` — حدّد: عدداً فرديّاً لا يتجاوز ${set.size}، أو عدّل عددَ الزيارات («يُكمَل بعد الزيارات» للموجات الصادمة وحدها في التنفيذ)`) });
      }
    }
  }
  out.programDays = programEnd + 1;
  //  زيارةً زيارة: الأساسيُّ ثمّ دورُ المساعد ثمّ الدوريُّ الذي حان — ويومَ الموجات لا حراريّ ولا أمواجَ فوق صوتية.
  const byKey = new Map<string, SessionTemplate>();
  const rot = new Map<string, number[]>(adj.map((d) => [d.deviceCode, []]));
  let unknownAny = false;
  for (let s = 1; s <= total; s++) {
    const turn = adj.length ? adj[(s - 1) % adj.length] : null;
    if (turn) rot.get(turn.deviceCode)!.push(s);
    const due = periodic.filter((d) => dueAt.get(d.deviceCode)!.has(s));
    const swDay = due.some((d) => d.deviceCode === SHOCKWAVE_DEVICE_CODE);
    const items = [...core, ...(turn ? [turn] : []), ...due].filter((d) => !(swDay && isOffOnShockwaveDay(d.deviceCode)));
    const key = items.map((d) => d.deviceCode).join("|");
    const t = byKey.get(key) ?? (() => {
      const minutes = items.reduce((a, d) => a + (d.minutes ?? 0), 0);
      const unknown = items.some((d) => d.minutes == null);
      const nt: SessionTemplate = { sessions: [], items: items.map((d) => ({ deviceCode: d.deviceCode, nameAr: nameOf(d), minutes: d.minutes })), minutes, unknown,
        over: p.sessionMinutes != null && minutes > p.sessionMinutes };
      byKey.set(key, nt);
      return nt;
    })();
    t.sessions.push(s);
    if (t.unknown) unknownAny = true;
  }
  out.templates = Array.from(byKey.values());
  out.rotation = adj.map((d) => ({ deviceCode: d.deviceCode, nameAr: nameOf(d), sessions: rot.get(d.deviceCode)! }));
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

/** **تكرارُ الجهاز كما سيُنفَّذ** — نصٌّ واحد للشاشة والطباعة وملخّص التجربة. */
export function deviceFrequencyAr(deviceCode: string, sch: PlanSchedule, opts: { after?: boolean } = {}): string {
  const per = sch.periodic.find((x) => x.deviceCode === deviceCode);
  if (per) {
    const base = `كلَّ ${per.everyDays} أيّام${per.times != null ? ` × ${per.times}` : ""}`;
    const ref = per.protocolTimes != null && per.times != null && per.times !== per.protocolTimes ? ` (البروتوكول × ${per.protocolTimes})` : "";
    const inBlock = per.inBlock.length ? ` — في الجلسات ${sessionsText(per.inBlock)}` : "";
    const after = opts.after === false ? "" : per.afterBlock > 0 ? (per.afterBlockAllowed ? `، ثمّ ${per.afterBlock} زيارات له وحده بعد الخطّة` : ` — ويبقى ${per.afterBlock} لا تتّسع لها الخطّة`) : "";
    return `${base}${ref}${inBlock}${after}`;
  }
  const rot = sch.rotation.find((x) => x.deviceCode === deviceCode);
  if (rot) {
    const others = sch.rotation.filter((x) => x.deviceCode !== deviceCode).map((x) => x.nameAr);
    return others.length ? `بالتناوب مع ${others.join(" و")} — الجلسات ${sessionsText(rot.sessions)}` : "كلّ جلسة (المساعدُ الوحيد)";
  }
  return "كلّ جلسة";
}

/** **عددُ مرّات الجهاز في الخطّة كلِّها** (ومعه ما بعد الزيارات أو ما لا يتّسع) — عمودُ «العدد» في الورقة وملخّص التجربة من هنا وحده،
 *  ونصُّ التكرار بجانبه بلا ما بعد الزيارات (`after: false`) فلا يُقال مرّتين. */
export function deviceCountAr(deviceCode: string, sch: PlanSchedule): string {
  const per = sch.periodic.find((x) => x.deviceCode === deviceCode);
  const rot = sch.rotation.find((x) => x.deviceCode === deviceCode);
  if (per) return per.afterBlock > 0
    ? (per.afterBlockAllowed ? `${per.inBlock.length + per.afterBlock} مرّات (${per.inBlock.length} في الخطّة + ${per.afterBlock} بعدها)` : `${per.inBlock.length} في الخطّة — ويبقى ${per.afterBlock} لا تتّسع لها`)
    : `${per.inBlock.length} مرّات`;
  return rot ? visitsAr(rot.sessions.length) : sch.totalSessions ? visitsAr(sch.totalSessions) : "—";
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
export function adjunctMetadataIssues(devices: readonly { deviceCode: string; use: string; reasonAr?: string | null; reassessAr?: string | null; nameAr?: string | null }[]): ScheduleIssue[] {
  const out: ScheduleIssue[] = [];
  for (const d of devices) {
    if (d.use !== "adjunct" || d.deviceCode === "exercise") continue;
    const name = d.nameAr || d.deviceCode;
    if ((d.reasonAr ?? "").trim().length < ADJUNCT_REASON_MIN) {
      out.push({ code: "adjunct_reason_missing", kind: "blocking", target: `device:${d.deviceCode}`, reasonAr: `${name}: جهازٌ مساعد بلا سببٍ خاصٍّ بهذا المريض — اكتبه أو أزل الجهاز` });
    }
    if (!(d.reassessAr ?? "").trim()) {
      out.push({ code: "adjunct_reassess_missing", kind: "blocking", target: `device:${d.deviceCode}`, reasonAr: `${name}: متى يُعاد النظرُ فيه — اكتبه أو أزل الجهاز` });
    }
  }
  return out;
}
