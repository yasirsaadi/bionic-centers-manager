// **طلبُ تصحيح المال** (قرارُ المالك ٢٠٢٦-١٠-٠٧، §4.ce): تعديلُ المصروف وسطرِ الدفتر وحذفُهما للمسؤول وحده، أو بطلبٍ يعتمده.
//   • `RequestCorrectionDialog` — الموظّفُ يكتب القيمةَ الصحيحة (أو يطلب الحذف) وسببَها.
//   • `CorrectionRequestsPanel` — المسؤولُ يرى المعلَّق فيعتمده أو يرفضه؛ وغيرُه يرى طلباتِه وحالَها.
//   • `MoneyCorrectionsSection` — القسمُ نفسُه في صفحة «طلبات التصحيح» بفلاترها الثلاثة (§4.ce التكملة): **الطلبُ واحدٌ في المكانين**،
//     يُعتمد من أيّهما مرّةً واحدة (الخادمُ يحجزه عند أوّل قرار)، والمكانُ الآخر يتحدّث بالإشارة الحيّة.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { writableExpenseCategories } from "@/lib/expense_categories";
import { cashCategoryLabel } from "@/lib/cash_book_text";
import { BranchChip } from "@/components/BranchChip";
import type { CorrectionScope } from "@shared/money_correction_scope";
import { useConfirmDelete } from "@/components/ConfirmDelete";

const FULL_SCOPE: CorrectionScope = { amount: true, category: true, note: true, delete: true };

export interface CorrectionTarget {
  type: "expense" | "cash_book_entry";
  id: number;
  amount: number;
  /** وصفُ السطر كما يراه الموظّف — للعنوان وحده. */
  label: string;
  /** الوصفُ الحاليّ كما هو في الصفّ — يُرسَل الجديدُ وحده إن تغيّر. */
  note: string | null;
  category?: string | null;
  /** ما يُطلب على هذا السطر (`correctionScopeFor`) — بلا قيمةٍ: المبلغُ والبابُ والوصفُ والحذف. */
  scope?: CorrectionScope;
  /** القلمُ يفتح النافذةَ على «تعديل» والسلّةُ على «حذف السطر». */
  initialAction?: "update" | "delete";
}

const money = (n: number) => n.toLocaleString("en-US");
/** رسالةُ الخادم بالعربية من «403: {"error":"…"}». */
const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};

function invalidateMoney(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["/api/money-corrections"] });
  qc.invalidateQueries({ queryKey: ["/api/cash-book"] });
  qc.invalidateQueries({ queryKey: ["/api/expenses"] });
}

