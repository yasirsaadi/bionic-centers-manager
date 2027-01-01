import { MAIL_MISSING_REASON, mailCredentials, mailFailureReason, ownerMailTransport } from "./mailer";
import { notifyOwnerMailFailed } from "./staff_telegram/notify";
import { toEnglishDigits } from "@shared/digits";
import { sortBranchesForDisplay } from "@shared/branch_order";
import cron from "node-cron";
import { db } from "./db";
import { patients, branches, payments, expenses, systemSettings } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import { activePatientDrizzle, belongsToActivePatientSql } from "./patients/active_patient";
import { storage } from "./storage";

const BACKUP_EMAIL = "yasir.s81@gmail.com";

function getBaghdadDateString(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
}

async function getLastDailyBackupDate(): Promise<string | null> {
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, "last_daily_backup_date"));
    return row?.settingValue || null;
  } catch {
    return null;
  }
}

/**
 * حجز ذرّي لمهمّة يومية واحدة عبر كل مثيلات الخادم.
 *
 * أثناء نقل الخدمة بين مناطق Render يعمل سيرفران على نفس القاعدة لفترة،
 * وكلاهما يملك نفس الكرون — فالفحص ثم الكتابة على خطوتين يسمح لهما
 * بالمرور معاً وإرسال رسالتين. هذا البيان الواحد يجعل الحجز والكتابة
 * عمليةً واحدة: مَن يُرجع صفّاً هو الفائز، والآخر يتخطّى بصمت.
 */
async function claimDailyJob(settingKey: string): Promise<boolean> {
  const today = getBaghdadDateString();
  try {
    const result = await db.execute(sql`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (${settingKey}, ${today}, NOW())
      ON CONFLICT (setting_key) DO UPDATE
        SET setting_value = ${today}, updated_at = NOW()
        WHERE system_settings.setting_value IS DISTINCT FROM ${today}
      RETURNING id
    `);
    return (result.rowCount ?? 0) > 0;
  } catch (error) {
    console.error(`[Cron] claim failed for ${settingKey}:`, error);
    return false;
  }
}

/** إطلاق الحجز حين يفشل الإرسال، كي لا يضيع تقرير اليوم. */
async function releaseDailyJob(settingKey: string): Promise<void> {
  try {
    await db
      .update(systemSettings)
      .set({ settingValue: "", updatedAt: new Date() })
      .where(eq(systemSettings.settingKey, settingKey));
  } catch (error) {
    console.error(`[Cron] release failed for ${settingKey}:`, error);
  }
}

const LAST_OK_KEY = "last_backup_ok_at";

/** وقتُ آخر نسخةٍ كاملة **قبِلها خادمُ البريد** — مجدولةً أو يدوية. والفشلُ لا يمسّه، فتبقى البطاقةُ تقول متى نجحت آخرَ مرّة. */
async function recordBackupSent(at: Date): Promise<void> {
  try {
    await storage.setSystemSetting(LAST_OK_KEY, at.toISOString());
  } catch (error) {
    console.error("[Backup] could not record last successful backup:", error);
  }
}

export async function getBackupStatus(): Promise<{ lastBackup: string | null; hoursAgo: number | null }> {
  const okAt = await storage.getSystemSetting(LAST_OK_KEY);
  const okMs = okAt ? Date.parse(okAt) : NaN;
  if (okAt && Number.isFinite(okMs)) {
    return { lastBackup: okAt, hoursAgo: Math.max(0, Math.round((Date.now() - okMs) / 3_600_000)) };
  }
  const lastDate = await getLastDailyBackupDate();
  if (!lastDate) return { lastBackup: null, hoursAgo: null };

  const lastMs = new Date(lastDate + "T20:55:00Z").getTime();
  const hoursAgo = Math.round((Date.now() - lastMs) / (1000 * 60 * 60));
  return { lastBackup: lastDate, hoursAgo };
}

function formatDate(date: Date | null): string {
  if (!date) return "";
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Baghdad",
  }).format(date);
}

