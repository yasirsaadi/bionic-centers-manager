// **مكتبةُ بروتوكولات العلاج الطبيعي** (ترحيل ١٠٦، §4.cj) — النقاط. كلُّ كتابةٍ بسطر تدقيق.
//
//   GET    /api/physio/protocols                         — القائمة (قراءة: `canReadProtocols`)
//   GET    /api/physio/protocols/:id                     — البروتوكولُ كاملاً
//   POST   /api/physio/protocols                         — جديدٌ مسوّدةً (`canEditProtocols`)
//   PUT    /api/physio/protocols/:id                     — تعديلٌ كامل؛ المعتمَدُ يعود مسوّدةً بيد غير المعتمِد (`statusAfterEdit`)
//   POST   /api/physio/protocols/:id/approve             — اعتمادُ المسوّدة (`canApproveProtocols`)
//   POST   /api/physio/protocols/:id/checklist/:key      — «اضغطه يا سليم»: البندُ «تمّ» بقراره أو مفتوحٌ ثانيةً (`canApproveProtocols`، §4.dy)
//   POST   /api/physio/protocols/:id/archive|restore     — أرشفةٌ واستعادة — لا محو (`canEditProtocols`)
//   POST   /api/physio/protocols/:id/images              — صورةٌ توضيحية بمصدرها (`canEditProtocols`)
//   DELETE /api/physio/protocols/:id/images/:imageId
//   GET    /api/physio/protocol-images/:imageId          — الصورةُ نفسُها (قراءة)
//   GET    /api/physio/devices                            — الأجهزةُ وتوفّرُها بالفروع (قراءة)
//   PUT    /api/physio/devices/:deviceId/branches/:branchId — تبديلُ التوفّر (`canManageDeviceAvailability`)
import { variantKeyError, variantOf } from "@shared/physio_device_variant";
import { settingsReminderInfo } from "./settings_reminders";
import type { Express } from "express";
import multer from "multer";
import { logAudit } from "../accounting/ledger";
import { getSession } from "../sessions_module/permissions";
import {
  canApproveProtocols, canConsultProtocols, canEditProtocols, canManageDeviceAvailability, canReadProtocols, isAgeGroup, isEvidenceLevel, isCentreUse,
  isProtocolLang,
  isProtocolCategory, DEVICE_TEXT_MAX, doseError, normalizeDose, normalizeReferences, statusAfterEdit, TOTAL_SESSIONS_MAX, type ProtocolStatus,
  PROTOCOL_TEXT_MAX, REFERENCES_MAX,
} from "@shared/physio_protocols";
import * as store from "./store";
import { normalizeSchedule, settingsBlockedMessage } from "@shared/physio_device_settings";
import { canApproveMeasures, canEditMeasures, parseMeasures } from "@shared/physio_assessments";
import { CHECKLIST_NOTE_MAX } from "@shared/physio_supervisor_checklist";
import { registerPhysioExerciseRoutes } from "./exercise_routes";

const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: store.IMAGE_MAX_BYTES, files: 1 } });

function fail(res: any, e: unknown) {
  if (e instanceof store.ProtocolError) return res.status(e.status).json({ error: e.message });
  console.error("[physio-protocols]", e);
  res.status(500).json({ error: "تعذّر تنفيذ الطلب — لم يتغيّر شيء" });
}

const text = (v: unknown, max = PROTOCOL_TEXT_MAX) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const intIn = (v: unknown, lo: number, hi: number): number | null | "bad" => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : "bad";
};

