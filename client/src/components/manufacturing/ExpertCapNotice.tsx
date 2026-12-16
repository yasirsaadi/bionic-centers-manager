// عدّادُ المتأخّرين في كلّ قائمة اختيار خبير، وتنبيهُ «فوق الحدّ» تحتها (§4.jt) — تنبيهٌ لا منع: الحفظُ يمرّ، والأمرُ ينتظر اعتماد د. ياسر.
// والمسؤولُ نفسُه لا يُحجَز (هو المعتمِد) — فيرى العدّادَ بلا «يحتاج اعتماد» ولا تنبيه.
import { AlertTriangle } from "lucide-react";
import { expertCapLabel, overCapNotice } from "@shared/late_cap";
import { useBranchSession } from "@/components/BranchGate";

export type ExpertWithCap = { id: number; displayName: string; lateCount?: number | null; overCap?: boolean | null };

/** نصُّ الخيار: الاسمُ وعدّادُه — يُوضع داخل `SelectItem` أو `option`. */
export function ExpertOptionLabel({ expert }: { expert: ExpertWithCap }) {
  const s = useBranchSession();
  const n = Number(expert.lateCount ?? 0);
  if (s?.isAdmin) return <>{n > 0 ? `${expert.displayName} — متأخرون: ${n}` : expert.displayName}</>;
  return <>{expertCapLabel(expert)}</>;
}

export function ExpertCapNotice({ experts, selectedId }: { experts: ExpertWithCap[] | undefined; selectedId: number | string | null | undefined }) {
  const s = useBranchSession();
  if (s?.isAdmin) return null;
  if (selectedId == null || selectedId === "") return null;
  const e = (experts ?? []).find((x) => String(x.id) === String(selectedId));
  if (!e || !e.overCap) return null;
  return (
    <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="expert-over-cap-notice">
      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
      <span>{overCapNotice(e.displayName, Number(e.lateCount ?? 0))}</span>
    </div>
  );
}
