// **حدُّ محاولات دخول الموظّفين** (قرارُ المالك ٢٠٢٦-١٢-٠٣ — §4.ie): خمسُ محاولاتٍ خاطئة لاسمٍ من جهاز ⟵ إيقافُ ربع ساعة، وكلُّ رفضٍ يقول كم بقي.
// `npm run test:staff-login-attempts` — حيٌّ على `/api/verify-branch` الحقيقيّ و`staff_login_attempts`.
import express from "express";
import { createServer } from "http";
import bcrypt from "bcryptjs";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { STAFF_LOGIN_FAILED_MESSAGE } from "@shared/staff_login";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) { console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database."); process.exit(1); }

let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6981;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "pw-attempts-1";
const U1 = 99810, U2 = 99811, U3 = 99812, U4 = 99813;
const q = async <T = any>(text: string, params: any[] = []): Promise<T[]> => (await pool.query(text, params)).rows as T[];

const sessions = new Map<string, any>();
async function call(sid: string, ip: string, method: string, path: string, body?: any) {
  const res = await fetch(BASE + path, { method, headers: { "content-type": "application/json", "x-sid": sid, "x-test-ip": ip }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const login = (username: string, password: string, ip = "10.0.0.1", sid = `s-${Math.random()}`) =>
  call(sid, ip, "POST", "/api/verify-branch", { branchKey: "karbala", username, password });

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء'),(3,'ذي قار') ON CONFLICT DO NOTHING`);
  const hash = await bcrypt.hash(PASSWORD, 10);
  for (const [id, u] of [[U1, "la-one"], [U2, "la-two"], [U3, "la-three"], [U4, "la-four"]] as const) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active)
             VALUES ($1,$2,$3,$2,'reception',2,'[2]'::jsonb,true)
             ON CONFLICT (id) DO UPDATE SET password_hash=EXCLUDED.password_hash, username=EXCLUDED.username, is_active=true`, [id, u, hash]);
  }
  await q(`DELETE FROM staff_login_attempts`);
  await q(`DELETE FROM audit_log WHERE action = 'login_locked'`);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const sid = String(req.headers["x-sid"] ?? "");
    if (!sessions.has(sid)) sessions.set(sid, {});
    req.session = sessions.get(sid);
    req.session.save = (cb?: any) => cb?.(); req.session.regenerate = (cb?: any) => cb?.();
    //  عنوانُ الجهاز من الاختبار (`req.ip`).
    Object.defineProperty(req, "ip", { value: String(req.headers["x-test-ip"] ?? "127.0.0.1"), configurable: true });
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") ? app : realUse(...(args as [any]));
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", () => r()));

  try {
    console.log("\n── أ. خمسُ محاولاتٍ وكم بقي ──");
    const r: any[] = [];
    for (let i = 0; i < 4; i++) r.push(await login("la-one", "wrong"));
    same("أ١. أربعُ محاولاتٍ خاطئة ⟵ ٤٠١ وكم بقي: ٤ ثمّ ٣ ثمّ ٢ ثمّ ١", r.map((x) => [x.status, x.body?.attemptsLeft]), [[401, 4], [401, 3], [401, 2], [401, 1]]);
    same("أ٢. الرسالةُ تقول كم بقي، والأخيرةُ تنبّه بالإيقاف", [/بقيت لك 3 محاولات/.test(r[1].body?.message), /انتبه: بقيت لك محاولةٌ واحدة/.test(r[3].body?.message)], [true, true]);
    const fifth = await login("la-one", "wrong");
    same("أ٣. الخامسةُ ⟵ ٤٢٩ إيقافٌ ربعَ ساعة، وسطرُ تدقيق «login_locked»",
      [fifth.status, fifth.body?.error, fifth.body?.retryAfterSec > 800 && fifth.body?.retryAfterSec <= 900, /أُوقف الدخول بهذا الاسم من هذا الجهاز مؤقتاً/.test(fifth.body?.message),
       (await q(`SELECT count(*)::int n FROM audit_log WHERE action='login_locked' AND user_name='la-one'`))[0].n],
      [429, "staff_login_locked", true, true, 1]);
    same("أ٤. **وكلمةُ السرّ الصحيحة نفسُها ⟵ ٤٢٩ ما دام موقوفاً** (لا تخمينَ بعد الحدّ)", (await login("la-one", PASSWORD)).status, 429);
    same("أ٥. والاسمُ نفسُه من جهازٍ آخر يدخل — لا يُوقَف الموظّفُ الحقيقيّ على جهازه", (await login("la-one", PASSWORD, "10.0.0.2")).status, 200);

    console.log("\n── ب. رسالةٌ واحدة والنجاحُ يعيد العدّ ──");
    const ghost = await login("no-such-user", "x", "10.0.0.3");
    const wrong = await login("la-two", "x", "10.0.0.3");
    same("ب١. اسمٌ غير موجود وكلمةُ سرٍّ خاطئة ⟵ الرسالةُ نفسُها (لا يُعرف أيُّ اسمٍ موجود)",
      [ghost.status, wrong.status, ghost.body?.message?.startsWith(STAFF_LOGIN_FAILED_MESSAGE), ghost.body?.message === wrong.body?.message], [401, 401, true, true]);
    await login("la-two", "x", "10.0.0.3");
    const ok2 = await login("la-two", PASSWORD, "10.0.0.3");
    const after = await login("la-two", "x", "10.0.0.3");
    same("ب٢. الدخولُ الصحيح يعيد العدَّ لهذا الاسم: بعدها خطأٌ ⟵ بقيت ٤", [ok2.status, after.body?.attemptsLeft], [200, 4]);

    console.log("\n── ج. انتهاءُ الإيقاف وتغييرُ كلمة السرّ ──");
    await q(`UPDATE staff_login_attempts SET locked_until = now() - interval '1 minute' WHERE key LIKE 'user:la-one|ip:10.0.0.1'`);
    same("ج١. بعد ربع الساعة ⟵ يدخل", (await login("la-one", PASSWORD)).status, 200);
    for (let i = 0; i < 5; i++) await login("la-three", "wrong", "10.0.0.4");
    same("ج٢. la-three موقوفٌ على جهازه", (await login("la-three", PASSWORD, "10.0.0.4")).status, 429);
    sessions.set("adm", { branchSession: { isAdmin: true, userId: 1, branchId: 0, displayName: "مسؤول", role: "admin", roles: ["admin"], permissions: {} } });
    const pat = await call("adm", "10.0.0.9", "PATCH", `/api/admin/users/${U3}`, { password: "pw-new-3" });
    same("ج٣. المسؤولُ غيّر كلمةَ سرّه ⟵ الإيقافُ يُرفع فيدخل بالجديدة فوراً", [pat.status, (await login("la-three", "pw-new-3", "10.0.0.4")).status], [200, 200]);

    console.log("\n── د. المتزامنُ والجهازُ الواحد بأسماءٍ كثيرة ──");
    const burst = await Promise.all(Array.from({ length: 12 }, () => login("la-two", "wrong", "10.0.0.5")));
    same("د١. اثنتا عشرةَ محاولةً متزامنة ⟵ أربعُ ٤٠١ والباقي ٤٢٩ (لا تتجاوز دفعةٌ الحدّ)",
      [burst.filter((b) => b.status === 401).length, burst.filter((b) => b.status === 429).length], [4, 8]);
    const sweep: number[] = [];
    for (let i = 0; i < 31; i++) sweep.push((await login(`sweep-${i}`, "x", "10.0.0.6")).status);
    same("د٢. جهازٌ واحد يجرّب أسماءً كثيرة ⟵ بعد ثلاثين تُردّ الخاطئةُ منه", [sweep.slice(0, 29).every((s) => s === 401), sweep[29], sweep[30]], [true, 401, 429]);
    const netWrong = await login("la-four", "wrong", "10.0.0.6");
    same("د٣. **والصحيحةُ تمرّ من الشبكة نفسِها** (شبكةُ فرعٍ مشتركة لا تُغلق على الجميع)، والخاطئةُ برسالة الشبكة",
      [(await login("la-four", PASSWORD, "10.0.0.6")).status, netWrong.status, netWrong.body?.error], [200, 429, "staff_login_network_locked"]);

    console.log("\n── هـ. تبديلُ العناوين ──");
    //  IPv6: الجهازُ يملك شبكةً (/64) — العناوينُ فيها جهازٌ واحد.
    for (let i = 1; i <= 5; i++) await login("la-three", "wrong", `2001:db8:1:2::${i}`);
    same("هـ١. خمسُ محاولاتٍ من خمسة عناوين IPv6 في الشبكة نفسِها ⟵ الشبكةُ موقوفةٌ لهذا الاسم", (await login("la-three", "pw-new-3", "2001:db8:1:2::99")).status, 429);
    //  الاسمُ من عشرين جهازاً ⟵ يُبطَّأ: محاولةٌ في الدقيقة، لا قفل.
    for (let i = 0; i < 20; i++) await login("la-two", "wrong", `10.1.${i}.1`);
    const slow = await login("la-two", PASSWORD, "10.2.0.1");
    same("هـ٢. عشرون خطأً على الاسم من أجهزةٍ مختلفة ⟵ تبطئة: «انتظر دقيقة» ولو من جهازٍ جديد", [slow.status, /انتظر دقيقةً/.test(slow.body?.message ?? "")], [429, true]);
    await q(`UPDATE staff_login_attempts SET last_failed_at = now() - interval '61 seconds' WHERE key = 'acct:la-two'`);
    same("هـ٣. بعد دقيقة ⟵ يدخل (تبطئةٌ لا قفل — لا يُغلق أحدٌ حسابَ غيره)", (await login("la-two", PASSWORD, "10.2.0.1")).status, 200);

    console.log("\n── و. الزمنُ والحفظُ المرفوض ──");
    const t0 = Date.now(); await login("no-such-user-2", "x", "10.3.0.1"); const tGhost = Date.now() - t0;
    const t1 = Date.now(); await login("la-four", "x", "10.3.0.2"); const tReal = Date.now() - t1;
    same("و١. اسمٌ غير موجود يأخذ زمنَ كلمة السرّ الخاطئة نفسَه تقريباً (لا يفضحه الزمن)", tGhost > tReal * 0.5, true);
    for (let i = 0; i < 5; i++) await login("la-one", "wrong", "10.4.0.1");
    const dupe = await call("adm", "10.0.0.9", "PATCH", `/api/admin/users/${U1}`, { password: "pw-x-1", username: "la-two" });
    same("و٢. حفظٌ رفضه الخادم (اسمٌ مكرّر) لا يرفع الإيقاف", [dupe.status, (await login("la-one", PASSWORD, "10.4.0.1")).status], [400, 429]);
  } finally {
    httpServer.close();
    await q(`DELETE FROM staff_login_attempts`);
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [[U1, U2, U3, U4]]).catch(() => {});
    await pool.end();
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص حدّ محاولات الدخول نجحت" : `❌ ${failures} فشل`}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
