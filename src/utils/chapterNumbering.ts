import * as FenrirDB from '../services/db';
import type { Book } from '../types';
import { deriveNovelRootUrl, resolveBookSourceUrl, sanitizeHttpUrl } from './bookSourceUrl';

export interface IncomingMergeChapter {
  title: string;
  content: string;
  sourceUrl?: string | null;
  chapterNumber?: number | null;
}

export interface SmartMergeResult {
  book: Book;
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  totalChapters: number;
}

function parseNumericToken(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const normalized = raw.replace(',', '.').trim();
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * Extracts a chapter number (supports decimals like 12.5) from title, optional explicit number, or source URL.
 *
 * Priority order:
 * 1. Explicit full label in title (`Bölüm 824`, `Bolum 824`, `824. Bölüm`, `Chapter 824`, `Episode 12`)
 *    - Ensures strings like `BLM 829 Bölüm 824: Elbette...` resolve to `824` instead of `829`.
 * 2. Abbreviated label in title (`Ch. 824`, `Ch 824`, `Blm 824`, `Ep. 12`, `Part 5`, `Kısım 5`, `#824`)
 * 3. Leading number at start of title (`824 - Başlık`, `824: Başlık`, `824. Başlık`)
 * 4. Prologue / Intro keywords (`Önsöz`, `Prologue`, `Giriş` -> `0`)
 * 5. Explicit numeric field (`chapterNumber`) if provided
 * 6. Source URL slug (`/bolum-824`, `/chapter-824`, `/ch-824`, `/ep-12`)
 */
export function extractChapterNumber(
  title?: string | null,
  sourceUrl?: string | null,
  explicitNumber?: number | null
): number | null {
  const cleanTitle = String(title || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanTitle) {
    // 1a. Highest priority: explicit full chapter labels (`Bölüm 824`, `Chapter 12.5`, `Episode 3`)
    const primaryLabelMatch = cleanTitle.match(
      /(?:^|[\s([\-–—:|/])(?:bölüm|bolum|chapter|episode)\s*#?\s*(\d+(?:[.,]\d+)?)\b/i
    );
    if (primaryLabelMatch?.[1]) {
      const parsed = parseNumericToken(primaryLabelMatch[1]);
      if (parsed !== null) return parsed;
    }

    // 1b. Turkish ordinal form (`824. Bölüm`, `15. Bölüm`, `12.5. Bölüm`)
    const ordinalMatch = cleanTitle.match(
      /(?:^|[\s([\-–—:|/])(\d+(?:[.,]\d+)?)\s*\.\s*(?:bölüm|bolum|chapter)\b/i
    );
    if (ordinalMatch?.[1]) {
      const parsed = parseNumericToken(ordinalMatch[1]);
      if (parsed !== null) return parsed;
    }

    // 1c. Secondary abbreviated labels (`Ch. 824`, `Ch 824`, `Blm 824`, `Ep. 12`, `Part 5`, `Kısım 5`)
    const secondaryLabelMatch = cleanTitle.match(
      /(?:^|[\s([\-–—:|/])(?:ch\.?|ep\.?|blm\.?|part|kısım|kisim)\s*#?\s*(\d+(?:[.,]\d+)?)\b/i
    );
    if (secondaryLabelMatch?.[1]) {
      const parsed = parseNumericToken(secondaryLabelMatch[1]);
      if (parsed !== null) return parsed;
    }

    // 1d. Hash label (`#824`)
    const hashMatch = cleanTitle.match(/(?:^|[\s([\-–—:])#\s*(\d+(?:[.,]\d+)?)\b/);
    if (hashMatch?.[1]) {
      const parsed = parseNumericToken(hashMatch[1]);
      if (parsed !== null) return parsed;
    }

    // 2. Leading number (`824 - Başlık`, `824: Başlık`, `824. Başlık`, or pure `824`)
    const leadingMatch = cleanTitle.match(
      /^(\d+(?:[.,]\d+)?)(?:\s*(?:[-–—:.|)]|\s+(?=\S))|\s*$)/
    );
    if (leadingMatch?.[1]) {
      const parsed = parseNumericToken(leadingMatch[1]);
      if (parsed !== null) return parsed;
    }

    // 3. Prologue / Intro -> 0
    if (
      /(?:^|[\s\-–—:|/])(önsöz|onsoz|prologue|prolog|giriş|giris|introduction)(?:$|[\s\-–—:|/])/i.test(
        cleanTitle
      )
    ) {
      return 0;
    }
  }

  // 4. Explicit chapterNumber if provided and valid
  if (typeof explicitNumber === 'number' && Number.isFinite(explicitNumber) && explicitNumber >= 0) {
    return explicitNumber;
  }

  // 5. Fallback: URL slug (`/bolum-824`, `/chapter-824`, `/ch-824`, `/chapter-12.5`)
  const rawUrl = String(sourceUrl || '').trim();
  if (rawUrl) {
    let urlPath = rawUrl;
    try {
      urlPath = decodeURIComponent(new URL(rawUrl).pathname);
    } catch {
      urlPath = rawUrl;
    }
    const urlMatch = urlPath.match(
      /(?:^|[/\-_])(?:bölüm|bolum|chapter|ch|ep|episode|part|blm)[/\-_]?(\d+(?:[.,]\d+)?)(?:$|[/\-_.?#])/i
    );
    if (urlMatch?.[1]) {
      const parsed = parseNumericToken(urlMatch[1]);
      if (parsed !== null) return parsed;
    }
  }

  return null;
}

export function normalizeChapterTitleKey(raw: string | null | undefined): string {
  return String(raw || '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

export function normalizeChapterUrlKey(raw: string | null | undefined): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${pathname}`;
  } catch {
    return '';
  }
}

const SPA_LOADING_OR_CHROME_RE =
  /(bölüm\s+yükleniyor|bolum\s+yukleniyor|yükleniyor\.{2,3}|yukleniyor\.{2,3}|loading\s+chapter|okuyucu\s+ayarları|okuyucu\s+ayarlari|okuma\s+deneyiminizi\s+özelleştirin|okuma\s+deneyiminizi\s+ozellestirin|yazı\s+tipi\s+ailesi|yazi\s+tipi\s+ailesi|kendi\s+hik[âa]yeni\s+burada\s+yay[ıi]nla|yorumu\s+bildir|türkiye['’]?nin\s+en\s+geniş\s+novel\s+okuma\s+arşivine|turkiye['’]?nin\s+en\s+genis\s+novel\s+okuma\s+arsivine|okuma\s+deneyiminin\s+önizlemesi|okuma\s+deneyiminin\s+onizlemesi|bu\s+bölümü\s+gemini\s+ile\s+yeniden\s+çevirir|bu\s+bolumu\s+gemini\s+ile\s+yeniden\s+cevirir)/i;

export function getPlainTextFromHtml(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getPlainTextLengthFromHtml(html: string | null | undefined): number {
  return getPlainTextFromHtml(html).length;
}

export function isLoadingOrChromeChapterHtml(html: string | null | undefined): boolean {
  const plain = getPlainTextFromHtml(html);
  if (!plain) return true;
  return SPA_LOADING_OR_CHROME_RE.test(plain);
}

/**
 * Preserves the incoming/source natural order so unnumbered chapters (specials,
 * announcements, interludes) are NEVER dumped to the end of a book.
 */
export function compareChaptersByNumber<T extends { chapterNumber: number | null; order: number }>(
  a: T,
  b: T
): number {
  return a.order - b.order;
}

/**
 * Orients a batch of chapters chronologically without disturbing unnumbered chapters:
 * only reverses the whole list once if the first numbered chapter is greater than the last.
 */
function orientIncomingChronologically<T extends { chapterNumber: number | null }>(items: T[]): T[] {
  let firstNum: number | null = null;
  let lastNum: number | null = null;
  for (let i = 0; i < items.length; i++) {
    if (items[i].chapterNumber !== null) {
      firstNum = items[i].chapterNumber;
      break;
    }
  }
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].chapterNumber !== null) {
      lastNum = items[i].chapterNumber;
      break;
    }
  }
  if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
    return items.slice().reverse();
  }
  return items;
}

const INTERNAL_IMAGE_REF_RE = /(?:oblivion-img|fenrir-img):\/\/([a-zA-Z0-9._-]+)/g;

function prepareEmbeddedImagesForIncomingChapters(
  targetBookId: string,
  chapters: IncomingMergeChapter[],
  embeddedImages?: Array<{ id: string; blob: Blob; mimeType: string }>
): {
  chapters: IncomingMergeChapter[];
  preparedAssetsByNewId: Map<string, { id: string; blob: Blob; mimeType: string }>;
} {
  const preparedAssetsByNewId = new Map<string, { id: string; blob: Blob; mimeType: string }>();
  if (!embeddedImages || embeddedImages.length === 0) {
    return { chapters, preparedAssetsByNewId };
  }

  const incomingById = new Map<string, { id: string; blob: Blob; mimeType: string }>();
  for (const img of embeddedImages) {
    if (img?.id && img.blob) {
      incomingById.set(img.id, img);
    }
  }
  if (incomingById.size === 0) {
    return { chapters, preparedAssetsByNewId };
  }

  const safeBookPrefix = targetBookId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'book';
  const mergeStamp = Date.now().toString(36);
  const oldToNewId = new Map<string, string>();
  let seq = 0;

  const rewrittenChapters = chapters.map((ch) => {
    if (
      !ch.content ||
      (!ch.content.includes('oblivion-img://') && !ch.content.includes('fenrir-img://'))
    ) {
      return ch;
    }

    const replaced = ch.content.replace(INTERNAL_IMAGE_REF_RE, (full, rawId: string) => {
      const asset = incomingById.get(rawId);
      if (!asset) return full;

      let newId = oldToNewId.get(rawId);
      if (!newId) {
        newId = `${safeBookPrefix}_merge_${mergeStamp}_${seq++}`;
        oldToNewId.set(rawId, newId);
        preparedAssetsByNewId.set(newId, {
          id: newId,
          blob: asset.blob,
          mimeType: asset.mimeType || asset.blob.type || 'image/jpeg'
        });
      }
      return `oblivion-img://${newId}`;
    });

    return replaced === ch.content ? ch : { ...ch, content: replaced };
  });

  return { chapters: rewrittenChapters, preparedAssetsByNewId };
}

/**
 * Safely merges incoming chapters into an existing book WITHOUT ever reordering existing chapters:
 * 1. Existing book order is strictly preserved (unnumbered chapters stay locked in place).
 * 2. Exact deduplication by normalized sourceUrl, normalized title, or matching numeric chapterNumber.
 *    - Existing healthy chapter (>= 100 chars): skip duplicate (preserves translation, readChapters, highlights).
 *    - Existing empty/partial chapter (< 100 chars or corrupt): repair in place when incoming is fuller.
 * 3. Safe positional insertion for each accepted new chapter:
 *    - Numbered chapter: inserted right after the LAST existing chapter with a smaller chapterNumber
 *      (or right before the first larger numbered chapter if smaller than all existing numbered chapters).
 *    - Unnumbered chapter: inserted right after its immediate neighbor from the incoming batch if present,
 *      otherwise appended at the end.
 * 4. Atomically commits via `FenrirDB.replaceBookChapters`, remapping `currentChapterIndex`,
 *    `readingProgress`, `readChapters`, and `highlights` cleanly while persisting incoming embedded images.
 */
export async function smartMergeChaptersIntoBook(params: {
  bookId: string;
  incomingChapters: IncomingMergeChapter[];
  embeddedImages?: Array<{ id: string; blob: Blob; mimeType: string }>;
  lastScrapedChapterUrl?: string | null;
  bookSourceUrl?: string | null;
}): Promise<SmartMergeResult> {
  const { bookId, embeddedImages } = params;
  const existingBook = await FenrirDB.getBook(bookId);
  if (!existingBook) {
    throw new Error('Seçilen hedef kitap kütüphanede bulunamadı.');
  }

  const { chapters: preparedIncoming, preparedAssetsByNewId } =
    prepareEmbeddedImagesForIncomingChapters(bookId, params.incomingChapters, embeddedImages);

  let skippedCount = 0;

  // Step 1: Deduplicate incoming batch internally (prefer fuller content when duplicates exist in same file)
  interface NormalizedIncoming {
    title: string;
    content: string;
    sourceUrl: string | null;
    chapterNumber: number | null;
    normUrl: string;
    normTitle: string;
    plainLen: number;
    order: number;
  }

  const dedupedIncomingRaw: NormalizedIncoming[] = [];
  const inByUrl = new Map<string, number>();
  const inByTitle = new Map<string, number>();
  const inByNum = new Map<number, number>();

  preparedIncoming.forEach((raw, idx) => {
    const title = (raw.title || '').trim() || `Bölüm ${idx + 1}`;
    const content = raw.content || '<p></p>';
    const sourceUrl = raw.sourceUrl || null;
    const chapterNumber = extractChapterNumber(title, sourceUrl, raw.chapterNumber);
    const normUrl = normalizeChapterUrlKey(sourceUrl);
    const normTitle = normalizeChapterTitleKey(title);
    const plainLen = getPlainTextLengthFromHtml(content);

    const existingBatchIdx =
      (normUrl ? inByUrl.get(normUrl) : undefined) ??
      (normTitle ? inByTitle.get(normTitle) : undefined) ??
      (chapterNumber !== null ? inByNum.get(chapterNumber) : undefined);

    if (existingBatchIdx !== undefined) {
      skippedCount++;
      const prev = dedupedIncomingRaw[existingBatchIdx];
      if (plainLen > prev.plainLen) {
        dedupedIncomingRaw[existingBatchIdx] = {
          ...prev,
          title,
          content,
          sourceUrl: sourceUrl || prev.sourceUrl,
          plainLen
        };
      }
      return;
    }

    const pos = dedupedIncomingRaw.length;
    dedupedIncomingRaw.push({
      title,
      content,
      sourceUrl,
      chapterNumber,
      normUrl,
      normTitle,
      plainLen,
      order: idx
    });
    if (normUrl) inByUrl.set(normUrl, pos);
    if (normTitle) inByTitle.set(normTitle, pos);
    if (chapterNumber !== null) inByNum.set(chapterNumber, pos);
  });

  // Orient incoming batch chronologically (if reversed newest->oldest) without disturbing unnumbered items
  const dedupedIncoming = orientIncomingChronologically(dedupedIncomingRaw);

  // Step 2: Load existing chapters & metadata in EXACT stored order (never reorder existing chapters!)
  const [existingChaptersRaw, existingMetaList] = await Promise.all([
    FenrirDB.getAllBookChapters(bookId),
    FenrirDB.getBookChaptersList(bookId)
  ]);
  const existingChapters = existingChaptersRaw.slice().sort((a, b) => a.index - b.index);

  const metaSourceUrlByIndex = new Map<number, string | null>();
  existingMetaList.forEach((m) => {
    if (typeof m.index === 'number' && m.sourceUrl) {
      metaSourceUrlByIndex.set(m.index, m.sourceUrl);
    }
  });

  interface MergedSlot {
    title: string;
    content: string;
    previousIndex?: number;
    sourceUrl: string | null;
    chapterNumber: number | null;
    plainLen: number;
    isCorruptOrEmpty: boolean;
    isNewlyAdded: boolean;
  }

  const mergedSlots: MergedSlot[] = [];
  const exByUrl = new Map<string, MergedSlot>();
  const exByTitle = new Map<string, MergedSlot>();
  const exByNum = new Map<number, MergedSlot>();

  existingChapters.forEach((ex) => {
    const existingSourceUrl = metaSourceUrlByIndex.get(ex.index) || null;
    const chapterNumber = extractChapterNumber(ex.title, existingSourceUrl);
    const plainLen = getPlainTextLengthFromHtml(ex.content);
    const hasLoadingOrChromeJunk = isLoadingOrChromeChapterHtml(ex.content);
    const isCorruptOrEmpty =
      plainLen < 100 ||
      hasLoadingOrChromeJunk ||
      FenrirDB.isChapterBodyEmptyOrCorrupt(ex.content);

    const slot: MergedSlot = {
      title: ex.title || `Bölüm ${ex.index + 1}`,
      content: ex.content || '<p></p>',
      previousIndex: ex.index,
      sourceUrl: existingSourceUrl,
      chapterNumber,
      plainLen,
      isCorruptOrEmpty,
      isNewlyAdded: false
    };
    mergedSlots.push(slot);

    const normUrl = normalizeChapterUrlKey(existingSourceUrl);
    if (normUrl && !exByUrl.has(normUrl)) {
      exByUrl.set(normUrl, slot);
    }
    const normTitle = normalizeChapterTitleKey(ex.title);
    if (normTitle && !exByTitle.has(normTitle)) {
      exByTitle.set(normTitle, slot);
    }
    if (chapterNumber !== null && !exByNum.has(chapterNumber)) {
      exByNum.set(chapterNumber, slot);
    }
  });

  let addedCount = 0;
  let updatedCount = 0;
  let lastAnchorSlot: MergedSlot | null = null;

  // Step 3: Exact deduplication & safe positional insertion (preserving existing book order 100%)
  for (let i = 0; i < dedupedIncoming.length; i++) {
    const inc = dedupedIncoming[i];

    // Check all 3 deduplication rules: (a) sourceUrl, (b) normalized title, (c) numeric chapterNumber
    const matched =
      (inc.normUrl ? exByUrl.get(inc.normUrl) : undefined) ||
      (inc.normTitle ? exByTitle.get(inc.normTitle) : undefined) ||
      (inc.chapterNumber !== null ? exByNum.get(inc.chapterNumber) : undefined);

    if (matched) {
      const incomingHasChromeJunk = isLoadingOrChromeChapterHtml(inc.content);
      const incomingIsCleanFull = inc.plainLen >= 300 && !incomingHasChromeJunk;
      const incomingRepairsShort =
        matched.plainLen < 100 &&
        inc.plainLen > matched.plainLen &&
        inc.plainLen >= 80 &&
        !incomingHasChromeJunk;

      if (matched.isCorruptOrEmpty && (incomingIsCleanFull || incomingRepairsShort)) {
        matched.content = inc.content;
        matched.plainLen = inc.plainLen;
        matched.isCorruptOrEmpty = inc.plainLen < 100 || incomingHasChromeJunk;
        if (inc.sourceUrl && !matched.sourceUrl) {
          matched.sourceUrl = inc.sourceUrl;
        }
        updatedCount++;
      } else {
        skippedCount++;
      }
      lastAnchorSlot = matched;
      continue;
    }

    const newSlot: MergedSlot = {
      title: inc.title,
      content: inc.content,
      previousIndex: undefined,
      sourceUrl: inc.sourceUrl,
      chapterNumber: inc.chapterNumber,
      plainLen: inc.plainLen,
      isCorruptOrEmpty: inc.plainLen < 100,
      isNewlyAdded: true
    };

    let insertAt = mergedSlots.length;

    if (inc.chapterNumber !== null) {
      // Find the LAST chapter in mergedSlots whose numeric chapterNumber is strictly smaller
      let lastSmallerIdx = -1;
      for (let k = mergedSlots.length - 1; k >= 0; k--) {
        const slotNum = mergedSlots[k].chapterNumber;
        if (slotNum !== null && slotNum < inc.chapterNumber) {
          lastSmallerIdx = k;
          break;
        }
      }

      if (lastSmallerIdx !== -1) {
        insertAt = lastSmallerIdx + 1;
        // If the immediately preceding item in the incoming batch was an unnumbered chapter
        // placed right after lastSmallerIdx, stay behind it to preserve incoming neighbor order
        if (
          lastAnchorSlot &&
          lastAnchorSlot.chapterNumber === null &&
          mergedSlots[insertAt] === lastAnchorSlot
        ) {
          insertAt++;
        }
      } else {
        // Smaller than all existing numbered chapters -> place right before the first larger numbered chapter
        const firstLargerIdx = mergedSlots.findIndex(
          (slot) => slot.chapterNumber !== null && slot.chapterNumber > inc.chapterNumber!
        );
        if (firstLargerIdx !== -1) {
          insertAt = firstLargerIdx;
        }
      }
    } else if (lastAnchorSlot) {
      // Unnumbered chapter: place immediately after its incoming neighbor if that neighbor is in the book
      const anchorIdx = mergedSlots.indexOf(lastAnchorSlot);
      if (anchorIdx !== -1) {
        insertAt = anchorIdx + 1;
      }
    }

    mergedSlots.splice(insertAt, 0, newSlot);

    if (inc.normUrl) exByUrl.set(inc.normUrl, newSlot);
    if (inc.normTitle) exByTitle.set(inc.normTitle, newSlot);
    if (inc.chapterNumber !== null) exByNum.set(inc.chapterNumber, newSlot);

    lastAnchorSlot = newSlot;
    addedCount++;
  }

  if (addedCount === 0 && updatedCount === 0) {
    return {
      book: existingBook,
      addedCount: 0,
      updatedCount: 0,
      skippedCount,
      totalChapters: Math.max(existingBook.totalChapters || 0, existingChapters.length)
    };
  }

  // Only persist incoming embedded images actually referenced in the accepted/repaired merged chapters
  const imagesToPersist: Array<{ id: string; blob: Blob; mimeType: string }> = [];
  if (preparedAssetsByNewId.size > 0) {
    const referencedNewIds = new Set<string>();
    for (const slot of mergedSlots) {
      if (!slot.content || !slot.content.includes('oblivion-img://')) continue;
      slot.content.replace(/oblivion-img:\/\/([a-zA-Z0-9_-]+)/g, (_m, id: string) => {
        if (preparedAssetsByNewId.has(id)) {
          referencedNewIds.add(id);
        }
        return _m;
      });
    }
    for (const id of referencedNewIds) {
      const asset = preparedAssetsByNewId.get(id);
      if (asset) imagesToPersist.push(asset);
    }
  }

  // Step 4: Atomically commit chapters + referenced embedded images (remapping currentChapterIndex, readChapters, highlights, translations)
  const replacedBook = await FenrirDB.replaceBookChapters(
    bookId,
    mergedSlots.map((slot) => ({
      title: slot.title,
      content: slot.content,
      previousIndex: slot.previousIndex
    })),
    imagesToPersist.length > 0 ? { embeddedImages: imagesToPersist } : undefined
  );

  // Step 5: Stamp sourceUrl metadata onto newly inserted chapters at their exact indices
  const newlyAddedWithUrls: Array<{
    chapterIndex: number;
    title: string;
    content: string;
    sourceUrl: string;
  }> = [];
  mergedSlots.forEach((slot, finalIdx) => {
    if (slot.isNewlyAdded && slot.sourceUrl) {
      newlyAddedWithUrls.push({
        chapterIndex: finalIdx,
        title: slot.title,
        content: slot.content,
        sourceUrl: slot.sourceUrl
      });
    }
  });

  if (newlyAddedWithUrls.length > 0) {
    await FenrirDB.upsertScrapedChaptersBatch({
      bookId,
      chapters: newlyAddedWithUrls
    });
  }

  const lastUrlCandidate =
    mergedSlots[mergedSlots.length - 1]?.sourceUrl ||
    params.lastScrapedChapterUrl ||
    existingBook.lastScrapedChapterUrl ||
    null;

  const patch: Partial<Book> = {};
  if (lastUrlCandidate && lastUrlCandidate !== replacedBook?.lastScrapedChapterUrl) {
    patch.lastScrapedChapterUrl = lastUrlCandidate;
  }
  if (!sanitizeHttpUrl(existingBook.sourceUrl)) {
    const explicitBookSource = sanitizeHttpUrl(params.bookSourceUrl);
    const derivedSource = explicitBookSource
      ? deriveNovelRootUrl(explicitBookSource)
      : resolveBookSourceUrl(
          {
            sourceUrl: null,
            lastScrapedChapterUrl: lastUrlCandidate
          },
          mergedSlots
        );
    if (derivedSource) {
      patch.sourceUrl = derivedSource;
    }
  }
  if (Object.keys(patch).length > 0) {
    await FenrirDB.updateBookPartial(bookId, patch);
  }

  const finalBook = (await FenrirDB.getBook(bookId)) || replacedBook || existingBook;
  return {
    book: finalBook,
    addedCount,
    updatedCount,
    skippedCount,
    totalChapters: mergedSlots.length
  };
}
