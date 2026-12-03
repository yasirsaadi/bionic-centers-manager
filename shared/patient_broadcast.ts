// **رسالةٌ جماعية للمرضى** (طلبُ المالك ٢٠٢٦-١٢-٠٣: «اكتب الجملة التي أريد وأضغط إرسال فتصل للكلّ»): لكلّ مريضٍ اشترى ونزّل التطبيق —
// أهليّةُ البوابة (`eligiblePatientSql`) وجهازٌ داخلٌ نشِط — في صندوقه داخل التطبيق وإشعاراً على هاتفه.
export const BROADCAST_TEXT_MAX = 500;
export const BROADCAST_KIND = "broadcast";
/** النصُّ بلا فراغات الطرفين — وخطأٌ مقروء إن فرغ أو طال. */
export function parseBroadcastText(raw: unknown): { text: string } | string {
  if (typeof raw !== "string") return "اكتب نصّ الرسالة";
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return "اكتب نصّ الرسالة";
  if (text.length > BROADCAST_TEXT_MAX) return `الرسالة أطول من ${BROADCAST_TEXT_MAX} حرف`;
  return { text };
}

/** بصمةُ صفّ الرسالة في صندوق المريض — `broadcast:<الرسالة>:<المريض>`. */
export const broadcastDedupeKey = (broadcastId: number, patientId: number) => `broadcast:${broadcastId}:${patientId}`;
/** مفتاحُ طيّ صفوف الرسالة الواحدة في الصندوق (العائلةُ ترى صفوفَ بعضها) — `null` لغير الرسائل الجماعية. */
export function broadcastGroupOf(dedupeKey: string | null | undefined): string | null {
  const m = /^broadcast:(\d+):\d+$/.exec(String(dedupeKey ?? ""));
  return m ? `broadcast:${m[1]}` : null;
}