export function RequestCorrectionDialog({ target, onClose }: { target: CorrectionTarget | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [action, setAction] = useState<"update" | "delete">("update");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [category, setCategory] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!target) return;
    setAction(target.initialAction ?? "update"); setAmount(String(target.amount)); setNote(target.note ?? ""); setCategory(target.category ?? ""); setReason("");
  }, [target]);
  const send = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/money-corrections", {
      targetType: target!.type, targetId: target!.id, action, reason,
      ...(action === "update" ? {
        ...(scope.amount ? { amount: amount.replace(/[,\s]/g, "") } : {}),
        ...(note !== (target!.note ?? "") ? { note } : {}),
        ...(scope.category && target!.type === "expense" && category && category !== target!.category ? { category } : {}),
      } : {}),
    })).json(),
    onSuccess: () => {
      invalidateMoney(qc);
      toast({ title: "أُرسل طلبُ التصحيح", description: "يظهر للمسؤول ليعتمده — والسطرُ موسومٌ حتى يقرّر." });
      onClose();
    },
    onError: (e: any) => toast({ title: "تعذّر الإرسال", description: errText(e), variant: "destructive" }),
  });
  //  البابُ المتقاعد يظهر لسطرٍ قديمٍ مكتوبٍ به وحده — ولا يُنقَل إليه سطر (§4.dj).
  const manual = writableExpenseCategories({ current: target?.category ?? null });
  const scope = target?.scope ?? FULL_SCOPE;
  const canUpdate = scope.amount || scope.category || scope.note;
  //  **طلبُ الحذف يُسأل عنه أيضاً** (قاعدةُ المالك ٢٠٢٦-١٢-٢٠، §4.kc) — والتعديلُ يُرسَل كما كان.
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  const submit = () => action === "delete" && target
    ? askDelete({
      title: "إرسال طلب حذف هذا السطر؟",
      details: <p>{target.label} — <b className="tabular-nums" dir="ltr">{money(target.amount)}</b></p>,
      note: "يصل الطلبُ إلى المسؤول، ولا يُحذف السطرُ إلّا إذا اعتمده.",
      confirmLabel: "نعم، أرسل طلب الحذف",
      onConfirm: () => send.mutate(),
    })
    : send.mutate();
  return (
    <Dialog open={target !== null} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>{action === "delete" ? "طلب حذف" : "طلب تعديل"} — يُنفَّذ بعد اعتماد المسؤول</DialogTitle></DialogHeader>
        {target && (
          <div className="space-y-3 text-sm" data-testid="correction-dialog">
            <p className="rounded-md bg-muted px-3 py-2">{target.label} — <b className="tabular-nums">{money(target.amount)}</b></p>
            <div className="flex gap-2">
              {canUpdate && <Button type="button" size="sm" variant={action === "update" ? "default" : "outline"} onClick={() => setAction("update")}
                data-testid="correction-update">تعديل</Button>}
              {scope.delete && <Button type="button" size="sm" variant={action === "delete" ? "destructive" : "outline"} onClick={() => setAction("delete")}
                data-testid="correction-delete">حذف السطر</Button>}
            </div>
            {action === "update" && (
              <>
                {scope.amount ? (
                  <label className="grid gap-1">المبلغ الصحيح
                    <Input inputMode="numeric" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="correction-amount" />
                  </label>
                ) : (
                  <p className="text-xs text-muted-foreground" data-testid="correction-amount-locked">مبلغُ هذا السطر لا يُعدَّل — اطلب حذفَه ويُكتب من جديد.</p>
                )}
                {scope.category && target.type === "expense" && (
                  <label className="grid gap-1">الباب
                    <Select value={category} onValueChange={setCategory}>
                      <SelectTrigger><SelectValue placeholder="الباب" /></SelectTrigger>
                      <SelectContent>
                        {manual.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                        {category && !manual.some((c) => c.value === category) && <SelectItem value={category}>{cashCategoryLabel(category)}</SelectItem>}
                      </SelectContent>
                    </Select>
                  </label>
                )}
                <label className="grid gap-1">الوصف<Input value={note} onChange={(e) => setNote(e.target.value)} /></label>
              </>
            )}
            <label className="grid gap-1">سبب التصحيح (يقرؤه المسؤول)
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثلاً: كتبتُ 500000 والصحيح 50000" data-testid="correction-reason" />
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={send.isPending || reason.trim().length < 3 || (action === "update" && scope.amount && !amount)}
            onClick={submit} data-testid="correction-send">أرسل الطلب</Button>
        </DialogFooter>
        {confirmDeleteDialog}
      </DialogContent>
    </Dialog>
  );
}

interface RequestRow {
  id: number; targetType: "expense" | "cash_book_entry"; targetId: number; action: "update" | "delete"; status: string;
  beforeSnapshot: { amount: number; note: string | null; category: string | null; date: string; kind?: string };
  requestedPatch: { amount?: number; note?: string | null; category?: string } | null;
  reason: string; requestedByName: string | null; requestedAt: string; branchName: string;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
}

const ENTRY_KIND: Record<string, string> = { income_other: "وارد آخر", dr_transfer: "تحويل إلى قاصة الدكتور" };
const targetLabel = (r: RequestRow) => r.targetType === "expense"
  ? `مصروف — ${cashCategoryLabel(r.beforeSnapshot.category)}`
  : ENTRY_KIND[r.beforeSnapshot.kind ?? ""] ?? "سطر في الدفتر";
const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;

function changeText(r: RequestRow): string {
  if (r.action === "delete") return "حذف السطر";
  const p = r.requestedPatch ?? {};
  const parts: string[] = [];
  if (p.amount !== undefined) parts.push(`المبلغ ${money(r.beforeSnapshot.amount)} ← ${money(p.amount)}`);
  if (p.category !== undefined) parts.push(`الباب ${cashCategoryLabel(r.beforeSnapshot.category)} ← ${cashCategoryLabel(p.category)}`);
  if (p.note !== undefined) parts.push(`الوصف «${r.beforeSnapshot.note ?? ""}» ← «${p.note ?? ""}»`);
  return parts.join(" · ");
}

/** القرارُ نفسُه في كلّ مكان — الاعتمادُ يطبّق والرفضُ يغلق، ورسالةُ الخادم بالعربية عند التعارض. */
function useMoneyDecision() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (p: { id: number; decision: "approve" | "reject" }) =>
      (await apiRequest("POST", `/api/money-corrections/${p.id}/${p.decision}`, {})).json(),
    onSuccess: (_d, p) => { invalidateMoney(qc); toast({ title: p.decision === "approve" ? "اعتُمد وطُبّق" : "رُفض الطلب" }); },
    onError: (e: any) => { invalidateMoney(qc); toast({ title: "تعذّر", description: errText(e), variant: "destructive" }); },
  });
}

