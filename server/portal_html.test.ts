// صفحةُ المريض تُقدَّم بدليلها هي (§4.id التكملة ٢ — واقعةُ ذي قار): `npm run test:portal-html`
import fs from "fs";
import path from "path";
import { isPortalPagePath, portalIndexHtml, PATIENT_MANIFEST_HREF } from "./patient_portal/html";

let fail = 0;
const same = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${name}${ok ? "" : `\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`}`);
};

const html = fs.readFileSync(path.resolve(import.meta.dirname, "..", "client", "index.html"), "utf-8");
const out = portalIndexHtml(html);
const manifests = (h: string) => [...h.matchAll(/<link\s+rel="manifest"\s+href="([^"]*)"/gi)].map((m) => m[1]);

same("أ١. الصفحةُ الأصلية بدليل الموظّفين وحده", manifests(html), ["/manifest.json"]);
same("أ٢. صفحةُ المريض بدليل المريض وحده", manifests(out), [PATIENT_MANIFEST_HREF]);
same("أ٣. واسمُ أيقونة الآيفون «صفحة المريض»", /name="apple-mobile-web-app-title"\s+content="صفحة المريض"/.test(out), true);
same("أ٤. وعنوانُ الصفحة", /<title>صفحة المريض — مراكز د\. ياسر<\/title>/.test(out), true);
same("أ٥. ولا يتغيّر غيرُ الثلاثة (عددُ الأسطر وسكربتُ التطبيق)", [out.split("\n").length === html.split("\n").length, out.includes('src="/src/main.tsx"')], [true, true]);

same("ب١. المساراتُ", ["/p", "/p/", "/p?x=1", "/p#a", "/", "/patients", "/p/abc", "/pp"].map(isPortalPagePath),
  [true, true, true, true, false, false, false, false]);

const pm = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "client", "public", "patient-manifest.json"), "utf-8"));
same("ج١. دليلُ المريض يبدأ من /p وهويّتُه غيرُ هويّة الموظّفين", [pm.start_url, pm.id !== "/"], ["/p", true]);

if (fail) { console.log(`❌ ${fail} فشل`); process.exit(1); }
console.log("✅ صفحةُ المريض بدليلها");
