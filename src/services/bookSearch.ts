import * as FenrirDB from './db';

export interface SearchMatchSnippet {
  paragraphIndex: number;
  snippet: string;
  matchStart: number;
  matchLength: number;
}

export interface ChapterSearchResult {
  chapterIndex: number;
  chapterTitle: string;
  matchCount: number;
  snippets: SearchMatchSnippet[];
}

export interface BookSearchProgress {
  scanned: number;
  total: number;
}

export interface BookSearchSummary {
  results: ChapterSearchResult[];
  totalMatches: number;
  scannedChapters: number;
  durationMs: number;
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    });
}

export function extractParagraphPlainTexts(html: string): string[] {
  if (!html) return [];

  // Split by common block tags matching ReaderScreen's collectParagraphs semantics
  const blockMatches = html.match(/<(?:p|h[1-4]|li|blockquote)\b[^>]*>[\s\S]*?<\/(?:p|h[1-4]|li|blockquote)>/gi);
  if (blockMatches && blockMatches.length > 0) {
    const blocks: string[] = [];
    for (const block of blockMatches) {
      const cleaned = decodeBasicEntities(block.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length > 0) {
        blocks.push(cleaned);
      }
    }
    if (blocks.length > 0) return blocks;
  }

  const fallback = decodeBasicEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return fallback ? [fallback] : [];
}

export function countWordsInText(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function extractSentencePreview(
  paragraphText: string,
  matchIndex: number,
  queryLength: number
): SearchMatchSnippet {
  // Find nearest sentence boundaries left and right
  let start = 0;
  for (let i = matchIndex - 1; i >= 0; i--) {
    const ch = paragraphText[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '\n') {
      start = i + 1;
      break;
    }
    if (matchIndex - i > 110) {
      start = i;
      break;
    }
  }

  // Snap to word start if clipped mid-word
  if (start > 0 && paragraphText[start - 1] !== ' ' && paragraphText[start] !== ' ') {
    const spaceAfter = paragraphText.indexOf(' ', start);
    if (spaceAfter !== -1 && spaceAfter < matchIndex) {
      start = spaceAfter + 1;
    }
  }

  let end = paragraphText.length;
  const searchAfter = matchIndex + queryLength;
  for (let i = searchAfter; i < paragraphText.length; i++) {
    const ch = paragraphText[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '\n') {
      end = i + 1;
      break;
    }
    if (i - searchAfter > 130) {
      end = i;
      break;
    }
  }

  if (end < paragraphText.length && paragraphText[end] !== ' ') {
    const lastSpace = paragraphText.lastIndexOf(' ', end);
    if (lastSpace > searchAfter) {
      end = lastSpace;
    }
  }

  const rawSlice = paragraphText.slice(start, end).trim();
  const leadingTrim = paragraphText.slice(start, end).length - paragraphText.slice(start, end).trimStart().length;
  const prefix = start > 0 ? '…' : '';
  const suffix = end < paragraphText.length ? '…' : '';
  const adjustedStart = Math.max(0, matchIndex - start - leadingTrim + prefix.length);

  return {
    paragraphIndex: 0,
    snippet: `${prefix}${rawSlice}${suffix}`,
    matchStart: adjustedStart,
    matchLength: queryLength
  };
}

export async function searchBookFullText(
  bookId: string,
  rawQuery: string,
  options?: {
    signal?: AbortSignal;
    maxSnippetsPerChapter?: number;
    onProgress?: (progress: BookSearchProgress) => void;
  }
): Promise<BookSearchSummary> {
  const startedAt = performance.now();
  const normalizedQuery = rawQuery.trim().toLocaleLowerCase('tr-TR');
  if (normalizedQuery.length < 2) {
    return { results: [], totalMatches: 0, scannedChapters: 0, durationMs: 0 };
  }

  const maxSnippets = options?.maxSnippetsPerChapter ?? 3;
  const BATCH_SIZE = 32;
  const metas = await FenrirDB.getBookChaptersList(bookId);
  const total = metas.length;
  const results: ChapterSearchResult[] = [];
  let totalMatches = 0;
  let scanned = 0;

  for (let batchStart = 0; batchStart < total; batchStart += BATCH_SIZE) {
    if (options?.signal?.aborted) {
      throw new DOMException('Arama iptal edildi.', 'AbortError');
    }

    const batchMetas = metas.slice(batchStart, batchStart + BATCH_SIZE);
    const batchChapters = await FenrirDB.getChapterBodiesBatch(bookId, batchMetas);

    for (let j = 0; j < batchChapters.length; j++) {
      if (options?.signal?.aborted) {
        throw new DOMException('Arama iptal edildi.', 'AbortError');
      }

      const entry = batchChapters[j];
      const chMeta = entry.meta;
      const chContent = entry.content || '';
      const titleText = chMeta.title || '';
      const titleLower = titleText.toLocaleLowerCase('tr-TR');
      const titleMatched = titleLower.includes(normalizedQuery);
      const bodyMatched =
        chContent.length > 0 && chContent.toLocaleLowerCase('tr-TR').includes(normalizedQuery);

      if (!titleMatched && !bodyMatched) {
        scanned++;
        continue;
      }

      const snippets: SearchMatchSnippet[] = [];
      let chapterMatches = 0;

      if (titleMatched) {
        chapterMatches++;
        const idx = titleLower.indexOf(normalizedQuery);
        snippets.push({
          paragraphIndex: 0,
          snippet: `Bölüm Başlığı: ${titleText}`,
          matchStart: `Bölüm Başlığı: `.length + idx,
          matchLength: normalizedQuery.length
        });
      }

      if (bodyMatched) {
        const paragraphs = extractParagraphPlainTexts(chContent);
        for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
          const pText = paragraphs[pIdx];
          const pLower = pText.toLocaleLowerCase('tr-TR');
          let searchPos = 0;

          while (true) {
            const foundAt = pLower.indexOf(normalizedQuery, searchPos);
            if (foundAt === -1) break;

            chapterMatches++;
            if (snippets.length < maxSnippets) {
              const preview = extractSentencePreview(pText, foundAt, normalizedQuery.length);
              preview.paragraphIndex = pIdx;
              snippets.push(preview);
            }
            searchPos = foundAt + normalizedQuery.length;
          }
        }
      }

      if (chapterMatches > 0) {
        totalMatches += chapterMatches;
        results.push({
          chapterIndex: chMeta.index,
          chapterTitle: titleText || `Bölüm ${chMeta.index + 1}`,
          matchCount: chapterMatches,
          snippets
        });
      }

      scanned++;
    }

    options?.onProgress?.({ scanned, total });
    if (batchStart + BATCH_SIZE < total) {
      await new Promise((r) => window.setTimeout(r, 0));
    }
  }

  if (total === 0) {
    options?.onProgress?.({ scanned: 0, total: 0 });
  }

  return {
    results,
    totalMatches,
    scannedChapters: total,
    durationMs: Math.round(performance.now() - startedAt)
  };
}
