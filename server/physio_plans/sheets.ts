// **الأوراقُ المطبوعة لكلّ جزء ولافتةُ «نسخةٌ أحدث» وإقرارُها** (ترحيل ٢١٠، §4.hj — المرحلةُ الخامسة، قرارا المالك ٨ و٩) — طبقةُ البيانات.
// القواعدُ الصرفة في `shared/physio_plan_sheets.ts`. كلُّ كتابةٍ في معاملةٍ بسطر تدقيق.
//
//  • **مستلِمو اللافتة والأوراق لكلّ جزء** = `partHoldersOf(planId, today)` — المُسنَدُ المؤهَّل والبدلاءُ المعتمَدون النافذون اليوم.
//  • **أساسُ اللافتة** لحاملٍ = أعلى ما رآه: آخرُ إقرارٍ له بالجزء (`physio_plan_part_acks`)، وبذرةُ حمله الجزء — نسخةُ إسناده (`assigned_version`)
//    ونسختُه يومَ فتحه (`seen_at`)، أو نسختُه يومَ اعتماد بديله. فلا تحسب اللافتةُ ما قبل حمله الجزء.
//  • **«ما تغيّر في جزئك»** = `diffSnapshots(الأساس، النافذة)` مقصوراً على أقسام الجزء؛ والفارغُ لا لافتةَ له ولا إقرار.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { digitText } from "@shared/digits";
import { PART_LABELS, PLAN_PARTS, type PlanPart } from "@shared/physio_plan_assignment";
import { diffSnapshots, type PlanDiff, type PlanSnapshot } from "@shared/physio_plan_versions";
import { bannerBaseline, diffForPart, sheetPart, SHEET_LABELS, type PlanSheet } from "@shared/physio_plan_sheets";
import { baghdadToday, partHoldersOf } from "./assignment";
import { PlanError, type Actor } from "./store";

const rows = (r: any): any[] => (r?.rows ?? r ?? []) as any[];
const iso = (v: any) => (v ? new Date(v).toISOString() : null);

/** النسخةُ النافذة يومَ لحظةٍ ما — آخرُ نسخةٍ كُتبت قبلها أو معها. */
async function versionAtTx(ex: any, planId: number, at: string | Date | null): Promise<number | null> {
  if (!at) return null;
  const r = rows(await ex.execute(sql`SELECT max(version)::int AS v FROM physio_plan_versions WHERE plan_id = ${planId} AND created_at <= ${new Date(at as any).toISOString()}::timestamptz`))[0];
  return r?.v ?? null;
}

export interface VersionRow { id: number; version: number; snapshot: PlanSnapshot; snapshotHash: string; how: string; reason: string | null; createdByName: string | null; createdAt: string | null }
export async function versionRowTx(ex: any, planId: number, version: number): Promise<VersionRow | null> {
  const r = rows(await ex.execute(sql`SELECT id, version, snapshot, snapshot_hash, how, reason, created_by_name, created_at FROM physio_plan_versions
      WHERE plan_id = ${planId} AND version = ${version}`))[0];
  return r ? { id: Number(r.id), version: Number(r.version), snapshot: r.snapshot, snapshotHash: String(r.snapshot_hash), how: r.how, reason: r.reason ?? null,
    createdByName: r.created_by_name ?? null, createdAt: iso(r.created_at) } : null;
}

/**
 * **أساسُ اللافتة** لهذا الحامل على هذا الجزء — أعلى ما رآه:
 *  • آخرُ إقرارٍ له بالجزء؛
 *  • بذرةُ إسناده (نسخةُ إسناده أو نسختُه يومَ أُسند، ونسختُه يومَ فتح الخطّة — **إن لم يكن نفّذ أو أقرّ قبلها**)؛
 *  • **بذرةُ البديل — لما يغطّيه بدلُه وحده**: بديلٌ معتمَد عن **المُسنَد الحاليّ لهذا الجزء** بنطاقٍ يشمل الخطّةَ والجزء؛ فبدلٌ عن زميلٍ
 *    لا يرفع أساسَ الحامل على أجزائه هو ولا على خططٍ أخرى (وما لا يغطّيه البدلُ اليوم لا يجعله حاملاً أصلاً — `partHoldersOf`)؛
 *  • أعلى نسخةٍ سجّل عليها الجزءَ في جلسةٍ قائمة — نفّذ عليها فقد رآها (ومنها ما نُفّذ قبل هذه المرحلة، فلا يُردّ مرّةً بعد النشر)؛
 *  • **وحاملٌ بمصدرٍ معروف لا تُعرف نسختُه** (إسنادٌ أو بدلٌ قبل النسخة ١) ⟵ النسخة ١، لا «بلا أساس» يُسقط اللافتةَ والقيدَ معاً.
 */
