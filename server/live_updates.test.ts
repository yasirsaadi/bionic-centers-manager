// **التحديثُ الحيّ لكلّ مستخدم — بلا «ريفريش»** (§4.cy) — `npm run test:live-updates`.
//
// حيٌّ على النقاط الحقيقية (منفذ ٦٩٧٥) وخلف وسيط الضغط كما في الإنتاج. يحرس:
//   ق — القواعدُ الصافية في الخادم: أيُّ كتابةٍ تستحقّ إشارةً للجميع، وقراءةُ رقم النسخة.
//   أ — الاتصالُ لمن دخل وحده: بلا جلسة ٤٠١، وحسابٌ عُطِّل ٤٠١ (قراءةُ الحساب حيّاً تسبقه).
//   ب — الاتصال: نوعُه `text/event-stream` بلا ضغطٍ يحبسه، وأوّلُه «hello» برقم النسخة، ويُعَدّ ثمّ يُنزَع عند الإغلاق.
//   ج — كتابةٌ تنجح ⟵ إشارةٌ لكلّ صفحةٍ مفتوحة ومعها مَن كتب؛ وكتابتان في الثانية نفسِها ⟵ إشارةٌ واحدة.
//   د — لا إشارة: كتابةٌ ردّت بخطأ (٤٠٠ و٤٠٣)، وقراءةٌ، ونقطةٌ مستثناة لا تكتب.
//   و — الواجهة (`client/src/lib/live_updates.ts`): الصدى يُهمَل، والمخفيّةُ لا تُحدَّث، والنافذةُ المفتوحة تؤجّل، ولا أكثرَ من
//       تحديثٍ كلَّ ثلاث ثوانٍ، والاتصالُ العائد يُحدِّث، والنسخةُ الأحدث تُعاد وحدها آمنةً ولا تُعاد مرّتين.
//   م — **بالموضوع والفرع** (§4.ij): جدولُ المواضيع، وحارسُ كلّ نقطة كتابة، وكتابةُ فرعٍ لا تصل فرعاً آخر إلّا بملفٍّ مُتاحٍ له أو أثرٍ للمريض فيه،
//       والمسؤولُ والمجهولُ وما يكتبه الخادم للجميع، والمواضيعُ تُضمّ في الدفعة؛ وفي الواجهة: المؤجَّلُ يُضمّ والعائدُ كلُّ شيء.
import express from "express";
import compression from "compression";
import fs from "fs";
import os from "os";
import path from "path";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import {
  LIVE_BATCH_MS, LIVE_HEARTBEAT_MS, isBroadcastWrite, liveClientCountForTest, notifyChange, readBuildIdFile, setLiveBuildForTest,
  widenLiveScopeForUser,
} from "./live/updates";
import { ENTITY_PATIENT_RESOLVERS, directPatientIds, entityResolverFor, liveClientScope, reaches } from "./live/scope";
import { PATIENT_CLOSURE, liveWriteRuleFor, writeTopics } from "@shared/live_topics";
import {
  LIVE_MIN_GAP_MS, LIVE_IDLE_RELOAD_MS, hasUnsavedText, isBusyDom, isNewerBuild, reconnectDelay, shouldAutoReload, shouldIgnoreRemote,
  startLiveUpdates,
} from "../client/src/lib/live_updates";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PORT = 6975;
const BASE = `http://127.0.0.1:${PORT}`;
const B1 = 9751;
const ADMIN = 9752, REC = 9753, OFF = 9754;
//  §4.ij — ثلاثةُ فروعٍ واستقبالٌ لكلٍّ منها، وخبيرٌ في الثالث.
const BA = 9761, BB = 9762, BC = 9763;
const RA = 9764, RB = 9765, RC = 9766, EXP = 9767;
const IDS = [ADMIN, REC, OFF, RA, RB, RC, EXP];
const PNAME = "مريض اختبار الإشارة tstlive";
const PREFIX = "tstlive-";

const q = (t: string, p: any[] = []) => pool.query(t, p);
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");

async function cleanup() {
  await q(`DELETE FROM physio_exercises WHERE code LIKE $1`, [PREFIX + "%"]);
  const pids = (await q(`SELECT id FROM patients WHERE name LIKE $1`, [PNAME + "%"])).rows.map((r: any) => Number(r.id));
  if (pids.length) {
    await q(`DELETE FROM prosthetic_work_orders WHERE patient_id = ANY($1::int[])`, [pids]);
    await q(`DELETE FROM payments WHERE patient_id = ANY($1::int[])`, [pids]);
    await q(`DELETE FROM patient_branch_access WHERE patient_id = ANY($1::int[])`, [pids]);
    await q(`DELETE FROM patient_cases WHERE patient_id = ANY($1::int[])`, [pids]);
    await q(`DELETE FROM patients WHERE id = ANY($1::int[])`, [pids]);
  }
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [[B1, BA, BB, BC]]);
}

interface Frame { event: string; data: any }
interface Stream { status: number; headers: Headers; frames: Frame[]; close: () => void }

/** يفتح اتصالَ الصفحة كما يفتحه المتصفّح، ويقرأ الإطاراتِ وهي تصل. */
async function openStream(session: string | null, origin: string): Promise<Stream> {
  const ac = new AbortController();
  const headers: Record<string, string> = { accept: "text/event-stream", "accept-encoding": "gzip, deflate, br" };
  if (session) headers["x-test-session"] = session;
  const r = await fetch(`${BASE}/api/live/stream?origin=${encodeURIComponent(origin)}`, { headers, signal: ac.signal });
  const frames: Frame[] = [];
  if (r.ok && r.body) {
    void (async () => {
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const raw = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = "message";
            const data: string[] = [];
            for (const line of raw.split("\n")) {
              if (line.startsWith(":")) continue;
              if (line.startsWith("event: ")) event = line.slice(7);
              else if (line.startsWith("data: ")) data.push(line.slice(6));
            }
            if (!data.length) continue;
            let parsed: any = data.join("\n");
            try { parsed = JSON.parse(parsed); } catch { /* نصّ */ }
            frames.push({ event, data: parsed });
          }
        }
      } catch { /* أُغلق */ }
    })();
  } else {
    try { await r.text(); } catch { /* */ }
  }
  return { status: r.status, headers: r.headers, frames, close: () => ac.abort() };
}

async function waitFor(pred: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(25); }
  return pred();
}

const changed = (s: Stream) => s.frames.filter((f) => f.event === "changed");

