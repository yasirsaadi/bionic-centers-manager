// **جرعةُ التمرين في المركز وتكرارُه في البيت — قرارٌ منظّم لكلّ تمرين** (§4.ib — الاستشارةُ التي وافق عليها المالك ٢٠٢٦-١٢-٠٢).
//
// كانت الجرعةُ نصّاً حرّاً واحداً (`dose_note` في المرحلة أو في البطاقة) يجمع جرعةَ الزيارة وتكرارَ البيت («مرّتان يومياً» بجانب «في المركز ٥ مرّات
// في الأسبوع» — التجربة ٢٨)، والورقةُ تقسمه جملاً بمطابقة العبارات (`splitDoseNote`). صار في الخطط الجديدة **قراراً منظّماً**:
//   • جرعةُ الزيارة: المجموعاتُ والتكرارُ والثباتُ والراحةُ أرقاماً، وملاحظةٌ للمركز وحده (`visitNote`) لا تقول «يومياً» ولا «في البيت»؛
//   • تكرارُ البيت: مرّاتٌ في اليوم وأيّامٌ في الأسبوع وملاحظة (`home`) — أو `null` صريحاً: «لا بيتَ لهذا التمرين».
// والنصُّ المختلط في خطّةٍ جديدة بلا قرارٍ منظّم **يمنع الاعتماد** حتى يُكتب القرار؛ والخططُ القديمة تُقرأ وتُطبع كما كانت (القسمةُ بالعبارات).
// صفرُ تخمين: الخادمُ لا يحوّل نصّاً إلى أرقام — يقول ما يلزم ويطلبه.

/** تكرارُ التمرين في البيت. */
export interface HomeDose { timesPerDay: number | null; daysPerWeek: number | null; noteAr: string | null }
/** حقولُ القرار المنظّم على تمرين الخطّة (في المسوّدة واللقطة والصفّ). غيابُ `doseStructured` = خطّةٌ قديمة تُقرأ بالنصّ. */
export interface StructuredDoseFields { doseStructured?: boolean; visitNote?: string | null; home?: HomeDose | null }

export const HOME_TIMES_MAX = 6;
export const HOME_DAYS_MAX = 7;
export const VISIT_NOTE_MAX = 300;

// ══ قسمةُ النصّ القديم بمكانه (كانت في `physio_plan_view.ts` — تُستعمل للقديم وللفحص) ═══════════════════════════════════════
/**
 * **نصُّ الجرعة يُقسم جملاً بمكانها** (تحقّقُ المالك ٢٠٢٦-١٢-٠٢): الجملةُ التي تسمّي المركزَ أو الجلسةَ أو الزيارة للمركز
 * («يوماً بعد يوم في المركز» · «وفي كلّ جلسة»)، والتي تسمّي البيتَ للبيت، والتي تقول **متى يُكرَّر** بلا مكان (يومياً، صباحاً، قبل
 * النوم، في الأسبوع) تكرارٌ خارج الزيارة — لا يُنقل إلى جرعة الزيارة؛ وما بقي (عددٌ، مدّة، تدرّج) جرعةُ المرّة الواحدة أينما كانت.
 */
const TASHKEEL = /[ً-ْٰـ]/g;
const CENTER_CLAUSE = /(المركز|جلس|زيار|العياد|clinic|session|visit)/i;
const HOME_CLAUSE = /(البيت|المنزل|\bhome\b)/i;
const FREQUENCY_CLAUSE = /(يوم|اسبوع|أسبوع|صباح|مساء|النوم|النهوض|الاستيقاظ|ساعه|ساعة|ساعات|\bdaily\b|a day|per day|\bweek|morning|evening|night|bedtime|\bhour)/i;
/** «و» العاطفة أوّلَ الجملة تُحذف — لا الواوُ من أصل الكلمة («وضعية» · «وقوف» · «وزن»): تُحذف قبل ما يبدأ به العطفُ عادةً وحده. */
const CONJ_NEXT = /^و(?=(?:ال|في|يومي|يزيد|ينقص|يتدر|تدر|يستمر|يكرر|يُ|مر|مرّ|صباح|مساء|كل|كلّ|بعد|قبل|عند|حتى|ثم|ثمّ|اسبوع|أسبوع|[0-9٠-٩]))/;
const dropConjunction = (x: string) => x.trim().replace(CONJ_NEXT, "").trim();
/**
 * مراجعةُ Codex على #866: جملةٌ تسمّي المركزَ والبيتَ معاً («١٥–٢٠ دقيقة في الجلسة ويومياً في البيت» — ترحيلُ ١٧٤) كانت تذهب كلُّها
 * إلى البيت فتسقط جرعةُ الزيارة. تُقسم عند «و» العاطفة إلى أجزاءٍ ينتهي كلٌّ منها بمكانه، وما لا مكانَ له يلحق بما بعده.
 */
