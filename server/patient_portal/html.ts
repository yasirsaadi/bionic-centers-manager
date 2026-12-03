// **صفحةُ المريض تُقدَّم بدليلها هي من الخادم** (§4.id — التكملة ٢، واقعةُ ذي قار ٢٠٢٦-١٢-٠٣):
// كان `/p` يُقدَّم بـ`index.html` نفسِه ودليلُه `manifest.json` (الموظّفين — يبدأ من `/`)، وتبديلُه إلى دليل المريض
// يجري في المتصفّح بعد تحميل الصفحة. والهاتفُ يأخذ دليلَ الصفحة كما وصلته حين يُضاف إلى الشاشة الرئيسية — ففتحت
// أيقونةُ المريض على دخول الموظّفين. فصار الخادمُ يكتب دليلَ المريض واسمَه في الصفحة نفسِها قبل أن تصل.

export const PATIENT_MANIFEST_HREF = "/patient-manifest.json";
export const PATIENT_APP_TITLE = "صفحة المريض";
export const PATIENT_PAGE_TITLE = "صفحة المريض — مراكز د. ياسر";

/** صفحةُ المريض: `/p` وحدها (بلا ما بعد «?» و«#» والشرطة الأخيرة) — كما يوجّهها `App.tsx`. */
export function isPortalPagePath(url: string): boolean {
  const path = String(url ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
  return path === "/p";
}

/** `index.html` بدليل المريض واسمه — ولا يمسّ شيئاً غيرَهما. */
export function portalIndexHtml(html: string): string {
  return html
    .replace(/<link\s+rel="manifest"\s+href="[^"]*"\s*\/?>/i, `<link rel="manifest" href="${PATIENT_MANIFEST_HREF}" />`)
    .replace(/<meta\s+name="apple-mobile-web-app-title"\s+content="[^"]*"\s*\/?>/i, `<meta name="apple-mobile-web-app-title" content="${PATIENT_APP_TITLE}" />`)
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${PATIENT_PAGE_TITLE}</title>`);
}

// ══ نطاقُ المرضى الخاصّ (طلبُ المالك ٢٠٢٦-١٢-٠٣، §4.id التكملة ٨) ══════════════════════════════════════════════
// `PATIENT_PORTAL_HOST` (مثلاً `patient.bioniciraq.com`) يشير إلى الخادم نفسِه، **ولا يُعرض عليه إلّا صفحةُ المريض**:
// أيُّ صفحةٍ أخرى ⟵ `/p`، وأيُّ `/api` غيرُ `/api/portal/*` ⟵ ٤٠٤ — فلا تظهر دخولُ الموظّفين ولا نقاطُهم منه أبداً، ولو حُذف «p» من الرابط.
// والملفّاتُ الثابتة (الصور والأيقونات وملفُّ الخلفية والسكربتات) تمرّ — تحتاجها صفحةُ المريض.
// والرابطُ القديم `/p` على نطاق الموظّفين يبقى يعمل لمن ثبّته (ملفُّ تعريف جهازه على ذلك النطاق).

/** نطاقُ المرضى المضبوط، بحروفٍ صغيرة وبلا منفذ — أو `null`. */
export function patientPortalHost(env: NodeJS.ProcessEnv = process.env): string | null {
  const h = String(env.PATIENT_PORTAL_HOST ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : null;
}

/** الطلبُ على نطاق المرضى؟ (`Host` كما أرسله المتصفّح، بلا منفذ). */
export function onPatientHost(hostHeader: string | undefined | null, host: string | null = patientPortalHost()): boolean {
  if (!host) return false;
  return String(hostHeader ?? "").trim().toLowerCase().replace(/:\d+$/, "") === host;
}

/** ما يُفعل بطلبٍ على نطاق المرضى قبل كلّ شيء: يمرّ · يُحوَّل إلى `/p` · ٤٠٤. */
export function patientHostDecision(method: string, path: string): "pass" | "redirect" | "not_found" {
  //  بحروفٍ صغيرة: مساراتُ Express لا تفرّق بين الحروف («/API/verify-branch» تصل نقطةَ الدخول).
  const p = String(path || "/").toLowerCase();
  if (p === "/api/portal" || p.startsWith("/api/portal/")) return "pass";
  if (p === "/api" || p.startsWith("/api/")) return "not_found";
  if (isPortalPagePath(p)) return "pass";
  //  الصفحةُ الرئيسية وملفُّ الصفحة صراحةً تطبيقُ الموظّفين ⟵ صفحةُ المريض.
  if (p === "/" || p === "/index.html") return "redirect";
  //  ملفٌّ ثابت (له امتداد) يمرّ؛ وكلُّ مسارٍ آخر (صفحاتُ التطبيق) ⟵ صفحةُ المريض.
  if (/\.[a-z0-9]{1,8}$/i.test(p)) return "pass";
  return method === "GET" || method === "HEAD" ? "redirect" : "not_found";
}
