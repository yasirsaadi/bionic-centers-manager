// تلغرامُ المرضى **متقاعد** (§4.jm — قرارُ المالك ٢٠٢٦-١٢-٠٩) — حيّاً على Postgres وعلى النقاط الحقيقية، ومتغيّراتُ البوت
// **مضبوطةٌ في البيئة** كما هي على Render: فالتقاعدُ في الشيفرة لا في غياب الإعداد.
// قاعدة محلّية: `npm run test:patient-telegram`.  `fetch` جاسوسٌ: أيُّ نداءٍ لتلغرام أو Meta يُعدّ ولا يخرج.
//
// أ. لا رمزَ ربطٍ يُصدر (٤١٠)، ولا تذكرة تُكتب.
// ب. الـwebhook يردّ ٢٠٠ بلا قراءة: تذكرةٌ صالحة قديمة لا تُصرف، ولا جهةَ، ولا ردَّ على `/start` و`/id` و`/card`.
// ج. جهةُ تلغرامٍ نشِطة تاريخية: حدثُ تصنيعٍ يُستحقّ لواتساب وحده، والدورةُ لا تنادي تلغرام، وصفُّ تلغرامٍ قديمٌ معلَّق يبقى كما هو.
// د. **السجلُّ لا يُمسّ**: الجهةُ نشِطة ومقروءة، والصفُّ القديم باقٍ.
// هـ. الإعدادُ `null` والـwebhook لا يُسجَّل ولو كانت المتغيّراتُ في البيئة — وبوتُ الإدارة وبوتُ الموظّفين مستقلّان.

import express from "express";
import { createServer } from "http";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { pool, db } from "../db";
import { registerRoutes } from "../routes";
import { dispatchOnce } from "../patient_notifications/dispatcher";
import { enqueueForActiveContacts } from "../patient_notifications/outbox";
import { createLinkToken } from "../patient_contacts/store";
import { patientBotConfig, patientBotStatusLine, PATIENT_TELEGRAM_RETIRED } from "./config";
import { ensurePatientWebhook } from "./webhook";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const SECRET = "test-webhook-secret-value-0001";
process.env.PATIENT_TELEGRAM_BOT_TOKEN = "1234567:TEST-BOT-TOKEN-DO-NOT-USE";
process.env.PATIENT_TELEGRAM_BOT_USERNAME = "bionic_patient_test_bot";
process.env.PATIENT_TELEGRAM_WEBHOOK_SECRET = SECRET;
for (const k of Object.keys(process.env)) if (k.startsWith("PATIENT_WHATSAPP_")) delete process.env[k];

process.env.RENDER_EXTERNAL_URL = "https://bionic.example.com";
const outbound: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  const href = String(url);
  if (href.startsWith("https://api.telegram.org/") || href.startsWith("https://graph.facebook.com/")) {
    outbound.push(href.replace(/bot[^/]+/, "bot<token>"));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }
  return realFetch(url, init);
}) as any;

const PORT = 6898;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-تلغرام-المرضى-٢";
const RECV = 9961, NOVIEW = 9962;
const S = {
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال",
    permissions: { canViewPatients: true } },
  noview: { userId: NOVIEW, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال٢",
    permissions: {} },
};
const FROM = 55501234567;

