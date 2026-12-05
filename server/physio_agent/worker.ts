// **العاملُ في الخلفية** (§4.ha الفقرة ٤.٤) — لا يعمل الوكيلُ على طلب HTTP (Cloudflare يقطعه نحو ١٠٠ ثانية): نبضٌ كلَّ ١٥ ثانية يستعيد الوظائفَ
// الميتة، ويصالح ما ضاع، ويأخذ وظيفةً بـ`FOR UPDATE SKIP LOCKED`. وأثناء التشغيل **نبضٌ بالمؤقّت** كلَّ ٣٠ ثانية مستقلٌّ عن البثّ (صمتُ دقائق
// بين أحداث البثّ لا يُفقد الوظيفة)، ومهلةُ ساعتين، والإيقافُ يصل خلال نبضة، وإطفاءُ الخادم يعيدها للطابور **بلا** احتساب إخفاق.
import os from "os";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { JOB_ERROR_TEXTS, JOB_STAGE_LABELS, type JobStage } from "@shared/physio_agent";
import { AgentFatal, AgentStop, agentEnabled } from "./model";
import { TransientExhausted } from "./conversation";
import { runJob, type Outcome } from "./pipeline";
import { cancelActiveJobsTx, jobOf, lockPatientAgent, lostRequestNoticeTx, notifyApproversTx, notifyExaminerTx, questionCheckpoint, signalJob, SYSTEM_ACTOR, type JobRecord } from "./store";
import { stripNoteEcho } from "@shared/physio_agent_privacy";
import { reconcilerScan, setWorkerNudge } from "./reconcile";
import { TIMING_MAX } from "@shared/physio_agent_timing";
import { addJobUsageDelta, clearProviderBlock, costThresholdNotices, providerBlock, providerBlockedJobSql, seedLegacyCost, setProviderBlock } from "./cost";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];

