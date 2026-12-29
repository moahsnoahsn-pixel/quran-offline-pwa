// إدارة التخزين المحلي (LocalStorage + IndexedDB للصوتيات + Cache API لصور المصحف)

const STORAGE_KEY = "quran_offline_state_v1";
const AUDIO_DB_NAME = "quran_audio_offline_db";
const AUDIO_STORE = "surah_mp3";
export const PAGES_CACHE_NAME = "quran-mushaf-pages-v1";

export const DEFAULT_STATE = {
  settings: {
    theme: "light",           // light | sepia | dark
    fontSize: 28,             // 22..46
    readerMode: "text",       // text | pages
    textLayout: "flow",       // flow | list
    pageMode: "typeset",      // typeset | image
    reciterId: "alafasy",
    haptics: true
  },
  lastRead: {
    surah: 1,
    ayah: 1,
    page: 1,
    updatedAt: null
  },
  bookmarks: [], // { id, surah, ayah, page, note, createdAt }
  hadithBookmarks: [], // [hadithNumber, ...]
  khatma: {
    active: true,
    days: 30,
    startDate: new Date().toISOString().slice(0, 10),
    currentPage: 1,
    completedCount: 0
  },
  tasbih: {
    phrase: "سُبْحَانَ اللَّهِ",
    count: 0,
    target: 33,
    total: 0
  }
};

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
      lastRead: { ...DEFAULT_STATE.lastRead, ...(parsed.lastRead || {}) },
      bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
      hadithBookmarks: Array.isArray(parsed.hadithBookmarks) ? parsed.hadithBookmarks : [],
      khatma: { ...DEFAULT_STATE.khatma, ...(parsed.khatma || {}) },
      tasbih: { ...DEFAULT_STATE.tasbih, ...(parsed.tasbih || {}) }
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Storage save failed:", err);
  }
}

// =====================================================================
// IndexedDB for Offline Surah Audio MP3s
// =====================================================================
let dbPromise = null;

function openAudioDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(AUDIO_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE)) {
        db.createObjectStore(AUDIO_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function audioKey(reciterId, surahNum) {
  return `${reciterId}:${surahNum}`;
}

export async function getCachedAudio(reciterId, surahNum) {
  const db = await openAudioDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readonly");
    const req = tx.objectStore(AUDIO_STORE).get(audioKey(reciterId, surahNum));
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCachedAudio(reciterId, surahNum, blob) {
  const db = await openAudioDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readwrite");
    tx.objectStore(AUDIO_STORE).put({
      key: audioKey(reciterId, surahNum),
      reciterId,
      surahNum,
      size: blob.size,
      savedAt: Date.now(),
      blob
    });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCachedAudio(reciterId, surahNum) {
  const db = await openAudioDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readwrite");
    tx.objectStore(AUDIO_STORE).delete(audioKey(reciterId, surahNum));
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function listCachedAudio() {
  const db = await openAudioDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readonly");
    const req = tx.objectStore(AUDIO_STORE).getAll();
    req.onsuccess = () => {
      const items = (req.result || []).map(({ key, reciterId, surahNum, size, savedAt }) => ({
        key, reciterId, surahNum, size, savedAt
      }));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearAllCachedAudio() {
  const db = await openAudioDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_STORE, "readwrite");
    tx.objectStore(AUDIO_STORE).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

// =====================================================================
// Cache API helpers for Mushaf PNG Page Images
// =====================================================================
export function mushafImageUrl(pageNum) {
  const padded = String(pageNum).padStart(3, "0");
  return `https://cdn.jsdelivr.net/gh/GovarJabbar/Quran-PNG@master/${padded}.png`;
}

export async function getCachedPageCount() {
  if (!("caches" in window)) return 0;
  const cache = await caches.open(PAGES_CACHE_NAME);
  const keys = await cache.keys();
  return keys.length;
}

export async function isPageImageCached(pageNum) {
  if (!("caches" in window)) return false;
  const cache = await caches.open(PAGES_CACHE_NAME);
  const match = await cache.match(mushafImageUrl(pageNum));
  return Boolean(match);
}

export async function downloadPageRange(fromPage, toPage, onProgress) {
  if (!("caches" in window)) throw new Error("المتصفح لا يدعم التخزين المؤقت للصور");
  const cache = await caches.open(PAGES_CACHE_NAME);
  const total = toPage - fromPage + 1;
  let done = 0;
  for (let p = fromPage; p <= toPage; p++) {
    const url = mushafImageUrl(p);
    const exists = await cache.match(url);
    if (!exists) {
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error(`تعذّر تحميل صفحة ${p}`);
      await cache.put(url, res.clone());
    }
    done++;
    if (onProgress) onProgress(done, total, p);
  }
}

export async function clearCachedPages() {
  if (!("caches" in window)) return;
  await caches.delete(PAGES_CACHE_NAME);
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.round(bytes / 1024)} KB`;
  return `${mb.toFixed(1)} MB`;
}
