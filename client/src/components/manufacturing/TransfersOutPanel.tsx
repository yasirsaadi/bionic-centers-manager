import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ChevronDown, ChevronUp } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { BranchChip } from "@/components/BranchChip";
import { SERVICE_TYPE_LABELS, STATUS_LABELS } from "@shared/manufacturing";

//  §4.ju — «حالاتٌ حُوِّلت منك» عند الخبير القديم (طلبُ المالك ٢٠٢٦-١٢-١٧): متى سلّم الطرفَ ولمن، للقراءة وحدها
//  (الخبيرُ القديم لا يفتح أمراً لم يعد له). والجديدُ يرى «استُلم من … بتاريخ» على بطاقة الأمر نفسِه.
export interface TransferredOut {
  historyId: number; orderId: number; patientName: string; patientCode: string | null; branchName: string | null;
  serviceType: string; at: string; toName: string | null; currentExpertName: string | null; backWithMe: boolean; status: string;
}

export function fmtTransferDate(iso: string): string {
  return new Date(iso).toLocaleDateString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", year: "numeric", month: "short", day: "numeric" });
}

export function TransfersOutPanel() {
  const [open, setOpen] = useState(false);
  const { data: rows = [] } = useQuery<TransferredOut[]>({ queryKey: ["/api/manufacturing/my-transfers-out"] });
  if (rows.length === 0) return null;
  return (
    <div className="mb-3" data-testid="transfers-out">
      <button type="button" onClick={() => setOpen((v) => !v)} data-testid="button-transfers-out"
        className="w-full flex items-center justify-between gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900 hover:bg-violet-100">
        <span className="flex items-center gap-2 font-semibold">
          <ArrowLeftRight className="w-4 h-4" /> حالات حُوِّلت منك إلى خبيرٍ آخر ({rows.length})
        </span>
        {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {rows.map((r) => (
            <Card key={r.historyId} data-testid={`transfer-out-${r.historyId}`}>
              <CardContent className="px-4 py-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold">{r.patientName}</span>
                  {r.patientCode && <span className="text-xs text-muted-foreground">{r.patientCode}</span>}
                  {r.branchName && <BranchChip name={r.branchName} size="xs" />}
                  <span className="text-xs text-muted-foreground">{SERVICE_TYPE_LABELS[r.serviceType as "prosthetic"] ?? r.serviceType}</span>
                </div>
                <div className="text-sm mt-1">
                  حُوِّل منك إلى <b>{r.toName ?? "—"}</b> بتاريخ <b data-testid={`transfer-out-date-${r.historyId}`}>{fmtTransferDate(r.at)}</b>
                </div>
                <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-3">
                  {r.backWithMe
                    ? <span className="text-green-700 font-semibold">عاد إليك بعدها</span>
                    : r.currentExpertName && r.currentExpertName !== r.toName && <span>خبيرُه اليوم: {r.currentExpertName}</span>}
                  <span>الحالة: {STATUS_LABELS[r.status as keyof typeof STATUS_LABELS] ?? r.status}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
