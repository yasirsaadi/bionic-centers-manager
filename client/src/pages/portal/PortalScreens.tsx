// **شاشاتُ صفحة المريض** (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ١٢): الرئيسيةُ والمواعيدُ والسجلُّ والتمارينُ والإشعارات.
// ما يُعرض هو ما يرسله الخادمُ وحده (`server/patient_portal/view.ts`): البطاقةُ التي اعتمدها المالك، والجلساتُ المدفوعة والمهداة منفصلتين،
// والمواعيدُ، وتمارينُ البيت للمرحلة الحالية — ولا شيءَ من المعاينة ولا أسماءُ موظّفين ولا خصومات.
import { CalendarDays, CalendarClock, Check, Clock, MapPin, Wallet, Wrench, HeartPulse, Activity, Gift, CreditCard, Dumbbell, Building2, Bell, AlertTriangle } from "lucide-react";
import type { PatientCard } from "@shared/patient_card";
import { CENTER_CLOSING } from "@shared/patient_card";
import type { PortalAppointment, PortalExercise, PortalInboxItem, PortalMe, PortalPhysio } from "./portal_api";
import { BranchPhones } from "./PortalLogin";

const AR_MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
export const arDate = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return y && m && d ? `${d} ${AR_MONTHS[m - 1]} ${y}` : ymd;
};
const arTime = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hm;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "ص" : "م"}`;
};
const money = (n: number) => `${Math.abs(Math.round(n)).toLocaleString("en-US")} د.ع`;
const DEPT_ICON = { prosthetic: Wrench, medical_support: HeartPulse, physiotherapy: Activity } as const;

export const panel = "rounded-3xl bg-white border border-slate-100 shadow-sm";
const SectionTitle = ({ children, icon: Icon }: { children: React.ReactNode; icon?: any }) => (
  <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">{Icon && <Icon className="w-5 h-5 text-teal-700" />}{children}</h2>
);

// ══ الموعد ═════════════════════════════════════════════════════════════════════════════════════════════
const STATUS_TONE: Record<string, string> = {
  scheduled: "bg-teal-50 text-teal-800 border-teal-200",
  attended: "bg-emerald-50 text-emerald-800 border-emerald-200",
  missed: "bg-amber-50 text-amber-800 border-amber-200",
  cancelled: "bg-slate-100 text-slate-600 border-slate-200",
};
export function AppointmentRow({ a, showStatus = true }: { a: PortalAppointment; showStatus?: boolean }) {
  return (
    <div className="flex gap-3 rounded-2xl border border-slate-100 bg-slate-50/60 p-3" data-testid={`portal-appt-${a.id}`}>
      <div className="w-14 shrink-0 rounded-xl bg-white border border-slate-200 text-center py-1.5">
        <div className="text-[11px] text-slate-500">{a.weekday}</div>
        <div className="text-lg font-extrabold text-slate-900 leading-tight" dir="ltr">{a.dm}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className={`font-bold ${a.status === "cancelled" ? "text-slate-500 line-through" : "text-slate-900"}`}>{a.title}</div>
          {showStatus && <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[a.status] ?? STATUS_TONE.cancelled}`}>{a.statusLabel}</span>}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{a.time}</span>
          {a.branchName && <span className="inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{a.branchName}</span>}
          {a.departmentLabel && <span>قسم {a.departmentLabel}</span>}
        </div>
        {a.patientNote && <div className="mt-1.5 text-sm text-slate-700 leading-6 rounded-lg bg-white border border-slate-100 px-2 py-1">{a.patientNote}</div>}
      </div>
    </div>
  );
}

