// **التحكّمُ بتذكيرات المواعيد لكلّ مريض** (طلبُ المالك ٢٠٢٦-١٢-٠٥، §4.iu): كم تذكيراً، وفي أيّ يومٍ وساعة، أو لا تذكير —
// للمريض كلِّه (مواعيدُه القادمة كلُّها)، ولموعدٍ بعينه يغلبه. والافتراضيُّ ما كان: قبل الموعد بيومٍ ٧:٠٠ مساءً، وفي يومه ٨:٠٠ صباحاً (بتوقيت بغداد).
//
// قاعدةُ التذكير إحدى اثنتين:
//   • `{ kind: "offset", daysBefore: 0..14, time: "HH:MM" }` — قبل يوم الموعد بأيّامٍ، في ساعةٍ ببغداد (للمريض وللموعد).
//   • `{ kind: "at", at: "YYYY-MM-DDTHH:MM" }` — تاريخٌ وساعةٌ بعينهما ببغداد — لموعدٍ بعينه وحده، وقبله.
// خمسُ قواعد على الأكثر. والقائمةُ الفارغة «بلا تذكير».
// ملفٌّ خالص: الخادمُ (المشغّلُ والحارس) والنافذةُ (المعاينة) يقرآن القاعدةَ نفسَها.
import { baghdadMoment, baghdadParts } from "./patient_portal";
import { toEnglishDigits } from "./digits";

export type ReminderRule =
  | { kind: "offset"; daysBefore: number; time: string }
  | { kind: "at"; at: string };

export const REMINDER_RULES_MAX = 5;
export const REMINDER_DAYS_MAX = 14;

/** الافتراضيّ — كما كان قبل اليوم (`runAppointmentRemindersOnce`). */
export const DEFAULT_REMINDER_RULES: readonly ReminderRule[] = Object.freeze([
  { kind: "offset", daysBefore: 1, time: "19:00" },
  { kind: "offset", daysBefore: 0, time: "08:00" },
] as ReminderRule[]);

/** مفتاحا القاعدتين القديمتين — يقابلان عمودَي `reminded_day_before_at` و`reminded_same_day_at` ونوعَي الإشعار القديمين. */
export const LEGACY_DAY_BEFORE_KEY = "d1@19:00";
export const LEGACY_SAME_DAY_KEY = "d0@08:00";

const pad2 = (n: number) => String(n).padStart(2, "0");

function normTime(v: unknown): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(toEnglishDigits(String(v ?? "")).trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return `${pad2(h)}:${pad2(mi)}`;
}

function normAt(v: unknown): { text: string; date: Date } | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})$/.exec(toEnglishDigits(String(v ?? "")).trim());
  if (!m) return null;
  const date = baghdadMoment(m[1], m[2]);
  if (!date) return null;
  const p = baghdadParts(date);
  return { text: `${p.ymd}T${p.hhmm}`, date };
}

/** مفتاحٌ ثابت للقاعدة — بصمةُ «أُرسل» تحمله مع وقت الموعد. */
export function reminderRuleKey(r: ReminderRule): string {
  return r.kind === "offset" ? `d${r.daysBefore}@${r.time}` : `at@${r.at}`;
}

/**
 * **يقرأ قائمةَ قواعد ويتحقّق منها** — أو رسالةُ خطأٍ عربية. `allowAt`: التاريخُ المطلق لموعدٍ بعينه وحده.
 * المكرّرُ يُردّ (لا يُطوى صامتاً)، والترتيبُ بوقت الإطلاق (الأبعدُ عن الموعد أوّلاً).
 */
