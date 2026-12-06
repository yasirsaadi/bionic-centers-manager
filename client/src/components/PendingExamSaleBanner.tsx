// **لا بيعَ لمريضٍ ينتظر معاينةَ الطبيب** (§4.jc) — اللافتةُ في نوافذ البيع وحالتُها.
// الحارسُ الحقيقيّ في الخادم (أبوابُ البيع تردّ ٤٠٩ `sale_blocked_pending_exam`)، وهذه تقول السببَ قبل الضغط.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";

type PendingSaleBlock = { blocked: boolean; message: string | null };

export function usePendingExamSaleBlock(patientId: number | null | undefined, enabled: boolean) {
  const q = useQuery<PendingSaleBlock>({
    queryKey: [`/api/medical/patients/${patientId}/pending-sale-block`],
    enabled: enabled && typeof patientId === "number" && Number.isFinite(patientId),
    queryFn: async () => {
      const res = await fetch(`/api/medical/patients/${patientId}/pending-sale-block`, { credentials: "include" });
      //  **الفشلُ لا يمنع شيئاً هنا** — الخادمُ يحرس الحفظ نفسَه، فاللافتةُ تسكت ولا تُخمِّن.
      if (!res.ok) return { blocked: false, message: null };
      return res.json();
    },
  });
  return { blocked: Boolean(q.data?.blocked), message: q.data?.message ?? null };
}

export function PendingExamSaleBanner({ message, testId = "pending-exam-sale-banner" }: {
  message: string | null; testId?: string;
}) {
  if (!message) return null;
  return (
    <div role="alert" dir="rtl" data-testid={testId}
      className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}
