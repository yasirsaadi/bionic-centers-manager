// **مقترحُ التجربة كاملاً للقراءة** (§4.hz التكملة ٤ — طلبُ المالك ٢٠٢٦-١٢-٠٢ بعد تجربتَي النموذج الحقيقيّ ٢٨ و٢٩):
//   التجربةُ (`kind = 'eval'`) تحفظ اقتراحَها بعد البوّابات في نتيجتها (`result.proposal.acceptedGated` — §4.he C6) ولا تكتب خطّة.
//   هذا يعرضه بعرض الخطّة القائم (`planViewPayload`) بوسم «تجربة — لا تُنفّذ»، ومعه **من أين جاء كلُّ رقم**: الجرعةُ كما قدّمها النموذج وسببُه
//   وما تفعله البوّاباتُ بها وحدودُ البروتوكول، وكلُّ جهازٍ بسببه واستعمالِ البروتوكول له، وما تُرك من أجهزة البروتوكول، والجولاتُ والزمنُ بمراحله.
// **قراءةٌ وحدها**: لا خطّةَ ولا نسخةَ ولا اعتمادَ ولا تنبيهَ ولا سطرَ تدقيق — وللمسؤول وحده كصفحة «تكلفة Bionic AI». وما لم يُحفظ لا يُخترع:
//   تجربةٌ بلا اقتراحٍ محفوظ ⟵ ٤٠٩ `eval_no_proposal` بنصّه، ولا تُعاد كتابتُها من الملخّص.
import { deviceLineName, snapLineKey } from "@shared/physio_device_variant"; // §4.is
import { agentPathOf, type AgentPath } from "@shared/physio_fast_path";
import { sql } from "drizzle-orm";
import { summarizeTiming, type TimingSummary } from "@shared/physio_agent_timing";
import { db } from "../db";
import { baghdadDayOf } from "@shared/ai_pricing";
import type { GatedPlan, GateLogEntry } from "@shared/physio_agent_gates";
import { loadExam } from "./context";
import { snapshotFromGatedTx, deviceLabels } from "./versions";
import { planViewPayload, type PlanViewPayload } from "../physio_plans/plan_view";
import { getJob } from "./store";
import { deviceCountAr, deviceFrequencyAr, planSchedule, type ScheduleIssue } from "@shared/physio_plan_schedule";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
export const EVAL_MARK = "تجربة — لا تُنفّذ";

const STAGE_AR: Record<string, string> = {
  queue: "انتظارُ الطابور", reading: "قراءةُ المعاينة والمكتبة", writing: "الكاتب (النموذج)", gates: "البوّاباتُ الحتمية", review: "المراجع (النموذج)",
  audit: "المدقّق (النموذج)", saving: "الحفظ", research: "البحث",
};
const CENTRE_USE_AR: Record<string, string> = { core: "أساسيّ", adjunct: "مساعد", not_used: "لا يُستخدم" };
const USE_AR: Record<string, string> = { core: "أساسيّ", adjunct: "مساعد" };
const EVIDENCE_AR: Record<string, string> = { recommended: "موصى به", optional: "اختياريّ", not_recommended: "غيرُ موصى به", conflicting: "متضارب" };
const TOOL_AR: Record<string, string> = {
  get_protocol: "قراءةُ البروتوكول كاملاً", search_exercises: "بحثٌ في بطاقات التمارين", get_exercises: "قراءةُ بطاقات تمارين", submit_plan: "تقديمُ الخطّة",
  decline_plan: "لا خطّة", report_new_finding: "أوقف — موجودٌ جديد", ask_questions: "أسئلة", web_search: "بحثٌ في الويب", web_fetch: "فتحُ صفحة",
};