function splitMixedClause(c: string): string[] {
  const n = c.replace(TASHKEEL, "");
  if (!(HOME_CLAUSE.test(n) && CENTER_CLAUSE.test(n))) return [c];
  //  «في المركز والبيت» مكانان لجرعةٍ واحدة — لا تُقسم (العطفُ على مكانٍ وحده).
  const parts = c.split(/\s+(?=و(?!(?:في\s+)?(?:ال)?(?:بيت|منزل|مركز|عياد))\S)/);
  const out: string[] = [];
  let cur = "";
  for (const p of parts) {
    cur = cur ? `${cur} ${p}` : p;
    const m = cur.replace(TASHKEEL, "");
    if (HOME_CLAUSE.test(m) || CENTER_CLAUSE.test(m)) { out.push(cur); cur = ""; }
  }
  if (cur) { if (out.length) out[out.length - 1] = `${out[out.length - 1]} ${cur}`; else out.push(cur); }
  return out.map(dropConjunction).filter(Boolean);
}
export function splitDoseNote(note: string | null | undefined): { visit: string[]; center: string[]; home: string[]; frequency: string[] } {
  const out = { visit: [] as string[], center: [] as string[], home: [] as string[], frequency: [] as string[] };
  for (const raw of String(note ?? "").split(/[،,؛;]|\.(?![\d٠-٩])|\s+·\s+|\s+—\s+/)) {
    const c = dropConjunction(raw);
    if (!c) continue;
    for (const part of splitMixedClause(c)) {
      const n = part.replace(TASHKEEL, "");
      const home = HOME_CLAUSE.test(n), center = CENTER_CLAUSE.test(n);
      //  ما بقي يسمّي المكانين معاً بلا حرف عطفٍ يفصلهما يُطبع في الاثنين — لا يضيع من أحدهما.
      if (home && center) { out.center.push(part); out.home.push(part); continue; }
      (home ? out.home : center ? out.center : FREQUENCY_CLAUSE.test(n) ? out.frequency : out.visit).push(part);
    }
  }
  return out;
}
/** هل في النصّ تكرارٌ أو بيت؟ — أي: لا يصلح جرعةَ زيارةٍ وحده. */
export function hasHomeOrFrequency(text: string | null | undefined): boolean {
  const s = splitDoseNote(text);
  return s.home.length > 0 || s.frequency.length > 0;
}

// ══ القرارُ المنظّم ══════════════════════════════════════════════════════════════════════════════════════
const ar = (n: number) => String(n);
/** «مرّتان يومياً · ٥ أيّام في الأسبوع» — نصُّ تكرار البيت من الأرقام وحدها. */
export function homeDoseAr(h: HomeDose | null | undefined): string | null {
  if (!h) return null;
  const t = h.timesPerDay, d = h.daysPerWeek;
  const times = t == null ? null : t === 1 ? "مرّةً واحدة" : t === 2 ? "مرّتان" : `${ar(t)} مرّات`;
  const parts: string[] = [];
  if (times && (d == null || d === 7)) parts.push(`${times} يومياً`);
  else if (times) parts.push(`${times} في اليوم`);
  if (d != null && !(times && d === 7)) parts.push(d === 7 ? "كلَّ يوم" : `${ar(d)} ${d >= 3 && d <= 10 ? "أيّام" : "يوم"} في الأسبوع`);
  const base = parts.join(" · ");
  return [base || null, h.noteAr?.trim() || null].filter(Boolean).join(" — ") || null;
}

const intIn = (v: unknown, lo: number, hi: number): number | null | undefined =>
  v === null || v === undefined ? null : Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : undefined;
const textOrNull = (v: unknown, max: number): string | null | undefined =>
  v === null || v === undefined ? null : typeof v === "string" ? (v.trim() ? v.trim().slice(0, max) : null) : undefined;