const STATUS_TEXT: Record<string, string> = { approved: "اعتُمد", rejected: "رُفض", pending: "بانتظار المسؤول" };

/** سطرُ طلبٍ واحد — في بطاقة الدفتر وفي صفحة «طلبات التصحيح» بالشكل نفسِه. */
function RequestItem({ r, isAdmin, decide }: { r: RequestRow; isAdmin: boolean; decide: ReturnType<typeof useMoneyDecision> }) {
  const busy = decide.isPending && decide.variables?.id === r.id;
  //  **اعتمادُ طلب حذفٍ حذفٌ** — يُسأل عنه كأيّ حذف (§4.kc).
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  const approve = () => r.action === "delete"
    ? askDelete({
      title: "اعتماد الطلب وحذف السطر؟",
      details: <p>{targetLabel(r)} — <b className="tabular-nums" dir="ltr">{money(r.beforeSnapshot.amount)}</b> · {dmy(r.beforeSnapshot.date)}</p>,
      note: `طلبه ${r.requestedByName ?? "موظّف"} — السبب: ${r.reason}`,
      confirmLabel: "نعم، اعتمد واحذف",
      onConfirm: () => decide.mutate({ id: r.id, decision: "approve" }),
    })
    : decide.mutate({ id: r.id, decision: "approve" });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-background px-3 py-2 border" data-testid={`correction-${r.id}`}>
      <span className="font-medium">{targetLabel(r)}</span>
      <span className="text-muted-foreground tabular-nums">{dmy(r.beforeSnapshot.date)}</span>
      {isAdmin && <span className="text-muted-foreground"><BranchChip name={r.branchName} size="xs" /> · {r.requestedByName ?? "موظّف"}</span>}
      <span className="basis-full">{changeText(r)}</span>
      <span className="basis-full text-muted-foreground">السبب: {r.reason}</span>
      {isAdmin && r.status === "pending" ? (
        <span className="flex gap-2 ms-auto">
          <Button size="sm" disabled={busy} onClick={approve}
            data-testid={`correction-approve-${r.id}`}>اعتمد وطبّق</Button>
          {confirmDeleteDialog}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => decide.mutate({ id: r.id, decision: "reject" })}
            data-testid={`correction-reject-${r.id}`}>ارفض</Button>
        </span>
      ) : (
        <>
          {r.status !== "pending" && r.decidedByName && (
            <span className="text-muted-foreground text-xs">
              {STATUS_TEXT[r.status]} — {r.decidedByName}{r.decidedAt ? ` · ${dmy(r.decidedAt.slice(0, 10))}` : ""}{r.decisionNote ? ` · ${r.decisionNote}` : ""}
            </span>
          )}
          <Badge variant={r.status === "approved" ? "default" : r.status === "rejected" ? "destructive" : "secondary"} className="ms-auto"
            data-testid={`correction-status-${r.id}`}>
            {STATUS_TEXT[r.status] ?? r.status}
          </Badge>
        </>
      )}
    </div>
  );
}

