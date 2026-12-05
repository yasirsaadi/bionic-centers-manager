// رسالةُ المالك الجماعية للمرضى وزينةُ المواسم (§4.il — ترحيل ٢٣٠). حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية (نسخةٌ من القالب): `npm run test:patient-broadcast`.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { setPushSenderForTest } from "./web_push/push";
import { christmasSeason, seasonalModeOf, seasonalThemeFor } from "@shared/seasonal_decor";
import { parseBroadcastText, BROADCAST_TEXT_MAX } from "@shared/patient_broadcast";
import { baghdadTodayYmd } from "@shared/visit_date";
import * as migration230 from "./migrations/230_patient_broadcasts";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) { console.error("Refusing to run: LOCAL TEST database only."); process.exit(1); }
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6981, BASE = `http://127.0.0.1:${PORT}`;
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
const ADMIN = 9851, RECV = 9852, EXP = 9853;
const S = {
  admin: { userId: ADMIN, role: "admin", roles: ["admin"], isAdmin: true, branchId: 1, accessibleBranches: [1], displayName: "المسؤول", permissions: {} },
  recv: { userId: RECV, role: "branch_manager", roles: ["branch_manager"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "مدير", permissions: { canViewPatients: true } },
};
interface Res { status: number; body: any; headers: Headers }
async function http(method: string, path: string, opts: { session?: any; cookie?: string | null; body?: any } = {}): Promise<Res> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.session) headers["x-test-session-b64"] = Buffer.from(JSON.stringify(opts.session), "utf8").toString("base64");
  if (opts.cookie) headers.cookie = opts.cookie;
  const res = await fetch(BASE + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const raw = await res.text();
  let body: any = null; try { body = JSON.parse(raw); } catch { /* فارغ */ }
  return { status: res.status, body, headers: res.headers };
}
const cookieOf = (r: Res): string | null => { const m = /bc_portal=([^;]*)/.exec(r.headers.get("set-cookie") ?? ""); return m && m[1] ? `bc_portal=${m[1]}` : null; };
const pushes: { endpoint: string; payload: any }[] = [];
setPushSenderForTest(async (t, payload) => { pushes.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });

async function patient(name: string, phone: string, eligible: boolean): Promise<number> {
  const { normalizePhone } = await import("@shared/phone");
  const n = normalizePhone(phone);
  const id = (await q(`INSERT INTO patients (name, phone, phone_e164, address, age, height, weight, medical_condition, referral_source, patient_classification, branch_id, total_cost, is_amputee)
    VALUES ($1,$2,$3,'عنوان','30','170','70','x','اختبار-الرسائل','new',1,0,true) RETURNING id`, [name, phone, n.ok ? n.e164 : null]))[0].id;
  if (eligible) await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, status, current_stage, purpose) VALUES ($1,1,$2,'prosthetic','active','mold','initial_build')`, [id, EXP]);
  return id;
}

async function main() {
  console.log("\n── أ. القواعدُ الخالصة ──");
  same("أ١. موسمُ الكريسمس: ١ كانون الأول إلى ٧ كانون الثاني شاملاً", ["2026-11-30", "2026-12-01", "2026-12-31", "2027-01-07", "2027-01-08", "2026-06-01", "x"].map(christmasSeason),
    [false, true, true, true, false, false, false]);
  same("أ٢. المفتاح: المطفأةُ لا شيء، والدائمةُ كريسمس، والتلقائيةُ بالموسم، وغيرُ المعروف تلقائيّ",
    [seasonalThemeFor("off", "2026-12-25"), seasonalThemeFor("on", "2026-06-01"), seasonalThemeFor("auto", "2026-12-25"), seasonalThemeFor("auto", "2026-06-01"), seasonalModeOf("bogus"), seasonalModeOf(null)],
    [null, "christmas", "christmas", null, "auto", "auto"]);
  same("أ٣. نصُّ الرسالة: الفارغُ والطويلُ يُردّان، والأطرافُ تُشذَّب", [typeof parseBroadcastText("  "), typeof parseBroadcastText("x".repeat(BROADCAST_TEXT_MAX + 1)), parseBroadcastText("  مرحباً \r\n بكم ")],
    ["string", "string", { text: "مرحباً \n بكم" }]);

  //  الترحيلُ نفسُه مرّتين — يُعاد بلا أثر (قالبُ الاختبار قبله).
  await q(migration230.sql); await q(migration230.sql);
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  for (const [id, role] of [[ADMIN, "admin"], [RECV, "branch_manager"], [EXP, "prosthetics_expert"]] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1,$2,'x',$3,$4,1,'[1]'::jsonb,true,true) ON CONFLICT (id) DO NOTHING`, [id, `bc_u${id}`, `مستخدم ${id}`, role]);
  }
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => {
    const raw = req.headers["x-test-session-b64"];
    req.session = raw ? { branchSession: JSON.parse(Buffer.from(String(raw), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => (args.length === 1 && typeof args[0] === "function" && args[0].name === "session" ? app : realUse(...(args as [any])));
  const srv = createServer(app); await registerRoutes(srv, app); srv.listen(PORT);
  await new Promise<void>((r) => srv.once("listening", r));
  try {
    console.log("\n── ب. زينةُ المواسم ──");
    const today = baghdadTodayYmd();
    const s0 = await http("GET", "/api/portal/seasonal");
    same("ب١. بلا جلسة، والافتراضُ «تلقائياً» بيوم بغداد", [s0.status, s0.body?.theme], [200, christmasSeason(today) ? "christmas" : null]);
    same("ب٢. غيرُ المسؤول لا يغيّرها ⟵ ٤٠٣، والقيمةُ الغريبة ⟵ ٤٠٠",
      [(await http("PUT", "/api/admin/seasonal-decor", { session: S.recv, body: { mode: "on" } })).status, (await http("PUT", "/api/admin/seasonal-decor", { session: S.admin, body: { mode: "x" } })).status], [403, 400]);
    const on = await http("PUT", "/api/admin/seasonal-decor", { session: S.admin, body: { mode: "on" } });
    const themeOn = (await http("GET", "/api/portal/seasonal")).body?.theme;
    await http("PUT", "/api/admin/seasonal-decor", { session: S.admin, body: { mode: "off" } });
    const themeOff = (await http("GET", "/api/portal/seasonal")).body?.theme;
    const adminCfg = (await http("GET", "/api/admin/greeting", { session: S.admin })).body?.seasonalMode;
    const audits = (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'staff_greeting' AND new_values::text LIKE '%seasonalMode%'`))[0]?.n;
    same("ب٣. «دائماً» ⟵ كريسمس، «مطفأة» ⟵ لا شيء، والبطاقةُ تقرأ القيمة، وسطرُ تدقيقٍ لكلّ تغيير",
      [on.status, on.body?.seasonalMode, themeOn, themeOff, adminCfg, audits >= 2], [200, "on", "christmas", null, "off", true]);
    await http("PUT", "/api/admin/seasonal-decor", { session: S.admin, body: { mode: "auto" } });

    console.log("\n── ج. الرسالةُ الجماعية ──");
    const PH = "07701239876";
    const pA = await patient("أحمد كريم", PH, true);
    const pB = await patient("زهراء أحمد", PH, true);     // العائلة: الرقم نفسُه
    const pC = await patient("علي سعد", "07801112233", true);  // اشترى ولم ينزّل التطبيق
    const pD = await patient("نور حسن", "07901112233", false); // لم يشترِ
    const codeOf = async (pid: number) => (await http("GET", `/api/patients/${pid}/portal`, { session: S.admin })).body?.portalCode as string;
    const ckA = cookieOf(await http("POST", "/api/portal/login", { body: { name: "أحمد كريم", phone: PH, code: await codeOf(pA) } }));
    const ckB = cookieOf(await http("POST", "/api/portal/login", { body: { name: "زهراء أحمد", phone: PH, code: await codeOf(pB) } }));
    for (const [ck, k] of [[ckA, "a"], [ckB, "b"]] as const) {
      await http("POST", "/api/portal/push/subscribe", { cookie: ck, body: { endpoint: `https://fcm.googleapis.com/fcm/send/bc-${k}`, keys: { p256dh: "B".repeat(87), auth: "C".repeat(22) } } });
    }
    const g0 = await http("GET", "/api/admin/patient-broadcasts", { session: S.admin });
    same("ج١. المستلمون: مَن اشترى ونزّل التطبيق وحده (العائلةُ اثنان، والمشتري بلا تطبيقٍ وغيرُ المشتري لا)",
      [Boolean(ckA), Boolean(ckB), g0.status, g0.body?.audience, g0.body?.items], [true, true, 200, 2, []]);
    same("ج٢. للمسؤول وحده ⟵ ٤٠٣ للمدير في القراءة والإرسال، والنصُّ الفارغ ⟵ ٤٠٠",
      [(await http("GET", "/api/admin/patient-broadcasts", { session: S.recv })).status, (await http("POST", "/api/admin/patient-broadcasts", { session: S.recv, body: { text: "x" } })).status,
       (await http("POST", "/api/admin/patient-broadcasts", { session: S.admin, body: { text: "   " } })).status], [403, 403, 400]);
    pushes.length = 0;
    const TEXT = "نتمنّى لكم أعياداً سعيدة — المركزُ مفتوحٌ يومَ الجمعة";
    const sent = await http("POST", "/api/admin/patient-broadcasts", { session: S.admin, body: { text: TEXT } });
    await new Promise((r) => setTimeout(r, 400));
    const rows = await q(`SELECT patient_id FROM patient_inbox WHERE kind = 'broadcast' AND text = $1 ORDER BY patient_id`, [TEXT]);
    same("ج٣. **صفٌّ لكلّ مستلم** (مراجعةُ Codex على #889)، وإشعارٌ لكلّ هاتفٍ برقم صفّه، ولا شيءَ لغير المستلمين",
      [sent.status, sent.body?.recipients, rows.map((r) => r.patient_id), pushes.map((p) => p.endpoint).sort(), pushes.every((p) => p.payload.body === TEXT && p.payload.url === "/p")],
      [201, 2, [pA, pB].sort((a, b) => a - b), ["https://fcm.googleapis.com/fcm/send/bc-a", "https://fcm.googleapis.com/fcm/send/bc-b"], true]);
    const inbA = (await http("GET", "/api/portal/inbox", { cookie: ckA })).body?.items?.filter((i: any) => i.kind === "broadcast").map((i: any) => i.text);
    const inbB = (await http("GET", "/api/portal/inbox", { cookie: ckB })).body?.items?.filter((i: any) => i.kind === "broadcast").map((i: any) => i.text);
    const unreadA = (await http("GET", "/api/portal/inbox", { cookie: ckA })).body?.unread;
    same("ج٤. **والصندوقُ يطويها** — لكلٍّ منهما مرّةً واحدة ويُعدّ غيرُ المقروء واحداً", [inbA, inbB, unreadA], [[TEXT], [TEXT], 1]);
    const itemA = (await http("GET", "/api/portal/inbox", { cookie: ckA })).body?.items?.find((i: any) => i.kind === "broadcast");
    await http("POST", `/api/portal/inbox/${itemA?.id}/read`, { cookie: ckA });
    const afterB = (await http("GET", "/api/portal/inbox", { cookie: ckB })).body;
    same("ج٤ب. **وقراءتُها مرّةً تقرأ صفوفَ العائلة كلَّها**", [afterB?.items?.find((i: any) => i.kind === "broadcast")?.read, afterB?.unread,
      (await q(`SELECT count(*)::int n FROM patient_inbox WHERE text = $1 AND read_at IS NULL`, [TEXT]))[0].n], [true, 0, 0]);
    same("ج٥. **ضغطتان** — النصُّ نفسُه خلال دقيقة ⟵ ٤٠٩ ولا صفَّ ثانٍ", [(await http("POST", "/api/admin/patient-broadcasts", { session: S.admin, body: { text: TEXT } })).status,
      (await q(`SELECT count(*)::int n FROM patient_broadcasts WHERE text = $1`, [TEXT]))[0].n], [409, 1]);
    const g1 = (await http("GET", "/api/admin/patient-broadcasts", { session: S.admin })).body;
    const aud = (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type = 'patient_broadcast' AND action = 'create' AND entity_id = $1`, [sent.body?.id]))[0].n;
    same("ج٦. السجلُّ: النصُّ والمرسِل والعددُ وما وصل الهواتف، وسطرُ تدقيق", [g1.items.length, g1.items[0].text, g1.items[0].byName, g1.items[0].recipients, g1.items[0].pushed, g1.items[0].finished, aud],
      [1, TEXT, `مستخدم ${ADMIN}`, 2, 2, true, 1]);
    //  **سلسلةُ عائلة غيرُ متعدّية** (المراجعةُ المستقلّة): أ على رقمٍ، وج على رقمٍ آخر «يستعمل رقمَ» أ، ود على رقم ج «يستعمل رقمَ» ج —
    //  صندوقُ ج يرى أ ود معاً، فالرسالةُ صفٌّ واحد للسلسلة كلِّها لا صفّان.
    const P1 = "07711110001", P2 = "07711110002";
    const cA = await patient("سلسلة أ", P1, true), cC = await patient("سلسلة ج", P2, true), cD = await patient("سلسلة د", P2, true);
    await q(`UPDATE patients SET phone_shared_with_patient_id = $1, phone_shared_relation = 'أخ' WHERE id = $2`, [cA, cC]);
    await q(`UPDATE patients SET phone_shared_with_patient_id = $1, phone_shared_relation = 'ابن' WHERE id = $2`, [cC, cD]);
    const ckC = cookieOf(await http("POST", "/api/portal/login", { body: { name: "سلسلة ج", phone: P2, code: await codeOf(cC) } }));
    const ckCA = cookieOf(await http("POST", "/api/portal/login", { body: { name: "سلسلة أ", phone: P1, code: await codeOf(cA) } }));
    const ckCD = cookieOf(await http("POST", "/api/portal/login", { body: { name: "سلسلة د", phone: P2, code: await codeOf(cD) } }));
    const T2 = "رسالةُ السلسلة";
    await http("POST", "/api/admin/patient-broadcasts", { session: S.admin, body: { text: T2 } });
    const seenC = (await http("GET", "/api/portal/inbox", { cookie: ckC })).body?.items?.filter((i: any) => i.text === T2).length;
    const seenA = (await http("GET", "/api/portal/inbox", { cookie: ckCA })).body?.items?.filter((i: any) => i.text === T2).length;
    const seenD = (await http("GET", "/api/portal/inbox", { cookie: ckCD })).body?.items?.filter((i: any) => i.text === T2).length;
    same("ج٧. **سلسلةُ العائلة غيرُ المتعدّية** (مراجعةُ Codex على #889): كلُّ فردٍ يرى الرسالةَ مرّةً واحدة — الطرفان والوسط",
      [Boolean(ckC), Boolean(ckCA), Boolean(ckCD), seenA, seenC, seenD], [true, true, true, 1, 1, 1]);

    console.log("\n── د. «لديه تطبيق المريض» في سجلّ المرضى (§4.id التكملة ٩) ──");
    const regFlags = async (sess: any, pids: number[]) => {
      const r = await http("GET", "/api/patients/registry?pageSize=500", { session: sess });
      const by = new Map<number, any>((r.body?.rows ?? []).map((x: any) => [Number(x.id), x]));
      return pids.map((id) => by.get(id)?.hasPatientApp ?? "غائب");
    };
    const all = [pA, pB, pC, pD, cA, cC, cD];
    same("د١. الإشارةُ لمن اشترى ودخل بجهازه وحده — لا للمشتري بلا تطبيق ولا لغير المشتري، وللمدير بصلاحية العرض كالمسؤول",
      [await regFlags(S.admin, all), await regFlags(S.recv, all)],
      [[true, true, false, false, true, true, true], [true, true, false, false, true, true, true]]);
    //  الخروجُ، والانتهاءُ، وجهازٌ بلا أهليّة، والأهليّةُ تُفقد والجهازُ باقٍ.
    await http("POST", "/api/portal/logout", { cookie: ckA });
    await q(`UPDATE patient_portal_devices SET expires_at = now() - interval '1 minute' WHERE patient_id = $1`, [pB]);
    await q(`INSERT INTO patient_portal_devices (patient_id, token_hash, expires_at) VALUES ($1, md5(random()::text), now() + interval '30 days')`, [pD]);
    await q(`UPDATE prosthetic_work_orders SET status = 'cancelled' WHERE patient_id = $1`, [cC]);
    const activeC = (await q(`SELECT count(*)::int n FROM patient_portal_devices WHERE patient_id = $1 AND revoked_at IS NULL AND expires_at > now()`, [cC]))[0].n;
    same("د٢. بعد الخروج ⟵ لا، وبعد انتهاء الجهاز ⟵ لا، وجهازٌ نشِط بلا شراء ⟵ لا، وفقدُ الأهليّة والجهازُ نشِط ⟵ لا، والباقون كما هم",
      [await regFlags(S.admin, all), activeC], [[false, false, false, false, true, false, true], 1]);
    const audNow = (await http("GET", "/api/admin/patient-broadcasts", { session: S.admin })).body?.audience;
    const flagged = (await http("GET", "/api/patients/registry?pageSize=500", { session: S.admin })).body?.rows?.filter((x: any) => x.hasPatientApp).length;
    same("د٣. **تعريفٌ واحد**: عددُ المُشار إليهم في السجلّ = مستلمو الرسالة الجماعية الآن", [flagged, audNow], [2, 2]);
    void pC; void pD;
  } finally {
    await q(`DELETE FROM patient_inbox WHERE kind = 'broadcast'`);
    await q(`DELETE FROM patient_broadcasts`);
    srv.close();
  }
  console.log(failures === 0 ? "\n✅ كل البنود ناجحة" : `\n❌ ${failures} فشل`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
