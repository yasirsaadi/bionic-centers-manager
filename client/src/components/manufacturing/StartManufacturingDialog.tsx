import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { usePermissions } from "@/hooks/usePermissions";
import { Hammer, Loader2 } from "lucide-react";
import { onlyRoles } from "@shared/user_roles";
import { ExpertOptionLabel, ExpertCapNotice } from "@/components/manufacturing/ExpertCapNotice";

// "Start manufacturing" for a prosthetic/medical-support patient who was
// registered as examination-only (no cost → no expert → no work order) and
// has now decided to buy. Visible to reception (own branch), managers and
// admin — only when the patient has NO active work order.
export function StartManufacturingDialog({ patient }: {
  patient: { id: number; branchId: number; isAmputee?: boolean | null; isMedicalSupport?: boolean | null };
}) {
  const [open, setOpen] = useState(false);
  const [expertUserId, setExpertUserId] = useState("");
  const [expected, setExpected] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const session = useBranchSession();
  const permissions = usePermissions();

  const isExpertRole = onlyRoles(session, ["prosthetics_expert"]); // حصر (§4.ch)
  //  المفتاحُ يحكم لا الدور (قرارُ المالك ٢٠٢٦-٠٩-٣٠) — كالخادم.
  const mayStart = !isExpertRole && (session?.isAdmin || permissions.canAddPatients);

  // Same key as PatientWorkOrderCard — deduped by react-query.
  const { data: summary } = useQuery<any>({
    queryKey: [`/api/manufacturing/patient/${patient.id}/summary`],
    enabled: mayStart && !!patient.id,
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/patient/${patient.id}/summary`, { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
  });

  //  حلقاتُ أجهزته — نفسُ مفتاح صفحة المريض، فلا طلبَ ثانٍ.
  const { data: episodeData } = useQuery<{ episodes?: any[] }>({
    queryKey: [`/api/patients/${patient.id}/device-episodes`],
    enabled: mayStart && !!patient.id,
    queryFn: async () => {
      const res = await fetch(`/api/patients/${patient.id}/device-episodes`, { credentials: "include" });
      if (!res.ok) return { episodes: [] };
      return res.json();
    },
  });

  const { data: experts = [] } = useQuery<{ id: number; displayName: string }[]>({
    queryKey: ["/api/manufacturing/experts", patient.branchId],
    enabled: open,
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/experts?branchId=${patient.branchId}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const start = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/manufacturing/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          patientId: patient.id,
          expertUserId: Number(expertUserId),
        }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || "تعذّر بدء التصنيع");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/manufacturing/patient/${patient.id}/summary`] });
      queryClient.invalidateQueries({ queryKey: [`/api/manufacturing/patient/${patient.id}/orders`] });
      queryClient.invalidateQueries({ queryKey: ["/api/manufacturing/notifications"] });
      toast({ title: "تم بدء التصنيع وإسناد الخبير" });
      setOpen(false);
      setExpertUserId("");
      setExpected("");
    },
    onError: (err: any) => toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });

  // The initial build needs the doctor's signed exam first (the server
  // enforces this too). Same query key as the exam card — deduped.
  const { data: examData } = useQuery<{ exams: any[] }>({
    queryKey: [`/api/medical/patients/${patient.id}/exams`],
    enabled: mayStart && !!patient.id,
    queryFn: async () => {
      const res = await fetch(`/api/medical/patients/${patient.id}/exams`, { credentials: "include" });
      if (!res.ok) return { exams: [] };
      return res.json();
    },
  });
  // Mirrors the server's serviceType derivation: prosthetic first.
  const derivedService = patient.isAmputee ? "prosthetic" : "medical_support";
  const rxExam = (examData?.exams ?? []).find((e: any) => e.caseType === derivedService);
  const hasExam = !!rxExam;
  // The doctor's suggested expert pre-fills the picker here too, so the same
  // decision doesn't have to be made twice on two different screens.
  const proposedExpertId: number | null =
    typeof rxExam?.proposedExpertUserId === "number" ? rxExam.proposedExpertUserId : null;
  useEffect(() => {
    if (!open || proposedExpertId == null) return;
    setExpertUserId((prev) => prev || String(proposedExpertId));
  }, [open, proposedExpertId]);
  // Legacy patients (registered before the exam system) are exempt from the
  // exam gate — same rule the server applies.
  const legacyExempt = Boolean((examData as any)?.legacyExempt);

  // ══ **اختصارٌ لمن لم يكن له جهازٌ قطّ — لا لمن سُلِّم جهازُه** ═════════
  //  كان الشرط «لا أمرَ نشط»، فمتى اكتمل أمرُ المريض الأول صار «غيرَ نشط»
  //  **فعاد الزرُّ يظهر على ملفٍّ سُلِّم جهازُه** — يبدأ جهازاً ثانياً بلا
  //  حلقةٍ ولا معاينةٍ جديدة ولا سعر. ورآه المالك حيّاً على الإنتاج.
  //
  //  والقاعدةُ الآن: **أيُّ أمرٍ سابق مهما كانت حالتُه يُغلق هذا الباب**.
  //  فالمريضُ العائد بابُه «إضافة خدمة جديدة»: حلقةٌ ومعاينةٌ وسعرٌ واعتماد.
  //  والخادم يفرض الشيءَ نفسه (`hasPriorDevice`) فلا يُعتمَد على إخفاءِ زرّ.
  //
  //  **والتاريخُ لا يُمَسّ**: الأمرُ المكتمل وخبيرُه يبقيان معروضين في بطاقة
  //  التصنيع كما هما — هذا منعُ بابٍ لا حذفُ سجلّ.
  //  **والحلقةُ تُغلقه أيضاً**: ملفٌّ فُتحت له حلقةُ جهاز — مفتوحةً كانت أو
  //  مسلَّمة — يعرف البابَ الحديث، فلا يُعرَض عليه الاختصار. ولولا ذلك ظهر
  //  الزرُّ لمريضٍ حلقتُه بانتظار المعاينة ثم ردّه الخادمُ بـ409.
  const hasAnyOrder = Boolean(summary) || (episodeData?.episodes ?? []).length > 0;
  if (!mayStart || hasAnyOrder || (!hasExam && !legacyExempt)) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="gap-2 border-primary/40 text-primary hover:bg-primary/5" data-testid="button-start-manufacturing">
          <Hammer className="w-4 h-4" />
          بدء التصنيع وإسناد خبير
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[440px]" dir="rtl">
        <DialogHeader>
          <DialogTitle className="text-xl text-primary">بدء التصنيع</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          المريض قرر الشراء — اختر الخبير المسؤول. تاريخ التسليم يحدّده الخبير بنفسه عند أخذ القالب.
        </p>
        <div className="space-y-3 mt-1">
          <div>
            <label className="text-sm font-semibold">الخبير المسؤول <span className="text-red-500">*</span></label>
            {experts.length === 0 ? (
              <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2 mt-1">
                لا يوجد خبير متاح لهذا الفرع.
              </div>
            ) : (
              <><Select value={expertUserId} onValueChange={setExpertUserId}>
                <SelectTrigger className="mt-1" data-testid="select-start-expert">
                  <SelectValue placeholder="اختر الخبير" />
                </SelectTrigger>
                <SelectContent>
                  {experts.map((e) => (
                    <SelectItem key={e.id} value={String(e.id)}><ExpertOptionLabel expert={e} /></SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <ExpertCapNotice experts={experts as any} selectedId={expertUserId} /></>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>إلغاء</Button>
          <Button disabled={!expertUserId || start.isPending} onClick={() => start.mutate()}>
            {start.isPending ? (<><Loader2 className="ml-2 h-4 w-4 animate-spin" /> جارٍ البدء…</>) : "بدء التصنيع"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
