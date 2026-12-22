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

  const sortChapterLinksAscending = (arr) =>
    arr.slice().sort((a, b) => {
      if (a.n !== null && b.n !== null) {
        if (a.n !== b.n) return a.n - b.n;
        return a.order - b.order;
      }
      if (a.n !== null) return -1;
      if (b.n !== null) return 1;
      return a.order - b.order;
    });

  const PRIORITY_SELECTORS = [
    '#chapter-content',
    '.chapter-content',
    '.chr-c',
    '#chr-content',
    '.reading-content',
    '.text-left',
    '.entry-content',
    '.epcontent',
    '.post-content',
    'article',
    'main'
  ].join(',');

  const JUNK_SELECTORS = [
    'script',
    'style',
    'noscript',
    'iframe',
    'svg',
    'ins',
    '.ads',
    '[class*="ads"]',
    '[id*="ads"]',
    '[class*="ad-"]',
    '[class*="advert"]',
    '[class*="comment"]',
    '[id*="comment"]',
    '.comments',
    '#comments',
    '.comments-area',
    '.comment-list',
    'nav',
    'header',
    'footer',
    'aside',
    'form',
    'button',
    '.chapter-nav',
    '.nav-links',
    '.navigation',
    '.menu',
    '.navbar',
    '.share',
    '.social',
    '.cookie-banner'
  ].join(',');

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

    // 1. On TOC / novel detail pages, prefer real H1 / novel-title first (avoids picking "Noveller" breadcrumb!)
    if (!isChapterPageUrl) {
      const primaryEls = doc.querySelectorAll(PRIMARY_BOOK_TITLE_SELECTORS);
      for (let i = 0; i < primaryEls.length; i++) {
        const el = primaryEls[i];
        if (el.closest('header,nav,footer,.menu,.navbar,.sidebar')) continue;
        const cleaned = cleanBookTitleSuffix(el.textContent || '') || tx(el.textContent);
        if (isUsableBookTitle(cleaned)) return cleaned;
      }
    }

    // 2. Check breadcrumbs / novel-title links (strictly ignoring generic categories like "Noveller", "Romanlar", "Home")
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
            if (/^\/?(novels?|noveller|romanlar|seriler|books?|kitaplar|manga|kesfet|siralama|kitaplik)?$/i.test(linkPath)) {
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
        const t = tx(el.textContent);
        if (!t || t.length < 2 || t.length > 180) continue;
        if (normalizedBook && t.toLowerCase() === normalizedBook) continue;
        return t;
      }
    }

    const fb = tx(fallbackTitle);
    if (fb) return fb;

    const dt = tx(doc.title);
    if (dt) {
      const m = dt.match(/((?:bölüm|bolum|chapter|ch\.?)\s*#?\d+[^|–—]*)/i);
      if (m && m[1]) return tx(m[1]);
      return dt.slice(0, 120);
    }
    return 'Bölüm';
  };

  // Strictly uses .textContent on cloned nodes (never .innerText on detached DOMParser documents)
  const extractTextFromElement = (sourceEl) => {
    const clone = sourceEl.cloneNode(true);
    const junkNodes = clone.querySelectorAll(JUNK_SELECTORS);
    for (let i = 0; i < junkNodes.length; i++) {
      if (junkNodes[i].parentNode) junkNodes[i].parentNode.removeChild(junkNodes[i]);
    }

    const brs = clone.querySelectorAll('br');
    for (let i = 0; i < brs.length; i++) {
      const br = brs[i];
      if (br.parentNode) {
        br.parentNode.replaceChild(clone.ownerDocument.createTextNode('\n'), br);
      }
    }

    const lines = [];
    const blocks = clone.querySelectorAll('p,div,h1,h2,h3,h4,blockquote,li');
    for (let i = 0; i < blocks.length; i++) {
      const node = blocks[i];
      if (
        node.tagName === 'DIV' &&
        node.querySelector('p,div,blockquote,ul,ol,section,article')
      ) {
        continue;
      }
      const parts = String(node.textContent || '').split(/\n+/);
      for (let j = 0; j < parts.length; j++) {
        const cleaned = tx(parts[j]);
        if (!cleaned) continue;
        if (
          NAV_LINE_JUNK_RE.test(cleaned) ||
          /yorum yapmak için|hakaret\/taciz|bu site çerez/i.test(cleaned)
        ) {
          continue;
        }
        lines.push(cleaned);
      }
    }

    let joined = lines.join('\n\n');
    if (joined.length < 120) {
      const fallback = String(clone.textContent || '')
        .split(/\n+/)
        .map(tx)
        .filter(
          (line) =>
            Boolean(line) &&
            !NAV_LINE_JUNK_RE.test(line) &&
            !/yorum yapmak için|hakaret\/taciz/i.test(line)
        )
        .join('\n\n');
      if (fallback.length > joined.length) joined = fallback;
    }

    return joined;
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
                .filter(Boolean)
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

  const extractChapter = (doc, pageUrl, fallbackTitle, bookTitle) => {
    let best = '';
    const priorityEls = doc.querySelectorAll(PRIORITY_SELECTORS);
    for (let i = 0; i < priorityEls.length; i++) {
      const candidateText = extractTextFromElement(priorityEls[i]);
      if (candidateText.length > best.length) best = candidateText;
      if (best.length >= 400) break;
    }

    if (best.length < 200 && doc.body) {
      let bestEl = null;
      let bestScore = 0;
      const containers = doc.body.querySelectorAll('div,section,article,main');
      for (let i = 0; i < containers.length; i++) {
        const el = containers[i];
        const idClass = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
        if (
          /(comment|sidebar|footer|header|navbar|menu|modal|popup|cookie|ads|banner|related|recommend)/i.test(
            idClass
          )
        ) {
          continue;
        }
        const pCount = el.querySelectorAll('p').length;
        const totalLen = tx(el.textContent).length;
        if (totalLen < 120) continue;

        let linkLen = 0;
        const links = el.querySelectorAll('a');
        for (let j = 0; j < links.length; j++) {
          linkLen += tx(links[j].textContent).length;
        }
        const linkRatio = totalLen > 0 ? linkLen / totalLen : 1;
        if (linkRatio > 0.45) continue;

        const score = pCount * 140 + totalLen * (1 - linkRatio);
        if (score > bestScore) {
          bestScore = score;
          bestEl = el;
        }
      }
      if (bestEl) {
        const heuristicText = extractTextFromElement(bestEl);
        if (heuristicText.length > best.length) best = heuristicText;
      }
    }

    if (best.length < 180) {
      const nextText = extractNextDataText(doc);
      if (nextText.length > best.length) best = nextText;
    }

    return {
      title: extractChapterTitle(doc, fallbackTitle, bookTitle),
      content: best
    };
  };

  const chapterTextRe =
    /(^|\s)(bölüm|bolum|chapter|ch\.?|blm\.?|cilt|kısım|part|episode|ep\.?|önsöz|prologue)(\s|$|\d)|^\d+(\s*[:.\-]|$)/i;
  const chapterPathRe = /([/\-_])(bolum|bölüm|chapter|ch|part|ep|episode|blm)[/\-_]?\d+/i;
  const excludePathRe =
    /\/(tag|tags|etiket|category|genre|genres|turler|author|yazar|login|giris|register|kayit|feed|rss|search|ara|arama|contact|iletisim|privacy|about|hakkimizda|comments|yorumlar|share|library|kitaplik|kesfet|explore|siralama|ranking|notifications|bildirim|profil|profile|facebook|twitter|instagram|discord|bookmarks)(\/|$)/i;

  const isPaginationAnchor = (a, linkText) => {
    if (a.closest('.pagination,.page-numbers,[class*="paginat"],[class*="pager"],[aria-label*="page" i]')) {
      return true;
    }
    if (/^(«|»|‹|›|önceki|sonraki|prev(ious)?|next|ilk|son|first|last|\d{1,3})$/i.test(linkText)) {
      return true;
    }
    return false;
  };

  const discoverLinksFromDoc = (doc, pageUrlStr) => {
    const baseUrl = new URL(pageUrlStr);
    const seen = new Set();
    const res = [];
    const anchors = doc.querySelectorAll('a[href]');

    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (a.closest('#obl_bm')) continue;
      const href = (a.getAttribute('href') || '').trim();
      if (!href || href[0] === '#' || href.startsWith('javascript:') || href.startsWith('mailto:')) {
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
      if (canonical === baseUrl.origin + baseUrl.pathname + baseUrl.search || seen.has(canonical)) {
        continue;
      }

      const linkText = tx(a.textContent || a.getAttribute('title') || '');
      if (!linkText || linkText.length > 180) continue;
      if (GENERIC_CATEGORY_RE.test(linkText)) continue;
      if (excludePathRe.test(parsed.pathname.toLowerCase())) continue;
      if (isPaginationAnchor(a, linkText)) continue;
      if (a.closest('header,nav,footer,.menu,.navbar,.sidebar,.social,[role="navigation"]')) {
        continue;
      }

      const inChapterContainer = Boolean(
        a.closest(
          '.chapter-list,.list-chapter,.chapters-list,.wp-manga-chapter,[id="chapterlist"],.eplister,.chapter-item,.chapters'
        )
      );
      const looksLikeChapter =
        chapterTextRe.test(linkText) ||
        chapterPathRe.test(parsed.pathname) ||
        (inChapterContainer && linkText.length >= 2);

      if (looksLikeChapter) {
        seen.add(canonical);
        const chNum = extractChapterNumber(linkText, canonical);
        res.push({
          u: canonical,
          t: linkText,
          n: chNum,
          order: res.length
        });
      }
    }

    return res;
  };

  // Deduplicated Map-backed collector + ascending chapterNumber sort
  let seqCounter = 0;
  const collectedMap = new Map();
  let links = [];

  const mergeDiscoveredIntoCollector = (items) => {
    let added = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!collectedMap.has(it.u)) {
        collectedMap.set(it.u, {
          u: it.u,
          t: it.t,
          n: it.n,
          order: seqCounter++
        });
        added++;
      }
    }
    links = sortChapterLinksAscending(Array.from(collectedMap.values()));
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
    return currentList.map((x) => x.u).join('|');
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
    'width:100%;max-width:400px;max-height:92vh;overflow-y:auto;background:#12101e;' +
      border +
      'border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px;box-shadow:0 16px 48px rgba(0,0,0,.7)',
    root
  );

  const header = mk('div', 'display:flex;justify-content:space-between;align-items:center;gap:8px', card);
  const titleBox = mk('div', '', header);
  mk('div', 'font-size:15px;font-weight:700', titleBox, 'OBLIVION Yer İmi İndirici');
  const subtitleEl = mk(
    'div',
    'font-size:11px;color:#a78bfa',
    titleBox,
    (currentChapter.content.length >= 100
      ? 'Bu sayfa: ~' + currentWordCount + ' kelime'
      : 'Bölüm metni kısa') +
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
      'border-radius:10px;padding:8px 10px',
    card,
    currentChapter.content.length >= 100
      ? 'Hazır: ' + currentChapter.title + ' (~' + currentWordCount + ' kelime)'
      : links.length > 0
        ? 'İçindekiler algılandı (' + links.length + ' bölüm · 1→N sıralı).'
        : 'Uyarı: Bölüm metni sayfada henüz yüklenmemiş, sayfa tam açıldıktan sonra tekrar deneyin.'
  );

  if (currentChapter.content.length >= 100) {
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

  if (links.length > 0 || findSpaNextButton() || findLoadMoreButton() || findNextUrlInDoc(document, location.href)) {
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
    startInput.value = '1';
    endInput.value = String(Math.max(1, links.length));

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
    };

    const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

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
        const pageTag = totalPagesHint > 1 ? 'Sayfa ' + pageNum + '/' + totalPagesHint : 'Sayfa ' + pageNum;
        statusEl.textContent = pageTag + ' · ' + links.length + ' bölüm' + (label ? ' (' + label + ')' : '');
        syncLinkCountsUi();
      };

      try {
        // Re-scan current page first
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
          // Mode 3 check first if Load More exists without page numbers, else Mode 2 SPA button pagination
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

              // Wait up to 4s (150ms interval) for chapter list DOM to update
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
            'Tarama durduruldu · ' + links.length + ' bölüm 1→N sırasıyla hazır.';
        } else if (pageNum > 1) {
          statusEl.textContent =
            'Tarama tamamlandı (' + pageNum + ' sayfa) · ' + links.length + ' bölüm 1→N sırasıyla hazır.';
        }
      }
    };

    revBtn.onclick = () => {
      if (!running && !scanningPages) {
        links.reverse();
        statusEl.textContent = 'Sıra ters çevrildi. İlk: ' + (links[0] ? links[0].t : '-');
      }
    };

    goBtn.onclick = async () => {
      if (scanningPages) return;
      if (running) {
        stopped = true;
        goBtn.textContent = 'Durduruluyor...';
        return;
      }

      const startIdx = Math.max(1, Number(startInput.value) || 1);
      const endIdx = Math.min(links.length, Math.max(startIdx, Number(endInput.value) || links.length));
      const targets = links.slice(startIdx - 1, endIdx);
      if (!targets.length) return;

      running = true;
      stopped = false;
      goBtn.textContent = 'Durdur ve Kaydet';
      goBtn.style.background = '#dc2626';
      goBtn.style.color = '#fff';

      const chaptersOut = [];
      const parser = new DOMParser();
      let failCount = 0;
      let shortCount = 0;
      const effectiveBookTitle = tx(bookTitleInput.value) || detectedBookTitle;

      for (let i = 0; i < targets.length; i++) {
        if (stopped) break;
        const item = targets[i];
        statusEl.textContent = i + 1 + '/' + targets.length + ': ' + item.t;
        try {
          let resp = await fetch(item.u, { credentials: 'include' });
          if (resp.status === 429) {
            await wait(3000);
            resp = await fetch(item.u, { credentials: 'include' });
          }
          if (!resp.ok) throw new Error(String(resp.status));
          const parsedDoc = parser.parseFromString(await resp.text(), 'text/html');
          const extracted = extractChapter(parsedDoc, item.u, item.t, effectiveBookTitle);
          if (extracted.content.length < 100) {
            shortCount++;
          } else {
            const finalTitle = item.t || extracted.title;
            const resolvedNum =
              item.n !== null ? item.n : extractChapterNumber(finalTitle, item.u);
            chaptersOut.push({
              title: finalTitle,
              content: extracted.content,
              chapterNumber: resolvedNum,
              sourceUrl: item.u
            });
          }
        } catch {
          failCount++;
        }
        if (i < targets.length - 1 && !stopped) await wait(450);
      }

      running = false;
      goBtn.textContent = 'Bölümleri İndir';
      goBtn.style.background = '#10b981';
      goBtn.style.color = '#052e16';

      if (chaptersOut.length > 0) {
        const pkg = {
          format: 'fenrir-novel-package',
          version: 2,
          title: effectiveBookTitle,
          author: location.hostname.replace(/^www\./i, ''),
          sourceUrl: location.href,
          lastScrapedChapterUrl: chaptersOut[chaptersOut.length - 1].sourceUrl,
          createdAt: Date.now(),
          chapters: chaptersOut
        };
        downloadPackage(pkg);
        statusEl.textContent =
          chaptersOut.length +
          ' bölüm .fenrir.json olarak indirildi' +
          (shortCount ? ' (' + shortCount + ' boş/kısa atlandı)' : '') +
          (failCount ? ' (' + failCount + ' hata)' : '') +
          '.';

        if (APP_ORIGIN) {
          const sendBatchBtn = mk(
            'button',
            ctrl + 'border:none;background:#8b5cf6;color:#fff;font-weight:700;cursor:pointer',
            card,
            'İndirilen ' + chaptersOut.length + " Bölümü OBLIVION'a Gönder"
          );
          sendBatchBtn.type = 'button';
          sendBatchBtn.onclick = () => sendPackageToOblivion(pkg, statusEl);
        }
      } else {
        statusEl.textContent =
          'Geçerli bölüm metni çekilemedi (' + shortCount + ' boş, ' + failCount + ' hata).';
      }
    };
  }

  // Clean up startup toast smoothly after 1.5s
  removeToastSoon(1500);
})();
