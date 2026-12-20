// §4.kd — «المسترجع للمرضى» (طلبُ المالك ٢٠٢٦-١٢-٢٠). قاعدة محلّية: `npm run test:refunds-report`.
//
// ══ ما يحرسه (على النقطة الحقيقية `GET /api/reports/patient-refunds`) ══
// (أ) الخالص: الفترةُ والمصدرُ والمجاميع.
// (ب) الصلاحية: المسؤولُ، ومديرُ الفرع بـ«عرض المدفوعات» ٢٠٠، وبلاه ٤٠٣، والاستقبالُ ٤٠٣.
// (ج) ما يُعدّ: الصفُّ السالب وحده، بيوم بغداد (منتصفُ الليل داخل)، بلا المريض المحذوف، والمصدرُ والطلبُ وسببُه.
// (د) الفروع: المديرُ فرعُه وحده وغيرُه ٤٠٣، والمسؤولُ الكلّ أو فرع؛ والمجموعُ لكلّ يوم وفرع.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { softDeletePatient } from "./patients/trash_store";
import { refundSourceOf, refundsRangeError, summarizeRefunds, canViewRefundsReport } from "@shared/refunds_report";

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
const PORT = 6931;
const MARK = "اختبار-المسترجع";
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
const ADMIN = 9981, MGR = 9982, MGR_NOPAY = 9983, REC = 9984;
const sess = (userId: number, role: string, branchId: number | null, perms: Record<string, boolean>, isAdmin = false) =>
  ({ userId, role, isAdmin, branchId, accessibleBranches: branchId ? [branchId] : null, displayName: `موظف ${userId}`, permissions: perms });
async function http(path: string, s: any) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    headers: { "x-test-session": Buffer.from(JSON.stringify(s), "utf8").toString("base64") },
  });
  let j: any = null; try { j = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: j };
}
/** لحظةُ «ساعة:دقيقة» بتوقيت بغداد — نصّاً UTC بلا منطقة (عمودُ `payments.date` بلا منطقة). */
const at = (ymd: string, hh: number, mm = 0) =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + ((hh - 3) * 60 + mm) * 60_000).toISOString().slice(0, 19).replace("T", " ");

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source='${MARK}'`;
  await q(`DELETE FROM patient_refund_requests WHERE patient_id IN (${ids})`).catch(() => {});
  await q(`DELETE FROM payments WHERE patient_id IN (${ids})`).catch(() => {});
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`).catch(() => {});
  await q(`DELETE FROM patients WHERE referral_source='${MARK}'`);
}

