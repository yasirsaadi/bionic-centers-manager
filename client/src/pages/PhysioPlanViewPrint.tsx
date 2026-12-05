// **الخطّةُ للمعالج — عرضُ طباعةٍ عربيّ على A4** (§4.hy — طلبُ المالك ٢٠٢٦-١٢-٠٢ «مساعدُ قرارٍ سريريّ سريع»).
//   `/physio-plan/print?plan=<id>` — المنتظرةُ (للمعتمِد وحده) مسوّدةٌ، والمعتمَدةُ بنسختها وتاريخها (للمعتمِد والأخصائيّ وحاملي أجزائها).
//   `/physio-plan/print?draft=<id>` — اقتراحُ Bionic AI على مسوّدة معاينةٍ لم تُوقَّع — مسوّدةٌ دائماً.
//   `/physio-plan/print?eval=<jobId>` — مقترحُ **تجربة** (§4.hz التكملة ٤، للمسؤول وحده) بوسم «تجربة — لا تُنفّذ» ومصدرِ كلّ رقمٍ فيه فوق الصفحات.
// **المسوّدةُ** تحمل في كلّ صفحة عبارةً بارزة «مسودة — لا تُنفّذ» (عنصرٌ في الصفحة نفسِها لا خلفيةُ CSS — فتخرج في ملفّ الآيفون المصوَّر أيضاً).
// مرتّبةٌ بالمراحل وتسلسل الجلسة: لكلّ مرحلةٍ هدفُها ونطاقُ جلساتها وموعدُ إعادة التقييم، والبنودُ بالترتيب بوضعيتها وأداتها ومستوى المساعدة وجرعتها
// ومتى تتدرّج أو تُخفَّف أو تتوقّف؛ والبرنامجُ المنزليّ وحده، والاحتياطاتُ والإحالةُ العاجلة أوّلَ الورقة. **بلا تقارير النماذج ولا سجلّات التدقيق.**
// وخلاصةُ الطبيب تُعرض فوق الصفحات على الشاشة وحدها ولا تُطبع.
import { patientPrintFileBase } from "@shared/print_file_name";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { usePrintAction } from "@/hooks/use-print-action";
import { waitForImagesAndFonts } from "@/lib/print_pdf";
import { apiRequest } from "@/lib/queryClient";
import { intakeHeader } from "@shared/intake_sheet";
import { packRowsIntoPages } from "@shared/print_pages";
import { DoctorSummary, DRAFT_MARK, planViewUrl, type PlanViewResponse } from "@/components/physio/PlanViewPanel";
import { EVAL_MARK, EvalDetails, evalPlanViewUrl, type EvalMeta } from "@/components/physio/EvalDetails";
import { DEVICE_INTERNAL_PROGRAM_AR, DEVICE_INTERNAL_PROGRAM_REST_AR, type PlanView } from "@shared/physio_plan_view";
import { arText } from "@/lib/opus_agent";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

const SAFETY_MM = 10;
const GAP_MM = 2.5;
const stamp = (d: Date) => d.toLocaleDateString("en-GB", { timeZone: "Asia/Baghdad", day: "2-digit", month: "2-digit", year: "numeric" });
const dayOf = (iso: string | null | undefined) => (iso ? stamp(new Date(iso.length === 10 ? `${iso}T09:00:00Z` : iso)) : "—");

const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};