export const INSTANCE_ID = `${os.hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
//  مهلةُ التشغيل ستُّ ساعات: جولةُ `xhigh` بمخرجٍ طويل قد تأخذ نصفَ ساعة، والكاتبُ والمراجعُ (ثلاثُ جولات) والمدقّقُ وإعاداتُ الخدمة قد تتجاوز ساعتين —
//  والمالكُ: «الوقتُ والكلفة لا يهمّان».
const DEFAULT_RUN_CAP_MS = 6 * 3600_000;
const timing = { tickMs: 15_000, heartbeatMs: 30_000, staleMs: 5 * 60_000, runCapMs: Number(process.env.PHYSIO_AGENT_RUN_CAP_MS) || DEFAULT_RUN_CAP_MS };
const REQUEUE_BACKOFF_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000];
export function setAgentTimingForTests(t: Partial<typeof timing> | null): void {
  Object.assign(timing, t ?? { tickMs: 15_000, heartbeatMs: 30_000, staleMs: 5 * 60_000, runCapMs: DEFAULT_RUN_CAP_MS });
}
let sleepImpl: (ms: number, signal: AbortSignal) => Promise<void> = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(signal.reason); };
  signal.addEventListener("abort", onAbort, { once: true });
});
export function setAgentSleepForTests(fn: ((ms: number, signal: AbortSignal) => Promise<void>) | null): void {
  sleepImpl = fn ?? ((ms, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal.reason); };
    signal.addEventListener("abort", onAbort, { once: true });
  }));
}

const inflight = new Map<number, { ac: AbortController; token: string; done: Promise<void> }>();

/** **أخذُ وظيفة** — واحدةٌ لكلّ نداء، ولا يأخذ اثنان الوظيفةَ نفسَها (`SKIP LOCKED`). و`locked_by` **رمزٌ لكلّ أخذ** (`<العامل>:<عشوائيّ>`)
 *  لا اسمُ العامل وحده: تشغيلٌ قديم استُعيدت وظيفتُه ثمّ أخذها العاملُ نفسُه ثانيةً لا يطابق رمزَها الجديد فيقف. */
export async function claimOne(me = INSTANCE_ID): Promise<JobRecord | null> {
  const token = `${me}:${randomUUID().slice(0, 8)}`;
  return db.transaction(async (tx) => {
    //  §4.he التكملة ٣ — **منعُ المنصّة قائم ⟵ لا يُؤخذ ما يوقفه** (القاعدةُ نفسُها في `enqueueTx`): ما وُضع قبل المنع يبقى في الطابور ويُؤخذ بعد سقوطه،
    //  فلا يصطدم بالحدّ نفسِه ولا يمدّه. والضغطةُ والتوقيعُ بيد إنسان يُؤخذان.
    const held = (await providerBlock(tx)) ? sql`AND NOT ${providerBlockedJobSql()}` : sql``;
    const r = rows(await tx.execute(sql`
      WITH c AS (SELECT id FROM physio_agent_jobs
                  WHERE status = 'queued' AND NOT cancel_requested AND run_after <= now() AND failures < max_failures ${held}
                  ORDER BY run_after, id FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE physio_agent_jobs j SET status = 'running', locked_at = now(), locked_by = ${token}, heartbeat_at = now(), runs = j.runs + 1,
             started_at = COALESCE(j.started_at, now()), stage = 'reading', updated_at = now()
        FROM c WHERE j.id = c.id RETURNING j.*`))[0];
    if (!r) return null;
    const job = jobOf(r);
    await logAudit({ entityType: "physio_agent_job", entityId: job.id, action: "claim", userName: "Bionic AI", branchId: job.branchId,
      newValues: { by: token, run: job.runs, failures: job.failures }, notes: "بدأ Bionic AI العملَ على الوظيفة", tx });
    return job;
  });
}

/** **استعادةُ الميتة** — بلا نبضٍ ٥ دقائق: الملغاةُ بطلبٍ تُلغى، وغيرُها يعود للطابور بإخفاقٍ محسوب، وعند الحدّ `worker_lost`. */
export async function recoverStale(): Promise<number> {
  //  المنتظرةُ بطلب إلغاء (`release` قبل النبضة التالية ثمّ إطفاء) لا يأخذها أحدٌ أبداً — تُلغى هنا فلا تحبس المريض.
  const parked = rows(await db.execute(sql`SELECT id FROM physio_agent_jobs WHERE status = 'queued' AND cancel_requested`)).map((r) => Number(r.id));
  for (const id of parked) {
    await db.transaction(async (tx) => {
      const cur = rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${id} AND status = 'queued' AND cancel_requested FOR UPDATE SKIP LOCKED`))[0];
      if (!cur) return;
      const job = jobOf(cur);
      const code = job.cancelReason ?? "cancelled_by_user";
      await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = ${code}, error = ${JOB_ERROR_TEXTS[code] ?? code},
        finished_at = now(), locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${job.id}`);
      await logAudit({ entityType: "physio_agent_job", entityId: job.id, action: "cancelled", userName: "Bionic AI", branchId: job.branchId,
        newValues: { code, from: "queued" }, notes: JOB_ERROR_TEXTS[code] ?? code, tx });
    });
  }
  const stale = rows(await db.execute(sql`SELECT * FROM physio_agent_jobs WHERE status = 'running'
      AND heartbeat_at < now() - make_interval(secs => ${timing.staleMs / 1000})`)).map(jobOf)
    //  ما يعمل في هذه النسخة لا يُستعاد (نبضُه تعطّل لانقطاع القاعدة، وهو حيّ) — يوقفه نبضُه حين يعود إن سُرق.
    .filter((j) => !inflight.has(j.id));
  for (const j of stale) {
    await db.transaction(async (tx) => {
      //  إعادةُ الفحص في المعاملة: ما زالت تعمل **وما زال نبضُها قديماً** — نبضةٌ وصلت بين القراءتين تُبقيها لصاحبها.
      const cur = rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${j.id} AND status = 'running'
          AND heartbeat_at < now() - make_interval(secs => ${timing.staleMs / 1000}) FOR UPDATE SKIP LOCKED`))[0];
      if (!cur) return;
      const job = jobOf(cur);
      if (job.cancelRequested) {
        const code = job.cancelReason ?? "cancelled_by_user";
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'cancelled', error_code = ${code}, error = ${JOB_ERROR_TEXTS[code] ?? code},
          finished_at = now(), locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${job.id}`);
      } else if (job.failures + 1 < job.maxFailures) {
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'queued', failures = failures + 1, locked_by = NULL, locked_at = NULL,
          run_after = now(), updated_at = now() WHERE id = ${job.id}`);
      } else {
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'failed', failures = max_failures, error_code = 'worker_lost', error = ${JOB_ERROR_TEXTS.worker_lost},
          finished_at = now(), locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${job.id}`);
        await reviseFailedNoticeTx(tx, job, "worker_lost");
      }
      await logAudit({ entityType: "physio_agent_job", entityId: job.id, action: "recover_stale", userName: "Bionic AI", branchId: job.branchId,
        newValues: { from: job.lockedBy, failures: job.failures }, tx });
    });
    await signalJob(j);
  }
  return stale.length;
}

/** **طلبُ المعتمِد إلى Opus انتهى بنفاد المحاولات** (انقطاعُ الخدمة · المهلة · العاملُ الضائع) — يُقال للمعتمِدين كسائر نهاياته، لا يموت صامتاً. */
async function reviseFailedNoticeTx(tx: any, j: JobRecord, code: string): Promise<void> {
  if (j.kind !== "revise") return;
  await notifyApproversTx(tx, j, `⚠️ لم يُكمل Bionic AI طلبَ التعديل: ${JOB_ERROR_TEXTS[code] ?? code}`, j.planId ? `/physio/plans/${j.planId}` : `/patients/${j.patientId}`);
}

/** مفتاحُ آخر تنبيهٍ بنفاد الرصيد في `system_settings` — الرصيدُ واحدٌ للحساب كلّه، فالتنبيهُ عامٌّ لا لكلّ وظيفة. */
export const CREDIT_NOTICE_KEY = "physio_agent_credit_notice_at";
/** ومفتاحُ آخر تنبيهٍ بحدّ الإنفاق في لوحة المنصّة (§4.he التكملة ٢) — مستقلٌّ عن الرصيد: قد يقع الاثنان. */
export const SPEND_LIMIT_NOTICE_KEY = "physio_agent_spend_limit_notice_at";
export const CREDIT_NOTICE_HOURS = 6;
/** **مرّةً كلَّ ست ساعات على الأكثر** لكلّ مفتاح — `UPDATE … WHERE value < now() - 6h RETURNING` جملةٌ واحدة، والثاني يجد القيمةَ الجديدة بعد قفل الصفّ. */
async function throttleNoticeTx(tx: any, key: string): Promise<boolean> {
  await tx.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${key}, '1970-01-01T00:00:00Z', now())
    ON CONFLICT (setting_key) DO NOTHING`);
  return rows(await tx.execute(sql`UPDATE system_settings SET setting_value = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), updated_at = now()
     WHERE setting_key = ${key} AND setting_value::timestamptz < now() - make_interval(hours => ${CREDIT_NOTICE_HOURS}) RETURNING 1`)).length > 0;
}
/**
 * **نفد رصيدُ حساب Bionic AI** (§4.he) — المعتمِدون (والمسؤولُ منهم: المالك) والفاحصُ يُنبَّهون **مرّةً كلَّ ست ساعات على الأكثر**:
 * عاملان فشلا معاً لا يرسلان تنبيهين.
 */
