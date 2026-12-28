// **طلباتي لتصحيح الدفعات والتكلفة** (§4.hh — ترحيلا ٢٠٦ و٢٠٧) — لحامل «طلب تصحيح المدفوعات وتكلفة الأقسام (بموافقة المسؤول)»: ما قدّمه هو وحده من طلبات
// (الدفعاتُ وتكلفةُ الأقسام — التكملة ٣)،
// المعلَّقُ والمعتمَدُ والمرفوض، بقيمة كلّ حقلٍ قبل وبعد وقرار المسؤول وملاحظته. **قراءةٌ وحدها** — القرارُ للمسؤول في «طلبات التصحيح».
//
// النقطةُ `GET /api/payment-corrections/mine` تقرأ الهويّةَ من الجلسة وحدها، فلا يُقرأ طلبُ زميل؛ والبطاقةُ هي بطاقةُ المسؤول نفسُها
// (`CorrectionCard` بلا أزرار) — فلا يختلف ما يراه الطالبُ عمّا يراه المعتمِد.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, AlertCircle, Hourglass } from "lucide-react";
import { SupervisorRequestsSection } from "@/components/SupervisorRequests";
import { useBranchSession } from "@/components/BranchGate";
import { isSupervisorManager } from "@shared/supervisor_approval";
import { CorrectionCard, type CorrectionRow } from "./PaymentCorrections";

type Status = "pending" | "approved" | "rejected";
const FILTERS: Array<{ key: Status; label: string }> = [
  { key: "pending", label: "بانتظار الاعتماد" },
  { key: "approved", label: "معتمَدة" },
  { key: "rejected", label: "مرفوضة" },
];

export default function MyPaymentCorrections() {
  const [status, setStatus] = useState<Status>("pending");
  const { data, isLoading, isError, error } = useQuery<CorrectionRow[]>({
    queryKey: ["/api/payment-corrections/mine", status],
    queryFn: async () => {
      const res = await fetch(`/api/payment-corrections/mine?status=${status}`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as any));
        throw new Error(body?.message || "تعذّر جلب طلباتك لتصحيح الدفعات");
      }
      return res.json();
    },
  });
  const rows = data ?? [];
  const supervisor = isSupervisorManager(useBranchSession());

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex items-center gap-2">
        <Hourglass className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold text-primary">طلباتي لتصحيح الدفعات والتكلفة</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        كلُّ تعديلٍ أو حذفٍ لدفعةٍ، وكلُّ تعديلٍ لتكلفة قسم، قدّمتَه يصل المسؤولَ العام طلباً، ولا يتغيّر شيءٌ حتى يعتمده. هنا طلباتُك وحدها
        وحالُ كلٍّ منها، ويصلك قرارُه في جرس التطبيق.
      </p>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Button key={f.key} size="sm" variant={status === f.key ? "default" : "outline"}
            onClick={() => setStatus(f.key)} data-testid={`my-corrections-filter-${f.key}`}>
            {f.label}
          </Button>
        ))}
        {status === "pending" && rows.length > 0 && (
          <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 self-center" data-testid="my-corrections-count">{rows.length}</Badge>
        )}
      </div>

      {supervisor && <SupervisorRequestsSection status={status} mine />}

      {isLoading ? (
        <Card><CardContent className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
        </CardContent></Card>
      ) : isError ? (
        <Card><CardContent className="py-10 text-center space-y-2">
          <AlertCircle className="w-8 h-8 mx-auto text-destructive" />
          <p className="text-sm text-destructive">{(error as Error)?.message}</p>
        </CardContent></Card>
      ) : rows.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-my-corrections-empty">
          {status === "pending" ? "لا طلباتِ تصحيحٍ لك بانتظار الاعتماد." : "لا طلباتٍ لك بهذه الحالة."}
        </CardContent></Card>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <div key={r.id} className="space-y-1">
              <CorrectionCard r={r} readOnly approveDisabled rejectDisabled onApprove={() => {}} onReject={() => {}} />
              <Link href={`/patients/${r.patientId}`} className="text-xs text-primary underline underline-offset-2 px-1"
                data-testid={`my-correction-${r.id}-patient-link`}>
                افتح ملفّ المريض
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