export async function baselineTx(ex: any, planId: number, part: PlanPart, userId: number): Promise<number | null> {
  const ack = rows(await ex.execute(sql`SELECT max(version)::int AS v FROM physio_plan_part_acks WHERE plan_id = ${planId} AND part = ${part} AND user_id = ${userId}`))[0];
  const seeds: (number | null)[] = [ack?.v ?? null];
  let known = false;
  const a = rows(await ex.execute(sql`SELECT assigned_version, assigned_at, seen_at FROM physio_plan_part_assignments WHERE plan_id = ${planId} AND part = ${part} AND user_id = ${userId}`))[0];
  const ran = rows(await ex.execute(sql`SELECT max(sp.plan_version)::int AS v FROM physio_plan_session_parts sp JOIN physio_plan_sessions ss ON ss.id = sp.session_id
     WHERE ss.plan_id = ${planId} AND ss.cancelled_at IS NULL AND sp.part = ${part} AND sp.recorded_by = ${userId}`))[0];
  if (a) {
    known = true;
    seeds.push(a.assigned_version ?? await versionAtTx(ex, planId, a.assigned_at));
    //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **فتحُ الخطّة أوّلَ مرّة يرفع الأساسَ لمن لم يعمل على جزئه بعد وحده**: مُسنَدٌ نفّذ أو أقرّ على نسخةٍ قديمة ثمّ فتح
    //  الخطّةَ أوّلَ مرّةٍ بعد تعديلها (كما تقول له رسالتُه) كان فتحُه يُسقط اللافتةَ والقيدَ معاً ولم يرَ ما تغيّر.
    if (a.seen_at && ack?.v == null && ran?.v == null) seeds.push(await versionAtTx(ex, planId, a.seen_at));
  }
  //  البديلُ المعتمَد يحمل الجزءَ من يوم اعتماده — بنسخة ذلك اليوم، **لبدلٍ عن مُسنَد هذا الجزء نفسِه**.
  for (const s of rows(await ex.execute(sql`SELECT s.decided_at FROM physio_plan_substitutions s
      JOIN physio_plan_part_assignments pa ON pa.plan_id = ${planId} AND pa.part = ${part} AND pa.user_id = s.assignee_id
     WHERE s.substitute_id = ${userId} AND s.status = 'approved' AND (s.part = ${part} OR s.part IS NULL)
       AND (s.plan_id = ${planId} OR s.plan_id IS NULL)`))) {
    known = true;
    seeds.push(await versionAtTx(ex, planId, s.decided_at));
  }
  seeds.push(ran?.v ?? null);
  if (known) seeds.push(1);
  return bannerBaseline(seeds);
}

export interface PartNotice { part: PlanPart; partLabel: string; fromVersion: number; toVersion: number; diff: PlanDiff }
/** **ما تغيّر في جزئك** منذ أساسه — `null` إن لم يتغيّر فيه شيء (أو لا يُعرف أساسُه). */
export async function partNoticeTx(ex: any, planId: number, part: PlanPart, userId: number, current: number | null): Promise<PartNotice | null> {
  if (!current) return null;
  const base = await baselineTx(ex, planId, part, userId);
  if (base === null || base >= current) return null;
  const [a, b] = await Promise.all([versionRowTx(ex, planId, base), versionRowTx(ex, planId, current)]);
  if (!a || !b) return null;
  const diff = diffForPart(diffSnapshots(a.snapshot, b.snapshot), part);
  return diff.empty ? null : { part, partLabel: PART_LABELS[part], fromVersion: base, toVersion: current, diff };
}

