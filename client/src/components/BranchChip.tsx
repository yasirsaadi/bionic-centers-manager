import type { CSSProperties, ReactNode } from "react";
import { branchTone } from "@shared/branch_colors";

//  شارةُ الفرع الملوّنة (§4.jn): `name` اسمُ الفرع كما في القاعدة (منه اللون)، و`children` ما يُعرض إن اختلف (ترجمةٌ أو «+ …»).
export function BranchChip({ name, children, size = "sm", className = "", testId, title }: {
  name: string | null | undefined;
  children?: ReactNode;
  size?: "xs" | "sm";
  className?: string;
  testId?: string;
  title?: string;
}) {
  if (!name && children == null) return null;
  const tone = branchTone(name);
  const style: CSSProperties = { color: tone.fg, backgroundColor: tone.bg, borderColor: tone.fg };
  const sz = size === "xs" ? "text-[11px] px-1.5 py-0 gap-1" : "text-xs px-2 py-0.5 gap-1.5";
  return (
    <span
      className={`inline-flex items-center rounded-full border font-bold whitespace-nowrap leading-5 align-middle ${sz} ${className}`}
      style={style}
      data-testid={testId}
      data-branch-chip=""
      title={title}
    >
      <span className="inline-block w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: tone.fg }} aria-hidden />
      {children ?? name}
    </span>
  );
}

/** لزرّ تصفيةٍ بالفرع: الإطارُ والكتابةُ بلونه، والمختارُ ممتلئٌ به. */
export function branchFilterStyle(name: string | null | undefined, active: boolean): CSSProperties {
  const tone = branchTone(name);
  return active
    ? { backgroundColor: tone.fg, borderColor: tone.fg, color: "#fff" }
    : { backgroundColor: tone.bg, borderColor: tone.fg, color: tone.fg };
}
