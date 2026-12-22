import * as FenrirDB from '../services/db';
import type { Book } from '../types';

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
    if (/(?:^|[\s\-–—:|/])(önsöz|onsoz|prologue|prolog|giriş|giris|introduction)(?:$|[\s\-–—:|/])/i.test(cleanTitle)) {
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

export function getPlainTextLengthFromHtml(html: string | null | undefined): number {
  if (!html) return 0;
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;
}

export function compareChaptersByNumber<T extends { chapterNumber: number | null; order: number }>(
  a: T,
  b: T
): number {
  if (a.chapterNumber !== null && b.chapterNumber !== null) {
    if (a.chapterNumber !== b.chapterNumber) {
      return a.chapterNumber - b.chapterNumber;
    }
    return a.order - b.order;
  }
  if (a.chapterNumber !== null) return -1;
  if (b.chapterNumber !== null) return 1;
  return a.order - b.order;
}

async function inlineEmbeddedImagesForIncomingChapters(
  chapters: IncomingMergeChapter[],
  embeddedImages?: Array<{ id: string; blob: Blob; mimeType: string }>
): Promise<IncomingMergeChapter[]> {
  if (!embeddedImages || embeddedImages.length === 0) return chapters;

  const dataUrlMap = new Map<string, string>();
  for (const img of embeddedImages) {
    try {
      const dataUrl = await FenrirDB.blobToDataUrl(img.blob);
      if (dataUrl) dataUrlMap.set(img.id, dataUrl);
    } catch {
      // Ignore single image conversion errors
    }
  }
  if (dataUrlMap.size === 0) return chapters;

  return chapters.map((ch) => {
    if (!ch.content || !ch.content.includes('fenrir-img://')) return ch;
    const replaced = ch.content.replace(/fenrir-img:\/\/([a-zA-Z0-9._-]+)/g, (full, id) => {
      return dataUrlMap.get(id) || full;
    });
    return { ...ch, content: replaced };
  });
}

/**
 * Merges incoming chapters into an existing book with:
 * - Internal batch deduplication (by chapterNumber, sourceUrl, or normalized title)
 * - Existing book deduplication (skips duplicates when existing content >= 100 chars; repairs empty/partial < 100 chars)
 * - Natural numerical sorting via `extractChapterNumber` (1, 2, ..., 10, 12.5, ..., 824; unnumbered kept at end)
 * - Automatic preservation of `currentChapterIndex`, `readChapters`, `highlights`, and translations via `FenrirDB.replaceBookChapters`.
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

  const preparedIncoming = await inlineEmbeddedImagesForIncomingChapters(
    params.incomingChapters,
    embeddedImages
  );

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

  const dedupedIncoming: NormalizedIncoming[] = [];
  const inByNum = new Map<number, number>();
  const inByUrl = new Map<string, number>();
  const inByTitle = new Map<string, number>();

  preparedIncoming.forEach((raw, idx) => {
    const title = (raw.title || '').trim() || `Bölüm ${idx + 1}`;
    const content = raw.content || '<p></p>';
    const sourceUrl = raw.sourceUrl || null;
    const chapterNumber = extractChapterNumber(title, sourceUrl, raw.chapterNumber);
    const normUrl = normalizeChapterUrlKey(sourceUrl);
    const normTitle = normalizeChapterTitleKey(title);
    const plainLen = getPlainTextLengthFromHtml(content);

    const existingBatchIdx =
      (chapterNumber !== null ? inByNum.get(chapterNumber) : undefined) ??
      (normUrl ? inByUrl.get(normUrl) : undefined) ??
      (normTitle ? inByTitle.get(normTitle) : undefined);

    if (existingBatchIdx !== undefined) {
      skippedCount++;
      const prev = dedupedIncoming[existingBatchIdx];
      if (plainLen > prev.plainLen) {
        dedupedIncoming[existingBatchIdx] = {
          ...prev,
          title,
          content,
          sourceUrl: sourceUrl || prev.sourceUrl,
          plainLen
        };
      }
      return;
    }

    const pos = dedupedIncoming.length;
    dedupedIncoming.push({
      title,
      content,
      sourceUrl,
      chapterNumber,
      normUrl,
      normTitle,
      plainLen,
      order: idx
    });
    if (chapterNumber !== null) inByNum.set(chapterNumber, pos);
    if (normUrl) inByUrl.set(normUrl, pos);
    if (normTitle) inByTitle.set(normTitle, pos);
  });

  // Step 2: Load existing chapters & metadata (for sourceUrl) and index by number, sourceUrl, normalized title
  const [existingChapters, existingMetaList] = await Promise.all([
    FenrirDB.getAllBookChapters(bookId),
    FenrirDB.getBookChaptersList(bookId)
  ]);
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
    order: number;
  }

  const mergedSlots: MergedSlot[] = [];
  const exByNum = new Map<number, MergedSlot>();
  const exByUrl = new Map<string, MergedSlot>();
  const exByTitle = new Map<string, MergedSlot>();

  existingChapters.forEach((ex, idx) => {
    const existingSourceUrl = metaSourceUrlByIndex.get(ex.index) || null;
    const chapterNumber = extractChapterNumber(ex.title, existingSourceUrl);
    const plainLen = getPlainTextLengthFromHtml(ex.content);
    const isCorruptOrEmpty =
      plainLen < 100 || FenrirDB.isChapterBodyEmptyOrCorrupt(ex.content);

    const slot: MergedSlot = {
      title: ex.title || `Bölüm ${ex.index + 1}`,
      content: ex.content || '<p></p>',
      previousIndex: ex.index,
      sourceUrl: existingSourceUrl,
      chapterNumber,
      plainLen,
      isCorruptOrEmpty,
      isNewlyAdded: false,
      order: idx
    };
    mergedSlots.push(slot);

    if (chapterNumber !== null && !exByNum.has(chapterNumber)) {
      exByNum.set(chapterNumber, slot);
    }
    const normUrl = normalizeChapterUrlKey(existingSourceUrl);
    if (normUrl && !exByUrl.has(normUrl)) {
      exByUrl.set(normUrl, slot);
    }
    const normTitle = normalizeChapterTitleKey(ex.title);
    if (normTitle && !exByTitle.has(normTitle)) {
      exByTitle.set(normTitle, slot);
    }
  });

  let addedCount = 0;
  let updatedCount = 0;

  // Step 3: Match incoming against existing (skip healthy duplicates, repair empty/partial, accept new)
  for (let i = 0; i < dedupedIncoming.length; i++) {
    const inc = dedupedIncoming[i];
    const matched =
      (inc.chapterNumber !== null ? exByNum.get(inc.chapterNumber) : undefined) ||
      (inc.normUrl ? exByUrl.get(inc.normUrl) : undefined) ||
      (inc.normTitle ? exByTitle.get(inc.normTitle) : undefined);

    if (matched) {
      if (matched.isCorruptOrEmpty && inc.plainLen >= 100 && inc.plainLen > matched.plainLen) {
        matched.content = inc.content;
        matched.plainLen = inc.plainLen;
        matched.isCorruptOrEmpty = false;
        if (inc.sourceUrl && !matched.sourceUrl) {
          matched.sourceUrl = inc.sourceUrl;
        }
        updatedCount++;
      } else {
        skippedCount++;
      }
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
      isNewlyAdded: true,
      order: existingChapters.length + i
    };
    mergedSlots.push(newSlot);

    if (inc.chapterNumber !== null) exByNum.set(inc.chapterNumber, newSlot);
    if (inc.normUrl) exByUrl.set(inc.normUrl, newSlot);
    if (inc.normTitle) exByTitle.set(inc.normTitle, newSlot);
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

  // Step 4: Sort combined chapter list numerically by extractChapterNumber
  mergedSlots.sort(compareChaptersByNumber);

  // Step 5: Atomically replace chapters while preserving currentChapterIndex, readChapters, highlights & translations
  const replacedBook = await FenrirDB.replaceBookChapters(
    bookId,
    mergedSlots.map((slot) => ({
      title: slot.title,
      content: slot.content,
      previousIndex: slot.previousIndex
    }))
  );

  // Step 6: Stamp sourceUrl metadata onto newly inserted chapters at their exact sorted indices
  const newlyAddedWithUrls: Array<{
    chapterIndex: number;
    title: string;
    content: string;
    sourceUrl: string;
  }> = [];
  mergedSlots.forEach((slot, sortedIdx) => {
    if (slot.isNewlyAdded && slot.sourceUrl) {
      newlyAddedWithUrls.push({
        chapterIndex: sortedIdx,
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
  if (params.bookSourceUrl && !existingBook.sourceUrl) {
    patch.sourceUrl = params.bookSourceUrl;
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