export function parseReminderRules(raw: unknown, opts: { allowAt: boolean }): { rules: ReminderRule[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "قائمةُ التذكيرات غير صالحة" };
  if (raw.length > REMINDER_RULES_MAX) return { error: `${REMINDER_RULES_MAX} تذكيرات على الأكثر` };
  const out: ReminderRule[] = [];
  const keys = new Set<string>();
  for (const it of raw) {
    if (!it || typeof it !== "object") return { error: "تذكيرٌ غير صالح" };
    const o = it as Record<string, unknown>;
    let r: ReminderRule;
    if (o.kind === "offset") {
      const d = typeof o.daysBefore === "number" ? o.daysBefore : Number(toEnglishDigits(String(o.daysBefore ?? "")));
      if (!Number.isInteger(d) || d < 0 || d > REMINDER_DAYS_MAX) return { error: `أيّامُ التذكير من 0 إلى ${REMINDER_DAYS_MAX}` };
      const t = normTime(o.time);
      if (!t) return { error: "ساعةُ التذكير غير صالحة" };
      r = { kind: "offset", daysBefore: d, time: t };
    } else if (o.kind === "at") {
      if (!opts.allowAt) return { error: "التاريخُ المحدّد لتذكير موعدٍ بعينه وحده" };
      const a = normAt(o.at);
      if (!a) return { error: "تاريخُ التذكير أو ساعتُه غير صالحة" };
      r = { kind: "at", at: a.text };
    } else {
      return { error: "نوعُ التذكير غير صالح" };
    }
    const k = reminderRuleKey(r);
    if (keys.has(k)) return { error: "تذكيرٌ مكرّر — كلُّ تذكيرٍ مرّةً واحدة" };
    keys.add(k);
    out.push(r);
  }
  return { rules: out };
}

/** لحظةُ إطلاق القاعدة لموعدٍ في `scheduledAt` — أو `null` (قاعدةٌ تالفة). */
export function reminderRuleDue(r: ReminderRule, scheduledAt: Date): Date | null {
  if (r.kind === "at") return normAt(r.at)?.date ?? null;
  const t = normTime(r.time);
  if (!t || !Number.isInteger(r.daysBefore) || r.daysBefore < 0 || r.daysBefore > REMINDER_DAYS_MAX) return null;
  //  يومُ الموعد ببغداد ظهراً ناقصاً الأيّام — ثمّ الساعة في ذلك اليوم (بلا انزلاقٍ حول منتصف الليل).
  const noon = baghdadMoment(baghdadParts(scheduledAt).ymd, "12:00")!;
  const day = baghdadParts(new Date(noon.getTime() - r.daysBefore * 24 * 3600_000)).ymd;
  return baghdadMoment(day, t);
}

export interface ReminderPoint { key: string; rule: ReminderRule; at: Date }

