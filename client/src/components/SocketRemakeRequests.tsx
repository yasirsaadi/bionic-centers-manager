// **طلباتُ «إعادة قالب» في «طلبات التصحيح»** (§4.jq) — للمسؤول وحده: يعتمد فيُلغى القالبُ الحاليّ داخل الأمر ويصل الخبيرَ التنبيه، أو يرفض
// فلا يتغيّر شيء. بلا مالٍ إطلاقاً.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { formatDate } from "@shared/digits";

export interface SocketRemakeRow {
  id: number; workOrderId: number; patientId: number; patientName: string; patientCode: string | null; branchName: string | null;
  deviceLabel: string; stageLabel: string; orderStatus: string; reason: string;
  expertUserId: number; expertName: string | null; currentExpertName: string | null; changedExpert: boolean;
  status: "pending" | "approved" | "rejected"; statusLabel: string;
  requestedByName: string | null; requestedAt: string; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
}

const errText = (e: any): string => {
  const m = String(e?.message ?? "");
  const i = m.indexOf(": ");
  try { return JSON.parse(m.slice(i + 2)).error ?? m; } catch { return m || "تعذّر التنفيذ"; }
};

function Line({ k, v, red }: { k: string; v: React.ReactNode; red?: boolean }) {
  return <div className="text-sm"><span className="text-muted-foreground">{k}: </span><span className={red ? "font-semibold text-red-700" : ""}>{v}</span></div>;
}

