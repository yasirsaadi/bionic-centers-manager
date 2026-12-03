// منتقي المريض — بحثٌ في الخادم يتبع الكتابة (§4.ig).
//
// كانت المنتقياتُ تجلب كلَّ المرضى بزياراتهم ودفعاتهم ثمّ تبحث في المتصفّح بمقارنةٍ خام («احمد» لا يجد «أحمد»).
// والآن: `GET /api/patients/search` بسلّم «سجل المرضى» نفسِه — الاسمُ بأيّ ترتيبٍ للكلمات وبلا همزات، والهاتفُ بأيّ صيغة
// أو بآخر أرقامه، ورمزُ الملفّ ورمزُه القديم بعد الدمج — والأدقّ أوّلاً، وما طابق مظلَّل، والأسهمُ وEnter وEsc.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Search, Loader2, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";
import { highlightRanges, digitsOnly, normalizeSearchText } from "@shared/patient_search";
import { cn } from "@/lib/utils";

export interface PatientSearchRow {
  id: number;
  patientCode: string | null;
  name: string;
  phone: string | null;
  age: string | number | null;
  address: string | null;
  branchId: number;
  isAmputee: boolean | null;
  isPhysiotherapy: boolean | null;
  isMedicalSupport: boolean | null;
  medicalCondition: string | null;
  totalCost: number | null;
  createdAt: string | null;
  aliasCodes?: string[];
  /** أقسامُ حالاته — دليلٌ أقوى من الأعلام (حالةٌ من أمر تصنيعٍ أو دفعةٍ موسومة). */
  caseTypes?: string[];
}

interface SearchResponse { items: PatientSearchRow[]; hasMore: boolean }