/** **ما يُطلَق فعلاً** لموعدٍ: كلُّ قاعدةٍ لحظتُها قبل الموعد، مرتّبةً بالزمن. (والقاعدةُ بعد الموعد أو معه لا تُطلَق.) */
export function reminderPlan(rules: readonly ReminderRule[], scheduledAt: Date): ReminderPoint[] {
  const out: ReminderPoint[] = [];
  for (const rule of rules) {
    const at = reminderRuleDue(rule, scheduledAt);
    if (at && at.getTime() < scheduledAt.getTime()) out.push({ key: reminderRuleKey(rule), rule, at });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
}

/** إعدادُ المريض كما في `patient_reminder_settings` — `rules: null` ⟵ الافتراضيّ. */
export interface PatientReminderSetting { enabled: boolean; rules: unknown }
export type ReminderSource = "default" | "patient" | "appointment";

/**
 * **القواعدُ النافذة لموعد**: تخصيصُ الموعد يغلب (`[]` بلا تذكير)، ثمّ إعدادُ المريض (المطفأُ أو القائمةُ الفارغة بلا تذكير، و`rules: null` الافتراضيّ)،
 * ثمّ الافتراضيّ. وما تلف في القاعدة (نصٌّ عدّله أحدٌ يدوياً) لا يُسقط الباقي.
 */
export function resolveReminderRules(patient: PatientReminderSetting | null | undefined, override: unknown):
  { rules: ReminderRule[]; source: ReminderSource; off: boolean } {
  if (override !== null && override !== undefined) {
    const p = parseReminderRules(override, { allowAt: true });
    const rules = "rules" in p ? p.rules : [];
    return { rules, source: "appointment", off: rules.length === 0 };
  }
  if (patient) {
    if (!patient.enabled) return { rules: [], source: "patient", off: true };
    if (patient.rules !== null && patient.rules !== undefined) {
      const p = parseReminderRules(patient.rules, { allowAt: false });
      const rules = "rules" in p ? p.rules : [];
      return { rules, source: "patient", off: rules.length === 0 };
    }
  }
  return { rules: DEFAULT_REMINDER_RULES.map((r) => ({ ...r })), source: "default", off: false };
}

/** هل القائمةُ هي الافتراضيّ نفسُه (بأيّ ترتيب)؟ */
export function isDefaultReminderRules(rules: readonly ReminderRule[]): boolean {
  const a = rules.map(reminderRuleKey).sort(), b = DEFAULT_REMINDER_RULES.map(reminderRuleKey).sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

// ══ النصوص ═══════════════════════════════════════════════════════════════════════════════════════════════════

/** «7:00 مساءً» — بأرقامٍ لاتينية. */
export function reminderTimeLabel(hhmm: string): string {
  const t = normTime(hhmm);
  if (!t) return hhmm;
  const [h, m] = t.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad2(m)} ${h < 12 ? "صباحاً" : "مساءً"}`;
}

/** «بيومٍ» · «بيومين» · «بـ3 أيام» · «بـ11 يوماً». */
function byDays(n: number): string {
  if (n === 1) return "بيومٍ";
  if (n === 2) return "بيومين";
  if (n >= 3 && n <= 10) return `بـ${n} أيام`;
  return `بـ${n} يوماً`;
}

/** خيارُ «الأيّام» في النافذة: «في يوم الموعد» · «قبل بيوم» · «قبل بيومين» · «قبل 3 أيام» · «قبل 11 يوماً». */
export function reminderDaysOptionLabel(n: number): string {
  if (n === 0) return "في يوم الموعد";
  if (n === 1) return "قبل بيوم";
  if (n === 2) return "قبل بيومين";
  if (n <= 10) return `قبل ${n} أيام`;
  return `قبل ${n} يوماً`;
}

/** «قبل الموعد بيومٍ الساعة 7:00 مساءً» · «في يوم الموعد الساعة 8:00 صباحاً» · «يوم الأحد 12/01/2030 الساعة 9:00 صباحاً». */
export function reminderRuleLabel(r: ReminderRule): string {
  if (r.kind === "offset") {
    const when = `الساعة ${reminderTimeLabel(r.time)}`;
    return r.daysBefore === 0 ? `في يوم الموعد ${when}` : `قبل الموعد ${byDays(r.daysBefore)} ${when}`;
  }
  const a = normAt(r.at);
  if (!a) return r.at;
  const p = baghdadParts(a.date);
  return `يوم ${p.weekday} ${p.dm}/${p.ymd.slice(0, 4)} الساعة ${reminderTimeLabel(p.hhmm)}`;
}

/** لحظةُ إطلاقٍ مقروءة: «الأحد 12/01 الساعة 7:00 مساءً». */
export function reminderMomentLabel(at: Date): string {
  const p = baghdadParts(at);
  return `${p.weekday} ${p.dm} الساعة ${reminderTimeLabel(p.hhmm)}`;
}

/** فرقُ أيّام بغداد بين لحظتين (`to` − `from`). */
export function baghdadDayDiff(from: Date, to: Date): number {
  const d = (x: Date) => { const [y, m, dd] = baghdadParts(x).ymd.split("-").map(Number); return Date.UTC(y, m - 1, dd); };
  return Math.round((d(to) - d(from)) / (24 * 3600_000));
}

/** وصفُ مصدر التذكير لموعدٍ بعينه (الشارة). */
export const REMINDER_SOURCE_LABELS: Readonly<Record<"custom" | "none", string>> = {
  custom: "تذكيرٌ مخصّص",
  none: "بلا تذكير",
};

// ══ التسليحُ لكلّ قاعدة (مراجعةُ §4.iu) ═══════════════════════════════════════════════════════════════════════
// «لا دفعةَ ماضية» تمنع القاعدةَ **الجديدة** وحدها: القاعدةُ التي كانت في القائمة النافذة قبل التغيير تبقى بتسليحها القديم،
// فتغييرُ التذكيرات (أو الدمجُ) بعد لحظةِ قاعدةٍ باقية وقبل أن يُرسلها المشغّل لا يُسقطها. `reminder_arms`: مفتاحُ القاعدة ⟵ وقتُ تسليحها.

/** حالُ موعدٍ كما يقرؤه المشغّل — يكفي لحلّ قواعده ولحظة تسليح كلٍّ منها. */
export interface ReminderArmingState {
  scheduled_at: string | Date; created_at: string | Date; reminders_armed_at: string | Date | null;
  reminder_rules: unknown; reminder_arms?: unknown;
  s_enabled: boolean | null; s_rules: unknown; s_updated_at: string | Date | null; has_setting: boolean;
}

/** القواعدُ النافذة لموعدٍ بحاله. */
export function effectiveReminderRulesOf(c: ReminderArmingState): ReminderRule[] {
  return resolveReminderRules(c.has_setting ? { enabled: c.s_enabled !== false, rules: c.s_rules } : null, c.reminder_rules).rules;
}

const msOf = (v: string | Date | null | undefined): number => {
  if (v == null) return 0;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
};

/** لحظةُ تسليح قاعدةٍ لموعد: ما سُجّل لها في `reminder_arms`، وإلّا آخرُ إنشاءٍ أو تأجيلٍ أو تغييرٍ للتذكيرات (وإعدادُ المريض لما يرثه). */
export function reminderArmedAt(c: ReminderArmingState, key: string): number {
  const arms = c.reminder_arms;
  if (arms && typeof arms === "object" && !Array.isArray(arms)) {
    const v = (arms as Record<string, unknown>)[key];
    if (typeof v === "string") { const t = Date.parse(v); if (!Number.isNaN(t)) return t; }
  }
  return Math.max(msOf(c.created_at), msOf(c.reminders_armed_at), c.reminder_rules == null ? msOf(c.s_updated_at) : 0);
}

/**
 * **تسليحُ القواعد بعد تغييرٍ لا يمسّ وقتَ الموعد** (إعدادُ المريض · تخصيصُ الموعد · الدمج): كلُّ قاعدةٍ نافذةٍ بعده كانت نافذةً قبله
 * تحمل تسليحَها القديم، والجديدةُ تُسلَّح «الآن». (`null` حين لا قاعدة.)
 */
export function carryReminderArms(before: ReminderArmingState, after: ReminderArmingState, now: Date): Record<string, string> | null {
  const old = new Set(effectiveReminderRulesOf(before).map(reminderRuleKey));
  const out: Record<string, string> = {};
  for (const r of effectiveReminderRulesOf(after)) {
    const k = reminderRuleKey(r);
    out[k] = old.has(k) ? new Date(reminderArmedAt(before, k)).toISOString() : now.toISOString();
  }
  return Object.keys(out).length ? out : null;
}

/** هل تخصيصا موعدٍ واحدٌ بمعناهما؟ (`null` يرث، و`[]` بلا تذكير، والقائمةُ بقواعدها أيّاً كان ترتيبُ مفاتيح JSON أو القواعد.) */
export function sameReminderOverride(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): string | null => {
    if (v === null || v === undefined) return null;
    if (!Array.isArray(v)) return `!${JSON.stringify(v)}`;
    const p = parseReminderRules(v, { allowAt: true });
    return "rules" in p ? `[${p.rules.map(reminderRuleKey).sort().join("|")}]` : `!${JSON.stringify(v)}`;
  };
  return norm(a) === norm(b);
}

/**
 * **ما يمنع حفظ قاعدةٍ لموعدٍ بعينه** — أو `null`. الخادمُ يحرس بها، والنافذةُ تعطّل «حفظ» بها فلا يُرفض الحفظُ مفاجأة:
 * القاعدةُ بعد الموعد أو معه، والتاريخُ المحدّد الذي مضى — **إلّا ما كان محفوظاً قبلُ** (`kept`: مفاتيحُ التخصيص المحفوظ؛ ما أُرسل لا يُمنع إبقاؤه).
 */
export function appointmentReminderRuleIssue(r: ReminderRule, scheduledAt: Date, now: Date, kept?: ReadonlySet<string>): string | null {
  const due = reminderPlan([r], scheduledAt)[0]?.at ?? null;
  if (!due) return `«${reminderRuleLabel(r)}» يقع بعد الموعد أو معه`;
  if (r.kind === "at" && due.getTime() <= now.getTime() && !kept?.has(reminderRuleKey(r))) return `«${reminderRuleLabel(r)}» وقتٌ مضى`;
  return null;
}

/** مفاتيحُ تخصيصٍ محفوظ (لـ`kept` أعلاه). */
export function reminderOverrideKeys(v: unknown): Set<string> {
  if (!Array.isArray(v)) return new Set();
  const p = parseReminderRules(v, { allowAt: true });
  return new Set("rules" in p ? p.rules.map(reminderRuleKey) : []);
}
