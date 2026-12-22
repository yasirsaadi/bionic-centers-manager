// **ورقةُ الفاتورة المطبوعة** (§4.ke — طلبُ المالك ٢٠٢٦-١٢-٢٢) — القواعدُ التي تقرؤها الصفحةُ `InvoicePrint` والخادم. عرضٌ محض: لا مبلغَ يُحسب
// من جديد ولا دفعةَ تتغيّر.
import { requestedItemLabel } from "./prosthetic_parts";
import { sheetSpecView, type IntakeSheet, type SheetServiceType } from "./intake_sheet_view";
import { NOT_APPLICABLE_SPEC, slotTitle } from "./limb_specs";
import { amputationSiteWithEnglish } from "./medical_terms_en";

/** جهازٌ مُباعٌ للمريض كما يُكتب في الفاتورة — بلا سعرٍ ولا تشخيص. */
export interface InvoiceDevice {
  episodeId: number;
  serviceType: SheetServiceType;
  title: string;
  /** يومُ الشراء — ليُميَّز جهازٌ من جهاز عند الاختيار. */
  boughtAt: string | null;
  rows: { label: string; value: string }[];
}

type SheetLike = Pick<IntakeSheet, "episodeId" | "serviceType" | "requestedItem" | "extraComponents" | "amputationSite" | "supportType" | "injurySide" | "specs" | "decision" | "adminVoided" | "money">;
type ItemLike = { serviceType?: string | null; unitPrice?: number | null; total?: number | null };

const DEVICE_TYPES = ["prosthetic", "medical_support"];
/** أنواعٌ لا جهازَ فيها — فاتورةٌ كلُّها منها لا يُعرض لها جهاز. */
const NON_DEVICE_TYPES = ["physiotherapy", "consultation"];

/** **ما سُجِّل وحده**: الخانةُ الفارغة و«لا ينطبق» لا تُكتبان — ولا تخمين. */
export function invoiceDeviceOf(s: SheetLike): InvoiceDevice {
  const rows: InvoiceDevice["rows"] = [];
  const add = (label: string, value: string | null | undefined) => {
    const v = String(value ?? "").trim();
    if (v && v !== NOT_APPLICABLE_SPEC && !rows.some((r) => r.label === label)) rows.push({ label, value: v });
  };
  if (s.serviceType === "prosthetic") add("مستوى البتر", s.amputationSite ? amputationSiteWithEnglish(s.amputationSite) : null);
  const view = sheetSpecView(s);
  if (view.notMadeSlots.length) add("المشمول بالفاتورة", view.slots.map(slotTitle).join(" · "));
  for (const r of view.rows) {
    if (r.sides) {
      add(r.label, r.sides.filter((x) => x.applicable && x.value && x.value !== NOT_APPLICABLE_SPEC).map((x) => `${x.label}: ${x.value}`).join(" · "));
    } else add(r.label, r.value);
  }
  if (s.serviceType === "medical_support") {
    add("نوع المسند", s.supportType);
    add("الجهة", s.injurySide);
  }
  return {
    episodeId: s.episodeId, serviceType: s.serviceType,
    title: requestedItemLabel(s.requestedItem, s.serviceType, s.extraComponents),
    boughtAt: s.decision.at, rows,
  };
}

/**
 * **أيُّ جهازٍ تخصّ هذه الفاتورة؟** الفاتورةُ لا تحمل رقمَ جهاز، فلا يُخمَّن:
 *   • المعروضُ للاختيار: الأجهزةُ المُباعة (غيرُ المُبطَلة) من أنواع بنودها — وبندٌ بلا نوع أو «أخرى» يفتح النوعين.
 *   • المختارُ وحده: جهازٌ وحيد من نوع البند، أو الوحيدُ الذي سعرُه سعرُ البند. وما سوى ذلك يختاره الموظّف في الصفحة.
 */
export function invoiceDevicesFor(items: readonly ItemLike[], sheets: readonly SheetLike[]): { devices: InvoiceDevice[]; suggested: number[] } {
  const types = items.map((i) => String(i.serviceType ?? ""));
  if (types.length > 0 && types.every((t) => NON_DEVICE_TYPES.includes(t))) return { devices: [], suggested: [] };
  const typed = types.filter((t) => DEVICE_TYPES.includes(t));
  const open = types.length === 0 || types.some((t) => !DEVICE_TYPES.includes(t) && !NON_DEVICE_TYPES.includes(t));
  const sold = sheets.filter((s) => s.decision.kind === "bought" && !s.adminVoided && (open || typed.includes(s.serviceType)));
  const suggested = new Set<number>();
  for (const it of items) {
    if (!DEVICE_TYPES.includes(String(it.serviceType ?? ""))) continue;
    const mine = sold.filter((s) => s.serviceType === it.serviceType);
    const prices = [it.total, it.unitPrice].map(Number).filter((n) => n > 0);
    const hit = mine.length === 1 ? mine
      : mine.filter((s) => [s.money?.total, s.money?.originalPrice].some((p) => p != null && prices.includes(Number(p))));
    if (hit.length === 1) suggested.add(hit[0].episodeId);
  }
  return { devices: sold.map(invoiceDeviceOf), suggested: Array.from(suggested) };
}

/** ارتفاعُ ورقة الفاتورة بالمليمتر: **يدخل ورقتَي** A4 (297) **و**Letter (279.4) — المتصفّحُ على ماك قد يرسم صفحةَ A4 على ورقة Letter فيقصّ ما زاد من أسفلها. */
export const INVOICE_PAGE_HEIGHT_MM = 276;
export const INVOICE_PAGE_WIDTH_MM = 210;

/** عاملُ تصغير الفاتورة في الطباعة: ما زاد على ارتفاع الورقة يُصغَّر حتى يدخلها كاملاً، وما دونه 1. */
export function invoicePrintFit(height: number, width: number): number {
  if (!(height > 0) || !(width > 0)) return 1;
  return Math.min(1, INVOICE_PAGE_HEIGHT_MM / INVOICE_PAGE_WIDTH_MM / (height / width));
}
