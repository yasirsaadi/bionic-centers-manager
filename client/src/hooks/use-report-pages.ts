// تقسيمُ صفوف تقريرٍ مطبوع على صفحات A4 بالقياس (§4.kh · §4.kj): صفحةُ قياسٍ أولى `.pa-m-first` بكلّ الصفوف، وثانيةٌ `.pa-m-rest` فارغة.
// وجدولٌ في ترويسة الورقة الأولى يحمل `.pa-extra` فلا تُحسب صفوفُه من صفوف التقرير.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { packRowsIntoPages } from "@shared/print_pages";

//  ارتفاعُ الصفحة الذي يدخل A4 وLetter معاً ناقصاً هامشَي `@page` (§4.ke التكملة ٢).
const PAGE_MAX_MM = 279 - 16 - 3;

export function useReportPages<T>(rows: T[], ready: boolean) {
  const [plan, setPlan] = useState<{ rows: T[]; counts: number[] } | null>(null);
  const counts = plan && plan.rows === rows ? plan.counts : null;
  const measureRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (counts || !ready) return;
    if (rows.length === 0) { setPlan({ rows, counts: [0] }); return; }
    let cancelled = false;
    void document.fonts.ready.then(() => {
      const root = measureRef.current;
      if (cancelled || !root) return;
      const h = (sel: string) => root.querySelector<HTMLElement>(sel)!.getBoundingClientRect().height;
      const max = h(".pa-mm") / 100 * PAGE_MAX_MM;
      const heights = Array.from(root.querySelectorAll(".pa-m-first .pa-table:not(.pa-extra) tbody tr")).map((el) => el.getBoundingClientRect().height);
      const fixed = h(".pa-m-first") - heights.reduce((a, b) => a + b, 0);
      setPlan({ rows, counts: packRowsIntoPages(heights, { first: max - fixed, rest: max - h(".pa-m-rest"), tail: 0 }) });
    });
    return () => { cancelled = true; };
  }, [counts, ready, rows]);

  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(Math.min(1, (window.innerWidth - 16) / ((210 * 96) / 25.4)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return { counts, measureRef, zoom };
}
