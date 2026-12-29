import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Banknote, Eye, EyeOff, Radio, Smartphone } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { PRIVACY_MASK } from "@/lib/privacy_mask";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatNumber } from "@shared/digits";
import { liveIncomeServiceText, partialPaymentText, staffText, type LiveIncomeDetail, type LiveIncomeDetailRow } from "@shared/live_income_detail";

interface BranchRow {
  id: number;
  name: string;
  /** ما دخل وحده — الاسترجاعُ لا يُخصم منه. */
  today: number;
  refunded: number;
}

interface LiveRevenue {
  date: string;
  asOf: string;
  branches: BranchRow[];
  total: number;
  refundedTotal: number;
  /** لوحُ العلاج الطبيعي بلا فروع: فروعُ الحساب ليُقال السبب (§4.hw التكملة). */
  accountBranches?: { id: number; name: string }[];
}

/**
 * The owner's live takings board — today's cash, per centre, as it arrives.
 *
 * Counts ONLY `payments`: money a patient actually handed over. Not costs, not
 * invoices raised, not what is owed. The day is bounded exactly as the daily
 * report bounds it (Baghdad midnight). Money refunded to patients is NOT deducted
 * here: it is shown apart, in red (owner's request 2026-12-22) — the cash book
 * and the reports carry the net.
 *
 * Admin only — the server refuses anyone else, this merely keeps it off screen.
 */
function useCountUp(target: number, duration = 600) {
  const [shown, setShown] = useState(target);
  const fromRef = useRef(target);
  const rafRef = useRef<number>();

  useEffect(() => {
    const from = fromRef.current;
    if (from === target) return;
    const startedAt = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - startedAt) / duration);
      // Ease-out: the number sprints then settles, so a jump reads as an event.
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(Math.round(from + (target - from) * eased));
      if (t < 1) rafRef.current = requestAnimationFrame(step);
      else fromRef.current = target;
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      fromRef.current = target;
    };
  }, [target, duration]);

  return shown;
}

function Amount({ value, className, hidden }: { value: number; className?: string; hidden?: boolean }) {
  const shown = useCountUp(value);
  return <span className={className}>{hidden ? PRIVACY_MASK : shown.toLocaleString("en-US")}</span>;
}

/**
 * و**عينُ الخصوصية** بجانب العنوان (طلبُ المالك ٢٠٢٦-١٠-١٠): تُخفي أرقامَ اللوحة كلِّها برموزٍ كما في البنوك — حالُها من لوحة التحكم
 * (`useDashboardPrivacy`) فتُخفي هذه البطاقاتِ وبقيّةَ اللوحة معاً.
 */
/**
 * **«على شاشة القفل»** (طلبُ المالك ٢٠٢٦-١٢-٠٢ — §4.hu): زرٌّ يشغّل لصاحبه إشعاراً واحداً على هاتفه يحلّ محلَّ سابقه بعد كلّ دفعة، فيه الفروعُ
 * كلُّها بهذا الترتيب ومجموعُها. والتشغيلُ يرسل الأرقامَ الآن؛ وبلا جهازٍ مفعَّلٍ لإشعارات الهاتف يقول أين تُفعَّل.
 */
