// **بطاقاتُ الكي كارت** (§4.je) — المالكُ يضيف ويعدّل ويوقف، ولكلّ بطاقةٍ الفروعُ التي تستلم عليها. البطاقةُ لا تُحذف بل تُوقف:
// دفعاتٌ قديمة تقول اسمَها، والموقوفةُ لا تظهر للموظّفين في نافذة الدفع.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Plus, Save } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { sortByBranchDisplay } from "@shared/branch_order";
import { QI_CARD_LABEL_MAX, type QiCardOption } from "@shared/qi_card";

const ALL_KEY = ["/api/qi-cards?all=1"];

export default function QiCardsCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: cards = [] } = useQuery<QiCardOption[]>({ queryKey: ALL_KEY });
  const { data: branches = [] } = useQuery<{ id: number; name: string }[]>({ queryKey: ["/api/branches"] });
  const sorted = sortByBranchDisplay(branches as any[], (b: any) => b.name) as { id: number; name: string }[];
  const [drafts, setDrafts] = useState<Record<number, { label: string; branchIds: number[] }>>({});
  const [newLabel, setNewLabel] = useState("");
  const [newBranches, setNewBranches] = useState<number[]>([]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ALL_KEY });
    qc.invalidateQueries({ queryKey: ["/api/qi-cards"] });
  };
  const errorOf = async (e: any) => {
    const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
    try { return JSON.parse(raw)?.error || "تعذّر الحفظ"; } catch { return raw || "تعذّر الحفظ"; }
  };
  const create = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/qi-cards", { label: newLabel, branchIds: newBranches })).json(),
    onSuccess: () => { setNewLabel(""); setNewBranches([]); refresh(); toast({ title: "أُضيفت البطاقة" }); },
    onError: async (e) => toast({ title: await errorOf(e), variant: "destructive" }),
  });
  const update = useMutation({
    mutationFn: async (p: { id: number; body: any }) => (await apiRequest("PATCH", `/api/qi-cards/${p.id}`, p.body)).json(),
    onSuccess: (_r, p) => { setDrafts((d) => { const n = { ...d }; delete n[p.id]; return n; }); refresh(); toast({ title: "حُفظ التعديل" }); },
    onError: async (e) => toast({ title: await errorOf(e), variant: "destructive" }),
  });

  const toggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const BranchPicks = ({ ids, onChange, testid }: { ids: number[]; onChange: (ids: number[]) => void; testid: string }) => (
    <div className="flex flex-wrap gap-3" data-testid={testid}>
      {sorted.map((b) => (
        <label key={b.id} className="flex items-center gap-1.5 text-sm cursor-pointer">
          <Checkbox checked={ids.includes(b.id)} onCheckedChange={() => onChange(toggle(ids, b.id))} />
          {b.name}
        </label>
      ))}
    </div>
  );

  return (
    <Card className="p-6 space-y-4" dir="rtl" data-testid="qi-cards-card">
      <div className="flex items-center gap-2">
        <CreditCard className="w-5 h-5 text-violet-600" />
        <h3 className="font-semibold">بطاقات الكي كارت</h3>
      </div>
      <p className="text-sm text-muted-foreground leading-7">
        البطاقات التي يحوّل عليها المرضى. يختار الموظّف منها في نافذة الدفع حين يعلّم «الدفع كي كارت»، ويظهر اسمُها على المبلغ في قاصة الوارد.
        فروع البطاقة هي ما يظهر لموظّفي ذلك الفرع. البطاقة الموقوفة لا تظهر للموظّفين، ودفعاتها القديمة تبقى باسمها.
      </p>
      <div className="space-y-3">
        {cards.map((c) => {
          const d = drafts[c.id] ?? { label: c.label, branchIds: c.branchIds };
          const dirty = d.label !== c.label || d.branchIds.slice().sort().join() !== c.branchIds.slice().sort().join();
          return (
            <div key={c.id} className={`rounded-md border p-3 space-y-2 ${c.active ? "" : "opacity-60 bg-slate-50"}`} data-testid={`qi-card-row-${c.id}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Input value={d.label} maxLength={QI_CARD_LABEL_MAX} className="max-w-xs"
                  onChange={(e) => setDrafts((all) => ({ ...all, [c.id]: { ...d, label: e.target.value } }))}
                  data-testid={`qi-card-label-${c.id}`} />
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={c.active} onCheckedChange={(v) => update.mutate({ id: c.id, body: { active: v } })}
                    data-testid={`qi-card-active-${c.id}`} />
                  {c.active ? "فعّالة" : "موقوفة"}
                </label>
                {dirty && (
                  <Button size="sm" className="gap-1" disabled={update.isPending}
                    onClick={() => update.mutate({ id: c.id, body: { label: d.label, branchIds: d.branchIds } })}
                    data-testid={`qi-card-save-${c.id}`}>
                    <Save className="w-3.5 h-3.5" />حفظ
                  </Button>
                )}
              </div>
              <BranchPicks ids={d.branchIds} testid={`qi-card-branches-${c.id}`}
                onChange={(ids) => setDrafts((all) => ({ ...all, [c.id]: { ...d, branchIds: ids } }))} />
            </div>
          );
        })}
        {cards.length === 0 && <p className="text-sm text-muted-foreground">لا بطاقات بعد.</p>}
      </div>
      <div className="rounded-md border border-dashed p-3 space-y-2" data-testid="qi-card-new">
        <div className="flex flex-wrap items-center gap-2">
          <Input value={newLabel} maxLength={QI_CARD_LABEL_MAX} placeholder="اسم البطاقة — مثلاً «كي كارت 2009»" className="max-w-xs"
            onChange={(e) => setNewLabel(e.target.value)} data-testid="qi-card-new-label" />
          <Button size="sm" className="gap-1" disabled={!newLabel.trim() || create.isPending} onClick={() => create.mutate()}
            data-testid="qi-card-add">
            <Plus className="w-3.5 h-3.5" />إضافة بطاقة
          </Button>
        </div>
        <BranchPicks ids={newBranches} onChange={setNewBranches} testid="qi-card-new-branches" />
      </div>
    </Card>
  );
}
