// **سقفُ المتأخّرين لخبراء الأطراف** (§4.jt — قراراتُ المالك ٢٠٢٦-١٢-١٦/١٧) — قطعُ الواجهة للخبير والقوائم.
//
//  · `ExpertLateCounter` — عدّادُ الخبير نفسِه أعلى «التنبيهات»: كم حالةً فات موعدُها، والحدّ ٥.
//  · `LateExclusionButton` — بجانب كلّ حالةٍ متأخرة (بعذرٍ أو بدونه): «إخراج من العدّاد» بسببٍ تفصيليّ ⟵ يصل د. ياسر للاعتماد.
//  · `LateExclusionBadge` · `LateCapHeldBadge` — حالُ الطلب على البطاقة.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Gauge, Hourglass, ShieldCheck } from "lucide-react";
import { LATE_CAP_LIMIT, LATE_EXCLUSION_REASON_MIN, LATE_EXCLUSION_REASON_MAX } from "@shared/late_cap";

export type LateExclusionState = "pending" | "approved" | null | undefined;

export function ExpertLateCounter() {
  const { data } = useQuery<{ lateCount: number; excused: number; limit: number; overCap: boolean }>({
    queryKey: ["/api/late-cap/me"],
  });
  if (!data) return null;
  const tone = data.overCap ? "border-red-300 bg-red-50 text-red-900"
    : data.lateCount === data.limit ? "border-amber-300 bg-amber-50 text-amber-900"
    : "border-emerald-300 bg-emerald-50 text-emerald-900";
  return (
    <div className={`mb-4 rounded-lg border px-4 py-3 text-sm ${tone}`} data-testid="expert-late-counter">
      <div className="flex items-center gap-2 font-bold">
        <Gauge className="h-4 w-4" />
        عدّاد المتأخرين عندك: {data.lateCount} من {data.limit}
        {data.excused > 0 && <span className="font-normal text-xs">(منها {data.excused} بعذر مكتوب)</span>}
      </div>
      <p className="mt-1 text-xs leading-relaxed">
        {data.overCap
          ? `تجاوزتَ الحدّ (${LATE_CAP_LIMIT}): أيُّ مريضٍ جديد يُسنَد إليك ينتظر اعتماد د. ياسر قبل أن يصلك. سلِّم المتأخرين أو اطلب إخراج حالةٍ لها سببٌ حقيقيّ من العدّاد.`
          : `الحدّ ${LATE_CAP_LIMIT} حالات فات موعدُ تسليمها. بعد ذلك يحتاج إسنادُ أيّ مريضٍ جديد إليك اعتمادَ د. ياسر. والحالةُ التي لها سببٌ حقيقيّ تخرجها من العدّاد بزرّ «إخراج من العدّاد» وبعد اعتماد د. ياسر.`}
      </p>
    </div>
  );
}

export function LateExclusionBadge({ state }: { state: LateExclusionState }) {
  if (state === "approved") {
    return (
      <Badge className="mt-1 text-xs bg-sky-100 text-sky-800 border-sky-200 gap-1" data-testid="badge-late-excluded">
        <ShieldCheck className="h-3 w-3" /> خارج العدّاد باعتماد د. ياسر
      </Badge>
    );
  }
  if (state === "pending") {
    return (
      <Badge className="mt-1 text-xs bg-violet-100 text-violet-800 border-violet-200 gap-1" data-testid="badge-late-exclusion-pending">
        <Hourglass className="h-3 w-3" /> طلب الإخراج من العدّاد بانتظار د. ياسر
      </Badge>
    );
  }
  return null;
}

export function LateCapHeldBadge() {
  return (
    <Badge className="text-xs bg-violet-100 text-violet-800 border-violet-200 gap-1" data-testid="badge-late-cap-held">
      <Hourglass className="h-3 w-3" /> بانتظار اعتماد الإسناد — الخبير فوق حدّ المتأخرين
    </Badge>
  );
}

/** زرُّ الخبير بجانب الحالة المتأخرة — داخل بطاقةٍ هي رابط، فيوقف انتقال الضغطة. */
export function LateExclusionButton({ orderId, patientName, state }: { orderId: number; patientName: string; state: LateExclusionState }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { toast } = useToast();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/manufacturing/orders/${orderId}/late-exclusion`, { reason: reason.trim() })).json(),
    onSuccess: () => {
      setOpen(false); setReason("");
      toast({ title: "أُرسل الطلب إلى د. ياسر", description: "تبقى الحالةُ في العدّاد حتى يعتمد طلبك. وتبقى بحالها وتذكيرها وموعدها." });
      qc.invalidateQueries({ queryKey: ["/api/manufacturing/notifications"] });
      qc.invalidateQueries({ queryKey: ["/api/late-cap/me"] });
    },
    onError: (e: any) => toast({ title: "لم يُرسَل الطلب", description: String(e?.message ?? e).replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  if (state) return <LateExclusionBadge state={state} />;
  const stop = (e: React.SyntheticEvent) => { e.preventDefault(); e.stopPropagation(); };
  const len = reason.trim().length;
  return (
    <span onClick={stop}>
      <Button type="button" size="sm" variant="outline" className="mt-1 h-7 text-xs border-sky-300 text-sky-800 hover:bg-sky-50"
        onClick={(e) => { stop(e); setOpen(true); }} data-testid={`button-late-exclusion-${orderId}`}>
        إخراج من العدّاد
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent dir="rtl" className="max-w-md" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>إخراج حالة {patientName} من عدّاد المتأخرين</DialogTitle>
            <DialogDescription className="text-right leading-relaxed">
              اكتب السببَ بالتفصيل. يصل الطلب إلى د. ياسر، ولا تخرج الحالة من العدّاد إلّا بعد اعتماده.
              وتبقى الحالةُ بحالها وتذكيرها وموعدها، ويراها مدير الفرع كلَّ أسبوع حتى تُسلَّم.
            </DialogDescription>
          </DialogHeader>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} maxLength={LATE_EXCLUSION_REASON_MAX}
            placeholder="مثال: المريض مسافر خارج العراق حتى نهاية الشهر ولا يمكن أخذ القياس قبل عودته" data-testid="input-late-exclusion-reason" />
          <p className={`text-xs ${len >= LATE_EXCLUSION_REASON_MIN ? "text-muted-foreground" : "text-amber-700"}`}>
            {len >= LATE_EXCLUSION_REASON_MIN ? "السبب كافٍ." : `السبب تفصيليّ: ${LATE_EXCLUSION_REASON_MIN} حرفاً على الأقل (كتبت ${len}).`}
          </p>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>إلغاء</Button>
            <Button disabled={len < LATE_EXCLUSION_REASON_MIN || m.isPending} onClick={() => m.mutate()} data-testid="button-late-exclusion-send">
              إرسال إلى د. ياسر
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
}
