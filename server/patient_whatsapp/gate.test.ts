// بوّابةُ تفعيل واتساب المرضى (§4.jm) — حيّاً على Postgres وعلى النقاط الحقيقية، **بلا نداءٍ واحد يخرج إلى Meta**.
// قاعدة محلّية: `npm run test:whatsapp-gate`. البياناتُ وهمية كلُّها (اسمٌ بعلامة، وأرقامٌ مخترعة)، والتوكنُ نصٌّ لا يعمل.
//
// أ. الإعدادُ كاملاً بلا مفتاحٍ ولا تجربة ⟵ لا حجزَ ولا نداء، والصفُّ `pending` بـ٠ محاولات، و«لم يُفعّل».
// ب. المفتاحُ وحده بلا تجربة ⟵ كذلك.
// ج. التجربة: للمسؤول وحده، ورقمُها من البيئة لا من الطلب، وتُردّ إن طابق رقمَ مريض، وتصل رقمَ المالك بنصٍّ تجريبيّ، ويُختم وقتُها.
// د. التجربةُ بلا مفتاح ⟵ لا إرسالَ لمريض.
// هـ. الثلاثةُ مجتمعة ⟵ يُرسَل الصفُّ نفسُه، و«مفعّل».

import express from "express";
import { createServer } from "http";
import { pool } from "../db";
import { registerRoutes } from "../routes";
import { dispatchOnce } from "../patient_notifications/dispatcher";
import { PATIENT_WHATSAPP_ENV } from "./config";
import { resetWhatsappTestCooldownForTests, WHATSAPP_GATE_ENV, WHATSAPP_TEST_OK_SETTING } from "./gate";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}

let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}

for (const k of Object.keys(process.env)) if (k.startsWith("PATIENT_WHATSAPP_")) delete process.env[k];
process.env[PATIENT_WHATSAPP_ENV.accessToken] = "TEST-WA-TOKEN-DOES-NOT-WORK";
process.env[PATIENT_WHATSAPP_ENV.phoneNumberId] = "100000000000001";
process.env[PATIENT_WHATSAPP_ENV.welcomeTemplate] = "bionic_patient_welcome";
process.env[PATIENT_WHATSAPP_ENV.updateTemplate] = "bionic_patient_update";

const graph: { to: string; template: string; params: string[] }[] = [];
let telegramCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  const href = String(url);
  if (href.includes("graph.facebook.com")) {
    const body = JSON.parse(String(init?.body ?? "{}"));
    graph.push({ to: String(body.to), template: String(body.template?.name),
      params: (body.template?.components?.[0]?.parameters ?? []).map((p: any) => String(p.text)) });
    return new Response(JSON.stringify({ messages: [{ id: "wamid.FAKE" }] }), { status: 200 });
  }
  if (href.startsWith("https://api.telegram.org/")) { telegramCalls++; return new Response("{\"ok\":true}", { status: 200 }); }
  return realFetch(url, init);
}) as any;

const PORT = 6971, BASE = `http://127.0.0.1:${PORT}`, MARK = "اختبار-بوابة-واتساب";
const ADMIN = 9981, RECV = 9982;
const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: 1, accessibleBranches: [1], displayName: "المسؤول", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال", permissions: { canViewPatients: true } },
};
//  أرقامٌ وهمية: المريضُ ورقمُ «المالك» في التجربة.
const PATIENT_PHONE = "07709990001", PATIENT_WA = "9647709990001";
const OWNER_TEST = "07809990002", OWNER_WA = "9647809990002";

