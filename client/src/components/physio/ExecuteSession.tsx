import { protocolTitleBoth } from "@shared/medical_terms_en";
// **«إنهاء الجلسة»** (§4.cn — المرحلةُ الرابعة): المعالجُ يسجّل ما نُفّذ من الخطّة المعتمَدة بنداً بنداً — نُفّذ أم لا، والدقائقُ الفعلية،
// وسببُ ما لم يُنفَّذ — و«ملاحظة للأخصائيّ». لا يضيف جهازاً ولا يحذف بنداً. والحفظُ يكتب زيارةَ الجلسة (تُخصم من المدفوعة).
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { usePermissions } from "@/hooks/usePermissions";
import { useBranchSession } from "@/components/BranchGate";
import { apiRequest, invalidatePatientData } from "@/lib/queryClient";
import { ADJUNCT_OFF_TURN_NOTE, DRY_NEEDLING_DEVICE_CODE } from "@shared/physio_protocols";
import { checkVisitDate, baghdadTodayYmd, mayBackdateVisits } from "@shared/visit_date";
import { isScheduled, scheduleOffNote, scheduleState, SHOCKWAVE_CENTRE_RULE_AR } from "@shared/physio_device_settings";
import { AFTER_BLOCK_NOTE, afterBlockOffKeys, lineKeyOf, defaultOffTurn, offTurnAtFinish, isAfterBlock, shockwaveRemaining, EXERCISE_DEVICE_CODE, heatOffOnShockwaveDay, phaseForSession, sessionAdjunctLines, SHOCKWAVE_DAY_HEAT_NOTE, SHOCKWAVE_DEVICE_CODE } from "@shared/physio_plans";
import { PART_LABELS, partOfDeviceCode, type PlanPart } from "@shared/physio_plan_assignment";
import { dayAr, timeAr, useAssignmentRefresh, type AssignmentView } from "@/components/physio/OpusAssignment";
import { PartVersionNotices, type PartNoticeView } from "@/components/physio/PartVersionNotice";
import { arDigits, doseLine, mergeDose, sessionRangeLabel } from "@shared/physio_exercises";
import { DEVICE_FORBIDDEN_FIX_TEXT, deviceForbiddenNote } from "@shared/physio_plan_guards";
import { SAME_DAY_SAME_TYPE } from "@shared/same_day_session";
import { deviceLineName } from "@shared/physio_device_variant";
import { SameDayConfirmDialog, type SameDayPrompt } from "@/components/SameDayConfirmDialog";
import { BranchChip } from "@/components/BranchChip";

interface PlanDevice {
  deviceId: number; minutes: number | null; code?: string; nameAr?: string; parameters?: string | null; centreUse?: "core" | "adjunct";
  /** تقريرُ وكيل المتصفّح (المسار الإداريّ) — ملاحظةُ الخطّة على الجهاز تظهر عند تنفيذه («في يوم الموجات الصادمة لا يُعطى الجهاز الحراري»). */
  note?: string | null;
  /** §4.dn — الموعدُ الدوريّ. */
  everyDays?: number | null; times?: number | null;
  /** §4.ia التكملة ٤ — نطاقُ الاستعمال بالزيارات (التجربة ٣١). */
  visitsFrom?: number | null; visitsTo?: number | null;
  /** §4.is — استعمالُ الجهاز: البندُ يُعرف بـ`lineKeyOf` (الرقمُ للسطر الوحيد). */
  variantKey?: string; variantAr?: string | null;
}
interface PlanLite {
  id: number; patientId: number; titleAr: string; titleEn?: string | null; devices: PlanDevice[]; patient?: { name: string; code: string | null } | null;
  /** دورُ المساعد في هذه الجلسة (ترحيل ١٢٢) — يحسبه الخادمُ بالقاعدة نفسِها التي يحكم بها الحفظ. */
  rotation?: { sessionsSoFar: number; turnDeviceId: number | null; turnKey?: string | null };
  /** §4.hr — عددُ جلسات الخطّة: بعد بلوغه وبقاءِ موجاتٍ صادمة لم يكتمل عددُها، غيرُ الدوريّ «ليس دورَه» (`afterBlockOffDevices`). */
  totalSessions?: number | null;
  /** §4.dn — أيّامُ تنفيذ كلّ بندٍ دوريّ؛ منها يُحسب هل حان موعدُه بتاريخ الجلسة — بالقاعدة نفسِها التي يحكم بها الحفظ. */
  scheduleHistory?: Record<string, string[]>;
  /** §4.hr — أيّامُ الموجات الصادمة للمريض في أيّ خطّة: يومٌ منها لا تُعلَّم فيه الأجهزةُ الحرارية (والخادمُ يردّها ٤٠٠ `heat_on_shockwave_day`). */
  shockwaveDays?: string[];
  /** §4.dr — مراحلُ الخطّة بتمارينها: تمارينُ مرحلة هذه الجلسة تُعلَّم واحداً واحداً. */
  phases?: PlanPhase[];
  /** §4.hb D9 — خطّةُ Opus: النسخةُ النافذة، تُرسَل مع الجلسة (والخادمُ يردّ ٤٠٩ إن تغيّرت تحت اليد). */
  origin?: string | null; opusVersion?: number | null; executionVersion?: number | null;
  /** §4.hc — خطّةُ Bionic AI: مَن يسجّل كلَّ جزء، وجلسةُ اليوم المفتوحة بجزءٍ ناقص. */
  assignment?: AssignmentView | null;
  /** §4.hi (OQ-1) — أجهزةٌ في خطّة Bionic AI تمنعها معاينةٌ أحدث: لا تُعلَّم «نُفّذ» حتى تُعدَّل الخطّة (والخادمُ يردّها ٤٠٩ `device_forbidden_now`). */
  forbiddenNow?: { deviceCode: string; nameAr: string; reasonAr: string; examDay?: string | null }[];
}
interface PlanPhase {
  position: number; nameAr: string; sessionFrom?: number | null; sessionTo?: number | null;
  exercises: { exerciseId: number; sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
    exercise: { nameAr: string; perSide?: boolean; sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null } }[];
}
interface Line { deviceId: number; variantKey?: string; done: boolean; minutes: string; note: string }
interface ExLine { exerciseId: number; done: boolean; note: string }

const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};
const errCode = (e: any): string | null => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.code ?? null; } catch { return null; }
};
const errBody = (e: any): any => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw); } catch { return null; }
};

