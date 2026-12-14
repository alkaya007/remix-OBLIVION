import JSZip from 'jszip';
import type { EmbeddedImageAsset, ParsedBookResult } from '../../types';
import { sanitizeChapterHtml } from '../../utils/htmlSanitizer';

const MAX_EPUB_FILE_BYTES = 100 * 1024 * 1024; // 100 MB
const MAX_CHAPTER_RAW_CHARS = 4 * 1024 * 1024; // 4 MB per chapter text safety cap
const MAX_SINGLE_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB per embedded image

const HARMLESS_FONT_OBFUSCATION_ALGORITHMS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#rc'
]);

interface ManifestItem {
  href: string;
  mediaType: string;
  properties: string;
}

function getElementsByLocalName(root: Document | Element | null, localName: string): Element[] {
  if (!root || !root.getElementsByTagName) return [];
  const all = root.getElementsByTagName('*');
  const target = localName.toLowerCase();
  const matches: Element[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const elLocal = (el.localName || el.tagName.split(':').pop() || '').toLowerCase();
    if (elLocal === target) {
      matches.push(el);
    }
  }
  return matches;
}

function getFirstByLocalName(root: Document | Element | null, localName: string): Element | null {
  const list = getElementsByLocalName(root, localName);
  return list.length > 0 ? list[0] : null;
}

function findZipFile(zip: JSZip, rawPath: string): JSZip.JSZipObject | null {
  if (!rawPath) return null;
  const cleanPath = rawPath.split('#')[0].split('?')[0].replace(/^\/+/, '');
  let file = zip.file(cleanPath);
  if (file) return file;

  try {
    const decoded = decodeURIComponent(cleanPath);
    file = zip.file(decoded);
    if (file) return file;
  } catch {
    // Ignore invalid URI sequences
  }

  const lowerTarget = cleanPath.toLowerCase();
  const matchedName = Object.keys(zip.files).find((name) => name.toLowerCase() === lowerTarget);
  return matchedName ? zip.file(matchedName) : null;
}

function getDirectory(filePath: string): string {
  const clean = filePath.split('#')[0].split('?')[0];
  const parts = clean.split('/');
  parts.pop();
  return parts.length ? parts.join('/') + '/' : '';
}

