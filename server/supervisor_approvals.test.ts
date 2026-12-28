// **أوامرُ المشرف العام للعلاج الطبيعي باعتماد المسؤول** (§4.kk، ترحيل ٢٥٣) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:supervisor-approvals`.
//
//   • **أ**: ما كان يفعله مباشرةً (حذفٌ وإلغاءٌ وخصم) لا يُنفَّذ ويصير طلباً بسببه؛ والسببُ يُسأل حين لا يصل.
//   • **ب**: ما كان للمسؤول وحده يصير طلباً — والمعاينةُ قبله تُفتح له. وما يبقى للمسؤول وحده بقراره لا يُفتح.
//   • **ج**: الاعتمادُ ينفّذ الأمرَ بنقطته مرّةً واحدة، وجلسةُ المسؤول كما هي؛ والرفضُ لا يغيّر شيئاً؛ والتبدّلُ بعد الطلب ٤٠٩.
//   • **د**: النطاق: مديرٌ آخر، وفرعٌ بلا علاجٍ طبيعيّ، ومريضُ أطراف، والسعرُ الكامل — كما كانت.
//   • **هـ**: طلباتُه لا تتحوّل إلى مديرٍ آخر بعد المهلة — ولا ما تحوّل قبل هذا القرار.
//   • **و**: الحذفُ النهائيّ والدمجُ مع صفوف الطلبات.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { runApprovalEscalationOnce } from "./approval_escalation/store";
import { REQUEST_CREATED_TOPICS, supervisorRequestsBadge } from "./supervisor_approvals/routes";
import { hasOddRowId } from "./supervisor_approvals/rules";
import { baghdadTodayYmd } from "@shared/visit_date";
import { keyRefreshesForTopics } from "@shared/live_topics";
import { isSupervisorManager } from "@shared/supervisor_approval";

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
const check = (c: boolean, msg: string, detail = "") => same(msg, c ? true : `false ${detail}`, true);

const PORT = 6913;
const BASE = `http://127.0.0.1:${PORT}`;
//  الدفترُ والمشترياتُ تعرف مركزَ العلاج الطبيعي باسمه.
const PC = 9761, DQ = 9762, LIMB = 9763;
const ADMIN = 9981, SUP = 9982, MGR = 9983;
const TODAY = baghdadTodayYmd();
const YESTERDAY = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const BEFORE = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);

const supPerms = { canSupervisePhysio: true, canDeletePatients: true, canDeleteVisits: true, canAddPatients: true, canEditPatients: true, canViewPatients: true,
  canViewPayments: true, canApproveDiscount: true, canManageAccounting: true };
