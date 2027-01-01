// بريدُ الليل إلى المالك (§4.km): الفشلُ يصله في التطبيق، والبطاقةُ تقول متى نجحت آخرُ نسخة. لا بريدَ حقيقيّ — الناقلُ مُبدَّل.
import nodemailer from "nodemailer";
import { pool } from "./db";
import { getBackupStatus, runDailyBackupJob, runDailyIncomeJob, sendManualBackup } from "./backup";
import { mailCredentials, mailFailureReason } from "./mailer";
import { resolveInboxRecipients } from "./staff_telegram/dispatcher";
import * as m254 from "./migrations/254_backup_failed_notify";

let failed = 0;
const same = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(want)}`}`);
};
const q = async (t: string, a: unknown[] = []) => (await pool.query(t, a)).rows;

async function main() {
  same("١. الفراغاتُ في كلمة مرور التطبيقات تُنزع، والناقصُ لا اعتماد",
    [mailCredentials({ GMAIL_USER: " a@b.c ", GMAIL_APP_PASSWORD: "abcd efgh\u00a0ijkl mnop\n" } as any), mailCredentials({ GMAIL_USER: "a@b.c" } as any)],
    [{ user: "a@b.c", pass: "abcdefghijklmnop" }, null]);

  process.env.GMAIL_USER = "owner@example.test";
  process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  let error: any = null;
  const sent: any[] = [];
  (nodemailer as any).createTransport = (o: any) => ({
    sendMail: async (m: any) => { if (error) throw error; sent.push({ ...m, pass: o.auth.pass }); return {}; },
  });
  const reset = () => q(`DELETE FROM system_settings WHERE setting_key IN ('last_daily_backup_date','last_daily_income_date','last_backup_ok_at')`);
  const alerts = () => q(`SELECT text, link_path FROM staff_notification_outbox WHERE event_type = 'backup_failed' ORDER BY id`);
  await reset();
  await q(`DELETE FROM staff_notification_outbox WHERE event_type = 'backup_failed'`);
  const [admin] = await q(`INSERT INTO system_users (username, password_hash, display_name, role, is_active) VALUES ('bk_admin','x','مالك','admin',true) RETURNING id`);
  const [rec] = await q(`INSERT INTO system_users (username, password_hash, display_name, role, is_active) VALUES ('bk_rec','x','استقبال','reception',true) RETURNING id`);
  const [multi] = await q(`INSERT INTO system_users (username, password_hash, display_name, role, is_active, extra_roles) VALUES ('bk_multi','x','مدير ومسؤول','branch_manager',true,'["admin"]'::jsonb) RETURNING id`);
  try {
    await q(m254.sql); await q(m254.sql);
    const to = (await resolveInboxRecipients({ event_type: "backup_failed", branch_id: null, target_user_ids: null, exclude_user_id: null, specialty: null })).map((r) => r.userId);
    same("٢. الترحيلُ يُشعله للمسؤول — ولو كان دورُه الإضافيّ — وحده", [to.includes(admin.id), to.includes(multi.id), to.includes(rec.id)], [true, true, false]);

    await runDailyBackupJob();
    const ok1 = await getBackupStatus();
    same("٣. نجاح: رسالةٌ بمرفقها وبلا تنبيه، والبطاقةُ حديثة",
      [sent.length, sent[0]?.attachments?.length, sent[0]?.pass, (await alerts()).length, ok1.hoursAgo], [1, 1, "abcdefghijklmnop", 0, 0]);
    await runDailyBackupJob();
    same("٤. والثانيةُ في اليوم نفسه لا تُرسل", sent.length, 1);

    await q(`DELETE FROM system_settings WHERE setting_key = 'last_daily_backup_date'`);
    error = Object.assign(new Error("Invalid login: 535-5.7.8 SECRET"), { code: "EAUTH", responseCode: 535 });
    await runDailyBackupJob();
    await runDailyIncomeJob();
    const a = await alerts();
    same("٥. فشلُ الدخول: تنبيهٌ لكلّ رسالةٍ بسببها ورابطها، بلا نصّ الخطأ الخام",
      a.map((x) => [/النسخة الاحتياطية/.test(x.text), /تقرير اليومي للدخل/.test(x.text), /GMAIL_APP_PASSWORD/.test(x.text), /SECRET|535/.test(x.text), x.link_path]),
      [[true, false, true, false, "/admin?tab=backup"], [false, true, true, false, "/admin?tab=backup"]]);
    same("٦. والبطاقةُ تبقى على آخر نجاح، والحجزُ أُطلق",
      [(await getBackupStatus()).lastBackup, (await q(`SELECT setting_value v FROM system_settings WHERE setting_key='last_daily_backup_date'`))[0]?.v], [ok1.lastBackup, ""]);
    const man = await sendManualBackup();
    same("٧. واليدويُّ يعيد السبب ولا يكتب تنبيهاً", [man.success, man.reason, (await alerts()).length], [false, mailFailureReason(error), 2]);

    error = null; await reset();
    await sendManualBackup({ type: "today" });
    const part = (await getBackupStatus()).lastBackup;
    await sendManualBackup();
    same("٨. الجزئيةُ لا تُحسب نسخةً، واليدويةُ الكاملة تُحسب", [part, (await getBackupStatus()).hoursAgo], [null, 0]);
  } finally {
    await reset();
    await q(`DELETE FROM staff_notification_outbox WHERE event_type = 'backup_failed'`);
    await q(`DELETE FROM system_users WHERE id = ANY($1)`, [[admin.id, rec.id, multi.id]]);
    await pool.end();
  }
  console.log(failed ? `\n✗ ${failed}` : "\nكلُّها نجحت");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
