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

function toValidXhtmlFragment(html: string): string {
  // Ensure self-closing tags like <br> or <hr> are valid XHTML
  return html
    .replace(/<br\s*\/?>/gi, '<br />')
    .replace(/<hr\s*\/?>/gi, '<hr />');
}

function parseCoverDataUrl(
  dataUrl: string
): { mimeType: string; ext: string; base64: string } | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  let ext = 'jpg';
  if (mimeType.includes('png')) ext = 'png';
  else if (mimeType.includes('webp')) ext = 'webp';
  else if (mimeType.includes('gif')) ext = 'gif';
  return { mimeType, ext, base64: match[2] };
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
    const parsedCover = parseCoverDataUrl(options.coverDataUrl);
    if (parsedCover) {
      const coverFilename = `images/cover.${parsedCover.ext}`;
      zip.file(`OEBPS/${coverFilename}`, parsedCover.base64, { base64: true });
      manifestItems.push(
        `<item id="cover-image" href="${coverFilename}" media-type="${parsedCover.mimeType}" properties="cover-image"/>`
      );
      coverMetaTag = '<meta name="cover" content="cover-image"/>';
    }
  }

  options.chapters.forEach((ch, idx) => {
    const num = idx + 1;
    const padded = String(num).padStart(4, '0');
    const filename = `chapter_${padded}.xhtml`;
    const itemId = `chap_${padded}`;
    const chTitle = escapeXml(ch.title.trim() || `Bölüm ${num}`);
    const bodyContent = toValidXhtmlFragment(ch.contentHtml);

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
