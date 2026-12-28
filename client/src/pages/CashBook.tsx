// **دفترُ القاصة اليوميّ** (قرارُ المالك ٢٠٢٦-١٠-٠٦، §4.ca) — ورقةُ الدفتر نفسُها على الشاشة: الرأسُ والأعمدةُ والمربّعان.
// الفرقُ وحده أن الموظّف يكتب بلوحة المفاتيح ويختار من القوائم، والمجاميعُ تُحسب وحدها في الخادم.
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useBranchSession } from "@/components/BranchGate";
import { writableExpenseCategories } from "@/lib/expense_categories";
import { cashRowNote, cashCategoryLabel, drBoxLineText } from "@/lib/cash_book_text";
import { ChevronRight, ChevronLeft, Pencil, Trash2, RefreshCw, Printer, Settings2, CreditCard } from "lucide-react";
import {
  type CashBook as Book, CASH_BOOK_LABELS, OUTFLOW_LABELS, INCOME_OTHER_LABEL, dayNameOf, branchCashConfig,
  RESERVE_LABELS, RESERVE_WITHDRAW_KIND, type ReserveKey, DR_BOX_WITHDRAWAL_LABEL, drRatioApplies, pickCashBook,
} from "@shared/cash_book";
import { baghdadTodayYmd } from "@shared/visit_date";
import { RequestCorrectionDialog, CorrectionRequestsPanel, type CorrectionTarget } from "@/components/MoneyCorrection";
import { correctionScopeFor } from "@shared/money_correction_scope";
import { useConfirmDelete } from "@/components/ConfirmDelete";
import { NegativeReserveConfirm, RequestWithdrawalDialog, ReserveWithdrawalsPanel } from "@/components/ReserveWithdrawal";
import { HospitalBox, type HospitalBoxState } from "@/components/HospitalRatio";
import { hospitalAutoApplies } from "@shared/hospital_ratio";
import { CustodyBox, type CustodyBoxState } from "@/components/HospitalCustody";

interface Row {
  source: "payment" | "entry" | "expense" | "auto"; id: number; column: "income" | "expense" | "transfer";
  kind: string; amount: number; note: string; category: string | null; unsectioned: boolean; createdBy: number | null;
  /** دفعةٌ وصلت حوالةً على كي كارت: اسمُ البطاقة (§4.je). */
  qiCard?: string;
}
interface Sheet {
  branch: { id: number; name: string; config: { books: Book[]; drRatioPct: number | null; hospitalRatioPct: number | null; hasAtabahRatio: boolean } };
  book: Book; day: string; today: string;
  opening: { date: string; cash: number; ratio: number } | null;
  rows: Row[];
  totals: { income: number; outflow: number; dayNet: number; prevRemaining: number; remaining: number };
  ratio: { today: number; prev: number; received: number; remaining: number; receipts: { id: number; amount: number; note: string }[] };
  /** قاصةُ المواد وقاصةُ الرواتب والإيجار (§4.dj) — null ليومٍ قبل بدايتهما. */
  reserves: { start: string; materials: ReserveState; payroll: ReserveState } | null;
  expected: {
    drRatio: { pct: number; amount: number; recorded: number | null } | null;
    hospitalRatio: { pct: number; amount: number; recorded: number | null } | null;
  };
  canWrite: boolean; isAdmin: boolean;
  /** المشرفُ العام للعلاج الطبيعي (§4.kk): ما للمسؤول يطلبه، وسطرُ يومٍ مضى كذلك. */
  supervisorRequests?: boolean; canRequestRow?: boolean;
  userId: number | null; canManageExpenses: boolean;
  /** سطورٌ عليها «طلب تصحيح» معلَّق — «expense:12» و«cash_book_entry:7» (§4.ce). */
  pendingCorrections?: string[];
  /** ما صُرف من قاصة الدكتور لهذا الفرع في هذا اليوم — البابُ وحده بلا مبلغ (§4.cb)، و«سحب من قاصة الدكتور» بمبلغه وملاحظته (تكملةٌ ثالثة). */
  drBoxLines?: { id: number; category: string; amount?: number; note?: string }[];
  /** آخرُ طباعةٍ لهذه الورقة، وهل تغيّر ما فيها بعدها (§4.ca تكملة). */
  lastPrint?: { at: string; by: string | null } | null;
  changedAfterPrint?: boolean;
  /** «طلب سحب من القاصات» (§4.fy): هل يطلب صاحبُ الجلسة، والمعلَّقُ على هذا الدفتر. */
  canRequestReserveWithdrawal?: boolean;
  pendingReserveWithdrawals?: { id: number; reserve: ReserveKey; amount: number; amountWords: string; purpose: string; requestedByName: string | null; mine: boolean }[];
  /** مجموعُ الاسترجاع في الصادر (§4.fz) — والنسبُ من الوارد ناقصاً إيّاه. */
  refundTotal?: number;
  /** الوارد نقداً وبالكي كارت (§4.je). */
  incomeByMethod?: { cash: number; qi: number; byCard: { label: string; amount: number }[] };
  /** «نسبة مستشفى العين» (§4.fz) — في دفتر «علاج طبيعي» لذي قار من يوم البدء، والمعلَّقُ من طلبات التسليم. */
  hospitalBox?: HospitalBoxState | null;
  /** «قاصة ذمة المستشفى» (§4.jd) — لكلّ دفترٍ في ذي قار من يوم البدء. */
  custodyBox?: CustodyBoxState | null;
  pendingHospitalDeliveries?: { id: number; amount: number; amountWords: string; note: string | null; requestedByName: string | null; mine: boolean }[];
}