/** يطبّع جسمَ البروتوكول — أو يُرجع رسالةَ الخطأ. */
export function parseProtocolBody(b: any): store.ProtocolInput | string {
  const code = typeof b?.code === "string" ? b.code.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9_-]{1,59}$/.test(code)) return "الرمزُ حروفٌ إنكليزية صغيرة وأرقام وشرطة (مثل low-back-pain-adult)";
  const titleAr = text(b?.titleAr, 200);
  const titleEn = text(b?.titleEn, 200);
  if (!titleAr || !titleEn) return "اكتب اسمَ الحالة بالعربية ومصطلحها بالإنكليزية";
  if (!isProtocolCategory(b?.category)) return "اختر فئة البروتوكول";
  if (!isAgeGroup(b?.ageGroup)) return "اختر الفئة العمرية";
  const sessionsPerWeek = intIn(b?.sessionsPerWeek, 1, 14);
  const durationWeeks = intIn(b?.durationWeeks, 1, 104);
  const sessionMinutes = intIn(b?.sessionMinutes, 5, 240);
  const totalSessions = intIn(b?.totalSessions, 1, TOTAL_SESSIONS_MAX);
  if (sessionsPerWeek === "bad" || durationWeeks === "bad" || sessionMinutes === "bad") return "الجلسات في الأسبوع 1–14، والأسابيع 1–104، والدقائق 5–240";
  if (totalSessions === "bad") return `عددُ الجلسات 1–${TOTAL_SESSIONS_MAX}`;
  //  ترحيل ١٢٣ (§4.dd) — عددُ الجلسات أساسُ الجرعة، والأسابيعُ تُشتقّ منه.
  const dose = normalizeDose({ sessionsPerWeek, durationWeeks, totalSessions });
  const tooLong = doseError(dose);
  if (tooLong) return tooLong;
  if (Array.isArray(b?.references) && b.references.length > REFERENCES_MAX) return `المراجعُ ${REFERENCES_MAX} على الأكثر`;
  const references = normalizeReferences(b?.references ?? []);
  if (!references) return "كلُّ مرجعٍ بعنوانه، ورابطُه إن وُجد يبدأ بـ http";
  if (!Array.isArray(b?.devices) || b.devices.length > 40) return "قائمةُ الأجهزة غير صالحة";
  const devicesIn: store.DeviceLineInput[] = [];
  for (const d of b.devices) {
    const deviceId = Number(d?.deviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) return "جهازٌ غير صالح";
    if (!isEvidenceLevel(d?.evidence)) return "اختر لكلّ جهازٍ درجةَ دليله: قويّ · محدود أو متضارب · الإرشاداتُ ضدّه روتينياً";
    //  «استعمالُ المركز» (ترحيل ١٢٢): أساسيّ · مساعد · لا يُستخدم — والغائبُ (شاشةٌ أقدم) يُشتقّ من درجة الدليل كما كان.
    if (d?.centreUse !== undefined && d.centreUse !== null && !isCentreUse(d.centreUse)) return "استعمالُ المركز: أساسيّ · مساعد · لا يُستخدم";
    const minutes = intIn(d?.minutes, 1, 120);
    if (minutes === "bad") return "دقائقُ الجهاز 1–120";
    //  خاناتُ الجهاز (§4.cx) — كائنٌ بقيمٍ قصيرة؛ ومطابقتُها لرمز الجهاز في `assertDevices`.
    const params = d?.params ?? {};
    if (typeof params !== "object" || Array.isArray(params)) return "معاملاتُ الجهاز غير صالحة";
    //  §4.dn — الموعدُ الدوريّ (كلّ كم يوماً وكم مرّة)؛ الغائبُ (شاشةٌ أقدم) بلا موعد.
    const schedule = normalizeSchedule(d?.everyDays, d?.times);
    if (typeof schedule === "string") return schedule;
    //  ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز: مفتاحُه ووصفُه؛ الغائبُ (شاشةٌ أقدم) هو السطرُ الوحيد.
    const variantKey = variantOf(d?.variantKey);
    const badVariant = variantKeyError(variantKey);
    if (badVariant) return badVariant;
    const variantAr = variantKey ? text(d?.variantAr, 120) : null;
    if (variantKey && !variantAr) return "اكتب وصفَ استعمال الجهاز";
    devicesIn.push({ deviceId, variantKey, variantAr, variantEn: variantKey ? text(d?.variantEn, 120) : null, evidence: d.evidence, parameters: text(d?.parameters, DEVICE_TEXT_MAX), minutes, note: text(d?.note, DEVICE_TEXT_MAX),
      parametersEn: text(d?.parametersEn, DEVICE_TEXT_MAX), noteEn: text(d?.noteEn, DEVICE_TEXT_MAX), params, centreUse: isCentreUse(d?.centreUse) ? d.centreUse : null,
      ...schedule });
  }
  return {
    code, titleAr, titleEn, category: b.category, ageGroup: b.ageGroup,
    summary: text(b?.summary), goals: text(b?.goals), assessment: text(b?.assessment), exercises: text(b?.exercises),
    contraindications: text(b?.contraindications), precautions: text(b?.precautions),
    summaryEn: text(b?.summaryEn), goalsEn: text(b?.goalsEn), assessmentEn: text(b?.assessmentEn), exercisesEn: text(b?.exercisesEn),
    contraindicationsEn: text(b?.contraindicationsEn), precautionsEn: text(b?.precautionsEn),
    ...dose, sessionMinutes, references, devices: devicesIn,
  };
}