/** النصُّ بمدياته المظلّلة — `<mark>` بلون الواجهة. */
export function Highlighted({ text, ranges }: { text: string; ranges: Array<[number, number]> }) {
  if (!ranges.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) parts.push(text.slice(at, a));
    parts.push(<mark key={i} className="bg-amber-200/80 dark:bg-amber-500/40 text-inherit rounded-sm px-0.5">{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/** مدى ما طابق من الهاتف بأرقامه (البادئةُ أو آخرُ الأرقام) — في النصّ كما يُعرض. */
function phoneRanges(phone: string, query: string): Array<[number, number]> {
  const q = digitsOnly(query);
  if (q.length < 2) return [];
  const idx: number[] = [];
  for (let i = 0; i < phone.length; i++) if (/\d/.test(digitsOnly(phone[i]))) idx.push(i);
  const digits = idx.map((i) => digitsOnly(phone[i])).join("");
  let at = digits.startsWith(q) ? 0 : digits.endsWith(q) ? digits.length - q.length : digits.indexOf(q);
  if (at < 0) return [];
  return [[idx[at], idx[at + q.length - 1] + 1]];
}

export interface PatientSearchPickerProps {
  onSelect: (row: PatientSearchRow) => void;
  placeholder?: string;
  /** المسؤولُ يحصر البحثَ في فرع ("all" أو بلا قيمة = كلّ الفروع). وغيرُ المسؤول نطاقُه من الخادم. */
  branchId?: string | number | null;
  /** مريضٌ يُستثنى (نافذةُ الدمج تستثني الملفَّ نفسَه). */
  exclude?: number;
  /** القائمةُ ظاهرةٌ دائماً تحت المربّع (نافذة) بدل أن تنسدل عند الكتابة. */
  inline?: boolean;
  initialQuery?: string;
  autoFocus?: boolean;
  /** بلا كتابة: أحدثُ المسجَّلين — مفيدٌ في نافذة؛ وفي صفحةٍ يبقى المربّعُ صامتاً حتى أوّل حرف. */
  showRecent?: boolean;
  /** إعادةُ ترتيب الصفوف قبل العرض (نافذةُ الدمج: الاسمُ نفسُه أوّلاً). */
  reorder?: (rows: PatientSearchRow[]) => PatientSearchRow[];
  renderMeta?: (row: PatientSearchRow) => ReactNode;
  testId?: string;
  className?: string;
}

export function PatientSearchPicker({
  onSelect, placeholder = "ابحث بالاسم أو رقم الهاتف أو رمز الملف…", branchId, exclude, inline = false,
  initialQuery = "", autoFocus, showRecent = false, reorder, renderMeta, testId = "patient-search", className,
}: PatientSearchPickerProps) {
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(inline);
  const [active, setActive] = useState(0);
  const debounced = useDebouncedSearch(query);
  const listRef = useRef<HTMLDivElement>(null);
  const branchKey = branchId == null || branchId === "all" ? "" : String(branchId);
  const enabled = (inline || open) && (debounced.length > 0 || showRecent);

  const { data, isFetching, isError, refetch, isPlaceholderData } = useQuery<SearchResponse>({
    //  أوّلُه `/api/patients` — فكلُّ إبطالٍ لبيانات المرضى (تسجيلٌ، تعديل، دمج) يحدّثه.
    queryKey: ["/api/patients", "search", debounced, branchKey, exclude ?? ""],
    queryFn: async () => {
      const p = new URLSearchParams({ q: debounced });
      if (branchKey) p.set("branchId", branchKey);
      if (exclude != null) p.set("exclude", String(exclude));
      const res = await fetch(`/api/patients/search?${p}`, { credentials: "include" });
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    },
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const rows = useMemo(() => {
    const items = data?.items ?? [];
    return reorder ? reorder(items) : items;
  }, [data, reorder]);
  useEffect(() => { setActive(0); }, [debounced]);
  useEffect(() => { setActive((i) => (i >= 0 && i < rows.length ? i : 0)); }, [rows]);
  const inputRef = useRef<HTMLInputElement>(null);
  //  Esc يُغلق القائمة لا النافذةَ التي تحويها — التقاطٌ على النافذة قبل أن يراه Radix.
  useEffect(() => {
    if (inline || !open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && e.target === inputRef.current) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    };
    window.addEventListener("keydown", h, { capture: true });
    return () => window.removeEventListener("keydown", h, { capture: true });
  }, [inline, open]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (row: PatientSearchRow) => {
    onSelect(row);
    if (!inline) { setOpen(false); setQuery(""); }
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((i) => Math.max(0, Math.min(rows.length - 1, i + 1))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Home" && open && rows.length) { setActive(0); }
    else if (e.key === "End" && open && rows.length) { setActive(rows.length - 1); }
    else if (e.key === "Enter") {
      //  نتائجُ بحثٍ سابق لم تُستبدل بعد (التهدئة أو الجلب) — لا يُختار منها مريضٌ لم يُكتب اسمُه (من المراجعة المستقلّة).
      if (stale) { e.preventDefault(); return; }
      if (rows[active] && (inline || open)) { e.preventDefault(); choose(rows[active]); }
    }
  };

  const typed = normalizeSearchText(query).length > 0 || digitsOnly(query).length > 0;
  const stale = query.trim() !== debounced || isPlaceholderData;
  const waiting = stale || (isFetching && !data);
  const listId = `${testId}-list`;
  const showList = inline || (open && (typed || showRecent));

  return (
    <div className={cn("relative", className)}>
      <div className="relative">
        <Search className="absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          type="text"
          enterKeyHint="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={rows[active] ? `${testId}-opt-${rows[active].id}` : undefined}
          ref={inputRef}
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder={placeholder}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => { if (!inline) setTimeout(() => setOpen(false), 120); }}
          onKeyDown={onKeyDown}
          className="pr-8 pl-8"
          data-testid={`input-${testId}`}
        />
        {isFetching ? (
          <Loader2 className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
        ) : query ? (
          <button type="button" aria-label="مسح" onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setQuery(""); setActive(0); }}
            className="absolute left-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {showList && (
        <div
          id={listId}
          ref={listRef}
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          className={cn(
            "overflow-y-auto rounded-md border bg-popover text-popover-foreground",
            inline ? "mt-2 max-h-72" : "absolute z-50 mt-1 w-full max-h-72 shadow-lg",
          )}
          data-testid={`${testId}-results`}
        >
          {isError ? (
            <div className="px-3 py-4 text-sm text-center text-destructive">
              تعذّر البحث. <button type="button" className="underline" onClick={() => refetch()}>أعِد المحاولة</button>
            </div>
          ) : rows.length === 0 ? (
            <div className="px-3 py-4 text-sm text-center text-muted-foreground">
              {waiting ? "جارٍ البحث…" : typed
                ? <>لا نتائج لـ «{query.trim()}». جرّب جزءاً من الاسم أو آخر ٤ أرقام من الهاتف.</>
                : "اكتب حرفاً من الاسم أو رقم الهاتف أو رمز الملف."}
            </div>
          ) : (
            <>
              {rows.map((r, i) => {
                const matchedAlias = r.aliasCodes?.find((c) => debounced && digitsOnly(c).includes(digitsOnly(debounced)) && digitsOnly(debounced).length >= 4);
                return (
                  <div
                    key={r.id}
                    id={`${testId}-opt-${r.id}`}
                    role="option"
                    aria-selected={i === active}
                    data-index={i}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(r)}
                    className={cn(
                      "cursor-pointer px-3 py-2 border-b last:border-b-0 text-right min-h-[44px]",
                      i === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                    )}
                    data-testid={`${testId}-option-${r.id}`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium min-w-0 break-words">
                        <Highlighted text={r.name} ranges={highlightRanges(r.name, debounced)} />
                      </span>
                      {r.patientCode && <span className="font-mono text-[11px] text-muted-foreground shrink-0" dir="ltr">{r.patientCode}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                      <span dir="ltr">{r.phone ? <Highlighted text={r.phone} ranges={phoneRanges(r.phone, debounced)} /> : "بلا هاتف"}</span>
                      {r.age ? <span>العمر {r.age}</span> : null}
                      {matchedAlias && <span>رمزٌ قديم <span dir="ltr" className="font-mono">{matchedAlias}</span></span>}
                      {renderMeta?.(r)}
                    </div>
                  </div>
                );
              })}
              {data?.hasMore && (
                <div className="px-3 py-2 text-xs text-center text-muted-foreground bg-muted/30">
                  {typed ? "أكمل الكتابة لتضييق النتائج" : "أحدثُ المسجَّلين — اكتب للبحث في الكلّ"}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
