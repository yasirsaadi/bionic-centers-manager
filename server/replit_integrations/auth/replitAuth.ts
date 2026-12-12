import session from "express-session";
import type { Express, RequestHandler } from "express";
import connectPg from "connect-pg-simple";
import pg from "pg";
import { resolveDatabaseUrl } from "../../db_url";
//  الاستيرادُ من `../../db` مقصودٌ لأمرين: الثابتُ المشترك أدناه، **وترتيبُ
//  التحميل** — جسمُ `db.ts` (ومنه حارسُ أمان القاعدة للاختبارات) يُنفَّذ
//  قبل أن يُبنى مِجمَعُ الجلسات هنا، فلا يُفتَح مِجمَعٌ ثانٍ على قاعدةٍ رفضها
//  الحارسُ للأوّل.
import { DB_CONNECTION_TIMEOUT_MS } from "../../db";
import { TRUST_PROXY } from "../../net/trust_proxy";

// ══ مِجمَعُ مخزن الجلسات — منفصلٌ كما كان، لكن مقيَّدٌ وقانونيّ (تصحيحٌ
// إنتاجيّ، ٢٠٢٦-٠٩-١٢) ═══════════════════════════════════════════════════
// كان `connect-pg-simple` يبني مِجمَعَه **الخاصّ** من `process.env.DATABASE_URL`
// الخام — بمعزلٍ عن أسبقية `EXTERNAL_DATABASE_URL || DATABASE_URL` التي
// يقرؤها `server/db.ts` (فقد يخدم المخزنُ قاعدةً غير التي يخدمها التطبيق)،
// **وبلا مهلةِ اقتناءِ اتّصال**. وكلُّ طلبٍ مصادَق يمرّ بهذا المخزن قبل أن
// يبلغ أيَّ مسار أو أيَّ حمايةٍ في المِجمَع الرئيسيّ — فتشبّعُه أو تعثّرُ
// الاتّصال به كان يُعلِّق الطلبَ إلى الأبد **قبل** أن يبدأ أصلاً.
//
// يبقى المِجمَعُ منفصلاً (لا يزاحم استعلاماتِ التطبيق على اتّصالاتها —
// نفسُ نموذج الموارد السابق)، لكنّه صار:
//   · يقرأ الرابطَ من `resolveDatabaseUrl` نفسِها التي يقرأ منها `db.ts` —
//     قرارٌ واحد لا اثنان؛
//   · مقيَّداً بـ`DB_CONNECTION_TIMEOUT_MS` نفسِها — فتعذّرُ الاقتناء ضمن
//     المهلة يُرفَض خطأً حقيقياً يصل `express-session`، وهي تمرّره إلى
//     `next(err)` فيُنهيه وسيطُ الأخطاء العامّ بردٍّ فعليّ بدل انتظارٍ أبديّ.
// **ولا يُطبَع الرابطُ ولا يُصدَّر** — الكائنُ وحده يُصدَّر ليُختبَر سلوكُه.
const sessionConnectionString = resolveDatabaseUrl(process.env);
if (!sessionConnectionString) {
  //  لا يُبلَغ عملياً — `db.ts` يرمي قبل هذا السطر بالرسالة نفسِها — لكنّه
  //  يمنع أن يسقط `connectionString` صامتاً إلى افتراضات `pg` من البيئة.
  throw new Error("DATABASE_URL must be set. Did you forget to provision a database?");
}
export const sessionPool = new pg.Pool({
  connectionString: sessionConnectionString,
  connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS,
});
//  `connect-pg-simple` يركّب هذا المستمعَ على المِجمَع الذي يبنيه هو فقط؛ ومع
//  مِجمَعٍ مُمرَّر تصير المسؤوليةُ هنا — نفسُ سبب المستمع في `server/db.ts`:
//  عميلٌ خامل يسقط اتّصالُه يجب ألّا يُسقط العملية.
sessionPool.on("error", (err) => {
  console.error("[session-store] Unexpected error on idle PostgreSQL client:", err);
});

/** أقلُّ ما بين كتابتَي تمديدٍ للجلسة نفسِها (§4.if). */
export const SESSION_TOUCH_EVERY_MS = 5 * 60 * 1000;

/**
 * مدّةُ جلسة الموظّف من آخر نشاط — ٣٠ يوماً (طلبُ المالك ٢٠٢٦-١٢-١٢: «خليها على الأقل أسبوع»).
 * كانت يوماً واحداً من آخر نشاط، فكلُّ مَن لم يفتح التطبيقَ يوماً (الجمعةُ والعطلةُ والدوامُ المتباعد)
 * يُخرَج ويُطلب منه الدخول ثانيةً. والجلسةُ ما تزال منزلقة: كلُّ استعمالٍ يمدّها ٣٠ يوماً أخرى،
 * والخروجُ اليدويّ وتعطيلُ الحساب وسحبُ الفروع يُنهيها في الحال كما كان.
 */
