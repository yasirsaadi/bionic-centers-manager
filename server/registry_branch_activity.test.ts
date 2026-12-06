// **«حسب التاريخ» في سجلّ المرضى بنشاط الفرع لا نشاط الملفّ** — حيّاً على Postgres وعلى النقطة الحقيقية.
// قاعدة محلّية: `npm run test:registry-branch-activity`.
//
// ══ العطبُ (المالك ٢٠٢٦-١٢-٠٦) ══════════════════════════════════════════
//   مريضٌ مُتاحٌ لكربلاء وذي قار أخذ جلسةَ علاجٍ طبيعيّ في ذي قار ⟵ ظهر في «مرضى اليوم» في كربلاء أيضاً.
//   الشرطُ كان يسأل «هل وقع شيءٌ لهذا الملفّ» لا «هل وقع شيءٌ في هذا الفرع».
//
// وما يحرسه: كلُّ مصدرٍ بفرع صفّه (التسجيلُ · الزيارةُ · الدفعةُ · المعاينةُ بلا فرعٍ ⟵ فرعُ التسجيل) · الرقمُ كالقائمة ·
// بالقسم وبالفترة · المسؤولُ بفرعٍ كموظّفيه و«كل الفروع» كما كان · «آخر سبب حضور» بفرعه · **والسجلُّ بلا تاريخ لم يتغيّر**.

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";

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

const PORT = 6931;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-نشاط-الفرع";
const KARBALA = 3, DHIQAR = 4;
const DAY = "2026-06-14", DAY2 = "2026-06-15", OLD = "2026-06-01";

const perms = { canViewPatients: true, canViewPayments: true };
const S = {
  admin: { userId: 9971, role: "admin", isAdmin: true, branchId: KARBALA, accessibleBranches: [KARBALA, DHIQAR], displayName: "م", permissions: perms },
  karbala: { userId: 9972, role: "reception", isAdmin: false, branchId: KARBALA, accessibleBranches: [KARBALA], displayName: "ك", permissions: perms },
  dhiqar: { userId: 9973, role: "reception", isAdmin: false, branchId: DHIQAR, accessibleBranches: [DHIQAR], displayName: "ذ", permissions: perms },
};

