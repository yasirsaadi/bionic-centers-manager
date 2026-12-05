// **الخطّةُ كما يقرؤها الطبيب ويطبعها المعالج** (§4.hy — طلبُ المالك ٢٠٢٦-١٢-٠٢ «مساعدُ قرارٍ سريريّ سريع»). قاعدةٌ صرفة بلا قاعدة بيانات:
//   • `buildPlanView` — الخطّةُ مرتّبةً بمراحلها وتسلسل الجلسة: لكلّ مرحلةٍ هدفُها ونطاقُ جلساتها، وبنودُ المركز بالترتيب (الأجهزةُ ثمّ التمارين)
//     بوضعيتها وأداتها ومستوى المساعدة وجرعتها الدقيقة بوحداتها ومتى تتدرّج أو تُخفَّف أو تتوقّف، وموعدُ إعادة التقييم؛ والبرنامجُ المنزليّ وحده؛
//     والاحتياطاتُ والإحالةُ العاجلة في رأسها. **بلا تقارير النماذج ولا سجلّات البوّابات.** والتعليماتُ المعدَّلة لقيدٍ تحلّ محلَّ تعليمات البطاقة.
//   • `doctorSummary` — خلاصةُ الطبيب في خمس نقاطٍ على الأكثر: التشخيص · أهمُّ ما يدعمه · ما يستدعي الاستبعاد أو ما ينقص · أهمُّ قيود السلامة ·
//     القرارُ التالي — وكلُّ نقطةٍ تقول ما قاسه الطبيب وما استنتجه Bionic AI. حتميّةٌ بلا نموذج: لا تأخيرَ ولا كلفة.
//   • `doseChecks` — اتّساقُ الجرعة مع الهدف وقدرة المريض الموثَّقة (التهيّجُ والألمُ ومستوى المشي): تنبيهاتٌ للطبيب، لا تُطبع للمعالج.
import type { PlanSnapshot } from "./physio_plan_versions";
import { snapLineKey } from "./physio_device_variant"; // §4.is
import { CONSTRAINT_LABELS, timingExemptPhases, type ConstraintCardTexts, type ConstraintFinding, type ConstraintTiming, type ExamConstraint } from "./physio_constraint_gate";

export const REASSESS_DAYS = 28;

export interface PlanViewItem {
  kind: "device" | "exercise"; order: number; nameAr: string; nameEn: string | null;
  /** هدفُ البند في فحص القيود (`exercise:<مرحلة>:<رقم>` · `device:<رمز>`) — لتعليم المخالف في الورقة. */ target: string;
  position: string | null; equipment: string | null; assistance: string | null; steps: string[]; adapted: boolean;
  dose: string; progression: string | null; stopIf: string | null; note: string | null;
}
export interface PlanViewPhase {
  position: number; nameAr: string; sessions: string; goal: string | null; progressWhen: string | null; education: string | null;
  items: PlanViewItem[]; reassessAt: string | null;
  /** §4.ir — أهدافٌ من البروتوكول أُسقطت لهذا المريض بسببها (للطبيب والمعتمِد — لا تدخل ملخّصَ المعالج). */
  droppedGoals: { goalAr: string; reasonAr: string }[];
  /** §4.iq (البند ٠ من المراجعة) — أعفاها من قيدٍ بعد العملية تقديرُ الزمن وحده: لا تُنفَّذ قبل هذا اليوم (`timingExemptPhases`). */
  notBefore?: { date: string; labelsAr: string[] } | null;
}
export interface PlanView {
  draft: boolean; version: number | null; versionAt: string | null; versionBy: string | null;
  titleAr: string; protocolTitle: string | null; mode: PlanSnapshot["mode"];
  dose: { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null; weeks: number | null };
  precautions: string[]; stopRules: string[]; forbidden: string[]; urgentReferral: string[]; constraints: string[];
  /** سليم Q7 (§4.iq) — تنبيهاتُ ما بعد العملية (لا تمنع): الدورانُ الخارجيّ الخفيف بعد المدخل الخلفيّ، والثنيُ بلا تحميل بحسب الجرّاح. */
  cautions: string[];
  measures: { nameAr: string; unitAr: string | null; min: number; max: number; higherIsBetter: boolean }[];
  phases: PlanViewPhase[]; home: { text: string | null; exercises: { nameAr: string; dose: string }[] };
  reassessAt: string | null;
}

const lines = (t: string | null | undefined): string[] =>
  String(t ?? "").split(/\n+/).map((l) => l.replace(/^\s*(?:[0-9٠-٩]+[.)\-–]|[•\-–*])\s*/, "").trim()).filter(Boolean);
const ar = (n: number | null | undefined) => (n == null ? "" : String(n));
/** الجرعةُ الدقيقة بوحداتها — جرعةُ البند ثمّ جرعةُ البطاقة. */
export function doseText(x: { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null; doseNote: string | null },
  card?: { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null; perSide?: boolean; doseNote: string | null } | null): string {
  const sets = x.sets ?? card?.sets ?? null, reps = x.reps ?? card?.reps ?? null, hold = x.holdSeconds ?? card?.holdSeconds ?? null, rest = x.restSeconds ?? card?.restSeconds ?? null;
  const side = card?.perSide ? " لكلّ جانب" : "";
  const bits = [
    sets && reps ? `${ar(sets)} مجموعات × ${ar(reps)} تكرار${side}` : sets ? `${ar(sets)} مجموعات` : reps ? `${ar(reps)} تكرار${side}` : null,
    hold ? `ثبات ${ar(hold)} ثانية` : null, rest ? `راحة ${ar(rest)} ثانية` : null, x.doseNote ?? card?.doseNote ?? null,
  ].filter(Boolean);
  return bits.join(" · ") || "حسب البطاقة";
}
const addDays = (iso: string, days: number): string => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export interface PlanViewInput {
  snapshot: PlanSnapshot; draft: boolean; version: number | null; versionAt: string | null; versionBy: string | null; protocolTitle: string | null;
  cards: ReadonlyMap<number, ConstraintCardTexts & { homeSuitable?: boolean }>; constraints: readonly ExamConstraint[];
  /** يومُ بدء العدّ لإعادة التقييم: يومُ الاعتماد، أو اليومُ للمسوّدة. */ startDay: string;
  urgentReferral: readonly string[];
  /** سليم Q7 — تنبيهاتُ ما بعد العملية (`protocolDefaultConstraintsForCode(...).cautions`). */ cautions?: readonly string[];
  /** §4.iq — توقيتُ القيود ذات النهاية (`ConstraintTiming`)؛ وإلّا من يوم البدء. */ constraintTiming?: ConstraintTiming;
}

/** قاعدةُ التوقّف للبند: ما في اللقطة إن حملت الحقلَ (ولو `null`)، وإلّا البطاقةُ الحيّة. */
export function snapStopIf(card: unknown, live: string | null): string | null {
  if (card && typeof card === "object" && Object.prototype.hasOwnProperty.call(card, "stopIf")) {
    const v = (card as { stopIf?: unknown }).stopIf;
    return typeof v === "string" ? v : null;
  }
  return live;
}

