import { AZKAR_CATEGORIES, TASBIH_PRESETS } from "./data-azkar.js";
import {
  loadState,
  saveState,
  audioKey,
  listCachedAudio,
  deleteCachedAudio,
  clearAllCachedAudio,
  mushafImageUrl,
  isPageImageCached,
  getCachedPageCount,
  downloadPageRange,
  clearCachedPages,
  formatBytes
} from "./storage.js";
import {
  RECITERS,
  HADITH_RECITER,
  getReciter,
  QuranAudioPlayer,
  HadithSpeechReader,
  formatTime
} from "./audio.js";

// =====================================================================
// Helpers
// =====================================================================
const ARABIC_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
const toArNum = (n) => String(n).replace(/\d/g, (d) => ARABIC_DIGITS[d]);

const AR_DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
function normalizeAr(text) {
  return String(text || "")
    .replace(AR_DIACRITICS, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightMatch(text, queryNorm) {
  if (!queryNorm) return escapeHtml(text);
  const words = text.split(" ");
  const qTokens = queryNorm.split(" ").filter(Boolean);
  return words
    .map((w) => {
      const wn = normalizeAr(w);
      const hit = qTokens.some((qt) => qt.length >= 2 && wn.includes(qt));
      return hit ? `<mark class="hl">${escapeHtml(w)}</mark>` : escapeHtml(w);
    })
    .join(" ");
}

function haptic(ms = 18) {
  if (state.settings.haptics && navigator.vibrate) {
    try { navigator.vibrate(ms); } catch {}
  }
}

// =====================================================================
// Global App State
// =====================================================================
let QURAN = [];
let TAFSIR = {};
let META = { pages: [], juz: [] };
let HADITH = [];
let state = loadState();
let currentView = "home";
let indexTab = "surahs";
let readerSurah = state.lastRead.surah || 1;
let readerPage = state.lastRead.page || 1;
let highlightAyahKey = null; // "surah:ayah"
let audioFilter = "all";
let cachedAudioList = [];
let cachedAudioSet = new Set();
let cachedHadithAudioList = [];
let cachedHadithAudioSet = new Set();
let hadithFilter = "all";
let hadithTopic = "all";
let openHadithExplanations = new Set();
let azkarMode = "azkar";
let activeAzkarCat = "morning";
let azkarProgress = {}; // "cat:idx" -> remaining/done count
let deferredInstallPrompt = null;
let swRegistration = null;

// Browser TTS Reader for Hadith (works with zero data / offline)
const speechReader = new HadithSpeechReader(() => {
  if (currentView === "hadith") renderHadithList();
});

// Audio Player (handles both Quran surahs and Nawawi hadiths)
const player = new QuranAudioPlayer({
  onEvent(type, payload) {
    if (type === "change" || type === "state" || type === "time") {
      if (type === "change") speechReader.stop();
      updateMiniPlayer();
      if (type === "change" && currentView === "hadith") renderHadithList();
    } else if (type === "stop") {
      document.body.classList.remove("has-player");
      $("#miniPlayer").classList.remove("visible");
      if (currentView === "hadith") renderHadithList();
    } else if (type === "ended") {
      if (player.current?.kind === "hadith") {
        const nextNum = (player.current.hadithNum || 0) + 1;
        const nextH = HADITH.find((h) => h.n === nextNum);
        if (nextH) player.playHadith(nextH.n, nextH.title, nextH.audioUrl);
      } else if (player.current && player.current.surahNum < 114) {
        const next = QURAN[player.current.surahNum]; // 0-indexed next
        if (next) player.playSurah(player.current.reciterId, next.n, next.name);
      }
    } else if (type === "error") {
      const label = player.current?.kind === "hadith" ? "الحديث" : "التلاوة";
      showToast(`تعذّر تشغيل صوت ${label} — تأكد من الاتصال أو حمّل الملف مسبقاً`);
    } else if (type === "download") {
      const btn = document.querySelector(`[data-dl-key="${payload.key}"]`);
      if (btn) btn.textContent = `${toArNum(payload.pct)}%`;
    } else if (type === "download-done") {
      const itemLabel = payload.kind === "hadith" ? "الحديث" : "السورة";
      showToast(`تم حفظ صوت ${itemLabel} للعمل بدون نت (${formatBytes(payload.size)})`);
      refreshCachedAudio().then(() => {
        if (currentView === "audio") renderAudioView();
        if (currentView === "hadith") renderHadithView();
        if (currentView === "settings") renderSettings();
      });
    } else if (type === "download-error") {
      const itemLabel = payload.kind === "hadith" ? "الحديث" : "السورة";
      showToast(`تعذّر تحميل صوت ${itemLabel} — تحقق من الاتصال بالإنترنت`);
      if (currentView === "audio") renderAudioView();
      if (currentView === "hadith") renderHadithView();
    }
  }
});

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let toastTimer = null;
function showToast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function persist() {
  saveState(state);
}

// =====================================================================
// Theme & Font Size
// =====================================================================
function applyTheme(theme) {
  state.settings.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", theme === "dark" ? "#0C1714" : theme === "sepia" ? "#ECE0C8" : "#0E4D3A");
  }
  $$(".theme-pill").forEach((b) => b.classList.toggle("active", b.dataset.setTheme === theme));
  persist();
}

function applyFontSize(size) {
  const clamped = Math.max(20, Math.min(46, Math.round(size)));
  state.settings.fontSize = clamped;
  document.documentElement.style.setProperty("--quran-size", `${clamped}px`);
  persist();
}

function updateOnlineBadge() {
  const el = $("#offlineStatusLabel");
  if (!el) return;
  if (navigator.onLine) {
    el.innerHTML = `<i class="offline-dot"></i> متصل • جاهز بدون نت`;
  } else {
    el.innerHTML = `<i class="offline-dot offline"></i> وضع بدون نت`;
  }
}

// =====================================================================
// Navigation & Router
// =====================================================================
function navigate(view) {
  currentView = view;
  $$(".view-panel").forEach((p) => p.classList.toggle("active", p.id === `view-${view}`));
  $$(".nav-trigger").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  window.scrollTo({ top: 0, behavior: "instant" });

  if (view === "home") renderHome();
  else if (view === "reader") renderReader();
  else if (view === "search") {
    const inp = $("#globalSearchInput");
    if (inp && !inp.value) setTimeout(() => inp.focus(), 60);
    renderSearchResults(inp ? inp.value : "");
  } else if (view === "audio") renderAudioView();
  else if (view === "hadith") renderHadithView();
  else if (view === "azkar") renderAzkarView();
  else if (view === "khatma") renderKhatmaView();
  else if (view === "settings") renderSettings();
}

function getDailyHadith() {
  if (!HADITH.length) return null;
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((now - start) / 86400000);
  return HADITH[dayOfYear % HADITH.length];
}

// =====================================================================
// HOME / INDEX VIEW
// =====================================================================
function renderHome() {
  const last = state.lastRead;
  const s = QURAN[(last.surah || 1) - 1] || QURAN[0];
  $("#heroResume").innerHTML = `
    <div class="hero-meta">
      <div class="hero-kicker">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
        آخر موضع قراءة
      </div>
      <h2 class="hero-surah">سورة ${escapeHtml(s.name)}</h2>
      <p class="hero-detail">الآية ${toArNum(last.ayah || 1)} • الصفحة ${toArNum(last.page || s.p1)} • الجزء ${toArNum(META.pages[(last.page || s.p1) - 1]?.j || s.j)}</p>
    </div>
    <div class="hero-actions">
      <button class="hero-btn" id="resumeTextBtn">
        <span>متابعة القراءة</span>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m15 18-6-6 6-6"/></svg>
      </button>
      <button class="hero-btn-outline" id="resumePagesBtn">عرض المصحف المصور</button>
    </div>
  `;
  $("#resumeTextBtn").addEventListener("click", () => openReader({ surah: last.surah, page: last.page, ayah: last.ayah, mode: "text" }));
  $("#resumePagesBtn").addEventListener("click", () => openReader({ surah: last.surah, page: last.page, mode: "pages" }));

  // Khatma strip
  const kh = state.khatma;
  const pct = Math.min(100, Math.round(((kh.currentPage || 1) / 604) * 100));
  const dailyPages = Math.max(1, Math.ceil(604 / Math.max(1, kh.days || 30)));
  $("#homeKhatmaStrip").innerHTML = `
    <div class="khatma-strip-info">
      <div class="khatma-strip-title">
        <span>متابعة الختمة الحالية (${toArNum(kh.days)} يوماً • ورد اليوم ${toArNum(dailyPages)} صفحة)</span>
        <span style="color:var(--primary);">${toArNum(pct)}%</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
    </div>
    <span class="badge badge-gold">ص ${toArNum(kh.currentPage)} / ٦٠٤</span>
  `;

  // Daily Hadith reflection strip
  const dhStrip = $("#homeHadithStrip");
  const dh = getDailyHadith();
  if (dhStrip && dh) {
    dhStrip.style.display = "flex";
    dhStrip.innerHTML = `
      <div class="hadith-home-strip-body">
        <div class="hadith-home-kicker">حديث اليوم للتدبر والتذكير • ${escapeHtml(dh.title)}</div>
        <p class="hadith-home-excerpt">${escapeHtml(dh.text)}</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-shrink:0;">
        <button id="homeHadithPlayBtn" class="btn btn-gold" style="padding:7px 12px;font-size:0.82rem;">استماع</button>
        <button id="homeHadithOpenBtn" class="btn btn-ghost" style="padding:7px 12px;font-size:0.82rem;">الأحاديث</button>
      </div>
    `;
    $("#homeHadithPlayBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      player.playHadith(dh.n, dh.title, dh.audioUrl);
    });
    $("#homeHadithOpenBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      navigate("hadith");
    });
    dhStrip.onclick = () => navigate("hadith");
  } else if (dhStrip) {
    dhStrip.style.display = "none";
  }

  renderIndexTabContent();
}

