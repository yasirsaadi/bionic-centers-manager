import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { caretAfterConversion, inputDigitConverter } from "./lib/numeric_input";
import { muteErrorToasts, toast } from "./hooks/use-toast";
import { pushExamQueued } from "./components/ExamQueuedNotice";
import { EXAM_QUEUED_HEADER, decodeExamQueued } from "@shared/exam_queued_notice";
import { BIG_PAYMENT_HEADER, decodeBigPayment } from "@shared/big_payment";
import { installPressTracker, launchPaymentConfetti } from "./lib/payment_confetti";
import { pushPortalInvite } from "./components/PortalInviteNotice";
import { pushSessionSeries } from "./components/appointments/SessionSeriesDialog";
import { SESSION_SERIES_HEADER } from "@shared/appointment_series";
import { PORTAL_INVITE_HEADER } from "@shared/patient_portal";
import { askApprovalReason, showSentForApproval } from "./components/SupervisorApprovalNotice";
import { APPROVAL_REASON_HEADER, APPROVAL_REASON_REQUIRED_CODE, SENT_FOR_APPROVAL_CODE } from "@shared/supervisor_approval";
import { LATE_CAP_HELD_HEADER, decodeLateCapHeld, lateCapHeldText } from "@shared/late_cap";

// Deploy-safety: after a new release, an app that was ALREADY OPEN still holds
// references to the PREVIOUS build's hashed lazy-chunk URLs. Navigating then
// requests a file the deploy deleted → the dynamic import fails and the screen
// freezes. Vite surfaces exactly that as `vite:preloadError` — reload once to
// pick up the fresh build. The sessionStorage guard (cleared on success)
// prevents a reload loop if the network itself is down.
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  const KEY = "chunk_reload_at";
  const last = Number(sessionStorage.getItem(KEY) || 0);
  if (Date.now() - last > 15_000) {
    sessionStorage.setItem(KEY, String(Date.now()));
    window.location.reload();
  }
});

// Global auth guard: if the SERVER session has expired (any /api call returns
// 401) while the client still holds a saved branch_session, the app used to
// stay in a broken "looks logged in but nothing loads" state until a manual
// logout. Instead, detect that dead session centrally, clear the stale local
// session, and return to the login screen. Login/verify endpoints are exempt
// so a wrong-password 401 doesn't trigger a redirect loop.
{
  installPressTracker();
  //  و`/api/portal/` — كودٌ خاطئ أو انتهاءُ دخول المريض في البوابة لا يُخرج موظّفاً على الجهاز نفسِه.
  const AUTH_EXEMPT = ["/api/verify-branch", "/api/auth/switch-branch", "/api/auth/user", "/api/logout", "/api/portal/"];
  const originalFetch = window.fetch.bind(window);
  let loggingOut = false;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    let res = await originalFetch(input as any, init);
    //  **أمرٌ يحتاج اعتماد المسؤول** (§4.kk): يُسأل عن سببه مرّةً إن لزم ويُعاد كما هو، ثمّ يُقال إنّه أُرسل ولم يُنفَّذ — من أيّ زرٍّ كان.
    try {
      if (res.status === 409 && res.headers.get("content-type")?.includes("json") && !(input instanceof Request)) {
        let body = await res.clone().json();
        if (body?.code === APPROVAL_REASON_REQUIRED_CODE) {
          const reason = await askApprovalReason(String(body.title ?? ""));
          if (reason) {
            const headers = new Headers(init?.headers);
            headers.set(APPROVAL_REASON_HEADER, encodeURIComponent(reason));
            res = await originalFetch(input as any, { ...init, headers });
            body = res.status === 409 ? await res.clone().json() : null;
          } else muteErrorToasts();
        }
        if (body?.code === SENT_FOR_APPROVAL_CODE) { muteErrorToasts(); showSentForApproval(String(body.title ?? ""), String(body.message ?? "")); }
      }
    } catch { /* الردُّ يصل شاشتَه كما هو */ }
    try {
      const raw = typeof input === "string" ? input
        : input instanceof Request ? input.url
        : String(input);
      const path = raw.startsWith("http") ? new URL(raw).pathname : raw;
      if (
        res.status === 401 &&
        path.startsWith("/api/") &&
        !AUTH_EXEMPT.some((p) => path.startsWith(p)) &&
        !loggingOut &&
        localStorage.getItem("branch_session")
      ) {
        loggingOut = true;
        localStorage.removeItem("branch_session");
        localStorage.removeItem("admin_verified");
        window.location.reload();
      }
      //  **إعادةُ فتح قسمٍ مغلق تُقال للموظّف** (§4.ar البند ٣): الخادمُ يكتب الترويسةَ على الردّ الناجح
      //  لأيّ بابٍ أعاد فتحَ قسم (خدمةٌ جديدة، طلبُ جهاز، صيانة، معاينة، إضافةُ نوع حالة، تسعيرُ جلسات).
      const reopened = res.headers.get("X-Case-Reopened");
      if (reopened) {
        toast({
          title: "أُعيد فتح قسمٍ مغلق",
          description: `أُعيد فتح قسم «${decodeURIComponent(reopened)}» لهذا المريض لأنه عاد لخدمة — وسُجّل ذلك في سجلّ التدقيق.`,
        });
      }
      //  **ومريضٌ دخل «معايناتي» يُقال لمَن أدخله** (§4.em): نافذةٌ لا تُغلق إلّا بـ«حسناً» — من أيّ بابٍ كان.
      pushExamQueued(decodeExamQueued(res.headers.get(EXAM_QUEUED_HEADER)));
      //  **ودفعةٌ من ٣٥٠ ألفاً فما فوق** تطلق شرائطَ ملوّنة من الزرّ الذي ضغطه الموظّف (§4.ga) — من أيّ بابٍ كان.
      const big = decodeBigPayment(res.headers.get(BIG_PAYMENT_HEADER));
      if (big) launchPaymentConfetti(big);
      //  **وبعد الشراء: «نزّل التطبيق للمريض…»** (بوابةُ المريض) — رقمُ المريض وحده في الترويسة، والكودُ يُجلب عند الفتح.
      pushPortalInvite(res.headers.get(PORTAL_INVITE_HEADER));
      //  **وجلساتُ علاجٍ طبيعيّ سُجّلت ⟵ «ترتيب مواعيد الجلسات»** بجدولٍ مقترح يصادق عليه الموظّف (مواعيدُ البكج).
      pushSessionSeries(res.headers.get(SESSION_SERIES_HEADER));
      //  **وخبيرٌ فوق حدّ المتأخّرين** (§4.jt): الحفظُ تمّ، والأمرُ ينتظر اعتماد د. ياسر — يُقال لمَن أسند، من أيّ بابٍ كان.
      //  بعد إشعار «تم» الذي تكتبه الشاشةُ عند النجاح — الإشعارُ واحدٌ في كلّ مرّة (`TOAST_LIMIT`)، فهذا يأتي آخِراً ويبقى.
      const held = decodeLateCapHeld(res.headers.get(LATE_CAP_HELD_HEADER));
      if (held.length > 0) {
        setTimeout(() => toast({
          title: "بانتظار اعتماد د. ياسر",
          description: held.map((n) => lateCapHeldText(n)).join("\n"),
        }), 700);
      }
    } catch {
      /* never let the guard break a request */
    }
    return res;
  };
}

