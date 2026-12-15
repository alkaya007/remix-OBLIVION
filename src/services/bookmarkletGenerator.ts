export interface BookmarkletOptions {
  startChapter?: number | null;
  endChapter?: number | null;
  delayMs?: number;
}

const EXACT_BOOKMARKLET_CODE =
  'javascript:(async()=>{const b=location.origin+location.pathname.replace(/\\/$/,"")+"/";const s=parseInt(prompt("Başlangıç bölümü:","1")||"0");const e=parseInt(prompt("Bitiş bölümü:","250")||"0");if(!s||!e)return;const d=document.createElement("div");d.style="position:fixed;top:10px;left:10px;right:10px;z-index:999999;background:#111;color:#0f0;padding:15px;border-radius:12px;font-family:sans-serif;font-size:14px;box-shadow:0 4px 20px #000";document.body.appendChild(d);let out="";for(let i=s;i<=e;i++){d.innerText=`İndiriliyor: ${i} / ${e}`;try{const r=await fetch(b+i);const h=await r.text();const doc=new DOMParser().parseFromString(h,"text/html");const ps=[...doc.querySelectorAll("p")].map(p=>p.innerText.trim()).filter(t=>t.length>20&&!t.includes("Yorum yapmak için")&&!t.includes("Hakaret/taciz"));const title=(doc.querySelector("h1")?.innerText||`Bölüm ${i}`).trim();out+=`\\n\\n=== ${title} ===\\n\\n`+ps.join("\\n\\n");}catch(err){out+=`\\n\\n=== Bölüm ${i} (Hata) ===\\n\\n`;}await new Promise(r=>setTimeout(r,350));}const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([out],{type:"text/plain;charset=utf-8"}));const slug=location.pathname.split("/").filter(Boolean).pop()||"Novel";a.download=`${slug}_${s}-${e}.txt`;a.click();d.innerText="Tamamlandı! Dosya indirildi.";})();';

/**
 * Generates the single-line Chrome bookmarklet code.
 */
export function generateNovelBookmarklet(_options: BookmarkletOptions = {}): string {
  return EXACT_BOOKMARKLET_CODE;
}

interface DiscoveredBookmarkletLink {
  u: string;
  t: string;
  n: number | null;
}

