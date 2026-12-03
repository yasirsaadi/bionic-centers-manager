// **رسائل للمرضى** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — §4.il): يكتب المسؤولُ الجملة ويضغط «إرسال» فتصل كلَّ مريضٍ اشترى ونزّل التطبيق —
// في صندوقه داخل التطبيق وإشعاراً على هاتفه. قبل الإرسال: كم مريضاً تصل، ونافذةُ تأكيدٍ بالنصّ والعدد. وتحتها سجلُّ ما أُرسل.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Send, Loader2, Smartphone, Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { apiRequest } from "@/lib/queryClient";
import { formatDateIraq, formatTimeIraq } from "@/lib/utils";
import { BROADCAST_TEXT_MAX } from "@shared/patient_broadcast";

interface BroadcastRow { id: number; text: string; byName: string | null; createdAt: string; recipients: number; inboxRows: number; pushed: number | null; finished: boolean }
interface BroadcastList { audience: number; items: BroadcastRow[] }
const KEY = ["/api/admin/patient-broadcasts"];

const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};

export default function PatientBroadcasts() {
  const session = useBranchSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [confirm, setConfirm] = useState(false);
  //  الإشعاراتُ تُرسل بعد الردّ — فالصفحةُ تعيد القراءةَ كلَّ ثلاث ثوانٍ ما دامت رسالةٌ لم تنتهِ إشعاراتُها (لا إشارةَ حيّة بعد الإرسال).
  const q = useQuery<BroadcastList>({ queryKey: KEY, queryFn: async () => (await apiRequest("GET", KEY[0])).json(), enabled: Boolean(session?.isAdmin),
    refetchInterval: (query) => ((query.state.data as BroadcastList | undefined)?.items.some((b) => !b.finished) ? 3000 : false) });
  const send = useMutation({
    mutationFn: async () => (await apiRequest("POST", KEY[0], { text })).json() as Promise<{ id: number; recipients: number }>,
    onSuccess: (r) => {
      setText(""); setConfirm(false);
      qc.invalidateQueries({ queryKey: KEY });
      toast({ title: r.recipients ? `أُرسلت الرسالة إلى ${r.recipients} مريضاً` : "لا مريضَ نزّل التطبيقَ بعد — لم تصل أحداً" });
    },
    onError: (e) => { setConfirm(false); toast({ title: "تعذّر الإرسال", description: errText(e), variant: "destructive" }); },
  });
  if (!session?.isAdmin) return <div className="p-6 text-sm text-muted-foreground">هذه الصفحة للمسؤول وحده.</div>;
  const trimmed = text.trim();
  const audience = q.data?.audience ?? null;
  return (
    <div className="space-y-4 max-w-3xl" dir="rtl" data-testid="patient-broadcasts-page">
      <div className="flex items-center gap-2">
        <Megaphone className="w-6 h-6 text-teal-700" />
        <h1 className="text-xl font-bold">رسائل للمرضى</h1>
      </div>
      <Card className="p-4 space-y-3">
        <p className="text-sm text-muted-foreground leading-7">
          اكتب ما تريد أن يعرفه المرضى — تحديثٌ أو خبرٌ أو تهنئة — واضغط «إرسال»: تصل <b>كلَّ مريضٍ اشترى ونزّل التطبيق</b> في صندوقه داخل التطبيق،
          وإشعاراً على هاتفه إن فعّل الإشعارات. والعائلةُ على الهاتف نفسِه تراها مرّةً واحدة.
        </p>
        <div className="flex items-center gap-2 text-sm font-semibold text-teal-800" data-testid="broadcast-audience">
          <Users className="w-4 h-4" />
          {q.isError ? <span className="text-red-700" data-testid="broadcast-error">تعذّر التحميل: {errText(q.error)} — <button type="button" className="underline" onClick={() => q.refetch()}>أعِد المحاولة</button></span>
            : audience === null ? "جارٍ العدّ…" : audience === 0 ? "لا مريضَ نزّل التطبيقَ بعد" : <>تصل الآن <span dir="ltr">{audience}</span> مريضاً</>}
        </div>
        <Textarea value={text} onChange={(e) => setText(e.target.value.slice(0, BROADCAST_TEXT_MAX))} rows={5} placeholder="مثال: نتمنّى لكم أعياداً سعيدة — المركزُ مفتوحٌ يومَ الجمعة من الساعة العاشرة"
          data-testid="broadcast-text" />
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground" dir="ltr">{text.length}/{BROADCAST_TEXT_MAX}</span>
          <Button className="gap-1.5" disabled={!trimmed || send.isPending || !audience} onClick={() => setConfirm(true)} data-testid="broadcast-send">
            {send.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} إرسال
          </Button>
        </div>
      </Card>

      <Card className="p-4 space-y-2">
        <h2 className="font-semibold">ما أُرسل</h2>
        {q.isError ? <p className="text-sm text-red-700">تعذّر تحميل ما أُرسل.</p>
          : q.isLoading ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
          : !(q.data?.items.length) ? <p className="text-sm text-muted-foreground" data-testid="broadcast-empty">لم تُرسَل رسالةٌ بعد.</p>
          : (
            <ul className="m-0 p-0 list-none space-y-2" data-testid="broadcast-list">
              {q.data.items.map((b) => (
                <li key={b.id} className="rounded-lg border p-3 space-y-1" data-testid={`broadcast-${b.id}`}>
                  <p className="m-0 text-sm whitespace-pre-wrap">{b.text}</p>
                  <div className="text-xs text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>{formatDateIraq(b.createdAt)} {formatTimeIraq(b.createdAt)}{b.byName ? ` — ${b.byName}` : ""}</span>
                    <span><Users className="inline w-3 h-3" /> وصلت صناديقَ <span dir="ltr">{b.recipients}</span> مريضاً</span>
                    <span><Smartphone className="inline w-3 h-3" /> {b.finished ? <>إشعاراتٌ وصلت <span dir="ltr">{b.pushed ?? 0}</span> هاتفاً</> : "الإشعاراتُ تُرسل الآن…"}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </Card>

      <AlertDialog open={confirm} onOpenChange={(v) => { if (!send.isPending) setConfirm(v); }}>
        <AlertDialogContent dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle>إرسال الرسالة إلى {audience ?? "…"} مريضاً؟</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p className="m-0">تصل صندوقَ كلّ مريضٍ اشترى ونزّل التطبيق، وإشعاراً على هاتفه. لا تُسحب بعد الإرسال.</p>
                <p className="m-0 rounded-md bg-slate-50 border p-2 text-slate-800 whitespace-pre-wrap" data-testid="broadcast-confirm-text">{trimmed}</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel disabled={send.isPending}>رجوع</AlertDialogCancel>
            <AlertDialogAction disabled={send.isPending} onClick={(e) => { e.preventDefault(); send.mutate(); }} data-testid="broadcast-confirm">
              {send.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null} أرسل الآن
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
