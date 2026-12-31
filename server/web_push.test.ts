// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl) — حيّاً على Postgres وعلى النقاط والمُسلِّم الحقيقيّين، وخدمةُ الدفع مُعترَضة.
// قاعدة محلّية: `npm run test:web-push`.
//
// (أ) عنوانُ خدمة الدفع: المعروفةُ وحدها (لا يُستعمل الخادمُ ليطلب عنواناً يختاره المستخدم) ومفتاحا الجهاز.
// (ب) النقاط: المفتاحُ العامّ ثابتٌ ومحفوظ · التفعيلُ لصاحب الجلسة · الجهازُ ينتقل لمن فعّله بعده · الإيقافُ لجهازه وحده.
// (ج) الإرسال بعد تسليم الصندوق: لكلّ أجهزة المستلِم بحمولةٍ قصيرة، ولا شيءَ لغيره · ٤١٠ يمحو · الفشلُ يُعدّ · النجاحُ يُختم.
// (د) الحمولة: القصُّ والرابطُ الداخليّ. (هـ) حذفُ الحساب يأخذ أجهزتَه. (و) التفعيلُ لا يحرّك شاشاتِ الجميع.
import express from "express";
import { createServer } from "http";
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
const PORT = 6973;
const BASE = `http://127.0.0.1:${PORT}`;
const RECV1 = 9781, RECV2 = 9782, MGR = 9783, GONE = 9784;
const USERS = [RECV1, RECV2, MGR, GONE];
const sess = (userId: number) => ({ userId, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: `موظّف ${userId}`, permissions: { canViewPatients: true } });
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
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
const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: P256, auth: AUTH } });
const devices = async (u: number) => (await q(`SELECT endpoint, failures, last_success_at IS NOT NULL AS ok FROM staff_push_subscriptions WHERE user_id=$1 ORDER BY endpoint`, [u]));