export function escapeCSV(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  //  الأرقامُ لاتينية في الملفّ (§4.hg) — ولو كُتبت في القاعدة هنديّة.
  const str = toEnglishDigits(String(value));
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export type BackupFilter = {
  type: "all" | "today" | "branch" | "branch_today";
  branchId?: number;
};

async function generatePatientCSV(filter: BackupFilter = { type: "all" }): Promise<{ csv: string; count: number; filterDescription: string }> {
  let allPatients = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      address: patients.address,
      age: patients.age,
      weight: patients.weight,
      height: patients.height,
      referralSource: patients.referralSource,
      referralNotes: patients.referralNotes,
      medicalCondition: patients.medicalCondition,
      injuryCause: patients.injuryCause,
      injuryDate: patients.injuryDate,
      injuryType: patients.injuryType,
      injuryArea: patients.injuryArea,
      generalNotes: patients.generalNotes,
      branchId: patients.branchId,
      isAmputee: patients.isAmputee,
      amputationSite: patients.amputationSite,
      prostheticType: patients.prostheticType,
      siliconType: patients.siliconType,
      siliconSize: patients.siliconSize,
      suspensionSystem: patients.suspensionSystem,
      footType: patients.footType,
      footSize: patients.footSize,
      kneeJointType: patients.kneeJointType,
      isPhysiotherapy: patients.isPhysiotherapy,
      diseaseType: patients.diseaseType,
      treatmentType: patients.treatmentType,
      isMedicalSupport: patients.isMedicalSupport,
      supportType: patients.supportType,
      injurySide: patients.injurySide,
      totalCost: patients.totalCost,
      createdAt: patients.createdAt,
      branchName: branches.name,
    })
    .from(patients)
    .leftJoin(branches, eq(patients.branchId, branches.id))
    //  **والمحذوفُ خارج النسخة البريدية** (ترحيل ٠٦٨): هذه **تقريرٌ يُقرأ**
    //  لا آليّةُ استرجاع — والاسترجاعُ من صفوف القاعدة نفسِها، وهي باقيةٌ
    //  كما هي. فملفٌّ أخرجه المالكُ من النظام لا يعود إليه كلَّ ليلةٍ في
    //  «جميع المرضى» ولا تدخل كلفتُه مجاميعَ الفروع.
    .where(activePatientDrizzle());

  let filterDescription = "جميع المرضى";

  if (filter.type === "today" || filter.type === "branch_today") {
    const baghdadOffset = 3 * 60 * 60 * 1000;
    const baghdadNow = new Date(Date.now() + baghdadOffset);
    const todayStr = baghdadNow.toISOString().split("T")[0];
    const todayStart = new Date(todayStr + "T00:00:00Z");
    const todayStartUTC = new Date(todayStart.getTime() - baghdadOffset);
    const todayEndUTC = new Date(todayStartUTC.getTime() + 24 * 60 * 60 * 1000);
    const dateFormatted = new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Baghdad" }).format(baghdadNow);

    if (filter.type === "today") {
      allPatients = allPatients.filter(p => {
        if (!p.createdAt) return false;
        const t = new Date(p.createdAt).getTime();
        return t >= todayStartUTC.getTime() && t < todayEndUTC.getTime();
      });
      filterDescription = `مرضى اليوم (${dateFormatted})`;
    } else if (filter.branchId) {
      const branchName = allPatients.find(p => p.branchId === filter.branchId)?.branchName || "فرع غير معروف";
      allPatients = allPatients.filter(p => {
        if (!p.createdAt) return false;
        if (p.branchId !== filter.branchId) return false;
        const t = new Date(p.createdAt).getTime();
        return t >= todayStartUTC.getTime() && t < todayEndUTC.getTime();
      });
      filterDescription = `مرضى اليوم لفرع: ${branchName} (${dateFormatted})`;
    }
  } else if (filter.type === "branch" && filter.branchId) {
    const branchName = allPatients.find(p => p.branchId === filter.branchId)?.branchName || "فرع غير معروف";
    allPatients = allPatients.filter(p => p.branchId === filter.branchId);
    filterDescription = `جميع مرضى فرع: ${branchName}`;
  }

  const headers = [
    "رقم المريض", "الاسم", "الهاتف", "العنوان", "العمر", "الوزن", "الطول",
    "الجهة المحول منها", "ملاحظات الإحالة", "الحالة الطبية", "سبب الإصابة",
    "تاريخ الإصابة", "نوع الإصابة", "منطقة الإصابة", "ملاحظات عامة", "الفرع",
    "حالة بتر", "موقع البتر", "نوع الطرف", "نوع السليكون", "حجم السليكون",
    "نظام التعليق", "نوع القدم", "حجم القدم", "نوع مفصل الركبة", "علاج طبيعي",
    "نوع المرض", "نوع العلاج", "مساند طبية", "نوع المسند", "جهة الإصابة",
    "التكلفة الكلية", "تاريخ التسجيل",
  ];

  const rows = allPatients.map((p) => [
    p.id, escapeCSV(p.name), escapeCSV(p.phone), escapeCSV(p.address),
    escapeCSV(p.age), escapeCSV(p.weight), escapeCSV(p.height),
    escapeCSV(p.referralSource), escapeCSV(p.referralNotes),
    escapeCSV(p.medicalCondition), escapeCSV(p.injuryCause),
    escapeCSV(p.injuryDate), escapeCSV(p.injuryType), escapeCSV(p.injuryArea),
    escapeCSV(p.generalNotes), escapeCSV(p.branchName),
    p.isAmputee ? "نعم" : "لا", escapeCSV(p.amputationSite),
    escapeCSV(p.prostheticType), escapeCSV(p.siliconType), escapeCSV(p.siliconSize),
    escapeCSV(p.suspensionSystem), escapeCSV(p.footType), escapeCSV(p.footSize),
    escapeCSV(p.kneeJointType), p.isPhysiotherapy ? "نعم" : "لا",
    escapeCSV(p.diseaseType), escapeCSV(p.treatmentType),
    p.isMedicalSupport ? "نعم" : "لا", escapeCSV(p.supportType),
    escapeCSV(p.injurySide), p.totalCost || 0, formatDate(p.createdAt),
  ]);

  const BOM = "\uFEFF";
  const csvContent = BOM + [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
  return { csv: csvContent, count: allPatients.length, filterDescription };
}