export function ExecuteSessionDialog({ planId, onClose }: { planId: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const permissions = usePermissions();
  //  المسؤولُ أو حاملُ «زيارات أقدم من ٣ أيام» (§4.fr).
  const mayBackdate = mayBackdateVisits(useBranchSession() as any);
  const canNeedle = permissions.canDryNeedle === true;
  const [reloadKey, setReloadKey] = useState(0);
  const refreshAssignment = useAssignmentRefresh();
  const q = useQuery<PlanLite>({
    queryKey: [`/api/physio/plans/${planId}`],
    queryFn: async () => (await apiRequest("GET", `/api/physio/plans/${planId}`)).json(),
    enabled: planId !== null,
  });
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState("");
  const [date, setDate] = useState(baghdadTodayYmd());
  //  §4.hj — لافتةٌ جاءت في ردّ ٤٠٩ بيوم الجلسة (بديلٌ يسجّل جلسةً سابقة ولا يحمل الجزءَ اليوم): تُعرض هنا ويُقرّ بها بيوم الجلسة.
  const [dayNotices, setDayNotices] = useState<{ date: string; notice: PartNoticeView }[]>([]);
  //  §4.dr — **تمارينُ المرحلة**: مرحلةُ رقم هذه الجلسة بنطاقات الخطّة (ويختار المعالجُ غيرَها)، وكلُّها «نُفّذ» افتراضاً — وما لم يُنفَّذ يقول لماذا.
  const [phasePos, setPhasePos] = useState<number | null>(null);
  //  اختارها المعالجُ من القائمة؟ — وإلّا فهي افتراضُ رقم الجلسة: تُعاد كلّما تغيّر عددُ الجلسات، ويعيد الخادمُ حسابَها تحت قفل الخطّة.
  const [phaseManual, setPhaseManual] = useState(false);
  const [exLines, setExLines] = useState<ExLine[]>([]);
  //  §4.hb D9 — **النسخةُ التي فُتحت عليها الشاشة**: تُرسَل هي لا ما يصل بعدها بالتحديث الحيّ؛ وإن تغيّرت قيل ذلك وأُعيد الفتح.
  const [shownVersion, setShownVersion] = useState<number | null>(null);
  //  §4.hc — **خطّةُ Bionic AI بأجزائها**: ما يحقّ لي تسجيلُه (حكمُ الخادم لكلّ جزء)، و«إكمال جلسة اليوم» إن سجّل زميلٌ جزءاً منها.
  const asg = q.data?.origin === "opus" ? q.data.assignment ?? null : null;
  const allowed: PlanPart[] = asg ? asg.required.filter((p) => asg.verdicts[p]?.ok) : [];
  const openSession = asg?.openSession && asg.openSession.missingParts.some((p) => allowed.includes(p)) ? asg.openSession : null;
  const recordable: PlanPart[] = openSession ? allowed.filter((p) => openSession.missingParts.includes(p)) : allowed;
  const recordableKey = recordable.join(",");
  //  جلسةُ اليوم مفتوحةٌ بجزءٍ ليس لي ⟵ لا تُفتح ثانيةٌ في يومها (الخادمُ يردّها ٤٠٩)، وتنتظر صاحبَ الجزء الناقص.
  const waitingOther = asg?.openSession && !openSession ? asg.openSession : null;
  //  **سجّلتُ جزئي وتنتظر الجلسةُ زميلاً** ⟵ لا نموذجَ يُملأ ولا يُحفظ (كان يظهر مملوءاً بزرٍّ معطَّلٍ بلا سبب)؛ وجلسةُ يومٍ آخر بطلبٍ صريح.
  const [otherDay, setOtherDay] = useState(false);
  const waitingReadOnly = Boolean(waitingOther) && !otherDay;
  const [chosen, setChosen] = useState<PlanPart[]>([]);
  useEffect(() => { setChosen(recordable); }, [q.data?.id, planId, reloadKey, recordableKey, openSession?.id ?? 0]);
  const partOfLine = (d: PlanDevice): PlanPart => partOfDeviceCode(d.code);
  //  §4.hi (OQ-1) — الجهازُ الممنوعُ الآن: مقفلٌ على «لم يُنفَّذ» وسببُه مملوءٌ من المعاينة (يُعدَّل).
  //  جلسةٌ بتاريخٍ قبل يوم المعاينة المانعة لا يمنعها (الفحصُ الشامل ٢٠٢٦-١٢-٠١ — والخادمُ بالقاعدة نفسِها).
  const forbiddenOf = (d: PlanDevice) => (q.data?.origin === "opus" ? q.data.forbiddenNow ?? [] : [])
    .find((f) => f.deviceCode === d.code && !(f.examDay && date < f.examDay)) ?? null;
  const lineActive = (d: PlanDevice) => !asg || chosen.includes(partOfLine(d));
  const recordsExercises = !asg || chosen.includes("exercises");
  const holderOf = (part: PlanPart) => asg?.parts.find((x) => x.part === part)?.assignee ?? null;
  const recordedOf = (part: PlanPart) => openSession?.recordedParts.find((x) => x.part === part) ?? null;
  /** لماذا لا أسجّل هذا الجزء — سطرٌ تحت البند. */
  const lockedText = (part: PlanPart): string => {
    const rec = recordedOf(part);
    if (rec) return `سجّله ${rec.byName ?? "—"}${rec.at ? ` الساعة ${timeAr(rec.at)}` : ""}`;
    if (allowed.includes(part)) return "لا تسجّله الآن — علِّمه في الأعلى إن نفّذته";
    const v = asg?.verdicts[part];
    if (v && !v.ok && v.code === "part_unassigned") return "بانتظار الإسناد — يسجّله المسؤولُ أو المشرفُ العام حتى يُسنَد";
    const h = holderOf(part);
    return `يسجّله ${h?.name ?? "المُسنَد إليه"} أو بديلٌ معتمَد`;
  };
  const openSessionDate = (_d: PlanLite): string | null => openSession?.date ?? null;
  //  دورُ المساعد: للجلسة القادمة من الخادم، وللجلسة المفتوحة بعدد ما قبلها — بالقاعدة نفسِها التي يحكم بها الحفظ.
  //  §4.is — **بالسطر** (`lineKeyOf`): استعمالان للجهاز نفسِه بندان في التناوب والموعد والنطاق.
  const turnFor = (d: PlanLite): string | null => openSession
    ? sessionAdjunctLines(d.devices.map((x, i) => ({ ...x, displayOrder: i })), openSession.sessionsBefore).turnKey
    : d.rotation?.turnKey ?? (d.rotation?.turnDeviceId != null ? String(d.rotation.turnDeviceId) : null);
  const sessionsBeforeThis = openSession ? openSession.sessionsBefore : (q.data?.rotation?.sessionsSoFar ?? 0);
  //  §4.hr — **بعد اكتمال جلسات الخطّة: زيارةُ الموجات الصادمة وحدها** (جوابُ سليم الأوّل «أ») — بالقاعدة نفسِها التي يحكم بها الحفظ.
  const remainingFor = (d: PlanLite, day: string): boolean =>
    shockwaveRemaining(d.devices, (x) => scheduleState(x, (d.scheduleHistory?.[lineKeyOf(x)] ?? []).filter((y) => y <= day), day)).remaining;
  //  §4.ia التكملة ٤ — **خارج نطاق الاستعمال** في هذه الزيارة — بالقاعدة نفسِها التي يحكم بها الحفظ (`sessionAdjuncts`).
  const outOfRangeFor = (d: PlanLite): Map<string, string> =>
    new Map(sessionAdjunctLines(d.devices.map((x, i) => ({ ...x, displayOrder: i })), sessionsBeforeThis).outOfRange.map((o) => [o.key, o.note]));
  const afterBlockFor = (d: PlanLite, day: string): Set<string> =>
    new Set(afterBlockOffKeys(d.devices, sessionsBeforeThis, d.totalSessions, remainingFor(d, day)));
  const phaseAt = (pos: number | null) => (q.data?.phases ?? []).find((p) => p.position === pos) ?? null;
  const showPhase = (pos: number | null) => {
    setPhasePos(pos);
    setExLines((phaseAt(pos)?.exercises ?? []).map((x) => ({ exerciseId: x.exerciseId, done: true, note: "" })));
  };
  const pickPhase = (pos: number | null) => { setPhaseManual(true); showPhase(pos); };
  useEffect(() => {
    if (!q.data) return;
    //  **المساعدُ يتناوب** (ترحيل ١٢٢، §4.cx): الأساسيُّ مُعلَّمٌ «نُفّذ»، والمساعدُ الذي دورُه هذه الجلسة كذلك، والباقي «ليس دورَه» بلا سببٍ يُطلب.
    const turn = turnFor(q.data);
    const today = openSessionDate(q.data) ?? baghdadTodayYmd();
    const after = afterBlockFor(q.data, today);
    const out = outOfRangeFor(q.data);
    setLines(q.data.devices.map((d) => {
      //  §4.dn — البندُ الدوريّ مُعلَّمٌ «نُفّذ» حين يحين موعدُه وحده.
      //  مراجعةُ Codex على #869: خارجَ النطاق «ليس دورَه» دائماً — ولو حان موعدُ الدوريّ (`defaultOffTurn`).
      const offTurn = defaultOffTurn({ outOfRange: out.has(lineKeyOf(d)), scheduled: isScheduled(d),
        due: isScheduled(d) && scheduleState(d, (q.data!.scheduleHistory?.[lineKeyOf(d)] ?? []).filter((x) => x <= today), today).due,
        afterBlock: after.has(lineKeyOf(d)), adjunct: d.centreUse === "adjunct", isTurn: lineKeyOf(d) === turn });
      const banned = forbiddenOf(d);
      return { deviceId: d.deviceId, variantKey: d.variantKey ?? "", done: !banned && !offTurn && (d.code !== DRY_NEEDLING_DEVICE_CODE || canNeedle),
        minutes: d.minutes == null ? "" : String(d.minutes), note: banned ? deviceForbiddenNote(banned.reasonAr) : "" };
    }));
    setNote(""); setDate(openSessionDate(q.data) ?? baghdadTodayYmd()); setOtherDay(false);
    setPhaseManual(false);
    setShownVersion(q.data.origin === "opus" ? q.data.executionVersion ?? null : null);
  }, [q.data?.id, planId, reloadKey, openSession?.id ?? 0, (q.data?.forbiddenNow ?? []).map((f) => f.deviceCode).join(","),
    //  §4.hr — حالُ «بعد اكتمال الجلسات» تتبدّل بعدد الجلسات وتاريخ الموجات (مراجعةٌ مستقلّة: بيانات الخطّة المخزَّنة ثمّ الأحدث).
    q.data ? Array.from(afterBlockFor(q.data, openSessionDate(q.data) ?? baghdadTodayYmd())).join(",") : "",
    //  مراجعةُ Codex على #869: عددُ الجلسات قبل هذه يتقدّم بجلسةٍ سجّلها زميل فيعبر حدَّ نطاق جهاز — فتُعاد العلاماتُ الافتراضية.
    q.data ? Array.from(outOfRangeFor(q.data).keys()).join(",") : ""]);
  //  **مرحلةُ رقم هذه الجلسة** — تُعاد حين يتحدّث عددُ الجلسات (خطّةٌ مخزَّنة ثمّ أحدث، أو جلسةٌ سجّلها زميل) ما لم يخترها المعالج.
  const sessionsSoFar = sessionsBeforeThis;
  const phasesKey = (q.data?.phases ?? []).map((p) => `${p.position}:${p.sessionFrom ?? ""}-${p.sessionTo ?? ""}:${p.exercises.map((x) => x.exerciseId).join(".")}`).join("|");
  useEffect(() => {
    if (!q.data || phaseManual) return;
    const pos = phaseForSession(q.data.phases ?? [], sessionsSoFar + 1);
    showPhase(pos);
  }, [q.data?.id, planId, sessionsSoFar, phasesKey, phaseManual]);
  const setEx = (i: number, patch: Partial<ExLine>) => setExLines((p) => p.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  //  بندُ «تمارين» نفسُه لم يُنفَّذ (أو ليس دورَه) ⟵ لا تُسجَّل تمارينُه: سببُه في البند، ولا يُعدّ كلُّ تمرينٍ اختلافاً (ملاحظةُ المراجعة على #622).
  const exerciseDeviceIdx = (q.data?.devices ?? []).findIndex((d) => d.code === EXERCISE_DEVICE_CODE);
  const afterBlock = q.data ? afterBlockFor(q.data, date) : new Set<string>();
  const outOfRange = q.data ? outOfRangeFor(q.data) : new Map<string, string>();
  const inAfterBlock = Boolean(q.data) && isAfterBlock(sessionsBeforeThis, q.data!.totalSessions, remainingFor(q.data!, date));
  //  §4.hr — بعد اكتمال جلسات الخطّة تمارينُ المرحلة «ليست دورَها» ولو لم يكن في الخطّة بندُ «تمارين» (مراجعةٌ مستقلّة) — فلا تُرسَل.
  const exerciseDeviceOff = (exerciseDeviceIdx >= 0 && Boolean(lines[exerciseDeviceIdx]) && !lines[exerciseDeviceIdx].done && recordsExercises)
    || (inAfterBlock && exerciseDeviceIdx < 0 && recordsExercises);
  //  والبندُ «نُفّذ» وتمارينُه كلُّها «لم يُنفَّذ» تناقض — يُطلب إزالةُ علامة البند (والخادمُ يردّه).
  const allExercisesSkipped = recordsExercises && exerciseDeviceIdx >= 0 && !exerciseDeviceOff && exLines.length > 0 && exLines.every((x) => !x.done);
  const exercisesBody = () => exLines.map((x) => ({ exerciseId: x.exerciseId, done: x.done, note: x.note.trim() || null }));
  const set = (i: number, patch: Partial<Line>) => setLines((p) => p.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  //  §4.hr — جلسةٌ من النوع نفسِه للمريض في يومها: الخادمُ يردّ ٤٠٩ فيُسأل المعالج، و«نعم» تعيد الحفظَ نفسَه مؤكَّداً.
  const [sameDay, setSameDay] = useState<SameDayPrompt | null>(null);
  const m = useMutation({
    mutationFn: async (vars?: { confirmSameDay?: boolean }) => (await apiRequest("POST", `/api/physio/plans/${planId}/sessions`, {
      ...(vars?.confirmSameDay ? { confirmSameDay: true } : {}),
      ...(openSession ? { sessionId: openSession.id } : { date }), noteToSpecialist: note.trim() || undefined,
      items: lines.filter((_l, i) => !q.data || lineActive(q.data.devices[i]))
        .map((l) => ({ deviceId: l.deviceId, ...(l.variantKey ? { variantKey: l.variantKey } : {}), done: doneOf(l), minutes: l.minutes === "" ? null : Number(l.minutes), note: l.note.trim() || null })),
      ...(exerciseDeviceOff || !recordsExercises ? {} : { exercises: exercisesBody(), phasePosition: phasePos, phaseManual }),
      ...(q.data?.origin === "opus" ? { planVersion: shownVersion } : {}),
      ...(asg ? { parts: chosen } : {}),
    })).json(),
    onSuccess: (r: any) => {
      setSameDay(null);
      toast(r?.attached
        ? { title: "اكتملت جلسةُ اليوم", description: `سُجّل جزءُ ${(r.parts ?? []).map((x: PlanPart) => `«${PART_LABELS[x]}»`).join(" و")} على الزيارة نفسِها` }
        : { title: "سُجّلت الجلسة", description: "وكُتبت زيارةُ الجلسة في ملفّ المريض" });
      qc.invalidateQueries({ queryKey: ["/api/physio/today"] });
      qc.invalidateQueries({ queryKey: [`/api/physio/plans/${planId}/sessions`] });
      qc.invalidateQueries({ queryKey: ["/api/physio/deviations"] });
      if (q.data) {
        qc.invalidateQueries({ queryKey: [`/api/patients/${q.data.patientId}/physio-plans`] });
        invalidatePatientData(qc, q.data.patientId);
      }
      onClose();
    },
    onError: (e) => {
      //  مرحلةٌ تغيّرت تحت اليد (٤٠٩) أو غيرُها: الخطّةُ تُعاد فتُحسب مرحلةُ رقم الجلسة من جديد.
      qc.invalidateQueries({ queryKey: [`/api/physio/plans/${planId}`] });
      //  §4.hc — زميلٌ فتح جلسةَ اليوم بجزئه قبلي ⟵ تعود الشاشةُ «إكمال جلسة اليوم» على الزيارة نفسِها.
      if (errCode(e) === "part_version_unacknowledged") {
        const b = errBody(e);
        if (b?.notice && b?.date) setDayNotices((xs) => [...xs.filter((x) => x.notice.part !== b.notice.part), { date: String(b.date), notice: b.notice }]);
        toast({ title: "نسخةٌ أحدث لم تقرّ بها", description: errText(e) });
        return;
      }
      if (errCode(e) === SAME_DAY_SAME_TYPE) {
        const b = errBody(e);
        setSameDay({ message: errText(e), existing: b?.existing ?? null });
        return;
      }
      setSameDay(null);
      if (errCode(e) === "open_session_exists") {
        toast({ title: "سُجّل جزءٌ من جلسة اليوم", description: "أُعيد فتحُها لتُكمل جزءك على الزيارة نفسِها — راجِعه ثمّ احفظ." });
        return;
      }
      toast({ title: "خطأ", description: errText(e), variant: "destructive" });
    },
  });
  const dateVerdict = checkVisitDate(date, mayBackdate);
  const turnId = q.data ? turnFor(q.data) : null;
  const stateOf = (d: PlanDevice) => scheduleState(d, (q.data?.scheduleHistory?.[lineKeyOf(d)] ?? []).filter((x) => x <= date), date);
  const isOffTurn = (key: string) => {
    const d = q.data?.devices.find((x) => lineKeyOf(x) === key);
    if (!d) return false;
    return offTurnAtFinish({ heatOff: heatOff.has(d.deviceId), outOfRange: outOfRange.has(key), afterBlock: afterBlock.has(key),
      scheduled: isScheduled(d), due: isScheduled(d) && stateOf(d).due, adjunct: d.centreUse === "adjunct", isTurn: key === turnId });
  };
  const activeLines = lines.filter((_l, i) => !q.data || !q.data.devices[i] || lineActive(q.data.devices[i]));
  //  §4.hr — **قرارُ سليم**: الموجاتُ الصادمة مُعلَّمةٌ «نُفّذ» هنا أو نُفّذت للمريض في جلسةٍ أخرى بتاريخ هذه ⟵ الأجهزةُ الحرارية تُلغى علامتُها ولا تُعلَّم.
  const heatOff = new Set(q.data ? heatOffOnShockwaveDay(
    q.data.devices.filter((d) => lineActive(d)).map((d) => ({ deviceId: d.deviceId, code: d.code ?? null })),
    activeLines, (q.data.shockwaveDays ?? []).includes(date)) : []);
  //  العلامةُ تُحسب عند العرض والإرسال ولا تُكتب فوق اختيار المعالج — فإعادةُ بناء البنود (نسخةٌ جديدة، جلسةٌ مفتوحة) لا تُبقي حراريّاً معلَّماً مقفلاً،
  //  وإلغاءُ علامة الموجات يعيد ما كان (مراجعةٌ مستقلّة).
  const doneOf = (l: Line) => l.done && !heatOff.has(l.deviceId);
  const missingReason = activeLines.some((l) => !doneOf(l) && !isOffTurn(lineKeyOf(l)) && !l.note.trim())
    || (recordsExercises && !exerciseDeviceOff && exLines.some((x) => !x.done && !x.note.trim()));
  const phases = q.data?.phases ?? [];
  const phase = phaseAt(phasePos);
  //  اليدويّ: بندٌ واحدٌ نُفّذ؛ وBionic AI: بندٌ أو تمرينٌ عند الفتح، والإكمالُ يقبل «لم يُنفَّذ» كلَّه بأسبابه (§4.hc).
  const noneDone = asg
    ? (!openSession && !activeLines.some((l) => doneOf(l)) && !(recordsExercises && !exerciseDeviceOff && exLines.some((x) => x.done)))
    : !lines.some((l) => doneOf(l));
  const noPart = Boolean(asg) && chosen.length === 0;
  //  §4.hj — **قرارُ المالك ٩**: جزءٌ أحمله تغيّر في نسخةٍ لم أقرّ بها ⟵ لا يُحفظ حتى «قرأتُها» (والخادمُ يردّه ٤٠٩ `part_version_unacknowledged`).
  const notices = (asg?.versionNotices ?? []).filter((n) => recordable.includes(n.part));
  //  لافتاتُ يوم الجلسة (من ردّ ٤٠٩) — لجزءٍ لا لافتةَ له هنا، ولليوم المختار نفسِه.
  const dayOnly = dayNotices.filter((x) => x.date === date && !notices.some((n) => n.part === x.notice.part));
  const unackedChosen = [...notices, ...dayOnly.map((x) => x.notice)].filter((n) => chosen.includes(n.part)).map((n) => n.part);
  return (
    <Dialog open={planId !== null} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-lg max-h-[92vh] overflow-y-auto">
        <DialogHeader><DialogTitle>تنفيذ جلسة</DialogTitle></DialogHeader>
        {q.isLoading || !q.data ? <div className="text-sm text-muted-foreground">جارٍ التحميل…</div> : (
          <div className="space-y-3">
            <div className="text-sm"><b>{q.data.patient?.name}</b>{q.data.patient?.code ? ` (${q.data.patient.code})` : ""} — {protocolTitleBoth(q.data.titleAr, q.data.titleEn)}</div>
            {q.data.origin === "opus" && shownVersion !== null && (
              <p className="text-[11px] text-violet-900 m-0" data-testid="exec-plan-version">تُنفَّذ على النسخة {arDigits(shownVersion)} من الخطّة.</p>
            )}
            {q.data.origin === "opus" && shownVersion !== null && (q.data.executionVersion ?? null) !== shownVersion && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 flex flex-wrap items-center gap-2" data-testid="exec-version-changed">
                <span className="min-w-0">عُدّلت الخطّة الآن إلى النسخة {arDigits(q.data.executionVersion ?? 0)} — أعد فتح الجلسة على النسخة الجديدة قبل الحفظ.</span>
                <Button size="sm" variant="outline" onClick={() => setReloadKey((k) => k + 1)} data-testid="button-exec-reload-version">افتحها على النسخة الجديدة</Button>
              </div>
            )}
            {notices.length > 0 && !waitingReadOnly && (
              <PartVersionNotices planId={q.data.id} notices={notices} compact canPrint={asg?.sheets ?? {}} onAcked={() => refreshAssignment(q.data!.id)} />
            )}
            {dayOnly.length > 0 && !waitingReadOnly && (
              <PartVersionNotices planId={q.data.id} notices={dayOnly.map((x) => x.notice)} compact date={date}
                onAcked={(part) => { if (part) setDayNotices((xs) => xs.filter((x) => x.notice.part !== part)); refreshAssignment(q.data!.id); }} />
            )}
            {openSession && (
              <div className="rounded-md border border-sky-300 bg-sky-50 p-2 text-xs text-sky-950" data-testid="exec-attach">
                <b>إكمال جلسة اليوم</b> — {openSession.recordedParts.map((r) => `سجّل ${r.byName ?? "—"} ${PART_LABELS[r.part]}${r.at ? ` الساعة ${timeAr(r.at)}` : ""}`).join("، ")}.
                {" "}سجّل أنت {recordable.map((p) => PART_LABELS[p]).join(" و")} على الزيارة نفسِها.
              </div>
            )}
            {waitingOther && (waitingReadOnly || date === waitingOther.date) && (
              <div className="rounded-md border border-sky-300 bg-sky-50 p-2 text-xs text-sky-950 space-y-1.5" data-testid="exec-waiting-other">
                <p className="m-0">
                  سُجّل من جلسة اليوم {waitingOther.recordedParts.map((r) => `جزءُ «${PART_LABELS[r.part]}» (${r.byName ?? "—"}${r.at ? ` الساعة ${timeAr(r.at)}` : ""})`).join("، ")}،
                  {" "}وتنتظر الجلسةُ {waitingOther.missingParts.map((p) => `جزءَ «${PART_LABELS[p]}» من ${holderOf(p)?.name ?? "مُسنَده"}`).join(" و")}.
                  {" "}لا شيءَ تسجّله الآن في هذه الجلسة، ولا تُفتح جلسةٌ ثانية في اليوم نفسِه.
                </p>
                {waitingReadOnly && (
                  <button type="button" className="text-sky-800 underline underline-offset-2" data-testid="button-exec-other-day"
                    onClick={() => { setOtherDay(true); setDate(new Date(Date.parse(`${baghdadTodayYmd()}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)); }}>
                    تسجيل جلسةٍ ليومٍ آخر
                  </button>
                )}
              </div>
            )}
            {!waitingReadOnly && (<>
            {asg && recordable.length === 0 && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950" data-testid="exec-no-part">
                {asg.required.map((p) => { const v = asg.verdicts[p]; return v && !v.ok ? v.reasonAr : null; }).filter(Boolean).join(" · ") || "لا جزءَ تسجّله في هذه الخطّة."}
              </div>
            )}
            {asg && recordable.length > 1 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm rounded-md border bg-slate-50 px-2 py-1.5" data-testid="exec-parts">
                <span className="font-medium">أسجّل الآن:</span>
                {recordable.map((p) => (
                  <label key={p} className="flex items-center gap-1.5">
                    <Checkbox checked={chosen.includes(p)} onCheckedChange={(v) => setChosen((c) => (v ? Array.from(new Set([...c, p])) : c.filter((x) => x !== p)))}
                      data-testid={`exec-part-${p}`} /> {PART_LABELS[p]}
                  </label>
                ))}
              </div>
            )}
            {inAfterBlock && (
              <div className="rounded-md border border-sky-300 bg-sky-50 p-2 text-xs text-sky-950" data-testid="exec-after-block">
                اكتملت جلساتُ الخطّة ({q.data.totalSessions}) — هذه زيارةٌ للموجات الصادمة الباقية حتى يكتمل عددُها. بقيّةُ البنود «ليس دورَها» بلا سبب.
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">علّم ما نُفّذ وعدّل دقائقه إن اختلفت، واكتب سببَ ما لم يُنفَّذ. لا يُضاف جهازٌ ولا يُحذف بند — التعديلُ {asg ? "للمسؤول أو المشرف العام" : "للأخصائيّ"}.</p>
            {q.data.devices.map((d, i) => {
              const l = lines[i];
              if (!l) return null;
              const needleLocked = d.code === DRY_NEEDLING_DEVICE_CODE && !canNeedle;
              const banned = forbiddenOf(d);
              //  §4.hc — بندٌ من جزءٍ لا أسجّله: ظاهرٌ باهتٌ بمَن يسجّله، ولا يُرسَل.
              if (asg && !lineActive(d)) {
                return (
                  <div key={lineKeyOf(d)} className="rounded-md border border-dashed bg-slate-50 p-2 opacity-80" data-testid={`exec-line-locked-${lineKeyOf(d)}`}>
                    <div className="text-sm text-slate-600">{deviceLineName(d.nameAr ?? "", d.variantAr)} <span className="text-xs">({d.minutes ?? "—"} د في الخطّة)</span></div>
                    <div className="text-[11px] text-slate-700 mt-0.5">{lockedText(partOfLine(d))}</div>
                  </div>
                );
              }
              return (
                <div key={lineKeyOf(d)} className={`rounded-md border p-2 space-y-2 ${banned ? "bg-red-50/70 border-red-300" : doneOf(l) ? "bg-emerald-50/50 border-emerald-200" : "bg-white"}`} data-testid={`exec-line-${lineKeyOf(d)}`}>
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={doneOf(l)} disabled={needleLocked || Boolean(banned) || heatOff.has(d.deviceId)} onCheckedChange={(v) => set(i, { done: v === true })} data-testid={`exec-done-${lineKeyOf(d)}`} />
                    {deviceLineName(d.nameAr ?? "", d.variantAr)} <span className="text-xs text-muted-foreground">({d.minutes ?? "—"} د في الخطّة)</span>
                  </label>
                  {(d.parameters?.trim() || d.note?.trim()) && (
                    <div className="text-[11px] text-slate-700 bg-slate-50 border rounded px-2 py-1 whitespace-pre-line" data-testid={`exec-plan-note-${lineKeyOf(d)}`}>
                      {d.parameters?.trim() && <div><span className="font-medium">الإعدادات: </span>{d.parameters.trim()}</div>}
                      {d.note?.trim() && <div><span className="font-medium">ملاحظةُ الخطّة: </span>{d.note.trim()}</div>}
                    </div>
                  )}
                  {d.code === SHOCKWAVE_DEVICE_CODE && (
                    <p className="text-[11px] text-sky-900 m-0" data-testid={`exec-shockwave-rule-${lineKeyOf(d)}`}>قاعدةُ المركز: {SHOCKWAVE_CENTRE_RULE_AR}</p>
                  )}
                  {banned && (
                    <p className="text-[11px] text-red-800 m-0" data-testid={`exec-forbidden-${lineKeyOf(d)}`}>
                      ممنوعٌ الآن — {banned.reasonAr}. لا يُعلَّم «نُفّذ»: {DEVICE_FORBIDDEN_FIX_TEXT}.
                    </p>
                  )}
                  {outOfRange.has(lineKeyOf(d)) && (
                    <p className="text-[11px] text-muted-foreground m-0" data-testid={`exec-out-of-range-${lineKeyOf(d)}`}>{outOfRange.get(lineKeyOf(d))} — لا يُطلب سبب (يُنفَّذ إن أردت).</p>
                  )}
                  {isScheduled(d) && !outOfRange.has(lineKeyOf(d)) && (() => {
                    const st = stateOf(d);
                    return (
                      <p className={`text-[11px] ${st.due ? "text-sky-800 font-medium" : "text-muted-foreground"}`} data-testid={`exec-schedule-${lineKeyOf(d)}`}>
                        {st.due ? `موعدٌ دوريّ — يحين هذه الجلسة (المرّة ${st.done + 1}${d.times ? ` من ${d.times}` : ""})` : `${scheduleOffNote(st)} (يُنفَّذ إن أردت)`}
                      </p>
                    );
                  })()}
                  {afterBlock.has(lineKeyOf(d)) && !heatOff.has(d.deviceId) && (
                    <p className="text-[11px] text-sky-900 font-medium m-0" data-testid={`exec-after-block-${lineKeyOf(d)}`}>{AFTER_BLOCK_NOTE} — لا يُطلب سبب (يُنفَّذ إن أردت).</p>
                  )}
                  {d.centreUse === "adjunct" && !isScheduled(d) && !afterBlock.has(lineKeyOf(d)) && !outOfRange.has(lineKeyOf(d)) && (
                    <p className={`text-[11px] ${lineKeyOf(d) === turnId ? "text-violet-800 font-medium" : "text-muted-foreground"}`} data-testid={`exec-turn-${lineKeyOf(d)}`}>
                      {lineKeyOf(d) === turnId ? "مساعد — دورُه هذه الجلسة" : `${ADJUNCT_OFF_TURN_NOTE} (يُنفَّذ إن أردت)`}
                    </p>
                  )}
                  {heatOff.has(d.deviceId) && (
                    <p className="text-[11px] text-amber-800 font-medium m-0" data-testid={`exec-heat-off-${lineKeyOf(d)}`}>{SHOCKWAVE_DAY_HEAT_NOTE} — لا يُعلَّم «نُفّذ» ولا يُطلب سبب.</p>
                  )}
                  {needleLocked && <p className="text-[11px] text-amber-700">الإبرُ الجافة يعلّمها حاملُ «يطبّق الإبر الجافة» وحده.</p>}
                  <div className="grid grid-cols-3 gap-2">
                    <Input type="number" min={0} placeholder="الدقائق" value={l.minutes} disabled={!doneOf(l)}
                      onChange={(e) => set(i, { minutes: e.target.value })} data-testid={`exec-minutes-${lineKeyOf(d)}`} />
                    <Input className="col-span-2" placeholder={doneOf(l) || isOffTurn(lineKeyOf(d)) ? "ملاحظة (اختياري)" : "سببُ عدم التنفيذ *"} value={l.note}
                      onChange={(e) => set(i, { note: e.target.value })} data-testid={`exec-note-${lineKeyOf(d)}`} />
                  </div>
                </div>
              );
            })}
            {/* سطرُ «تمارين» المقفل يقول ذلك من قبل — فلا يتكرّر. */}
            {phases.length > 0 && asg && !recordsExercises && asg.required.includes("exercises") && !q.data.devices.some((d) => d.code === EXERCISE_DEVICE_CODE) && (
              <div className="rounded-md border border-dashed bg-slate-50 p-2 opacity-80" data-testid="exec-exercises-locked">
                <div className="text-sm text-slate-600">التمارين</div>
                <div className="text-[11px] text-slate-700 mt-0.5">{lockedText("exercises")}</div>
              </div>
            )}
            {phases.length > 0 && recordsExercises && (
              <div className="rounded-md border p-2 space-y-2 bg-slate-50/60" data-testid="exec-exercises">
                <div className="flex items-center gap-2 flex-wrap text-sm font-medium">
                  التمارين
                  <select className="rounded border bg-white px-2 py-1 text-xs" value={phasePos ?? ""} onChange={(e) => pickPhase(Number(e.target.value))}
                    data-testid="exec-phase">
                    {phases.map((p) => (
                      <option key={p.position} value={p.position}>{p.nameAr}{sessionRangeLabel(p, "ar") ? ` — ${sessionRangeLabel(p, "ar")}` : ""}</option>
                    ))}
                  </select>
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {exerciseDeviceOff ? (inAfterBlock ? `${AFTER_BLOCK_NOTE} — لا تُسجَّل التمارين` : "بندُ «تمارين» لم يُنفَّذ — لا تُسجَّل تمارينُه، وسببُه في البند") : `${arDigits(exLines.filter((x) => x.done).length)} من ${arDigits(exLines.length)} نُفّذ`}
                  </span>
                </div>
                {!phase?.exercises.length && <p className="text-[11px] text-muted-foreground">لا تمارينَ في هذه المرحلة.</p>}
                {!exerciseDeviceOff && phase?.exercises.map((x, i) => {
                  const l = exLines[i];
                  if (!l) return null;
                  return (
                    <div key={x.exerciseId} className={`rounded border px-2 py-1.5 space-y-1 ${l.done ? "bg-white" : "bg-red-50/60 border-red-200"}`} data-testid={`exec-ex-${x.exerciseId}`}>
                      <label className="flex items-start gap-2 text-sm">
                        <Checkbox className="mt-0.5" checked={l.done} onCheckedChange={(v) => setEx(i, { done: v === true })} data-testid={`exec-ex-done-${x.exerciseId}`} />
                        <span>{x.exercise.nameAr} <span className="text-[11px] text-muted-foreground">{doseLine(mergeDose(x.exercise, x), Boolean(x.exercise.perSide), "ar")}</span></span>
                      </label>
                      {!l.done && (
                        <Input className="h-8 text-xs" placeholder="سببُ عدم التنفيذ *" value={l.note} onChange={(e) => setEx(i, { note: e.target.value })}
                          data-testid={`exec-ex-note-${x.exerciseId}`} />
                      )}
                    </div>
                  );
                })}
                {allExercisesSkipped && (
                  <p className="text-[11px] text-red-700" data-testid="exec-ex-all-skipped">لم يُنفَّذ أيُّ تمرين — أزل علامةَ بند «تمارين» أعلاه واكتب سببه، أو علِّم ما نُفّذ.</p>
                )}
              </div>
            )}
            <div>
              <label className="text-sm font-medium">ملاحظة للأخصائيّ (اختياري — تصله تنبيهاً)</label>
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 bg-white"
                placeholder="مثال: يشكو ألماً في الركبة اليسرى" data-testid="exec-note-specialist" />
            </div>
            {/*  §4.hi — كلُّ ما أسجّله ممنوعٌ الآن: لا جلسةَ تُفتح بلا بندٍ منفّذ — يُقال لماذا الزرُّ معطَّل. */}
            {noneDone && q.data.devices.some((d) => lineActive(d) && forbiddenOf(d)) && !(recordsExercises && phases.length > 0) && (
              <p className="text-[11px] text-red-800 m-0" data-testid="exec-all-forbidden">لا بندَ تسجّله اليوم: ما أُسند إليك ممنوعٌ الآن حتى تُعدَّل الخطّة — لا تُفتح جلسةٌ بلا بندٍ منفّذ.</p>
            )}
            {openSession ? (
              <p className="text-sm" data-testid="exec-date-fixed"><span className="font-medium">تاريخ الجلسة:</span> {dayAr(openSession.date)} — تُكمَل الجلسةُ بتاريخها.</p>
            ) : (
              <div>
                <label className="text-sm font-medium">تاريخ الجلسة</label>
                <Input type="date" value={date} max={baghdadTodayYmd()} onChange={(e) => setDate(e.target.value)} className="mt-1 bg-white" data-testid="exec-date" />
                {!dateVerdict.ok && <p className="text-[11px] text-red-700 mt-1">{dateVerdict.message}</p>}
              </div>
            )}
            </>)}
          </div>
        )}
        {unackedChosen.length > 0 && !waitingReadOnly && (
          <p className="text-[11px] text-amber-900 m-0" data-testid="exec-unacked-hint">
            اضغط «قرأتُها» على النسخة الأحدث لجزء {unackedChosen.map((p) => `«${PART_LABELS[p]}»`).join(" و")} أوّلاً — ثمّ يُحفظ.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{waitingReadOnly ? "إغلاق" : "إلغاء"}</Button>
          {!waitingReadOnly && <Button disabled={m.isPending || !q.data || noneDone || noPart || unackedChosen.length > 0 || missingReason || allExercisesSkipped || (!openSession && !dateVerdict.ok) || Boolean(waitingOther && date === waitingOther.date)
            || (q.data.origin === "opus" && (q.data.executionVersion ?? null) !== shownVersion)} onClick={() => m.mutate(undefined)} data-testid="button-finish-session">
            {m.isPending ? "جارٍ الحفظ…" : openSession ? "إكمال الجلسة" : "إنهاء الجلسة"}
          </Button>}
        </DialogFooter>
        <SameDayConfirmDialog prompt={sameDay} pending={m.isPending} onCancel={() => setSameDay(null)} onConfirm={() => m.mutate({ confirmSameDay: true })} />
      </DialogContent>
    </Dialog>
  );
}

// ══ سجلُّ جلسات الخطّة — ما نُفّذ وما لم يُنفَّذ، والإلغاءُ للمسؤول والمشرف العام ═══════════════════════════════
interface SessionItem { deviceId: number; variantKey?: string; variantAr?: string | null; plannedMinutes: number | null; done: boolean; minutes: number | null; note: string | null; nameAr: string; offTurn?: boolean }
interface SessionExercise { exerciseId: number; done: boolean; note: string | null; nameAr: string }
interface SessionRow {
  id: number; sessionDate: string; shift: string; executedByName: string | null; visitId: number | null; noteToSpecialist: string | null;
  cancelledAt: string | null; cancelledByName: string | null; cancelReason: string | null; items: SessionItem[];
  /** §4.dr — تمارينُ المرحلة في الجلسة (فارغةٌ لجلسةٍ قبل ترحيل ١٣٤). */
  exercises?: SessionExercise[]; phasePosition?: number | null;
  /** §4.hb D9 — نسخةُ خطّة Opus التي نُفّذت عليها الجلسة. */
  planVersion?: number | null;
  /** §4.hc — أجزاءُ جلسة Bionic AI: مَن سجّل كلَّ جزء، وما ينقصها. */
  parts?: { part: PlanPart; recordedByName: string | null; recordedAt: string | null; via: string; planVersion: number | null }[];
  missingParts?: PlanPart[];
}

export function PlanSessionsHistory({ planId }: { planId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery<{ sessions: SessionRow[]; canExecute: boolean; canCancel: boolean }>({
    queryKey: [`/api/physio/plans/${planId}/sessions`],
    queryFn: async () => (await apiRequest("GET", `/api/physio/plans/${planId}/sessions`)).json(),
  });
  const [cancelling, setCancelling] = useState<SessionRow | null>(null);
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/physio/sessions/${cancelling!.id}/cancel`, { reason: reason.trim() })).json(),
    onSuccess: () => {
      toast({ title: "أُلغيت الجلسة", description: "وحُذفت زيارتُها وأُعيد العدّاد" });
      qc.invalidateQueries({ queryKey: [`/api/physio/plans/${planId}/sessions`] });
      setCancelling(null); setReason("");
    },
    onError: (e) => toast({ title: "خطأ", description: errText(e), variant: "destructive" }),
  });
  if (q.isLoading) return <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>;
  const rows = q.data?.sessions ?? [];
  if (!rows.length) return <p className="text-sm text-muted-foreground" data-testid="plan-sessions-empty">لم تُنفَّذ جلسةٌ بعد.</p>;
  return (
    <div className="space-y-2" data-testid="plan-sessions">
      {rows.map((s) => (
        <div key={s.id} className={`rounded-md border p-2 text-sm ${s.cancelledAt ? "bg-zinc-50 opacity-70" : "bg-white"}`} data-testid={`plan-session-${s.id}`}>
          <div className="flex items-center gap-2 flex-wrap">
            <b>{s.sessionDate}</b>
            <span className="text-xs text-muted-foreground">{s.shift === "evening" ? "مسائي" : "صباحي"} · {s.executedByName ?? "—"}</span>
            {s.planVersion ? <span className="rounded-full bg-violet-50 text-violet-800 border border-violet-200 px-1.5 text-[11px]" data-testid={`session-version-${s.id}`}>النسخة {arDigits(s.planVersion)}</span> : null}
            {s.cancelledAt && <span className="text-xs text-red-700">ملغاة — {s.cancelledByName ?? ""}: {s.cancelReason}</span>}
            {!s.cancelledAt && (s.missingParts?.length ?? 0) > 0 && (
              <span className="rounded-full bg-amber-100 text-amber-900 px-1.5 text-[11px]" data-testid={`session-missing-${s.id}`}>
                لم يُسجَّل جزءُ {s.missingParts!.map((p) => `«${PART_LABELS[p]}»`).join(" و")}
              </span>
            )}
            {!s.cancelledAt && q.data?.canCancel && (
              <Button size="sm" variant="ghost" className="ms-auto h-7 text-destructive print:hidden" onClick={() => { setCancelling(s); setReason(""); }}
                data-testid={`button-cancel-session-${s.id}`}>إلغاء الجلسة</Button>
            )}
          </div>
          {(s.parts?.length ?? 0) > 0 && (
            <div className="text-[11px] text-muted-foreground mt-0.5" data-testid={`session-parts-${s.id}`}>
              {s.parts!.map((x) => `${PART_LABELS[x.part]}: ${x.recordedByName ?? "—"}${x.via === "substitute" ? " (بديل)" : ""}`).join(" · ")}
            </div>
          )}
          <ul className="mt-1 space-y-0.5">
            {s.items.map((i) => (
              <li key={lineKeyOf(i)} className={i.done ? "" : i.offTurn ? "text-muted-foreground" : "text-red-700"} data-testid={`session-item-${s.id}-${lineKeyOf(i)}`}>
                {i.done ? "✓" : i.offTurn ? "↻" : "✗"} {deviceLineName(i.nameAr, i.variantAr)}
                {i.done && i.minutes != null ? ` — ${i.minutes} د` : ""}
                {i.done && i.plannedMinutes != null && i.minutes != null && i.minutes !== i.plannedMinutes ? ` (الخطّة ${i.plannedMinutes})` : ""}
                {i.note ? ` — ${i.note}` : ""}
              </li>
            ))}
          </ul>
          {(s.exercises?.length ?? 0) > 0 && (
            <details className="mt-1 text-xs" data-testid={`session-exercises-${s.id}`}>
              <summary className="cursor-pointer">
                التمارين{s.phasePosition ? ` (المرحلة ${arDigits(s.phasePosition)})` : ""}: نُفّذ {arDigits(s.exercises!.filter((x) => x.done).length)} من {arDigits(s.exercises!.length)}
                {s.exercises!.some((x) => !x.done) && <span className="text-red-700"> — لم يُنفَّذ {arDigits(s.exercises!.filter((x) => !x.done).length)}</span>}
              </summary>
              <ul className="mt-1 space-y-0.5 ps-3">
                {s.exercises!.map((x) => (
                  <li key={x.exerciseId} className={x.done ? "" : "text-red-700"}>{x.done ? "✓" : "✗"} {x.nameAr}{x.note ? ` — ${x.note}` : ""}</li>
                ))}
              </ul>
            </details>
          )}
          {s.noteToSpecialist && <div className="mt-1 text-xs rounded bg-amber-50 border border-amber-200 p-1.5">ملاحظة للأخصائيّ: {s.noteToSpecialist}</div>}
        </div>
      ))}
      <Dialog open={cancelling !== null} onOpenChange={(v) => { if (!v) setCancelling(null); }}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader><DialogTitle>إلغاء جلسة {cancelling?.sessionDate}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">تُحذف زيارتُها من ملفّ المريض (فتعود الجلسةُ المدفوعة) ويُنقَص عدّادُ الأجهزة إن كان قد زاد. والجلسةُ تبقى ظاهرةً ملغاةً بسببها.</p>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="سببُ الإلغاء *" className="bg-white" data-testid="input-cancel-session-reason" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCancelling(null)}>رجوع</Button>
            <Button variant="destructive" disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()} data-testid="button-confirm-cancel-session">إلغاء الجلسة</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ══ ما اختلف عن الخطّة — لكاتبي الخطط (آخر ثلاثين يوماً) ═══════════════════════════════════════════════════
interface DeviationRow {
  id: number; planId: number; sessionDate: string; executedByName: string | null; noteToSpecialist: string | null;
  patientName: string; patientCode: string | null; titleAr: string; titleEn?: string | null; branchName: string | null;
  differences: { done: boolean; minutes: number | null; plannedMinutes: number | null; note: string | null; nameAr: string; kind?: "exercise" | "missing_part" }[];
}

export function DeviationsList() {
  const q = useQuery<{ sessions: DeviationRow[] }>({
    queryKey: ["/api/physio/deviations"],
    queryFn: async () => (await apiRequest("GET", "/api/physio/deviations")).json(),
  });
  if (q.isLoading) return <div className="text-sm text-muted-foreground p-3">جارٍ التحميل…</div>;
  const rows = q.data?.sessions ?? [];
  if (!rows.length) return <div className="rounded-lg border bg-white p-4 text-sm text-muted-foreground mt-2" data-testid="deviations-empty">لا اختلافَ عن الخطط في آخر ثلاثين يوماً.</div>;
  return (
    <div className="space-y-2 mt-2" data-testid="deviations-list">
      <p className="text-[11px] text-muted-foreground">جلساتٌ لم يُنفَّذ فيها بندٌ أو تمرين، أو اختلفت دقائقُها عن الخطّة، أو كتب المنفّذُ فيها ملاحظة — آخر ثلاثين يوماً.</p>
      {rows.map((r) => (
        <Link key={r.id} href={`/physio/plans/${r.planId}`} className="block rounded-lg border bg-white px-3 py-2.5 hover:border-primary/40 hover:bg-slate-50" data-testid={`deviation-row-${r.id}`}>
          <div className="flex items-center gap-2 flex-wrap text-sm">
            <span className="font-semibold">{r.patientName}{r.patientCode ? ` (${r.patientCode})` : ""}</span>
            <span>— {protocolTitleBoth(r.titleAr, r.titleEn)}</span>
          </div>
          <div className="text-[11px] text-muted-foreground">{r.sessionDate} · {r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · نفّذها {r.executedByName ?? "—"}</div>
          <ul className="mt-1 text-sm">
            {r.differences.map((d, i) => (
              <li key={i} className={d.done ? "text-amber-800" : "text-red-700"}>
                {d.done ? `${d.nameAr}: ${d.minutes} د بدل ${d.plannedMinutes}` : d.kind === "missing_part" ? d.nameAr : d.kind === "exercise" ? `لم يُنفَّذ تمرين «${d.nameAr}»` : `لم يُنفَّذ ${d.nameAr}`}{d.note ? ` — ${d.note}` : ""}
              </li>
            ))}
          </ul>
          {r.noteToSpecialist && <div className="mt-1 text-xs rounded bg-amber-50 border border-amber-200 p-1.5">ملاحظة للأخصائيّ: {r.noteToSpecialist}</div>}
        </Link>
      ))}
    </div>
  );
}