async function cleanup() {
  await q(`DELETE FROM staff_push_subscriptions WHERE user_id = ANY($1)`, [USERS]);
  await q(`DELETE FROM staff_inbox WHERE user_id = ANY($1)`, [USERS]);
  await q(`DELETE FROM staff_notification_outbox`);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1)`, [USERS]);
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  for (const [id, role] of [[RECV1, "reception"], [RECV2, "reception"], [MGR, "branch_manager"], [GONE, "reception"]] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1,$2,'x',$3,$4,1,'[1]'::jsonb,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=1, branch_ids='[1]'::jsonb, is_active=true`,
      [id, `wp_u${id}`, `موظّف ${id}`, role]);
  }
  await cleanup();
  await q(`DELETE FROM system_settings WHERE setting_key='web_push_vapid'`);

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
  const shared = await import("@shared/web_push");
  const push = await import("./web_push/push");
  const { deliverInboxOnce, pushesSettledForTest } = await import("./staff_telegram/dispatcher");
  const { enqueueStaffEvent } = await import("./staff_telegram/outbox");
  const { isBroadcastWrite } = await import("./live/updates");

  const calls: { endpoint: string; payload: any }[] = [];
  push.setPushSenderForTest(async (t, payload) => {
    calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) });
    if (t.endpoint.includes("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    if (t.endpoint.includes("flaky")) throw Object.assign(new Error("server"), { statusCode: 500 });
    return { statusCode: 201 };
  });

  try {
    // ══ أ. العنوان ══════════════════════════════════════════════════════════════════════════
    console.log("\n── أ. عنوانُ خدمة الدفع ومفتاحا الجهاز ──");
    same("أ١. المعروفةُ وحدها: غوغل وآبل وموزيلا وويندوز",
      ["https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/QGx", "https://updates.push.services.mozilla.com/wpush/v2/x",
       "https://wns2-par02p.notify.windows.com/w/?token=1"].map(shared.isAllowedPushEndpoint), [true, true, true, true]);
    same("أ٢. ولا غيرُها: http · نطاقٌ يشبهها · داخليّ · منفذ · بيانات دخول · ليس نصّاً",
      ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.com/x", "https://evilfcm.googleapis.com.attacker.io/", "https://127.0.0.1/x",
       "https://localhost/x", "https://fcm.googleapis.com:8443/x", "https://u:p@fcm.googleapis.com/x", 42, null].map(shared.isAllowedPushEndpoint),
      [false, false, false, false, false, false, false, false, false]);
    same("أ٣. ومفتاحا الجهاز يُفحصان", [
      "error" in (shared.parsePushSubscription(sub("https://fcm.googleapis.com/fcm/send/a")) as any),
      "error" in (shared.parsePushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "short", auth: AUTH } }) as any),
      "error" in (shared.parsePushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: P256, auth: "bad auth!" } }) as any),
    ], [false, true, true]);

    // ══ ب. النقاط ══════════════════════════════════════════════════════════════════════════
    console.log("\n── ب. النقاط لصاحب الجلسة ──");
    const k1 = await http("GET", "/api/push/public-key", sess(RECV1));
    const k2 = await http("GET", "/api/push/public-key", sess(RECV2));
    const stored = await q(`SELECT setting_value FROM system_settings WHERE setting_key='web_push_vapid'`);
    same("ب١. المفتاحُ العامّ واحدٌ ومحفوظ في القاعدة (يولّده الخادمُ مرّة)",
      [k1.status, typeof k1.body.publicKey === "string" && k1.body.publicKey.length > 40, k1.body.publicKey === k2.body.publicKey,
       stored.length, JSON.parse(stored[0].setting_value).publicKey === k1.body.publicKey], [200, true, true, 1, true]);
    same("ب٢. **والخاصُّ لا يخرج في الردّ**", JSON.stringify(k1.body).includes(JSON.parse(stored[0].setting_value).privateKey), false);
    same("ب٣. بلا جلسة ⟵ لا يصل", (await http("POST", "/api/push/subscribe", null, sub("https://fcm.googleapis.com/fcm/send/x"))).status >= 400, true);
    same("ب٤. عنوانٌ غيرُ خدمة دفع ⟵ ٤٠٠ ولا صفّ",
      [(await http("POST", "/api/push/subscribe", sess(RECV1), sub("https://attacker.example/x"))).status, (await devices(RECV1)).length], [400, 0]);
    const EP = "https://fcm.googleapis.com/fcm/send/dev-a";
    same("ب٥. التفعيلُ يحفظ جهازَه", [(await http("POST", "/api/push/subscribe", sess(RECV1), sub(EP))).status, (await devices(RECV1)).map((d) => d.endpoint)], [200, [EP]]);
    await http("POST", "/api/push/subscribe", sess(RECV1), sub(EP));
    same("ب٦. وتكرارُه لا يكرّر الصفّ", (await devices(RECV1)).length, 1);
    await http("POST", "/api/push/subscribe", sess(RECV2), sub(EP));
    same("ب٧. **الجهازُ نفسُه بحسابٍ آخر ينتقل إليه**", [(await devices(RECV1)).length, (await devices(RECV2)).map((d) => d.endpoint)], [0, [EP]]);
    const steal = await http("POST", "/api/push/unsubscribe", sess(RECV1), { endpoint: EP });
    same("ب٨. **ولا يفكّ أحدٌ جهازَ غيره**", [steal.body.removed, (await devices(RECV2)).length], [false, 1]);
    const off = await http("POST", "/api/push/unsubscribe", sess(RECV2), { endpoint: EP });
    same("ب٩. وصاحبُه يفكّه", [off.body.removed, (await devices(RECV2)).length], [true, 0]);
    //  طلبُ المالك ٢٠٢٦-١٢-١٩ — **الخروجُ من الحاسوب لا يطفئ الآيفون**: الحسابُ نفسُه بجهازين، والخروجُ من أحدهما يفكّه وحده.
    const DESK = "https://fcm.googleapis.com/fcm/send/owner-desk", IPH = "https://web.push.apple.com/owner-iphone";
    await http("POST", "/api/push/subscribe", sess(RECV2), sub(DESK));
    await http("POST", "/api/push/subscribe", sess(RECV2), sub(IPH));
    const out = await http("POST", "/api/push/unsubscribe", sess(RECV2), { endpoint: DESK });
    same("ب٩ب. **فكُّ الحاسوب عند الخروج يُبقي الآيفون**", [out.body.removed, (await devices(RECV2)).map((d) => d.endpoint)], [true, [IPH]]);
    await q(`DELETE FROM staff_push_subscriptions WHERE user_id=$1`, [RECV2]);

    for (let i = 0; i < 12; i++) await http("POST", "/api/push/subscribe", sess(MGR), sub(`https://fcm.googleapis.com/fcm/send/cap-${String(i).padStart(2, "0")}`));
    const capped = (await devices(MGR)).map((d) => d.endpoint);
    same("ب١٠. **عشرةُ أجهزةٍ على الأكثر لكلّ حساب** — الأحدثُ تبقى", [capped.length, capped.includes("https://fcm.googleapis.com/fcm/send/cap-00"), capped.includes("https://fcm.googleapis.com/fcm/send/cap-11")],
      [10, false, true]);
    await q(`DELETE FROM staff_push_subscriptions WHERE user_id=$1`, [MGR]);

    // ══ ج. الإرسال ═════════════════════════════════════════════════════════════════════════
    console.log("\n── ج. الإرسال بعد تسليم الصندوق ──");
    for (const u of [RECV1, RECV2, MGR]) await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,'returned_from_doctor') ON CONFLICT DO NOTHING`, [u]);
    for (const e of ["https://fcm.googleapis.com/fcm/send/r1-phone", "https://web.push.apple.com/r1-ipad"]) await http("POST", "/api/push/subscribe", sess(RECV1), sub(e));
    await http("POST", "/api/push/subscribe", sess(MGR), sub("https://fcm.googleapis.com/fcm/send/mgr-phone"));
    calls.length = 0;
    const BR1 = (await q(`SELECT name FROM branches WHERE id = 1`))[0].name;
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, excludeUserId: MGR, text: `مريضٌ أعاده الطبيب — فرع ${BR1}`, linkPath: "/patients/9" });
    await deliverInboxOnce();
    same("ج١. يصل الإرسالُ أجهزةَ المستلِم كلَّها (بلا بوت تلغرام)", [await pushesSettledForTest(), calls.map((c) => c.endpoint).sort()],
      [2, ["https://fcm.googleapis.com/fcm/send/r1-phone", "https://web.push.apple.com/r1-ipad"]]);
    const inboxId = (await q(`SELECT id FROM staff_inbox WHERE user_id=$1 ORDER BY id DESC LIMIT 1`, [RECV1]))[0].id;
    same("ج٢. بحمولةٍ قصيرة: رقمُ الإشعار، **ورأسُه اسمُ الفرع** (المالك ٢٠٢٦-١١-٣٠) وتحته ما جرى بلا الفرع المكرَّر، ورابطُه", calls[0].payload,
      { id: inboxId, title: `فرع ${BR1}`, body: "مريضٌ أعاده الطبيب", url: "/patients/9" });
    same("ج٣. ولا شيءَ للفاعل المستثنى ولا لمن لا جهازَ له", calls.some((c) => c.endpoint.includes("mgr")), false);
    same("ج٤. والنجاحُ يُختم على الجهاز", (await devices(RECV1)).map((d) => d.ok), [true, true]);
    await http("POST", "/api/push/subscribe", sess(RECV1), sub("https://fcm.googleapis.com/fcm/send/r1-gone"));
    await http("POST", "/api/push/subscribe", sess(RECV1), sub("https://fcm.googleapis.com/fcm/send/r1-flaky"));
    calls.length = 0;
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "الثاني", linkPath: null });
    const warned: string[] = [];
    const origWarn = console.warn;
    console.warn = (...x: unknown[]) => { warned.push(x.map(String).join(" ")); };
    await deliverInboxOnce();
    await pushesSettledForTest();
    console.warn = origWarn;
    const ds = await devices(RECV1);
    same("ج٥أ. **ومحوُه يُكتب في السجلّ** بالحساب ونوع الجهاز — بلا عنوانه",
      [warned.some((w) => w.includes("[web-push] device removed by push service (410)") && w.includes(`owner=${RECV1}`)), warned.some((w) => w.includes("r1-gone"))], [true, false]);
    same("ج٥. **ما تقول خدمةُ الدفع إنّه انتهى (٤١٠) يُمحى**، والفشلُ الآخر يُعدّ ويبقى",
      [ds.some((d) => d.endpoint.includes("gone")), ds.find((d) => d.endpoint.includes("flaky"))?.failures, calls.length], [false, 1, 5]); //  أربعةُ أجهزةٍ له وهاتفُ المدير (غيرُ مستثنىً هذه المرّة)
    await q(`UPDATE staff_push_subscriptions SET failures = 19 WHERE endpoint LIKE '%flaky%'`);
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "الثالث", linkPath: null });
    await deliverInboxOnce();
    await pushesSettledForTest();
    same("ج٦. وبعد عشرين فشلاً متتالياً يُمحى", (await devices(RECV1)).some((d) => d.endpoint.includes("flaky")), false);
    push.setPushSenderForTest(async () => { throw new Error("network down"); });
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "الشبكة", linkPath: null });
    same("ج٧. **فشلُ خدمة الدفع لا يُسقط تسليمَ الصندوق**", [await deliverInboxOnce(), (await q(`SELECT count(*)::int n FROM staff_inbox WHERE user_id=$1 AND text='الشبكة'`, [RECV1]))[0].n], [1, 1]);
    await pushesSettledForTest();

    // ══ د. الحمولة ═════════════════════════════════════════════════════════════════════════
    console.log("\n── د. الحمولة ──");
    const long = shared.pushPayloadFor({ id: 1, eventType: "payment_received", text: "ب".repeat(500), linkPath: "//evil.com" });
    same("د١. النصُّ يُقصّ إلى ٣٠٠، والعنوانُ قصير، والرابطُ الخارجيّ ⟵ «/»", [long.body.length, long.body.endsWith("…"), long.title.includes(" — "), long.url], [298, true, false, "/"]);
    const kb = shared.pushPayloadFor({ id: 2, eventType: "payment_received", text: "💰 دفعة 2,750,000 د.ع من سليمة — الأطراف الصناعية — فرع كربلاء", linkPath: "/p/1", branchName: "كربلاء" });
    const ctr = shared.pushPayloadFor({ id: 3, eventType: "payment_received", text: "دفعة — مركز بغداد للعلاج الطبيعي", linkPath: null, branchName: "مركز بغداد للعلاج الطبيعي" });
    const nob = shared.pushPayloadFor({ id: 4, eventType: "payment_received", text: "ملخّص", linkPath: null, branchName: null });
    same("د٢. **رأسُ الإشعار «فرع كربلاء» وتحته ما حدث** — والمركزُ باسمه، وبلا فرعٍ اسمُ النوع",
      [kb.title, kb.body, ctr.title, nob.title], ["فرع كربلاء", "💰 دفعة 2,750,000 د.ع من سليمة — الأطراف الصناعية", "مركز بغداد للعلاج الطبيعي", shared.pushPayloadFor({ id: 4, eventType: "payment_received", text: "x", linkPath: null }).title]);

    //  مراجعةُ Codex على #807: الدفعةُ بلا `branch_id` (نطاقُ المستلمين) — الرأسُ من « — فرع X» في النصّ، والمركزُ بلا «فرع» مكرَّرٍ تحته.
    const KNOWN = ["بغداد", "كربلاء", "مركز بغداد للعلاج الطبيعي"];
    const fromText = shared.pushPayloadFor({ id: 5, eventType: "payment_received", text: "💰 دفعة 50,000 د.ع من فوزية — علاج طبيعي — فرع كربلاء", linkPath: null, knownBranchNames: KNOWN });
    const ctrText = shared.pushPayloadFor({ id: 6, eventType: "exam_request", text: "🩺 طلب معاينة لمريم — فرع مركز بغداد للعلاج الطبيعي\nالسبب: ألم", linkPath: null, branchName: "مركز بغداد للعلاج الطبيعي" });
    const ctrFromText = shared.pushPayloadFor({ id: 7, eventType: "payment_received", text: "💰 دفعة من علي — فرع مركز بغداد للعلاج الطبيعي", linkPath: null, knownBranchNames: KNOWN });
    const none = shared.pushPayloadFor({ id: 8, eventType: "payment_received", text: "💰 دفعة من علي — فرع النجف", linkPath: null, knownBranchNames: KNOWN });
    same("د٣. **دفعةٌ بلا فرعٍ على صفّها: الرأسُ «فرع كربلاء» من نصّها وتحته ما حدث**", [fromText.title, fromText.body], ["فرع كربلاء", "💰 دفعة 50,000 د.ع من فوزية — علاج طبيعي"]);
    same("د٤. **والمركزُ: الرأسُ اسمُه وتحته بلا « — فرع مركز …» المكرَّر** — من الصفّ ومن النصّ، والأطولُ يسبق «بغداد»",
      [ctrText.title, ctrText.body, ctrFromText.title, ctrFromText.body],
      ["مركز بغداد للعلاج الطبيعي", "🩺 طلب معاينة لمريم\nالسبب: ألم", "مركز بغداد للعلاج الطبيعي", "💰 دفعة من علي"]);
    same("د٥. **وفرعٌ غيرُ معروف لا يُخترع**: الرأسُ اسمُ النوع والنصُّ كما هو", [none.title === shared.pushPayloadFor({ id: 4, eventType: "payment_received", text: "x", linkPath: null }).title, none.body], [true, "💰 دفعة من علي — فرع النجف"]);

    // ══ هـ. حذفُ الحساب ═══════════════════════════════════════════════════════════════════
    console.log("\n── هـ. حذفُ الحساب ──");
    await http("POST", "/api/push/subscribe", sess(GONE), sub("https://fcm.googleapis.com/fcm/send/gone-user"));
    await q(`DELETE FROM system_users WHERE id=$1`, [GONE]);
    same("هـ١. حذفُ الحساب يأخذ أجهزتَه بلا خطأ", (await q(`SELECT count(*)::int n FROM staff_push_subscriptions WHERE endpoint LIKE '%gone-user%'`))[0].n, 0);

    // ══ ز. التشفيرُ والتوقيعُ الحقيقيّان ═══════════════════════════════════════════════════
    //  خدمةُ دفعٍ محلّية تستقبل ما يرسله `web-push` الحقيقيّ (لا المُعترَض): الحمولةُ مشفّرةٌ للجهاز (aes128gcm) فلا تُقرأ في الطريق،
    //  والتوقيعُ VAPID بمفتاح الخادم المحفوظ — ويفكّ الجهازُ (هنا: مفتاحُه الخاصّ في الاختبار) النصَّ كما أُرسل.
    console.log("\n── ز. التشفيرُ والتوقيعُ الحقيقيّان ──");
    const crypto = await import("crypto");
    //  مكتبةُ التشفير التي يستعملها `web-push` نفسُه — بلا أنواع، فتُحمَّل بـ`require`.
    const ece: { decrypt(b: Buffer, o: any): Buffer } = (await import("module")).createRequire(import.meta.url)("http_ece");
    const dev = crypto.createECDH("prime256v1"); dev.generateKeys();
    const authSecret = crypto.randomBytes(16);
    const got: { headers: any; body: Buffer }[] = [];
    //  `web-push` يرسل بـ HTTPS دائماً — شهادةٌ مؤقّتة للخدمة المحلّية، وقبولُها في هذا الاختبار وحده.
    const { execSync } = await import("child_process");
    const os = await import("os"); const path = await import("path"); const fs = await import("fs");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-"));
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${dir}/k.pem -out ${dir}/c.pem -days 1 -subj /CN=127.0.0.1 2>/dev/null`);
    const { createServer: mk } = await import("https");
    const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    const fake = mk({ key: fs.readFileSync(`${dir}/k.pem`), cert: fs.readFileSync(`${dir}/c.pem`) }, (rq, rs) => { const ch: Buffer[] = []; rq.on("data", (c) => ch.push(c)); rq.on("end", () => { got.push({ headers: rq.headers, body: Buffer.concat(ch) }); rs.statusCode = 201; rs.end(); }); });
    await new Promise<void>((r) => fake.listen(6974, r));
    push.setPushSenderForTest(null);
    const vapid = await push.getVapidKeys();
    const realOut = await (push as any).sendPushes.call(null, []);
    await q(`INSERT INTO staff_push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4)`,
      [RECV2, "https://127.0.0.1:6974/push/dev", dev.getPublicKey().toString("base64url"), authSecret.toString("base64url")]);
    const sentOk = await push.sendPushes([{ userId: RECV2, payload: { id: 5, title: "عنوان", body: "نصٌّ سرّيّ للجهاز وحده", url: "/x" } }]);
    fake.close();
    if (prevTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls;
    fs.rmSync(dir, { recursive: true, force: true });
    const req0 = got[0];
    const plain = req0 ? ece.decrypt(req0.body, { version: "aes128gcm", privateKey: dev, authSecret: authSecret.toString("base64url") }).toString("utf8") : "";
    same("ز١. خدمةُ الدفع تستلم: مشفّرٌ (aes128gcm) وموقَّعٌ بمفتاح الخادم العامّ، والنصُّ لا يظهر في الطريق",
      [sentOk, realOut, req0?.headers["content-encoding"], String(req0?.headers["authorization"] ?? "").includes(`k=${vapid.publicKey}`),
       req0 ? req0.body.includes(Buffer.from("سرّيّ", "utf8")) : null], [1, 0, "aes128gcm", true, false]);
    same("ز٢. **والجهازُ يفكّه كما أُرسل**", JSON.parse(plain || "{}"), { id: 5, title: "عنوان", body: "نصٌّ سرّيّ للجهاز وحده", url: "/x" });

    // ══ و. الإشارة ═════════════════════════════════════════════════════════════════════════
    same("و١. التفعيلُ والإيقافُ لا يحرّكان شاشاتِ الجميع", [isBroadcastWrite("POST", "/api/push/subscribe"), isBroadcastWrite("POST", "/api/push/unsubscribe")], [false, false]);

    // ══ ح. الخروجُ يُخرج فعلاً (§4.hq) — فكُّ الجهاز ينتظر، فلا إعادةَ تحميلٍ تسبق `/api/logout` ══════════════════════
    {
      const { readFileSync: rf } = await import("fs");
      const authSrc = rf(new URL("../client/src/hooks/use-auth.ts", import.meta.url), "utf8");
      const sideSrc = rf(new URL("../client/src/components/Sidebar.tsx", import.meta.url), "utf8");
      const fn = authSrc.slice(authSrc.indexOf("async function logout()"), authSrc.indexOf("export function useAuth"));
      const btn = sideSrc.slice(sideSrc.lastIndexOf("onClick", sideSrc.indexOf('data-testid="button-logout"')), sideSrc.indexOf('data-testid="button-logout"'));
      same("ح١. **زرُّ «خروج» لا يُعيد التحميلَ قبل الخروج** (لا `clearBranchSession` ولا `reload`)، والجلسةُ المحلّية تُمسح بعد فكّ الجهاز وقبل `/api/logout`",
        [/clearBranchSession|reload\(/.test(btn), /logout\(\)/.test(btn),
          fn.indexOf("await forgetPushOnLogout()") < fn.indexOf('removeItem("branch_session")') && fn.indexOf('removeItem("branch_session")') < fn.indexOf('"/api/logout"')],
        [false, true, true]);
    }
    // ─── ط. التكملة ٢ (٢٠٢٦-١٢-٣٠): الاشتراكُ يزول على الآيفون والتطبيقُ مغلق ─────────
    {
      const warned: string[] = [];
      const origWarn = console.warn;
      console.warn = (...x: unknown[]) => { warned.push(x.map(String).join(" ")); };
      const ok = await http("POST", "/api/push/diag", sess(RECV1), { reason: "lost-needs-tap", permission: "granted" });
      const bad = await http("POST", "/api/push/diag", sess(RECV1), { reason: "<script>", permission: "granted" });
      const anon = await http("POST", "/api/push/diag", null, { reason: "lost-needs-tap", permission: "granted" });
      console.warn = origWarn;
      same("ط١. **الجهازُ يبلّغ أنّ اشتراكه زال** بسببٍ معروف وإذنه ⟵ سطرٌ في السجلّ؛ والسببُ المجهول ٤٠٠ وبلا جلسة لا يصل",
        [ok.status, warned.some((w) => w.includes("device not linked reason=lost-needs-tap permission=granted user=9781")), bad.status, anon.status >= 400],
        [200, true, 400, true]);
      const { isBroadcastWrite } = await import("./live/updates");
      same("ط٢. والتبليغُ لا يحرّك شاشاتِ الجميع", isBroadcastWrite("POST", "/api/push/diag"), false);

      //  ط٣–ط٧: `syncPushOnLoad` نفسُها في متصفّحٍ مُحاكى (آيفونٌ من الشاشة الرئيسية).
      const g: any = globalThis;
      const saved = { window: g.window, navigator: g.navigator, Notification: g.Notification, localStorage: g.localStorage, fetch: g.fetch };
      const store = new Map<string, string>();
      const calls: string[] = [];
      let current: any = null; let subscribeThrows = false; let subscribeCalls = 0;
      const pm = {
        getSubscription: async () => current,
        subscribe: async () => { subscribeCalls++; if (subscribeThrows) throw new Error("NotAllowedError"); current = { endpoint: "https://web.push.apple.com/new", options: {}, toJSON: () => sub("https://web.push.apple.com/new"), unsubscribe: async () => true }; return current; },
      };
      const setEnv = (perm: string) => {
        Object.defineProperty(g, "window", { value: { matchMedia: () => ({ matches: true }), PushManager: function () {}, Notification: {} }, configurable: true, writable: true });
        g.window.PushManager = function () {}; g.window.Notification = {};
        Object.defineProperty(g, "navigator", { value: { userAgent: "iPhone", platform: "iPhone", standalone: true, serviceWorker: { ready: Promise.resolve({ pushManager: pm }) } }, configurable: true, writable: true });
        g.Notification = { permission: perm };
        g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
        g.fetch = async (path: string, init?: any) => {
          calls.push(`${init?.method ?? "GET"} ${path}${init?.body ? " " + init.body : ""}`);
          return { ok: true, json: async () => ({ publicKey: P256 }) };
        };
      };
      try {
        const wp = await import("../client/src/lib/web_push");
        setEnv("granted"); current = null;
        same("ط٣. لم يُفعَّل قطّ على هذا الجهاز ⟵ لا شيء (لا اشتراكَ يُنشأ ولا شريط)", [await wp.syncPushOnLoad(), subscribeCalls, calls.length], ["skip", 0, 0]);
        current = { endpoint: "https://web.push.apple.com/old", options: { applicationServerKey: null }, toJSON: () => sub("https://web.push.apple.com/old"), unsubscribe: async () => true };
        // مفتاحُ الخادم يطابق ⟵ لا تجديد: نضع المفتاحَ نفسَه
        const raw = Buffer.from(P256.replace(/-/g, "+").replace(/_/g, "/"), "base64");
        current.options.applicationServerKey = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
        same("ط٤. **ربطٌ ناجح يكتب علامةَ «فعّلها صاحبُه»**", [await wp.syncPushOnLoad(), wp.wasOn(wp.STAFF_PUSH_BASE)], ["linked", true]);
        current = null; calls.length = 0;
        same("ط٥. **زال الاشتراكُ والإذنُ ممنوح ⟵ يُعاد بلا ضغطة** ويصل الخادمَ ويُبلَّغ",
          [await wp.syncPushOnLoad(), subscribeCalls, calls.some((c) => c.startsWith("POST /api/push/subscribe")), calls.some((c) => c.includes("/api/push/diag") && c.includes("lost-restored"))],
          ["restored", 1, true, true]);
        current = null; subscribeThrows = true; calls.length = 0;
        same("ط٦. **والآيفونُ يرفض الإعادةَ بلا ضغطة ⟵ «needs-tap»** (الشريطُ الأحمر) ويُبلَّغ السبب",
          [await wp.syncPushOnLoad(), calls.some((c) => c.includes("/api/push/diag") && c.includes("lost-needs-tap"))], ["needs-tap", true]);
        setEnv("default"); calls.length = 0;
        same("ط٧. **الإذنُ لم يعد ممنوحاً وصاحبُه فعّلها ⟵ الشريط** (لا يُطلب إذنٌ بلا ضغطة)",
          [await wp.syncPushOnLoad(), calls.some((c) => c.includes('"reason":"not-granted"'))], ["needs-tap", true]);
        await wp.disablePush();
        same("ط٨. **«إيقاف» بيد صاحبه يمحو العلامة ⟵ لا شريطَ بعدها**", [wp.wasOn(wp.STAFF_PUSH_BASE), await wp.syncPushOnLoad()], [false, "skip"]);
        wp.rememberOn(wp.STAFF_PUSH_BASE, true);
        Object.defineProperty(g, "navigator", { value: { ...g.navigator, serviceWorker: { ...g.navigator.serviceWorker, getRegistration: async () => undefined } }, configurable: true, writable: true });
        await wp.forgetPushOnLogout();
        same("ط٩. **والخروجُ فكٌّ مقصود يمحوها أيضاً**", wp.wasOn(wp.STAFF_PUSH_BASE), false);
      } finally {
        for (const [k, v] of Object.entries(saved)) Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
      }
    }
  } finally {
    push.setPushSenderForTest(null);
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1)`, [USERS]);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص إشعارات الهاتف نجحت" : `❌ ${failures} فشل`}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((err) => { console.error(err); process.exit(1); });
