// بيعُ جزءٍ لمريضٍ تنتظر معاينتُه الموقَّعة الحسم — تنبيهٌ أصفر لا منع (طلبُ المالك ٢٠٢٦-١٢-١٩، §4.jz — واقعةُ سليمة صباح فرحان).
// `npm run test:pending-decision-sale` — النقاطُ الحقيقية على Postgres محلّيّ: `pending-sale-block` يقول المعاينةَ المنتظرة الحسمَ، و«شراء جزء»
// لا يُمنع، وبطاقةُ «بانتظار الحسم» تحمل `laterPartSaleAt` للبيع بعد التوقيع وحده، والحسمُ و«إلغاء الحسم» يطفئان التنبيه.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "pending-decision-sale-test-secret";

import express from "express";
import { createServer } from "http";
import { randomUUID } from "crypto";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { pendingDecisionSaleMessage, laterPartSaleLine } from "@shared/pending_decision_sale";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 6947;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-بيع-بعد-التوقيع";
const B1 = 9871;
const RECV = 9872, DOC = 9873, EXPERT = 9874, ADMIN = 9875;
const IDS = [RECV, DOC, EXPERT, ADMIN];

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
  const msg = pendingDecisionSaleMessage([{ followupId: 1, itemLabel: "السليكون", signedAt: null }]) ?? "";
  same("ق.١ **الرسالةُ تقول ما ينتظر وأين يُسجَّل بيعُه**",
    [/تنتظر الحسم \(السليكون\)/.test(msg), /«إتمام البيع»/.test(msg), pendingDecisionSaleMessage([])], [true, true, null]);
  same("ق.٢ **السطرُ الأصفر يقول المخرجَ بحسب مَن يملك «إلغاء الحسم»**",
    [/فاضغط «إلغاء الحسم»/.test(laterPartSaleLine("2026-12-19T09:34:00Z", true)),
      /فاطلب «إلغاء الحسم» من مدير الفرع أو المسؤول/.test(laterPartSaleLine("2026-12-19T09:34:00Z", false))], [true, true]);

  await cleanup();
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع البيع قبل المعاينة')`, [B1]);
  for (const [id, role] of [[RECV, "reception"], [DOC, "doctor"], [EXPERT, "prosthetics_expert"], [ADMIN, "admin"]] as const) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active)
             VALUES ($1, $2, 'x', $3, $4, $5, $6::jsonb, true)`, [id, `pdss-${id}`, `مستخدم ${id}`, role, B1, JSON.stringify([B1])]);
  }
  await q(`UPDATE system_users SET medical_specialties = '["prosthetic","medical_support","physiotherapy"]'::jsonb WHERE id = $1`, [DOC]);
  await q(`UPDATE system_users SET can_add_patients = true, can_add_payments = true, can_view_payments = true WHERE id = $1`, [RECV]);
  const PAY = { canViewPatients: true, canAddPatients: true, canAddPayments: true, canViewPayments: true };
  const S = {
    recv: hdr({ userId: RECV, displayName: "استقبال", role: "reception", branchId: B1, accessibleBranches: [B1], isAdmin: false, permissions: PAY }),
    admin: hdr({ userId: ADMIN, displayName: "المسؤول", role: "admin", branchId: B1, accessibleBranches: [B1], isAdmin: true,
      permissions: { ...PAY } }),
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
  const sellSilicone = (pid: number, install = false) => call("POST", "/api/no-exam/device-sale", S.recv, {
    patientId: pid, submissionToken: randomUUID(), components: ["silicone"],
    ...(install ? { expertInstall: true, expertUserId: EXPERT } : {}),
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

  const queueRow = async (fid: number) => {
    const r = await call("GET", `/api/followups/decision-queue?state=waiting&branchId=${B1}`, S.recv);
    return (r.json?.rows ?? []).find((x: any) => x.followupId === fid) ?? null;
  };

  try {
    console.log("\n── أ. واقعةُ سليمة: التوقيع ثمّ «شراء جزء» بدل «إتمام البيع» ──");
    const a = await patient("سليمة");
    const aEp = Number((await requestExam(a, ["silicone"])).json?.id);
    same("أ.٠ قبل التوقيع: لا تنبيهَ أصفر (المنعُ الأحمر §4.jc يحكم)",
      [(await block(a)).json?.blocked, (await block(a)).json?.decisionPending], [true, false]);
    const signed = await sign(a, aEp);
    const fid = await followupOf(aEp);
    const b1 = await block(a);
    same("أ.١ **بعد التوقيع: لا منع، والتنبيهُ يقول المعاينةَ المنتظرة الحسمَ بجزئها**",
      [signed.status, b1.json?.blocked, b1.json?.decisionPending, b1.json?.decisions?.map((d: any) => d.followupId),
        /السليكون/.test(b1.json?.decisionMessage ?? "")], [200, false, true, [fid], true]);
    same("أ.٢ والبطاقةُ في الطابور بلا سطرٍ أصفر بعد", [Boolean(await queueRow(fid)), (await queueRow(fid))?.laterPartSaleAt], [true, null]);
    const sale = await sellSilicone(a, true);
    check(sale.status === 201, "أ.٣ **«شراء جزء» لا يُمنع** — التنبيهُ في الواجهة وحدها", JSON.stringify(sale.json));
    const row = await queueRow(fid);
    same("أ.٤ **والبطاقةُ باقيةٌ وتحمل لحظةَ البيع بعد المعاينة** — فيعرف الموظّفُ أنّ المخرجَ «إلغاء الحسم»",
      [Boolean(row), typeof row?.laterPartSaleAt === "string", (await block(a)).json?.decisionPending], [true, true, true]);
    const cancel = await call("POST", `/api/followups/${fid}/cancel-decision`, S.admin, { reason: "البيع سُجّل من شراء جزء" });
    same("أ.٥ **«إلغاء الحسم» يُخرجها ويطفئ التنبيه**",
      [cancel.status, Boolean(await queueRow(fid)), (await block(a)).json?.decisionPending], [200, false, false]);
    const cardOf = async (pid: number, f: number) =>
      ((await call("GET", `/api/followups/patient/${pid}`, S.recv)).json ?? []).find((x: any) => x.id === f);
    const saleOrder = Number((await q(`SELECT id FROM prosthetic_work_orders WHERE patient_id = $1`, [a])).rows[0]?.id);
    const aCard = await cardOf(a, fid);
    same("أ.٦ **بطاقةُ الجهاز المُلغى حسمُه تقول أمرَ التصنيع على الجهاز الآخر وخبيرَه** (لا «لم يُختَر بعد» بلا تفسير)",
      [aCard?.status, aCard?.elsewhereWorkOrders?.map((o: any) => [o.orderId, o.expertUserId, o.stage, typeof o.expertName])],
      ["closed_decision_cancelled", [[saleOrder, EXPERT, "order_received", "string"]]]);
    check(saleOrder > 0, "أ.٦ب والأمرُ موجودٌ فعلاً", String(saleOrder));

    console.log("\n── ب. «إتمام البيع» من البطاقة — لا تنبيهَ بعده ──");
    const b = await patient("حسن");
    const bEp = Number((await requestExam(b, ["silicone"])).json?.id);
    await sign(b, bEp);
    const bf = await followupOf(bEp);
    const ok = await call("POST", `/api/followups/${bf}/complete-sale`, S.recv, { originalPrice: 400_000, discountAmount: 0, deviceSpecs: SPECS });
    same("ب.١ **بعد «إتمام البيع» لا معاينةَ تنتظر ولا تنبيه**",
      [ok.status, (await block(b)).json?.decisionPending, Boolean(await queueRow(bf))], [200, false, false]);
    const bCard = ((await call("GET", `/api/followups/patient/${b}`, S.recv)).json ?? []).find((x: any) => x.id === bf);
    same("ب.٢ **البيعُ المتمَّم لا يحمل سطرَ «الجهاز الآخر»**", [bCard?.status, bCard?.elsewhereWorkOrders], ["converted", []]);

    console.log("\n── د. حسمٌ مُلغى بلا بيعٍ بعده — لا سطر ──");
    const d = await patient("علي");
    const dEp = Number((await requestExam(d, ["silicone"])).json?.id);
    await sign(d, dEp);
    const df = await followupOf(dEp);
    const dc = await call("POST", `/api/followups/${df}/cancel-decision`, S.admin, { reason: "المريض لم يعد" });
    const dCard = ((await call("GET", `/api/followups/patient/${d}`, S.recv)).json ?? []).find((x: any) => x.id === df);
    same("د.١ **إلغاءُ حسمٍ بلا أمرٍ على جهازٍ آخر لا يخترع سطراً**", [dc.status, dCard?.status, dCard?.elsewhereWorkOrders],
      [200, "closed_decision_cancelled", []]);

    console.log("\n── ج. بيعٌ قبل المعاينة لا يُقال «بعدها» ──");
    const c = await patient("زينب");
    const early = await sellSilicone(c);
    const cEp = Number((await requestExam(c, ["knee"])).json?.id);
    await sign(c, cEp);
    const cf = await followupOf(cEp);
    same("ج.١ **السليكونُ المبيعُ قبل الطلب لا يكتب السطرَ الأصفر على معاينة الركبة**",
      [early.status, Boolean(await queueRow(cf)), (await queueRow(cf))?.laterPartSaleAt, (await block(c)).json?.decisionPending],
      [201, true, null, true]);
    } finally {
    httpServer.close();
    await cleanup();
    await pool.end();
  }
  console.log(failures === 0 ? "\n✅ كلّ التأكيدات نجحت" : `\n❌ ${failures} تأكيداً سقط`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
