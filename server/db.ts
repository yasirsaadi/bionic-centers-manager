import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "@shared/schema";
import { resolveDatabaseUrl, assertDatabaseSafeForEntryPoint } from "./db_url";

const { Pool } = pg;

//  **الأسبقيةُ لم تتغيّر بحرف** — `EXTERNAL_DATABASE_URL || DATABASE_URL` كما
//  كانت، لكنّها صارت تُقرأ من مكانٍ واحد (`./db_url`) يقرؤه حارسُ الاختبارات
//  نفسُه. فلا نسختان تنحرفان: كان الحارسُ يفحص متغيّراً والمسبحُ يستعمل آخر.
const connectionString = resolveDatabaseUrl(process.env);

if (!connectionString) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

//  ══ **الحارسُ قبل المسبح — لا بعده** ══════════════════════════════════════
//  يرمي **قبل** `new Pool(...)`، فلا اتّصالَ يُفتَح ولا استعلامَ يُنفَّذ على
//  قاعدةٍ حيّة حين تكون العمليةُ اختباراً. وهو اختباريٌّ وحده: خارجَ نقطة
//  دخولِ `*.test.ts` يمرّ دائماً، فلا يتغيّر تشغيلُ التطوير ولا الإنتاج ولا
//  البناء بحرف.
//
//  **وهذا هو خطُّ الدفاع المعتمَد** — لا الحُرّاسُ المحلّيّون في الاختبارات:
//  تلك تفحص `DATABASE_URL` وحده بينما المسبحُ قد يستعمل `EXTERNAL_DATABASE_URL`.
assertDatabaseSafeForEntryPoint({ env: process.env, argv: process.argv });

//  ══ مهلةُ اقتناء اتّصال — لا انتظارَ أبديّ عند تشبّع المِجمَع (تصحيحٌ
//  إنتاجيّ، ٢٠٢٦-٠٩-١٢) ═══════════════════════════════════════════════════
//  بلا هذا الخيار تنتظر `pool.connect()`/`pool.query()`/`db.transaction()`
//  اتّصالاً متاحاً **إلى الأبد** إن كانت كلُّ الاتّصالات العشرة (الافتراضيّ)
//  مشغولةً بطلباتٍ أخرى — مُثبَتٌ حيّاً: تشبّعُ المِجمَع عمداً كان يُعلِّق
//  تعديلَ مقالة معرفة ١٢ث فأكثر بلا أيّ ردّ، وتحريرُ اتّصالٍ واحد فقط كان
//  يُنجز الطلبَ المعلَّق فوراً. القيمةُ محافِظةٌ عمداً — أقلّ من مهلة العميل
//  الحالية لحفظ مقالةٍ (١٥ث، `client/src/pages/ai_knowledge_admin_save.ts`)
//  بهامشٍ واضح، فيصل ردٌّ حقيقيّ («الخادم مشغول») غالباً قبل يأس المتصفّح.
//  ولا تُغيَّر أسبقيةُ رابط القاعدة ولا حارسُ أمانها — هذا خيارٌ إضافيّ على
//  الكائن نفسِه فقط.
//
//  ══ ثابتٌ واحد لمِجمَعين ═══════════════════════════════════════════════
//  مخزنُ الجلسات (`server/replit_integrations/auth/replitAuth.ts`) يملك
//  مِجمَعاً منفصلاً يمرّ به **كلُّ** طلبٍ مصادَق قبل أن يبلغ أيَّ مسار — فلو
//  بقي بلا مهلة لبقي بابُ التعليق الأبديّ مفتوحاً قبل هذا المِجمَع أصلاً.
//  القيمةُ مُصدَّرة فيقرؤها الاثنان من مصدرٍ واحد ولا ينحرفان.
export const DB_CONNECTION_TIMEOUT_MS = 8_000;
//  **عشرون اتّصالاً لا عشرة** (فحصُ البطء ٢٠٢٦-١٢-٠٣، §4.if): الافتراضيُّ ١٠ فتقف الطلباتُ في طابورٍ وقتَ الذروة (كلُّ كتابةٍ تُحدِّث كلَّ صفحةٍ مفتوحة).
//  وNeon يتّسع لأكثرَ من ذلك بكثير. ويُغيَّر بلا نشرٍ بـ`DB_POOL_MAX`.
export const DB_POOL_MAX = Math.max(5, Math.min(50, Number(process.env.DB_POOL_MAX) || 20));
export const pool = new Pool({ connectionString, connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS, max: DB_POOL_MAX });

// Idle clients can emit errors when the backend (Neon) drops a connection
// after a network blip or maintenance. Without a listener pg surfaces this
// as an uncaught error event and the whole process exits with status 1.
// Log it instead; the pool discards the dead client and reconnects on the
// next query.
pool.on("error", (err) => {
  console.error("[db] Unexpected error on idle PostgreSQL client:", err);
});

// ══ عتبتا التشابه — مكتوبتان لا متروكتان للافتراض ═══════════════════════
// عاملا `pg_trgm` (`%` و`%>`) يقرآن عتبتيهما من إعدادَي الجلسة، فقيمتهما
// جزءٌ من سلوك البحث لا تفصيلٌ في القاعدة. وتركُهما على الافتراضي يعني أن
// تغييراً في إعدادات الخادم يبدّل ما يجده الموظّف بلا سطرٍ في هذا الريبو.
//
//   · `similarity_threshold = 0.3` (الافتراضي) — للتشابه على الاسم كلّه.
//   · `word_similarity_threshold = 0.5` — **دون الافتراضي ٠٫٦ عمداً**:
//     «مصطفاى» مقابل «مصطفى» = ٠٫٥٧، فحرفٌ زائدٌ في وسط الكلمة كان يسقط.
//     و٠٫٥ لا تفتح البابَ للبعيد: «حسين» مقابل «حسن» = ٠٫٤٠ فتبقى خارجاً.
//
// وتُضبط لكلّ اتّصالٍ جديد لا مرّةً على القاعدة: `ALTER DATABASE` يسري على
// الجلسات اللاحقة وحدها ويحتاج ملكية، وهذا يسري على كل اتّصالٍ يفتحه المسبح
// مهما كان صاحبُه — وفشلُه لا يعطّل شيئاً، فالبحث يبقى يعمل بالافتراضي.
pool.on("connect", (client) => {
  client
    .query("SET pg_trgm.similarity_threshold = 0.3; SET pg_trgm.word_similarity_threshold = 0.5")
    .catch((err) => console.error("[db] could not set pg_trgm thresholds:", err?.message ?? err));
});

export const db = drizzle(pool, { schema });
