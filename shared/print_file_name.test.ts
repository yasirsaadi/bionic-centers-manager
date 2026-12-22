// `npm run test:print-file-name` — **اسمُ المريض في اسم ملفّ الطباعة** (طلبُ المالك ٢٠٢٦-١٢-٠٤).
import { readFileSync } from "fs";
import { patientPrintFileBase, safeFilePart } from "./print_file_name";

let failed = 0;
function same(msg: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n     got:  ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
}

console.log("── أ. القاعدة ──");
same("أ.١ الاسمُ ثمّ الرمزُ ثمّ الورقةُ ثمّ الإضافة", patientPrintFileBase({ name: "سعاد كاظم", code: "WB-01234", title: "السجل الكامل" }), "سعاد كاظم - WB-01234 - السجل الكامل");
same("أ.٢ والإضافةُ آخراً", patientPrintFileBase({ name: "سعاد", code: "WB-1", title: "خطة العلاج الطبيعي", extra: "النسخة 2" }), "سعاد - WB-1 - خطة العلاج الطبيعي - النسخة 2");
same("أ.٣ ما لا يصلح في اسم ملفّ يُحذف (/ : ؟ وعلاماتُ الاتّجاه)", safeFilePart("علي/حسن: ‏أحمد?  *"), "علي حسن أحمد");
same("أ.٤ بلا اسمٍ ولا رمز ⟵ الرقمُ الاحتياطيّ", patientPrintFileBase({ title: "تمارين البيت", fallback: 42 }), "42 - تمارين البيت");
same("أ.٥ الاسمُ يكفي بلا احتياط", patientPrintFileBase({ name: "زينب", title: "تمارين البيت", fallback: 42 }), "زينب - تمارين البيت");
same("أ.٦ الاسمُ الطويل يُقصّ إلى ٨٠", safeFilePart("أ".repeat(200)).length, 80);

console.log("\n── ب. كلُّ صفحة طباعةٍ لمريضٍ تستعمل القاعدة وتجعلها عنوانَ الصفحة ──");
const pages = ["PatientRecordPrint", "PhysioPlanSheetPrint", "IntakeSheetPrint", "PhysioHomeSheetPrint", "PhysioSheetPrint", "PhysioPlanViewPrint", "RefundVoucherPrint", "InvoicePrint"];
const bad = pages.filter((f) => {
  const s = readFileSync(`client/src/pages/${f}.tsx`, "utf8");
  return !/fileName: `\$\{patientPrintFileBase\(\{ name: /.test(s) || !/titleFromFileName: true/.test(s);
});
same("ب.١ الصفحاتُ الثماني", bad, []);
const hook = readFileSync("client/src/hooks/use-print-action.ts", "utf8");
same("ب.٢ العنوانُ يُعاد بعد الإغلاق", /document\.title = opts\.fileName\.replace/.test(hook) && /return \(\) => \{ document\.title = before; \}/.test(hook), true);

if (failed) { console.log(`\n❌ ${failed} تأكيداً سقط`); process.exit(1); }
console.log("\n✅ كلُّ التأكيدات نجحت");