function renderIndexTabContent() {
  const container = $("#indexContent");
  const filter = ($("#indexFilterInput")?.value || "").trim();
  const normFilter = normalizeAr(filter);

  if (indexTab === "surahs") {
    const filtered = QURAN.filter((s) => {
      if (!filter) return true;
      return (
        String(s.n) === filter ||
        normalizeAr(s.name).includes(normFilter) ||
        s.en.toLowerCase().includes(filter.toLowerCase())
      );
    });
    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state"><p>لم يُعثر على سورة مطابقة لـ "${escapeHtml(filter)}"</p></div>`;
      return;
    }
    container.innerHTML = `<div class="surah-grid">${filtered
      .map(
        (s) => `
      <button class="surah-card" data-open-surah="${s.n}">
        <div class="surah-num"><span>${toArNum(s.n)}</span></div>
        <div class="surah-info">
          <div class="surah-name">${escapeHtml(s.name)}</div>
          <div class="surah-meta">
            <span>${s.type}</span>
            <span>•</span>
            <span>${toArNum(s.count)} آية</span>
          </div>
        </div>
        <span class="surah-page">ص ${toArNum(s.p1)}</span>
      </button>`
      )
      .join("")}</div>`;
    container.querySelectorAll("[data-open-surah]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sn = Number(btn.dataset.openSurah);
        const s = QURAN[sn - 1];
        openReader({ surah: sn, page: s.p1, ayah: 1 });
      });
    });
  } else if (indexTab === "juz") {
    container.innerHTML = `<div class="juz-grid">${META.juz
      .map((j, idx) => {
        const jnum = idx + 1;
        const s = QURAN[j.s - 1];
        const firstAyah = s.a[j.a - 1]?.[1] || "";
        return `
        <button class="juz-card" data-open-juz-page="${j.p}" data-open-juz-surah="${j.s}" data-open-juz-ayah="${j.a}">
          <div class="juz-card-top">
            <span class="juz-title">الجزء ${toArNum(jnum)}</span>
            <span class="badge badge-gold">ص ${toArNum(j.p)}</span>
          </div>
          <div style="font-size:0.82rem;color:var(--ink-muted);">يبدأ من سورة ${escapeHtml(s.name)} • الآية ${toArNum(j.a)}</div>
          <div class="juz-preview">${escapeHtml(firstAyah)}</div>
        </button>`;
      })
      .join("")}</div>`;
    container.querySelectorAll("[data-open-juz-page]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openReader({
          surah: Number(btn.dataset.openJuzSurah),
          ayah: Number(btn.dataset.openJuzAyah),
          page: Number(btn.dataset.openJuzPage)
        });
      });
    });
  } else {
    if (!state.bookmarks.length) {
      container.innerHTML = `<div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
        <p>لا توجد علامات مرجعية بعد.<br/>اضغط على أي آية أثناء القراءة لإضافة علامة مرجعية.</p>
      </div>`;
      return;
    }
    container.innerHTML = state.bookmarks.map(renderBookmarkCard).join("");
    bindBookmarkCardEvents(container);
  }
}

// =====================================================================
// READER VIEW (DUAL MODE: RESPONSIVE TEXT + 604-PAGE MUSHAF)
// =====================================================================
function openReader({ surah, ayah = 1, page = null, mode = null, highlight = false }) {
  if (mode) state.settings.readerMode = mode;
  readerSurah = Math.max(1, Math.min(114, surah || 1));
  const s = QURAN[readerSurah - 1];
  readerPage = page ? Math.max(1, Math.min(604, page)) : (s.a[ayah - 1]?.[3] || s.p1);
  highlightAyahKey = highlight ? `${readerSurah}:${ayah}` : null;

  state.lastRead = { surah: readerSurah, ayah, page: readerPage, updatedAt: Date.now() };
  persist();
  navigate("reader");

  if (highlight) {
    setTimeout(() => {
      const target = document.querySelector(`[data-ayah-key="${readerSurah}:${ayah}"]`);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
  }
}

function getBookmarkedSet() {
  return new Set(state.bookmarks.map((b) => `${b.surah}:${b.ayah}`));
}

function renderReader() {
  const mode = state.settings.readerMode;
  $("#modeTextBtn").classList.toggle("active", mode === "text");
  $("#modePagesBtn").classList.toggle("active", mode === "pages");

  if (mode === "pages") {
    renderMushafPageMode();
  } else {
    renderTextSurahMode();
  }
}

function renderTextSurahMode() {
  const s = QURAN[readerSurah - 1];
  const bookmarked = getBookmarkedSet();
  $("#readerSurahLabel").textContent = `سورة ${s.name}`;
  $("#readerMetaLabel").textContent = `ج ${toArNum(s.j)} • ص ${toArNum(s.p1)} • ${toArNum(s.count)} آية`;

  const layout = state.settings.textLayout;
  const showBismillah = s.n !== 1 && s.n !== 9;

  let contentHtml = "";
  if (layout === "list") {
    const tafsirs = TAFSIR[String(s.n)] || [];
    contentHtml = `<div class="ayah-list">${s.a
      .map((a, idx) => {
        const key = `${s.n}:${a[0]}`;
        const isHl = highlightAyahKey === key;
        const isBm = bookmarked.has(key);
        return `
        <article class="ayah-item ${isHl ? "highlight" : ""}" data-ayah-key="${key}" data-surah="${s.n}" data-ayah="${a[0]}">
          <div class="ayah-item-top">
            <span class="badge ${isBm ? "badge-gold" : ""}">${isBm ? "★ " : ""}الآية ${toArNum(a[0])} • ص ${toArNum(a[3])}</span>
            <span style="font-size:0.78rem;color:var(--ink-muted);">اضغط للتفاصيل والتفسير</span>
          </div>
          <p class="ayah-item-text">${escapeHtml(a[1])}${a[6] ? ' <span class="sajda-mark">۩</span>' : ""}</p>
          <div class="ayah-item-tafsir">${escapeHtml(tafsirs[idx] || "")}</div>
        </article>`;
      })
      .join("")}</div>`;
  } else {
    contentHtml = `<div class="quran-flow">${s.a
      .map((a) => {
        const key = `${s.n}:${a[0]}`;
        const isHl = highlightAyahKey === key;
        const isBm = bookmarked.has(key);
        return `<span class="ayah-span ${isHl ? "highlight" : ""} ${isBm ? "bookmarked" : ""}" data-ayah-key="${key}" data-surah="${s.n}" data-ayah="${a[0]}">${escapeHtml(a[1])}${a[6] ? ' <span class="sajda-mark">۩</span>' : ""}<span class="ayah-num">${toArNum(a[0])}</span></span>`;
      })
      .join(" ")}</div>`;
  }

  const prevSurah = readerSurah > 1 ? QURAN[readerSurah - 2] : null;
  const nextSurah = readerSurah < 114 ? QURAN[readerSurah] : null;

  $("#readerBody").innerHTML = `
    <div style="max-width:820px;margin:0 auto 12px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
      <div class="segmented">
        <button data-layout="flow" class="${layout === "flow" ? "active" : ""}">قراءة متصلة</button>
        <button data-layout="list" class="${layout === "list" ? "active" : ""}">آية بآية مع التفسير</button>
      </div>
      <span style="font-size:0.82rem;color:var(--ink-muted);">اضغط على أي آية للتفسير أو العلامة المرجعية</span>
    </div>

    <div class="reader-sheet">
      <div class="surah-banner">
        <span class="surah-banner-side">${s.type}</span>
        <h2 class="surah-banner-title">سُورَةُ ${escapeHtml(s.name)}</h2>
        <span class="surah-banner-side">${toArNum(s.count)} آية</span>
      </div>
      ${showBismillah ? `<div class="bismillah">بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ</div>` : ""}
      ${contentHtml}
    </div>

    <div class="reader-pager">
      <button class="btn btn-ghost" id="prevSurahBtn" ${!prevSurah ? "disabled style='opacity:0.4'" : ""}>
        ${prevSurah ? `← سورة ${escapeHtml(prevSurah.name)}` : "بداية المصحف"}
      </button>
      <button class="btn btn-gold" id="markSurahReadBtn">تحديث الختمة</button>
      <button class="btn btn-primary" id="nextSurahBtn" ${!nextSurah ? "disabled style='opacity:0.4'" : ""}>
        ${nextSurah ? `سورة ${escapeHtml(nextSurah.name)} ←` : "نهاية المصحف"}
      </button>
    </div>
  `;

  $("#readerBody").querySelectorAll("[data-layout]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.settings.textLayout = btn.dataset.layout;
      persist();
      renderTextSurahMode();
    });
  });

  $("#readerBody").querySelectorAll("[data-ayah-key]").forEach((el) => {
    el.addEventListener("click", () => {
      openAyahSheet(Number(el.dataset.surah), Number(el.dataset.ayah));
    });
  });

  if (prevSurah) $("#prevSurahBtn").addEventListener("click", () => openReader({ surah: prevSurah.n, page: prevSurah.p1, ayah: 1 }));
  if (nextSurah) $("#nextSurahBtn").addEventListener("click", () => openReader({ surah: nextSurah.n, page: nextSurah.p1, ayah: 1 }));
  $("#markSurahReadBtn").addEventListener("click", () => {
    state.khatma.currentPage = s.p2;
    state.lastRead = { surah: s.n, ayah: s.count, page: s.p2, updatedAt: Date.now() };
    persist();
    showToast(`تم تحديث تقدم الختمة إلى صفحة ${toArNum(s.p2)}`);
  });
}