//  **المساعدُ يسأل بجلسة السائل** (`server/ai/capabilities/invoke.ts` يَسِم طلبَه بـ`x-internal-capability`). وقرارُ المالك أن جوابَ
//  البروتوكولات للمستشيرين وحدهم (`canConsultProtocols`) لا للمنفّذين — فالوسمُ يُضيّق ولا يوسّع: مَن يزوّره من متصفّحه يحرم نفسَه فقط.
const viaAssistant = (req: any) => req.get?.("x-internal-capability") === "1";
const ASSISTANT_SCOPE = "يجيب المساعدُ عن البروتوكولات للأخصائيّ والمشرف العام والطبيب ومدير الفرع والمسؤول — والصفحةُ نفسُها مفتوحةٌ لك من الشريط.";

export function registerPhysioProtocolRoutes(app: Express, isAuthenticated: any) {
  registerPhysioExerciseRoutes(app, isAuthenticated);
  const sess = (req: any) => getSession(req) ?? ({} as any);
  const actor = (s: any): store.Actor => ({ userId: s.userId ?? null, name: s.displayName ?? null });
  const audit = (req: any, s: any, p: { entityType: string; entityId: number; action: string; oldValues?: any; newValues?: any; notes?: string }) =>
    logAudit({ ...p, userId: s.userId ?? null, userName: s.displayName ?? null, branchId: s.branchId ?? null,
      ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null });
  const idOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

  app.get("/api/physio/protocols", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canReadProtocols(s)) return res.status(403).json({ error: "مكتبةُ البروتوكولات لقسم العلاج الطبيعي" });
    if (viaAssistant(req) && !canConsultProtocols(s)) return res.status(403).json({ error: ASSISTANT_SCOPE });
    try {
      const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
      const archived = req.query.archived === "1" && canEditProtocols(s);
      res.json(await store.listProtocols({
        q: q || undefined,
        category: isProtocolCategory(req.query.category) ? req.query.category : undefined,
        ageGroup: isAgeGroup(req.query.ageGroup) ? req.query.ageGroup : undefined,
        status: req.query.status === "draft" || req.query.status === "approved" ? req.query.status : undefined,
        archived,
        //  §4.dy — «المفصَّلة» وحدها (لها مراحل).
        detailed: req.query.detailed === "1",
        //  لغةُ المقتطف في «وُجدت في» (§4.dc) — لغةُ الصفحة؛ وبلا تحديد لغةُ السؤال.
        lang: req.query.lang === "en" || req.query.lang === "ar" ? req.query.lang : undefined,
      }));
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/protocols/:id", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canReadProtocols(s)) return res.status(403).json({ error: "مكتبةُ البروتوكولات لقسم العلاج الطبيعي" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const p = await store.getProtocol(id);
      if (!p || (p.isArchived && !canEditProtocols(s))) return res.status(404).json({ error: "البروتوكول غير موجود" });
      res.json({ ...p, canEdit: canEditProtocols(s), canApprove: canApproveProtocols(s),
        canEditMeasures: canEditMeasures(s), canApproveMeasures: canApproveMeasures(s),
        //  §4.dq — كم مرّةً ذُكِّر المشرفُ بالإعدادات الناقصة ومَن آخرُهم (من «ذكّر المشرف» في الخطط) — يراه هنا ولو لم يربط تلغرام.
        settingsReminder: p.settingsBlockers.length ? await settingsReminderInfo(id) : null });
    } catch (e) { fail(res, e); }
  });

  //  موجزُ البروتوكول للمساعد — كائنٌ متداخل باللغة المطلوبة (`lang=ar|en`)، للمستشيرين وحدهم من أيّ طريق.
  app.get("/api/physio/protocols/:id/brief", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canConsultProtocols(s)) return res.status(403).json({ error: ASSISTANT_SCOPE });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const lang = isProtocolLang(req.query.lang) ? req.query.lang : "ar";
    try {
      const b = await store.protocolBrief(id, lang, Number(s.branchId) || null);
      if (!b) return res.status(404).json({ error: "البروتوكول غير موجود" });
      res.json(b);
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/protocols", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canEditProtocols(s)) return res.status(403).json({ error: "يضيف البروتوكولَ المشرفُ العام أو المسؤول — والأخصائيُّ يعدّل نسخةَ مريضه في خطّته" });
    const input = parseProtocolBody(req.body);
    if (typeof input === "string") return res.status(400).json({ error: input });
    try {
      const row = await store.createProtocol(input, actor(s));
      await audit(req, s, { entityType: "physio_protocol", entityId: row.id, action: "create", newValues: { ...row, devices: input.devices } });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  app.put("/api/physio/protocols/:id", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canEditProtocols(s)) return res.status(403).json({ error: "يعدّل البروتوكولَ الأساسيَّ المشرفُ العام أو المسؤول — والأخصائيُّ يعدّل نسخةَ مريضه في خطّته" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const input = parseProtocolBody(req.body);
    if (typeof input === "string") return res.status(400).json({ error: input });
    try {
      const current = await store.getProtocolRow(id);
      if (!current) return res.status(404).json({ error: "البروتوكول غير موجود" });
      if (current.isArchived) return res.status(409).json({ error: "البروتوكولُ مؤرشف — استعِده أوّلاً" });
      const next = statusAfterEdit(current.status as ProtocolStatus, s);
      //  §4.hb C1 — «أقصى عدد جلسات (مع التمديد المكتوب)»: للمعتمِد (`canApproveProtocols`)، والغائبُ يبقى كما هو، والفارغُ «بلا تمديد».
      let maxTotalSessions: number | null | undefined;
      if (req.body && Object.prototype.hasOwnProperty.call(req.body, "maxTotalSessions")) {
        if (!canApproveProtocols(s)) return res.status(403).json({ error: "يغيّر أقصى عدد الجلسات المسؤولُ أو المشرفُ العام" });
        const v = req.body.maxTotalSessions;
        if (v === null || v === "") maxTotalSessions = null;
        else if (Number.isInteger(Number(v)) && Number(v) >= 1) maxTotalSessions = Number(v);
        else return res.status(400).json({ error: store.MAX_TOTAL_RANGE_ERROR });
      }
      const r = await store.updateProtocol(id, input, next, actor(s), { maxTotalSessions });
      await audit(req, s, { entityType: "physio_protocol", entityId: id, action: "update",
        oldValues: r.before, newValues: { ...r.after, devices: input.devices },
        notes: r.demoted
          ? (r.settingsBlockers.length ? `عاد مسوّدةً: ${settingsBlockedMessage(r.settingsBlockers)}` : "عُدّل بروتوكولٌ معتمَد فعاد مسوّدةً بانتظار الاعتماد")
          : undefined });
      res.json({ ...r.after, demoted: r.demoted, settingsBlockers: r.settingsBlockers, warnings: r.warnings });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/protocols/:id/approve", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canApproveProtocols(s)) return res.status(403).json({ error: "يعتمد البروتوكولَ المشرفُ العام أو المسؤول" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const row = await store.approveProtocol(id, actor(s));
      await audit(req, s, { entityType: "physio_protocol", entityId: id, action: "approve", newValues: { status: "approved", approvedByName: row.approvedByName } });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  //  ══ «اضغطه يا سليم» (§4.dy) — المشرفُ العام يعلّم البندَ «تمّ» بقراره، أو يعيده مفتوحاً. والمسؤولُ كذلك (قاعدةُ الاعتماد نفسُها) ══════════
  app.post("/api/physio/protocols/:id/checklist/:key", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canApproveProtocols(s)) return res.status(403).json({ error: "بنودُ «اضغطه يا سليم» يعلّمها المشرفُ العام أو المسؤول" });
    const id = idOf(req.params.id);
    const key = String(req.params.key ?? "");
    if (!id || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(key)) return res.status(400).json({ error: "بندٌ غير صالح" });
    if (typeof req.body?.done !== "boolean") return res.status(400).json({ error: "تمّ أم لا؟" });
    const raw = req.body?.note;
    if (raw !== undefined && raw !== null && typeof raw !== "string") return res.status(400).json({ error: "القرارُ نصّ" });
    const note = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    if (note && note.length > CHECKLIST_NOTE_MAX) return res.status(400).json({ error: `القرارُ ${CHECKLIST_NOTE_MAX} حرفاً على الأكثر` });
    try {
      const r = await store.setChecklistItem(id, key, req.body.done, req.body.done ? note : null, actor(s));
      if (!r) return res.status(404).json({ error: "البندُ غير موجود في هذا البروتوكول" });
      await audit(req, s, { entityType: "physio_protocol", entityId: id, action: "update",
        oldValues: { checklist: key, done: Boolean(r.before.doneAt), note: r.before.note },
        newValues: { checklist: key, done: Boolean(r.after.doneAt), note: r.after.note },
        notes: req.body.done ? "«اضغطه يا سليم»: بندٌ تمّ" : "«اضغطه يا سليم»: بندٌ أُعيد مفتوحاً" });
      res.json({ key, doneAt: r.after.doneAt, doneByName: r.after.doneByName, note: r.after.note });
    } catch (e) { fail(res, e); }
  });

  //  ══ مقاييسُ البروتوكول (§4.cp) — يعدّلها كاتبو البروتوكولات، ويعتمدها المسؤولُ والمشرفُ العام **مستقلّةً عن البروتوكول** ══════════
  app.put("/api/physio/protocols/:id/measures", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canEditMeasures(s)) return res.status(403).json({ error: "يعدّل مقاييسَ البروتوكول المشرفُ العام أو المسؤول" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const list = parseMeasures(req.body?.measures);
    if (typeof list === "string") return res.status(400).json({ error: list });
    try {
      const r = await store.setMeasures(id, list, canApproveMeasures(s), actor(s));
      await audit(req, s, { entityType: "physio_protocol", entityId: id, action: "update_measures",
        oldValues: r.before, newValues: { measuresStatus: r.after.measuresStatus, measures: list },
        notes: r.demoted ? "عُدّلت مقاييسُ معتمَدة فعادت مسوّدةً بانتظار الاعتماد" : undefined });
      res.json({ measuresStatus: r.after.measuresStatus, measures: list, demoted: r.demoted });
    } catch (e) { fail(res, e); }
  });

  app.post("/api/physio/protocols/:id/measures/approve", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canApproveMeasures(s)) return res.status(403).json({ error: "يعتمد المقاييسَ المشرفُ العام أو المسؤول" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const row = await store.approveMeasures(id, actor(s));
      await audit(req, s, { entityType: "physio_protocol", entityId: id, action: "approve_measures",
        newValues: { measuresStatus: "approved", measuresApprovedByName: row.measuresApprovedByName } });
      res.json({ measuresStatus: row.measuresStatus, measuresApprovedByName: row.measuresApprovedByName });
    } catch (e) { fail(res, e); }
  });

  for (const [path, archived] of [["archive", true], ["restore", false]] as const) {
    app.post(`/api/physio/protocols/:id/${path}`, isAuthenticated, async (req: any, res) => {
      const s = sess(req);
      if (!canEditProtocols(s)) return res.status(403).json({ error: "للمشرف العام والمسؤول" });
      const id = idOf(req.params.id);
      if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
      try {
        const row = await store.setArchived(id, archived, actor(s));
        await audit(req, s, { entityType: "physio_protocol", entityId: id, action: path, newValues: { isArchived: archived } });
        res.json(row);
      } catch (e) { fail(res, e); }
    });
  }

  app.post("/api/physio/protocols/:id/images", isAuthenticated, (req: any, res, next) => {
    imageUpload.single("file")(req, res, (err: any) => {
      if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "الصورةُ أكبر من 5 ميغابايت" });
      if (err) return next(err);
      next();
    });
  }, async (req: any, res) => {
    const s = sess(req);
    if (!canEditProtocols(s)) return res.status(403).json({ error: "للمشرف العام والمسؤول" });
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "رقمٌ غير صالح" });
    const f = req.file;
    if (!f || !f.buffer?.length) return res.status(400).json({ error: "اختر صورة" });
    if (!(store.IMAGE_MIME as readonly string[]).includes(f.mimetype)) return res.status(400).json({ error: "الصورةُ JPEG أو PNG أو WEBP" });
    const sourceUrl = text(req.body?.sourceUrl, 1000);
    if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) return res.status(400).json({ error: "رابطُ المصدر يبدأ بـ http" });
    try {
      const p = await store.getProtocolRow(id);
      if (!p) return res.status(404).json({ error: "البروتوكول غير موجود" });
      const row = await store.addImage({ protocolId: id, content: f.buffer, mimeType: f.mimetype,
        caption: text(req.body?.caption, 300), sourceUrl, credit: text(req.body?.credit, 300), userId: s.userId ?? null });
      await audit(req, s, { entityType: "physio_protocol_image", entityId: row.id, action: "create", newValues: row });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  app.delete("/api/physio/protocols/:id/images/:imageId", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canEditProtocols(s)) return res.status(403).json({ error: "للمشرف العام والمسؤول" });
    const id = idOf(req.params.id); const imageId = idOf(req.params.imageId);
    if (!id || !imageId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const row = await store.deleteImage(id, imageId);
      if (!row) return res.status(404).json({ error: "الصورة غير موجودة" });
      await audit(req, s, { entityType: "physio_protocol_image", entityId: imageId, action: "delete", oldValues: row });
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/protocol-images/:imageId", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canReadProtocols(s)) return res.status(403).json({ error: "غير مصرّح" });
    const imageId = idOf(req.params.imageId);
    if (!imageId) return res.status(400).json({ error: "رقمٌ غير صالح" });
    try {
      const img = await store.getImage(imageId);
      if (!img) return res.status(404).json({ error: "الصورة غير موجودة" });
      res.setHeader("Content-Type", img.mimeType);
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(img.content);
    } catch (e) { fail(res, e); }
  });

  app.get("/api/physio/devices", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canReadProtocols(s)) return res.status(403).json({ error: "غير مصرّح" });
    try { res.json({ ...(await store.deviceMatrix()), canManage: canManageDeviceAvailability(s) }); } catch (e) { fail(res, e); }
  });

  app.put("/api/physio/devices/:deviceId/branches/:branchId", isAuthenticated, async (req: any, res) => {
    const s = sess(req);
    if (!canManageDeviceAvailability(s)) return res.status(403).json({ error: "توفّرُ الأجهزة للمشرف العام والمسؤول" });
    const deviceId = idOf(req.params.deviceId); const branchId = idOf(req.params.branchId);
    if (!deviceId || !branchId || typeof req.body?.available !== "boolean") return res.status(400).json({ error: "طلبٌ غير صالح" });
    try {
      const r = await store.setAvailability(deviceId, branchId, req.body.available, s.userId ?? null);
      await audit(req, s, { entityType: "physio_device_branch", entityId: deviceId, action: "update",
        oldValues: { branchId, available: r.before }, newValues: { branchId, available: r.after } });
      res.json(r);
    } catch (e) { fail(res, e); }
  });
}
