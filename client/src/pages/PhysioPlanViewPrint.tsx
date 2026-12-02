// **الخطّةُ للمعالج — عرضُ طباعةٍ عربيّ على A4** (§4.hy — طلبُ المالك ٢٠٢٦-١٢-٠٢ «مساعدُ قرارٍ سريريّ سريع»).
//   `/physio-plan/print?plan=<id>` — المنتظرةُ (للمعتمِد وحده) مسوّدةٌ، والمعتمَدةُ بنسختها وتاريخها (للمعتمِد والأخصائيّ وحاملي أجزائها).
//   `/physio-plan/print?draft=<id>` — اقتراحُ Bionic AI على مسوّدة معاينةٍ لم تُوقَّع — مسوّدةٌ دائماً.
//   `/physio-plan/print?eval=<jobId>` — مقترحُ **تجربة** (§4.hz التكملة ٤، للمسؤول وحده) بوسم «تجربة — لا تُنفّذ» ومصدرِ كلّ رقمٍ فيه فوق الصفحات.
// **المسوّدةُ** تحمل في كلّ صفحة عبارةً بارزة «مسودة — لا تُنفّذ» (عنصرٌ في الصفحة نفسِها لا خلفيةُ CSS — فتخرج في ملفّ الآيفون المصوَّر أيضاً).
// مرتّبةٌ بالمراحل وتسلسل الجلسة: لكلّ مرحلةٍ هدفُها ونطاقُ جلساتها وموعدُ إعادة التقييم، والبنودُ بالترتيب بوضعيتها وأداتها ومستوى المساعدة وجرعتها
// ومتى تتدرّج أو تُخفَّف أو تتوقّف؛ والبرنامجُ المنزليّ وحده، والاحتياطاتُ والإحالةُ العاجلة أوّلَ الورقة. **بلا تقارير النماذج ولا سجلّات التدقيق.**
// وخلاصةُ الطبيب تُعرض فوق الصفحات على الشاشة وحدها ولا تُطبع.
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
import type { PlanView } from "@shared/physio_plan_view";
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
  const rows: { key: string; node: React.ReactNode }[] = useMemo(() => {
    if (!v) return [];
    const out: { key: string; node: React.ReactNode }[] = [];
    if (v.urgentReferral.length || v.stopRules.length || v.forbidden.length) out.push({ key: "urgent", node: (
      <div className="pv-stop" data-testid="pv-urgent">
        {v.stopRules.length > 0 && <><div className="pv-stop-t">أوقف الجلسة فوراً وأبلغ الأخصائيّ إذا:</div>{v.stopRules.map((l, i) => <div key={`s${i}`}>• {l}</div>)}</>}
        {v.forbidden.length > 0 && <div className="pv-forbid">ممنوعٌ لهذا المريض: {v.forbidden.join("؛ ")}</div>}
        {v.urgentReferral.length > 0 && <><div className="pv-stop-t pv-mt">إحالةٌ عاجلة إلى الطبيب (اليوم أو الطوارئ) إذا ظهر:</div>
          {v.urgentReferral.slice(0, 8).map((l, i) => <div key={`u${i}`} className="pv-small">• {l}</div>)}</>}
      </div>
    ) });
    if (v.precautions.length || v.constraints.length) out.push({ key: "prec", node: (
      <div className="pv-block pv-prec" data-testid="pv-precautions">
        <div className="pv-h">الاحتياطاتُ وقيودُ المعاينة</div>
        {v.constraints.length > 0 && <div><b>قيودٌ صريحة: </b>{v.constraints.join("؛ ")}</div>}
        {v.precautions.map((l, i) => <div key={i}>• {l}</div>)}
      </div>
    ) });
    out.push({ key: "dose", node: (
      <div className="pv-facts" data-testid="pv-dose">
        <span>عددُ الجلسات: <b>{v.dose.totalSessions ? arText(v.dose.totalSessions) : "—"}</b></span>
        <span>في الأسبوع: <b>{v.dose.sessionsPerWeek ? arText(v.dose.sessionsPerWeek) : "—"}</b></span>
        <span>مدّةُ الجلسة: <b>{v.dose.sessionMinutes ? `${arText(v.dose.sessionMinutes)} دقيقة` : "—"}</b></span>
        {v.dose.weeks ? <span>نحو <b>{arText(v.dose.weeks)}</b> أسابيع</span> : null}
        {v.reassessAt && <span>أوّلُ إعادة تقييم: <b>{dayOf(v.reassessAt)}</b></span>}
      </div>
    ) });
    for (const ph of v.phases) {
      const head = (
        <div className="pv-phead" data-testid={`pv-phase-${ph.position}`}>
          <div className="pv-h">المرحلة {arText(ph.position)}: {ph.nameAr}{ph.sessions ? <span className="pv-muted"> — {ph.sessions}</span> : null}</div>
          <div className="pv-small"><b>الهدفُ القابل للقياس: </b>{ph.goal || "لم يُكتب — يحدّده الأخصائيّ قبل البدء"}</div>
          {ph.progressWhen && <div className="pv-small"><b>ينتقل إلى التالية حين: </b>{ph.progressWhen}</div>}
          {ph.reassessAt && <div className="pv-small"><b>إعادةُ التقييم: </b>نحو {dayOf(ph.reassessAt)} (آخرَ المرحلة)</div>}
          {ph.education && <div className="pv-small"><b>تعليمُ المريض: </b>{ph.education}</div>}
        </div>
      );
      //  عنوانُ المرحلة لا يبقى وحده آخرَ الصفحة — يُلصق بأوّل بنودها في صفٍّ واحد.
      if (!ph.items.length) out.push({ key: `ph-${ph.position}`, node: head });
      ph.items.forEach((it, idx) => out.push({ key: `it-${ph.position}-${it.kind}-${it.order}`, node: idx === 0 ? <div className="pv-list">{head}{item(it, ph.position)}</div> : item(it, ph.position) }));
    }
    function item(it: PlanView["phases"][number]["items"][number], phasePos: number) {
      return (
        <div className="pv-item" data-testid={`pv-item-${phasePos}-${it.order}`}>
          <span className="pv-ord">{arText(it.order)}</span>
          <div className="pv-main">
            <div><b className="pv-name">{it.nameAr}</b>{it.kind === "device" ? <span className="pv-muted"> — جهاز</span> : null}
              {it.adapted ? <span className="pv-adapted"> — تعليماتٌ معدَّلة لقيود المعاينة</span> : null}</div>
            {flag.get(it.target) && <div className="pv-flag" data-testid={`pv-flag-${it.target}`}>{flag.get(it.target) === "violation"
              ? "⚠ يخالف قيدَ المعاينة — لا يُنفَّذ حتى يُصحَّح" : "⚠ لم يُتحقَّق من توافقه مع قيود المعاينة — يُراجَع قبل التنفيذ"}</div>}
            {(it.position || it.equipment || it.assistance) && (
              <div className="pv-small">{[it.position ? `الوضعية: ${it.position}` : null, it.equipment ? `الأداة: ${it.equipment}` : null,
                it.assistance ? `أسهل (عند الحاجة لمساعدة): ${it.assistance}` : null].filter(Boolean).join(" · ")}</div>
            )}
            {it.steps.length > 0 && <div className="pv-small">{it.steps.slice(0, 5).join(" · ")}</div>}
            {it.note && <div className="pv-small pv-note">{it.note}</div>}
            <div className="pv-dose"><b>الجرعة: </b>{it.dose}</div>
            {it.progression && <div className="pv-small"><b>يتدرّج إلى: </b>{it.progression}</div>}
            {it.stopIf && <div className="pv-small pv-red"><b>يتوقّف إذا: </b>{it.stopIf}</div>}
          </div>
        </div>
      );
    }
    if (v.home.text || v.home.exercises.length) out.push({ key: "home", node: (
      <div className="pv-block pv-home" data-testid="pv-home">
        <div className="pv-h">البرنامجُ المنزليّ (منفصلٌ عن بنود المركز)</div>
        {flag.get("texts:home_program") && <div className="pv-flag" data-testid="pv-flag-home">{flag.get("texts:home_program") === "violation"
          ? "⚠ يخالف قيدَ المعاينة — لا يُعطى للمريض حتى يُصحَّح" : "⚠ لم يُتحقَّق من توافقه مع قيود المعاينة — يُراجَع قبل إعطائه"}</div>}
        {v.home.text && <div className="pv-pre">{v.home.text}</div>}
        {v.home.exercises.length > 0 && <div className="pv-small">{v.home.exercises.map((x) => `${x.nameAr}: ${x.dose}`).join(" · ")}</div>}
      </div>
    ) });
    if (v.measures.length) out.push({ key: "meas", node: (
      <div className="pv-block" data-testid="pv-measures">
        <div className="pv-h">ما يُقاس عند إعادة التقييم</div>
        <div className="pv-small">{v.measures.map((m) => `${m.nameAr}${m.unitAr ? ` (${m.unitAr})` : ""}`).join(" · ")}</div>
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
  }, [v, draft, flag, evalId]);

  const [counts, setCounts] = useState<number[] | null>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setCounts(null); }, [data]);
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
    fileName: `${data?.patient.code ?? planId ?? draftId ?? evalId}-plan-${evalId ? `eval-${evalId}` : draft ? "draft" : `v${v?.version ?? ""}`}.pdf` });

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
          <Button size="sm" className="h-9 gap-1" onClick={() => printer.run()} disabled={printer.disabled} data-testid="button-pv-print">
            {printer.preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
        {data?.stale && <p className="m-0 text-xs text-amber-800">تغيّرت المعاينةُ بعد أن كتب Bionic AI هذا الاقتراح — راجِعه قبل الاعتماد.</p>}
      </div>
      {data?.summary && <div className="no-print mx-auto my-3 px-3" style={{ maxWidth: "210mm" }}><DoctorSummary summary={data.summary} doseChecks={data.doseChecks} /></div>}
      {data?.evalMeta && <div className="no-print mx-auto my-3 px-3" style={{ maxWidth: "210mm" }}><EvalDetails meta={data.evalMeta} /></div>}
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
.pv-sign { display:flex; flex-direction:column; gap:5mm; padding-top:4mm; font-size:12px; }
.pv-grow { flex:1; }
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