async function sendBackupEmail(filter: BackupFilter = { type: "all" }): Promise<{ success: boolean; count?: number; filterDescription?: string; reason?: string }> {
  const mail = mailCredentials();

  if (!mail) {
    console.error("[Backup] Missing GMAIL_USER or GMAIL_APP_PASSWORD");
    return { success: false, reason: MAIL_MISSING_REASON };
  }

  try {
    const { csv: csvContent, count, filterDescription } = await generatePatientCSV(filter);
    const now = new Date();
    const baghdadDate = getBaghdadDateString();

    const transporter = ownerMailTransport(mail);

    await transporter.sendMail({
      from: mail.user,
      to: BACKUP_EMAIL,
      subject: toEnglishDigits(`نسخة احتياطية - ${filterDescription} - ${baghdadDate}`),
      html: toEnglishDigits(`
        <div dir="rtl" style="font-family: Arial, sans-serif;">
          <h2>نسخة احتياطية</h2>
          <p>مرفق ملف CSV يحتوي على بيانات المرضى.</p>
          <p><strong>الفلتر:</strong> ${filterDescription}</p>
          <p><strong>عدد المرضى:</strong> ${count}</p>
          <p><strong>تاريخ النسخة:</strong> ${baghdadDate}</p>
          <p><strong>الوقت:</strong> ${new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Baghdad" }).format(now)}</p>
          <hr>
          <p style="color: #666; font-size: 12px;">هذه رسالة تلقائية من نظام إدارة مراكز الدكتور ياسر الساعدي</p>
        </div>
      `),
      attachments: [{
        filename: `patients_backup_${baghdadDate}.csv`,
        content: csvContent,
        contentType: "text/csv; charset=utf-8",
      }],
    });

    console.log(`[Backup] Email sent to ${BACKUP_EMAIL} at ${formatDate(now)} - ${filterDescription} (${count} patients)`);
    if (filter.type === "all") await recordBackupSent(now);
    return { success: true, count, filterDescription };
  } catch (error) {
    console.error("[Backup] Failed to send email:", error);
    return { success: false, reason: mailFailureReason(error) };
  }
}


export interface NightlyBranchRow {
  name: string;
  worked: number;
  spent: number;
  remaining: number;
  prosthetics: number;
  physiotherapy: number;
}

export interface NightlyReportData {
  date: string;
  branches: NightlyBranchRow[];
  totals: Omit<NightlyBranchRow, "name">;
}