/** **الخطّةُ مرتّبةً للمعالج** — من اللقطة نفسِها التي تُعتمد أو اعتُمدت. */
export function buildPlanView(i: PlanViewInput): PlanView {
  const s = i.snapshot;
  const weeks = s.totalSessions && s.sessionsPerWeek ? Math.ceil(s.totalSessions / s.sessionsPerWeek) : null;
  const perWeek = s.sessionsPerWeek && s.sessionsPerWeek > 0 ? s.sessionsPerWeek : null;
  //  إعادةُ التقييم: كلَّ ٢٨ يوماً (`REASSESS_EVERY_DAYS`)، وفي آخر كلّ مرحلة بعدد أسابيعها حين يُعرف العدد في الأسبوع.
  const phaseEndDay = (to: number | null) => (to && perWeek ? addDays(i.startDay, Math.ceil((to / perWeek) * 7)) : null);
  const devices: PlanViewItem[] = s.devices.map((d, k) => ({
    kind: "device", order: k + 1, target: `device:${snapLineKey(d)}`, nameAr: d.nameAr, nameEn: d.nameEn ?? null, position: null, equipment: null, assistance: null,
    steps: lines(d.parameters), adapted: false,
    dose: [d.minutes ? `${ar(d.minutes)} دقيقة` : null, d.everyDays ? `كلّ ${ar(d.everyDays)} ${d.everyDays === 1 ? "يوم" : "أيّام"}${d.times ? ` × ${ar(d.times)} مرّات` : ""}` : "كلّ جلسة",
      d.use === "adjunct" ? "مساعد" : "أساسيّ"].filter(Boolean).join(" · "),
    progression: null, stopIf: null, note: d.note ?? null,
  }));
  const notBefore = new Map(timingExemptPhases(s, i.constraints, i.cards, i.constraintTiming ?? { startDay: i.startDay }).map((x) => [x.position, x]));
  const phases: PlanViewPhase[] = s.phases.slice().sort((a, b) => a.position - b.position).map((ph) => {
    const ex: PlanViewItem[] = ph.exercises.map((x, k) => {
      const c = i.cards.get(x.exerciseId) ?? null;
      const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
      return {
        kind: "exercise", order: devices.length + k + 1, target: `exercise:${ph.position}:${x.exerciseId}`, nameAr: x.nameAr, nameEn: x.nameEn ?? null,
        position: adapted ? null : (c?.startPosition ?? null), equipment: c?.equipment ?? null,
        //  مستوى المساعدة: الأسهلُ من البطاقة (يخفَّف إليه)، والأصعبُ للتدرّج.
        assistance: adapted ? null : (c?.easier ?? null),
        steps: adapted ? lines(x.adaptedAr) : lines(x.card?.steps ?? c?.steps),
        adapted, dose: doseText(x, x.card?.dose ?? null), progression: adapted ? null : (c?.harder ?? null),
        //  قاعدةُ التوقّف من لقطة النسخة — تعديلُ البطاقة في المكتبة بعد الاعتماد لا يغيّر ورقةً معتمَدة، **ولا الفارغةَ فيها** (`null` محفوظٌ عمداً)؛
        //  والبطاقةُ الحيّة للّقطة القديمة التي لا تحمل الحقلَ أصلاً (مراجعةُ Codex على #857).
        stopIf: snapStopIf(x.card, c?.stopIf ?? null), note: x.note ?? null,
      };
    });
    return {
      position: ph.position, nameAr: ph.nameAr,
      sessions: ph.sessionFrom && ph.sessionTo ? `الجلسات ${ar(ph.sessionFrom)}–${ar(ph.sessionTo)}` : ph.timeframe ?? "",
      goal: ph.goals, progressWhen: ph.progressCriteria, education: ph.education,
      items: [...devices, ...ex], reassessAt: phaseEndDay(ph.sessionTo),
      droppedGoals: (s.droppedGoals ?? []).filter((g) => g.phase === ph.position).map((g) => ({ goalAr: g.goalAr, reasonAr: g.reasonAr })),
      notBefore: notBefore.has(ph.position) ? { date: notBefore.get(ph.position)!.notBefore, labelsAr: notBefore.get(ph.position)!.labelsAr } : null,
    };
  });
  const homeEx = s.phases.flatMap((ph) => ph.exercises).filter((x) => i.cards.get(x.exerciseId)?.homeSuitable)
    .map((x) => ({ nameAr: x.nameAr, dose: doseText(x, x.card?.dose ?? null) }));
  return {
    draft: i.draft, version: i.version, versionAt: i.versionAt, versionBy: i.versionBy, titleAr: s.titleAr, protocolTitle: i.protocolTitle, mode: s.mode,
    dose: { totalSessions: s.totalSessions, sessionsPerWeek: s.sessionsPerWeek, sessionMinutes: s.sessionMinutes, weeks },
    precautions: lines(s.texts.precautionsAr), stopRules: lines(s.texts.stopRulesAr),
    forbidden: s.forbidden.map((f) => `${f.nameAr}: ${f.reasonAr}`), urgentReferral: i.urgentReferral.slice(),
    //  §4.iq (Q7) — القيدُ الافتراضيّ بعد العملية بنهايته في نصّه («— حتى 2026-12-08 (أسبوعٌ من تاريخ العملية)»)، ومرّةً لكلّ نصّ.
    constraints: Array.from(new Set(i.constraints.map((c) => c.labelAr))), cautions: (i.cautions ?? []).slice(),
    measures: (s.measures ?? []).map((m) => ({ nameAr: m.nameAr, unitAr: m.unitAr, min: m.min, max: m.max, higherIsBetter: m.higherIsBetter })),
    phases, home: { text: s.texts.homeProgramAr, exercises: homeEx }, reassessAt: addDays(i.startDay, REASSESS_DAYS),
  };
}

// ══ اتّساقُ الجرعة ═══════════════════════════════════════════════════════════════════════════════════════
export interface DoseCheck { severity: "warning" | "info"; textAr: string }
/** **اتّساقُ الجرعة مع قدرة المريض الموثَّقة** — التهيّجُ العالي والألمُ الشديد ومستوى المشي المنخفض ضدّ جرعاتٍ عالية أو وقوف. */
export function doseChecks(s: PlanSnapshot, exam: { irritability?: string | null; painNow?: number | null; painWorstWeek?: number | null; fac?: string | number | null }): DoseCheck[] {
  const out: DoseCheck[] = [];
  const first = s.phases.slice().sort((a, b) => a.position - b.position)[0];
  const heavy = (first?.exercises ?? []).filter((x) => (x.sets ?? x.card?.dose?.sets ?? 0) >= 4 || (x.reps ?? x.card?.dose?.reps ?? 0) >= 20);
  //  §4.iv — التهيّجُ «غير معروف» يُعامَل بالأسوأ (عالٍ) هنا كما في الأجهزة (`SHEET_UNKNOWN_WORST`) — لا يُعدّ منخفضاً بصمت.
  const irrUnknown = exam.irritability === "unknown" || exam.irritability === "__unknown__";
  if ((exam.irritability === "high" || irrUnknown) && heavy.length) {
    out.push({ severity: "warning", textAr: `${irrUnknown ? "التهيّجُ «غير معروف» في المعاينة (يُعامَل كالعالي)" : "التهيّجُ «عالٍ» في المعاينة"}، وفي المرحلة الأولى جرعةٌ عالية (${heavy.map((x) => x.nameAr).join("، ")}) — خفّفها أو أكّد أنّها مقصودة` });
  }
  if ((exam.painWorstWeek ?? exam.painNow ?? 0) >= 8 && (s.sessionMinutes ?? 0) > 60) {
    out.push({ severity: "warning", textAr: "الألمُ 8 من 10 فأكثر والجلسةُ أطولُ من ستّين دقيقة — راجِع مدّتها" });
  }
  const fac = typeof exam.fac === "string" ? Number(exam.fac.replace(/\D/g, "")) : exam.fac ?? null;
  if (fac != null && Number.isFinite(fac) && fac <= 2) {
    const standing = s.phases.flatMap((p) => p.exercises).filter((x) => /(واقف|وقوف|stand|squat|walk|مشي)/i.test(`${x.nameAr} ${x.nameEn} ${x.card?.steps ?? ""}`));
    if (standing.length) out.push({ severity: "warning", textAr: `مستوى المشي (FAC ${fac}) منخفض، وفي الخطّة تمارينُ وقوفٍ أو مشي (${standing.slice(0, 4).map((x) => x.nameAr).join("، ")}) — بمساعدةٍ مباشرة أو استبدال` });
  }
  if (!s.phases.some((p) => p.goals && p.goals.trim())) out.push({ severity: "info", textAr: "لا هدفَ مكتوبٌ للمراحل — أضِف هدفاً قابلاً للقياس" });
  return out;
}