async function renderMushafPageMode() {
  const pInfo = META.pages[readerPage - 1];
  const firstSurah = QURAN[pInfo.segs[0][0] - 1];
  readerSurah = firstSurah.n;
  state.lastRead = { surah: firstSurah.n, ayah: pInfo.segs[0][1], page: readerPage, updatedAt: Date.now() };
  persist();

  $("#readerSurahLabel").textContent = `سورة ${firstSurah.name}`;
  $("#readerMetaLabel").textContent = `ص ${toArNum(readerPage)} • ج ${toArNum(pInfo.j)}`;

  const pageMode = state.settings.pageMode || "typeset";
  const imgCached = await isPageImageCached(readerPage);
  const juzIndex = pInfo.j;
  const juzStart = META.juz[juzIndex - 1].p;
  const juzEnd = juzIndex < 30 ? META.juz[juzIndex].p - 1 : 604;

  let bodyHtml = "";
  let statusNote = "";

  if (pageMode === "image") {
    const imgUrl = mushafImageUrl(readerPage);
    if (navigator.onLine || imgCached) {
      bodyHtml = `
        <div class="mushaf-img-wrap">
          <img id="mushafPageImg" class="mushaf-img" src="${imgUrl}" alt="صفحة ${toArNum(readerPage)} من المصحف الشريف" loading="eager" />
        </div>`;
      statusNote = imgCached
        ? `هذه الصفحة محفوظة على جهازك وتعمل بدون إنترنت`
        : `تُعرض من الإنترنت وتُحفظ تلقائياً عند فتحها — يمكنك تحميل كامل الجزء ${toArNum(juzIndex)} أدناه`;
    } else {
      bodyHtml = buildTypesetPageHtml(pInfo);
      statusNote = `أنت بدون إنترنت وهذه الصورة غير محمّلة بعد — عُرضت الصفحة المنسّقة أوفلاين بدلاً منها.`;
    }
  } else {
    bodyHtml = buildTypesetPageHtml(pInfo);
    statusNote = `صفحة منسّقة بالرسم العثماني — تعمل ١٠٠٪ بدون إنترنت مع إمكانية الضغط على أي آية للتفسير.`;
  }

  $("#readerBody").innerHTML = `
    <div class="mushaf-shell">
      <div class="mushaf-subbar">
        <div class="segmented">
          <button data-page-mode="typeset" class="${pageMode === "typeset" ? "active" : ""}">منسقة أوفلاين</button>
          <button data-page-mode="image" class="${pageMode === "image" ? "active" : ""}">مصحف مصور</button>
        </div>
        ${
          pageMode === "image"
            ? `<button id="dlJuzPagesBtn" class="btn btn-gold" style="padding:7px 12px;font-size:0.82rem;">تحميل صور الجزء ${toArNum(juzIndex)} (${toArNum(juzEnd - juzStart + 1)} ص)</button>`
            : ""
        }
      </div>

      <div class="mushaf-frame" id="mushafFrame">
        <div class="mushaf-frame-header">
          <span>الجزء ${toArNum(pInfo.j)}</span>
          <span>${pInfo.segs.map(([sn]) => `سورة ${escapeHtml(QURAN[sn - 1].name)}`).join(" • ")}</span>
        </div>
        <div class="mushaf-frame-body">${bodyHtml}</div>
        <div class="mushaf-frame-footer">
          <button id="pagePrevBtn" class="btn-ghost btn" style="padding:6px 14px;font-size:0.84rem;" ${readerPage <= 1 ? "disabled style='opacity:0.4'" : ""}>السابقة</button>
          <span class="mushaf-page-num-badge">صفحة ${toArNum(readerPage)} من ٦٠٤</span>
          <button id="pageNextBtn" class="btn-primary btn" style="padding:6px 14px;font-size:0.84rem;" ${readerPage >= 604 ? "disabled style='opacity:0.4'" : ""}>التالية</button>
        </div>
      </div>

      <div class="page-status-note">${statusNote}</div>
    </div>
  `;

  $("#readerBody").querySelectorAll("[data-page-mode]").forEach((b) => {
    b.addEventListener("click", () => {
      state.settings.pageMode = b.dataset.pageMode;
      persist();
      renderMushafPageMode();
    });
  });

  const dlBtn = $("#dlJuzPagesBtn");
  if (dlBtn) {
    dlBtn.addEventListener("click", async () => {
      if (!navigator.onLine) return showToast("أنت غير متصل بالإنترنت حالياً");
      dlBtn.disabled = true;
      try {
        await downloadPageRange(juzStart, juzEnd, (done, total) => {
          dlBtn.textContent = `جارٍ التحميل ${toArNum(done)}/${toArNum(total)}…`;
        });
        showToast(`تم حفظ جميع صفحات الجزء ${toArNum(juzIndex)} للعمل بدون نت`);
        renderMushafPageMode();
      } catch (e) {
        showToast("حدث خطأ أثناء تحميل بعض الصفحات");
        dlBtn.disabled = false;
        dlBtn.textContent = `إعادة محاولة تحميل الجزء ${toArNum(juzIndex)}`;
      }
    });
  }

  // Fallback if CDN image fails to load
  const imgEl = $("#mushafPageImg");
  if (imgEl) {
    imgEl.addEventListener("error", () => {
      const wrap = $("#mushafFrame .mushaf-frame-body");
      if (wrap) {
        wrap.innerHTML = buildTypesetPageHtml(pInfo);
        bindAyahClicks(wrap);
      }
      const note = $(".page-status-note");
      if (note) note.textContent = "تعذّر تحميل صورة الصفحة حالياً — تم التبديل تلقائياً للصفحة المنسقة أوفلاين.";
    });
  }

  bindAyahClicks($("#readerBody"));

  $("#pagePrevBtn").addEventListener("click", () => changeMushafPage(-1));
  $("#pageNextBtn").addEventListener("click", () => changeMushafPage(1));

  // Touch swipe inside Mushaf frame
  let touchStartX = null;
  const frame = $("#mushafFrame");
  frame.addEventListener("touchstart", (e) => {
    touchStartX = e.changedTouches[0].clientX;
  }, { passive: true });
  frame.addEventListener("touchend", (e) => {
    if (touchStartX === null) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(dx) > 55) {
      // RTL book turning: swipe right -> next page, swipe left -> previous page
      changeMushafPage(dx > 0 ? 1 : -1);
    }
  }, { passive: true });
}

function buildTypesetPageHtml(pInfo) {
  const bookmarked = getBookmarkedSet();
  return pInfo.segs
    .map(([sn, fromA, toA]) => {
      const s = QURAN[sn - 1];
      const showHeader = fromA === 1;
      const showBis = showHeader && sn !== 1 && sn !== 9;
      const ayahsHtml = s.a
        .slice(fromA - 1, toA)
        .map((a) => {
          const key = `${sn}:${a[0]}`;
          return `<span class="ayah-span ${bookmarked.has(key) ? "bookmarked" : ""}" data-ayah-key="${key}" data-surah="${sn}" data-ayah="${a[0]}">${escapeHtml(a[1])}${a[6] ? ' <span class="sajda-mark">۩</span>' : ""}<span class="ayah-num">${toArNum(a[0])}</span></span>`;
        })
        .join(" ");
      return `
        ${showHeader ? `<div class="surah-banner" style="margin:8px 0 10px;padding:8px 14px;"><span class="surah-banner-side">${s.type}</span><h2 class="surah-banner-title" style="font-size:1.35rem;">سُورَةُ ${escapeHtml(s.name)}</h2><span class="surah-banner-side">${toArNum(s.count)} آية</span></div>` : ""}
        ${showBis ? `<div class="bismillah" style="font-size:1.35rem;margin:2px 0 12px;">بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ</div>` : ""}
        <div class="quran-flow" style="font-size:calc(var(--quran-size) * 0.88);line-height:2.15;margin-bottom:10px;">${ayahsHtml}</div>
      `;
    })
    .join("");
}

function bindAyahClicks(root) {
  root.querySelectorAll("[data-ayah-key]").forEach((el) => {
    el.addEventListener("click", () => {
      openAyahSheet(Number(el.dataset.surah), Number(el.dataset.ayah));
    });
  });
}

