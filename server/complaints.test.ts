// رقمُ الشكاوى ورابطُ واتساب في تطبيق المريض (§4.il التكملة ٢).
import { complaintWhatsappUrl, COMPLAINTS_WHATSAPP, COMPLAINTS_PHONE_LOCAL } from "@shared/complaints";
let fail = 0;
function same(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? "✅" : "❌"}  ${label}${ok ? "" : `\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`}`);
}
const dec = (u: string) => decodeURIComponent(u.split("?text=")[1] ?? "");
same("ش١. الرقمُ الدوليّ هو المحلّيّ بلا الصفر", COMPLAINTS_WHATSAPP, "964" + COMPLAINTS_PHONE_LOCAL.slice(1));
same("ش٢. الرابطُ إلى رقم الشكاوى", complaintWhatsappUrl().startsWith(`https://wa.me/${COMPLAINTS_WHATSAPP}?text=`), true);
same("ش٣. الرسالةُ الأولى تعرّف بالمريض باسمه ورمزه", dec(complaintWhatsappUrl({ name: " علي حسن ", code: "WB-00012" })), "شكوى من المريض علي حسن (WB-00012):\n");
same("ش٤. بلا مريضٍ: «شكوى:» وحدها", dec(complaintWhatsappUrl({ name: "", code: null })), "شكوى:\n");
same("ش٥. الرمزُ والعلاماتُ مرمَّزة فلا تكسر الرابط", complaintWhatsappUrl({ name: "أ&ب", code: "X#1" }).includes("&ب") || complaintWhatsappUrl({ name: "أ&ب", code: "X#1" }).includes("#1"), false);
if (fail) { console.log(`\n❌ ${fail} فشل`); process.exit(1); } else console.log("\n✅ كل البنود ناجحة");
