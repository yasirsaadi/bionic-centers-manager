// **طلباتُ سقف المتأخّرين في «طلبات التصحيح»** (§4.jt) — للمسؤول وحده.
//  · «إسنادٌ فوق الحدّ»: اعتمادُك يُطلق الأمرَ لخبيره ويصله التنبيه؛ ورفضُك يُسنده إلى خبيرٍ تختاره أنت (قولُ المالك: «إن رفضت الاعتماد اعرض لي أن أختار خبير»).
//  · «إخراجٌ من العدّاد»: اعتمادُك يُخرج الحالة من عدّاد الخبير حتى تُسلَّم أو تُلغى، ويراها مدير الفرع كلَّ أسبوع.
import { LATE_CAP_LIMIT } from "@shared/late_cap";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { formatDate } from "@shared/digits";
import { ExpertOptionLabel, type ExpertWithCap } from "@/components/manufacturing/ExpertCapNotice";

export interface LateCapRow {
  id: number; kind: "assign" | "exclude"; kindLabel: string; workOrderId: number; patientId: number;
  patientName: string; patientCode: string | null; branchId: number; branchName: string | null;
  deviceLabel: string; stageLabel: string; orderStatus: string; dueDate: string | null; excused: boolean;
  expertUserId: number; expertName: string | null; previousExpertName: string | null; orderExpertChanged: boolean;
  lateCount: number; reason: string | null; status: "pending" | "approved" | "rejected" | "lapsed"; statusLabel: string;
  requestedByName: string | null; requestedAt: string; decidedByName: string | null; decidedAt: string | null;
  decisionNote: string | null; replacementExpertName: string | null;
}

const errText = (e: any): string => {
  const m = String(e?.message ?? "");
  const i = m.indexOf(": ");
  try { return JSON.parse(m.slice(i + 2)).error ?? m; } catch { return m || "تعذّر التنفيذ"; }
};

function Line({ k, v, red }: { k: string; v: React.ReactNode; red?: boolean }) {
  return <div className="text-sm"><span className="text-muted-foreground">{k}: </span><span className={red ? "font-semibold text-red-700" : ""}>{v}</span></div>;
}