function changeMushafPage(delta) {
  const next = Math.max(1, Math.min(604, readerPage + delta));
  if (next === readerPage) return;
  readerPage = next;
  state.khatma.currentPage = Math.max(state.khatma.currentPage || 1, readerPage);
  renderMushafPageMode();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// =====================================================================
// BOTTOM SHEET (TAFSIR + AYAH ACTIONS / SURAH & PAGE JUMPER)
// =====================================================================
function openSheet(title, html) {
  $("#sheetTitle").textContent = title;
  $("#sheetBody").innerHTML = html;
  $("#sheetBackdrop").classList.add("open");
  $("#sheetBackdrop").setAttribute("aria-hidden", "false");
}

function closeSheet() {
  $("#sheetBackdrop").classList.remove("open");
  $("#sheetBackdrop").setAttribute("aria-hidden", "true");
}

function openAyahSheet(surahNum, ayahNum) {
  const s = QURAN[surahNum - 1];
  const a = s.a[ayahNum - 1];
  const tafsir = (TAFSIR[String(surahNum)] || [])[ayahNum - 1] || "لا يوجد تفسير متاح لهذه الآية.";
  const isBm = state.bookmarks.some((b) => b.surah === surahNum && b.ayah === ayahNum);

  openSheet(
    `سورة ${s.name} — الآية ${toArNum(ayahNum)}`,
    `
    <div class="sheet-ayah-box">${escapeHtml(a[1])}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
      <span class="badge">الصفحة ${toArNum(a[3])}</span>
      <span class="badge">الجزء ${toArNum(a[4])}</span>
      <span class="badge badge-gold">التفسير الميسر (أوفلاين)</span>
    </div>
    <p class="sheet-tafsir-text">${escapeHtml(tafsir)}</p>
    <div class="sheet-actions">
      <button id="shBmBtn" class="btn ${isBm ? "btn-danger" : "btn-gold"}">${isBm ? "إزالة العلامة" : "حفظ علامة مرجعية"}</button>
      <button id="shLastReadBtn" class="btn btn-primary">تعيين كآخر قراءة</button>
      <button id="shCopyBtn" class="btn btn-ghost">نسخ الآية</button>
      <button id="shCopyTafsirBtn" class="btn btn-ghost">نسخ مع التفسير</button>
      <button id="shPlayBtn" class="btn btn-ghost">تشغيل السورة</button>
    </div>
    `
  );

  $("#shBmBtn").addEventListener("click", () => {
    toggleBookmark(surahNum, ayahNum, a[3]);
    closeSheet();
    if (currentView === "reader") renderReader();
  });
  $("#shLastReadBtn").addEventListener("click", () => {
    state.lastRead = { surah: surahNum, ayah: ayahNum, page: a[3], updatedAt: Date.now() };
    state.khatma.currentPage = a[3];
    persist();
    showToast(`تم حفظ موضع القراءة: ${s.name} (${toArNum(ayahNum)})`);
    closeSheet();
  });
  $("#shCopyBtn").addEventListener("click", async () => {
    await copyText(`${a[1]} ﴿${toArNum(ayahNum)}﴾ [سورة ${s.name}]`);
    showToast("تم نسخ الآية");
  });
  $("#shCopyTafsirBtn").addEventListener("click", async () => {
    await copyText(`${a[1]} ﴿${toArNum(ayahNum)}﴾ [سورة ${s.name}]\n\nالتفسير الميسر:\n${tafsir}`);
    showToast("تم نسخ الآية مع التفسير");
  });
  $("#shPlayBtn").addEventListener("click", () => {
    player.playSurah(state.settings.reciterId, s.n, s.name);
    closeSheet();
  });
}

function openJumpSheet() {
  openSheet(
    "الانتقال السريع إلى سورة أو صفحة",
    `
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:18px;">
      <input id="jumpPageInput" type="number" min="1" max="604" value="${readerPage}" class="search-input" style="padding:10px 14px;" placeholder="رقم الصفحة (1 - 604)" />
      <button id="jumpPageGoBtn" class="btn btn-primary" style="white-space:nowrap;">انتقال للصفحة</button>
    </div>
    <div style="max-height:52vh;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;">
      ${QURAN.map(
        (s) => `<button class="btn btn-ghost" style="justify-content:space-between;padding:9px 12px;" data-jump-surah="${s.n}">
          <span style="font-family:var(--font-display);font-size:1.05rem;">${toArNum(s.n)}. ${escapeHtml(s.name)}</span>
          <span style="font-size:0.74rem;color:var(--gold);">ص ${toArNum(s.p1)}</span>
        </button>`
      ).join("")}
    </div>
    `
  );
  $("#jumpPageGoBtn").addEventListener("click", () => {
    const p = Math.max(1, Math.min(604, Number($("#jumpPageInput").value) || 1));
    const pInfo = META.pages[p - 1];
    closeSheet();
    openReader({ surah: pInfo.segs[0][0], ayah: pInfo.segs[0][1], page: p, mode: state.settings.readerMode });
  });
  $("#sheetBody").querySelectorAll("[data-jump-surah]").forEach((b) => {
    b.addEventListener("click", () => {
      const sn = Number(b.dataset.jumpSurah);
      closeSheet();
      openReader({ surah: sn, page: QURAN[sn - 1].p1, ayah: 1 });
    });
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

// =====================================================================
// INSTANT OFFLINE SEARCH
// =====================================================================
function renderSearchResults(rawQuery) {
  const q = normalizeAr(rawQuery);
  const statusEl = $("#searchStatus");
  const outEl = $("#searchResults");

  if (!q || q.length < 2) {
    statusEl.textContent = "اكتب كلمتين أو أكثر للبحث الفوري في ٦,٢٣٦ آية و١١٤ سورة.";
    outEl.innerHTML = "";
    return;
  }

  const t0 = performance.now();
  const surahHits = QURAN.filter((s) => normalizeAr(s.name).includes(q));
  const ayahHits = [];
  const MAX_RESULTS = 80;

  for (const s of QURAN) {
    for (const a of s.a) {
      if (a[2].includes(q)) {
        ayahHits.push({ s, a });
        if (ayahHits.length >= MAX_RESULTS) break;
      }
    }
    if (ayahHits.length >= MAX_RESULTS) break;
  }

  const ms = Math.max(1, Math.round(performance.now() - t0));
  statusEl.textContent = `تم العثور على ${toArNum(ayahHits.length)}${ayahHits.length === MAX_RESULTS ? "+" : ""} نتيجة ${surahHits.length ? `و${toArNum(surahHits.length)} سورة ` : ""}خلال ${toArNum(ms)} مللي ثانية (بدون نت)`;

  if (!surahHits.length && !ayahHits.length) {
    outEl.innerHTML = `<div class="empty-state"><p>لم يُعثر على نتائج مطابقة لـ "${escapeHtml(rawQuery)}"</p></div>`;
    return;
  }

  let html = "";
  if (surahHits.length) {
    html += `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">${surahHits
      .map((s) => `<button class="btn btn-gold" style="padding:7px 14px;font-size:0.86rem;" data-sr-surah="${s.n}">سورة ${escapeHtml(s.name)} (ص ${toArNum(s.p1)})</button>`)
      .join("")}</div>`;
  }

  html += ayahHits
    .map(
      ({ s, a }) => `
    <button class="search-result-card" data-sr-open="${s.n}:${a[0]}:${a[3]}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="badge">سورة ${escapeHtml(s.name)} • الآية ${toArNum(a[0])}</span>
        <span style="font-size:0.78rem;color:var(--ink-muted);">ج ${toArNum(a[4])} • ص ${toArNum(a[3])}</span>
      </div>
      <div class="search-result-text">${highlightMatch(a[1], q)}</div>
    </button>`
    )
    .join("");

  outEl.innerHTML = html;
  outEl.querySelectorAll("[data-sr-surah]").forEach((b) => {
    b.addEventListener("click", () => openReader({ surah: Number(b.dataset.srSurah), mode: "text" }));
  });
  outEl.querySelectorAll("[data-sr-open]").forEach((b) => {
    b.addEventListener("click", () => {
      const [sn, an, pg] = b.dataset.srOpen.split(":").map(Number);
      openReader({ surah: sn, ayah: an, page: pg, mode: "text", highlight: true });
    });
  });
}

// =====================================================================
// AUDIO & OFFLINE DOWNLOAD MANAGER
// =====================================================================
async function refreshCachedAudio() {
  const all = await listCachedAudio();
  cachedAudioList = all.filter((i) => i.reciterId !== HADITH_RECITER.id);
  cachedAudioSet = new Set(cachedAudioList.map((i) => i.key));
  cachedHadithAudioList = all.filter((i) => i.reciterId === HADITH_RECITER.id);
  cachedHadithAudioSet = new Set(cachedHadithAudioList.map((i) => i.key));
}

function updateMiniPlayer() {
  if (!player.current) return;
  const mp = $("#miniPlayer");
  mp.classList.add("visible");
  document.body.classList.add("has-player");

  const rec = getReciter(player.current.reciterId);
  if (player.current.kind === "hadith") {
    $("#mpTitle").textContent = `الحديث ${toArNum(player.current.hadithNum)}: ${player.current.title}`;
    $("#mpSub").textContent = rec.name;
  } else {
    $("#mpTitle").textContent = `سورة ${player.current.surahName}`;
    $("#mpSub").textContent = rec.name;
  }
  $("#mpOfflineBadge").style.display = player.current.isOffline ? "inline-flex" : "none";

  const paused = player.audio.paused;
  $("#mpPlayIcon").innerHTML = paused
    ? `<polygon points="7 4 20 12 7 20 7 4"/>`
    : `<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>`;

  const dur = player.audio.duration || 0;
  const cur = player.audio.currentTime || 0;
  $("#mpTime").textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
  if (dur > 0) $("#mpSeek").value = Math.round((cur / dur) * 1000);
}

async function renderAudioView() {
  await refreshCachedAudio();
  const totalBytes = cachedAudioList.reduce((acc, i) => acc + (i.size || 0), 0);
  $("#audioCacheBadge").textContent = `${toArNum(cachedAudioList.length)} سورة محفوظة (${formatBytes(totalBytes)})`;

  const recId = state.settings.reciterId;
  $("#reciterStrip").innerHTML = RECITERS.map(
    (r) => `
    <button class="reciter-card ${r.id === recId ? "active" : ""}" data-select-reciter="${r.id}">
      <div class="reciter-avatar">${escapeHtml(r.name[0])}</div>
      <div style="min-width:0;">
        <div style="font-weight:700;font-size:0.94rem;">${escapeHtml(r.name)}</div>
        <div style="font-size:0.76rem;color:var(--ink-muted);">${escapeHtml(r.style)}</div>
      </div>
    </button>`
  ).join("");

  $("#reciterStrip").querySelectorAll("[data-select-reciter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.settings.reciterId = btn.dataset.selectReciter;
      persist();
      renderAudioView();
    });
  });

  $("#audioFilterAll").classList.toggle("active", audioFilter === "all");
  $("#audioFilterSaved").classList.toggle("active", audioFilter === "saved");

  const q = normalizeAr($("#audioSearchInput")?.value || "");
  const filtered = QURAN.filter((s) => {
    if (q && !normalizeAr(s.name).includes(q) && String(s.n) !== q) return false;
    if (audioFilter === "saved") return cachedAudioSet.has(audioKey(recId, s.n));
    return true;
  });

  const listEl = $("#audioSurahList");
  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state"><p>${audioFilter === "saved" ? "لم تقم بتحميل أي سورة لهذا القارئ بعد." : "لا توجد سورة مطابقة للبحث."}</p></div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((s) => {
      const k = audioKey(recId, s.n);
      const isSaved = cachedAudioSet.has(k);
      const dlPct = player.downloads.get(k);
      const isPlaying = player.current && player.current.surahNum === s.n && player.current.reciterId === recId;
      return `
      <div class="audio-row">
        <div style="display:flex;align-items:center;gap:12px;min-width:0;">
          <div class="surah-num" style="width:36px;height:36px;font-size:0.84rem;"><span>${toArNum(s.n)}</span></div>
          <div style="min-width:0;">
            <div style="font-family:var(--font-display);font-size:1.18rem;font-weight:700;">سورة ${escapeHtml(s.name)}</div>
            <div style="font-size:0.78rem;color:var(--ink-muted);display:flex;gap:8px;align-items:center;">
              <span>${toArNum(s.count)} آية</span>
              ${isSaved ? `<span class="badge badge-success" style="padding:1px 7px;">محفوظة أوفلاين</span>` : ""}
            </div>
          </div>
        </div>
        <div class="audio-row-actions">
          <button class="btn ${isPlaying ? "btn-gold" : "btn-primary"}" style="padding:7px 14px;font-size:0.84rem;" data-play-surah="${s.n}">
            ${isPlaying ? "تُتلى الآن" : "تشغيل"}
          </button>
          ${
            dlPct !== undefined
              ? `<span class="dl-progress" data-dl-key="${k}">${toArNum(dlPct)}%</span>`
              : isSaved
                ? `<button class="btn btn-danger" style="padding:7px 11px;font-size:0.82rem;" data-del-surah="${s.n}" title="حذف من الجهاز">حذف</button>`
                : `<button class="btn btn-ghost" style="padding:7px 11px;font-size:0.82rem;" data-dl-surah="${s.n}" data-dl-key="${k}">تحميل</button>`
          }
        </div>
      </div>`;
    })
    .join("");

  listEl.querySelectorAll("[data-play-surah]").forEach((b) => {
    b.addEventListener("click", () => {
      const sn = Number(b.dataset.playSurah);
      player.playSurah(recId, sn, QURAN[sn - 1].name);
      renderAudioView();
    });
  });
  listEl.querySelectorAll("[data-dl-surah]").forEach((b) => {
    b.addEventListener("click", () => {
      if (!navigator.onLine) return showToast("يلزم اتصال بالإنترنت لتحميل السورة أول مرة");
      const sn = Number(b.dataset.dlSurah);
      player.downloadSurah(recId, sn).catch(() => {});
    });
  });
  listEl.querySelectorAll("[data-del-surah]").forEach((b) => {
    b.addEventListener("click", async () => {
      const sn = Number(b.dataset.delSurah);
      await deleteCachedAudio(recId, sn);
      showToast(`تم حذف سورة ${QURAN[sn - 1].name} من التخزين المحلي`);
      renderAudioView();
    });
  });
}