function resolvePath(baseDir: string, relativePath: string): string {
  const cleanRelative = relativePath.split('#')[0].split('?')[0];
  if (!baseDir) return cleanRelative.replace(/^\/+/, '');
  const stack = baseDir.split('/').filter((p) => p.length > 0);
  const parts = cleanRelative.split('/');

  for (const part of parts) {
    if (part === '.' || part === '') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function getMimeType(path: string): string {
  const cleanPath = path.split('#')[0].split('?')[0];
  const ext = cleanPath.split('.').pop()?.toLowerCase() || '';
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'avif':
      return 'image/avif';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'image/jpeg';
  }
}

function isSvgPathOrMime(path: string, mime?: string): boolean {
  const clean = path.split('#')[0].split('?')[0].toLowerCase();
  return clean.endsWith('.svg') || Boolean(mime && mime.toLowerCase().includes('svg'));
}

function parseChapterDocument(domParser: DOMParser, chapterText: string, mediaType: string): Document {
  const isXhtml =
    (mediaType && mediaType.includes('xhtml')) || chapterText.trimStart().startsWith('<?xml');
  if (isXhtml) {
    const xmlDoc = domParser.parseFromString(chapterText, 'application/xhtml+xml');
    if (!xmlDoc.querySelector('parsererror')) {
      return xmlDoc;
    }
  }
  return domParser.parseFromString(chapterText, 'text/html');
}

async function detectEpubEncryption(
  zip: JSZip,
  domParser: DOMParser
): Promise<{ hasDrm: boolean; warningMessage: string | null }> {
  const licenseFile = findZipFile(zip, 'META-INF/license.lcpl');
  const rightsFile = findZipFile(zip, 'META-INF/rights.xml');
  const encryptionFile = findZipFile(zip, 'META-INF/encryption.xml');

  if (!encryptionFile && !licenseFile && !rightsFile) {
    return { hasDrm: false, warningMessage: null };
  }

  if (licenseFile || rightsFile) {
    return {
      hasDrm: true,
      warningMessage:
        'Bu EPUB dosyası DRM koruması (META-INF/encryption.xml veya lisans dosyası) içeriyor.'
    };
  }

  try {
    const encXml = await encryptionFile!.async('text');
    const encDoc = domParser.parseFromString(encXml, 'text/xml');
    const encryptedDataNodes = getElementsByLocalName(encDoc, 'EncryptedData');
    if (encryptedDataNodes.length === 0) {
      return {
        hasDrm: true,
        warningMessage:
          'Bu EPUB dosyasında şifreleme bildirimi (META-INF/encryption.xml) tespit edildi.'
      };
    }

    let hasNonFontEncryption = false;
    for (const node of encryptedDataNodes) {
      const methodEl = getFirstByLocalName(node, 'EncryptionMethod');
      const algo = (methodEl?.getAttribute('Algorithm') || '').trim().toLowerCase();
      const cipherRefEl = getFirstByLocalName(node, 'CipherReference');
      const uri = (cipherRefEl?.getAttribute('URI') || '').trim().toLowerCase();
      const isFontFile = /\.(ttf|otf|woff2?|eot)$/i.test(uri);

      if (!HARMLESS_FONT_OBFUSCATION_ALGORITHMS.has(algo) || !isFontFile) {
        hasNonFontEncryption = true;
        break;
      }
    }

    if (hasNonFontEncryption) {
      return {
        hasDrm: true,
        warningMessage:
          'Bu EPUB dosyası DRM koruması (META-INF/encryption.xml) içerdiği için şifreli bölümler okunamayabilir.'
      };
    }

    return { hasDrm: false, warningMessage: null };
  } catch {
    return {
      hasDrm: true,
      warningMessage:
        'Bu EPUB dosyasındaki şifreleme bildirimi (META-INF/encryption.xml) doğrulanamadı.'
    };
  }
}

async function extractCoverBlob(
  zip: JSZip,
  opfDoc: Document,
  manifest: Record<string, ManifestItem>,
  opfDir: string
): Promise<Blob | null> {
  let coverHref: string | null = null;
  const metas = getElementsByLocalName(opfDoc, 'meta');

  for (const meta of metas) {
    if ((meta.getAttribute('name') || '').toLowerCase() === 'cover') {
      const coverId = meta.getAttribute('content');
      if (coverId && manifest[coverId]) {
        coverHref = manifest[coverId].href;
        break;
      } else if (coverId && /\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(coverId)) {
        coverHref = coverId;
        break;
      }
    }
  }

  if (!coverHref) {
    for (const id in manifest) {
      if (manifest[id].properties.split(/\s+/).includes('cover-image')) {
        coverHref = manifest[id].href;
        break;
      }
    }
  }

  if (!coverHref) {
    for (const id in manifest) {
      if (
        manifest[id].mediaType &&
        manifest[id].mediaType.startsWith('image/') &&
        !isSvgPathOrMime(manifest[id].href, manifest[id].mediaType) &&
        (id.toLowerCase().includes('cover') || manifest[id].href.toLowerCase().includes('cover'))
      ) {
        coverHref = manifest[id].href;
        break;
      }
    }
  }

  if (coverHref && !isSvgPathOrMime(coverHref)) {
    const fullCoverPath = resolvePath(opfDir, coverHref);
    const coverFile = findZipFile(zip, fullCoverPath);
    if (coverFile) {
      const mime = getMimeType(coverHref);
      const bytes = await coverFile.async('uint8array');
      if (bytes.byteLength > 0 && bytes.byteLength <= MAX_SINGLE_IMAGE_BYTES) {
        return new Blob([bytes.slice().buffer], { type: mime });
      }
    }
  }

  return null;
}

export async function parseEpubFile(file: File): Promise<ParsedBookResult> {
  if (!file || file.size <= 0) {
    throw new Error('Seçilen EPUB dosyası boş.');
  }
  if (file.size > MAX_EPUB_FILE_BYTES) {
    throw new Error('EPUB dosyası izin verilen maksimum boyutu (100 MB) aşıyor.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('EPUB arşivi bozuk veya okunabilir bir ZIP dosyası değil.');
  }

  const bookId = 'book_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const domParser = new DOMParser();

  const drmStatus = await detectEpubEncryption(zip, domParser);

  const containerFile = findZipFile(zip, 'META-INF/container.xml');
  if (!containerFile) {
    if (drmStatus.hasDrm) {
      throw new Error('Bu EPUB dosyası DRM koruması (META-INF/encryption.xml) içerdiği için açılamıyor.');
    }
    throw new Error('Geçersiz EPUB: META-INF/container.xml bulunamadı.');
  }

  const containerXmlText = await containerFile.async('text');
  const containerDoc = domParser.parseFromString(containerXmlText, 'text/xml');
  const rootfile = getFirstByLocalName(containerDoc, 'rootfile');
  if (!rootfile) {
    throw new Error('Geçersiz EPUB: rootfile bulunamadı.');
  }

  const opfPath = rootfile.getAttribute('full-path');
  if (!opfPath) {
    throw new Error('Geçersiz EPUB: OPF yolu (full-path) bulunamadı.');
  }
  const opfDir = getDirectory(opfPath);

  const opfFile = findZipFile(zip, opfPath);
  if (!opfFile) {
    throw new Error(`OPF dosyası bulunamadı: ${opfPath}`);
  }

  const opfXmlText = await opfFile.async('text');
  const opfDoc = domParser.parseFromString(opfXmlText, 'text/xml');

  const titleEl = getFirstByLocalName(opfDoc, 'title');
  const authorEl = getFirstByLocalName(opfDoc, 'creator');
  const fileName = file.name.replace(/\.[^/.]+$/, '');
  const title = titleEl?.textContent?.trim() || fileName;
  const author = authorEl?.textContent?.trim() || 'Bilinmeyen Yazar';

  const manifest: Record<string, ManifestItem> = {};
  const manifestEl = getFirstByLocalName(opfDoc, 'manifest');
  const items = getElementsByLocalName(manifestEl || opfDoc, 'item');
  items.forEach((item) => {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    const mediaType = item.getAttribute('media-type') || '';
    const properties = item.getAttribute('properties') || '';
    if (id && href) {
      manifest[id] = { href, mediaType, properties };
    }
  });

  let coverBlob: Blob | null = null;
  try {
    coverBlob = await extractCoverBlob(zip, opfDoc, manifest, opfDir);
  } catch (e) {
    console.warn('Kapak görseli ayrıştırılamadı:', e);
  }

  const embeddedImages: EmbeddedImageAsset[] = [];
  const pathToImageId = new Map<string, string>();
  let imageCounter = 0;

  const spineEl = getFirstByLocalName(opfDoc, 'spine');
  const spineItems = getElementsByLocalName(spineEl || opfDoc, 'itemref');
  const chapters: Array<{ index: number; title: string; content: string }> = [];
  let chapterIndex = 0;
  let corruptedSkipped = 0;

  for (const itemRef of spineItems) {
    try {
      const idref = itemRef.getAttribute('idref');
      if (!idref) continue;
      const manifestItem = manifest[idref];
      if (!manifestItem) continue;

      if (manifestItem.mediaType && manifestItem.mediaType.startsWith('image/')) {
        continue;
      }

      const chapterPath = resolvePath(opfDir, manifestItem.href);
      const chapterZipFile = findZipFile(zip, chapterPath);
      if (!chapterZipFile) continue;

      const chapterText = await chapterZipFile.async('text');
      if (!chapterText || chapterText.length > MAX_CHAPTER_RAW_CHARS) {
        corruptedSkipped++;
        continue;
      }

      const chapterDoc = parseChapterDocument(domParser, chapterText, manifestItem.mediaType);

      let chapterTitle = '';
      const heading = chapterDoc.querySelector('h1, h2, h3');
      const docTitle = chapterDoc.querySelector('title');
      if (
        heading?.textContent &&
        heading.textContent.trim().length > 0 &&
        heading.textContent.trim().length < 120
      ) {
        chapterTitle = heading.textContent.trim();
      } else if (
        docTitle?.textContent &&
        docTitle.textContent.trim().length > 0 &&
        docTitle.textContent.trim().length < 120 &&
        docTitle.textContent.trim().toLowerCase() !== title.toLowerCase()
      ) {
        chapterTitle = docTitle.textContent.trim();
      } else {
        chapterTitle = `Bölüm ${chapterIndex + 1}`;
      }

      const chapterDir = getDirectory(chapterPath);
      const imgs = Array.from(chapterDoc.querySelectorAll('img, image'));
      for (const img of imgs) {
        const srcAttr =
          img.getAttribute('src') || img.getAttribute('href') || img.getAttribute('xlink:href');

        if (
          srcAttr &&
          !srcAttr.startsWith('data:') &&
          !srcAttr.startsWith('http:') &&
          !srcAttr.startsWith('https:') &&
          !srcAttr.startsWith('oblivion-img://')
        ) {
          if (isSvgPathOrMime(srcAttr)) {
            continue;
          }
          const imgFullPath = resolvePath(chapterDir, srcAttr);
          let assetId = pathToImageId.get(imgFullPath);

          if (!assetId) {
            const imgFile = findZipFile(zip, imgFullPath);
            if (imgFile) {
              try {
                const mime = getMimeType(srcAttr);
                const bytes = await imgFile.async('uint8array');
                if (bytes.byteLength > 0 && bytes.byteLength <= MAX_SINGLE_IMAGE_BYTES) {
                  const blob = new Blob([bytes.slice().buffer], { type: mime });
                  assetId = `${bookId}_epub_${imageCounter++}`;
                  pathToImageId.set(imgFullPath, assetId);
                  embeddedImages.push({
                    id: assetId,
                    blob,
                    mimeType: mime
                  });
                }
              } catch (err) {
                console.warn('Görsel dönüştürülemedi:', imgFullPath, err);
              }
            }
          }

          if (assetId) {
            const refUri = `oblivion-img://${assetId}`;
            if (img.tagName.toLowerCase() === 'image') {
              // Convert SVG <image> wrappers into safe <img> before DOMPurify strips <svg>
              const replacementImg = chapterDoc.createElement('img');
              replacementImg.setAttribute('src', refUri);
              replacementImg.setAttribute('alt', img.getAttribute('alt') || '');
              const svgParent = img.closest('svg');
              if (svgParent && svgParent.parentNode) {
                svgParent.parentNode.replaceChild(replacementImg, svgParent);
              } else if (img.parentNode) {
                img.parentNode.replaceChild(replacementImg, img);
              }
            } else {
              img.setAttribute('src', refUri);
            }
          }
        }
      }

      const body = chapterDoc.body || chapterDoc.documentElement;
      if (!body) continue;

      const sanitizedHtml = sanitizeChapterHtml(body.innerHTML, {
        allowInternalImageRefs: true,
        allowLocalBlobUrls: false
      });

      const verifyDoc = domParser.parseFromString(sanitizedHtml, 'text/html');
      const hasText = (verifyDoc.body.textContent || '').trim().length > 0;
      const hasMedia = Boolean(verifyDoc.body.querySelector('img'));

      if (sanitizedHtml.length > 0 && (hasText || hasMedia)) {
        chapters.push({
          index: chapterIndex++,
          title: chapterTitle,
          content: sanitizedHtml
        });
      }
    } catch (chapterErr) {
      corruptedSkipped++;
      console.warn('EPUB bölümü ayrıştırılamadığı için atlandı:', chapterErr);
    }
  }

  if (chapters.length === 0) {
    if (drmStatus.hasDrm) {
      throw new Error(
        'DRM koruması algılandı (META-INF/encryption.xml). Şifreli EPUB bölümleri açılamadı.'
      );
    }
    throw new Error('EPUB içinde okunabilir bölüm metni bulunamadı.');
  }

  const warnings: string[] = [];
  if (drmStatus.hasDrm && drmStatus.warningMessage) {
    warnings.push(drmStatus.warningMessage);
  }
  if (corruptedSkipped > 0) {
    warnings.push(`${corruptedSkipped} bozuk veya okunamayan EPUB bölümü güvenli şekilde atlandı.`);
  }

  const now = Date.now();

  return {
    book: {
      id: bookId,
      title,
      author,
      format: 'epub',
      cover: null,
      coverImageId: coverBlob ? `cover_${bookId}` : null,
      rating: 0,
      notes: '',
      totalChapters: chapters.length,
      currentChapterIndex: 0,
      scrollProgress: 0,
      readChapters: [],
      lastReadTime: now,
      addedAt: now,
      lastActivityAt: now,
      createdAt: now
    },
    coverBlob,
    embeddedImages,
    warnings: warnings.length > 0 ? warnings : undefined,
    chapters
  };
}
