// **رسالةٌ جماعية للمرضى** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — §4.il): يكتب المسؤولُ جملةً ويضغط «إرسال» فتصل كلَّ مريضٍ اشترى ونزّل التطبيق.
//   المستلمون: أهليّةُ البوابة (`eligiblePatientSql` — مَن اشترى وحده) **وجهازٌ داخلٌ نشِط** (غيرُ مُخرَج ولا منتهٍ) — «نزّل التطبيق».
//   الصندوقُ: صفٌّ واحد **لكلّ عائلة** (العائلةُ على الهاتف نفسِه ترى صندوقَ بعضها — `familyOfTx` — فصفٌّ لكلٍّ منهم يكرّر الرسالة)،
//   وببصمةٍ لكلّ إرسالٍ ومريض فلا يتكرّر بإعادة. والإشعارُ لأجهزة المستلمين كلِّهم بعد الالتزام، بلا انتظار، وعددُ ما وصل يُكتب في السجلّ.
//   GET  /api/admin/patient-broadcasts — عددُ المستلمين الآن وآخرُ الرسائل (للمسؤول العامّ وحده)
//   POST /api/admin/patient-broadcasts — { text } ⟵ الإرسال (بسطر تدقيق)، والنصُّ نفسُه من المرسِل نفسِه خلال دقيقة ⟵ ٤٠٩ (ضغطتان)
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { getSession } from "../sessions_module/permissions";
import { sendPatientPushes } from "../web_push/push";
import { BROADCAST_KIND, parseBroadcastText } from "@shared/patient_broadcast";
import { PORTAL_PATH } from "@shared/patient_portal";
import { eligiblePatientSql, familyOfTx } from "./eligibility";
import { insertInboxTx } from "./store";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

/** المستلمون الآن: مَن اشترى وله جهازٌ داخلٌ نشِط — بترتيب الرقم. */
export async function broadcastAudienceTx(ex: Ex | null | undefined): Promise<number[]> {
  const rows = await rowsOf<{ id: number }>(ex ?? (db as any), sql`
    SELECT p.id FROM patients p
     WHERE ${eligiblePatientSql("p")}
       AND EXISTS (SELECT 1 FROM patient_portal_devices d WHERE d.patient_id = p.id AND d.revoked_at IS NULL AND d.expires_at > now())
     ORDER BY p.id`);
  return rows.map((r) => Number(r.id));
}

export const BROADCAST_DUPLICATE_MESSAGE = "أُرسلت هذه الرسالةُ نفسُها قبل أقلّ من دقيقة — لم تُرسَل ثانيةً";

/** يكتب الإرسالَ وصفوفَ الصندوق في معاملةٍ واحدة ⟵ رقمُه والمستلمون وصندوقُ كلٍّ منهم. */
export async function createBroadcastTx(p: { text: string; userId: number | null; userName: string | null }) {
  return db.transaction(async (tx) => {
    //  ضغطتان متتاليتان لا تُرسلان مرّتين: القفلُ على المرسِل، ثمّ النصُّ نفسُه خلال دقيقة.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('patient_broadcast'))`);
    const [dup] = await rowsOf(tx as any, sql`SELECT id FROM patient_broadcasts
      WHERE text = ${p.text} AND created_by IS NOT DISTINCT FROM ${p.userId} AND created_at > now() - interval '60 seconds' LIMIT 1`);
    if (dup) return { duplicate: true as const };
    const audience = await broadcastAudienceTx(tx as any);
    const [b] = await rowsOf<{ id: number }>(tx as any, sql`INSERT INTO patient_broadcasts (text, created_by, created_by_name, recipients)
      VALUES (${p.text}, ${p.userId}, ${p.userName}, ${audience.length}) RETURNING id`);
    const id = Number(b.id);
    const inboxOf = new Map<number, number>();
    let rows = 0;
    for (const pid of audience) {
      if (inboxOf.has(pid)) continue;
      //  العائلةُ ترى صندوقَ بعضها — فالرسالةُ صفٌّ واحد لها كلِّها، وإشعارُ كلّ هاتفٍ برقمه. **والعائلةُ مغلقةٌ بالتعدّي** (المراجعةُ المستقلّة):
      //  `familyOfTx` ليست متعدّية (سلسلةُ «قريبٌ يستعمل الرقم» بعد تغيير رقمٍ واحد) — فيُجمع المكوّنُ كلُّه قبل الصفّ، وإلّا رأى الوسطُ الرسالةَ مرّتين.
      const group = new Set<number>([pid]);
      for (const queue = [pid]; queue.length;) {
        for (const f of await familyOfTx(tx as any, queue.shift()!)) if (!group.has(f.id)) { group.add(f.id); queue.push(f.id); }
      }
      const inboxId = await insertInboxTx(tx as any, { patientId: pid, kind: BROADCAST_KIND, text: p.text, dedupeKey: `broadcast:${id}:${pid}` });
      if (inboxId == null) continue;
      rows++;
      for (const m of Array.from(group)) if (!inboxOf.has(m)) inboxOf.set(m, inboxId);
    }
    await tx.execute(sql`UPDATE patient_broadcasts SET inbox_rows = ${rows} WHERE id = ${id}`);
    return { duplicate: false as const, id, audience, inboxOf };
  });
}