// ══ عنصرُ صفحةٍ مزيَّف لفحوص الواجهة ═══════════════════════════════════════════════════════════
function fakeDoc(o: { overlay?: boolean; active?: any; hidden?: boolean; fields?: any[] } = {}) {
  const listeners: Record<string, Function[]> = {};
  return {
    overlay: o.overlay ?? false,
    activeElement: o.active ?? null,
    hidden: o.hidden ?? false,
    //  خاناتٌ في الصفحة (للعدّ «بالمسح»): الإعادةُ لا تنظر إليها — تنظر إلى ما كُتب فيه وحده.
    fields: o.fields ?? [],
    querySelectorAll() { return this.fields; },
    get visibilityState() { return this.hidden ? "hidden" : "visible"; },
    querySelector(sel: string) { return this.overlay && sel.includes('role="dialog"') ? {} : null; },
    addEventListener(t: string, fn: Function) { (listeners[t] ??= []).push(fn); },
    removeEventListener(t: string, fn: Function) { listeners[t] = (listeners[t] ?? []).filter((f) => f !== fn); },
    fire(t: string, ev?: unknown) { for (const fn of listeners[t] ?? []) fn(ev); },
  };
}
const input = (value: string, extra: Record<string, unknown> = {}) => ({ tagName: "INPUT", type: "text", value, disabled: false, readOnly: false, closest: () => null, ...extra });

/** ساعةٌ مزيَّفة ومؤقّتاتٌ تتقدّم بيد الاختبار. */
function fakeClock() {
  let now = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  const api = {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, ms), fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    setInterval: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id: number) => { timers.delete(id); },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        let next: [number, { at: number; fn: () => void; every?: number }] | null = null;
        for (const e of Array.from(timers.entries())) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
        if (!next) break;
        now = next[1].at;
        if (next[1].every) next[1].at = now + next[1].every; else timers.delete(next[0]);
        next[1].fn();
      }
      now = end;
    },
  };
  return api;
}

class FakeES {
  static all: FakeES[] = [];
  readyState = 0;
  onerror: (() => void) | null = null;
  listeners: Record<string, ((ev: any) => void)[]> = {};
  constructor(public url: string) { FakeES.all.push(this); }
  addEventListener(t: string, fn: (ev: any) => void) { (this.listeners[t] ??= []).push(fn); }
  emit(t: string, data: unknown) { this.readyState = 1; for (const fn of this.listeners[t] ?? []) fn({ data: JSON.stringify(data) }); }
  fail() { this.readyState = 2; this.onerror?.(); }
  close() { this.readyState = 2; }
}

function harness(o: { doc?: any; appBuild?: string } = {}) {
  FakeES.all = [];
  const clock = fakeClock();
  const doc = o.doc ?? fakeDoc();
  const store = new Map<string, string>();
  const out = { refreshes: 0, reloads: 0, updates: [] as string[], greetings: 0, topics: [] as string[][] };
  const stop = startLiveUpdates({
    EventSourceCtor: FakeES, doc, win: { addEventListener() {}, removeEventListener() {} },
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    refresh: (t) => { out.refreshes++; out.topics.push(t); }, reload: () => { out.reloads++; }, onUpdateAvailable: (b) => { out.updates.push(b); },
    onGreeting: () => { out.greetings++; },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } },
    tabId: "tab-me", appBuild: o.appBuild ?? "build-A",
  });
  return { clock, doc, out, stop, es: () => FakeES.all[FakeES.all.length - 1], store };
}

