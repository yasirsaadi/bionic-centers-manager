// **مُرسِلُ تنبيهات الموظّفين** (§4.by) — دورةٌ كلَّ دقيقة في الخادم وكبسةٌ بعد كلّ حدث. لا شيءَ في المتصفّح.
//
// المستلِمون يُحسَبون **عند الإرسال** من الإعدادات الحيّة: مَن اختاره المسؤولُ لهذا النوع · وحسابُه نشط · ومربوطٌ
// بالبوت · ثمّ نطاقُ النوع: الموجَّهُ لصاحبه، والفرعيُّ لمن يعمل في الفرع (المسؤولُ في كلّها)، والاختصاصُ يُصفّي الطبيبَ.
// والفاعلُ لا يُنبَّه بما فعله. **والحجزُ ذرّيّ** (`FOR UPDATE SKIP LOCKED`) فلا يُرسل مثيلان الصفَّ نفسَه.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { accessibleBranchesOf } from "../auth/session_refresh";
import { staffEventDef, staffEventDeliverable } from "@shared/staff_notifications";
import { staffBotConfig } from "./config";
import { appUrl } from "./config";
import { sendStaffMessage } from "./client";
import { setStaffDispatchNudge } from "./outbox";
import { notifyUser } from "../live/updates";
import { sendPushes } from "../web_push/push";
import { inboxBranchName, pushPayloadFor, type PushPayload } from "@shared/web_push";
import { BACKFILL_SQL as INBOX_BRANCH_BACKFILL } from "../migrations/215_staff_inbox_branch_name";

export const STAFF_DISPATCH_INTERVAL_MS = 60_000;
const BATCH = 50;
const MAX_ATTEMPTS = 5;

export interface Recipient { userId: number; chatId: string }
/** مستلِمٌ بلا شرط الربط — للصندوق داخل التطبيق (ترحيل ٢١١). */
export interface InboxRecipient { userId: number }

interface OutboxRow {
  id: number; event_type: string; branch_id: number | null; target_user_ids: number[] | null;
  exclude_user_id: number | null; specialty: string | null; text: string; link_path: string | null; attempts: number;
}

/** المستلِمون لصفٍّ واحد — دالّةٌ منفصلة يقيسها الاختبار. */
export async function resolveStaffRecipients(row: Pick<OutboxRow,
  "event_type" | "branch_id" | "target_user_ids" | "exclude_user_id" | "specialty">): Promise<Recipient[]> {
  return (await resolveStaffAudience(row)).filter((r): r is Recipient => r.chatId !== null);
}

/**
 * **مستلِمو الصندوق داخل التطبيق** (ترحيل ٢١١ — قرارُ المالك ٢٠٢٦-١١-٣٠): **القاعدةُ نفسُها** — اختيارُ المسؤول والدورُ والفرعُ والاختصاص
 * والفاعلُ لا يُنبَّه بما فعله — **بلا شرط ربط الحساب بتلغرام**.
 */
export async function resolveInboxRecipients(row: Pick<OutboxRow,
  "event_type" | "branch_id" | "target_user_ids" | "exclude_user_id" | "specialty">): Promise<InboxRecipient[]> {
  return (await resolveStaffAudience(row)).map((r) => ({ userId: r.userId }));
}

/** الجمهورُ الواحد للقناتين — `chatId` حين ربط حسابَه بتلغرام وإلّا `null`. */
async function resolveStaffAudience(row: Pick<OutboxRow,
  "event_type" | "branch_id" | "target_user_ids" | "exclude_user_id" | "specialty">): Promise<{ userId: number; chatId: string | null }[]> {
  const def = staffEventDef(row.event_type);
  if (!def) return [];
  const r = await db.execute(sql`
    SELECT u.id, u.role, u.extra_roles, u.branch_id, u.branch_ids, u.can_write_medical_exam, u.can_work_as_expert, u.can_supervise_physio, u.medical_specialties, l.chat_id
      FROM staff_notification_prefs p
      JOIN system_users u ON u.id = p.user_id
      LEFT JOIN staff_telegram_links l ON l.user_id = u.id
     WHERE p.event_type = ${row.event_type}
       AND COALESCE(u.is_active, true) = true`);
  const out: { userId: number; chatId: string | null }[] = [];
  for (const u of r.rows as any[]) {
    const id = Number(u.id);
    //  **ودورُه يحقّ له النوعَ اليوم** — اختيارٌ قديمٌ قبل تغيّر الدور لا يُرسَل.
    //  إلّا ردّاً موجَّهاً على طلبٍ قدّمه — يصله ولو تغيّر دورُه بعد الطلب (`REQUESTER_REPLY_EVENTS`، §4.fy).
    const targeted = Boolean(row.target_user_ids && row.target_user_ids.length > 0);
    if (!staffEventDeliverable({ role: String(u.role), extraRoles: u.extra_roles, canWriteMedicalExam: u.can_write_medical_exam, canWorkAsExpert: u.can_work_as_expert, canSupervisePhysio: u.can_supervise_physio },
      row.event_type, targeted)) continue;
    if (row.exclude_user_id && id === Number(row.exclude_user_id)) continue;
    if (row.target_user_ids && row.target_user_ids.length > 0) {
      if (!row.target_user_ids.map(Number).includes(id)) continue;
    } else if (def.scope === "targeted") {
      continue; //  موجَّهٌ بلا صاحب ⟵ لا أحد.
    }
    if (def.scope === "branch" && row.branch_id != null && u.role !== "admin") {
      if (!accessibleBranchesOf({ branchId: u.branch_id, branchIds: u.branch_ids }).includes(Number(row.branch_id))) continue;
    }
    if (row.specialty && u.can_write_medical_exam) {
      const specs = Array.isArray(u.medical_specialties) ? u.medical_specialties.map(String) : [];
      if (!specs.includes(row.specialty)) continue;
    }
    out.push({ userId: id, chatId: u.chat_id == null ? null : String(u.chat_id) });
  }
  return out;
}