/** لافتاتُ السائل — لكلّ جزءٍ يحمله اليوم وتغيّر منذ رآه. */
export async function viewerNotices(plan: { id: number; opus_version?: number | null; opusVersion?: number | null }, userId: number | null, today = baghdadToday()): Promise<PartNotice[]> {
  if (!userId) return [];
  const current = Number(plan.opus_version ?? plan.opusVersion ?? 0) || null;
  const holders = await partHoldersOf(db, Number(plan.id), today);
  const out: PartNotice[] = [];
  for (const part of PLAN_PARTS) {
    if (!holders[part].includes(userId)) continue;
    const n = await partNoticeTx(db, Number(plan.id), part, userId, current);
    if (n) out.push(n);
  }
  return out;
}

export interface HolderAck { userId: number; name: string | null; lastVersion: number | null; lastAt: string | null; lastHow: string | null; needsAck: boolean; fromVersion: number | null }
/** **مَن أقرّ** — للمعتمِد: لكلّ جزءٍ حاملوه اليوم، وآخرُ نسخةٍ أقرّ بها كلٌّ منهم، وهل ينتظره إقرار. */
export async function ackStatus(plan: { id: number; opus_version?: number | null; opusVersion?: number | null }, today = baghdadToday()): Promise<Record<PlanPart, HolderAck[]>> {
  const current = Number(plan.opus_version ?? plan.opusVersion ?? 0) || null;
  const holders = await partHoldersOf(db, Number(plan.id), today);
  const ids = Array.from(new Set([...holders.devices, ...holders.exercises]));
  const names = new Map<number, string | null>(ids.length ? rows(await db.execute(sql`SELECT id, display_name FROM system_users WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`))
    .map((r) => [Number(r.id), r.display_name ?? null]) : []);
  const out: Record<PlanPart, HolderAck[]> = { devices: [], exercises: [] };
  for (const part of PLAN_PARTS) {
    for (const uid of holders[part]) {
      const last = rows(await db.execute(sql`SELECT version, how, acknowledged_at FROM physio_plan_part_acks WHERE plan_id = ${plan.id} AND part = ${part} AND user_id = ${uid}
          ORDER BY version DESC LIMIT 1`))[0];
      const n = await partNoticeTx(db, Number(plan.id), part, uid, current);
      out[part].push({ userId: uid, name: names.get(uid) ?? null, lastVersion: last?.version ?? null, lastAt: iso(last?.acknowledged_at), lastHow: last?.how ?? null,
        needsAck: Boolean(n), fromVersion: n?.fromVersion ?? null });
    }
  }
  return out;
}

/** **«قرأتُها»** — حاملُ الجزء يقرّ بالنسخة النافذة. الخطّةُ مقفلة، والنسخةُ المرسَلة هي النافذة (وإلّا ٤٠٩)، وحاملُ الجزء اليوم وحده. */
export interface Meta { ip?: string | null; userAgent?: string | null }
/**
 * `date` — **يومُ الجلسة التي يسجّلها** (من «تنفيذ جلسة» لجلسةٍ سابقة): البديلُ ليومٍ مضى يحمل الجزءَ يومَها لا اليوم، فيقرّ به ليسجّلها
 * (القيدُ يحكم بحاملي يوم الجلسة — فالإقرارُ يُقبل بالقاعدة نفسِها). يومٌ لا يسبق اليوم؛ وحاملُ اليوم يقرّ بلا يوم.
 */
