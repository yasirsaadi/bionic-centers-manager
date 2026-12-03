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
