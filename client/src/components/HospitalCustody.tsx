// **«قاصة ذمة المستشفى»** — ذي قار (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jd): مربّعٌ في كلّ دفتر بزرّين —
//   • «نهاية الوارد»: مبلغٌ لا يتجاوز وارد اليوم ينتقل من قاصة المركز إلى قاصة الذمّة.
//   • «تسوية مع المستشفى»: رقمان (ما يدخل قاصة المركز · نسبة المستشفى) والأيّامُ المؤشَّرة — والنسبةُ المختلفة تنبيهٌ أحمر لا منع.
//   • «مستحقّ على المستشفى عن الاسترجاع» (ترحيل ٢٤٠): نسبةُ المستشفى من كلّ استرجاعٍ بأسماء المرضى، وخانةٌ ثالثة في التسوية تحصّلها.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { AlertTriangle, History, Pencil, Trash2 } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { useConfirmDelete } from "@/components/ConfirmDelete";
import { amountInArabicWords } from "@shared/reserve_withdrawals";
import {
  CUSTODY_BOX_LABEL, CUSTODY_SEND_LABEL, CUSTODY_SETTLE_LABEL, CUSTODY_REFUND_OWED_LABEL, CUSTODY_REFUND_FIELD_LABEL,
  settlementWarnings, type SettlementWarning,
  CUSTODY_CHANGE_NOTICE, CUSTODY_CHANGE_REASON_MIN, custodyChangeImpact, custodyChangeLines, type CustodyChangeTarget,
} from "@shared/hospital_custody";

type Book = "devices" | "physio";
export interface CustodySettlement {
  id: number; settledOn: string; fromDay: string; toDay: string; receivedAmount: number; hospitalShare: number; refundShareReceived: number;
  sentInRange: number; pct: number | null; note: string | null; createdByName: string | null; warnings: SettlementWarning[];
}
export interface CustodyBoxState {
  start: string; pct: number | null; prev: number; sent: number; settled: number; remaining: number;
  dayIncome: number; dayRefunds?: number; sendable: number; settlements: CustodySettlement[]; unsettled: { day: string; sent: number }[];
  refundOwed?: RefundOwedState;
}
export interface RefundOwedState {
  owedTotal: number; collected: number; outstanding: number;
  open: { refundId: number; day: string; patientId: number; patientName: string; patientCode: string; amount: number; share: number; remaining: number }[];
}