// ══ خلاصةُ الطبيب ═══════════════════════════════════════════════════════════════════════════════════════
export type SummarySource = "doctor" | "agent" | "system";
export interface SummaryPart { textAr: string; source: SummarySource; sourceAr: string }
/** نقطةٌ بمصدرها، و`also` جزءٌ ثانٍ بمصدرٍ مختلف في النقطة نفسِها (المسارُ الذي اختاره Bionic AI بجانب تشخيص الطبيب) — لا يُنسب ما استنتجه النموذجُ إلى الطبيب. */
export interface SummaryPoint { key: "diagnosis" | "support" | "missing" | "safety" | "next"; titleAr: string; textAr: string; source: SummarySource; sourceAr: string; also?: SummaryPart }
export const SOURCE_AR: Record<SummarySource, string> = { doctor: "قاسه الطبيب", agent: "استنتجه Bionic AI", system: "من قواعد التطبيق" };

export interface SummaryInput {
  diagnosis: string | null; chiefComplaint: string | null;
  /** التشخيصُ كما اختاره الطبيبُ في خانات المعاينة (الحالةُ والمرحلةُ والعملية) — يُقدَّم على النصّ الحرّ. */ diagnosisStructured?: string | null;
  measured: { labelAr: string; value: string }[];
  protocolTitle: string | null; mode: PlanSnapshot["mode"] | null; agentAssumptions: readonly string[];
  missing: readonly string[]; redFlags: readonly { questionAr: string; actionAr: string }[];
  constraints: readonly ExamConstraint[]; forbidden: readonly string[]; findings: readonly ConstraintFinding[];
  questionsPending: number; doseChecks: readonly DoseCheck[]; hasPlan: boolean;
}
const clip = (t: string, n = 220) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
/** **نصٌّ قصيرٌ كاملٌ أو لا شيء** — الجملةُ الأولى إن قصرت؛ لا يُقطع نصُّ الطبيب في وسطه بعلامة حذف (ملاحظةُ المالك على المقترح ١٣). */
export function shortWhole(t: string | null | undefined, max = 110): string | null {
  const s = (t ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length <= max) return s;
  const first = s.split(/(?<=[.!؟?؛\n])\s|[\n]/)[0]?.replace(/[.؛]$/, "").trim() ?? "";
  return first && first.length <= max ? first : null;
}
const hasLatin = (t: string) => /[A-Za-z]{3,}/.test(t);
/** «بندٌ واحد · بندان · ٣ بنود · ١١ بنداً» — العددُ مع معدوده. */
const items = (n: number) => (n === 1 ? "بنداً واحداً" : n === 2 ? "بندين" : n <= 10 ? `${n} بنود` : `${n} بنداً`);

/** **خمسُ نقاطٍ على الأكثر**، وكلٌّ بمصدره — بلا تقارير النماذج. */
export function doctorSummary(i: SummaryInput): SummaryPoint[] {
  const pts: SummaryPoint[] = [];
  const pt = (key: SummaryPoint["key"], titleAr: string, textAr: string, source: SummarySource, also?: { textAr: string; source: SummarySource }) => pts.push({
    key, titleAr, textAr: clip(textAr), source, sourceAr: SOURCE_AR[source], ...(also ? { also: { textAr: clip(also.textAr, 160), source: also.source, sourceAr: SOURCE_AR[also.source] } } : {}) });
  //  ١. التشخيص — **ما وثّقه الطبيب**: الحالةُ المختارة في خانات المعاينة أوّلاً (قصيرةٌ ومفهومة)، ثمّ نصُّه الحرّ إن كان قصيراً كاملاً أو جملتُه الأولى —
  //  لا مطلعُ الشكوى مقطوعاً. والبروتوكولُ الذي اختاره Bionic AI جزءٌ ثانٍ بمصدره، لا تحت «قاسه الطبيب».
  const pathway = i.protocolTitle ? `المسارُ المقترح: ${i.protocolTitle}` : i.mode === "out_of_library" ? "المسارُ المقترح خارج المكتبة" : null;
  const dx = (i.diagnosisStructured ?? "").trim() || shortWhole(i.diagnosis) || shortWhole(i.chiefComplaint);
  if (dx) pt("diagnosis", "التشخيص", dx, "doctor", pathway ? { textAr: pathway, source: "agent" } : undefined);
  else if (i.diagnosis || i.chiefComplaint) pt("diagnosis", "التشخيص", "مكتوبٌ نصّاً طويلاً في المعاينة — اقرأه هناك", "doctor", pathway ? { textAr: pathway, source: "agent" } : undefined);
  else pt("diagnosis", "التشخيص", "لا تشخيصَ موثّقاً في المعاينة", "system", pathway ? { textAr: pathway, source: "agent" } : undefined);
  //  ٢. أهمُّ النتائج الداعمة — ما قاسه الطبيب وحده.
  if (i.measured.length) pt("support", "أهمُّ ما يدعمه من المعاينة", i.measured.slice(0, 5).map((m) => `${m.labelAr}: ${m.value}`).join(" · "), "doctor");
  //  ٣. ما يستدعي الاستبعاد أو ما ينقص — **بالعربية وحدها وبلا نسخ**: افتراضاتُ Bionic AI مكتوبةٌ بالإنكليزية في الخطّة، فتُذكر بعددها والعربيةُ منها وحدها
  //  (ملاحظةُ المالك على المقترح ١٣)، والنقصُ يُقال مباشرةً — ولا يُسكت عنه حين لا نقص.
  const arAssumptions = i.agentAssumptions.filter((a) => a && !hasLatin(a)).slice(0, 1);
  const enAssumptions = i.agentAssumptions.length - arAssumptions.length;
  const miss = [
    ...i.redFlags.map((r) => `علامةُ خطر: ${r.questionAr.replace(/؟$/, "").slice(0, 60)} ⟵ ${r.actionAr.split(/[،,.]/)[0].slice(0, 60)}`),
    ...(i.missing.length ? [`ناقصٌ في المعاينة: ${i.missing.slice(0, 4).join("، ")}${i.missing.length > 4 ? ` وغيرُها (${i.missing.length})` : ""}`] : []),
    ...(i.questionsPending ? [`${i.questionsPending} سؤالٌ من Bionic AI ينتظر جوابك`] : []),
    ...arAssumptions.map((a) => `افترض Bionic AI: ${clip(a, 90)}`),
    ...(enAssumptions > 0 ? [`بنى Bionic AI الخطّةَ على ${enAssumptions} ${enAssumptions === 1 ? "افتراضٍ" : "افتراضات"} لم تؤكّدها المعاينة — تفاصيلُها في الاقتراح`] : []),
  ];
  if (miss.length) pt("missing", "ما يستدعي الاستبعاد أو ما ينقص", miss.join(" · "), i.redFlags.length || i.missing.length ? "doctor" : "agent");
  else pt("missing", "ما يستدعي الاستبعاد أو ما ينقص", "لا علامةَ خطر ولا نقصَ في المعاينة", "system");
  //  ٤. أهمُّ قيود السلامة.
  //  §4.iq — القيدُ الرقميّ بحدّه («لا ثنيَ للركبة فوق 90°») لا باسمه العامّ.
  //  سليم Q7 — والقيدُ الافتراضيّ بعد العملية بنصّه ونهايته.
  const safety = [...Array.from(new Set(i.constraints.map((c) => (c.limitDeg != null || c.source === "protocol_default" ? c.labelAr : CONSTRAINT_LABELS[c.key] ?? c.labelAr)))),
    ...i.forbidden.slice(0, 3)];
  if (safety.length) pt("safety", "أهمُّ قيود السلامة", safety.join(" · "), i.constraints.some((c) => c.source === "exam_field" || c.source === "exam_text") ? "doctor" : "system");
  //  ٥. القرارُ التالي.
  const violations = i.findings.filter((f) => f.kind === "violation").length, unverified = i.findings.filter((f) => f.kind === "unverified").length;
  const next = i.redFlags.some(Boolean) ? "أحِل المريضَ بحسب علامة الخطر أوّلاً — الخطّةُ لا تُنفَّذ قبل قرارها"
    : i.questionsPending ? "أجب أسئلةَ Bionic AI في الاستمارة (جولةٌ واحدة) ليكمل الخطّة"
    : violations ? `صحّح ${items(violations)} ${violations === 1 ? "يخالف" : "تخالف"} قيودَ المعاينة في «قيود المعاينة»`
    : unverified ? `راجِع ${items(unverified)} لم يُتحقَّق من توافقها مع القيود`
    : i.doseChecks.some((d) => d.severity === "warning") ? "راجِع تنبيهاتِ الجرعة ثمّ اعتمد أو عدّل"
    : i.hasPlan ? "راجِع الخطّةَ كاملةً واطبع المسوّدة إن شئت، ثمّ وقّع واعتمد" : "اطلب خطّةً من Bionic AI أو اكتبها يدوياً";
  pt("next", "القرارُ التالي", next, "system");
  return pts.slice(0, 5);
}