async function q<T = any>(t: string, p: any[] = []): Promise<T[]> {
  return (await pool.query(t, p)).rows as T[];
}
async function http(method: string, path: string, session: any, body?: any, headers: Record<string, string> = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(session ? { "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const hook = (text: string, withSecret = true) => http("POST", "/api/integrations/telegram/patient/webhook", null, {
  update_id: 1, message: { message_id: 1, from: { id: FROM, is_bot: false, first_name: "م" }, chat: { id: FROM, type: "private" }, date: 1, text },
}, withSecret ? { "x-telegram-bot-api-secret-token": SECRET } : {});

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  await q(`DELETE FROM patient_link_tokens WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_notification_deliveries WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_contacts WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_events WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
}
async function mkPatient(name: string) {
  const [p] = await q<{ id: number; patient_code: string }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, is_amputee, total_cost, patient_classification)
     VALUES ($1,'07701234567',$2,'40','170','70','x',1,true,0,'new') RETURNING id, patient_code`, [`${MARK} ${name}`, MARK]);
  return p;
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'فرع ١') ON CONFLICT DO NOTHING`);
  for (const [id, u] of [[RECV, "tg2_recv"], [NOVIEW, "tg2_noview"]] as const) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active)
             VALUES ($1,$2,'x','استقبال','reception',1,'[1]'::jsonb,true) ON CONFLICT (id) DO UPDATE SET is_active=true`, [id, u]);
  }
  await q(`UPDATE system_users SET can_view_patients = (id = $1) WHERE id = ANY($2)`, [RECV, [RECV, NOVIEW]]);
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) =>
    (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") ? app : realUse(...(args as [any]));
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    const p = await mkPatient("أ");
    //  ما كان قبل التقاعد: جهةُ تلغرامٍ نشِطة وجهةُ واتساب، وتذكرةُ ربطٍ معلَّقة صالحة، وصفُّ تلغرامٍ معلَّق.
    const [tgc] = await q(`INSERT INTO patient_contacts (patient_id, channel, relation, external_id, linked_at)
                           VALUES ($1,'telegram','self',$2,NOW()) RETURNING id`, [p.id, String(FROM)]);
    const [wa] = await q(`INSERT INTO patient_contacts (patient_id, channel, relation, external_id, linked_at)
                          VALUES ($1,'whatsapp','self','9647701234567',NOW()) RETURNING id`, [p.id]);
    const [oldRow] = await q(`INSERT INTO patient_notification_deliveries (patient_id, patient_contact_id, channel, notification_type, payload)
             VALUES ($1,$2,'telegram','registration.welcome',$3::jsonb) RETURNING id`, [p.id, tgc.id, JSON.stringify({ patientCode: p.patient_code })]);
    const p2 = await mkPatient("ب");
    const { rawToken } = await createLinkToken({ patientId: p2.id, channel: "telegram", relation: "self", createdByUserId: RECV });

    console.log("\n── أ. لا رمزَ ربط ──");
    const issue = await http("POST", `/api/patients/${p.id}/communication/link-tokens`, S.recv, { channel: "telegram", relation: "self" });
    same("أ١. **رمزُ تلغرام ⟵ ٤١٠ برمز التقاعد**", [issue.status, issue.body?.code], [410, "patient_telegram_retired"]);
    same("أ٢. ولا تذكرةَ كُتبت", (await q(`SELECT count(*)::int n FROM patient_link_tokens WHERE patient_id=$1`, [p.id]))[0].n, 0);

    console.log("\n── ب. الـwebhook ──");
    outbound.length = 0;
    const st = await hook(`/start ${rawToken}`);
    same("ب١. **«ابدأ» بتذكرةٍ صالحةٍ قديمة ⟵ ٢٠٠ ولا ربط**",
      [st.status, (await q(`SELECT count(*)::int n FROM patient_contacts WHERE patient_id=$1`, [p2.id]))[0].n], [200, 0]);
    same("ب٢. والتذكرةُ لم تُصرف",
      (await q(`SELECT consumed_at IS NULL AS open FROM patient_link_tokens WHERE patient_id=$1`, [p2.id])).map((r) => r.open), [true]);
    same("ب٣. `/id` و`/card` وبلا سرّ ⟵ ٢٠٠",
      [(await hook("/id")).status, (await hook("/card")).status, (await hook("/start x", false)).status], [200, 200, 200]);
    same("ب٤. **ولا ردَّ واحداً خرج إلى تلغرام**", outbound, []);

    console.log("\n── ج. الصادر ──");
    const [ev] = await q(`INSERT INTO patient_events (patient_id, branch_id, event_type, payload) VALUES ($1,1,'manufacturing.ready_for_delivery',$2::jsonb) RETURNING id`,
      [p.id, JSON.stringify({ stage: "ready_for_fitting", serviceType: "prosthetic" })]);
    await db.transaction(async (tx) => {
      await enqueueForActiveContacts(tx as any, { patientId: p.id, patientEventId: Number(ev.id),
        notificationType: "manufacturing.ready_for_delivery", payload: { stage: "ready_for_fitting", serviceType: "prosthetic" } });
    });
    same("ج١. **حدثُ تصنيعٍ لمريضٍ مربوطٍ بتلغرام ⟵ صفُّ واتساب وحده**",
      (await q(`SELECT channel FROM patient_notification_deliveries WHERE patient_event_id=$1`, [ev.id])).map((r) => r.channel), ["whatsapp"]);
    outbound.length = 0;
    await Promise.all([dispatchOnce(), dispatchOnce()]);
    same("ج٢. **والدورةُ لا تنادي تلغرام ولا Meta** (واتساب غيرُ مفعّل)", outbound, []);
    same("ج٣. **وصفُّ تلغرام القديم المعلَّق كما هو** — `pending` بلا محاولة، لا يُحذف ولا يُرسَل",
      (await q(`SELECT status, attempt_count FROM patient_notification_deliveries WHERE id=$1`, [oldRow.id])).map((r) => [r.status, r.attempt_count]),
      [["pending", 0]]);

    console.log("\n── د. السجلُّ لا يُمسّ ──");
    same("د١. **جهةُ تلغرام باقيةٌ نشِطة** (لا سحبَ ولا حذف)",
      (await q(`SELECT revoked_at IS NULL AS active FROM patient_contacts WHERE id=$1`, [tgc.id])).map((r) => r.active), [true]);
    const status = await http("GET", `/api/patients/${p.id}/communication`, S.recv);
    same("د٢. وتُقرأ تاريخاً في حالة التواصل",
      (status.body?.activeContacts ?? []).map((c: any) => c.channel).sort(), ["telegram", "whatsapp"]);
    same("د٣. وجهةُ واتساب كما هي", (await q(`SELECT revoked_at IS NULL AS a FROM patient_contacts WHERE id=$1`, [wa.id]))[0].a, true);

    console.log("\n── هـ. الإعدادُ والاستقلال ──");
    same("هـ١. **متقاعدٌ في الشيفرة** والإعدادُ `null` ولو كانت المتغيّراتُ الثلاثةُ في البيئة",
      [PATIENT_TELEGRAM_RETIRED, patientBotConfig(), Boolean(process.env.PATIENT_TELEGRAM_BOT_TOKEN)], [true, null, true]);
    check(/retired/.test(patientBotStatusLine()), "هـ٢. وسطرُ الإقلاع يقول «retired»", patientBotStatusLine());
    outbound.length = 0;
    same("هـ٣. **ولا webhook يُسجَّل** عند الإقلاع", [await ensurePatientWebhook(), outbound], ["skipped", []]);
    const routesSrc = readFileSync(join(import.meta.dirname, "..", "routes.ts"), "utf8");
    check(existsSync(join(import.meta.dirname, "..", "notifications", "telegram.ts")) && /notifyNewPatient/.test(routesSrc),
      "هـ٤. **بوتُ الإدارة (تنبيهُ المالك بمريضٍ جديد) مستقلٌّ وباقٍ**");
    check(existsSync(join(import.meta.dirname, "..", "staff_telegram", "dispatcher.ts")),
      "هـ٥. **وبوتُ الموظّفين مستقلٌّ وباقٍ** (لا يقرأ إعدادَ بوت المرضى)");
  } finally {
    await cleanup();
    await q(`UPDATE audit_log SET user_id = NULL WHERE user_id = ANY($1)`, [[RECV, NOVIEW]]);
    await q(`DELETE FROM system_users WHERE id = ANY($1)`, [[RECV, NOVIEW]]).catch(() => {});
    httpServer.close();
    globalThis.fetch = realFetch;
  }
  console.log(`\n${failures === 0 ? "✅ كل الاختبارات نجحت" : `❌ ${failures} فشل`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(async (e) => {
  console.error(e);
  try { globalThis.fetch = realFetch; await cleanup(); await pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
