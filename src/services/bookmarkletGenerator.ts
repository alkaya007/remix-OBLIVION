export interface BookmarkletOptions {
  startChapter?: number | null;
  endChapter?: number | null;
  delayMs?: number;
}

/**
 * Generates a compact, URI-encoded, Trusted-Types-safe Chrome bookmarklet
 * (zero '#', zero bare '%', zero innerHTML, wrapped in try/catch + void(0))
 * optimized for Android Chrome Omnibox / clipboard limits.
 */
export function generateNovelBookmarklet(options: BookmarkletOptions = {}): string {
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

  const lines = [
    '(function(){try{',
    'var D=document,L=location,W=window,old=D.getElementById(\'obl_bm\');',
    'if(old){old.style.display=\'flex\';return;}',
    `var PS=${startPreset},PE=${endPreset},DL=${delayMs};`,
    'var tx=function(s){return String(s||\'\').replace(/\\s+/g,\' \').trim();};',
    'var E=function(t,c,p,x){var e=D.createElement(t);if(c)e.style.cssText=c;if(x!=null)e.textContent=x;if(p)p.appendChild(e);return e;};',
    'var ct=/(^|\\s)(bölüm|bolum|chapter|ch\\.|cilt|kısım|part|episode|ep\\.)(\\s|$|\\d)|^\\d+(\\s*[:.\\-]|$)/i;',
    'var cp=/([\\/\\-_])(bolum|chapter|ch|part|ep|episode)[\\/\\-_]?\\d+/i;',
    'var ex=/\\/(tag|tags|etiket|category|genre|author|yazar|login|register|feed|rss|search|contact|privacy|about|comments|share|library|facebook|twitter|instagram|discord)\\b/i;',
    'var getL=function(){',
    'var B=new URL(L.href),S={},A=[],as=D.querySelectorAll(\'a[href]\'),i,a,h,u,cu,lt;',
    'for(i=0;i<as.length;i++){',
    'a=as[i];h=(a.getAttribute(\'href\')||\'\').trim();',
    'if(!h||h[0]===\'\\x23\'||!h.indexOf(\'javascript:\')||!h.indexOf(\'mailto:\'))continue;',
    'try{u=new URL(h,B);}catch(z){continue;}',
    'if((u.protocol!==\'http:\'&&u.protocol!==\'https:\')||u.origin!==B.origin)continue;',
    'u.hash=\'\';cu=u.href;if(cu===B.origin+B.pathname+B.search||S[cu])continue;',
    'lt=tx(a.textContent||a.getAttribute(\'title\')||\'\');',
    'if(!lt||lt.length>150||ex.test(u.pathname))continue;',
    'if(!a.closest(\'nav,footer,.menu,.sidebar,.social\')&&(ct.test(lt)||cp.test(u.pathname)||(a.closest(\'.chapter-list,.list-chapter,.chapters-list,.wp-manga-chapter,[id=chapterlist],.eplister,.chapter-item,main,article\')&&lt.length>=2))){',
    'S[cu]=1;var m=lt.match(/\\d+/)||u.pathname.match(/(\\d+)/);A.push({u:cu,t:lt,n:m?+m[0]:null});',
    '}}',
    'var ns=A.map(function(x){return x.n;}).filter(function(n){return n!==null&&!isNaN(n);});',
    'if(ns.length>=3){var ds=0;for(i=1;i<ns.length;i++)if(ns[i]<ns[i-1])ds++;if(ds>ns.length*0.65)A.reverse();}',
    'return A;};',
    'var nx=function(dc){try{var sc=dc.getElementById(\'__NEXT_DATA__\');if(!sc||!sc.textContent)return \'\';var d=JSON.parse(sc.textContent),q=[d],v=0,best=\'\';while(q.length&&v++<800){var o=q.shift();if(!o||typeof o!==\'object\')continue;if(Array.isArray(o)){if(o.length>=2&&o.every(function(x){return typeof x===\'string\';})){var j=o.map(tx).filter(Boolean).join(\'\\n\\n\');if(j.length>best.length)best=j;}for(var i=0;i<Math.min(o.length,25);i++)q.push(o[i]);}else{for(var k in o){if(!Object.prototype.hasOwnProperty.call(o,k))continue;var val=o[k],lk=k.toLowerCase();if(typeof val===\'string\'&&val.length>=160&&(lk===\'content\'||lk===\'chaptercontent\'||lk===\'body\'||lk===\'text\'||val.indexOf(\'\\n\')>=0||val.indexOf(\'p>\')>=0)){var st=val.replace(/\\x3c[^>]+>/g,\'\\n\').split(/\\n+/).map(tx).filter(Boolean).join(\'\\n\\n\');if(st.length>best.length)best=st;}else if(val&&typeof val===\'object\')q.push(val);}}}return best;}catch(z){return \'\';}};',
    'var ext=function(dc,fb){',
    'var te=dc.querySelector(\'.chapter-title,.chr-title,.entry-title,h1,h2\'),tt=tx((te&&te.textContent)||fb||dc.title||\'Bölüm\');',
    'var nTxt=nx(dc);',
    'var kl=dc.querySelectorAll(\'script,style,noscript,iframe,nav,header,footer,aside,svg,.comments,[id=comments],.comments-area,.comment-list,[class*=comment],[id*=comment],.ads,.chapter-nav,.nav-links,.navigation,.menu,.navbar,.site-footer,.cookie-banner\'),i;',
    'for(i=0;i<kl.length;i++)if(kl[i].parentNode)kl[i].parentNode.removeChild(kl[i]);',
    'var bs=dc.querySelector(\'[id=chapter-content],.chapter-content,.reading-content,[id=chr-content],.chr-c,.epcontent,.entry-content,.post-content,article,main,[id=content]\')||dc.body;',
    'var ps=bs?bs.querySelectorAll(\'p,h1,h2,h3,blockquote\'):[],bl=[],pt;',
    'for(i=0;i<ps.length;i++){pt=tx(ps[i].textContent);if(pt&&!/^(önceki|sonraki|prev|next|içindekiler|yorumlar|yorum yaz)$/i.test(pt))bl.push(pt);}',
    'var dm=bl.join(\'\\n\\n\');if((!dm||dm.length<180)&&nTxt.length>dm.length)dm=nTxt;',
    'if(!dm&&bs)dm=String(bs.innerText||bs.textContent||\'\').split(/\\n+/).map(tx).filter(Boolean).join(\'\\n\\n\');',
    'return{title:tt,content:dm||\'(Metin bulunamadı.)\'};};',
    'var nT=tx((D.querySelector(\'h1\')&&D.querySelector(\'h1\').textContent)||D.title||L.hostname);',
    'var lk=getL(),R=\'rgb(\',B=\'border:1px solid \'+R+\'56,48,88);\',FG=R+\'226,232,240)\',C=\'padding:8px;border-radius:8px;box-sizing:border-box;\';',
    'var rt=E(\'div\',\'position:fixed;inset:0;z-index:2147483647;background:rgba(9,8,14,.86);display:flex;align-items:center;justify-content:center;padding:12px;font-family:sans-serif;color:\'+FG,D.documentElement||D.body);rt.id=\'obl_bm\';',
    'var cd=E(\'div\',\'width:100%;max-width:380px;max-height:90vh;overflow-y:auto;background:\'+R+\'18,16,30);\'+B+\'border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:8px\',rt);',
    'var hd=E(\'div\',\'display:flex;justify-content:space-between;align-items:center\',cd),tb=E(\'div\',\'\',hd);',
    'E(\'div\',\'font-size:15px;font-weight:700\',tb,\'OBLIVION İndirici\');',
    'var sb=E(\'div\',\'font-size:12px;color:\'+R+\'167,139,250)\',tb,lk.length+\' bölüm bulundu\');',
    'var cl=E(\'button\',C+B+\'background:\'+R+\'29,25,48);color:\'+FG+\';min-width:36px;cursor:pointer\',hd,\'×\');cl.type=\'button\';',
    'E(\'div\',\'font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\',cd,nT);',
    'var gr=E(\'div\',\'display:grid;grid-template-columns:1fr 1fr;gap:8px\',cd);',
    'var sI=E(\'input\',C+B+\'width:100%;background:\'+R+\'9,8,14);color:\'+FG,gr),eI=E(\'input\',C+B+\'width:100%;background:\'+R+\'9,8,14);color:\'+FG,gr);',
    'var iS=Math.min(Math.max(1,PS),Math.max(1,lk.length)),iE=PE>0?Math.min(Math.max(iS,PE),Math.max(1,lk.length)):lk.length;',
    'sI.type=eI.type=\'number\';sI.value=String(iS);eI.value=String(iE);',
    'var bs=E(\'div\',\'display:flex;gap:8px\',cd),rv=E(\'button\',C+B+\'flex:1;background:\'+R+\'29,25,48);color:\'+FG+\';cursor:pointer\',bs,\'Ters Çevir\'),go=E(\'button\',C+\'flex:2;border:none;background:\'+R+\'139,92,246);color:\'+R+\'255,255,255);font-weight:700;cursor:pointer\',bs,\'İndir\');rv.type=go.type=\'button\';',
    'var st=E(\'div\',\'font-size:12px;color:\'+R+\'148,163,184)\',cd,lk.length?\'Hazır.\':\'Bölüm bulunamadı. İçindekiler sayfasında çalıştırın.\');',
    'if(!lk.length){go.disabled=true;go.style.opacity=\'0.5\';}',
    'var sp=false,rn=false;',
    'cl.onclick=function(){sp=true;if(rt.parentNode)rt.parentNode.removeChild(rt);};',
    'rv.onclick=function(){if(!rn){lk.reverse();st.textContent=\'Ters çevrildi. İlk: \'+(lk[0]?lk[0].t:\'-\');}};',
    'var wt=function(m){return new Promise(function(r){W.setTimeout(r,m);});};',
    'go.onclick=async function(){',
    'if(rn){sp=true;go.textContent=\'Durduruluyor...\';return;}',
    'var a=Math.max(1,+sI.value||1),b=Math.min(lk.length,Math.max(a,+eI.value||lk.length)),tg=lk.slice(a-1,b);if(!tg.length)return;',
    'rn=true;sp=false;go.textContent=\'Durdur ve Kaydet\';go.style.background=R+\'220,38,38)\';',
    'var out=[],fl=0,dp=new DOMParser();',
    'for(var i=0;i<tg.length;i++){if(sp)break;var it=tg[i];st.textContent=(i+1)+\'/\'+tg.length+\': \'+it.t;try{var rp=await fetch(it.u,{credentials:\'include\'});if(rp.status===429){await wt(3000);rp=await fetch(it.u,{credentials:\'include\'});}if(!rp.ok)throw 0;var dc=dp.parseFromString(await rp.text(),\'text/html\'),xc=ext(dc,it.t);out.push({title:it.t||xc.title,content:xc.content,sourceUrl:it.u});}catch(z){fl++;}if(i<tg.length-1&&!sp)await wt(DL);}',
    'rn=false;go.textContent=\'İndir\';go.style.background=R+\'139,92,246)\';',
    'if(out.length){var pk={format:\'fenrir-novel-package\',version:1,title:nT,author:L.hostname,sourceUrl:L.href,lastScrapedChapterUrl:out[out.length-1].sourceUrl,createdAt:Date.now(),chapters:out},bl=new Blob([JSON.stringify(pk)],{type:\'application/json;charset=utf-8\'}),an=E(\'a\',\'\',D.body||D.documentElement);an.href=URL.createObjectURL(bl);an.download=(tx(nT).toLowerCase().replace(/[^a-z0-9]+/g,\'-\')||\'novel\').slice(0,48)+\'.fenrir.json\';an.click();if(an.parentNode)an.parentNode.removeChild(an);st.textContent=out.length+\' bölüm indirildi\'+(fl?\' (\'+fl+\' hata)\':\'\')+\'.\';}else st.textContent=\'Bölüm çekilemedi.\';};',
    '}catch(e){try{window.alert(\'OBLIVION Hata: \'+(e&&e.message||e));}catch(z){}}',
    '})();void(0);'
  ];

  const rawBody = lines.join('');
  // Encode spaces, control/URL-sensitive chars while preserving JS syntax tokens ({, }, [, ], \, |)
  // so Android Chrome clipboard / bookmark URL inputs stay compact and never truncate.
  const uriEncoded = rawBody
    .replace(/%/g, '%25')
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/ /g, '%20')
    .replace(/"/g, '%22')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');

  return `javascript:${uriEncoded}`;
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