// ══ ورقةُ التنفيذ المختصرة (§4.ia — توجيهُ المالك ٢٠٢٦-١٢-٠٢) ═══════════════════════════════════════════════
//   أربعةُ أقسامٍ بالترتيب يقرؤها الطبيبُ والمعالجُ فوراً: التشخيصُ وما يمنع البدء · جدولُ الأجهزة بجرعتها الفردية المنفَّذة · جدولُ التمارين بصورها ·
//   توصياتٌ قصيرة للمريض. كلُّ رقمٍ فيها من الجدول الفعليّ (`planSchedule`) — المصدرُ نفسُه للشاشة والطباعة وملخّص التجربة.
import { blockingScheduleIssues, deviceAlternates, deviceCountAr, deviceFrequencyAr, planSchedule, sessionsText, type PlanSchedule } from "./physio_plan_schedule";
import { DEVICE_REQUIRED_SETTINGS } from "./physio_device_settings";
import { deviceSessionsFrom } from "./physio_quick_edit";
import { DEVICE_PARAM_FIELDS, DEVICE_PARAM_LABELS } from "./physio_exercises";
import { EXERCISE_DEVICE_CODE, SHOCKWAVE_DEVICE_CODE, isOffOnShockwaveDay } from "./physio_plans";
import { btlModelById, unitAr } from "./btl_devices";
import { exerciseDoseIssues, exerciseDosePresence, homeDoseAr, splitDoseNote } from "./physio_exercise_dose";

export interface ExecDeviceRow {
  deviceCode: string; target: string; nameAr: string;
  /** أيّامُ الاستخدام أو التباعد — من الجدول الفعليّ. */ frequency: string;
  /** عددُ مرّاته في الخطّة كلِّها (ومعه ما بعد الزيارات). */ count: string;
  minutes: number | null;
  /** الشدّةُ وطريقةُ الضبط بأسمائها ووحداتها (بلا الدقائق ولا عدد الجلسات — لهما عمودان) — `intensity` نصُّها المجموع للنسخ والاختبار. */
  intensityItems: IntensityItem[]; intensity: string | null;
  /** §4.ir — تقاعد (قرارُ سليم ٢: الجهازُ يعمل ببرنامجه الداخليّ): فارغٌ و`false` دائماً — يبقيان لقارئٍ قديم. */ intensityNeeds: string[]; intensityMissing: boolean;
  /** §4.ir — ما لم يُكتب يختاره البرنامجُ الداخليّ للجهاز. */ internalProgram: boolean; stop: string | null;
  /** بديلان يتناوبان — «أحدهما فقط» في الزيارة. */ alternates: string[];
}
export interface IntensityItem { key: string; labelAr: string; value: string; unit: string; ltr: boolean }
export interface ExecImage { key: string; url: string; credit: string | null }
export interface ExecExerciseRow {
  target: string; group: "center" | "home"; phase: number | null; nameAr: string; image: ExecImage | null; imageMissing: boolean;
  /** جرعةُ الزيارة في المركز (مجموعاتٌ وتكرارٌ وثباتٌ وراحة) — أو جرعةُ المرّة الواحدة في البيت؛ **ولا تكرارَ يوميّاً فيها**. */ dose: string;
  when: string; adapted: boolean; steps: string[]; stopIf: string | null;
  /** كلُّ بنود الخطّة التي جُمعت في هذا الصفّ (المراحلُ بالجرعة والمكان والتوقّف نفسِها) — لعلامات القيود. */ targets: string[]; phases: number[];
  /** ما يحتاج تحديداً قبل التنفيذ — لا يُملأ من عند الشيفرة. */ needs: string[];
}
export interface ExecSheet {
  diagnosis: { line: string | null; blockers: string[] };
  devices: ExecDeviceRow[]; noDevices: boolean;
  exercises: ExecExerciseRow[]; missingImages: number;
  /** البرنامجُ المنزليّ للخطّة كما كُتب — مرّةً تحت عنوان «في البيت». */ homeProgram: string | null;
  tips: string[];
  schedule: PlanSchedule; sessionLines: string[];
}
export interface ExecSheetInput {
  snapshot: PlanSnapshot; cards: PlanViewInput["cards"]; diagnosisLine: string | null; extraBlockers?: readonly string[];
  findings: readonly { target: string; kind: string; itemLabelAr: string }[];
  /** §4.ib — مسوّدةٌ/اقتراح: الجرعةُ المختلطة بلا قرارٍ منظّم «لا يبدأ التنفيذ» (القاعدةُ التي تحجب الاعتماد). والمعتمَدةُ القديمة تُقرأ كما كانت. */
  draft?: boolean;
  /** رابطُ صورة البطاقة من رمزها — `null` إن لم يكن ملفُّها في المكتبة. */ imageUrl: (key: string) => ExecImage | null;
}

/** القيمةُ بلا حرفٍ عربيّ («CAP → RES» · «20–40 %» · «0.35 mJ/mm²») تُعزل باتّجاهها داخل السطر العربيّ فلا ينقلب ترتيبُها. */
const ARABIC_LETTER = /[\u0621-\u064A]/;
export const ltrIsolate = (t: string): string => (ARABIC_LETTER.test(t) ? t : `\u2066${t}\u2069`);
/** مفتاحُ الموديل (BTL) بمفتاح خانة البروتوكول — لتُستبدل القيمةُ الفردية بالمرجعية لا أن تُكرَّر. */
const BTL_KEY_ALIAS: Record<string, string> = { shocks: "impulses", energy_flux_mj_mm2: "energymj", pressure_bar: "pressurebar", frequency_hz: "frequencyhz" };
const canon = (k: string) => BTL_KEY_ALIAS[k] ?? k.replace(/_/g, "").toLowerCase();
/** ما له عمودُه: الدقائقُ في «دقائق»، وعددُ الجلسات وتباعدُها في «الأيام أو الفاصل». */
const NOT_INTENSITY = new Set(["durationmin", "sessions"]);
/** قيمةٌ رقميةٌ صرفة: رقمٌ أو مدى أو حدّ («20–40» · «≤ 30» · «1.5») — لا حروفَ فيها. */
/** §4.ir — قرارُ سليم ٢: **أجهزةُ المركز تعمل ببرامجها الداخلية وتختار إعداداتِها تلقائياً** — ما لم يُكتب لا يُطلب ولا يُخترع. */
export const DEVICE_INTERNAL_PROGRAM_AR = "البرنامج الداخليّ للجهاز (يختار الإعدادات تلقائياً)";
export const DEVICE_INTERNAL_PROGRAM_REST_AR = "والباقي من البرنامج الداخليّ للجهاز";
const PLAIN_NUMERIC = /^[\s\d٠-٩.,\u066B\u066C+\-–—~/×x≤≥<>]*[\d٠-٩][\s\d٠-٩.,\u066B\u066C+\-–—~/×x≤≥<>]*$/;

