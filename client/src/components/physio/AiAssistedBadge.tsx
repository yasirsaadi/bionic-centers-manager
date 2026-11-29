// **وسمُ Bionic AI على معاينة العلاج الطبيعي** (§4.he — تحديثُ المالك ٢٠٢٦-١١-٢٩): «بمساعدة Bionic AI» حين ضُغط زرُّه في الاستمارة، و«لم يستخدم المساعد الذكي»
// خافتاً لمعاينة الإصدار الثالث بلاه، ولا شيءَ للقديمة. يكتبه الخادمُ وحده عند التوقيع (`assessment.aiAssisted`) — هنا العرضُ وحده:
// بطاقةُ المعاينة، وورقةُ الطباعة، وصفحةُ الاعتمادات.
import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { AI_ASSISTED_LABEL, AI_NOT_USED_LABEL, aiAssistedOf } from "@/lib/exam_draft";

export function AiAssistedBadge({ assessment, testId, print = false, className }: { assessment: unknown; testId?: string; print?: boolean; className?: string }) {
  const tag = aiAssistedOf(assessment);
  if (tag === null) return null;
  if (tag) {
    return (
      <span className={cn("inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold",
        print ? "border border-slate-700 text-slate-900" : "border border-violet-300 bg-violet-50 text-violet-800", className)}
        data-testid={testId} data-ai-assisted="1">
        <Sparkles className="w-3 h-3 shrink-0" /> {AI_ASSISTED_LABEL}
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center rounded px-1.5 py-0.5 text-[11px]", print ? "text-slate-600" : "text-slate-500 bg-slate-100", className)}
      data-testid={testId} data-ai-assisted="0">{AI_NOT_USED_LABEL}</span>
  );
}