/** قرارُ جرعة التمرين كما يُكتب (من الكاتب أو المعتمِد) — `undefined` في الحقل = مرفوضٌ بنوعه. */
export interface ExerciseDoseInput {
  /** بطاقةٌ من المكتبة برقمها، أو بطاقةٌ مقترحة (خارج المكتبة) بمفتاحها — واحدٌ منهما (مراجعةُ Codex على #872). */
  phase: number; exerciseId: number | null; proposedKey?: string | null;
  sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
  visitNote: string | null; home: HomeDose | null;
}
/** يقرأ مدخلاً واحداً (مفاتيحُ الكاتب `snake` أو المعتمِد `camel`)؛ ويقول سببَ الردّ بدل أن يقصّ أو يخمّن. */
export function parseExerciseDose(raw: unknown): { ok: true; dose: ExerciseDoseInput } | { ok: false; errorAr: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const pick = (a: string, b: string) => (a in o ? o[a] : o[b]);
  const phase = Number(pick("phase", "phase"));
  const rawId = pick("exercise_id", "exerciseId");
  const exerciseId = rawId === null || rawId === undefined ? null : Number(rawId);
  const rawKey = pick("proposed_key", "proposedKey");
  const proposedKey = typeof rawKey === "string" && rawKey.trim() ? rawKey.trim().slice(0, 80) : null;
  if (!Number.isInteger(phase) || phase < 1) return { ok: false, errorAr: "المرحلةُ رقم" };
  if (exerciseId !== null && (!Number.isInteger(exerciseId) || exerciseId === 0)) return { ok: false, errorAr: "التمرينُ رقم" };
  if ((exerciseId === null) === (proposedKey === null)) return { ok: false, errorAr: "التمرينُ برقمه أو بمفتاح البطاقة المقترحة — واحدٌ منهما" };
  const sets = intIn(pick("sets", "sets"), 1, 20), reps = intIn(pick("reps", "reps"), 1, 200);
  const hold = intIn(pick("hold_seconds", "holdSeconds"), 1, 600), rest = intIn(pick("rest_seconds", "restSeconds"), 1, 600);
  if (sets === undefined || reps === undefined || hold === undefined || rest === undefined) return { ok: false, errorAr: "أرقامُ جرعة الزيارة أعدادٌ صحيحة في حدودها" };
  const visitNote = textOrNull(pick("visit_note_ar", "visitNote"), VISIT_NOTE_MAX);
  if (visitNote === undefined) return { ok: false, errorAr: "ملاحظةُ الزيارة نصّ" };
  const hRaw = pick("home", "home");
  let home: HomeDose | null = null;
  if (hRaw !== null && hRaw !== undefined) {
    if (typeof hRaw !== "object") return { ok: false, errorAr: "تكرارُ البيت كائنٌ أو «لا بيت»" };
    const t = intIn(hRaw.times_per_day ?? hRaw.timesPerDay, 1, HOME_TIMES_MAX), d = intIn(hRaw.days_per_week ?? hRaw.daysPerWeek, 1, HOME_DAYS_MAX);
    const n = textOrNull(hRaw.note_ar ?? hRaw.noteAr, VISIT_NOTE_MAX);
    if (t === undefined) return { ok: false, errorAr: `مرّاتُ البيت في اليوم من 1 إلى ${HOME_TIMES_MAX}` };
    if (d === undefined) return { ok: false, errorAr: `أيّامُ البيت في الأسبوع من 1 إلى ${HOME_DAYS_MAX}` };
    if (n === undefined) return { ok: false, errorAr: "ملاحظةُ البيت نصّ" };
    home = { timesPerDay: t, daysPerWeek: d, noteAr: n };
  }
  return { ok: true, dose: { phase, exerciseId, proposedKey, sets, reps, holdSeconds: hold, restSeconds: rest, visitNote, home } };
}

/** تمرينُ خطّةٍ كما يقرؤه الفحص — اللقطةُ أو المسوّدة (البطاقةُ إن عُرفت). */
export interface DoseCheckExercise extends StructuredDoseFields {
  exerciseId: number; nameAr?: string | null; sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
  doseNote: string | null;
  card?: { dose?: { doseNote: string | null; sets?: number | null; reps?: number | null; holdSeconds?: number | null; restSeconds?: number | null } | null } | null;
}
export interface DoseIssue { code: string; kind: "blocking"; target: string; reasonAr: string }
/** رموزُ هذا الفحص — مانعةٌ لاعتماد الاقتراح وفي جولات الكاتب، ولا تمسّ نسخةً معتمَدة قديمة. */
export const EXERCISE_DOSE_CODES = new Set(["exercise_dose_unstructured", "exercise_visit_dose_mixed", "exercise_home_dose_invalid", "exercise_dose_units_missing"]);
/** رمزُ «الجرعةُ غيرُ موجودة» وحده — يُفحص أيضاً في التعديل المباشر لما غيّره التعديل (§4.ib التكملة ٢). */
export const EXERCISE_DOSE_UNITS_MISSING = "exercise_dose_units_missing";