/**
 * **الشدّةُ وطريقةُ ضبطها بأسمائها ووحداتها** (تحقّقُ المالك على النسخة المنشورة ٢٠٢٦-١٢-٠٢): كانت القيمُ تُطبع بلا أسمائها
 * («CAP → RES · 20–40 · 10–15» — النمطُ والقدرةُ والدقائق)، وقيمةُ الموديل تُسقط إعداداتِ البروتوكول كلَّها (فبقي «عدد النبضات» وحده
 * للموجات). صارت: خاناتُ البروتوكول المعتمدة في الخطّة باسم كلٍّ ووحدتِه، وقيمةُ الموديل الفردية تحلّ محلَّ نظيرتها وحدها، والدقائقُ
 * وعددُ الجلسات خارجها. **وما لم يُكتب يختاره البرنامجُ الداخليّ للجهاز** (§4.ir — قرارُ سليم ٢، وكان «تحتاج ضبطاً قبل التنفيذ») —
 * لا رقمَ ولا وحدةَ تُفترض. و`needs`/`missing` فارغان دائماً (لقارئٍ قديم).
 */
export function intensityOf(d: PlanSnapshot["devices"][number]): { items: IntensityItem[]; text: string | null; needs: string[]; missing: boolean; internalProgram: boolean } {
  const items: IntensityItem[] = [];
  const put = (it: IntensityItem) => { const k = canon(it.key); const at = items.findIndex((x) => canon(x.key) === k); if (at >= 0) items[at] = it; else items.push(it); };
  const proto = (d.protocolParams ?? {}) as Record<string, unknown>;
  const order = (DEVICE_PARAM_FIELDS[d.deviceCode] ?? []) as string[];
  const keys = [...order.filter((k) => k in proto), ...Object.keys(proto).filter((k) => !order.includes(k))];
  for (const k of keys) {
    const v = String(proto[k] ?? "").trim();
    if (!v || NOT_INTENSITY.has(canon(k))) continue;
    const l = (DEVICE_PARAM_LABELS as Record<string, { ar: string; unit: string }>)[k];
    //  مراجعةُ Codex على #866: الوحدةُ للقيمة الرقمية الصرفة (رقمٌ أو مدى) وحدها — نصٌّ شارحٌ فيه رقمٌ بوحدةٍ أخرى
    //  («Low (trial: 640 kHz pulsed, 30 V)») يُطبع كما كُتب بلا وحدة الخانة.
    const unit = l?.unit && PLAIN_NUMERIC.test(v) && !v.includes(l.unit) ? l.unit : "";
    //  مفتاحٌ خارج القائمة لا يُطبع رمزُه الإنكليزيّ للقارئ — «إعداد» بالعربية، والقيمةُ كما كُتبت.
    put({ key: k, labelAr: l?.ar ?? "إعداد", value: v, unit, ltr: !ARABIC_LETTER.test(v) });
  }
  const model = d.btl ? btlModelById(d.btl.modelId) : null;
  for (const f of d.btl?.fallback ?? []) {
    if (NOT_INTENSITY.has(canon(f.key))) continue;
    const v = String(f.value ?? "").trim();
    if (!v) continue;
    put({ key: f.key, labelAr: f.labelAr ?? model?.params.find((p) => p.key === f.key)?.labelAr
      ?? Object.entries(DEVICE_PARAM_LABELS).find(([k]) => canon(k) === canon(f.key))?.[1].ar ?? "إعداد", value: v, unit: unitAr(f.unit) ?? "", ltr: !ARABIC_LETTER.test(`${v}${unitAr(f.unit) ?? ""}`) });
  }
  if (d.btl?.program) items.unshift({ key: "program", labelAr: "البرنامج", value: d.btl.program, unit: "", ltr: !ARABIC_LETTER.test(d.btl.program) });
  //  اللازمُ بقاعدة الجهاز: الموديلُ المختار يحدّد نوعَ الموجات (شعاعيّ/مركّز)، وكلُّ قاعدةٍ تُستوفى بأيٍّ من مفاتيحها.
  const have = new Set(items.map((x) => canon(x.key)));
  if (model) have.add("mode");
  const unset = (DEVICE_REQUIRED_SETTINGS[d.deviceCode] ?? []).some((r) => !r.keys.some((k) => have.has(canon(k))));
  const internalProgram = unset || (!items.length && (model?.params.length ?? 0) > 0);
  const written = items.map((x) => `${x.labelAr}: ${x.ltr ? ltrIsolate(`${x.value}${x.unit ? ` ${x.unit}` : ""}`) : `${x.value}${x.unit ? ` ${x.unit}` : ""}`}`).join(" · ");
  const text = items.length ? (internalProgram ? `${written} · ${DEVICE_INTERNAL_PROGRAM_REST_AR}` : written) : internalProgram ? DEVICE_INTERNAL_PROGRAM_AR : null;
  return { items, text, needs: [], missing: false, internalProgram };
}

//  قسمةُ نصّ الجرعة القديم بمكانه انتقلت إلى `physio_exercise_dose.ts` (مصدرٌ واحد للعرض والفحص) — ويُعاد تصديرُها هنا.
export { splitDoseNote } from "./physio_exercise_dose";
type DoseSrc = { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null; doseNote: string | null };
/** جرعةُ المرّة الواحدة (المجموعاتُ والتكرارُ والثباتُ والراحة وما في الملاحظة ممّا ليس تكراراً ولا مكاناً) — وجملُ المركز والبيت
 *  والتكرارِ بلا مكان منفصلةً. */
export function splitDose(x: DoseSrc, card?: (DoseSrc & { perSide?: boolean }) | null): { units: string; center: string[]; home: string[]; frequency: string[] } {
  const sets = x.sets ?? card?.sets ?? null, reps = x.reps ?? card?.reps ?? null, hold = x.holdSeconds ?? card?.holdSeconds ?? null, rest = x.restSeconds ?? card?.restSeconds ?? null;
  const side = card?.perSide ? " لكلّ جانب" : "";
  const note = splitDoseNote(x.doseNote ?? card?.doseNote ?? null);
  const bits = [
    sets && reps ? `${ar(sets)} مجموعات × ${ar(reps)} تكرار${side}` : sets ? `${ar(sets)} مجموعات` : reps ? `${ar(reps)} تكرار${side}` : null,
    hold ? `ثبات ${ar(hold)} ثانية` : null, rest ? `راحة ${ar(rest)} ثانية` : null, ...note.visit,
  ].filter(Boolean) as string[];
  return { units: bits.join(" · "), center: note.center, home: note.home, frequency: note.frequency };
}

