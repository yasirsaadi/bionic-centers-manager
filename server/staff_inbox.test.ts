// **الإشعاراتُ داخل التطبيق** (ترحيل ٢١١ — قرارُ المالك ٢٠٢٦-١١-٣٠) — حيّاً على Postgres وعلى النقاط والمُسلِّم الحقيقيّين، وتلغرامُ مُعترَض.
// قاعدة محلّية: `npm run test:staff-inbox`.
//
// (أ) التسليم: القاعدةُ نفسُها (المختارُ · الفرعُ · الفاعلُ لا يُنبَّه · غيرُ النشط) **بلا شرط ربط تلغرام**، وتلغرامُ للمربوط وحده كما كان.
// (ب) مرّةً واحدة: الدورةُ الثانية والإعادةُ لا تكرّران. (ج) بلا بوتٍ مضبوط يُسلَّم للصندوق ولا يُرسَل تلغرام.
// (د) النقاط: صاحبُ الصندوق وحده يقرأ ويعلّم · الصفحاتُ · غيرُ المقروء. (هـ) تسعون يوماً: لا تُقرأ ولا تُعدّ، والمحوُ.
// (و) الملخّصاتُ المجدولة تصل غيرَ المربوط. (ز) الترحيلُ لا يُغرق الصناديق بالقديم. (ح) قواعدُ خالصة: الرابطُ الداخليّ والجديدُ.
// (ط) حذفُ الحساب يأخذ صندوقَه. (ي) التعليمُ لا يحرّك شاشاتِ الجميع.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
const BOT_ENV = {
  STAFF_TELEGRAM_BOT_TOKEN: "123:TEST",
  STAFF_TELEGRAM_BOT_USERNAME: "bionic_staff_test_bot",
  STAFF_TELEGRAM_WEBHOOK_SECRET: "s3cr3t-staff",
};
Object.assign(process.env, BOT_ENV);

const sent: { chatId: string; text: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url).startsWith("https://api.telegram.org/")) {
    const b = JSON.parse(init?.body ?? "{}");
    if (String(url).endsWith("/sendMessage")) sent.push({ chatId: String(b.chat_id), text: String(b.text) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }
  return realFetch(url, init);
}) as any;

