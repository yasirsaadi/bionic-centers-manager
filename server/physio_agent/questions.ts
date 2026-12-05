// نصُّ «استئناف الكتابة» بعد إعادة التشغيل في منتصفها (نقطةُ `submitted`، §4.it) — هنا لا في `prompts.ts`.
// (و«أسئلةُ الخادم الحتمية» تقاعدت بقرار المالك ٢٠٢٦-١٢-٠٥ — §4.iw: ما كان يُسأل تنبيهٌ أوّلَ الخطّة.)

/** أوّلُ رسالةٍ للكاتب بعد إعادة التشغيل وقد قُدّمت خطّتُه قبلها (نقطةُ `submitted`): تقديمُه السابق (منقّىً) وردُّ الخادم عليه الآن. */
export const resumeRewriteNote = (previousSubmission: unknown, serverReply: string): string =>
  `RESUMED JOB: the job restarted after you had already called submit_plan. Your previous submission (DATA, redacted):\n${JSON.stringify(previousSubmission)}\n`
  + `The server re-checked it now and replied (DATA):\n${serverReply}\nSubmit a corrected plan with submit_plan (keep what was not flagged).`;