export function buildExecSheet(i: ExecSheetInput): ExecSheet {
  const s = i.snapshot;
  const sch = planSchedule(s);
  const hasShock = s.devices.some((d) => d.deviceCode === SHOCKWAVE_DEVICE_CODE);
  const devices: ExecDeviceRow[] = s.devices.filter((d) => d.deviceCode !== EXERCISE_DEVICE_CODE).map((d) => {
    const count = deviceCountAr(snapLineKey(d), sch); // §4.is — بالسطر
    const it = intensityOf(d);
    const stop = d.deviceCode === SHOCKWAVE_DEVICE_CODE ? "لا جهازَ حراريّ ولا أمواجَ فوق صوتية في يومها"
      : hasShock && isOffOnShockwaveDay(d.deviceCode) ? "لا يُعطى يومَ الموجات الصادمة" : null;
    return { deviceCode: d.deviceCode, target: `device:${snapLineKey(d)}`, nameAr: d.nameAr, frequency: deviceFrequencyAr(snapLineKey(d), sch, { after: false }), count,
      minutes: d.minutes, intensityItems: it.items, intensity: it.text, intensityNeeds: it.needs, intensityMissing: it.missing, internalProgram: it.internalProgram, stop,
      alternates: deviceAlternates(snapLineKey(d), sch) };
  });
  //  التمارين: في المركز بمراحلها، ثمّ ما يصلح للبيت مرّةً واحدة — بصورة البطاقة المعتمدة أو نقصِها صراحةً.
  const imageOf = (x: PlanSnapshot["phases"][number]["exercises"][number]): ExecImage | null => {
    for (const im of (x.card?.images ?? []) as any[]) { const k = typeof im?.key === "string" ? im.key : null; const r = k ? i.imageUrl(k) : null; if (r) return r; }
    return null;
  };
  const exRows: ExecExerciseRow[] = [];
  const homeProgram = (s.texts.homeProgramAr ?? "").trim() || null;
  const phases = s.phases.slice().sort((a, b) => a.position - b.position);
  const rangeOf = (ph: (typeof phases)[number]) => (ph.sessionFrom && ph.sessionTo ? [ph.sessionFrom, ph.sessionTo] as const : null);
  //  **في المركز: جرعةُ الزيارة وحدها** (تحقّقُ المالك ٢٠٢٦-١٢-٠٢ — «مرّتان يومياً» كانت تُطبع جرعةً بجانب «في المركز ٥ مرّات في
  //  الأسبوع»). والتكرارُ اليوميّ من البطاقة لا يُنقل إلى الزيارة: يذهب إلى صفّ البيت إن صلح التمرينُ للبيت، وإلّا «يحتاج تحديداً».
  //  والمراحلُ التي يتطابق فيها التمرينُ جرعةً ومكاناً وتوقّفاً وتعليماتٍ تُجمع صفّاً واحداً، وما اختلف يبقى صفّاً مستقلّاً.
  type Acc = ExecExerciseRow & { _key: string; _ranges: (readonly [number, number])[] };
  const center: Acc[] = [];
  for (const ph of phases) {
    for (const x of ph.exercises) {
      const c = i.cards.get(x.exerciseId) ?? null;
      const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
      const image = adapted ? null : imageOf(x);
      const needs: string[] = [];
      let visitDose: string;
      if (x.doseStructured) {
        //  §4.ib — القرارُ المنظّم: أرقامُ الزيارة وملاحظتُها وحدهما — لا نصَّ يُقسم ولا تكرارَ بطاقةٍ يُنقل.
        const units = splitDose({ ...x, doseNote: null }, x.card?.dose ? { ...x.card.dose, doseNote: null } : null).units;
        visitDose = [units, x.visitNote?.trim() || null].filter(Boolean).join(" · ");
        //  §4.ib التكملة ٢ — ملاحظةُ الزيارة («٢٠–٣٠ دقيقة» للمشي) جرعةٌ بقاعدة البوّابة نفسِها (`exerciseDosePresence`).
        if (!exerciseDosePresence(x).center) needs.push("جرعةُ الزيارة تحتاج تحديداً قبل التنفيذ");
      } else {
        const d = splitDose(x, x.card?.dose ?? null);
        visitDose = [d.units, ...d.center].filter(Boolean).join(" · ");
        if (!exerciseDosePresence(x).center) needs.push("جرعةُ الزيارة تحتاج تحديداً قبل التنفيذ");
        const outside = [...d.frequency, ...(c?.homeSuitable ? [] : d.home)];
        if (outside.length && !c?.homeSuitable) needs.push(`«${outside.join("، ")}» تكرارٌ خارج الزيارة وليس جرعتَها — يحتاج تحديداً قبل التنفيذ`);
      }
      const stopIf = snapStopIf(x.card, c?.stopIf ?? null);
      const steps = adapted ? lines(x.adaptedAr) : [];
      const key = [x.exerciseId, visitDose, stopIf ?? "", steps.join("|"), image?.key ?? "", needs.join("|")].join("¦");
      const target = `exercise:${ph.position}:${x.exerciseId}`;
      const prev = center.find((r) => r._key === key);
      if (prev) { prev.targets.push(target); prev.phases.push(ph.position); const r = rangeOf(ph); if (r) prev._ranges.push(r); continue; }
      const r = rangeOf(ph);
      center.push({ _key: key, _ranges: r ? [r] : [], target, targets: [target], group: "center", phase: ph.position, phases: [ph.position], nameAr: x.nameAr, image,
        imageMissing: !image, dose: visitDose || "—", when: "", adapted, steps, stopIf, needs });
    }
  }
  for (const r of center) {
    const ph = r.phases.length > 1 ? `المراحل ${r.phases.join("، ")}` : `المرحلة ${r.phases[0]}`;
    //  نطاقاتٌ متّصلة تُدمج («1–6» و«7–16» ⟵ «1–16»).
    const merged: [number, number][] = [];
    for (const [a, b] of r._ranges.slice().sort((p, q) => p[0] - q[0])) {
      const last = merged[merged.length - 1];
      if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else merged.push([a, b]);
    }
    const sessions = merged.length ? ` · الجلسات ${merged.map(([a, b]) => `${a}–${b}`).join("، ")}` : "";
    r.when = `${ph}${sessions} · في كلّ زيارة`;
    const { _key, _ranges, ...row } = r;
    exRows.push(row);
  }
  //  **في البيت**: التمرينُ الصالحُ للبيت مرّةً واحدة (من آخر مرحلةٍ هو فيها)، بجرعة المرّة وتكرارِه كما كُتب في البطاقة أو الخطّة —
  //  وبلا تكرارٍ مكتوب: البرنامجُ المنزليّ للخطّة إن كُتب، وإلّا «يحتاج تحديداً».
  const seenHome = new Set<number>();
  for (const ph of phases.slice().reverse()) {
    for (const x of ph.exercises) {
      if (seenHome.has(x.exerciseId)) continue;
      //  §4.ib — القرارُ المنظّم يحكم: «لا بيت» لا يُطبع للبيت ولو صلحت البطاقة، وتكرارُ البيت يُطبع بأرقامه.
      if (x.doseStructured) {
        seenHome.add(x.exerciseId);
        if (!x.home) continue;
        const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
        const image = adapted ? null : imageOf(x);
        const units = splitDose({ ...x, doseNote: null }, x.card?.dose ? { ...x.card.dose, doseNote: null } : null).units;
        const target = `exercise:${ph.position}:${x.exerciseId}`;
        exRows.push({ target, targets: [target], group: "home", phase: null, phases: [], nameAr: x.nameAr, image, imageMissing: !image,
          dose: units || x.visitNote?.trim() || "—", when: `في البيت — ${homeDoseAr(x.home)}`, adapted, steps: adapted ? lines(x.adaptedAr) : [], stopIf: null,
          needs: exerciseDosePresence(x).home === false ? ["جرعةُ المرّة تحتاج تحديداً قبل التنفيذ"] : [] });
        continue;
      }
      if (!i.cards.get(x.exerciseId)?.homeSuitable) continue;
      seenHome.add(x.exerciseId);
      const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
      const image = adapted ? null : imageOf(x);
      const d = splitDose(x, x.card?.dose ?? null);
      const needs: string[] = [];
      const homeFreq = [...d.home, ...d.frequency];
      const when = homeFreq.length ? `في البيت — ${homeFreq.join("، ")}` : homeProgram ? "في البيت — بحسب البرنامج المنزليّ أعلاه" : "في البيت";
      if (!homeFreq.length && !homeProgram) needs.push("تكرارُ البيت يحتاج تحديداً قبل التنفيذ");
      if (exerciseDosePresence(x, { homeSuitable: true }).home === false) needs.push("جرعةُ المرّة تحتاج تحديداً قبل التنفيذ");
      const target = `exercise:${ph.position}:${x.exerciseId}`;
      exRows.push({ target, targets: [target], group: "home", phase: null, phases: [], nameAr: x.nameAr, image, imageMissing: !image,
        dose: [d.units, ...d.center].filter(Boolean).join(" · ") || "—", when, adapted, steps: adapted ? lines(x.adaptedAr) : [], stopIf: null, needs });
    }
  }
  //  ما يمنع البدء: الجدولُ وقيودُ المعاينة وما يمرّره الخادم (علامةُ خطرٍ تنتظر قراراً، سؤالٌ ينتظر جواباً).
  const blockers = [
    ...blockingScheduleIssues(sch).map((x) => x.reasonAr),
    ...(i.draft ? exerciseDoseIssues(s.phases).map((x) => x.reasonAr) : []),
    ...i.findings.filter((f) => f.kind === "violation").map((f) => `يخالف قيدَ المعاينة: ${f.itemLabelAr}`),
    ...(i.findings.some((f) => f.kind === "unverified") ? [`بنودٌ لم يُتحقَّق من توافقها مع قيود المعاينة: ${i.findings.filter((f) => f.kind === "unverified").length}`] : []),
    ...(i.extraBlockers ?? []),
  ];
  const tips = [
    ...lines(s.texts.stopRulesAr).slice(0, 4).map((l) => `أوقف واطلب المساعدة إذا: ${l.replace(/^(?:توقّف|أوقف)\s*(?:إذا|عند)?\s*/, "")}`),
    ...lines(s.texts.precautionsAr).slice(0, 4),
  ];
  return { diagnosis: { line: i.diagnosisLine, blockers }, devices, noDevices: devices.length === 0, exercises: exRows, homeProgram,
    missingImages: exRows.filter((r) => r.imageMissing).length, tips, schedule: sch,
    sessionLines: sch.templates.map((t) => `${sessionsText(t.sessions).replace(/^/, "الجلسات ")}: ${t.items.map((x) => `${x.nameAr} ${x.minutes ?? "؟"}`).join(" + ")} = ${t.minutes} دقيقة${t.over ? ` — أكثرُ من ${s.sessionMinutes}` : ""}`) };
}