/** بطاقةُ الطلبات — للمسؤول المعلَّقُ كلُّه بقراره، ولغيره طلباتُه الأخيرة بحالها. لا تظهر إن لم يكن شيء. */
export function CorrectionRequestsPanel({ isAdmin }: { isAdmin: boolean }) {
  const decide = useMoneyDecision();
  const q = useQuery<RequestRow[]>({
    queryKey: ["/api/money-corrections", isAdmin ? "pending" : "mine"],
    queryFn: async () => (await apiRequest("GET", `/api/money-corrections${isAdmin ? "?status=pending" : ""}`)).json(),
  });
  const rows = (q.data ?? []).filter((r) => isAdmin || r.status === "pending" || Date.now() - Date.parse(r.requestedAt) < 7 * 86_400_000);
  if (!rows.length) return null;
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50/60 p-3 space-y-2 text-sm" data-testid="correction-panel">
      <p className="font-semibold">{isAdmin ? `طلبات تصحيح المال بانتظارك (${rows.length})` : "طلبات التصحيح التي قدّمتَها"}</p>
      {rows.map((r) => <RequestItem key={r.id} r={r} isAdmin={isAdmin} decide={decide} />)}
    </div>
  );
}

/**
 * **قسمُ «تصحيح المصاريف وسطور دفتر القاصة» في صفحة «طلبات التصحيح»** (§4.ce التكملة) — للمسؤول، بفلتر الصفحة نفسِه.
 * يقرأ النقطةَ التي تقرؤها بطاقةُ الدفتر ويعتمد بالبابين نفسيهما — فلا نسخةَ ثانية من الطلب ولا من قراره.
 * ورابطُ تنبيه تلغرام ينتهي بـ`#money` فتنزل الصفحةُ إليه.
 */
export function MoneyCorrectionsSection({ status }: { status: "pending" | "approved" | "rejected" }) {
  const decide = useMoneyDecision();
  const ref = useRef<HTMLElement | null>(null);
  const q = useQuery<RequestRow[]>({
    queryKey: ["/api/money-corrections", status],
    queryFn: async () => (await apiRequest("GET", `/api/money-corrections?status=${status}`)).json(),
  });
  const rows = q.data ?? [];
  useEffect(() => {
    if (q.isSuccess && window.location.hash === "#money") ref.current?.scrollIntoView({ block: "start" });
  }, [q.isSuccess]);
  return (
    <section id="money" ref={ref} className="space-y-2 scroll-mt-20" data-testid="money-corrections-section">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-bold">تصحيح المصاريف وسطور دفتر القاصة</h2>
        {status === "pending" && rows.length > 0 && <Badge className="bg-primary/10 text-primary hover:bg-primary/10" data-testid="money-corrections-count">{rows.length}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        تعديلُ مصروفٍ أو سطرٍ في دفتر القاصة أو حذفُه، طلبه موظّفٌ غيرُ المسؤول. هو الطلبُ نفسُه الظاهرُ في دفتر القاصة وتبويب المصاريف —
        ما تعتمده هنا أو هناك يُطبَّق مرّةً واحدة ويظهر محسوماً في المكانين.
      </p>
      {q.isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : q.isError ? (
        <p className="text-sm text-destructive">{errText(q.error)}</p>
      ) : rows.length === 0 ? (
        <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground" data-testid="money-corrections-empty">
          {status === "pending" ? "لا توجد طلباتُ تصحيحِ صرفٍ معلَّقة." : "لا توجد طلباتٌ بهذه الحالة."}
        </p>
      ) : (
        <div className="space-y-2 text-sm">{rows.map((r) => <RequestItem key={r.id} r={r} isAdmin decide={decide} />)}</div>
      )}
    </section>
  );
}