export async function creditNoticeTx(tx: any, j: JobRecord): Promise<boolean> {
  if (!(await throttleNoticeTx(tx, CREDIT_NOTICE_KEY))) return false;
  await notifyApproversTx(tx, j, "⚠️ نفد رصيدُ حساب Bionic AI — لم تُكتب الخطّة. اشحن الرصيد ثمّ اضغط «أعِد المحاولة» من ملفّ المريض", `/patients/${j.patientId}`);
  await notifyExaminerTx(tx, j, "⚠️ نفد رصيدُ حساب Bionic AI فلم تُكتب الخطّة — أخبر المالك ليشحن الرصيد");
  return true;
}
/** **بلغ حدُّ الإنفاق في لوحة المنصّة** (§4.he التكملة ٢) — بالقاعدة نفسِها: مرّةً كلَّ ست ساعات، للمعتمِدين والفاحص. */
export async function spendLimitNoticeTx(tx: any, j: JobRecord): Promise<boolean> {
  if (!(await throttleNoticeTx(tx, SPEND_LIMIT_NOTICE_KEY))) return false;
  await notifyApproversTx(tx, j, "⚠️ بلغ Bionic AI حدَّ الإنفاق الذي ضُبط في لوحة المنصّة — لم تُكتب الخطّة. ارفع الحدّ من لوحة المنصّة (أو انتظر بداية الشهر) ثمّ اضغط «أعِد المحاولة» من ملفّ المريض", `/patients/${j.patientId}`);
  await notifyExaminerTx(tx, j, "⚠️ بلغ Bionic AI حدَّ الإنفاق الذي ضُبط في لوحة المنصّة فلم تُكتب الخطّة — أخبر المالك");
  return true;
}

/** ملاحظةٌ على آخر سطرٍ في المراحل — يُنتظر في `pipeline.ts` قبل المرحلة التالية، فهو سطرُ مرحلتها. */
async function noteStage(job: JobRecord, me: string, noteAr: string): Promise<void> {
  await db.execute(sql`UPDATE physio_agent_jobs
      SET stages = jsonb_set(stages, ARRAY[(jsonb_array_length(stages) - 1)::text, 'noteAr'], to_jsonb(${noteAr.slice(0, 300)}::text)), updated_at = now()
    WHERE id = ${job.id} AND locked_by = ${me} AND status = 'running' AND jsonb_array_length(stages) > 0`);
  await signalJob(job);
}

async function setStage(job: JobRecord, me: string, stage: JobStage): Promise<void> {
  const entry = { stage, at: new Date().toISOString(), noteAr: JOB_STAGE_LABELS[stage] ?? null };
  const r = await db.execute(sql`UPDATE physio_agent_jobs SET stage = ${stage}, stages = stages || ${JSON.stringify([entry])}::jsonb, updated_at = now()
    WHERE id = ${job.id} AND locked_by = ${me} AND status = 'running'`);
  if (Number(r.rowCount ?? 0) === 0) throw new AgentStop("lost");
  await signalJob(job);
}

