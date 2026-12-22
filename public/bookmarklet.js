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

  const BOOK_TITLE_SELECTORS = [
    '.novel-title',
    '.book-title',
    '.series-title',
    '.manga-title',
    '.novel-name',
    '.book-name',
    '.post-title h1',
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

  const GENERIC_NAV_RE =
    /^(ana sayfa|anasayfa|home|novels?|books?|romanlar|kitaplar|bölümler|bolumler|chapters?|index|kütüphane|library|all novels|tüm romanlar|series|seri|seriler|liste|menu|menü)$/i;

  const PURE_CHAPTER_RE =
    /^(bölüm|bolum|chapter|ch\.?|episode|ep\.?|part|kısım|cilt)\s*#?\d+(\s*[:.\-–—]\s*.*)?$/i;

  const NAV_LINE_JUNK_RE =
    /^(önceki(\s+bölüm)?|sonraki(\s+bölüm)?|prev(ious)?(\s+chapter)?|next(\s+chapter)?|içindekiler|table of contents|yorumlar|yorum yaz|comments?|bölüm listesi|chapter list|ana sayfa|home|paylaş|share|rapor et|report)$/i;

  const cleanBookTitleSuffix = (raw) =>
    tx(raw)
      .replace(
        /\s*[-|–—:]\s*(NovelBin|FreeWebNovel|WebNovel|WuxiaWorld|LightNovelWorld|ReadNovelFull|NovelFull|NovelUpdates|BoxNovel|Ranobes|ScribbleHub|RoyalRoad|Türkçe Novel|Novel Oku|Read Online|Free Online|Online Oku|Web Novel|Light Novel).*$/i,
        ''
      )
      .replace(/\s*[-|–—:]?\s*(bölüm|bolum|chapter|ch\.?|episode|ep\.?)\s*#?\d+.*$/i, '')
      .replace(/\s*\|\s*[^|]{2,40}$/i, '')
      .trim();

  const extractTitleFromSlug = (pageUrl) => {
    try {
      const parsed = new URL(pageUrl);
      const segs = parsed.pathname.split('/').filter(Boolean);
      for (let i = segs.length - 1; i >= 0; i--) {
        const seg = decodeURIComponent(segs[i] || '').trim();
        if (!seg || /^\d+$/.test(seg)) continue;
        if (
          /^(novel|novels|book|books|series|roman|kitap|manga|chapters?|bolum|bölüm|read|oku|b|n|tr|en)$/i.test(
            seg
          )
        ) {
          continue;
        }
        if (/^(bolum|bölüm|chapter|ch|ep|episode|part)[-_]?\d+/i.test(seg)) continue;
        const pretty = seg
          .replace(/\.(html?|php|aspx?)$/i, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (pretty.length >= 2) {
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

    const candidates = doc.querySelectorAll(BOOK_TITLE_SELECTORS);
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      const text = tx(el.textContent);
      if (!text || text.length < 2 || text.length > 140) continue;
      if (GENERIC_NAV_RE.test(text) || PURE_CHAPTER_RE.test(text)) continue;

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
          } catch {
            // Ignore malformed href
          }
        }
      }

      const cleaned = cleanBookTitleSuffix(text) || text;
      if (cleaned.length >= 2 && !GENERIC_NAV_RE.test(cleaned) && !PURE_CHAPTER_RE.test(cleaned)) {
        return cleaned;
      }
    }

    const ogEl = doc.querySelector('meta[property="og:title"]');
    const cleanedOg = cleanBookTitleSuffix(ogEl ? ogEl.getAttribute('content') || '' : '');
    if (cleanedOg.length >= 2 && !GENERIC_NAV_RE.test(cleanedOg) && !PURE_CHAPTER_RE.test(cleanedOg)) {
      return cleanedOg;
    }

    const cleanedDocTitle = cleanBookTitleSuffix(doc.title || '');
    if (
      cleanedDocTitle.length >= 2 &&
      !GENERIC_NAV_RE.test(cleanedDocTitle) &&
      !PURE_CHAPTER_RE.test(cleanedDocTitle)
    ) {
      return cleanedDocTitle;
    }

    const h1 = doc.querySelector('h1');
    const cleanedH1 = cleanBookTitleSuffix(h1 ? h1.textContent || '' : '');
    if (cleanedH1.length >= 2 && !PURE_CHAPTER_RE.test(cleanedH1)) {
      return cleanedH1;
    }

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
    /(^|\s)(bölüm|bolum|chapter|ch\.|cilt|kısım|part|episode|ep\.)(\s|$|\d)|^\d+(\s*[:.\-]|$)/i;
  const chapterPathRe = /([/\-_])(bolum|chapter|ch|part|ep|episode)[/\-_]?\d+/i;
  const excludePathRe =
    /\/(tag|tags|etiket|category|genre|author|yazar|login|register|feed|rss|search|contact|privacy|about|comments|share|library|facebook|twitter|instagram|discord)\b/i;

  const discoverLinks = () => {
    const baseUrl = new URL(location.href);
    const seen = new Set();
    const res = [];
    const anchors = document.querySelectorAll('a[href]');
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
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
      if (!linkText || linkText.length > 150 || excludePathRe.test(parsed.pathname)) continue;
      if (
        !a.closest('nav,footer,.menu,.sidebar,.social') &&
        (chapterTextRe.test(linkText) ||
          chapterPathRe.test(parsed.pathname) ||
          (a.closest(
            '.chapter-list,.list-chapter,.chapters-list,.wp-manga-chapter,[id="chapterlist"],.eplister,.chapter-item,main,article'
          ) &&
            linkText.length >= 2))
      ) {
        seen.add(canonical);
        const match = linkText.match(/\d+/) || parsed.pathname.match(/(\d+)/);
        res.push({ u: canonical, t: linkText, n: match ? Number(match[0]) : null });
      }
    }

    const nums = res.map((x) => x.n).filter((n) => n !== null && !Number.isNaN(n));
    if (nums.length >= 3) {
      let desc = 0;
      for (let i = 1; i < nums.length; i++) {
        if (nums[i] < nums[i - 1]) desc++;
      }
      if (desc > nums.length * 0.65) res.reverse();
    }
    return res;
  };

  const detectedBookTitle = extractBookTitle(document, location.href);
  const currentChapter = extractChapter(document, location.href, '', detectedBookTitle);
  const links = discoverLinks();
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
  mk(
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
        ? 'İçindekiler sayfası algılandı (' + links.length + ' bölüm).'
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
  closeBtn.onclick = () => {
    stopped = true;
    if (root.parentNode) root.parentNode.removeChild(root);
  };

  if (links.length > 0) {
    mk(
      'div',
      'font-size:11px;color:#94a3b8;font-weight:600;padding-top:4px;border-top:1px solid #2a2442',
      card,
      'Toplu Bölüm İndir (' + links.length + ' link bulundu)'
    );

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
    endInput.value = String(links.length);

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

    revBtn.onclick = () => {
      if (!running) {
        links.reverse();
        statusEl.textContent = 'Sıra ters çevrildi. İlk: ' + (links[0] ? links[0].t : '-');
      }
    };

    const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

    goBtn.onclick = async () => {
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
            chaptersOut.push({
              title: item.t || extracted.title,
              content: extracted.content,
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
