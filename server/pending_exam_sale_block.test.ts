// «لا بيعَ لمريضٍ ينتظر معاينةَ الطبيب» (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jc — واقعةُ السليكون المكرَّر).
// `npm run test:pending-exam-sale-block` — النقاطُ الحقيقية على Postgres محلّيّ: «شراء جزء» والصيانةُ المدفوعة تُردّان ٤٠٩ بلا كتابة
// ما دام المريضُ في «معايناتي» لقسم أجهزة، وتمرّان بعد توقيع المعاينة؛ و«متابعة» بلا مال و«إتمام البيع» من قرار الطبيب يمرّان.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "pending-exam-sale-test-secret";

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { PENDING_EXAM_SALE_CODE, pendingExamSaleMessage } from "@shared/pending_exam_sale";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 6943;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-بيع-قبل-المعاينة";
const B1 = 9861;
const RECV = 9862, DOC = 9863, EXPERT = 9864;
const IDS = [RECV, DOC, EXPERT];

const q = (t: string, p: any[] = []) => pool.query(t, p);
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).rows.map((r) => Number(r.id));
  for (const id of pts) await storage.deletePatient(id);
  await q(`DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE created_by = ANY($1::int[]))`, [IDS]);
  await q(`DELETE FROM journal_entries WHERE created_by = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
}

async function main() {
  console.log("\n── القاعدة ──");
  same("ق.١ **الرسالةُ تقول القسمَ وما طُلب وما يُفعل**",
    pendingExamSaleMessage([{ caseType: "prosthetic", itemLabel: "السليكون", waitingSince: null }]),
    "لا بيعَ لهذا المريض الآن — أُرسل إلى معاينة الطبيب ولم تكتمل بعد (الأطراف الصناعية: السليكون)."
      + " انتظر توقيعَ المعاينة ثمّ أتمّ البيع من قرارها، أو ألغِ طلبَ المعاينة إن أُرسل خطأً.");

  await cleanup();
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع البيع قبل المعاينة')`, [B1]);
  for (const [id, role] of [[RECV, "reception"], [DOC, "doctor"], [EXPERT, "prosthetics_expert"]] as const) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true)`, [id, `pesb-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
  }
  await q(`UPDATE system_users SET medical_specialties = '["prosthetic","medical_support","physiotherapy"]'::jsonb WHERE id = $1`, [DOC]);
  await q(`UPDATE system_users SET can_add_patients = true, can_add_payments = true, can_view_payments = true WHERE id = $1`, [RECV]);
  const PAY = { canViewPatients: true, canAddPatients: true, canAddPayments: true, canViewPayments: true };
  const S = {
    recv: hdr({ userId: RECV, displayName: "استقبال", role: "reception", branchId: B1, accessibleBranches: [B1], isAdmin: false, permissions: PAY }),
    doc: hdr({ userId: DOC, displayName: "د. سامر", role: "doctor", roles: ["doctor"], branchId: B1, accessibleBranches: [B1], isAdmin: false,
      permissions: { canViewPatients: true, canWriteMedicalExam: true } }),
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const h = req.get("x-test-session");
    if (h) {
      try { req.session = { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")), destroy: (cb: () => void) => cb() }; }
      catch { /* ignore */ }
    }
    next();
  });
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", () => r()));
  const call = async (method: string, path: string, session: string, body?: unknown) => {
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { "content-type": "application/json", "x-test-session": session },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: any = null;
    try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };

  let seq = 0;
  async function patient(label: string) {
    seq += 1;
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight, medical_condition, amputation_site,
        branch_id, is_amputee, total_cost, patient_classification, governorate, address, injury_cause, injury_date)
      VALUES ($1, $2, 'من شخص آخر', $3, '40', '172', '78', 'amputee', 'احادي - طرف سفلي - يمين - تحت الركبة', $4, true, 0, 'new', 'بغداد',
        'الكرادة', 'حادث سير', '2021-03-04') RETURNING id`,
      [`${label} ${MARK}`, `0775${String(4000000 + seq * 7919).slice(0, 7)}`, MARK, B1])).rows[0].id);
    await q(`UPDATE patients SET phone_e164 = '+964' || substr(phone, 2) WHERE id = $1`, [pid]);
    await storage.syncPatientCases(pid);
    return pid;
  }
  const sellSilicone = (pid: number) => call("POST", "/api/no-exam/device-sale", S.recv, {
    patientId: pid, submissionToken: randomUUID(), components: ["silicone"],
    lines: [{ item: "silicone", originalPrice: 400_000, discountAmount: 0 }], paidNow: 0,
  });
  const maintain = (pid: number, extra: Record<string, unknown>) => call("POST", "/api/no-exam/maintenance", S.recv, {
    patientId: pid, serviceType: "prosthetic", legacyUnrecordedDevice: true, maintenanceComponent: "silicone",
    expertUserId: EXPERT, paidNow: 0, submissionToken: randomUUID(), ...extra,
  });
  const requestExam = (pid: number, items: string[]) => call("POST", `/api/patients/${pid}/device-episodes`, S.recv,
    { serviceType: "prosthetic", requestedItems: items, servicePath: "exam" });
  const RX = { amputationType: "single", singleLimb: "lower", singleSide: "right", singleDetail: "تحت الركبة" };
  const SPECS = { socketType: "لا ينطبق", kneeJointType: "لا ينطبق", footType: "لا ينطبق", siliconType: "فاكيوم" };
  const sign = (pid: number, ep: number) => call("POST", `/api/medical/patients/${pid}/exams`, S.doc, {
    idempotencyKey: randomUUID(), caseType: "prosthetic", deviceEpisodeId: ep, chiefComplaint: "", clinicalFindings: "", plan: "", notes: "",
    diagnosis: "يحتاج سليكوناً.", prescription: { ...RX, prostheticType: "طرف تحت الركبة" },
  });
  const followupOf = async (ep: number) =>
    Number((await q(`SELECT id FROM post_exam_followups WHERE device_episode_id = $1 ORDER BY id DESC LIMIT 1`, [ep])).rows[0]?.id);
  const writes = async (pid: number) => {
    const r = (await q(`SELECT (SELECT count(*) FROM patient_device_episodes WHERE patient_id = $1)::int AS eps,
      (SELECT count(*) FROM cost_entries WHERE patient_id = $1)::int AS costs,
      (SELECT count(*) FROM visits WHERE patient_id = $1)::int AS visits,
      (SELECT count(*) FROM prosthetic_work_orders WHERE patient_id = $1)::int AS orders`, [pid])).rows[0];
    return [r.eps, r.costs, r.visits, r.orders];
  };
  const block = (pid: number) => call("GET", `/api/medical/patients/${pid}/pending-sale-block`, S.recv);

  try {
    console.log("\n── أ. واقعةُ السليكون: أُرسل للمعاينة ثمّ بيع جزء ──");
    const a = await patient("علي");
    same("أ.٠ بلا طلب معاينة: لا منع", [(await block(a)).json?.blocked], [false]);
    const opened = await requestExam(a, ["silicone"]);
    const aEp = Number(opened.json?.id);
    const b1 = await block(a);
    same("أ.١ **بعد إرسال المعاينة: البيعُ ممنوع** والرسالةُ تسمّي السليكون",
      [opened.status, b1.status, b1.json?.blocked, /الأطراف الصناعية: السليكون/.test(b1.json?.message ?? "")], [201, 200, true, true]);
    const before = await writes(a);
    const s1 = await sellSilicone(a);
    same("أ.٢ **«شراء جزء» يُردّ ٤٠٩ برمزه ورسالته — ولا يُكتب شيء**",
      [s1.status, s1.json?.code, /لم تكتمل بعد/.test(s1.json?.error ?? ""), await writes(a)],
      [409, PENDING_EXAM_SALE_CODE, true, before]);
    const m1 = await maintain(a, { originalPrice: 50_000, discountAmount: 0 });
    same("أ.٣ **والصيانةُ المدفوعة كذلك**", [m1.status, m1.json?.code, await writes(a)], [409, PENDING_EXAM_SALE_CODE, before]);
    const m2 = await maintain(a, { followup: true });
    check(m2.status === 201, "أ.٤ **و«متابعة» بلا مال تمرّ** — لا بيعَ فيها", JSON.stringify(m2.json));

    const signed = await sign(a, aEp);
    const fid = await followupOf(aEp);
    same("أ.٥ **بعد توقيع المعاينة يرتفع المنع**", [signed.status, (await block(a)).json?.blocked], [200, false]);
    const sale = await call("POST", `/api/followups/${fid}/complete-sale`, S.recv, { originalPrice: 400_000, discountAmount: 0, deviceSpecs: SPECS });
    check(sale.status === 200, "أ.٦ **و«إتمام البيع» من قرار المعاينة يمرّ** — بيعٌ واحد للسليكون", JSON.stringify(sale.json));
    const s2 = await sellSilicone(a);
    check(s2.status === 201, "أ.٧ **و«شراء جزء» بعدها يمرّ كما كان**", JSON.stringify(s2.json));

    console.log("\n── ب. «إتمام البيع» قرارُ الطبيب — لا يوقفه جهازٌ آخر ينتظر ──");
    const b = await patient("حسن");
    const e1 = Number((await requestExam(b, ["silicone"])).json?.id);
    const sg1 = await sign(b, e1);
    const f1 = await followupOf(e1);
    const e2r = await requestExam(b, ["knee"]);
    const partWhileWaiting = await sellSilicone(b);
    const ok = await call("POST", `/api/followups/${f1}/complete-sale`, S.recv, { originalPrice: 400_000, discountAmount: 0, deviceSpecs: SPECS });
    same("ب.١ **والركبةُ تنتظر: «شراء جزء» ممنوع، و«إتمام البيع» للسليكون الذي عاينه الطبيبُ يمرّ** — البيعُ بقراره ليس تكراراً",
      [sg1.status, e2r.status, partWhileWaiting.status, /الركبة/.test(partWhileWaiting.json?.error ?? ""), ok.status],
      [200, 201, 409, true, 200]);
  } finally {
    httpServer.close();
    await cleanup();
    await pool.end();
  }
  console.log(failures === 0 ? "\n✅ كلّ التأكيدات نجحت" : `\n❌ ${failures} تأكيداً سقط`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