export const STAFF_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function getSession() {
  // Sliding (rolling) session: expires 30 days after the LAST activity, and the
  // expiry is refreshed while the user is active (store write throttled — §4.if).
  const sessionTtl = STAFF_SESSION_TTL_MS;
  const pgStore = connectPg(session);

  // ══ لا يُسمَّم فحصُ الجدول بأوّل فشل ═══════════════════════════════════
  // `connect-pg-simple` يحفظ وعدَ «تأكّد من وجود الجدول» مرّةً واحدة ولا
  // يعيد المحاولة: لو رُفض أوّلُ استعلامٍ بعد الإقلاع (اقتناءٌ تجاوز المهلة
  // الجديدة، أو إقلاعٌ بارد للقاعدة) لبقي الوعدُ المرفوض محفوظاً وفشلت **كلُّ**
  // الجلسات حتى إعادة التشغيل. قبل المهلة كان هذا الفشلُ الأوّل يتعلّق بلا
  // نهاية بدل أن يُرفَض — فالمهلةُ الجديدة هي ما يجعل هذا المسارَ ممكناً،
  // وهذا الغلافُ هو ما يمنعه: وعدٌ مرفوض يُنسى فتُعاد المحاولة مع الطلب
  // التالي. النجاحُ يُحفَظ كما كان تماماً.
  //  الدالّتان `_ensureSessionStoreTable`/`_rawEnsureSessionStoreTable` جزءٌ من
  //  شيفرة المكتبة (`node_modules/connect-pg-simple/index.js`) لكنّهما غيرُ
  //  مُعلَنتين في تعريفات `@types/connect-pg-simple` — فالنداءُ عبر `any` هنا
  //  مقصود، ويحرسه اختبارٌ حيّ يُسمِّم المِجمَع قبل أوّل استعلامٍ ثم يثبت
  //  التعافي (`npm run test:session-store-pool`).
  class ResilientPgStore extends pgStore {
    private tableEnsured?: Promise<void>;
    async _ensureSessionStoreTable(noTableCreation?: boolean): Promise<void> {
      if (noTableCreation) return;
      if (!this.tableEnsured) {
        this.tableEnsured = (this as any)._rawEnsureSessionStoreTable().catch((err: unknown) => {
          this.tableEnsured = undefined;
          throw err;
        });
      }
      return this.tableEnsured;
    }
    //  ══ تمديدُ الصلاحية مرّةً كلَّ خمس دقائق لا مع كلّ طلب (فحصُ البطء ٢٠٢٦-١٢-٠٣، §4.if) ══
    //  `rolling` مع `resave: false` يجعل المكتبةَ تكتب `UPDATE sessions SET expire` بعد **كلّ** طلبٍ لم يغيّر الجلسة —
    //  فكلُّ فتحِ صفحةٍ بعشرة استعلامات كان عشرَ كتاباتٍ في القاعدة. والجلسةُ ٣٠ يوماً من آخر نشاط، فتأخيرُ تمديدها خمسَ دقائق
    //  لا يُخرج نشِطاً؛ والكتابةُ التي تغيّر الجلسة (`set`) لا تمرّ من هنا فتبقى فورية. والخريطةُ في ذاكرة النسخة وحدها.
    private touchedAt = new Map<string, number>();
    touch(sid: string, sess: any, fn?: (err?: unknown) => void): void {
      const now = Date.now();
      const last = this.touchedAt.get(sid);
      if (last !== undefined && now - last < SESSION_TOUCH_EVERY_MS) { fn?.(); return; }
      if (this.touchedAt.size >= 50_000) this.touchedAt.clear();
      this.touchedAt.set(sid, now);
      (pgStore.prototype as any).touch.call(this, sid, sess, (err?: unknown) => {
        if (err) this.touchedAt.delete(sid);
        fn?.(err);
      });
    }
    destroy(sid: string, fn?: (err?: unknown) => void): void {
      this.touchedAt.delete(sid);
      (pgStore.prototype as any).destroy.call(this, sid, fn);
    }
  }

  const sessionStore = new ResilientPgStore({
    pool: sessionPool,
    createTableIfMissing: true,
    ttl: Math.floor(sessionTtl / 1000), // `connect-pg-simple` يقرأ ttl بالثواني (احتياطٌ لجلسةٍ بلا تاريخ انتهاء في الكعكة)
    tableName: "sessions",
  });

  return session({
    secret: process.env.SESSION_SECRET!,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true, // refresh cookie + store expiry on every response
    cookie: {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: sessionTtl,
    },
  });
}

/**
 * **الجلساتُ القائمة تأخذ المدّةَ الجديدة** (§4.js — مراجعةُ Codex على #940): `express-session` يُعيد من المخزن `originalMaxAge`
 * الذي وُلدت به الجلسة، والتمديدُ المنزلق يستعمله — فجلسةٌ وُلدت بيومٍ تبقى يوماً حتى يخرج صاحبُها ويدخل. فتُرفع هنا مرّةً
 * في كلّ طلب إلى `STAFF_SESSION_TTL_MS` (ضبطُ `maxAge` يكتب `originalMaxAge` معه)، وتُرسَل الكعكةُ بتاريخها الجديد ويمدّ التمديدُ الصفَّ في المخزن.
 */
export const upgradeSessionLifetime: RequestHandler = (req, _res, next) => {
  const cookie = (req.session as any)?.cookie;
  if (cookie && cookie.originalMaxAge !== STAFF_SESSION_TTL_MS) cookie.maxAge = STAFF_SESSION_TTL_MS;
  next();
};

export async function setupAuth(app: Express) {
  //  بالشبكات لا بعدد القفزات — فيصير `req.ip` جهازَ الموظّف لا حافّةَ Cloudflare (§4.bq).
  app.set("trust proxy", TRUST_PROXY);
  app.use(getSession());
  app.use(upgradeSessionLifetime);
}

export const isAuthenticated: RequestHandler = async (req, res, next) => {
  const branchSession = (req.session as any)?.branchSession;
  if (!branchSession) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  return next();
};
