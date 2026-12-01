/**
 * **اسمُ خانة المعاينة بالعربية ولو لم تُختر المجموعةُ بعد** — `examV2MissingLabel` يبحث في وحدة المجموعة المختارة وحدها،
 * فسؤالُ Bionic AI قبل اختيار التشخيص كان يُظهر المفتاحَ الداخليّ خاماً (`condition` · `legPain` · `odi` …).
 * فإن عاد المفتاحُ كما هو بحثنا في الوحدات كلِّها، و«الحالة» باسمها.
 */
import { V2_MODULES, examV2MissingLabel } from "@shared/physio_exam_v2";

export function examFieldLabel(key: string, group?: unknown): string {
  const label = examV2MissingLabel(key, group);
  const [part, k] = key.split(".");
  if (part !== "module" || !k || label !== k) return label;
  if (k === "condition") return "الحالةُ داخل المجموعة";
  for (const m of V2_MODULES) {
    const f = m.fields.find((x) => x.key === k);
    if (f) return f.ar;
  }
  return label;
}
