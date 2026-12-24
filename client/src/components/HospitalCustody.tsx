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
import { AlertTriangle, History, Trash2 } from "lucide-react";
import { useConfirmDelete } from "@/components/ConfirmDelete";
import { amountInArabicWords } from "@shared/reserve_withdrawals";
import {
  CUSTODY_BOX_LABEL, CUSTODY_SEND_LABEL, CUSTODY_SETTLE_LABEL, CUSTODY_REFUND_OWED_LABEL, CUSTODY_REFUND_FIELD_LABEL,
  settlementWarnings, type SettlementWarning,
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
export function CustodyBox({ box, branchId, book, day, canWrite, isAdmin }: {
  box: CustodyBoxState; branchId: number; book: Book; day: string; canWrite: boolean; isAdmin: boolean;
}) {
  const [send, setSend] = useState(false);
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
                {isAdmin && (
                  <button className="mr-auto p-1 text-slate-500 hover:text-red-700" aria-label="حذف التسوية" data-testid={`custody-delete-${s.id}`}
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
        <DialogFooter><Button variant="outline" onClick={onClose}>إغلاق</Button></DialogFooter>
        {confirmDeleteDialog}
      </DialogContent>
    </Dialog>
  );
}
