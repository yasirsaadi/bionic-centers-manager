// **أوراقُ خطّة Bionic AI الثلاث** (§4.hj — قرارُ المالك ٨) — `/physio-plan-sheet/print?plan=&sheet=file|devices|exercises`.
//
// كلُّ ورقةٍ **من لقطة النسخة النافذة وحدها** (`PlanSnapshot`) بترويسة الفرع وشعاره ورقمِ النسخة وبصمتها وأرقامِ الصفحات، بلونها:
//   (أ) نسخةُ الملفّ — ملخّصُ المعاينة والخطّةُ والمراحلُ والأجهزةُ والممنوعُ ولوحُ الإسناد والمصادرُ وسطرا التوقيع؛
//   (ب) ورقةُ الأجهزة — شريطُ التوقّف الأحمر وجدولُ الأجهزة بموديل BTL وبرنامجه وقيمه ومربّعاتُ الجلسات ١..ن؛
//   (ج) ورقةُ التمارين — التمارينُ مرحلةً مرحلة بجرعتها و«توقّف إذا» ومربّعاتها، والصورُ في الصفحات التالية.
// **والطباعةُ تُسجَّل** بنسختها (`…/printed`) — وطباعةُ حامل الجزء ورقتَه إقرارٌ بالنسخة يُطفئ لافتتَه. والتقطيعُ بالقياس (`packRowsIntoPages`).
import { patientPrintFileBase } from "@shared/print_file_name";
import { homeDoseAr } from "@shared/physio_exercise_dose";
import { snapLineKey } from "@shared/physio_device_variant";
import { deviceFrequencyAr, planSchedule } from "@shared/physio_plan_schedule";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { usePrintAction } from "@/hooks/use-print-action";
import { waitForImagesAndFonts } from "@/lib/print_pdf";
import { apiRequest } from "@/lib/queryClient";
import { intakeHeader } from "@shared/intake_sheet";
import { packRowsIntoPages } from "@shared/print_pages";
import { forbiddenLine, type PlanSnapshot, type SnapDevice, type SnapExercise } from "@shared/physio_plan_versions";
import { isPlanSheet, SHEET_TITLES, type PlanSheet } from "@shared/physio_plan_sheets";
import { PART_LABELS, type PlanPart } from "@shared/physio_plan_assignment";
import { phaseForSession } from "@shared/physio_plans";
import { textLines } from "@shared/physio_exercises";
import { btlModelById, unitAr } from "@shared/btl_devices";
import { protocolTitleBoth } from "@shared/medical_terms_en";
import { arText } from "@/lib/opus_agent";
import { DEVICE_INTERNAL_PROGRAM_AR } from "@shared/physio_plan_view";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

const SAFETY_MM = 10;
const GAP_MM = 2.5;
const stamp = (d: Date) => d.toLocaleDateString("en-GB", { timeZone: "Asia/Baghdad", day: "2-digit", month: "2-digit", year: "numeric" });
const dayOf = (iso: string | null | undefined) => (iso ? stamp(new Date(iso)) : "—");
const USE_AR: Record<string, string> = { core: "أساسيّ", adjunct: "مساعد" };
const VIA_HOW: Record<string, string> = { approval: "الاعتماد", direct_edit: "تعديلٌ مباشر", opus_revision: "تعديلٌ من Bionic AI" };

interface SheetData {
  sheet: PlanSheet; part: PlanPart | null; version: number; versionId: number; snapshotHash: string; how: string; reason: string | null;
  versionAt: string | null; versionBy: string | null; snapshot: PlanSnapshot; sessionsSoFar?: number;
  /** سليم Q7 (§4.iq) — قيودُ ما بعد العملية بنهايتها وتنبيهاتُها. */ postOp?: { constraints: string[]; cautions: string[];
    /** §4.iq (البند ٠ من المراجعة) — مرحلةٌ أعفاها تقديرُ الزمن وحده: لا تُبدأ قبل يومها. */ phaseNotBefore?: { position: number; notBefore: string; labelsAr: string[] }[] };
  plan: { id: number; titleAr: string; status: string; branchName: string | null; patient: { id: number; name: string | null; code: string | null } };
  parts: { part: PlanPart; assignee: { id: number; name: string | null } | null; assignedByName: string | null; assignedAt: string | null; assignedVersion: number | null }[];
  substitutions: { id: number; substituteName: string | null; assigneeName: string | null; part: PlanPart | null; dateFrom: string; dateTo: string }[];
  acks: Partial<Record<PlanPart, { userId: number; name: string | null; lastVersion: number | null; lastHow: string | null; needsAck: boolean }[]>> | null;
  exam: { id: number; doctorName: string | null; chiefComplaint: string | null; diagnosis: string | null; signedAt: string | null } | null;
  holder: boolean;
}

