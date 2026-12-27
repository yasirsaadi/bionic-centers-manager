// تنسيقُ أوراق تقارير المرضى (§4.kh · §4.kj) — ورقةُ A4 بترويسة المركز وجدولٍ مقسَّمٍ على الصفحات.
export const REPORT_PRINT_CSS = `
@page { size: A4 portrait; margin: 8mm; }
.pa-pages { padding:12px 0 40px; }
.pa-page { width:210mm; min-height:276mm; box-sizing:border-box; padding:8mm 9mm 6mm; margin:0 auto 12px; background:#fff; box-shadow:0 1px 6px rgba(31,42,46,.18);
  display:flex; flex-direction:column; gap:3mm; font-size:11.5px; line-height:1.5; color:#1f2937; }
.pa-head { display:grid; grid-template-columns:1fr auto; align-items:center; border-bottom:2px solid #0f766e; padding-bottom:2mm; }
.pa-center { font-weight:700; color:#0f766e; } .pa-center .n { font-size:15px; } .pa-center .c { font-size:12px; }
.pa-logo { height:15mm; width:15mm; object-fit:contain; }
.pa-title { font-size:19px; font-weight:800; margin:0; } .pa-sub { font-size:12px; color:#334155; margin:0; } .pa-h2 { font-size:13px; font-weight:800; margin:0; }
.pa-sum { display:flex; flex-wrap:wrap; gap:2mm; } .pa-sum div { border:1px solid #d5e3e1; border-radius:7px; padding:1.5mm 3mm; background:#f4faf9; font-size:11px; }
.pa-sum b { display:block; font-size:16px; } .pa-sum .go b, .pa-table .continuing { color:#047857; } .pa-sum .st b, .pa-table .stopped, .pa-ret .st { color:#b42318; } .pa-sum .fi b, .pa-table .finished { color:#0369a1; }
.pa-rule { margin:0; font-size:10.5px; color:#475569; }
.pa-rets { display:flex; gap:4mm; align-items:flex-start; } .pa-ret { flex:1; border-collapse:collapse; font-size:10px; }
.pa-ret th { background:#e6f2f0; padding:.8mm 1mm; font-weight:700; text-align:center; } .pa-ret td { border-bottom:1px solid #e3e8f1; padding:.5mm 1mm; text-align:center; } .pa-ret .st { font-weight:800; }
.pa-table { width:100%; border-collapse:collapse; table-layout:fixed; } .pa-table td { overflow-wrap:anywhere; border-bottom:1px solid #e3e8f1; padding:1.1mm 1.5mm; vertical-align:top; }
.pa-table th { background:#0f766e; color:#fff; font-weight:700; padding:1.6mm 1.5mm; text-align:right; font-size:11px; }
.pa-table .num { text-align:center; color:#64748b; } .pa-table .name { font-weight:700; } .pa-table .sub { color:#64748b; font-size:9.5px; font-weight:400; } .pa-table .ses { font-size:13px; }
.pa-table .continuing, .pa-table .stopped, .pa-table .finished { font-weight:700; }
.pa-empty { text-align:center; color:#475569; padding:10mm 0; } .pa-foot { margin-top:auto; text-align:center; font-size:10px; color:#64748b; }
.pa-measure { position:absolute; left:-10000px; top:0; visibility:hidden; pointer-events:none; } .pa-measure .pa-page { min-height:auto; margin:0; }
.pa-mm { height:100mm; width:1px; }
@media print {
  html, body { background:#fff !important; } .no-print, .pa-measure { display:none !important; }
  .pa-root { background:#fff !important; min-height:0; } .pa-pages { padding:0; zoom:1 !important; }
  .pa-page { box-shadow:none; margin:0; width:auto; padding:0 1mm; min-height:auto; page-break-after:always; } .pa-page:last-child { page-break-after:auto; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}
`;
