// **زمنُ مراحل توليد خطّة Bionic AI** (§4.ib — الجزءُ الثاني): أرقامٌ وأسماءٌ ثابتة وحدها — لا نصَّ سريريّاً ولا اسمَ مريضٍ ولا محتوى خطّة.
// كلُّ مدخلٍ يمرّ من `sanitizeTimingEntry`: مفاتيحُ معروفة، وأرقامٌ محدودة، وقيمٌ من قوائم مغلقة — وما عداها يُسقط، فلا يدخل العمودَ نصٌّ حرّ ولو أراده كاتبٌ.
// والمدخلاتُ تُجمع في `physio_agent_jobs.timing` (ترحيل 223) حتى `TIMING_MAX`، و`summarizeTiming` يخرج منها التفصيلَ للعرض والوسيط.

export const TIMING_MAX = 500;
export const TIMING_ROLES = ["writer", "reviewer", "auditor"] as const;
export type TimingRole = (typeof TIMING_ROLES)[number];
/** خطواتُ الخادم بين نداءات النموذج. `tool` أداةُ قراءةٍ محلّية، و`terminal` معالجُ أداة الإنهاء صافياً مما سُجّل داخله (البوّاباتُ ومحادثةُ المراجع) — فلا يُحسب زمنٌ مرّتين. */
/** و`questions` (§4.it) أسئلةُ الخادم الحتمية بلا نموذج. */
//  §4.ix — «shortlist»: مطابقةُ المعاينة ببروتوكولات المكتبة قبل الكاتب («البروتوكول أوّلاً»).
export const TIMING_STEPS = ["context", "questions", "gates", "tool", "terminal", "checkpoint", "save", "shortlist"] as const;
export type TimingStep = (typeof TIMING_STEPS)[number];
export const TIMING_STOPS = ["end_turn", "tool_use", "max_tokens", "pause_turn", "refusal", "stop_sequence", "other"] as const;
/** أسماءُ أدوات القراءة المسموح تسجيلُها — ثابتةٌ في الشيفرة (`READ_TOOLS`)؛ غيرُها `other`. */
export const TIMING_TOOL_NAMES = ["get_protocol", "search_exercises", "get_exercises", "other"] as const;

export type TimingEntry =
  | { k: "run"; atMs: 0; resumed: boolean }
  | { k: "call"; role: TimingRole; turn: number; atMs: number; ms: number; ttftMs: number | null; attempts: number;
      in: number; out: number; cr: number; cw: number; stop: (typeof TIMING_STOPS)[number]; tools: number }
  | { k: "step"; step: TimingStep; role: TimingRole | null; atMs: number; ms: number; tool: (typeof TIMING_TOOL_NAMES)[number] | null };

const MAX_MS = 6 * 60 * 60_000;
const MAX_TOKENS = 10_000_000;
const int = (v: unknown, max: number): number | null => {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(Math.round(n), max);
};
const oneOf = <T extends readonly string[]>(list: T, v: unknown): T[number] | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T[number]) : null);

/** مدخلٌ آمن أو `null` — لا يُنسخ من المدخل إلّا ما في القائمة، فنصٌّ في أيّ مفتاحٍ لا يصل العمود. */
export function sanitizeTimingEntry(raw: unknown): TimingEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.k === "run") return { k: "run", atMs: 0, resumed: r.resumed === true };
  const atMs = int(r.atMs, MAX_MS), ms = int(r.ms, MAX_MS);
  if (atMs === null || ms === null) return null;
  if (r.k === "call") {
    const role = oneOf(TIMING_ROLES, r.role);
    if (!role) return null;
    return { k: "call", role, turn: int(r.turn, 1000) ?? 0, atMs, ms, ttftMs: int(r.ttftMs, MAX_MS), attempts: Math.max(1, int(r.attempts, 50) ?? 1),
      in: int(r.in, MAX_TOKENS) ?? 0, out: int(r.out, MAX_TOKENS) ?? 0, cr: int(r.cr, MAX_TOKENS) ?? 0, cw: int(r.cw, MAX_TOKENS) ?? 0,
      stop: oneOf(TIMING_STOPS, r.stop) ?? "other", tools: int(r.tools, 100) ?? 0 };
  }
  if (r.k === "step") {
    const step = oneOf(TIMING_STEPS, r.step);
    if (!step) return null;
    return { k: "step", step, role: oneOf(TIMING_ROLES, r.role), atMs, ms, tool: step === "tool" ? (oneOf(TIMING_TOOL_NAMES, r.tool) ?? "other") : null };
  }
  return null;
}

export const sanitizeTiming = (raw: unknown): TimingEntry[] => (Array.isArray(raw) ? raw.slice(0, TIMING_MAX).map(sanitizeTimingEntry).filter((e): e is TimingEntry => e !== null) : []);

export interface TimingSummary {
  runs: number;
  /** نداءاتُ النموذج لكلّ دور: العددُ والزمنُ كلُّه وزمنُ أوّل رمز (مجموعُه) والرموزُ الخارجة. */
  model: Record<TimingRole, { calls: number; ms: number; ttftMs: number; out: number; retries: number }>;
  steps: Record<TimingStep, { n: number; ms: number }>;
  modelMs: number;
  serverMs: number;
  entries: number;
  truncated: boolean;
}

export function summarizeTiming(raw: unknown): TimingSummary | null {
  const es = sanitizeTiming(raw);
  if (!es.length) return null;
  const model = Object.fromEntries(TIMING_ROLES.map((r) => [r, { calls: 0, ms: 0, ttftMs: 0, out: 0, retries: 0 }])) as TimingSummary["model"];
  const steps = Object.fromEntries(TIMING_STEPS.map((s) => [s, { n: 0, ms: 0 }])) as TimingSummary["steps"];
  let runs = 0;
  for (const e of es) {
    if (e.k === "run") runs++;
    else if (e.k === "call") { const m = model[e.role]; m.calls++; m.ms += e.ms; m.ttftMs += e.ttftMs ?? 0; m.out += e.out; m.retries += e.attempts - 1; }
    else { steps[e.step].n++; steps[e.step].ms += e.ms; }
  }
  const modelMs = TIMING_ROLES.reduce((a, r) => a + model[r].ms, 0);
  const serverMs = TIMING_STEPS.reduce((a, s) => a + steps[s].ms, 0);
  return { runs, model, steps, modelMs, serverMs, entries: es.length, truncated: Array.isArray(raw) && raw.length >= TIMING_MAX };
}

export const TIMING_STEP_AR: Record<TimingStep, string> = {
  context: "تجهيزُ السياق", questions: "أسئلةُ الخادم", gates: "البوّاباتُ الحتمية", tool: "أدواتُ القراءة", terminal: "معالجةُ التقديم", checkpoint: "نقاطُ الاستئناف", save: "الحفظ", shortlist: "مطابقةُ البروتوكولات",
};
export const TIMING_ROLE_AR: Record<TimingRole, string> = { writer: "الكاتب", reviewer: "المراجع", auditor: "المدقّق" };
