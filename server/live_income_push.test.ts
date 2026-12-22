// **«الوارد المباشر» على شاشة قفل الهاتف** (§4.hu) — حيّاً على Postgres وعلى النقاط الحقيقية، وخدمةُ الدفع مُعترَضة.
// قاعدة محلّية: `npm run test:live-income-push`.
//
// (أ) النصّ: رأسُه المجموع وسطرٌ لكلّ فرعٍ بترتيب العرض، والبصمةُ تتغيّر بالمبلغ وحده.
// (ب) النقاط: للمسؤول وحده، لنفسه — والتشغيلُ يرسل الأرقامَ الآن لجهازه، وبلا جهازٍ يقول ٠.
// (ج) بعد كلّ كتابةٍ ناجحة: يُرسل إن تغيّرت الأرقام وحدها، بوسمٍ ثابت وبلا صوت، للمشغِّلين وحدهم، والأرقامُ أرقامُ اللوحة نفسِها.
// (د) الملفُّ في الخلفية يحترم الوسمَ والصمت، والتشغيلُ لا يحرّك شاشاتِ الجميع، والقراءةُ محجوبةٌ عن المساعد.
import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { pool } from "./db";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
for (const k of ["STAFF_TELEGRAM_BOT_TOKEN", "STAFF_TELEGRAM_BOT_USERNAME", "STAFF_TELEGRAM_WEBHOOK_SECRET"]) delete process.env[k];

