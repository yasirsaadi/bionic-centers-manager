// **إسنادُ خطّة Bionic AI بأجزائها والبديلُ لغياب المُسنَد** (ترحيل ٢٠١، §4.hc) — النقاط. كلُّ كتابةٍ بسطر تدقيق (في طبقة البيانات، في معاملتها).
//
//   PUT  /api/physio/plans/:id/part-assignments   — «إسناد» (المعتمِد): { devices?: id|null, exercises?: id|null, reason? }
//   POST /api/physio/part-assignments/seen        — «رآه» المُسنَد: { planId }
//   GET  /api/physio/substitute-candidates        — مرشّحو البديل (المُسنَدُ نفسُه أو المعتمِد): ?assigneeId&planId&part
//   POST /api/physio/substitutes                  — طلبُ بديل (المُسنَد؛ والمعتمِدُ نيابةً عنه يُعتمد حين يُنشأ)
//   POST /api/physio/substitutes/:id/withdraw     — سحبُ الطلب المنتظر (صاحبُه أو المُسنَد)
//   POST /api/physio/substitutes/:id/decide       — قرارُ المعتمِد: { decision: approve|reject, note? }
//   POST /api/physio/substitutes/:id/end          — إنهاءُ بديلٍ معتمَد مبكّراً (المعتمِد أو المُسنَد): { reason }
//   POST /api/physio/substitutes/seen             — رأى القرار: { ids }
//   GET  /api/physio/substitutes?view=pending|decided — طابورُ المعتمِد
//   §4.hj — المرحلةُ الخامسة:
//   POST /api/physio/plans/:id/part-ack           — «قرأتُها» (حاملُ الجزء اليوم، أو يومَ الجلسة السابقة): { part, version, date? }
//   GET  /api/physio/plans/:id/sheets/:sheet      — ورقةُ file|devices|exercises من النسخة النافذة (المعتمِد · حاملو الجزء · الأخصائيُّ لنسخة الملفّ)
//   POST /api/physio/plans/:id/sheets/:sheet/printed — سجلُّ الطباعة: { version } (وطباعةُ حامل الجزء ورقتَه إقرار)
import type { Express } from "express";
import { canApproveProtocols } from "@shared/physio_protocols";
import { canExecutePlans, canPrintPlanSheets } from "@shared/physio_plans";
import { AI_BRAND } from "@shared/ai_brand";
import { canAssignOpusPlans, isPlanPart, type PlanPart } from "@shared/physio_plan_assignment";
import * as assignment from "./assignment";
import * as sheets from "./sheets";
import { withImageUrls } from "../physio_protocols/exercises_store";
import { isPlanSheet, sheetPart } from "@shared/physio_plan_sheets";
import { canClosePlan } from "@shared/physio_plan_assignment";
import { sql } from "drizzle-orm";
import { db } from "../db";
import type { Actor } from "./store";
import { isOpusAwaiting } from "@shared/physio_agent";
import { baghdadTodayYmd } from "@shared/visit_date";
import { planViewPayload } from "./plan_view";

interface Deps {
  loadPlan: (req: any, res: any, id: number | null, opts?: { printRecord?: boolean }) => Promise<{ s: any; row: any } | null>;
  audit: (req: any, s: any, p: { entityId: number; action: string; branchId: number | null; oldValues?: any; newValues?: any; notes?: string }) => Promise<void>;
  actor: (s: any) => Actor;
  sess: (req: any) => any;
  scopeOf: (req: any, s: any) => number[] | null;
  fail: (res: any, e: unknown) => void;
  idOf: (v: unknown) => number | null;
}