/** **«مستحقّ على المستشفى عن الاسترجاع»** — الرقمُ وتحته كلُّ مريضٍ بقيت نسبتُه: الاسمُ ويومُ الاسترجاع ومبلغُه وما بقي منه على المستشفى. */
function RefundOwed({ owed }: { owed: RefundOwedState }) {
  if (owed.owedTotal <= 0) return null;
  return (
    <div className="rounded border-2 border-rose-400 bg-rose-50 px-2 py-1.5 text-xs space-y-1" data-testid="custody-refund-owed">
      <div className="flex items-baseline gap-2 font-bold text-sm text-rose-800">
        <span>{CUSTODY_REFUND_OWED_LABEL}</span><span className="mr-auto" data-testid="custody-refund-outstanding"><Num n={owed.outstanding} /></span>
      </div>
      {owed.collected > 0 && <div className="text-muted-foreground">مجموع النسب <Num n={owed.owedTotal} /> · حُصّل منها <Num n={owed.collected} /></div>}
      {owed.open.length > 0 && (
        <ul className="space-y-0.5" data-testid="custody-refund-list">
          {owed.open.map((i) => (
            <li key={i.refundId} className="border-t border-rose-200 pt-0.5" data-testid={`custody-refund-item-${i.refundId}`}>
              <div className="flex items-baseline gap-2">
                <span className="font-medium">{i.patientName}</span>
                <span className="mr-auto font-semibold whitespace-nowrap">{i.remaining === i.share ? "" : "باقي "}<Num n={i.remaining} /></span>
              </div>
              <div className="text-muted-foreground">
                {i.patientCode && <><span className="whitespace-nowrap" dir="ltr">{i.patientCode}</span> · </>}
                {dmy(i.day)} · استرجاع <Num n={i.amount} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const money = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("en-US"));
const digits = (v: string) => v.replace(/[^\d]/g, "");
const dmy = (ymd: string) => ymd.split("-").reverse().join("/");
const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};
const Num = ({ n }: { n: number | null | undefined }) => <span className="tabular-nums" dir="ltr">{money(n)}</span>;

function Line({ label, value, strong, danger, testid }: { label: string; value: number; strong?: boolean; danger?: boolean; testid?: string }) {
  return (
    <div className={`flex items-baseline gap-2 ${strong ? "font-bold text-base border-t pt-1" : ""} ${danger ? "text-rose-700" : ""}`} data-testid={testid}>
      <span>{label}</span><span className="mr-auto"><Num n={value} /></span>
    </div>
  );
}

function AmountField({ id, value, onChange, label }: { id: string; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="block space-y-1 text-sm" htmlFor={id}>
      <span className="font-medium">{label}</span>
      <Input id={id} data-testid={id} inputMode="numeric" dir="ltr" className="text-left tabular-nums"
        value={value ? Number(value).toLocaleString("en-US") : ""} placeholder="0" onChange={(e) => onChange(digits(e.target.value))} />
      {Number(value) > 0 && <span className="block text-[11px] text-muted-foreground">{amountInArabicWords(Number(value))}</span>}
    </label>
  );
}

function Warnings({ list, testid }: { list: SettlementWarning[]; testid: string }) {
  if (!list.length) return null;
  return (
    <div className="rounded border-2 border-rose-500 bg-rose-50 text-rose-800 p-2 space-y-1 text-xs" data-testid={testid}>
      {list.map((w) => (
        <p key={w.code} className="flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{w.text}</p>
      ))}
    </div>
  );
}

function useCustodyWrite(onDone?: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (p: { method: string; url: string; body?: any }) => (await apiRequest(p.method, p.url, p.body)).json(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/cash-book"] });
      qc.invalidateQueries({ queryKey: ["/api/hospital-ratio"] });
      onDone?.();
    },
    onError: (e: any) => toast({ title: "لم يُحفَظ", description: errText(e), variant: "destructive" }),
  });
}

/** المربّعُ في الدفتر — ومعه الزرّان لمن يكتب في هذا اليوم. */
export function CustodyBox({ box, branchId, book, day, canWrite, isAdmin, lateSend = false, isBranchManager = false }: {
  box: CustodyBoxState; branchId: number; book: Book; day: string; canWrite: boolean; isAdmin: boolean;
  /** يومٌ فات والكتابةُ فيه مقفلة — «نهاية الوارد» بتنبيهٍ ثمّ اعتماد (§4.jd التكملة ٥). */
  lateSend?: boolean; isBranchManager?: boolean;
}) {
  const [send, setSend] = useState(false);
  const [late, setLate] = useState(false);
  const [settle, setSettle] = useState(false);
  const [history, setHistory] = useState(false);
  return (
    <div className="border-4 border-double border-amber-700 rounded-sm p-3 space-y-1.5 text-sm" data-testid="custody-box">
      <button type="button" className="w-full text-start space-y-1.5" onClick={() => setHistory(true)} aria-label="سجلّ التسويات" data-testid="custody-box-open">
        <div className="flex items-start gap-2">
          <h3 className="font-bold text-base text-amber-800">{CUSTODY_BOX_LABEL}</h3>
          <History className="w-4 h-4 mr-auto text-amber-700 shrink-0" />
        </div>
        <Line label="الباقي من أمس" value={box.prev} testid="custody-prev" />
        <Line label="أُرسل اليوم (نهاية الوارد)" value={box.sent} testid="custody-sent" />
        {box.settled > 0 && <Line label="سُوّي مع المستشفى اليوم" value={-box.settled} danger testid="custody-settled" />}
        <Line label="المتبقي في الذمّة" value={box.remaining} strong testid="custody-remaining" />
        <p className="text-[11px] text-muted-foreground text-center">اضغط المربّع لترى سجلّ التسويات</p>
      </button>
      {box.refundOwed && <RefundOwed owed={box.refundOwed} />}
      {box.settlements.map((s) => (
        <div key={s.id} className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs space-y-1" data-testid={`custody-settlement-${s.id}`}>
          <div>تسوية رقم {s.id} ({dmy(s.fromDay)} إلى {dmy(s.toDay)}): لقاصة المركز <Num n={s.receivedAmount} /> · نسبة المستشفى <Num n={s.hospitalShare} />
            {s.refundShareReceived > 0 && <> · مستحقّ الاسترجاع <Num n={s.refundShareReceived} /></>}</div>
          <Warnings list={s.warnings} testid={`custody-settlement-warn-${s.id}`} />
        </div>
      ))}
      {box.unsettled.length > 0 && (
        <p className="text-xs text-amber-900" data-testid="custody-unsettled">
          لم يُتحاسب عليها بعد: {box.unsettled.map((u) => `${dmy(u.day)} (${money(u.sent)})`).join(" · ")}
        </p>
      )}
      <ChangeRequests branchId={branchId} book={book} />
      {canWrite && (
        <div className="grid gap-1.5 pt-1">
          <Button size="sm" variant="outline" className="w-full border-amber-700 text-amber-800" onClick={() => setSend(true)} data-testid="custody-send-open">
            نهاية الوارد — إرسال إلى الذمّة
          </Button>
          <Button size="sm" className="w-full bg-amber-700 hover:bg-amber-800" onClick={() => setSettle(true)} data-testid="custody-settle-open">
            تسوية مع المستشفى
          </Button>
        </div>
      )}
      {lateSend && !canWrite && box.sendable > 0 && (
        <div className="pt-1">
          <Button size="sm" variant="outline" className="w-full border-amber-700 text-amber-800" onClick={() => setLate(true)} data-testid="custody-late-send-open">
            نهاية الوارد لهذا اليوم — {isBranchManager ? "بتنبيه" : "بتنبيهٍ ثمّ اعتماد"}
          </Button>
        </div>
      )}
      {late && <LateSendDialog box={box} branchId={branchId} book={book} day={day} isBranchManager={isBranchManager} onClose={() => setLate(false)} />}
      {send && <SendDialog box={box} branchId={branchId} book={book} day={day} onClose={() => setSend(false)} />}
      {settle && <SettleDialog box={box} branchId={branchId} book={book} day={day} onClose={() => setSettle(false)} />}
      {history && <HistoryDialog branchId={branchId} book={book} isAdmin={isAdmin} onClose={() => setHistory(false)} />}
    </div>
  );
}

function SendDialog({ box, branchId, book, day, onClose }: { box: CustodyBoxState; branchId: number; book: Book; day: string; onClose: () => void }) {
  const [amount, setAmount] = useState(box.sendable > 0 ? String(box.sendable) : "");
  const [note, setNote] = useState("");
  const write = useCustodyWrite(onClose);
  const n = Number(amount || 0);
  const over = n > box.sendable;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{CUSTODY_SEND_LABEL}</DialogTitle>
          <DialogDescription>ينقص المبلغ من قاصة المركز ويزيد في قاصة ذمة المستشفى.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="text-sm rounded bg-slate-50 border px-3 py-2 space-y-0.5">
            <div>وارد اليوم: <Num n={box.dayIncome} /></div>
            {(box.dayRefunds ?? 0) > 0 && (
              <div className="text-xs text-muted-foreground" data-testid="custody-send-refunds">
                استرجاع اليوم <Num n={box.dayRefunds!} /> — لا يُطرح من الوارد، يُدفع من رصيد قاصة المركز.
              </div>
            )}
            {box.sent > 0 && <div>أُرسل منه قبلُ: <Num n={box.sent} /></div>}
            <div className="font-semibold">يمكن إرساله: <Num n={box.sendable} /></div>
          </div>
          <AmountField id="custody-send-amount" label="المبلغ" value={amount} onChange={setAmount} />
          {over && <p className="text-xs text-rose-700" data-testid="custody-send-over">المبلغ أكبر من وارد اليوم الذي لم يُرسَل بعد.</p>}
          <Input placeholder="ملاحظة (اختيارية)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="custody-send-note" />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button disabled={!n || over || write.isPending} data-testid="custody-send-submit"
            onClick={() => write.mutate({ method: "POST", url: "/api/cash-book/custody/send", body: { branchId, book, date: day, amount: n, note } })}>
            إرسال إلى قاصة ذمة المستشفى
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** **«نهاية الوارد» ليومٍ فات** (§4.jd التكملة ٥): المبلغ والسبب ⟵ «متابعة» ⟵ التنبيه ⟵ «فهمت».
 *  مديرُ الفرع يُرسَل في الحال، والمحاسبُ يذهب طلبُه لمدير الفرع ثمّ المسؤول. */
function LateSendDialog({ box, branchId, book, day, isBranchManager, onClose }: {
  box: CustodyBoxState; branchId: number; book: Book; day: string; isBranchManager: boolean; onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const write = useCustodyWrite(() => {
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/change-requests"] });
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/sends"] });
    onClose();
  });
  const [amount, setAmount] = useState(box.sendable > 0 ? String(box.sendable) : "");
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<"edit" | "warn">("edit");
  const n = Number(amount || 0);
  const over = n > box.sendable;
  const after = { day, amount: n };
  const valid = n > 0 && !over && reason.trim().length >= CUSTODY_CHANGE_REASON_MIN;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir="rtl" className="max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{CUSTODY_SEND_LABEL} — يوم {dmy(day)}</DialogTitle>
          <DialogDescription>{isBranchManager ? "يومٌ فات: يُرسَل بعد «فهمت» ويُكتب في السجلّ بسببه." : CUSTODY_CHANGE_NOTICE}</DialogDescription>
        </DialogHeader>
        {step === "edit" ? (
          <div className="space-y-3 text-sm">
            <div className="rounded bg-slate-50 border px-3 py-2 space-y-0.5">
              <div>وارد يوم {dmy(day)}: <Num n={box.dayIncome} /></div>
              {box.sent > 0 && <div>أُرسل منه قبلُ: <Num n={box.sent} /></div>}
              <div className="font-semibold">يمكن إرساله: <Num n={box.sendable} /></div>
            </div>
            <AmountField id="custody-late-amount" label="المبلغ" value={amount} onChange={setAmount} />
            {over && <p className="text-xs text-rose-700">المبلغ أكبر من وارد ذلك اليوم الذي لم يُرسَل بعد.</p>}
            <label className="block space-y-1"><span className="font-medium">لماذا لم يُرسَل في يومه؟ (إلزامي)</span>
              <Textarea rows={2} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} data-testid="custody-late-reason" />
            </label>
          </div>
        ) : (
          <div className="space-y-2 text-sm" data-testid="custody-late-warning">
            <div className="rounded border-2 border-amber-500 bg-amber-50 p-2 space-y-1">
              <p className="font-bold flex items-center gap-1.5 text-amber-900"><AlertTriangle className="w-4 h-4" />انتبه — هذا ما سيتغيّر</p>
              {custodyChangeLines("late_send", {}, after).map((l) => <p key={l}>{l}</p>)}
              {custodyChangeImpact("late_send", {}, after, day).map((l) => <p key={l} className="text-amber-900">{l}</p>)}
            </div>
            <p>السبب: {reason.trim()}</p>
            {!isBranchManager && <p className="text-xs text-muted-foreground">{CUSTODY_CHANGE_NOTICE}</p>}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={step === "warn" ? () => setStep("edit") : onClose}>{step === "warn" ? "رجوع" : "إلغاء"}</Button>
          {step === "edit" ? (
            <Button disabled={!valid} onClick={() => setStep("warn")} data-testid="custody-late-next">متابعة</Button>
          ) : (
            <Button disabled={write.isPending} data-testid="custody-late-submit"
              onClick={() => write.mutate({ method: "POST", url: "/api/cash-book/custody/change-requests",
                body: { targetType: "late_send", branchId, book, day, after: { amount: n }, reason: reason.trim() } },
                { onSuccess: (r: any) => toast({ title: r?.executed ? "أُرسل إلى قاصة ذمة المستشفى" : "أُرسل الطلب للاعتماد" }) })}>
              {isBranchManager ? "فهمت — أرسل الآن" : "فهمت — أرسل للاعتماد"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SettleDialog({ box, branchId, book, day, onClose }: { box: CustodyBoxState; branchId: number; book: Book; day: string; onClose: () => void }) {
  //  الأيّامُ المقترحة: ما لم يُتحاسب عليه بعد (أوّلُه إلى آخره) — ومنتظر يغيّرها كما في سجلّه.
  const [from, setFrom] = useState(box.unsettled[0]?.day ?? day);
  const [to, setTo] = useState(box.unsettled[box.unsettled.length - 1]?.day ?? day);
  const [received, setReceived] = useState("");
  const [share, setShare] = useState("");
  //  الخانةُ الثالثة مملوءةٌ بما بقي على المستشفى عن الاسترجاع — ومنتظر يكتب ما استلمه فعلاً، والباقي يبقى للتسوية التالية.
  const owedNow = box.refundOwed?.outstanding ?? 0;
  const [refundShare, setRefundShare] = useState(owedNow > 0 ? String(owedNow) : "");
  const [note, setNote] = useState("");
  const write = useCustodyWrite(onClose);
  const validRange = Boolean(from && to && from <= to && to <= day && from >= box.start);
  const preview = useQuery<{ days: { day: string; sent: number }[]; sentInRange: number; overlap: { id: number; fromDay: string; toDay: string } | null; balance: number; refundOutstanding: number }>({
    queryKey: ["/api/cash-book/custody/preview", branchId, book, day, from, to],
    queryFn: async () => (await apiRequest("GET",
      `/api/cash-book/custody/preview?branchId=${branchId}&book=${book}&date=${day}&from=${from}&to=${to}`)).json(),
    enabled: validRange,
  });
  const r = Number(received || 0), s = Number(share || 0), rs = Number(refundShare || 0);
  const total = r + s;
  const refundLeft = preview.data?.refundOutstanding ?? owedNow;
  const overRefund = rs > refundLeft;
  const warnings = preview.data && total > 0
    ? settlementWarnings({ received: r, share: s, pct: box.pct, sentInRange: preview.data.sentInRange }) : [];
  const overBalance = preview.data ? total > preview.data.balance : false;
  //  تسويةٌ بمستحقّ الاسترجاع وحده جائزة — ولا تحجز أيّاماً فلا يمنعها تداخل.
  const blocked = !validRange || total + rs <= 0 || overBalance || overRefund || (total > 0 && Boolean(preview.data?.overlap)) || !preview.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir="rtl" className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{CUSTODY_SETTLE_LABEL}</DialogTitle>
          <DialogDescription>اكتب ما استلمته من المستشفى وما أخذه نسبةً، وأشّر الأيّام التي تحاسبت عليها.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1"><span className="font-medium">من يوم</span>
              <Input type="date" dir="ltr" value={from} min={box.start} max={day} onChange={(e) => setFrom(e.target.value)} data-testid="custody-settle-from" /></label>
            <label className="space-y-1"><span className="font-medium">إلى يوم</span>
              <Input type="date" dir="ltr" value={to} min={box.start} max={day} onChange={(e) => setTo(e.target.value)} data-testid="custody-settle-to" /></label>
          </div>
          {!validRange && <p className="text-xs text-rose-700">اختر أيّاماً من {dmy(box.start)} حتى يوم التسوية، و«من» قبل «إلى».</p>}
          {preview.data && (
            <div className="rounded bg-slate-50 border px-3 py-2 space-y-0.5" data-testid="custody-settle-preview">
              <div>أُرسل إلى الذمّة في هذه الأيّام: <span className="font-semibold"><Num n={preview.data.sentInRange} /></span></div>
              {preview.data.days.length > 0 && (
                <div className="text-[11px] text-muted-foreground">{preview.data.days.map((d) => `${dmy(d.day)}: ${money(d.sent)}`).join(" · ")}</div>
              )}
              <div>رصيد قاصة الذمّة الآن: <Num n={preview.data.balance} /></div>
              {box.pct && <div className="text-[11px] text-muted-foreground">نسبة المستشفى المتّفق عليها {box.pct}% — للتنبيه وحده</div>}
            </div>
          )}
          {preview.data?.overlap && (
            <p className="text-xs text-rose-700 font-semibold" data-testid="custody-settle-overlap">
              هذه الأيّام أو بعضُها في التسوية رقم {preview.data.overlap.id} ({dmy(preview.data.overlap.fromDay)} إلى {dmy(preview.data.overlap.toDay)}) — لا تُسوّى مرّتين.
            </p>
          )}
          <AmountField id="custody-settle-received" label="١- يدخل قاصة المركز (المبلغ المستلم من المستشفى)" value={received} onChange={setReceived} />
          <AmountField id="custody-settle-share" label="٢- نسبة المستشفى (تذهب إلى قاصة المستشفى)" value={share} onChange={setShare} />
          {(refundLeft > 0 || rs > 0) && (
            <div className="space-y-1" data-testid="custody-settle-refund-block">
              <AmountField id="custody-settle-refund" label={CUSTODY_REFUND_FIELD_LABEL} value={refundShare} onChange={setRefundShare} />
              <p className="text-[11px] text-muted-foreground">
                على المستشفى عن الاسترجاع الآن <Num n={refundLeft} /> — اكتب ما استلمته فعلاً، والباقي يبقى للتسوية التالية.
              </p>
              {overRefund && <p className="text-xs text-rose-700 font-semibold" data-testid="custody-settle-refund-over">أكبر ممّا بقي على المستشفى — لا يُحفظ.</p>}
            </div>
          )}
          {total > 0 && <div>مجموع التسوية من الذمّة: <span className="font-semibold"><Num n={total} /></span></div>}
          {r + rs > 0 && <div>يدخل قاصة المركز: <span className="font-semibold"><Num n={r + rs} /></span></div>}
          {overBalance && <p className="text-xs text-rose-700 font-semibold" data-testid="custody-settle-over">المجموع أكبر من رصيد قاصة الذمّة — لا يُحفظ.</p>}
          <Warnings list={warnings} testid="custody-settle-warnings" />
          {warnings.length > 0 && <p className="text-[11px] text-muted-foreground">التنبيه لا يمنع الحفظ — اكتب السبب في الملاحظة إن عرفته.</p>}
          <Input placeholder="ملاحظة (اختيارية)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="custody-settle-note" />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button disabled={blocked || write.isPending} data-testid="custody-settle-submit"
            onClick={() => write.mutate({ method: "POST", url: "/api/cash-book/custody/settlements",
              body: { branchId, book, date: day, from, to, received: r, share: s, refundShare: rs, note } })}>
            إرسال إلى قاصة المركز
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ branchId, book, isAdmin, onClose }: { branchId: number; book: Book; isAdmin: boolean; onClose: () => void }) {
  const list = useQuery<CustodySettlement[]>({
    queryKey: ["/api/cash-book/custody/settlements", branchId, book],
    queryFn: async () => (await apiRequest("GET", `/api/cash-book/custody/settlements?branchId=${branchId}&book=${book}`)).json(),
  });
  const qc = useQueryClient();
  const del = useCustodyWrite(() => qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/settlements"] }));
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  const sends = useQuery<{ id: number; day: string; amount: number; note: string | null }[]>({
    queryKey: ["/api/cash-book/custody/sends", branchId, book],
    queryFn: async () => (await apiRequest("GET", `/api/cash-book/custody/sends?branchId=${branchId}&book=${book}`)).json(),
  });
  const [change, setChange] = useState<ChangeTargetState | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir="rtl" className="max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>سجلّ التسويات مع المستشفى</DialogTitle></DialogHeader>
        {list.isLoading && <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>}
        {list.data && !list.data.length && <p className="text-sm text-muted-foreground">لا تسوية بعد.</p>}
        <ul className="space-y-2 text-sm" data-testid="custody-history">
          {(list.data ?? []).map((s) => (
            <li key={s.id} className="border rounded p-2 space-y-1" data-testid={`custody-history-${s.id}`}>
              <div className="flex items-start gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold">تسوية رقم {s.id} — يوم {dmy(s.settledOn)}</div>
                  <div>الأيّام: {dmy(s.fromDay)} إلى {dmy(s.toDay)} · أُرسل فيها <Num n={s.sentInRange} /></div>
                  <div>لقاصة المركز <Num n={s.receivedAmount} /> · نسبة المستشفى <Num n={s.hospitalShare} />
                    {s.refundShareReceived > 0 && <> · مستحقّ الاسترجاع <Num n={s.refundShareReceived} /></>}</div>
                  {s.note && <div className="text-muted-foreground">{s.note}</div>}
                  {s.createdByName && <div className="text-[11px] text-muted-foreground">سجّلها: {s.createdByName}</div>}
                </div>
                <button className="mr-auto p-1 text-slate-500 hover:text-amber-800" aria-label="طلب تغيير أرقام التسوية" data-testid={`custody-change-settlement-${s.id}`}
                  onClick={() => setChange({ type: "settlement", id: s.id, day: s.settledOn,
                    before: { received: s.receivedAmount, share: s.hospitalShare, refundShare: s.refundShareReceived },
                    title: `تسوية رقم ${s.id} (${dmy(s.fromDay)} إلى ${dmy(s.toDay)})` })}>
                  <Pencil className="w-4 h-4" />
                </button>
                {isAdmin && (
                  <button className="p-1 text-slate-500 hover:text-red-700" aria-label="حذف التسوية" data-testid={`custody-delete-${s.id}`}
                    onClick={() => askDelete({
                      title: `حذف التسوية رقم ${s.id}؟`,
                      details: <p>الأيّام {dmy(s.fromDay)} إلى {dmy(s.toDay)} · لقاصة المركز <Num n={s.receivedAmount} /> · نسبة المستشفى <Num n={s.hospitalShare} /></p>,
                      note: "تُحذف سطورُ التسوية من الدفتر ويعود المبلغ إلى قاصة الذمّة.",
                      onConfirm: () => del.mutate({ method: "DELETE", url: `/api/cash-book/custody/settlements/${s.id}` }),
                    })}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
              <Warnings list={s.warnings} testid={`custody-history-warn-${s.id}`} />
            </li>
          ))}
        </ul>
        <h4 className="font-semibold text-sm pt-2">ما أُرسل إلى الذمّة (نهاية الوارد)</h4>
        {sends.data && !sends.data.length && <p className="text-sm text-muted-foreground">لا إرسال بعد.</p>}
        <ul className="space-y-1 text-sm" data-testid="custody-sends">
          {(sends.data ?? []).map((x) => (
            <li key={x.id} className="border rounded px-2 py-1 flex items-center gap-2" data-testid={`custody-send-row-${x.id}`}>
              <span>{dmy(x.day)}</span><span className="font-semibold"><Num n={x.amount} /></span>
              {x.note && <span className="text-xs text-muted-foreground truncate">{x.note}</span>}
              <button className="mr-auto p-1 text-slate-500 hover:text-amber-800" aria-label="طلب تغيير المبلغ" data-testid={`custody-change-send-${x.id}`}
                onClick={() => setChange({ type: "send", id: x.id, day: x.day, before: { amount: x.amount }, title: `نهاية الوارد يوم ${dmy(x.day)}` })}>
                <Pencil className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
        <DialogFooter><Button variant="outline" onClick={onClose}>إغلاق</Button></DialogFooter>
        {confirmDeleteDialog}
        {change && <ChangeDialog target={change} isAdmin={isAdmin} onClose={() => setChange(null)} />}
      </DialogContent>
    </Dialog>
  );
}


//  ══ طلبُ تغيير رقمٍ في الذمّة (§4.jd التكملة ٤) ═════════════════════════════════════════════════════════════
//  الأرقامُ الجديدة والسبب ⟵ «متابعة» ⟵ التنبيهُ بأثر التغيير ⟵ «فهمت» يرسل الطلب (والمسؤولُ ينفّذ مباشرةً).
interface ChangeTargetState { type: CustodyChangeTarget; id: number; day: string; before: any; title: string }

function ChangeDialog({ target, isAdmin, onClose }: { target: ChangeTargetState; isAdmin: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const write = useCustodyWrite(() => {
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/change-requests"] });
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/sends"] });
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/settlements"] });
    onClose();
  });
  const b = target.before;
  const [amount, setAmount] = useState(String(b.amount ?? ""));
  const [received, setReceived] = useState(String(b.received ?? ""));
  const [share, setShare] = useState(String(b.share ?? ""));
  const [refundShare, setRefundShare] = useState(String(b.refundShare ?? ""));
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<"edit" | "warn">("edit");
  const after = target.type === "send"
    ? { amount: Number(amount || 0) }
    : { received: Number(received || 0), share: Number(share || 0), refundShare: Number(refundShare || 0) };
  const lines = custodyChangeLines(target.type, b, after);
  const valid = lines.length > 0 && reason.trim().length >= CUSTODY_CHANGE_REASON_MIN
    && (target.type === "send" ? after.amount! > 0 : (after as any).received + (after as any).share + (after as any).refundShare > 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir="rtl" className="max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isAdmin ? "تغيير" : "طلب تغيير"} — {target.title}</DialogTitle>
          <DialogDescription>{isAdmin ? "يُنفَّذ بعد «فهمت» ويُكتب في السجلّ بسببه." : CUSTODY_CHANGE_NOTICE}</DialogDescription>
        </DialogHeader>
        {step === "edit" ? (
          <div className="space-y-3 text-sm">
            {target.type === "send" ? (
              <AmountField id="custody-change-amount" label={`المبلغ الجديد (الحالي ${money(b.amount)})`} value={amount} onChange={setAmount} />
            ) : (
              <>
                <AmountField id="custody-change-received" label={`يدخل قاصة المركز (الحالي ${money(b.received)})`} value={received} onChange={setReceived} />
                <AmountField id="custody-change-share" label={`نسبة المستشفى (الحالي ${money(b.share)})`} value={share} onChange={setShare} />
                <AmountField id="custody-change-refund" label={`مستحقّ الاسترجاع (الحالي ${money(b.refundShare)})`} value={refundShare} onChange={setRefundShare} />
              </>
            )}
            <label className="block space-y-1"><span className="font-medium">سبب التغيير (إلزامي)</span>
              <Textarea rows={2} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} data-testid="custody-change-reason" />
            </label>
          </div>
        ) : (
          <div className="space-y-2 text-sm" data-testid="custody-change-warning">
            <div className="rounded border-2 border-amber-500 bg-amber-50 p-2 space-y-1">
              <p className="font-bold flex items-center gap-1.5 text-amber-900"><AlertTriangle className="w-4 h-4" />انتبه — هذا ما سيتغيّر</p>
              {lines.map((l) => <p key={l}>{l}</p>)}
              {custodyChangeImpact(target.type, b, after, target.day).map((l) => <p key={l} className="text-amber-900">{l}</p>)}
            </div>
            <p>السبب: {reason.trim()}</p>
            {!isAdmin && <p className="text-xs text-muted-foreground">{CUSTODY_CHANGE_NOTICE}</p>}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={step === "warn" ? () => setStep("edit") : onClose}>{step === "warn" ? "رجوع" : "إلغاء"}</Button>
          {step === "edit" ? (
            <Button disabled={!valid} onClick={() => setStep("warn")} data-testid="custody-change-next">متابعة</Button>
          ) : (
            <Button disabled={write.isPending} data-testid="custody-change-submit"
              onClick={() => write.mutate({ method: "POST", url: "/api/cash-book/custody/change-requests",
                body: { targetType: target.type, targetId: target.id, after, reason: reason.trim() } })}>
              {isAdmin ? "فهمت — نفّذ الآن" : "فهمت — أرسل للاعتماد"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface OpenChange {
  id: number; targetType: CustodyChangeTarget; targetId: number; reason: string; stage: string; stageLabel: string;
  requestedByName: string | null; managerByName: string | null; managerNote: string | null;
  lines: string[]; impact: string[]; rights: { approve: boolean; reject: boolean };
}

/** الطلباتُ المفتوحة في المربّع — بمرحلتها، وزرّا القرار لمن يملكه الآن. */
function ChangeRequests({ branchId, book }: { branchId: number; book: Book }) {
  const list = useQuery<OpenChange[]>({
    queryKey: ["/api/cash-book/custody/change-requests", branchId, book],
    queryFn: async () => (await apiRequest("GET", `/api/cash-book/custody/change-requests?branchId=${branchId}&book=${book}`)).json(),
  });
  const qc = useQueryClient();
  const [deciding, setDeciding] = useState<{ r: OpenChange; approve: boolean } | null>(null);
  const [note, setNote] = useState("");
  const write = useCustodyWrite(() => {
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/change-requests"] });
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/settlements"] });
    qc.invalidateQueries({ queryKey: ["/api/cash-book/custody/sends"] });
    setDeciding(null); setNote("");
  });
  if (!list.data?.length) return null;
  return (
    <div className="rounded border-2 border-amber-500 bg-amber-50 px-2 py-1.5 text-xs space-y-1.5" data-testid="custody-change-requests">
      <p className="font-bold text-sm text-amber-900">طلبات تغيير بانتظار الاعتماد</p>
      {list.data.map((r) => (
        <div key={r.id} className="border-t border-amber-300 pt-1 space-y-0.5" data-testid={`custody-change-req-${r.id}`}>
          <div className="flex items-baseline gap-2">
            <span className="font-semibold">#{r.id} {r.targetType === "send" ? "نهاية الوارد" : r.targetType === "late_send" ? "نهاية الوارد ليومٍ فات" : `تسوية رقم ${r.targetId}`}</span>
            <span className="mr-auto rounded bg-amber-200 px-1.5" data-testid={`custody-change-stage-${r.id}`}>{r.stageLabel}</span>
          </div>
          {r.lines.map((l) => <div key={l}>{l}</div>)}
          <div className="text-muted-foreground">السبب: {r.reason} — من {r.requestedByName ?? "—"}</div>
          {r.managerByName && <div className="text-muted-foreground">اعتمده مدير الفرع: {r.managerByName}{r.managerNote ? ` — ${r.managerNote}` : ""}</div>}
          {(r.rights.approve || r.rights.reject) && (
            <div className="flex gap-1.5 pt-0.5">
              {r.rights.approve && <Button size="sm" className="h-7" onClick={() => setDeciding({ r, approve: true })} data-testid={`custody-change-approve-${r.id}`}>اعتماد</Button>}
              {r.rights.reject && <Button size="sm" variant="outline" className="h-7" onClick={() => setDeciding({ r, approve: false })} data-testid={`custody-change-reject-${r.id}`}>رفض</Button>}
            </div>
          )}
        </div>
      ))}
      {deciding && (
        <Dialog open onOpenChange={(o) => !o && setDeciding(null)}>
          <DialogContent dir="rtl" className="max-w-md">
            <DialogHeader>
              <DialogTitle>{deciding.approve ? "اعتماد" : "رفض"} الطلب #{deciding.r.id}</DialogTitle>
              <DialogDescription>
                {deciding.approve
                  ? deciding.r.stage === "manager" ? "ينتقل إلى المسؤول — ولا يتغيّر رقمٌ قبل اعتماده." : "يُنفَّذ التغيير الآن."
                  : "لا يتغيّر شيء، ويصل السببُ الطالب."}
              </DialogDescription>
            </DialogHeader>
            {deciding.approve && (
              <div className="rounded border border-amber-400 bg-amber-50 p-2 text-xs space-y-0.5">
                {deciding.r.lines.concat(deciding.r.impact).map((l) => <p key={l}>{l}</p>)}
              </div>
            )}
            <Input placeholder={deciding.approve ? "ملاحظة (اختيارية)" : "سبب الرفض (إلزامي)"} value={note} onChange={(e) => setNote(e.target.value)} data-testid="custody-change-note" />
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setDeciding(null)}>إلغاء</Button>
              <Button variant={deciding.approve ? "default" : "destructive"} disabled={write.isPending || (!deciding.approve && note.trim().length < 3)}
                data-testid="custody-change-decide"
                onClick={() => write.mutate({ method: "POST", url: `/api/cash-book/custody/change-requests/${deciding.r.id}/${deciding.approve ? "approve" : "reject"}`, body: { note } })}>
                {deciding.approve ? "اعتماد" : "رفض"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
