import * as FenrirDB from './db';
import { extractParagraphPlainTexts } from './bookSearch';
import { hasConfiguredLocalKeys } from './localKeyPool';
import { apiFetch, buildApiHeaders } from '../utils/apiAuth';
import type { Book } from '../types';

const RECAP_ENABLED_KEY = 'oblivion_recap_enabled';
const RECAP_CACHE_KEY = 'oblivion_recap_cache_v1';

export interface RecapResult {
  headline: string;
  bullets: string[];
  cliffhanger: string;
  rangeLabel: string;
  chapterCount: number;
  generatedAt: number;
}

interface StoredRecapEntry extends RecapResult {
  cacheKey: string;
}

let cachedServerAvailability: boolean | null = null;

export async function checkRecapAvailability(): Promise<boolean> {
  if (hasConfiguredLocalKeys()) return true;
  if (cachedServerAvailability === true) return true;
  try {
    const res = await fetch('/api/summary/status', {
      headers: buildApiHeaders(undefined, '/api/summary/status')
    });
    if (res.status === 401) return false;
    if (!res.ok) return false;
    const data = (await res.json()) as { enabled?: boolean };
    cachedServerAvailability = Boolean(data?.enabled);
    return cachedServerAvailability;
  } catch {
    return false;
  }
}