export interface EvalTiming {
  totalMs: number | null; queueMs: number | null; processingMs: number | null;
  /** مراحلُ التشغيل بأزمنتها من `stages` — والنموذجُ داخل «الكاتب» وحده في المسار السريع. */
  segments: { stage: string; stageAr: string; ms: number }[];
  /** §4.ib — تفصيلُ النداءات والخطوات (أرقامٌ وحدها)، أو `null` لتجربةٍ قبل الترحيل 223. */
  breakdown: TimingSummary | null;
  noteAr: string;
}
export interface EvalMeta {
  jobId: number; fastPath: boolean; outcome: string; status: string; createdAt: string; finishedAt: string | null; costUsd: number | null;
  examChangedSince: boolean; markAr: string;
  /** §4.ix — الطريقُ: «من المكتبة مباشرةً» أم «بحثٌ أعمق» (`agentPathOf`) — وما قبل §4.ix `null`. */ path: AgentPath | null;
  /** §4.ia — مقترحُ التجربة لا يُنفَّذ أبداً؛ وما يمنعه لو كان خطّةً من الجدول الفعليّ نفسِه. */ executable: false; scheduleIssues: ScheduleIssue[];
  timing: EvalTiming;
  /** كلُّ جولةٍ للنموذج: مَن وبماذا انتهت — من `result.trace` المحفوظ. */
  turns: { role: string; roleAr: string; turn: number; toolsAr: string[]; stop: string | null }[];
  turnsNoteAr: string;
  dose: {
    submitted: { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null; whyEn: string | null } | null;
    final: { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null };
    protocolNow: { totalSessions: number | null; maxTotalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null } | null;
    gateEntries: { code: string; reasonAr: string; before: unknown; after: unknown }[];
    sourceAr: { totalSessions: string; sessionsPerWeek: string; sessionMinutes: string };
  };
  devices: { code: string; nameAr: string; use: string; useAr: string; protocolUseAr: string | null; evidenceAr: string | null; minutes: number | null;
    everyDays: number | null; times: number | null; reasonAr: string | null; reasonEn: string | null; gateNotesAr: string[]; frequencyAr: string; countAr: string; reassessAr: string | null }[];
  omittedDevices: { code: string; nameAr: string; protocolUseAr: string; evidenceAr: string | null; reasonAr: string | null; byAr: string }[];
  rationaleAr: string | null; rationaleEn: string | null; assumptions: string[];
  gateLog: { code: string; kind: string; target: string | null; reasonAr: string }[];
  savedAr: string[];
}

const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** المراحلُ بأزمنتها — من الطلب إلى البدء طابورٌ، ثمّ كلُّ مرحلةٍ حتى التي تليها، والأخيرةُ حتى النهاية. */
export function evalTiming(j: { createdAt: Date | string; startedAt: Date | string | null; finishedAt: Date | string | null; stages: { stage: string; at: string }[]; timing?: unknown }): EvalTiming {
  const t = (v: Date | string | null) => (v == null ? null : new Date(v).getTime());
  const c = t(j.createdAt), s = t(j.startedAt), f = t(j.finishedAt);
  const segs: EvalTiming["segments"] = [];
  const st = (j.stages ?? []).filter((x) => x && x.stage && x.at);
  for (let i = 0; i < st.length; i++) {
    const a = new Date(st[i].at).getTime();
    const b = i + 1 < st.length ? new Date(st[i + 1].at).getTime() : f;
    if (b == null || !Number.isFinite(a) || b < a) continue;
    segs.push({ stage: st[i].stage, stageAr: STAGE_AR[st[i].stage] ?? st[i].stage, ms: b - a });
  }
  return {
    totalMs: c != null && f != null ? f - c : null, queueMs: c != null && s != null ? s - c : null, processingMs: s != null && f != null ? f - s : null,
    segments: segs,
    breakdown: summarizeTiming(j.timing),
    noteAr: summarizeTiming(j.timing)
      ? "الانتظارُ من الطلب حتى أخذه العامل، ثمّ مراحلُ التشغيل بوقت بدء كلٍّ منها، ثمّ التفصيل: زمنُ نداءات النموذج لكلّ دور (وأوّلُ رمزٍ فيها) وزمنُ خطوات الخادم."
      : "الانتظارُ من الطلب حتى أخذه العامل، ثمّ مراحلُ التشغيل بوقت بدء كلٍّ منها — لم يُحفظ تفصيلُ النداءات لهذه التجربة (قبل الترحيل 223).",
  };
}

export class EvalViewError extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }

export async function evalPlanView(jobId: number, ex: any = db): Promise<PlanViewPayload & { evalMeta: EvalMeta; jobId: number }> {
  const job = await getJob(jobId);
  if (!job || job.kind !== "eval") throw new EvalViewError(404, "eval_not_found", "لا تجربةَ بهذا الرقم");
  const g = (job.result?.proposal?.acceptedGated ?? null) as GatedPlan | null;
  if (job.status !== "succeeded" || !g) {
    throw new EvalViewError(409, "eval_no_proposal", job.status === "succeeded"
      ? "لم تُحفظ تفاصيلُ الخطّة لهذه التجربة — لا يُعاد إنشاؤها من الملخّص"
      : "لم تنتهِ هذه التجربةُ بخطّة — لا اقتراحَ لعرضه");
  }
  const submitted = (job.result?.proposal?.accepted ?? null) as Record<string, any> | null;
  const exam = await loadExam(ex, job.examId);
  const startDay = baghdadDayOf(new Date(job.createdAt));
  const snapshot = await snapshotFromGatedTx(ex, g, { patientId: job.patientId, branchId: job.branchId, exam, forbidden: [], gateCode: null, sources: { fetchedInJob: job.id } });
  const payload = await planViewPayload(ex, { snapshot, draft: true, version: null, versionAt: null, versionBy: null, exam, qa: job.qa ?? [], patientId: job.patientId,
    branchId: job.branchId, startDay, forDoctor: true, assumptions: Array.isArray(g.assumptions) ? g.assumptions : [], questionsPending: 0 });

  // ── البروتوكولُ كما هو الآن (قد يكون عُدّل بعد التجربة — يُقال) ──
  const pr = g.protocolId ? rows(await ex.execute(sql`SELECT total_sessions, max_total_sessions, sessions_per_week, session_minutes, updated_at FROM physio_protocols WHERE id = ${g.protocolId}`))[0] ?? null : null;
  const lines = g.protocolId ? rows(await ex.execute(sql`SELECT dv.code, d.centre_use, d.evidence FROM physio_protocol_devices d JOIN devices dv ON dv.id = d.device_id
      WHERE d.protocol_id = ${g.protocolId} ORDER BY d.display_order, d.id`)) : [];
  const lineOf = new Map(lines.map((l) => [String(l.code), l]));
  const labels = await deviceLabels(ex);
  const nameOf = (c: string) => labels.get(c)?.nameAr ?? c;
  const log: GateLogEntry[] = Array.isArray(job.result?.gateLog) ? job.result.gateLog : [];
  //  الجولةُ الأخيرة وحدها حكمت الاقتراحَ المحفوظ — والسجلُّ يجمع الجولات كلَّها بترتيبها؛ فما يخصّ الجرعة يُقرأ من آخره.
  const doseEntries = log.filter((e) => typeof e.target === "string" && e.target.startsWith("dose"));
  const lastFor = (t: string) => [...doseEntries].reverse().find((e) => e.target === t) ?? null;
  const sd = submitted?.dose ?? null;
  const sameNum = (a: unknown, b: unknown) => a != null && b != null && Number(a) === Number(b);
  const srcOf = (field: "totalSessions" | "sessionsPerWeek" | "sessionMinutes", target: string, protoVal: number | null): string => {
    const clamp = lastFor(target);
    const fin = (g as any)[field] as number | null;
    //  مراجعةُ Codex على #862: السجلُّ يجمع الجولات كلَّها بلا رقم جولة — فقصٌّ في جولةٍ سابقة لا يُنسب إلى الجولة المقبولة إلّا إن كان ما قدّمته
    //  هي (`accepted`) هو نفسُه ما قُصّ («قبل»). قدّمت الأخيرةُ الرقمَ مباشرةً ⟵ اختيارُ النموذج لا قصّ.
    if (clamp && clamp.after === fin && (!sd || sd[field] == null || sameNum(sd[field], clamp.before))) return `قدّمه النموذج ${clamp.before} فقصّته البوّابةُ إلى ${clamp.after} — حدُّ البروتوكول`;
    if (sd && sd[field] != null) return sd[field] === protoVal ? `اختيارُ النموذج — يساوي رقمَ البروتوكول (${protoVal})` : `اختيارُ النموذج داخل حدود البروتوكول${protoVal != null ? ` (البروتوكول ${protoVal})` : ""}`;
    if (sd && sd[field] == null && fin != null) return "لم يكتبه النموذج — أُخذ من البروتوكول";
    return fin == null ? "—" : "غيرُ معروف من المحفوظ";
  };
  const devGate = (code: string) => log.filter((e) => e.target === `device:${code}`).map((e) => e.reasonAr);
  const sch = planSchedule(snapshot);
  const devices = g.devices.map((d) => {
    const l = lineOf.get(d.deviceCode);
    return { code: d.deviceCode, nameAr: deviceLineName(nameOf(d.deviceCode), d.variantAr), use: d.use, useAr: USE_AR[d.use] ?? d.use,
      protocolUseAr: l ? CENTRE_USE_AR[String(l.centre_use)] ?? String(l.centre_use) : null, evidenceAr: l ? EVIDENCE_AR[String(l.evidence)] ?? String(l.evidence ?? "") : null,
      minutes: d.minutes, everyDays: d.everyDays, times: d.times, reasonAr: d.reasonAr ?? null, reasonEn: d.reasonEn ?? null, gateNotesAr: Array.from(new Set(devGate(d.deviceCode))),
      //  §4.is — الجدولُ بالسطر: استعمالان للجهاز سطران.
      frequencyAr: deviceFrequencyAr(snapLineKey(d), sch, { after: false }), countAr: deviceCountAr(snapLineKey(d), sch), reassessAr: d.reassessAr ?? null };
  });
  const chosen = new Set(g.devices.map((d) => d.deviceCode));
  const removedBy = new Map((g.removed ?? []).map((r) => [r.deviceCode, r]));
  //  مراجعةُ Codex على #862: سطرُ البروتوكول **الآن** قد يكون أُضيف بعد التجربة — فلا يُنسب إلى النموذج تركُه إلّا بأثرٍ في سجلّ تلك التجربة نفسِها
  //  (`protocol_device_omitted` — البوّابةُ تكتبه لكلّ جهازٍ في البروتوكول لم يُختر)؛ وبلا أثر ⟵ «حالتُه وقتَ التجربة غيرُ معروفة».
  const omittedThen = new Set(log.filter((e) => e.code === "protocol_device_omitted" && typeof e.target === "string").map((e) => String(e.target).replace(/^device:/, "")));
  const omittedDevices = lines.filter((l) => !chosen.has(String(l.code))).map((l) => {
    const r = removedBy.get(String(l.code));
    const notUsed = l.centre_use === "not_used";
    const unknownThen = !r && !notUsed && !omittedThen.has(String(l.code));
    return { code: String(l.code), nameAr: nameOf(String(l.code)), protocolUseAr: CENTRE_USE_AR[String(l.centre_use)] ?? String(l.centre_use),
      evidenceAr: EVIDENCE_AR[String(l.evidence)] ?? null,
      reasonAr: r?.reasonAr ?? (notUsed ? "البروتوكولُ يقول «لا يُستخدم» في المركز" : null),
      byAr: r ? (r.by === "gate" ? "البوّابات" : "النموذج") : notUsed ? "البروتوكول"
        : unknownThen ? "لا أثرَ له في سجلّ هذه التجربة — ربّما أُضيف إلى البروتوكول بعدها، فحالتُه وقتَها غيرُ معروفة" : "النموذج — لم يكتب سبباً" };
  });
  const trace: any[] = Array.isArray(job.result?.trace) ? job.result.trace : [];
  const turns = trace.map((t) => ({ role: String(t.role), roleAr: t.role === "writer" ? "الكاتب" : t.role === "reviewer" ? "المراجع" : t.role === "auditor" ? "المدقّق" : String(t.role),
    turn: Number(t.turn) || 0, toolsAr: (Array.isArray(t.tools) ? t.tools : []).map((n: string) => TOOL_AR[n] ?? n), stop: t.stop ?? null }));
  const writerTurns = turns.filter((t) => t.role === "writer");
  const turnsNoteAr = writerTurns.length === 2 && writerTurns[0].toolsAr.includes(TOOL_AR.get_protocol) && writerTurns[1].toolsAr.includes(TOOL_AR.submit_plan)
    ? "جولتان لأنّ تعليمةَ المسار السريع تطلب قراءةَ البروتوكول بأداة «get_protocol» قبل التقديم: الجولةُ الأولى تطلب الأداة، والثانيةُ تقدّم الخطّة بعد قراءته — لا بحثَ ولا أسئلة."
    : turns.length ? `${turns.length} جولة — بأدواتها كما سُجّلت.` : "لم يُحفظ سجلُّ الجولات لهذه التجربة.";
  const examNow = exam ? (await import("./context")).fingerprintOf(exam) : null;
  const costUsd = num(rows(await ex.execute(sql`SELECT cost_usd FROM physio_agent_jobs WHERE id = ${job.id}`))[0]?.cost_usd);
  const evalMeta: EvalMeta = {
    jobId: job.id, fastPath: job.fastPath, path: agentPathOf(job.result, job.fastPath), outcome: String(job.result?.eval?.outcome ?? job.status), status: job.status,
    createdAt: new Date(job.createdAt).toISOString(), finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null, costUsd,
    examChangedSince: Boolean(examNow && job.examFingerprint && examNow !== job.examFingerprint), markAr: EVAL_MARK,
    executable: false, scheduleIssues: sch.issues,
    timing: evalTiming(job),
    turns, turnsNoteAr,
    dose: {
      submitted: sd ? { totalSessions: num(sd.totalSessions), sessionsPerWeek: num(sd.sessionsPerWeek), sessionMinutes: num(sd.sessionMinutes), whyEn: sd.whyEn ?? null } : null,
      final: { totalSessions: g.totalSessions, sessionsPerWeek: g.sessionsPerWeek, sessionMinutes: g.sessionMinutes },
      protocolNow: pr ? { totalSessions: num(pr.total_sessions), maxTotalSessions: num(pr.max_total_sessions), sessionsPerWeek: num(pr.sessions_per_week), sessionMinutes: num(pr.session_minutes) } : null,
      gateEntries: doseEntries.map((e) => ({ code: e.code, reasonAr: e.reasonAr, before: e.before ?? null, after: e.after ?? null })),
      sourceAr: {
        totalSessions: srcOf("totalSessions", "dose.total_sessions", pr ? num(pr.total_sessions) : null),
        sessionsPerWeek: srcOf("sessionsPerWeek", "dose.sessions_per_week", pr ? num(pr.sessions_per_week) : null),
        sessionMinutes: srcOf("sessionMinutes", "dose.session_minutes", pr ? num(pr.session_minutes) : null),
      },
    },
    devices, omittedDevices,
    rationaleAr: g.rationaleAr ?? null, rationaleEn: g.rationaleEn ?? null, assumptions: Array.isArray(g.assumptions) ? g.assumptions : [],
    gateLog: log.map((e) => ({ code: e.code, kind: e.kind, target: e.target, reasonAr: e.reasonAr })),
    savedAr: [
      "الخطّةُ كما خرجت من البوّابات (المراحلُ والتمارينُ والجرعاتُ والأجهزةُ والنصوص) محفوظةٌ مع التجربة نفسِها.",
      sd ? "الجرعةُ كما قدّمها النموذج قبل البوّابات محفوظة، ومعها سببُه إن كتبه." : "الجرعةُ كما قدّمها النموذج قبل البوّابات غيرُ محفوظة لهذه التجربة.",
      "سببُ كلّ جهاز كما كتبه النموذج، وسجلُّ البوّابات، وجولاتُ النموذج بأدواتها، وأوقاتُ بدء المراحل.",
      "زمنُ كلّ نداءٍ للنموذج وأوّلُ رمزٍ فيه وزمنُ خطوات الخادم (السياقُ والبوّاباتُ والأدواتُ والحفظ) أرقاماً وحدها — للتجارب بعد الترحيل 223، ولا نصَّ سريريّاً فيها.",
      "بطاقاتُ التمارين وإعداداتُ البروتوكول تُقرأ كما هي الآن — إن عُدّلت بعد التجربة ظهر نصُّها الجديد.",
    ],
  };
  return { ...payload, evalMeta, jobId: job.id };
}