interface ReserveState {
  today: number; prev: number; withdrawn: number; remaining: number; opening: number; monthlyTarget: number | null;
  withdrawals: { id: number; amount: number; note: string }[];
  month: { target: number; setAside: number; left: number } | null;
}

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "" : n.toLocaleString("en-US"));
const digits = (v: string) => v.replace(/[^\d]/g, "");
function shiftDay(ymd: string, n: number) {
  const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
const categoryLabel = cashCategoryLabel;

/** حقلُ مبلغٍ بالدينار — يكتب أرقاماً ويرى الفواصل. */
function AmountInput({ value, onChange, id, autoFocus }: { value: string; onChange: (v: string) => void; id: string; autoFocus?: boolean }) {
  return (
    <Input id={id} inputMode="numeric" dir="ltr" autoFocus={autoFocus} className="text-left tabular-nums"
      value={value ? Number(value).toLocaleString("en-US") : ""} placeholder="0"
      onChange={(e) => onChange(digits(e.target.value))} />
  );
}

export default function CashBook() {
  const session = useBranchSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const isAdmin = Boolean(session?.isAdmin);
  const today = baghdadTodayYmd();

  const { data: branchList = [] } = useQuery<{ id: number; name: string }[]>({ queryKey: ["/api/branches"], enabled: isAdmin });
  const [branchId, setBranchId] = useState<number | null>(null);
  useEffect(() => {
    if (branchId) return;
    if (!isAdmin && session?.branchId) setBranchId(session.branchId);
    else if (isAdmin) setBranchId(session?.branchId && session.branchId > 0 ? session.branchId : (branchList[0]?.id ?? null));
  }, [isAdmin, session?.branchId, branchList, branchId]);
  //  الدفترُ الافتتاحيّ من إعداد الفرع (ذي قار ⟵ «علاج طبيعي»)، ويعود إليه عند تبديل الفرع —
  //  ولا يُطلَب دفترٌ قبل أن يُعرَف الفرع، فلا يومض الدفترُ الآخر أوّلاً.
  const configBranchName = isAdmin ? branchList.find((b) => b.id === branchId)?.name : session?.branchName;
  const [book, setBook] = useState<Book | null>(null);
  useEffect(() => {
    if (branchId && configBranchName) setBook(branchCashConfig(configBranchName).defaultBook);
  }, [branchId, configBranchName]);
  const [day, setDay] = useState(today);

  const key = ["/api/cash-book", branchId, book, day];
  //  ولا يُطلَب دفترٌ ليس للفرع (لحظةَ تبديل الفرع قبل أن يُردّ الاختيار) — فلا ٤٠٠ ولا «بلا دفتر» يومض.
  const branchBooks = configBranchName ? branchCashConfig(configBranchName).books : null;
  const q = useQuery<Sheet>({
    queryKey: key,
    enabled: Boolean(branchId && book && (!branchBooks || branchBooks.includes(book))),
    //  **الورقةُ لا تختفي بين يومٍ ويوم** (ملاحظةُ المالك ٢٠٢٦-١٠-٠٧: «ليست ناعمة، وتختفي المعلومات ببياض»): تبقى السابقةُ
    //  باهتةً مقفلةً حتى تصل الجديدة، بدل «جارٍ التحميل» على صفحةٍ بيضاء.
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const res = await fetch(`/api/cash-book?branchId=${branchId}&book=${book}&date=${day}`, { credentials: "include" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "تعذّر تحميل الدفتر");
      return j;
    },
  });
  const sheet = q.data;
  //  فرعٌ بدفترٍ واحد: لا يبقى الاختيارُ على «علاج طبيعي».
  //  من فرع الصفحة نفسِه لا من الورقة المعروضة — فالورقةُ الباهتةُ لفرعٍ سابق لا تردّ «علاج طبيعي» إلى الأطراف.
  const books: Book[] = configBranchName ? branchCashConfig(configBranchName).books
    : (sheet && !q.isPlaceholderData ? sheet.branch.config.books : ["devices"]);
  //  **ولا يُردّ إلى «أطراف ومساند» ثابتاً** (واقعةُ ٢٠٢٦-١١-٢٥): مركزُ العلاج الطبيعيّ دفترُه الوحيد «علاج طبيعي» — فيُردّ إلى دفتر الفرع
  //  (`pickCashBook`). وكان التبديلُ من «بغداد أطراف» إلى المركز يسابق الافتتاحيَّ فيغلبه «أطراف ومساند» ويقول «بلا دفتر».
  const bookCfg = configBranchName ? branchCashConfig(configBranchName)
    : { books, defaultBook: books[0] };
  useEffect(() => {
    if (book && !books.includes(book)) setBook(pickCashBook(book, bookCfg));
  }, [books.join(","), book]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["/api/cash-book"] });
    qc.invalidateQueries({ queryKey: ["/api/expenses"] });
  };
  const write = useMutation({
    mutationFn: async (p: { method: string; url: string; body?: any }) => (await apiRequest(p.method, p.url, p.body)).json(),
    onSuccess: () => { refresh(); },
    onError: (e: any) => toast({ title: "لم يُحفَظ", description: e?.message ?? "تعذّر الحفظ", variant: "destructive" }),
  });

  const branchName = sheet?.branch.name ?? branchList.find((b) => b.id === branchId)?.name ?? "";

  return (
    <div className="max-w-5xl mx-auto" dir="rtl">
      <div className="bg-white border rounded-md shadow-sm p-4 md:p-6 space-y-4">
        {/* الرأس — كما في الدفتر */}
        <div className="flex items-center justify-between gap-4 border-b-2 border-[#1d2b55] pb-3">
          <div className="space-y-1">
            <h1 className="text-xl md:text-2xl font-bold text-[#1d2b55]">مجموعة مراكز الدكتور ياسر الساعدي</h1>
            <div className="h-0.5 w-40 bg-gradient-to-l from-[#b07040] to-transparent" />
          </div>
          <img src="/cash-book-logo.png" alt="Dr. Y" className="h-12 md:h-16 w-auto" />
        </div>

        {/* الفرع · الدفتر · اليوم · التاريخ */}
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3 text-sm">
          <label className="grid gap-1">
            <span className="text-muted-foreground">الفرع</span>
            {isAdmin ? (
              <Select value={branchId ? String(branchId) : ""} onValueChange={(v) => setBranchId(Number(v))}>
                <SelectTrigger className="w-44" data-testid="cash-branch"><SelectValue placeholder="اختر الفرع" /></SelectTrigger>
                <SelectContent>{branchList.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
              </Select>
            ) : <span className="font-semibold h-9 flex items-center">{branchName}</span>}
          </label>
          <label className="grid gap-1">
            <span className="text-muted-foreground">القسم</span>
            {books.length > 1 ? (
              <Select value={book ?? undefined} onValueChange={(v) => setBook(v as Book)}>
                <SelectTrigger className="w-40" data-testid="cash-book-select"><SelectValue /></SelectTrigger>
                <SelectContent>{books.map((b) => <SelectItem key={b} value={b}>{CASH_BOOK_LABELS[b]}</SelectItem>)}</SelectContent>
              </Select>
            ) : <span className="font-semibold h-9 flex items-center" data-testid="cash-book-single">{CASH_BOOK_LABELS[books[0]]}</span>}
          </label>
          <div className="grid gap-1">
            <span className="text-muted-foreground">اليوم</span>
            {/*  التاريخُ بترتيب يوم/شهر/سنة بجانب اسم اليوم — حقلُ التاريخ يعرضه بترتيب المتصفّح، وقد يكون شهراً أوّلاً. */}
            <span className="font-semibold h-9 flex items-center gap-2" data-testid="cash-day-name">
              {dayNameOf(day)}<span className="font-normal text-muted-foreground tabular-nums" dir="ltr">{day.slice(8, 10)}/{day.slice(5, 7)}/{day.slice(0, 4)}</span>
            </span>
          </div>
          <div className="grid gap-1">
            <span className="text-muted-foreground">التاريخ</span>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="outline" className="h-9 w-9" onClick={() => setDay(shiftDay(day, -1))} aria-label="اليوم السابق">
                <ChevronRight className="w-4 h-4" />
              </Button>
              <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-40" data-testid="cash-date" />
              <Button size="icon" variant="outline" className="h-9 w-9" disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))} aria-label="اليوم التالي">
                <ChevronLeft className="w-4 h-4" />
              </Button>
              {day !== today && <Button size="sm" variant="ghost" onClick={() => setDay(today)}>اليوم</Button>}
            </div>
          </div>
        </div>

        {!sheet && !q.isError && <p className="text-center text-muted-foreground py-10">جارٍ التحميل…</p>}
        {q.isError && <p className="text-center text-red-600 py-10">{(q.error as Error).message}</p>}
        {session && <CorrectionRequestsPanel isAdmin={isAdmin} />}
        {session && <ReserveWithdrawalsPanel isAdmin={isAdmin} enabled={isAdmin || Boolean(sheet?.canRequestReserveWithdrawal)} />}
        <div className={q.isPlaceholderData ? "opacity-50 pointer-events-none transition-opacity" : "transition-opacity"}
          aria-busy={q.isPlaceholderData} data-testid="cash-sheet-wrap">
        {sheet && !sheet.opening && (sheet.isAdmin || sheet.supervisorRequests
          ? <OpeningCard sheet={sheet} branchId={branchId!} book={book!} onSave={(b) => write.mutate({ method: "POST", url: "/api/cash-book/opening", body: b })} />
          : <p className="border-2 border-dashed rounded-md p-4 text-center text-muted-foreground" data-testid="cash-opening-waiting">
              بانتظار أن يسجّل المسؤول بداية دفتر «{CASH_BOOK_LABELS[book!]}» لهذا الفرع.
            </p>)}
        {sheet && sheet.opening && <SheetBody sheet={sheet} branchId={sheet.branch.id} book={sheet.book} day={sheet.day} write={write} />}
        </div>
      </div>
    </div>
  );
}

