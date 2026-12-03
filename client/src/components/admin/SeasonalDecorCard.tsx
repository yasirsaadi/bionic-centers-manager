// **زينةُ المواسم** (§4.il): قبّعةُ «بابا نويل» على شعار بايونك وثلجٌ خفيف في صفحتَي الدخول — للموظّفين والمرضى.
// المفتاحُ ثلاثُ قيم: تلقائياً في موسمها (15 كانون الأول – 7 كانون الثاني) · ظاهرةٌ دائماً · مطفأة.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TreePine } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { SantaHat, SEASONAL_HAT_ON_LOGO } from "@/components/SeasonalDecor";
import { SEASONAL_MODES, SEASONAL_MODE_LABELS, type SeasonalMode } from "@shared/seasonal_decor";
import logoImage from "@/assets/logo.png";

const KEY = ["/api/admin/greeting"];
export default function SeasonalDecorCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const q = useQuery<{ seasonalMode?: SeasonalMode }>({ queryKey: KEY, queryFn: async () => (await apiRequest("GET", KEY[0])).json() });
  const mode: SeasonalMode = q.data?.seasonalMode ?? "auto";
  const save = useMutation({
    mutationFn: async (m: SeasonalMode) => (await apiRequest("PUT", "/api/admin/seasonal-decor", { mode: m })).json() as Promise<{ seasonalMode: SeasonalMode }>,
    onSuccess: (r) => {
      qc.setQueryData(KEY, (old: any) => (old ? { ...old, seasonalMode: r.seasonalMode } : old));
      toast({ title: `زينةُ المواسم: ${SEASONAL_MODE_LABELS[r.seasonalMode]}`, description: "تظهر لكلّ جهازٍ عند فتح الصفحة التالي." });
    },
    onError: () => toast({ title: "تعذّر الحفظ", variant: "destructive" }),
  });
  return (
    <Card className="p-6 space-y-3" dir="rtl" data-testid="seasonal-decor-card">
      <div className="flex items-center gap-2">
        <TreePine className="w-5 h-5 text-emerald-600" />
        <h3 className="font-semibold">زينةُ المواسم</h3>
      </div>
      <div className="flex items-start gap-4 flex-wrap">
        <span className="relative inline-block shrink-0" aria-hidden="true">
          <img src={logoImage} alt="" className="w-14 h-14 object-contain" />
          <span className={`pointer-events-none absolute ${SEASONAL_HAT_ON_LOGO}`}><SantaHat className="w-full h-auto" /></span>
        </span>
        <p className="text-sm text-muted-foreground leading-7 flex-1 min-w-[220px]">
          قبّعةُ «بابا نويل» فوق شعار بايونك، وثلجٌ خفيف في صفحتَي الدخول — في شاشات الموظّفين وصفحتَي دخول المريض وصفحته.
          «تلقائياً» تظهر من 15 كانون الأول إلى 7 كانون الثاني وحدها.
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="زينة المواسم">
        {SEASONAL_MODES.map((m) => (
          <Button key={m} size="sm" variant={mode === m ? "default" : "outline"} role="radio" aria-checked={mode === m}
            disabled={save.isPending || q.isLoading} onClick={() => { if (m !== mode) save.mutate(m); }} data-testid={`seasonal-mode-${m}`}>
            {SEASONAL_MODE_LABELS[m]}
          </Button>
        ))}
      </div>
    </Card>
  );
}