export function SocketRemakesSection({ status }: { status: "pending" | "approved" | "rejected" }) {
  const ref = useRef<HTMLElement | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [confirm, setConfirm] = useState<{ row: SocketRemakeRow; kind: "approve" | "reject" } | null>(null);
  const [note, setNote] = useState("");
  const q = useQuery<SocketRemakeRow[]>({
    queryKey: ["/api/socket-remakes", status],
    queryFn: async () => (await apiRequest("GET", `/api/socket-remakes?status=${status}`)).json(),
  });
  const rows = q.data ?? [];
  useEffect(() => {
    if (!q.isSuccess || window.location.hash !== "#socket-remakes") return;
    const timers = [0, 300, 800, 1500].map((ms) => window.setTimeout(() => ref.current?.scrollIntoView({ block: "start" }), ms));
    return () => timers.forEach(clearTimeout);
  }, [q.isSuccess]);
  const decide = useMutation({
    mutationFn: async (p: { id: number; kind: "approve" | "reject"; note: string }) =>
      (await apiRequest("POST", `/api/socket-remakes/${p.id}/${p.kind}`, { note: p.note || undefined })).json(),
    onSuccess: (_d, p) => {
      toast({ title: p.kind === "approve" ? "اعتُمدت إعادة القالب" : "رُفض الطلب",
        description: p.kind === "approve" ? "أُلغي القالب الحالي ووصل التنبيه للخبير" : "الأمر مستمرّ كما هو" });
      qc.invalidateQueries({ queryKey: ["/api/socket-remakes"] });
      qc.invalidateQueries({ queryKey: ["/api/sidebar/badges"] });
      qc.invalidateQueries({ queryKey: ["/api/manufacturing"] });
      setConfirm(null); setNote("");
    },
    onError: (e: any) => { qc.invalidateQueries({ queryKey: ["/api/socket-remakes"] }); toast({ title: "تعذّر", description: errText(e), variant: "destructive" }); },
  });
  return (
    <section id="socket-remakes" ref={ref} className="space-y-2 scroll-mt-20" data-testid="socket-remakes-section">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-bold">طلبات إعادة قالب</h2>
        {status === "pending" && rows.length > 0 && <Badge className="bg-primary/10 text-primary hover:bg-primary/10" data-testid="socket-remakes-count">{rows.length}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        طرفٌ لم يُسلَّم يحتاج قالباً جديداً بسبب مشكلةٍ في التصنيع الأوّل — مجّاناً بلا أيّ مبلغ. اعتمادُك يُلغي القالب الحاليّ ويرجع الأمر إلى مرحلة القالب
        عند الخبير المختار ويصله التنبيه، ورفضُك لا يغيّر شيئاً.
      </p>
      {q.isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : q.isError ? (
        <p className="text-sm text-destructive">{errText(q.error)}</p>
      ) : rows.length === 0 ? (
        <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground" data-testid="socket-remakes-empty">
          {status === "pending" ? "لا توجد طلباتُ إعادة قالب معلَّقة." : "لا توجد طلباتٌ بهذه الحالة."}
        </p>
      ) : (
        <div className="grid gap-2 md:grid-cols-2">
          {rows.map((r) => (
            <div key={r.id} className="rounded-lg border bg-white p-3 space-y-1" data-testid={`socket-remake-card-${r.id}`}>
              <div className="font-semibold">طلب إعادة قالب — {r.statusLabel}</div>
              <Line k="المريض" v={<Link href={`/patients/${r.patientId}`} className="text-primary underline">{r.patientName}{r.patientCode ? ` — ${r.patientCode}` : ""}</Link>} />
              <Line k="الطرف" v={`${r.deviceLabel} · ${r.stageLabel}`} />
              <Line k="الأمر الحالي" v={<>رقم {r.workOrderId}{r.status === "pending" && <span className="font-semibold text-red-700"> — سيُلغى قالبه</span>}</>} />
              <Line k="السبب" v={r.reason} />
              <Line k="الخبير" v={`${r.expertName ?? "—"}${r.changedExpert ? ` (بدل ${r.currentExpertName ?? "الخبير الحالي"})` : ""}`} />
              <Line k="طلبه" v={`${r.requestedByName ?? "—"}${r.branchName ? ` — ${r.branchName}` : ""} · ${formatDate(r.requestedAt)}`} />
              {r.status !== "pending" && <Line k="القرار" v={`${r.decidedByName ?? "—"}${r.decidedAt ? ` · ${formatDate(r.decidedAt)}` : ""}${r.decisionNote ? ` — ${r.decisionNote}` : ""}`} />}
              {r.status === "pending" && (
                <div className="flex gap-2 pt-1">
                  <Button size="sm" className="bg-green-600 hover:bg-green-700" data-testid={`button-approve-socket-remake-${r.id}`}
                    onClick={() => { setNote(""); setConfirm({ row: r, kind: "approve" }); }}>اعتماد</Button>
                  <Button size="sm" variant="outline" className="text-red-700" data-testid={`button-reject-socket-remake-${r.id}`}
                    onClick={() => { setNote(""); setConfirm({ row: r, kind: "reject" }); }}>رفض</Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <Dialog open={!!confirm} onOpenChange={(v) => { if (!v) { setConfirm(null); setNote(""); } }}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader><DialogTitle>{confirm?.kind === "approve" ? "اعتماد إعادة القالب" : "رفض طلب إعادة القالب"}</DialogTitle></DialogHeader>
          <p className="text-sm">
            {confirm?.kind === "approve"
              ? <>يُلغى القالب الحالي لأمر رقم {confirm?.row.workOrderId} ويرجع الأمر إلى مرحلة القالب عند <b>{confirm?.row.expertName}</b>، ويصله التنبيه. بلا أيّ مبلغ.</>
              : <>يبقى الأمر رقم {confirm?.row.workOrderId} كما هو، ويُبلَّغ مَن طلبه.</>}
          </p>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختياري)" className="bg-white"
            data-testid="input-socket-remake-decision-note" />
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)}>تراجع</Button>
            <Button disabled={decide.isPending} data-testid="button-confirm-socket-remake-decision"
              className={confirm?.kind === "approve" ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"}
              onClick={() => confirm && decide.mutate({ id: confirm.row.id, kind: confirm.kind, note: note.trim() })}>
              {decide.isPending ? "جارٍ…" : confirm?.kind === "approve" ? "اعتماد" : "رفض"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