// =====================================================================
// BOOKMARKS & KHATMA TRACKER
// =====================================================================
function toggleBookmark(surahNum, ayahNum, pageNum) {
  const idx = state.bookmarks.findIndex((b) => b.surah === surahNum && b.ayah === ayahNum);
  if (idx >= 0) {
    state.bookmarks.splice(idx, 1);
    persist();
    showToast("تمت إزالة العلامة المرجعية");
  } else {
    state.bookmarks.unshift({
      id: `${Date.now()}`,
      surah: surahNum,
      ayah: ayahNum,
      page: pageNum,
      createdAt: new Date().toLocaleDateString("ar-EG")
    });
    persist();
    showToast("تم حفظ العلامة المرجعية");
  }
}

function renderBookmarkCard(b) {
  const s = QURAN[b.surah - 1];
  const aText = s?.a[b.ayah - 1]?.[1] || "";
  return `
    <div class="bookmark-item">
      <div style="flex:1;min-width:0;cursor:pointer;" data-bm-open="${b.surah}:${b.ayah}:${b.page}">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px;">
          <span class="badge badge-gold">سورة ${escapeHtml(s.name)} • الآية ${toArNum(b.ayah)}</span>
          <span style="font-size:0.78rem;color:var(--ink-muted);">صفحة ${toArNum(b.page)}</span>
        </div>
        <div style="font-family:var(--font-quran);font-size:1.3rem;line-height:1.95;color:var(--ink);">${escapeHtml(aText)}</div>
      </div>
      <button class="btn btn-danger" style="padding:7px 12px;font-size:0.82rem;flex-shrink:0;" data-bm-del="${b.id}">حذف</button>
    </div>`;
}

function bindBookmarkCardEvents(root) {
  root.querySelectorAll("[data-bm-open]").forEach((el) => {
    el.addEventListener("click", () => {
      const [sn, an, pg] = el.dataset.bmOpen.split(":").map(Number);
      openReader({ surah: sn, ayah: an, page: pg, mode: "text", highlight: true });
    });
  });
  root.querySelectorAll("[data-bm-del]").forEach((el) => {
    el.addEventListener("click", () => {
      state.bookmarks = state.bookmarks.filter((b) => b.id !== el.dataset.bmDel);
      persist();
      showToast("تم حذف العلامة المرجعية");
      if (currentView === "home") renderIndexTabContent();
      if (currentView === "khatma") renderKhatmaView();
    });
  });
}

function renderKhatmaView() {
  const kh = state.khatma;
  const pct = Math.min(100, Math.round(((kh.currentPage || 1) / 604) * 100));
  const dailyPages = Math.max(1, Math.ceil(604 / Math.max(1, kh.days || 30)));
  const remainPages = Math.max(0, 604 - (kh.currentPage || 1));
  const estDaysLeft = Math.ceil(remainPages / dailyPages);

  $("#khatmaPanel").innerHTML = `
    <div class="card khatma-card">
      <div class="khatma-ring" style="--pct:${pct}">
        <div class="khatma-ring-val">
          <strong>${toArNum(pct)}%</strong>
          <span>من المصحف</span>
        </div>
      </div>
      <div style="width:100%;">
        <h3 style="margin:0 0 6px;font-family:var(--font-display);font-size:1.5rem;color:var(--primary);">خطة ختم القرآن الكريم</h3>
        <div class="khatma-stats">
          <div class="stat-box"><span>الصفحة الحالية</span><strong>${toArNum(kh.currentPage)} / ٦٠٤</strong></div>
          <div class="stat-box"><span>الورد اليومي</span><strong>${toArNum(dailyPages)} صفحة</strong></div>
          <div class="stat-box"><span>الأيام المتبقية</span><strong>${toArNum(estDaysLeft)} يوماً</strong></div>
          <div class="stat-box"><span>ختمات سابقة</span><strong>${toArNum(kh.completedCount || 0)}</strong></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
          <span style="font-size:0.86rem;color:var(--ink-secondary);font-weight:600;">مدة الختمة:</span>
          ${[7, 15, 30, 60]
            .map((d) => `<button class="chip ${kh.days === d ? "active" : ""}" style="${kh.days === d ? "background:var(--primary);color:var(--primary-contrast);border-color:var(--primary);" : ""}" data-kh-days="${d}">${toArNum(d)} يوماً</button>`)
            .join("")}
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="khLogWirdBtn" class="btn btn-primary">سجّلت ورد اليوم (+${toArNum(dailyPages)} ص)</button>
          <button id="khSyncBtn" class="btn btn-ghost">مزامنة مع آخر قراءة (ص ${toArNum(state.lastRead.page)})</button>
          <button id="khOpenBtn" class="btn btn-gold">افتح صفحة ${toArNum(kh.currentPage)}</button>
          <button id="khResetBtn" class="btn btn-danger">بدء ختمة جديدة</button>
        </div>
      </div>
    </div>
  `;

  $("#khatmaPanel").querySelectorAll("[data-kh-days]").forEach((b) => {
    b.addEventListener("click", () => {
      state.khatma.days = Number(b.dataset.khDays);
      persist();
      renderKhatmaView();
    });
  });
  $("#khLogWirdBtn").addEventListener("click", () => {
    const next = Math.min(604, (state.khatma.currentPage || 1) + dailyPages);
    state.khatma.currentPage = next;
    if (next === 604) {
      state.khatma.completedCount = (state.khatma.completedCount || 0) + 1;
      showToast("مبارك! أتممت ختمة كاملة للقرآن الكريم، تقبّل الله منك");
    } else {
      showToast(`تقبّل الله طاعتك! وصلت إلى صفحة ${toArNum(next)}`);
    }
    persist();
    renderKhatmaView();
  });
  $("#khSyncBtn").addEventListener("click", () => {
    state.khatma.currentPage = state.lastRead.page || 1;
    persist();
    showToast("تمت مزامنة الختمة مع آخر موضع قراءة");
    renderKhatmaView();
  });
  $("#khOpenBtn").addEventListener("click", () => {
    const p = state.khatma.currentPage || 1;
    const pInfo = META.pages[p - 1];
    openReader({ surah: pInfo.segs[0][0], ayah: pInfo.segs[0][1], page: p, mode: "pages" });
  });
  $("#khResetBtn").addEventListener("click", () => {
    state.khatma.currentPage = 1;
    state.khatma.startDate = new Date().toISOString().slice(0, 10);
    persist();
    showToast("تم بدء ختمة جديدة من الصفحة الأولى");
    renderKhatmaView();
  });

  $("#bookmarksCountBadge").textContent = `${toArNum(state.bookmarks.length)} علامة`;
  const listEl = $("#bookmarksList");
  if (!state.bookmarks.length) {
    listEl.innerHTML = `<div class="empty-state"><p>لا توجد علامات مرجعية محفوظة بعد.</p></div>`;
  } else {
    listEl.innerHTML = state.bookmarks.map(renderBookmarkCard).join("");
    bindBookmarkCardEvents(listEl);
  }
}

