// صفحةُ المريض تُقدَّم بدليلها هي (§4.id التكملة ٢ — واقعةُ ذي قار): `npm run test:portal-html`
import fs from "fs";
import path from "path";
import express from "express";
import http from "http";
import { isPortalPagePath, portalIndexHtml, PATIENT_MANIFEST_HREF, patientPortalHost, onPatientHost, patientHostDecision } from "./patient_portal/html";
import { patientHostGuard } from "./patient_portal/patient_host";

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

//  ══ نطاقُ المرضى الخاصّ (§4.id التكملة ٨) ══
same("د١. النطاقُ من المتغيّر: يُنظَّف (حروفٌ صغيرة بلا بروتوكولٍ ولا منفذٍ ولا مسار)، والفارغُ والتالفُ ⟵ لا نطاق",
  [patientPortalHost({ PATIENT_PORTAL_HOST: " https://Patient.BionicIraq.com:443/x " } as any), patientPortalHost({} as any), patientPortalHost({ PATIENT_PORTAL_HOST: "not a host" } as any)],
  ["patient.bioniciraq.com", null, null]);
same("د٢. الطلبُ على نطاق المرضى بمنفذٍ أو حروفٍ كبيرة، ونطاقُ الموظّفين لا، وبلا نطاقٍ مضبوط لا شيء",
  [onPatientHost("Patient.bioniciraq.com:443", "patient.bioniciraq.com"), onPatientHost("bionic-centers-manager-eu.onrender.com", "patient.bioniciraq.com"), onPatientHost("patient.bioniciraq.com", null)],
  [true, false, false]);
same("د٣. القرار: صفحةُ المريض ونقاطُه والملفّاتُ الثابتة تمرّ؛ الرئيسيةُ وملفُّ الصفحة وصفحاتُ التطبيق ⟵ /p؛ ونقاطُ الموظّفين ٤٠٤",
  [["GET", "/p"], ["GET", "/p/"], ["POST", "/api/portal/login"], ["GET", "/api/portal/me"], ["GET", "/assets/index-abc.js"], ["GET", "/sw.js"], ["GET", "/patient-manifest.json"], ["GET", "/physio-exercises/a.webp"],
   ["GET", "/"], ["GET", "/index.html"], ["GET", "/patients/12"], ["GET", "/card"],
   ["POST", "/api/verify-branch"], ["GET", "/api/auth/user"], ["GET", "/api"], ["POST", "/patients"], ["POST", "/API/verify-branch"], ["GET", "/Api/Auth/User.json"]].map(([m, p]) => patientHostDecision(m, p)),
  ["pass", "pass", "pass", "pass", "pass", "pass", "pass", "pass", "redirect", "redirect", "redirect", "redirect", "not_found", "not_found", "not_found", "not_found", "not_found", "not_found"]);

//  الحارسُ حيّاً على خادمٍ صغير: نقطةُ دخول الموظّفين وصفحتُهم لا تُرى من نطاق المرضى، وتُرى من نطاق الموظّفين كما كانت.
process.env.PATIENT_PORTAL_HOST = "patient.bioniciraq.com";
const app = express();
app.use(patientHostGuard);
app.post("/api/verify-branch", (_q, r) => { r.json({ staff: true }); });
app.get("/api/portal/me", (_q, r) => { r.json({ portal: true }); });
app.use("*", (_q, r) => { r.type("html").send("<!-- staff-app -->"); });
const srv = app.listen(0);
const port = (srv.address() as any).port;
//  ترويسةُ `Host` بـ`http.request` (`fetch` يتجاهلها).
const hit = (host: string, method: string, p: string) => new Promise<unknown[]>((resolve, reject) => {
  const rq = http.request({ host: "127.0.0.1", port, path: p, method, headers: { host } }, (res) => {
    let body = ""; res.on("data", (c) => { body += c; }); res.on("end", () => resolve([res.statusCode, res.headers.location ?? null, body.slice(0, 25)]));
  });
  rq.on("error", reject); rq.end();
});
(async () => {
  const P = "patient.bioniciraq.com", S = "bionic-centers-manager-eu.onrender.com";
  same("ه١. نطاقُ المرضى: حذفُ «p» (الرئيسية) ⟵ ٣٠٢ إلى /p، ودخولُ الموظّفين ⟵ ٤٠٤، ونقاطُ المريض تعمل",
    [await hit(P, "GET", "/"), await hit(P, "POST", "/api/verify-branch"), await hit(P, "GET", "/api/portal/me")],
    [[302, "/p", "Found. Redirecting to /p"], [404, null, '{"error":"not_found","mes'], [200, null, '{"portal":true}']]);
  same("ه٢. ونطاقُ الموظّفين كما كان: الرئيسيةُ ودخولُهم",
    [await hit(S, "GET", "/"), await hit(S, "POST", "/api/verify-branch")],
    [[200, null, "<!-- staff-app -->"], [200, null, '{"staff":true}']]);
  srv.close();
  if (fail) { console.log(`❌ ${fail} فشل`); process.exit(1); }
  console.log("✅ صفحةُ المريض بدليلها ونطاقُها");
})();
