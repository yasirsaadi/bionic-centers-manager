import assert from "node:assert/strict";
import { branchTone, NEUTRAL_BRANCH_TONE } from "./branch_colors";

const names = ["بغداد أطراف", "مركز بغداد للعلاج الطبيعي", "كربلاء", "ذي قار", "الموصل"];
const fgs = names.map((n) => branchTone(n).fg);
assert.equal(new Set(fgs).size, names.length, "لكلّ فرعٍ معروف لونٌ مختلف");
for (const fg of fgs) assert.notEqual(fg, NEUTRAL_BRANCH_TONE.fg, "المعروفُ ليس محايداً");
assert.deepEqual(branchTone("كركوك"), NEUTRAL_BRANCH_TONE, "كركوك المغلقُ رماديّ");
assert.deepEqual(branchTone("فرع جديد"), NEUTRAL_BRANCH_TONE, "غيرُ المعروف رماديّ");
assert.deepEqual(branchTone(null), NEUTRAL_BRANCH_TONE);
assert.deepEqual(branchTone("فرع بغداد"), branchTone("بغداد أطراف"), "الاسمُ القديم لفرع ١ كالجديد");
assert.notDeepEqual(branchTone("مركز بغداد للعلاج الطبيعي"), branchTone("بغداد أطراف"), "المركزُ ليس فرعَ الأطراف");
console.log("branch-colors: ok");