/** الإشعارُ بعد الالتزام — ويُكتب عددُ ما وصل. لا يرمي. */
export async function pushBroadcast(id: number, text: string, audience: number[], inboxOf: Map<number, number>): Promise<number> {
  let pushed = 0;
  try {
    pushed = await sendPatientPushes(audience.filter((pid) => inboxOf.has(pid)).map((patientId) => ({
      patientId, payload: { id: inboxOf.get(patientId)!, title: "مراكز د. ياسر الساعدي", body: text, url: PORTAL_PATH, tag: `portal-broadcast-${id}` },
    })));
  } catch { console.error("[broadcast] push failed"); }
  try { await db.execute(sql`UPDATE patient_broadcasts SET pushed = ${pushed}, finished_at = now() WHERE id = ${id}`); } catch { /* السجلُّ وحده */ }
  return pushed;
}

export function registerPatientBroadcastRoutes(app: Express, isAuthenticated: any) {
  const adminOnly = (req: Request, res: Response) => {
    const s = getSession(req as any);
    if (!s?.isAdmin) { res.status(403).json({ error: "للمسؤول وحده" }); return null; }
    return s;
  };

  app.get("/api/admin/patient-broadcasts", isAuthenticated, async (req: Request, res: Response) => {
    if (!adminOnly(req, res)) return;
    try {
      const audience = (await broadcastAudienceTx(null)).length;
      const items = await rowsOf(db as any, sql`SELECT id, text, created_by_name, created_at, recipients, inbox_rows, pushed, finished_at
        FROM patient_broadcasts ORDER BY created_at DESC, id DESC LIMIT 50`);
      res.json({ audience, items: items.map((r: any) => ({ id: Number(r.id), text: r.text, byName: r.created_by_name ?? null,
        createdAt: new Date(r.created_at).toISOString(), recipients: Number(r.recipients), inboxRows: Number(r.inbox_rows),
        pushed: r.pushed == null ? null : Number(r.pushed), finished: r.finished_at != null })) });
    } catch { console.error("[broadcast] list failed"); res.status(500).json({ error: "تعذّر التحميل" }); }
  });

  app.post("/api/admin/patient-broadcasts", isAuthenticated, async (req: Request, res: Response) => {
    const s = adminOnly(req, res);
    if (!s) return;
    const parsed = parseBroadcastText(req.body?.text);
    if (typeof parsed === "string") return res.status(400).json({ error: parsed });
    try {
      const out = await createBroadcastTx({ text: parsed.text, userId: s.userId ?? null, userName: s.displayName ?? null });
      if (out.duplicate) return res.status(409).json({ code: "broadcast_duplicate", error: BROADCAST_DUPLICATE_MESSAGE });
      await logAudit({ entityType: "patient_broadcast", entityId: out.id, action: "create", branchId: null,
        newValues: { text: parsed.text, recipients: out.audience.length }, userId: s.userId ?? null, userName: s.displayName ?? null,
        ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null });
      void pushBroadcast(out.id, parsed.text, out.audience, out.inboxOf);
      res.status(201).json({ id: out.id, recipients: out.audience.length });
    } catch { console.error("[broadcast] send failed"); res.status(500).json({ error: "تعذّر الإرسال" }); }
  });
}