// =====================================================================
// AZKAR & ELECTRONIC TASBIH
// =====================================================================
function renderAzkarView() {
  $("#azkarModeList").classList.toggle("active", azkarMode === "azkar");
  $("#azkarModeTasbih").classList.toggle("active", azkarMode === "tasbih");
  const root = $("#azkarViewContent");

  if (azkarMode === "tasbih") {
    const t = state.tasbih;
    root.innerHTML = `
      <div class="card tasbih-stage">
        <div class="search-suggestions" style="justify-content:center;">
          ${TASBIH_PRESETS.map(
            (p) => `<button class="chip" style="${t.phrase === p ? "background:var(--primary);color:var(--primary-contrast);border-color:var(--primary);" : ""}" data-ts-phrase="${escapeHtml(p)}">${escapeHtml(p)}</button>`
          ).join("")}
        </div>
        <div class="tasbih-phrase">${escapeHtml(t.phrase)}</div>
        <button id="tasbihOrb" class="tasbih-orb" aria-label="اضغط للتسبيح">
          <span class="tasbih-count" id="tasbihCountVal">${toArNum(t.count)}</span>
          <span class="tasbih-target">${t.target > 0 ? `من ${toArNum(t.target)}` : "عد مفتوح"}</span>
        </button>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center;">
          <span style="font-size:0.86rem;color:var(--ink-muted);">الهدف:</span>
          ${[33, 99, 100, 0]
            .map((trg) => `<button class="chip" style="${t.target === trg ? "background:var(--gold-soft);border-color:var(--gold);color:var(--gold);" : ""}" data-ts-target="${trg}">${trg === 0 ? "مفتوح" : toArNum(trg)}</button>`)
            .join("")}
        </div>
        <div style="width:100%;display:flex;justify-content:space-between;align-items:center;padding-top:12px;border-top:1px solid var(--border);">
          <span style="font-size:0.9rem;color:var(--ink-secondary);">إجمالي تسبيحاتك: <strong>${toArNum(t.total)}</strong></span>
          <button id="tasbihResetBtn" class="btn btn-danger" style="padding:7px 14px;font-size:0.84rem;">تصفير العداد</button>
        </div>
      </div>`;

    root.querySelectorAll("[data-ts-phrase]").forEach((b) => {
      b.addEventListener("click", () => {
        state.tasbih.phrase = b.dataset.tsPhrase;
        state.tasbih.count = 0;
        persist();
        renderAzkarView();
      });
    });
    root.querySelectorAll("[data-ts-target]").forEach((b) => {
      b.addEventListener("click", () => {
        state.tasbih.target = Number(b.dataset.tsTarget);
        persist();
        renderAzkarView();
      });
    });
    $("#tasbihOrb").addEventListener("click", () => {
      state.tasbih.count += 1;
      state.tasbih.total += 1;
      haptic(18);
      if (state.tasbih.target > 0 && state.tasbih.count === state.tasbih.target) {
        haptic(80);
        showToast(`أتممت ${toArNum(state.tasbih.target)} تسبيحة، تقبّل الله منك`);
      }
      persist();
      $("#tasbihCountVal").textContent = toArNum(state.tasbih.count);
      const totalEl = root.querySelector("strong");
      if (totalEl) totalEl.textContent = toArNum(state.tasbih.total);
    });
    $("#tasbihResetBtn").addEventListener("click", () => {
      state.tasbih.count = 0;
      persist();
      renderAzkarView();
    });
    return;
  }

  const cat = AZKAR_CATEGORIES.find((c) => c.id === activeAzkarCat) || AZKAR_CATEGORIES[0];
  root.innerHTML = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;justify-content:space-between;align-items:center;">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${AZKAR_CATEGORIES.map(
          (c) => `<button class="chip" style="${c.id === cat.id ? "background:var(--primary);color:var(--primary-contrast);border-color:var(--primary);" : ""}" data-az-cat="${c.id}">${escapeHtml(c.title)}</button>`
        ).join("")}
      </div>
      <button id="azResetCatBtn" class="btn btn-ghost" style="padding:6px 12px;font-size:0.82rem;">إعادة العد</button>
    </div>
    <div>
      ${cat.items
        .map((it, idx) => {
          const key = `${cat.id}:${idx}`;
          const done = azkarProgress[key] || 0;
          const isDone = done >= it.count;
          const pct = Math.min(100, Math.round((done / it.count) * 100));
          return `
          <div class="zikr-card ${isDone ? "done" : ""}" data-az-item="${key}" data-az-max="${it.count}">
            <p class="zikr-text">${escapeHtml(it.text)}</p>
            <p class="zikr-source">${escapeHtml(it.source)}</p>
            <div class="zikr-footer">
              <span class="zikr-counter-pill">${isDone ? "✓ اكتمل الذكر" : `${toArNum(done)} / ${toArNum(it.count)}`}</span>
              <span style="font-size:0.8rem;color:var(--ink-muted);">${isDone ? "تقبّل الله منك" : "اضغط للعد"}</span>
            </div>
            <div class="zikr-progress-bg" style="width:${pct}%"></div>
          </div>`;
        })
        .join("")}
    </div>
  `;

  root.querySelectorAll("[data-az-cat]").forEach((b) => {
    b.addEventListener("click", () => {
      activeAzkarCat = b.dataset.azCat;
      renderAzkarView();
    });
  });
  $("#azResetCatBtn").addEventListener("click", () => {
    cat.items.forEach((_, idx) => delete azkarProgress[`${cat.id}:${idx}`]);
    renderAzkarView();
  });
  root.querySelectorAll("[data-az-item]").forEach((card) => {
    card.addEventListener("click", () => {
      const key = card.dataset.azItem;
      const max = Number(card.dataset.azMax);
      const cur = azkarProgress[key] || 0;
      if (cur >= max) return;
      azkarProgress[key] = cur + 1;
      haptic(cur + 1 === max ? 55 : 15);
      renderAzkarView();
    });
  });
}

// =====================================================================
// HADITH (40 NAWAWI — READ, REFLECT, MP3 + OFFLINE DOWNLOAD + TTS)
// =====================================================================
function toggleHadithBookmark(hadithNum) {
  const idx = state.hadithBookmarks.indexOf(hadithNum);
  if (idx >= 0) {
    state.hadithBookmarks.splice(idx, 1);
    showToast("تمت إزالة الحديث من المفضلة");
  } else {
    state.hadithBookmarks.unshift(hadithNum);
    showToast("تم حفظ الحديث في المفضلة");
  }
  persist();
}

function getHadithTopTopics() {
  const counts = new Map();
  for (const h of HADITH) {
    for (const tp of h.topics || []) {
      counts.set(tp, (counts.get(tp) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name]) => name);
}

function startHadithTts(h) {
  if (!speechReader.supported) {
    showToast("المتصفح الحالي لا يدعم القراءة الصوتية الآلية — استخدم تشغيل MP3");
    return;
  }
  // Stop MP3 audio so both never speak over each other
  if (player.current && !player.audio.paused) {
    player.audio.pause();
  }
  const speakingNow = speechReader.activeId === h.n;
  const fullText = `${h.title}. ${h.text}`;
  speechReader.speak(h.n, fullText);
  if (!speakingNow) {
    showToast("جارٍ القراءة الصوتية الآلية من الجهاز");
  }
}

async function renderHadithView() {
  await refreshCachedAudio();
  const totalBytes = cachedHadithAudioList.reduce((acc, i) => acc + (i.size || 0), 0);
  const badge = $("#hadithCacheBadge");
  if (badge) {
    badge.textContent = `${toArNum(cachedHadithAudioList.length)} حديث محفوظ (${formatBytes(totalBytes)})`;
  }

  renderHadithDailyCard();

  $("#hadithFilterAll").classList.toggle("active", hadithFilter === "all");
  $("#hadithFilterFav").classList.toggle("active", hadithFilter === "fav");
  $("#hadithFilterSaved").classList.toggle("active", hadithFilter === "saved");

  const topicsBar = $("#hadithTopicsBar");
  if (topicsBar) {
    const topics = getHadithTopTopics();
    topicsBar.innerHTML = [
      `<button class="chip ${hadithTopic === "all" ? "active" : ""}" data-hadith-topic="all">كل الموضوعات</button>`,
      ...topics.map(
        (tp) => `<button class="chip ${hadithTopic === tp ? "active" : ""}" data-hadith-topic="${escapeHtml(tp)}">${escapeHtml(tp)}</button>`
      )
    ].join("");
    topicsBar.querySelectorAll("[data-hadith-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        hadithTopic = btn.dataset.hadithTopic;
        renderHadithView();
      });
    });
  }

  renderHadithList();
}

function renderHadithDailyCard() {
  const box = $("#hadithDailyCard");
  if (!box) return;
  const dh = getDailyHadith();
  if (!dh) {
    box.style.display = "none";
    return;
  }
  box.style.display = "block";
  const isPlaying = player.current?.kind === "hadith" && player.current.hadithNum === dh.n;
  const isTts = speechReader.activeId === dh.n;

  box.innerHTML = `
    <div class="hadith-daily-top">
      <span class="hadith-daily-kicker">حديث اليوم للتدبر والتذكير • الحديث ${toArNum(dh.n)}</span>
      <span style="font-size:0.8rem;color:rgba(250,244,230,0.78);">${escapeHtml(dh.source)}</span>
    </div>
    <h3 class="hadith-daily-title">${escapeHtml(dh.title)}</h3>
    <p class="hadith-daily-text">${escapeHtml(dh.text)}</p>
    <div class="hadith-daily-meta">
      <span style="font-size:0.84rem;color:rgba(250,244,230,0.86);">${escapeHtml(dh.narrator)}</span>
      <div class="hadith-daily-actions">
        <button id="dhPlayBtn" class="btn btn-gold" style="padding:7px 14px;font-size:0.84rem;background:rgba(212,176,92,0.22);color:#fff6dc;border-color:rgba(212,176,92,0.55);">
          ${isPlaying ? "يُتلى الآن" : "استماع (الشيخ أحمد النفيس)"}
        </button>
        <button id="dhTtsBtn" class="btn btn-outline-light">
          ${isTts ? "إيقاف القراءة الآلية" : "قراءة آلية (بدون نت)"}
        </button>
        <button id="dhExplainBtn" class="btn btn-outline-light">الشرح والفوائد</button>
      </div>
    </div>
  `;

  $("#dhPlayBtn").addEventListener("click", () => {
    player.playHadith(dh.n, dh.title, dh.audioUrl);
  });
  $("#dhTtsBtn").addEventListener("click", () => {
    startHadithTts(dh);
  });
  $("#dhExplainBtn").addEventListener("click", () => {
    openSheet(
      `شرح الحديث ${toArNum(dh.n)}: ${dh.title}`,
      `
      <div class="sheet-ayah-box" style="font-size:1.2rem;line-height:2;text-align:right;">${escapeHtml(dh.text)}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
        <span class="badge">${escapeHtml(dh.narrator)}</span>
        <span class="badge badge-gold">${escapeHtml(dh.source)}</span>
      </div>
      <p class="sheet-tafsir-text" style="white-space:pre-line;">${escapeHtml(dh.explanation)}</p>
      <div class="sheet-actions">
        <button id="dhSheetPlay" class="btn btn-primary">استماع (MP3)</button>
        <button id="dhSheetTts" class="btn btn-gold">قراءة آلية (TTS)</button>
        <button id="dhSheetCopy" class="btn btn-ghost">نسخ الحديث والشرح</button>
      </div>
      `
    );
    $("#dhSheetPlay").addEventListener("click", () => {
      player.playHadith(dh.n, dh.title, dh.audioUrl);
      closeSheet();
    });
    $("#dhSheetTts").addEventListener("click", () => {
      startHadithTts(dh);
      closeSheet();
    });
    $("#dhSheetCopy").addEventListener("click", async () => {
      await copyText(`${dh.title}\n\n${dh.text}\n\n[${dh.narrator} — ${dh.source}]\n\nشرح وفوائد:\n${dh.explanation}`);
      showToast("تم نسخ الحديث مع الشرح");
    });
  });
}

function renderHadithList() {
  const listEl = $("#hadithList");
  if (!listEl) return;
  if (!HADITH.length) {
    listEl.innerHTML = `<div class="empty-state"><p>تعذّر تحميل بيانات الأحاديث النبوية حالياً.</p></div>`;
    return;
  }

  const rawQ = ($("#hadithSearchInput")?.value || "").trim();
  const qNorm = normalizeAr(rawQ);
  const favSet = new Set(state.hadithBookmarks);

  const filtered = HADITH.filter((h) => {
    if (hadithFilter === "fav" && !favSet.has(h.n)) return false;
    if (hadithFilter === "saved" && !cachedHadithAudioSet.has(audioKey(HADITH_RECITER.id, h.n))) return false;
    if (hadithTopic !== "all" && !(h.topics || []).includes(hadithTopic)) return false;
    if (qNorm) {
      const hay = normalizeAr(`${h.n} ${h.title} ${h.narrator} ${h.source} ${h.text} ${(h.topics || []).join(" ")} ${h.explanation}`);
      if (!hay.includes(qNorm) && String(h.n) !== rawQ) return false;
    }
    return true;
  });

  if (!filtered.length) {
    const emptyMsg =
      hadithFilter === "fav"
        ? "لم تضف أي حديث للمفضلة بعد. اضغط على زر «مفضلة» في أي حديث لحفظه هنا."
        : hadithFilter === "saved"
          ? "لم تحمّل صوت أي حديث للعمل بدون إنترنت بعد."
          : `لم يُعثر على حديث مطابق لـ "${escapeHtml(rawQ)}".`;
    listEl.innerHTML = `<div class="empty-state"><p>${emptyMsg}</p></div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((h) => {
      const k = audioKey(HADITH_RECITER.id, h.n);
      const isSaved = cachedHadithAudioSet.has(k);
      const dlPct = player.downloads.get(k);
      const isPlaying = player.current?.kind === "hadith" && player.current.hadithNum === h.n;
      const isTts = speechReader.activeId === h.n;
      const isFav = favSet.has(h.n);
      const isExpOpen = openHadithExplanations.has(h.n);

      return `
      <article class="hadith-card ${isPlaying ? "is-playing" : ""} ${isTts ? "is-tts" : ""}" data-hadith-card="${h.n}">
        <div class="hadith-card-top">
          <div class="hadith-card-title-wrap">
            <div class="surah-num" style="width:38px;height:38px;font-size:0.86rem;"><span>${toArNum(h.n)}</span></div>
            <div style="min-width:0;">
              <h3 class="hadith-card-title">${escapeHtml(h.title)}</h3>
              <div class="hadith-card-sub">
                <span>${escapeHtml(h.narrator)}</span>
                <span>•</span>
                <span class="badge badge-gold" style="padding:1px 8px;font-size:0.72rem;">${escapeHtml(h.source)}</span>
                ${isSaved ? `<span class="badge badge-success" style="padding:1px 8px;font-size:0.72rem;">صوت أوفلاين</span>` : ""}
              </div>
            </div>
          </div>
          <button class="btn btn-ghost hadith-fav-btn ${isFav ? "active" : ""}" style="padding:6px 10px;font-size:0.82rem;flex-shrink:0;" data-h-fav="${h.n}" title="${isFav ? "إزالة من المفضلة" : "إضافة للمفضلة"}">
            ${isFav ? "★ مفضل" : "☆ مفضلة"}
          </button>
        </div>

        <p class="hadith-text">${qNorm ? highlightMatch(h.text, qNorm) : escapeHtml(h.text)}</p>

        ${
          h.topics?.length
            ? `<div class="hadith-topics">${h.topics.map((tp) => `<span class="hadith-topic-tag">${escapeHtml(tp)}</span>`).join("")}</div>`
            : ""
        }

        <div class="hadith-actions">
          <button class="btn ${isPlaying ? "btn-gold" : "btn-primary"}" data-h-play="${h.n}">
            ${isPlaying ? "يُتلى الآن" : "استماع (MP3)"}
          </button>
          <button class="btn ${isTts ? "btn-gold" : "btn-ghost"}" data-h-tts="${h.n}">
            ${isTts ? "إيقاف القراءة" : "قراءة آلية"}
          </button>
          ${
            dlPct !== undefined
              ? `<span class="dl-progress" data-dl-key="${k}">${toArNum(dlPct)}%</span>`
              : isSaved
                ? `<button class="btn btn-danger" data-h-del="${h.n}" title="حذف الصوت من الجهاز">حذف الصوت</button>`
                : `<button class="btn btn-ghost" data-h-dl="${h.n}" data-dl-key="${k}">تحميل أوفلاين</button>`
          }
          <button class="btn btn-ghost" data-h-exp="${h.n}">${isExpOpen ? "إخفاء الشرح" : "الشرح والفوائد"}</button>
          <button class="btn btn-ghost" data-h-copy="${h.n}">نسخ</button>
        </div>

        ${isExpOpen ? `<div class="hadith-explanation-box">${escapeHtml(h.explanation)}</div>` : ""}
      </article>`;
    })
    .join("");

  listEl.querySelectorAll("[data-h-fav]").forEach((b) => {
    b.addEventListener("click", () => {
      toggleHadithBookmark(Number(b.dataset.hFav));
      renderHadithList();
    });
  });
  listEl.querySelectorAll("[data-h-play]").forEach((b) => {
    b.addEventListener("click", () => {
      const h = HADITH.find((x) => x.n === Number(b.dataset.hPlay));
      if (h) player.playHadith(h.n, h.title, h.audioUrl);
    });
  });
  listEl.querySelectorAll("[data-h-tts]").forEach((b) => {
    b.addEventListener("click", () => {
      const h = HADITH.find((x) => x.n === Number(b.dataset.hTts));
      if (h) startHadithTts(h);
    });
  });
  listEl.querySelectorAll("[data-h-dl]").forEach((b) => {
    b.addEventListener("click", () => {
      if (!navigator.onLine) return showToast("يلزم اتصال بالإنترنت لتحميل صوت الحديث أول مرة");
      const h = HADITH.find((x) => x.n === Number(b.dataset.hDl));
      if (h) player.downloadHadith(h.n, h.audioUrl).catch(() => {});
    });
  });
  listEl.querySelectorAll("[data-h-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      const num = Number(b.dataset.hDel);
      await deleteCachedAudio(HADITH_RECITER.id, num);
      showToast(`تم حذف صوت الحديث ${toArNum(num)} من الجهاز`);
      renderHadithView();
    });
  });
  listEl.querySelectorAll("[data-h-exp]").forEach((b) => {
    b.addEventListener("click", () => {
      const num = Number(b.dataset.hExp);
      if (openHadithExplanations.has(num)) openHadithExplanations.delete(num);
      else openHadithExplanations.add(num);
      renderHadithList();
    });
  });
  listEl.querySelectorAll("[data-h-copy]").forEach((b) => {
    b.addEventListener("click", async () => {
      const h = HADITH.find((x) => x.n === Number(b.dataset.hCopy));
      if (!h) return;
      await copyText(`الحديث ${toArNum(h.n)}: ${h.title}\n\n${h.text}\n\n[${h.narrator} — ${h.source}]`);
      showToast("تم نسخ الحديث");
    });
  });
}

