// **من أين جاء كلُّ رقمٍ في مقترح التجربة** (§4.hz التكملة ٤): الجرعةُ كما قدّمها النموذج وسببُه وحدودُ البروتوكول وما فعلته البوّابات،
// وكلُّ جهازٍ بسببه واستعمالِ البروتوكول له، وما تُرك من أجهزة البروتوكول، والجولاتُ والزمنُ بمراحله. على الشاشة وحدها فوق صفحات الطباعة.
// ونصُّ النموذج الإنكليزيّ (سببُ الجرعة والجهاز) في سطرٍ مستقلّ باتّجاهه، لا داخل جملةٍ عربية.

import { durationText } from "@/lib/duration_minutes";
import { TIMING_ROLES, TIMING_ROLE_AR, TIMING_STEPS, TIMING_STEP_AR, type TimingSummary } from "@shared/physio_agent_timing";
import { AGENT_PATH_AR, type AgentPath } from "@shared/physio_fast_path";

export const EVAL_MARK = "تجربة — لا تُنفّذ";
export const evalPlanViewUrl = (jobId: number) => `/api/physio/opus-jobs/${jobId}/eval-plan-view`;
export const evalPrintHref = (jobId: number) => `/physio-plan/print?eval=${jobId}`;

export interface EvalMeta {
  jobId: number; fastPath: boolean; outcome: string; status: string; createdAt: string; finishedAt: string | null; costUsd: number | null;
  examChangedSince: boolean; markAr: string; path?: AgentPath | null; executable?: false; scheduleIssues?: { code: string; kind: string; target: string; reasonAr: string }[];
  timing: { totalMs: number | null; queueMs: number | null; processingMs: number | null; segments: { stage: string; stageAr: string; ms: number }[]; breakdown?: TimingSummary | null; noteAr: string };
  turns: { role: string; roleAr: string; turn: number; toolsAr: string[]; stop: string | null }[]; turnsNoteAr: string;
  dose: {
    submitted: { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null; whyEn: string | null } | null;
    final: { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null };
    protocolNow: { totalSessions: number | null; maxTotalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null } | null;
    gateEntries: { code: string; reasonAr: string; before: unknown; after: unknown }[];
    sourceAr: { totalSessions: string; sessionsPerWeek: string; sessionMinutes: string };
  };
  devices: { code: string; nameAr: string; use: string; useAr: string; protocolUseAr: string | null; evidenceAr: string | null; minutes: number | null;
    everyDays: number | null; times: number | null; reasonAr: string | null; reasonEn: string | null; gateNotesAr: string[]; frequencyAr?: string; countAr?: string; reassessAr?: string | null }[];
  omittedDevices: { code: string; nameAr: string; protocolUseAr: string; evidenceAr: string | null; reasonAr: string | null; byAr: string }[];
  rationaleAr: string | null; rationaleEn: string | null; assumptions: string[];
  gateLog: { code: string; kind: string; target: string | null; reasonAr: string }[];
  savedAr: string[];
}

const sec = (ms: number | null) => durationText(ms);
const n = (v: number | null | undefined) => (v == null ? "—" : String(v));
const H = ({ children }: { children: React.ReactNode }) => <div className="text-sm font-bold text-slate-900">{children}</div>;
const En = ({ text, testId }: { text: string | null | undefined; testId?: string }) =>
  text ? <div dir="ltr" className="text-[11px] text-slate-600 text-left whitespace-pre-wrap" data-testid={testId}>{text}</div> : null;