function NextAppointment({ a, onAll }: { a: PortalAppointment | undefined; onAll: () => void }) {
  if (!a) {
    return (
      <section className={`${panel} p-4 flex items-center gap-3`} data-testid="portal-next-appt-none">
        <CalendarDays className="w-6 h-6 text-slate-400" />
        <span className="text-sm text-slate-600">لا موعد محدّد الآن — سيصلك إشعار حين يحدّد الفرع موعدك.</span>
      </section>
    );
  }
  return (
    <section className="rounded-3xl bg-gradient-to-l from-teal-700 to-teal-600 text-white p-4 shadow-lg shadow-teal-700/20" data-testid="portal-next-appt">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-teal-50 flex items-center gap-1.5"><CalendarClock className="w-4 h-4" />موعدك القادم</span>
        <button onClick={onAll} className="text-xs font-semibold text-white/90 underline underline-offset-2">كلّ المواعيد</button>
      </div>
      <div className="mt-2 text-xl font-extrabold">{a.title}</div>
      <div className="mt-1 text-base font-semibold">{a.weekday} <span dir="ltr">{a.dm}</span> — الساعة {a.time}</div>
      <div className="mt-1 text-sm text-teal-50 flex flex-wrap gap-x-3">
        {a.branchName && <span className="inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{a.branchName}</span>}
        {a.departmentLabel && <span>قسم {a.departmentLabel}</span>}
      </div>
      {a.patientNote && <div className="mt-2 rounded-xl bg-white/15 px-3 py-2 text-sm leading-6">{a.patientNote}</div>}
    </section>
  );
}

// ══ جلساتُ العلاج الطبيعي: المدفوعُ والمهدى ═════════════════════════════════════════════════════════════
export function PhysioBlock({ physio }: { physio: PortalPhysio }) {
  const t = physio.totals;
  const hasGift = t.gifted > 0;
  //  مَن جلساتُه كلُّها هدية لا يرى «الباقي من المدفوعة 0 — حضرتَ 0 من 0» كأنه دفع شيئاً.
  const hasPaid = t.paid > 0 || !hasGift;
  return (
    <section className={`${panel} p-4 space-y-3`} data-testid="portal-physio">
      <SectionTitle icon={Activity}>جلسات العلاج الطبيعي</SectionTitle>
      {physio.lines.paid && (
        <div className="flex items-center gap-2.5 rounded-2xl bg-sky-50 border border-sky-100 px-3 py-2.5 text-sky-900" data-testid="portal-physio-paid-line">
          <CreditCard className="w-5 h-5 shrink-0" /><span className="font-semibold">{physio.lines.paid}</span>
        </div>
      )}
      {physio.lines.gift && (
        <div className="flex items-center gap-2.5 rounded-2xl bg-rose-50 border border-rose-100 px-3 py-2.5 text-rose-900" data-testid="portal-physio-gift-line">
          <Gift className="w-5 h-5 shrink-0" /><span className="font-semibold leading-6">{physio.lines.gift}</span>
        </div>
      )}
      <div className={`grid gap-2 ${hasGift && hasPaid ? "grid-cols-2" : "grid-cols-1"}`}>
        {hasPaid && (
          <div className="rounded-2xl border border-slate-100 p-3 text-center" data-testid="portal-physio-paid-remaining">
            <div className="text-xs text-slate-500">الباقي من المدفوعة</div>
            <div className="mt-1 text-3xl font-extrabold text-slate-900">{t.paidRemaining}</div>
            <div className="text-[11px] text-slate-500 mt-0.5">حضرتَ {t.paidDone} من {t.paid}</div>
          </div>
        )}
        {hasGift && (
          <div className="rounded-2xl border border-rose-100 bg-rose-50/40 p-3 text-center" data-testid="portal-physio-gift-remaining">
            <div className="text-xs text-rose-700">الباقي من المهداة</div>
            <div className="mt-1 text-3xl font-extrabold text-rose-700">{t.giftRemaining}</div>
            <div className="text-[11px] text-rose-700/80 mt-0.5">حضرتَ {t.giftDone} من {t.gifted}</div>
          </div>
        )}
      </div>
      {hasGift && hasPaid && <p className="text-xs text-slate-500 leading-5">تُحسب جلساتك المدفوعة أوّلاً، ثمّ الجلسات المهداة.</p>}
      {physio.byType.length > 1 && (
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100 text-sm">
          {physio.byType.map((r) => (
            <li key={r.treatmentType} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="font-medium text-slate-800">{r.treatmentType}</span>
              <span className="text-slate-600 text-xs">باقٍ {r.paidRemaining}{r.gifted > 0 ? ` + ${r.giftRemaining} مهداة` : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ══ مراحلُ الجهاز ══════════════════════════════════════════════════════════════════════════════════════
function OrderStages({ o }: { o: PatientCard["orders"][number] }) {
  return (
    <section className={`${panel} p-4`} data-testid={`portal-order-${o.id}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-bold text-slate-900">{o.kindLabel} — {o.serviceLabel}</h2>
        {o.delivered && <span className="rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs px-2.5 py-0.5">مكتمل</span>}
      </div>
      <div className="mt-0.5 text-xs text-slate-500">تاريخ فتح الأمر: {arDate(o.openedAt)}</div>
      <ol className="mt-4 grid" style={{ gridTemplateColumns: `repeat(${o.stages.length}, minmax(0, 1fr))` }}>
        {o.stages.map((s, i) => (
          <li key={s.key} className="relative flex flex-col items-center text-center px-0.5">
            {i > 0 && <span className={`absolute top-[14px] left-1/2 w-full h-0.5 ${s.state === "todo" ? "bg-slate-200" : "bg-teal-500"}`} aria-hidden />}
            <span className={`relative z-10 w-7 h-7 rounded-full grid place-items-center text-[11px] font-bold border-2 ${
              s.state === "done" ? "bg-teal-600 text-white border-teal-600"
              : s.state === "current" ? "bg-white text-teal-700 border-teal-600 ring-4 ring-teal-100"
              : "bg-white text-slate-400 border-slate-200"}`}>
              {s.state === "done" ? <Check className="w-3.5 h-3.5" /> : i + 1}
            </span>
            <span className={`mt-1.5 text-[10px] leading-tight ${s.state === "todo" ? "text-slate-400" : "text-slate-800"} ${s.state === "current" ? "font-bold text-teal-800" : ""}`}>{s.label}</span>
          </li>
        ))}
      </ol>
      {o.expectedDeliveryDate && (
        <div className="mt-3 text-sm text-slate-700 flex items-center gap-2 rounded-xl bg-teal-50/60 px-3 py-2">
          <CalendarDays className="w-4 h-4 text-teal-700" /> موعد التسليم المتوقّع: <b>{arDate(o.expectedDeliveryDate)}</b>
        </div>
      )}
    </section>
  );
}

// ══ الرئيسية ═══════════════════════════════════════════════════════════════════════════════════════════
export function HomeScreen({ me, onGo }: { me: PortalMe; onGo: (tab: "appointments" | "exercises") => void }) {
  const { card, physio, appointments, exercises } = me.selected;
  return (
    <div className="space-y-3" data-testid="portal-home">
      <NextAppointment a={appointments.upcoming[0]} onAll={() => onGo("appointments")} />

      <section className={`${panel} p-4 flex items-center justify-between`}>
        <div className="flex items-center gap-2 text-slate-700"><Wallet className="w-5 h-5 text-teal-700" /> المتبقّي عليك</div>
        <div className={`text-2xl font-extrabold ${card.remaining > 0 ? "text-slate-900" : "text-emerald-700"}`} data-testid="portal-remaining">
          {card.remaining > 0 ? money(card.remaining) : "لا شيء"}
        </div>
      </section>

      {card.departments.length > 0 && (
        <section className={`${panel} p-4 space-y-2.5`}>
          <SectionTitle>خدماتك</SectionTitle>
          {card.departments.map((d) => {
            const Icon = DEPT_ICON[d.key];
            return (
              <div key={d.key} className="flex items-start gap-3 rounded-2xl bg-slate-50 p-3" data-testid={`portal-dept-${d.key}`}>
                <span className="w-9 h-9 rounded-xl bg-teal-100 text-teal-700 grid place-items-center shrink-0"><Icon className="w-5 h-5" /></span>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">{d.label}</div>
                  {d.detail && <div className="text-sm text-slate-600">{d.detail}</div>}
                  {d.status && <div className="mt-1 inline-block rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs px-2.5 py-0.5">{d.status}</div>}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {card.orders.map((o) => <OrderStages key={o.id} o={o} />)}

      {physio && <PhysioBlock physio={physio} />}

      {exercises && exercises.exercises.length > 0 && (
        <button onClick={() => onGo("exercises")} className={`${panel} w-full p-4 flex items-center gap-3 text-start`} data-testid="portal-home-exercises">
          <span className="w-10 h-10 rounded-xl bg-violet-100 text-violet-700 grid place-items-center shrink-0"><Dumbbell className="w-5 h-5" /></span>
          <span className="flex-1 min-w-0">
            <span className="block font-bold text-slate-900">تمارينك في البيت</span>
            <span className="block text-sm text-slate-600">عدد التمارين: {exercises.exercises.length}{exercises.phaseName ? ` — ${exercises.phaseName}` : ""}</span>
          </span>
        </button>
      )}

      <section className={`${panel} p-4`}>
        <SectionTitle icon={Building2}>أرقام الفروع</SectionTitle>
        <div className="mt-2"><BranchPhones compact /></div>
        <p className="mt-3 text-center text-sm text-teal-800 font-semibold">{CENTER_CLOSING}</p>
      </section>
    </div>
  );
}

// ══ المواعيد ═══════════════════════════════════════════════════════════════════════════════════════════
export function AppointmentsScreen({ me }: { me: PortalMe }) {
  const { upcoming, past } = me.selected.appointments;
  return (
    <div className="space-y-3" data-testid="portal-appointments">
      <section className={`${panel} p-4 space-y-2.5`}>
        <SectionTitle icon={CalendarClock}>المواعيد القادمة</SectionTitle>
        {upcoming.length === 0 ? <p className="text-sm text-slate-500">لا مواعيد قادمة.</p>
          : upcoming.map((a) => <AppointmentRow key={a.id} a={a} showStatus={false} />)}
      </section>
      {past.length > 0 && (
        <section className={`${panel} p-4 space-y-2.5`}>
          <SectionTitle icon={CalendarDays}>مواعيد سابقة</SectionTitle>
          {past.map((a) => <AppointmentRow key={a.id} a={a} />)}
        </section>
      )}
    </div>
  );
}

// ══ السجلّ ═════════════════════════════════════════════════════════════════════════════════════════════
export function HistoryScreen({ card }: { card: PatientCard }) {
  return (
    <section className={`${panel} p-4`} data-testid="portal-history">
      <SectionTitle>سجلّ زياراتك</SectionTitle>
      {card.registeredAt && <p className="mt-1 text-xs text-slate-500">تاريخ تسجيلك: {arDate(card.registeredAt)}</p>}
      {card.days.length === 0 ? <p className="mt-3 text-sm text-slate-500">لا زيارات مسجّلة بعد.</p> : (
        <ol className="mt-4 relative border-r-2 border-teal-100 pr-4 space-y-4">
          {card.days.map((d) => (
            <li key={d.date} className="relative">
              <span className="absolute -right-[23px] top-1 w-3 h-3 rounded-full bg-teal-600 ring-4 ring-teal-100" aria-hidden />
              <div className="text-xs font-semibold text-slate-500 mb-1.5">{arDate(d.date)}</div>
              <div className="space-y-1.5">
                {d.entries.map((e, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 break-words">{e.label}</div>
                      <div className="text-slate-500 text-xs mt-0.5">
                        {e.time && <span>الساعة {arTime(e.time)}</span>}{e.time && e.branch && " · "}{e.branch}
                      </div>
                    </div>
                    {e.amount !== null && (
                      <span className={`font-bold shrink-0 text-sm ${e.amount < 0 ? "text-rose-700" : "text-emerald-700"}`}>{money(e.amount)}</span>
                    )}
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ══ التمارين ═══════════════════════════════════════════════════════════════════════════════════════════
function ExerciseCard({ e, n }: { e: PortalExercise; n: number }) {
  return (
    <article className={`${panel} overflow-hidden`} data-testid={`portal-exercise-${e.id}`}>
      {e.images[0] && <img src={e.images[0].url} alt={e.images[0].caption ?? e.name} loading="lazy" className="w-full max-h-64 object-contain bg-slate-50" />}
      <div className="p-4">
        <div className="flex items-start gap-2">
          <span className="w-7 h-7 shrink-0 rounded-full bg-violet-100 text-violet-700 grid place-items-center text-sm font-bold">{n}</span>
          <h3 className="font-bold text-slate-900 leading-7">{e.name}</h3>
        </div>
        {e.dose && <div className="mt-2 rounded-xl bg-violet-50 border border-violet-100 px-3 py-2 text-violet-900 font-bold text-base">{e.dose}</div>}
        {e.steps.length > 0 && (
          <ol className="mt-3 space-y-1.5 text-sm leading-6 text-slate-700 list-decimal pr-5">
            {e.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
        )}
        {e.stopIf && (
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 border border-red-100 px-3 py-2 text-sm text-red-800 leading-6">
            <AlertTriangle className="w-4 h-4 mt-1 shrink-0" /><span><b>توقّف إذا:</b> {e.stopIf}</span>
          </div>
        )}
        {e.images.length > 1 && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {e.images.slice(1).map((im) => <img key={im.url} src={im.url} alt={im.caption ?? e.name} loading="lazy" className="w-full h-32 object-contain rounded-xl bg-slate-50" />)}
          </div>
        )}
      </div>
    </article>
  );
}
export function ExercisesScreen({ me }: { me: PortalMe }) {
  const ex = me.selected.exercises;
  if (!ex || ex.exercises.length === 0) {
    return <section className={`${panel} p-6 text-center text-sm text-slate-500`} data-testid="portal-exercises-none">لا تمارين منزلية في خطّتك الآن — يضيفها أخصائيّك حين تبدأ الخطّة.</section>;
  }
  return (
    <div className="space-y-3" data-testid="portal-exercises">
      <section className={`${panel} p-4`}>
        <SectionTitle icon={Dumbbell}>تمارينك في البيت</SectionTitle>
        {ex.phaseName && <p className="mt-1 text-sm text-slate-600">المرحلة الحالية: {ex.phaseName}</p>}
      </section>
      {ex.exercises.map((e, i) => <ExerciseCard key={e.id} e={e} n={i + 1} />)}
    </div>
  );
}

// ══ الإشعارات ══════════════════════════════════════════════════════════════════════════════════════════
const inboxWhen = (iso: string) => {
  const b = new Date(new Date(iso).getTime() + 3 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  const h = b.getUTCHours();
  return { dm: `${p(b.getUTCDate())}/${p(b.getUTCMonth() + 1)}`, time: `${h % 12 === 0 ? 12 : h % 12}:${p(b.getUTCMinutes())} ${h < 12 ? "ص" : "م"}` };
};
export function InboxScreen({ items, loading }: { items: PortalInboxItem[]; loading: boolean }) {
  return (
    <section className={`${panel} p-4`} data-testid="portal-inbox">
      <SectionTitle icon={Bell}>الإشعارات</SectionTitle>
      {loading ? <p className="mt-3 text-sm text-slate-500">…</p> : items.length === 0 ? <p className="mt-3 text-sm text-slate-500">لا إشعارات بعد.</p> : (
        <ul className="mt-3 space-y-2">
          {items.map((it) => (
            <li key={it.id} className={`rounded-2xl border px-3 py-2.5 ${it.read ? "border-slate-100 bg-white" : "border-teal-200 bg-teal-50/60"}`} data-testid={`portal-inbox-${it.id}`}>
              <div className="flex items-start gap-2">
                {!it.read && <span className="mt-2 w-2 h-2 rounded-full bg-teal-600 shrink-0" aria-label="جديد" />}
                <p className="flex-1 text-sm leading-6 text-slate-800">{it.text}</p>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 flex gap-2"><span><span dir="ltr">{inboxWhen(it.createdAt).dm}</span> — {inboxWhen(it.createdAt).time}</span>{it.patientName && <span>· {it.patientName}</span>}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