// =====================================================================
// SETTINGS & OFFLINE READINESS
// =====================================================================
async function renderSettings() {
  await refreshCachedAudio();
  const audioBytes = cachedAudioList.reduce((acc, i) => acc + (i.size || 0), 0);
  const hadithAudioBytes = cachedHadithAudioList.reduce((acc, i) => acc + (i.size || 0), 0);
  const totalAudioCount = cachedAudioList.length + cachedHadithAudioList.length;
  const pageCount = await getCachedPageCount();
  let quotaText = "غير متاح";
  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    quotaText = `${formatBytes(est.usage || 0)} من أصل ${formatBytes(est.quota || 0)}`;
  }

  $("#settingsBody").innerHTML = `
    <div class="card settings-group">
      <h3 style="margin:0;font-family:var(--font-display);font-size:1.35rem;color:var(--primary);">تخصيص القراءة</h3>
      <div class="setting-row">
        <div class="setting-label"><strong>مظهر التطبيق</strong><span>فاتح بلمسة ورق المصحف، دافئ، أو ليلي هادئ</span></div>
        <div class="segmented">
          <button data-st-theme="light" class="${state.settings.theme === "light" ? "active" : ""}">فاتح</button>
          <button data-st-theme="sepia" class="${state.settings.theme === "sepia" ? "active" : ""}">دافئ</button>
          <button data-st-theme="dark" class="${state.settings.theme === "dark" ? "active" : ""}">ليلي</button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-label"><strong>حجم الخط القرآني</strong><span>الحجم الحالي: ${toArNum(state.settings.fontSize)} بكسل</span></div>
        <input id="stFontRange" type="range" min="20" max="46" value="${state.settings.fontSize}" style="width:180px;accent-color:var(--primary);" />
      </div>
      <div class="setting-row">
        <div class="setting-label"><strong>الوضع الافتراضي للمصحف</strong><span>يمكنك التبديل في أي وقت داخل القارئ</span></div>
        <div class="segmented">
          <button data-st-rmode="text" class="${state.settings.readerMode === "text" ? "active" : ""}">نص متجاوب</button>
          <button data-st-rmode="pages" class="${state.settings.readerMode === "pages" ? "active" : ""}">صفحات المصحف</button>
        </div>
      </div>
    </div>

    <div class="card settings-group">
      <h3 style="margin:0;font-family:var(--font-display);font-size:1.35rem;color:var(--primary);">حالة العمل بدون إنترنت (Offline)</h3>
      <div class="setting-row">
        <div class="setting-label"><strong>القرآن والتفسير والأحاديث والأذكار</strong><span>١١٤ سورة • ٦,٢٣٦ آية • ${toArNum(HADITH.length || 42)} حديثاً نبوياً</span></div>
        <span class="badge badge-success">${swRegistration ? "✓ محفوظ بالكامل" : "متاح حالياً"}</span>
      </div>
      <div class="setting-row">
        <div class="setting-label"><strong>الصوتيات المحفوظة (تلاوات وأحاديث)</strong><span>${toArNum(cachedAudioList.length)} سورة (${formatBytes(audioBytes)}) • ${toArNum(cachedHadithAudioList.length)} حديث (${formatBytes(hadithAudioBytes)})</span></div>
        <button id="stClearAudioBtn" class="btn btn-danger" style="padding:7px 14px;font-size:0.84rem;" ${!totalAudioCount ? "disabled style='opacity:0.45'" : ""}>مسح الصوتيات</button>
      </div>
      <div class="setting-row">
        <div class="setting-label"><strong>صور صفحات المصحف المحفوظة</strong><span>${toArNum(pageCount)} صفحة من ٦٠٤</span></div>
        <button id="stClearPagesBtn" class="btn btn-danger" style="padding:7px 14px;font-size:0.84rem;" ${!pageCount ? "disabled style='opacity:0.45'" : ""}>مسح الصور</button>
      </div>
      <div class="setting-row">
        <div class="setting-label"><strong>إجمالي مساحة التخزين المستخدمة</strong><span>${quotaText}</span></div>
        <span class="badge">${navigator.onLine ? "متصل بالإنترنت" : "بدون إنترنت"}</span>
      </div>
    </div>

    <div class="card settings-group">
      <h3 style="margin:0;font-family:var(--font-display);font-size:1.35rem;color:var(--primary);">تثبيت التطبيق على جهازك (PWA)</h3>
      <p style="margin:0;font-size:0.92rem;line-height:1.8;color:var(--ink-secondary);">
        يمكنك تثبيت «المصحف الشريف» كتطبيق مستقل على هاتفك أو الكمبيوتر ليعمل مباشرة من الشاشة الرئيسية وبدون إنترنت.
        على الآيفون (Safari): اضغط زر المشاركة ثم <strong>«إضافة إلى الشاشة الرئيسية»</strong>.
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button id="stInstallBtn" class="btn btn-primary" ${!deferredInstallPrompt ? "style='display:none'" : ""}>تثبيت التطبيق الآن</button>
      </div>
    </div>
  `;

  $("#settingsBody").querySelectorAll("[data-st-theme]").forEach((b) => {
    b.addEventListener("click", () => {
      applyTheme(b.dataset.stTheme);
      renderSettings();
    });
  });
  $("#stFontRange").addEventListener("input", (e) => {
    applyFontSize(Number(e.target.value));
    renderSettings();
  });
  $("#settingsBody").querySelectorAll("[data-st-rmode]").forEach((b) => {
    b.addEventListener("click", () => {
      state.settings.readerMode = b.dataset.stRmode;
      persist();
      renderSettings();
    });
  });
  $("#stClearAudioBtn").addEventListener("click", async () => {
    await clearAllCachedAudio();
    showToast("تم مسح جميع الصوتيات المحفوظة");
    renderSettings();
  });
  $("#stClearPagesBtn").addEventListener("click", async () => {
    await clearCachedPages();
    showToast("تم مسح صور الصفحات المحفوظة");
    renderSettings();
  });
  const instBtn = $("#stInstallBtn");
  if (instBtn && deferredInstallPrompt) {
    instBtn.addEventListener("click", triggerInstall);
  }
}