const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};
//  جرعةُ المرحلة ثمّ جرعةُ البطاقة من المكتبة (`cardDose` — طلبُ المالك ٢٠٢٦-١٢-٠١): كانت الورقةُ تكتب «—» لأكثر التمارين.
type SheetExercise = SnapExercise & { cardDose?: { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null; perSide?: boolean; doseNote: string | null } | null };
const doseOf = (raw: SheetExercise): string => {
  //  §4.ib — القرارُ المنظّم: جرعةُ الزيارة أرقاماً وملاحظتُها ثمّ تكرارُ البيت منفصلاً — لا نصَّ بطاقةٍ يجمعهما.
  if (raw.doseStructured) {
    const cd = raw.card?.dose ?? raw.cardDose ?? null;
    const side = cd?.perSide ? " لكلّ جانب" : "";
    //  الأرقامُ الغائبة من البطاقة (كالنصّ القديم) — ونصُّ البطاقة لا يُنقل.
    const sets = raw.sets ?? cd?.sets ?? null, reps = raw.reps ?? cd?.reps ?? null, hold = raw.holdSeconds ?? cd?.holdSeconds ?? null, rest = raw.restSeconds ?? cd?.restSeconds ?? null;
    const visit = [sets && reps ? `${arText(sets)} × ${arText(reps)}${side}` : sets ? `${arText(sets)} مجموعات` : reps ? `${arText(reps)} تكرار${side}` : null,
      hold ? `ثبات ${arText(hold)} ث` : null, rest ? `راحة ${arText(rest)} ث` : null, raw.visitNote?.trim() || null].filter(Boolean).join(" · ");
    const home = raw.home ? homeDoseAr(raw.home) : null;
    return [visit ? `في الزيارة: ${visit}` : null, home ? `في البيت: ${home}` : "لا بيت"].filter(Boolean).join(" — ");
  }
  const c = raw.card?.dose ?? raw.cardDose ?? null;
  const x = { sets: raw.sets ?? c?.sets ?? null, reps: raw.reps ?? c?.reps ?? null, holdSeconds: raw.holdSeconds ?? c?.holdSeconds ?? null,
    restSeconds: raw.restSeconds ?? c?.restSeconds ?? null, doseNote: raw.doseNote ?? c?.doseNote ?? null };
  const side = c?.perSide ? " لكلّ جانب" : "";
  const bits = [x.sets && x.reps ? `${arText(x.sets)} × ${arText(x.reps)}${side}` : x.sets ? `${arText(x.sets)} مجموعات` : x.reps ? `${arText(x.reps)} تكرار${side}` : null,
    x.holdSeconds ? `ثبات ${arText(x.holdSeconds)} ث` : null, x.restSeconds ? `راحة ${arText(x.restSeconds)} ث` : null, x.doseNote];
  return bits.filter(Boolean).join(" · ") || "—";
};
//  §4.ia — الموعدُ من الجدول الفعليّ (التناوبُ والدوريُّ وما بعد الزيارات) — النصُّ نفسُه في «الخطّة كاملة» وملخّص التجربة.
const schedOf = (d: SnapDevice, s: PlanSnapshot) => deviceFrequencyAr(snapLineKey(d), planSchedule(s)); // §4.is — بالسطر
const btlOf = (d: SnapDevice): string | null => {
  if (!d.btl) return null;
  const model = d.btl.modelNameAr ?? btlModelById(d.btl.modelId)?.nameAr ?? d.btl.modelNameEn ?? "";
  const vals = d.btl.fallback.map((f) => `${f.labelAr ?? f.key}: ${arText(f.value)} ${unitAr(f.unit)}`).join("، ");
  return [model, d.btl.program ? `البرنامج ${d.btl.program}` : null, vals || null].filter(Boolean).join(" · ");
};
//  تقريرُ وكيل المتصفّح — العلامةُ المكتوبة في أوّل السطر تُنزع قبل أن تضع الورقةُ علامتَها («• •»).
const lines = textLines;

