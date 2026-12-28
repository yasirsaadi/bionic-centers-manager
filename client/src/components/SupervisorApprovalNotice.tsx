// **نافذتا «يحتاج اعتماد المسؤول»** (§4.kk) — من غلاف `fetch` في `main.tsx`، فتعملان مع كلّ زرٍّ قائم بلا كودٍ في شاشته:
//   • سببُ الطلب: الأمرُ يحتاج سبباً ولم تسأل عنه شاشتُه ⟵ تُسأل عنه هنا مرّةً ثمّ يُعاد الطلبُ نفسُه بترويسة السبب. والتراجعُ لا يرسل شيئاً.
//   • «أُرسل للمسؤول»: لا تُغلق إلّا بـ«حسناً» — فلا يُظنّ أنّ الأمر نُفّذ.
import { useState, useSyncExternalStore } from "react";
import { Hourglass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { APPROVAL_REASON_MIN } from "@shared/supervisor_approval";

type State =
  | { kind: "reason"; title: string; resolve: (reason: string | null) => void }
  | { kind: "sent"; title: string; message: string }
  | null;
let state: State = null;
const listeners = new Set<() => void>();
const set = (s: State) => { state = s; listeners.forEach((l) => l()); };

/** يسأل عن السبب — `null` حين يتراجع. */
export const askApprovalReason = (title: string): Promise<string | null> => new Promise((resolve) => {
  if (state?.kind === "reason") state.resolve(null);
  set({ kind: "reason", title, resolve });
});
export const showSentForApproval = (title: string, message: string): void => set({ kind: "sent", title, message });

export function SupervisorApprovalNotice() {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state);
  const [reason, setReason] = useState("");
  if (!s) return null;
  const block = (e: Event) => e.preventDefault();
  const answer = (v: string | null) => { if (s.kind === "reason") s.resolve(v); setReason(""); set(null); };
  //  نافذةُ الزرّ نفسِه (الحذفُ أو الدمج) بقيت خلفها لأنّ الأمر لم يُنفَّذ — تُغلق معها فلا يُضغط ثانيةً.
  const done = () => { set(null); window.setTimeout(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), 60); };
  return (
    <Dialog open onOpenChange={() => { /* بالزرّ وحده */ }}>
      <DialogContent dir="rtl" hideClose onPointerDownOutside={block} onInteractOutside={block} onEscapeKeyDown={block}
        className="max-w-md" data-testid={s.kind === "reason" ? "approval-reason-dialog" : "approval-sent-dialog"}>
        <div className="mx-auto grid place-items-center w-12 h-12 rounded-full bg-amber-100 text-amber-700"><Hourglass className="w-6 h-6" /></div>
        {s.kind === "reason" ? (
          <>
            <DialogTitle className="text-center text-lg">{s.title}</DialogTitle>
            <DialogDescription className="text-center leading-7">هذا الأمر يحتاج اعتماد المسؤول. اكتب السبب ليراه، ولن يُنفَّذ شيء قبل موافقته.</DialogDescription>
            <Textarea rows={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="سبب الطلب" data-testid="input-approval-reason" />
            <div className="flex gap-2">
              <Button className="flex-1" disabled={reason.trim().length < APPROVAL_REASON_MIN} onClick={() => answer(reason.trim())} data-testid="button-send-approval">إرسال الطلب للمسؤول</Button>
              <Button variant="outline" onClick={() => answer(null)} data-testid="button-cancel-approval">تراجع</Button>
            </div>
          </>
        ) : (
          <>
            <DialogTitle className="text-center text-lg">الطلب عند المسؤول</DialogTitle>
            <DialogDescription className="text-center leading-7 text-slate-800">{s.title && <b className="block">{s.title}</b>}{s.message}</DialogDescription>
            <Button className="mx-auto min-w-32" onClick={done} data-testid="button-approval-sent-ok">حسناً</Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