async function main() {
  console.log("── أ. الخالص ──");
  same("أ١. الفترة: الناقص والمقلوب وما فوق السنة تُردّ، والصحيحةُ تمرّ",
    [refundsRangeError("", "2026-12-01"), refundsRangeError("2026-12-10", "2026-12-01"), refundsRangeError("2025-01-01", "2026-12-01"), refundsRangeError("2026-12-01", "2026-12-20")],
    ["اختر تاريخَي البداية والنهاية", "تاريخُ البداية بعد تاريخ النهاية", "الفترةُ أطولُ من سنة — اختر فترةً أقصر", null]);
  same("أ٢. المصدر: طلبٌ · إلغاءُ عملية · غيرُه",
    [refundSourceOf({ requestId: 4, notes: "x" }), refundSourceOf({ requestId: null, notes: "استرجاع كامل المبلغ عند إلغاء العملية إدارياً #3 — خطأ" }), refundSourceOf({ requestId: null, notes: "إغلاق" })],
    ["request", "reversal", "other"]);
  same("أ٣. الصلاحية: المسؤول · المديرُ بالمدفوعات · المديرُ بلاها · الاستقبال · بدورٍ إضافيّ",
    [canViewRefundsReport({ isAdmin: true }), canViewRefundsReport({ role: "branch_manager", permissions: { canViewPayments: true } }),
     canViewRefundsReport({ role: "branch_manager", permissions: { canViewPayments: false } }), canViewRefundsReport({ role: "reception", permissions: { canViewPayments: true } }),
     canViewRefundsReport({ role: "accountant", roles: ["accountant", "branch_manager"], permissions: { canViewPayments: true } })],
    [true, true, false, false, true]);
  const sm = summarizeRefunds([
    { day: "2026-12-02", branchId: 1, branchName: "أ", amount: 10 } as any,
    { day: "2026-12-01", branchId: 2, branchName: "ب", amount: 5 } as any,
    { day: "2026-12-02", branchId: 2, branchName: "ب", amount: 7 } as any,
  ]);
  same("أ٤. المجاميع من الأسطر: الكلّ والأيامُ الأحدثُ أوّلاً والفروع", [sm.total, sm.count, sm.byDay, sm.byBranch.map((b) => [b.branchId, b.total, b.count])],
    [22, 3, [{ day: "2026-12-02", total: 17, count: 2 }, { day: "2026-12-01", total: 5, count: 1 }], [[1, 10, 1], [2, 12, 2]]]);

  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد أطراف'),(2,'الوارث كربلاء') ON CONFLICT DO NOTHING`);
  for (const [id, role, branch, pay] of [[ADMIN, "admin", null, true], [MGR, "branch_manager", 1, true], [MGR_NOPAY, "branch_manager", 1, false], [REC, "reception", 1, true]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_view_payments)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,$7)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=true, can_view_payments=EXCLUDED.can_view_payments, extra_roles='[]'::jsonb`,
      [id, `rr_u${id}`, `موظف ${id}`, role, branch, JSON.stringify(branch ? [branch] : []), pay]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    r.session.destroy = (cb: () => void) => cb();
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...a: any[]) =>
    (a.length === 1 && typeof a[0] === "function" && a[0].name === "session") ? app : realUse(...(a as [any]));
  const srv = createServer(app);
  await registerRoutes(srv, app);
  srv.listen(PORT);
  await new Promise((r) => srv.once("listening", r));

  const S = {
    admin: sess(ADMIN, "admin", null, {}, true),
    mgr: sess(MGR, "branch_manager", 1, { canViewPayments: true }),
    mgrNoPay: sess(MGR_NOPAY, "branch_manager", 1, {}),
    rec: sess(REC, "reception", 1, { canViewPayments: true }),
  };
  const D1 = "2026-12-10", D2 = "2026-12-11";
  const get = (s: any, qs: string) => http(`/api/reports/patient-refunds?${qs}`, s);
  const range = `from=${D1}&to=${D2}`;

  try {
    const mk = async (tag: string, branch: number, caseType = "physiotherapy") => {
      const id = Number((await q(`INSERT INTO patients (name, phone, referral_source, branch_id, total_cost, age, medical_condition) VALUES ($1,'0770',$2,$3,0,'30','x') RETURNING id`,
        [`${MARK} ${tag}`, MARK, branch]))[0].id);
      const caseId = Number((await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id) VALUES ($1,$2,$3) RETURNING id`, [id, caseType, branch]))[0].id);
      return { id, caseId };
    };
    const pay = async (p: { id: number; caseId: number }, branch: number, when: string, amount: number, notes = "") =>
      Number((await q(`INSERT INTO payments (patient_id, branch_id, amount, notes, case_id, date) VALUES ($1,$2,$3,$4,$5,$6::timestamp) RETURNING id`,
        [p.id, branch, amount, notes, p.caseId, when]))[0].id);

    const A = await mk("أ", 1), B = await mk("ب", 1, "prosthetic"), C = await mk("ج", 2), T = await mk("محذوف", 1);
    await pay(A, 1, at(D1, 10), 500_000);                                  // دفعةٌ موجبة — لا تُعدّ
    const pa = await pay(A, 1, at(D1, 12), -100_000, "سند 1 — خطأ");      // استرجاعٌ بطلب
    await q(`INSERT INTO patient_refund_requests (patient_id, case_id, case_type, branch_id, amount, reason, detail, status, requested_by_name, decided_by_name, payment_id)
             VALUES ($1,$2,'physiotherapy',1,100000,'other','لم يكمل الجلسات','approved','زهراء','المسؤول',$3)`, [A.id, A.caseId, pa]);
    const pb = await pay(B, 1, at(D2, 0, 10), -250_000, "استرجاع كامل المبلغ عند إلغاء العملية إدارياً #7 — بيع خطأ"); // منتصفُ ليل بغداد ⟵ D2
    await pay(B, 1, at(D1, 2, 50), -1);                                     // ٢:٥٠ بغداد يومَ D1 (= أمسِ UTC)
    await pay(C, 2, at(D2, 9), -40_000, "إغلاق قسم");                       // فرعٌ آخر
    await pay(T, 1, at(D1, 11), -999_000);                                  // مريضٌ في السلّة
    await softDeletePatient({ patientId: T.id, reason: "اختبار المسترجع للمرضى", actor: { userId: ADMIN, role: "admin", isAdmin: true, displayName: "المسؤول", scope: null } as any });
    await pay(A, 1, at("2026-12-12", 1), -5);                               // بعد الفترة
    const mine = (b: any) => (b?.rows ?? []).filter((r: any) => (r.patientName ?? "").startsWith(MARK));

    console.log("── ب. الصلاحية ──");
    const r = await Promise.all([get(S.admin, range), get(S.mgr, range), get(S.mgrNoPay, range), get(S.rec, range)]);
    same("ب١. المسؤول ٢٠٠ · المديرُ بالمدفوعات ٢٠٠ · بلاها ٤٠٣ · الاستقبال ٤٠٣", r.map((x) => x.status), [200, 200, 403, 403]);
    same("ب٢. الفترةُ الناقصة ٤٠٠ بنصّها", [(await get(S.admin, "from=x&to=")).status, (await get(S.admin, "from=x&to=")).body?.message], [400, "اختر تاريخَي البداية والنهاية"]);

    console.log("── ج. ما يُعدّ ──");
    const all = mine(r[0].body);
    same("ج١. السالبُ وحده بيوم بغداد، بلا المحذوف ولا ما بعد الفترة، والأحدثُ أوّلاً",
      all.map((x: any) => [x.day, x.amount, x.branchId]),
      [[D2, 40_000, 2], [D2, 250_000, 1], [D1, 100_000, 1], [D1, 1, 1]]);
    const ra = all.find((x: any) => x.paymentId === pa), rb = all.find((x: any) => x.paymentId === pb);
    same("ج٢. الطلبُ بسببه وتفصيله ومَن طلب ومَن اعتمد، وقسمُه",
      [ra.source, ra.reason, ra.detail, ra.requestedBy, ra.decidedBy, ra.caseType, ra.requestId > 0],
      ["request", "غير ذلك", "لم يكمل الجلسات", "زهراء", "المسؤول", "physiotherapy", true]);
    same("ج٣. إلغاءُ العملية بنصّه وقسمه، و«إغلاق قسم» لغيرهما",
      [rb.source, rb.detail.startsWith("استرجاع كامل المبلغ"), rb.caseType, all[0].source], ["reversal", true, "prosthetic", "other"]);

    console.log("── د. الفروع والمجاميع ──");
    same("د١. المديرُ فرعُه وحده (بلا كربلاء) ومجموعُه", [mine(r[1].body).map((x: any) => x.branchId).every((b: number) => b === 1), mine(r[1].body).length], [true, 3]);
    same("د٢. المديرُ يطلب فرعاً خارج فروعه ⟵ ٤٠٣", (await get(S.mgr, `${range}&branchId=2`)).status, 403);
    const b2 = await get(S.admin, `${range}&branchId=2`);
    same("د٣. المسؤولُ بفرعٍ يختاره", mine(b2.body).map((x: any) => x.amount), [40_000]);
    //  المجاميعُ على قاعدةٍ قد تحمل غيرَ أسطر الاختبار — فتُقارن بأسطرها هي.
    const sumOf = (b: any) => (b.rows as any[]).reduce((n, x) => n + x.amount, 0);
    same("د٤. المجموعُ والعددُ يطابقان الأسطر، ومجموعُ الأيام = الكلّ",
      [r[0].body.total === sumOf(r[0].body), r[0].body.count === r[0].body.rows.length,
       r[0].body.byDay.reduce((n: number, d: any) => n + d.total, 0) === r[0].body.total, r[0].body.byDay.map((d: any) => d.day)],
      [true, true, true, [D2, D1]]);
  } finally {
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [[ADMIN, MGR, MGR_NOPAY, REC]]).catch(() => {});
    srv.close();
    await pool.end();
  }
  if (failures) { console.log(`\n❌ ${failures} فشل`); process.exit(1); }
  console.log("\n✅ كل فحوص المسترجع للمرضى نجحت");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
