// **أسعارُ Bionic AI وكلفةُ الوظيفة** (§4.he — C4/C5، طلبُ المالك ٢٠٢٦-١١-٢٩: «بالطريقة التي تقلّل الكلفة وتضمن سلامة المعاينة»).
//
// المصدر: جدولُ أسعار Anthropic لنموذج Claude Opus 5.5 (`claude-opus-5-5`) كما في مرجع الـAPI (Current Models، مخزَّنٌ ٢٠٢٦-١١-٠٣) وكما أعطاه المالك:
//   الإدخالُ ٤ دولارات · الإخراجُ ٢٠ · قراءةُ التخزين المؤقّت ٠٫٢٠ · كتابتُه لخمس دقائق ٥ · ولساعة ٨ — **لكلّ مليون رمز**؛
//   والبحثُ في الويب ١٠ دولارات لكلّ ألف بحث؛ وفتحُ الصفحات (`web_fetch`) بلا رسمٍ فوق رموز ما يُقرأ منها.
// والفاتورةُ الحقيقية من حساب Anthropic؛ وهذا تقديرُ التطبيق نفسِه — يُحسب من `usage` كلّ جولةٍ فور وصولها (لا عند نقاط الاستئناف وحدها).
export type AgentRoleName = "writer" | "reviewer" | "auditor";

export const AI_PRICES_PER_MTOK = { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 } as const;
export const WEB_SEARCH_USD_PER_1000 = 10;

/** ما استهلكته جولةٌ واحدة (أو مجموعُ الجولات) لدورٍ واحد. */
export interface TurnUsage {
  in: number; out: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number; webSearches: number; webFetches: number; turns: number;
}
export const USAGE_KEYS: readonly (keyof TurnUsage)[] = ["in", "out", "cacheRead", "cacheWrite5m", "cacheWrite1h", "webSearches", "webFetches", "turns"];
export const zeroUsage = (): TurnUsage => ({ in: 0, out: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, webSearches: 0, webFetches: 0, turns: 0 });

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/**
 * **جولةٌ من `usage` كما يرسله الـAPI** — `cache_creation` يقسم الكتابةَ بمدّتها (خمسُ دقائق · ساعة)؛ وغيابُه ⟵ الكتابةُ كلُّها بخمس دقائق
 * (التعليماتُ وحدها بساعة، وهي أصغرُ ما يُكتب). `server_tool_use` يعدّ البحثَ والفتح.
 */
export function turnUsageFromApi(u: any): TurnUsage {
  const total = num(u?.cache_creation_input_tokens);
  const cc = u?.cache_creation;
  let w1h = num(cc?.ephemeral_1h_input_tokens);
  let w5m = num(cc?.ephemeral_5m_input_tokens);
  if (!cc) { w5m = total; w1h = 0; } else if (w5m + w1h < total) w5m += total - (w5m + w1h);
  return { in: num(u?.input_tokens), out: num(u?.output_tokens), cacheRead: num(u?.cache_read_input_tokens), cacheWrite5m: w5m, cacheWrite1h: w1h,
    webSearches: num(u?.server_tool_use?.web_search_requests), webFetches: num(u?.server_tool_use?.web_fetch_requests), turns: 1 };
}

/** الدولاراتُ لجولةٍ (أو مجموع). */
export function usageUsd(u: Partial<TurnUsage>): number {
  const p = AI_PRICES_PER_MTOK;
  return (num(u.in) * p.input + num(u.out) * p.output + num(u.cacheRead) * p.cacheRead + num(u.cacheWrite5m) * p.cacheWrite5m
    + num(u.cacheWrite1h) * p.cacheWrite1h) / 1_000_000 + num(u.webSearches) * WEB_SEARCH_USD_PER_1000 / 1000;
}

export function addUsage(a: Partial<TurnUsage>, b: Partial<TurnUsage>): TurnUsage {
  const out = zeroUsage();
  for (const k of USAGE_KEYS) out[k] = num(a[k]) + num(b[k]);
  return out;
}

export type CostUsage = Partial<Record<AgentRoleName, Partial<TurnUsage>>>;

/** مجموعُ الأدوار. */
export function totalUsage(c: CostUsage | null | undefined): TurnUsage {
  let t = zeroUsage();
  for (const r of Object.values(c ?? {})) t = addUsage(t, r ?? {});
  return t;
}

/**
 * **الاستهلاكُ القديم** (ما قبل ترحيل ٢٠٢ — `checkpoint.usage` أو `result.usage`: `{writer:{in,out,cacheRead,cacheWrite,turns}, …, web:{writer:{searches,fetches}}}`)
 * بشكل `CostUsage` — الكتابةُ كلُّها بخمس دقائق (لا تقسيمَ فيه). تقديرٌ لما سبق، لا يُخلط بما يُعدّ بعد كلّ جولة.
 */