// Global event listener to convert Arabic/Persian digits to English in all inputs
let isConverting = false;
document.addEventListener('input', (e) => {
  if (isConverting) return; // Prevent infinite loop
  
  const target = e.target as HTMLInputElement | HTMLTextAreaElement;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
    const originalValue = target.value;
    //  خانةُ الأرقام (الهاتفُ والمبلغ): كاملاً و«٬» يُنزع لا يصير «,» (§4.hg) — وغيرُها (النصُّ الحرّ وكلمةُ المرور): **الأرقامُ وحدها** كما كان،
    //  فـ«٪» و«٫» و«٬» في كلمة مرورٍ أو نصٍّ تبقى كما كُتبت (`inputDigitConverter`).
    const convert = inputDigitConverter(target as HTMLInputElement);
    const convertedValue = convert(originalValue);
    if (originalValue !== convertedValue) {
      isConverting = true;
      //  المؤشّرُ بطول ما قبله بعد التحويل (قد يقصر بنزع «٬»).
      const cursorPosition = caretAfterConversion(originalValue, target.selectionStart, convert) ?? convertedValue.length;
      
      // Use native value setter to properly trigger React's onChange
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        target.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
        'value'
      )?.set;
      
      if (nativeInputValueSetter) {
        nativeInputValueSetter.call(target, convertedValue);
      } else {
        target.value = convertedValue;
      }
      
      // Restore cursor position
      try { target.setSelectionRange(cursorPosition, cursorPosition); } catch { /* نوعٌ بلا مؤشّر */ }
      
      // Trigger React's onChange with the converted value
      target.dispatchEvent(new Event('input', { bubbles: true }));
      
      isConverting = false;
    }
  }
}, true);

// Register the service worker. Used for offline fallback and the
// stale-while-revalidate cache. We listen for `updatefound` so the UI
// can show an "update available" banner — see PWAInstallPrompt for
// the corresponding listener and refresh handler.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        //  ترحيل ٢١٢ — الملفُّ الجديد ينتظر (لا `skipWaiting` عند التثبيت) ويتفعّل حين تكون هذه النافذةُ وحدها.
        const activateIfAlone = (w: ServiceWorker | null) => { try { w?.postMessage({ type: "SKIP_WAITING_IF_ALONE" }); } catch { /* */ } };
        activateIfAlone(registration.waiting);
        //  وبعد ثلاث ثوانٍ مرّةً ثانية: بعد إعادة التحميل قد تُعدّ الصفحةُ القديمة نافذةً لحظةَ الطلب الأوّل.
        setTimeout(() => activateIfAlone(registration.waiting), 3000);
        // When a new SW finishes installing while the page is open,
        // fire a custom event the React tree can react to.
        registration.addEventListener("updatefound", () => {
          const newWorker = registration.installing;
          if (!newWorker) return;
          newWorker.addEventListener("statechange", () => {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
              window.dispatchEvent(new CustomEvent("pwa-update-ready"));
              activateIfAlone(newWorker);
            }
          });
        });
      })
      .catch(() => {
        /* swallow — failing to register the SW shouldn't break the app */
      });

    //  ترحيل ٢١٢ — **لا إعادةَ تحميلٍ عند تبدّل ملفّ الخلفية**: كانت تُسقط ما يُكتب في كلّ نافذةٍ مفتوحة. الملفُّ للتخزين والإشعارات وحدهما
    //  (الصفحةُ من الشبكة أوّلاً والأصولُ بأسماءٍ مختومة)، والنسخةُ الجديدة من التطبيق تصل بآليّتها الآمنة (§4.cy — `live_updates.ts`).
  });
}

createRoot(document.getElementById("root")!).render(<App />);