/** **إنهاءُ التشغيل** — محروسٌ بملكيّته؛ وطلبُ إلغاءٍ وصل في الأثناء يغلب أيَّ نتيجة. */
async function finishRun(job: JobRecord, me: string, o: Outcome | { kind: "requeue"; code: string; error: string; delayMs: number; countFailure: boolean }
  | { kind: "release" }): Promise<void> {
  if (o.kind === "succeeded" || o.kind === "done") { await signalJob(job); return; }
  if (job.kind === "eval") { await finishEvalRun(job, me, o); return; }
  await db.transaction(async (tx) => {
    const cur = rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${job.id} AND locked_by = ${me} AND status = 'running' FOR UPDATE`))[0];
    if (!cur) return;
    const j = jobOf(cur);
    //  §4.he التكملة ٢ — حدُّ المنصّة أو الرصيدُ النافد ⟵ لا وظيفةَ تلقائية ستَّ ساعات أو حتى أوّلِ جولةٍ تنجح. **بعد التحقّق أنّ التشغيلَ ما زال لنا**
    //  وفي معاملة النهاية (مراجعةُ المرحلة): تشغيلٌ قديمٌ أُخذ منه الصفُّ لا يكتب منعاً عامّاً.
    if (o.kind === "failed") await setProviderBlock(o.code, tx, j.lockedAt);
    const audit = (action: string, newValues: unknown, notes?: string) => logAudit({ entityType: "physio_agent_job", entityId: j.id, action, userName: "Bionic AI",
      branchId: j.branchId, newValues, notes: notes ?? null, tx });
    const terminal = async (status: string, code: string, error: string, extra: Record<string, any> = {}) => {
      await tx.execute(sql`UPDATE physio_agent_jobs SET status = ${status}, error_code = ${code}, error = ${error}, error_detail = ${extra.detail ?? null},
        result = ${JSON.stringify(extra.result ?? j.result ?? {})}::jsonb, finished_at = now(), locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${j.id}`);
      await audit(status, { code, detail: extra.detail ?? null }, error);
    };
    if (j.cancelRequested) {
      const code = j.cancelReason ?? "cancelled_by_user";
      await terminal("cancelled", code, JOB_ERROR_TEXTS[code] ?? code);
      await lostRequestNoticeTx(tx, j, code);
      return;
    }
    //  §4.hb — وظيفةُ «تعديل» طلبُ معتمِد: نتيجتُها للمعتمِدين وحدهم، والفاحصُ لا يرى ملاحظتَهم (إلّا «عدّل المعاينة» بنصٍّ ثابت بلا صدى للملاحظة).
    const revise = j.kind === "revise";
    const planLink = j.planId ? `/physio/plans/${j.planId}` : `/patients/${j.patientId}`;
    if (revise && o.kind === "declined") {
      await terminal("failed", "revision_declined", `يرى Bionic AI ألّا يُنفَّذ التعديلُ المطلوب: ${o.decline.reasonAr}`, { result: o.result });
      await notifyApproversTx(tx, j, `⚠️ لم يُنفّذ Bionic AI طلبَ التعديل (${o.decline.reasonAr.slice(0, 200)})`, planLink);
      return;
    }
    if (revise && o.kind === "new_finding") {
      await terminal("needs_exam_revision", "new_finding", `وجد Bionic AI ما لم تسجّله المعاينة: ${o.finding.textAr}`, { result: o.result });
      await notifyApproversTx(tx, j, "⚠️ لم يُكمل Bionic AI طلبَ التعديل: وجد ما لم تسجّله المعاينة — أعد طلبك بعد تعديلها", planLink);
      const finding = stripNoteEcho(o.finding.textAr, j.reviseNote).slice(0, 300);
      await notifyExaminerTx(tx, j, `⚠️ يحتاج Bionic AI تعديلَ المعاينة قبل أن يكمل${finding ? `: ${finding}` : ""}`);
      return;
    }
    if (revise && o.kind === "failed") {
      await terminal("failed", o.code, JOB_ERROR_TEXTS[o.code] ?? o.code, { result: o.result, detail: o.detail ?? null });
      await notifyApproversTx(tx, j, `⚠️ لم يُكمل Bionic AI طلبَ التعديل: ${JOB_ERROR_TEXTS[o.code] ?? o.code}`, planLink);
      return;
    }
    if (revise && o.kind === "cancelled") {
      await terminal("cancelled", o.code, JOB_ERROR_TEXTS[o.code] ?? o.code, o.result ? { result: o.result } : {});
      await lostRequestNoticeTx(tx, j, o.code);
      return;
    }
    switch (o.kind) {
      case "questions":
        //  نقطةُ الاستئناف تُفرَّغ من الخطّة المقبولة: الكاتبُ يُعاد بالأجوبة من أوّله (سؤالٌ في جولة إصلاح المدقّق كان يُرجع الخطّةَ القديمة كما هي)،
        //  وتبقى عدّاداتُ البحث والاستهلاك والمصادرُ المفتوحة.
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'needs_answers', stage = 'questions', questions = ${JSON.stringify(o.questions)}::jsonb,
          result = ${JSON.stringify(o.result)}::jsonb, checkpoint = ${JSON.stringify(questionCheckpoint(j.checkpoint))}::jsonb,
          locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${j.id}`);
        //  §4.it — `source: "server"`: أسئلةُ الخادم الحتمية (بلا نموذج).
        await audit("ask_questions", { count: o.questions.length, round: j.questionRounds + 1, ...(o.source ? { source: o.source } : {}) }, "Bionic AI يسأل قبل كتابة الخطّة");
        await notifyExaminerTx(tx, j, `❓ Bionic AI يسأل قبل كتابة خطّة مريضك (${o.questions.length} ${o.questions.length === 1 ? "سؤال" : "أسئلة"})`);
        return;
      case "declined":
        await terminal("failed", "agent_declined", `يرى Bionic AI ألّا تُكتب خطّةٌ الآن: ${o.decline.reasonAr}`, { result: o.result });
        //  §4.he — وظيفةُ المسوّدة: الفاحصُ يقرؤها في الاستمارة قبل التوقيع، ولا خطّةَ ولا معاينةَ تنتظر معتمِداً بعد.
        if (!j.draftId) await notifyApproversTx(tx, j, `⚠️ لم يكتب Bionic AI خطّة (${o.decline.reasonAr.slice(0, 200)})`, `/patients/${j.patientId}`);
        await notifyExaminerTx(tx, j, `⚠️ لم يكتب Bionic AI خطّة: ${o.decline.reasonAr.slice(0, 200)}${o.decline.recommendedActionAr ? ` — المقترح: ${o.decline.recommendedActionAr.slice(0, 200)}` : ""}`);
        return;
      case "new_finding":
        await terminal("needs_exam_revision", "new_finding", `وجد Bionic AI ما لم تسجّله المعاينة: ${o.finding.textAr}`, { result: o.result });
        if (!j.draftId) await notifyApproversTx(tx, j, "⚠️ لم يكتب Bionic AI خطّة: وجد ما لم تسجّله المعاينة", `/patients/${j.patientId}`);
        await notifyExaminerTx(tx, j, `⚠️ Bionic AI يحتاج تعديلَ المعاينة: ${o.finding.textAr.slice(0, 300)}`);
        return;
      case "failed":
        await terminal("failed", o.code, JOB_ERROR_TEXTS[o.code] ?? o.code, { result: o.result, detail: o.detail ?? null });
        if (o.code === "api_credit") { await creditNoticeTx(tx, j); return; }
        if (o.code === "api_spend_limit") { await spendLimitNoticeTx(tx, j); return; }
        if (o.code === "unresolved_critical" || o.code === "empty_plan" || o.code === "gates_blocking") {
          if (!j.draftId) await notifyApproversTx(tx, j, `⚠️ لم يكتب Bionic AI خطّة: ${JOB_ERROR_TEXTS[o.code]}`, `/patients/${j.patientId}`);
          await notifyExaminerTx(tx, j, `⚠️ لم يكتب Bionic AI خطّة: ${JOB_ERROR_TEXTS[o.code]}`);
        }
        return;
      case "cancelled":
        await terminal("cancelled", o.code, JOB_ERROR_TEXTS[o.code] ?? o.code, o.result ? { result: o.result } : {});
        return;
      case "requeue":
        if (j.failures + (o.countFailure ? 1 : 0) >= j.maxFailures) {
          await tx.execute(sql`UPDATE physio_agent_jobs SET failures = max_failures WHERE id = ${j.id}`);
          await terminal("failed", o.code, JOB_ERROR_TEXTS[o.code] ?? o.error, { detail: o.error });
          await reviseFailedNoticeTx(tx, j, o.code);
          return;
        }
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'queued', failures = failures + ${o.countFailure ? 1 : 0}, locked_by = NULL, locked_at = NULL,
          run_after = now() + make_interval(secs => ${o.delayMs / 1000}), error_detail = ${o.error.slice(0, 2000)}, updated_at = now() WHERE id = ${j.id}`);
        await audit("requeue", { reason: o.code, failures: j.failures + (o.countFailure ? 1 : 0) }, o.error.slice(0, 500));
        return;
      case "release":
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'queued', locked_by = NULL, locked_at = NULL, run_after = now(), updated_at = now() WHERE id = ${j.id}`);
        await audit("release", { reason: "shutdown" }, "أُعيدت الوظيفةُ للطابور عند إطفاء الخادم");
        return;
    }
  });
  await signalJob(job);
  //  §4.he — وظيفةُ مسوّدةٍ انتهت بلا اقتراح **والمسوّدةُ وُقّعت في الأثناء** («يكمل بعد التوقيع»): المصالحةُ على المعاينة الموقّعة — وما قرّره
  //  على المحتوى نفسِه لا يُعاد (`enqueueTx` يقرأ وظائفَ المسوّدة مع وظائف المعاينة).
  if (job.draftId) await reconcileAfterDraftJob(job);
}
async function reconcileAfterDraftJob(job: JobRecord): Promise<void> {
  const r = rows(await db.execute(sql`SELECT j.status, d.status AS draft_status FROM physio_agent_jobs j JOIN physio_exam_drafts d ON d.id = j.draft_id WHERE j.id = ${job.id}`))[0];
  if (!r || r.draft_status !== "signed" || ["queued", "running"].includes(String(r.status))) return;
  //  سأل بعد أن وُقّعت المسوّدة: لا استمارةَ مفتوحة يُجاب فيها — تُلغى ويسأل على المعاينة الموقّعة.
  if (r.status === "needs_answers") {
    await db.transaction(async (tx) => {
      await lockPatientAgent(tx, job.patientId);
      await cancelActiveJobsTx(tx, { patientId: job.patientId, draftId: job.draftId, reason: "draft_signed", actor: SYSTEM_ACTOR });
    });
  }
  await (await import("./reconcile")).autoReconcile(job.patientId, "exam_signed");
}