export async function acknowledgePart(planId: number, part: PlanPart, version: number, actor: Actor, how: "read" | "printed" = "read", ex?: any, meta: Meta = {}, date?: string | null) {
  const run = async (tx: any) => {
    const plan = rows(await tx.execute(sql`SELECT id, origin, status, branch_id, opus_version FROM physio_plans WHERE id = ${planId} FOR UPDATE`))[0];
    if (!plan) throw new PlanError(404, "الخطّة غير موجودة");
    if (plan.origin !== "opus" || !plan.opus_version) throw new PlanError(409, "الإقرارُ لخطّةٍ مرقّمة النسخ وحدها", "opus_only");
    if (Number(plan.opus_version) !== version) {
      throw new PlanError(409, `عُدّلت الخطّة إلى النسخة ${digitText(Number(plan.opus_version))} — أعد التحميل`, "plan_version_changed", { currentVersion: Number(plan.opus_version) });
    }
    const holdsToday = actor.userId != null && (await partHoldersOf(tx, planId))[part].includes(actor.userId);
    const holdsThatDay = !holdsToday && actor.userId != null && date != null && (await partHoldersOf(tx, planId, date))[part].includes(actor.userId);
    if (!holdsToday && !holdsThatDay) {
      throw new PlanError(403, `يقرّ بجزء «${PART_LABELS[part]}» حاملُه اليوم — مُسنَدُه أو بديلُه المعتمَد`, "not_part_holder");
    }
    const v = await versionRowTx(tx, planId, version);
    if (!v) throw new PlanError(409, "النسخةُ غير موجودة", "version_missing");
    const ins = rows(await tx.execute(sql`INSERT INTO physio_plan_part_acks (plan_id, part, user_id, version, version_id, how)
        VALUES (${planId}, ${part}, ${actor.userId}, ${version}, ${v.id}, ${how}) ON CONFLICT DO NOTHING RETURNING version`));
    if (ins.length) {
      await logAudit({ entityType: "physio_plan", entityId: planId, action: "part_ack", userId: actor.userId, userName: actor.name, branchId: plan.branch_id,
        newValues: { part, version, how, snapshotHash: v.snapshotHash },
        notes: `${how === "printed" ? "طبع ورقةَ جزئه من" : "قرأ"} النسخة ${digitText(version)} — جزءُ «${PART_LABELS[part]}»`,
        ipAddress: meta.ip ?? null, userAgent: meta.userAgent ?? null, tx });
    }
    return { acknowledged: ins.length > 0, part, version };
  };
  return ex ? run(ex) : db.transaction(run);
}

/** **مَن يقرأ الورقة**: (ب) و(ج) حاملو جزئها والمعتمِد؛ (أ) نسخةُ الملفّ للمعتمِد ومَن يوقف الخطّةَ أو يخرّجها (الأخصائيُّ في فرعها). */
export async function sheetAccess(planId: number, sheet: PlanSheet, viewer: { userId: number | null; approver: boolean; canClose: boolean;
  /** §4.hj التكملة ٢ — قارئُ الطباعة (الاستقبال ومديرُ الفرع): ورقتا الأجزاء ونسخةُ الملفّ (التكملة ٣)، **وطباعتُه ليست إقراراً** (`holder: false`) ما لم يحمل الجزءَ نفسُه. */ printer?: boolean }) {
  const part = sheetPart(sheet);
  //  المعتمِدُ يفتح الأوراقَ كلَّها — **وإن كان حاملَ الجزء أيضاً فطباعتُه ورقتَه إقرارٌ** كغيره (لافتتُه تنطفئ بها).
  if (viewer.approver) return { ok: true as const, holder: Boolean(part && viewer.userId && (await partHoldersOf(db, planId))[part].includes(viewer.userId)) };
  //  §4.hj التكملة ٣ (طلبُ المالك) — **ونسخةُ الملفّ لقارئ الطباعة أيضاً** (الاستقبالُ يطبعها للملفّ)، ولا إقرارَ فيها أصلاً.
  if (!part) return viewer.canClose || viewer.printer ? { ok: true as const, holder: false } : { ok: false as const };
  const holders = await partHoldersOf(db, planId);
  if (viewer.userId && holders[part].includes(viewer.userId)) return { ok: true as const, holder: true };
  //  قارئُ الطباعة يفتح الورقةَ ولا يحمل جزءَها ⟵ طباعتُه سجلٌّ لا إقرار.
  return viewer.printer ? { ok: true as const, holder: false } : { ok: false as const };
}

