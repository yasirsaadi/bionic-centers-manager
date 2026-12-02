// **«الوارد المباشر للعلاج الطبيعي»** (§4.hw — طلبُ المالك لسليم) — حيّاً على Postgres وعلى النقطة الحقيقية.
// قاعدة محلّية: `npm run test:live-physio-income`.
//
// (أ) البوّابة: بلا المفتاح ٤٠٣، والمسؤولُ ٤٠٣ (يرى الوارد كلَّه من بابه).
// (ب) الفروع: فروعُ صاحب المفتاح التي فيها علاجٌ طبيعيّ وحدها، بترتيب العرض.
// (ج) المال: ما قُبض اليوم على حالة علاجٍ طبيعي وحده — لا الطرف ولا ما بلا قسم ولا «المحذوفات» ولا أمس.
// (د) المفتاحُ في الجلسة والترحيل والنافذة واللوحة والمساعد.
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
const PORT = 6993;
const BASE = `http://127.0.0.1:${PORT}`;
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
const sess = (o: { admin?: boolean; flag?: boolean; branches: number[] }) => ({ userId: 9881, role: o.admin ? "admin" : "branch_manager", isAdmin: Boolean(o.admin),
  branchId: o.branches[0] ?? null, accessibleBranches: o.admin ? null : o.branches, displayName: "سليم",
  permissions: { canViewPatients: true, canViewPayments: true, ...(o.flag ? { canViewLivePhysioIncome: true } : {}) } });
async function http(path: string, session: any) {
  const res = await fetch(BASE + path, { headers: session ? { "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64") } : {} });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

