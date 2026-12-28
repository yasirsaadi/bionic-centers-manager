// **طلباتُ المشرف العام للعلاج الطبيعي** (§4.kk) — للمسؤول في «طلبات التصحيح» (اعتمادٌ ينفّذ الأمر، أو رفضٌ لا يغيّر شيئاً)، ولصاحبها قراءةً في «طلباتي».
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BranchChip } from "@/components/BranchChip";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { formatDate } from "@shared/digits";
import type { SupervisorRequestRow } from "@shared/supervisor_approval";

const errText = (e: any): string => {
  const m = String(e?.message ?? "");
  try { return JSON.parse(m.slice(m.indexOf(": ") + 2)).error ?? m; } catch { return m || "تعذّر التنفيذ"; }
};
const STATUS: Record<string, string> = { pending: "بانتظار المسؤول", executing: "يُنفَّذ الآن", approved: "اعتُمد ونُفّذ", rejected: "مرفوض" };

export function SupervisorRequestsSection({ status, mine = false }: { status: "pending" | "approved" | "rejected"; mine?: boolean }) {
  const ref = useRef<HTMLElement | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [confirm, setConfirm] = useState<{ row: SupervisorRequestRow; kind: "approve" | "reject" } | null>(null);
  const [note, setNote] = useState("");
  const url = mine ? "/api/supervisor-requests/mine" : "/api/supervisor-requests";
  const q = useQuery<SupervisorRequestRow[]>({
    queryKey: [url, status],
    queryFn: async () => (await apiRequest("GET", `${url}?status=${status}`)).json(),
  });
  const rows = q.data ?? [];
  useEffect(() => {
    if (!q.isSuccess || window.location.hash !== "#supervisor-requests") return;
    const timers = [0, 300, 800, 1500].map((ms) => window.setTimeout(() => ref.current?.scrollIntoView({ block: "start" }), ms));
    return () => timers.forEach(clearTimeout);
  }, [q.isSuccess]);
  const decide = useMutation({
    mutationFn: async (p: { id: number; kind: "approve" | "reject"; note: string }) =>
      (await apiRequest("POST", `/api/supervisor-requests/${p.id}/${p.kind}`, { note: p.note || undefined })).json(),
    onSuccess: (_d, p) => {
      toast(p.kind === "approve" ? { title: "اعتُمد الطلب ونُفّذ" } : { title: "رُفض الطلب", description: "لم يتغيّر شيء" });
      //  الأمرُ المنفَّذ قد يمسّ أيَّ شاشة (دمجٌ، حذفُ ملفّ، دفتر).
      if (p.kind === "approve") qc.invalidateQueries(); else {
        qc.invalidateQueries({ queryKey: [url] });
        qc.invalidateQueries({ queryKey: ["/api/sidebar/badges"] });
      }
      setConfirm(null); setNote("");
    },
    onError: (e: any) => { qc.invalidateQueries({ queryKey: [url] }); setConfirm(null); toast({ title: "لم يُنفَّذ", description: errText(e), variant: "destructive" }); },
  });
  return (
    <section id="supervisor-requests" ref={ref} className="space-y-2 scroll-mt-20" data-testid="supervisor-requests-section">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-bold">{mine ? "طلباتي من المسؤول" : "طلبات مدير العلاج الطبيعي"}</h2>
        {status === "pending" && rows.length > 0 && <Badge className="bg-primary/10 text-primary hover:bg-primary/10" data-testid="supervisor-requests-count">{rows.length}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        {mine ? "الحذف والإلغاء والخصم وما كان للمسؤول وحده — لا يُنفَّذ شيء منها قبل اعتماده."
          : "أوامر المشرف العام في فروع العلاج الطبيعي. اعتمادك ينفّذ الأمر كما طلبه، ورفضك لا يغيّر شيئاً. لا يقرّرها غيرك."}
      </p>
      {q.isLoading ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
        : q.isError ? <p className="text-sm text-destructive">{errText(q.error)}</p>
        : rows.length === 0 ? (
          <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground" data-testid="supervisor-requests-empty">
            {status === "pending" ? "لا طلبات معلَّقة." : "لا طلبات بهذه الحالة."}
          </p>
        ) : (
          <div className="grid gap-2 md:grid-cols-2">
            {rows.map((r) => (
              <div key={r.id} className="rounded-lg border bg-white p-3 space-y-1.5 text-sm" data-testid={`supervisor-request-${r.id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b>{r.title}</b>
                  <span className="text-xs text-muted-foreground">{STATUS[r.status]}</span>
                </div>
                {r.patientId != null && (
                  <div>المريض: <Link href={`/patients/${r.patientId}`} className="text-primary underline">{r.patientName ?? `#${r.patientId}`}{r.patientCode ? ` — ${r.patientCode}` : ""}</Link></div>
                )}
                {r.lines.map((l, i) => <div key={i}>{l}</div>)}
                {r.reason && <div><span className="text-muted-foreground">السبب: </span>{r.reason}</div>}
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {r.branchName && <BranchChip name={r.branchName} />}
                  <span>{r.requestedByName ?? "—"} · {formatDate(r.requestedAt)}</span>
                </div>
                {r.decidedAt && <div className="text-xs text-muted-foreground">القرار: {r.decidedByName ?? "—"} · {formatDate(r.decidedAt)}{r.decisionNote ? ` — ${r.decisionNote}` : ""}</div>}
                {r.lastError && r.status === "pending" && <div className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">لم يُنفَّذ عند الاعتماد: {r.lastError}</div>}
                {!mine && (r.status === "pending" || r.status === "executing") && (
                  <div className="flex gap-2 pt-1">
                    <Button size="sm" className="bg-green-600 hover:bg-green-700" disabled={r.status !== "pending"} data-testid={`button-approve-supervisor-${r.id}`}
                      onClick={() => { setNote(""); setConfirm({ row: r, kind: "approve" }); }}>اعتماد وتنفيذ</Button>
                    <Button size="sm" variant="outline" className="text-red-700" data-testid={`button-reject-supervisor-${r.id}`}
                      onClick={() => { setNote(""); setConfirm({ row: r, kind: "reject" }); }}>رفض</Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      <Dialog open={!!confirm} onOpenChange={(v) => { if (!v && !decide.isPending) setConfirm(null); }}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader>
            <DialogTitle>{confirm?.kind === "approve" ? "اعتماد وتنفيذ الآن؟" : "رفض الطلب؟"}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-1 text-sm text-slate-800">
                <b>{confirm?.row.title}</b>
                {confirm?.row.patientName && <div>المريض: {confirm.row.patientName}</div>}
                {confirm?.row.lines.map((l, i) => <div key={i}>{l}</div>)}
                {confirm?.row.reason && <div>السبب: {confirm.row.reason}</div>}
                <div className="text-muted-foreground">{confirm?.kind === "approve" ? "يُنفَّذ الأمر فور ضغطك." : "لا يتغيّر شيء ويُبلَّغ الطالب."}</div>
              </div>
            </DialogDescription>
          </DialogHeader>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختياري)" data-testid="input-supervisor-decision-note" />
          <DialogFooter className="gap-2">
            <Button variant="ghost" disabled={decide.isPending} onClick={() => setConfirm(null)}>تراجع</Button>
            <Button disabled={decide.isPending} data-testid="button-confirm-supervisor-decision"
              className={confirm?.kind === "approve" ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"}
              onClick={() => confirm && decide.mutate({ id: confirm.row.id, kind: confirm.kind, note: note.trim() })}>
              {decide.isPending ? "جارٍ…" : confirm?.kind === "approve" ? "اعتماد وتنفيذ" : "رفض"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
