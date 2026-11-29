// **الاسمُ العربيّ للمرض ومصطلحُه الإنكليزيّ** (قرارُ المالك ٢٠٢٦-١١-٢٩ — `shared/medical_terms_en.ts`):
// «الاسم العربي — English term» على الشاشة العريضة، والإنكليزيُّ في سطرٍ تحته على الهاتف حيث يضيق المكان.
import { englishTermFor } from "@shared/medical_terms_en";
import { cn } from "@/lib/utils";

export function MedicalTerm({ ar, en, className, inline = false }: { ar: string | null | undefined; en?: string | null; className?: string; inline?: boolean }) {
  const a = String(ar ?? "").trim();
  const e = (en ?? englishTermFor(a) ?? "").trim();
  if (!e || e === a) return <>{a}</>;
  return (
    <span className={className}>
      {a}
      <span className={cn("font-normal text-[0.85em] opacity-75", !inline && "max-md:block")} data-medical-en="">
        <span className={cn(!inline && "max-md:hidden")}> — </span><bdi dir="ltr">{e}</bdi>
      </span>
    </span>
  );
}