/**
 * **سجلُّ الطباعة** — الورقةُ من النسخة النافذة (والمرسَلةُ غيرُها ⟵ ٤٠٩)، بنسختها وبصمتها ومَن طبعها؛ **وطباعةُ حامل الجزء ورقةَ جزئه إقرارٌ**
 * بتلك النسخة (`how = 'printed'`). في معاملةٍ واحدة تحت قفل الخطّة.
 */
export async function recordPrint(planId: number, sheet: PlanSheet, version: number, actor: Actor, asHolder: boolean, meta: Meta = {}) {
  return db.transaction(async (tx) => {
    const plan = rows(await tx.execute(sql`SELECT id, origin, status, branch_id, opus_version FROM physio_plans WHERE id = ${planId} FOR UPDATE`))[0];
    if (!plan) throw new PlanError(404, "الخطّة غير موجودة");
    if (plan.origin !== "opus" || !plan.opus_version) throw new PlanError(409, "الأوراقُ لخطّةٍ مرقّمة النسخ وحدها", "opus_only");
    if (Number(plan.opus_version) !== version) {
      throw new PlanError(409, `عُدّلت الخطّة إلى النسخة ${digitText(Number(plan.opus_version))} — أعد تحميل الورقة قبل طباعتها`, "plan_version_changed",
        { currentVersion: Number(plan.opus_version) });
    }
    const v = await versionRowTx(tx, planId, version);
    if (!v) throw new PlanError(409, "النسخةُ غير موجودة", "version_missing");
    const [p] = rows(await tx.execute(sql`INSERT INTO physio_plan_sheet_prints (plan_id, version_id, version, snapshot_hash, sheet, printed_by, printed_by_name)
        VALUES (${planId}, ${v.id}, ${version}, ${v.snapshotHash}, ${sheet}, ${actor.userId}, ${actor.name}) RETURNING id, printed_at`));
    await logAudit({ entityType: "physio_plan", entityId: planId, action: "sheet_print", userId: actor.userId, userName: actor.name, branchId: plan.branch_id,
      newValues: { sheet, version, versionId: v.id, snapshotHash: v.snapshotHash, printId: Number(p.id) },
      notes: `طُبعت «${SHEET_LABELS[sheet]}» من النسخة ${digitText(version)}`, ipAddress: meta.ip ?? null, userAgent: meta.userAgent ?? null, tx });
    const part = sheetPart(sheet);
    const ack = part && asHolder ? await acknowledgePart(planId, part, version, actor, "printed", tx, meta) : null;
    return { printId: Number(p.id), printedAt: iso(p.printed_at), version, snapshotHash: v.snapshotHash, acknowledged: ack?.acknowledged ?? false };
  });
}

/** آخرُ ما طُبع من كلّ ورقة — للّوح وللورقة نفسِها («طُبعت من النسخة ن»). */
export async function lastPrints(planId: number) {
  return rows(await db.execute(sql`SELECT DISTINCT ON (sheet) sheet, version, snapshot_hash, printed_by_name, printed_at FROM physio_plan_sheet_prints
      WHERE plan_id = ${planId} ORDER BY sheet, printed_at DESC, id DESC`)).map((r) => ({ sheet: r.sheet as PlanSheet, version: Number(r.version),
    snapshotHash: String(r.snapshot_hash), printedByName: r.printed_by_name ?? null, printedAt: iso(r.printed_at) }));
}

/** خططٌ طُبعت منها ورقة — زرُّ «حذف» لا يظهر لها (الخادمُ يردّه ٤٠٩ `plan_sheet_printed`). */
export async function printedPlanIds(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  return new Set(rows(await db.execute(sql`SELECT DISTINCT plan_id FROM physio_plan_sheet_prints WHERE plan_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`))
    .map((r) => Number(r.plan_id)));
}

export async function hasPrintedSheetTx(ex: any, planId: number): Promise<boolean> {
  return rows(await ex.execute(sql`SELECT 1 FROM physio_plan_sheet_prints WHERE plan_id = ${planId} LIMIT 1`)).length > 0;
}