let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6991;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 9871, ADMIN2 = 9872, RECV = 9873;
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
const sess = (userId: number, isAdmin: boolean) => ({ userId, role: isAdmin ? "admin" : "reception", isAdmin, branchId: 1, accessibleBranches: isAdmin ? null : [1],
  displayName: `حساب ${userId}`, permissions: { canViewPatients: true, canAddPayments: true, canViewPayments: true } });
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method, headers: { "content-type": "application/json",
      ...(session ? { "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64") } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const P256 = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";

async function main() {
  const BR = (await q(`SELECT id FROM branches ORDER BY id LIMIT 1`))[0]?.id ?? 1;
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  for (const [id, role] of [[ADMIN, "admin"], [ADMIN2, "admin"], [RECV, "reception"]] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_add_payments, can_view_payments)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,true,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, is_active=true`, [id, `li_u${id}`, `حساب ${id}`, role, BR, JSON.stringify([BR])]);
  }
  await q(`DELETE FROM staff_push_subscriptions WHERE user_id = ANY($1)`, [[ADMIN, ADMIN2, RECV]]);
  await q(`DELETE FROM system_settings WHERE setting_key='live_income_push_users'`);

  const { registerRoutes } = await import("./routes");
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const raw = req.headers["x-test-session-b64"];
    req.session = raw ? { branchSession: JSON.parse(Buffer.from(String(raw), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => {
    if (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") return app;
    return realUse(...(args as [any]));
  };
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", r));

  const shared = await import("@shared/live_income_push");
  const pushMod = await import("./web_push/push");
  const live = await import("./live_income/push");
  const { isBroadcastWrite } = await import("./live/updates");
  live.startLiveIncomePush();
  const calls: { endpoint: string; payload: any }[] = [];
  pushMod.setPushSenderForTest(async (t, payload) => { calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });
  const settle = async () => { await new Promise((r) => setTimeout(r, 50)); await live.flushLiveIncomeForTest(); };

  try {
    // ══ أ ══
    console.log("\n── أ. النصّ والبصمة ──");
    const snap = { date: "2026-12-02", total: 2315000, branches: [
      { id: 1, name: "بغداد أطراف", today: 0 }, { id: 6, name: "مركز بغداد للعلاج الطبيعي", today: 0 }, { id: 2, name: "كربلاء", today: 0 },
      { id: 3, name: "ذي قار", today: 2315000 }, { id: 4, name: "الموصل", today: 0 }, { id: 5, name: "كركوك", today: 0 }] };
    same("أ١. رأسُه المجموع، وتحته سطرٌ لكلّ فرعٍ بالترتيب الذي جاء به (ترتيبُ العرض الواحد)", shared.liveIncomePushText(snap), {
      title: "الوارد المباشر اليوم · 2,315,000 د.ع",
      body: "بغداد أطراف: 0\nمركز بغداد للعلاج الطبيعي: 0\nكربلاء: 0\nذي قار: 2,315,000\nالموصل: 0\nكركوك: 0",
    });
    same("أ٢. البصمةُ تتغيّر بمبلغ فرعٍ وبتغيّر اليوم، لا بغيرهما", [
      shared.liveIncomeSignature(snap) === shared.liveIncomeSignature({ ...snap, total: 1 }),
      shared.liveIncomeSignature(snap) === shared.liveIncomeSignature({ ...snap, branches: snap.branches.map((b) => b.id === 2 ? { ...b, today: 5 } : b) }),
      shared.liveIncomeSignature(snap) === shared.liveIncomeSignature({ ...snap, date: "2026-12-03" }),
    ], [true, false, false]);

    const ch = shared.liveIncomeChange({ date: "2026-12-02", amounts: { "3": 2400000, "2": 0 } }, snap);
    same("أ٣. **الرأسُ يقول ما تغيّر**: النقصُ «تصحيح بالنقص»، والمجموعُ أوّلُ سطور النصّ؛ ويومٌ آخر سابقٌ ⟵ الفرقُ ما قُبض كلُّه", [
      ch, shared.liveIncomePushText(snap, null, ch).title, shared.liveIncomePushText(snap, null, ch).body.split("\n")[0],
      shared.liveIncomeChange({ date: "2026-12-01", amounts: { "3": 2400000 } }, snap).map((c) => c.delta)],
      [[{ id: 3, name: "ذي قار", delta: -85000 }], "تصحيح بالنقص: −85,000 د.ع · ذي قار", "الوارد المباشر اليوم: 2,315,000 د.ع", [2315000]]);

    // ══ ب ══
    console.log("\n── ب. النقاط ──");
    same("ب١. لغير المسؤول ⟵ ٤٠٣ قراءةً وكتابة", [(await http("GET", "/api/live-income-push", sess(RECV, false))).status,
      (await http("PUT", "/api/live-income-push", sess(RECV, false), { enabled: true })).status], [403, 403]);
    same("ب٢. وللمسؤول: مطفأٌ أوّلاً، والقيمةُ غيرُ البوليانية ٤٠٠", [(await http("GET", "/api/live-income-push", sess(ADMIN, true))).body,
      (await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: "yes" })).status], [{ enabled: false }, 400]);
    const noDev = await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: true });
    same("ب٣. التشغيلُ بلا جهازٍ مفعَّل ⟵ مشغَّلٌ و«أُرسل ٠» (فتقول الواجهةُ أين يُفعَّل)", [noDev.status, noDev.body, calls.length], [200, { enabled: true, sent: 0 }, 0]);
    await http("POST", "/api/push/subscribe", sess(ADMIN, true), { endpoint: "https://web.push.apple.com/owner-iphone", keys: { p256dh: P256, auth: AUTH } });
    await http("POST", "/api/push/subscribe", sess(ADMIN2, true), { endpoint: "https://web.push.apple.com/admin2", keys: { p256dh: P256, auth: AUTH } });
    await http("POST", "/api/push/subscribe", sess(RECV, false), { endpoint: "https://fcm.googleapis.com/fcm/send/recv", keys: { p256dh: P256, auth: AUTH } });
    await settle();
    calls.length = 0;
    const on = await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: true });
    const live1 = await http("GET", "/api/dashboard/live-revenue", sess(ADMIN, true));
    same("ب٤. **والتشغيلُ يرسل الأرقامَ الآن لجهازه وحده** — بأرقام اللوحة نفسِها، وبوسمٍ ثابت ويُنبّه (يضيء الآيفون المقفول)",
      [on.body.sent, calls.map((c) => c.endpoint), calls[0]?.payload.tag, calls[0]?.payload.alert === true && !calls[0]?.payload.silent,
       calls[0]?.payload.title === shared.liveIncomePushText(live1.body).title,
       String(calls[0]?.payload.body ?? "").startsWith(shared.liveIncomePushText(live1.body).body),
       /\nآخر تحديث: \d{1,2}:\d{2} [صم] · \d{4}-\d{2}-\d{2}$/.test(String(calls[0]?.payload.body ?? ""))],
      [1, ["https://web.push.apple.com/owner-iphone"], "live-income", true, true, true, true]);
    same("ب٥. والتشغيلُ لا يحرّك شاشاتِ الجميع", isBroadcastWrite("PUT", "/api/live-income-push"), false);
    same("ب٦. **وسطرُ «آخر تحديث» بتوقيت بغداد** — إشعارُ المساء على شاشة القفل يقول يومَه ووقتَه",
      shared.baghdadStamp("2026-12-02T10:12:00Z"), "1:12 م · 2026-12-02");
    calls.length = 0;
    await http("POST", "/api/push/subscribe", sess(ADMIN, true), { endpoint: "https://web.push.apple.com/owner-ipad", keys: { p256dh: P256, auth: AUTH } });
    await http("POST", "/api/push/subscribe", sess(ADMIN, true), { endpoint: "https://web.push.apple.com/owner-iphone", keys: { p256dh: P256, auth: AUTH } });
    await new Promise((r) => setTimeout(r, 300));
    same("ب٧. **فتحُ التطبيق لا يرسل شيئاً** (طلبُ المالك ٢٠٢٦-١٢-٠٦): ربطُ الجهاز مع كلّ فتح (`syncPushOnLoad`) وجهازٌ جديد ⟵ لا «الوارد المباشر» على أيّ جهاز",
      calls.filter((c) => c.payload.tag === "live-income").map((c) => c.endpoint), []);
    await http("POST", "/api/push/unsubscribe", sess(ADMIN, true), { endpoint: "https://web.push.apple.com/owner-ipad" });

    // ══ ج ══
    console.log("\n── ج. بعد كلّ كتابةٍ ناجحة ──");
    await live.resetLiveIncomeForTest();
    await live.seedLiveIncomeBaseline();
    live.setLiveIncomeRetryDelayForTest(150);
    const pid = (await q(`INSERT INTO patients (patient_code,name,branch_id,referral_source,age,medical_condition,is_physiotherapy,total_cost)
      VALUES ($1,'وارد-مباشر',$2,'مراجعة',40,'ألم',true,500000) RETURNING id`, [`WB-9${String(Date.now() % 100000).padStart(5, "0")}`, BR]))[0].id;
    await q(`INSERT INTO patient_cases (patient_id,branch_id,case_type,cost,status) VALUES ($1,$2,'physiotherapy',500000,'active')`, [pid, BR]);
    calls.length = 0;
    const pay = await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 125000, paymentMethod: "cash" });
    await settle();
    const live2 = await http("GET", "/api/dashboard/live-revenue", sess(ADMIN, true));
    const mine = calls.filter((c) => c.payload.tag === "live-income");
    same("ج١. **دفعةٌ تُسجَّل ⟵ إشعارٌ واحد لجهاز المشغِّل** بالمجموع الجديد (أرقامُ اللوحة نفسُها)، ولا شيء للمسؤول الآخر ولا للاستقبال",
      [pay.status, mine.map((c) => c.endpoint), String(mine[0]?.payload.body ?? "").startsWith(`الوارد المباشر اليوم: ${(live2.body.total).toLocaleString("en-US")} د.ع`),
       live2.body.total - live1.body.total],
      [201, ["https://web.push.apple.com/owner-iphone"], true, 125000]);
    //  **بلا أساسٍ محفوظ** (أوّلُ نشر — مراجعةُ Codex على #853): المقبوضُ اليوم ١٢٥٬٠٠٠ ولا أساس ⟵ أوّلُ كتابةٍ تحفظه ولا ترسل.
    const mineSaved = mine.slice();
    await live.resetLiveIncomeForTest();
    live.setLiveIncomeRetryDelayForTest(150);
    calls.length = 0;
    await http("POST", "/api/push/subscribe", sess(RECV, false), { endpoint: "https://fcm.googleapis.com/fcm/send/recv", keys: { p256dh: P256, auth: AUTH } });
    await settle();
    same("ج٠. **بلا أساسٍ محفوظ ⟵ يُحفظ ولا يُرسل** (ما قُبض قبل النشر ليس وارداً جديداً)",
      [calls.filter((c) => c.payload.tag === "live-income").length, (await q(`SELECT 1 FROM system_settings WHERE setting_key='live_income_push_last'`)).length], [0, 1]);
    void mineSaved;
    same("ج١ب. **والرأسُ يقول ما الذي دخل وفي أيّ فرع** — لا يوهم بدفعةٍ لم تأتِ", /^وارد جديد: \+125,000 د\.ع · /.test(String(mine[0]?.payload.title ?? "")), true);
    calls.length = 0;
    await live.pushLiveIncome();
    same("ج١ج. **وآخرُ ما أُرسل محفوظٌ في القاعدة** — إرسالٌ بلا تغيّرٍ (كأوّل كتابةٍ بعد نشرٍ أو إعادة تشغيل) ⟵ لا شيء",
      [calls.length, (await q(`SELECT 1 FROM system_settings WHERE setting_key='live_income_push_last'`)).length], [0, 1]);
    const lastObj = JSON.parse((await q(`SELECT setting_value FROM system_settings WHERE setting_key='live_income_push_last'`))[0].setting_value);
    await q(`UPDATE system_settings SET setting_value=$1 WHERE setting_key='live_income_push_last'`, [JSON.stringify({ ...lastObj, sig: "صيغة-قديمة" })]);
    await live.pushLiveIncome();
    same("ج١د. **والمبالغُ نفسُها ببصمةٍ أخرى ⟵ لا إشعار** (لا يُرسل ما لا فرقَ فيه بالدينار)", calls.length, 0);
    //  **النقصُ لا يُرسل، والمبلغُ التالي بمقداره وحده** (طلبُ المالك ٢٠٢٦-١٢-٠٦ «فقط حين يتم تحديث بدخول مبلغ»).
    const dec = await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 6000, paymentMethod: "cash" });
    await settle();
    calls.length = 0;
    await q(`UPDATE payments SET amount = 0 WHERE id = $1`, [dec.body?.id]);
    await live.pushLiveIncome();
    const afterDecrease = calls.length;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 2500, paymentMethod: "cash" });
    await settle();
    const incTitles = calls.filter((c) => c.payload.tag === "live-income").map((c) => String(c.payload.title));
    same("ج١هـ. **نقصُ الوارد (تصحيحٌ أو حذف) ⟵ لا إشعار**، والمبلغُ التالي «وارد جديد» بمقداره وحده",
      [!!dec.body?.id, afterDecrease, incTitles.length, /^وارد جديد: \+2,500 د\.ع · /.test(incTitles[0] ?? "")], [true, 0, 1, true]);
    //  **الاسترجاعُ لا يُنقص رقمَ شاشة القفل** (طلبُ المالك ٢٠٢٦-١٢-٢٢)، ولا يُرسل.
    const beforeRef = (await http("GET", "/api/dashboard/live-revenue", sess(ADMIN, true))).body;
    calls.length = 0;
    const refId = (await q(`INSERT INTO payments (patient_id, branch_id, amount, date) VALUES ($1,$2,-30000,now() at time zone 'utc') RETURNING id`, [pid, BR]))[0].id;
    await live.pushLiveIncome();
    const afterRef = (await http("GET", "/api/dashboard/live-revenue", sess(ADMIN, true))).body;
    same("ج١و. **استرجاعٌ ⟵ لا إشعار والواردُ كما هو** والمسترجَعُ وحده زاد",
      [calls.length, afterRef.total - beforeRef.total, afterRef.refundedTotal - beforeRef.refundedTotal], [0, 0, 30000]);
    await q(`DELETE FROM payments WHERE id=$1`, [refId]);
    //  **أساسٌ محفوظٌ قبل هذا التغيير كان صافياً** ⟵ يُجدَّد بلا إشعارٍ كاذب بمبلغ الاسترجاع.
    const cur = JSON.parse((await q(`SELECT setting_value FROM system_settings WHERE setting_key='live_income_push_last'`))[0].setting_value);
    const { basis: _b, ...old } = cur;
    await q(`UPDATE system_settings SET setting_value=$1 WHERE setting_key='live_income_push_last'`,
      [JSON.stringify({ ...old, sig: "صافٍ", amounts: { ...old.amounts, [String(BR)]: old.amounts[String(BR)] - 30000 } })]);
    await live.pushLiveIncome();
    const renewed = JSON.parse((await q(`SELECT setting_value FROM system_settings WHERE setting_key='live_income_push_last'`))[0].setting_value);
    same("ج١ز. **الأساسُ الصافي القديم لا يُقرأ «وارداً جديداً»** — يُجدَّد ولا يُرسل", [calls.length, renewed.basis, renewed.sig === cur.sig], [0, "income", true]);
    calls.length = 0;
    await http("PUT", "/api/live-income-push", sess(RECV, false), { enabled: true }); //  كتابةٌ ناجحة؟ لا — ٤٠٣. فكتابةٌ ناجحةٌ لا تمسّ المال:
    await http("POST", "/api/push/subscribe", sess(RECV, false), { endpoint: "https://fcm.googleapis.com/fcm/send/recv", keys: { p256dh: P256, auth: AUTH } });
    await settle();
    same("ج٢. **وكتابةٌ لا تغيّر الأرقام ⟵ لا إشعار** (البصمةُ نفسُها)", calls.filter((c) => c.payload.tag === "live-income").length, 0);
    //  **والإرسالُ الفاشل يُعاد مع الكتابة التالية** — لا يُختم ما لم يصل.
    let failNext = true;
    pushMod.setPushSenderForTest(async (t, payload) => {
      const pl = JSON.parse(payload);
      if (failNext && pl.tag === "live-income") throw Object.assign(new Error("server"), { statusCode: 500 });
      calls.push({ endpoint: t.endpoint, payload: pl }); return { statusCode: 201 };
    });
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 3000, paymentMethod: "cash" });
    await settle();
    const afterFail = calls.filter((c) => c.payload.tag === "live-income").length;
    failNext = false;
    await http("POST", "/api/push/subscribe", sess(RECV, false), { endpoint: "https://fcm.googleapis.com/fcm/send/recv", keys: { p256dh: P256, auth: AUTH } });
    await settle();
    const afterWrite = calls.filter((c) => c.payload.tag === "live-income").length;
    await new Promise((r) => setTimeout(r, 400));
    same("ج٢ج. **إرسالٌ فشل يُعاد إلى الجهاز الذي فاته بعد مهلة** — ولا يُعاد مع كلّ كتابةٍ في التطبيق (كان يرنّ الهاتفُ بلا دفعة)",
      [afterFail, afterWrite, calls.filter((c) => c.payload.tag === "live-income").map((c) => c.endpoint)], [0, 0, ["https://web.push.apple.com/owner-iphone"]]);
    pushMod.setPushSenderForTest(async (t, payload) => { calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });
    calls.length = 0;
    await http("PUT", "/api/live-income-push", sess(ADMIN2, true), { enabled: true });
    same("ج٢ب. **وتشغيلُ مسؤولٍ ثانٍ يرسل لجهازه وحده** — لا يُعاد الإشعارُ على هاتف مَن شغّله قبله",
      calls.filter((c) => c.payload.tag === "live-income").map((c) => c.endpoint), ["https://web.push.apple.com/admin2"]);
    //  **وفشلُ جهازٍ واحد يُعاد ولو وصل غيرَه** (مراجعةُ Codex على #845).
    pushMod.setPushSenderForTest(async (t, payload) => {
      const pl = JSON.parse(payload);
      if (failNext && pl.tag === "live-income" && t.endpoint.endsWith("/owner-iphone")) throw Object.assign(new Error("server"), { statusCode: 503 });
      calls.push({ endpoint: t.endpoint, payload: pl }); return { statusCode: 201 };
    });
    failNext = true;
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 4000, paymentMethod: "cash" });
    await settle();
    const partial = calls.filter((c) => c.payload.tag === "live-income").map((c) => c.endpoint).sort();
    failNext = false;
    calls.length = 0;
    await new Promise((r) => setTimeout(r, 400));
    same("ج٢د. **وصل جهازاً وفشل في آخر** ⟵ يُعاد إلى الذي فاته وحده (فلا يرنّ ثانيةً مَن وصله)",
      [partial, calls.filter((c) => c.payload.tag === "live-income").map((c) => c.endpoint).sort()],
      [["https://web.push.apple.com/admin2"], ["https://web.push.apple.com/owner-iphone"]]);
    pushMod.setPushSenderForTest(async (t, payload) => { calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });
    //  **إعادةٌ من إرسالٍ أقدم لا تُرسل بعد أحدث** (مراجعةُ Codex على #853): الإرسالُ بطيء، يفشل الهاتفُ في الأوّل فتُطلب إعادتُه فوراً،
    //  وقد بدأ الأحدثُ قبلها في الطابور — فإن أُرسلت بعده حلّت أرقامُها القديمة محلَّ الجديدة.
    live.setLiveIncomeRetryDelayForTest(0);
    pushMod.setPushSenderForTest(async (t, payload) => {
      const pl = JSON.parse(payload);
      const fail = failNext;
      await new Promise((r) => setTimeout(r, 2500));
      if (fail && pl.tag === "live-income" && t.endpoint.endsWith("/owner-iphone")) throw Object.assign(new Error("server"), { statusCode: 503 });
      calls.push({ endpoint: t.endpoint, payload: pl }); return { statusCode: 201 };
    });
    failNext = true;
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 1000, paymentMethod: "cash" });
    await new Promise((r) => setTimeout(r, 50));
    const firstPush = live.flushLiveIncomeForTest();
    await new Promise((r) => setTimeout(r, 50));
    failNext = false;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 2000, paymentMethod: "cash" });
    await new Promise((r) => setTimeout(r, 50));
    const secondPush = live.flushLiveIncomeForTest();
    await firstPush; await secondPush;
    await new Promise((r) => setTimeout(r, 3500));
    const iph = calls.filter((c) => c.payload.tag === "live-income" && c.endpoint.endsWith("/owner-iphone"));
    same("ج٢هـ. **الإعادةُ القديمة تسقط بإرسالٍ أحدث** — آخرُ ما يصل الهاتفَ الأرقامُ الأحدث، مرّةً واحدة",
      [iph.length, /\+2,000/.test(String(iph[iph.length - 1]?.payload.title ?? ""))], [1, true]);
    live.setLiveIncomeRetryDelayForTest(150);
    pushMod.setPushSenderForTest(async (t, payload) => {
      const pl = JSON.parse(payload);
      if (failNext && pl.tag === "live-income" && t.endpoint.endsWith("/owner-iphone")) throw Object.assign(new Error("server"), { statusCode: 503 });
      calls.push({ endpoint: t.endpoint, payload: pl }); return { statusCode: 201 };
    });
    //  **ومَن أطفأه قبل موعد الإعادة لا تصله** (مراجعةُ Codex على #853).
    failNext = true;
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 1500, paymentMethod: "cash" });
    await settle();
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: false });
    failNext = false;
    await new Promise((r) => setTimeout(r, 400));
    same("ج٢و. **الإطفاءُ قبل موعد الإعادة يُسقطها** — لا يصل هاتفَ مَن أطفأه شيء", calls.filter((c) => c.payload.tag === "live-income" && c.endpoint.endsWith("/owner-iphone")).length, 0);
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: true });
    //  **ولا إعادةَ إن أرسلت نسخةٌ أخرى من الخادم أحدث** (مراجعةُ Codex على #854): البصمةُ في القاعدة تغيّرت قبل موعد الإعادة.
    failNext = true;
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 1700, paymentMethod: "cash" });
    await settle();
    failNext = false;
    await q(`UPDATE system_settings SET setting_value = jsonb_set(setting_value::jsonb, '{sig}', '"other-instance"')::text WHERE setting_key='live_income_push_last'`);
    await new Promise((r) => setTimeout(r, 400));
    same("ج٢ح. **نسخةٌ أخرى أرسلت أحدث ⟵ الإعادةُ القديمة تسقط** (البصمةُ في القاعدة المشتركة)",
      calls.filter((c) => c.payload.tag === "live-income" && c.endpoint.endsWith("/owner-iphone")).length, 0);
    await live.seedLiveIncomeBaseline();
    same("ج٢ز. **والدفعةُ المتعثّرة كلُّها قبل الأجهزة تُعاد للجميع** (`retrySet`)", [live.retrySetForTest({ failed: 1, failedSubIds: [] }), live.retrySetForTest({ failed: 1, failedSubIds: [7] }),
      live.retrySetForTest({ failed: 0, failedSubIds: [] })], [null, [7], []]);
    pushMod.setPushSenderForTest(async (t, payload) => { calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });
    calls.length = 0;
    await live.resetLiveIncomeForTest();
    await live.seedLiveIncomeBaseline();
    await q(`UPDATE system_users SET is_active=false WHERE id=$1`, [ADMIN2]);
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 5000, paymentMethod: "cash" });
    await settle();
    same("ج٣. **والحسابُ المعطَّل لا يصله شيء** ولو بقي في القائمة", calls.filter((c) => c.payload.tag === "live-income").map((c) => c.endpoint).sort(),
      ["https://web.push.apple.com/owner-iphone"]);
    await q(`UPDATE system_users SET is_active=true WHERE id=$1`, [ADMIN2]);
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: false });
    await http("PUT", "/api/live-income-push", sess(ADMIN2, true), { enabled: false });
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 7000, paymentMethod: "cash" });
    await settle();
    same("ج٤. **والإطفاءُ يوقفه**: دفعةٌ بعده ⟵ لا إشعار «الوارد المباشر»", [calls.filter((c) => c.payload.tag === "live-income").length,
      (await http("GET", "/api/live-income-push", sess(ADMIN, true))).body], [0, { enabled: false }]);

    //  **فترةٌ بلا أحد ثمّ تشغيل** (مراجعةُ Codex على #853): ما قُبض أثناءها لا يُقرأ وارداً جديداً — التشغيلُ يجدّد الأساس.
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 9000, paymentMethod: "cash" });
    await settle();
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: true });
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 800, paymentMethod: "cash" });
    await settle();
    same("ج٤ب. **التشغيلُ بعد فترةٍ بلا أحد يجدّد الأساس** — الدفعةُ التالية بمبلغها وحدها لا بما قُبض في الفترة",
      calls.filter((c) => c.payload.tag === "live-income").map((c) => /^وارد جديد: \+800 د\.ع/.test(String(c.payload.title))), [true]);
    //  **قائمةٌ فيها معطَّلٌ وحده تُعدّ «بلا أحد»** (مراجعةُ Codex على #854).
    await http("PUT", "/api/live-income-push", sess(ADMIN2, true), { enabled: true });
    await q(`UPDATE system_users SET is_active=false WHERE id=$1`, [ADMIN2]);
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: false });
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 6000, paymentMethod: "cash" });
    await settle();
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: true });
    calls.length = 0;
    await http("POST", "/api/payments", sess(ADMIN, true), { patientId: pid, branchId: BR, amount: 700, paymentMethod: "cash" });
    await settle();
    same("ج٤ج. **معطَّلٌ بقي في القائمة لا يمنع تجديد الأساس** — الدفعةُ التالية بمبلغها وحدها",
      calls.filter((c) => c.payload.tag === "live-income").map((c) => /^وارد جديد: \+700 د\.ع/.test(String(c.payload.title))), [true]);
    await q(`UPDATE system_users SET is_active=true WHERE id=$1`, [ADMIN2]);
    await http("PUT", "/api/live-income-push", sess(ADMIN2, true), { enabled: false });
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: false });

    //  **بالتسلسل**: إرسالان متقاربان ⟵ الثاني لا يبدأ قبل انتهاء الأوّل (فلا يصل مجموعٌ أقدم بعد أحدث).
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: true });
    const spans: [number, number][] = [];
    pushMod.setPushSenderForTest(async (_t, payload) => {
      const s0 = Date.now(); await new Promise((r) => setTimeout(r, 250)); spans.push([s0, Date.now()]);
      return { statusCode: 201 };
    });
    await Promise.all([live.pushLiveIncome({ force: true }), live.pushLiveIncome({ force: true })]);
    same("ج٥. **الإرسالُ بالتسلسل**: الثاني يبدأ بعد انتهاء الأوّل", [spans.length, spans.length === 2 && spans[1][0] >= spans[0][1]], [2, true]);
    pushMod.setPushSenderForTest(async (t, payload) => { calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });
    await http("PUT", "/api/live-income-push", sess(ADMIN, true), { enabled: false });

    // ══ د ══
    console.log("\n── د. ملفُّ الخلفية والمساعد ──");
    const sw = readFileSync("client/public/sw.js", "utf8");
    same("د١. ملفُّ الخلفية يأخذ الوسمَ من الحمولة (فيحلّ محلّ السابق)، و«التنبيه» يُعيد التنبيهَ ولا يُسكَت بنافذةٍ «ظاهرة»", [
      /const tag = d && typeof d\.tag === "string" && d\.tag \? d\.tag/.test(sw), /renotify:\s*alert,/.test(sw),
      /silent:\s*alert \? false : \(visible \|\| \(d && d\.silent === true\)\)/.test(sw)], [true, true, true]);
    same("د١ب. **ولا إشعارَ عند منتصف الليل** (كان يرنّ بلا دفعة)", /cron\.schedule/.test(readFileSync("server/live_income/push.ts", "utf8")), false);
    const catalog = readFileSync("server/ai/capabilities/catalog.ts", "utf8");
    same("د٢. ونقطةُ القراءة محجوبةٌ عن المساعد بسببٍ مكتوب", catalog.includes(`"/api/live-income-push":`), true);
  } finally {
    pushMod.setPushSenderForTest(null);
    await q(`DELETE FROM staff_push_subscriptions WHERE user_id = ANY($1)`, [[ADMIN, ADMIN2, RECV]]).catch(() => undefined);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