const q = async <T = any>(t: string, p: any[] = []): Promise<T[]> => (await pool.query(t, p)).rows as T[];
async function http(path: string, sess: any) {
  const res = await fetch(BASE + path, {
    headers: { "x-test-session": Buffer.from(JSON.stringify(sess), "utf8").toString("base64") },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const at = (day: string) => `${day} 09:00:00`; //  ١٢:٠٠ ببغداد — داخل اليوم نفسِه.

async function mkPatient(label: string, branchId: number, createdDay = OLD) {
  const [r] = await q<{ id: number }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id,
       is_amputee, is_medical_support, is_physiotherapy, total_cost, patient_classification, created_at)
     VALUES ($1,'07701234567',$2,'40','170','70','ألم',$3,false,false,true,0,'new',$4) RETURNING id`,
    [`${MARK} ${label}`, MARK, branchId, at(createdDay)]);
  return r.id;
}
async function share(pid: number, branchId: number) {
  await q(`INSERT INTO patient_branch_access (patient_id, branch_id) VALUES ($1,$2)`, [pid, branchId]);
}
async function physioCase(pid: number, branchId: number) {
  const [r] = await q<{ id: number }>(
    `INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status)
     VALUES ($1,$2,'physiotherapy',0,'manual','active') RETURNING id`, [pid, branchId]);
  return r.id;
}

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  for (const t of [
    `DELETE FROM medical_exams WHERE patient_id IN (${ids})`,
    `DELETE FROM payments WHERE patient_id IN (${ids})`,
    `DELETE FROM visits WHERE patient_id IN (${ids})`,
    `DELETE FROM visits_forensic_log WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_branch_access WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_cases WHERE patient_id IN (${ids})`,
    `DELETE FROM patients WHERE referral_source = '${MARK}'`,
  ]) await q(t).catch(() => undefined);
}

const ids = (b: any): number[] => (b?.rows ?? []).map((r: any) => Number(r.id));

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES ($1,'كربلاء') ON CONFLICT (id) DO NOTHING`, [KARBALA]);
  await q(`INSERT INTO branches (id,name) VALUES ($1,'ذي قار') ON CONFLICT (id) DO NOTHING`, [DHIQAR]);
  for (const [id, role, branchId, list] of [
    [9971, "admin", KARBALA, `[${KARBALA},${DHIQAR}]`],
    [9972, "reception", KARBALA, `[${KARBALA}]`],
    [9973, "reception", DHIQAR, `[${DHIQAR}]`],
  ] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,
               can_view_patients,can_view_payments)
             VALUES ($1,$2,'x',$2,$3,$4,$5::jsonb,true,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=true, can_view_patients=true, can_view_payments=true`,
      [id, `rba_u${id}`, role, branchId, list]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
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
    //  ① المريضُ المشترك: سُجّل في كربلاء قديماً، وأُتيح لذي قار، وجلسةُ علاجٍ طبيعيّ في ذي قار يومَ DAY.
    const shared = await mkPatient("مشترك", KARBALA);
    await share(shared, DHIQAR);
    const caseId = await physioCase(shared, KARBALA);
    await q(`INSERT INTO visits (patient_id, branch_id, case_id, visit_date, treatment_type, details)
             VALUES ($1,$2,$3,$4,'تمارين','جلسة علاج طبيعي')`, [shared, DHIQAR, caseId, at(DAY)]);
    //  وفي DAY2 دفعةٌ في كربلاء.
    await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, date) VALUES ($1,$2,$3,10000,$4)`,
      [shared, KARBALA, caseId, at(DAY2)]);

    //  ② مسجَّلٌ يومَ DAY في كربلاء ومُتاحٌ لذي قار — تسجيلُه نشاطُ كربلاء وحدها.
    const regK = await mkPatient("سُجّل في كربلاء", KARBALA, DAY);
    await share(regK, DHIQAR);

    //  ③ معاينةٌ قديمة بلا فرع (صفٌّ قبل العمود) يومَ DAY لمريضٍ سُجّل في ذي قار ومُتاحٍ لكربلاء ⟵ تُنسب لذي قار.
    const examP = await mkPatient("معاينة بلا فرع", DHIQAR);
    await share(examP, KARBALA);
    await q(`INSERT INTO medical_exams (patient_id, case_type, doctor_name, signed_at, branch_id)
             VALUES ($1,'physiotherapy','د. اختبار',$2::timestamp AT TIME ZONE 'UTC',NULL)`, [examP, at(DAY)]);

    const day = (sess: any, extra = "") => http(`/api/patients/registry?pageSize=500&visitDate=${DAY}${extra}`, sess);

    const k = await day(S.karbala), d = await day(S.dhiqar);
    check(k.status === 200 && d.status === 200, "السجلُّ يُفتح للفرعين", `${k.status} ${d.status}`);
    check(ids(d.body).includes(shared), "جلسةُ ذي قار ⟵ المريضُ في «مرضى اليوم» لذي قار");
    check(!ids(k.body).includes(shared), "**وليس في «مرضى اليوم» لكربلاء** — هذا العطب", JSON.stringify(ids(k.body)));
    check(ids(k.body).includes(regK), "التسجيلُ في كربلاء ⟵ في يوم كربلاء");
    check(!ids(d.body).includes(regK), "ولا يدخل يومَ ذي قار وإن كان الملفُّ مُتاحاً لها");
    check(ids(d.body).includes(examP), "المعاينةُ بلا فرع ⟵ فرعُ تسجيل المريض (ذي قار)");
    check(!ids(k.body).includes(examP), "ولا تُحسب لكربلاء");

    //  الرقمُ كالقائمة.
    const mine = (b: any) => ids(b).filter((x) => [shared, regK, examP].includes(x)).length;
    const otherK = Number(k.body.counts.date) - mine(k.body), otherD = Number(d.body.counts.date) - mine(d.body);
    check(Number(k.body.counts.date) === Number(k.body.total) && Number(d.body.counts.date) === Number(d.body.total),
      "رقمُ «حسب التاريخ» يطابق القائمةَ تحته في الفرعين",
      `k ${k.body.counts.date}/${k.body.total} d ${d.body.counts.date}/${d.body.total} (${otherK} ${otherD})`);

    //  اليومُ التالي: دفعةُ كربلاء.
    const k2 = await http(`/api/patients/registry?pageSize=500&visitDate=${DAY2}`, S.karbala);
    const d2 = await http(`/api/patients/registry?pageSize=500&visitDate=${DAY2}`, S.dhiqar);
    check(ids(k2.body).includes(shared) && !ids(d2.body).includes(shared), "دفعةُ كربلاء ⟵ يومُ كربلاء وحدها");

    //  بالقسم.
    const kp = await day(S.karbala, "&services=physiotherapy"), dp = await day(S.dhiqar, "&services=physiotherapy");
    check(ids(dp.body).includes(shared) && !ids(kp.body).includes(shared), "«علاج طبيعي» وحدها: ذي قار نعم وكربلاء لا");

    //  بالفترة (التصدير) و«آخر سبب حضور».
    const range = (sess: any) => http(`/api/patients/registry?pageSize=500&activeFrom=${DAY}&activeTo=${DAY2}&lastVisit=1`, sess);
    const kr = await range(S.karbala), dr = await range(S.dhiqar);
    check(ids(kr.body).includes(shared) && ids(dr.body).includes(shared), "الفترةُ تشمل الفرعين (جلسةُ ذي قار ودفعةُ كربلاء)");
    const rowK = kr.body.rows.find((r: any) => r.id === shared), rowD = dr.body.rows.find((r: any) => r.id === shared);
    check(rowD?.lastVisitReason != null, "«آخر سبب حضور» لذي قار من زيارتها", JSON.stringify(rowD));
    check(rowK?.lastVisitReason == null, "**ولا يُنقل إلى كربلاء** سببُ حضورٍ وقع في ذي قار", JSON.stringify(rowK));
    const kr1 = await http(`/api/patients/registry?pageSize=500&activeFrom=${DAY}&activeTo=${DAY}`, S.karbala);
    check(!ids(kr1.body).includes(shared), "فترةُ يوم الجلسة وحده ⟵ ليس في كربلاء");

    //  المسؤول.
    const aK = await day(S.admin, `&branchId=${KARBALA}`), aD = await day(S.admin, `&branchId=${DHIQAR}`), aAll = await day(S.admin);
    check(!ids(aK.body).includes(shared) && ids(aD.body).includes(shared), "المسؤولُ بفرعٍ يرى ما يراه موظّفوه");
    check([shared, regK, examP].every((x) => ids(aAll.body).includes(x)), "والمسؤولُ على «كل الفروع» يرى كلَّ نشاطٍ كما كان");
    check(Number(aK.body.counts.date) === Number(aK.body.total), "ورقمُ المسؤول بفرعٍ كقائمته",
      `${aK.body.counts.date}/${aK.body.total}`);

    //  والسجلُّ بلا تاريخ: الملفُّ المشترك ظاهرٌ للفرعين كما كان (§4.t).
    const kAll = await http(`/api/patients/registry?pageSize=500`, S.karbala);
    const dAll = await http(`/api/patients/registry?pageSize=500`, S.dhiqar);
    check([shared, regK, examP].every((x) => ids(kAll.body).includes(x) && ids(dAll.body).includes(x)),
      "السجلُّ الكامل بلا تاريخ: الملفّاتُ المشتركة ظاهرةٌ للفرعين كما كانت");
  } finally {
    await cleanup();
    await q(`DELETE FROM system_users WHERE id IN (9971,9972,9973)`).catch(() => undefined);
    httpServer.close();
  }

  console.log(`\n${failures === 0 ? "✅ كل فحوص نشاط الفرع نجحت" : `❌ ${failures} فشل`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  try { await cleanup(); await pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