export default function PhysioPlanViewPrint() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const planId = Number(params.get("plan") ?? 0) || null;
  const draftId = Number(params.get("draft") ?? 0) || null;
  const evalId = Number(params.get("eval") ?? 0) || null;
  const url = evalId ? evalPlanViewUrl(evalId) : planViewUrl({ planId, draftId });
  //  §4.iw الجزء ٢ — **الطباعةُ مختصرةٌ افتراضاً** (قرارُ المالك ٢٠٢٦-١٢-٠٥): الأجهزةُ بعدد جلساتها ودقائقها ثمّ التمارين بصورها ثمّ التنبيهات؛
  //  و«الخطّة كاملةً» (`&full=1`) للتفصيل كما كان.
  const [full, setFull] = useState(() => params.get("full") === "1");
  const toggleFull = () => {
    const next = !full;
    setFull(next);
    try { const u = new URL(window.location.href); if (next) u.searchParams.set("full", "1"); else u.searchParams.delete("full"); window.history.replaceState(null, "", u.toString()); } catch { /* لا شيء */ }
  };
  const { data, isLoading, error } = useQuery<PlanViewResponse & { evalMeta?: EvalMeta }>({
    queryKey: [url], queryFn: async () => (await apiRequest("GET", url)).json(), enabled: Boolean(planId || draftId || evalId), retry: false,
  });
  const v = data?.view;
  const draft = v?.draft !== false;
  //  التجربةُ مسوّدةٌ لا تُنفّذ — بوسمها هي («تجربة — لا تُنفّذ») في كلّ صفحة.
  const MARK = evalId ? EVAL_MARK : DRAFT_MARK;
  const goBack = () => {
    if (window.opener && !window.opener.closed) { window.close(); return; }
    if (window.history.length > 1) { window.history.back(); return; }
    navigate(planId ? `/physio/plans/${planId}` : evalId ? "/physio-ai-cost" : "/");
  };

  //  بنودُ فحص القيود (§4.hx) تُعلَّم في الورقة نفسِها — المسوّدةُ قد تحمل ما يخالف القيدَ قبل تصحيحه.
  const flag = useMemo(() => new Map((data?.findings ?? []).map((f) => [f.target, f.kind])), [data]);
  //  §4.ia — **ورقةُ التنفيذ المختصرة** (توجيهُ المالك ٢٠٢٦-١٢-٠٢): أربعةُ أقسامٍ بالترتيب — التشخيصُ وما يمنع البدء · الأجهزة · التمارين بصورها ·
  //  توصياتٌ للمريض. كلُّ رقمٍ فيها من الجدول الفعليّ في الخادم (`exec`)؛ وتفاصيلُ الطبيب تحت «تفاصيل الطبيب» على الشاشة وحدها.
  const rows: { key: string; node: React.ReactNode }[] = useMemo(() => {
    const e = data?.exec;
    if (!v || !e) return [];
    const out: { key: string; node: React.ReactNode }[] = [];
    const flagOf = (target: string) => flag.get(target) ? (
      <div className="pv-flag" data-testid={`pv-flag-${target}`}>{flag.get(target) === "violation" ? "⚠ يخالف قيدَ المعاينة — لا يُنفَّذ حتى يُصحَّح" : "⚠ لم يُتحقَّق من توافقه مع قيود المعاينة"}</div>
    ) : null;
    //  **ملخّصُ المعالج — اقرأه أوّلاً** (ملاحظةُ سليم ٢٠٢٦-١٢-٠٣): الممنوعُ ومتى يتوقّف، والأجهزةُ، وتمارينُ كلّ مرحلة بجرعتها ومتى تصعب أو تسهل،
    //  ومتى ينتقل إلى المرحلة التالية — من الخطّة نفسِها (`therapistBrief`)، والورقةُ الكاملة بعده.
    //  §4.iw الجزء ٢ — **الخطّةُ المختصرة** (الافتراض): رأسُ الجرعة وما يمنع البدء والتنبيهات، ثمّ جهازاً جهازاً، ثمّ التمارينُ بصورها.
    const sp = data?.short;
    if (!full && sp) {
      if (sp.header) out.push({ key: "s-head", node: <div className="pv-s-head" data-testid="pv-short-header">{sp.header}</div> });
      if (sp.blockers.length) out.push({ key: "s-block", node: (
        <div className="pv-block-red" data-testid="pv-short-blockers"><b>لا يبدأ التنفيذ قبل تصحيح:</b>{sp.blockers.map((b, i) => <div key={i}>• {b}</div>)}</div>
      ) });
      if (sp.alerts.length) out.push({ key: "s-alerts", node: (
        <div className="pv-brief pv-alerts" data-testid="pv-alerts"><b>⚠ تنبيهات:</b>{sp.alerts.map((a, i) => <div key={i} dir="auto">• {a}</div>)}</div>
      ) });
      out.push({ key: "s-dev-h", node: <div className="pv-h pv-s-h" data-testid="pv-short-devices">الأجهزة{sp.devices.length ? "" : ": لا أجهزة — تمارين فقط"}</div> });
      sp.devices.forEach((d, i) => out.push({ key: `s-dev-${d.target}`, node: (
        <div className="pv-s-dev" data-testid={`pv-short-device-${i}`}>
          <b>{i + 1}. {d.line}</b>{d.when ? <div className="pv-small">{d.when}</div> : null}{flagOf(d.target)}
        </div>
      ) }));
      const exRow = (x: (typeof sp.exercises)[number]) => (
        <div className="pv-s-ex" data-testid={`pv-short-ex-${x.place}-${x.target}`}>
          {x.image ? <img src={x.image.url} alt={x.nameAr} className="pv-s-img" /> : <span className="pv-noimg pv-s-noimg">بلا صورة</span>}
          <div className="min-w-0">
            <b>{x.nameAr}</b>
            <div className="pv-dose">{x.dose}</div>
            {x.when && <div className="pv-small">{x.when}</div>}
            {x.line && <div className="pv-small">{x.line}</div>}
            {x.targets.map((t) => <span key={t}>{flagOf(t)}</span>)}
          </div>
        </div>
      );
      const center = sp.exercises.filter((x) => x.place === "center"), home = sp.exercises.filter((x) => x.place === "home");
      if (center.length) {
        out.push({ key: "s-ex-h", node: <div className="pv-h pv-s-h" data-testid="pv-short-exercises">التمارين</div> });
        center.forEach((x) => out.push({ key: `s-ex-${x.target}`, node: exRow(x) }));
      }
      if (home.length) {
        out.push({ key: "s-home-h", node: <div className="pv-h pv-s-h" data-testid="pv-short-home">في البيت</div> });
        home.forEach((x) => out.push({ key: `s-home-${x.target}`, node: exRow(x) }));
      }
      out.push({ key: "s-end", node: <div className="pv-brief-end">التفصيلُ كاملاً (المراحلُ والشدّةُ ومتى يتوقّف) في «الخطّة كاملةً»</div> });
      out.push({ key: "sign", node: (
        <div className="pv-sign">
          {evalId ? <div>تجربةٌ لقياس Bionic AI — لا تُوقَّع ولا تُعطى لمريض.</div> : <>
            <div>{draft ? "مراجعةُ الطبيب: ................................" : "المعتمِد: ................................ التوقيع: ............"}</div>
            <div>أخصائيّ العلاج الطبيعي: ................. التوقيع: ............</div></>}
        </div>
      ) });
      return out;
    }
    //  §4.iw — **التنبيهاتُ القصيرة أوّلاً** (بدل أسئلة Bionic AI — قرارُ المالك ٢٠٢٦-١٢-٠٥).
    if (data?.alerts?.length) out.push({ key: "alerts", node: (
      <div className="pv-brief pv-alerts" data-testid="pv-alerts"><b>⚠ تنبيهات:</b>{data.alerts.map((a, i) => <div key={i} dir="auto">• {a}</div>)}</div>
    ) });
    const b = data?.brief;
    if (b) {
      //  صفوفٌ صغيرة لا كتلةٌ واحدة — الصفُّ الأطول من الصفحة يُقصّ في ملفّ الآيفون (مراجعةُ الفرع المستقلّة).
      out.push({ key: "brief-head", node: <div className="pv-brief-t" data-testid="pv-brief">ملخّصٌ للمعالج — اقرأه أوّلاً</div> });
      if (b.forbidden.length) out.push({ key: "brief-no", node: (
        <div className="pv-brief pv-brief-no" data-testid="pv-brief-forbidden"><b>⛔ ممنوع:</b>{b.forbidden.map((f, i) => <div key={i}>• {f}</div>)}</div>
      ) });
      out.push({ key: "brief-stop", node: (
        <div className="pv-brief pv-brief-stop" data-testid="pv-brief-stop"><b>✋ أوقف الجلسة واطلب المختصّ إذا:</b>{b.stopWhen.map((f, i) => <div key={i}>• {f}</div>)}</div>
      ) });
      out.push({ key: "brief-dev-h", node: <div className="pv-brief-pt" data-testid="pv-brief-devices">🔌 الأجهزة{b.devices.length ? "" : ": لا أجهزة في هذه الخطّة"}</div> });
      b.devices.forEach((d, i) => out.push({ key: `brief-dev-${i}`, node: (
        <div className="pv-brief-ex" data-testid={`pv-brief-device-${i}`}>• <b>{d.nameAr}</b> — {d.how}{d.setting ? <span className="pv-muted"> · {d.setting}</span> : null}</div>
      ) }));
      b.phases.forEach((ph, k) => {
        out.push({ key: `brief-ph-${ph.position}`, node: (
          <div className="pv-brief-pt pv-brief-phead" data-testid={`pv-brief-phase-${ph.position}`}>المرحلة {ph.position}: {ph.title}{ph.goal ? <span className="pv-muted"> — الهدف: {ph.goal}</span> : null}</div>
        ) });
        if (ph.notBefore) out.push({ key: `brief-ph-${ph.position}-nb`, node: <div className="pv-brief-ex" style={{ color: "#b91c1c", fontWeight: 700 }} data-testid={`pv-brief-not-before-${ph.position}`}>⚠ {ph.notBefore}</div> });
        ph.exercises.forEach((x, i) => out.push({ key: `brief-ph-${ph.position}-ex-${i}`, node: (
          <div className="pv-brief-ex">
            <div>• <b>{x.nameAr}</b> — {x.dose}</div>
            {(x.harder || x.easier) && <div className="pv-small">{x.harder ? <>⬆ أصعب حين يؤدّيه بسهولة وبلا ألم: {x.harder}</> : null}{x.harder && x.easier ? " · " : null}{x.easier ? <>⬇ أسهل إن تألّم أو لم يستطع: {x.easier}</> : null}</div>}
          </div>
        ) }));
        if (!ph.exercises.length) out.push({ key: `brief-ph-${ph.position}-none`, node: <div className="pv-small pv-brief-ex">لا تمارين في هذه المرحلة</div> });
        if (ph.nextWhen.length) out.push({ key: `brief-ph-${ph.position}-next`, node: (
          <div className="pv-brief-next" data-testid={`pv-brief-next-${ph.position}`}>
            <b>{k === b.phases.length - 1 ? "➜ ينتهي البرنامج حين:" : `➜ انتقل إلى المرحلة ${b.phases[k + 1].position} حين:`}</b>
            {ph.nextWhen.map((l, i) => <div key={i}>• {l}</div>)}
          </div>
        ) });
      });
      if (b.home) out.push({ key: "brief-home", node: <div className="pv-brief" data-testid="pv-brief-home"><b>🏠 في البيت:</b> {b.home}</div> });
      out.push({ key: "brief-end", node: <div className="pv-brief-end">— الخطّةُ كاملةً بالتفصيل —</div> });
    }
    out.push({ key: "dx", node: (
      <div className="pv-sec" data-testid="pv-dx">
        <div className="pv-h">1. التشخيص</div>
        <div className="pv-dxline" data-testid="pv-dx-line">{e.diagnosis.line ?? "لا تشخيصَ موثّقاً في المعاينة"}</div>
        <div className="pv-small">عددُ الزيارات <b>{v.dose.totalSessions ?? "—"}</b> · <b>{v.dose.sessionsPerWeek ?? "—"}</b> في الأسبوع · مدّةُ الجلسة <b>{v.dose.sessionMinutes ?? "—"}</b> دقيقة
          {e.schedule.programDays && e.schedule.blockDays && e.schedule.programDays > e.schedule.blockDays ? <> · البرنامجُ كلُّه نحو <b>{e.schedule.programDays}</b> يوماً</> : null}</div>
        {e.diagnosis.blockers.length > 0 && (
          <div className="pv-block-red" data-testid="pv-blockers"><b>لا يبدأ التنفيذ قبل تصحيح:</b>{e.diagnosis.blockers.map((b, i) => <div key={i}>• {b}</div>)}</div>
        )}
      </div>
    ) });
    out.push({ key: "dev-h", node: (
      <div className="pv-sec" data-testid="pv-devices">
        <div className="pv-h">2. الأجهزة</div>
        {e.noDevices ? <div className="pv-small" data-testid="pv-no-devices">لا أجهزة لهذه الخطة</div> : (
          <div className="pv-trow pv-thead pv-dev"><span>الجهاز</span><span>الأيام أو الفاصل — وعددُ المرّات</span><span>دقائق</span><span>الشدّة أو طريقةُ ضبطها</span><span>إيقاف</span></div>
        )}
      </div>
    ) });
    //  §4.is — **بالسطر**: استعمالان للجهاز نفسِه صفّان بمفتاحين (الهدفُ `device:<الرمز>#<الاستعمال>`).
    for (const d of e.devices) { const lk = d.target.replace(/^device:/, ""); out.push({ key: `dev-${lk}`, node: (
      <div className="pv-trow pv-dev" data-testid={`pv-dev-${lk}`}>
        <span><b>{d.nameAr}</b>{d.alternates.length ? <span className="pv-alt" data-testid={`pv-alt-${lk}`}> أحدهما فقط — يتناوب مع {d.alternates.join(" و")}</span> : null}{flagOf(d.target)}</span>
        <span>{d.frequency}<span className="pv-muted"> · {d.count}</span></span>
        <span>{d.minutes ?? "—"}</span>
        <span data-testid={`pv-int-${lk}`}>
          {(d.intensityItems ?? []).map((it) => (
            <span key={it.key} className="pv-line" data-testid={`pv-int-${lk}-${it.key}`}>{it.labelAr}: {it.ltr ? <bdi dir="ltr">{it.value}{it.unit ? ` ${it.unit}` : ""}</bdi> : <>{it.value}{it.unit ? ` ${it.unit}` : ""}</>}</span>
          ))}
          {/*  §4.ir (قرارُ سليم ٢): ما لم يُكتب يختاره البرنامجُ الداخليّ للجهاز — لا «تحتاج ضبطاً» بالأحمر. */}
          {d.internalProgram ? <span className="pv-line pv-muted" data-testid={`pv-int-internal-${lk}`}>{(d.intensityItems ?? []).length ? DEVICE_INTERNAL_PROGRAM_REST_AR : DEVICE_INTERNAL_PROGRAM_AR}</span> : null}
          {!(d.intensityItems ?? []).length && !d.internalProgram ? "—" : null}
        </span>
        <span className="pv-red">{d.stop ?? ""}</span>
      </div>
    ) }); }
    out.push({ key: "ex-h", node: (
      <div className="pv-sec" data-testid="pv-exercises">
        <div className="pv-h">3. التمارين{e.missingImages > 0 ? <span className="pv-red pv-small" data-testid="pv-missing-images"> — {e.missingImages} بلا صورةٍ معتمدة</span> : null}</div>
        <div className="pv-trow pv-thead pv-ex"><span>التمرين</span><span>الصورة</span><span>الجرعة</span><span>متى وأين</span></div>
      </div>
    ) });
    let lastGroup = "";
    for (const x of e.exercises) {
      const head = x.group !== lastGroup ? <div className="pv-subh" data-testid={`pv-ex-group-${x.group}`}>
        {x.group === "center" ? "في المركز — جرعةُ كلّ زيارة" : "في البيت — بين الزيارات"}
        {x.group === "home" && e.homeProgram ? <span className="pv-small pv-line" data-testid="pv-home-program" style={{ fontWeight: 400 }}>{e.homeProgram}</span> : null}
      </div> : null;
      lastGroup = x.group;
      out.push({ key: `ex-${x.group}-${x.target}`, node: (
        <div>{head}
          <div className="pv-trow pv-ex" data-testid={`pv-ex-${x.group}-${x.target}`}>
            <span><b>{x.nameAr}</b>{x.adapted ? <span className="pv-adapted"> — تعليماتٌ معدَّلة لقيود المعاينة</span> : null}
              {x.steps.length > 0 && <span className="pv-small pv-block">{x.steps.slice(0, 3).join(" · ")}</span>}
              {x.stopIf && <span className="pv-small pv-red pv-block">يتوقّف إذا: {x.stopIf}</span>}{(x.targets ?? [x.target]).map((t) => <span key={t}>{flagOf(t)}</span>)}</span>
            <span>{x.image ? <img src={x.image.url} alt={x.nameAr} className="pv-img" data-testid={`pv-img-${x.target}`} /> : <span className="pv-noimg" data-testid={`pv-noimg-${x.target}`}>لا صورة معتمدة</span>}</span>
            <span className="pv-dose">{x.dose}{(x.needs ?? []).map((n, k) => <b key={k} className="pv-red pv-line" data-testid={`pv-need-${x.group}-${x.target}`}>{n}</b>)}</span>
            <span>{x.when}</span>
          </div>
        </div>
      ) });
    }
    out.push({ key: "tips", node: (
      <div className="pv-sec" data-testid="pv-tips">
        <div className="pv-h">4. توصيات للمريض</div>
        {(e.tips.length ? e.tips : ["اتّبع تعليمات معالجك، وأوقف التمرين واطلب المساعدة إن زاد الألم بوضوح."]).map((t, i) => <div key={i} className="pv-tip">• {t}</div>)}
      </div>
    ) });
    out.push({ key: "sign", node: (
      <div className="pv-sign">
        {evalId ? <div>تجربةٌ لقياس Bionic AI — لا تُوقَّع ولا تُعطى لمريض.</div> : <>
          <div>{draft ? "مراجعةُ الطبيب: ................................" : "المعتمِد: ................................ التوقيع: ............"}</div>
          <div>أخصائيّ العلاج الطبيعي: ................. التوقيع: ............</div></>}
      </div>
    ) });
    return out;
  }, [v, data, draft, flag, evalId, full]);

  const [counts, setCounts] = useState<number[] | null>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setCounts(null); }, [data, full]);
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
      const heights = Array.from(root.querySelectorAll(".pv-row")).map((el) => el.getBoundingClientRect().height + GAP_MM * mm);
      const inner = (297 - 18 - SAFETY_MM) * mm;
      const fixed = h(".pv-foot") + h(".pv-wmbar") + 3 * GAP_MM * mm + 4;
      if (!cancelled) setCounts(packRowsIntoPages(heights, { first: Math.max(inner - h(".pv-first") - fixed, 0), rest: inner - h(".pv-cont") - fixed, tail: 0 }));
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
  const collect = () => Array.from(document.querySelectorAll<HTMLElement>(".pv-pages .pv-page"));
  const printer = usePrintAction({ ready: Boolean(counts) && rows.length > 0, collect,
    fileName: `${patientPrintFileBase({ name: data?.patient.name, code: data?.patient.code, title: "خطة العلاج الطبيعي", extra: evalId ? `تجربة ${evalId}` : draft ? "مسودة" : v?.version ? `النسخة ${v.version}` : null, fallback: planId ?? draftId ?? evalId })}.pdf`, titleFromFileName: true });

  const hd = intakeHeader(data?.branchName ?? null);
  const today = useMemo(() => stamp(new Date()), []);
  const verLine = v && (draft ? MARK : `النسخة المعتمدة ${arText(v.version ?? 0)} — ${dayOf(v.versionAt)}${v.versionBy ? ` — ${v.versionBy}` : ""}`);
  const wmBar = draft ? <div className="pv-wmbar" data-testid="pv-draft-bar">{MARK}</div> : null;
  const firstBlock = data && v && (
    <div className="pv-first">
      <div className="pv-head" data-brand={hd.brand}>
        <div className="pv-center"><div className="n">{hd.centerName}</div>{hd.city && <div className="c">{hd.city}</div>}</div>
        <img src={hd.brand === "warith" ? warithLogo : bionicLogo} alt={hd.brand === "warith" ? "شعار الوارث" : "شعار بايونك"} className="pv-logo" />
        <div className="pv-title">{evalId ? `مقترحُ تجربة Bionic AI رقم ${evalId}` : "خطّةُ العلاج الطبيعيّ للمعالج"}</div>
      </div>
      <div className="pv-info" data-testid="pv-info">
        <span>الاسم: <b>{data.patient.name ?? "—"}</b></span>
        <span>رقم الملف: <b dir="ltr">{data.patient.code ?? "—"}</b></span>
        <span>تاريخ الطباعة: <bdi dir="ltr">{today}</bdi></span>
      </div>
      <div className="pv-plan">
        <span className="min-w-0">{v.protocolTitle ?? v.titleAr}{data.exam?.diagnosis ? <span className="pv-muted"> — التشخيص: {data.exam.diagnosis}</span> : null}</span>
        <span className={draft ? "pv-ver pv-ver-draft" : "pv-ver"} data-testid="pv-version">{verLine}</span>
      </div>
    </div>
  );
  const contBlock = data && (
    <div className="pv-cont"><span>خطّةُ العلاج الطبيعيّ (تتمّة) — <b>{data.patient.name ?? ""}</b></span><span>{verLine}</span></div>
  );
  const foot = (i: number, total: number) => (
    <footer className="pv-foot">
      <span>{evalId ? "تجربةٌ لقياس Bionic AI — لا تُنفَّذ ولا تُعطى لمريض، ولا خطّةَ ولا اعتمادَ منها" : draft ? "مسوّدةٌ للمراجعة — لا يُنفَّذ منها شيءٌ قبل اعتمادها" : "لا تُنفَّذ إلّا من النسخة المعتمدة النافذة — إن عُدّلت الخطّة فاطبع النسخة الجديدة"}</span>
      <span data-testid={`pv-page-no-${i + 1}`}>صفحة {arText(i + 1)} من {arText(total)}</span>
    </footer>
  );
  const total = counts?.length ?? 0;
  let start = 0;
  return (
    <div dir="rtl" className="pv-root min-h-screen bg-slate-100" data-draft={draft ? "1" : "0"}>
      <style>{PV_CSS}</style>
      <div className="no-print sticky top-0 z-10 bg-white border-b px-3 pb-2 space-y-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }} data-testid="pv-toolbar">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" variant="outline" className="h-9 gap-1" onClick={goBack} data-testid="button-pv-back"><ArrowRight className="w-4 h-4" /> رجوع</Button>
          {v && <span className={draft ? "text-sm font-bold text-red-700" : "text-sm font-semibold text-emerald-800"} data-testid="pv-status">{verLine}</span>}
          {data?.short && (
            <Button size="sm" variant="outline" className="h-9" onClick={toggleFull} data-testid="button-pv-full">
              {full ? "الخطّة المختصرة" : "الخطّة كاملةً"}
            </Button>
          )}
          <Button size="sm" className="h-9 gap-1" onClick={() => printer.run()} disabled={printer.disabled} data-testid="button-pv-print">
            {printer.preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
        {data?.stale && <p className="m-0 text-xs text-amber-800">تغيّرت المعاينةُ بعد أن كتب Bionic AI هذا الاقتراح — راجِعه قبل الاعتماد.</p>}
      </div>
      {/*  §4.ia — **تفاصيلُ الطبيب** تُفتح عمداً: الخلاصةُ وزمنُ كلّ زيارة والمراحلُ بأهدافها والإحالةُ العاجلة والمقاييس — ولا تُطبع. */}
      {data && v && (data.summary || data.evalMeta || data.exec) && (
        <details className="no-print mx-auto my-3 px-3" style={{ maxWidth: "210mm" }} data-testid="pv-doctor-details">
          <summary className="cursor-pointer text-sm font-semibold text-slate-800 py-1">تفاصيلُ الطبيب — الاستدلالُ والتدقيقُ وزمنُ كلّ زيارة</summary>
          <div className="space-y-2 pt-2">
            {data.summary && <DoctorSummary summary={data.summary} doseChecks={data.doseChecks} />}
            {data.exec && (
              <div className="rounded-md border border-slate-300 bg-white p-2.5 text-xs space-y-1" data-testid="pv-session-lines">
                <div className="text-sm font-bold">زمنُ كلّ زيارة كما سيُنفَّذ</div>
                {data.exec.sessionLines.map((l, i) => <div key={i}>{l}</div>)}
              </div>
            )}
            <div className="rounded-md border border-slate-300 bg-white p-2.5 text-xs space-y-1.5">
              <div className="text-sm font-bold">المراحل</div>
              {v.phases.map((ph) => (
                <div key={ph.position}><b>المرحلة {ph.position}: {ph.nameAr}</b> — {ph.sessions}
                  {ph.notBefore && <div className="text-red-700 font-semibold" data-testid={`pv-not-before-${ph.position}`}>لا تُبدأ قبل {ph.notBefore.date} — {ph.notBefore.labelsAr.join("؛ ")}</div>}
                  {ph.goal && <div>الهدف: {ph.goal}</div>}
                  {(ph.droppedGoals ?? []).map((g, i) => <div key={`dg${i}`} data-testid={`pv-dropped-goal-${ph.position}-${i}`}>أُسقط: {g.goalAr} — {g.reasonAr}</div>)}
                  {ph.progressWhen && <div>ينتقل حين: {ph.progressWhen}</div>}{ph.education && <div>التعليم: {ph.education}</div>}</div>
              ))}
              {v.constraints.length > 0 && <div><b>قيودُ المعاينة:</b> {v.constraints.join("؛ ")}</div>}
              {(v.cautions ?? []).length > 0 && <div data-testid="pv-postop-cautions"><b>تنبيهاتُ ما بعد العملية:</b> {(v.cautions ?? []).join("؛ ")}</div>}
              {v.forbidden.length > 0 && <div><b>ممنوع:</b> {v.forbidden.join("؛ ")}</div>}
              {v.urgentReferral.length > 0 && <div><b>إحالةٌ عاجلة إذا ظهر:</b>{v.urgentReferral.map((l, i) => <div key={i}>• {l}</div>)}</div>}
              {v.measures.length > 0 && <div><b>ما يُقاس:</b> {v.measures.map((m) => m.nameAr).join(" · ")}</div>}
            </div>
            {data.evalMeta && <EvalDetails meta={data.evalMeta} />}
          </div>
        </details>
      )}
      {isLoading && <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>}
      {!isLoading && (error || !data) && <p className="text-center text-sm text-red-700 py-20" data-testid="pv-missing">{error ? errText(error) : "تعذّر تحميل الخطّة"}</p>}
      {data && rows.length > 0 && !counts && (
        <div className="pv-measure" aria-hidden="true" ref={measureRef}>
          <section className="pv-page">{wmBar}{firstBlock}{contBlock}<div className="pv-list">{rows.map((r) => <div key={r.key} className="pv-row">{r.node}</div>)}</div>{foot(0, 1)}</section>
        </div>
      )}
      {data && counts && (
        <div className="pv-pages" data-print-zoom style={{ zoom }} data-testid="pv-pages">
          {counts.map((n, i) => {
            const slice = rows.slice(start, start + n);
            start += n;
            return (
              <section key={i} className="pv-page" data-testid={`pv-page-${i + 1}`}>
                {draft && <div className="pv-wm" aria-hidden="true" data-testid={`pv-watermark-${i + 1}`}>{MARK}</div>}
                {wmBar}
                {i === 0 ? firstBlock : contBlock}
                <div className="pv-list">{slice.map((r) => <div key={r.key} className="pv-row">{r.node}</div>)}</div>
                <div className="pv-grow" />
                {foot(i, total)}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

const PV_CSS = `
@page { size: A4 portrait; margin: 9mm; }
.pv-root { color:#1f2937; --pv-accent:#047857; --pv-tint:#d1fae5; }
.pv-root[data-draft="1"] { --pv-accent:#b91c1c; --pv-tint:#fee2e2; }
.pv-pages { padding:12px 0 40px; }
.pv-page { position:relative; width:210mm; height:297mm; box-sizing:border-box; padding:9mm; margin:0 auto 12px; background:#fff; border-top:6px solid var(--pv-accent);
  box-shadow:0 1px 6px rgba(31,42,46,.18); display:flex; flex-direction:column; gap:${GAP_MM}mm; overflow:hidden; font-size:11.5px; line-height:1.45; }
.pv-wm { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; pointer-events:none; z-index:2;
  font-size:64px; font-weight:800; color:rgba(185,28,28,.14); transform:rotate(-28deg); white-space:nowrap; }
.pv-wmbar { text-align:center; font-weight:800; font-size:16px; color:#fff; background:#b91c1c; border-radius:6px; padding:1.5mm 0; letter-spacing:.5px; }
.pv-measure { position:absolute; left:-10000px; top:0; visibility:hidden; pointer-events:none; }
.pv-measure .pv-page { height:auto; overflow:visible; }
.pv-first { display:flex; flex-direction:column; gap:1.5mm; }
.pv-head { display:grid; grid-template-columns:1fr auto; align-items:start; gap:4mm; }
.pv-center { border:2px solid #1e293b; border-radius:14px; padding:2.5mm 5mm; text-align:center; font-weight:700; color:#1e3a8a; justify-self:start; max-width:120mm; }
.pv-center .n { font-size:14px; } .pv-center .c { font-size:12px; margin-top:1mm; }
.pv-logo { height:17mm; width:17mm; object-fit:contain; }
.pv-title { grid-column:1 / -1; text-align:center; color:var(--pv-accent); font-weight:700; font-size:18px; background:var(--pv-tint); border-radius:6px; padding:1mm 0; }
.pv-info { display:flex; justify-content:space-between; gap:4mm; flex-wrap:wrap; font-size:12px; border-bottom:2px solid var(--pv-accent); padding-bottom:1.5mm; }
.pv-plan { display:flex; justify-content:space-between; gap:3mm; font-weight:700; color:#0f172a; }
.pv-ver { color:var(--pv-accent); white-space:nowrap; } .pv-ver-draft { font-size:14px; }
.pv-cont { display:flex; justify-content:space-between; gap:4mm; font-size:11.5px; color:#334155; border-bottom:2px solid var(--pv-accent); padding-bottom:1.5mm; }
.pv-list { display:flex; flex-direction:column; gap:${GAP_MM}mm; }
.pv-row { break-inside:avoid; }
.pv-block { border:1px solid #cbd5e1; border-radius:6px; padding:2mm 2.5mm; display:flex; flex-direction:column; gap:1mm; overflow-wrap:anywhere; }
.pv-prec { border-color:#f59e0b; background:#fffbeb; }
.pv-home { border-color:#0369a1; background:#f0f9ff; }
.pv-h { font-weight:700; color:var(--pv-accent); font-size:12.5px; }
.pv-muted { color:#64748b; font-weight:400; font-size:11px; }
.pv-small { font-size:10.5px; color:#334155; }
.pv-pre { white-space:pre-wrap; }
.pv-red { color:#b91c1c; }
.pv-mt { margin-top:1mm; }
.pv-note { font-style:italic; }
.pv-flag { color:#fff; background:#b91c1c; border-radius:4px; padding:0.6mm 1.5mm; font-weight:700; font-size:10.5px; align-self:flex-start; }
.pv-adapted { color:#b45309; font-size:10.5px; font-weight:700; }
.pv-facts { display:flex; flex-wrap:wrap; gap:1.5mm 5mm; background:var(--pv-tint); border-radius:6px; padding:1.5mm 2.5mm; }
.pv-stop { border:2px solid #b91c1c; background:#fef2f2; color:#7f1d1d; border-radius:6px; padding:2mm 2.5mm; }
.pv-stop-t { font-weight:700; color:#b91c1c; }
.pv-forbid { font-weight:700; color:#991b1b; margin-top:0.5mm; }
.pv-phead { border-bottom:2px solid var(--pv-accent); padding-top:1.5mm; display:flex; flex-direction:column; gap:0.8mm; }
.pv-item { display:grid; grid-template-columns:7mm 1fr; gap:2mm; border:1px solid #cbd5e1; border-radius:6px; padding:1.5mm 2mm; overflow-wrap:anywhere; }
.pv-ord { font-weight:800; color:var(--pv-accent); text-align:center; }
.pv-main { min-width:0; display:flex; flex-direction:column; gap:0.6mm; }
.pv-name { font-size:12.5px; }
.pv-dose { color:#065f46; font-weight:700; }
.pv-sec { display:flex; flex-direction:column; gap:1mm; }
.pv-dxline { font-weight:700; font-size:13px; color:#0f172a; }
.pv-line { display:block; }
.pv-block-red { border:2px solid #b91c1c; background:#fef2f2; color:#7f1d1d; border-radius:6px; padding:1.5mm 2.5mm; font-size:11px; }
.pv-trow { display:grid; gap:2mm; border:1px solid #cbd5e1; border-top:none; padding:1.5mm 2mm; align-items:start; overflow-wrap:anywhere; font-size:11px; }
.pv-thead { border-top:1px solid #cbd5e1; background:var(--pv-tint); font-weight:700; border-radius:6px 6px 0 0; }
.pv-dev { grid-template-columns: 1.3fr 1.9fr 0.5fr 1.6fr 1.1fr; }
.pv-ex { grid-template-columns: 1.5fr 26mm 1.3fr 1.4fr; }
.pv-subh { font-weight:700; color:var(--pv-accent); background:#f8fafc; border:1px solid #cbd5e1; border-top:none; padding:0.8mm 2mm; font-size:11px; }
.pv-s-head { font-weight:700; font-size:13px; color:#0f172a; }
.pv-s-h { font-size:13.5px; margin-top:1mm; }
.pv-s-dev { font-size:13px; padding:1mm 0; border-bottom:1px solid #e2e8f0; }
.pv-s-ex { display:flex; gap:3mm; align-items:flex-start; font-size:12.5px; padding:1.2mm 0; border-bottom:1px solid #e2e8f0; }
.pv-s-img { width:22mm; height:22mm; object-fit:contain; border:1px solid #e2e8f0; border-radius:3px; background:#fff; flex-shrink:0; }
.pv-s-noimg { width:22mm; flex-shrink:0; }
.pv-img { width:24mm; height:24mm; object-fit:contain; border:1px solid #e2e8f0; border-radius:3px; background:#fff; }
.pv-noimg { display:inline-block; font-size:10px; color:#b91c1c; border:1px dashed #b91c1c; border-radius:3px; padding:2mm 1mm; text-align:center; width:24mm; }
.pv-alt { display:block; color:#b45309; font-weight:700; font-size:10.5px; }
.pv-tip { font-size:11.5px; }
.pv-block { display:block; }
.pv-sign { display:flex; flex-direction:column; gap:5mm; padding-top:4mm; font-size:12px; }
.pv-grow { flex:1; }
.pv-brief { border:2px solid var(--pv-accent); border-radius:8px; padding:2mm 3mm; display:flex; flex-direction:column; gap:1.2mm; font-size:12px; overflow-wrap:anywhere; }
.pv-brief-phead { border-top:2px solid var(--pv-accent); padding-top:1.5mm; }
.pv-brief-t { font-weight:800; font-size:14px; color:var(--pv-accent); }
.pv-brief-no { color:#991b1b; }
.pv-alerts { border-color:#b45309; color:#78350f; }
.pv-brief-stop { color:#7c2d12; }
.pv-brief-pt { font-weight:800; color:#0f172a; }
.pv-brief-ex { padding-inline-start:2mm; font-size:12px; overflow-wrap:anywhere; }
.pv-brief-next { color:#065f46; font-weight:600; font-size:12px; border:1px dashed #059669; border-radius:6px; padding:1.5mm 2.5mm; }
.pv-brief-end { text-align:center; color:#64748b; font-size:11px; font-weight:700; }
.pv-foot { display:flex; justify-content:space-between; gap:3mm; font-size:10px; color:#64748b; border-top:1px solid #cbd5e1; padding-top:1.5mm; }
@media print {
  html, body, .pv-root { background:#fff !important; }
  .no-print, .pv-measure { display:none !important; }
  .pv-pages { zoom:1 !important; padding:0; }
  .pv-page { width:auto; height:auto; padding:0; margin:0; box-shadow:none; overflow:visible; break-after:page; }
  .pv-page:last-child { break-after:auto; }
  .pv-grow { display:none; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}
`;