let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6971;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 9771, RECV1 = 9772, RECV2 = 9773, OFF = 9774, NOPREF = 9775, MGR = 9776, GONE = 9777;
const USERS = [ADMIN, RECV1, RECV2, OFF, NOPREF, MGR, GONE];
const sess = (userId: number, role: string, branchId: number, isAdmin = false) =>
  ({ userId, role, isAdmin, branchId, accessibleBranches: [branchId], displayName: `موظّف ${userId}`, permissions: { canViewPatients: true } });
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
async function http(method: string, path: string, session: any, body?: any) {
  const res = await realFetch(BASE + path, {
    method, headers: { "content-type": "application/json",
      ...(session ? { "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64") } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const inboxOf = async (u: number) => q<{ id: number; text: string; read_at: string | null }>(
  `SELECT id, text, read_at FROM staff_inbox WHERE user_id=$1 ORDER BY id`, [u]);

async function cleanup() {
  await q(`DELETE FROM staff_inbox WHERE user_id = ANY($1)`, [USERS]);
  await q(`DELETE FROM staff_notification_outbox`);
  await q(`DELETE FROM staff_telegram_links WHERE user_id = ANY($1)`, [USERS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1)`, [USERS]);
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء') ON CONFLICT DO NOTHING`);
  for (const [id, role, b, active] of [
    [ADMIN, "admin", 1, true], [RECV1, "reception", 1, true], [RECV2, "reception", 2, true],
    [OFF, "reception", 1, false], [NOPREF, "reception", 1, true], [MGR, "branch_manager", 1, true], [GONE, "reception", 1, true],
  ] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,$7,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=EXCLUDED.is_active, display_name=EXCLUDED.display_name`,
      [id, `sib_u${id}`, `موظّف ${id}`, role, b, JSON.stringify([b]), active]);
  }
  await cleanup();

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
  const { deliverInboxOnce, dispatchStaffOnce, resolveInboxRecipients, runStaffDeliveryOnce } = await import("./staff_telegram/dispatcher");
  const { enqueueStaffEvent } = await import("./staff_telegram/outbox");
  const { buildEveningSummaries } = await import("./staff_telegram/digests");
  const { purgeExpiredInbox } = await import("./staff_inbox/store");
  const { isBroadcastWrite } = await import("./live/updates");
  const shared = await import("@shared/staff_inbox");
  const mig = await import("./migrations/211_staff_inbox");

  try {
    // ══ أ. التسليم ═══════════════════════════════════════════════════════════════════════════
    console.log("\n── أ. التسليم بالقاعدة نفسِها وبلا شرط تلغرام ──");
    for (const u of [ADMIN, RECV1, RECV2, OFF, MGR, GONE]) {
      await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,'returned_from_doctor') ON CONFLICT DO NOTHING`, [u]);
    }
    await q(`INSERT INTO staff_telegram_links (user_id, chat_id) VALUES ($1,'7771')`, [ADMIN]);
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, excludeUserId: MGR, text: "مريضٌ أعاده الطبيب — اختبار", linkPath: "/patients/5" });
    same("أ١. المستلِمون: المسؤولُ (مربوط) والاستقبالُ في الفرع (غيرُ مربوط) — لا فرعُ كربلاء ولا الفاعلُ ولا غيرُ النشط ولا غيرُ المختار",
      (await resolveInboxRecipients({ event_type: "returned_from_doctor", branch_id: 1, target_user_ids: null, exclude_user_id: MGR, specialty: null }))
        .map((r) => r.userId).sort(), [ADMIN, RECV1, GONE].sort());
    sent.length = 0;
    same("أ٢. دورةُ التسليم تعالج الصفّ", await deliverInboxOnce(), 1);
    same("أ٣. **الاستقبالُ غيرُ المربوط يجده في صندوقه** بنصّه", (await inboxOf(RECV1)).map((r) => [r.text, r.read_at]), [["مريضٌ أعاده الطبيب — اختبار", null]]);
    same("أ٤. والمسؤولُ المربوط أيضاً", (await inboxOf(ADMIN)).length, 1);
    same("أ٥. ولا شيءَ لفرع كربلاء ولا للفاعل ولا لغير النشط ولا لغير المختار",
      [(await inboxOf(RECV2)).length, (await inboxOf(MGR)).length, (await inboxOf(OFF)).length, (await inboxOf(NOPREF)).length], [0, 0, 0, 0]);
    await dispatchStaffOnce();
    same("أ٦. **وتلغرام أُوقف كلُّه** (قرارُ المالك ٢٠٢٦-١٢-١٠): ولا للمربوط — الصندوقُ وحده", sent.map((x) => x.chatId), []);

    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "القناتان في دورةٍ واحدة", linkPath: null });
    sent.length = 0;
    await runStaffDeliveryOnce();
    same("أ٧. **دورةٌ واحدة تسلّم الصندوقَ** وتلغرامُ موقوف — لا رسالة، والصفُّ «pending» لتلغرام لا يُعاد ولا يُسقط شيئاً",
      [(await inboxOf(RECV1)).some((r) => r.text === "القناتان في دورةٍ واحدة"), sent.map((x) => x.text).includes("القناتان في دورةٍ واحدة"),
       (await q(`SELECT status, inbox_at IS NOT NULL AS ib FROM staff_notification_outbox WHERE text='القناتان في دورةٍ واحدة'`)).map((r) => [r.status, r.ib])],
      [true, false, [["pending", true]]]);
    await q(`DELETE FROM staff_inbox WHERE text='القناتان في دورةٍ واحدة'`);
    await q(`DELETE FROM staff_notification_outbox WHERE text='القناتان في دورةٍ واحدة'`);

    // ══ ب. مرّةً واحدة ══════════════════════════════════════════════════════════════════════
    console.log("\n── ب. مرّةً واحدة ──");
    same("ب١. دورةٌ ثانية لا تجد شيئاً", await deliverInboxOnce(), 0);
    await q(`UPDATE staff_notification_outbox SET inbox_at = NULL`);
    await deliverInboxOnce();
    same("ب٢. **وإعادةُ التسليم نفسِه لا تكرّر الصفّ** (`uq_staff_inbox_outbox_user`)", (await inboxOf(RECV1)).length, 1);

    await q(`CREATE OR REPLACE FUNCTION test_inbox_fail() RETURNS trigger AS $$ BEGIN IF NEW.text = 'صفٌّ يفشل' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await q(`CREATE TRIGGER trg_test_inbox_fail BEFORE INSERT ON staff_inbox FOR EACH ROW EXECUTE FUNCTION test_inbox_fail()`);
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "صفٌّ يفشل", linkPath: null });
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "صفٌّ سليم بعده", linkPath: null });
    await deliverInboxOnce();
    same("ب٣. **صفٌّ يفشل لا يُسقط الدفعة**: السليمُ بعده يُسلَّم، والفاشلُ يبقى بلا ختمٍ للدورة التالية",
      [(await inboxOf(RECV1)).some((r) => r.text === "صفٌّ سليم بعده"),
       (await q(`SELECT text, inbox_at IS NULL AS waiting FROM staff_notification_outbox WHERE text IN ('صفٌّ يفشل','صفٌّ سليم بعده') ORDER BY id`)).map((r) => [r.text, r.waiting])],
      [true, [["صفٌّ يفشل", true], ["صفٌّ سليم بعده", false]]]);
    await q(`DROP TRIGGER trg_test_inbox_fail ON staff_inbox`);
    await q(`DROP FUNCTION test_inbox_fail()`);
    await q(`DELETE FROM staff_notification_outbox WHERE text IN ('صفٌّ يفشل','صفٌّ سليم بعده')`);
    await q(`DELETE FROM staff_inbox WHERE text = 'صفٌّ سليم بعده'`);

    // ══ ج. بلا بوت ══════════════════════════════════════════════════════════════════════════
    console.log("\n── ج. بلا بوتٍ مضبوط ──");
    for (const k of Object.keys(BOT_ENV)) delete process.env[k];
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "بلا بوت", linkPath: null });
    sent.length = 0;
    same("ج١. **الصندوقُ يُسلَّم ولو لم يُضبط تلغرام**", [await deliverInboxOnce(), (await inboxOf(RECV1)).map((r) => r.text).includes("بلا بوت")], [1, true]);
    same("ج٢. ولا رسالةَ تلغرام", [await dispatchStaffOnce(), sent.length], [0, 0]);
    Object.assign(process.env, BOT_ENV);

    // ══ د. النقاط ══════════════════════════════════════════════════════════════════════════
    console.log("\n── د. النقاط لصاحب الصندوق وحده ──");
    const S1 = sess(RECV1, "reception", 1), S2 = sess(RECV2, "reception", 2);
    let g = await http("GET", "/api/inbox", S1);
    same("د١. صاحبُه يرى إشعاريه، الأحدثُ أوّلاً، باسم النوع ورابطِه الداخليّ، وغيرُ المقروء ٢",
      [g.status, g.body.items.map((i: any) => i.text), g.body.items[1].label, g.body.items[1].linkPath, g.body.unread, g.body.hasMore],
      [200, ["بلا بوت", "مريضٌ أعاده الطبيب — اختبار"], "مريض أعاده الطبيب", "/patients/5", 2, false]);
    const firstId = g.body.items[1].id;
    same("د٢. وزميلٌ آخر لا يرى صندوقَه", (await http("GET", "/api/inbox", S2)).body.items.length, 0);
    const steal = await http("POST", `/api/inbox/${firstId}/read`, S2);
    same("د٣. **ولا يعلّم إشعارَ غيره** — لا يتغيّر شيء", [steal.status, steal.body.changed, (await inboxOf(RECV1)).filter((r) => r.read_at).length], [200, false, 0]);
    const mine = await http("POST", `/api/inbox/${firstId}/read`, S1);
    same("د٤. وصاحبُه يعلّمه فينقص غيرُ المقروء", [mine.body.changed, (await http("GET", "/api/inbox", S1)).body.unread], [true, 1]);
    same("د٥. ورقمٌ فاسد ⟵ ٤٠٠", (await http("POST", `/api/inbox/abc/read`, S1)).status, 400);
    same("د٦. وبلا جلسة ⟵ لا يصل", (await http("GET", "/api/inbox", null)).status >= 400, true);
    const all = await http("POST", "/api/inbox/read-all", S1);
    same("د٧. «قراءة الكلّ» لصندوقه وحده", [all.body.marked, (await http("GET", "/api/inbox", S1)).body.unread, (await inboxOf(ADMIN)).filter((r) => !r.read_at).length], [1, 0, 2]);
    //  المالك ٢٠٢٦-١٢-٠١: «رجع يقول كلّ مبلغ يدخل ونحن اتّفقنا أن يقول الفرع» — القاعدةُ كانت في إشعار الهاتف وحده.
    await q(`INSERT INTO staff_inbox (user_id, event_type, text, link_path) VALUES ($1,'payment_received','💰 دفعة 1,000 د.ع من سليمة — الأطراف الصناعية — فرع كربلاء','/patients/9'),
             ($1,'payment_received','دفعةٌ بلا فرع','/patients/9')`, [ADMIN]);
    const gb = (await http("GET", "/api/inbox", sess(ADMIN, "admin", 1, true))).body.items;
    const pay = gb.find((i: any) => i.text.includes("سليمة")), bare = gb.find((i: any) => i.text === "دفعةٌ بلا فرع");
    same("د٨ب. **رأسُ الإشعار داخل التطبيق اسمُ الفرع** وتحته ما حدث بلا « — فرع» المكرَّر (كإشعار الهاتف)، والنصُّ الخامُ واسمُ النوع باقيان — وبلا فرعٍ اسمُ النوع",
      [pay?.title, pay?.body, pay?.text.endsWith("فرع كربلاء"), pay?.label === shared.staffInboxLabel("payment_received"), bare?.title === bare?.label, bare?.body],
      ["فرع كربلاء", "💰 دفعة 1,000 د.ع من سليمة — الأطراف الصناعية", true, true, true, "دفعةٌ بلا فرع"]);
    //  مراجعةُ Codex على #828 (ترحيل ٢١٥): **اسمُ الفرع يُحفظ يوم التسليم** — تغييرُ اسم الفرع أو حذفُه بعدها لا يغيّر رأسَ إشعارٍ محفوظ.
    const b1 = String((await q(`SELECT name FROM branches WHERE id=1`))[0].name);
    await enqueueStaffEvent(null, { event: "returned_from_doctor", branchId: 1, text: "اسمُ الفرع محفوظ", linkPath: null });
    await deliverInboxOnce();
    const keptName = (await q(`SELECT branch_name FROM staff_inbox WHERE user_id=$1 AND text='اسمُ الفرع محفوظ'`, [RECV1]))[0]?.branch_name;
    await q(`UPDATE branches SET name = name || ' (قديم)' WHERE id=1`);
    await q(`INSERT INTO staff_inbox (user_id, event_type, text, branch_name) VALUES ($1,'payment_received','محسومٌ بلا فرع — فرع كربلاء','')`, [RECV1]);
    const gk = (await http("GET", "/api/inbox", S1)).body.items;
    await q(`UPDATE branches SET name=$1 WHERE id=1`, [b1]);
    same("د٨ج. **المحفوظُ يوم التسليم يحكم**: فرعُ `branch_id` يُحفظ مع الصفّ ويبقى رأسَه بعد تغيير اسم الفرع، و`''` المحسومُ لا يُشتقّ من النصّ",
      [keptName, gk.find((i: any) => i.text === "اسمُ الفرع محفوظ")?.title, gk.find((i: any) => i.text.startsWith("محسومٌ"))?.title === shared.staffInboxLabel("payment_received")],
      [b1, (await import("@shared/web_push")).pushBranchTitle(b1), true]);
    await q(`DELETE FROM staff_inbox WHERE text IN ('اسمُ الفرع محفوظ','محسومٌ بلا فرع — فرع كربلاء')`);
    await q(`DELETE FROM staff_notification_outbox WHERE text='اسمُ الفرع محفوظ'`);
    const wp = await import("@shared/web_push");
    same("د٨ج٢. وبلا `branch_id` يُحسم الاسمُ يوم التسليم من « — فرع X» في النصّ (أطولُ مطابق)، وبلا علامةٍ `''`",
      [wp.inboxBranchName("💰 دفعة — فرع كربلاء", null, ["بغداد", "كربلاء"]), wp.inboxBranchName("💰 دفعة", null, ["كربلاء"]), wp.inboxBranchName("نصّ — فرع كربلاء", "بغداد", ["كربلاء"])],
      ["كربلاء", "", "بغداد"]);
    //  وتعبئةُ القديم بالترحيل: من النصّ أطولُ اسمٍ مطابق، وبلا علامةٍ `''`، والإعادةُ لا تغيّر محسوماً.
    await q(`UPDATE staff_inbox SET branch_name = NULL WHERE user_id=$1 AND event_type='payment_received'`, [ADMIN]);
    const mig215 = await import("./migrations/215_staff_inbox_branch_name");
    await pool.query(mig215.sql);
    await q(`UPDATE staff_inbox SET branch_name = 'لا يُكتب فوقه' WHERE user_id=$1 AND text='دفعةٌ بلا فرع'`, [ADMIN]);
    await pool.query(mig215.sql);
    same("د٨د. ترحيلُ ٢١٥ يعبّئ القديمَ من نصّه (أو `''`) ولا يكتب فوق المحسوم",
      (await q(`SELECT text, branch_name FROM staff_inbox WHERE user_id=$1 AND event_type='payment_received' ORDER BY id`, [ADMIN])).map((r) => r.branch_name),
      ["كربلاء", "لا يُكتب فوقه"]);
    //  مراجعةُ Codex على #829 (ترحيل ٢١٦): صفٌّ كتبه خادمٌ قديم أثناء النشر بلا اسم فرع ⟵ تُعبّئه دورةُ التسليم التالية.
    await q(`INSERT INTO staff_inbox (user_id, event_type, text) VALUES ($1, 'payment_received', 'من خادمٍ قديم — فرع كربلاء')`, [ADMIN]);
    await deliverInboxOnce();
    same("د٨هـ. **ما كتبه خادمٌ قديم بلا اسم فرع تُعبّئه دورةُ التسليم**",
      (await q(`SELECT branch_name FROM staff_inbox WHERE text = 'من خادمٍ قديم — فرع كربلاء'`))[0]?.branch_name, "كربلاء");
    await q(`DELETE FROM staff_inbox WHERE text = 'من خادمٍ قديم — فرع كربلاء'`);
    await q(`DELETE FROM staff_inbox WHERE user_id=$1 AND event_type='payment_received'`, [ADMIN]);
    for (let i = 0; i < 35; i++) {
      await q(`INSERT INTO staff_inbox (user_id, event_type, text) VALUES ($1,'returned_from_doctor',$2)`, [RECV2, `رقم ${i}`]);
    }
    g = await http("GET", "/api/inbox", S2);
    const p2 = await http("GET", `/api/inbox?before=${g.body.items[g.body.items.length - 1].id}`, S2);
    same("د٨. الصفحاتُ: ثلاثون ثمّ خمسةٌ بلا مزيد، بلا تكرار",
      [g.body.items.length, g.body.hasMore, g.body.items[0].text, p2.body.items.length, p2.body.hasMore, p2.body.items[4].text, g.body.unread],
      [30, true, "رقم 34", 5, false, "رقم 0", 35]);

    // ══ هـ. تسعون يوماً ═══════════════════════════════════════════════════════════════════
    console.log("\n── هـ. تسعون يوماً ──");
    await q(`INSERT INTO staff_inbox (user_id, event_type, text, created_at) VALUES ($1,'returned_from_doctor','قديم جداً', now() - interval '91 days'),
                                                                               ($1,'returned_from_doctor','قبل ٨٩ يوماً', now() - interval '89 days')`, [NOPREF]);
    g = await http("GET", "/api/inbox", sess(NOPREF, "reception", 1));
    same("هـ١. ما تجاوز التسعين لا يُقرأ ولا يُعدّ ولو لم يُمحَ بعد", [g.body.items.map((i: any) => i.text), g.body.unread], [["قبل ٨٩ يوماً"], 1]);
    const purged = await purgeExpiredInbox();
    same("هـ٢. والمحوُ يأخذه وحده", [purged >= 1, (await inboxOf(NOPREF)).map((r) => r.text)], [true, ["قبل ٨٩ يوماً"]]);

    // ══ و. الملخّصات ═══════════════════════════════════════════════════════════════════════
    console.log("\n── و. الملخّصاتُ المجدولة ──");
    await q(`DELETE FROM staff_telegram_links WHERE user_id=$1`, [ADMIN]);
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,'evening_summary') ON CONFLICT DO NOTHING`, [ADMIN]);
    await q(`DELETE FROM staff_notification_outbox`);
    await buildEveningSummaries();
    const ev = await q(`SELECT target_user_ids FROM staff_notification_outbox WHERE event_type='evening_summary'`);
    same("و١. **الملخّصُ المسائيّ يصل المسؤولَ غيرَ المربوط** — في صندوقه", ev.map((r) => r.target_user_ids), [[ADMIN]]);
    await deliverInboxOnce();
    same("   ويظهر في صندوقه", (await q(`SELECT count(*)::int n FROM staff_inbox WHERE user_id=$1 AND event_type='evening_summary'`, [ADMIN]))[0].n, 1);

    // ══ ز. الترحيل ══════════════════════════════════════════════════════════════════════════
    console.log("\n── ز. الترحيلُ لا يُغرق الصناديق ──");
    await q(`DELETE FROM staff_notification_outbox`);
    await q(`INSERT INTO staff_notification_outbox (event_type, branch_id, text, created_at) VALUES ('returned_from_doctor', 1, 'قبل ساعتين', now() - interval '2 hours'),
                                                                                                   ('returned_from_doctor', 1, 'قبل دقيقة', now() - interval '1 minute')`);
    await pool.query(mig.sql);
    same("ز١. إعادةُ الترحيل: الأقدمُ من ساعة يُختم تاريخاً والأحدثُ يبقى للتسليم",
      (await q(`SELECT text, inbox_at IS NOT NULL AS done FROM staff_notification_outbox ORDER BY id`)).map((r) => [r.text, r.done]),
      [["قبل ساعتين", true], ["قبل دقيقة", false]]);

    // ══ ح. قواعدُ خالصة ════════════════════════════════════════════════════════════════════
    console.log("\n── ح. قواعدُ خالصة ──");
    same("ح١. الرابطُ: الداخليُّ وحده",
      ["/patients/1", "//evil.com", "https://x.com", "javascript:alert(1)", "/\\evil", " /physio/plans?tab=due ", null].map(shared.safeInboxLink),
      ["/patients/1", null, null, null, null, "/physio/plans?tab=due", null]);
    const it = (id: number, read = false) => ({ id, eventType: "x", label: "x", text: "", linkPath: null, createdAt: "", readAt: read ? "t" : null });
    same("ح١ب. العنوانُ ما قبل « — » من اسم النوع", [shared.staffInboxLabel("payment_received").includes(" — "), shared.staffInboxLabel("returned_from_doctor"), shared.staffInboxLabel("nope")],
      [false, "مريض أعاده الطبيب", "تنبيه"]);
    same("ح٢. أوّلُ تحميلٍ لا يُعلن شيئاً", shared.freshInboxItems([it(9), it(8)], null).length, 0);
    same("ح٣. والجديدُ غيرُ المقروء فوق ما رآه وحده، مرتّباً", shared.freshInboxItems([it(9), it(8, true), it(7), it(5)], 6).map((i) => i.id), [7, 9]);

    // ══ ط. حذفُ الحساب ═════════════════════════════════════════════════════════════════════
    console.log("\n── ط. حذفُ الحساب ──");
    same("ط١. لحساب «GONE» صفٌّ في صندوقه", (await inboxOf(GONE)).length > 0, true);
    await q(`DELETE FROM staff_notification_prefs WHERE user_id=$1`, [GONE]);
    await q(`DELETE FROM system_users WHERE id=$1`, [GONE]);
    same("ط٢. **وحذفُه يأخذ صندوقَه** بلا خطأ", (await inboxOf(GONE)).length, 0);

    // ══ ي. الإشارة ══════════════════════════════════════════════════════════════════════════
    console.log("\n── ي. التعليمُ لا يحرّك شاشاتِ الجميع ──");
    same("ي١. «قرأتُه» و«قراءة الكلّ» مستثناتان، وكتابةٌ أخرى تُشار",
      [isBroadcastWrite("POST", "/api/inbox/12/read"), isBroadcastWrite("POST", "/api/inbox/read-all"), isBroadcastWrite("POST", "/api/inbox/12/delete")],
      [false, false, true]);

    // ══ ك. الإعلانُ على الجهاز (الفحصُ الشامل ٢٠٢٦-١٢-٠١) ══════════════════════════════════
    console.log("\n── ك. الإعلانُ مرّةً بمفتاحٍ واحد، والتبويبُ المخفيّ لا يأخذه ──");
    const { claimAnnouncement } = await import("../client/src/lib/inbox_announce");
    //  تخزينٌ وهميّ في الذاكرة بشكل localStorage — والمفاتيحُ بترتيب إدخالها كالمتصفّح.
    const fakeStore = (init: Record<string, string> = {}) => {
      const m = new Map<string, string>(Object.entries(init));
      return {
        m,
        getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
        setItem: (k: string, v: string) => { m.set(k, String(v)); },
        removeItem: (k: string) => { m.delete(k); },
        key: (i: number) => [...m.keys()][i] ?? null,
        get length() { return m.size; },
      };
    };
    const st1 = fakeStore();
    same("ك١. أوّلُ مطالبةٍ تُعلن والثانيةُ للإشعار نفسِه لا تُعلن",
      [claimAnnouncement(42, st1), claimAnnouncement(42, st1), claimAnnouncement(43, st1)], [true, false, true]);
    same("ك٢. **مفتاحٌ واحد** «inbox-announced» لا مفتاحٌ لكلّ إشعار", [...st1.m.keys()], ["inbox-announced"]);
    const st2 = fakeStore();
    for (let i = 1; i <= 250; i++) claimAnnouncement(i, st2);
    const kept = JSON.parse(st2.getItem("inbox-announced") || "[]") as number[];
    same("ك٣. بعد ٢٥٠ إشعاراً يبقى آخرُ ٢٠٠ وحدها والمفتاحُ واحد",
      [kept.length, kept[0], kept[kept.length - 1], st2.length], [200, 51, 250, 1]);
    const st3 = fakeStore({ "inbox-announced:7": "1", "inbox-announced:9": "1", "theme": "dark" });
    same("ك٤. المفاتيحُ القديمة تُمحى وتُحترم: ٧ و٩ أُعلنا قبلُ، و١٠ جديد",
      [claimAnnouncement(10, st3), claimAnnouncement(7, st3), claimAnnouncement(9, st3), [...st3.m.keys()].sort(),
       JSON.parse(st3.getItem("inbox-announced") || "[]")],
      [true, false, false, ["inbox-announced", "theme"], [7, 9, 10]]);
    const boom = () => { throw new Error("SecurityError"); };
    const broken = { getItem: boom, setItem: boom, removeItem: boom, key: boom, get length(): number { throw new Error("SecurityError"); } };
    same("ك٥. التخزينُ الذي يرمي خطأً ⟵ يُعلن (لا يُكتم إشعار)", [claimAnnouncement(1, broken as any), claimAnnouncement(1, broken as any)], [true, true]);
    const { readFileSync } = await import("fs");
    const bell = readFileSync(new URL("../client/src/components/InboxBell.tsx", import.meta.url), "utf8");
    same("ك٦. «InboxBell»: المخفيُّ يُبقي الجديدَ معلَّقاً ويُعلنه عند الظهور، ولا مفتاحَ لكلّ إشعار بعد اليوم",
      [/visibilityState\s*===\s*"hidden"\)\s*\{\s*pending\.current\s*=\s*fresh;\s*return;/.test(bell),
       /addEventListener\("visibilitychange"/.test(bell),
       /\[\s*\.\.\.pending\.current\s*,/.test(bell),
       /from "@\/lib\/inbox_announce"/.test(bell),
       bell.includes("inbox-announced:")],
      [true, true, true, true, false]);
  } finally {
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1)`, [USERS]);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص الإشعارات داخل التطبيق نجحت" : `❌ ${failures} فشل`}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((err) => { console.error(err); process.exit(1); });