export function registerPhysioAssignmentRoutes(app: Express, isAuthenticated: any, d: Deps) {
  const meta = (req: any) => ({ ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null });
  const physioStaff = (res: any, s: any) => {
    if (canExecutePlans(s)) return true;
    res.status(403).json({ error: "لقسم العلاج الطبيعي" });
    return false;
  };
  const partOf = (v: unknown): PlanPart | null | "bad" => (v === undefined || v === null || v === "" ? null : isPlanPart(v) ? v : "bad");

  app.put("/api/physio/plans/:id/part-assignments", isAuthenticated, async (req: any, res) => {
    try {
      const l = await d.loadPlan(req, res, d.idOf(req.params.id));
      if (!l) return;
      if (!canAssignOpusPlans(l.s)) return res.status(403).json({ error: `يُسند خطّةَ ${AI_BRAND} المسؤولُ أو المشرفُ العام`, code: "approver_only" });
      const want: Partial<Record<PlanPart, number | null>> = {};
      for (const part of ["devices", "exercises"] as const) {
        if (!(part in (req.body ?? {}))) continue;
        const v = req.body[part];
        if (v === null) { want[part] = null; continue; }
        const n = Number(v);
        if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: "مُسنَدٌ غير صالح", code: "assignee_invalid" });
        want[part] = n;
      }
      if (!Object.keys(want).length) return res.status(400).json({ error: "لم يتغيّر الإسناد", code: "no_change" });
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : null;
      const r = await assignment.assignParts(l.row.id, want, reason, d.actor(l.s), meta(req));
      const fresh = await assignment.assignmentViewById(l.row.id, { userId: l.s.userId ?? null, approver: canApproveProtocols(l.s), session: l.s, scope: d.scopeOf(req, l.s) });
      res.json({ ...r, assignment: fresh, needsAssignment: fresh.missingParts });
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/part-assignments/seen", isAuthenticated, async (req: any, res) => {
    try {
      const l = await d.loadPlan(req, res, d.idOf(req.body?.planId));
      if (!l) return;
      res.json({ ok: true, parts: await assignment.markAssignmentSeen(l.row.id, d.actor(l.s)) });
    } catch (e) { d.fail(res, e); }
  });

  /** النطاقُ المطلوب وحارساه: المُسنَدُ نفسُه أو المعتمِد، والخطّةُ (إن ذُكرت) تصلها قراءةُ السائل. */
  async function scopeFrom(req: any, res: any, src: any): Promise<{ s: any; assigneeId: number; planId: number | null; part: PlanPart | null } | null> {
    const s = d.sess(req);
    if (!physioStaff(res, s)) return null;
    const approver = canApproveProtocols(s);
    const assigneeId = src?.assigneeId == null || src.assigneeId === "" ? Number(s.userId) : d.idOf(src.assigneeId);
    if (!assigneeId) { res.status(400).json({ error: "مُسنَدٌ غير صالح" }); return null; }
    if (!approver && assigneeId !== Number(s.userId)) { res.status(403).json({ error: "يطلب البديلَ المُسنَدُ نفسُه أو المسؤولُ أو المشرفُ العام", code: "not_assignee" }); return null; }
    const part = partOf(src?.part);
    if (part === "bad") { res.status(400).json({ error: "الجزء: الأجهزة أو التمارين" }); return null; }
    let planId: number | null = null;
    if (src?.planId != null && src.planId !== "") {
      const l = await d.loadPlan(req, res, d.idOf(src.planId));
      if (!l) return null;
      if (l.row.origin !== "opus") { res.status(409).json({ error: `البديلُ لخطط ${AI_BRAND} وحدها`, code: "opus_only" }); return null; }
      planId = l.row.id;
    }
    return { s, assigneeId, planId, part };
  }

  app.get("/api/physio/substitute-candidates", isAuthenticated, async (req: any, res) => {
    try {
      const sc = await scopeFrom(req, res, req.query);
      if (!sc) return;
      res.json(await assignment.substituteCandidates({ assigneeId: sc.assigneeId, planId: sc.planId, part: sc.part }));
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/substitutes", isAuthenticated, async (req: any, res) => {
    try {
      const sc = await scopeFrom(req, res, req.body);
      if (!sc) return;
      const substituteId = d.idOf(req.body?.substituteId);
      if (!substituteId) return res.status(400).json({ error: "اختر البديل", code: "substitute_invalid" });
      const today = assignment.baghdadToday();
      const dateFrom = typeof req.body?.dateFrom === "string" && req.body.dateFrom ? req.body.dateFrom : today;
      const dateTo = typeof req.body?.dateTo === "string" && req.body.dateTo ? req.body.dateTo : dateFrom;
      const row = await assignment.requestSubstitute({ assigneeId: sc.assigneeId, substituteId, planId: sc.planId, part: sc.part, dateFrom, dateTo,
        reason: typeof req.body?.reason === "string" ? req.body.reason : "" }, d.actor(sc.s), meta(req));
      res.status(201).json({ substitution: row });
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/substitutes/seen", isAuthenticated, async (req: any, res) => {
    try {
      const s = d.sess(req);
      if (!physioStaff(res, s)) return;
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 100) : [];
      res.json({ ok: true, marked: await assignment.markSubstitutionsSeen(ids, d.actor(s)) });
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/substitutes/:id/withdraw", isAuthenticated, async (req: any, res) => {
    try {
      const s = d.sess(req);
      if (!physioStaff(res, s)) return;
      const id = d.idOf(req.params.id);
      if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
      res.json({ substitution: await assignment.withdrawSubstitute(id, d.actor(s), meta(req)) });
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/substitutes/:id/decide", isAuthenticated, async (req: any, res) => {
    try {
      const s = d.sess(req);
      if (!canApproveProtocols(s)) return res.status(403).json({ error: "يعتمد البديلَ المسؤولُ أو المشرفُ العام", code: "approver_only" });
      const id = d.idOf(req.params.id);
      if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
      const decision = req.body?.decision === "approve" ? "approve" : req.body?.decision === "reject" ? "reject" : null;
      if (!decision) return res.status(400).json({ error: "القرار: اعتماد أو رفض" });
      const note = typeof req.body?.note === "string" ? req.body.note.slice(0, 1000) : null;
      res.json({ substitution: await assignment.decideSubstitute(id, decision, note, d.actor(s), meta(req)) });
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/substitutes/:id/end", isAuthenticated, async (req: any, res) => {
    try {
      const s = d.sess(req);
      if (!physioStaff(res, s)) return;
      const id = d.idOf(req.params.id);
      if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
      const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : "";
      res.json({ substitution: await assignment.endSubstitute(id, reason, d.actor(s), meta(req)) });
    } catch (e) { d.fail(res, e); }
  });

  app.get("/api/physio/substitutes", isAuthenticated, async (req: any, res) => {
    try {
      const s = d.sess(req);
      if (!canApproveProtocols(s)) return res.status(403).json({ error: "طلباتُ البديل للمسؤول والمشرف العام", code: "approver_only" });
      const view = req.query.view === "decided" ? "decided" : "pending";
      res.json({ view, rows: await assignment.listSubstitutions(view) });
    } catch (e) { d.fail(res, e); }
  });

  // ══ §4.hj — الأوراقُ الثلاث ولافتةُ «نسخةٌ أحدث» ════════════════════════════════════════════════════
  /** خطّةُ Bionic AI مرقّمة النسخ (معتمَدةٌ أو انتهت) — وإلّا ٤٠٩. */
  const opusLive = (res: any, row: any) => {
    if (row.origin !== "opus" || !row.opusVersion || !["approved", "stopped", "graduated"].includes(row.status)) {
      res.status(409).json({ error: `الأوراقُ والإقرارُ لخطّة ${AI_BRAND} المعتمَدة وحدها`, code: "opus_only" });
      return false;
    }
    return true;
  };
  /** **صورُ البطاقات بروابطها** — اللقطةُ تحفظ رمزَ الصورة وحده (`key`)؛ والورقةُ تعرض الصورةَ فتُضاف روابطُها هنا كما في المكتبة (`withImageUrls`). */
  const withSheetImages = (snap: any) => !snap || !Array.isArray(snap.phases) ? snap : {
    ...snap,
    phases: snap.phases.map((p: any) => ({ ...p, exercises: (Array.isArray(p?.exercises) ? p.exercises : []).map((x: any) =>
      x?.card ? { ...x, card: { ...x.card, images: withImageUrls(x.card.images) } } : x) })),
  };
  const versionOf = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) && n >= 1 ? n : null; };
  /** **جرعةُ البطاقة الافتراضية** (طلبُ المالك ٢٠٢٦-١٢-٠١ «بسّط ورقة المعالج المنفّذ»): اللقطةُ تحفظ جرعةَ المرحلة وحدها، وأكثرُها فارغ فكانت الورقةُ
   *  تكتب «—». فتُضاف جرعةُ البطاقة من المكتبة للعرض وحده (`cardDose`) — وجرعةُ المرحلة تغلبها كما في ورقة البيت (`mergeDose`). لا تمسّ اللقطةَ ولا بصمتَها. */
  const cardDoses = async (snap: any): Promise<Map<number, Record<string, unknown>>> => {
    const ids = Array.from(new Set((Array.isArray(snap?.phases) ? snap.phases : []).flatMap((p: any) => (Array.isArray(p?.exercises) ? p.exercises : [])
      .map((x: any) => Number(x?.exerciseId)).filter((n: number) => Number.isInteger(n) && n > 0)))) as number[];
    if (!ids.length) return new Map();
    const r = ((await db.execute(sql`SELECT id, sets, reps, hold_seconds, rest_seconds, per_side, dose_note, updated_at FROM physio_exercises
        WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)) as any).rows ?? [];
    return new Map(r.map((x: any) => [Number(x.id), { sets: x.sets ?? null, reps: x.reps ?? null, holdSeconds: x.hold_seconds ?? null,
      restSeconds: x.rest_seconds ?? null, perSide: x.per_side === true, doseNote: x.dose_note ?? null,
      updatedAt: x.updated_at ? new Date(x.updated_at).toISOString() : null }]));
  };
  const withCardDoses = (snap: any, doses: Map<number, Record<string, unknown>>) => !snap || !Array.isArray(snap.phases) ? snap : {
    ...snap,
    //  مراجعةُ Codex على #817 — **جرعةُ النسخة لا جرعةُ المكتبة الآن**: المجمَّدةُ في اللقطة (`card.dose`) أوّلاً؛ والنسخةُ الأقدم بلاها تأخذ جرعةَ المكتبة
    //  **ما دامت البطاقةُ لم تُعدَّل بعد النسخة** (`updatedAt` نفسُه) — فهي جرعتُها يومَها؛ وإلّا «—» كما كانت.
    phases: snap.phases.map((p: any) => ({ ...p, exercises: (Array.isArray(p?.exercises) ? p.exercises : []).map((x: any) => {
      const live = doses.get(Number(x?.exerciseId)) as any;
      const same = live && x?.card?.updatedAt && live.updatedAt === x.card.updatedAt;
      const { updatedAt: _u, ...liveDose } = live ?? {};
      return { ...x, cardDose: x?.card?.dose ?? (same ? liveDose : null) };
    }) })),
  };

  app.post("/api/physio/plans/:id/part-ack", isAuthenticated, async (req: any, res) => {
    try {
      const l = await d.loadPlan(req, res, d.idOf(req.params.id));
      if (!l || !opusLive(res, l.row)) return;
      if (!isPlanPart(req.body?.part)) return res.status(400).json({ error: "الجزء: الأجهزة أو التمارين", code: "part_invalid" });
      const version = versionOf(req.body?.version);
      if (!version) return res.status(400).json({ error: "رقمُ النسخة غير صالح", code: "version_invalid" });
      //  يومُ الجلسة لبديلٍ يسجّل جلسةً سابقة (من «تنفيذ جلسة») — يومٌ حقيقيّ يسبق اليوم، وإلّا ٤٠٠.
      const rawDate = req.body?.date;
      let date: string | null = null;
      if (rawDate != null && rawDate !== "") {
        const ok = typeof rawDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && new Date(`${rawDate}T00:00:00Z`).toISOString().slice(0, 10) === rawDate;
        if (!ok || rawDate > assignment.baghdadToday()) return res.status(400).json({ error: "يومُ الجلسة بصيغة سنة-شهر-يوم ولا يتجاوز اليوم", code: "date_invalid" });
        date = rawDate;
      }
      const r = await sheets.acknowledgePart(l.row.id, req.body.part, version, d.actor(l.s), "read", undefined, meta(req), date);
      res.json({ ok: true, ...r });
    } catch (e) { d.fail(res, e); }
  });

  async function withoutStaleVisits(snap: any) {
    const pid = snap?.protocolId ?? null;
    if (!pid || !Array.isArray(snap?.phases)) return snap;
    const total = Number(((await db.execute(sql`SELECT total_sessions FROM physio_protocols WHERE id = ${pid}`)) as any).rows?.[0]?.total_sessions ?? NaN);
    const { snapshotWithoutStaleVisits } = await import("@shared/physio_stale_visits");
    return snapshotWithoutStaleVisits(snap, Number.isFinite(total) ? total : null);
  }

  async function sheetFor(req: any, res: any, opts: { printRecord?: boolean } = {}) {
    const l = await d.loadPlan(req, res, d.idOf(req.params.id), opts);
    if (!l || !opusLive(res, l.row)) return null;
    const sheet = req.params.sheet;
    if (!isPlanSheet(sheet)) { res.status(400).json({ error: "الورقة: نسخة الملف أو الأجهزة أو التمارين", code: "sheet_invalid" }); return null; }
    const approver = canApproveProtocols(l.s);
    const canClose = canClosePlan(l.s, l.row, d.scopeOf(req, l.s));
    const acc = await sheets.sheetAccess(l.row.id, sheet, { userId: l.s.userId ?? null, approver, canClose, printer: canPrintPlanSheets(l.s) });
    if (!acc.ok) {
      res.status(403).json({ error: sheet === "file" ? "نسخةُ الملفّ للمسؤول والمشرف العام والأخصائيّ" : "الورقةُ لحاملي جزئها اليوم والمعتمِد", code: "sheet_forbidden" });
      return null;
    }
    return { l, sheet, approver, holder: acc.holder };
  }

  app.get("/api/physio/plans/:id/sheets/:sheet", isAuthenticated, async (req: any, res) => {
    try {
      const x = await sheetFor(req, res);
      if (!x) return;
      const { l, sheet } = x;
      const v = await sheets.versionRowTx(db, l.row.id, Number(l.row.opusVersion));
      if (!v) return res.status(409).json({ error: "النسخةُ النافذة غير موجودة", code: "version_missing" });
      const pt = ((await db.execute(sql`SELECT p.name, p.patient_code, b.name AS branch FROM patients p LEFT JOIN branches b ON b.id = ${l.row.branchId}
          WHERE p.id = ${l.row.patientId}`)) as any).rows?.[0];
      const view = await assignment.assignmentView(l.row as any, { userId: l.s.userId ?? null, approver: x.approver, session: l.s, scope: d.scopeOf(req, l.s),
        printer: canPrintPlanSheets(l.s) });
      const part = sheetPart(sheet);
      //  (أ) نسخةُ الملفّ تبدأ بملخّص المعاينة التي بُنيت عليها النسخة (`basis.examId`).
      const examId = (v.snapshot as any)?.basis?.examId ?? null;
      const ex = sheet === "file" && examId ? ((await db.execute(sql`SELECT id, doctor_name, chief_complaint, diagnosis, signed_at FROM medical_exams
          WHERE id = ${examId} AND patient_id = ${l.row.patientId}`)) as any).rows?.[0] : null;
      //  سليم Q7 (§4.iq) — **قيودُ ما بعد العملية بنهايتها** على كلّ ورقة (الأجهزةُ والتمارينُ ونسخةُ الملفّ): من معاينة النسخة ورمز بروتوكولها، يومَ الطباعة.
      const sessionsSoFar = Number(((await db.execute(sql`SELECT count(*)::int AS n FROM physio_plan_sessions WHERE plan_id = ${l.row.id} AND cancelled_at IS NULL`)) as any).rows?.[0]?.n ?? 0);
      const postOp = await (async () => {
        if (!examId) return { constraints: [] as string[], cautions: [] as string[], phaseNotBefore: [] as { position: number; notBefore: string; labelsAr: string[] }[] };
        //  (مراجعةٌ مستقلّة) لا عمودَ `cancelled` في `medical_exams` — الإلغاءُ صفٌّ في `medical_exam_cancellations` (كان يردّ ٥٠٠ للورقة كلِّها).
        const er = ((await db.execute(sql`SELECT me.assessment, EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = me.id) AS cancelled
            FROM medical_exams me WHERE me.id = ${examId} AND me.patient_id = ${l.row.patientId}`)) as any).rows?.[0];
        if (!er || er.cancelled) return { constraints: [] as string[], cautions: [] as string[], phaseNotBefore: [] as { position: number; notBefore: string; labelsAr: string[] }[] };
        const pid = (v.snapshot as any)?.protocolId ?? null;
        const code = pid ? ((await db.execute(sql`SELECT code FROM physio_protocols WHERE id = ${pid}`)) as any).rows?.[0]?.code ?? null : null;
        const { protocolDefaultConstraintsForCode } = await import("@shared/physio_postop_defaults");
        const { readStoredAssessment } = await import("@shared/physio_initial_assessment");
        const { baghdadTodayYmd } = await import("@shared/visit_date");
        const pd = protocolDefaultConstraintsForCode(code, readStoredAssessment(er.assessment), { asOf: baghdadTodayYmd() });
        //  §4.iq (البند ٠ من المراجعة) — مرحلةٌ أعفاها تقديرُ الزمن وحده من قيدٍ ذي نهاية تُعلَّم بأبكر يومٍ يُسمح فيه بها (من اليوم بعد ما نُفّذ).
        const { timingExemptPhases } = await import("@shared/physio_constraint_gate");
        const { constraintCards, examConstraintsOfRow } = await import("../physio_agent/constraints");
        const { loadExam } = await import("../physio_agent/context");
        const snap = v.snapshot as any;
        const exam = await loadExam(db, Number(examId));
        const ids = (snap?.phases ?? []).flatMap((p: any) => (p.exercises ?? []).map((x: any) => Number(x.exerciseId)));
        const phaseNotBefore = exam && Array.isArray(snap?.phases)
          ? timingExemptPhases(snap, examConstraintsOfRow(exam, [], { protocolCode: code }), await constraintCards(db, ids), { sessionsDone: sessionsSoFar }) : [];
        return { constraints: Array.from(new Set(pd.constraints.map((c) => c.labelAr))), cautions: pd.cautions.map((c) => c.ar), phaseNotBefore };
      })();
      res.json({
        postOp,
        exam: ex ? { id: Number(ex.id), doctorName: ex.doctor_name ?? null, chiefComplaint: ex.chief_complaint ?? null, diagnosis: ex.diagnosis ?? null,
          signedAt: ex.signed_at ? new Date(ex.signed_at).toISOString() : null } : null,
        sheet, part, version: v.version, versionId: v.id, snapshotHash: v.snapshotHash, how: v.how, reason: v.reason, versionAt: v.createdAt, versionBy: v.createdByName,
        //  §4.iv — لا زيارةَ بعد آخر الخطّة في نصّ المرحلة المطبوع (خطّةٌ أقصرُ من بروتوكولها، ولو اعتُمدت قبل الإصلاح).
        snapshot: withCardDoses(withSheetImages(await withoutStaleVisits(v.snapshot)), sheet === "file" ? new Map() : await cardDoses(v.snapshot)),
        //  مراجعةُ Codex على #817 — عددُ الجلسات المنفَّذة مع الورقة نفسِها: «المرحلةُ الحاليّة» تُحسب منه بقاعدة التنفيذ (`phaseForSession`) ولا تنتظر طلباً آخر.
        sessionsSoFar,
        plan: { id: l.row.id, titleAr: l.row.titleAr, status: l.row.status, branchName: pt?.branch ?? null, patient: { id: l.row.patientId, name: pt?.name ?? null, code: pt?.patient_code ?? null } },
        parts: view.parts.map((p: any) => ({ part: p.part, assignee: p.assignee ? { id: p.assignee.id, name: p.assignee.name } : null, assignedByName: p.assignedByName,
          assignedAt: p.assignedAt, assignedVersion: p.assignedVersion })),
        substitutions: sheet === "file" ? view.substitutions.filter((s: any) => s.status === "approved") : [],
        acks: sheet === "file" ? view.acks : null,
        notice: part ? view.versionNotices.find((n: any) => n.part === part) ?? null : null,
        holder: x.holder,
        prints: view.prints,
      });
    } catch (e) { d.fail(res, e); }
  });

  // ══ §4.hy — الخطّةُ كاملةً للطبيب والمعالج ════════════════════════════════════════════════════════════
  //  **المنتظرةُ للمعتمِد وحده** ومسوّدةٌ («مسودة — لا تُنفّذ») بخلاصة الطبيب؛ **والمعتمَدةُ بنسختها وتاريخها** للمعتمِد والأخصائيّ وحاملي جزئها اليوم،
  //  والخلاصةُ لمن يقرّر (المعتمِدُ والأخصائيّ) لا لورقة المعالج. **فلا يطبع المعالجُ مسوّدةً ولا يرى غيرَ المعتمَد.**
  app.get("/api/physio/plans/:id/plan-view", isAuthenticated, async (req: any, res) => {
    try {
      const l = await d.loadPlan(req, res, d.idOf(req.params.id));
      if (!l) return;
      const approver = canApproveProtocols(l.s);
      const versions = await import("../physio_agent/versions");
      const { loadExam } = await import("../physio_agent/context");
      const { planJobQa } = await import("../physio_agent/constraints");
      if (l.row.origin === "opus" && isOpusAwaiting(l.row)) {
        if (!approver) return res.status(403).json({ error: "الخطّةُ المقترحة قبل اعتمادها للمسؤول والمشرف العام", code: "draft_approver_only" });
        const pc = await versions.proposalCandidate(l.row.id);
        if (!pc) return res.status(409).json({ error: "لا اقتراحَ محفوظ لهذه الخطّة", code: "no_proposal" });
        const payload = await planViewPayload(db, { snapshot: pc.candidate, draft: true, version: null, versionAt: null, versionBy: null, exam: pc.exam,
          qa: await planJobQa(db, pc.plan), patientId: l.row.patientId, branchId: l.row.branchId, startDay: baghdadTodayYmd(), forDoctor: true,
          assumptions: Array.isArray(pc.gated?.assumptions) ? pc.gated.assumptions : [] });
        return res.json({ ...payload, planId: l.row.id });
      }
      if (!opusLive(res, l.row)) return;
      const canClose = canClosePlan(l.s, l.row, d.scopeOf(req, l.s));
      const holder = (await sheets.sheetAccess(l.row.id, "devices", { userId: l.s.userId ?? null, approver: false, canClose: false })).ok
        || (await sheets.sheetAccess(l.row.id, "exercises", { userId: l.s.userId ?? null, approver: false, canClose: false })).ok;
      //  §4.hj التكملة ٢ — والاستقبالُ (قارئُ الطباعة) يطبعها للكادر — بلا خلاصة الطبيب (`forDoctor` للمعتمِد ومَن يوقفها وحدهما).
      if (!approver && !canClose && !holder && !canPrintPlanSheets(l.s)) return res.status(403).json({ error: "الخطّةُ للمعتمِد والأخصائيّ وحاملي أجزائها والاستقبال", code: "plan_view_forbidden" });
      const v = await sheets.versionRowTx(db, l.row.id, Number(l.row.opusVersion));
      if (!v) return res.status(409).json({ error: "النسخةُ النافذة غير موجودة", code: "version_missing" });
      const snap = v.snapshot as any;
      const examId = Number(snap?.basis?.examId) || null;
      const exam = examId ? await loadExam(db, examId) : null;
      const at = v.createdAt ? new Date(new Date(v.createdAt).getTime() + 3 * 3600_000).toISOString().slice(0, 10) : baghdadTodayYmd();
      const planRaw = ((await db.execute(sql`SELECT * FROM physio_plans WHERE id = ${l.row.id}`)) as any).rows?.[0] ?? {};
      const payload = await planViewPayload(db, { snapshot: snap, draft: false, version: v.version, versionAt: v.createdAt ?? null, versionBy: v.createdByName ?? null,
        exam, qa: await planJobQa(db, planRaw), patientId: l.row.patientId, branchId: l.row.branchId, startDay: at, forDoctor: approver || canClose });
      res.json({ ...payload, planId: l.row.id });
    } catch (e) { d.fail(res, e); }
  });

  app.post("/api/physio/plans/:id/sheets/:sheet/printed", isAuthenticated, async (req: any, res) => {
    try {
      //  §4.hj التكملة ٢ — البابُ الوحيد الذي يكتب فيه الاستقبال: سجلُّ ما طُبع (فلا تُحذف خطّةٌ خرجت ورقتُها) — **بلا إقرار** (`holder: false`).
      const x = await sheetFor(req, res, { printRecord: true });
      if (!x) return;
      const version = versionOf(req.body?.version);
      if (!version) return res.status(400).json({ error: "رقمُ النسخة غير صالح", code: "version_invalid" });
      res.json({ ok: true, ...(await sheets.recordPrint(x.l.row.id, x.sheet, version, d.actor(x.l.s), x.holder, meta(req))) });
    } catch (e) { d.fail(res, e); }
  });
}