export function legacyCostUsage(raw: any): CostUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const out: CostUsage = {};
  let any = false;
  for (const role of ["writer", "reviewer", "auditor"] as const) {
    const u = raw[role];
    const w = raw.web?.[role];
    if (!u && !w) continue;
    out[role] = { in: num(u?.in), out: num(u?.out), cacheRead: num(u?.cacheRead), cacheWrite5m: num(u?.cacheWrite), cacheWrite1h: 0,
      webSearches: num(w?.searches), webFetches: num(w?.fetches), turns: num(u?.turns) };
    any = true;
  }
  return any ? out : null;
}

export function costUsdOf(c: CostUsage | null | undefined): number {
  return Object.values(c ?? {}).reduce((s, r) => s + usageUsd(r ?? {}), 0);
}

/** الحدُّ الشهريّ الافتراضيّ (الرصيدُ المدفوعُ مقدّماً ٢٠٠ دولار والشحنُ التلقائيّ مطفأ — المالك). */
export const AI_MONTHLY_CAP_DEFAULT_USD = 180;
export const AI_MONTHLY_CAP_KEY = "physio_agent_monthly_cap_usd";
export const AI_CAP_REACHED_TEXT = "بلغت كلفةُ Bionic AI في هذه الدورة الشهرية الحدَّ الذي وضعه المالك";
/** الحدُّ المقروء من `system_settings` — غيرُ الصالح ⟵ الافتراضيّ. */
export function parseMonthlyCap(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : AI_MONTHLY_CAP_DEFAULT_USD;
}
/** عتباتُ تنبيه المسؤول في الشهر (مرّةً لكلٍّ منهما). */
export const AI_CAP_NOTICE_LEVELS = [80, 100] as const;
export function capLevelsReached(spentUsd: number, capUsd: number): number[] {
  return AI_CAP_NOTICE_LEVELS.filter((l) => capUsd > 0 && spentUsd >= (capUsd * l) / 100);
}
/** شهرُ بغداد (UTC+3 ثابتة) لوقتٍ ما — «YYYY-MM». */
export function baghdadMonthOf(d: Date): string {
  const b = new Date(d.getTime() + 3 * 3600_000);
  return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, "0")}`;
}
/** حدّا شهر بغداد بالتوقيت العالميّ — `[start, end)`. */
export function baghdadMonthBounds(month: string): { start: Date; end: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return { start: new Date(Date.UTC(y, mo - 1, 1) - 3 * 3600_000), end: new Date(Date.UTC(mo === 12 ? y + 1 : y, mo === 12 ? 0 : mo, 1) - 3 * 3600_000) };
}

// ══ الدورةُ الشهرية (§4.he التكملة ٢ — قرارُ المالك ٢٠٢٦-١١-٢٩) ═════════════════════════════════════════
//  الحدُّ والتنبيهُ والصفحةُ تقرأ **دورةً** تبدأ يومَ D من الشهر (الافتراضُ ٤ — يومُ تجدّد الرصيد الترويجيّ) في منتصف ليل بغداد:
//  الدورةُ `M` = `[D من M 00:00 بغداد, D من M+1 00:00 بغداد)`. وتُسمّى بشهر بدايتها `YYYY-MM`. واليومُ ١–٢٨ (فلكلّ شهرٍ يومُه).
export const AI_CYCLE_DAY_KEY = "physio_agent_cost_cycle_day";
export const AI_CYCLE_DAY_DEFAULT = 4;
/** يومُ بداية الدورة المقروء — غيرُ الصالح (ليس عدداً صحيحاً من ١ إلى ٢٨) ⟵ الافتراضيّ. */
export function parseCycleDay(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 28 ? n : AI_CYCLE_DAY_DEFAULT;
}
/** يومُ بغداد (UTC+3 ثابتة) لوقتٍ ما — «YYYY-MM-DD» (مفتاحُ `cost_by_day`). */
export function baghdadDayOf(d: Date): string {
  const b = new Date(d.getTime() + 3 * 3600_000);
  return `${b.getUTCFullYear()}-${String(b.getUTCMonth() + 1).padStart(2, "0")}-${String(b.getUTCDate()).padStart(2, "0")}`;
}
/** الدورةُ (شهرُ بدايتها `YYYY-MM`) التي يقع فيها وقتٌ ما، بيوم البداية `day`. */
export function cycleOf(d: Date, day: number): string {
  const b = new Date(d.getTime() + 3 * 3600_000);
  const m = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() - (b.getUTCDate() < day ? 1 : 0), 1));
  return `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`;
}
/** حدّا الدورة بالتوقيت العالميّ `[start, end)` ويوما بغداد `[startDay, endDay)` — وغيرُ الصالح ⟵ `null`. */
export function cycleBounds(cycle: string, day: number): { start: Date; end: Date; startDay: string; endDay: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(cycle);
  if (!m || !Number.isInteger(day) || day < 1 || day > 28) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const start = new Date(Date.UTC(y, mo - 1, day) - 3 * 3600_000), end = new Date(Date.UTC(y, mo, day) - 3 * 3600_000);
  return { start, end, startDay: baghdadDayOf(start), endDay: baghdadDayOf(end) };
}