export function EvalDetails({ meta: m }: { meta: EvalMeta }) {
  const d = m.dose;
  return (
    <div className="rounded-md border-2 border-red-300 bg-white p-2.5 space-y-3 min-w-0 text-xs" data-testid="eval-details">
      <div className="rounded bg-red-700 text-white text-center font-bold py-1 text-sm" data-testid="eval-mark">{m.markAr}</div>
      <p className="m-0 text-slate-700">
        مقترحُ التجربة رقم <b dir="ltr">{m.jobId}</b>{m.fastPath ? " — المسارُ السريع" : m.path ? ` — ${AGENT_PATH_AR[m.path]}` : " — المسارُ الكامل"} كما حُفظ لحظةَ انتهائها. للقراءة وحدها:
        لا ينشئ خطّةً ولا نسخةً ولا اعتماداً ولا تنبيهاً.
      </p>
      <div className="rounded border border-red-300 bg-red-50 text-red-900 p-2 space-y-0.5" data-testid="eval-not-executable">
        <b>غيرُ قابلٍ للتنفيذ</b> — مقترحُ تجربة محفوظٌ كما صدر.
        {(m.scheduleIssues ?? []).filter((x) => x.kind === "blocking").length > 0 && <div>ولو كان خطّةً لنُبِّه المعتمِدُ إلى:</div>}
        {(m.scheduleIssues ?? []).filter((x) => x.kind === "blocking").map((x, i) => <div key={i} data-testid={`eval-issue-${x.code}`}>• {x.reasonAr}</div>)}
      </div>
      {m.examChangedSince && <p className="m-0 text-amber-800" data-testid="eval-exam-changed">تغيّرت المعاينةُ بعد هذه التجربة — الخلاصةُ تقرأ المعاينةَ كما هي الآن.</p>}

      <section className="space-y-1" data-testid="eval-timing">
        <H>الزمن</H>
        <div className="flex flex-wrap gap-x-4 gap-y-0.5">
          <span>الكلّيّ: <b>{sec(m.timing.totalMs)}</b></span>
          <span>انتظارُ الطابور: <b>{sec(m.timing.queueMs)}</b></span>
          <span>التشغيل: <b>{sec(m.timing.processingMs)}</b></span>
          {m.costUsd != null && <span>الكلفة: <b dir="ltr">${m.costUsd.toFixed(2)}</b></span>}
        </div>
        <ul className="m-0 ps-4 space-y-0.5">{m.timing.segments.map((s, i) => <li key={i}>{s.stageAr}: <b>{sec(s.ms)}</b></li>)}</ul>
        {m.timing.breakdown && (
          //  §4.ib — نداءاتُ النموذج لكلّ دور وأوّلُ رمزٍ فيها، ثمّ خطواتُ الخادم — أرقامٌ محفوظة وحدها.
          <div className="space-y-0.5" data-testid="eval-timing-breakdown">
            <div className="font-semibold">تفصيلُ التشغيل</div>
            <ul className="m-0 ps-4 space-y-0.5">
              {TIMING_ROLES.filter((r) => m.timing.breakdown!.model[r].calls > 0).map((r) => {
                const x = m.timing.breakdown!.model[r];
                return <li key={r} data-testid={`eval-timing-model-${r}`}>{TIMING_ROLE_AR[r]}: <b>{sec(x.ms)}</b> في {x.calls} نداء — أوّلُ رمز <b>{sec(x.ttftMs)}</b>{x.retries ? ` — إعادات ${x.retries}` : ""}</li>;
              })}
              {TIMING_STEPS.filter((s) => m.timing.breakdown!.steps[s].n > 0).map((s) => (
                <li key={s} data-testid={`eval-timing-step-${s}`}>{TIMING_STEP_AR[s]}: <b>{sec(m.timing.breakdown!.steps[s].ms)}</b></li>
              ))}
            </ul>
          </div>
        )}
        <p className="m-0 text-[11px] text-slate-600">{m.timing.noteAr}</p>
      </section>

      <section className="space-y-1" data-testid="eval-turns">
        <H>جولاتُ النموذج</H>
        <ol className="m-0 ps-4 space-y-0.5">{m.turns.map((t, i) => <li key={i}>{t.roleAr} — الجولة {t.turn + 1}: {t.toolsAr.join("، ") || "نصٌّ بلا أداة"}</li>)}</ol>
        <p className="m-0 text-[11px] text-slate-600">{m.turnsNoteAr}</p>
      </section>

      <section className="space-y-1" data-testid="eval-dose">
        <H>الجرعة — من أين جاءت</H>
        <table className="w-full border-collapse text-[11px]">
          <thead><tr className="bg-slate-100"><th className="border p-1 text-start"></th><th className="border p-1">في الخطّة</th><th className="border p-1">قدّمه النموذج</th><th className="border p-1">البروتوكول الآن</th><th className="border p-1 text-start">المصدر</th></tr></thead>
          <tbody>
            <tr data-testid="eval-dose-total"><td className="border p-1">عددُ الجلسات</td><td className="border p-1 text-center" dir="ltr">{n(d.final.totalSessions)}</td>
              <td className="border p-1 text-center" dir="ltr">{n(d.submitted?.totalSessions)}</td>
              <td className="border p-1 text-center">{d.protocolNow ? <span dir="ltr">{n(d.protocolNow.totalSessions)}{d.protocolNow.maxTotalSessions && d.protocolNow.maxTotalSessions !== d.protocolNow.totalSessions ? ` (≤${d.protocolNow.maxTotalSessions})` : ""}</span> : "—"}</td>
              <td className="border p-1">{d.sourceAr.totalSessions}</td></tr>
            <tr data-testid="eval-dose-spw"><td className="border p-1">في الأسبوع</td><td className="border p-1 text-center" dir="ltr">{n(d.final.sessionsPerWeek)}</td>
              <td className="border p-1 text-center" dir="ltr">{n(d.submitted?.sessionsPerWeek)}</td><td className="border p-1 text-center" dir="ltr">{n(d.protocolNow?.sessionsPerWeek)}</td>
              <td className="border p-1">{d.sourceAr.sessionsPerWeek}</td></tr>
            <tr><td className="border p-1">دقائقُ الجلسة</td><td className="border p-1 text-center" dir="ltr">{n(d.final.sessionMinutes)}</td>
              <td className="border p-1 text-center" dir="ltr">{n(d.submitted?.sessionMinutes)}</td><td className="border p-1 text-center" dir="ltr">{n(d.protocolNow?.sessionMinutes)}</td>
              <td className="border p-1">{d.sourceAr.sessionMinutes}</td></tr>
          </tbody>
        </table>
        <div>سببُ الجرعة كما كتبه النموذج: {d.submitted?.whyEn ? "" : <b>لم يكتب سبباً</b>}</div>
        <En text={d.submitted?.whyEn} testId="eval-dose-why" />
        {d.gateEntries.length > 0 && <ul className="m-0 ps-4">{d.gateEntries.map((e, i) => <li key={i}>البوّابة: {e.reasonAr}</li>)}</ul>}
      </section>

      <section className="space-y-1" data-testid="eval-devices">
        <H>الأجهزةُ المختارة وسببُ كلٍّ منها</H>
        <ul className="m-0 p-0 list-none space-y-1.5">
          {m.devices.map((x) => (
            <li key={x.code} className="rounded border border-slate-200 p-1.5" data-testid={`eval-device-${x.code}`}>
              <div><b>{x.nameAr}</b> — {x.useAr}{x.protocolUseAr ? ` (البروتوكول: ${x.protocolUseAr}${x.evidenceAr ? ` · الدليل: ${x.evidenceAr}` : ""})` : " (ليس في البروتوكول)"}
                {x.minutes ? ` · ${x.minutes} دقيقة` : ""}</div>
              <div>التكرار: {x.frequencyAr ?? (x.everyDays ? `كلَّ ${x.everyDays} أيّام${x.times ? ` × ${x.times}` : ""}` : "—")}{x.countAr ? ` — العدد: ${x.countAr}` : ""}</div>
              {x.reassessAr && <div>يُعاد النظر فيه: {x.reassessAr}</div>}
              <div>السبب: {x.reasonAr || (x.reasonEn ? "" : "لم يكتب النموذج سبباً")}</div>
              <En text={x.reasonEn && !x.reasonAr ? x.reasonEn : null} />
              {x.gateNotesAr.length > 0 && <div className="text-slate-600">البوّابة: {x.gateNotesAr.join("؛ ")}</div>}
            </li>
          ))}
        </ul>
        {m.omittedDevices.length > 0 && <>
          <div className="font-semibold mt-1">أجهزةُ البروتوكول التي لم تُختر</div>
          <ul className="m-0 ps-4 space-y-0.5" data-testid="eval-omitted">
            {m.omittedDevices.map((x) => <li key={x.code}>{x.nameAr} ({x.protocolUseAr}) — {x.byAr}{x.reasonAr ? `: ${x.reasonAr}` : ""}</li>)}
          </ul>
        </>}
      </section>

      {(m.rationaleAr || m.rationaleEn || m.assumptions.length > 0) && (
        <section className="space-y-1" data-testid="eval-rationale">
          <H>تعليلُ النموذج للخطّة</H>
          {m.rationaleAr && <p className="m-0 whitespace-pre-wrap">{m.rationaleAr}</p>}
          <En text={!m.rationaleAr ? m.rationaleEn : null} />
          {m.assumptions.length > 0 && <>
            <div>افتراضاتٌ لم تؤكّدها المعاينة ({m.assumptions.length}):</div>
            {m.assumptions.map((a, i) => <En key={i} text={a} />)}
          </>}
        </section>
      )}

      <section className="space-y-1" data-testid="eval-saved">
        <H>ما حُفظ وما لم يُحفظ</H>
        <ul className="m-0 ps-4 space-y-0.5">{m.savedAr.map((s, i) => <li key={i}>{s}</li>)}</ul>
      </section>
    </div>
  );
}