async function main() {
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

  try {
    //  ثلاثةُ فروع: بغداد (علاجٌ طبيعي) · كربلاء (بلا) · ذي قار (علاجٌ طبيعي).
    const mk = async (name: string) => (await q(`INSERT INTO branches (name) VALUES ($1) RETURNING id`, [name]))[0].id as number;
    const B = await mk("بغداد اختبار-وارد"), K = await mk("كربلاء اختبار-وارد"), Z = await mk("ذي قار اختبار-وارد");
    const dev = (await q(`SELECT id FROM devices ORDER BY id LIMIT 1`))[0]?.id
      ?? (await q(`INSERT INTO devices (code, name_ar, name_en) VALUES ('tst-live','جهاز','dev') RETURNING id`))[0].id;
    for (const b of [B, Z]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [dev, b]);
    let seq = 0;
    const patient = async (branch: number) => (await q(`INSERT INTO patients (patient_code,name,branch_id,referral_source,age,medical_condition,is_physiotherapy,total_cost)
      VALUES ($1,'وارد-علاج',$2,'مراجعة',40,'ألم',true,0) RETURNING id`, [`WB-8${String((Date.now() + ++seq) % 100000).padStart(5, "0")}`, branch]))[0].id as number;
    const kase = async (pid: number, branch: number, type: string) => (await q(`INSERT INTO patient_cases (patient_id,branch_id,case_type,cost,status) VALUES ($1,$2,$3,1000000,'active') RETURNING id`, [pid, branch, type]))[0].id as number;
    const pay = async (pid: number, branch: number, caseId: number | null, amount: number, when = "now()") =>
      q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, date) VALUES ($1,$2,$3,$4,${when})`, [pid, branch, caseId, amount]);
    const pB = await patient(B); const cBp = await kase(pB, B, "physiotherapy"); const cBl = await kase(pB, B, "prosthetic");
    await pay(pB, B, cBp, 35000); await pay(pB, B, cBp, 70000); await pay(pB, B, cBl, 500000); await pay(pB, B, null, 9000);
    await pay(pB, B, cBp, 11000, "now() - interval '2 days'");
    const pZ = await patient(Z); const cZ = await kase(pZ, Z, "physiotherapy"); await pay(pZ, Z, cZ, 25000);
    const pK = await patient(K); const cK = await kase(pK, K, "physiotherapy"); await pay(pK, K, cK, 40000);
    const pT = await patient(B); const cT = await kase(pT, B, "physiotherapy"); await pay(pT, B, cT, 99000);
    const { softDeletePatient } = await import("./patients/trash_store");
    await softDeletePatient({ patientId: pT, reason: "اختبار الوارد", actor: { userId: null, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });

    //  حسابُ سليم صفٌّ حقيقيّ — الخادمُ يقرأ الصلاحياتِ والفروعَ حيّاً من الصفّ في كلّ طلب.
    const setUser = async (o: { admin?: boolean; flag?: boolean; branches: number[] }) => q(`
      INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_view_payments, can_view_live_physio_income)
      VALUES (9881,'lpi_salim','x','سليم',$1,$2,$3::jsonb,true,true,true,$4)
      ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids, is_active=true,
        can_view_live_physio_income=EXCLUDED.can_view_live_physio_income`, [o.admin ? "admin" : "branch_manager", o.branches[0] ?? null, JSON.stringify(o.branches), Boolean(o.flag)]);
    const get = async (o: { admin?: boolean; flag?: boolean; branches: number[] }) => { await setUser(o); return http("/api/dashboard/live-physio-revenue", sess(o)); };

    console.log("\n── أ. البوّابة ──");
    same("أ١. بلا المفتاح ⟵ ٤٠٣ (ولو ادّعته الجلسة — الصفُّ حَكَم)، والمسؤولُ ⟵ ٤٠٣", [
      (await (async () => { await setUser({ branches: [B, K, Z] }); return http("/api/dashboard/live-physio-revenue", sess({ flag: true, branches: [B, K, Z] })); })()).status,
      (await get({ admin: true, flag: true, branches: [B] })).status], [403, 403]);

    console.log("\n── ب/ج. الفروع والمال ──");
    const r = await get({ flag: true, branches: [B, K, Z] });
    same("ب١. **فروعُه التي فيها علاجٌ طبيعيّ وحدها** (بغداد وذي قار، لا كربلاء)، **ومالُ العلاج الطبيعيّ وحده اليوم**: بغداد ٣٥٬٠٠٠ + ٧٠٬٠٠٠ (لا الطرف ولا ما بلا قسم ولا أمس ولا «المحذوفات») وذي قار ٢٥٬٠٠٠، والمجموعُ جمعُها",
      [r.status, (r.body?.branches ?? []).map((b: any) => [b.id, b.today]).sort((a: any, b: any) => a[0] - b[0]), r.body?.total],
      [200, [[B, 105000], [Z, 25000]].sort((a, b) => a[0] - b[0]), 130000]);
    const r2 = await get({ flag: true, branches: [K] });
    same("ب٢. **وفرعٌ خارج نطاقه لا يظهر**: صاحبُ كربلاء وحدها (بلا علاجٍ طبيعي) ⟵ لا فروع ومجموعٌ صفر", [r2.status, r2.body?.branches, r2.body?.total], [200, [], 0]);
    same("ب٢أ. **ولا اختفاءَ صامت**: بلا فرعِ علاجٍ طبيعيّ يحمل الردُّ فروعَ حسابه بأسمائها ليقول اللوحُ السبب (واقعةُ سليم)", r2.body?.accountBranches, [{ id: K, name: "كربلاء اختبار-وارد" }]);
    same("ب٢ب. ومَن له فرعُ علاجٍ طبيعيّ لا يحمل الحقل", "accountBranches" in (r.body ?? {}), false);
    const r3 = await get({ flag: true, branches: [Z] });
    same("ب٣. وذي قار وحدها ⟵ ذي قار وحدها", (r3.body?.branches ?? []).map((b: any) => [b.id, b.today]), [[Z, 25000]]);

    console.log("\n── د. المفتاح في المواضع كلّها ──");
    const routes = readFileSync("server/routes.ts", "utf8");
    same("د١. الجلسةُ تحمله لغير المسؤول، وتطبيعُ الإنشاء والتعديل يعرفه", [
      /canViewLivePhysioIncome: !isAdminRow && Boolean\(\(systemUser as any\)\.canViewLivePhysioIncome\)/.test(routes),
      (routes.match(/"canViewTodaySummary", "canViewLivePhysioIncome"/g) ?? []).length], [true, 2]);
    const runner = readFileSync("server/migrations/runner.ts", "utf8");
    same("د٢. الترحيلُ ٢١٨ مسجَّلٌ استيراداً ومصفوفة", [runner.includes(`import * as migration218 from "./218_live_physio_income_permission"`), /migration217, migration218[,\]]/.test(runner)], [true, true]);
    const col = await q(`SELECT data_type, column_default FROM information_schema.columns WHERE table_name='system_users' AND column_name='can_view_live_physio_income'`);
    same("د٣. والعمودُ قائمٌ مُطفأً لكلّ حساب", [col[0]?.data_type, String(col[0]?.column_default)], ["boolean", "false"]);
    const dash = readFileSync("client/src/pages/Dashboard.tsx", "utf8");
    const admin = readFileSync("client/src/pages/AdminSettings.tsx", "utf8");
    const catalog = readFileSync("server/ai/capabilities/catalog.ts", "utf8");
    same("د٤. اللوحةُ لغير المسؤول بمفتاحه، والمفتاحُ في نافذة المستخدم، والنقطةُ موصوفةٌ للمساعد", [
      dash.includes(`{!isAdmin && canViewLivePhysioIncome && <LiveRevenueBoard variant="physio" privacy={privacy} />}`), admin.includes(`data-testid="switch-canViewLivePhysioIncome"`),
      catalog.includes(`"/api/dashboard/live-physio-revenue":`)], [true, true, true]);
    const board = readFileSync("client/src/components/LiveRevenueBoard.tsx", "utf8");
    same("د٥. لوحُ العلاج الطبيعي يقول السببَ بدل أن يختفي: بلا فروع، وعند الرفض أو التعثّر", [
      board.includes(`testId="live-physio-revenue-empty"`), board.includes(`testId="live-physio-revenue-error"`),
      /if \(physio && data\.branches\.length === 0\) return null;/.test(board)], [true, true, false]);
  } finally {
    await q(`UPDATE system_users SET is_active=false WHERE id=9881`).catch(() => undefined);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