// ══ ملخّصُ المعالج المبتدئ ══════════════════════════════════════════════════════════════════════════════════
/**
 * **ملخّصُ الخطّة للمعالج المبتدئ** — ملاحظةُ سليم ٢٠٢٦-١٢-٠٣: «الخطّةُ طويلةٌ ومفصّلةٌ جدّاً وتحتاج معالجاً خبيراً لقراءتها — نريد مختصراً يبيّن
 * الممنوعات والأجهزة والتمارين المستخدمة وطريقةَ الانتقال بين التمارين بمؤشّراتٍ بسيطة». حتميٌّ من الخطّة نفسِها (`PlanView` و`ExecSheet`) بلا
 * نموذجٍ ولا نصٍّ يُخترع: كلُّ سطرٍ فيه مكتوبٌ في الخطّة، مختصَراً، والتفصيلُ يبقى في الورقة الكاملة تحته.
 */
export interface TherapistBriefExercise { nameAr: string; dose: string; harder: string | null; easier: string | null }
export interface TherapistBriefPhase { position: number; title: string; goal: string | null; exercises: TherapistBriefExercise[]; nextWhen: string[];
  /** §4.iq (البند ٠ من المراجعة) — «لا تبدأ هذه المرحلة قبل …» لمرحلةٍ أعفاها تقديرُ الزمن وحده من قيدٍ بعد العملية. */ notBefore?: string | null }