/** أوّلُ يوم: النقدُ الموجود في القاصة الآن — ومنه يبدأ الحساب. يسجّله المسؤولُ وحده. */
function OpeningCard({ sheet, branchId, book, onSave }: { sheet: Sheet; branchId: number; book: Book; onSave: (b: any) => void }) {
  return (
    <div className="border-2 border-dashed border-[#1d2b55]/40 rounded-md p-4 space-y-3" data-testid="cash-opening">
      <p className="font-semibold">ابدأ دفتر «{CASH_BOOK_LABELS[book]}» لهذا الفرع</p>
      <p className="text-sm text-muted-foreground">اختر <b>آخرَ يومٍ أُغلق في الدفتر الورقيّ</b>، واكتب «المتبقي في القاصة» و«المتبقي في النسبة» في <b>نهايته</b> كما في الورقة. يبدأ الدفترُ هنا من اليوم الذي بعده. وتستطيع تعديله لاحقاً.</p>
      <OpeningFields today={sheet.today} initial={null} label="ابدأ الدفتر"
        onSave={(v) => onSave({ branchId, book, ...v })} />
    </div>
  );
}

/** يومٌ بعد/قبل يومٍ بصيغة YYYY-MM-DD — حسابُ تقويمٍ خالص بلا منطقةٍ زمنية. */
const shiftYmd = (ymd: string, days: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * حقولُ البداية — للبدء أوّلَ مرّة وللتعديل معاً.
 *
 * **تُسأل كما تُقرأ الورقة** (المالك ٢٠٢٦-١٠-٠٧، §4.ca تكملة ٧): «المتبقي في القاصة لنهاية يوم ٦-١٠ هو ٥,٩١٧,١٥٠». فالنافذةُ تطلب
 * **آخرَ يومٍ أُغلق ورقياً** ورصيدَه **في نهايته**، وتحفظ اليومَ الذي بعده يومَ بدءٍ (`openingDate`) — والخادمُ بلا تغيير: رصيدُ
 * البداية عنده «الباقي من أمس» ليوم البدء. كانت تسأل «يوم البدء» فيُكتب فيه رصيدُ نهايته، فتُحسب حركتُه مرّتين.
 */
function OpeningFields({ today, initial, label, onSave }: {
  today: string; initial: { date: string; cash: number; ratio: number } | null; label: string;
  onSave: (v: { openingDate: string; cash: number; ratio: number }) => void;
}) {
  const [cash, setCash] = useState(initial ? String(initial.cash) : "");
  const [ratio, setRatio] = useState(initial ? String(initial.ratio) : "");
  //  آخرُ يومٍ مُغلَق = يومُ البدء ناقصَ يوم. وأقصاه أمس: اليومُ لم يُغلَق بعد.
  const [closedDay, setClosedDay] = useState(initial ? shiftYmd(initial.date, -1) : shiftYmd(today, -1));
  const lastClosable = shiftYmd(today, -1);
  //  **ولا «نسبة» لدفترٍ يبدأ بعد إلغائها** (§4.dj التكملة ٢) — خانتُها لبدايةٍ قبل يوم القطع وحدها.
  const withRatio = drRatioApplies(shiftYmd(closedDay, 1));
  return (
    <div className="flex flex-wrap gap-4 items-end">
      <label className="grid gap-1 text-sm">آخر يومٍ في الدفتر الورقي<Input type="date" value={closedDay} max={lastClosable} onChange={(e) => setClosedDay(e.target.value)} className="w-40" data-testid="cash-opening-closed-day" /></label>
      <label className="grid gap-1 text-sm">المتبقي في القاصة في نهايته<AmountInput id="open-cash" value={cash} onChange={setCash} /></label>
      {withRatio && <label className="grid gap-1 text-sm">المتبقي في النسبة في نهايته<AmountInput id="open-ratio" value={ratio} onChange={setRatio} /></label>}
      <Button disabled={!closedDay || closedDay > lastClosable}
        onClick={() => onSave({ openingDate: shiftYmd(closedDay, 1), cash: Number(cash || 0), ratio: withRatio ? Number(ratio || 0) : 0 })} data-testid="cash-opening-save">
        {label}
      </Button>
    </div>
  );
}

/** تعديلُ بداية الدفتر — للمسؤول وحده. يتغيّر منه «الباقي من أمس» لكلّ يومٍ بعده. */
function EditOpeningDialog({ sheet, branchId, book, write, open, onClose }: {
  sheet: Sheet; branchId: number; book: Book; write: any; open: boolean; onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-xl">
        <DialogHeader><DialogTitle>تعديل بداية دفتر «{CASH_BOOK_LABELS[book]}»</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">اكتب رصيدَ <b>نهاية</b> آخرِ يومٍ أُغلق في الدفتر الورقيّ كما في الورقة. يصير «الباقي من أمس» لليوم الذي بعده، ومنه يُحسب ما بعده. والأيامُ حتى ذلك اليوم لا تدخل الحساب.</p>
        {open && sheet.opening && (
          <OpeningFields today={sheet.today} initial={sheet.opening} label="حفظ"
            onSave={(v) => write.mutate({ method: "POST", url: "/api/cash-book/opening", body: { branchId, book, ...v } }, { onSuccess: onClose })} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SheetBody({ sheet, branchId, book, day, write }: { sheet: Sheet; branchId: number; book: Book; day: string; write: any }) {
  const cfg = sheet.branch.config;
  const [editing, setEditing] = useState<Row | null>(null);
  const [editOpening, setEditOpening] = useState(false);
  const income = sheet.rows.filter((r) => r.column === "income");
  const outflow = sheet.rows.filter((r) => r.column !== "income");
  //  تصحيحُ سطرٍ مكتوب للمسؤول وحده (قرارُ المالك ٢٠٢٦-١٠-٠٧) — والموظّفُ يطلبه منه قبل الطباعة.
  const editable = (r: Row) => sheet.isAdmin && sheet.canWrite && r.source !== "payment" && r.source !== "auto"
    //  صفُّ «نسبة مستشفى العين» في يومٍ تلقائيّ يكتبه الخادمُ ويحدّثه وحده (§4.fz) — لا قلمَ ولا حذف.
    && !(r.kind === "hospital_ratio" && hospitalAutoApplies(day))
    //  سطرُ التسوية مع المستشفى (§4.jd) لا يُعدَّل — تُحذف التسويةُ نفسُها من سجلّ قاصة الذمّة.
    && r.kind !== "custody_return";
  const noteOf = (r: Row) => cashRowNote(r);
  //  وغيرُ المسؤول يطلب التصحيحَ فيعتمده (§4.ce) — على المصروف (غير النسب) و«وارد آخر» والتحويل إلى قاصة الدكتور.
  const [requesting, setRequesting] = useState<CorrectionTarget | null>(null);
  //  **تأكيدُ الحذف** (قاعدةُ المالك ٢٠٢٦-١٢-٢٠، §4.kc).
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  //  وتكملتُه (٢٠٢٦-١٢-١٣): ما يعدّله المسؤولُ من الدفتر يطلبه غيرُه بالقلم والسلّة نفسَيهما، ويُنفَّذ بعد اعتماده (`correctionScopeFor`).
  const scopeOf = (r: Row) => sheet.isAdmin || (r.source !== "expense" && r.source !== "entry") ? null
    : correctionScopeFor({ type: r.source === "entry" ? "cash_book_entry" : "expense", kind: r.kind, category: r.category, date: day });
  const correctable = (r: Row) => scopeOf(r) !== null;
  const ask = (r: Row, initialAction: "update" | "delete") => setRequesting({ type: r.source === "entry" ? "cash_book_entry" : "expense", id: r.id,
    amount: r.amount, label: noteOf(r), note: r.note || null, category: r.category, scope: scopeOf(r)!, initialAction });
  const pendingKey = (r: Row) => `${r.source === "entry" ? "cash_book_entry" : "expense"}:${r.id}`;
  const isPending = (r: Row) => (sheet.pendingCorrections ?? []).includes(pendingKey(r));
  const stale = (x: { amount: number; recorded: number | null } | null) => x && x.recorded !== null && x.recorded !== x.amount;

  return (
    <div className="space-y-4">
      <PrintBar sheet={sheet} branchId={branchId} book={book} day={day} />
      {(sheet.isAdmin || sheet.supervisorRequests) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="cash-opening-line">
          <span>بداية الدفتر: رصيدُ نهاية {shiftYmd(sheet.opening!.date, -1).split("-").reverse().join("/")} — النقد {fmt(sheet.opening!.cash)}{drRatioApplies(sheet.opening!.date) ? ` · النسبة ${fmt(sheet.opening!.ratio)}` : ""} · والحسابُ من {sheet.opening!.date.split("-").reverse().join("/")}</span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => setEditOpening(true)} data-testid="cash-opening-edit">تعديل بداية الدفتر</Button>
          <EditOpeningDialog sheet={sheet} branchId={branchId} book={book} write={write} open={editOpening} onClose={() => setEditOpening(false)} />
        </div>
      )}
      {!sheet.canWrite && (
        <p className="text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-1.5">
          {day < sheet.opening!.date ? "هذا اليوم قبل بداية الدفتر." : sheet.canRequestRow ? "يومٌ ماضٍ — ما تضيفه هنا يذهب طلباً إلى المسؤول." : "يومٌ ماضٍ — للقراءة. تعديله للمسؤول وحده."}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm tabular-nums" data-testid="cash-table">
          <colgroup><col className="w-[17%]" /><col className="w-[17%]" /><col className="w-[17%]" /><col /><col className="w-16" /></colgroup>
          <thead>
            <tr>
              <th rowSpan={2} className="border bg-emerald-50 text-emerald-800 p-2 text-base">الوارد</th>
              <th colSpan={2} className="border bg-rose-50 text-rose-800 p-1.5">الصادر</th>
              <th rowSpan={2} className="border p-2 text-lg font-bold">الملاحظات</th>
              <th rowSpan={2} className="border p-1" aria-label="إجراءات" />
            </tr>
            <tr>
              <th className="border bg-rose-50 text-rose-800 p-1.5 font-semibold">مصاريف</th>
              <th className="border bg-blue-50 text-blue-900 p-1.5 font-semibold">تحويل إلى قاصة الدكتور</th>
            </tr>
          </thead>
          <tbody>
            {[...income, ...outflow].map((r) => (
              <tr key={`${r.source}-${r.id}`} data-testid={`cash-row-${r.source}-${r.id}`}
                className={r.kind === "refund" ? "bg-rose-50 text-rose-800 font-semibold" : undefined}>
                <td className={`border px-2 py-1.5 text-left ${r.qiCard ? "bg-violet-100 text-violet-900 font-bold" : ""}`} dir="ltr"
                  data-testid={r.qiCard ? `cash-qi-amount-${r.id}` : undefined}>
                  {r.column === "income" ? fmt(r.amount) : ""}
                </td>
                <td className="border px-2 py-1.5 text-left" dir="ltr">{r.column === "expense" ? fmt(r.amount) : ""}</td>
                <td className="border px-2 py-1.5 text-left bg-blue-50/60" dir="ltr">{r.column === "transfer" ? fmt(r.amount) : ""}</td>
                <td className="border px-2 py-1.5">
                  {noteOf(r)}
                  {r.unsectioned && <Badge variant="outline" className="ms-2 text-[10px] text-amber-700 border-amber-400">بلا قسم</Badge>}
                  {r.qiCard && <QiCardBadge label={r.qiCard} testid={`cash-qi-${r.id}`} />}
                </td>
                <td className="border px-1 py-1 text-center whitespace-nowrap">
                  {correctable(r) && (isPending(r)
                    ? <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-400" data-testid={`cash-pending-${r.source}-${r.id}`}>طلب تصحيح معلّق</Badge>
                    : <>
                        {(scopeOf(r)!.amount || scopeOf(r)!.note || scopeOf(r)!.category) && (
                          <button className="p-1 text-slate-500 hover:text-slate-900" aria-label="تعديل" title="تعديل — يُنفَّذ بعد اعتماد المسؤول"
                            data-testid={`cash-request-${r.source}-${r.id}`} onClick={() => ask(r, "update")}>
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {scopeOf(r)!.delete && (
                          <button className="p-1 text-slate-500 hover:text-red-700" aria-label="حذف" title="حذف — يُنفَّذ بعد اعتماد المسؤول"
                            data-testid={`cash-request-delete-${r.source}-${r.id}`} onClick={() => ask(r, "delete")}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>)}
                  {editable(r) && (
                    <>
                      <button className="p-1 text-slate-500 hover:text-slate-900" onClick={() => setEditing(r)} aria-label="تعديل"><Pencil className="w-3.5 h-3.5" /></button>
                      <button className="p-1 text-slate-500 hover:text-red-700" aria-label="حذف"
                        data-testid={`cash-delete-${r.source}-${r.id}`}
                        onClick={() => askDelete({
                          title: "حذف هذا السطر من الدفتر؟",
                          details: <p>{noteOf(r)} — <b className="tabular-nums" dir="ltr">{fmt(r.amount)}</b> دينار</p>,
                          note: "يُحذف السطرُ من دفتر هذا اليوم ويتغيّر النقدُ والمتبقي معه.",
                          onConfirm: () => write.mutate({ method: "DELETE", url: `/api/cash-book/rows/${r.source}/${r.id}` }),
                        })}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {(sheet.drBoxLines ?? []).map((l) => (
              <tr key={`drbox-${l.id}`} className="bg-slate-50 text-slate-500" data-testid={`cash-drbox-${l.id}`}>
                <td className="border" /><td className="border" /><td className="border" />
                <td className="border px-2 py-1.5 italic">{drBoxLineText(l)}</td>
                <td className="border" />
              </tr>
            ))}
            {sheet.rows.length === 0 && !(sheet.drBoxLines ?? []).length && (
              <tr><td colSpan={5} className="border p-6 text-center text-muted-foreground">لا وارد ولا صادر في هذا اليوم بعد.</td></tr>
            )}
            <tr className="bg-slate-100 font-bold">
              <td className="border px-2 py-2 text-left" dir="ltr" data-testid="cash-total-in">{fmt(sheet.totals.income)}</td>
              <td colSpan={2} className="border px-2 py-2 text-center" dir="ltr" data-testid="cash-total-out">{fmt(sheet.totals.outflow)}</td>
              <td className="border px-2 py-2">المجموع</td>
              <td className="border" />
            </tr>
            {(sheet.incomeByMethod?.qi ?? 0) > 0 && <QiSplitRow split={sheet.incomeByMethod!} />}
          </tbody>
        </table>
      </div>

      {(sheet.canWrite || sheet.canRequestRow) && <AddRow sheet={sheet} branchId={branchId} book={book} day={day} write={write} />}
      {sheet.canWrite && !sheet.isAdmin && (
        <p className="text-xs text-muted-foreground" data-testid="cash-fix-hint">
          كتبتَ رقماً غلطاً؟ اضغط القلمَ على السطر للتعديل أو السلّةَ للحذف واكتب السبب — يُنفَّذ بعد اعتماد المسؤول.
        </p>
      )}

      {/*  نسبةُ الدكتور تُحسب تلقائياً من وارد اليوم (قرارُ المالك ٢٠٢٦-١٠-٠٦) — لا زرَّ لها. ونسبةُ المستشفى لذي قار باقيةٌ بزرّها. */}
      {sheet.canWrite && cfg.hospitalRatioPct && !hospitalAutoApplies(day) && (
        <div className="flex flex-wrap gap-2 items-center">
          {sheet.expected.hospitalRatio && (
            <Button variant="outline" size="sm" className="gap-1" data-testid="cash-hospital-ratio"
              onClick={() => write.mutate({ method: "POST", url: "/api/cash-book/ratio", body: { branchId, book, date: day, kind: "hospital_ratio" } })}>
              <RefreshCw className="w-3.5 h-3.5" />
              {sheet.expected.hospitalRatio.recorded === null ? "أضف" : "حدّث"} نسبة المستشفى ({sheet.expected.hospitalRatio.pct}% = {fmt(sheet.expected.hospitalRatio.amount)})
            </Button>
          )}
          {stale(sheet.expected.hospitalRatio) && (
            <span className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1" data-testid="cash-ratio-stale">
              دخل وارد بعد حساب النسبة — اضغط «حدّث» لتصير من وارد اليوم كلّه.
            </span>
          )}
        </div>
      )}

      {/* المربّعات — كأسفل الورقة: القاصة، ومن يوم القطع قاصةُ المواد وبجانبها قاصةُ الرواتب والإيجار أصغر (§4.dj)، وقبله مربّعُ النسبة */}
      <div className={`grid gap-4 pt-2 ${sheet.custodyBox
        ? "md:grid-cols-2 xl:grid-cols-3"
        : sheet.reserves
        ? (sheet.hospitalBox ? "md:grid-cols-2 2xl:grid-cols-[1.1fr_1fr_0.9fr_1fr]" : "md:grid-cols-[1.1fr_1fr_0.9fr]")
        : "md:grid-cols-2"}`} data-testid="cash-boxes">
        <div className="border-2 border-slate-600 rounded-sm p-3 space-y-2 text-sm" data-testid="cash-box">
          <h3 className="font-bold text-base">القاصة</h3>
          {/*  **ومن أين جاء الرقم** (طلبُ المالك ٢٠٢٦-١٠-٠٧، §4.ca تكملة ٨): تحت الرقم وارده وصادره كما في الجدول. */}
          <BoxLine label="مجموع اليوم" hint="(الوارد − الصادر)" value={sheet.totals.dayNet}
            valueHint={`${fmt(sheet.totals.income)} − ${fmt(sheet.totals.outflow)}`} testid="cash-day-net" />
          <BoxLine label="الباقي من أمس" value={sheet.totals.prevRemaining} />
          <BoxLine label="المتبقي في القاصة" hint="(مجموع اليوم + الباقي من أمس)" value={sheet.totals.remaining} strong testid="cash-remaining" />
          {(sheet.incomeByMethod?.qi ?? 0) > 0 && (
            <p className="text-xs text-violet-800 bg-violet-50 border border-violet-200 rounded px-2 py-1" data-testid="cash-box-qi-note">
              منه {fmt(sheet.incomeByMethod!.qi)} وصل اليوم على الكي كارت — ليس نقداً في الدرج.
            </p>
          )}
        </div>
        {sheet.reserves && (["materials", "payroll"] as ReserveKey[]).map((k) => (
          <ReserveBox key={k} k={k} box={sheet.reserves![k]} sheet={sheet} branchId={branchId} book={book} day={day} write={write} />
        ))}
        {/*  «نسبة مستشفى العين» (§4.fz) — مربّعٌ جديد بجانب القاصات، والقاصاتُ كما هي. */}
        {sheet.hospitalBox && (
          <HospitalBox box={sheet.hospitalBox} branchId={branchId} isAdmin={sheet.isAdmin} canWrite={sheet.canWrite && day === sheet.today}
            canRequest={!sheet.isAdmin} pending={sheet.pendingHospitalDeliveries ?? []} />
        )}
        {/*  «قاصة ذمة المستشفى» (§4.jd) — الزرّان في اليوم الذي يكتب فيه صاحبُ الجلسة. */}
        {sheet.custodyBox && (
          <CustodyBox box={sheet.custodyBox} branchId={branchId} book={book} day={day} canWrite={sheet.canWrite} isAdmin={sheet.isAdmin}
            lateSend={!sheet.canWrite && day < sheet.today && Boolean(sheet.opening?.date) && day >= (sheet.opening?.date ?? "")}
            isBranchManager={Boolean((sheet as any).isBranchManager)} />
        )}
        {!sheet.reserves && <div className="border-4 border-double border-emerald-700 rounded-sm p-3 space-y-2 text-sm" data-testid="ratio-box">
          <h3 className="font-bold text-base text-emerald-800">نسبة العزل للدكتور</h3>
          {/*  النسبةُ من وارد اليوم بنسبة الفرع — كما يحسبها الخادم (`ratioAmount`)، فتُقرأ تحت الرقم. */}
          <BoxLine label="نسبة اليوم" value={sheet.ratio.today}
            hint={sheet.branch.config.drRatioPct ? `(${sheet.branch.config.drRatioPct}% من الوارد)` : undefined}
            valueHint={sheet.branch.config.drRatioPct ? `${fmt(sheet.totals.income - (sheet.refundTotal ?? 0))} × ${sheet.branch.config.drRatioPct}%` : undefined}
            testid="ratio-today" />
          <BoxLine label="المتبقي من نسبة أمس" value={sheet.ratio.prev} />
          {sheet.ratio.received > 0 && <BoxLine label="استُلم اليوم" value={-sheet.ratio.received} />}
          <BoxLine label="المتبقي في النسبة" hint="(نسبة اليوم + المتبقي من نسبة أمس)" value={sheet.ratio.remaining} strong testid="ratio-remaining" />
          {sheet.isAdmin && sheet.canWrite && <ReceiveRatio branchId={branchId} book={book} day={day} write={write} />}
        </div>}
      </div>
      {/*  **ولا مربّعَ لنسبة الدكتور بعد إلغائها** (قرارُ المالك ٢٠٢٦-١٠-١٧، §4.dj التكملة ٢): صُفّر ما بقي منها يومَ القطع. */}

      <EditRowDialog row={editing} onClose={() => setEditing(null)} write={write} day={day} today={sheet.today} openingDate={sheet.opening?.date ?? null} />
      <RequestCorrectionDialog target={requesting} onClose={() => setRequesting(null)} />
      {confirmDeleteDialog}
    </div>
  );
}

function BoxLine({ label, hint, value, valueHint, strong, danger, testid }: {
  label: string; hint?: string; value: number; valueHint?: string; strong?: boolean; danger?: boolean; testid?: string;
}) {
  return (
    <div className={`grid grid-cols-[1fr_auto] gap-3 items-start ${strong ? "pt-2" : ""}`}>
      <div className={strong ? "font-bold" : ""}>{label}{hint && <span className="block text-[11px] font-normal text-muted-foreground">{hint}</span>}</div>
      <div className="min-w-28 text-left" dir="ltr">
        <div className={`border-b ${strong ? "border-slate-700 border-b-2 font-bold" : "border-dotted border-slate-500"} ${danger ? "text-red-600" : ""}`} data-testid={testid}>
          {fmt(value)}
        </div>
        {valueHint && <div className="text-[11px] text-muted-foreground mt-0.5" data-testid={testid ? `${testid}-hint` : undefined}>{valueHint}</div>}
      </div>
    </div>
  );
}

type AddKind = "income_other" | "expense" | "dr_transfer" | "dr_box_withdrawal" | "atabah_ratio";

/** سطرٌ جديد: يختار العمودَ أوّلاً، ثمّ المبلغ، ثمّ باب الصرف والملاحظة — و«Enter» يحفظ. */
function AddRow({ sheet, branchId, book, day, write }: { sheet: Sheet; branchId: number; book: Book; day: string; write: any }) {
  const [kind, setKind] = useState<AddKind>("expense");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const { data: custom = [] } = useQuery<{ label: string; branchId: number | null }[]>({ queryKey: ["/api/expense-categories"] });
  //  بابا «رواتب» و«إيجارات» تقاعدا، وبابا القاصتين من يوم بدايتهما وحده (§4.dj).
  const withReserves = Boolean(sheet.reserves);
  const categories = useMemo(() => [
    ...writableExpenseCategories({ reserves: withReserves }),
    ...custom.filter((c) => c.branchId == null || c.branchId === branchId).map((c) => ({ value: c.label, label: c.label })),
  ], [custom, branchId, withReserves]);
  const kinds: { v: AddKind; label: string }[] = [
    { v: "expense", label: "مصاريف" },
    { v: "dr_transfer", label: "تحويل إلى قاصة الدكتور" },
    //  المالكُ حوّل من حسابه للفرع (رواتبَ مثلاً) — يُسحب من قاصة الدكتور لهذا الفرع ولا يمسّ القاصة (§4.cb تكملةٌ ثالثة).
    { v: "dr_box_withdrawal", label: DR_BOX_WITHDRAWAL_LABEL },
    ...(sheet.branch.config.hasAtabahRatio ? [{ v: "atabah_ratio" as AddKind, label: "نسبة العتبة" }] : []),
    { v: "income_other", label: INCOME_OTHER_LABEL },
  ];
  const submit = () => {
    if (!amount) return;
    write.mutate({
      method: "POST", url: "/api/cash-book/rows",
      body: { branchId, book, date: day, kind, amount: Number(amount), note: note || undefined, ...(kind === "expense" ? { category } : {}) },
    }, { onSuccess: () => { setAmount(""); setNote(""); } });
  };
  return (
    <form className="flex flex-wrap gap-2 items-end bg-slate-50 border rounded p-3"
      onSubmit={(e) => { e.preventDefault(); submit(); }} data-testid="cash-add-row">
      <label className="grid gap-1 text-xs">نوع السطر
        <Select value={kind} onValueChange={(v) => setKind(v as AddKind)}>
          <SelectTrigger className="w-48" data-testid="cash-add-kind"><SelectValue /></SelectTrigger>
          <SelectContent>{kinds.map((k) => <SelectItem key={k.v} value={k.v}>{k.label}</SelectItem>)}</SelectContent>
        </Select>
      </label>
      <label className="grid gap-1 text-xs">المبلغ<AmountInput id="cash-add-amount" value={amount} onChange={setAmount} /></label>
      {kind === "expense" && (
        <label className="grid gap-1 text-xs">باب الصرف
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="w-40" data-testid="cash-add-category"><SelectValue placeholder="اختر" /></SelectTrigger>
            <SelectContent>{categories.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
          </Select>
        </label>
      )}
      <label className="grid gap-1 text-xs flex-1 min-w-[12rem]">الملاحظات
        <Input id="cash-add-note" value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={kind === "dr_transfer" ? "مثلاً: يوم أمس / اليوم" : kind === "income_other" ? "مصدر الوارد"
            : kind === "dr_box_withdrawal" ? "ما هو السحب — مثلاً: رواتب شهر 9" : "تفصيل"} />
      </label>
      <Button type="submit" disabled={!amount || (kind === "expense" && !category) || (kind === "dr_box_withdrawal" && !note.trim()) || write.isPending}
        data-testid="cash-add-save">أضف</Button>
      {kind === "dr_box_withdrawal" && (
        <p className="basis-full text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded px-2 py-1.5" data-testid="cash-add-withdrawal-hint">
          حين يحوّل المالكُ مبلغاً من حسابه لهذا الفرع ويرسل الإيصال: يُسحب من قاصة الدكتور لهذا الفرع، ولا يدخل مجموعَ القاصة ولا المتبقي.
          ويظهر سطراً رماديّاً في الدفتر. وتصحيحُه بعد الحفظ للمسؤول.
        </p>
      )}
    </form>
  );
}

const ymdText = (ymd: string) => ymd.split("-").reverse().join("/");

/**
 * **قاصةُ المواد أو قاصةُ الرواتب والإيجار** (قرارُ المالك ٢٠٢٦-١٠-١١، §4.dj) — تجميعيّةٌ كمربّع النسبة: ما عُزل اليوم (مصروفُ بابها) +
 * المتبقي من أمس − ما سحبه المالكُ اليوم. يراها المحاسبُ والمالك؛ والسحبُ ورصيدُ البداية والهدفُ للمالك وحده. والزيادةُ على الرصيد حمراء ولا تُمنع.
 */
function ReserveBox({ k, box, sheet, branchId, book, day, write }: {
  k: ReserveKey; box: ReserveState; sheet: Sheet; branchId: number; book: Book; day: string; write: any;
}) {
  const L = RESERVE_LABELS[k];
  const [settings, setSettings] = useState(false);
  const [ask, setAsk] = useState(false);
  const pending = (sheet.pendingReserveWithdrawals ?? []).filter((p) => p.reserve === k);
  const tone = k === "materials" ? "border-teal-700 text-teal-800" : "border-indigo-700 text-indigo-800";
  return (
    <div className={`border-4 border-double ${tone.split(" ")[0]} rounded-sm p-3 space-y-2 text-sm`} data-testid={`reserve-box-${k}`}>
      <div className="flex items-start justify-between gap-2">
        <h3 className={`font-bold text-base ${tone.split(" ")[1]}`}>{L.box}</h3>
        {(sheet.isAdmin || sheet.supervisorRequests) && (
          <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" onClick={() => setSettings(true)} data-testid={`reserve-${k}-settings`}
            aria-label={k === "payroll" ? "رصيد البداية والهدف الشهريّ" : "رصيد البداية"} title={k === "payroll" ? "رصيد البداية والهدف الشهريّ" : "رصيد البداية"}>
            <Settings2 className="w-4 h-4" />
          </Button>
        )}
      </div>
      <BoxLine label={`${L.category} اليوم`} hint="(من مصاريف اليوم)" value={box.today} testid={`reserve-${k}-today`} />
      <BoxLine label="المتبقي من أمس" value={box.prev} testid={`reserve-${k}-prev`} />
      {box.withdrawn > 0 && <BoxLine label="سحبه المالك اليوم" value={-box.withdrawn} testid={`reserve-${k}-withdrawn`} />}
      <BoxLine label="المتبقي في القاصة" hint={box.withdrawn > 0 ? "(اليوم + أمس − السحب)" : "(اليوم + أمس)"}
        value={box.remaining} strong danger={box.remaining < 0} testid={`reserve-${k}-remaining`} />
      {box.remaining < 0 && <p className="text-xs text-red-600" data-testid={`reserve-${k}-over`}>سُحب أكثر ممّا عُزل.</p>}
      {k === "payroll" && box.month && (
        <div className="rounded bg-indigo-50 border border-indigo-200 px-2 py-1.5 text-xs space-y-0.5" data-testid="reserve-payroll-month">
          <div>عُزل هذا الشهر <b className="tabular-nums" dir="ltr">{fmt(box.month.setAside)}</b> من الهدف <b className="tabular-nums" dir="ltr">{fmt(box.month.target)}</b></div>
          <div>{box.month.left > 0 ? <>الباقي على الهدف <b className="tabular-nums" dir="ltr">{fmt(box.month.left)}</b></> : <b className="text-emerald-700">بلغ الهدف</b>}</div>
        </div>
      )}
      {sheet.isAdmin && box.withdrawals.length > 0 && (
        <ul className="text-xs text-muted-foreground space-y-0.5" data-testid={`reserve-${k}-withdrawals`}>
          {box.withdrawals.map((w) => (
            <WithdrawalLine key={w.id} k={k} w={w} canWrite={sheet.canWrite} write={write} />
          ))}
        </ul>
      )}
      {((sheet.isAdmin && sheet.canWrite) || (sheet.canRequestRow && !(sheet.canRequestReserveWithdrawal && day === sheet.today))) && <WithdrawReserve k={k} branchId={branchId} book={book} day={day} write={write} balance={box.remaining} />}
      {pending.length > 0 && (
        <ul className="text-xs space-y-1" data-testid={`reserve-${k}-pending`}>
          {pending.map((p) => (
            <li key={p.id} className="rounded border border-amber-300 bg-amber-50 px-2 py-1" data-testid={`reserve-${k}-pending-${p.id}`}>
              طلب سحب <b className="tabular-nums" dir="ltr">{fmt(p.amount)}</b> — {p.purpose}
              <span className="block text-amber-800">{p.mine ? "طلبُك" : `من ${p.requestedByName ?? "موظّف"}`} · بانتظار اعتماد المسؤول</span>
            </li>
          ))}
        </ul>
      )}
      {sheet.canRequestReserveWithdrawal && !sheet.isAdmin && day === sheet.today && (
        <>
          <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setAsk(true)} data-testid={`reserve-${k}-request`}>
            طلب سحب
          </Button>
          <RequestWithdrawalDialog reserve={k} branchId={branchId} book={book} balance={box.remaining}
            pendingTotal={pending.reduce((t, p) => t + p.amount, 0)} pendingCount={pending.length} open={ask} onClose={() => setAsk(false)} />
        </>
      )}
      {(sheet.isAdmin || sheet.supervisorRequests) && (
        <ReserveSettingsDialog k={k} box={box} start={sheet.reserves!.start} branchId={branchId} book={book} write={write}
          open={settings} onClose={() => setSettings(false)} />
      )}
    </div>
  );
}

/** مثالُ ملاحظة السحب لكلّ قاصة — «أين ذهب المبلغ». */
const WITHDRAW_NOTE_HINT: Record<ReserveKey, string> = { materials: "مثلاً: مواد من المورّد", payroll: "مثلاً: رواتب شهر 9" };

/**
 * **سطرُ سحبٍ في المربّع** — المبلغُ وملاحظتُه، وللمالك قلمٌ يكتب الملاحظةَ أو يعدّلها (سحبٌ سُجّل بلا ملاحظة يأخذها بعده — §4.dj التكملة) وزرُّ حذف.
 */
function WithdrawalLine({ k, w, canWrite, write }: { k: ReserveKey; w: { id: number; amount: number; note: string }; canWrite: boolean; write: any }) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(w.note);
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  //  **الخانةُ سطرٌ كامل** — المربّعُ ضيّق، وخانةٌ بجانب المبلغ والزرّين كانت ٢٦ بكسلاً فيقف فيها المؤشّرُ أوّلَ النصّ مع العربية.
  if (editing) {
    return (
      <li className="grid gap-1 rounded border bg-white p-1.5" data-testid={`reserve-${k}-withdrawal-${w.id}`}>
        <span>سحب <span className="tabular-nums" dir="ltr">{fmt(w.amount)}</span> — أين ذهب المبلغ؟</span>
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={WITHDRAW_NOTE_HINT[k]} className="h-8 text-sm" autoFocus
          data-testid={`reserve-${k}-withdrawal-note-input-${w.id}`} />
        <div className="flex gap-1">
          <Button size="sm" variant="outline" className="h-7 px-3 text-xs" disabled={write.isPending} data-testid={`reserve-${k}-withdrawal-note-save-${w.id}`}
            onClick={() => write.mutate({ method: "PATCH", url: `/api/cash-book/rows/entry/${w.id}`, body: { note } }, { onSuccess: () => setEditing(false) })}>
            حفظ
          </Button>
          <Button size="sm" variant="ghost" className="h-7 px-3 text-xs" onClick={() => { setNote(w.note); setEditing(false); }}>إلغاء</Button>
        </div>
      </li>
    );
  }
  return (
    <li className="flex items-center gap-1" data-testid={`reserve-${k}-withdrawal-${w.id}`}>
      <span>سحب <span className="tabular-nums" dir="ltr">{fmt(w.amount)}</span>{w.note ? ` — ${w.note}` : ""}</span>
      {canWrite && (
        <>
          <button className="p-0.5 text-slate-400 hover:text-slate-900" aria-label={w.note ? "تعديل ملاحظة السحب" : "اكتب أين ذهب المبلغ"}
            title={w.note ? "تعديل ملاحظة السحب" : "اكتب أين ذهب المبلغ"} onClick={() => { setNote(w.note); setEditing(true); }}
            data-testid={`reserve-${k}-withdrawal-note-edit-${w.id}`}>
            <Pencil className="w-3 h-3" />
          </button>
          <button className="p-0.5 text-slate-400 hover:text-red-700" aria-label="حذف السحب" data-testid={`reserve-${k}-withdrawal-delete-${w.id}`}
            onClick={() => askDelete({
              title: `حذف سحب ${fmt(w.amount)} من ${RESERVE_LABELS[k].box}؟`,
              details: w.note ? <p>الملاحظة: {w.note}</p> : undefined,
              note: "يعود المبلغ إلى القاصة كأنّ السحب لم يقع.",
              onConfirm: () => write.mutate({ method: "DELETE", url: `/api/cash-book/rows/entry/${w.id}` }),
            })}>
            <Trash2 className="w-3 h-3" />
          </button>
          {confirmDeleteDialog}
        </>
      )}
    </li>
  );
}

/**
 * **سحبُ المالك من القاصة** — المبلغُ **وملاحظةٌ اختيارية «أين ذهب المبلغ»** (طلبُ المالك ٢٠٢٦-١٠-١٤: «إضافة كتابة ملاحظة وتكون غالباً بسيطة لمعرفة
 * أين ذهبت الأموال» — §4.dj التكملة). والخادمُ يحفظها منذ ترحيل ١٢٧ (`cash_book_entries.note`)، ويقرؤها كشفُ حركات المساعد.
 */
function WithdrawReserve({ k, branchId, book, day, write, balance }: { k: ReserveKey; branchId: number; book: Book; day: string; write: any; balance: number }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  //  **السحبُ إلى السالب يُسأل عنه** (طلبُ المالك ٢٠٢٦-١٢-٢٠): نافذةٌ لا تمضي إلّا بـ«موافق وفهمت».
  const [warn, setWarn] = useState(false);
  const save = () => write.mutate({ method: "POST", url: "/api/cash-book/rows",
    body: { branchId, book, date: day, kind: RESERVE_WITHDRAW_KIND[k], amount: Number(amount), ...(note.trim() ? { note: note.trim() } : {}) } },
    { onSuccess: () => { setAmount(""); setNote(""); } });
  return (
    <div className="grid gap-2 pt-2 border-t">
      <label className="grid gap-1 text-xs">سحبتُ من القاصة<AmountInput id={`reserve-${k}-withdraw`} value={amount} onChange={setAmount} /></label>
      <label className="grid gap-1 text-xs">أين ذهب المبلغ؟ (اختياري)
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={WITHDRAW_NOTE_HINT[k]} data-testid={`reserve-${k}-withdraw-note`} />
      </label>
      <Button size="sm" variant="outline" className="justify-self-start" disabled={!amount || write.isPending} data-testid={`reserve-${k}-withdraw-save`}
        onClick={() => (Number(amount) > balance ? setWarn(true) : save())}>
        سجّل السحب
      </Button>
      <NegativeReserveConfirm open={warn} boxLabel={RESERVE_LABELS[k].box} balance={balance} amount={Number(amount)} action="السحب"
        onBack={() => setWarn(false)} onConfirm={() => { setWarn(false); save(); }} />
    </div>
  );
}

/** رصيدُ البداية (والهدفُ الشهريّ لقاصة الرواتب والإيجار) — للمالك وحده. */
function ReserveSettingsDialog({ k, box, start, branchId, book, write, open, onClose }: {
  k: ReserveKey; box: ReserveState; start: string; branchId: number; book: Book; write: any; open: boolean; onClose: () => void;
}) {
  const L = RESERVE_LABELS[k];
  const [opening, setOpening] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    if (open) { setOpening(box.opening ? String(box.opening) : ""); setTarget(box.monthlyTarget ? String(box.monthlyTarget) : ""); }
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>{L.box} — دفتر «{CASH_BOOK_LABELS[book]}»</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">تبدأ القاصة يوم {ymdText(start)}. رصيدُ البداية ما كان فيها قبل أوّل يوم — ويُضاف إليه ما عُزل بعده.</p>
          <label className="grid gap-1">رصيد البداية<AmountInput id={`reserve-${k}-opening`} value={opening} onChange={setOpening} /></label>
          {k === "payroll" && (
            <label className="grid gap-1">الهدف الشهريّ (الرواتب والإيجار في الشهر)
              <AmountInput id="reserve-payroll-target" value={target} onChange={setTarget} />
              <span className="text-xs text-muted-foreground">اتركه فارغاً لإزالة الهدف.</span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button data-testid={`reserve-${k}-settings-save`} onClick={() => write.mutate({
            method: "POST", url: "/api/cash-book/reserves",
            body: { branchId, book, reserve: k, openingBalance: Number(opening || 0), ...(k === "payroll" ? { monthlyTarget: target ? Number(target) : null } : {}) },
          }, { onSuccess: onClose })}>حفظ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReceiveRatio({ branchId, book, day, write }: { branchId: number; book: Book; day: string; write: any }) {
  const [amount, setAmount] = useState("");
  return (
    <div className="flex gap-2 items-end pt-2 border-t">
      <label className="grid gap-1 text-xs flex-1">استلمتُ من النسبة<AmountInput id="ratio-receive" value={amount} onChange={setAmount} /></label>
      <Button size="sm" variant="outline" disabled={!amount} data-testid="ratio-receive-save"
        onClick={() => write.mutate({ method: "POST", url: "/api/cash-book/rows", body: { branchId, book, date: day, kind: "ratio_received", amount: Number(amount) } },
          { onSuccess: () => setAmount("") })}>
        سجّل الاستلام
      </Button>
    </div>
  );
}

const dmyOf = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

function EditRowDialog({ row, onClose, write, day, today, openingDate }: {
  row: Row | null; onClose: () => void; write: any; day: string; today: string; openingDate: string | null;
}) {
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(day);
  useEffect(() => { if (row) { setAmount(String(row.amount)); setNote(row.note ?? ""); setDate(day); } }, [row, day]);
  const auto = row?.kind === "dr_ratio" || row?.kind === "hospital_ratio";
  //  المصروفُ يُنقل إلى يومٍ آخر (طلبُ المالك ٢٠٢٦-١٠-١٧) — والنسبُ تُحسب من وارد يومها فلا تُنقل.
  const movable = row?.source === "expense" && row.kind !== "hospital_ratio" && row.kind !== "atabah_ratio";
  const moved = movable && date !== day;
  return (
    <Dialog open={row !== null} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>تعديل السطر</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {auto
            ? <p className="text-sm text-muted-foreground">النسبة تُحسب من وارد اليوم — عدّلها بزرّ «حدّث»، أو احذف السطر.</p>
            : <label className="grid gap-1 text-sm">المبلغ<AmountInput id="cash-edit-amount" value={amount} onChange={setAmount} autoFocus /></label>}
          <label className="grid gap-1 text-sm">الملاحظات<Input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          {movable && (
            <label className="grid gap-1 text-sm">التاريخ
              <Input type="date" value={date} min={openingDate ?? undefined} max={today} data-testid="cash-edit-date"
                onChange={(e) => e.target.value && setDate(e.target.value)} className="w-44" />
              {moved && <span className="text-xs text-amber-700" data-testid="cash-edit-date-hint">
                يُنقل المصروفُ إلى ورقة {dayNameOf(date)} <span dir="ltr">{dmyOf(date)}</span> ويخرج من ورقة هذا اليوم.
              </span>}
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={(!auto && !amount) || !date} data-testid="cash-edit-save" onClick={() => row && write.mutate({
            method: "PATCH", url: `/api/cash-book/rows/${row.source}/${row.id}`,
            body: { ...(auto ? {} : { amount: Number(amount) }), note, ...(moved ? { date } : {}) },
          }, {
            onSuccess: () => {
              onClose();
              if (moved) toast({ title: "نُقل المصروف", description: `تجده في ورقة ${dayNameOf(date)} ${dmyOf(date)}` });
            },
          })}>حفظ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** يفتح ورقةَ الطباعة في نافذةٍ جديدة — ومنها الطابعةُ أو «حفظ كملف PDF». */
function openPrint(q: Record<string, string | number>) {
  const qs = new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString();
  window.open(`/cash-book/print?${qs}`, "_blank");
}

/** شريطُ الطباعة (§4.ca تكملة): ورقةُ اليوم مملوءةً، وشهرٌ كامل للمسؤول، وورقةٌ فارغة لانقطاع الإنترنت — ومتى طُبعت آخرَ مرّة. */
function PrintBar({ sheet, branchId, book, day }: { sheet: Sheet; branchId: number; book: Book; day: string }) {
  const [month, setMonth] = useState(day.slice(0, 7));
  const monthRange = () => {
    const from = `${month}-01`;
    const d = new Date(`${from}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0);
    const end = d.toISOString().slice(0, 10);
    return { from, to: end > sheet.today ? sheet.today : end };
  };
  const at = sheet.lastPrint ? new Date(sheet.lastPrint.at).toLocaleString("en-GB", {
    timeZone: "Asia/Baghdad", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }) : null;
  return (
    <div className="flex flex-wrap items-center gap-2 border rounded-md px-3 py-2 bg-slate-50 text-sm" data-testid="cash-print-bar">
      <Button size="sm" className="h-8" onClick={() => openPrint({ branchId, book, from: day, to: day })} data-testid="cash-print-day">
        <Printer className="w-4 h-4 me-1" />طباعة ورقة اليوم
      </Button>
      {sheet.isAdmin && (
        <span className="flex items-center gap-1">
          <Input type="month" value={month} max={sheet.today.slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-8 w-36" />
          <Button size="sm" variant="outline" className="h-8" onClick={() => openPrint({ branchId, book, ...monthRange() })} data-testid="cash-print-month">
            طباعة الشهر كاملاً
          </Button>
        </span>
      )}
      <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" onClick={() => openPrint({ blank: 1, branchId, book })} data-testid="cash-print-blank"
        title="لانقطاع الإنترنت فقط — وما يُكتب عليها يُدخَل في التطبيق حين يعود">
        ورقة فارغة
      </Button>
      <span className="ms-auto text-xs text-muted-foreground" data-testid="cash-print-stamp">
        {at ? `آخر طباعة: ${at}${sheet.lastPrint?.by ? ` — ${sheet.lastPrint.by}` : ""}` : "لم تُطبع هذه الورقة بعد"}
      </span>
      {sheet.changedAfterPrint && (
        <Badge className="bg-amber-100 text-amber-900 border border-amber-400 hover:bg-amber-100" data-testid="cash-changed-after-print">
          عُدّلت بعد الطباعة — اطبعها من جديد
        </Badge>
      )}
    </div>
  );
}

/** وسمُ دفعة الكي كارت في الدفتر (§4.je) — ظاهرٌ بجانب الملاحظة وبلون خانة مبلغها. */
function QiCardBadge({ label, testid }: { label: string; testid?: string }) {
  return (
    <Badge className="ms-2 gap-1 bg-violet-600 hover:bg-violet-600 text-white text-[11px]" data-testid={testid}>
      <CreditCard className="w-3 h-3" />كي كارت — {label}
    </Badge>
  );
}

/** تحت المجموع: ما في الدرج نقداً، وما وصل على كلّ بطاقة (قرارُ المالك: يبقى وارداً والنقدُ منفصل). */
function QiSplitRow({ split }: { split: { cash: number; qi: number; byCard: { label: string; amount: number }[] } }) {
  return (
    <tr className="bg-violet-50 text-sm" data-testid="cash-qi-split">
      <td colSpan={5} className="border px-2 py-1.5">
        <span className="font-semibold">منه نقد في الدرج: </span>
        <span dir="ltr" className="font-mono" data-testid="cash-split-cash">{fmt(split.cash)}</span>
        <span className="mx-3 text-slate-400">|</span>
        <span className="font-semibold text-violet-800">منه كي كارت: </span>
        <span dir="ltr" className="font-mono text-violet-800" data-testid="cash-split-qi">{fmt(split.qi)}</span>
        {split.byCard.length > 0 && (
          <span className="text-violet-800"> ({split.byCard.map((c) => `${c.label}: ${fmt(c.amount)}`).join("، ")})</span>
        )}
      </td>
    </tr>
  );
}