function LockScreenToggle() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data } = useQuery<{ enabled: boolean }>({ queryKey: ["/api/live-income-push"], retry: false });
  const save = useMutation({
    mutationFn: async (enabled: boolean) => {
      const res = await fetch("/api/live-income-push", {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
      });
      const body = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(body?.message || "تعذّر الحفظ");
      return body as { enabled: boolean; sent: number };
    },
    onSuccess: (r) => {
      qc.setQueryData(["/api/live-income-push"], { enabled: r.enabled });
      if (!r.enabled) { toast({ title: "أُطفئ «الوارد المباشر» على شاشة القفل" }); return; }
      toast(r.sent > 0
        ? { title: "شُغّل على شاشة القفل", description: "أُرسلت الأرقامُ الآن إلى أجهزتك المفعَّلة لإشعارات الهاتف، وتتحدّث بعد كلّ دفعة في أيّ فرع" }
        : { title: "شُغّل — لكن لم يصل الإشعارُ أيَّ جهاز", description: "إن لم تفعّل إشعاراتِ الهاتف على آيفونك: افتح التطبيق من أيقونته على الشاشة الرئيسية، ثمّ الجرس ⟵ «فعّل على هذا الجهاز» — فتصله الأرقامُ في الحال" });
    },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  if (!data) return null;
  const on = data.enabled === true;
  return (
    <button type="button" onClick={() => save.mutate(!on)} disabled={save.isPending} aria-pressed={on}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 h-8 text-xs font-medium transition-colors ${on
        ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}
      title="يظهر على شاشة قفل هاتفك ويتحدّث بعد كلّ دفعة"
      data-testid="button-live-income-lockscreen">
      <Smartphone className="w-4 h-4" />
      {on ? "على شاشة القفل: مشغَّل" : "على شاشة القفل"}
    </button>
  );
}

/** سطرٌ واحد في التفصيل — واردٌ أو استرجاع. */
function DetailRow({ r, hidden }: { r: LiveIncomeDetailRow; hidden: boolean }) {
  return (
    <li className="flex items-start gap-3 px-3 py-2.5" data-testid={`live-revenue-detail-row-${r.id}`}>
      <span className="shrink-0 w-16 text-xs text-slate-500 tabular-nums pt-0.5" dir="rtl">{r.time}</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-medium text-slate-800 break-words">
          {hidden
            ? <span data-testid="detail-patient-masked">{PRIVACY_MASK}</span>
            : <Link href={`/patients/${r.patientId}`} className="text-primary hover:underline" data-testid={`detail-patient-${r.id}`}>
                {r.patientName}{r.patientCode ? <span className="text-xs text-slate-500 font-normal"> · <span dir="ltr">{r.patientCode}</span></span> : null}
              </Link>}
        </p>
        <p className="text-xs text-slate-600 break-words">{liveIncomeServiceText(r)}</p>
        {r.partial && (
          <p className="text-xs font-bold text-red-700 break-words" data-testid={`detail-partial-${r.id}`}>{partialPaymentText(r.partial, hidden ? PRIVACY_MASK : undefined)}</p>
        )}
        <p className="text-xs text-slate-500">سجّله: {staffText(r.staff)}</p>
      </div>
      <span className={`shrink-0 text-sm font-bold tabular-nums ${!hidden && r.amount < 0 ? "text-red-700" : "text-slate-800"}`} dir="ltr">
        {hidden ? PRIVACY_MASK : `${r.amount < 0 ? "−" : ""}${formatNumber(Math.abs(r.amount))}`}
      </span>
    </li>
  );
}

/**
 * **تفصيلُ الفرع** (§4.ic — طلبُ المالك ٢٠٢٦-١٢-٠٣): «إذا ضغطتُ على الفرع يظهر تفصيلُ كلّ مبلغ — بأيّ ساعةٍ دخل، ومن أيّ خدمة، ومن أيّ مريض، ومن أيّ موظّف».
 * من نقطة اللوح نفسِه (`…/:branchId/details`) فمجموعُ الوارد رقمُ البطاقة والاسترجاعُ معزولٌ تحته بالأحمر، ويتحدّث كاللوح ما دامت النافذةُ مفتوحة، والأحدثُ أوّلاً.
 * **والعينُ تُخفي المبالغَ وأسماءَ المرضى ورموزَهم هنا أيضاً** (§4.df).
 */
function BranchDetailDialog({ endpoint, branch, hidden, onClose }: { endpoint: string; branch: BranchRow | null; hidden: boolean; onClose: () => void }) {
  const url = branch ? `${endpoint}/${branch.id}/details` : null;
  const { data, isError, isLoading } = useQuery<LiveIncomeDetail>({
    queryKey: [url],
    queryFn: async () => {
      const res = await fetch(url!, { credentials: "include" });
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    },
    enabled: Boolean(url),
    //  ثلاثُ ثوانٍ هنا وحدها (§4.if): هذه النافذةُ نفسُها (`role="dialog"`) تؤجّل الإشارةَ الحيّة ما دامت مفتوحة، فالاستطلاعُ طريقُ تحديثها الوحيد — ولا يعمل إلّا وهي مفتوحةٌ ظاهرة.
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: false,
  });
  const money = (n: number) => (hidden ? PRIVACY_MASK : formatNumber(n));
  const income = (data?.rows ?? []).filter((r) => r.amount > 0);
  const refunds = (data?.rows ?? []).filter((r) => r.amount < 0);
  return (
    <Dialog open={Boolean(branch)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl" dir="rtl" data-testid="live-revenue-detail">
        <DialogHeader className="text-right sm:text-right">
          <DialogTitle className="pr-10 leading-snug">تفصيل الوارد اليوم — {branch?.name}</DialogTitle>
          <DialogDescription className="pr-10 sm:pr-0">
            كلُّ مبلغٍ دخل اليوم بساعته وخدمته ومريضه ومَن سجّله — الأحدثُ أوّلاً{data ? ` · ${data.date}` : ""}
          </DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>}
        {isError && <p className="text-sm text-red-700" data-testid="live-revenue-detail-error">تعذّرت قراءةُ التفصيل — يُعاد المحاولة تلقائياً.</p>}
        {data && (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3" data-testid="live-revenue-detail-total">
              <span className="text-sm text-emerald-900/80">{income.length ? `عدد المبالغ: ${formatNumber(income.length)}` : "لا مبالغ اليوم بعد"}</span>
              <span className="text-xl font-bold text-emerald-800 tabular-nums">{money(data.total)} <span className="text-sm font-normal">د.ع</span></span>
            </div>
            {income.length > 0 && (
              <ul className="divide-y rounded-xl border" data-testid="live-revenue-detail-rows">
                {income.map((r) => <DetailRow key={r.id} r={r} hidden={hidden} />)}
              </ul>
            )}
            {refunds.length > 0 && (
              <div className="rounded-xl border border-red-200 overflow-hidden" data-testid="live-revenue-detail-refunds">
                <div className="flex items-center justify-between bg-red-50 border-b border-red-200 px-4 py-3">
                  <span className="text-sm text-red-900/80">مسترجع للمرضى: {formatNumber(refunds.length)}</span>
                  <span className="text-xl font-bold text-red-700 tabular-nums" data-testid="live-revenue-detail-refunded">{money(data.refunded)} <span className="text-sm font-normal">د.ع</span></span>
                </div>
                <ul className="divide-y">
                  {refunds.map((r) => <DetailRow key={r.id} r={r} hidden={hidden} />)}
                </ul>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PhysioBoardNotice({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-1" data-testid={testId}>
      <h3 className="font-bold text-slate-800 flex items-center gap-2">
        <Radio className="w-5 h-5 text-amber-600" />
        العلاج الطبيعي — الوارد المباشر اليوم
      </h3>
      <p className="text-sm text-slate-700 leading-relaxed">{children}</p>
    </div>
  );
}

/**
 * `variant="physio"` (§4.hw — طلبُ المالك لسليم): **العلاجُ الطبيعيّ وحده** لمن أشعل له المالكُ «الوارد المباشر للعلاج الطبيعي» — ما قُبض اليوم على حالات
 * العلاج الطبيعي في فروعه التي فيها علاجٌ طبيعيّ (`/api/dashboard/live-physio-revenue`)، بلا زرّ شاشة القفل (للمسؤول وحده).
 */
export function LiveRevenueBoard({ privacy, variant = "all" }: { privacy?: { hidden: boolean; toggle: () => void }; variant?: "all" | "physio" }) {
  const hidden = privacy?.hidden === true;
  const physio = variant === "physio";
  const [openBranch, setOpenBranch] = useState<BranchRow | null>(null);
  const endpoint = physio ? "/api/dashboard/live-physio-revenue" : "/api/dashboard/live-revenue";
  // Three seconds: fast enough that a payment lands while the patient is still
  // at the desk, cheap enough that it is one grouped SUM per tick.
  const { data, isError, error } = useQuery<LiveRevenue>({
    queryKey: [endpoint],
    queryFn: async () => {
      const res = await fetch(endpoint, { credentials: "include" });
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    },
    //  الوارد يتحدّث بإشارة كلّ كتابة (§4.cy) في الحال، وهذا شبكةُ أمانٍ كلَّ ٣٠ ثانية لا استطلاعٌ كلَّ ٣ ثوانٍ (فحصُ البطء، §4.if).
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: false,
  });

  //  **لوحُ العلاج الطبيعي لا يختفي صامتاً** (واقعةُ سليم ٢٠٢٦-١٢-٠٢): المفتاحُ مشغَّلٌ فاللوحُ يقول لماذا لا أرقام — المسؤولُ يرى الوارد كلَّه فيبقى كما كان.
  if (physio && isError) {
    const forbidden = (error as Error | null)?.message === "403";
    return (
      <PhysioBoardNotice testId="live-physio-revenue-error">
        {forbidden
          ? "«الوارد المباشر للعلاج الطبيعي» غيرُ مشغَّلٍ لحسابك بعد — أعد تحميل الصفحة، وإن بقي فاطلب من المسؤول تشغيلَه من «المستخدمين»."
          : "تعذّرت قراءةُ الوارد المباشر للعلاج الطبيعي — يُعاد المحاولة تلقائياً."}
      </PhysioBoardNotice>
    );
  }
  if (isError || !data) return null;
  if (physio && data.branches.length === 0) {
    const names = (data.accountBranches ?? []).map((b) => b.name);
    return (
      <PhysioBoardNotice testId="live-physio-revenue-empty">
        لا فرعَ في حسابك فيه علاجٌ طبيعيّ مفعَّل، فلا وارد يُعرض.
        {names.length ? ` فروعُ حسابك: ${names.join("، ")}.` : " وحسابُك بلا فروع."}
        {" "}يضيف المسؤولُ فرعَ العلاج الطبيعيّ إلى حسابك من «المستخدمين»، أو يفعّل أجهزةَ الفرع من مكتبة البروتوكولات.
      </PhysioBoardNotice>
    );
  }

  return (
    <div className="space-y-3" data-testid={physio ? "live-physio-revenue-board" : "live-revenue-board"}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="relative flex h-2.5 w-2.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
        </span>
        <h3 className="font-bold text-lg text-slate-800 flex items-center gap-2">
          <Radio className="w-5 h-5 text-emerald-600" />
          {physio && "العلاج الطبيعي — "}
          الوارد المباشر اليوم
        </h3>
        {privacy && (
          <button type="button" onClick={privacy.toggle} aria-pressed={hidden}
            aria-label={hidden ? "إظهار الأرقام" : "إخفاء الأرقام"} title={hidden ? "إظهار الأرقام" : "إخفاء الأرقام"}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors"
            data-testid="button-privacy-mask">
            {hidden ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
          </button>
        )}
        <span className="text-xs text-muted-foreground">
          {physio ? "ما قُبض على حالات العلاج الطبيعي وحدها — يتحدّث لحظياً" : "المبالغ المستلمة فعلياً — تتحدّث لحظياً"}
        </span>
        {!physio && <span className="ms-auto"><LockScreenToggle /></span>}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {data.branches.map((b) => (
          <Card
            key={b.id}
            role="button"
            tabIndex={0}
            onClick={() => setOpenBranch(b)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpenBranch(b); } }}
            aria-label={`تفصيل الوارد — ${b.name}`}
            title="اضغط لتفصيل كلّ مبلغ"
            className="p-4 rounded-2xl border-border/60 shadow-sm bg-white cursor-pointer hover:border-emerald-300 hover:shadow-md transition"
            data-testid={`live-revenue-branch-${b.id}`}
          >
            <p className="text-sm text-muted-foreground mb-1 truncate" title={b.name}>{b.name}</p>
            <p className="text-2xl font-bold text-slate-800 tabular-nums">
              <Amount value={b.today} hidden={hidden} />
              <span className="text-sm font-normal text-muted-foreground mr-1">د.ع</span>
            </p>
            {b.refunded > 0 && (
              <p className="mt-1 text-sm font-medium text-red-700 tabular-nums" data-testid={`live-revenue-refunded-${b.id}`}>
                مسترجع: <Amount value={b.refunded} hidden={hidden} /> د.ع
              </p>
            )}
          </Card>
        ))}
      </div>

      <BranchDetailDialog endpoint={endpoint} branch={openBranch} hidden={hidden} onClose={() => setOpenBranch(null)} />

      {/* The fifth counter: the sum of the cards above, added on the client from
          those very numbers so it can never contradict them. */}
      <Card
        className="p-5 rounded-2xl border-emerald-200 bg-gradient-to-l from-emerald-50 to-teal-50 shadow-sm"
        data-testid="live-revenue-total"
      >
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center">
              <Banknote className="w-5 h-5 text-emerald-700" />
            </div>
            <div>
              <p className="text-sm text-emerald-900/70">{physio ? "مجموع العلاج الطبيعي اليوم" : "مجموع كل الفروع اليوم"}</p>
              <p className="text-xs text-emerald-900/50">{data.date}</p>
            </div>
          </div>
          <div>
            <p className="text-3xl md:text-4xl font-extrabold text-emerald-800 tabular-nums">
              <Amount value={data.total} hidden={hidden} />
              <span className="text-base font-normal mr-1">د.ع</span>
            </p>
            {data.refundedTotal > 0 && (
              <p className="mt-1 text-base font-bold text-red-700 tabular-nums" data-testid="live-revenue-refunded-total">
                مسترجع: <Amount value={data.refundedTotal} hidden={hidden} /> د.ع
              </p>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