export function loadRecapSettingEnabled(): boolean {
  try {
    return localStorage.getItem(RECAP_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveRecapSettingEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(RECAP_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export function computeRecapChapterRange(book: Book): {
  indices: number[];
  rangeLabel: string;
} {
  const total = Math.max(1, book.totalChapters || 1);
  const current = Math.max(0, Math.min(total - 1, book.currentChapterIndex || 0));

  // If the user hasn't started reading the current chapter much, summarize up to 5 chapters right before it
  let endIndex = current;
  if (current > 0 && (book.scrollProgress || 0) < 0.18) {
    endIndex = current - 1;
  }

  const startIndex = Math.max(0, endIndex - 4);
  const indices: number[] = [];
  for (let i = startIndex; i <= endIndex; i++) {
    indices.push(i);
  }

  const rangeLabel =
    startIndex === endIndex
      ? `${startIndex + 1}. Bölüm`
      : `${startIndex + 1}–${endIndex + 1}. Bölümler`;

  return { indices, rangeLabel };
}

function readCachedRecap(cacheKey: string): RecapResult | null {
  try {
    const raw = localStorage.getItem(RECAP_CACHE_KEY);
    if (!raw) return null;
    const list = JSON.parse(raw) as StoredRecapEntry[];
    if (!Array.isArray(list)) return null;
    const found = list.find((item) => item.cacheKey === cacheKey);
    return found || null;
  } catch {
    return null;
  }
}

function writeCachedRecap(cacheKey: string, result: RecapResult): void {
  try {
    const raw = localStorage.getItem(RECAP_CACHE_KEY);
    const list = raw ? ((JSON.parse(raw) as StoredRecapEntry[]) || []) : [];
    const filtered = Array.isArray(list)
      ? list.filter((item) => item && item.cacheKey !== cacheKey).slice(0, 14)
      : [];
    filtered.unshift({ ...result, cacheKey });
    localStorage.setItem(RECAP_CACHE_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore storage quota errors
  }
}

export async function generateBookRecap(
  book: Book,
  forceRefresh = false
): Promise<RecapResult> {
  const { indices, rangeLabel } = computeRecapChapterRange(book);
  const cacheKey = `${book.id}:${indices.join(',')}`;

  if (!forceRefresh) {
    const cached = readCachedRecap(cacheKey);
    if (cached) return cached;
  }

  const loadedChapters = await Promise.all(
    indices.map((idx) => FenrirDB.getChapter(book.id, idx))
  );

  const payloadChapters = loadedChapters
    .filter((ch): ch is NonNullable<typeof ch> => Boolean(ch))
    .map((ch) => ({
      index: ch.index,
      title: ch.title || `Bölüm ${ch.index + 1}`,
      text: extractParagraphPlainTexts(ch.content || '').join('\n')
    }))
    .filter((ch) => ch.text.length > 0);

  if (payloadChapters.length === 0) {
    throw new Error('Özetlenecek bölüm içeriği bulunamadı.');
  }

  const currentChapterNumber = Math.min(
    Math.max(1, book.totalChapters || 1),
    (book.currentChapterIndex || 0) + 1
  );

  const res = await apiFetch('/api/summary/recap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bookTitle: book.title,
      currentChapterLabel: `Bölüm ${currentChapterNumber} / ${book.totalChapters}`,
      chapters: payloadChapters
    })
  });

  const data = (await res.json().catch(() => ({}))) as {
    headline?: string;
    bullets?: string[];
    cliffhanger?: string;
    error?: string;
  };

  if (!res.ok || !Array.isArray(data.bullets)) {
    throw new Error(data.error || 'Bölüm özeti oluşturulamadı.');
  }

  const result: RecapResult = {
    headline: data.headline || `${rangeLabel} Özeti`,
    bullets: data.bullets,
    cliffhanger: data.cliffhanger || '',
    rangeLabel,
    chapterCount: payloadChapters.length,
    generatedAt: Date.now()
  };

  writeCachedRecap(cacheKey, result);
  return result;
}

const RECAP_INTRO_ENABLED_KEY = 'oblivion_recap_intro_enabled';
const RECAP_INTRO_CACHE_KEY = 'oblivion_recap_intro_cache_v1';

export interface RecapIntroResult {
  summaryText: string;
  sentences: string[];
  chapterLabel: string;
  usedAi: boolean;
}

interface StoredRecapIntroEntry extends RecapIntroResult {
  cacheKey: string;
}

export function loadRecapIntroEnabled(): boolean {
  try {
    return localStorage.getItem(RECAP_INTRO_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveRecapIntroEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(RECAP_INTRO_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

function readCachedRecapIntro(cacheKey: string): RecapIntroResult | null {
  try {
    const raw = localStorage.getItem(RECAP_INTRO_CACHE_KEY);
    if (!raw) return null;
    const list = JSON.parse(raw) as StoredRecapIntroEntry[];
    if (!Array.isArray(list)) return null;
    const found = list.find((item) => item.cacheKey === cacheKey);
    return found || null;
  } catch {
    return null;
  }
}

function writeCachedRecapIntro(cacheKey: string, result: RecapIntroResult): void {
  try {
    const raw = localStorage.getItem(RECAP_INTRO_CACHE_KEY);
    const list = raw ? ((JSON.parse(raw) as StoredRecapIntroEntry[]) || []) : [];
    const filtered = Array.isArray(list)
      ? list.filter((item) => item && item.cacheKey !== cacheKey).slice(0, 18)
      : [];
    filtered.unshift({ ...result, cacheKey });
    localStorage.setItem(RECAP_INTRO_CACHE_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearBookRecapCaches(bookId: string): void {
  if (!bookId) return;
  const prefix = `${bookId}:`;
  for (const storageKey of [RECAP_CACHE_KEY, RECAP_INTRO_CACHE_KEY]) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const list = JSON.parse(raw) as Array<{ cacheKey?: string }>;
      if (!Array.isArray(list)) continue;
      const filtered = list.filter(
        (item) => item && typeof item.cacheKey === 'string' && !item.cacheKey.startsWith(prefix)
      );
      if (filtered.length !== list.length) {
        localStorage.setItem(storageKey, JSON.stringify(filtered));
      }
    } catch {
      // Ignore storage errors
    }
  }
}

function buildExtractiveThreeSentenceRecap(
  paragraphs: string[],
  chapterLabel: string
): { sentences: string[]; summaryText: string } {
  const cleanParas = paragraphs
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length >= 24);

  if (cleanParas.length === 0) {
    const fallback = `${chapterLabel} kapsamında ana hikaye akışı ilerlemişti. Şimdi kaldığınız yerden devam ediyoruz.`;
    return { sentences: [fallback], summaryText: fallback };
  }

  const pickIndices =
    cleanParas.length === 1
      ? [0]
      : cleanParas.length === 2
      ? [0, 1]
      : [0, Math.floor(cleanParas.length / 2), cleanParas.length - 1];

  const sentences: string[] = [];
  for (let idx = 0; idx < pickIndices.length; idx++) {
    const rawPara = cleanParas[pickIndices[idx]];
    const firstSentenceMatch = rawPara.match(/^[^.!?…]+[.!?…]+/);
    let snippet = firstSentenceMatch ? firstSentenceMatch[0].trim() : rawPara;
    if (snippet.length > 180) {
      snippet = `${snippet.slice(0, 175).trim()}…`;
    }
    if (idx === 0 && !/^önceki bölümde/i.test(snippet)) {
      snippet = `Önceki bölümde: ${snippet}`;
    }
    sentences.push(snippet);
  }

  return {
    sentences,
    summaryText: sentences.join(' ')
  };
}

export async function generateRecapIntro(
  book: Book,
  currentChapterIndex: number,
  lastParagraphIndex?: number
): Promise<RecapIntroResult> {
  const usePreviousChapter =
    currentChapterIndex > 0 && ((book.scrollProgress || 0) < 0.25 || (lastParagraphIndex || 0) <= 2);
  const targetChapterIdx = usePreviousChapter ? currentChapterIndex - 1 : currentChapterIndex;
  const paragraphBucket = usePreviousChapter ? 0 : Math.floor((lastParagraphIndex || 0) / 5);
  const cacheKey = `${book.id}:${targetChapterIdx}:${paragraphBucket}`;

  const cached = readCachedRecapIntro(cacheKey);
  if (cached) return cached;

  const chapter = await FenrirDB.getChapter(book.id, targetChapterIdx);
  if (!chapter) {
    throw new Error('Özetlenecek önceki bölüm bulunamadı.');
  }

  const allParagraphs = extractParagraphPlainTexts(chapter.content || '');
  const relevantParagraphs = usePreviousChapter
    ? allParagraphs
    : allParagraphs.slice(0, Math.max(3, (lastParagraphIndex || 0) + 1));

  const chapterLabel = chapter.title || `Bölüm ${targetChapterIdx + 1}`;
  const fullText = relevantParagraphs.join('\n').slice(0, 15000);

  if (fullText.trim().length > 0) {
    try {
      const available = await checkRecapAvailability();
      if (available) {
        const res = await apiFetch('/api/summary/recap-intro', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookTitle: book.title,
            chapterTitle: chapterLabel,
            text: fullText
          })
        });
        if (res.ok) {
          const data = (await res.json()) as {
            sentences?: string[];
            summaryText?: string;
          };
          if (Array.isArray(data.sentences) && data.sentences.length > 0) {
            const result: RecapIntroResult = {
              sentences: data.sentences.slice(0, 3),
              summaryText: data.summaryText || data.sentences.slice(0, 3).join(' '),
              chapterLabel,
              usedAi: true
            };
            writeCachedRecapIntro(cacheKey, result);
            return result;
          }
        }
      }
    } catch {
      // Fall back gracefully to local extractive summary
    }
  }

  const extractive = buildExtractiveThreeSentenceRecap(relevantParagraphs, chapterLabel);
  const fallbackResult: RecapIntroResult = {
    sentences: extractive.sentences,
    summaryText: extractive.summaryText,
    chapterLabel,
    usedAi: false
  };
  writeCachedRecapIntro(cacheKey, fallbackResult);
  return fallbackResult;
}
