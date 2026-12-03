// `GET /api/patients/search` — بحثُ المنتقيات (§4.ig): صفوفٌ خفيفة بلا زياراتٍ ولا دفعات، عشرون على الأكثر.
//
// كانت منتقياتُ المريض (فاتورةُ المحاسبة، و«بحث في كل المرضى»، ونافذةُ الدمج) تجلب `/api/patients` — **كلَّ** مريضٍ
// مع **كلّ** زياراته ودفعاته — ثمّ تبحث في المتصفّح. والآن الخادمُ يبحث بالسلّم نفسِه (`buildPatientSearch`)
// ويُرجع ما يُعرض وحده.
//
// **والنطاقُ نطاقُ «سجل المرضى» حرفاً** (`/api/patients/registry`): غيرُ المسؤول فرعُه النشط والمُتاحُ له (§4.t)،
// والمسؤولُ كلُّ الفروع أو فرعٌ يختاره؛ والمحذوفُ لا يظهر. فمعرفةُ الاسم أو الرمز لا تُخرج موظّفاً من فرعه.
import type { Express, RequestHandler } from "express";
import { and, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { patients } from "@shared/schema";
import { activePatientDrizzle } from "../patients/active_patient";
import { patientVisibleToScopeSql } from "../patients/branch_access";
import { isPatientService, patientHasService } from "../patient_activity";
import { aliasCodesByPatient } from "../patient_code/store";
import { storage } from "../storage";
import { buildPatientSearch, hasTrigram, searchTieBreaker } from "./sql";

/** أقصى ما يُرجعه بحثٌ واحد — المنتقي يُضيَّق بالكتابة لا بالتمرير. */
export const PATIENT_SEARCH_LIMIT = 20;

export function registerPatientSearchRoute(app: Express, isAuthenticated: RequestHandler) {
  app.get("/api/patients/search", isAuthenticated, async (req: any, res) => {
    const bs = (req.session as any)?.branchSession;
    const isAdmin = Boolean(bs?.isAdmin);
    if (!isAdmin && !bs?.permissions?.canViewPatients) {
      return res.status(403).json({ message: "ليس لديك صلاحية عرض المرضى" });
    }
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const limit = Math.min(PATIENT_SEARCH_LIMIT, Math.max(1, parseInt(String(req.query.limit)) || PATIENT_SEARCH_LIMIT));
    const exclude = parseInt(String(req.query.exclude ?? ""));
    const services = Array.from(new Set(String(req.query.services ?? "").split(",").map((x) => x.trim()))).filter(isPatientService);

    const conditions: SQL[] = [activePatientDrizzle() as SQL];
    if (!isAdmin) {
      conditions.push(patientVisibleToScopeSql([bs?.branchId ?? -1]));
    } else if (req.query.branchId && req.query.branchId !== "all") {
      const b = parseInt(String(req.query.branchId));
      if (Number.isFinite(b)) conditions.push(patientVisibleToScopeSql([b]));
    }
    if (Number.isFinite(exclude)) conditions.push(sql`${patients.id} <> ${exclude}`);
    if (services.length) conditions.push(sql`(${sql.join(services.map((s) => patientHasService(s)), sql` OR `)})`);

    let order: SQL[] = [sql`${patients.createdAt} DESC NULLS LAST`];
    if (q) {
      const trigram = await hasTrigram(db);
      const built = buildPatientSearch(q, { trigram });
      conditions.push(built.where);
      order = [sql`${built.rank} ASC`, searchTieBreaker(q, { trigram }), sql`${patients.createdAt} DESC NULLS LAST`];
    }
    //  بلا كتابةٍ: أحدثُ المسجَّلين في النطاق — ما يحتاجه المنتقي قبل أوّل حرف.
    const rows = await db.select({
      id: patients.id, patientCode: patients.patientCode, name: patients.name, phone: patients.phone,
      age: patients.age, address: patients.address, branchId: patients.branchId,
      isAmputee: patients.isAmputee, isPhysiotherapy: patients.isPhysiotherapy, isMedicalSupport: patients.isMedicalSupport,
      medicalCondition: patients.medicalCondition, totalCost: patients.totalCost, createdAt: patients.createdAt,
    }).from(patients).where(and(...conditions)).orderBy(...order).limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    //  وأقسامُ الحالات — دليلُ القسم الأقوى من الأعلام، كما كان في `/api/patients` (من المراجعة المستقلّة).
    const ids = page.map((r) => r.id);
    const [aliases, caseTypes] = await Promise.all([aliasCodesByPatient(ids), storage.getCaseTypesByPatientIds(ids)]);
    res.json({
      items: page.map((r) => ({ ...r, caseTypes: caseTypes.get(r.id) ?? [], ...(aliases.has(r.id) ? { aliasCodes: aliases.get(r.id) } : {}) })),
      hasMore,
    });
  });
}
