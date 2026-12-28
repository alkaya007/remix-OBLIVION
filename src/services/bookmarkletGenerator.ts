export interface BookmarkletOptions {
  startChapter?: number | null;
  endChapter?: number | null;
  delayMs?: number;
  appOrigin?: string;
}

export interface ExtractedDomChapter {
  bookTitle: string;
  chapterTitle: string;
  content: string;
  wordCount: number;
  charCount: number;
  sourceUrl: string;
}

interface DiscoveredBookmarkletLink {
  u: string;
  t: string;
  n: number | null;
}

const PRIORITY_CONTENT_SELECTORS = [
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

const JUNK_NODE_SELECTORS = [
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

const GENERIC_NAV_LABEL_RE =
  /^(ana sayfa|anasayfa|home|novels?|books?|romanlar|kitaplar|bölümler|bolumler|chapters?|index|kütüphane|library|all novels|tüm romanlar|series|seri|seriler|liste|menu|menü)$/i;

const PURE_CHAPTER_LABEL_RE =
  /^(bölüm|bolum|chapter|ch\.?|episode|ep\.?|part|kısım|cilt)\s*#?\d+(\s*[:.\-–—]\s*.*)?$/i;

const NAV_LINE_JUNK_RE =
  /^(önceki(\s+bölüm)?|sonraki(\s+bölüm)?|prev(ious)?(\s+chapter)?|next(\s+chapter)?|içindekiler|table of contents|yorumlar|yorum yaz|comments?|bölüm listesi|chapter list|ana sayfa|home|paylaş|share|rapor et|report)$/i;

function normWs(value: string | null | undefined): string {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .trim();
}

function cleanTitleSiteAndChapterSuffix(raw: string): string {
  let out = normWs(raw);
  if (!out) return '';
  out = out
    .replace(
      /\s*[-|–—:]\s*(NovelBin|FreeWebNovel|WebNovel|WuxiaWorld|LightNovelWorld|ReadNovelFull|NovelFull|NovelUpdates|BoxNovel|Ranobes|ScribbleHub|RoyalRoad|Türkçe Novel|Novel Oku|Read Online|Free Online|Online Oku|Web Novel|Light Novel).*$/i,
      ''
    )
    .replace(/\s*[-|–—:]?\s*(bölüm|bolum|chapter|ch\.?|episode|ep\.?)\s*#?\d+.*$/i, '')
    .replace(/\s*\|\s*[^|]{2,40}$/i, '')
    .trim();
  return out;
}

function extractBookTitleFromUrlSlug(pageUrl: string): string {
  try {
    const parsed = new URL(pageUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = decodeURIComponent(segments[i] || '').trim();
      if (!seg) continue;
      if (/^\d+$/.test(seg)) continue;
      if (/^(novel|novels|book|books|series|roman|kitap|manga|chapters?|bolum|bölüm|read|oku|b|n|tr|en)$/i.test(seg)) {
        continue;
      }
      if (/^(bolum|bölüm|chapter|ch|ep|episode|part)[-_]?\d+/i.test(seg)) {
        continue;
      }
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
}

export function extractBookTitleFromDocument(doc: Document, pageUrl: string): string {
  let currentPath = '';
  try {
    currentPath = new URL(pageUrl).pathname.replace(/\/+$/, '').toLowerCase();
  } catch {
    currentPath = '';
  }

  const candidates = doc.querySelectorAll(BOOK_TITLE_SELECTORS);
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    const text = normWs(el.textContent);
    if (!text || text.length < 2 || text.length > 140) continue;
    if (GENERIC_NAV_LABEL_RE.test(text)) continue;
    if (PURE_CHAPTER_LABEL_RE.test(text)) continue;

    if (el.tagName.toLowerCase() === 'a') {
      const href = (el.getAttribute('href') || '').trim();
      if (href) {
        try {
          const linkPath = new URL(href, pageUrl).pathname.replace(/\/+$/, '').toLowerCase();
          if (currentPath && linkPath === currentPath && /(bolum|bölüm|chapter|ch[-_]?\d)/i.test(linkPath)) {
            continue;
          }
          if (/(bolum|bölüm|chapter|ch[-_]?\d)/i.test(linkPath) && !/\/(novel|book|series|roman|kitap)\//i.test(linkPath)) {
            continue;
          }
        } catch {
          // Ignore malformed href
        }
      }
    }

    const cleaned = cleanTitleSiteAndChapterSuffix(text) || text;
    if (cleaned.length >= 2 && !GENERIC_NAV_LABEL_RE.test(cleaned) && !PURE_CHAPTER_LABEL_RE.test(cleaned)) {
      return cleaned;
    }
  }

  const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
  const cleanedOg = cleanTitleSiteAndChapterSuffix(ogTitle);
  if (cleanedOg.length >= 2 && !GENERIC_NAV_LABEL_RE.test(cleanedOg) && !PURE_CHAPTER_LABEL_RE.test(cleanedOg)) {
    return cleanedOg;
  }

  const cleanedDocTitle = cleanTitleSiteAndChapterSuffix(doc.title || '');
  if (
    cleanedDocTitle.length >= 2 &&
    !GENERIC_NAV_LABEL_RE.test(cleanedDocTitle) &&
    !PURE_CHAPTER_LABEL_RE.test(cleanedDocTitle)
  ) {
    return cleanedDocTitle;
  }

  const h1 = doc.querySelector('h1');
  const cleanedH1 = cleanTitleSiteAndChapterSuffix(h1?.textContent || '');
  if (cleanedH1.length >= 2 && !PURE_CHAPTER_LABEL_RE.test(cleanedH1)) {
    return cleanedH1;
  }

  return extractBookTitleFromUrlSlug(pageUrl);
}

export function extractChapterTitleFromDocument(
  doc: Document,
  fallbackTitle: string,
  bookTitle?: string
): string {
  const selectors = ['.chapter-title', '.chr-title', '.entry-title', '.chapter-heading', 'h1', 'h2'];
  const normalizedBook = normWs(bookTitle).toLowerCase();

  for (const sel of selectors) {
    const els = doc.querySelectorAll(sel);
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (el.closest('header,nav,footer,.sidebar,.menu,.navbar')) continue;
      const t = normWs(el.textContent);
      if (!t || t.length < 2 || t.length > 180) continue;
      if (normalizedBook && t.toLowerCase() === normalizedBook) continue;
      return t;
    }
  }

  const fallback = normWs(fallbackTitle);
  if (fallback) return fallback;

  const docTitle = normWs(doc.title);
  if (docTitle) {
    const chMatch = docTitle.match(/((?:bölüm|bolum|chapter|ch\.?)\s*#?\d+[^|–—]*)/i);
    if (chMatch?.[1]) return normWs(chMatch[1]);
    return docTitle.slice(0, 120);
  }
  return 'Bölüm';
}

function extractTextFromClonedContainer(sourceEl: Element): string {
  const clone = sourceEl.cloneNode(true) as Element;
  const junk = clone.querySelectorAll(JUNK_NODE_SELECTORS);
  for (let i = 0; i < junk.length; i++) {
    junk[i].parentNode?.removeChild(junk[i]);
  }

  const brs = clone.querySelectorAll('br');
  for (let i = 0; i < brs.length; i++) {
    const br = brs[i];
    br.parentNode?.replaceChild(clone.ownerDocument.createTextNode('\n'), br);
  }

  const blockNodes = clone.querySelectorAll('p,div,h1,h2,h3,h4,blockquote,li');
  const lines: string[] = [];
  for (let i = 0; i < blockNodes.length; i++) {
    const el = blockNodes[i];
    if (
      el.tagName.toLowerCase() === 'div' &&
      el.querySelector('p,div,blockquote,ul,ol,section,article')
    ) {
      continue;
    }
    const raw = String(el.textContent || '');
    const parts = raw.split(/\n+/);
    for (const part of parts) {
      const cleaned = normWs(part);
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
    const fallbackParts = String(clone.textContent || '')
      .split(/\n+/)
      .map(normWs)
      .filter(
        (line) =>
          Boolean(line) &&
          !NAV_LINE_JUNK_RE.test(line) &&
          !/yorum yapmak için|hakaret\/taciz/i.test(line)
      );
    const fallbackText = fallbackParts.join('\n\n');
    if (fallbackText.length > joined.length) {
      joined = fallbackText;
    }
  }

  return joined;
}

function extractNextDataTextFromDoc(doc: Document): string {
  try {
    const sc = doc.getElementById('__NEXT_DATA__');
    if (!sc?.textContent) return '';
    const root = JSON.parse(sc.textContent) as unknown;
    const queue: unknown[] = [root];
    let visited = 0;
    let best = '';
    while (queue.length > 0 && visited < 800) {
      visited++;
      const cur = queue.shift();
      if (!cur || typeof cur !== 'object') continue;
      if (Array.isArray(cur)) {
        if (cur.length >= 2 && cur.every((x) => typeof x === 'string')) {
          const joined = cur.map(normWs).filter(Boolean).join('\n\n');
          if (joined.length > best.length) best = joined;
        }
        for (let i = 0; i < Math.min(cur.length, 25); i++) queue.push(cur[i]);
      } else {
        for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
          const lk = k.toLowerCase();
          if (
            typeof v === 'string' &&
            v.length >= 160 &&
            (lk === 'content' ||
              lk === 'chaptercontent' ||
              lk === 'body' ||
              lk === 'text' ||
              v.includes('\n') ||
              v.includes('<p'))
          ) {
            const stripped = v
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<\/p>/gi, '\n\n')
              .replace(/<[^>]+>/g, '')
              .split(/\n+/)
              .map(normWs)
              .filter(Boolean)
              .join('\n\n');
            if (stripped.length > best.length) best = stripped;
          } else if (v && typeof v === 'object') {
            queue.push(v);
          }
        }
      }
    }
    return best;
  } catch {
    return '';
  }
}

export function extractChapterFromDocument(
  doc: Document,
  pageUrl: string,
  fallbackTitle = ''
): ExtractedDomChapter {
  const bookTitle = extractBookTitleFromDocument(doc, pageUrl);
  const chapterTitle = extractChapterTitleFromDocument(doc, fallbackTitle, bookTitle);

  let bestText = '';
  const priorityCandidates = doc.querySelectorAll(PRIORITY_CONTENT_SELECTORS);
  for (let i = 0; i < priorityCandidates.length; i++) {
    const candidate = priorityCandidates[i];
    const extracted = extractTextFromClonedContainer(candidate);
    if (extracted.length > bestText.length) {
      bestText = extracted;
    }
    if (bestText.length >= 400) break;
  }

  // Heuristic container scoring fallback when priority selectors are missing or too short (< 200 chars)
  if (bestText.length < 200 && doc.body) {
    let bestEl: Element | null = null;
    let bestScore = 0;
    const containers = doc.body.querySelectorAll('div,section,article,main');
    for (let i = 0; i < containers.length; i++) {
      const el = containers[i];
      const idClass = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
      if (/(comment|sidebar|footer|header|navbar|menu|modal|popup|cookie|ads|banner|related|recommend)/i.test(idClass)) {
        continue;
      }
      const pCount = el.querySelectorAll('p').length;
      const totalLen = normWs(el.textContent).length;
      if (totalLen < 120) continue;

      let linkLen = 0;
      const links = el.querySelectorAll('a');
      for (let j = 0; j < links.length; j++) {
        linkLen += normWs(links[j].textContent).length;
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
      const heuristicText = extractTextFromClonedContainer(bestEl);
      if (heuristicText.length > bestText.length) {
        bestText = heuristicText;
      }
    }
  }

  if (bestText.length < 180) {
    const nextText = extractNextDataTextFromDoc(doc);
    if (nextText.length > bestText.length) {
      bestText = nextText;
    }
  }

  const charCount = bestText.length;
  const wordCount = bestText ? bestText.split(/\s+/).filter(Boolean).length : 0;

  return {
    bookTitle,
    chapterTitle,
    content: bestText,
    wordCount,
    charCount,
    sourceUrl: pageUrl
  };
}

export function extractSingleChapterFromHtml(
  rawHtml: string,
  baseUrl = ''
): ExtractedDomChapter {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml || '', 'text/html');
  const safeUrl =
    baseUrl && /^https?:\/\//i.test(baseUrl.trim()) ? baseUrl.trim() : 'https://web.local/';
  return extractChapterFromDocument(doc, safeUrl);
}

/**
 * Opens the OBLIVION İndirici overlay directly in the current document (Test Et button)
 * using the exact same smart extraction & title detection engine as the bookmarklet.
 */
export function openOblivionDownloaderOverlay(options: BookmarkletOptions = {}): void {
  const existing = document.getElementById('obl_bm');
  if (existing) {
    existing.style.display = 'flex';
    return;
  }

  const startPreset =
    typeof options.startChapter === 'number' && options.startChapter >= 1
      ? Math.floor(options.startChapter)
      : 1;
  const endPreset =
    typeof options.endChapter === 'number' && options.endChapter >= startPreset
      ? Math.floor(options.endChapter)
      : 0;
  const delayMs =
    typeof options.delayMs === 'number' && options.delayMs >= 100 && options.delayMs <= 5000
      ? Math.floor(options.delayMs)
      : 450;

  const makeEl = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    css: string,
    parent: HTMLElement | null,
    text?: string
  ): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    if (css) el.style.cssText = css;
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  };

  const ct = /(^|\s)(bölüm|bolum|chapter|ch\.|cilt|kısım|part|episode|ep\.)(\s|$|\d)|^\d+(\s*[:.\-]|$)/i;
  const cp = /([/\-_])(bolum|chapter|ch|part|ep|episode)[/\-_]?\d+/i;
  const ex = /\/(tag|tags|etiket|category|genre|author|yazar|login|register|feed|rss|search|contact|privacy|about|comments|share|library|facebook|twitter|instagram|discord)\b/i;

  const discoverLinks = (): DiscoveredBookmarkletLink[] => {
    const baseUrl = new URL(location.href);
    const seen = new Set<string>();
    const results: DiscoveredBookmarkletLink[] = [];
    const anchors = document.querySelectorAll('a[href]');

    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const href = (a.getAttribute('href') || '').trim();
      if (!href || href[0] === '#' || href.startsWith('javascript:') || href.startsWith('mailto:')) {
        continue;
      }
      let parsed: URL;
      try {
        parsed = new URL(href, baseUrl);
      } catch {
        continue;
      }
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== baseUrl.origin) {
        continue;
      }
      parsed.hash = '';
      const canonical = parsed.href;
      if (canonical === baseUrl.origin + baseUrl.pathname + baseUrl.search || seen.has(canonical)) {
        continue;
      }
      const linkText = normWs(a.textContent || a.getAttribute('title') || '');
      if (!linkText || linkText.length > 150 || ex.test(parsed.pathname)) continue;

      if (
        !a.closest('nav,footer,.menu,.sidebar,.social') &&
        (ct.test(linkText) ||
          cp.test(parsed.pathname) ||
          (a.closest('.chapter-list,.list-chapter,.chapters-list,.wp-manga-chapter,[id="chapterlist"],.eplister,.chapter-item,main,article') &&
            linkText.length >= 2))
      ) {
        seen.add(canonical);
        const match = linkText.match(/\d+/) || parsed.pathname.match(/(\d+)/);
        results.push({ u: canonical, t: linkText, n: match ? Number(match[0]) : null });
      }
    }

    const nums = results.map((x) => x.n).filter((n): n is number => n !== null && !Number.isNaN(n));
    if (nums.length >= 3) {
      let desc = 0;
      for (let i = 1; i < nums.length; i++) {
        if (nums[i] < nums[i - 1]) desc++;
      }
      if (desc > nums.length * 0.65) results.reverse();
    }

    return results;
  };

  const extractedCurrent = extractChapterFromDocument(document, location.href);
  const novelTitle = extractedCurrent.bookTitle;
  const links = discoverLinks();

  const border = 'border:1px solid rgb(56,48,88);';
  const fg = 'rgb(226,232,240)';
  const ctrl = 'padding:9px;border-radius:10px;box-sizing:border-box;font-size:13px;';

  const root = makeEl(
    'div',
    `position:fixed;inset:0;z-index:2147483647;background:rgba(9,8,14,.86);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,sans-serif;color:${fg}`,
    document.documentElement || document.body
  );
  root.id = 'obl_bm';

  const card = makeEl(
    'div',
    `width:100%;max-width:400px;max-height:92vh;overflow-y:auto;background:rgb(18,16,30);${border}border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px`,
    root
  );

  const header = makeEl('div', 'display:flex;justify-content:space-between;align-items:center', card);
  const titleBox = makeEl('div', '', header);
  makeEl('div', 'font-size:15px;font-weight:700', titleBox, 'OBLIVION Yer İmi İndirici (Önizleme)');
  makeEl(
    'div',
    'font-size:11px;color:rgb(167,139,250)',
    titleBox,
    `${links.length} bölüm linki · sayfa metni: ~${extractedCurrent.wordCount} kelime`
  );

  const closeBtn = makeEl(
    'button',
    `${ctrl}${border}background:rgb(29,25,48);color:${fg};min-width:38px;cursor:pointer;font-weight:700`,
    header,
    '×'
  );
  closeBtn.type = 'button';

  const titleInput = makeEl(
    'input',
    `${ctrl}${border}width:100%;background:rgb(9,8,14);color:${fg}`,
    card
  );
  titleInput.value = novelTitle;

  const grid = makeEl('div', 'display:grid;grid-template-columns:1fr 1fr;gap:8px', card);
  const startInput = makeEl(
    'input',
    `${ctrl}${border}width:100%;background:rgb(9,8,14);color:${fg}`,
    grid
  );
  const endInput = makeEl(
    'input',
    `${ctrl}${border}width:100%;background:rgb(9,8,14);color:${fg}`,
    grid
  );
  const initStart = Math.min(Math.max(1, startPreset), Math.max(1, links.length));
  const initEnd =
    endPreset > 0 ? Math.min(Math.max(initStart, endPreset), Math.max(1, links.length)) : links.length;
  startInput.type = 'number';
  endInput.type = 'number';
  startInput.value = String(initStart);
  endInput.value = String(initEnd);

  const btnRow = makeEl('div', 'display:flex;gap:8px', card);
  const reverseBtn = makeEl(
    'button',
    `${ctrl}${border}flex:1;background:rgb(29,25,48);color:${fg};cursor:pointer`,
    btnRow,
    'Ters Çevir'
  );
  const goBtn = makeEl(
    'button',
    `${ctrl}flex:2;border:none;background:rgb(139,92,246);color:rgb(255,255,255);font-weight:700;cursor:pointer`,
    btnRow,
    'Bölümleri İndir'
  );
  reverseBtn.type = 'button';
  goBtn.type = 'button';

  const statusEl = makeEl(
    'div',
    `font-size:12px;color:rgb(203,213,225);background:rgb(9,8,14);${border}border-radius:10px;padding:8px 10px`,
    card,
    links.length
      ? 'Hazır.'
      : 'Bu sayfa uygulama önizlemesidir. Gerçek roman sitesinde Chrome adres çubuğundan OBLIVION yer imini çalıştırın.'
  );

  if (!links.length) {
    goBtn.disabled = true;
    goBtn.style.opacity = '0.5';
  }

  let stopped = false;
  let running = false;

  closeBtn.onclick = () => {
    stopped = true;
    root.parentNode?.removeChild(root);
  };

  reverseBtn.onclick = () => {
    if (!running) {
      links.reverse();
      statusEl.textContent = `Ters çevrildi. İlk: ${links[0] ? links[0].t : '-'}`;
    }
  };

  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

  goBtn.onclick = async () => {
    if (running) {
      stopped = true;
      goBtn.textContent = 'Durduruluyor...';
      return;
    }
    const a = Math.max(1, Number(startInput.value) || 1);
    const b = Math.min(links.length, Math.max(a, Number(endInput.value) || links.length));
    const targets = links.slice(a - 1, b);
    if (!targets.length) return;

    running = true;
    stopped = false;
    goBtn.textContent = 'Durdur ve Kaydet';
    goBtn.style.background = 'rgb(220,38,38)';

    const out: Array<{ title: string; content: string; sourceUrl: string }> = [];
    let failed = 0;
    let skippedShort = 0;
    const parser = new DOMParser();
    const effectiveBookTitle = normWs(titleInput.value) || novelTitle;

    for (let i = 0; i < targets.length; i++) {
      if (stopped) break;
      const item = targets[i];
      statusEl.textContent = `${i + 1}/${targets.length}: ${item.t}`;
      try {
        let resp = await fetch(item.u, { credentials: 'include' });
        if (resp.status === 429) {
          await wait(3000);
          resp = await fetch(item.u, { credentials: 'include' });
        }
        if (!resp.ok) throw new Error(String(resp.status));
        const doc = parser.parseFromString(await resp.text(), 'text/html');
        const extracted = extractChapterFromDocument(doc, item.u, item.t);
        if (extracted.charCount < 100) {
          skippedShort++;
        } else {
          out.push({
            title: item.t || extracted.chapterTitle,
            content: extracted.content,
            sourceUrl: item.u
          });
        }
      } catch {
        failed++;
      }
      if (i < targets.length - 1 && !stopped) await wait(delayMs);
    }

    running = false;
    goBtn.textContent = 'Bölümleri İndir';
    goBtn.style.background = 'rgb(139,92,246)';

    if (out.length) {
      const pkg = {
        format: 'fenrir-novel-package',
        version: 2,
        title: effectiveBookTitle,
        author: location.hostname.replace(/^www\./i, ''),
        sourceUrl: location.href,
        lastScrapedChapterUrl: out[out.length - 1].sourceUrl,
        createdAt: Date.now(),
        chapters: out
      };
      const blob = new Blob([JSON.stringify(pkg)], { type: 'application/json;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = makeEl('a', '', document.body || document.documentElement);
      anchor.href = blobUrl;
      anchor.download = `${(normWs(effectiveBookTitle).toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/gi, '-').replace(/^-|-$/g, '') || 'novel').slice(0, 48)}.fenrir.json`;
      anchor.click();
      anchor.parentNode?.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      statusEl.textContent = `${out.length} bölüm indirildi${skippedShort ? ` (${skippedShort} boş/kısa atlandı)` : ''}${failed ? ` (${failed} hata)` : ''}.`;
    } else {
      statusEl.textContent = 'Geçerli bölüm metni çekilemedi.';
    }
  };
}