/**
 * **هل للتمرين جرعةٌ تُنفَّذ؟** (§4.ib التكملة ٢ — تقريرُ وكيل كروم ٢٠٢٦-١٢-٠٥، الحالة ٢: «جرعةُ المرّة تحتاج تحديداً قبل التنفيذ» في ورقةٍ اعتُمدت.)
 * قاعدةٌ واحدة للورقة والبوّابة. الجرعةُ موجودةٌ بقولٍ صريحٍ كتبه الكاتبُ أو المعتمِد — لا برقمٍ وحده: بطاقاتُ المشي والدراجة والتعليم والصلاة والجبائر
 * بلا أرقامٍ أصلاً، وملاحظتُها («٢٠–٣٠ دقيقة» · «تعليمٌ وتطبيقٌ في الجلسة») جرعتُها. **ولا تخمينَ من النصّ** هل فيه كمّية.
 *   • المنظّم: المركزُ = أرقامُ التمرين أو البطاقة أو ملاحظةُ الزيارة؛ البيتُ (حين يُكتب له بيت) = ذلك أو ملاحظةُ البيت؛ «لا بيت» ⟵ `null`.
 *   • القديم (نصّ): المركزُ = الأرقامُ أو ما في النصّ من جرعة المرّة أو جملةِ المركز؛ البيتُ مثلُه لما يصلح للبيت (`homeSuitable`)، وإلّا `null`.
 */
export function exerciseDosePresence(x: DoseCheckExercise, opts: { homeSuitable?: boolean } = {}): { center: boolean; home: boolean | null } {
  const c = x.card?.dose ?? null;
  const nums = [x.sets ?? c?.sets, x.reps ?? c?.reps, x.holdSeconds ?? c?.holdSeconds, x.restSeconds ?? c?.restSeconds].some((v) => v != null && Number(v) > 0);
  if (x.doseStructured) {
    const visit = nums || Boolean(x.visitNote && x.visitNote.trim());
    return { center: visit, home: x.home ? visit || Boolean(x.home.noteAr && x.home.noteAr.trim()) : null };
  }
  const note = splitDoseNote(x.doseNote ?? c?.doseNote ?? null);
  const center = nums || note.visit.length > 0 || note.center.length > 0;
  return { center, home: opts.homeSuitable ? center : null };
}

/**
 * **الجرعةُ قرارٌ منظّم في الخطّة الجديدة** — لكلّ تمرين:
 *   • بلا قرارٍ منظّم ونصُّ جرعته (من المرحلة أو البطاقة) فيه بيتٌ أو تكرار ⟵ `exercise_dose_unstructured` (حدّد الاثنين منفصلين)؛
 *   • ملاحظةُ الزيارة فيها بيتٌ أو تكرار ⟵ `exercise_visit_dose_mixed`؛
 *   • تكرارُ البيت بلا مرّاتٍ ولا أيّام ⟵ `exercise_home_dose_invalid`.
 *   • لا جرعةَ تُنفَّذ (`exerciseDosePresence`) في المركز أو في البيت المكتوب ⟵ `exercise_dose_units_missing` (§4.ib التكملة ٢).
 * بلا نصٍّ مختلط ولا قرار وفيه جرعة ⟵ لا شيء: الأرقامُ جرعةُ الزيارة كما كانت، والبيتُ بالبرنامج المنزليّ.
 */
export function exerciseDoseIssues(phases: readonly { position: number; exercises: readonly DoseCheckExercise[] }[]): DoseIssue[] {
  const out: DoseIssue[] = [];
  for (const ph of phases) for (const x of ph.exercises) {
    const target = `exercise:${ph.position}:${x.exerciseId}`;
    const name = (x.nameAr && x.nameAr.trim()) || `التمرين ${x.exerciseId}`;
    const where = `«${name}» في المرحلة ${ph.position}`;
    if (!x.doseStructured) {
      const text = x.doseNote ?? x.card?.dose?.doseNote ?? null;
      if (hasHomeOrFrequency(text)) {
        out.push({ code: "exercise_dose_unstructured", kind: "blocking", target,
          reasonAr: `${where}: نصُّ الجرعة «${String(text).trim()}» يجمع جرعةَ الزيارة وتكرارَ البيت — حدّد جرعةَ الزيارة وتكرارَ البيت منفصلين (أو «لا بيت»)` });
        continue; //  القرارُ المنظّم المطلوب يُفحص بعد كتابته — لا رسالتان على تمرينٍ واحد.
      }
      if (!exerciseDosePresence(x).center) out.push(unitsMissing(target, where, true, false));
      continue;
    }
    const pres = exerciseDosePresence(x);
    if (!pres.center || pres.home === false) out.push(unitsMissing(target, where, !pres.center, pres.home === false, x.home != null));
    if (hasHomeOrFrequency(x.visitNote)) {
      out.push({ code: "exercise_visit_dose_mixed", kind: "blocking", target,
        reasonAr: `${where}: ملاحظةُ الزيارة «${String(x.visitNote).trim()}» تقول تكراراً أو بيتاً — مكانُه تكرارُ البيت` });
    }
    if (x.home && x.home.timesPerDay == null && x.home.daysPerWeek == null) {
      out.push({ code: "exercise_home_dose_invalid", kind: "blocking", target,
        reasonAr: `${where}: تكرارُ البيت بلا مرّاتٍ في اليوم ولا أيّامٍ في الأسبوع — حدّدهما أو اكتب «لا بيت»` });
    }
  }
  return out;
}

