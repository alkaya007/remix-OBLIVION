(() => {
  'use strict';

  // Resolve OBLIVION origin dynamically from the loaded <script> URL (works across any Render/custom domain)
  const cur = document.currentScript;
  let APP_ORIGIN = '';
  try {
    if (cur && cur.src) {
      const parsedSrc = new URL(cur.src);
      if (parsedSrc.protocol === 'http:' || parsedSrc.protocol === 'https:') {
        APP_ORIGIN = parsedSrc.origin;
      }
    }
  } catch {
    APP_ORIGIN = '';
  }
  if (!APP_ORIGIN && typeof window.__OBLIVION_ORIGIN__ === 'string') {
    try {
      const parsedFallback = new URL(window.__OBLIVION_ORIGIN__);
      if (parsedFallback.protocol === 'http:' || parsedFallback.protocol === 'https:') {
        APP_ORIGIN = parsedFallback.origin;
      }
    } catch {
      APP_ORIGIN = '';
    }
  }

  // Instant corner feedback toast so user immediately sees the bookmarklet started
  const existingToast = document.getElementById('obl_bm_toast');
  if (existingToast && existingToast.parentNode) {
    existingToast.parentNode.removeChild(existingToast);
  }
  const toastEl = document.createElement('div');
  toastEl.id = 'obl_bm_toast';
  toastEl.style.cssText =
    'position:fixed;right:14px;bottom:14px;z-index:2147483647;background:#12101e;color:#e2e8f0;border:1px solid #8b5cf6;border-radius:12px;padding:10px 14px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;font-weight:600;box-shadow:0 8px 28px rgba(0,0,0,.55);pointer-events:none;transition:opacity .25s ease';
  toastEl.textContent = 'OBLIVION: Bölüm alınıyor...';
  (document.body || document.documentElement).appendChild(toastEl);

  const removeToastSoon = (delayMs) => {
    window.setTimeout(() => {
      toastEl.style.opacity = '0';
      window.setTimeout(() => {
        if (toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
      }, 260);
    }, delayMs);
  };

  const existingOverlay = document.getElementById('obl_bm');
  if (existingOverlay) {
    existingOverlay.style.display = 'flex';
    removeToastSoon(1000);
    return;
  }

  const tx = (s) =>
    String(s || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t\f\v]+/g, ' ')
      .trim();

  const normalizeAsciiTr = (s) =>
    tx(s)
      .toLocaleLowerCase('tr-TR')
      .replace(/ı/g, 'i')
      .replace(/ğ/g, 'g')
      .replace(/ü/g, 'u')
      .replace(/ş/g, 's')
      .replace(/ö/g, 'o')
      .replace(/ç/g, 'c')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  const mk = (tag, css, parent, text) => {
    const el = document.createElement(tag);
    if (css) el.style.cssText = css;
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  };

  const parseNumToken = (raw) => {
    if (!raw) return null;
    const n = Number(String(raw).replace(',', '.').trim());
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const canonicalUrlKey = (rawUrl) => {
    try {
      const u = new URL(rawUrl);
      const path = u.pathname.replace(/\/+$/, '').toLowerCase();
      return u.origin.toLowerCase() + path + (u.search || '');
    } catch {
      return String(rawUrl || '').trim().replace(/\/+$/, '');
    }
  };

  const trunc = (str, maxLen) => {
    const s = tx(str);
    return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s;
  };

  /**
   * Shared chapter number extractor (matches src/utils/chapterNumbering.ts):
   * 1. Explicit full label in title (`Bölüm 824`, `Chapter 12.5`, `15. Bölüm`) — beats `BLM 829`
   * 2. Abbreviated label (`Ch. 824`, `Blm 824`, `Ep. 12`, `Part 5`, `Kısım 5`, `#824`)
   * 3. Leading number (`824 - Başlık`, `824: Başlık`, `824. Başlık`)
   * 4. Prologue / Intro (`Önsöz`, `Prologue`, `Giriş` -> 0)
   * 5. Source URL slug (`/bolum-824`, `/chapter-824`, `/ch-824`)
   */
  const extractChapterNumber = (title, sourceUrl) => {
    const clean = tx(title);
    if (clean) {
      const m1 = clean.match(
        /(?:^|[\s([\-–—:|/])(?:bölüm|bolum|chapter|episode)\s*#?\s*(\d+(?:[.,]\d+)?)\b/i
      );
      if (m1 && m1[1]) {
        const v = parseNumToken(m1[1]);
        if (v !== null) return v;
      }

      const m1b = clean.match(
        /(?:^|[\s([\-–—:|/])(\d+(?:[.,]\d+)?)\s*\.\s*(?:bölüm|bolum|chapter)\b/i
      );
      if (m1b && m1b[1]) {
        const v = parseNumToken(m1b[1]);
        if (v !== null) return v;
      }

      const m1c = clean.match(
        /(?:^|[\s([\-–—:|/])(?:ch\.?|ep\.?|blm\.?|part|kısım|kisim)\s*#?\s*(\d+(?:[.,]\d+)?)\b/i
      );
      if (m1c && m1c[1]) {
        const v = parseNumToken(m1c[1]);
        if (v !== null) return v;
      }

      const m1d = clean.match(/(?:^|[\s([\-–—:])#\s*(\d+(?:[.,]\d+)?)\b/);
      if (m1d && m1d[1]) {
        const v = parseNumToken(m1d[1]);
        if (v !== null) return v;
      }

      const m2 = clean.match(/^(\d+(?:[.,]\d+)?)(?:\s*(?:[-–—:.|)]|\s+(?=\S))|\s*$)/);
      if (m2 && m2[1]) {
        const v = parseNumToken(m2[1]);
        if (v !== null) return v;
      }

      if (
        /(?:^|[\s\-–—:|/])(önsöz|onsoz|prologue|prolog|giriş|giris|introduction)(?:$|[\s\-–—:|/])/i.test(
          clean
        )
      ) {
        return 0;
      }
    }

    const rawUrl = String(sourceUrl || '').trim();
    if (rawUrl) {
      let urlPath = rawUrl;
      try {
        urlPath = decodeURIComponent(new URL(rawUrl).pathname);
      } catch {
        urlPath = rawUrl;
      }
      const mUrl = urlPath.match(
        /(?:^|[/\-_])(?:bölüm|bolum|chapter|ch|ep|episode|part|blm)[/\-_]?(\d+(?:[.,]\d+)?)(?:$|[/\-_.?#])/i
      );
      if (mUrl && mUrl[1]) {
        const v = parseNumToken(mUrl[1]);
        if (v !== null) return v;
      }
    }
    return null;
  };

  /**
   * Preserves the site's REAL chronological order (keeping unnumbered specials/announcements
   * right in their original place!) instead of dumping unnumbered chapters to the end.
   * Only reverses the entire array once when firstNum > lastNum (newest-first listing -> oldest-first).
   */
  const orientChronologicalLinks = (rawArr) => {
    const arr = rawArr.slice();
    let firstNum = null;
    let lastNum = null;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].n !== null) {
        firstNum = arr[i].n;
        break;
      }
    }
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].n !== null) {
        lastNum = arr[i].n;
        break;
      }
    }
    if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
      arr.reverse();
    }
    return arr;
  };

  const PRIORITY_SELECTORS = [
    '#chapter-content',
    '.chapter-content',
    '.chr-c',
    '#chr-content',
    '.reading-content',
    '.prose',
    '.chapter-body',
    '.entry-content',
    '.epcontent',
    '.post-content',
    'article',
    'main'
  ].join(',');

  // Non-content tags that can always be removed safely
  const ALWAYS_STRIP_SELECTORS = [
    'script',
    'style',
    'noscript',
    'iframe',
    'svg',
    'ins',
    'template',
    'header',
    'footer',
    'nav',
    'aside',
    'form',
    'button',
    'input',
    'select',
    'textarea'
  ].join(',');

  // Broad UI/chrome selectors: NEVER delete a matched element if it holds >1200 chars or >6 <p> tags.
  // Avoids substring traps like [class*="ad-"] / [class*="ads"] which match "read-", "head-", "reads", etc.
  const BROAD_JUNK_SELECTORS = [
    '[role="dialog"]',
    '[aria-modal="true"]',
    '[aria-hidden="true"]',
    '[hidden]',
    '[class*="modal"]',
    '[class*="drawer"]',
    '[class*="setting"]',
    '[class*="comment"]',
    '[id*="comment"]',
    '.comments',
    '#comments',
    '.comments-area',
    '.comment-list',
    '[class*="promo"]',
    '[class*="banner"]',
    '[class*="sidebar"]',
    '[class*="recommend"]',
    '[class*="related"]',
    '[class*="toast"]',
    '[class*="popup"]',
    '.ads',
    '.ad-box',
    '.ad-slot',
    '.ad-container',
    '.ad-wrapper',
    '.adsbygoogle',
    '[id^="google_ads"]',
    '[class*="advert"]',
    '.chapter-nav',
    '.nav-links',
    '.navigation',
    '.menu',
    '.navbar',
    '.share',
    '.social',
    '.cookie-banner'
  ].join(',');

  // Protects main story containers (>1200 chars or >6 <p> paragraphs) from accidental broad deletion
  const isProtectedMainContainer = (el) => {
    if (!el) return false;
    try {
      if (tx(el.textContent).length > 1200) return true;
      if (el.querySelectorAll && el.querySelectorAll('p').length > 6) return true;
    } catch {
      // Ignore DOM inspection errors
    }
    return false;
  };

  // Only true loading-skeleton phrases indicate an unloaded SPA chapter
  const STORY_LOADING_RE =
    /(bölüm\s+yükleniyor|bolum\s+yukleniyor|loading\s+chapter|yükleniyor\.\.\.|yukleniyor\.\.\.)/i;

  // Fixed site chrome lines to REMOVE from extracted text (never reject a real chapter for these!)
  const CHROME_LINE_JUNK_RE =
    /(kendi\s+hik[âa]yeni\s+burada\s+yay[ıi]nla|özgün\s+novelini\s+yaz|ozgun\s+novelini\s+yaz|okuyucu\s+ayarları|okuyucu\s+ayarlari|okuma\s+deneyiminizi\s+özelleştirin|okuma\s+deneyiminizi\s+ozellestirin|yazı\s+tipi\s+ailesi|yazi\s+tipi\s+ailesi|yorum\s+yapmak\s+için|hakaret\/taciz|bu\s+site\s+çerez|bölüm\s+yükleniyor|bolum\s+yukleniyor|loading\s+chapter|yorumu\s+bildir)/i;

  // Trailing comment block cut-off marker (applied ONLY when index >= 800 AND >= 50% of full text!)
  const COMMENT_CUTOFF_RE =
    /(?:yorumu\s+bildir|^\s*yorumlar(?:\s*\(\d+\)|\s*:\s*|\s+\d+)?\s*$|^\s*comments?(?:\s*\(\d+\)|\s*:\s*|\s+\d+)?\s*$)/i;

  /**
   * Cleans site UI chrome lines and truncates trailing comment sections ONLY in the lower half
   * of the text (cutIndex >= 800 chars AND >= 50% of total text) so top-of-page "Yorumlar" badges
   * NEVER slice off the story body!
   */
  const cleanExtractedText = (rawText) => {
    const rawLines = String(rawText || '').split(/\n+/);

    // Pass 1: filter obvious short UI/chrome lines while marking candidate comment-section boundaries
    const filtered = [];
    let totalKeptChars = 0;
    for (let i = 0; i < rawLines.length; i++) {
      const line = tx(rawLines[i]);
      if (!line) continue;
      const isCommentBoundary = COMMENT_CUTOFF_RE.test(line);
      if (
        !isCommentBoundary &&
        line.length < 300 &&
        (NAV_LINE_JUNK_RE.test(line) || CHROME_LINE_JUNK_RE.test(line))
      ) {
        continue;
      }
      filtered.push({ line, isCommentBoundary });
      if (!isCommentBoundary) totalKeptChars += line.length + 2;
    }

    // Pass 2: cut at comment boundary ONLY after >= 800 chars (and past first 50%, capped at 2500
    // so long comment sections below a chapter don't push the 50% threshold past the story end)
    const kept = [];
    let charsSoFar = 0;
    const minCutOffset = Math.max(800, Math.min(2500, Math.floor(totalKeptChars * 0.5)));
    for (let i = 0; i < filtered.length; i++) {
      const entry = filtered[i];
      if (entry.isCommentBoundary) {
        if (charsSoFar >= minCutOffset) {
          break;
        }
        // Appeared in header / upper half -> skip just this line, DO NOT truncate story below!
        continue;
      }
      kept.push(entry.line);
      charsSoFar += entry.line.length + 2;
    }

    return kept.join('\n\n');
  };

  /**
   * Only rejects genuinely unloaded/short text (< 250 chars or loading shell with < 800 chars).
   * NEVER rejects a real chapter (>= 800 cleaned chars and >= 5 narrative paragraphs).
   */
  const isLoadingOrChromeText = (text, minChars) => {
    const threshold = typeof minChars === 'number' ? minChars : 250;
    const raw = String(text || '').trim();
    const cleaned = cleanExtractedText(raw);
    const cleanedLen = cleaned.length;

    const narrativeParagraphs = cleaned
      .split(/\n+/)
      .map(tx)
      .filter((line) => line.length >= 25).length;

    // Real chapter safe-pass: >= 800 cleaned chars & >= 5 narrative paragraphs -> NEVER reject
    if (cleanedLen >= 800 && narrativeParagraphs >= 5) {
      return false;
    }

    if (!cleaned || cleanedLen < threshold) return true;

    // If raw text still says "Bölüm yükleniyor" / "Loading chapter" and cleaned story is < 800 chars -> unloaded
    if (STORY_LOADING_RE.test(raw) && cleanedLen < 800) return true;

    const sentenceMatches = cleaned.match(/[.!?…]+(?:\s|$|["'”’)\]])/g);
    const sentenceCount = sentenceMatches ? sentenceMatches.length : 0;
    if (narrativeParagraphs < 3 && sentenceCount < 3) return true;

    return false;
  };

  const PRIMARY_BOOK_TITLE_SELECTORS = [
    '.novel-title',
    '.book-title',
    '.series-title',
    '.manga-title',
    '.novel-name',
    '.book-name',
    '.post-title h1',
    'main h1',
    'article h1',
    'h1'
  ].join(',');

  const BREADCRUMB_BOOK_SELECTORS = [
    'nav[aria-label*="breadcrumb"] a',
    '.breadcrumb a',
    '.breadcrumbs a',
    '[itemtype*="BreadcrumbList"] a',
    'a[href*="/novel/"]',
    'a[href*="/book/"]',
    'a[href*="/series/"]',
    'a[href*="/roman/"]',
    'a[href*="/kitap/"]',
    'a[href*="/manga/"]'
  ].join(',');

  // Generic category / site navigation labels that must NEVER become the book title or chapter links
  const GENERIC_CATEGORY_RE =
    /^(ana sayfa|anasayfa|home|novels?|noveller|books?|romanlar|kitaplar|bölümler|bolumler|chapters?|index|kütüphane|kitaplık|kitaplik|library|all novels|tüm romanlar|series|seri|seriler|liste|menu|menü|keşfet|kesfet|explore|sıralama|siralama|ranking|rankings|bildirim|bildirimler|notifications?|profil|profile|giriş|giris|giriş yap|login|kayıt|kayit|kayıt ol|register|ara|arama|search|manga|mangalar|manhwa|webtoon|webtoons|favoriler|favorites|yer imleri|bookmarks?|duyurular|announcements?|son eklenenler|latest|popüler|popular|türler|genres?|discord|destek|bağış|donate)$/i;

  // Shortcut action buttons ("Son Bölüm", "İlk Bölüm", "Okumaya Başla", etc.) that must NEVER overwrite real chapters
  const SHORTCUT_EXACT_RE =
    /^(ilk bolum|son bolum|okumaya basla|devam et|okumaya devam et|first chapter|last chapter|latest chapter|read first|read latest|start reading|continue reading|onceki bolum|sonraki bolum|previous|previous chapter|prev|prev chapter|next|next chapter)$/i;

  const SHORTCUT_PREFIX_RE =
    /^(ilk bolum|son bolum|okumaya basla|devam et|okumaya devam et|first chapter|last chapter|latest chapter|read first|read latest|start reading|continue reading|onceki bolum|sonraki bolum|previous chapter|next chapter)(?:\s*[:\-–—•|·(]|\s+\d|\s*$)/i;

  const isShortcutNavText = (rawText, inChapterContainer) => {
    const norm = normalizeAsciiTr(rawText)
      .replace(/[«»‹›→←➔➜▶◀►◄]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!norm) return true;
    if (SHORTCUT_EXACT_RE.test(norm)) return true;
    // Outside a real chapter list container, shortcut buttons like "Son Bölüm • 824" or "İlk Bölüm (1)" must be skipped
    if (!inChapterContainer && SHORTCUT_PREFIX_RE.test(norm)) return true;
    return false;
  };

  const PURE_CHAPTER_RE =
    /^(bölüm|bolum|chapter|ch\.?|blm\.?|episode|ep\.?|part|kısım|cilt)\s*#?\d+(\s*[:.\-–—]\s*.*)?$/i;

  const NAV_LINE_JUNK_RE =
    /^(önceki(\s+bölüm)?|sonraki(\s+bölüm)?|prev(ious)?(\s+chapter)?|next(\s+chapter)?|içindekiler|table of contents|yorumlar|yorum yaz|comments?|bölüm listesi|chapter list|ana sayfa|home|paylaş|share|rapor et|report)$/i;

  const cleanBookTitleSuffix = (raw) =>
    tx(raw)
      .replace(
        /\s*[-|–—:]\s*(NovelBin|FreeWebNovel|WebNovel|WuxiaWorld|LightNovelWorld|ReadNovelFull|NovelFull|NovelUpdates|BoxNovel|Ranobes|ScribbleHub|RoyalRoad|FenrirScans|Fenrir\s*Scans|Türkçe Novel|Novel Oku|Read Online|Free Online|Online Oku|Web Novel|Light Novel).*$/i,
        ''
      )
      .replace(/\s*[-|–—:]?\s*(bölüm|bolum|chapter|ch\.?|episode|ep\.?)\s*#?\d+.*$/i, '')
      .replace(/\s*\|\s*[^|]{2,40}$/i, '')
      .trim();

  const isUsableBookTitle = (text) => {
    const clean = tx(text);
    if (!clean || clean.length < 2 || clean.length > 140) return false;
    if (GENERIC_CATEGORY_RE.test(clean)) return false;
    if (PURE_CHAPTER_RE.test(clean)) return false;
    return true;
  };

  const extractTitleFromSlug = (pageUrl) => {
    try {
      const parsed = new URL(pageUrl);
      const segs = parsed.pathname.split('/').filter(Boolean);
      for (let i = segs.length - 1; i >= 0; i--) {
        const seg = decodeURIComponent(segs[i] || '').trim();
        if (!seg || /^\d+$/.test(seg)) continue;
        if (
          /^(novel|novels|noveller|book|books|series|seriler|roman|romanlar|kitap|kitaplar|manga|chapters?|bolum|bölüm|read|oku|b|n|tr|en|kesfet|siralama|kitaplik)$/i.test(
            seg
          )
        ) {
          continue;
        }
        if (/^(bolum|bölüm|chapter|ch|ep|episode|part|blm)[-_]?\d+/i.test(seg)) continue;
        const pretty = seg
          .replace(/\.(html?|php|aspx?)$/i, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (pretty.length >= 2 && !GENERIC_CATEGORY_RE.test(pretty)) {
          return pretty.replace(/\b\w/g, (m) => m.toUpperCase());
        }
      }
      return parsed.hostname.replace(/^www\./i, '');
    } catch {
      return 'Web Romanı';
    }
  };

  const extractBookTitle = (doc, pageUrl) => {
    let currentPath = '';
    try {
      currentPath = new URL(pageUrl).pathname.replace(/\/+$/, '').toLowerCase();
    } catch {
      currentPath = '';
    }

    const isChapterPageUrl = /(?:^|[/\-_])(bolum|bölüm|chapter|ch|ep|episode|blm)[/\-_]?\d+/i.test(
      currentPath
    );

    // 1. On TOC / novel detail pages, prefer real H1 / novel-title first
    if (!isChapterPageUrl) {
      const primaryEls = doc.querySelectorAll(PRIMARY_BOOK_TITLE_SELECTORS);
      for (let i = 0; i < primaryEls.length; i++) {
        const el = primaryEls[i];
        if (el.closest('header,nav,footer,.menu,.navbar,.sidebar')) continue;
        const cleaned = cleanBookTitleSuffix(el.textContent || '') || tx(el.textContent);
        if (isUsableBookTitle(cleaned)) return cleaned;
      }
    }

    // 2. Check breadcrumbs / novel-title links (ignoring generic categories)
    const crumbEls = doc.querySelectorAll(BREADCRUMB_BOOK_SELECTORS);
    for (let i = 0; i < crumbEls.length; i++) {
      const el = crumbEls[i];
      const text = tx(el.textContent);
      if (!isUsableBookTitle(text)) continue;

      if (el.tagName === 'A') {
        const href = (el.getAttribute('href') || '').trim();
        if (href) {
          try {
            const linkPath = new URL(href, pageUrl).pathname.replace(/\/+$/, '').toLowerCase();
            if (
              currentPath &&
              linkPath === currentPath &&
              /(bolum|bölüm|chapter|ch[-_]?\d)/i.test(linkPath)
            ) {
              continue;
            }
            if (
              /(bolum|bölüm|chapter|ch[-_]?\d)/i.test(linkPath) &&
              !/\/(novel|book|series|roman|kitap)\//i.test(linkPath)
            ) {
              continue;
            }
            if (
              /^\/?(novels?|noveller|romanlar|seriler|books?|kitaplar|manga|kesfet|siralama|kitaplik)?$/i.test(
                linkPath
              )
            ) {
              continue;
            }
          } catch {
            // Ignore malformed href
          }
        }
      }

      const cleaned = cleanBookTitleSuffix(text) || text;
      if (isUsableBookTitle(cleaned)) return cleaned;
    }

    // 3. Dedicated novel-title elements even on chapter pages
    const dedicatedEls = doc.querySelectorAll(
      '.novel-title,.book-title,.series-title,.manga-title,.novel-name,.book-name'
    );
    for (let i = 0; i < dedicatedEls.length; i++) {
      const cleaned = cleanBookTitleSuffix(dedicatedEls[i].textContent || '');
      if (isUsableBookTitle(cleaned)) return cleaned;
    }

    // 4. Cleaned og:title & document.title
    const ogEl = doc.querySelector('meta[property="og:title"]');
    const cleanedOg = cleanBookTitleSuffix(ogEl ? ogEl.getAttribute('content') || '' : '');
    if (isUsableBookTitle(cleanedOg)) return cleanedOg;

    const cleanedDocTitle = cleanBookTitleSuffix(doc.title || '');
    if (isUsableBookTitle(cleanedDocTitle)) return cleanedDocTitle;

    // 5. H1 fallback
    const h1 = doc.querySelector('h1');
    const cleanedH1 = cleanBookTitleSuffix(h1 ? h1.textContent || '' : '');
    if (isUsableBookTitle(cleanedH1)) return cleanedH1;

    return extractTitleFromSlug(pageUrl);
  };

  /**
   * Cleans a chapter list anchor title by removing inner date/time/badge nodes and stripping
   * leading list badges (`BLM 829`) and trailing relative dates (`2 gün önce`, `3 days ago`, etc.).
   */
  const cleanChapterTitleText = (rawText) => {
    let s = tx(rawText);
    if (!s) return '';

    // Strip trailing relative timestamps & dates (repeat in case multiple badges exist)
    for (let pass = 0; pass < 3; pass++) {
      const next = s
        .replace(
          /\s*[•·|\-–—]?\s*\d+\s+(?:saniye|sn|dakika|dk|saat|gün|gun|hafta|ay|yıl|yil|second|sec|minute|min|hour|hr|day|week|wk|month|mo|year|yr)s?\s*(?:önce|once|ago)\s*$/i,
          ''
        )
        .replace(
          /\s*[•·|\-–—]?\s*(?:az önce|az once|bugün|bugun|dün|dun|just now|today|yesterday)\s*$/i,
          ''
        )
        .replace(
          /\s*[•·|\-–—]?\s*(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}[./-]\d{1,2}[./-]\d{1,2})\s*$/i,
          ''
        )
        .replace(
          /\s*[•·|\-–—]?\s*(?:ocak|şubat|subat|mart|nisan|mayıs|mayis|haziran|temmuz|ağustos|agustos|eylül|eylul|ekim|kasım|kasim|aralık|aralik|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-zğüşıöç]*\s+\d{1,2}(?:,?\s*\d{2,4})?\s*$/i,
          ''
        )
        .replace(/\s*[•·|\-–—]\s*(?:yeni|new|hot|free|ücretsiz|ucretsiz)\s*$/i, '')
        .replace(/\s*[•·|]\s*$/, '')
        .trim();
      if (next === s || next.length < 2) break;
      s = next;
    }

    // Strip leading list counter badge (`BLM 829 Bölüm 824: Elbette...` -> `Bölüm 824: Elbette...`,
    // `BLM 412 Kurabiyelerle İyileşti` -> `Kurabiyelerle İyileşti`), ONLY when meaningful title follows
    const strippedBlm = s.replace(
      /^(?:blm\.?\s*#?\d+(?:[.,]\d+)?)\s*[-–—:|•·]?\s+(?=\S{2,})/i,
      ''
    );
    if (strippedBlm && strippedBlm.length >= 2) {
      s = strippedBlm.trim();
    }

    // Also strip leading standalone numeric index badge when followed by explicit `Bölüm/Chapter` label
    // e.g. `829 Bölüm 824: Elbette...` -> `Bölüm 824: Elbette...`
    const strippedIdx = s.replace(
      /^\d+\s*[-–—:|•·]?\s+(?=(?:bölüm|bolum|chapter|ch\.?|episode|ep\.?)\s*#?\d+)/i,
      ''
    );
    if (strippedIdx && strippedIdx.length >= 2) {
      s = strippedIdx.trim();
    }

    return tx(s);
  };

  const extractCleanAnchorTitle = (a) => {
    try {
      const clone = a.cloneNode(true);
      const metaNodes = clone.querySelectorAll(
        'time,[class*="date" i],[class*="time" i],[class*="ago" i],[class*="views" i],[class*="view-count" i],[class*="release" i],svg'
      );
      for (let i = 0; i < metaNodes.length; i++) {
        if (metaNodes[i].parentNode) metaNodes[i].parentNode.removeChild(metaNodes[i]);
      }

      // Separate block/flex children with spaces so spans don't glue together (`BLM 829Bölüm 824`)
      const childEls = clone.querySelectorAll('span,div,p,small,strong,em,b');
      for (let i = 0; i < childEls.length; i++) {
        const el = childEls[i];
        const rawPiece = tx(el.textContent);
        if (
          /^(?:\d+\s+(?:saniye|dakika|saat|gün|gun|hafta|ay|yıl|yil|second|minute|hour|day|week|month|year)s?\s*(?:önce|once|ago)|az önce|dün|bugün|yesterday|today|just now)$/i.test(
            rawPiece
          )
        ) {
          if (el.parentNode) el.parentNode.removeChild(el);
          continue;
        }
        el.insertAdjacentText && el.insertAdjacentText('beforebegin', ' ');
        el.insertAdjacentText && el.insertAdjacentText('afterend', ' ');
      }

      const cleanedFromClone = cleanChapterTitleText(clone.textContent || '');
      if (cleanedFromClone.length >= 2) return cleanedFromClone;
    } catch {
      // Fallback to plain textContent cleaning
    }

    return cleanChapterTitleText(a.textContent || a.getAttribute('title') || '');
  };

  const scoreChapterTitle = (title, inChapterContainer) => {
    const s = tx(title);
    if (!s) return -1000;
    if (isShortcutNavText(s, false) || GENERIC_CATEGORY_RE.test(s)) return -1000;

    let score = 0;
    if (/^(?:bölüm|bolum|chapter|ch\.?|episode|ep\.?)\s*#?\d+/i.test(s)) score += 60;
    else if (/(?:bölüm|bolum|chapter|ch\.?|episode|ep\.?)\s*#?\d+/i.test(s)) score += 40;

    // Bonus for descriptive subtitle (`Bölüm 824: Elbette...`)
    if (/[:\-–—]\s*[a-zA-Z\u00c0-\u024f]{3,}/.test(s)) score += 25;
    if (inChapterContainer) score += 20;
    score += Math.min(s.length, 70) * 0.35;

    // Slight penalty if relative date or BLM badge remained
    if (/\b(?:gün önce|hafta önce|ay önce|days? ago|blm\s+\d+)\b/i.test(s)) score -= 25;
    return score;
  };

  const extractChapterTitle = (doc, fallbackTitle, bookTitle) => {
    const selectors = [
      '.chapter-title',
      '.chr-title',
      '.entry-title',
      '.chapter-heading',
      'h1',
      'h2'
    ];
    const normalizedBook = tx(bookTitle).toLowerCase();

    for (let s = 0; s < selectors.length; s++) {
      const els = doc.querySelectorAll(selectors[s]);
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (el.closest('header,nav,footer,.sidebar,.menu,.navbar')) continue;
        const t = cleanChapterTitleText(el.textContent || '');
        if (!t || t.length < 2 || t.length > 180) continue;
        if (normalizedBook && t.toLowerCase() === normalizedBook) continue;
        if (isShortcutNavText(t, false)) continue;
        return t;
      }
    }

    const fb = cleanChapterTitleText(fallbackTitle || '');
    if (fb && !isShortcutNavText(fb, false)) return fb;

    const dt = tx(doc.title);
    if (dt) {
      const m = dt.match(/((?:bölüm|bolum|chapter|ch\.?)\s*#?\d+[^|–—]*)/i);
      if (m && m[1]) return cleanChapterTitleText(m[1]);
      return dt.slice(0, 120);
    }
    return 'Bölüm';
  };

  // Losslessly preserves block/line boundaries (<br>, <p>, <div>, headings, etc.) on a cloned DOM node
  const extractLinesWithBlockBoundaries = (clone) => {
    const cloneDoc = clone.ownerDocument || document;

    const brs = clone.querySelectorAll('br');
    for (let i = 0; i < brs.length; i++) {
      const br = brs[i];
      if (br.parentNode) {
        br.parentNode.replaceChild(cloneDoc.createTextNode('\n'), br);
      }
    }

    const blockTags = clone.querySelectorAll(
      'p,div,h1,h2,h3,h4,h5,h6,blockquote,li,section,article,tr,hr'
    );
    for (let i = 0; i < blockTags.length; i++) {
      const b = blockTags[i];
      if (!b.parentNode) continue;
      b.parentNode.insertBefore(cloneDoc.createTextNode('\n'), b);
      if (b.nextSibling) {
        b.parentNode.insertBefore(cloneDoc.createTextNode('\n'), b.nextSibling);
      } else {
        b.parentNode.appendChild(cloneDoc.createTextNode('\n'));
      }
    }

    return String(clone.textContent || '');
  };

  // Uses live display/visibility pruning (NEVER opacity:0 so fade-in paragraphs survive) + >1200-char protection
  const extractTextFromElement = (sourceEl) => {
    const ownerDoc = sourceEl.ownerDocument;
    const liveWin = ownerDoc && ownerDoc.defaultView ? ownerDoc.defaultView : null;

    if (liveWin && !isProtectedMainContainer(sourceEl)) {
      try {
        const rootStyle = liveWin.getComputedStyle(sourceEl);
        if (rootStyle.display === 'none' || rootStyle.visibility === 'hidden') {
          return '';
        }
      } catch {
        // Ignore computed style errors
      }
    }

    const clone = sourceEl.cloneNode(true);

    // Strip genuinely hidden (display:none / visibility:hidden) small UI modals/drawers in live DOM;
    // NEVER prune opacity:0 (fade-in/scroll-reveal story paragraphs) and NEVER touch >1200-char containers
    if (liveWin) {
      try {
        const origNodes = sourceEl.querySelectorAll('*');
        const cloneNodes = clone.querySelectorAll('*');
        const count = Math.min(origNodes.length, cloneNodes.length);
        for (let i = 0; i < count; i++) {
          const origEl = origNodes[i];
          if (isProtectedMainContainer(origEl)) continue;
          const st = liveWin.getComputedStyle(origEl);
          if (st.display === 'none' || st.visibility === 'hidden') {
            cloneNodes[i].setAttribute('data-obl-hidden', '1');
          }
        }
        const hiddenCloneNodes = clone.querySelectorAll('[data-obl-hidden="1"]');
        for (let i = 0; i < hiddenCloneNodes.length; i++) {
          if (hiddenCloneNodes[i].parentNode) {
            hiddenCloneNodes[i].parentNode.removeChild(hiddenCloneNodes[i]);
          }
        }
      } catch {
        // Fallback to selector-based cleanup only
      }
    }

    // Remove bookmarklet panel itself if ever cloned inside body/main
    const ownPanels = clone.querySelectorAll('#obl_bm,#obl_bm_toast');
    for (let i = 0; i < ownPanels.length; i++) {
      if (ownPanels[i].parentNode) ownPanels[i].parentNode.removeChild(ownPanels[i]);
    }

    // 1. Always remove strictly non-content tags (script, style, nav, button, etc.)
    const alwaysJunk = clone.querySelectorAll(ALWAYS_STRIP_SELECTORS);
    for (let i = 0; i < alwaysJunk.length; i++) {
      if (alwaysJunk[i].parentNode) alwaysJunk[i].parentNode.removeChild(alwaysJunk[i]);
    }

    // 2. Broad UI/chrome selectors: strictly skip any node with >1200 chars or >6 <p> tags
    const broadJunk = clone.querySelectorAll(BROAD_JUNK_SELECTORS);
    for (let i = 0; i < broadJunk.length; i++) {
      const node = broadJunk[i];
      if (!node.parentNode) continue;
      if (isProtectedMainContainer(node)) continue;
      node.parentNode.removeChild(node);
    }

    return cleanExtractedText(extractLinesWithBlockBoundaries(clone));
  };

  const extractNextDataText = (doc) => {
    try {
      const sc = doc.getElementById('__NEXT_DATA__');
      if (!sc || !sc.textContent) return '';
      const queue = [JSON.parse(sc.textContent)];
      let visited = 0;
      let best = '';
      while (queue.length > 0 && visited < 600) {
        visited++;
        const curNode = queue.shift();
        if (!curNode || typeof curNode !== 'object') continue;
        if (Array.isArray(curNode)) {
          if (curNode.length >= 2 && curNode.every((x) => typeof x === 'string')) {
            const j = curNode.map(tx).filter(Boolean).join('\n\n');
            if (j.length > best.length) best = j;
          }
          for (let i = 0; i < Math.min(curNode.length, 20); i++) queue.push(curNode[i]);
        } else {
          const entries = Object.entries(curNode);
          for (let i = 0; i < entries.length; i++) {
            const k = entries[i][0];
            const val = entries[i][1];
            const lk = k.toLowerCase();
            if (
              typeof val === 'string' &&
              val.length >= 160 &&
              (lk === 'content' ||
                lk === 'chaptercontent' ||
                lk === 'body' ||
                lk === 'text' ||
                val.includes('\n') ||
                val.includes('<p'))
            ) {
              const stripped = val
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<\/p>/gi, '\n\n')
                .replace(/<[^>]+>/g, '')
                .split(/\n+/)
                .map(tx)
                .filter((line) => Boolean(line) && !CHROME_LINE_JUNK_RE.test(line))
                .join('\n\n');
              if (stripped.length > best.length) best = stripped;
            } else if (val && typeof val === 'object') {
              queue.push(val);
            }
          }
        }
      }
      return best;
    } catch {
      return '';
    }
  };

  const getDomDepth = (el) => {
    let depth = 0;
    let curEl = el;
    while (curEl && curEl.parentElement && depth < 40) {
      depth++;
      curEl = curEl.parentElement;
    }
    return depth;
  };

  const getElementLinkRatio = (el) => {
    if (!el) return 0;
    const totalLen = tx(el.textContent).length;
    if (totalLen <= 0) return 1;
    let linkLen = 0;
    const links = el.querySelectorAll('a');
    for (let i = 0; i < links.length; i++) {
      linkLen += tx(links[i].textContent).length;
    }
    return Math.min(1, linkLen / totalLen);
  };

  const scoreExtractedNarrative = (el, cleanedText) => {
    if (!cleanedText) return -1;
    const lines = cleanedText.split(/\n+/).map(tx).filter(Boolean);
    let narrativeLines = 0;
    let narrativeChars = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.length >= 30 || (l.length >= 12 && /[.!?…"”'’»)]$/.test(l))) {
        narrativeLines++;
        narrativeChars += l.length;
      }
    }
    const linkRatio = el ? getElementLinkRatio(el) : 0;
    if (linkRatio > 0.45) return -1;
    const depthBonus = el ? Math.min(getDomDepth(el), 24) * 18 : 0;
    const narrativeRatio = narrativeChars / Math.max(cleanedText.length, 1);
    return (
      narrativeLines * 240 +
      narrativeChars * 1.25 +
      cleanedText.length * 0.2 * (1 - linkRatio) +
      narrativeRatio * 1200 +
      depthBonus -
      linkRatio * 3500
    );
  };

  const isStoryLikeLine = (line) => {
    if (!line) return false;
    if (line.length > 30) return true;
    // Preserve short dialogue / narrative sentences ("Evet.", "— Bekle!", etc.)
    if (line.length >= 8 && /^["'“”‘’«»—–\-]/.test(line)) return true;
    if (line.length >= 12 && /[.!?…]["'”’»)]?$/.test(line)) return true;
    return false;
  };

  /**
   * Bulletproof last-resort body fallback: when doc.body has >= 2,000 raw chars yet selector/container
   * extraction still returned < 600 chars, strips ONLY strict non-content tags (NO [class*="..."] deletion!),
   * keeps story-like paragraphs (> 30 chars or dialogue/sentence lines), removes known fixed UI chrome,
   * and truncates trailing comments after index >= 800.
   */
  const extractBulletproofBodyFallback = (doc) => {
    if (!doc || !doc.body) return '';
    try {
      const bodyClone = doc.body.cloneNode(true);
      const strictStrip = bodyClone.querySelectorAll(
        '#obl_bm,#obl_bm_toast,script,style,noscript,svg,nav,header,footer,aside,form,button,iframe,template,input,select,textarea'
      );
      for (let i = 0; i < strictStrip.length; i++) {
        if (strictStrip[i].parentNode) strictStrip[i].parentNode.removeChild(strictStrip[i]);
      }

      const rawLines = extractLinesWithBlockBoundaries(bodyClone).split(/\n+/);
      const filtered = [];
      let totalKeptChars = 0;

      for (let i = 0; i < rawLines.length; i++) {
        const line = tx(rawLines[i]);
        if (!line) continue;
        const isCommentBoundary = COMMENT_CUTOFF_RE.test(line);
        if (isCommentBoundary) {
          filtered.push({ line, isCommentBoundary: true });
          continue;
        }
        if (line.length < 300 && (NAV_LINE_JUNK_RE.test(line) || CHROME_LINE_JUNK_RE.test(line))) {
          continue;
        }
        if (/^\d+\s+(saniye|dakika|saat|gün|hafta|ay|yıl)\s+önce$/i.test(line)) {
          continue;
        }
        if (!isStoryLikeLine(line)) continue;
        filtered.push({ line, isCommentBoundary: false });
        totalKeptChars += line.length + 2;
      }

      const kept = [];
      let charsSoFar = 0;
      const minCutOffset = Math.max(800, Math.min(2500, Math.floor(totalKeptChars * 0.5)));
      for (let i = 0; i < filtered.length; i++) {
        const entry = filtered[i];
        if (entry.isCommentBoundary) {
          if (charsSoFar >= minCutOffset) break;
          continue;
        }
        kept.push(entry.line);
        charsSoFar += entry.line.length + 2;
      }

      return kept.join('\n\n');
    } catch {
      return '';
    }
  };

  const extractChapter = (doc, pageUrl, fallbackTitle, bookTitle) => {
    let bestValid = '';
    let bestValidScore = -1;
    let bestRaw = '';

    const considerCandidate = (candidateText, sourceEl, minAcceptChars) => {
      const cleaned = cleanExtractedText(candidateText);
      if (!cleaned) return;
      if (cleaned.length > bestRaw.length) bestRaw = cleaned;
      const minChars = typeof minAcceptChars === 'number' ? minAcceptChars : 250;
      if (cleaned.length < minChars) return;
      if (isLoadingOrChromeText(cleaned, minChars)) return;
      const score = scoreExtractedNarrative(sourceEl, cleaned);
      if (score > bestValidScore) {
        bestValidScore = score;
        bestValid = cleaned;
      }
    };

    // Stage 1: Scan ALL priority selector candidates (never stop at first match!);
    // accept ONLY candidates with >= 800 cleaned chars and highest narrative score.
    const priorityEls = doc.querySelectorAll(PRIORITY_SELECTORS);
    for (let i = 0; i < priorityEls.length; i++) {
      const el = priorityEls[i];
      if (el.closest('#obl_bm,[role="dialog"],[aria-modal="true"],header,footer,nav,aside')) {
        continue;
      }
      const candidateText = extractTextFromElement(el);
      considerCandidate(candidateText, el, 800);
    }

    // Stage 2: Deepest narrative container scoring (<p> + <div> + <br> text blocks)
    if (bestValid.length < 800 && doc.body) {
      const liveWin = doc.defaultView || null;
      const scoredContainers = [];
      const containers = doc.body.querySelectorAll('div,section,article,main');

      for (let i = 0; i < containers.length; i++) {
        const el = containers[i];
        if (el.closest('#obl_bm,[role="dialog"],[aria-modal="true"],header,footer,nav,aside')) {
          continue;
        }
        const idClass = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
        if (
          !isProtectedMainContainer(el) &&
          /(?:^|[\s_-])(comment|comments|sidebar|footer|header|navbar|menu|modal|drawer|setting|settings|popup|cookie|ad-box|ad-slot|advert|banner|promo|related|recommend|toast)(?:$|[\s_-])/i.test(
            idClass
          )
        ) {
          continue;
        }
        if (liveWin && !isProtectedMainContainer(el)) {
          try {
            const st = liveWin.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') {
              continue;
            }
          } catch {
            // Ignore style error
          }
        }

        const totalLen = tx(el.textContent).length;
        if (totalLen < 200) continue;

        const linkRatio = getElementLinkRatio(el);
        if (linkRatio > 0.35) continue;

        // Count BOTH <p> paragraphs AND leaf / direct-text <div> blocks
        let narrativeBlockCount = 0;
        let narrativeChars = 0;

        const pNodes = el.querySelectorAll('p');
        for (let p = 0; p < pNodes.length; p++) {
          const pNode = pNodes[p];
          const junkParent = pNode.closest(
            '[class*="comment"],[id*="comment"],[class*="modal"],[class*="setting"]'
          );
          if (junkParent && !isProtectedMainContainer(junkParent)) continue;
          const pText = tx(pNode.textContent);
          if (pText.length <= 30) continue;
          if (pText.length < 300 && CHROME_LINE_JUNK_RE.test(pText)) continue;
          if (/^\d+\s+(saniye|dakika|saat|gün|hafta|ay|yıl)\s+önce$/i.test(pText)) continue;
          if (getElementLinkRatio(pNode) > 0.35) continue;
          narrativeBlockCount++;
          narrativeChars += pText.length;
        }

        // Also inspect <div> blocks (sites using <div> or <br>-separated text instead of <p>)
        const divNodes = el.querySelectorAll('div');
        for (let d = 0; d < divNodes.length; d++) {
          const dNode = divNodes[d];
          const hasBlockChild = Boolean(dNode.querySelector('p,div,blockquote,ul,ol,section,article'));
          if (hasBlockChild) {
            // Still count substantial direct text nodes inside this <div> (e.g. text + <br> + child div)
            let directLen = 0;
            for (let c = 0; c < dNode.childNodes.length; c++) {
              if (dNode.childNodes[c].nodeType === 3) {
                directLen += tx(dNode.childNodes[c].nodeValue).length;
              }
            }
            if (directLen >= 60) {
              narrativeBlockCount += Math.max(1, Math.min(8, Math.floor(directLen / 160)));
              narrativeChars += directLen;
            }
            continue;
          }
          const dText = tx(dNode.textContent);
          if (dText.length <= 35) continue;
          if (dText.length < 300 && CHROME_LINE_JUNK_RE.test(dText)) continue;
          if (/^\d+\s+(saniye|dakika|saat|gün|hafta|ay|yıl)\s+önce$/i.test(dText)) continue;
          if (getElementLinkRatio(dNode) > 0.35) continue;
          narrativeBlockCount++;
          narrativeChars += dText.length;
        }

        // Also count direct text nodes directly on `el` itself (e.g. <div class="chapter">text<br>text</div>)
        let ownDirectLen = 0;
        for (let c = 0; c < el.childNodes.length; c++) {
          if (el.childNodes[c].nodeType === 3) {
            ownDirectLen += tx(el.childNodes[c].nodeValue).length;
          }
        }
        if (ownDirectLen >= 80) {
          const brCount = el.querySelectorAll('br').length;
          narrativeBlockCount += Math.max(1, Math.min(brCount + 1, Math.floor(ownDirectLen / 120)));
          narrativeChars += ownDirectLen;
        }

        if (narrativeBlockCount === 0 && totalLen < 800) continue;

        const narrativeRatio = Math.min(1, narrativeChars / Math.max(totalLen, 1));
        const depthBonus = Math.min(getDomDepth(el), 24) * 35;
        const score =
          narrativeBlockCount * 320 +
          narrativeChars * 1.2 +
          narrativeRatio * 1400 +
          Math.min(totalLen, 25000) * 0.15 * (1 - linkRatio) +
          depthBonus;

        scoredContainers.push({ el, score });
      }

      scoredContainers.sort((a, b) => b.score - a.score);
      const topLimit = Math.min(3, scoredContainers.length);
      for (let i = 0; i < topLimit; i++) {
        const el = scoredContainers[i].el;
        const extractedText = extractTextFromElement(el);
        considerCandidate(extractedText, el, 250);
      }
    }

    // Stage 3: __NEXT_DATA__ embedded JSON fallback
    if (bestValid.length < 600) {
      const nextText = extractNextDataText(doc);
      considerCandidate(nextText, null, 250);
    }

    // Stage 4: Bulletproof doc.body fallback — 2,000+ char rendered body must NEVER drop to < 600 chars!
    if (doc.body && bestValid.length < 600) {
      const rawBodyLen = tx(doc.body.innerText || doc.body.textContent || '').length;
      if (rawBodyLen >= 2000) {
        const rescuedText = extractBulletproofBodyFallback(doc);
        if (rescuedText.length > bestRaw.length) bestRaw = rescuedText;
        if (rescuedText.length >= 600 && !isLoadingOrChromeText(rescuedText, 250)) {
          bestValid = rescuedText;
        }
      }
    }

    return {
      title: extractChapterTitle(doc, fallbackTitle, bookTitle),
      content: bestValid || bestRaw
    };
  };

  const chapterTextRe =
    /(^|\s)(bölüm|bolum|chapter|ch\.?|blm\.?|cilt|kısım|part|episode|ep\.?|önsöz|prologue)(\s|$|\d)|^\d+(\s*[:.\-]|$)/i;
  const chapterPathRe = /([/\-_])(bolum|bölüm|chapter|ch|part|ep|episode|blm)[/\-_]?\d+/i;
  const excludePathRe =
    /\/(tag|tags|etiket|category|genre|genres|turler|author|yazar|login|giris|register|kayit|feed|rss|search|ara|arama|contact|iletisim|privacy|about|hakkimizda|comments|yorumlar|share|library|kitaplik|kesfet|explore|siralama|ranking|notifications|bildirim|profil|profile|facebook|twitter|instagram|discord|bookmarks)(\/|$)/i;

  const isPaginationAnchor = (a, linkText) => {
    if (
      a.closest(
        '.pagination,.page-numbers,[class*="paginat"],[class*="pager"],[aria-label*="page" i]'
      )
    ) {
      return true;
    }
    if (/^(«|»|‹|›|önceki|sonraki|prev(ious)?|next|ilk|son|first|last|\d{1,3})$/i.test(linkText)) {
      return true;
    }
    return false;
  };

  const discoverLinksFromDoc = (doc, pageUrlStr) => {
    const baseUrl = new URL(pageUrlStr);
    const currentPageKey = canonicalUrlKey(baseUrl.origin + baseUrl.pathname + baseUrl.search);
    const pageMap = new Map();
    const res = [];
    const anchors = doc.querySelectorAll('a[href]');

    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (a.closest('#obl_bm')) continue;
      const href = (a.getAttribute('href') || '').trim();
      if (
        !href ||
        href[0] === '#' ||
        href.startsWith('javascript:') ||
        href.startsWith('mailto:')
      ) {
        continue;
      }
      let parsed;
      try {
        parsed = new URL(href, baseUrl);
      } catch {
        continue;
      }
      if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
        parsed.origin !== baseUrl.origin
      ) {
        continue;
      }
      parsed.hash = '';
      const canonical = parsed.href;
      const urlKey = canonicalUrlKey(canonical);
      if (urlKey === currentPageKey) continue;

      const inChapterContainer = Boolean(
        a.closest(
          '.chapter-list,.list-chapter,.chapters-list,.wp-manga-chapter,[id="chapterlist"],.eplister,.chapter-item,.chapters'
        )
      );

      const rawText = tx(a.textContent || a.getAttribute('title') || '');
      if (!rawText || rawText.length > 240) continue;
      // Reject shortcut buttons ("Son Bölüm", "İlk Bölüm", "Okumaya Başla", etc.) BEFORE anything else
      if (isShortcutNavText(rawText, inChapterContainer)) continue;
      if (GENERIC_CATEGORY_RE.test(rawText)) continue;
      if (excludePathRe.test(parsed.pathname.toLowerCase())) continue;
      if (isPaginationAnchor(a, rawText)) continue;
      if (a.closest('header,nav,footer,.menu,.navbar,.sidebar,.social,[role="navigation"]')) {
        continue;
      }

      const linkText = extractCleanAnchorTitle(a);
      if (!linkText || linkText.length > 180) continue;
      if (isShortcutNavText(linkText, inChapterContainer)) continue;
      if (GENERIC_CATEGORY_RE.test(linkText)) continue;

      const looksLikeChapter =
        chapterTextRe.test(rawText) ||
        chapterTextRe.test(linkText) ||
        chapterPathRe.test(parsed.pathname) ||
        (inChapterContainer && linkText.length >= 2);

      if (!looksLikeChapter) continue;

      const chNum = extractChapterNumber(linkText, canonical);
      const titleScore = scoreChapterTitle(linkText, inChapterContainer);
      const existing = pageMap.get(urlKey);

      if (existing) {
        // Smart URL deduplication: upgrade title if the later occurrence is more descriptive
        if (
          titleScore > existing.score ||
          (titleScore === existing.score && linkText.length > existing.t.length)
        ) {
          existing.t = linkText;
          existing.n = chNum;
          existing.score = titleScore;
          existing.inList = existing.inList || inChapterContainer;
        }
        continue;
      }

      const entry = {
        key: urlKey,
        u: canonical,
        t: linkText,
        n: chNum,
        score: titleScore,
        inList: inChapterContainer,
        order: res.length
      };
      pageMap.set(urlKey, entry);
      res.push(entry);
    }

    return res;
  };

  // Deduplicated Map-backed collector preserving the site's REAL chronological order
  // (never dumping unnumbered chapters to the end!)
  let seqCounter = 0;
  const collectedMap = new Map();
  let links = [];
  let userReversed = false;

  const rebuildLinksFromCollector = () => {
    const rawOrdered = Array.from(collectedMap.values()).sort((a, b) => a.order - b.order);
    const oriented = orientChronologicalLinks(rawOrdered);
    if (userReversed) oriented.reverse();
    links = oriented;
  };

  const mergeDiscoveredIntoCollector = (items) => {
    let added = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const existing = collectedMap.get(it.key);
      if (!existing) {
        collectedMap.set(it.key, {
          key: it.key,
          u: it.u,
          t: it.t,
          n: it.n,
          score: it.score,
          inList: it.inList,
          order: seqCounter++
        });
        added++;
      } else if (
        it.score > existing.score ||
        (it.score === existing.score && it.t.length > existing.t.length)
      ) {
        // Smart URL deduplication across pages/containers: always keep the richer real chapter title
        existing.t = it.t;
        existing.n = it.n;
        existing.score = it.score;
        existing.inList = existing.inList || it.inList;
      }
    }
    rebuildLinksFromCollector();
    return added;
  };

  mergeDiscoveredIntoCollector(discoverLinksFromDoc(document, location.href));

  const detectedBookTitle = extractBookTitle(document, location.href);
  const currentChapter = extractChapter(document, location.href, '', detectedBookTitle);
  const currentWordCount = currentChapter.content
    ? currentChapter.content.split(/\s+/).filter(Boolean).length
    : 0;

  const downloadPackage = (pkg) => {
    const blob = new Blob([JSON.stringify(pkg)], { type: 'application/json;charset=utf-8' });
    const a = mk('a', '', document.body || document.documentElement);
    a.href = URL.createObjectURL(blob);
    a.download =
      (
        tx(pkg.title)
          .toLowerCase()
          .replace(/[^a-z0-9\u00c0-\u024f]+/gi, '-')
          .replace(/^-|-$/g, '') || 'novel'
      ).slice(0, 48) + '.fenrir.json';
    a.click();
    if (a.parentNode) a.parentNode.removeChild(a);
  };

  const sendPackageToOblivion = (pkg, statusEl) => {
    if (!APP_ORIGIN) {
      downloadPackage(pkg);
      statusEl.textContent = 'Paket .fenrir.json olarak indirildi.';
      return;
    }

    const popup = window.open(APP_ORIGIN + '/?bm_import=1', '_blank');
    if (!popup) {
      downloadPackage(pkg);
      statusEl.textContent =
        'Açılır pencere engellendi; yedek .fenrir.json paketi cihazınıza indirildi.';
      return;
    }

    let acked = false;
    const onMessage = (ev) => {
      if (ev.origin !== APP_ORIGIN) return;
      if (ev.data && ev.data.type === 'OBLIVION_BM_READY') {
        try {
          popup.postMessage({ type: 'OBLIVION_BM_PAYLOAD', payload: pkg }, APP_ORIGIN);
        } catch {
          // Ignore cross-window failure
        }
      } else if (ev.data && ev.data.type === 'OBLIVION_BM_ACK') {
        acked = true;
        window.removeEventListener('message', onMessage);
        statusEl.textContent = 'OBLIVION sekmesine aktarıldı! Açılan pencerede onaylayın.';
      }
    };

    window.addEventListener('message', onMessage);
    statusEl.textContent = 'OBLIVION sekmesine bağlanılıyor...';

    window.setTimeout(() => {
      if (!acked) {
        window.removeEventListener('message', onMessage);
        downloadPackage(pkg);
        statusEl.textContent =
          'OBLIVION sekmesi yanıt vermedi; yedek .fenrir.json dosyası indirildi.';
      }
    }, 4500);
  };

  // Multi-page detection helpers (URL pagination, SPA button pagination, Load More)
  const isElementVisibleAndEnabled = (el) => {
    if (!el || el.closest('#obl_bm')) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/\b(disabled|is-disabled|pointer-events-none)\b/i.test(cls)) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
    } catch {
      // Ignore layout check errors
    }
    return true;
  };

  const detectTotalPagesInDoc = (doc) => {
    let maxPage = 0;
    const candidates = doc.querySelectorAll(
      '.pagination button,.pagination a,.page-numbers a,.page-numbers span,[class*="paginat"] button,[class*="paginat"] a,[class*="pager"] button,[class*="pager"] a,nav[aria-label*="page" i] button,nav[aria-label*="page" i] a'
    );
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.closest('#obl_bm')) continue;
      const t = tx(el.textContent);
      if (/^\d{1,3}$/.test(t)) {
        const num = Number(t);
        if (num > maxPage && num <= 500) maxPage = num;
      }
    }
    if (maxPage === 0) {
      const allBtns = doc.querySelectorAll('button,a');
      let numericBtnCount = 0;
      let localMax = 0;
      for (let i = 0; i < allBtns.length; i++) {
        const el = allBtns[i];
        if (el.closest('#obl_bm,header,footer')) continue;
        const t = tx(el.textContent);
        if (/^\d{1,3}$/.test(t)) {
          numericBtnCount++;
          const num = Number(t);
          if (num > localMax && num <= 500) localMax = num;
        }
      }
      if (numericBtnCount >= 2) maxPage = localMax;
    }
    return maxPage;
  };

  const findNextUrlInDoc = (doc, currentUrlStr) => {
    const base = new URL(currentUrlStr);
    const currentCan = base.origin + base.pathname + base.search;

    const relNext = doc.querySelector('a[rel="next"][href]');
    if (relNext && !relNext.closest('#obl_bm')) {
      try {
        const u = new URL(relNext.getAttribute('href'), base);
        u.hash = '';
        if (u.origin === base.origin && u.href !== currentCan) return u.href;
      } catch {
        // Ignore invalid rel=next
      }
    }

    const anchors = doc.querySelectorAll('a[href]');
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (a.closest('#obl_bm')) continue;
      const hr = (a.getAttribute('href') || '').trim();
      if (!hr || hr[0] === '#' || hr.startsWith('javascript:')) continue;
      const txt = tx(a.textContent);
      const aria = tx(a.getAttribute('aria-label') || a.getAttribute('title') || '');
      const isNextLabel =
        /^(sonraki|next|ileri)(\s*[»›>])?$/i.test(txt) ||
        /^[»›>]$/.test(txt) ||
        /(sonraki|next page|next)/i.test(aria);
      if (!isNextLabel) continue;
      if (
        a.getAttribute('aria-disabled') === 'true' ||
        /\bdisabled\b/i.test(typeof a.className === 'string' ? a.className : '')
      ) {
        continue;
      }
      try {
        const u = new URL(hr, base);
        u.hash = '';
        if (u.origin === base.origin && u.href !== currentCan) {
          return u.href;
        }
      } catch {
        // Ignore invalid href
      }
    }

    return null;
  };

  const findSpaNextButton = () => {
    const controls = document.querySelectorAll('button,a,[role="button"]');
    let activePageNum = null;
    const numericButtons = [];

    for (let i = 0; i < controls.length; i++) {
      const el = controls[i];
      if (el.closest('#obl_bm,header,footer')) continue;
      const txt = tx(el.textContent);
      const aria = tx(el.getAttribute('aria-label') || el.getAttribute('title') || '');

      const isNextText =
        /^(sonraki|next|ileri)(\s*[»›>])?$/i.test(txt) ||
        /^[»›>]$/.test(txt) ||
        /(sonraki|next page)/i.test(aria);

      if (isNextText && isElementVisibleAndEnabled(el)) {
        return el;
      }

      if (/^\d{1,3}$/.test(txt)) {
        const num = Number(txt);
        const cls = typeof el.className === 'string' ? el.className : '';
        const isCurrent =
          el.getAttribute('aria-current') === 'page' ||
          el.getAttribute('data-active') === 'true' ||
          /\b(active|current|bg-purple|bg-violet|bg-primary)\b/i.test(cls) ||
          (el.disabled && num >= 1);
        if (isCurrent) activePageNum = num;
        numericButtons.push({ el, num });
      }
    }

    if (activePageNum !== null) {
      const targetNum = activePageNum + 1;
      for (let i = 0; i < numericButtons.length; i++) {
        if (
          numericButtons[i].num === targetNum &&
          isElementVisibleAndEnabled(numericButtons[i].el)
        ) {
          return numericButtons[i].el;
        }
      }
    }

    return null;
  };

  const findLoadMoreButton = () => {
    const controls = document.querySelectorAll('button,a,[role="button"]');
    for (let i = 0; i < controls.length; i++) {
      const el = controls[i];
      if (!isElementVisibleAndEnabled(el)) continue;
      if (el.closest('header,footer,nav')) continue;
      const txt = tx(el.textContent);
      if (
        /^(daha fazla(\s+yükle|\s+göster)?|load more|show more|tümünü göster|view all(\s+chapters)?|devamını yükle|more chapters)$/i.test(
          txt
        )
      ) {
        return el;
      }
    }
    return null;
  };

  const getCurrentPageChapterSignature = () => {
    const currentList = discoverLinksFromDoc(document, location.href);
    return currentList.map((x) => x.key).join('|');
  };

  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  const LOCKED_PAGE_RE =
    /(bu bölüm kilitli|ücretli bölüm|premium bölüm|coin ile aç|jeton ile aç|abonelik gerekli|sadece üyeler|devamını okumak için giriş|okumak için giriş yap|locked chapter|paid chapter|unlock with coins|subscribe to read|vip only|membership required|please log\s*in to read|buy coins to unlock)/i;

  const detectLockedDoc = (doc) => {
    try {
      const sample = tx((doc && doc.body ? doc.body.textContent : '') || '').slice(0, 4000);
      return Boolean(sample && LOCKED_PAGE_RE.test(sample));
    } catch {
      return false;
    }
  };

  const buildResolvedChapterObj = (item, extracted) => {
    const candidateTitle =
      item.t && !isShortcutNavText(item.t, false) ? item.t : extracted.title;
    const finalTitle = cleanChapterTitleText(candidateTitle) || extracted.title || 'Bölüm';
    const resolvedNum = item.n !== null ? item.n : extractChapterNumber(finalTitle, item.u);
    return {
      title: finalTitle,
      content: extracted.content,
      chapterNumber: resolvedNum,
      sourceUrl: item.u
    };
  };

  /**
   * In-viewport invisible same-origin <iframe> fallback for JS-rendered (SPA) chapters on mobile/desktop.
   * Uses in-viewport opacity:0.005 so Android Chrome never background-throttles hydration.
   * Waits up to 15s (300ms poll), exits immediately once clean text >= 800 chars without loading banner,
   * and ALWAYS cleans up inside `finally`.
   */
  const fetchChapterViaIframe = async (item, effectiveBookTitle, shouldAbort) => {
    let targetUrl;
    try {
      targetUrl = new URL(item.u, location.href);
    } catch {
      return { ok: false, reason: 'Geçersiz URL' };
    }
    if (
      (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') ||
      targetUrl.origin !== window.location.origin
    ) {
      return { ok: false, reason: 'Erişim/CSP engeli' };
    }

    const iframe = document.createElement('iframe');
    iframe.style.cssText =
      'position:fixed;top:0;left:0;width:390px;height:700px;opacity:0.01;pointer-events:none;z-index:2147483640;border:0;';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;

    let loaded = false;
    let errored = false;
    const onLoad = () => {
      loaded = true;
    };
    const onError = () => {
      errored = true;
    };

    iframe.addEventListener('load', onLoad);
    iframe.addEventListener('error', onError);

    try {
      const mountHost = document.body || document.documentElement;
      if (!mountHost) return { ok: false, reason: 'Iframe eklenemedi' };
      mountHost.appendChild(iframe);
      iframe.src = targetUrl.href;

      const MAX_WAIT_MS = 15000;
      const POLL_MS = 300;
      const deadline = Date.now() + MAX_WAIT_MS;

      let bestCleanLen = 0;
      let bestRawLen = 0;
      let prevShortValidLen = 0;
      let lockedDetected = false;
      let sawBodyLoading = false;
      let blockedTicksAfterLoad = 0;

      while (Date.now() < deadline) {
        if (shouldAbort && shouldAbort()) {
          return { ok: false, reason: 'Durduruldu' };
        }
        if (errored) {
          return { ok: false, reason: 'Erişim/CSP engeli' };
        }

        let doc = null;
        let accessBlocked = false;
        try {
          doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
          if (doc && doc.URL) {
            void doc.URL;
          }
        } catch {
          accessBlocked = true;
        }

        if (accessBlocked || (loaded && !doc)) {
          blockedTicksAfterLoad++;
          if (blockedTicksAfterLoad >= 2) {
            return { ok: false, reason: 'Erişim/CSP engeli' };
          }
          await wait(POLL_MS);
          continue;
        }

        if (doc && doc.body && (loaded || (doc.URL && doc.URL !== 'about:blank'))) {
          try {
            const visibleBodyText = tx(doc.body.innerText || doc.body.textContent || '');
            if (visibleBodyText.length > bestRawLen) bestRawLen = visibleBodyText.length;

            const bodyStillLoading = STORY_LOADING_RE.test(visibleBodyText);
            if (bodyStillLoading) sawBodyLoading = true;

            const extracted = extractChapter(doc, item.u, item.t, effectiveBookTitle);
            const cleanedText = cleanExtractedText(extracted.content || '');
            const len = cleanedText.length;
            if (len > bestCleanLen) bestCleanLen = len;

            // Early exit ONLY when real story content (>= 800 cleaned chars) arrives
            if (len >= 800 && !STORY_LOADING_RE.test(cleanedText)) {
              return {
                ok: true,
                via: 'iframe',
                chapter: buildResolvedChapterObj(item, {
                  title: extracted.title,
                  content: cleanedText
                })
              };
            }

            // Never exit early on short 93-249 char skeletons; only accept 250..799 once stable & not loading
            if (!bodyStillLoading && len >= 250 && !isLoadingOrChromeText(cleanedText, 250)) {
              if (prevShortValidLen > 0 && len === prevShortValidLen) {
                return {
                  ok: true,
                  via: 'iframe',
                  chapter: buildResolvedChapterObj(item, {
                    title: extracted.title,
                    content: cleanedText
                  })
                };
              }
              prevShortValidLen = len;
            } else {
              prevShortValidLen = 0;
            }

            if (detectLockedDoc(doc)) {
              lockedDetected = true;
            }
          } catch {
            // Ignore transient DOM read errors while SPA hydrates
          }
        }

        await wait(POLL_MS);
      }

      if (lockedDetected) return { ok: false, reason: 'Kilitli/Ücretli' };
      if (blockedTicksAfterLoad > 0) return { ok: false, reason: 'Erişim/CSP engeli' };
      if (sawBodyLoading && bestCleanLen < 250 && bestRawLen < 1200) {
        return { ok: false, reason: 'ham: ' + bestRawLen + ' krk · Yükleniyor' };
      }
      if (loaded) {
        return {
          ok: false,
          reason: 'ham: ' + bestRawLen + ' krk → temiz: ' + bestCleanLen + ' krk'
        };
      }
      return {
        ok: false,
        reason: 'ham: ' + bestRawLen + ' krk → temiz: ' + bestCleanLen + ' krk'
      };
    } catch {
      return { ok: false, reason: 'Erişim/CSP engeli' };
    } finally {
      iframe.removeEventListener('load', onLoad);
      iframe.removeEventListener('error', onError);
      try {
        iframe.src = 'about:blank';
      } catch {
        // Ignore teardown navigation errors
      }
      try {
        if (typeof iframe.remove === 'function') {
          iframe.remove();
        } else if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      } catch {
        // Ignore teardown removal errors
      }
    }
  };

  /**
   * Fetches a single chapter with:
   * - Automatic preferIframe bypass once an SPA shell is detected in this session
   * - Adaptive backoff (429/503 -> 3000ms -> 6000ms + session throttle)
   * - Clean separation of UI chrome stripping vs genuinely unloaded SPA detection
   */
  const fetchChapterWithRetry = async (item, effectiveBookTitle, parser, opts) => {
    const onStatus = opts && opts.onStatus;
    const onRateLimit = opts && opts.onRateLimit;
    const onPreferIframe = opts && opts.onPreferIframe;
    const preferIframe = Boolean(opts && opts.preferIframe);
    const shouldAbort = opts && opts.shouldAbort;
    const MAX_RETRIES = 2;

    if (preferIframe) {
      if (onStatus) onStatus('SPA modu · iframe bekleniyor');
      return fetchChapterViaIframe(item, effectiveBookTitle, shouldAbort);
    }

    let lastFetchReason = 'Ağ hatası';
    let lastHttpStatus = 0;
    let lastShortLen = -1;
    let fetchLocked = false;
    let detectedSpaShell = false;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (shouldAbort && shouldAbort()) {
        return { ok: false, reason: 'Durduruldu' };
      }

      try {
        const resp = await fetch(item.u, { credentials: 'include' });
        if (!resp.ok) {
          lastHttpStatus = resp.status;
          lastFetchReason = 'HTTP ' + resp.status;

          if (resp.status === 429 || resp.status === 503) {
            if (onRateLimit) onRateLimit(resp.status);
            if (attempt < MAX_RETRIES) {
              const backoffMs = attempt === 0 ? 3000 : 6000;
              if (onStatus) {
                onStatus(
                  'Hız sınırı (' +
                    lastFetchReason +
                    '), ' +
                    Math.round(backoffMs / 1000) +
                    ' sn bekleniyor'
                );
              }
              await wait(backoffMs);
              continue;
            }
          } else if (resp.status === 401 || resp.status === 402) {
            lastFetchReason = 'Kilitli/Ücretli';
            break;
          } else if (resp.status === 403) {
            if (attempt === 0) {
              if (onStatus) onStatus('HTTP 403, yeniden deneniyor');
              await wait(1200);
              continue;
            }
            break;
          } else if (attempt < MAX_RETRIES) {
            if (onStatus) onStatus('Deneme ' + (attempt + 2) + '/3 · ' + lastFetchReason);
            await wait(1200);
            continue;
          }
          break;
        }

        const html = await resp.text();
        const parsedDoc = parser.parseFromString(html, 'text/html');
        const extracted = extractChapter(parsedDoc, item.u, item.t, effectiveBookTitle);
        const cleanedText = cleanExtractedText(extracted.content || '');
        const len = cleanedText.length;

        if (!isLoadingOrChromeText(cleanedText, 250)) {
          return {
            ok: true,
            via: 'fetch',
            chapter: buildResolvedChapterObj(item, {
              title: extracted.title,
              content: cleanedText
            })
          };
        }

        lastShortLen = len;
        if (detectLockedDoc(parsedDoc)) {
          fetchLocked = true;
          lastFetchReason = 'Kilitli/Ücretli';
          break;
        }

        // Unloaded SPA shell -> switch session to preferIframe & break immediately to iframe
        detectedSpaShell = true;
        lastFetchReason = STORY_LOADING_RE.test(tx(parsedDoc.body ? parsedDoc.body.textContent : ''))
          ? 'Yükleniyor ekranında kaldı'
          : 'Çok kısa: ' + len + ' krk';
        if (onPreferIframe) onPreferIframe();
        break;
      } catch (err) {
        const msg = err && err.message ? String(err.message) : '';
        lastFetchReason = /timeout|abort/i.test(msg) ? 'Zaman aşımı' : 'Ağ hatası';
        if (attempt < MAX_RETRIES) {
          if (onStatus) onStatus('Deneme ' + (attempt + 2) + '/3 · ' + lastFetchReason);
          await wait(1200);
          continue;
        }
        break;
      }
    }

    if (shouldAbort && shouldAbort()) {
      return { ok: false, reason: 'Durduruldu' };
    }

    // Fallback: in-viewport invisible same-origin <iframe> (waits up to 15s for SPA hydration)
    if (onStatus) {
      onStatus(
        detectedSpaShell
          ? 'SPA algılandı · gizli iframe bekleniyor'
          : 'Gizli iframe ile deneniyor (' + lastFetchReason + ')'
      );
    }
    const iframeResult = await fetchChapterViaIframe(item, effectiveBookTitle, shouldAbort);
    if (iframeResult.ok) {
      if (onPreferIframe) onPreferIframe();
      return iframeResult;
    }

    if (iframeResult.reason === 'Durduruldu') {
      return { ok: false, reason: 'Durduruldu' };
    }
    if (iframeResult.reason === 'Kilitli/Ücretli' || fetchLocked) {
      return { ok: false, reason: 'Kilitli/Ücretli' };
    }
    if (lastHttpStatus === 429 || lastHttpStatus === 503 || lastHttpStatus === 403) {
      return { ok: false, reason: 'HTTP ' + lastHttpStatus };
    }
    if (iframeResult.reason) {
      return { ok: false, reason: iframeResult.reason };
    }
    if (lastShortLen >= 0) {
      return { ok: false, reason: 'Çok kısa: ' + lastShortLen + ' krk' };
    }
    return { ok: false, reason: lastFetchReason || 'Hata' };
  };

  // Build clean OBLIVION overlay UI (zero innerHTML)
  const border = 'border:1px solid #383058;';
  const fg = '#e2e8f0';
  const ctrl = 'padding:9px;border-radius:10px;box-sizing:border-box;font-size:13px;';

  const root = mk(
    'div',
    'position:fixed;inset:0;z-index:2147483647;background:rgba(9,8,14,.86);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,sans-serif;color:' +
      fg,
    document.documentElement || document.body
  );
  root.id = 'obl_bm';

  const card = mk(
    'div',
    'width:100%;max-width:410px;max-height:92vh;overflow-y:auto;background:#12101e;' +
      border +
      'border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px;box-shadow:0 16px 48px rgba(0,0,0,.7)',
    root
  );

  const header = mk('div', 'display:flex;justify-content:space-between;align-items:center;gap:8px', card);
  const titleBox = mk('div', '', header);
  mk('div', 'font-size:15px;font-weight:700', titleBox, 'OBLIVION Yer İmi İndirici');
  const hasValidCurrentChapter = !isLoadingOrChromeText(currentChapter.content, 250);
  const subtitleEl = mk(
    'div',
    'font-size:11px;color:#a78bfa',
    titleBox,
    (hasValidCurrentChapter
      ? 'Bu sayfa: ~' + currentWordCount + ' kelime'
      : 'Bölüm metni kısa/yok') +
      ' · ' +
      links.length +
      ' bölüm linki'
  );

  const closeBtn = mk(
    'button',
    ctrl + border + 'background:#1d1930;color:' + fg + ';min-width:38px;cursor:pointer;font-weight:700',
    header,
    '×'
  );
  closeBtn.type = 'button';

  mk('div', 'font-size:11px;color:#94a3b8;font-weight:600', card, 'Kitap Adı (Düzenlenebilir)');
  const bookTitleInput = mk(
    'input',
    ctrl + border + 'width:100%;background:#09080e;color:' + fg,
    card
  );
  bookTitleInput.value = detectedBookTitle;

  const statusEl = mk(
    'div',
    'font-size:12px;color:#cbd5e1;line-height:1.45;background:#09080e;' +
      border +
      'border-radius:10px;padding:8px 10px;word-break:break-word',
    card,
    hasValidCurrentChapter
      ? 'Hazır: ' + currentChapter.title + ' (~' + currentWordCount + ' kelime)'
      : links.length > 0
        ? 'İçindekiler algılandı (' + links.length + ' bölüm · kronolojik sırada).'
        : 'Uyarı: Bölüm metni sayfada henüz yüklenmemiş, sayfa tam açıldıktan sonra tekrar deneyin.'
  );

  if (hasValidCurrentChapter) {
    const singleRow = mk('div', 'display:flex;gap:8px', card);
    const sendBtn = mk(
      'button',
      ctrl + 'flex:2;border:none;background:#8b5cf6;color:#fff;font-weight:700;cursor:pointer',
      singleRow,
      "Bu Bölümü OBLIVION'a Gönder"
    );
    sendBtn.type = 'button';

    const dlBtn = mk(
      'button',
      ctrl + border + 'flex:1;background:#1d1930;color:' + fg + ';font-weight:600;cursor:pointer',
      singleRow,
      '.json İndir'
    );
    dlBtn.type = 'button';

    const buildSinglePackage = () => ({
      format: 'fenrir-novel-package',
      version: 2,
      title: tx(bookTitleInput.value) || detectedBookTitle,
      author: location.hostname.replace(/^www\./i, ''),
      sourceUrl: location.href,
      lastScrapedChapterUrl: location.href,
      createdAt: Date.now(),
      chapters: [
        {
          title: currentChapter.title,
          content: currentChapter.content,
          chapterNumber: extractChapterNumber(currentChapter.title, location.href),
          sourceUrl: location.href
        }
      ]
    });

    sendBtn.onclick = () => sendPackageToOblivion(buildSinglePackage(), statusEl);
    dlBtn.onclick = () => {
      downloadPackage(buildSinglePackage());
      statusEl.textContent = 'Tek bölüm paketi (.fenrir.json) indirildi.';
    };
  }

  let stopped = false;
  let running = false;
  let scanningPages = false;
  let stopScan = false;

  closeBtn.onclick = () => {
    stopped = true;
    stopScan = true;
    if (root.parentNode) root.parentNode.removeChild(root);
  };

  if (
    links.length > 0 ||
    findSpaNextButton() ||
    findLoadMoreButton() ||
    findNextUrlInDoc(document, location.href)
  ) {
    const batchHeaderRow = mk(
      'div',
      'display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;border-top:1px solid #2a2442',
      card
    );

    const batchHeadingEl = mk(
      'div',
      'font-size:11px;color:#94a3b8;font-weight:600',
      batchHeaderRow,
      'Toplu Bölüm İndir (' + links.length + ' link bulundu)'
    );

    const scanAllBtn = mk(
      'button',
      'padding:5px 10px;border-radius:8px;border:1px solid #6d28d9;background:#2e1065;color:#e9d5ff;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap',
      batchHeaderRow,
      'Tüm Sayfaları Tara'
    );
    scanAllBtn.type = 'button';

    const grid = mk('div', 'display:grid;grid-template-columns:1fr 1fr;gap:8px', card);
    const startInput = mk(
      'input',
      ctrl + border + 'width:100%;background:#09080e;color:' + fg,
      grid
    );
    const endInput = mk(
      'input',
      ctrl + border + 'width:100%;background:#09080e;color:' + fg,
      grid
    );
    startInput.type = 'number';
    endInput.type = 'number';
    startInput.min = '1';
    endInput.min = '1';
    startInput.value = '1';
    endInput.value = String(Math.max(1, links.length));

    // Live range preview so user always sees exact first & last chapter title before downloading
    const rangePreviewEl = mk(
      'div',
      'font-size:11px;color:#c4b5fd;background:#0f0d1a;border:1px solid #2a2442;border-radius:8px;padding:6px 8px;line-height:1.35;word-break:break-word',
      card,
      ''
    );

    const updateRangePreview = () => {
      if (!links.length) {
        rangePreviewEl.textContent = 'Seçilen (0 bölüm): Bölüm linki bulunamadı.';
        return;
      }
      const s = Math.max(1, Math.min(links.length, Number(startInput.value) || 1));
      const e = Math.max(s, Math.min(links.length, Number(endInput.value) || links.length));
      const count = e - s + 1;
      const firstTitle = trunc(links[s - 1].t, 44);
      const lastTitle = trunc(links[e - 1].t, 44);
      rangePreviewEl.textContent =
        count === 1
          ? 'Seçilen (1 bölüm): ' + firstTitle
          : 'Seçilen (' + count + ' bölüm): ' + firstTitle + ' → ' + lastTitle;
    };

    startInput.addEventListener('input', updateRangePreview);
    startInput.addEventListener('change', updateRangePreview);
    endInput.addEventListener('input', updateRangePreview);
    endInput.addEventListener('change', updateRangePreview);
    updateRangePreview();

    const batchRow = mk('div', 'display:flex;gap:8px', card);
    const revBtn = mk(
      'button',
      ctrl + border + 'flex:1;background:#1d1930;color:' + fg + ';cursor:pointer',
      batchRow,
      'Ters Çevir'
    );
    revBtn.type = 'button';

    const goBtn = mk(
      'button',
      ctrl + 'flex:2;border:none;background:#10b981;color:#052e16;font-weight:700;cursor:pointer',
      batchRow,
      'Bölümleri İndir'
    );
    goBtn.type = 'button';

    // Container for post-download actions (Retry Failed / Send to OBLIVION / Download .json)
    const batchActionsBox = mk('div', 'display:none;flex-direction:column;gap:6px', card);

    const clearNodeChildren = (node) => {
      while (node.firstChild) node.removeChild(node.firstChild);
    };

    const syncLinkCountsUi = () => {
      batchHeadingEl.textContent = 'Toplu Bölüm İndir (' + links.length + ' link bulundu)';
      subtitleEl.textContent =
        (currentChapter.content.length >= 100
          ? 'Bu sayfa: ~' + currentWordCount + ' kelime'
          : 'Bölüm metni kısa') +
        ' · ' +
        links.length +
        ' bölüm linki';
      endInput.value = String(Math.max(1, links.length));
      updateRangePreview();
    };

    scanAllBtn.onclick = async () => {
      if (running) return;
      if (scanningPages) {
        stopScan = true;
        scanAllBtn.textContent = 'Durduruluyor...';
        return;
      }

      scanningPages = true;
      stopScan = false;
      scanAllBtn.textContent = 'Durdur';
      scanAllBtn.style.background = '#991b1b';
      scanAllBtn.style.borderColor = '#ef4444';
      scanAllBtn.style.color = '#fff';

      const MAX_PAGES = 100;
      let totalPagesHint = detectTotalPagesInDoc(document);
      let pageNum = 1;
      let emptyStreak = 0;

      const updateScanProgress = (label) => {
        const pageTag =
          totalPagesHint > 1 ? 'Sayfa ' + pageNum + '/' + totalPagesHint : 'Sayfa ' + pageNum;
        statusEl.textContent =
          pageTag + ' · ' + links.length + ' bölüm' + (label ? ' (' + label + ')' : '');
        syncLinkCountsUi();
      };

      try {
        mergeDiscoveredIntoCollector(discoverLinksFromDoc(document, location.href));
        updateScanProgress('taranıyor');

        // Mode 1: URL-based pagination (fetch + DOMParser)
        const firstNextUrl = findNextUrlInDoc(document, location.href);
        if (firstNextUrl) {
          const visitedUrls = new Set([location.href.split('#')[0]]);
          let nextUrl = firstNextUrl;
          const parser = new DOMParser();

          while (nextUrl && !stopScan && pageNum < MAX_PAGES && emptyStreak < 2) {
            if (visitedUrls.has(nextUrl)) break;
            visitedUrls.add(nextUrl);
            pageNum++;
            updateScanProgress('URL taranıyor');
            try {
              const resp = await fetch(nextUrl, { credentials: 'include' });
              if (!resp.ok) break;
              const html = await resp.text();
              const doc = parser.parseFromString(html, 'text/html');
              const hinted = detectTotalPagesInDoc(doc);
              if (hinted > totalPagesHint) totalPagesHint = hinted;
              const found = discoverLinksFromDoc(doc, nextUrl);
              const added = mergeDiscoveredIntoCollector(found);
              if (added === 0) emptyStreak++;
              else emptyStreak = 0;
              updateScanProgress('');
              nextUrl = findNextUrlInDoc(doc, nextUrl);
            } catch {
              break;
            }
            if (!stopScan && nextUrl) await wait(250);
          }
        } else {
          // Mode 2: SPA button pagination / Mode 3: Load More
          let loadMoreBtn = findLoadMoreButton();
          let spaNextBtn = findSpaNextButton();

          if (spaNextBtn) {
            while (spaNextBtn && !stopScan && pageNum < MAX_PAGES && emptyStreak < 2) {
              const prevSig = getCurrentPageChapterSignature();
              pageNum++;
              updateScanProgress('SPA taranıyor');

              try {
                spaNextBtn.click();
              } catch {
                break;
              }

              let changed = false;
              for (let tick = 0; tick < 27; tick++) {
                if (stopScan) break;
                await wait(150);
                const nextSig = getCurrentPageChapterSignature();
                if (nextSig && nextSig !== prevSig) {
                  changed = true;
                  break;
                }
              }

              const hinted = detectTotalPagesInDoc(document);
              if (hinted > totalPagesHint) totalPagesHint = hinted;

              const added = mergeDiscoveredIntoCollector(
                discoverLinksFromDoc(document, location.href)
              );
              if (added === 0 && !changed) {
                emptyStreak++;
              } else if (added === 0) {
                emptyStreak++;
              } else {
                emptyStreak = 0;
              }
              updateScanProgress('');

              if (stopScan) break;
              spaNextBtn = findSpaNextButton();
            }
          } else if (loadMoreBtn) {
            while (loadMoreBtn && !stopScan && pageNum < MAX_PAGES && emptyStreak < 2) {
              const prevCount = links.length;
              pageNum++;
              updateScanProgress('daha fazla yükleniyor');
              try {
                loadMoreBtn.click();
              } catch {
                break;
              }
              let grew = false;
              for (let tick = 0; tick < 27; tick++) {
                if (stopScan) break;
                await wait(150);
                const addedNow = mergeDiscoveredIntoCollector(
                  discoverLinksFromDoc(document, location.href)
                );
                if (addedNow > 0 || links.length > prevCount) {
                  grew = true;
                  break;
                }
              }
              if (!grew) emptyStreak++;
              else emptyStreak = 0;
              updateScanProgress('');
              if (stopScan) break;
              loadMoreBtn = findLoadMoreButton();
            }
          } else {
            statusEl.textContent =
              'Başka sayfa düğmesi bulunamadı; mevcut sayfadaki ' + links.length + ' bölüm hazır.';
          }
        }
      } finally {
        scanningPages = false;
        scanAllBtn.textContent = 'Tüm Sayfaları Tara';
        scanAllBtn.style.background = '#2e1065';
        scanAllBtn.style.borderColor = '#6d28d9';
        scanAllBtn.style.color = '#e9d5ff';
        syncLinkCountsUi();
        if (stopScan) {
          statusEl.textContent =
            'Tarama durduruldu · ' + links.length + ' bölüm kronolojik sırada hazır.';
        } else if (pageNum > 1) {
          statusEl.textContent =
            'Tarama tamamlandı (' +
            pageNum +
            ' sayfa) · ' +
            links.length +
            ' bölüm kronolojik sırada hazır.';
        }
      }
    };

    revBtn.onclick = () => {
      if (!running && !scanningPages) {
        userReversed = !userReversed;
        links.reverse();
        updateRangePreview();
        statusEl.textContent =
          'Sıra ters çevrildi. İlk: ' + (links[0] ? trunc(links[0].t, 52) : '-');
      }
    };

    // Persistent batch session slots + adaptive throttle + SPA preferIframe flag
    let activeBatchSlots = [];
    let activeBookTitle = detectedBookTitle;
    let sessionDelayMs = 450;
    let preferIframe = false;

    const calcAvgWords = (chapters) => {
      if (!chapters.length) return 0;
      let totalWords = 0;
      for (let i = 0; i < chapters.length; i++) {
        totalWords += tx(chapters[i].content).split(/\s+/).filter(Boolean).length;
      }
      return Math.round(totalWords / chapters.length);
    };

    const formatTrNum = (num) => String(num).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

    const renderBatchOutcome = (autoDownloadIfComplete) => {
      clearNodeChildren(batchActionsBox);
      if (!activeBatchSlots.length) {
        batchActionsBox.style.display = 'none';
        return;
      }

      const totalReq = activeBatchSlots.length;
      const succeeded = [];
      const failedSlots = [];
      for (let i = 0; i < activeBatchSlots.length; i++) {
        const slot = activeBatchSlots[i];
        if (slot.chapter) succeeded.push(slot.chapter);
        else failedSlots.push(slot);
      }

      const avgWords = calcAvgWords(succeeded);

      const buildBatchPkg = () => ({
        format: 'fenrir-novel-package',
        version: 2,
        title: tx(bookTitleInput.value) || activeBookTitle,
        author: location.hostname.replace(/^www\./i, ''),
        sourceUrl: location.href,
        lastScrapedChapterUrl: succeeded.length ? succeeded[succeeded.length - 1].sourceUrl : location.href,
        createdAt: Date.now(),
        chapters: succeeded
      });

      if (failedSlots.length === 0) {
        statusEl.textContent =
          totalReq +
          '/' +
          totalReq +
          ' bölüm eksiksiz indi · ort. ~' +
          formatTrNum(avgWords) +
          ' kelime';
        if (autoDownloadIfComplete && succeeded.length > 0) {
          downloadPackage(buildBatchPkg());
        }
      } else {
        const maxNames = 6;
        const failedNames = failedSlots
          .slice(0, maxNames)
          .map((s) => trunc(s.item.t, 26) + ' (' + (s.reason || 'Hata') + ')')
          .join(', ');
        const extraSuffix =
          failedSlots.length > maxNames ? ' (+' + (failedSlots.length - maxNames) + ' diğer)' : '';
        const avgTag =
          succeeded.length > 0 ? ' (ort. ~' + formatTrNum(avgWords) + ' kelime)' : '';
        statusEl.textContent =
          succeeded.length +
          '/' +
          totalReq +
          ' bölüm indi' +
          avgTag +
          ' · Başarısız (' +
          failedSlots.length +
          '): ' +
          failedNames +
          extraSuffix;
      }

      batchActionsBox.style.display = 'flex';

      if (failedSlots.length > 0) {
        const retryBtn = mk(
          'button',
          ctrl + 'border:none;background:#f59e0b;color:#1c1917;font-weight:700;cursor:pointer',
          batchActionsBox,
          'Eksikleri Tekrar Dene (' + failedSlots.length + ')'
        );
        retryBtn.type = 'button';
        retryBtn.onclick = async () => {
          if (running || scanningPages) return;
          running = true;
          stopped = false;
          goBtn.textContent = 'Durdur ve Kaydet';
          goBtn.style.background = '#dc2626';
          goBtn.style.color = '#fff';
          retryBtn.disabled = true;
          retryBtn.style.opacity = '0.6';

          const parser = new DOMParser();
          const effTitle = tx(bookTitleInput.value) || activeBookTitle;
          for (let i = 0; i < failedSlots.length; i++) {
            if (stopped) break;
            const slot = failedSlots[i];
            statusEl.textContent =
              'Tekrar ' + (i + 1) + '/' + failedSlots.length + ': ' + slot.item.t;
            const result = await fetchChapterWithRetry(slot.item, effTitle, parser, {
              shouldAbort: () => stopped,
              preferIframe,
              onPreferIframe: () => {
                preferIframe = true;
              },
              onRateLimit: () => {
                sessionDelayMs = 900;
              },
              onStatus: (detail) => {
                statusEl.textContent =
                  'Tekrar ' +
                  (i + 1) +
                  '/' +
                  failedSlots.length +
                  ' (' +
                  detail +
                  '): ' +
                  slot.item.t;
              }
            });
            if (result.ok) {
              slot.chapter = result.chapter;
              slot.reason = '';
            } else {
              slot.reason = result.reason;
            }
            // Patient 1500ms spacing on failed-chapter retries
            if (i < failedSlots.length - 1 && !stopped) await wait(1500);
          }

          running = false;
          goBtn.textContent = 'Bölümleri İndir';
          goBtn.style.background = '#10b981';
          goBtn.style.color = '#052e16';
          renderBatchOutcome(false);
        };
      }

      if (succeeded.length > 0) {
        const actionRow = mk('div', 'display:flex;gap:8px', batchActionsBox);
        if (APP_ORIGIN) {
          const sendBatchBtn = mk(
            'button',
            ctrl + 'flex:2;border:none;background:#8b5cf6;color:#fff;font-weight:700;cursor:pointer',
            actionRow,
            succeeded.length + " Bölümü OBLIVION'a Gönder"
          );
          sendBatchBtn.type = 'button';
          sendBatchBtn.onclick = () => sendPackageToOblivion(buildBatchPkg(), statusEl);
        }

        const dlBatchBtn = mk(
          'button',
          ctrl + border + 'flex:1;background:#1d1930;color:' + fg + ';font-weight:600;cursor:pointer',
          actionRow,
          '.json İndir (' + succeeded.length + ')'
        );
        dlBatchBtn.type = 'button';
        dlBatchBtn.onclick = () => {
          downloadPackage(buildBatchPkg());
          statusEl.textContent =
            succeeded.length +
            ' bölüm .fenrir.json olarak indirildi (ort. ~' +
            formatTrNum(avgWords) +
            ' kelime).';
        };
      }
    };

    goBtn.onclick = async () => {
      if (scanningPages) return;
      if (running) {
        stopped = true;
        goBtn.textContent = 'Durduruluyor...';
        return;
      }

      const startIdx = Math.max(1, Math.min(links.length, Number(startInput.value) || 1));
      const endIdx = Math.min(
        links.length,
        Math.max(startIdx, Number(endInput.value) || links.length)
      );
      const targets = links.slice(startIdx - 1, endIdx);
      if (!targets.length) return;

      running = true;
      stopped = false;
      sessionDelayMs = 450;
      preferIframe = false;
      clearNodeChildren(batchActionsBox);
      batchActionsBox.style.display = 'none';
      goBtn.textContent = 'Durdur ve Kaydet';
      goBtn.style.background = '#dc2626';
      goBtn.style.color = '#fff';

      activeBookTitle = tx(bookTitleInput.value) || detectedBookTitle;
      activeBatchSlots = targets.map((item, idx) => ({
        slotIndex: idx,
        item,
        chapter: null,
        reason: ''
      }));

      const parser = new DOMParser();

      for (let i = 0; i < activeBatchSlots.length; i++) {
        if (stopped) {
          activeBatchSlots[i].reason = 'Durduruldu';
          continue;
        }
        const slot = activeBatchSlots[i];
        statusEl.textContent = i + 1 + '/' + activeBatchSlots.length + ': ' + slot.item.t;
        const result = await fetchChapterWithRetry(slot.item, activeBookTitle, parser, {
          shouldAbort: () => stopped,
          preferIframe,
          onPreferIframe: () => {
            preferIframe = true;
          },
          onRateLimit: () => {
            sessionDelayMs = 900;
          },
          onStatus: (detail) => {
            statusEl.textContent =
              i + 1 + '/' + activeBatchSlots.length + ' (' + detail + '): ' + slot.item.t;
          }
        });

        if (result.ok) {
          slot.chapter = result.chapter;
        } else {
          slot.reason = result.reason;
        }

        // Leave at least 600ms breathing room between consecutive iframe openings to avoid 429
        if (i < activeBatchSlots.length - 1 && !stopped) {
          const gapMs = preferIframe || result.via === 'iframe'
            ? Math.max(sessionDelayMs, 600)
            : sessionDelayMs;
          await wait(gapMs);
        }
      }

      running = false;
      goBtn.textContent = 'Bölümleri İndir';
      goBtn.style.background = '#10b981';
      goBtn.style.color = '#052e16';

      renderBatchOutcome(true);
    };
  }

  // Clean up startup toast smoothly after 1.5s
  removeToastSoon(1500);
})();
