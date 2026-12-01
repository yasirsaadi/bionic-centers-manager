// **مرّةً لكلّ إشعارٍ على الجهاز** (§4.hk) — أكثرُ من نافذةٍ مفتوحة لا تُصدر الصوتَ كلٌّ منها. بلا تخزينٍ متاح: يُعلن.
//  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **مفتاحٌ واحد بآخر المُعلَن** لا مفتاحٌ لكلّ إشعار: المفاتيحُ الفردية لا تُحذف فتملأ مساحةَ التخزين بالأشهر
//  فيتعطّل كلُّ ما يُحفظ على الجهاز بصمت. والقديمةُ تُمحى مرّةً.
const ANNOUNCED_KEY = "inbox-announced";
const ANNOUNCED_KEEP = 200;
export function claimAnnouncement(id: number, store: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> | null = typeof window === "undefined" ? null : window.localStorage): boolean {
  try {
    if (!store) return true;
    const raw = store.getItem(ANNOUNCED_KEY);
    const ids: number[] = raw ? (JSON.parse(raw) as unknown[]).map(Number).filter(Number.isFinite) : [];
    if (!raw) {
      const legacy: string[] = [];
      for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k && k.startsWith(`${ANNOUNCED_KEY}:`)) legacy.push(k); }
      for (const k of legacy) { const n = Number(k.slice(ANNOUNCED_KEY.length + 1)); if (Number.isFinite(n)) ids.push(n); store.removeItem(k); }
    }
    if (ids.includes(id)) return false;
    ids.push(id);
    store.setItem(ANNOUNCED_KEY, JSON.stringify(ids.sort((a, b) => a - b).slice(-ANNOUNCED_KEEP)));
    return true;
  } catch { return true; }
}