function openButton(linkPath: string | null): unknown | undefined {
  const url = appUrl(linkPath);
  return url ? { inline_keyboard: [[{ text: "فتح في التطبيق", url }]] } : undefined;
}

/** دورةٌ واحدة. لا ترمي. تُرجع عدد الصفوف المعالَجة. */
export async function dispatchStaffOnce(): Promise<number> {
  if (!staffBotConfig()) return 0;
  let handled = 0;
  try {
    await db.transaction(async (tx) => {
      const claimed = await tx.execute(sql`
        SELECT id, event_type, branch_id, target_user_ids, exclude_user_id, specialty, text, link_path, attempts
          FROM staff_notification_outbox
         WHERE status = 'pending'
         ORDER BY id
         LIMIT ${BATCH}
         FOR UPDATE SKIP LOCKED`);
      for (const row of claimed.rows as unknown as OutboxRow[]) {
        const recipients = await resolveStaffRecipients(row);
        let failed = 0;
        for (const rc of recipients) {
          const res = await sendStaffMessage(rc.chatId, row.text, openButton(row.link_path));
          if (!res.ok && res.reason !== "blocked") failed++;
        }
        //  فشلٌ شبكيّ ⟵ يُعاد حتى خمس مرّات. وما نجح لبعضهم لا يُعاد لهم: الإعادةُ للشبكة وحدها، والنادرُ يُقبل.
        const done = failed === 0 || row.attempts + 1 >= MAX_ATTEMPTS;
        await tx.execute(sql`
          UPDATE staff_notification_outbox
             SET status = ${done ? (failed === 0 ? "sent" : "failed") : "pending"},
                 attempts = attempts + 1,
                 sent_at = ${done ? sql`NOW()` : sql`NULL`}
           WHERE id = ${row.id}`);
        handled++;
      }
    });
  } catch {
    console.error("[staff-telegram] dispatch cycle failed");
  }
  return handled;
}

/**
 * **التسليمُ للصناديق داخل التطبيق** (ترحيل ٢١١) — دورةٌ واحدة: تحجز ما لم يُسلَّم (`inbox_at IS NULL`) حجزاً ذرّيّاً، وتكتب صفّاً لكلّ مستلِم
 * (`ON CONFLICT DO NOTHING` — فالإعادةُ لا تكرّر)، وتختم الصفَّ، ثمّ **بعد الالتزام** تُشير لصفحات كلّ مستلِم (`inbox`) فيظهر الجرسُ خلال ثوانٍ.
 * **ولا تحتاج البوت** — تعمل ولو لم يُضبط تلغرام. لا ترمي. تُرجع عدد صفوف الصادر المعالَجة.
 */
let lastPushBatch: Promise<number> | null = null;
/** للاختبار: انتظارُ آخر دفعة إشعارات هاتف. */
export async function pushesSettledForTest(): Promise<number> { const p = lastPushBatch; lastPushBatch = null; return p ? await p : 0; }

