// نافذةُ مدير الفرع الأسبوعية على الحالات المستثناة من عدّاد المتأخرين (§4.jt — قرارُ المالك ٢٠٢٦-١٢-١٧):
// بعد أن يعتمد المالكُ استثناءَ حالةٍ تظهر لمدير فرع الأمر وسطَ الشاشة كلَّ أسبوع (أوّلَ مرّةٍ بعد ٧ أيّام من الاعتماد،
// ثمّ بعد ٧ أيّام من كلّ إشارة) وتوقف التطبيق، فيؤشّر «سأحلّ الأمر» على كلّ حالة ثمّ «استمرار» — وتعود ما دام الأمرُ
// لم يُسلَّم ولم يُلغَ. الخادمُ وحده يقرّر ما حان (`GET /api/late-cap/weekly-acks`)، ولغير المدير قائمةٌ فارغة.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { hasRole } from "@shared/user_roles";

type Item = {
  id: number; workOrderId: number; patientId: number; patientName: string; patientCode: string | null;
  branchName: string | null; expertName: string | null; dueDate: string | null; reason: string;
};

const KEY = ["/api/late-cap/weekly-acks"];

export function LateExclusionWeeklyNotice() {
  const session = useBranchSession() as any;
  const isManager = Boolean(session) && !session?.isAdmin && hasRole(session, "branch_manager");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const { data } = useQuery<{ items: Item[] }>({ queryKey: KEY, enabled: isManager, staleTime: 60_000 });
  const items = data?.items ?? [];
  const ack = useMutation({
    mutationFn: async () => (await apiRequest("POST", KEY[0], { requestIds: items.map((i) => i.id) })).json(),
    onSuccess: () => { setTicked(new Set()); qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e: any) => toast({ title: "تعذّر الحفظ", description: String(e?.message ?? e).replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  if (!isManager || items.length === 0) return null;
  const all = items.every((i) => ticked.has(i.id));
  const block = (e: Event) => e.preventDefault();
  const toggle = (id: number, on: boolean) => setTicked((s) => { const n = new Set(s); on ? n.add(id) : n.delete(id); return n; });
  return (
    <Dialog open onOpenChange={() => { /* لا تُغلق إلّا بـ«استمرار» */ }}>
      <DialogContent dir="rtl" hideClose onPointerDownOutside={block} onInteractOutside={block} onEscapeKeyDown={block}
        className="max-w-lg max-h-[90dvh] overflow-y-auto bg-gradient-to-b from-amber-50 to-white" data-testid="late-exclusion-weekly">
        <div className="mx-auto grid place-items-center w-14 h-14 rounded-full bg-amber-100 text-amber-700">
          <AlarmClock className="w-7 h-7" />
        </div>
        <DialogTitle className="text-lg text-center">حالاتٌ متأخرة مستثناة من العدّاد في فرعك</DialogTitle>
        <DialogDescription className="text-center text-sm leading-7 text-slate-700">
          اعتمد د. ياسر استثناءَها، لكنّها لم تُسلَّم بعد. أشِّر على كلّ حالة «سأحلّ الأمر» ثمّ اضغط «استمرار».
          وتعود هذه النافذةُ كلَّ أسبوع حتى تُسلَّم الحالةُ أو تُلغى.
        </DialogDescription>
        <ul className="space-y-2" data-testid="late-exclusion-weekly-list">
          {items.map((i) => (
            <li key={i.id} className="rounded-md border bg-white p-3 text-sm leading-6" data-testid={`late-exclusion-weekly-row-${i.id}`}>
              <a href={`/manufacturing/orders/${i.workOrderId}`} className="font-semibold text-slate-900 hover:underline break-words">
                {i.patientName}
              </a>
              {i.patientCode && <span className="text-slate-500"> · {i.patientCode}</span>}
              <div className="text-slate-600">
                {i.branchName && <>الفرع: {i.branchName} · </>}
                {i.expertName && <>الخبير: {i.expertName} · </>}
                موعد التسليم: {i.dueDate ?? "—"}
              </div>
              <div className="mt-1 rounded bg-slate-50 px-2 py-1 text-slate-700 whitespace-pre-wrap break-words">سبب الاستثناء: {i.reason}</div>
              <label className="mt-2 flex items-center gap-2 font-medium text-amber-800 cursor-pointer">
                <Checkbox checked={ticked.has(i.id)} onCheckedChange={(v) => toggle(i.id, v === true)}
                  data-testid={`late-exclusion-weekly-tick-${i.id}`} />
                سأحلّ الأمر
              </label>
            </li>
          ))}
        </ul>
        <Button className="mx-auto min-w-32" disabled={!all || ack.isPending} onClick={() => ack.mutate()}
          data-testid="late-exclusion-weekly-continue">
          {ack.isPending && <Loader2 className="w-4 h-4 animate-spin ms-1" />}
          استمرار
        </Button>
      </DialogContent>
    </Dialog>
  );
}
