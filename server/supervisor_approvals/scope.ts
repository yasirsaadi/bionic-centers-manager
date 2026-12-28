// **مَن تُحكم أوامرُه باعتماد المسؤول، وأين** (§4.kk) — تقرؤه البوّابةُ والنقاطُ التي تعرض له ما كان للمسؤول وحده (معاينةٌ قبل الأمر، لا تنفيذ).
import { isSupervisorManager } from "@shared/supervisor_approval";
import { storage } from "../storage";
import { physioOfferingBranchIds } from "../physio_plans/store";
import { scopeReachesPatient } from "../patients/branch_access";

/** الفرعُ النشط إن كانت أوامرُ هذه الجلسة فيه تنتظر الاعتماد، وإلّا `null`. */
export async function supervisorScopeBranch(s: any): Promise<number | null> {
  if (!isSupervisorManager(s)) return null;
  return physioBranchOnly(Number(s.branchId));
}
/** الفرعُ إن كان فيه علاجٌ طبيعيّ، وإلّا `null`. */
export async function physioBranchOnly(branchId: number | null): Promise<number | null> {
  if (!branchId || !Number.isInteger(branchId) || branchId <= 0) return null;
  return (await physioOfferingBranchIds()).has(branchId) ? branchId : null;
}

/** هل يطلب هذا الحسابُ أوامرَ المسؤول على هذا الملفّ؟ — مريضُ علاجٍ طبيعيّ يصله فرعُه النشط. */
export async function supervisorRequestsForPatient(s: any, patientId: number): Promise<boolean> {
  const branchId = await supervisorScopeBranch(s);
  if (!branchId) return false;
  const p = await storage.getPatient(patientId);
  return Boolean(p && !(p as any).deletedAt && p.isPhysiotherapy && await scopeReachesPatient([branchId], p));
}