const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(session ? { "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null; try { json = await res.json(); } catch { /* */ }
  return { status: res.status, body: json };
}
async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  await q(`DELETE FROM patient_notification_deliveries WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_contacts WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
  await q(`DELETE FROM system_settings WHERE setting_key = $1`, [WHATSAPP_TEST_OK_SETTING]);
}
const rowState = async (id: number) => (await q(`SELECT status, attempt_count FROM patient_notification_deliveries WHERE id=$1`, [id])).map((r) => [r.status, r.attempt_count])[0];

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'فرع ١') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_view_patients)
           VALUES ($1,'wa_gate_recv','x','استقبال','reception',1,'[1]'::jsonb,true,true),
                  ($2,'wa_gate_admin','x','المسؤول','admin',NULL,'[]'::jsonb,true,false) ON CONFLICT (id) DO UPDATE SET is_active=true`, [RECV, ADMIN]);
  await cleanup();
  const app = express(); app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) =>
    (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") ? app : realUse(...(args as [any]));
  const srv = createServer(app);
  await registerRoutes(srv, app);
  srv.listen(PORT);
  await new Promise((r) => srv.once("listening", r));

  try {
    //  مريضٌ وهميّ موافق (الرايةُ مرفوعة) بجهة واتساب وترحيبٍ معلَّق — كما يكتبه التسجيل.
    const [p] = await q(`INSERT INTO patients (name, phone, phone_e164, referral_source, age, medical_condition, branch_id, is_physiotherapy, whatsapp_notifications_enabled)
      VALUES ($1,$2,'+9647709990001',$3,'40','x',1,true,true) RETURNING id, patient_code`, [`${MARK} مريض`, PATIENT_PHONE, MARK]);
    const [c] = await q(`INSERT INTO patient_contacts (patient_id, channel, relation, external_id, linked_at) VALUES ($1,'whatsapp','self',$2,NOW()) RETURNING id`, [p.id, PATIENT_WA]);
    const [row] = await q(`INSERT INTO patient_notification_deliveries (patient_id, patient_contact_id, channel, notification_type, payload)
      VALUES ($1,$2,'whatsapp','registration.welcome',$3::jsonb) RETURNING id`, [p.id, c.id, JSON.stringify({ patientCode: p.patient_code })]);

    console.log("\n── أ. الإعدادُ وحده لا يكفي ──");
    await dispatchOnce();
    same("أ١. **لا نداءَ لـ Meta** والإعدادُ كاملٌ واسما القالبين مضبوطان", graph.length, 0);
    same("أ٢. والصفُّ `pending` بـ٠ محاولات", await rowState(row.id), ["pending", 0]);
    same("أ٣. و«لم يُفعّل» لكلّ موظّف", (await http("GET", "/api/patient-whatsapp/live", S.recv)).body, { live: false });
    const st = await http("GET", "/api/admin/patient-whatsapp/status", S.admin);
    same("أ٤. حالةُ المسؤول: مُعدّ، والقالبان بالاسمين المرسَلين، ولا تجربةَ ولا مفتاح",
      [st.status, st.body?.live, st.body?.configured, st.body?.templates, st.body?.testOkAt, st.body?.switchOn],
      [200, false, true, { welcome: { configured: true, matchesExpected: true }, update: { configured: true, matchesExpected: true } }, null, false]);
    same("أ٥. والحالةُ للمسؤول وحده", (await http("GET", "/api/admin/patient-whatsapp/status", S.recv)).status, 403);
    same("أ٦. **ولا سرَّ في الردّ**", /TEST-WA-TOKEN|100000000000001/.test(JSON.stringify(st.body)), false);

    console.log("\n── ب. المفتاحُ وحده ──");
    process.env[WHATSAPP_GATE_ENV.sendingEnabled] = "true";
    await dispatchOnce();
    same("ب١. **المفتاحُ بلا تجربةٍ ناجحة ⟵ لا نداء**", [graph.length, await rowState(row.id)], [0, ["pending", 0]]);
    delete process.env[WHATSAPP_GATE_ENV.sendingEnabled];

    console.log("\n── ج. التجربة ──");
    same("ج١. **غيرُ المسؤول ⟵ ٤٠٣**", (await http("POST", "/api/admin/patient-whatsapp/test-send", S.recv, { kind: "welcome" })).status, 403);
    const noRec = await http("POST", "/api/admin/patient-whatsapp/test-send", S.admin, { kind: "welcome" });
    same("ج٢. بلا رقم تجربة ⟵ ٤٠٩ ولا نداء", [noRec.status, noRec.body?.code, graph.length], [409, "no_test_recipient", 0]);
    process.env[WHATSAPP_GATE_ENV.testRecipient] = PATIENT_PHONE;
    const toPatient = await http("POST", "/api/admin/patient-whatsapp/test-send", S.admin, { kind: "welcome" });
    same("ج٣. **رقمُ التجربة رقمُ مريض ⟵ ٤٠٩ ولا نداء**", [toPatient.status, toPatient.body?.code, graph.length], [409, "recipient_is_patient", 0]);
    process.env[WHATSAPP_GATE_ENV.testRecipient] = OWNER_TEST;
    const tooMuch = await http("POST", "/api/admin/patient-whatsapp/test-send", S.admin, { kind: "welcome", to: PATIENT_PHONE });
    same("ج٤. **والوجهةُ من البيئة لا من الطلب** — `to` في الجسم يُتجاهل، والتجربةُ لرقم المالك وحده",
      [tooMuch.status, graph.map((g) => g.to)], [200, [OWNER_WA]]);
    same("ج٥. بقالب الترحيب ونصٍّ تجريبيّ لا رمزَ مريضٍ فيه", [graph[0]?.template, graph[0]?.params], ["bionic_patient_welcome", ["TEST-0000"]]);
    same("ج٦. ووقتُ النجاح مختوم", (await q(`SELECT count(*)::int n FROM system_settings WHERE setting_key=$1`, [WHATSAPP_TEST_OK_SETTING]))[0].n, 1);
    same("ج٧. وسطرُ تدقيقٍ بلا رقم", (await q(`SELECT action, new_values FROM audit_log WHERE entity_type='patient_whatsapp' AND user_id=$1 ORDER BY id DESC LIMIT 1`, [ADMIN]))
      .map((a) => [a.action, /9647/.test(String(a.new_values))]), [["test_send_ok", false]]);
    same("ج٨. وتجربةٌ ثانية فوراً ⟵ ٤٢٩", (await http("POST", "/api/admin/patient-whatsapp/test-send", S.admin, { kind: "update" })).status, 429);
    same("ج٩. **وصفُّ المريض لم يُمسّ أثناء التجربة**", await rowState(row.id), ["pending", 0]);

    console.log("\n── د. التجربةُ بلا مفتاح ──");
    graph.length = 0;
    await dispatchOnce();
    same("د١. **تجربةٌ ناجحة بلا مفتاح المالك ⟵ لا إرسالَ لمريض**", [graph.length, await rowState(row.id)], [0, ["pending", 0]]);
    same("د٢. و«لم يُفعّل» ما زال", (await http("GET", "/api/patient-whatsapp/live", S.recv)).body, { live: false });

    console.log("\n── هـ. الثلاثةُ مجتمعة ──");
    process.env[WHATSAPP_GATE_ENV.sendingEnabled] = "true";
    same("هـ١. «مفعّل»", (await http("GET", "/api/patient-whatsapp/live", S.recv)).body, { live: true });
    await dispatchOnce();
    same("هـ٢. **الصفُّ نفسُه يُرسَل** إلى رقم المريض الوهميّ بقالب الترحيب", [graph.map((g) => [g.to, g.template]), (await rowState(row.id))?.[0]],
      [[[PATIENT_WA, "bionic_patient_welcome"]], "sent"]);
    same("هـ٣. ولا نداءَ لتلغرام في الحزمة كلّها", telegramCalls, 0);
  } finally {
    delete process.env[WHATSAPP_GATE_ENV.sendingEnabled];
    delete process.env[WHATSAPP_GATE_ENV.testRecipient];
    resetWhatsappTestCooldownForTests();
    await cleanup();
    await q(`DELETE FROM audit_log WHERE entity_type='patient_whatsapp' AND user_id = ANY($1)`, [[ADMIN, RECV]]);
    await q(`UPDATE audit_log SET user_id = NULL WHERE user_id = ANY($1)`, [[ADMIN, RECV]]);
    await q(`DELETE FROM system_users WHERE id = ANY($1)`, [[ADMIN, RECV]]).catch(() => {});
    srv.close();
    globalThis.fetch = realFetch;
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص بوّابة واتساب نجحت" : `❌ ${failures} فشل`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
