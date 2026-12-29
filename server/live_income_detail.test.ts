// **تفصيلُ «الوارد المباشر» لفرعٍ واحد** (§4.ic — طلبُ المالك ٢٠٢٦-١٢-٠٣) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:live-income-detail`.
//
// (أ) المصدرُ الواحد: مجموعُ ما دخل = رقمُ الفرع في اللوح نفسِه بالدينار (والاسترجاعُ معزولٌ لا يُخصم، ومريضٌ يدفع في فرعين، ولا أمس ولا «المحذوفات»).
// (ب) ما في السطر: الساعةُ ببغداد، والخدمة، والمريض، ومَن سجّله (سطرُ التدقيق ثمّ كاتبُ الزيارة ثمّ «غير معروف»)، والأحدثُ أوّلاً.
// (ج) الصلاحية: لوحُ المسؤول للمسؤول، ولوحُ العلاج الطبيعيّ لصاحب مفتاحه وفي فروع لوحه ومالِه وحده.
// (د) العينُ والمساعدُ والمصدرُ في الشيفرة.
import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { pool } from "./db";
import { liveIncomeServiceText, partialPayment, partialPaymentText, staffText, UNKNOWN_STAFF } from "@shared/live_income_detail";
import { baghdadClock } from "@shared/live_income_push";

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
const PORT = 6994;
const BASE = `http://127.0.0.1:${PORT}`;
const SALIM = 9891, STAFF1 = 9892, STAFF2 = 9893;
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
type Who = { admin?: boolean; flag?: boolean; branches: number[] };
const sess = (o: Who) => ({ userId: SALIM, role: o.admin ? "admin" : "branch_manager", isAdmin: Boolean(o.admin),
  branchId: o.branches[0] ?? null, accessibleBranches: o.admin ? null : o.branches, displayName: "سليم",
  permissions: { canViewPatients: true, canViewPayments: true, ...(o.flag ? { canViewLivePhysioIncome: true } : {}) } });
async function http(path: string, session: any) {
  const res = await fetch(BASE + path, { headers: session ? { "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64") } : {} });
  let json: any = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const sum = (rows: any[] | undefined) => (rows ?? []).reduce((s: number, r: any) => s + Math.max(0, Number(r.amount)), 0);
