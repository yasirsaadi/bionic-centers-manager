// بطاقةُ التقرير تحت جواب المساعد (§4.kh) — الأعدادُ وزرّان: الجدولُ كاملاً، والطباعةُ أو حفظُ PDF. يبنيها الخادمُ ولا يكتبها النموذج.
import { FileText, Printer, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AiReportCard } from "@shared/physio_attendance";

export function AiReportCards({ reports, index, onOpen }: { reports: AiReportCard[]; index: number; onOpen: (path: string) => void }) {
  return (
    <div className="space-y-2 w-full">
      {reports.map((r, k) => (
        <div key={r.path} className="rounded-lg border border-teal-200 bg-teal-50/60 p-3 space-y-2" data-testid={`ai-report-${index}-${k}`}>
          <div className="flex items-start gap-2">
            <FileText className="w-4 h-4 mt-0.5 text-teal-700 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900">{r.title}</div>
              <div className="text-xs text-slate-600">{r.subtitle}</div>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1.5 text-center">
            {r.lines.map((l) => (
              <div key={l.label} className="rounded-md bg-white border px-1 py-1">
                <b className="block text-base tabular-nums leading-tight">{l.value}</b>
                <span className="text-[11px] text-slate-600">{l.label}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="h-9 flex-1 gap-1" onClick={() => onOpen(r.path)} data-testid={`ai-report-open-${index}-${k}`}>
              <Table2 className="w-4 h-4" /> عرض الجدول كاملاً
            </Button>
            <Button size="sm" variant="outline" className="h-9 flex-1 gap-1" onClick={() => onOpen(r.printPath)} data-testid={`ai-report-print-${index}-${k}`}>
              <Printer className="w-4 h-4" /> طباعة / حفظ PDF
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
