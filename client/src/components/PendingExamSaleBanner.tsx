// **لا بيعَ لمريضٍ ينتظر معاينةَ الطبيب** (§4.jc) — اللافتةُ في نوافذ البيع وحالتُها.
// الحارسُ الحقيقيّ في الخادم (أبوابُ البيع تردّ ٤٠٩ `sale_blocked_pending_exam`)، وهذه تقول السببَ قبل الضغط.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";

type PendingSaleBlock = {
  blocked: boolean; message: string | null;
  /** معاينةٌ موقَّعة تنتظر الحسم في الأطراف — تنبيهٌ أصفر لا منع (§4.jz). */
  decisionPending?: boolean; decisionMessage?: string | null;
};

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
  return {
    blocked: Boolean(q.data?.blocked), message: q.data?.message ?? null,
    decisionPending: Boolean(q.data?.decisionPending), decisionMessage: q.data?.decisionMessage ?? null,
  };
}

/**
 * **لافتةٌ صفراء — معاينةٌ موقَّعة تنتظر الحسم** (§4.jz): تقول إنّ مكانَ بيع ما قرّره الطبيب «إتمام البيع» على بطاقتها،
 * وزرٌّ إلى «بانتظار الحسم»، ومربّعُ «أكمله من هنا» يُعلَّم قبل الحفظ. لا منعَ في الخادم (قاعدةُ المالك: التنبيهُ بدل الحظر).
 */
export function PendingDecisionSaleBanner({ message, ack, onAck, ackLabel, href }: {
  message: string | null; ack: boolean; onAck: (v: boolean) => void; ackLabel: string; href: string;
}) {
  if (!message) return null;
  return (
    <div role="alert" dir="rtl" data-testid="pending-decision-sale-banner"
      className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{message}</span>
      </div>
      <div className="flex flex-wrap items-center gap-3 ps-6">
        <a href={href} data-testid="pending-decision-sale-open"
          className="font-medium underline underline-offset-2 hover:text-amber-950">
          افتح «بانتظار الحسم»
        </a>
      </div>
      <label className="flex cursor-pointer items-start gap-2 ps-6" data-testid="pending-decision-sale-ack-label">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-amber-600"
          data-testid="pending-decision-sale-ack" checked={ack} onChange={(e) => onAck(e.target.checked)} />
        <span>{ackLabel}</span>
      </label>
    </div>
  );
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