const out = (rows: any[] | undefined) => (rows ?? []).reduce((s: number, r: any) => s + Math.max(0, -Number(r.amount)), 0);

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
    const B = await mk("بغداد اختبار-تفصيل"), K = await mk("كربلاء اختبار-تفصيل"), Z = await mk("ذي قار اختبار-تفصيل");
    const dev = (await q(`SELECT id FROM devices ORDER BY id LIMIT 1`))[0]?.id
      ?? (await q(`INSERT INTO devices (code, name_ar, name_en) VALUES ('tst-lid','جهاز','dev') RETURNING id`))[0].id;
    for (const b of [B, Z]) await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [dev, b]);
    for (const [id, name] of [[STAFF1, "زينب الاستقبال"], [STAFF2, "علي المحاسب"]] as const) {
      await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, is_active) VALUES ($1,$2,'x',$3,'reception',$4,true)
        ON CONFLICT (id) DO UPDATE SET display_name=EXCLUDED.display_name`, [id, `lid_${id}`, name, B]);
    }
    let seq = 0;
    const patient = async (branch: number, name: string) => (await q(`INSERT INTO patients (patient_code,name,branch_id,referral_source,age,medical_condition,is_physiotherapy,total_cost)
      VALUES ($1,$2,$3,'مراجعة',40,'ألم',true,0) RETURNING id, patient_code`, [`WB-7${String((Date.now() + ++seq) % 100000).padStart(5, "0")}`, name, branch]))[0] as { id: number; patient_code: string };
    const kase = async (pid: number, branch: number, type: string) => (await q(`INSERT INTO patient_cases (patient_id,branch_id,case_type,cost,status) VALUES ($1,$2,$3,1000000,'active') RETURNING id`, [pid, branch, type]))[0].id as number;
    //  اللحظاتُ متتاليةٌ بثوانٍ قبل الآن (لا تعبر منتصفَ ليل بغداد إلّا في دقيقته الأولى).
    let ago = 60;
    const pay = async (pid: number, branch: number, caseId: number | null, amount: number, extra: { when?: string; type?: string; sessions?: number; free?: boolean; visitId?: number } = {}) =>
      (await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, date, payment_treatment_type, session_count, is_free_sessions, visit_id)
        VALUES ($1,$2,$3,$4,${extra.when ?? `now() at time zone 'utc' - interval '${--ago} seconds'`},$5,$6,$7,$8) RETURNING id`,
        [pid, branch, caseId, amount, extra.type ?? null, extra.sessions ?? null, extra.free ?? false, extra.visitId ?? null]))[0].id as number;
    const audit = (payId: number, userId: number, userName: string) =>
      q(`INSERT INTO audit_log (entity_type, entity_id, action, user_id, user_name) VALUES ('payment',$1,'create',$2,$3)`, [payId, userId, userName]);

    //  مريضٌ في فرعين: مسجَّلٌ في بغداد بقسمين، ويدفع في بغداد وفي ذي قار.
    const p1 = await patient(B, "أحمد تفصيل");
    const c1p = await kase(p1.id, B, "physiotherapy"), c1l = await kase(p1.id, B, "prosthetic");
    const visit = (await q(`INSERT INTO visits (patient_id, branch_id, created_by) VALUES ($1,$2,$3) RETURNING id`, [p1.id, B, STAFF2]))[0].id as number;
    const y1 = await pay(p1.id, B, c1p, 35000, { type: "تمارين", sessions: 1 }); await audit(y1, STAFF1, "زينب قديماً");
    const y2 = await pay(p1.id, B, c1p, 70000, { visitId: visit });                     // بلا سطر تدقيق ⟵ كاتبُ الزيارة
    const y3 = await pay(p1.id, B, c1l, 500000); await audit(y3, STAFF1, "زينب");
    const y4 = await pay(p1.id, B, null, 9000);                                          // بلا قسم وبلا كاتب ⟵ «غير معروف»
    const y5 = await pay(p1.id, B, c1p, -20000);  await audit(y5, STAFF2, "علي");       // استرجاع
    const y6 = await pay(p1.id, B, c1p, 0, { free: true, sessions: 2, type: "تمارين" });  // جلساتٌ مهداة
    await pay(p1.id, B, c1p, 11000, { when: "now() at time zone 'utc' - interval '2 days'" }); // أمس — خارجٌ
    const z1 = await pay(p1.id, Z, c1p, 25000); await audit(z1, STAFF2, "علي");          // المريضُ نفسُه في ذي قار
    const pK = await patient(K, "كربلائي"); const cK = await kase(pK.id, K, "physiotherapy"); await pay(pK.id, K, cK, 40000);
    const pT = await patient(B, "محذوف"); const cT = await kase(pT.id, B, "physiotherapy"); await pay(pT.id, B, cT, 99000);
    const { softDeletePatient } = await import("./patients/trash_store");
    await softDeletePatient({ patientId: pT.id, reason: "اختبار التفصيل", actor: { userId: null, displayName: "م", role: "admin", isAdmin: true, scope: null } as any });

    const setUser = async (o: Who) => q(`
      INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_view_payments, can_view_live_physio_income)
      VALUES ($5,'lid_salim','x','سليم',$1,$2,$3::jsonb,true,true,true,$4)
      ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids, is_active=true,
        can_view_live_physio_income=EXCLUDED.can_view_live_physio_income`, [o.admin ? "admin" : "branch_manager", o.branches[0] ?? null, JSON.stringify(o.branches), Boolean(o.flag), SALIM]);
    const as = async (o: Who, path: string) => { await setUser(o); return http(path, sess(o)); };
    const ADMIN: Who = { admin: true, branches: [] };
    const SAL: Who = { flag: true, branches: [B, K, Z] };

    console.log("\n── أ. المصدرُ الواحد: مجموعُ السطور = رقمُ الفرع ──");
    const board = (await as(ADMIN, "/api/dashboard/live-revenue")).body;
    const fig = (id: number) => (board?.branches ?? []).find((b: any) => b.id === id)?.today;
    const dB = await as(ADMIN, `/api/dashboard/live-revenue/${B}/details`);
    const dZ = await as(ADMIN, `/api/dashboard/live-revenue/${Z}/details`);
    const dK = await as(ADMIN, `/api/dashboard/live-revenue/${K}/details`);
    same("أ١. **بغداد**: مجموعُ ما دخل = رقمُ البطاقة = ٣٥٬٠٠٠ + ٧٠٬٠٠٠ + ٥٠٠٬٠٠٠ + ٩٬٠٠٠ بلا خصم الاسترجاع (لا أمس ولا «المحذوفات»)، و`total` جمعُها",
      [dB.status, sum(dB.body?.rows), fig(B), dB.body?.total], [200, 614000, 614000, 614000]);
    const fBr = (board?.branches ?? []).find((b: any) => b.id === B);
    same("أ١ب. **الاسترجاعُ معزولٌ موجباً** (طلبُ المالك ٢٠٢٦-١٢-٢٢): ٢٠٬٠٠٠ في النافذة وفي البطاقة، وصفُّه باقٍ في السطور",
      [out(dB.body?.rows), dB.body?.refunded, fBr?.refunded, (dB.body?.rows ?? []).some((r: any) => r.id === y5)], [20000, 20000, 20000, true]);
    same("أ١ج. **ومجموعُ كلّ الفروع بالقاعدة نفسِها**: المجموعُ جمعُ الوارد، والمسترجَعُ وحده",
      [board?.total === (board?.branches ?? []).reduce((s: number, b: any) => s + b.today, 0), board?.refundedTotal === (board?.branches ?? []).reduce((s: number, b: any) => s + b.refunded, 0), board?.refundedTotal >= 20000], [true, true, true]);
    same("أ٢. **المريضُ نفسُه في ذي قار** يُعدّ في ذي قار وحدها، وكربلاء كذلك — كلٌّ يساوي بطاقتَه",
      [sum(dZ.body?.rows), fig(Z), sum(dK.body?.rows), fig(K)], [25000, 25000, 40000, 40000]);
    same("أ٣. سطورُ بغداد هي الصفوفُ بمبلغٍ وحدها والأحدثُ أوّلاً — **وصفُّ الجلسات المُهداة (صفر) لا يُعرض** (طلبُ المالك ٢٠٢٦-١٢-١٣)", (dB.body?.rows ?? []).map((r: any) => r.id), [y5, y4, y3, y2, y1]);

    console.log("\n── ب. ما في السطر ──");
    const row = (id: number) => (dB.body?.rows ?? []).find((r: any) => r.id === id);
    same("ب١. **مَن سجّله**: سطرُ التدقيق باسمه الحاليّ ⟵ «زينب الاستقبال»، وبلا سطرٍ كاتبُ الزيارة ⟵ «علي المحاسب»، وبلا شيء ⟵ «غير معروف»",
      [row(y1)?.staff, row(y2)?.staff, row(y4)?.staff, staffText(row(y4)?.staff)], ["زينب الاستقبال", "علي المحاسب", null, UNKNOWN_STAFF]);
    same("ب٢. **المريضُ** باسمه ورمزه ورقمه (رابطُ ملفّه)", [row(y1)?.patientName, row(y1)?.patientCode, row(y1)?.patientId], ["أحمد تفصيل", p1.patient_code, p1.id]);
    same("ب٣. **الخدمة** بتسميات الأقسام القائمة: علاج طبيعي بنوعه وجلساته · أطراف · «بلا قسم» · استرجاعٌ سالب · جلساتٌ مهداة",
      [liveIncomeServiceText(row(y1)), liveIncomeServiceText(row(y3)), liveIncomeServiceText(row(y4)), [row(y5)?.amount, liveIncomeServiceText(row(y5))], liveIncomeServiceText({ caseType: "physiotherapy", treatmentType: "تمارين", sessionCount: 2, isFree: true, amount: 0 })],
      ["علاج طبيعي · تمارين · 1 جلسة", "أطراف صناعية", "بلا قسم", [-20000, "علاج طبيعي · استرجاع"], "علاج طبيعي · تمارين · 2 جلسة · جلسات مهداة"]);
    same("ب٤. **الساعةُ ببغداد** بنظام ١٢ ساعة وأرقامٍ إنكليزية، من لحظة الصفّ نفسِها",
      [row(y1)?.time === baghdadClock(row(y1)?.at), /^\d{1,2}:\d{2} [صم]$/.test(row(y1)?.time ?? ""), baghdadClock("2026-12-03T10:07:00Z"), baghdadClock("2026-12-03T22:30:00Z")],
      [true, true, "1:07 م", "1:30 ص"]);

    console.log("\n── ج. الصلاحية — بصلاحية اللوح الذي فُتح منه ──");
    same("ج١. لوحُ المسؤول: غيرُ المسؤول ٤٠٣ (ولو كان صاحبَ مفتاح العلاج الطبيعيّ)، ورقمٌ غيرُ صالح ٤٠٠، وفرعٌ غيرُ موجود ٤٠٤",
      [(await as(SAL, `/api/dashboard/live-revenue/${B}/details`)).status, (await as(ADMIN, `/api/dashboard/live-revenue/abc/details`)).status,
        (await as(ADMIN, `/api/dashboard/live-revenue/99999999/details`)).status], [403, 400, 404]);
    const pB = await as(SAL, `/api/dashboard/live-physio-revenue/${B}/details`);
    const pBoard = (await as(SAL, "/api/dashboard/live-physio-revenue")).body;
    const pFig = (id: number) => (pBoard?.branches ?? []).find((b: any) => b.id === id)?.today;
    same("ج٢. **لوحُ العلاج الطبيعيّ**: مالُه وحده (لا الطرف ولا ما بلا قسم) ومجموعُه = بطاقتُه: ٣٥٬٠٠٠ + ٧٠٬٠٠٠، والاسترجاعُ ٢٠٬٠٠٠ معزول",
      [pB.status, sum(pB.body?.rows), pFig(B), (pB.body?.rows ?? []).every((r: any) => r.caseType === "physiotherapy"), (pB.body?.rows ?? []).map((r: any) => r.id),
        pB.body?.refunded, (pBoard?.branches ?? []).find((b: any) => b.id === B)?.refunded, pBoard?.refundedTotal],
      [200, 105000, 105000, true, [y5, y2, y1], 20000, 20000, 20000]);
    same("ج٣. **ذي قار** في لوحه = بطاقتُها", [sum((await as(SAL, `/api/dashboard/live-physio-revenue/${Z}/details`)).body?.rows), pFig(Z)], [25000, 25000]);
    same("ج٤. **فرعٌ لا يعرضه لوحُه ⟵ ٤٠٣**: كربلاء (في حسابه بلا علاجٍ طبيعيّ)، وذي قار لمن حسابُه بغداد وحدها",
      [(await as(SAL, `/api/dashboard/live-physio-revenue/${K}/details`)).status,
        (await as({ flag: true, branches: [B] }, `/api/dashboard/live-physio-revenue/${Z}/details`)).status], [403, 403]);
    same("ج٥. **بلا المفتاح ٤٠٣** (ولو ادّعته الجلسة — الصفُّ حَكَم)، **والمسؤولُ ٤٠٣** على لوح العلاج الطبيعيّ (بابُه لوحُه)",
      [await (async () => { await setUser({ branches: [B] }); return (await http(`/api/dashboard/live-physio-revenue/${B}/details`, sess({ flag: true, branches: [B] }))).status; })(),
        (await as({ admin: true, flag: true, branches: [B] }, `/api/dashboard/live-physio-revenue/${B}/details`)).status], [403, 403]);

    console.log("\n── د. العينُ والمساعدُ والمصدرُ ──");
    const src = (f: string) => readFileSync(f, "utf8");
    const boardSrc = src("client/src/components/LiveRevenueBoard.tsx");
    same("د١. **العينُ تُخفي في التفصيل** المبالغَ (السطرُ والمجموع) وأسماءَ المرضى ورموزَهم",
      [/const money = \(n: number\) => \(hidden \? PRIVACY_MASK : formatNumber\(n\)\)/.test(boardSrc),
        /\{hidden \? PRIVACY_MASK : `\$\{r\.amount < 0/.test(boardSrc),
        /\{hidden\s*\? <span data-testid="detail-patient-masked">\{PRIVACY_MASK\}<\/span>/.test(boardSrc),
        /<BranchDetailDialog endpoint=\{endpoint\} branch=\{openBranch\} hidden=\{hidden\}/.test(boardSrc)], [true, true, true, true]);
    const snap = src("server/live_income/snapshot.ts");
    same("د٢. **شرطٌ واحد** للمجموع وللتفصيل (`liveIncomeWhere`) — ثلاثةُ نداءات: المسؤول والعلاج الطبيعيّ والتفصيل",
      (snap.match(/liveIncomeWhere\(\{/g) ?? []).length, 3);
    const catalog = src("server/ai/capabilities/catalog.ts");
    same("د٣. النقطتان مقرَّرتان للمساعد (محجوبتان بسببٍ مكتوب)",
      [catalog.includes(`"/api/dashboard/live-revenue/:branchId/details":`), catalog.includes(`"/api/dashboard/live-physio-revenue/:branchId/details":`)], [true, true]);

    console.log("\n── هـ. مَن سجّل الدفعة في صفّها (ترحيل ٢٢٥ — واقعةُ ذي قار) ──");
    await q(`UPDATE payments SET created_by = $2 WHERE id = $1`, [y1, STAFF2]);
    await q(`UPDATE payments SET created_by = $2 WHERE id = $1`, [y4, STAFF1]);
    const dB2 = await as(ADMIN, `/api/dashboard/live-revenue/${B}/details`);
    const row2 = (id: number) => (dB2.body?.rows ?? []).find((r: any) => r.id === id);
    same("هـ١. `created_by` أوّلاً (ولو خالفه سطرُ التدقيق)، والصفُّ الذي كان «غير معروف» صار باسمه",
      [row2(y1)?.staff, row2(y4)?.staff], ["علي المحاسب", "زينب الاستقبال"]);

    console.log("\n── و. «دفعة جزئية» — المتبقي الفعليّ الآن، ولا باقيَ غيرَ حقيقيّ (٢٠٢٦-١٢-٢٩) ──");
    const DEV = "أجهزة علاج طبيعي";
    const part = async (name: string, cost: number, extra: { status?: string } = {}) => {
      const p = await patient(B, name); const c = await kase(p.id, B, "physiotherapy");
      await q(`UPDATE patient_cases SET cost=$2, status=$3 WHERE id=$1`, [c, cost, extra.status ?? "active"]);
      return { p: p.id, c };
    };
    const old = { when: "now() at time zone 'utc' - interval '9 days'" };
    const h = await part("عشر دفعت نصفها", 350000); const w1 = await pay(h.p, B, h.c, 175000, { type: DEV, sessions: 10 });
    const f = await part("عشر كاملة", 350000); const w2 = await pay(f.p, B, f.c, 350000, { type: DEV, sessions: 10 });
    const d = await part("خصم مدفوع", 250000); const w3 = await pay(d.p, B, d.c, 250000, { type: DEV, sessions: 10 });
    const o = await part("كاملة ودين سابق", 385000); await pay(o.p, B, o.c, 175000, { ...old, type: DEV, sessions: 10 }); const w4 = await pay(o.p, B, o.c, 35000, { type: DEV, sessions: 1 });
    const n = await part("تجديد", 700000); await pay(n.p, B, n.c, 350000, { ...old, type: DEV, sessions: 10 }); const w5 = await pay(n.p, B, n.c, 175000, { type: DEV, sessions: 10 });
    const e = await part("أكمل في ذي قار", 350000); const w6 = await pay(e.p, B, e.c, 175000, { type: DEV, sessions: 10 }); await pay(e.p, Z, e.c, 100000);
    const g = await part("أكمل كلّه", 350000); const w7 = await pay(g.p, B, g.c, 175000, { type: DEV, sessions: 10 }); await pay(g.p, B, g.c, 175000);
    const rf = await part("استرجاع", 350000); const w8 = await pay(rf.p, B, rf.c, 300000, { type: DEV, sessions: 10 }); await pay(rf.p, B, rf.c, -100000, old);
    const cl = await part("مغلق", 350000, { status: "closed" }); const w9 = await pay(cl.p, B, cl.c, 175000, { type: DEV, sessions: 10 });
    const un = await part("بلا قسم", 350000); const w10 = await pay(un.p, B, un.c, 175000, { type: DEV, sessions: 10 }); await pay(un.p, B, null, 175000, old);
    const dP = (await as(ADMIN, `/api/dashboard/live-revenue/${B}/details`)).body;
    const pt = (id: number) => { const r = (dP?.rows ?? []).find((x: any) => x.id === id); return r === undefined ? "لا سطر" : r.partial; };
    same("و١. **نصفُ الثمن**: الباقي 175,000 من 350,000، بالنصّ الذي وافق عليه المالك",
      [pt(w1), partialPaymentText(pt(w1) as any)], [{ remaining: 175000, of: 350000 }, "دفعة جزئية: الباقي 175,000 من 350,000"]);
    same("و٢. المدفوعُ كاملاً، والمخصومُ المدفوعُ كاملاً: لا شيء", [pt(w2), pt(w3)], [null, null]);
    same("و٣. جلسةٌ دُفعت بسعرها وعلى المريض باقٍ من شراءٍ سابق: سطرُها كما هو", pt(w4), null);
    same("و٤. تجديدٌ بعد شراءٍ مسدَّد: «من» ثمنُ هذا الشراء لا كلفةُ القسم كلُّها", pt(w5), { remaining: 175000, of: 350000 });
    same("و٥. **الباقي الآن**: قسطٌ في فرعٍ آخر ينقصه، وإكمالُه يُزيله", [pt(w6), pt(w7)], [{ remaining: 75000, of: 350000 }, null]);
    same("و٦. **لا باقيَ غيرَ مؤكَّد**: استرجاعٌ في القسم · قسمٌ مغلق · مالٌ بلا قسم يغطّيه", [pt(w8), pt(w9), pt(w10)], [null, null, null]);
    same("و٧. طرفٌ دُفع جزءٌ من ثمنه: الباقي من كلفة قسمه؛ والاسترجاعُ بلا ملاحظة",
      [pt(y3), pt(y5), partialPayment({ caseType: "prosthetic", treatmentType: null, sessionCount: null, amount: 500000 }, { cost: 1000000, paid: 500000, hasRefund: false, unattributedPaid: 0, closed: false })],
      [{ remaining: 491000, of: 1000000 }, null, { remaining: 500000, of: 1000000 }]);
    same("و٨. مجموعُ النافذة = بطاقتُها كما كان", dP?.total, ((await as(ADMIN, "/api/dashboard/live-revenue")).body?.branches ?? []).find((b: any) => b.id === B)?.today);
    same("و٩. العينُ تُخفي رقمَي الملاحظة", [partialPaymentText({ remaining: 175000, of: 350000 }, "••••"), /partialPaymentText\(r\.partial, hidden \? PRIVACY_MASK : undefined\)/.test(boardSrc)], ["دفعة جزئية: الباقي •••• من ••••", true]);

    const { storage } = await import("./storage");
    const { paymentActorMiddleware } = await import("./payments/payment_actor");
    const inReq = await new Promise<number>((resolve, reject) => {
      const fakeReq: any = { session: { branchSession: { userId: STAFF1 } } };
      paymentActorMiddleware(fakeReq, {} as any, () => {
        storage.createPayment({ patientId: pK.id, branchId: K, caseId: cK, amount: 0, isFreeSessions: true, sessionCount: 1, paymentTreatmentType: "تمارين" } as any)
          .then((pm: any) => resolve(pm.id), reject);
      });
    });
    const outReq = (await storage.createPayment({ patientId: pK.id, branchId: K, caseId: cK, amount: 0, isFreeSessions: true, sessionCount: 1, paymentTreatmentType: "تمارين" } as any)).id;
    same("هـ٢. الكاتبُ الواحد يختم موظّفَ الطلب الجاري، وخارجَ طلبٍ (كرون) لا شيء",
      (await q(`SELECT id, created_by FROM payments WHERE id = ANY($1::int[]) ORDER BY id`, [[inReq, outReq]])).map((r) => r.created_by), [STAFF1, null]);
  } finally {
    await q(`UPDATE system_users SET is_active=false WHERE id = ANY($1::int[])`, [[SALIM, STAFF1, STAFF2]]).catch(() => undefined);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
