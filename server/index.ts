import express, { type Request, Response, NextFunction } from "express";
import compression from "compression";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { patientHostGuard } from "./patient_portal/patient_host";
import { createServer } from "http";
import { initBackupScheduler } from "./backup";
import { initAiConversationCleanup } from "./ai/conversations/cleanup";
import { runMigrations } from "./migrations/runner";
import { warmTrigramCache } from "./patient_search/sql";
import { db } from "./db";
// سجلّ الطلبات يطبع جسم كل استجابة /api؛ هذا يحجب الأسرار عنه بالاسم.
import { redactForLog } from "./log_redaction";
import { startNotificationDispatcher } from "./patient_notifications/dispatcher";
import { startInstallmentReminders } from "./installments/reminders";
import { startAppointmentReminders } from "./patient_portal/notify";
import { startHospitalRatioReconcile } from "./hospital_ratio/scheduler";
import { startInvoiceFollow } from "./accounting/invoice_follow";
import { startLiveIncomePush } from "./live_income/push";
import { startApprovalEscalation } from "./approval_escalation/store";
import { installJsonParsers } from "./json_body";
import { installAiBrandJson } from "./ai_brand_json";
import { installEnglishDigitsJson } from "./english_digits_json";

// Resilience: a single failing request must NEVER take down the whole service.
// In Express, an async handler that rejects (or any stray promise rejection)
// isn't caught by the express error middleware — and Node exits with status 1
// on an unhandled rejection by default. That is exactly the
// "Instance failed: Exited with status 1" crash seen on Render.
//
// ══ تصحيحُ تعليقٍ مضلِّل (تشخيصٌ حيّ، ٢٠٢٦-٠٩-١٢) ═══════════════════════════
// كان هذا التعليق يدّعي أن «الطلبَ المتأثّر يحصل على ردّ خطئه» — **غير
// صحيح**: هذا المُعالِج لا يملك `res` أصلاً، فلا يستطيع الردّ على أيّ طلب.
// ما يفعله فعلياً هو **منع سقوط العملية كلِّها** فقط — يسجّل الخطأ ويُبقي
// الخادمَ يخدم بقيّة الطلبات. أمّا الطلبُ الذي رفض وعده أصلاً فيبقى **بلا
// أيّ استجابة إلى الأبد** ما لم يستدعِ معالجُه `next(err)` صراحةً (فيصل
// الخطأ إلى وسيط الأخطاء أسفل هذا الملفّ ويُرسَل ردٌّ حقيقي) — وهذا بالضبط
// ما كان يسبّب تعليقاتِ حذف/تعديل المستخدم ومقالة المعرفة إلى الأبد قبل
// هذا الإصلاح: خطأٌ حقيقيّ يقع (قيدٌ أجنبيّ، مهلةُ قفل) ويُعاد رميه
// (`throw err`) من داخل معالجٍ غير متزامن بدل `next(err)`، فيسجَّله هذا
// المعالِج ويُترَك طلبُ العميل معلَّقاً بلا ردّ. **فالإصلاحُ الحقيقيّ في كلّ
// معالجٍ** (استدعاء `next(err)` بدل `throw`)، **لا هنا** — هذا المعالِج
// يبقى شبكةَ أمانٍ للعملية نفسها فقط، ولن يصير يوماً شبكةَ أمانٍ لطلبٍ فردي.
process.on("unhandledRejection", (reason) => {
  console.error("[process] Unhandled promise rejection (service kept alive):", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[process] Uncaught exception (service kept alive):", err);
});

const app = express();
const httpServer = createServer(app);

// gzip every compressible response. The heaviest endpoints ship large JSON
// (patients list with visits+payments) that compresses ~10x — this is the
// single biggest transfer-speed win on slow connections.
app.use(compression());

//  نطاقُ المرضى الخاصّ لا يعرض إلّا صفحةَ المريض (§4.id التكملة ٨) — قبل كلّ مسارٍ وملفّ.
app.use(patientHostGuard);

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

//  حدُّ الجسم ١٠٠ كيلوبايت، ومكتبةُ البروتوكولات بحدٍّ أكبر (`server/json_body.ts`، §4.fp).
installJsonParsers(app, (req, _res, buf) => {
  req.rawBody = buf;
});

app.use(express.urlencoded({ extended: false }));

//  «Bionic AI» لا «Opus» في كلّ ردّ — والمخزَّنُ بالاسم القديم يُبدَّل عند العرض وحده (`server/ai_brand_json.ts`).
installAiBrandJson(app);
//  أرقامٌ إنكليزية في كلّ ردّ (قرارُ المالك ٢٠٢٦-١١-٢٩) — والمخزَّنُ كما هو (`server/english_digits_json.ts`).
installEnglishDigitsJson(app);

const IS_PROD = process.env.NODE_ENV === "production";

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      //  **البطء** (فحصُ ٢٠٢٦-١٢-٠٣، §4.if): نسخُ كلّ ردٍّ وتنقيحُه وتحويلُه نصّاً للسجلّ كان يحجب الخادمَ كلَّه عند الردود الكبيرة
      //  (قائمةُ المرضى بزياراتهم ودفعاتهم). فالسجلُّ في الإنتاج سطرُ الطلب وحده، وجسمُ الخطأ (٤٠٠ فما فوق) أوّلُ ١٠٠٠ حرف.
      if (capturedJsonResponse && (!IS_PROD || res.statusCode >= 400)) {
        const body = JSON.stringify(redactForLog(capturedJsonResponse));
        logLine += ` :: ${IS_PROD && body.length > 1000 ? `${body.slice(0, 1000)}…` : body}`;
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  // Run database migrations before registering routes.
  // Safe: idempotent, additive-only, tracks applied migrations.
  await runMigrations();
  //  مستنداتٌ ما زالت ملفّاتُها على القرص تُنقل إلى القاعدة (§4.cf) — لا يحجب الإقلاع إن تعثّر.
  try {
    const { importLegacyUploads } = await import("./documents/files");
    const r = await importLegacyUploads();
    if (r.imported || r.missing) console.log(`[documents] نُقل إلى القاعدة ${r.imported}، وبلا ملفّ ${r.missing}`);
  } catch (e) { console.error("[documents] legacy import failed:", e); }

  //  هل امتداد pg_trgm موجود — يُسأل مرّةً هنا فيعرفه كلُّ مسار بحثٍ بعدها
  //  بلا استعلامٍ إضافي (ترحيل ٠٥٤ قد يفشل في إنشائه ويمضي عمداً).
  await warmTrigramCache(db);

  await registerRoutes(httpServer, app);

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    console.error(`[express] ${req.method} ${req.path} -> ${status}:`, err);

    if (!res.headersSent) {
      res.status(status).json({ message });
    }
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  httpServer.listen(
    {
      port,
      host: "0.0.0.0",
      reusePort: true,
    },
    () => {
      log(`serving on port ${port}`);
      initBackupScheduler();
      //  محوُ سجلّ محادثات المساعد بعد تسعين يوماً (٠٨٤) — **بجوار النسخة
      //  الليلية لا داخلها**: `server/backup.ts` بلا حرفٍ يتغيّر، والجدولُ
      //  الجديد خارج النسخة البريدية أصلاً (قائمةُ أعمدةٍ مكتوبةٌ يدوياً).
      initAiConversationCleanup();
      // عامل صادر إشعارات المريض. يبدأ بعد الترحيلات والمسارات، ويصمت
      // معلَناً إن لم يكن بوت المريض مُعدّاً.
      startNotificationDispatcher();
      //  تذكيرُ الأقساط (§4.ea) — دورةٌ كلَّ دقيقة، بالساعة التي اختارها الموظّف لكلّ خطّة.
      startInstallmentReminders();
      //  تذكيرُ مواعيد المرضى في البوابة — قبل الموعد بيومٍ (٧ مساءً) وفي يومه (٨ صباحاً) بتوقيت بغداد.
      startAppointmentReminders();
      //  نسبةُ مستشفى العين تُعزل وحدها (§4.fz): بعد كلّ كتابة، وكلَّ ليلة، وعند الإقلاع.
      startHospitalRatioReconcile();
      startInvoiceFollow();
      startLiveIncomePush();
      //  §4.jy — تحويلُ الاعتماد المتأخّر إلى مدير الفرع: دورةٌ كلَّ دقيقة (التحويلُ والتذكيرُ وملخّصُ المالك).
      startApprovalEscalation();
      //  وكيلُ Opus لخطّة العلاج الطبيعي (§4.ha) — عاملٌ في الخلفية، لا يبدأ بلا مفتاح ولا تحت الاختبار.
      import("./physio_agent/worker")
        .then((m) => { if (m.startPhysioAgentWorker()) log("physio agent worker started"); })
        .catch((e) => console.error("[physio-agent] worker launch failed:", e));
      // One-time patient-cases backfill runs in the BACKGROUND, AFTER the
      // server is listening — so a large dataset never blocks/times-out the
      // deploy. It's guarded (runs once) and fails safe.
      import("./migrations/backfill_all_cases")
        .then((m) => m.backfillAllPatientCases())
        .catch((e) => console.error("[backfill] launch failed:", e));
      // Phone normalization backfill (migration 043). Same reasoning: runs in
      // the BACKGROUND after listen so a large table never blocks the deploy.
      // Resumable via `phone_status IS NULL`, never touches `phone` itself.
      import("./migrations/backfill_phone_normalization")
        .then((m) => m.backfillPhoneNormalization())
        .catch((e) => console.error("[backfill-phone] launch failed:", e));
      // استدراكُ قيود الدفعات القديمة (§4.ar البند ٥) — مرّةً واحدة، في الخلفية.
      import("./accounting/payment_journal_backfill")
        .then((m) => m.backfillPaymentJournals())
        .catch((e) => console.error("[backfill-journals] launch failed:", e));
    },
  );
})();
