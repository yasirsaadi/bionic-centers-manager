import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ArrowRight, ArrowLeft, Building2, Banknote, TrendingUp, Clock, Calendar } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { AdminGate } from "@/components/AdminGate";
import type { Branch } from "@shared/schema";
import { api } from "@shared/routes";
import { formatDateIraq } from "@/lib/utils";
import { useTranslation } from "@/i18n/LanguageContext";

interface BranchReport {
  revenue: number;
  sold: number;
  paid: number;
  remaining: number;
}

function BranchRevenuesContent() {
  const [, navigate] = useLocation();
  const searchString = useSearch();
  const isDaily = searchString.includes("daily=true");
  const todayFormatted = formatDateIraq(new Date());
  const { t } = useTranslation();
  const dir = t.dir;
  const BackArrow = dir === "rtl" ? ArrowRight : ArrowLeft;
  const locale = dir === "rtl" ? "ar-IQ-u-nu-latn" : "en-US";

  const { data: branches, isLoading: branchesLoading } = useQuery<Branch[]>({
    queryKey: [api.branches.list.path],
    queryFn: async () => {
      const res = await fetch(api.branches.list.path, { credentials: "include" });
      if (!res.ok) throw new Error(t.branchRevenues.fetchBranchesError);
      return res.json();
    },
  });

  const { data: branchReports, isLoading: reportsLoading } = useQuery<Record<number, BranchReport>>({
    queryKey: ["/api/reports/all-branches", isDaily],
    queryFn: async () => {
      const url = isDaily ? "/api/reports/all-branches?daily=true" : "/api/reports/all-branches";
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error(t.branchRevenues.fetchReportsError);
      return res.json();
    },
    enabled: !!branches,
  });

  const isLoading = branchesLoading || reportsLoading;

  const branchColors = [
    { bg: "bg-blue-50", border: "border-blue-200", icon: "text-blue-600" },
    { bg: "bg-emerald-50", border: "border-emerald-200", icon: "text-emerald-600" },
    { bg: "bg-purple-50", border: "border-purple-200", icon: "text-purple-600" },
    { bg: "bg-amber-50", border: "border-amber-200", icon: "text-amber-600" },
    { bg: "bg-rose-50", border: "border-rose-200", icon: "text-rose-600" },
  ];

  return (
    <div className="space-y-8 page-transition">
      <div className="flex items-center gap-4">
        <Button 
          variant="ghost" 
          onClick={() => navigate("/")} 
          className="h-10 w-10 p-0 rounded-full border"
          data-testid="button-back"
        >
          <BackArrow className="w-5 h-5 text-slate-500" />
        </Button>
        <div>
          <h2 className="text-xl md:text-3xl font-display font-bold text-slate-800 flex items-center gap-2 md:gap-3">
            {isDaily && <Calendar className="w-5 h-5 md:w-7 md:h-7 text-green-600" />}
            {isDaily ? `${t.branchRevenues.dailyRevenueTitle} (${todayFormatted})` : t.branchRevenues.totalRevenueTitle}
          </h2>
          <p className="text-xs md:text-base text-muted-foreground mt-1">
            {isDaily ? t.branchRevenues.dailySubtitle : t.branchRevenues.totalSubtitle}
          </p>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-48 md:h-64 rounded-xl md:rounded-2xl" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
          {branches?.map((branch, index) => {
            const report = branchReports?.[branch.id] || { revenue: 0, sold: 0, paid: 0, remaining: 0 };
            const colorScheme = branchColors[index % branchColors.length];
            const displayName = (t.branches as Record<string, string>)[branch.name] || branch.name;
            
            return (
              <Card 
                key={branch.id} 
                className={`p-6 rounded-2xl border-2 ${colorScheme.border} ${colorScheme.bg} shadow-sm hover:shadow-md transition-all`}
              >
                <div className="flex items-center gap-3 mb-6">
                  <div className={`w-12 h-12 rounded-xl bg-white flex items-center justify-center shadow-sm`}>
                    <Building2 className={`w-6 h-6 ${colorScheme.icon}`} />
                  </div>
                  <h3 className="text-xl font-bold text-slate-800">{displayName}</h3>
                </div>

                <div className="space-y-4">
                  <div className="flex items-center justify-between p-3 bg-white rounded-xl">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-blue-600" />
                      <span className="text-sm text-slate-600">{t.branchRevenues.totalCosts}</span>
                    </div>
                    <span className="font-bold text-slate-800" data-testid={`text-sold-${branch.id}`}>
                      {report.sold.toLocaleString(locale)} {t.branchRevenues.currency}
                    </span>
                  </div>

                  <div className="flex items-center justify-between p-3 bg-white rounded-xl">
                    <div className="flex items-center gap-2">
                      <Banknote className="w-4 h-4 text-emerald-600" />
                      <span className="text-sm text-slate-600">{t.branchRevenues.paid}</span>
                    </div>
                    <span className="font-bold text-emerald-600" data-testid={`text-paid-${branch.id}`}>
                      {report.paid.toLocaleString(locale)} {t.branchRevenues.currency}
                    </span>
                  </div>

                  <div className="flex items-center justify-between p-3 bg-white rounded-xl">
                    <div className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-red-600" />
                      <span className="text-sm text-slate-600">{t.branchRevenues.remaining}</span>
                    </div>
                    <span className="font-bold text-red-600" data-testid={`text-remaining-${branch.id}`}>
                      {report.remaining.toLocaleString(locale)} {t.branchRevenues.currency}
                    </span>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function BranchRevenues() {
  return (
    <AdminGate>
      <BranchRevenuesContent />
    </AdminGate>
  );
}