export async function getNightlyReportData(): Promise<NightlyReportData> {
  const allBranches = await db.select().from(branches);
  const sortedBranches = sortBranchesForDisplay(allBranches); //  بترتيب العرض الواحد (§4.gt)

  const patientStats = await db
    .select({
      branchId: patients.branchId,
      totalCost: sql<string>`COALESCE(SUM(${patients.totalCost}), 0)`,
      amputeeCount: sql<string>`COUNT(CASE WHEN ${patients.isAmputee} = true THEN 1 END)`,
      physioCount: sql<string>`COUNT(CASE WHEN ${patients.isPhysiotherapy} = true THEN 1 END)`,
    })
    .from(patients)
    .where(activePatientDrizzle())
    .groupBy(patients.branchId);

  const paymentStats = await db
    .select({
      branchId: payments.branchId,
      totalPaid: sql<string>`COALESCE(SUM(${payments.amount}), 0)`,
    })
    .from(payments)
    .where(belongsToActivePatientSql("payments"))
    .groupBy(payments.branchId);

  const expenseStats = await db
    .select({
      branchId: expenses.branchId,
      totalExpenses: sql<string>`COALESCE(SUM(${expenses.amount}), 0)`,
    })
    .from(expenses)
    .groupBy(expenses.branchId);

  const patientMap = new Map(patientStats.map(r => [r.branchId, r]));
  const paymentMap = new Map(paymentStats.map(r => [r.branchId, r]));
  const expenseMap = new Map(expenseStats.map(r => [r.branchId, r]));

  const debtsBy = new Map<number, number>();
  await Promise.all(sortedBranches.map(async (b) => { debtsBy.set(b.id, await storage.getDebtsTotal(b.id)); }));

  let totalWorked = 0, totalSpent = 0, totalRemaining = 0;
  let totalProsthetics = 0, totalPhysiotherapy = 0;

  const branchRows: NightlyBranchRow[] = sortedBranches.map(branch => {
    const ps = patientMap.get(branch.id);
    const py = paymentMap.get(branch.id);
    const ex = expenseMap.get(branch.id);

    const worked = Number(py?.totalPaid ?? 0);
    const spent = Number(ex?.totalExpenses ?? 0);
    //  «المتبقّي» = «الديون» بفرع القيد (§4.bo) — كان كلفةَ فرع التسجيل ناقصَ دفع فرع القبض.
    const remaining = debtsBy.get(branch.id) ?? 0;
    const prosthetics = Number(ps?.amputeeCount ?? 0);
    const physiotherapy = Number(ps?.physioCount ?? 0);

    totalWorked += worked;
    totalSpent += spent;
    totalRemaining += remaining;
    totalProsthetics += prosthetics;
    totalPhysiotherapy += physiotherapy;

    return { name: branch.name, worked, spent, remaining, prosthetics, physiotherapy };
  });

  return {
    date: getBaghdadDateString(),
    branches: branchRows,
    totals: {
      worked: totalWorked,
      spent: totalSpent,
      //  والمجموعُ «ديونُ» المركز كلّه كصفحة «الديون» — مدينٌ في فرعٍ ودائنٌ في آخر لا يتقاصّان.
      remaining: await storage.getDebtsTotal(),
      prosthetics: totalProsthetics,
      physiotherapy: totalPhysiotherapy,
    },
  };
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("ar-IQ-u-nu-latn").format(amount) + " د.ع";
}

async function generateNightlyReportHTML(): Promise<string> {
  const now = new Date();
  const data = await getNightlyReportData();

  const rows = data.branches.map(b => `
      <tr>
        <td style="padding:8px 12px;border:1px solid #ddd;font-weight:bold">${b.name}</td>
        <td style="padding:8px 12px;border:1px solid #ddd;text-align:center;color:#1a7a3a">${formatCurrency(b.worked)}</td>
        <td style="padding:8px 12px;border:1px solid #ddd;text-align:center;color:#c0392b">${formatCurrency(b.spent)}</td>
        <td style="padding:8px 12px;border:1px solid #ddd;text-align:center;color:#2980b9">${formatCurrency(b.remaining)}</td>
        <td style="padding:8px 12px;border:1px solid #ddd;text-align:center">${b.prosthetics}</td>
        <td style="padding:8px 12px;border:1px solid #ddd;text-align:center">${b.physiotherapy}</td>
      </tr>`).join("");

  const timeStr = new Intl.DateTimeFormat("ar-IQ-u-nu-latn", {
    hour: "2-digit", minute: "2-digit", timeZone: "Asia/Baghdad",
  }).format(now);

  return `
    <div dir="rtl" style="font-family:Arial,sans-serif;max-width:800px;margin:0 auto">
      <h2 style="color:#2c3e50">التقرير الليلي - مراكز الأطراف الاصطناعية</h2>
      <p><strong>التاريخ:</strong> ${data.date} &nbsp;&nbsp; <strong>الوقت:</strong> ${timeStr}</p>
      <table style="width:100%;border-collapse:collapse;margin-top:16px">
        <thead>
          <tr style="background:#2c3e50;color:#fff">
            <th style="padding:10px 12px;border:1px solid #ddd;text-align:right">الفرع</th>
            <th style="padding:10px 12px;border:1px solid #ddd">المحصّل</th>
            <th style="padding:10px 12px;border:1px solid #ddd">المصروف</th>
            <th style="padding:10px 12px;border:1px solid #ddd">المتبقي</th>
            <th style="padding:10px 12px;border:1px solid #ddd">أطراف اصطناعية</th>
            <th style="padding:10px 12px;border:1px solid #ddd">علاج طبيعي</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
          <tr style="background:#ecf0f1;font-weight:bold">
            <td style="padding:8px 12px;border:1px solid #ddd">الإجمالي</td>
            <td style="padding:8px 12px;border:1px solid #ddd;text-align:center;color:#1a7a3a">${formatCurrency(data.totals.worked)}</td>
            <td style="padding:8px 12px;border:1px solid #ddd;text-align:center;color:#c0392b">${formatCurrency(data.totals.spent)}</td>
            <td style="padding:8px 12px;border:1px solid #ddd;text-align:center;color:#2980b9">${formatCurrency(data.totals.remaining)}</td>
            <td style="padding:8px 12px;border:1px solid #ddd;text-align:center">${data.totals.prosthetics}</td>
            <td style="padding:8px 12px;border:1px solid #ddd;text-align:center">${data.totals.physiotherapy}</td>
          </tr>
        </tbody>
      </table>
      <p style="margin-top:16px;color:#666;font-size:12px">هذه رسالة تلقائية من نظام إدارة مراكز الدكتور ياسر الساعدي</p>
    </div>`;
}

