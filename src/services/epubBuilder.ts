import JSZip from 'jszip';

export interface EpubInputChapter {
  title: string;
  contentHtml: string;
}

export interface BuildEpubOptions {
  title: string;
  author: string;
  coverDataUrl?: string | null;
  chapters: EpubInputChapter[];
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface ParsedRasterImage {
  mimeType: string;
  ext: string;
  base64: string;
}

function parseRasterImageDataUrl(dataUrl: string): ParsedRasterImage | null {
  const trimmed = String(dataUrl || '').trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;

  const rawMime = match[1].toLowerCase();
  // Explicitly reject SVG data URLs for security
  if (rawMime.includes('svg')) return null;

  let mimeType = rawMime;
  let ext: string;
  if (rawMime === 'image/jpeg' || rawMime === 'image/jpg') {
    mimeType = 'image/jpeg';
    ext = 'jpg';
  } else if (rawMime === 'image/png') {
    ext = 'png';
  } else if (rawMime === 'image/webp') {
    ext = 'webp';
  } else if (rawMime === 'image/gif') {
    ext = 'gif';
  } else if (rawMime === 'image/avif') {
    ext = 'avif';
  } else {
    return null;
  }

  const cleanBase64 = match[2].replace(/\s+/g, '');
  if (!cleanBase64) return null;
  return { mimeType, ext, base64: cleanBase64 };
}

const FALLBACK_HTML_ENTITIES: Record<string, string> = {
  nbsp: '&#160;',
  mdash: '&#8212;',
  ndash: '&#8211;',
  hellip: '&#8230;',
  lsquo: '&#8216;',
  rsquo: '&#8217;',
  ldquo: '&#8220;',
  rdquo: '&#8221;',
  laquo: '&#171;',
  raquo: '&#187;',
  bull: '&#8226;',
  middot: '&#183;',
  copy: '&#169;',
  reg: '&#174;',
  trade: '&#8482;',
  times: '&#215;',
  divide: '&#247;',
  plusmn: '&#177;',
  deg: '&#176;',
  sect: '&#167;',
  para: '&#182;',
  euro: '&#8364;',
  pound: '&#163;',
  yen: '&#165;',
  cent: '&#162;',
  shy: '&#173;',
  ensp: '&#8194;',
  emsp: '&#8195;',
  thinsp: '&#8201;',
  zwnj: '&#8204;',
  zwj: '&#8205;'
};

const XML_CORE_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

function normalizeXmlEntitiesFallback(raw: string): string {
  return raw.replace(
    /&([a-zA-Z][a-zA-Z0-9]+|#\d+|#x[0-9a-fA-F]+);|&(?!([a-zA-Z][a-zA-Z0-9]+|#\d+|#x[0-9a-fA-F]+);)/g,
    (match, entity?: string) => {
      if (!entity) return '&amp;';
      if (entity.startsWith('#')) return match;
      if (XML_CORE_ENTITIES.has(entity)) return match;
      const mapped = FALLBACK_HTML_ENTITIES[entity.toLowerCase()];
      return mapped || '';
    }
  );
}

const VOID_HTML_TAGS =
  'area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr';

function toValidXhtmlFallback(
  html: string,
  registerImage: (dataUrl: string) => string | null
): string {
  // Rewrite or drop inline data:image/* <img src="..."> attributes
  let out = html.replace(
    /<img\b([^>]*?)\bsrc\s*=\s*(["'])(data:[^"']+)\2([^>]*)\/?\s*>/gi,
    (_full, before: string, quote: string, dataUrl: string, after: string) => {
      const href = registerImage(dataUrl);
      if (!href) return '';
      return `<img${before}src=${quote}${escapeXml(href)}${quote}${after} />`;
    }
  );

  // Strip unsafe tags in fallback path
  out = out
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '');

  // Self-close HTML void elements for strict XML validity
  out = out.replace(
    new RegExp(`<(${VOID_HTML_TAGS})\\b([^>]*?)\\s*\\/?>`, 'gi'),
    (_m, tag: string, attrs: string) => {
      const cleanAttrs = attrs.replace(/\/\s*$/, '').trim();
      return cleanAttrs ? `<${tag.toLowerCase()} ${cleanAttrs} />` : `<${tag.toLowerCase()} />`;
    }
  );

  return normalizeXmlEntitiesFallback(out);
}

function toValidXhtmlFragment(
  html: string,
  registerImage: (dataUrl: string) => string | null
): string {
  const input = String(html || '');
  if (!input.trim()) return '<p></p>';

  if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(input, 'text/html');
      const body = doc.body;
      if (body) {
        // Strip potentially unsafe/non-EPUB elements
        body
          .querySelectorAll('script, iframe, object, embed, form, svg')
          .forEach((el) => el.remove());

        // Bundle raster data:image/* assets into OEBPS/images/ and reject SVG data URLs
        body.querySelectorAll('img').forEach((img) => {
          const src = (img.getAttribute('src') || '').trim();
          if (/^data:/i.test(src)) {
            const href = registerImage(src);
            if (href) {
              img.setAttribute('src', href);
            } else {
              img.remove();
            }
          }
        });

        // Remove inline event handler attributes if any
        body.querySelectorAll('*').forEach((el) => {
          for (const attr of Array.from(el.attributes)) {
            if (/^on/i.test(attr.name)) {
              el.removeAttribute(attr.name);
            }
          }
        });

        const serializer = new XMLSerializer();
        const parts: string[] = [];
        for (const child of Array.from(body.childNodes)) {
          let serialized = serializer.serializeToString(child);
          // Clean redundant top-level XHTML namespace declarations added by XMLSerializer
          if (child.nodeType === 1) {
            serialized = serialized.replace(
              /^(<[a-zA-Z0-9:-]+)\s+xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/,
              '$1'
            );
          }
          parts.push(serialized);
        }
        const joined = parts.join('').trim();
        return joined || '<p></p>';
      }
    } catch {
      // Fall through to deterministic non-DOM XHTML sanitizer
    }
  }

  return toValidXhtmlFallback(input, registerImage);
}

export async function buildEpubBlob(options: BuildEpubOptions): Promise<Blob> {
  const zip = new JSZip();
  const bookUuid = `urn:uuid:${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;
  const safeTitle = escapeXml(options.title.trim() || 'Adsız Kitap');
  const safeAuthor = escapeXml(options.author.trim() || 'Bilinmeyen Yazar');

  // 1. mimetype MUST be first and stored uncompressed per EPUB spec
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  // 2. META-INF/container.xml
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  // 3. Shared stylesheet
  zip.file(
    'OEBPS/styles.css',
    `body { font-family: Georgia, serif; line-height: 1.7; margin: 1.2em; color: #1c1c1e; }
h1, h2, h3 { line-height: 1.3; margin-top: 1.2em; margin-bottom: 0.6em; }
p { margin: 0 0 1em 0; text-indent: 1.2em; }
img { max-width: 100%; height: auto; display: block; margin: 1em auto; }
blockquote { margin: 1em 0; padding-left: 1em; border-left: 2px solid #999; font-style: italic; }`
  );

  const manifestItems: string[] = [
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="styles.css" media-type="text/css"/>'
  ];
  const spineItems: string[] = [];
  const navLinks: string[] = [];
  const ncxNavPoints: string[] = [];

  let coverMetaTag = '';
  if (options.coverDataUrl) {
    const parsedCover = parseRasterImageDataUrl(options.coverDataUrl);
    if (parsedCover) {
      const coverFilename = `images/cover.${parsedCover.ext}`;
      zip.file(`OEBPS/${coverFilename}`, parsedCover.base64, { base64: true });
      manifestItems.push(
        `<item id="cover-image" href="${coverFilename}" media-type="${parsedCover.mimeType}" properties="cover-image"/>`
      );
      coverMetaTag = '<meta name="cover" content="cover-image"/>';
    }
  }

  // Deduplicated raster chapter image registry -> OEBPS/images/img_XXXX.<ext>
  const bundledImagesByDataUrl = new Map<string, string>();
  let chapterImgSeq = 0;

  const registerChapterImage = (dataUrl: string): string | null => {
    const parsed = parseRasterImageDataUrl(dataUrl);
    if (!parsed) return null;

    const dedupeKey = `${parsed.mimeType}:${parsed.base64}`;
    const existingHref = bundledImagesByDataUrl.get(dedupeKey);
    if (existingHref) return existingHref;

    chapterImgSeq += 1;
    const paddedImg = String(chapterImgSeq).padStart(4, '0');
    const itemId = `img_${paddedImg}`;
    const href = `images/${itemId}.${parsed.ext}`;

    zip.file(`OEBPS/${href}`, parsed.base64, { base64: true });
    manifestItems.push(
      `<item id="${itemId}" href="${href}" media-type="${parsed.mimeType}"/>`
    );
    bundledImagesByDataUrl.set(dedupeKey, href);
    return href;
  };

  options.chapters.forEach((ch, idx) => {
    const num = idx + 1;
    const padded = String(num).padStart(4, '0');
    const filename = `chapter_${padded}.xhtml`;
    const itemId = `chap_${padded}`;
    const chTitle = escapeXml(ch.title.trim() || `Bölüm ${num}`);
    const bodyContent = toValidXhtmlFragment(ch.contentHtml, registerChapterImage);

    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr" lang="tr">
<head>
  <meta charset="UTF-8"/>
  <title>${chTitle}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <h1>${chTitle}</h1>
  ${bodyContent}
</body>
</html>`;

    zip.file(`OEBPS/${filename}`, xhtml);
    manifestItems.push(
      `<item id="${itemId}" href="${filename}" media-type="application/xhtml+xml"/>`
    );
    spineItems.push(`<itemref idref="${itemId}"/>`);
    navLinks.push(`      <li><a href="${filename}">${chTitle}</a></li>`);
    ncxNavPoints.push(`    <navPoint id="navPoint-${num}" playOrder="${num}">
      <navLabel><text>${chTitle}</text></navLabel>
      <content src="${filename}"/>
    </navPoint>`);
  });

  // 4. nav.xhtml (EPUB 3)
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="tr" lang="tr">
<head>
  <meta charset="UTF-8"/>
  <title>${safeTitle} - İçindekiler</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>İçindekiler</h1>
    <ol>
${navLinks.join('\n')}
    </ol>
  </nav>
</body>
</html>`
  );

  // 5. toc.ncx (EPUB 2 fallback)
  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${bookUuid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${safeTitle}</text></docTitle>
  <navMap>
${ncxNavPoints.join('\n')}
  </navMap>
</ncx>`
  );

  // 6. content.opf
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">${bookUuid}</dc:identifier>
    <dc:title>${safeTitle}</dc:title>
    <dc:creator>${safeAuthor}</dc:creator>
    <dc:publisher>OBLIVION</dc:publisher>
    <dc:language>tr</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
    <meta name="generator" content="OBLIVION"/>
    ${coverMetaTag}
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join('\n    ')}
  </spine>
</package>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
}

export function sanitizeEpubFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '_');
  return `${cleaned || 'novel'}.epub`;
}

export function triggerEpubDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