const S: Record<string, any> = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: PC, accessibleBranches: [PC, DQ, LIMB], displayName: "المالك", permissions: {} },
  sup: { userId: SUP, role: "branch_manager", isAdmin: false, branchId: PC, accessibleBranches: [PC], displayName: "المشرف", permissions: supPerms },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: PC, accessibleBranches: [PC], displayName: "مديرٌ آخر", permissions: { ...supPerms, canSupervisePhysio: false } },
};
S.supLimb = { ...S.sup, branchId: LIMB, accessibleBranches: [LIMB] };

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> { return (await pool.query(text, params)).rows as T[]; }
let lastSession: any = null;
async function http(method: string, path: string, session: any, body?: any, reason?: string) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64"),
      ...(reason ? { "x-approval-reason": encodeURIComponent(reason) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const who = () => { const b = lastSession?.branchSession; return { admin: b?.isAdmin, branch: b?.branchId, user: b?.userId, name: b?.displayName }; };
const sent = (r: any) => [r.status, r.body?.code];
const SENT = [409, "sent_for_approval"];
const openOf = async (action: string) => (await q(`SELECT * FROM supervisor_action_requests WHERE action = $1 AND status = 'pending' ORDER BY id DESC LIMIT 1`, [action]))[0] ?? null;
const statusOf = async (id: number) => (await q(`SELECT status FROM supervisor_action_requests WHERE id = $1`, [id]))[0]?.status;
const approve = (id: number, s = S.admin, note?: string) => http("POST", `/api/supervisor-requests/${id}/approve`, s, { note });

let seq = 0;
async function patient(branch: number, kind: "physio" | "limb" = "physio", name = "مريض") {
  seq++;
  const [p] = await q(`INSERT INTO patients (name, age, medical_condition, branch_id, is_physiotherapy, is_amputee, is_medical_support, total_cost, referral_source)
    VALUES ($1, '30', 'x', $2, $3, $4, false, 0, 'اختبار-مشرف') RETURNING id`, [`${name} ${seq}`, branch, kind === "physio", kind === "limb"]);
  const [c] = await q(`INSERT INTO patient_cases (patient_id, branch_id, case_type, status, cost) VALUES ($1,$2,$3,'active',0) RETURNING id`,
    [p.id, branch, kind === "physio" ? "physiotherapy" : "prosthetic"]);
  return { id: Number(p.id), caseId: Number(c.id) };
}
const visit = async (p: { id: number; caseId: number }, branch: number, details = "زيارة") =>
  Number((await q(`INSERT INTO visits (patient_id, branch_id, case_id, details, treatment_type) VALUES ($1,$2,$3,$4,'روبوت') RETURNING id`, [p.id, branch, p.caseId, details]))[0].id);
const pay = async (p: { id: number; caseId: number }, branch: number, amount: number) =>
  Number((await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount) VALUES ($1,$2,$3,$4) RETURNING id`, [p.id, branch, p.caseId, amount]))[0].id);
const visitLive = async (id: number) => (await q(`SELECT deleted_at IS NULL AS live FROM visits WHERE id = $1`, [id]))[0]?.live;

async function main() {
  await q(`INSERT INTO branches (id, name) VALUES ($1,'مركز بغداد للعلاج الطبيعي'),($2,'ذي قار اختبار'),($3,'كربلاء اختبار') ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`, [PC, DQ, LIMB]);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = ANY($1::int[])`, [[PC, DQ, LIMB]]);
  await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) SELECT d.id, b, true FROM devices d, unnest(ARRAY[${PC},${DQ}]) b`);
  for (const [id, role, name, sup] of [[ADMIN, "admin", "المالك", false], [SUP, "branch_manager", "المشرف", true], [MGR, "branch_manager", "مديرٌ آخر", false]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_supervise_physio,can_request_reserve_withdrawal,can_add_patients,can_approve_discount,can_delete_visits,can_delete_patients,can_edit_patients,can_view_payments,can_manage_accounting)
      VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,$7,true,true,true,true,true,true,true,true) ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, can_supervise_physio = EXCLUDED.can_supervise_physio`,
      [id, `sar_u${id}`, name, role, PC, JSON.stringify([PC, DQ, LIMB]), sup]);
  }

  const app = express();
  app.use(express.json());
  app.use((r: any, res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    //  كوسيط الجلسات: يقرأ الجلسةَ لحظةَ نهاية الردّ الفعليّة.
    const end = res.end.bind(res);
    (res as any).end = (...a: any[]) => { lastSession = r.session; return (end as any)(...a); };
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => (args.length === 1 && typeof args[0] === "function" && args[0].name === "session" ? app : realUse(...(args as [any])));
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    same("القاعدة: مديرٌ يحمل العلَم وحده — من الجلسة ومن الصفّ، وبدورٍ إضافيّ",
      [isSupervisorManager(S.sup), isSupervisorManager(S.mgr), isSupervisorManager(S.admin), isSupervisorManager({ role: "branch_manager", can_supervise_physio: true }),
        isSupervisorManager({ role: "physio_specialist", permissions: { canSupervisePhysio: true } }),
        isSupervisorManager({ role: "physio_specialist", roles: ["physio_specialist", "branch_manager"], permissions: { canSupervisePhysio: true } })],
      [true, false, false, true, false, true]);

    // ── أ ─────────────────────────────────────────────────────────────────────────────────────────────
    const p1 = await patient(PC);
    const v1 = await visit(p1, PC, "زيارةُ الاختبار");
    const noReason = await http("DELETE", `/api/visits/${v1}`, S.sup);
    same("أ١: حذفُ زيارةٍ بلا سبب ⟵ يُسأل عنه، ولا طلبَ يُسجَّل", [sent(noReason), noReason.body?.title, await openOf("visit_delete")], [[409, "supervisor_reason_required"], "حذف زيارة", null]);
    same("أ٢: ومع السبب يُرسَل ولا يُحذف شيء", [sent(await http("DELETE", `/api/visits/${v1}`, S.sup, undefined, "سُجّلت مرّتين")), await visitLive(v1)], [SENT, true]);
    const rv = await openOf("visit_delete");
    same("أ٣: الطلبُ بسببه ومريضه وفرعه وطالبه", [rv.reason, rv.patient_id, rv.branch_id, rv.requested_by, rv.lines.includes("الوصف: زيارةُ الاختبار")], ["سُجّلت مرّتين", p1.id, PC, SUP, true]);
    const again = await http("DELETE", `/api/visits/${v1}`, S.sup, undefined, "ثانيةً");
    same("أ٤: والمكرَّرُ لا يفتح طلباً ثانياً", [sent(again), again.body.already, (await q(`SELECT COUNT(*)::int n FROM supervisor_action_requests WHERE action='visit_delete'`))[0].n], [SENT, true, 1]);
    same("أ٥: ومسارٌ بحالة أحرفٍ أو شرطةٍ مختلفة لا يفوت البوّابة", [sent(await http("DELETE", `/API/Visits/${v1}/`, S.sup, undefined, "التفاف")), await visitLive(v1)], [SENT, true]);
    const del = await http("DELETE", `/api/patients/${p1.id}`, S.sup, { reason: "ملفٌّ مكرَّر" });
    same("أ٦: حذفُ ملفّ المريض (وسببُه في جسمه) طلبٌ والملفُّ قائم", [sent(del), (await q(`SELECT deleted_at FROM patients WHERE id=$1`, [p1.id]))[0].deleted_at], [SENT, null]);
    const disc = { serviceType: "additional_therapy", treatmentEntries: [{ treatmentType: "روبوت", sessionCount: 2 }],
      serviceCost: 150000, initialPayment: 50000, submissionToken: `sar-${Date.now()}`, discount: { finalPrice: 100000, reason: "humanitarian", note: "حالةٌ صعبة" } };
    const pd = await patient(PC);
    const dr = await http("POST", `/api/patients/${pd.id}/new-service`, S.sup, disc);
    const rd = await openOf("discount_service");
    same("أ٧: خصمُ جلسات العلاج الطبيعي طلبٌ بسعرَيه بلا كلفةٍ تُكتب", [sent(dr), rd?.lines.some((l: string) => /150,000.*100,000/.test(l)), (await q(`SELECT total_cost FROM patients WHERE id=$1`, [pd.id]))[0].total_cost], [SENT, true, 0]);
    //  الجسمُ الذي يحمل الحقلين لا يُري البوّابةَ أسطراً غيرَ ما يبيعه كاتبُ النقطة.
    const robot = (n: number) => [{ treatmentType: "روبوت", sessionCount: n }];
    const px = await patient(PC);
    const costOf = async (id: number) => (await q(`SELECT total_cost FROM patients WHERE id=$1`, [id]))[0].total_cost;
    const two = await http("POST", `/api/patients/${px.id}/price-physio`, S.sup, { treatmentEntries: robot(1), entries: robot(2), discount: { finalPrice: 75000, reason: "humanitarian", note: "x" } });
    same("أ٧ب: و«كلفة العلاج الطبيعي» تُقاس بأسطرها هي ولو حمل الجسمُ الحقلَ الآخر", [sent(two), await costOf(px.id)], [SENT, 0]);
    const rev = await http("POST", `/api/patients/${px.id}/new-service`, S.sup, { ...disc, entries: robot(1), submissionToken: `sar-two-${Date.now()}`, discount: { finalPrice: 75000, reason: "humanitarian", note: "x" } });
    same("أ٧ج: و«خدمة جديدة» كذلك", [sent(rev), await costOf(px.id)], [SENT, 0]);
    const gift = await http("POST", `/api/patients/${px.id}/price-physio`, S.sup, { entries: [...robot(2), { ...robot(1)[0], isFree: 1 }], discount: { finalPrice: 225000, reason: "humanitarian", note: "x" } });
    same("أ٧د: والهديةُ تُحسب كما يحسبها الكاتب", [sent(gift), await costOf(px.id)], [SENT, 0]);
    const close = await http("POST", `/api/patients/${pd.id}/case-type/physiotherapy/close`, S.sup, { reason: "انتهى" });
    same("أ٨: وإغلاقُ القسم طلب", sent(close), SENT);

    //  رقمٌ بصيغةٍ تقبلها النقطة ولا تطابقها القواعد لا يمرّ بلا اعتماد.
    const vo = await visit(px, PC);
    const odd: number[] = [];
    for (const id of [`${vo}.0`, `+${vo}`, `0x${vo.toString(16)}`, `${vo}abc`, `%20${vo}`]) odd.push((await http("DELETE", `/api/visits/${id}`, S.sup, undefined, "صيغةٌ أخرى")).status);
    same("أ٩: ورقمُ الصفّ بصيغةٍ أخرى يُردّ ولا يُحذف شيء", [odd, await visitLive(vo)], [[400, 400, 400, 400, 400], true]);
    same("أ٩ب: وما ليس رقماً يمرّ إلى بابه", [hasOddRowId("DELETE", "/api/visits/bulk"), hasOddRowId("DELETE", "/api/visits/12"), hasOddRowId("DELETE", "/api/visits/1e2")], [false, false, true]);
    //  خطّةُ ذي قار وهو في المركز أو في فرعٍ بلا علاجٍ طبيعيّ — نقطةُ الخطط تصلها بعلَمه، فتُحكم بفرعها.
    const pdq = await patient(DQ);
    const plan = async (patientId: number, branch: number) => Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, title_ar, status) VALUES ($1,$2,'خطّةٌ مجرّبة','draft') RETURNING id`, [patientId, branch]))[0].id);
    const planLive = async (id: number) => (await q(`SELECT 1 FROM physio_plans WHERE id=$1`, [id])).length;
    const pl1 = await plan(pdq.id, DQ), pl2 = await plan(pdq.id, DQ);
    const rpl = [await http("DELETE", `/api/physio/plans/${pl1}`, S.sup, undefined, "كُتبت خطأً"), await http("DELETE", `/api/physio/plans/${pl2}`, S.supLimb, undefined, "كُتبت خطأً")];
    same("أ١٠: وخطّةُ فرعٍ آخر طلبٌ من أيّ فرعٍ نشط", [rpl.map(sent), await planLive(pl1), await planLive(pl2)], [[SENT, SENT], 1, 1]);
    const rq = await openOf("plan_delete");
    same("أ١٠ب: والطلبُ بفرع الخطّة، واعتمادُه يحذفها", [rq?.branch_id, (await approve(rq.id)).status, await planLive(pl2)], [DQ, 200, 0]);
    const sess = Number((await q(`INSERT INTO physio_plan_sessions (plan_id, patient_id, branch_id, session_date, shift) VALUES ($1,$2,$3,$4,'morning') RETURNING id`, [pl1, pdq.id, DQ, TODAY]))[0].id);
    const rs = await http("POST", `/api/physio/sessions/${sess}/cancel`, S.sup, { reason: "سُجّلت خطأً" });
    same("أ١١: وإلغاءُ جلسةِ فرعٍ آخر كذلك", [sent(rs), (await q(`SELECT cancelled_at FROM physio_plan_sessions WHERE id=$1`, [sess]))[0].cancelled_at], [SENT, null]);
    const vx = await visit(pdq, PC);
    same("أ١٢: وزيارةٌ في فرعه لمريضٍ لم يعد يصله طلبٌ كذلك", [sent(await http("DELETE", `/api/visits/${vx}`, S.sup, undefined, "خطأ")), await visitLive(vx)], [SENT, true]);

    same("أ١٣: والطلبُ الجديد يُحدِّث القائمتين المفتوحتين والشارة",
      ["/api/supervisor-requests", "/api/supervisor-requests/mine", "/api/sidebar/badges"].map((k) => keyRefreshesForTopics([k], REQUEST_CREATED_TOPICS)), [true, true, true]);

    const attachedDoc = async (removed: boolean) => {
      const id = Number((await q(`INSERT INTO documents (patient_id, document_type, file_name, file_url) VALUES ($1,'report','تقرير','/x') RETURNING id`, [p1.id]))[0].id);
      await q(`INSERT INTO physio_exam_attachments (patient_id, document_id, kind, mime_type, size_bytes, sha256, removed_at) VALUES ($1,$2,'report','application/pdf',1,'x',$3)`, [p1.id, id, removed ? new Date() : null]);
      return id;
    };
    const docLive = async (id: number) => (await q(`SELECT 1 FROM documents WHERE id=$1`, [id])).length;
    const [dGone, dUsed] = [await attachedDoc(true), await attachedDoc(false)];
    const rGone = await http("DELETE", `/api/documents/${dGone}`, S.sup, undefined, "مكرّر"), rUsed = await http("DELETE", `/api/documents/${dUsed}`, S.sup);
    same("أ١٤: مستندٌ أُزيل من المعاينة يُطلب حذفُه، والمرفقُ القائم يردّه بابُه", [sent(rGone), await docLive(dGone), rUsed.status, rUsed.body?.code, await docLive(dUsed)],
      [SENT, 1, 409, "document_is_exam_attachment", 1]);

    // ── ب ─────────────────────────────────────────────────────────────────────────────────────────────
    same("ب١: معاينةُ حذف القسم تُفتح له على العلاج الطبيعي وحده",
      [(await http("GET", `/api/patients/${p1.id}/case-type/physiotherapy/removal-preview`, S.sup)).status, (await http("GET", `/api/patients/${p1.id}/case-type/prosthetic/removal-preview`, S.sup)).status,
        (await http("GET", `/api/patients/${p1.id}/case-type/physiotherapy/removal-preview`, S.mgr)).status], [200, 403, 403]);
    same("ب٢: «إتاحة الملفّ» تظهر له ولا تظهر لمديرٍ آخر", [(await http("GET", `/api/patients/${p1.id}/branch-access`, S.sup)).body.canManage, (await http("GET", `/api/patients/${p1.id}/branch-access`, S.mgr)).body.canManage], [true, false]);
    const shared = await patient(LIMB, "physio", "ملفٌّ متاح");
    const narrow = (x: any) => ({ ...x, accessibleBranches: [PC] });
    const preview = async (x: any) => { const r = await http("GET", `/api/patient-trash/delete-preview/${shared.id}`, narrow(x)); return [r.status, r.body?.mayDelete ?? null, r.body?.needsApproval ?? null]; };
    const beforeShare = await preview(S.sup);
    await q(`INSERT INTO patient_branch_access (patient_id, branch_id) VALUES ($1,$2)`, [shared.id, PC]);
    same("ب٢ب: ومعاينةُ حذف ملفٍّ سُجّل في فرعٍ آخر وأُتيح لفرعه تُفتح له وحده", [beforeShare, await preview(S.sup), await preview(S.mgr)], [[403, null, null], [200, true, true], [403, null, null]]);
    same("ب٢ج: وحذفُه طلب", sent(await http("DELETE", `/api/patients/${shared.id}`, narrow(S.sup), { reason: "مكرّر" })), SENT);
    await q(`DELETE FROM supervisor_action_requests WHERE patient_id=$1`, [shared.id]);
    same("ب٣: ومنحُها طلبٌ بلا صفّ", [sent(await http("POST", `/api/patients/${p1.id}/branch-access`, S.sup, { branchId: DQ })), (await q(`SELECT COUNT(*)::int n FROM patient_branch_access WHERE patient_id=$1`, [p1.id]))[0].n], [SENT, 0]);
    same("ب٤: وبدايةُ دفتر العلاج الطبيعي طلب", [sent(await http("POST", "/api/cash-book/opening", S.sup, { branchId: PC, book: "physio", openingDate: BEFORE, cash: 1000 })), (await q(`SELECT COUNT(*)::int n FROM cash_book_openings WHERE branch_id=$1`, [PC]))[0].n], [SENT, 0]);
    same("ب٥: ما يبقى للمسؤول وحده لا يُفتح ولا يصير طلباً — المستخدمون والحذفُ النهائيّ وقاصةُ الدكتور",
      [(await http("PATCH", `/api/admin/users/${MGR}`, S.sup, { displayName: "x" })).status, (await http("POST", `/api/patient-trash/${p1.id}/purge`, S.sup, {})).body?.code ?? null,
        (await http("GET", "/api/dr-box", S.sup)).status === 200, (await q(`SELECT COUNT(*)::int n FROM supervisor_action_requests WHERE path ILIKE '%admin/users%' OR path ILIKE '%purge%' OR path ILIKE '%dr%box%'`))[0].n],
      [403, null, false, 0]);

    // ── ج ─────────────────────────────────────────────────────────────────────────────────────────────
    same("ج١: لا يقرّر غيرُ المسؤول ولا يقرأ القائمة — وصاحبُها يرى طلباته", [(await approve(rv.id, S.sup)).status, (await approve(rv.id, S.mgr)).status, (await http("GET", "/api/supervisor-requests", S.sup)).status,
      (await http("GET", "/api/supervisor-requests/mine", S.sup)).body.some((r: any) => r.id === rv.id), (await http("GET", "/api/supervisor-requests/mine", S.mgr)).body.length], [403, 403, 403, true, 0]);
    check((await supervisorRequestsBadge({ session: { branchSession: S.admin } }))! >= 5, "ج٢: والشارةُ للمسؤول"); 
    same("ج٢ب: ولا شارةَ لصاحبها", await supervisorRequestsBadge({ session: { branchSession: S.sup } }), null);
    const [a1, a2] = await Promise.all([approve(rv.id), approve(rv.id)]);
    same("ج٣: اعتمادان معاً ⟵ تنفيذٌ واحد", [[a1.status, a2.status].sort(), await visitLive(v1), await statusOf(rv.id)], [[200, 409], false, "approved"]);
    same("ج٤: وجلسةُ المسؤول تعود كما هي", (await approve(999999), who()), { admin: true, branch: PC, user: ADMIN, name: "المالك" });
    const ap = await approve(rd.id);
    same("ج٥: اعتمادُ الخصم يكتب الكلفةَ المخفَّضة — وجلسةُ المسؤول كما هي بعده", [ap.status, ap.body, (await q(`SELECT total_cost FROM patients WHERE id=$1`, [pd.id]))[0].total_cost, who()], [200, { ok: true }, 100000, { admin: true, branch: PC, user: ADMIN, name: "المالك" }]);
    same("ج٦: وإغلاقُ القسم تبدّل بعد الطلب ⟵ ٤٠٩ ويبقى معلَّقاً", [(await approve((await openOf("case_close")).id)).body?.code, (await openOf("case_close"))?.patient_id], ["request_drift", pd.id]);
    const cc = await openOf("case_close");
    same("ج٧: والرفضُ يُغلقه بلا أثر، ولا يُقرَّر ثانيةً", [(await http("POST", `/api/supervisor-requests/${cc.id}/reject`, S.admin, { note: "لاحقاً" })).status, await statusOf(cc.id), (await approve(cc.id)).status,
      (await q(`SELECT status FROM patient_cases WHERE id=$1`, [pd.caseId]))[0].status], [200, "rejected", 409, "active"]);
    const rp = await openOf("patient_trash");
    same("ج٨: حذفُ الملفّ تبدّل (حُذفت زيارتُه) ⟵ ٤٠٩ والملفُّ قائم", [(await approve(rp.id)).body?.code, (await q(`SELECT deleted_at FROM patients WHERE id=$1`, [p1.id]))[0].deleted_at], ["request_drift", null]);
    await http("POST", `/api/supervisor-requests/${rp.id}/reject`, S.admin, {});
    await http("DELETE", `/api/patients/${p1.id}`, S.sup, { reason: "ملفٌّ مكرَّر" });
    same("ج٩: وطلبٌ جديد يُعتمد ⟵ الملفُّ في المحذوفات", [(await approve((await openOf("patient_trash")).id)).status, (await q(`SELECT deleted_at IS NOT NULL t FROM patients WHERE id=$1`, [p1.id]))[0].t], [200, true]);
    const op = await openOf("cash_opening");
    same("ج١٠: بدايةُ الدفتر باعتماده تُكتب كما طُلبت", [(await approve(op.id)).status, (await q(`SELECT opening_date::text d, cash_balance cash FROM cash_book_openings WHERE branch_id=$1 AND book='physio'`, [PC]))[0]], [200, { d: BEFORE, cash: 1000 }]);
    const sheet = (await http("GET", `/api/cash-book?branchId=${PC}&book=physio&date=${YESTERDAY}`, S.sup)).body;
    same("ج١١: وفي يومٍ مضى يطلب السطرَ ولا يكتبه، ومديرٌ آخر لا يطلبه", [sheet.canWrite, sheet.canRequestRow, sheet.supervisorRequests, (await http("GET", `/api/cash-book?branchId=${PC}&book=physio&date=${YESTERDAY}`, S.mgr)).body.canRequestRow], [false, true, true, false]);
    const row = { branchId: PC, book: "physio", date: YESTERDAY, kind: "income_other", amount: 5000, note: "وارد أمس" };
    same("ج١٢: السطرُ ليوم أمس طلبٌ يُعتمد فيُكتب", [sent(await http("POST", "/api/cash-book/rows", S.sup, row)), (await approve((await openOf("cash_row")).id)).status,
      (await q(`SELECT COUNT(*)::int n FROM cash_book_entries WHERE branch_id=$1 AND amount=5000`, [PC]))[0].n], [SENT, 200, 1]);
    same("ج١٣: وسطرُ اليوم يكتبه مباشرةً كما كان", [(await http("POST", "/api/cash-book/rows", S.sup, { ...row, date: TODAY, amount: 7000 })).status, (await q(`SELECT COUNT(*)::int n FROM cash_book_entries WHERE branch_id=$1 AND amount=7000`, [PC]))[0].n], [200, 1]);
    //  خطأُ النقطة نفسِها: يعود الطلبُ معلَّقاً بنصّ الخطأ.
    const pe = await patient(PC); const pyId = await pay(pe, PC, 40000);
    await http("POST", `/api/patients/${pe.id}/case-type/physiotherapy/close`, S.sup, { reason: "انتهى", refundAmount: 90000, refundReason: "x" });
    const bad = await approve((await openOf("case_close")).id);
    const badRow = await openOf("case_close");
    same("ج١٤: وما يردّه بابُه يبقى معلَّقاً بسببه ولا شيءَ نُفّذ", [bad.status >= 400, bad.body?.code, Boolean(badRow?.last_error), (await q(`SELECT status FROM patient_cases WHERE id=$1`, [pe.caseId]))[0].status], [true, "execution_failed", true, "active"]);
    same("ج١٥: سطورُ التدقيق: الطلبُ باسم المشرف والاعتمادُ باسم المسؤول",
      (await q(`SELECT action, user_id FROM audit_log WHERE entity_type='supervisor_request' AND entity_id=$1 ORDER BY id`, [rv.id])).map((r) => [r.action, r.user_id]), [["request", SUP], ["approve", ADMIN]]);
    same("ج١٦: والتنبيهُ يصل صاحبَ الطلب بقراره", (await q(`SELECT target_user_ids FROM staff_notification_outbox WHERE event_type='payment_correction_decided' AND text LIKE $1`, [`%#${rv.id})%`])).map((r) => r.target_user_ids), [[SUP]]);
    void pyId;

    // ── د ─────────────────────────────────────────────────────────────────────────────────────────────
    const pm = await patient(PC); const vm = await visit(pm, PC);
    same("د١: مديرٌ بلا العلَم يحذف مباشرةً كما كان", [(await http("DELETE", `/api/visits/${vm}`, S.mgr)).status < 300, await visitLive(vm)], [true, false]);
    const pl = await patient(LIMB); const vl = await visit(pl, LIMB);
    same("د٢: والمشرفُ في فرعٍ بلا علاجٍ طبيعيّ كما كان", [(await http("DELETE", `/api/visits/${vl}`, S.supLimb)).status < 300, await visitLive(vl)], [true, false]);
    const limb = await patient(PC, "limb"); const vb = await visit(limb, PC);
    same("د٣: وزيارةُ مريض أطرافٍ كما كانت", [(await http("DELETE", `/api/visits/${vb}`, S.sup)).status < 300, await visitLive(vb)], [true, false]);
    const full = await patient(PC);
    const { discount: _d, ...noDisc } = disc;
    const fr = await http("POST", `/api/patients/${full.id}/new-service`, S.sup, { ...noDisc, submissionToken: `sar-full-${Date.now()}` });
    same("د٤: والبيعُ بالسعر الكامل مباشرٌ بلا اعتماد", [fr.status < 300, (await q(`SELECT total_cost FROM patients WHERE id=$1`, [full.id]))[0].total_cost], [true, 150000]);
    same("د٥: والمسؤولُ ينفّذ مباشرةً", [(await http("DELETE", `/api/visits/${await visit(full, PC)}`, S.admin)).status < 300], [true]);

    // ── ز ── المالُ والتاريخ (قرارُ المالك ٢٠٢٦-١٢-٢٨): الجلساتُ المهداة وتعديلُ الأقساط وتاريخُ التسجيل
    const supPay = { ...S.sup, permissions: { ...S.sup.permissions, canAddPayments: true } };
    const g1 = await patient(PC);
    await q(`UPDATE patients SET total_cost=750000 WHERE id=$1`, [g1.id]); await q(`UPDATE patient_cases SET cost=750000 WHERE id=$1`, [g1.caseId]);
    const payRows = async (id: number) => (await q(`SELECT amount, session_count n, is_free_sessions f, date::date::text d FROM payments WHERE patient_id=$1 ORDER BY id`, [id]));
    const paidEntry = { treatmentType: "روبوت", sessionCount: 10, cost: 750000 }, giftEntry = { treatmentType: "روبوت", sessionCount: 4, cost: 0, isFree: true };
    const payBody = (id: number, entries: any[], extra: any = {}) => ({ patientId: id, branchId: PC, amount: 750000, date: `${TODAY}T10:00:00`, paymentTreatmentType: "روبوت", sessionCount: 14, treatmentEntries: entries, ...extra });
    const gp = await http("POST", "/api/payments", supPay, payBody(g1.id, [paidEntry, giftEntry]));
    const gr = await openOf("gift_payment");
    same("ز١: دفعةٌ معها جلساتٌ مهداة طلبٌ ولا يُكتب منها شيء", [sent(gp), (await payRows(g1.id)).length, gr?.patient_id, gr?.lines], [SENT, 0, g1.id, ["روبوت: 10 جلسة", "روبوت: 4 جلسة (مهداة)", "المدفوع معها: 750,000 د.ع", `تاريخ الدفعة: ${TODAY}`]]);
    same("ز٢: واعتمادُه يكتب المدفوعَ بتاريخه والهديةَ بلا مبلغ", [(await approve(gr.id)).status, await payRows(g1.id)],
      [200, [{ amount: 750000, n: 10, f: false, d: TODAY }, { amount: 0, n: 4, f: true, d: TODAY }]]);
    const g2 = await patient(PC);
    await q(`UPDATE patients SET total_cost=750000 WHERE id=$1`, [g2.id]); await q(`UPDATE patient_cases SET cost=750000 WHERE id=$1`, [g2.caseId]);
    const forms = [payBody(g2.id, [giftEntry], { amount: 0 }), payBody(g2.id, [], { amount: 0, isFreeSessions: true }), payBody(g2.id, [paidEntry], { isFreeSessions: true }), payBody(g2.id, [], { amount: 0 }),
      //  حقلٌ تتجاهله النقطة، وهديةُ جهازٍ مع هدية العلاج الطبيعي — لا يفتحان باباً مباشراً.
      payBody(g2.id, [giftEntry], { amount: 0, deviceEpisodeId: "ignored" }), payBody(g2.id, [giftEntry, { ...giftEntry, treatmentType: "طرف صناعي" }], { amount: 0 })];
    const fr2: any[] = []; for (const b of forms) fr2.push(sent(await http("POST", "/api/payments", supPay, b)));
    same("ز٣: وكلُّ صيغةٍ تكتب هديةً أو جلساتٍ بلا مبلغ كذلك", [fr2, (await payRows(g2.id)).length], [forms.map(() => SENT), 0]);
    same("ز٤: والدفعةُ بلا هدية مباشرةٌ كما كانت، وهديةُ مديرٍ آخر كذلك",
      [(await http("POST", "/api/payments", supPay, payBody(g2.id, [{ ...paidEntry, cost: 100000 }], { amount: 100000 }))).status,
        (await http("POST", "/api/payments", { ...S.mgr, permissions: { ...S.mgr.permissions, canAddPayments: true } }, payBody(g2.id, [giftEntry], { amount: 0 }))).status], [201, 201]);
    const settle = await http("POST", "/api/payments", supPay, { patientId: g2.id, branchId: PC, amount: 5000, settleCaseId: g2.caseId, isFreeSessions: true });
    same("ز٥: وسدادُ المتبقي ليس هدية", sent(settle), [400, undefined]);
    const g3 = await patient(PC);
    const gs = await http("POST", `/api/patients/${g3.id}/new-service`, S.sup, { serviceType: "additional_therapy", treatmentEntries: [{ treatmentType: "روبوت", sessionCount: 2 }, { treatmentType: "روبوت", sessionCount: 1, isFree: true }], serviceCost: 150000, initialPayment: 150000, submissionToken: `sar-gift-${Date.now()}` });
    const gsr = await openOf("discount_service");
    same("ز٦: وجلساتٌ مهداة في «خدمة جديدة» بلا خصم طلب", [sent(gs), await costOf(g3.id), gsr?.lines], [SENT, 0, ["روبوت: 2 جلسة", "روبوت: 1 جلسة (مهداة)", "الكلفة: 150,000 د.ع", "المدفوع الآن: 150,000 د.ع — يُقيَّد يوم الاعتماد"]]);
    same("ز٧: واعتمادُه يبيعها بهديتها", [(await approve(gsr.id)).status, await costOf(g3.id), (await payRows(g3.id)).map((r) => [r.amount, r.n, r.f])], [200, 150000, [[150000, 2, false], [0, 1, true]]]);
    const g4 = await patient(PC);
    same("ز٨: وفي «كلفة العلاج الطبيعي» كذلك", [sent(await http("POST", `/api/patients/${g4.id}/price-physio`, S.sup, { entries: [{ treatmentType: "روبوت", sessionCount: 2 }, { treatmentType: "روبوت", sessionCount: 1, isFree: 1 }] })), await costOf(g4.id)], [SENT, 0]);
    same("ز٩: والكلفةُ بلا هدية مباشرة", [(await http("POST", `/api/patients/${g4.id}/price-physio`, S.sup, { entries: [{ treatmentType: "روبوت", sessionCount: 2 }] })).status < 300, await costOf(g4.id)], [true, 150000]);

    const inst = async (p: { id: number; caseId: number }, branch: number) => Number((await q(`INSERT INTO installment_plans (patient_id, branch_id, case_id, total_amount, installment_amount, number_of_installments, start_date, status)
      VALUES ($1,$2,$3,600000,100000,6,$4,'active') RETURNING id`, [p.id, branch, p.caseId, TODAY]))[0].id);
    const instOf = async (id: number) => { const r = (await q(`SELECT installment_amount a, number_of_installments n FROM installment_plans WHERE id=$1`, [id]))[0]; return [r.a, r.n]; };
    const i1 = await inst(g1, PC);
    const edit = { monthlyAmount: 200000, firstDueDate: TODAY, reminderTime: "10:00", guarantorName: "", guarantorPhone: "", notes: "" };
    same("ز١٠: تعديلُ خطّة الأقساط يُسأل عن سببه ثمّ يُرسَل ولا يتغيّر شيء", [(await http("PATCH", `/api/installments/${i1}`, S.sup, edit)).body?.code, sent(await http("PATCH", `/api/installments/${i1}`, S.sup, edit, "طلب المريض")), await instOf(i1)],
      ["supervisor_reason_required", SENT, [100000, 6]]);
    const ir = await openOf("installment_edit");
    same("ز١١: والطلبُ يقول ما تغيّر وحده، واعتمادُه يكتبه", [ir?.lines, (await approve(ir.id)).status, await instOf(i1)], [["مبلغ الخطّة: 600,000 د.ع", "القسط الشهري: 100,000 د.ع ← 200,000 د.ع", "عدد الأقساط: 6 ← 3"], 200, [200000, 3]]);
    same("ز١٢: وحفظٌ بلا تغيير وقيمةٌ خاطئة يصلان بابَهما", [(await http("PATCH", `/api/installments/${i1}`, S.sup, edit)).status, (await http("PATCH", `/api/installments/${i1}`, S.sup, { monthlyAmount: 0 })).status], [200, 400]);
    const lp = await patient(PC, "limb"); const i2 = await inst(lp, PC);
    same("ز١٣: وأقساطُ الأطراف كما كانت", [(await http("PATCH", `/api/installments/${i2}`, S.sup, edit)).status, await instOf(i2)], [200, [200000, 3]]);

    const createdOf = async (id: number) => (await q(`SELECT (created_at + interval '3 hours')::date::text d FROM patients WHERE id=$1`, [id]))[0].d;
    const day0 = await createdOf(g4.id);
    const cd = await http("PUT", `/api/patients/${g4.id}/created-at`, S.sup, { createdAt: `${BEFORE}T01:30:00+03:00` }, "سُجّل متأخراً");
    const cr = await openOf("registration_date");
    same("ز١٤: تغييرُ تاريخ التسجيل طلبٌ والتاريخُ كما هو", [sent(cd), await createdOf(g4.id), cr?.reason, cr?.lines?.[0]?.endsWith(`← ${BEFORE} 01:30`)], [SENT, day0, "سُجّل متأخراً", true]);
    same("ز١٥: واعتمادُه يكتبه", [(await approve(cr.id)).status, await createdOf(g4.id)], [200, BEFORE]);
    //  ونصٌّ بلا منطقة (صفحةٌ قديمة مفتوحة): ما يقرؤه المسؤول هو ما يُكتب — ولو تبدّل اليوم.
    await http("PUT", `/api/patients/${g4.id}/created-at`, S.sup, { createdAt: `${BEFORE}T23:30:00` }, "سُجّل متأخراً");
    const cr2 = await openOf("registration_date"); const shown = String(cr2?.lines?.[0]).split("← ")[1]; await approve(cr2.id);
    same("ز١٥ب: والمعروضُ على المسؤول هو المكتوبُ بتوقيت بغداد", shown, (await q(`SELECT to_char(created_at + interval '3 hours', 'YYYY-MM-DD HH24:MI') t FROM patients WHERE id=$1`, [g4.id]))[0].t);
    same("ز١٦: ومريضُ الأطراف ومديرٌ آخر كما كانا", [(await http("PUT", `/api/patients/${lp.id}/created-at`, S.sup, { createdAt: `${BEFORE}T09:30:00` })).status, (await http("PUT", `/api/patients/${g3.id}/created-at`, S.mgr, { createdAt: `${BEFORE}T09:30:00` })).status], [200, 200]);
    await q(`UPDATE supervisor_action_requests SET status='rejected' WHERE status='pending' AND patient_id=ANY($1)`, [[g1.id, g2.id, g3.id, g4.id, lp.id]]);

    // ── هـ ────────────────────────────────────────────────────────────────────────────────────────────
    await q(`UPDATE system_settings SET setting_value=$1 WHERE setting_key='approval_escalation'`, [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [], since: "2020-01-01T00:00:00Z" })]);
    const mk = async (by: number, amount: number) => Number((await q(`INSERT INTO reserve_withdrawal_requests (branch_id, book, reserve, amount, purpose, requested_by, requested_by_name, requested_at)
      VALUES ($1,'physio','materials',$2,'مواد',$3,'x', now() - interval '3 hours') RETURNING id`, [PC, amount, by]))[0].id);
    //  وطلباتُه المتراكمة الأقدم لا تحجب طلبَ غيره عند حدّ الدورة (٢٠٠).
    await q(`INSERT INTO reserve_withdrawal_requests (branch_id, book, reserve, amount, purpose, requested_by, requested_by_name, requested_at)
      SELECT $1,'physio','materials', 100000 + g,'مواد',$2,'x', now() - interval '5 hours' FROM generate_series(1, 205) g`, [PC, SUP]);
    const wSup = await mk(SUP, 1000), wMgr = await mk(MGR, 2000);
    await runApprovalEscalationOnce();
    same("هـ١: بعد المهلة لا يتحوّل طلبُ المشرف، ويتحوّل طلبُ غيره إليه",
      [(await q(`SELECT COUNT(*)::int n FROM approval_escalations WHERE kind='reserve' AND request_id=$1`, [wSup]))[0].n, (await q(`SELECT manager_user_ids m FROM approval_escalations WHERE kind='reserve' AND request_id=$1`, [wMgr]))[0]?.m], [0, [SUP]]);
    //  ما تحوّل قبل هذا القرار: المديرُ الآخر لا يقرّره.
    await q(`INSERT INTO approval_escalations (kind, request_id, branch_id, manager_user_ids, requested_at, requested_by) VALUES ('reserve', $1, $2, $3, now(), $4)`, [wSup, PC, [MGR], SUP]);
    const byMgr = await http("POST", `/api/reserve-withdrawals/${wSup}/approve`, S.mgr, {});
    same("هـ٢: وما تحوّل سابقاً لا يقرّره مديرٌ آخر", [byMgr.status, (await q(`SELECT status FROM reserve_withdrawal_requests WHERE id=$1`, [wSup]))[0].status], [403, "pending"]);
    same("هـ٣: ولا يظهر في قائمته", [JSON.stringify((await http("GET", "/api/approval-escalations", S.mgr)).body).includes(`"requestId":${wSup},`), JSON.stringify((await http("GET", "/api/approval-escalations", S.admin)).body).includes(`"requestId":${wSup},`)], [false, true]);

    // ── و ─────────────────────────────────────────────────────────────────────────────────────────────
    const dup = await patient(PC, "physio", "مكرَّر"), orig = await patient(PC, "physio", "أصل");
    const vd = await visit(dup, PC); await http("DELETE", `/api/visits/${vd}`, S.sup, undefined, "قديم");
    same("و١: الدمجُ طلبٌ والملفّان قائمان", [sent(await http("POST", "/api/admin/patients/merge", S.sup, { sourceId: dup.id, targetId: orig.id }, "شخصٌ واحد")), (await q(`SELECT COUNT(*)::int n FROM patients WHERE id=ANY($1)`, [[dup.id, orig.id]]))[0].n], [SENT, 2]);
    const mr = await openOf("patient_merge"); const m = await approve(mr.id);
    same("و٢: واعتمادُه يدمج، وطلباتُ الملفّ الزائل تنتقل مرفوضةً", [m.status, (await q(`SELECT COUNT(*)::int n FROM patients WHERE id=$1`, [dup.id]))[0].n, (await q(`SELECT patient_id, status FROM supervisor_action_requests WHERE action='visit_delete' AND target_key=$1`, [String(vd)]))[0]],
      [200, 0, { patient_id: orig.id, status: "rejected" }]);
    await storage.deletePatient(orig.id);
    same("و٣: والحذفُ النهائيّ لملفٍّ له طلبات يمرّ", [(await q(`SELECT COUNT(*)::int n FROM patients WHERE id=$1`, [orig.id]))[0].n, (await q(`SELECT COUNT(*)::int n FROM supervisor_action_requests WHERE patient_id=$1`, [orig.id]))[0].n], [0, 0]);
  } finally {
    httpServer.close();
  }
  console.log(failures === 0 ? "\n✅ كلُّها خضراء" : `\n❌ ${failures} سقطت`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