async function main() {
  // ══ ق — القواعدُ الصافية في الخادم ══════════════════════════════════════════════════════════
  console.log("\n── ق. القواعدُ الصافية في الخادم ──");
  same("ق.١ الكتابةُ على `/api/…` تستحقّ إشارة — والقراءةُ لا",
    [isBroadcastWrite("POST", "/api/patients"), isBroadcastWrite("put", "/api/visits/3?x=1"), isBroadcastWrite("PATCH", "/api/x"),
      isBroadcastWrite("DELETE", "/api/payments/9"), isBroadcastWrite("GET", "/api/patients"), isBroadcastWrite("HEAD", "/api/x")],
    [true, true, true, true, false, false]);
  same("ق.٢ ما ليس من `/api/` لا يُرسل إشارة",
    [isBroadcastWrite("POST", "/login"), isBroadcastWrite("POST", "/apix/a"), isBroadcastWrite("POST", "")], [false, false, false]);
  same("ق.٣ المستثناةُ لا تُرسل: المساعد، وتلميحاتُ المصروف، ومعاينةُ التصحيح، والدخولُ وتبديلُ الفرع وكلمةُ المرور، وأسئلةُ المساعد، وبطاقةُ المريض، والاتصالُ نفسُه",
    ["/api/ai/chat", "/api/guidance/expense", "/api/admin/operation-reversal/preview", "/api/verify-branch", "/api/verify-admin",
      "/api/auth/switch-branch", "/api/auth/change-password", "/api/ai/monthly-report", "/api/ai/smart-audit", "/api/ai/survey-reply",
      "/api/ai/categorize-expense", "/api/ai/explain-anomaly", "/api/patient-card/me", "/api/live/stream", "/api/physio/plans/12/opus-edit/preview"].map((p) => isBroadcastWrite("POST", p)),
    Array(15).fill(false));
  same("ق.٣ب **وحفظُ تعديل خطّة Bionic AI يرسل** — معاينتُه وحدها قراءة (§4.hb)",
    ["/api/physio/plans/12/opus-edit", "/api/physio/plans/12/opus-amend", "/api/physio/opus-jobs/3/proposal/save"].map((p) => isBroadcastWrite("POST", p)), [true, true, true]);
  same("ق.٤ وما يكتب يبقى خارج الاستثناء — ولو شابه اسمُه: معرفةُ المساعد، واقتراحُ الخطّة، وويب هوك تلغرام (يربط المريض)",
    ["/api/ai/knowledge/articles", "/api/patients/5/physio-plans/suggest", "/api/integrations/telegram/patient/webhook", "/api/ai/chat/extra"]
      .map((p) => isBroadcastWrite("POST", p)), [true, true, true, true]);
  same("ق.٤ب بوابةُ المريض: كتاباتُ المريض لنفسه لا تُرسل — ومواعيدُ الاستقبال ترسل",
    ["/api/portal/login", "/api/portal/logout", "/api/portal/push/subscribe", "/api/portal/inbox/3/read", "/api/patients/5/appointments", "/api/appointments/7/status"]
      .map((p) => isBroadcastWrite("POST", p)), [false, false, false, false, true, true]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-build-"));
  fs.mkdirSync(path.join(tmp, "public"));
  const noFile = readBuildIdFile(tmp);
  fs.writeFileSync(path.join(tmp, "public", "build-id.txt"), "  abc123-xyz \n");
  const withFile = readBuildIdFile(tmp);
  fs.writeFileSync(path.join(tmp, "public", "build-id.txt"), "   ");
  same("ق.٥ رقمُ النسخة من `public/build-id.txt` بجانب الخادم — وبلا ملفٍّ أو فارغاً: لا رقم", [noFile, withFile, readBuildIdFile(tmp)], [null, "abc123-xyz", null]);
  fs.rmSync(tmp, { recursive: true, force: true });
  check(LIVE_HEARTBEAT_MS < 100_000 && LIVE_HEARTBEAT_MS >= 10_000, "ق.٦ النبضةُ أقصرُ من مهلة الوسيط (Cloudflare يقطع الصامتَ بعد ~١٠٠ ثانية)", String(LIVE_HEARTBEAT_MS));

  // ══ م (صافية) — جدولُ المواضيع ونطاقُ المستلم ══════════════════════════════════════════════════════
  console.log("\n── م. الموضوعُ والفرع — القواعدُ الصافية ──");
  same("م.١ الدفعةُ والزيارةُ وتعديلُ المريض وخطّةُ العلاج الطبيعي وأمرُ التصنيع ⟵ إغلاقُ المريض كاملاً (المريضُ والمالُ والتقارير…)",
    ["/api/payments", "/api/visits/3", "/api/patients/5", "/api/physio/plans/2/sessions", "/api/manufacturing/orders/9/advance", "/api/admin/payment-corrections/4/approve"]
      .map((p) => JSON.stringify(writeTopics(p)) === JSON.stringify(PATIENT_CLOSURE)), [true, true, true, true, true, true]);
  same("م.٢ المالُ وحده والتقاريرُ والجلساتُ والتدريبُ والمساعدُ ومكتبةُ العلاج الطبيعي بمواضيعها",
    ["/api/expenses/3", "/api/cash-book/rows/entry/4", "/api/session-tracking/daily/upsert", "/api/training/modules/2/answer", "/api/ai/knowledge/articles", "/api/physio/protocols/7/approve"].map(writeTopics),
    [["money", "reports"], ["money", "reports"], ["sessions", "reports"], ["training"], ["ai"], ["physio", "patients"]]);
  same("م.٣ **ما لا قاعدةَ له ⟵ «*»** — وصلاحياتُ الحسابات والفروعُ والإعداداتُ «*» بقرار",
    ["/api/__brand_new__", "/api/admin/users/3", "/api/admin/branches", "/api/admin/settings/telegram", "/api/admin/patients/merge"].map(writeTopics),
    [["*"], ["*"], ["*"], ["*"], ["*"]]);
  same("م.٤ على حدّ المقطع: `/api/medical-review` ليس `/api/medical`، و`/api/patientsX` لا قاعدةَ له",
    [liveWriteRuleFor("/api/medical-review/requests")?.id, liveWriteRuleFor("/api/patientsX")?.id ?? null, liveWriteRuleFor("/api/physio/ai-cost/cap")?.id],
    ["patient", null, "physio-ai-cost"]);
  same("م.٥ رقمُ المريض من المسار والجسم، والصفُّ في المسار يُقرأ مريضُه (المعرّفُ الصحيح)",
    [directPatientIds("/api/patients/12/new-service?x=1", { patientId: "13" }), directPatientIds("/api/payments", { patient_id: 7, patientId: "x" }),
      entityResolverFor("/api/installments/44/cancel")?.id, entityResolverFor("/api/manufacturing/orders/8/stage")?.id, entityResolverFor("/api/expenses/3")],
    [[12, 13], [7], 44, 8, null]);
  same("م.٦ نطاقُ المستلم: المسؤولُ والمشرفُ العامّ وبلا فرع ⟵ كلُّ شيء؛ وغيرُهم فروعُ حسابه كلُّها (لا النشطُ وحده)",
    [liveClientScope({ isAdmin: true, branchId: 1 }), liveClientScope({ branchId: 2, permissions: { canSupervisePhysio: true } }),
      liveClientScope({ branchId: 0, accessibleBranches: [] }), liveClientScope({ branchId: 2, accessibleBranches: [2], assignedBranches: [2, 5] })?.sort()],
    [null, null, null, [2, 5]]);
  same("م.٧ يصل: «الجميع» ⟵ كلَّ أحد، والمتقاطعُ، والحسابُ المسمّى أينما كان — ولا يصل غيرَهم",
    [reaches([1], null, { branchIds: null, userIds: [] }), reaches([1], 5, { branchIds: [1, 2], userIds: [] }), reaches([3], 5, { branchIds: [1], userIds: [5] }),
      reaches([3], 6, { branchIds: [1], userIds: [5] }), reaches(null, 6, { branchIds: [1], userIds: [] })],
    [true, true, true, false, true]);

  // ══ الإعداد ═════════════════════════════════════════════════════════════════════════
  await cleanup();
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع اختبار التحديث الحيّ')`, [B1]);
  await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active)
           VALUES ($1, 'live-admin', 'x', 'المسؤول', 'admin', NULL, '[]', true),
                  ($2, 'live-rec', 'x', 'استقبال', 'reception', $4, $5::jsonb, true),
                  ($3, 'live-off', 'x', 'معطَّل', 'reception', $4, $5::jsonb, false)`,
    [ADMIN, REC, OFF, B1, JSON.stringify([B1])]);
  const S = {
    admin: hdr({ userId: ADMIN, displayName: "المسؤول", role: "admin", branchId: null, isAdmin: true, permissions: {} }),
    rec: hdr({ userId: REC, displayName: "استقبال", role: "reception", branchId: B1, isAdmin: false, permissions: {} }),
    off: hdr({ userId: OFF, displayName: "معطَّل", role: "reception", branchId: B1, isAdmin: false, permissions: {} }),
  };
  const app = express();
  //  كما في `server/index.ts`: الضغطُ أوّلاً — والاتصالُ يجب أن يتخطّاه وإلّا حُبست الإشاراتُ في ذاكرته.
  app.use(compression());
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const h = req.get("x-test-session");
    //  وبلا ترويسة: جلسةٌ فارغة كزائرٍ لم يدخل (وسيطُ الجلسة الحقيقيّ يحتاج سرّاً لا تحمله بيئةُ الاختبار).
    req.session = { destroy: (cb: () => void) => cb() };
    if (h) { try { req.session.branchSession = JSON.parse(Buffer.from(h, "base64").toString("utf8")); } catch { /* */ } }
    next();
  });
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);

  // ══ م (الحارس) — كلُّ نقطة كتابةٍ مسجَّلة قُرِّرت مواضيعُها ═══════════════════════════════════════════
  {
    const routes: Array<{ m: string; path: string; sample: string }> = [];
    for (const l of (app as any)._router.stack) {
      if (!l.route) continue;
      for (const m of Object.keys(l.route.methods)) {
        if (!["post", "put", "patch", "delete"].includes(m)) continue;
        for (const path of ([] as string[]).concat(l.route.path)) routes.push({ m: m.toUpperCase(), path, sample: path.replace(/:[A-Za-z_]+/g, "1") });
      }
    }
    const undecided = routes.filter((r) => r.sample.startsWith("/api/") && isBroadcastWrite(r.m, r.sample) && !liveWriteRuleFor(r.sample));
    check(routes.length > 250 && undecided.length === 0,
      `م.٨ **كلُّ نقطة كتابةٍ مسجَّلة (${routes.length}) لها قاعدةُ مواضيع أو هي مستثناة** — الجديدةُ تُقرَّر في \`shared/live_topics.ts\``,
      undecided.map((r) => `${r.m} ${r.path}`).join(" · "));
    const samples = routes.map((r) => r.sample);
    const deadResolvers = ENTITY_PATIENT_RESOLVERS.filter((r) => !samples.some((x) => r.re.test(x)));
    check(deadResolvers.length === 0, "م.٩ وكلُّ قارئِ مريضٍ من صفٍّ يطابق نقطةً مسجَّلة — لا قاعدةَ ميتة بخطأ إملاء",
      deadResolvers.map((r) => String(r.re)).join(" · "));
    let sqlErr = "";
    for (const r of ENTITY_PATIENT_RESOLVERS) { try { await q(r.sql, [-1]); } catch (e: any) { sqlErr += `${r.sql}: ${e?.message} · `; } }
    check(sqlErr === "", "م.١٠ واستعلاماتُها صحيحةٌ على القاعدة (أعمدتُها موجودة)", sqlErr);
  }
  //  نقاطُ مِجسٍّ على مساراتٍ حقيقية الشكل — بعد الحارس، فلا تُحسب فيه. الوسيطُ الحقيقيّ والنطاقُ الحقيقيّ يحكمانها.
  const okJson = (_req: any, res: any) => res.json({ ok: true });
  app.post("/api/patients/:id/__live-probe", okJson);
  app.post("/api/patients/:id/__live-unshare", async (req: any, res: any) => {
    await q(`DELETE FROM patient_branch_access WHERE patient_id = $1 AND branch_id = $2`, [Number(req.params.id), BB]);
    res.json({ ok: true });
  });
  app.post("/api/payments/:id/__live-probe", okJson);
  app.post("/api/expenses/__live-probe", okJson);
  app.post("/api/training/__live-probe", okJson);
  app.post("/api/__live-unknown-probe", okJson);
  app.post("/api/admin/branches/__live-probe", okJson);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", () => r()));
  const call = async (method: string, p: string, session: string, body?: unknown, origin?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-test-session": session };
    if (origin) headers["x-live-origin"] = origin;
    const r = await fetch(`${BASE}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  const exercise = (code: string) => ({ code: PREFIX + code, nameAr: "تمرين اختبار", nameEn: "Test exercise", kind: "strength", region: "hip", steps: "خطوة" });

  const streams: Stream[] = [];
  try {
    // ══ أ — الاتصالُ لمن دخل وحده ════════════════════════════════════════════════════════════
    console.log("\n── أ. الاتصالُ لمن دخل وحده ──");
    const anon = await openStream(null, "anon");
    same("أ.١ بلا جلسة: ٤٠١", anon.status, 401);
    const off = await openStream(S.off, "off");
    same("أ.٢ حسابٌ عُطِّل: ٤٠١ — قراءةُ الحساب حيّاً تسبق الاتصال", off.status, 401);

    // ══ ب — الاتصال ══════════════════════════════════════════════════════════════════════════
    console.log("\n── ب. الاتصال ──");
    setLiveBuildForTest("build-B");
    const a = await openStream(S.admin, "tab-A");
    const b = await openStream(S.rec, "tab-B");
    streams.push(a, b);
    same("ب.١ يُفتح بـ٢٠٠ للمسؤول وللاستقبال", [a.status, b.status], [200, 200]);
    check(String(a.headers.get("content-type")).startsWith("text/event-stream"), "ب.٢ نوعُه `text/event-stream`", String(a.headers.get("content-type")));
    check(!a.headers.get("content-encoding") && /no-transform/.test(String(a.headers.get("cache-control"))),
      "ب.٣ بلا ضغط ولو طلبه المتصفّح (`no-transform`) — فلا تُحبس الإشارات", `${a.headers.get("content-encoding")} · ${a.headers.get("cache-control")}`);
    const hello = await waitFor(() => a.frames.some((f) => f.event === "hello") && b.frames.some((f) => f.event === "hello"), 1500);
    check(hello, "ب.٤ أوّلُ ما يصل «hello» — في الحال لا بعد امتلاء ذاكرة");
    same("ب.٥ ومعه رقمُ نسخة الخادم", a.frames.find((f) => f.event === "hello")?.data, { build: "build-B" });
    same("ب.٦ والصفحتان معدودتان", liveClientCountForTest(), 2);

    // ══ ج — كتابةٌ تنجح ⟵ إشارة ════════════════════════════════════════════════════════════════
    console.log("\n── ج. كتابةٌ تنجح ⟵ إشارةٌ للجميع ──");
    const w1 = await call("POST", "/api/physio/exercises", S.admin, exercise("one"), "tab-A");
    same("ج.١ الكتابةُ نفسُها نجحت", w1.status, 200);
    const got1 = await waitFor(() => changed(a).length === 1 && changed(b).length === 1, LIVE_BATCH_MS + 1500);
    check(got1, "ج.٢ وصلت الإشارةُ الصفحتين — مَن كتب وزميلَه", JSON.stringify([changed(a).length, changed(b).length]));
    //  §4.ij — ومعها مواضيعُ الكتابة (مكتبةُ العلاج الطبيعي ⟵ «physio» و«patients»)، ولا أرقامَ فروع.
    same("ج.٣ ومعها مَن كتب (لتُهمل صفحتُه صداها) ومواضيعُها — بلا بيانات", Object.keys(changed(b)[0]?.data ?? {}).sort().concat(changed(b)[0]?.data?.origins ?? [], changed(b)[0]?.data?.topics ?? []),
      ["at", "origins", "topics", "tab-A", "patients", "physio"]);
    const w2 = await call("POST", "/api/physio/exercises", S.admin, exercise("two"), "tab-A");
    const w3 = await call("POST", "/api/physio/exercises", S.admin, exercise("three"), "tab-C");
    same("ج.٤ كتابتان متتاليتان نجحتا", [w2.status, w3.status], [200, 200]);
    await waitFor(() => changed(b).length >= 2, LIVE_BATCH_MS + 1500);
    await sleep(LIVE_BATCH_MS + 300);
    same("ج.٥ وفي الثانية نفسِها ⟵ إشارةٌ واحدة تجمع الكاتبَين", [changed(b).length, (changed(b)[1]?.data?.origins ?? []).slice().sort()],
      [2, ["tab-A", "tab-C"]]);

    // ══ د — لا إشارة ════════════════════════════════════════════════════════════════════════════
    console.log("\n── د. ما لا يُرسل إشارة ──");
    const before = changed(b).length;
    const bad = await call("POST", "/api/physio/exercises", S.admin, { code: PREFIX + "bad" }, "tab-A");
    const denied = await call("POST", "/api/physio/exercises", S.rec, exercise("denied"), "tab-B");
    const read = await call("GET", "/api/physio/exercises", S.admin);
    const exempt = await call("POST", "/api/guidance/expense", S.admin, { description: "وقود مولدة", amount: 1000 });
    same("د.١ ردّت كما يُتوقّع: ٤٠٠ و٤٠٣ و٢٠٠ و٢٠٠", [bad.status, denied.status, read.status, exempt.status], [400, 403, 200, 200]);
    await sleep(LIVE_BATCH_MS + 600);
    same("د.٢ ولا إشارةَ من أيٍّ منها — الخطأُ لم يغيّر شيئاً، والقراءةُ والمستثناةُ لا تكتب", changed(b).length - before, 0);

    // ══ هـ — إشارةُ حسابٍ واحد ══════════════════════════════════════════════════════════════════
    console.log("\n── هـ. إشارةُ حسابٍ واحد ──");
    const greetingFrames = (s: Stream) => s.frames.filter((f) => f.event === "greeting").length;
    const b2 = await openStream(S.rec, "tab-B2");
    streams.push(b2);
    await waitFor(() => b2.frames.some((f) => f.event === "hello"));
    const changedBefore = [changed(a).length, changed(b).length];
    const ack = await call("POST", "/api/greeting/seen", S.rec, {}, "tab-B");
    const reached = await waitFor(() => greetingFrames(b) === 1 && greetingFrames(b2) === 1, 2000);
    await sleep(LIVE_BATCH_MS + 600);
    same("هـ.١ **«حسناً» على تحيّة اليوم تصل أجهزةَ صاحبها وحدها** — صفحتاه كلتاهما، لا صفحةُ غيره، ولا «changed» لأحد",
      [ack.status, reached, greetingFrames(b), greetingFrames(b2), greetingFrames(a), changed(a).length - changedBefore[0], changed(b).length - changedBefore[1]],
      [200, true, 1, 1, 0, 0, 0]);
    b2.close();

    // ══ م (حيّ) — كتابةُ فرعٍ لا تصل فرعاً آخر ═══════════════════════════════════════════════════════
    console.log("\n── م. الموضوعُ والفرع — حيّاً ──");
    b.close();
    for (const [id, name] of [[BA, "أ"], [BB, "ب"], [BC, "ج"]] as const) await q(`INSERT INTO branches (id, name) VALUES ($1, $2)`, [id, `فرع الإشارة ${name}`]);
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active)
             VALUES ($1, 'live-ra', 'x', 'استقبال أ', 'reception', $5, $8::jsonb, true),
                    ($2, 'live-rb', 'x', 'استقبال ب', 'reception', $6, $9::jsonb, true),
                    ($3, 'live-rc', 'x', 'استقبال ج', 'reception', $7, $10::jsonb, true),
                    ($4, 'live-exp', 'x', 'خبير ج', 'prosthetics_expert', $7, $10::jsonb, true)`,
      [RA, RB, RC, EXP, BA, BB, BC, JSON.stringify([BA]), JSON.stringify([BB]), JSON.stringify([BC])]);
    const mkP = async (branch: number, tag: string) => Number((await q(
      `INSERT INTO patients (name, phone, branch_id, is_amputee, referral_source, age, medical_condition)
       VALUES ($1, $2, $3, true, 'اختبار', 40, 'بتر') RETURNING id`, [`${PNAME} ${tag}`, "0770" + Math.floor(Math.random() * 1e7), branch])).rows[0].id);
    const pA = await mkP(BA, "أ"), pShared = await mkP(BA, "مشترك"), pB = await mkP(BB, "ب"), pExp = await mkP(BA, "خبير");
    await q(`INSERT INTO patient_branch_access (patient_id, branch_id) VALUES ($1, $2)`, [pShared, BB]);
    const payB = Number((await q(`INSERT INTO payments (patient_id, branch_id, amount) VALUES ($1, $2, 1000) RETURNING id`, [pB, BB])).rows[0].id);
    await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, service_type, purpose, expert_user_id, status, current_stage)
             VALUES ($1, $2, 'prosthetic', 'initial_build', $3, 'in_progress', 'measurement')`, [pExp, BA, EXP]);
    const sess = (id: number, branch: number, role = "reception") => hdr({ userId: id, displayName: "x", role, branchId: branch, isAdmin: false, permissions: {} });
    const SA = sess(RA, BA), SB = sess(RB, BB), SC = sess(RC, BC), SE = sess(EXP, BC, "prosthetics_expert");
    const lA = await openStream(SA, "tab-lA"), lB = await openStream(SB, "tab-lB"), lC = await openStream(SC, "tab-lC");
    const lE = await openStream(SE, "tab-lE"), lAdm = await openStream(S.admin, "tab-lAdm");
    const L = { A: lA, B: lB, C: lC, E: lE, Adm: lAdm };
    streams.push(lA, lB, lC, lE, lAdm);
    await waitFor(() => Object.values(L).every((s) => s.frames.some((f) => f.event === "hello")), 2000);
    same("م.١١ الصفحاتُ الخمس مفتوحة", Object.values(L).map((s) => s.status), [200, 200, 200, 200, 200]);
    /** يكتب ثمّ ينتظر الدفعة، ويُرجع لكلّ صفحةٍ مواضيعَ ما وصلها (أو `null`). */
    const step = async (writes: Array<() => Promise<{ status: number }>>) => {
      const before = Object.fromEntries(Object.entries(L).map(([k, s]) => [k, changed(s).length]));
      const st = await Promise.all(writes.map((w) => w()));
      await sleep(LIVE_BATCH_MS + 700);
      const got: Record<string, any> = { statuses: st.map((x) => x.status) };
      for (const [k, s] of Object.entries(L)) {
        const fr = changed(s).slice(before[k]);
        got[k] = fr.length === 0 ? null : fr.length === 1 ? fr[0].data.topics : fr.map((f) => f.data.topics);
      }
      return got;
    };
    const CL = Array.from(PATIENT_CLOSURE).sort();
    const r1 = await step([() => call("POST", `/api/patients/${pA}/__live-probe`, SA, {}, "tab-w")]);
    same("م.١٢ **كتابةٌ في أ لمريض أ: تصل أ والمسؤول — لا ب ولا ج** (وبمواضيع إغلاق المريض)",
      [r1.statuses, r1.A, r1.Adm, r1.B, r1.C, r1.E], [[200], CL, CL, null, null, null]);
    same("م.١٣ والإطارُ بلا أرقام فروع: `at` و`origins` و`topics` وحدها", Object.keys(changed(lA).at(-1)?.data ?? {}).sort(), ["at", "origins", "topics"]);
    const r2 = await step([() => call("POST", `/api/patients/${pShared}/__live-probe`, SA, {}, "tab-w")]);
    same("م.١٤ **ومريضٌ من أ مُتاحٌ ملفُّه لـ ب: تصل ب أيضاً** — لا ج", [r2.A !== null, r2.B !== null, r2.C, r2.Adm !== null], [true, true, null, true]);
    const r3 = await step([() => call("POST", `/api/patients/${pShared}/__live-unshare`, SA, {}, "tab-w")]);
    same("م.١٥ **وسحبُ إتاحة ملفّه من ب يصل ب** — أثرُ المريض قبل الكتابة يُضمّ إلى ما بعدها", [r3.B !== null, r3.C], [true, null]);
    const r4 = await step([() => call("POST", `/api/payments/${payB}/__live-probe`, SA, {}, "tab-w")]);
    same("م.١٦ **وصفٌّ في المسار يُقرأ مريضُه**: دفعةُ مريض ب يكتبها أ ⟵ ب وأ — لا ج", [r4.A !== null, r4.B !== null, r4.C], [true, true, null]);
    const r5 = await step([() => call("POST", `/api/patients/${pExp}/__live-probe`, SA, {}, "tab-w")]);
    same("م.١٧ **وخبيرُ أمر تصنيع المريض يصله أينما كان فرعُه** — وزميلُه في فرعه لا", [r5.E !== null, r5.C], [true, null]);
    const r6 = await step([() => call("POST", `/api/patients/${pA}/__live-probe`, S.admin, {}, "tab-w")]);
    same("م.١٨ **والمسؤولُ يكتب ⟵ الجميع**", [r6.A, r6.B, r6.C, r6.E].map((x) => x !== null), [true, true, true, true]);
    const r7 = await step([() => call("POST", "/api/__live-unknown-probe", SA, {}, "tab-w")]);
    same("م.١٩ **ونقطةٌ لا قاعدةَ لها ⟵ «*» للجميع**", [r7.A, r7.B, r7.C, r7.Adm], [["*"], ["*"], ["*"], ["*"]]);
    const r8 = await step([() => call("POST", "/api/expenses/__live-probe", SA, {}, "tab-w"), () => call("POST", "/api/training/__live-probe", SA, {}, "tab-w2")]);
    same("م.٢٠ **وكتابتان في الدفعة نفسِها ⟵ إطارٌ واحد بمواضيعهما معاً** — ولغير المريض فروعُ الكاتب وحدها",
      [r8.statuses, r8.A, r8.Adm, r8.B, r8.C], [[200, 200], ["money", "reports", "training"], ["money", "reports", "training"], null, null]);
    same("م.٢١ ومَن كتب في الإطار كلاهما", (changed(lA).at(-1)?.data?.origins ?? []).slice().sort(), ["tab-w", "tab-w2"]);
    const r9 = await step([async () => { notifyChange(null, { topics: ["physio", "patients"] }); notifyChange(null); return { status: 0 }; }]);
    same("م.٢٢ **وما يكتبه الخادم ⟵ الجميع** — وبلا مواضيع «*» يبتلع ما معه", [r9.A, r9.B, r9.C, r9.E], [["*"], ["*"], ["*"], ["*"]]);
    const r10 = await step([async () => { notifyChange(null, { topics: ["physio", "patients"] }); return { status: 0 }; }]);
    same("م.٢٣ وبمواضيعه إن قالها", [r10.B, r10.C], [["patients", "physio"], ["patients", "physio"]]);
    //  من المراجعة المستقلّة: مريضٌ في ج يشارك مريضَ ب رقمَه («يستعمله أيضاً» في ملفّه) ⟵ كتابةُ ب تصل ج.
    await q(`INSERT INTO patients (name, phone, branch_id, is_amputee, referral_source, age, medical_condition, phone_shared_with_patient_id, phone_shared_relation)
             VALUES ($1, '07700000001', $2, true, 'اختبار', 40, 'بتر', $3, 'أخ')`, [`${PNAME} هاتف`, BC, pB]);
    const r12 = await step([() => call("POST", `/api/patients/${pB}/__live-probe`, SB, {}, "tab-w")]);
    same("م.٢٥ **ومريضٌ يشاركه رقمَ الهاتف في فرعٍ آخر تصله كتابتُه** — لا أ", [r12.B !== null, r12.C !== null, r12.A], [true, true, null]);
    widenLiveScopeForUser(RC);
    const r11 = await step([() => call("POST", `/api/patients/${pA}/__live-probe`, SA, {}, "tab-w")]);
    same("م.٢٤ **وحسابٌ عُدّل يستلم كلَّ شيء حتى يعود** — التوسيعُ لا التضييق", [r11.C !== null, r11.B], [true, null]);
    await call("POST", `/api/admin/branches/__live-probe`, S.admin, {}, "tab-adm");
    await sleep(LIVE_BATCH_MS + 300);
    const r13 = await step([() => call("POST", `/api/patients/${pA}/__live-probe`, SA, {}, "tab-w")]);
    same("م.٢٦ **وتعديلُ الفروع يوسّع الصفحاتِ المفتوحة كلَّها حتى تعود** (فتحُ فرعٍ مغلق — من المراجعة المستقلّة)", [r13.B !== null, r13.C !== null], [true, true]);
    for (const s of Object.values(L)) s.close();

    // ══ ب (تكملة) — الإغلاق ═══════════════════════════════════════════════════════════════════
    a.close(); b.close();
    const gone = await waitFor(() => liveClientCountForTest() === 0, 2000);
    check(gone, "ب.٧ وتُنزَع الصفحةُ حين تُغلق — لا اتصالَ ميّتاً يُكتب إليه", String(liveClientCountForTest()));
  } finally {
    for (const s of streams) s.close();
    setLiveBuildForTest(undefined);
  }

  // ══ و — الواجهة ═══════════════════════════════════════════════════════════════════════════════
  console.log("\n── و. الواجهة ──");
  same("و.١ الصدى: دفعةٌ كلُّها من هذا التبويب تُهمَل، وفيها غيرُه أو بلا مصدر لا تُهمَل",
    [shouldIgnoreRemote(["me"], "me"), shouldIgnoreRemote(["me", "me"], "me"), shouldIgnoreRemote(["me", "x"], "me"),
      shouldIgnoreRemote([""], ""), shouldIgnoreRemote([], "me"), shouldIgnoreRemote(null, "me")],
    [true, true, false, false, false, false]);
  same("و.٢ النسخةُ الأحدث: رقمٌ مختلف من خادمٍ له رقم، والصفحةُ من بناء — لا «dev» ولا رقمٌ غائب",
    [isNewerBuild("b2", "b1"), isNewerBuild("b1", "b1"), isNewerBuild(null, "b1"), isNewerBuild("b2", "dev"), isNewerBuild("  ", "b1")],
    [true, false, false, false, false]);
  same("و.٣ الإعادةُ التلقائية: آمنةٌ و(مخفيّةٌ أو خاملةٌ دقيقتين)، ولا مرّتين لرقمٍ واحد",
    [shouldAutoReload({ busy: false, unsaved: false, hidden: true, idleMs: 0, alreadyReloadedForThis: false }),
      shouldAutoReload({ busy: false, unsaved: false, hidden: false, idleMs: LIVE_IDLE_RELOAD_MS, alreadyReloadedForThis: false }),
      shouldAutoReload({ busy: false, unsaved: false, hidden: false, idleMs: LIVE_IDLE_RELOAD_MS - 1, alreadyReloadedForThis: false }),
      shouldAutoReload({ busy: true, unsaved: false, hidden: true, idleMs: 1e9, alreadyReloadedForThis: false }),
      shouldAutoReload({ busy: false, unsaved: true, hidden: true, idleMs: 1e9, alreadyReloadedForThis: false }),
      shouldAutoReload({ busy: false, unsaved: false, hidden: true, idleMs: 1e9, alreadyReloadedForThis: true })],
    [true, true, false, false, false, false]);
  same("و.٤ مشغول: نافذةٌ مفتوحة، أو خانةٌ مركَّزةٌ فيها نصّ أو داخل نموذج — وخانةُ بحثٍ فارغة لا تحبس، ولا مربّعُ اختيار",
    [isBusyDom(fakeDoc({ overlay: true })), isBusyDom(fakeDoc({ active: input("أحمد") })), isBusyDom(fakeDoc({ active: input("", { closest: () => ({}) }) })),
      isBusyDom(fakeDoc({ active: input("") })), isBusyDom(fakeDoc({ active: input("x", { type: "checkbox" }) })), isBusyDom(fakeDoc())],
    [true, true, true, false, false, false]);
  same("و.٥ نصٌّ لم يُحفَظ: خانةٌ كتب فيها وفيها نصّ — والمعطّلةُ وللقراءة وحدها والفارغةُ والمنزوعةُ من الصفحة لا",
    [hasUnsavedText([input(""), input("ملاحظة")]), hasUnsavedText([input("x", { readOnly: true }), input("y", { disabled: true }), input("  ")]),
      hasUnsavedText([{ tagName: "TEXTAREA", value: "نصّ" }]), hasUnsavedText([input("حُفظ وأُغلق", { isConnected: false })])],
    [true, false, true, false]);
  same("و.٦ مهلةُ إعادة الاتصال تتضاعف من ٣ ثوانٍ حتى دقيقة", [0, 1, 2, 5, 30].map(reconnectDelay), [3000, 6000, 12000, 60000, 60000]);

  {
    const h = harness();
    check(h.es().url.includes("origin=tab-me"), "و.٧ يفتح الاتصالَ بهويّة التبويب", h.es().url);
    h.es().emit("hello", { build: "build-A" });
    h.clock.advance(10);
    same("و.٨ أوّلُ «hello» بالنسخة نفسِها: لا تحديثَ ولا شريط", [h.out.refreshes, h.out.updates.length], [0, 0]);
    h.es().emit("changed", { origins: ["tab-me"] });
    h.clock.advance(10);
    same("و.٩ صدى كتابتي لا يُحدِّث (حدّثتها كتابتُها في الحال)", h.out.refreshes, 0);
    h.es().emit("changed", { origins: ["tab-me", "tab-other"] });
    h.clock.advance(10);
    same("و.١٠ وكتابةُ زميلي تُحدِّث شاشتي", h.out.refreshes, 1);
    h.es().emit("changed", { origins: ["tab-other"] });
    h.clock.advance(10);
    same("و.١١ والثانيةُ في الثواني الخمس تنتظر…", h.out.refreshes, 1);
    h.clock.advance(LIVE_MIN_GAP_MS);
    same("و.١٢ …ثمّ تقع مرّةً واحدة", h.out.refreshes, 2);
    h.doc.hidden = true;
    h.es().emit("changed", { origins: ["tab-other"] });
    h.clock.advance(LIVE_MIN_GAP_MS * 2);
    same("و.١٣ والصفحةُ المخفيّة لا تُحدَّث (العودةُ إليها تُعيد الجلب)", h.out.refreshes, 2);
    h.doc.hidden = false;
    h.doc.fire("visibilitychange");
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.١٣ب **والعودةُ إليها بعد إشارةٍ فاتتها تُحدِّث مرّةً** (§4.if — بدل «always» مع كلّ فتح)", h.out.refreshes, 3);
    h.doc.hidden = true; h.doc.fire("visibilitychange"); h.doc.hidden = false; h.doc.fire("visibilitychange");
    h.clock.advance(LIVE_MIN_GAP_MS * 2);
    same("و.١٣ج **وعودةٌ بلا إشارةٍ فاتتها لا تُحدِّث شيئاً**", h.out.refreshes, 3);
    h.doc.overlay = true;
    h.es().emit("changed", { origins: ["tab-other"] });
    h.clock.advance(LIVE_MIN_GAP_MS * 3);
    same("و.١٤ ونافذةٌ مفتوحة تؤجّله — فلا يُعاد ملءُ نموذجٍ يكتبه الموظّف", h.out.refreshes, 3);
    h.doc.overlay = false;
    h.clock.advance(2000);
    same("و.١٥ وحين تُغلق يقع", h.out.refreshes, 4);
    h.es().emit("hello", { build: "build-A" });
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.١٦ واتصالٌ عاد بعد انقطاع يُحدِّث مرّةً — ربّما فاتته إشارات", h.out.refreshes, 5);
    const first = h.es();
    first.fail();
    h.clock.advance(3000);
    check(FakeES.all.length === 2 && h.es() !== first, "و.١٧ واتصالٌ أُغلق (ردٌّ بغير ٢٠٠) يُعاد بيدنا بعد مهلة", String(FakeES.all.length));
    h.stop();
    h.es().emit("changed", { origins: ["tab-other"] });
    h.clock.advance(LIVE_MIN_GAP_MS * 2);
    same("و.١٨ وبعد الإيقاف لا شيء", h.out.refreshes, 5);
  }
  {
    //  تاريخُ اليوم ورقمٌ افتراضيّ مملوءان سلفاً في صفحة تقرير — لم يكتبهما أحد.
    const prefilled = harness({ doc: fakeDoc({ fields: [input("2026-10-09", { type: "date" }), input("0", { type: "number" })] }) });
    prefilled.es().emit("hello", { build: "build-NEW" });
    prefilled.clock.advance(LIVE_IDLE_RELOAD_MS + 1_000);
    same("و.١٩أ والقيمةُ المملوءةُ سلفاً (لم يكتبها أحد) لا تمنع الإعادة", prefilled.out.reloads, 1);
    prefilled.stop();
    const h = harness();
    const field = input("اسمٌ لم يُحفظ");
    h.doc.fire("input", { target: field });
    h.es().emit("hello", { build: "build-NEW" });
    h.clock.advance(LIVE_IDLE_RELOAD_MS + 20_000);
    same("و.١٩ نسخةٌ أحدث ونصٌّ كتبه الموظّف: يظهر الشريط ولا تُعاد الصفحةُ وحدها", [h.out.updates, h.out.reloads], [["build-NEW"], 0]);
    (field as any).isConnected = false;
    h.clock.advance(15_000);
    same("و.٢٠ وحين يُحفظ فتُغلق نافذتُه (والصفحةُ خاملة) تُعاد وحدها", h.out.reloads, 1);
    h.stop();
    const again = harness({ doc: fakeDoc({ hidden: true }) });
    for (const [k, v] of Array.from(h.store.entries())) again.store.set(k, v);
    again.es().emit("hello", { build: "build-NEW" });
    again.clock.advance(60_000);
    same("و.٢١ ولا تُعاد مرّتين لرقمٍ واحد — فلا حلقةَ إن بقي الخادمُ يقول رقماً لا تصله الصفحة", again.out.reloads, 0);
    again.stop();
    const g = harness({ doc: fakeDoc({ overlay: true }) });
    g.es().emit("greeting", { at: 1 });
    same("و.٢٣ **وإشارةُ التحيّة تقع في الحال ولو كانت نافذةٌ مفتوحة** — هي النافذةُ التي تُغلقها، ولا تُحدِّث الشاشةَ كلَّها", [g.out.greetings, g.out.refreshes], [1, 0]);
    g.stop();
    const hidden = harness({ doc: fakeDoc({ hidden: true }) });
    hidden.es().emit("hello", { build: "build-NEW" });
    same("و.٢٢ والصفحةُ المخفيّةُ بلا نصّ تُعاد في الحال", hidden.out.reloads, 1);
    hidden.stop();
  }
  {
    //  §4.ij — المواضيعُ في الواجهة.
    const h = harness();
    h.es().emit("hello", { build: "build-A" });
    h.es().emit("changed", { origins: ["x"], topics: ["money", "reports"] });
    h.clock.advance(10);
    same("و.٢٤ إشارةٌ بمواضيع ⟵ تحديثٌ بمواضيعها وحدها", h.out.topics, [["money", "reports"]]);
    h.es().emit("changed", { origins: ["x"] });
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.٢٥ وإشارةٌ بلا مواضيع (خادمٌ قديم) ⟵ «*»", h.out.topics.at(-1), ["*"]);
    h.es().emit("changed", { origins: ["x"], topics: ["money"] });
    h.clock.advance(10);
    h.es().emit("changed", { origins: ["x"], topics: ["physio"] });
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.٢٦ **والمؤجَّلُ بالمهلة يُضمّ لا يُستبدَل** — إشارتان في الثواني الخمس ⟵ تحديثٌ واحد بموضوعيهما", [h.out.refreshes, h.out.topics.at(-1)], [3, ["money", "physio"]]);
    h.doc.overlay = true;
    h.es().emit("changed", { origins: ["x"], topics: ["manufacturing"] });
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    h.es().emit("changed", { origins: ["x"], topics: ["ai"] });
    h.clock.advance(LIVE_MIN_GAP_MS);
    h.doc.overlay = false;
    h.clock.advance(2000);
    same("و.٢٧ **والمؤجَّلُ بنافذةٍ مفتوحة كذلك** — والإشارةُ الأضيقُ بعدها لا تُسقط الأوسع", [h.out.refreshes, h.out.topics.at(-1)], [4, ["ai", "manufacturing"]]);
    h.doc.hidden = true;
    h.es().emit("changed", { origins: ["x"], topics: ["money"] });
    h.clock.advance(LIVE_MIN_GAP_MS * 2);
    h.doc.hidden = false;
    h.doc.fire("visibilitychange");
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.٢٨ **والعائدُ من الخلفية بعد إشارةٍ فاتته ⟵ «*»** — لا موضوعُ ما فاته وحده", [h.out.refreshes, h.out.topics.at(-1)], [5, ["*"]]);
    h.es().emit("hello", { build: "build-A" });
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.٢٩ **والاتصالُ العائد ⟵ «*»**", [h.out.refreshes, h.out.topics.at(-1)], [6, ["*"]]);
    h.es().emit("opus", { at: 1 });
    h.clock.advance(LIVE_MIN_GAP_MS + 10);
    same("و.٣٠ وإشارةُ Bionic AI لصاحبها ⟵ العلاجُ الطبيعيّ والمريض والمعاينة", h.out.topics.at(-1), ["medical", "patients", "physio"]);
    h.stop();
  }

  await cleanup();
  console.log(failures ? `\n❌ ${failures} فحصاً فشل` : "\n✅ كل فحوص التحديث الحيّ لكلّ مستخدم نجحت");
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  try { await cleanup(); } catch { /* */ }
  process.exit(1);
});