export async function deliverInboxOnce(): Promise<number> {
  let handled = 0;
  const notify = new Set<number>();
  const pushes: { userId: number; payload: PushPayload }[] = [];
  try {
    await db.transaction(async (tx) => {
      const claimed = await tx.execute(sql`
        SELECT id, event_type, branch_id, target_user_ids, exclude_user_id, specialty, text, link_path, created_at
          FROM staff_notification_outbox
         WHERE inbox_at IS NULL
         ORDER BY id
         LIMIT ${BATCH}
         FOR UPDATE SKIP LOCKED`);
      //  أسماءُ الفروع لرأس إشعار الهاتف (المالك ٢٠٢٦-١١-٣٠) — مرّةً للدفعة.
      //  **أسماءُ الفروع كلِّها** (جدولٌ صغير): رأسُ الإشعار من `branch_id` إن وُجد، وإلّا من « — فرع X» في نصّه (مراجعةُ Codex على #807).
      const branchNames = new Map<number, string>();
      if (claimed.rows.length) {
        const br = await tx.execute(sql`SELECT id, name FROM branches`);
        for (const b of br.rows as any[]) branchNames.set(Number(b.id), String(b.name));
      }
      const knownBranchNames = Array.from(branchNames.values());
      for (const row of claimed.rows as any[]) {
        //  **صفٌّ يفشل لا يُسقط الدفعة** (مراجعةُ التحقّق): نقطةُ حفظٍ لكلّ صفّ — الفاشلُ يُرجَع وحده ويبقى بلا ختمٍ للدورة التالية.
        const added: number[] = [];
        const rowPushes: { userId: number; payload: PushPayload }[] = [];
        await tx.execute(sql`SAVEPOINT inbox_row`);
        try {
          const recipients = await resolveInboxRecipients(row as OutboxRow);
          //  **اسمُ الفرع يُحسم مرّةً ويُحفظ مع الصفّ** (ترحيل ٢١٥، مراجعةُ Codex على #828): حذفُ الفرع أو تغييرُ اسمه بعدها لا يغيّر رأسَ إشعارٍ محفوظ.
          const branchName = inboxBranchName(String(row.text ?? ""), row.branch_id ? branchNames.get(Number(row.branch_id)) ?? null : null, knownBranchNames);
          for (const rc of recipients) {
            const ins = await tx.execute(sql`
              INSERT INTO staff_inbox (user_id, outbox_id, event_type, text, link_path, branch_name, created_at)
              VALUES (${rc.userId}, ${row.id}, ${row.event_type}, ${row.text}, ${row.link_path ?? null}, ${branchName}, ${row.created_at ?? sql`now()`})
              ON CONFLICT (outbox_id, user_id) WHERE outbox_id IS NOT NULL DO NOTHING
              RETURNING id`);
            if (ins.rows.length) {
              added.push(rc.userId);
              rowPushes.push({ userId: rc.userId, payload: pushPayloadFor({ id: Number((ins.rows[0] as any).id), eventType: row.event_type, text: row.text, linkPath: row.link_path ?? null,
                branchName: branchName || null, knownBranchNames: [] }) });
            }
          }
          await tx.execute(sql`UPDATE staff_notification_outbox SET inbox_at = NOW() WHERE id = ${row.id}`);
          await tx.execute(sql`RELEASE SAVEPOINT inbox_row`);
          for (const u of added) notify.add(u);
          pushes.push(...rowPushes);
          handled++;
        } catch (err) {
          await tx.execute(sql`ROLLBACK TO SAVEPOINT inbox_row`);
          console.error(`[staff-inbox] row ${row.id} (${row.event_type}) failed: ${err instanceof Error ? err.message : "unknown"}`);
        }
      }
    });
  } catch {
    console.error("[staff-inbox] delivery cycle failed");
    return 0;
  }
  for (const uid of Array.from(notify)) notifyUser(uid, "inbox");
  //  ترحيل ٢١٦ — **ما كتبه خادمٌ قديم أثناء النشر بلا اسم فرع يُعبَّأ** بقاعدة ترحيل ٢١٥ (مراجعةُ Codex على #829). فشلُه لا يُفشل الدورة.
  try { await backfillInboxBranchNames(); } catch { console.error("[staff-inbox] branch-name backfill failed"); }
  //  ترحيل ٢١٢ — إشعارُ الهاتف بعد الالتزام، **لا يُنتظر** (خدمةُ الدفع بطيئةٌ أحياناً) فلا يؤخّر تلغرامَ ولا الدورةَ التالية.
  if (pushes.length) lastPushBatch = sendPushes(pushes);
  return handled;
}

/** يعبّئ `staff_inbox.branch_name` الفارغ — رخيصٌ بالفهرس الجزئيّ (ترحيل ٢١٦)، ولا يمسّ المحسوم. */
export async function backfillInboxBranchNames(): Promise<void> {
  const any = await db.execute(sql`SELECT 1 FROM staff_inbox WHERE branch_name IS NULL LIMIT 1`);
  if (!any.rows.length) return;
  await db.execute(sql.raw(INBOX_BRANCH_BACKFILL));
}

let timer: NodeJS.Timeout | null = null;
let running = false;
/**
 * **القناتان على التوالي لا معاً** (مراجعةُ التحقّق): كلتاهما تحجز صفوفَ الصادر `FOR UPDATE SKIP LOCKED`، فمعاً كانت إحداهما تتخطّى صفّاً
 * حجزته الأخرى وتنتظر دورةَ الدقيقة — والصندوقُ أبطأ ما يكون حين تلغرامُ بطيء. فالصندوقُ أوّلاً (قاعدةٌ وحدها، معاملةٌ قصيرة) ثمّ تلغرام.
 */
export async function runStaffDeliveryOnce(): Promise<void> {
  await deliverInboxOnce();
  if (staffBotConfig()) await dispatchStaffOnce();
}
function runGuarded(): void {
  if (running) return;
  running = true;
  void runStaffDeliveryOnce().finally(() => { running = false; });
}

/** الدورةُ والكبسة — **تعمل بلا بوت** للصناديق داخل التطبيق، وتلغرامُ يُرسَل حين يُضبط البوت وحده. */
export function startStaffDispatcher(): void {
  setStaffDispatchNudge(runGuarded);
  if (timer) return;
  timer = setInterval(runGuarded, STAFF_DISPATCH_INTERVAL_MS);
  timer.unref?.();
}