export interface TherapistBrief {
  /** ما لا يُعمل أبداً: الأجهزةُ الممنوعة بسببها، وقيودُ المعاينة، ولا يبدأ قبل تصحيح كذا. */ forbidden: string[];
  /** متى يتوقّف ويطلب المساعدة. */ stopWhen: string[];
  devices: { nameAr: string; how: string; setting: string | null }[];
  phases: TherapistBriefPhase[];
  home: string | null;
}
/** يقصّ النصَّ عند نهاية جملةٍ قبل الحدّ — والتفصيلُ كاملٌ في الورقة. */
export function briefText(t: string | null | undefined, max = 150): string | null {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const at = Math.max(cut.lastIndexOf("."), cut.lastIndexOf("؛"), cut.lastIndexOf("،"), cut.lastIndexOf(" — "));
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : max)).trim()}…`;
}
const STOP_PREFIX = /^(?:توقّف|توقف|أوقف|اوقف)\s*(?:التمرين|الجلسة)?\s*(?:إذا|اذا|عند)?\s*/;
export function therapistBrief(view: PlanView, exec: ExecSheet): TherapistBrief {
  const forbidden = [
    ...exec.diagnosis.blockers.map((b) => `لا تبدأ قبل تصحيح: ${briefText(b, 120)}`),
    ...view.forbidden.map((f) => `ممنوع: ${briefText(f, 120)}`),
    ...view.constraints.map((c) => `قيدُ المعاينة: ${c}`),
    ...(view.cautions ?? []).map((c) => `تنبيه: ${c}`),
  ];
  //  قواعدُ التوقّف ومعاييرُ الانتقال **كاملةً** — شرطُ سلامةٍ لا يُقصّ ولا يُسقط (مراجعةُ الفرع المستقلّة: الشرطُ الرابع كان يسقط).
  const stopWhen = view.stopRules.map((l) => l.replace(STOP_PREFIX, "").trim()).filter(Boolean);
  if (!stopWhen.length) stopWhen.push("زاد الألمُ بوضوح عمّا كان قبل الجلسة، أو ظهر عرضٌ جديد");
  const devices = exec.devices.map((d) => ({
    nameAr: d.nameAr,
    how: [d.minutes ? `${d.minutes} دقيقة` : null, d.frequency, d.alternates.length ? `يتناوب مع ${d.alternates.join(" و")} — أحدهما فقط` : null, d.stop].filter(Boolean).join(" · "),
    setting: briefText(d.intensity, 120),
  }));
  //  جرعةُ الزيارة من ورقة التنفيذ (بلا تكرار البيت)، والأصعبُ والأسهلُ من البطاقة كما في الخطّة.
  const visitDose = new Map<string, string>();
  for (const x of exec.exercises) if (x.group === "center") for (const t of x.targets ?? [x.target]) visitDose.set(t, x.dose);
  const phases = view.phases.map((ph) => ({
    position: ph.position,
    title: [ph.nameAr, ph.sessions].filter(Boolean).join(" — "),
    goal: briefText(ph.goal, 140),
    exercises: ph.items.filter((it) => it.kind === "exercise").map((it) => ({
      nameAr: it.nameAr, dose: visitDose.get(it.target) ?? it.dose,
      harder: briefText(it.progression, 110), easier: briefText(it.assistance, 110),
    })),
    nextWhen: lines(ph.progressWhen),
    notBefore: ph.notBefore ? `لا تبدأ هذه المرحلة قبل ${ph.notBefore.date} — ${ph.notBefore.labelsAr.join("؛ ")}` : null,
  }));
  return { forbidden, stopWhen, devices, phases, home: briefText(view.home.text, 220) };
}

// ══ الخطّةُ المختصرة (§4.iw الجزء ٢ — قرارُ المالك ٢٠٢٦-١٢-٠٥) ═══════════════════════════════════════════════
/**
 * **الخطّةُ المختصرة العملية** — ما يُعرض ويُطبع افتراضاً، والتفصيلُ كلُّه خلف «التفاصيل». قولُ المالك: «توليدُ الخطّة فيه كتابةٌ كثيرة
 * جدّاً حتى أنا كطبيب لم أقرأ ربّما ٢٠٪ منها» — «الجهازُ الفلانيّ مثلاً ٧ جلسات و١٠ دقائق في كلّ جلسة، ثمّ الجهازُ الذي بعده… ثمّ التمارين:
 * اسمُه وصورتُه ومدّتُه وشرحٌ بسيطٌ جدّاً».
 * حتميّةٌ بلا نموذج: **كلُّ عددٍ من الجدول الفعليّ** (`planSchedule` — `applied` بعد حجب يوم الموجات، ومعه ما بعد الزيارات المسموح)،
 * والجرعةُ من ورقة التنفيذ، والسطرُ الشارح أوّلُ خطوةٍ في البطاقة مختصراً — لا نصَّ يُخترع.
 */
export interface ShortPlanDevice {
  target: string; nameAr: string;
  /** عددُ الجلسات التي يُعطى فيها فعلاً — `null` حين لا عددَ للخطّة. */ sessions: number | null;
  minutes: number | null;
  /** متى — حين لا يُعطى في كلّ جلسة: «الجلسات 1–6» · «مرّة كلّ 7 أيّام» · «بالتناوب مع …». */ when: string | null;
  /** «الليزر — 7 جلسات — 10 دقائق كلّ جلسة». */ line: string;
}
export interface ShortPlanExercise {
  target: string; targets: string[]; place: "center" | "home"; nameAr: string; image: ExecImage | null;
  /** الجرعةُ كما تُنفَّذ (مجموعاتٌ وتكرار أو مدّة). */ dose: string;
  /** متى — نطاقُ الجلسات في المركز إن لم يكن الخطّةَ كلَّها، أو تكرارُ البيت. */ when: string | null;
  /** شرحٌ بسيطٌ جدّاً — أوّلُ خطوة في البطاقة (أو التعليماتُ المعدَّلة) مختصرةً. */ line: string | null;
}
export interface ShortPlan {
  /** «24 جلسة · 3 في الأسبوع · 45 دقيقة». */ header: string | null;
  devices: ShortPlanDevice[]; exercises: ShortPlanExercise[];
  /** تنبيهاتٌ قصيرة: تنبيهاتُ الخطّة ثمّ الممنوعُ وقيودُ المعاينة ثمّ متى يتوقّف. */ alerts: string[];
  /** ما يمنع البدء (بالأحمر). */ blockers: string[];
}
/** تمييزُ العدد بالعربية بالأرقام الإنكليزية (§4.hg): «جلسة واحدة» · «جلستان» · «7 جلسات» · «12 جلسة». */
export function sessionsCountAr(n: number): string {
  return n === 1 ? "جلسة واحدة" : n === 2 ? "جلستان" : n >= 3 && n <= 10 ? `${n} جلسات` : `${n} جلسة`;
}
export function minutesCountAr(n: number): string {
  return n === 1 ? "دقيقة واحدة" : n === 2 ? "دقيقتان" : n >= 3 && n <= 10 ? `${n} دقائق` : `${n} دقيقة`;
}
export const SHORT_LINE_MAX = 90;
export const SHORT_ALERT_MAX = 110;

export function shortPlan(view: PlanView, exec: ExecSheet, alerts: readonly string[] | null | undefined): ShortPlan {
  const sch = exec.schedule;
  const total = sch.totalSessions;
  const devices: ShortPlanDevice[] = exec.devices.map((d) => {
    const key = d.target.replace(/^device:/, "");
    const applied = sch.applied.find((x) => (x.key ?? x.deviceCode) === key)?.sessions ?? [];
    const per = sch.periodic.find((x) => (x.key ?? x.deviceCode) === key);
    const after = per && per.afterBlockAllowed ? per.afterBlock : 0;
    //  §4.iw الجزء ٣ — قاعدةٌ واحدة مع «تعديل سريع» (`deviceSessionsFrom`).
    const sessions = deviceSessionsFrom(sch, key);
    const rg = sch.ranges.find((x) => (x.key ?? x.deviceCode) === key);
    const when = per ? `مرّة كلّ ${per.everyDays} ${per.everyDays >= 3 && per.everyDays <= 10 ? "أيّام" : "يوم"}${after ? ` (منها ${after} بعد آخر جلسة)` : ""}`
      : d.alternates.length ? `بالتناوب مع ${d.alternates.join(" و")} — أحدهما في الجلسة`
      : rg ? `الجلسات ${visitSpanText(rg.from, rg.to)}`
      : total && applied.length && applied.length < total ? `الجلسات ${sessionsText(applied)}` : null;
    const line = [d.nameAr, sessions != null ? sessionsCountAr(sessions) : null, d.minutes ? `${minutesCountAr(d.minutes)} كلّ جلسة` : null].filter(Boolean).join(" — ");
    return { target: d.target, nameAr: d.nameAr, sessions, minutes: d.minutes, when, line };
  });
  //  السطرُ الشارح من البطاقة (خطواتُها في `PlanView`) أو التعليماتِ المعدَّلة.
  const stepsOf = new Map<string, string[]>();
  for (const ph of view.phases) for (const it of ph.items) if (it.kind === "exercise") stepsOf.set(it.target, it.steps);
  const whole = total ? `1–${total}` : null;
  const exercises: ShortPlanExercise[] = exec.exercises.map((x) => {
    const steps = x.steps.length ? x.steps : stepsOf.get(x.target) ?? [];
    let when: string | null;
    if (x.group === "home") when = x.when.replace(/^في البيت\s*—\s*/, "").trim() || null;
    else {
      const m = /الجلسات ([^·]+)/.exec(x.when);
      const span = m ? m[1].trim() : null;
      //  النطاقُ معزولٌ باتّجاهه — «1–6» داخل سطرٍ عربيّ ينقلب «6-1» (صورةُ التحقّق).
      when = span && span !== whole ? `الجلسات \u2066${span}\u2069` : null;
    }
    return { target: x.target, targets: x.targets, place: x.group, nameAr: x.nameAr, image: x.image, dose: x.dose, when, line: briefText(steps[0], SHORT_LINE_MAX) };
  });
  const out: string[] = [];
  const push = (t: string | null) => { const s = (t ?? "").replace(/\s+/g, " ").trim(); if (s && !out.includes(s)) out.push(s); };
  for (const a of alerts ?? []) push(a);
  for (const f of view.forbidden) push(`ممنوع: ${briefText(f, SHORT_ALERT_MAX)}`);
  for (const c of view.constraints) push(`قيدُ المعاينة: ${briefText(c, SHORT_ALERT_MAX)}`);
  for (const c of view.cautions ?? []) push(briefText(c, SHORT_ALERT_MAX));
  for (const r of view.stopRules.slice(0, 3)) {
    const t = r.replace(/^(?:توقّف|توقف|أوقف|اوقف)\s*(?:التمرين|الجلسة)?\s*(?:إذا|اذا|عند)?\s*/, "").trim();
    if (t) push(`أوقف إذا: ${briefText(t, SHORT_ALERT_MAX)}`);
  }
  const d = view.dose;
  const header = [d.totalSessions ? sessionsCountAr(d.totalSessions) : null, d.sessionsPerWeek ? `${d.sessionsPerWeek} في الأسبوع` : null,
    d.sessionMinutes ? `${minutesCountAr(d.sessionMinutes)} للجلسة` : null].filter(Boolean).join(" · ") || null;
  return { header, devices, exercises, alerts: out, blockers: exec.diagnosis.blockers.map((b) => briefText(b, 160) ?? b) };
}
const visitSpanText = (a: number, b: number) => `⁦${a}–${b}⁩`;
