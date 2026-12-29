const CACHE_VERSION = "quran-offline-v1.1.0";
const PAGES_CACHE = "quran-mushaf-pages-v1";

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./js/data-azkar.js",
  "./js/storage.js",
  "./js/audio.js",
  "./js/app.js",
  "./data/meta.json",
  "./data/quran.json",
  "./data/tafsir.json",
  "./data/hadith.json",
  "./assets/fonts/fonts.css",
  "./assets/fonts/Iura6YBj_oCad4k1nzGBCw.woff2",
  "./assets/fonts/Iura6YBj_oCad4k1nzSBC45I.woff2",
  "./assets/fonts/Iurf6YBj_oCad4k1l4qkHrFpiQ.woff2",
  "./assets/fonts/Iurf6YBj_oCad4k1l4qkHrRpiYlJ.woff2",
  "./assets/fonts/Iurf6YBj_oCad4k1l5anHrFpiQ.woff2",
  "./assets/fonts/Iurf6YBj_oCad4k1l5anHrRpiYlJ.woff2",
  "./assets/fonts/Iurf6YBj_oCad4k1l8KiHrFpiQ.woff2",
  "./assets/fonts/Iurf6YBj_oCad4k1l8KiHrRpiYlJ.woff2",
  "./assets/fonts/J7acnpd8CGxBHp2VkaY6zp5yGw.woff2",
  "./assets/fonts/J7acnpd8CGxBHp2VkaYxzp5yGw.woff2",
  "./assets/fonts/J7acnpd8CGxBHp2VkaY_zp4.woff2",
  "./assets/fonts/J7aRnpd8CGxBHpUgtLMA7w.woff2",
  "./assets/fonts/J7aRnpd8CGxBHpUrtLMA7w.woff2",
  "./assets/fonts/J7aRnpd8CGxBHpUutLM.woff2",
  "./assets/fonts/_Xmo-Hk0rD6DbUL4_vH8Zp5q5i0.woff2",
  "./assets/fonts/_Xmo-Hk0rD6DbUL4_vH8Zp5v5i2ssg.woff2",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/icon-512-maskable.png",
  "./assets/icons/apple-touch-icon.png",
  "./assets/icons/favicon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(CORE_ASSETS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_VERSION && k !== PAGES_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Cache Mushaf page images on demand into dedicated cache
  if (url.hostname === "cdn.jsdelivr.net" && url.pathname.includes("Quran-PNG")) {
    event.respondWith(
      caches.open(PAGES_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  // Never intercept large audio streams in SW (handled by IndexedDB download manager)
  if (url.pathname.endsWith(".mp3")) return;

  // Same-origin handling: network-first for HTML/CSS/JS so updates appear instantly when online
  if (url.origin === self.location.origin) {
    const isShell = req.mode === "navigate" || /\.(html|css|js|webmanifest)$/i.test(url.pathname);
    if (isShell) {
      event.respondWith(
        fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => caches.match(req).then((c) => c || (req.mode === "navigate" ? caches.match("./index.html") : undefined)))
      );
      return;
    }

    // Cache-first for heavy static datasets, fonts, and icons
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
  }
});