export default function PhysioPlanSheetPrint() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const planId = Number(params.get("plan") ?? 0);
  const rawSheet = params.get("sheet");
  const sheet: PlanSheet = isPlanSheet(rawSheet) ? rawSheet : "file";
  const { data, isLoading, error } = useQuery<SheetData>({
    queryKey: [`/api/physio/plans/${planId}/sheets/${sheet}`],
    queryFn: async () => (await apiRequest("GET", `/api/physio/plans/${planId}/sheets/${sheet}`)).json(),
    enabled: planId > 0, retry: false,
  });
  const s = data?.snapshot;
  //  ══ ورقةُ التمارين: **المرحلةُ الحاليّة وحدها** افتراضاً (طلبُ المالك ٢٠٢٦-١٢-٠١ «بسّطها ليقرأها المنفّذ ويطبّقها») — بعدد الجلسات المنفَّذة،
  //  والمنفّذُ يختار مرحلةً أخرى أو «كلّ المراحل». ══
  const [phaseSel, setPhaseSel] = useState<"current" | "all" | number>("current");
  //  مراجعةُ Codex على #817 — بقاعدة التنفيذ نفسِها (`phaseForSession`: بعد آخر نطاقٍ الأخيرةُ لا الأولى)، وعددُ الجلسات من ردّ الورقة نفسِه.
  const currentPhasePos = useMemo(() => (s ? phaseForSession(s.phases, (data?.sessionsSoFar ?? 0) + 1) ?? s.startingPhase ?? null : null), [s, data?.sessionsSoFar]);
  const shownPhases = useMemo(() => {
    if (!s) return [];
    if (phaseSel === "all") return s.phases;
    const pos = phaseSel === "current" ? currentPhasePos : phaseSel;
    return s.phases.filter((p) => p.position === pos);
  }, [s, phaseSel, currentPhasePos]);
  const goBack = () => {
    if (window.opener && !window.opener.closed) { window.close(); return; }
    if (window.history.length > 1) { window.history.back(); return; }
    navigate(planId > 0 ? `/physio/plans/${planId}` : "/");
  };

  //  ══ صفوفُ الورقة — كلُّ صفٍّ كتلةٌ لا تُقسم بين صفحتين. ══
  const rows: { key: string; node: React.ReactNode }[] = useMemo(() => {
    if (!data || !s) return [];
    const out: { key: string; node: React.ReactNode }[] = [];
    const stopBox = (s.texts.stopRulesAr || s.forbidden.length > 0) && (
      <div className="ps-stop" data-testid="ps-stop">
        <div className="ps-stop-t">توقّف فوراً وأبلغ الأخصائيّ إذا:</div>
        {lines(s.texts.stopRulesAr).map((l, i) => <div key={i}>• {l}</div>)}
        {s.forbidden.length > 0 && <div className="ps-forbid">{forbiddenLine(s.forbidden)}</div>}
      </div>
    );
    //  سليم Q7 (§4.iq) — قيودُ ما بعد العملية بنهايتها، بعد «توقّف فوراً» في كلّ ورقة.
    const postOpBox = data.postOp && (data.postOp.constraints.length > 0 || data.postOp.cautions.length > 0) ? (
      <div className="ps-stop" data-testid="ps-postop">
        <div className="ps-stop-t">قيودُ ما بعد العملية:</div>
        {data.postOp.constraints.map((l, i) => <div key={`c${i}`}>• {l}</div>)}
        {data.postOp.cautions.map((l, i) => <div key={`w${i}`}>• تنبيه: {l}</div>)}
      </div>
    ) : null;
    const ticks = (n: number | null, label: string) => n && n > 0 ? (
      <div className="ps-block" data-testid="ps-ticks">
        <div className="ps-h">{label}</div>
        <div className="ps-ticks">{Array.from({ length: Math.min(n, 120) }, (_, i) => <span key={i} className="ps-tick"><i>{arText(i + 1)}</i></span>)}</div>
      </div>
    ) : null;
    const dose = (
      <div className="ps-facts" data-testid="ps-dose">
        <span>الجلسات: <b>{s.totalSessions ? arText(s.totalSessions) : "—"}</b></span>
        <span>في الأسبوع: <b>{s.sessionsPerWeek ? arText(s.sessionsPerWeek) : "—"}</b></span>
        <span>مدّة الجلسة: <b>{s.sessionMinutes ? `${arText(s.sessionMinutes)} د` : "—"}</b></span>
        <span>يبدأ من: <b>المرحلة {arText(s.startingPhase)}</b></span>
        {s.track?.nameAr && <span>المسار: <b>{s.track.nameAr}</b></span>}
      </div>
    );
    const deviceTable = (brief: boolean) => (
      <div className="ps-block" data-testid="ps-devices">
        <div className="ps-h">الأجهزة</div>
        {s.devices.filter((d) => d.deviceCode !== "exercise").length === 0 ? <div className="ps-muted">لا جهاز.</div> : (
          <table className="ps-table">
            <thead><tr><th>الجهاز</th><th className="ps-nw">الاستعمال</th><th className="ps-nw">الدقائق</th><th className="ps-nw">الموعد</th>{!brief && <th>الإعدادات (BTL)</th>}</tr></thead>
            <tbody>
              {s.devices.filter((d) => d.deviceCode !== "exercise").map((d) => (
                <tr key={snapLineKey(d)} data-testid={`ps-device-${snapLineKey(d)}`}>
                  <td><b>{d.nameAr}</b>{!brief && d.note ? <div className="ps-small">{d.note}</div> : null}</td>
                  <td className="ps-nw">{USE_AR[d.use] ?? d.use}</td>
                  <td className="ps-nw">{d.minutes ? arText(d.minutes) : "—"}</td>
                  <td>{schedOf(d, s)}</td>
                  {!brief && <td className="ps-small">{btlOf(d) ?? (d.parameters || DEVICE_INTERNAL_PROGRAM_AR)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    );
    //  **مرحلةً مرحلة، وكلُّ تمرينٍ صفٌّ مستقلّ** — في ورقة التمارين (بخطواته و«توقّف إذا» ومربّعه) وفي نسخة الملفّ (اسمُه وجرعتُه):
    //  فمرحلةٌ أطولُ من صفحة (الرباطُ الصليبيّ بأربعٍ وثمانين جلسة) تنقسم بين الصفحات ولا تُقَصّ ولا تُخلّ بترقيمها.
    const pushPhaseRows = (p: PlanSnapshot["phases"][number], full: boolean) => {
      const grid = full ? "ps-exgrid" : "ps-exgrid ps-exgrid2";
      out.push({ key: `ph-${p.position}`, node: (
        <div className="ps-phead" data-testid={`ps-phase-${p.position}`}>
          <div className="ps-h">المرحلة {arText(p.position)}: {p.nameAr}{p.sessionFrom && p.sessionTo ? <span className="ps-muted"> — الجلسات {arText(p.sessionFrom)}–{arText(p.sessionTo)}</span> : null}</div>
          {(() => { const nb = data.postOp?.phaseNotBefore?.find((x) => x.position === p.position);
            return nb ? <div className="ps-small ps-red" data-testid={`ps-not-before-${p.position}`}><b>لا تُبدأ هذه المرحلة قبل {nb.notBefore}</b> — {nb.labelsAr.join("؛ ")}</div> : null; })()}
          {p.goals && <div className="ps-small"><b>الأهداف: </b>{p.goals}</div>}
          {p.exercises.length > 0 && (full
            ? <div className="ps-exrow ps-exhead"><span /><span>التمرين</span><span>الجرعة</span><span>توقّف إذا</span><span>✓</span></div>
            : <div className={`${grid} ps-exhead`}><span>التمرين</span><span>الجرعة</span></div>)}
          {p.exercises.length === 0 && <div className="ps-muted">لا تمارين.</div>}
        </div>
      ) });
      for (const x of p.exercises) out.push({ key: `ex-${p.position}-${x.exerciseId}`, node: full ? (() => {
        //  **صفٌّ واحد مقروء**: صورةٌ صغيرة، والاسمُ وسطران من الخطوات، والجرعةُ بارزة، و«توقّف إذا»، ومربّعُ التنفيذ.
        const img = ((x.card?.images ?? []) as any[]).find((i) => i?.url);
        //  واقعةُ ٣٢٩٠ — التعليماتُ المعدَّلة لقيدٍ في المعاينة تحلّ محلَّ خطوات البطاقة.
        const steps = lines((x as any).adaptedAr || x.card?.steps).slice(0, 2);
        return (
          <div className="ps-exrow" data-testid={`ps-ex-${p.position}-${x.exerciseId}`}>
            <span className="ps-thumb">{img ? <img src={img.url} alt={x.nameAr} /> : null}</span>
            <span className="ps-exmain"><b className="ps-exname">{x.nameAr}</b>
              {steps.length > 0 && <span className="ps-small ps-blk">{steps.join(" · ")}</span>}
              {x.note ? <span className="ps-small ps-blk ps-note">{x.note}</span> : null}</span>
            <span className="ps-exdose">{doseOf(x)}</span>
            <span className="ps-small ps-red">{x.card?.stopIf ?? "—"}</span>
            <span className="ps-cb"><span className="ps-box" /></span>
          </div>
        );
      })() : (
        <div className={grid} data-testid={`ps-ex-${p.position}-${x.exerciseId}`}>
          <span><b>{x.nameAr}</b>{full && ((x as any).adaptedAr || x.card?.steps) ? <span className="ps-small ps-blk">{lines((x as any).adaptedAr || x.card?.steps).slice(0, 4).join(" · ")}</span> : null}{x.note ? <span className="ps-small ps-blk">{x.note}</span> : null}</span>
          <span>{doseOf(x)}</span>
          {full && <span className="ps-small ps-red">{x.card?.stopIf ?? "—"}</span>}
          {full && <span className="ps-cb"><span className="ps-box" /></span>}
        </div>
      ) });
      if (p.progressCriteria) out.push({ key: `pc-${p.position}`, node: <div className="ps-small ps-pc"><b>معاييرُ الانتقال من المرحلة {arText(p.position)}: </b>{p.progressCriteria}</div> });
    };
    if (sheet === "devices") {
      if (stopBox) out.push({ key: "stop", node: stopBox });
      if (postOpBox) out.push({ key: "postop", node: postOpBox });
      out.push({ key: "dose", node: dose });
      out.push({ key: "devices", node: deviceTable(false) });
      if (s.texts.precautionsAr) out.push({ key: "prec", node: <div className="ps-block"><div className="ps-h">الاحتياطات</div><div className="ps-pre">{s.texts.precautionsAr}</div></div> });
      const t = ticks(s.totalSessions, "الجلسات — علّم مربّع كلّ جلسة نُفّذت فيها الأجهزة");
      if (t) out.push({ key: "ticks", node: t });
    } else if (sheet === "exercises") {
      if (stopBox) out.push({ key: "stop", node: stopBox });
      if (postOpBox) out.push({ key: "postop", node: postOpBox });
      out.push({ key: "dose", node: dose });
      //  المرحلةُ المختارة وحدها (الحاليّةُ افتراضاً)، وصورةُ كلّ تمرينٍ في صفّه — لا صفحاتِ صورٍ منفصلة ولا البرنامجَ المنزليّ (له ورقتُه).
      for (const p of shownPhases) pushPhaseRows(p, true);
      const t = ticks(s.totalSessions, "الجلسات — علّم مربّع كلّ جلسة نُفّذت فيها التمارين");
      if (t) out.push({ key: "ticks", node: t });
    } else {
      if (postOpBox) out.push({ key: "postop", node: postOpBox });
      if (data.exam) out.push({ key: "exam", node: (
        <div className="ps-block" data-testid="ps-exam">
          <div className="ps-h">المعاينة التي بُنيت عليها النسخة</div>
          <div className="ps-small">بتاريخ {dayOf(data.exam.signedAt)}{data.exam.doctorName ? ` — ${data.exam.doctorName}` : ""}</div>
          {data.exam.diagnosis && <div><b>التشخيص: </b>{data.exam.diagnosis}</div>}
          {data.exam.chiefComplaint && <div className="ps-small"><b>الشكوى: </b>{data.exam.chiefComplaint}</div>}
        </div>
      ) });
      out.push({ key: "dose", node: dose });
      if (s.forbidden.length > 0) out.push({ key: "forb", node: <div className="ps-stop"><div className="ps-forbid">{forbiddenLine(s.forbidden)}</div></div> });
      out.push({ key: "assign", node: (
        <div className="ps-block" data-testid="ps-assignment">
          <div className="ps-h">الاعتمادُ والإسناد</div>
          <div className="ps-small">النسخة {arText(data.version)} — {VIA_HOW[data.how] ?? data.how}{data.versionBy ? ` — ${data.versionBy}` : ""} — {dayOf(data.versionAt)}{data.reason ? ` — السبب: ${data.reason}` : ""}</div>
          <table className="ps-table">
            <thead><tr><th>الجزء</th><th>المُسنَد</th><th>أسنده</th><th>الإقرار بالنسخة {arText(data.version)}</th></tr></thead>
            <tbody>
              {data.parts.map((p) => {
                const acks = data.acks?.[p.part] ?? [];
                return (
                  <tr key={p.part} data-testid={`ps-assign-${p.part}`}>
                    <td>{PART_LABELS[p.part]}</td>
                    <td>{p.assignee?.name ?? "بانتظار الإسناد"}</td>
                    <td className="ps-small">{p.assignedByName ?? "—"}{p.assignedAt ? ` · ${dayOf(p.assignedAt)}` : ""}{p.assignedVersion ? ` · النسخة ${arText(p.assignedVersion)}` : ""}</td>
                    <td className="ps-small">{data.acks ? (acks.length ? acks.map((a) => `${a.name ?? "—"}: ${a.needsAck ? "لم يقرّ" : "يعمل على الأحدث"}`).join("، ") : "—") : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {data.substitutions.length > 0 && <div className="ps-small">البدلاء: {data.substitutions.map((x) => `${x.substituteName ?? "—"} عن ${x.assigneeName ?? "—"} (${x.part ? PART_LABELS[x.part] : "الأجزاء كلّها"}) ${x.dateFrom}–${x.dateTo}`).join("؛ ")}</div>}
        </div>
      ) });
      out.push({ key: "devices", node: deviceTable(true) });
      for (const p of s.phases) pushPhaseRows(p, false);
      const texts: [string, string | null][] = [["الأهداف", s.texts.goalsAr], ["الاحتياطات", s.texts.precautionsAr], ["قواعد التوقّف", s.texts.stopRulesAr], ["البرنامج المنزليّ", s.texts.homeProgramAr]];
      for (const [label, t] of texts) if (t) out.push({ key: `t-${label}`, node: <div className="ps-block"><div className="ps-h">{label}</div><div className="ps-pre">{t}</div></div> });
      if (s.sources.length) out.push({ key: "src", node: (
        <div className="ps-block"><div className="ps-h">المصادر</div>{s.sources.map((x, i) => <div key={i} className="ps-small" dir="ltr" style={{ textAlign: "left" }}>{arText(i + 1)}. {x.title}</div>)}</div>
      ) });
      out.push({ key: "sign", node: (
        <div className="ps-sign" data-testid="ps-sign">
          <div>المعتمِد: ................................ التوقيع: ............</div>
          <div>أخصائيّ العلاج الطبيعي: ................. التوقيع: ............</div>
        </div>
      ) });
    }
    return out;
  }, [data, s, sheet, shownPhases]);

  //  ══ القياسُ ثمّ التقطيع — كورقة تمارين البيت. ══
  const [counts, setCounts] = useState<number[] | null>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setCounts(null); }, [data, shownPhases]);
  useLayoutEffect(() => {
    if (counts || !data || !rows.length || !measureRef.current) return;
    let cancelled = false;
    const run = async () => {
      await waitForImagesAndFonts();
      const root = measureRef.current;
      if (cancelled || !root) return;
      const probe = document.createElement("div");
      probe.style.cssText = "position:absolute;visibility:hidden;height:100mm;width:1px";
      document.body.appendChild(probe);
      const mm = probe.getBoundingClientRect().height / 100;
      probe.remove();
      const h = (sel: string) => root.querySelector(sel)?.getBoundingClientRect().height ?? 0;
      const heights = Array.from(root.querySelectorAll(".ps-row")).map((el) => el.getBoundingClientRect().height + GAP_MM * mm);
      const inner = (297 - 18 - SAFETY_MM) * mm;
      const fixed = h(".ps-foot") + 2 * GAP_MM * mm + 4;
      if (!cancelled) setCounts(packRowsIntoPages(heights, { first: Math.max(inner - h(".ps-first") - fixed, 0), rest: inner - h(".ps-cont") - fixed, tail: 0 }));
    };
    void run();
    return () => { cancelled = true; };
  }, [counts, data, rows]);

  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(Math.min(1, (window.innerWidth - 16) / ((210 * 96) / 25.4)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const collect = () => Array.from(document.querySelectorAll<HTMLElement>(".ps-pages .ps-page"));
  const printer = usePrintAction({ ready: Boolean(counts) && rows.length > 0, collect, fileName: `${patientPrintFileBase({ name: data?.plan.patient.name, code: data?.plan.patient.code, title: SHEET_TITLES[sheet] ?? sheet, extra: data?.version ? `النسخة ${data.version}` : null, fallback: planId })}.pdf`, titleFromFileName: true });

  //  ══ **سجلُّ الطباعة** — مرّةً لكلّ نسخة في هذه الصفحة: من الزرّ، ومن طباعة المتصفّح نفسِه (Ctrl+P). ══
  //  **الزرُّ لا يطبع قبل أن يؤكّد الخادمُ أنّ النسخة المعروضة ما زالت النافذة** (مراجعةُ Codex على #798): الطلبُ أوّلاً ثمّ الطباعةُ أو الملفّ،
  //  فإن عُدّلت الخطّة بعد فتح الصفحة رُدّ الطلبُ (`plan_version_changed`) ولم تخرج ورقةٌ قديمة، وصارت الصفحةُ «قديمة» حتى تُجلب النسخةُ الجديدة.
  const recorded = useRef<number | null>(null);
  const viaButton = useRef(false);
  const [staleVersion, setStaleVersion] = useState<number | null>(null);
  const stale = data != null && staleVersion === data.version;
  const record = (): Promise<boolean> => {
    if (!data) return Promise.resolve(false);
    const version = data.version;
    recorded.current = version;
    return apiRequest("POST", `/api/physio/plans/${planId}/sheets/${sheet}/printed`, { version }).then(async (r) => {
      const body = await r.json().catch(() => ({}));
      if (body?.acknowledged) toast({ title: `سُجّل أنّك طبعت النسخة ${arText(version)}`, description: "وأُطفئت لافتةُ النسخة الأحدث لجزئك" });
      qc.invalidateQueries({ queryKey: [`/api/physio/plans/${planId}`] });
      qc.invalidateQueries({ queryKey: ["/api/physio/today"] });
      return true;
    }).catch((e) => {
      recorded.current = null;
      if (/plan_version_changed/.test(String(e?.message ?? e))) setStaleVersion(version);
      toast({ title: "لم تُسجَّل الطباعة", description: errText(e), variant: "destructive" });
      qc.invalidateQueries({ queryKey: [`/api/physio/plans/${planId}/sheets/${sheet}`] });
      return false;
    });
  };
  //  ضغطةٌ ثانية أثناء التحقّق لا تفتح طلباً ثانياً ولا طباعةً ثانية (مراجعةُ Codex على #799) — الزرُّ معطَّلٌ حتى ينتهي التحقّقُ وتبدأ الطباعة.
  const checking = useRef(false);
  const [checkingNow, setCheckingNow] = useState(false);
  //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **الآيفون والآيباد (ملفُّ PDF ولوحُ المشاركة)**: لوحُ المشاركة يُفتح في لحظة الضغطة وحدها، والانتظارُ قبله (طلبُ الخادم)
  //  يُضيّعها فلا تخرج ورقة. فهنا يُؤكَّد الإصدارُ **قبل الضغطة**: عند الجاهزية وكلَّ ٣٠ ثانية وعند العودة إلى الصفحة؛ والضغطةُ بعد تأكيدٍ حديث تشارك فوراً
  //  ثمّ تسجّل (والتسجيلُ يعيد الفحصَ تحت القفل — فإن قدُمت النسخةُ في الثواني بينهما قيل ذلك صراحةً). وبلا تأكيدٍ حديث: الطريقُ القديم.
  const freshAt = useRef<number>(0);
  useEffect(() => {
    if (!printer.pdfMode || !data) return;
    const version = data.version;
    const check = () => {
      if (document.visibilityState === "hidden") return;
      void apiRequest("GET", `/api/physio/plans/${planId}/sheets/${sheet}`).then((r) => r.json()).then((b) => {
        if (Number(b?.version) === version) freshAt.current = Date.now();
        else { freshAt.current = 0; setStaleVersion(version); qc.invalidateQueries({ queryKey: [`/api/physio/plans/${planId}/sheets/${sheet}`] }); }
      }).catch(() => { freshAt.current = 0; });
    };
    check();
    const t = setInterval(check, 30_000);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", check); };
  }, [printer.pdfMode, data?.version, planId, sheet]);
  const printChecked = async () => {
    if (printer.disabled || stale || checking.current) return;
    if (printer.pdfMode && Date.now() - freshAt.current < 45_000) {
      viaButton.current = true;
      try { printer.run(); } finally { setTimeout(() => { viaButton.current = false; }, 1000); }
      void record().then((ok) => {
        if (!ok) toast({ title: "عُدّلت الخطّةُ في هذه الثواني", description: "الورقةُ التي شاركتَها قديمة — لا تستعملها، واطبع النسخةَ الجديدة", variant: "destructive" });
      });
      return;
    }
    checking.current = true;
    setCheckingNow(true);
    try {
      if (!(await record())) return;
      viaButton.current = true;
      try { printer.run(); } finally { setTimeout(() => { viaButton.current = false; }, 1000); }
    } finally {
      checking.current = false;
      setCheckingNow(false);
    }
  };
  useEffect(() => {
    //  طباعةُ المتصفّح نفسِه لا تُوقَف قبل أن تبدأ — تُسجَّل، فإن ظهر أنّ النسخة قدُمت صارت الصفحةُ «قديمة» ولا تُطبع أوراقُها بعدها (`ps-stale`).
    const onBefore = () => { if (!viaButton.current && recorded.current !== data?.version) void record(); };
    window.addEventListener("beforeprint", onBefore);
    return () => window.removeEventListener("beforeprint", onBefore);
  });

  const h = intakeHeader(data?.plan.branchName ?? null);
  const today = useMemo(() => stamp(new Date()), []);
  const holders = data?.part ? data.parts.filter((p) => p.part === data.part).map((p) => p.assignee?.name).filter(Boolean).join("، ") : null;
  const firstBlock = data && s && (
    <div className="ps-first">
      <div className="ps-head" data-brand={h.brand}>
        <div className="ps-center"><div className="n">{h.centerName}</div>{h.city && <div className="c">{h.city}</div>}</div>
        <img src={h.brand === "warith" ? warithLogo : bionicLogo} alt={h.brand === "warith" ? "شعار الوارث" : "شعار بايونك"} className="ps-logo" />
        <div className="ps-title">{SHEET_TITLES[sheet]}</div>
      </div>
      <div className="ps-info" data-testid="ps-info">
        <span>الاسم: <b>{data.plan.patient.name ?? "—"}</b></span>
        <span>رقم الملف: <b dir="ltr">{data.plan.patient.code ?? "—"}</b></span>
        <span>التاريخ: <bdi dir="ltr">{today}</bdi></span>
      </div>
      <div className="ps-plan">
        <span className="min-w-0">{protocolTitleBoth(s.titleAr, s.titleEn)}</span>
        <span className="ps-ver" data-testid="ps-version">النسخة {arText(data.version)} <span className="ps-hash" dir="ltr">#{data.snapshotHash.slice(0, 8)}</span></span>
      </div>
      {holders && <div className="ps-small" data-testid="ps-holder">جزءُ «{PART_LABELS[data.part!]}» — المُسنَد: <b>{holders}</b></div>}
    </div>
  );
  const contBlock = data && (
    <div className="ps-cont"><span>{SHEET_TITLES[sheet]} (تتمّة) — <b>{data.plan.patient.name ?? ""}</b></span><span>النسخة {arText(data.version)}</span></div>
  );
  const foot = (i: number, total: number) => (
    <footer className="ps-foot">
      <span>لا تُنفَّذ إلّا من النسخة النافذة — إن عُدّلت الخطّة فاطبع النسخة الجديدة</span>
      <span data-testid={`ps-page-no-${i + 1}`}>صفحة {arText(i + 1)} من {arText(total)}</span>
    </footer>
  );
  const total = counts?.length ?? 0;
  let start = 0;
  return (
    <div dir="rtl" className="ps-root min-h-screen bg-slate-100" data-sheet={sheet}>
      <style>{PS_CSS}</style>
      <div className="no-print sticky top-0 z-10 bg-white border-b px-3 pb-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }} data-testid="ps-toolbar">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" variant="outline" className="h-9 gap-1" onClick={goBack} data-testid="button-ps-back"><ArrowRight className="w-4 h-4" /> رجوع</Button>
          {sheet === "exercises" && s && s.phases.length > 1 && (
            <select className="h-9 rounded-md border px-2 text-sm bg-white" value={String(phaseSel)} data-testid="ps-phase-select"
              onChange={(ev) => { const v = ev.target.value; setPhaseSel(v === "current" || v === "all" ? v : Number(v)); }}>
              <option value="current">المرحلة الحاليّة{currentPhasePos ? ` (${arText(currentPhasePos)})` : ""}</option>
              {s.phases.map((p) => <option key={p.position} value={p.position}>المرحلة {arText(p.position)} — {p.nameAr}</option>)}
              <option value="all">كلّ المراحل</option>
            </select>
          )}
          <Button size="sm" className="h-9 gap-1" onClick={() => { void printChecked(); }} disabled={printer.disabled || stale || checkingNow} data-testid="button-ps-print">
            {printer.preparing || checkingNow ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
        {data?.holder && <p className="text-[11px] text-muted-foreground m-0 mt-1">طباعتُك هذه الورقة تُسجَّل إقراراً بالنسخة {arText(data.version)} لجزئك.</p>}
      </div>
      {isLoading && <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>}
      {!isLoading && (error || !data) && <p className="text-center text-sm text-red-700 py-20" data-testid="ps-missing">{error ? errText(error) : "تعذّر تحميل الورقة"}</p>}
      {data && rows.length > 0 && !counts && (
        <div className="ps-measure" aria-hidden="true" ref={measureRef}>
          <section className="ps-page">{firstBlock}{contBlock}<div className="ps-list">{rows.map((r) => <div key={r.key} className="ps-row">{r.node}</div>)}</div>{foot(0, 1)}</section>
        </div>
      )}
      {stale && (
        <p className="text-center text-sm text-red-700 py-6 px-3" data-testid="ps-stale">
          عُدّلت الخطّة بعد فتح هذه الصفحة — النسخة {arText(data!.version)} لم تعد النافذة، فلا تُطبع. تُجلب النسخة الجديدة الآن.
        </p>
      )}
      {data && counts && !stale && (
        <div className="ps-pages" data-print-zoom style={{ zoom }} data-testid="ps-pages">
          {counts.map((n, i) => {
            const slice = rows.slice(start, start + n);
            start += n;
            return (
              <section key={i} className="ps-page" data-testid={`ps-page-${i + 1}`}>
                {i === 0 ? firstBlock : contBlock}
                <div className="ps-list">{slice.map((r) => <div key={r.key} className="ps-row">{r.node}</div>)}</div>
                <div className="ps-grow" />
                {foot(i, total)}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

const PS_CSS = `
@page { size: A4 portrait; margin: 9mm; }
.ps-root { color:#1f2937; --ps-accent:#334155; --ps-tint:#f1f5f9; }
.ps-root[data-sheet="devices"] { --ps-accent:#0369a1; --ps-tint:#e0f2fe; }
.ps-root[data-sheet="exercises"] { --ps-accent:#047857; --ps-tint:#d1fae5; }
.ps-pages { padding:12px 0 40px; }
.ps-page { width:210mm; height:297mm; box-sizing:border-box; padding:9mm; margin:0 auto 12px; background:#fff; border-top:6px solid var(--ps-accent);
  box-shadow:0 1px 6px rgba(31,42,46,.18); display:flex; flex-direction:column; gap:${GAP_MM}mm; overflow:hidden; font-size:11.5px; line-height:1.45; }
.ps-measure { position:absolute; left:-10000px; top:0; visibility:hidden; pointer-events:none; }
.ps-measure .ps-page { height:auto; overflow:visible; }
.ps-first { display:flex; flex-direction:column; gap:1.5mm; }
.ps-head { display:grid; grid-template-columns:1fr auto; align-items:start; gap:4mm; }
.ps-center { border:2px solid #1e293b; border-radius:14px; padding:2.5mm 5mm; text-align:center; font-weight:700; color:#1e3a8a; justify-self:start; max-width:120mm; }
.ps-center .n { font-size:14px; } .ps-center .c { font-size:12px; margin-top:1mm; }
.ps-logo { height:17mm; width:17mm; object-fit:contain; }
.ps-title { grid-column:1 / -1; text-align:center; color:var(--ps-accent); font-weight:700; font-size:18px; background:var(--ps-tint); border-radius:6px; padding:1mm 0; }
.ps-info { display:flex; justify-content:space-between; gap:4mm; flex-wrap:wrap; font-size:12px; border-bottom:2px solid var(--ps-accent); padding-bottom:1.5mm; }
.ps-plan { display:flex; justify-content:space-between; gap:3mm; font-weight:700; color:#0f172a; }
.ps-ver { color:var(--ps-accent); white-space:nowrap; } .ps-hash { font-weight:400; color:#64748b; font-size:10px; }
.ps-cont { display:flex; justify-content:space-between; gap:4mm; font-size:11.5px; color:#334155; border-bottom:2px solid var(--ps-accent); padding-bottom:1.5mm; }
.ps-list { display:flex; flex-direction:column; gap:${GAP_MM}mm; }
.ps-row { break-inside:avoid; }
.ps-block { border:1px solid #cbd5e1; border-radius:6px; padding:2mm 2.5mm; display:flex; flex-direction:column; gap:1mm; overflow-wrap:anywhere; }
.ps-h { font-weight:700; color:var(--ps-accent); font-size:12.5px; }
.ps-muted { color:#64748b; font-weight:400; font-size:11px; }
.ps-small { font-size:10.5px; color:#334155; }
.ps-pre { white-space:pre-wrap; }
.ps-red { color:#b91c1c; }
.ps-facts { display:flex; flex-wrap:wrap; gap:1.5mm 5mm; background:var(--ps-tint); border-radius:6px; padding:1.5mm 2.5mm; }
.ps-stop { border:2px solid #b91c1c; background:#fef2f2; color:#7f1d1d; border-radius:6px; padding:2mm 2.5mm; }
.ps-stop-t { font-weight:700; color:#b91c1c; }
.ps-forbid { font-weight:700; color:#991b1b; margin-top:0.5mm; }
.ps-table { width:100%; border-collapse:collapse; font-size:10.5px; }
.ps-table th { background:var(--ps-tint); color:#0f172a; text-align:right; font-weight:700; }
.ps-table th, .ps-table td { border:1px solid #cbd5e1; padding:1mm 1.5mm; vertical-align:top; }
.ps-cb { width:7mm; text-align:center; }
.ps-nw { white-space:nowrap; width:1%; }
.ps-phead { border-bottom:2px solid var(--ps-accent); padding-top:1.5mm; display:flex; flex-direction:column; gap:1mm; }
.ps-exgrid { display:grid; grid-template-columns:1fr 36mm 46mm 7mm; gap:2mm; border:1px solid #cbd5e1; border-radius:4px; padding:1.2mm 1.8mm; font-size:10.5px; overflow-wrap:anywhere; }
.ps-exgrid2 { grid-template-columns:1fr 46mm; }
.ps-exrow { display:grid; grid-template-columns:20mm 1fr 30mm 40mm 8mm; gap:2.5mm; align-items:center; border:1px solid #cbd5e1; border-radius:6px; padding:1.5mm 2mm; font-size:11.5px; overflow-wrap:anywhere; }
.ps-exrow.ps-exhead { padding:1mm 2mm; }
.ps-thumb { width:20mm; height:16mm; display:flex; align-items:center; justify-content:center; }
.ps-thumb img { max-width:20mm; max-height:16mm; object-fit:contain; border-radius:3px; }
.ps-exmain { min-width:0; }
.ps-exname { font-size:13px; }
.ps-exdose { font-weight:800; color:#065f46; font-size:12px; }
.ps-note { font-style:italic; }
.ps-exrow .ps-box { width:5.5mm; height:5.5mm; }
.ps-exhead { border:0; background:var(--ps-tint); font-weight:700; }
.ps-blk { display:block; }
.ps-pc { padding:0 1mm; }
.ps-dose { width:38mm; }
.ps-box { display:inline-block; width:4mm; height:4mm; border:1.2px solid #334155; border-radius:1px; }
.ps-ticks { display:flex; flex-wrap:wrap; gap:1.2mm; }
.ps-tick { width:8.5mm; height:8.5mm; border:1.2px solid #334155; border-radius:2px; position:relative; }
.ps-tick i { position:absolute; top:0.3mm; right:0.6mm; font-style:normal; font-size:8px; color:#64748b; }
.ps-imgrow { border:1px solid #cbd5e1; border-radius:6px; padding:2mm; display:flex; flex-direction:column; gap:1.5mm; }
.ps-imgs { display:flex; gap:2mm; }
.ps-img { max-width:85mm; max-height:55mm; object-fit:contain; border:1px solid #e2e8f0; border-radius:4px; }
.ps-sign { display:flex; flex-direction:column; gap:5mm; padding-top:4mm; font-size:12px; }
.ps-grow { flex:1; }
.ps-foot { display:flex; justify-content:space-between; gap:3mm; font-size:10px; color:#64748b; border-top:1px solid #cbd5e1; padding-top:1.5mm; }
@media print {
  html, body, .ps-root { background:#fff !important; }
  .no-print, .ps-measure { display:none !important; }
  .ps-pages { zoom:1 !important; padding:0; }
  .ps-page { width:auto; height:auto; padding:0; margin:0; box-shadow:none; overflow:visible; break-after:page; }
  .ps-page:last-child { break-after:auto; }
  .ps-grow { display:none; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}
`;