export function LateCapSection({ status }: { status: "pending" | "approved" | "rejected" }) {
  const ref = useRef<HTMLElement | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [confirm, setConfirm] = useState<{ row: LateCapRow; kind: "approve" | "reject" } | null>(null);
  const [note, setNote] = useState("");
  const [replacement, setReplacement] = useState("");
  const q = useQuery<LateCapRow[]>({
    queryKey: ["/api/late-cap/requests", status],
    queryFn: async () => (await apiRequest("GET", `/api/late-cap/requests?status=${status}`)).json(),
  });
  const rows = q.data ?? [];
  const needsReplacement = confirm?.kind === "reject" && confirm.row.kind === "assign";
  const experts = useQuery<ExpertWithCap[]>({
    queryKey: ["/api/manufacturing/experts", confirm?.row.branchId ?? 0],
    queryFn: async () => (await apiRequest("GET", `/api/manufacturing/experts?branchId=${confirm!.row.branchId}`)).json(),
    enabled: !!needsReplacement,
  });
  useEffect(() => {
    if (!q.isSuccess || window.location.hash !== "#late-cap") return;
    const timers = [0, 300, 800, 1500].map((ms) => window.setTimeout(() => ref.current?.scrollIntoView({ block: "start" }), ms));
    return () => timers.forEach(clearTimeout);
  }, [q.isSuccess]);
  const close = () => { setConfirm(null); setNote(""); setReplacement(""); };
  const decide = useMutation({
    mutationFn: async (p: { row: LateCapRow; kind: "approve" | "reject" }) =>
      (await apiRequest("POST", `/api/late-cap/${p.row.id}/${p.kind}`, {
        note: note.trim() || undefined,
        replacementExpertUserId: p.kind === "reject" && p.row.kind === "assign" ? Number(replacement) : undefined,
      })).json(),
    onSuccess: (d: any, p) => {
      const title = p.kind === "approve"
        ? (p.row.kind === "assign" ? "اعتُمد الإسناد" : "اعتُمد الإخراج من العدّاد")
        : (p.row.kind === "assign" ? "رُفض الإسناد وحُوِّل الأمر" : "رُفض طلب الإخراج");
      const description = p.kind === "approve"
        ? (p.row.kind === "assign" ? `وصل الأمر إلى ${p.row.expertName ?? "الخبير"} مع التنبيه` : "خرجت الحالة من العدّاد حتى تُسلَّم، ويراها مدير الفرع كلَّ أسبوع")
        : (p.row.kind === "assign" ? `صار الأمر عند ${d?.replacementExpertName ?? "الخبير البديل"} ووصله التنبيه` : "تبقى الحالة في العدّاد");
      toast({ title, description });
      qc.invalidateQueries({ queryKey: ["/api/late-cap/requests"] });
      qc.invalidateQueries({ queryKey: ["/api/sidebar/badges"] });
      qc.invalidateQueries({ queryKey: ["/api/manufacturing"] });
      close();
    },
    onError: (e: any) => { qc.invalidateQueries({ queryKey: ["/api/late-cap/requests"] }); toast({ title: "تعذّر", description: errText(e), variant: "destructive" }); },
  });
  const options = (experts.data ?? []).filter((e) => confirm && Number(e.id) !== confirm.row.expertUserId);
  return (
    <section id="late-cap" ref={ref} className="space-y-2 scroll-mt-20" data-testid="late-cap-section">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-bold">طلبات سقف المتأخرين — خبراء الأطراف</h2>
        {status === "pending" && rows.length > 0 && <Badge className="bg-primary/10 text-primary hover:bg-primary/10" data-testid="late-cap-count">{rows.length}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        الخبير الذي عنده أكثر من {LATE_CAP_LIMIT} حالات فات موعدُ تسليمها لا يصله مريضٌ جديد إلّا باعتمادك، وإن رفضت تختار أنت الخبير البديل.
        وطلبُ الخبير إخراجَ حالةٍ من العدّاد لا يُنفَّذ إلّا باعتمادك.
      </p>
      {q.isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : q.isError ? (
        <p className="text-sm text-destructive">{errText(q.error)}</p>
      ) : rows.length === 0 ? (
        <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground" data-testid="late-cap-empty">
          {status === "pending" ? "لا توجد طلباتٌ معلَّقة لسقف المتأخرين." : "لا توجد طلباتٌ بهذه الحالة."}
        </p>
      ) : (
        <div className="grid gap-2 md:grid-cols-2">
          {rows.map((r) => (
            <div key={r.id} className={`rounded-lg border bg-white p-3 space-y-1 ${r.kind === "assign" ? "border-violet-200" : "border-sky-200"}`} data-testid={`late-cap-card-${r.id}`}>
              <div className="font-semibold">{r.kind === "assign" ? "إسناد إلى خبير فوق الحدّ" : "إخراج حالة من عدّاد المتأخرين"} — {r.statusLabel}</div>
              <Line k="المريض" v={<Link href={`/patients/${r.patientId}`} className="text-primary underline">{r.patientName}{r.patientCode ? ` — ${r.patientCode}` : ""}</Link>} />
              <Line k="الجهاز" v={<><Link href={`/manufacturing/orders/${r.workOrderId}`} className="text-primary underline">أمر رقم {r.workOrderId}</Link> · {r.deviceLabel} · {r.stageLabel}</>} />
              <Line k="الخبير" v={`${r.expertName ?? "—"} — متأخرون يوم الطلب: ${r.lateCount}`} red={r.kind === "assign"} />
              {r.kind === "assign" && r.previousExpertName && <Line k="كان عند" v={r.previousExpertName} />}
              {r.kind === "exclude" && <Line k="موعد التسليم" v={`${r.dueDate ? formatDate(r.dueDate) : "—"}${r.excused ? " (متأخر بعذر مكتوب)" : " (متأخر بدون عذر)"}`} />}
              {r.reason && <Line k="السبب" v={r.reason} />}
              <Line k="طلبه" v={`${r.requestedByName ?? "—"}${r.branchName ? ` — ${r.branchName}` : ""} · ${formatDate(r.requestedAt)}`} />
              {r.status !== "pending" && <Line k="القرار" v={`${r.decidedByName ?? "—"}${r.decidedAt ? ` · ${formatDate(r.decidedAt)}` : ""}${r.replacementExpertName ? ` — البديل: ${r.replacementExpertName}` : ""}${r.decisionNote ? ` — ${r.decisionNote}` : ""}`} />}
              {r.status === "pending" && (
                <div className="flex gap-2 pt-1">
                  <Button size="sm" className="bg-green-600 hover:bg-green-700" data-testid={`button-approve-late-cap-${r.id}`}
                    onClick={() => { close(); setConfirm({ row: r, kind: "approve" }); }}>اعتماد</Button>
                  <Button size="sm" variant="outline" className="text-red-700" data-testid={`button-reject-late-cap-${r.id}`}
                    onClick={() => { close(); setConfirm({ row: r, kind: "reject" }); }}>
                    {r.kind === "assign" ? "رفض واختيار خبير آخر" : "رفض"}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <Dialog open={!!confirm} onOpenChange={(v) => { if (!v) close(); }}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader><DialogTitle>
            {confirm?.kind === "approve"
              ? (confirm.row.kind === "assign" ? "اعتماد الإسناد" : "اعتماد الإخراج من العدّاد")
              : (confirm?.row.kind === "assign" ? "رفض الإسناد واختيار خبير آخر" : "رفض طلب الإخراج")}
          </DialogTitle></DialogHeader>
          <p className="text-sm leading-relaxed">
            {confirm?.kind === "approve"
              ? (confirm.row.kind === "assign"
                ? <>يصل أمر رقم {confirm.row.workOrderId} إلى <b>{confirm.row.expertName}</b> الآن مع التنبيه، رغم أنّ عنده {confirm.row.lateCount} متأخرين.</>
                : <>تخرج حالة <b>{confirm.row.patientName}</b> من عدّاد <b>{confirm.row.expertName}</b> حتى تُسلَّم أو تُلغى، وتبقى بموعدها وتذكيرها، ويراها مدير الفرع كلَّ أسبوع.</>)
              : (confirm?.row.kind === "assign"
                ? <>اختر الخبير الذي يُسند إليه أمر رقم {confirm.row.workOrderId} بدل <b>{confirm.row.expertName}</b>:</>
                : <>تبقى الحالة في عدّاد الخبير، ويُبلَّغ بالرفض.</>)}
          </p>
          {needsReplacement && (
            <Select value={replacement} onValueChange={setReplacement}>
              <SelectTrigger data-testid="select-late-cap-replacement"><SelectValue placeholder={experts.isLoading ? "جارٍ التحميل…" : "اختر الخبير البديل"} /></SelectTrigger>
              <SelectContent>
                {options.map((e) => <SelectItem key={e.id} value={String(e.id)}><ExpertOptionLabel expert={e} /></SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختياري)" className="bg-white"
            data-testid="input-late-cap-decision-note" />
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={close}>تراجع</Button>
            <Button disabled={decide.isPending || (needsReplacement && !replacement)} data-testid="button-confirm-late-cap-decision"
              className={confirm?.kind === "approve" ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"}
              onClick={() => confirm && decide.mutate({ row: confirm.row, kind: confirm.kind })}>
              {decide.isPending ? "جارٍ…" : confirm?.kind === "approve" ? "اعتماد" : needsReplacement ? "رفض وتحويل" : "رفض"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
