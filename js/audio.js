// مشغل التلاوات الصوتية مع دعم التحميل والتشغيل بدون إنترنت (IndexedDB)

import { getCachedAudio, saveCachedAudio, audioKey } from "./storage.js";

export const RECITERS = [
  {
    id: "alafasy",
    name: "مشاري راشد العفاسي",
    style: "مرتل — حفص عن عاصم",
    path: "mishaari_raashid_al_3afaasee"
  },
  {
    id: "husary",
    name: "محمود خليل الحصري",
    style: "مرتل — حفص عن عاصم",
    path: "mahmood_khaleel_al-husaree"
  },
  {
    id: "abdulbasit",
    name: "عبد الباسط عبد الصمد",
    style: "مرتل — حفص عن عاصم",
    path: "abdul_basit_murattal"
  },
  {
    id: "minshawi",
    name: "محمد صديق المنشاوي",
    style: "مرتل — حفص عن عاصم",
    path: "muhammad_siddeeq_al-minshaawee"
  },
  {
    id: "maher",
    name: "ماهر المعيقلي",
    style: "مرتل — حفص عن عاصم",
    path: "maher_256"
  }
];

export function getReciter(id) {
  return RECITERS.find((r) => r.id === id) || RECITERS[0];
}

export function getSurahAudioUrl(reciterId, surahNum) {
  const rec = getReciter(reciterId);
  const padded = String(surahNum).padStart(3, "0");
  return `https://download.quranicaudio.com/quran/${rec.path}/${padded}.mp3`;
}

export class QuranAudioPlayer {
  constructor(callbacks = {}) {
    this.audio = new Audio();
    this.audio.preload = "metadata";
    this.cb = callbacks;
    this.current = null; // { reciterId, surahNum, surahName, isOffline }
    this.blobUrl = null;
    this.downloads = new Map(); // key -> pct (0..100)

    this.audio.addEventListener("timeupdate", () => this.emit("time"));
    this.audio.addEventListener("loadedmetadata", () => this.emit("time"));
    this.audio.addEventListener("play", () => this.emit("state"));
    this.audio.addEventListener("pause", () => this.emit("state"));
    this.audio.addEventListener("ended", () => this.emit("ended"));
    this.audio.addEventListener("error", () => this.emit("error"));
  }

  emit(type, payload) {
    if (this.cb.onEvent) this.cb.onEvent(type, payload, this);
  }

  revokeBlob() {
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
  }

  async playSurah(reciterId, surahNum, surahName) {
    this.revokeBlob();
    const cached = await getCachedAudio(reciterId, surahNum);
    let src = "";
    let isOffline = false;
    if (cached && cached.blob) {
      this.blobUrl = URL.createObjectURL(cached.blob);
      src = this.blobUrl;
      isOffline = true;
    } else {
      src = getSurahAudioUrl(reciterId, surahNum);
    }

    this.current = { reciterId, surahNum, surahName, isOffline };
    this.audio.src = src;
    this.emit("change");
    try {
      await this.audio.play();
    } catch (err) {
      this.emit("error", err);
    }
  }

  togglePlay() {
    if (!this.current) return;
    if (this.audio.paused) {
      this.audio.play().catch((err) => this.emit("error", err));
    } else {
      this.audio.pause();
    }
  }

  seek(ratio) {
    if (!this.audio.duration || !Number.isFinite(this.audio.duration)) return;
    this.audio.currentTime = Math.max(0, Math.min(1, ratio)) * this.audio.duration;
  }

  stop() {
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.revokeBlob();
    this.current = null;
    this.emit("stop");
  }

  async downloadSurah(reciterId, surahNum, onProgress) {
    const key = audioKey(reciterId, surahNum);
    if (this.downloads.has(key)) return;
    this.downloads.set(key, 0);
    if (onProgress) onProgress(0);
    this.emit("download", { key, pct: 0 });

    try {
      const url = getSurahAudioUrl(reciterId, surahNum);
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const total = Number(res.headers.get("content-length")) || 0;
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (total > 0) {
          const pct = Math.min(99, Math.round((received / total) * 100));
          this.downloads.set(key, pct);
          if (onProgress) onProgress(pct);
          this.emit("download", { key, pct });
        }
      }

      const blob = new Blob(chunks, { type: "audio/mpeg" });
      await saveCachedAudio(reciterId, surahNum, blob);
      this.downloads.delete(key);
      if (onProgress) onProgress(100);
      this.emit("download-done", { key, reciterId, surahNum, size: blob.size });
      return blob.size;
    } catch (err) {
      this.downloads.delete(key);
      this.emit("download-error", { key, err });
      throw err;
    }
  }
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const h = Math.floor(m / 60);
  if (h > 0) {
    return `${h}:${String(m % 60).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