/**
 * رسالةُ `exercise_dose_units_missing` — تسمّي **الحقلَ الذي يرفع المنع وحده** (مراجعةُ التكملة ٢): جرعةُ البيت تتبع جرعةَ الزيارة
 * (`exerciseDosePresence`)، فما دامت الزيارةُ ناقصة لا تُطلب ملاحظةُ البيت — كتابتُها وحدها لا ترفع المنع، وكتابةُ ملاحظة الزيارة ترفع الاثنين.
 * وملاحظةُ البيت تُسمّى حين تكون الزيارةُ محدّدةً والبيتُ ناقصاً وحده (لا يقع بالقاعدة الحاليّة، ويبقى صحيحاً إن تغيّرت).
 */
function unitsMissing(target: string, where: string, center: boolean, home: boolean, hasHome = false): DoseIssue {
  const msg = center
    ? "جرعةُ الزيارة غيرُ محدّدة — اكتب الأرقام (المجموعات · التكرار · الثبات) أو ملاحظةَ الزيارة (المدّة أو المسافة أو ما يُعمل في الزيارة)"
      + (hasHome ? "؛ وجرعةُ المرّة في البيت تتبعها ما لم تُكتب ملاحظةُ البيت" : "")
    : home ? "جرعةُ المرّة في البيت غيرُ محدّدة — اكتب ملاحظةَ البيت (المدّة أو المسافة) أو «لا بيت»" : "";
  return { code: EXERCISE_DOSE_UNITS_MISSING, kind: "blocking", target, reasonAr: `${where}: ${msg} — الورقةُ المطبوعة تُنفَّذ كما هي` };
}

/** يطبّق قراراً على تمرينٍ (المسوّدة أو اللقطة) — الأرقامُ والملاحظةُ والبيت، ونصُّ الجرعة القديم يُمحى (لا يبقى مصدرٌ ثانٍ). */
export function applyExerciseDose<T extends { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
  doseNote: string | null; doseNoteEn: string | null } & StructuredDoseFields>(x: T, d: ExerciseDoseInput): void {
  x.sets = d.sets; x.reps = d.reps; x.holdSeconds = d.holdSeconds; x.restSeconds = d.restSeconds;
  x.doseNote = null; x.doseNoteEn = null;
  x.doseStructured = true; x.visitNote = d.visitNote; x.home = d.home ? { ...d.home } : null;
}

// ══ الصفّ (ترحيل ٢٢٢) ⟷ اللقطة ══════════════════════════════════════════════════════════════════════════════
/** أعمدةُ صفّ تمرين الخطّة من القرار — بلا قرارٍ: `false` والباقي فارغ. */
export function structuredRow(x: StructuredDoseFields): { structured: boolean; visitNote: string | null; timesPerDay: number | null; daysPerWeek: number | null; homeNote: string | null } {
  if (!x.doseStructured) return { structured: false, visitNote: null, timesPerDay: null, daysPerWeek: null, homeNote: null };
  return { structured: true, visitNote: x.visitNote ?? null, timesPerDay: x.home?.timesPerDay ?? null, daysPerWeek: x.home?.daysPerWeek ?? null, homeNote: x.home?.noteAr ?? null };
}
/** القرارُ من الصفّ: قرارٌ بلا شيءٍ للبيت = «لا بيت». */
export function structuredFromRow(r: Record<string, any>): StructuredDoseFields {
  if (r.dose_structured !== true && r.doseStructured !== true) return {};
  const t = r.home_times_per_day ?? r.homeTimesPerDay ?? null, d = r.home_days_per_week ?? r.homeDaysPerWeek ?? null, n = r.home_note ?? r.homeNote ?? null;
  return { doseStructured: true, visitNote: r.visit_note ?? r.visitNote ?? null,
    home: t == null && d == null && !n ? null : { timesPerDay: t == null ? null : Number(t), daysPerWeek: d == null ? null : Number(d), noteAr: n } };
}
