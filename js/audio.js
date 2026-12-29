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

export const HADITH_RECITER = {
  id: "hadith-nafees",
  name: "الشيخ أحمد النفيس",
  style: "قراءة الأربعين النووية"
};

export function getReciter(id) {
  if (id === HADITH_RECITER.id) return HADITH_RECITER;
  return RECITERS.find((r) => r.id === id) || RECITERS[0];
}

export function getSurahAudioUrl(reciterId, surahNum) {
  const rec = getReciter(reciterId);
  const padded = String(surahNum).padStart(3, "0");
  return `https://download.quranicaudio.com/quran/${rec.path}/${padded}.mp3`;
}

export function getHadithAudioUrl(hadithNum) {
  return `https://raw.githubusercontent.com/mahmoodhamdi/nawawi_40_hadith_app/main/assets/audio/audio_${hadithNum}.mp3`;
}

export class QuranAudioPlayer {
  constructor(callbacks = {}) {
    this.audio = new Audio();
    this.audio.preload = "metadata";
    this.cb = callbacks;
    this.current = null; // { kind: 'surah'|'hadith', reciterId, surahNum, surahName, hadithNum, title, isOffline }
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

    this.current = { kind: "surah", reciterId, surahNum, surahName, isOffline };
    this.audio.src = src;
    this.emit("change");
    try {
      await this.audio.play();
    } catch (err) {
      this.emit("error", err);
    }
  }

  async playHadith(hadithNum, title, remoteUrl = null) {
    this.revokeBlob();
    const reciterId = HADITH_RECITER.id;
    const cached = await getCachedAudio(reciterId, hadithNum);
    let src = "";
    let isOffline = false;
    if (cached && cached.blob) {
      this.blobUrl = URL.createObjectURL(cached.blob);
      src = this.blobUrl;
      isOffline = true;
    } else {
      src = remoteUrl || getHadithAudioUrl(hadithNum);
    }

    this.current = { kind: "hadith", reciterId, hadithNum, title, isOffline };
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

  async _downloadToCache(reciterId, itemNum, url, onProgress) {
    const key = audioKey(reciterId, itemNum);
    if (this.downloads.has(key)) return;
    this.downloads.set(key, 0);
    if (onProgress) onProgress(0);
    this.emit("download", { key, pct: 0 });

    try {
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
      await saveCachedAudio(reciterId, itemNum, blob);
      this.downloads.delete(key);
      if (onProgress) onProgress(100);
      this.emit("download-done", {
        key,
        reciterId,
        surahNum: itemNum,
        size: blob.size,
        kind: reciterId === HADITH_RECITER.id ? "hadith" : "surah"
      });
      return blob.size;
    } catch (err) {
      this.downloads.delete(key);
      this.emit("download-error", {
        key,
        err,
        kind: reciterId === HADITH_RECITER.id ? "hadith" : "surah"
      });
      throw err;
    }
  }

  async downloadSurah(reciterId, surahNum, onProgress) {
    return this._downloadToCache(reciterId, surahNum, getSurahAudioUrl(reciterId, surahNum), onProgress);
  }

  async downloadHadith(hadithNum, remoteUrl = null, onProgress) {
    return this._downloadToCache(
      HADITH_RECITER.id,
      hadithNum,
      remoteUrl || getHadithAudioUrl(hadithNum),
      onProgress
    );
  }
}

// =====================================================================
// Browser Text-to-Speech (TTS) Helper for Offline/Zero-Data Hadith Reading
// =====================================================================
export class HadithSpeechReader {
  constructor(onStateChange) {
    this.supported = typeof window !== "undefined" && "speechSynthesis" in window;
    this.onStateChange = onStateChange || (() => {});
    this.activeId = null; // hadith number currently speaking
    this.utterance = null;
  }

  pickArabicVoice() {
    if (!this.supported) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    return (
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("ar-eg")) ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("ar-sa")) ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("ar")) ||
      null
    );
  }

  speak(hadithNum, text) {
    if (!this.supported) return false;
    if (this.activeId === hadithNum) {
      this.stop();
      return true;
    }
    this.stop(true);
    const cleaned = String(text || "").replace(/ﷺ/g, "صلى الله عليه وسلم");
    const u = new SpeechSynthesisUtterance(cleaned);
    u.lang = "ar-SA";
    u.rate = 0.92;
    const voice = this.pickArabicVoice();
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    this.activeId = hadithNum;
    this.utterance = u;
    u.onend = () => {
      if (this.utterance === u) {
        this.activeId = null;
        this.utterance = null;
        this.onStateChange(null);
      }
    };
    u.onerror = () => {
      if (this.utterance === u) {
        this.activeId = null;
        this.utterance = null;
        this.onStateChange(null);
      }
    };
    window.speechSynthesis.speak(u);
    this.onStateChange(hadithNum);
    return true;
  }

  stop(silent = false) {
    if (!this.supported) return;
    this.utterance = null;
    this.activeId = null;
    try {
      window.speechSynthesis.cancel();
    } catch {}
    if (!silent) this.onStateChange(null);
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
