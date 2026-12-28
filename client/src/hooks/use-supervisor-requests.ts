// هل يطلب هذا الحسابُ الآن أوامرَ المسؤول باعتماده (§4.kk)؟ — المشرفُ العام للعلاج الطبيعي وهو يعمل في فرع علاجٍ طبيعيّ. والخادمُ هو الحَكَم.
import { useQuery } from "@tanstack/react-query";
import { useBranchSession } from "@/components/BranchGate";
import { isSupervisorManager } from "@shared/supervisor_approval";

export function useSupervisorRequests(): boolean {
  const session = useBranchSession();
  const eligible = isSupervisorManager(session);
  const { data = [] } = useQuery<{ id: number; offersPhysio?: boolean }[]>({ queryKey: ["/api/branches"], enabled: eligible });
  return eligible && Array.isArray(data) && Boolean(data.find((b) => b.id === session?.branchId)?.offersPhysio);
}