/**
 * Opens the OBLIVION İndirici overlay directly in the current document without relying
 * on `javascript:` link navigation (which can be blocked in PWAs, iframes, and mobile WebViews).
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

  const tx = (s: string | null | undefined) => String(s || '').replace(/\s+/g, ' ').trim();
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
      const linkText = tx(a.textContent || a.getAttribute('title') || '');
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

  const extractNextDataText = (doc: Document): string => {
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
            const joined = cur.map(tx).filter(Boolean).join('\n\n');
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
                .replace(/<[^>]+>/g, '\n')
                .split(/\n+/)
                .map(tx)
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
  };

  const extractChapter = (doc: Document, fallbackTitle: string) => {
    const titleEl = doc.querySelector('.chapter-title,.chr-title,.entry-title,h1,h2');
    const title = tx((titleEl && titleEl.textContent) || fallbackTitle || doc.title || 'Bölüm');
    const nextText = extractNextDataText(doc);
    const junk = doc.querySelectorAll(
      'script,style,noscript,iframe,nav,header,footer,aside,svg,.comments,[id="comments"],.comments-area,.comment-list,[class*="comment"],[id*="comment"],.ads,.chapter-nav,.nav-links,.navigation,.menu,.navbar,.site-footer,.cookie-banner'
    );
    for (let i = 0; i < junk.length; i++) {
      junk[i].parentNode?.removeChild(junk[i]);
    }
    const bodyEl =
      doc.querySelector(
        '[id="chapter-content"],.chapter-content,.reading-content,[id="chr-content"],.chr-c,.epcontent,.entry-content,.post-content,article,main,[id="content"]'
      ) || doc.body;
    const nodes = bodyEl ? bodyEl.querySelectorAll('p,h1,h2,h3,blockquote') : [];
    const blocks: string[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const pt = tx(nodes[i].textContent);
      if (pt && !/^(önceki|sonraki|prev|next|içindekiler|yorumlar|yorum yaz)$/i.test(pt)) {
        blocks.push(pt);
      }
    }
    let contentText = blocks.join('\n\n');
    if ((!contentText || contentText.length < 180) && nextText.length > contentText.length) {
      contentText = nextText;
    }
    if (!contentText && bodyEl) {
      contentText = String((bodyEl as HTMLElement).innerText || bodyEl.textContent || '')
        .split(/\n+/)
        .map(tx)
        .filter(Boolean)
        .join('\n\n');
    }
    return { title, content: contentText || '(Metin bulunamadı.)' };
  };

  const novelTitle = tx(
    (document.querySelector('h1') && document.querySelector('h1')?.textContent) ||
      document.title ||
      location.hostname
  );
  const links = discoverLinks();

  const border = 'border:1px solid rgb(56,48,88);';
  const fg = 'rgb(226,232,240)';
  const ctrl = 'padding:8px;border-radius:8px;box-sizing:border-box;';

  const root = makeEl(
    'div',
    `position:fixed;inset:0;z-index:2147483647;background:rgba(9,8,14,.86);display:flex;align-items:center;justify-content:center;padding:12px;font-family:sans-serif;color:${fg}`,
    document.documentElement || document.body
  );
  root.id = 'obl_bm';

  const card = makeEl(
    'div',
    `width:100%;max-width:380px;max-height:90vh;overflow-y:auto;background:rgb(18,16,30);${border}border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:8px`,
    root
  );

  const header = makeEl('div', 'display:flex;justify-content:space-between;align-items:center', card);
  const titleBox = makeEl('div', '', header);
  makeEl('div', 'font-size:15px;font-weight:700', titleBox, 'OBLIVION İndirici');
  makeEl('div', 'font-size:12px;color:rgb(167,139,250)', titleBox, `${links.length} bölüm bulundu`);

  const closeBtn = makeEl(
    'button',
    `${ctrl}${border}background:rgb(29,25,48);color:${fg};min-width:36px;cursor:pointer`,
    header,
    '×'
  );
  closeBtn.type = 'button';

  makeEl(
    'div',
    'font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap',
    card,
    novelTitle
  );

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
    'İndir'
  );
  reverseBtn.type = 'button';
  goBtn.type = 'button';

  const statusEl = makeEl(
    'div',
    'font-size:12px;color:rgb(148,163,184)',
    card,
    links.length ? 'Hazır.' : 'Bölüm bulunamadı. İçindekiler sayfasında çalıştırın.'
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
    const parser = new DOMParser();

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
        const extracted = extractChapter(doc, item.t);
        out.push({ title: item.t || extracted.title, content: extracted.content, sourceUrl: item.u });
      } catch {
        failed++;
      }
      if (i < targets.length - 1 && !stopped) await wait(delayMs);
    }

    running = false;
    goBtn.textContent = 'İndir';
    goBtn.style.background = 'rgb(139,92,246)';

    if (out.length) {
      const pkg = {
        format: 'fenrir-novel-package',
        version: 1,
        title: novelTitle,
        author: location.hostname,
        sourceUrl: location.href,
        lastScrapedChapterUrl: out[out.length - 1].sourceUrl,
        createdAt: Date.now(),
        chapters: out
      };
      const blob = new Blob([JSON.stringify(pkg)], { type: 'application/json;charset=utf-8' });
      const anchor = makeEl('a', '', document.body || document.documentElement);
      anchor.href = URL.createObjectURL(blob);
      anchor.download = `${(tx(novelTitle).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'novel').slice(0, 48)}.fenrir.json`;
      anchor.click();
      anchor.parentNode?.removeChild(anchor);
      statusEl.textContent = `${out.length} bölüm indirildi${failed ? ` (${failed} hata)` : ''}.`;
    } else {
      statusEl.textContent = 'Bölüm çekilemedi.';
    }
  };
}