async function triggerInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $("#installAppBtnSidebar").style.display = "none";
}

// =====================================================================
// INITIALIZATION & EVENT BINDINGS
// =====================================================================
function bindGlobalEvents() {
  $$(".nav-trigger").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.view));
  });

  $$(".theme-pill").forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.dataset.setTheme));
  });

  $("#mobileThemeBtn").addEventListener("click", () => {
    const order = ["light", "sepia", "dark"];
    const next = order[(order.indexOf(state.settings.theme) + 1) % order.length];
    applyTheme(next);
  });

  $("#homeKhatmaStrip").addEventListener("click", () => navigate("khatma"));
  $("#homeKhatmaStrip").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") navigate("khatma");
  });

  $$("[data-index-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      indexTab = btn.dataset.indexTab;
      $$("[data-index-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      renderIndexTabContent();
    });
  });

  $("#indexFilterInput").addEventListener("input", () => renderIndexTabContent());

  // Reader toolbar
  $("#readerBackBtn").addEventListener("click", () => navigate("home"));
  $("#readerJumpBtn").addEventListener("click", openJumpSheet);
  $$("[data-reader-mode]").forEach((b) => {
    b.addEventListener("click", () => {
      state.settings.readerMode = b.dataset.readerMode;
      persist();
      renderReader();
    });
  });
  $("#fontMinusBtn").addEventListener("click", () => {
    applyFontSize(state.settings.fontSize - 2);
    showToast(`حجم الخط: ${toArNum(state.settings.fontSize)}`);
  });
  $("#fontPlusBtn").addEventListener("click", () => {
    applyFontSize(state.settings.fontSize + 2);
    showToast(`حجم الخط: ${toArNum(state.settings.fontSize)}`);
  });
  $("#readerPlayBtn").addEventListener("click", () => {
    const s = QURAN[readerSurah - 1];
    player.playSurah(state.settings.reciterId, s.n, s.name);
  });

  // Keyboard arrow navigation in Mushaf page mode
  window.addEventListener("keydown", (e) => {
    if (currentView !== "reader" || state.settings.readerMode !== "pages") return;
    if (document.activeElement?.tagName === "INPUT") return;
    if (e.key === "ArrowLeft") changeMushafPage(1);
    else if (e.key === "ArrowRight") changeMushafPage(-1);
  });

  // Global search
  let searchTimer = null;
  $("#globalSearchInput").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderSearchResults(e.target.value), 120);
  });
  $$("[data-suggest]").forEach((b) => {
    b.addEventListener("click", () => {
      $("#globalSearchInput").value = b.dataset.suggest;
      renderSearchResults(b.dataset.suggest);
    });
  });

  // Audio filters
  $("#audioFilterAll").addEventListener("click", () => { audioFilter = "all"; renderAudioView(); });
  $("#audioFilterSaved").addEventListener("click", () => { audioFilter = "saved"; renderAudioView(); });
  $("#audioSearchInput").addEventListener("input", () => renderAudioView());

  // Hadith filters & search
  $$("[data-hadith-filter]").forEach((b) => {
    b.addEventListener("click", () => {
      hadithFilter = b.dataset.hadithFilter;
      renderHadithView();
    });
  });
  let hadithSearchTimer = null;
  const hSearch = $("#hadithSearchInput");
  if (hSearch) {
    hSearch.addEventListener("input", () => {
      clearTimeout(hadithSearchTimer);
      hadithSearchTimer = setTimeout(() => renderHadithList(), 120);
    });
  }

  // Mini player controls (works for both Quran surahs and Nawawi hadiths)
  $("#mpPlayBtn").addEventListener("click", () => player.togglePlay());
  $("#mpCloseBtn").addEventListener("click", () => player.stop());
  $("#mpSeek").addEventListener("input", (e) => player.seek(Number(e.target.value) / 1000));
  $("#mpPrevBtn").addEventListener("click", () => {
    if (!player.current) return;
    if (player.current.kind === "hadith") {
      const prevH = HADITH.find((h) => h.n === (player.current.hadithNum || 1) - 1);
      if (prevH) player.playHadith(prevH.n, prevH.title, prevH.audioUrl);
    } else if (player.current.surahNum > 1) {
      const prev = QURAN[player.current.surahNum - 2];
      player.playSurah(player.current.reciterId, prev.n, prev.name);
    }
  });
  $("#mpNextBtn").addEventListener("click", () => {
    if (!player.current) return;
    if (player.current.kind === "hadith") {
      const nextH = HADITH.find((h) => h.n === (player.current.hadithNum || 1) + 1);
      if (nextH) player.playHadith(nextH.n, nextH.title, nextH.audioUrl);
    } else if (player.current.surahNum < 114) {
      const next = QURAN[player.current.surahNum];
      player.playSurah(player.current.reciterId, next.n, next.name);
    }
  });

  // Azkar / Tasbih toggle
  $$("[data-azkar-mode]").forEach((b) => {
    b.addEventListener("click", () => {
      azkarMode = b.dataset.azkarMode;
      renderAzkarView();
    });
  });

  // Sheet close
  $("#sheetCloseBtn").addEventListener("click", closeSheet);
  $("#sheetBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "sheetBackdrop") closeSheet();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSheet();
  });

  // PWA install & online status
  window.addEventListener("online", updateOnlineBadge);
  window.addEventListener("offline", updateOnlineBadge);
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $("#installAppBtnSidebar").style.display = "inline-flex";
  });
  $("#installAppBtnSidebar").addEventListener("click", triggerInstall);
}

async function init() {
  applyTheme(state.settings.theme);
  applyFontSize(state.settings.fontSize);
  updateOnlineBadge();
  bindGlobalEvents();

  try {
    const [qRes, tRes, mRes, hRes] = await Promise.all([
      fetch("./data/quran.json"),
      fetch("./data/tafsir.json"),
      fetch("./data/meta.json"),
      fetch("./data/hadith.json").catch(() => null)
    ]);
    QURAN = await qRes.json();
    TAFSIR = await tRes.json();
    META = await mRes.json();
    if (hRes && hRes.ok) {
      const hData = await hRes.json();
      HADITH = Array.isArray(hData.items) ? hData.items : [];
    }
  } catch (err) {
    $(".splash-sub").textContent = "تعذّر تحميل ملفات المصحف، تأكد من تشغيل التطبيق عبر خادم محلي.";
    console.error(err);
    return;
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        swRegistration = reg;
      })
      .catch((err) => console.warn("SW registration skipped:", err));
  }

  await refreshCachedAudio();
  renderHome();
  $("#splashScreen").classList.add("hidden");
}

init();