/**
 * **نهايةُ التجربة** (§4.he — C6): **لا خطّةَ ولا نسخةَ ولا كتابةَ في المعاينة ولا تنبيه** — النتيجةُ على الوظيفة وحدها (`result.eval`): الأسئلةُ تُسجَّل
 * وتقف (لا أحدَ يجيب)، والرفضُ وما لم تسجّله المعاينةُ والخطّةُ المقبولة «انتهت» بملخّصها، وإخفاقُ الخدمة إخفاقٌ بسببه (والرصيدُ لا يُعاد ولا يُنبَّه به هنا).
 */
async function finishEvalRun(job: JobRecord, me: string, o: Outcome | { kind: "requeue"; code: string; error: string; delayMs: number; countFailure: boolean } | { kind: "release" }): Promise<void> {
  await db.transaction(async (tx) => {
    const cur = rows(await tx.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${job.id} AND locked_by = ${me} AND status = 'running' FOR UPDATE`))[0];
    if (!cur) return;
    const j = jobOf(cur);
    //  والتجربةُ تكشف الحدَّ كذلك فتمنع التلقائيّ — وصفحةُ «تكلفة Bionic AI» تقوله (`providerBlock` في التقرير) لمَن ضغطها.
    if (o.kind === "failed") await setProviderBlock(o.code, tx, j.lockedAt);
    const end = async (status: string, code: string | null, error: string | null, result: Record<string, any>, detail: string | null = null) => {
      await tx.execute(sql`UPDATE physio_agent_jobs SET status = ${status}, error_code = ${code}, error = ${error}, error_detail = ${detail},
        result = ${JSON.stringify(result)}::jsonb, questions = '[]'::jsonb, finished_at = now(), locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = ${j.id}`);
      await logAudit({ entityType: "physio_agent_job", entityId: j.id, action: `eval_${status}`, userName: "Bionic AI", branchId: j.branchId,
        newValues: { code, outcome: result.eval?.outcome ?? null }, notes: "تجربةُ Bionic AI بالإعدادات الحالية — بلا خطّةٍ ولا كتابة", tx });
    };
    if (j.cancelRequested) return end("cancelled", j.cancelReason ?? "cancelled_by_user", JOB_ERROR_TEXTS[j.cancelReason ?? "cancelled_by_user"] ?? "أُلغيت", j.result ?? {});
    switch (o.kind) {
      case "eval_plan": return end("succeeded", null, null, { ...o.result, eval: { outcome: "plan" } });
      case "questions": return end("succeeded", null, null, { ...o.result, eval: { outcome: "questions", questions: o.questions } });
      case "declined": return end("succeeded", null, null, { ...o.result, eval: { outcome: "declined", decline: o.decline } });
      case "new_finding": return end("succeeded", null, null, { ...o.result, eval: { outcome: "new_finding", finding: o.finding } });
      case "failed": return end("failed", o.code, JOB_ERROR_TEXTS[o.code] ?? o.code, { ...(o.result ?? j.result ?? {}), eval: { outcome: "failed", code: o.code } }, o.detail ?? null);
      case "cancelled": return end("cancelled", o.code, JOB_ERROR_TEXTS[o.code] ?? o.code, { ...(o.result ?? j.result ?? {}), eval: { outcome: "cancelled", code: o.code } });
      case "requeue":
        //  التجربةُ لا تُعاد تلقائياً (المالكُ يضغطها ثانيةً إن شاء) — إخفاقٌ بسببه.
        return end("failed", o.code, JOB_ERROR_TEXTS[o.code] ?? o.error, { ...(j.result ?? {}), eval: { outcome: "failed", code: o.code } }, o.error.slice(0, 2000));
      case "release":
        await tx.execute(sql`UPDATE physio_agent_jobs SET status = 'queued', locked_by = NULL, locked_at = NULL, run_after = now(), updated_at = now() WHERE id = ${j.id}`);
        return;
    }
  });
  await signalJob(job);
}

/** **تشغيلُ وظيفةٍ أُخذت** — حتى نهايتها، والنبضُ والمهلةُ حولها. */
export async function runClaimed(job: JobRecord, me = INSTANCE_ID): Promise<void> {
  const ac = new AbortController();
  //  الرمزُ الذي أخذ به هذه الوظيفة (`claimOne`) — وإن لم يكن (اختبارٌ يمرّر وظيفةً بيده) فـ`me`.
  me = job.lockedBy ?? me;
  let markDone: () => void = () => {};
  const done = new Promise<void>((r) => { markDone = r; });
  inflight.set(job.id, { ac, token: me, done });
  const beat = setInterval(async () => {
    try {
      const r = rows(await db.execute(sql`UPDATE physio_agent_jobs SET heartbeat_at = now() WHERE id = ${job.id} AND locked_by = ${me} AND status = 'running'
        RETURNING cancel_requested`))[0];
      if (!r) ac.abort(new AgentStop("lost"));
      else if (r.cancel_requested) ac.abort(new AgentStop("cancel"));
    } catch (e) { console.error("[physio-agent] heartbeat failed:", e); }
  }, timing.heartbeatMs);
  const deadline = setTimeout(() => ac.abort(new AgentStop("deadline")), timing.runCapMs);
  try {
    //  §4.he (C4) — كلفةُ وظيفةٍ لم تُعدّ بعد تُبذر مرّةً (ما استهلكته قبل الترحيل)، ثمّ كلُّ جولةٍ تُجمع فوقها فور وصولها.
    //  §4.ib — لحظةُ بدء هذا التشغيل بساعة القاعدة (لا ساعة الخادم) — حدُّ ما يُلحق بعد أن يختم الحفظُ الوظيفة.
    const runStartedAt = new Date(rows(await db.execute(sql`SELECT now() AS t`))[0].t);
    await seedLegacyCost(job.id).catch((e) => console.error(`[physio-agent] job ${job.id} cost seed failed:`, e));
    const outcome = await runJob(job, {
      me, signal: ac.signal, sleep: (ms) => sleepImpl(ms, ac.signal),
      setStage: (stage) => setStage(job, me, stage as JobStage),
      noteStage: (_stage, noteAr) => noteStage(job, me, noteAr),
      saveCheckpoint: async (cp) => {
        const r = await db.execute(sql`UPDATE physio_agent_jobs SET checkpoint = ${JSON.stringify(cp)}::jsonb, updated_at = now()
          WHERE id = ${job.id} AND locked_by = ${me} AND status = 'running'`);
        if (Number(r.rowCount ?? 0) === 0) throw new AgentStop("lost");
      },
      onRetry: (role, attempt, e) => console.warn(`[physio-agent] job ${job.id} ${role} retry ${attempt}: ${(e as Error)?.message ?? e}`),
      recordUsage: async (role, usage, sentAt) => {
        await addJobUsageDelta(job.id, role, usage);
        //  مراجعةُ المرحلة — نداءٌ أُرسل **قبل** المنع ونجح (وظيفةٌ أخرى في الطريق) لا يرفعه: الخدمةُ أجابت قبل الحدّ لا بعده.
        await clearProviderBlock(db, sentAt).catch((e) => console.error("[physio-agent] provider unblock failed:", e));
        await costThresholdNotices().catch((e) => console.error("[physio-agent] cost notice failed:", e));
      },
      //  §4.ib — إلحاقٌ ذرّيّ بحدٍّ أعلى، للحامل ما دامت الوظيفةُ تعمل — أو لهذا التشغيل بعد أن ختمها الحفظُ نفسُه (معاملةُ الحفظ تختم الوظيفة،
      //  فخطوةُ «الحفظ» تُكتب بعدها). والمدخلُ منقّىً قبل أن يصل هنا (أرقامٌ وأسماءٌ ثابتة).
      recordTiming: async (entries) => {
        await db.execute(sql`UPDATE physio_agent_jobs SET timing = CASE WHEN jsonb_array_length(COALESCE(timing, '[]'::jsonb)) >= ${TIMING_MAX}
            THEN timing ELSE COALESCE(timing, '[]'::jsonb) || ${JSON.stringify(entries)}::jsonb END
          WHERE id = ${job.id} AND ((locked_by = ${me} AND status = 'running') OR (locked_by IS NULL AND finished_at >= ${runStartedAt}))`);
      },
      //  §4.it — والتسريبُ في نصّ الخادم (`identifier_leak`) يُسجَّل كذلك، بنوعه.
      onPrivacyStop: async (kinds, code = "identifier_in_query") => {
        await logAudit({ entityType: "physio_agent_job", entityId: job.id, action: "privacy_stop", userName: "Bionic AI", branchId: job.branchId,
          newValues: { kinds, code }, notes: JOB_ERROR_TEXTS[code], tx: db });
      },
      onPrivacySalvage: async (info) => {
        await logAudit({ entityType: "physio_agent_job", entityId: job.id, action: "privacy_salvage", userName: "Bionic AI", branchId: job.branchId,
          newValues: info, notes: "أُنقذت خطّةٌ سليمة بعد توقّف الخصوصية — ملاحظةٌ كبيرة يُقرّ بها المعتمِد", tx: db });
      },
    });
    await finishRun(job, me, outcome);
  } catch (e) {
    const stop = e instanceof AgentStop ? e : (ac.signal.aborted && (ac.signal as any).reason instanceof AgentStop ? (ac.signal as any).reason as AgentStop : null);
    if (stop) {
      if (stop.reason === "lost") return;
      if (stop.reason === "shutdown") await finishRun(job, me, { kind: "release" });
      else if (stop.reason === "cancel") await finishRun(job, me, { kind: "cancelled", code: "cancelled_by_user" });
      else await finishRun(job, me, { kind: "requeue", code: "timeout", error: JOB_ERROR_TEXTS.timeout, delayMs: 0, countFailure: true });
    } else if (e instanceof TransientExhausted) {
      const fresh = rows(await db.execute(sql`SELECT failures FROM physio_agent_jobs WHERE id = ${job.id}`))[0];
      const n = Number(fresh?.failures ?? 0);
      await finishRun(job, me, { kind: "requeue", code: "api_unavailable", error: (e.last as Error)?.message ?? String(e.last), delayMs: REQUEUE_BACKOFF_MS[Math.min(n, REQUEUE_BACKOFF_MS.length - 1)], countFailure: true });
    } else if (e instanceof AgentFatal) {
      await finishRun(job, me, { kind: "failed", code: e.code, detail: e.detail, result: e.result });
    } else {
      console.error(`[physio-agent] job ${job.id} failed:`, e);
      await finishRun(job, me, { kind: "failed", code: "internal", detail: String((e as Error)?.message ?? e).slice(0, 2000), result: (e as any)?.agentResult });
    }
  } finally {
    clearInterval(beat); clearTimeout(deadline);
    if (inflight.get(job.id)?.token === me) inflight.delete(job.id);
    markDone();
  }
}

/** **نبضةٌ واحدة** — الاستعادة ثمّ المصالحة ثمّ وظيفةٌ واحدة حتى نهايتها. للاختبار: يعيد رقمَ الوظيفة. */
export async function runAgentOnce(opts: { skipReconcile?: boolean } = {}): Promise<number | null> {
  await recoverStale();
  if (!opts.skipReconcile) await reconcilerScan();
  const job = await claimOne();
  if (!job) return null;
  await runClaimed(job);
  return job.id;
}

let timer: NodeJS.Timeout | null = null;
let ticking = false;
export function nudgeWorker(): void {
  if (!timer) return;
  setImmediate(() => void tick());
}
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const concurrency = Math.max(1, Number(process.env.PHYSIO_AGENT_CONCURRENCY) || 2);
    await recoverStale();
    await reconcilerScan();
    while (inflight.size < concurrency) {
      const job = await claimOne();
      if (!job) break;
      void runClaimed(job).catch((e) => console.error("[physio-agent] run failed:", e)).finally(() => nudgeWorker());
    }
  } catch (e) {
    console.error("[physio-agent] tick failed:", e);
  } finally {
    ticking = false;
  }
}

/** **يبدأ بعد `listen`** — وحده حين يكون الوكيلُ مفعّلاً، ولا تحت الاختبار ولا بـ`PHYSIO_AGENT_WORKER=off`. */
export function startPhysioAgentWorker(): boolean {
  if (timer || !agentEnabled() || process.env.NODE_ENV === "test" || process.env.PHYSIO_AGENT_WORKER === "off") return false;
  setWorkerNudge(nudgeWorker);
  timer = setInterval(() => void tick(), timing.tickMs);
  timer.unref?.();
  //  الإطفاء: تُعاد الوظائفُ للطابور ثمّ **يُعاد الإشارةُ نفسُها** — فالمستمعُ هنا لا يُبقي العمليةَ حيّةً حتى SIGKILL (Node لا يخرج بنفسه ما دام للإشارة مستمع).
  process.once("SIGTERM", () => {
    clearInterval(timer!); timer = null;
    void shutdownAgentWorker(10_000).finally(() => process.kill(process.pid, "SIGTERM"));
  });
  void tick();
  return true;
}
export const workerStartedForTest = (): boolean => timer !== null;
/** إطفاءٌ للاختبار — يعيد ما يعمل إلى الطابور. */
export function releaseAllForTests(): void { inflight.forEach((f) => f.ac.abort(new AgentStop("shutdown"))); }
/** يوقف ما يعمل (يعود للطابور بلا إخفاق) وينتظر انتهاءَه، بحدٍّ أقصى. */
export async function shutdownAgentWorker(maxWaitMs: number): Promise<void> {
  const runs = Array.from(inflight.values());
  runs.forEach((f) => f.ac.abort(new AgentStop("shutdown")));
  await Promise.race([Promise.all(runs.map((f) => f.done)), new Promise((r) => setTimeout(r, maxWaitMs))]);
}
