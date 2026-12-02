/* Bionic Centers — service worker.
 *
 * Strategy:
 *
 *   App shell (HTML navigation):
 *     network-first, fall back to cached index.html, then offline page.
 *     Network-first means a deploy is picked up the next time the user
 *     opens the app online — no stale UI sticking around.
 *
 *   Static assets (JS / CSS / fonts / images):
 *     stale-while-revalidate. We hand the user the cached copy
 *     immediately for snappy load, then refresh the cache in the
 *     background. Vite hashes filenames so a new deploy is a brand-
 *     new URL anyway — no risk of serving an outdated bundle to a
 *     fresh HTML.
 *
 *   API requests (/api/*):
 *     never cached. The app needs live data; cached financial info
 *     would be dangerous.
 *
 * Cache versioning:
 *   The CACHE_VERSION constant must be bumped on every release.
 *   A bump triggers cleanup of every prior cache in `activate`.
 *
 * Install / activate:
 *   skipWaiting + clients.claim so the new SW takes over the moment
 *   it activates, instead of waiting for every tab to close.
 */

const CACHE_VERSION = "v6-2026-12-02";
const CACHE_NAME = `bionic-center-${CACHE_VERSION}`;
const OFFLINE_URL = "/offline.html";

const PRECACHE_URLS = [
  "/",
  OFFLINE_URL,
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/favicon.png",
];

// Install: cache the shell, then become the active SW immediately.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      //  **لا `skipWaiting` هنا** (مراجعةُ ترحيل ٢١٢): كان كلُّ تبديلٍ لهذا الملفّ يفعّل الجديدَ فوراً، فيصل `controllerchange` كلَّ نافذةٍ مفتوحة
      //  ويعيد تحميلَها النصُّ القديم في `main.tsx` بلا سؤال — فيضيع ما يُكتب. الجديدُ ينتظر: يتفعّل حين تكون نافذتُه وحدها
      //  (`SKIP_WAITING_IF_ALONE`) أو عند الفتح التالي.
  );
});

// Activate: remove caches from previous versions, claim all clients.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      );
      // Enable navigation preload for snappier first paint.
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          /* old browsers — ignore */
        }
      }
      await self.clients.claim();
    })()
  );
});

// Helper: only cache responses we can re-serve. Skip opaque
// (cross-origin without CORS), partial (206), and errors.
function isCacheable(response) {
  return (
    response &&
    response.status === 200 &&
    (response.type === "basic" || response.type === "default")
  );
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Never intercept API traffic — clinical data must stay live.
  if (url.pathname.startsWith("/api/")) return;

  // Navigation requests (top-level page loads): network-first with
  // navigation-preload, then cache, then offline page.
  if (event.request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          // Use the preload response if available — saves a round trip.
          const preload = await event.preloadResponse;
          if (preload) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(event.request, preload.clone()).catch(() => {});
            return preload;
          }
          const network = await fetch(event.request);
          if (isCacheable(network)) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(event.request, network.clone()).catch(() => {});
          }
          return network;
        } catch {
          const cache = await caches.open(CACHE_NAME);
          const cached = await cache.match(event.request);
          return cached || (await cache.match(OFFLINE_URL));
        }
      })()
    );
    return;
  }

  // Same-origin static assets: stale-while-revalidate.
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(event.request);
        const networkPromise = fetch(event.request)
          .then((response) => {
            if (isCacheable(response)) {
              cache.put(event.request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);
        return cached || (await networkPromise) || Response.error();
      })()
    );
    return;
  }

  // Cross-origin (e.g. Google Fonts): cache-first opportunistically.
  // Failure falls through to the network-error so the request fails
  // the same way it would without the SW.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(event.request);
      if (cached) return cached;
      try {
        const network = await fetch(event.request);
        if (network && network.status === 200) {
          cache.put(event.request, network.clone()).catch(() => {});
        }
        return network;
      } catch {
        return Response.error();
      }
    })()
  );
});

// Listen for an explicit message from the client to bypass waiting.
// The client uses this when the user clicks "تحديث الآن" on the
// in-app update banner so we don't force a refresh on them.
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  //  ترحيل ٢١٢ — يتفعّل الجديدُ وحده **إن لم تكن نافذةٌ غيرُ التي طلبت** (لا تُعاد صفحةٌ يكتب فيها أحد).
  if (event.data && event.data.type === "SKIP_WAITING_IF_ALONE") {
    event.waitUntil((async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (wins.length <= 1) await self.skipWaiting();
    })());
  }
});

// ══ إشعاراتُ الهاتف والتطبيق مغلق (Web Push — ترحيل ٢١٢، §4.hl) ══════════════════════════════
// الخادمُ يرسل حمولةً قصيرة مشفّرة: { id, title, body, url }. يُعرض إشعارُ النظام دائماً (آبل تُلغي الاشتراك
// إن وصل دفعٌ بلا إشعار)، **وبلا صوت إن كانت نافذةُ التطبيق ظاهرة** — فهناك نافذةُ التطبيق وصوتُه.
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : "" }; }
  const title = (d && d.title) || "إشعار جديد";
  event.waitUntil((async () => {
    let visible = false;
    try {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      visible = wins.some((c) => c.visibilityState === "visible");
    } catch { /* */ }
    const tag = d && typeof d.tag === "string" && d.tag ? d.tag : (d && d.id ? `inbox-${d.id}` : undefined);
    //  «الوارد المباشر» (§4.hu — التكملة ٢): وسمٌ ثابت يحلّ محلّ السابق، **وينبّه** (`alert`): البديلُ الصامت لا يضيء الآيفون المقفول،
    //  والنافذةُ قد تُعدّ «ظاهرة» والهاتفُ مقفولٌ عليها — فلا يُسكَت بها.
    const alert = Boolean(d && d.alert === true && tag);
    await self.registration.showNotification(title, {
      body: (d && d.body) || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      dir: "rtl",
      lang: "ar",
      tag,
      renotify: alert,
      data: { url: (d && d.url) || "/" },
      silent: alert ? false : (visible || (d && d.silent === true)),
    });
  })());
});

// الضغطُ على الإشعار يفتح التطبيق على صفحته — نافذةٌ مفتوحة تُركَّز وتنتقل، وإلّا تُفتح جديدة. والرابطُ من الأصل نفسِه وحده.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || "/";
  let target;
  try { target = new URL(raw, self.location.origin); } catch { target = new URL("/", self.location.origin); }
  if (target.origin !== self.location.origin) target = new URL("/", self.location.origin);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const path = target.pathname + target.search + target.hash;
    for (const c of wins) {
      if (new URL(c.url).origin !== self.location.origin) continue;
      try { await c.focus(); } catch { /* */ }
      //  النافذةُ المفتوحة تنتقل داخلها (لا يضيع ما فيها) وتردّ؛ وصفحةٌ لا تسمع (الطباعة، الدخول) تُنقل بالعنوان.
      const acked = await new Promise((resolve) => {
        try {
          const ch = new MessageChannel();
          const t = setTimeout(() => resolve(false), 1500);
          ch.port1.onmessage = () => { clearTimeout(t); resolve(true); };
          c.postMessage({ type: "OPEN_URL", url: path }, [ch.port2]);
        } catch { resolve(false); }
      });
      if (acked) return;
      try { if (c.navigate) { await c.navigate(target.href); return; } } catch { /* */ }
      break;
    }
    await self.clients.openWindow(target.href);
  })());
});