async function sendNightlyReport(): Promise<void> {
  const mail = mailCredentials();

  if (!mail) {
    console.error("[Report] Missing GMAIL_USER or GMAIL_APP_PASSWORD");
    return;
  }

  try {
    const html = await generateNightlyReportHTML();
    const baghdadDate = getBaghdadDateString();

    const transporter = ownerMailTransport(mail);

    await transporter.sendMail({
      from: mail.user,
      to: BACKUP_EMAIL,
      subject: toEnglishDigits(`التقرير الليلي - ${baghdadDate}`),
      html: toEnglishDigits(html),
    });

    console.log(`[Report] Nightly report sent for ${baghdadDate}`);
  } catch (error) {
    console.error("[Report] Failed to send nightly report:", error);
  }
}

/** مهمّةُ النسخة الليلية — مفصولةٌ عن المؤقّت لتُختبَر كما تعمل. */
export async function runDailyBackupJob(): Promise<void> {
  const today = getBaghdadDateString();

  // الحجز أولاً: مثيل واحد فقط يرسل مهما تعدّدت الخوادم على القاعدة.
  if (!(await claimDailyJob("last_daily_backup_date"))) {
    console.log(`[Backup] Already sent today (${today}) - skipping`);
    return;
  }

  console.log(`[Backup] Sending scheduled daily backup for ${today}...`);
  const result = await sendBackupEmail();
  if (result.success) {
    console.log(`[Backup] Daily backup completed (${result.count} patients)`);
  } else {
    // فشل الإرسال: نُطلق الحجز كي تعيد المحاولةُ التالية الإرسال — **ويعلم المالك** (§4.km).
    await releaseDailyJob("last_daily_backup_date");
    await notifyOwnerMailFailed("backup", today, result.reason);
  }
}

/** مهمّةُ تقرير الدخل الليلي. */
export async function runDailyIncomeJob(): Promise<void> {
  if (!(await claimDailyJob("last_daily_income_date"))) {
    console.log("[DailyIncome] Already sent today - skipping");
    return;
  }
  const { sendDailyIncomeEmail } = await import("./daily_income");
  console.log("[DailyIncome] Sending nightly income briefing...");
  const result = await sendDailyIncomeEmail();
  if (!result?.success) {
    await releaseDailyJob("last_daily_income_date");
    await notifyOwnerMailFailed("income", getBaghdadDateString(), result?.reason);
  }
}

export async function initBackupScheduler(): Promise<void> {
  cron.schedule("55 20 * * *", runDailyBackupJob, { timezone: "UTC" });

  // Daily income briefing: 23:00 Baghdad time = 20:00 UTC
  cron.schedule("0 20 * * *", runDailyIncomeJob, { timezone: "UTC" });

  console.log("[Backup] Scheduler initialized - daily backup at 23:55 and daily income briefing at 23:00 Baghdad time");
}

export async function sendManualBackup(filter: BackupFilter = { type: "all" }): Promise<{ success: boolean; count?: number; filterDescription?: string; reason?: string }> {
  console.log(`[Backup] Sending manual backup (filter: ${filter.type})...`);
  return await sendBackupEmail(filter);
}
