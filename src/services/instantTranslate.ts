import type { ChapterContent, ChapterMeta } from '../types';
import { apiFetch } from '../utils/apiAuth';
import { sanitizeChapterHtml } from '../utils/htmlSanitizer';
import * as FenrirDB from './db';

export type InstantTranslateProvider =
  | 'google-post'
  | 'google-mobile'
  | 'mymemory'
  | 'permanent';

export interface InstantChapterTranslation {
  bookId: string;
  chapterIndex: number;
  translatedTitle: string;
  translatedParagraphs: string[];
  translatedHtml: string;
  provider: InstantTranslateProvider;
  fromCache: boolean;
  fromOriginal: boolean;
  isPermanent: boolean;
}

export interface GetInstantTranslationOptions {
  forceFromOriginal?: boolean;
  signal?: AbortSignal;
  targetLang?: string;
}

interface CacheEntry {
  bookId: string;
  chapterIndex: number;
  translatedTitle: string;
  translatedParagraphs: string[];
  translatedHtml: string;
  provider: Exclude<InstantTranslateProvider, 'permanent'>;
  fromOriginal: boolean;
  cachedAt: number;
}

type ChapterStructureToken =
  | { kind: 'text'; text: string; textIndex: number; tagName: string }
  | { kind: 'img'; imgHtml: string };

const INSTANT_TRANSLATE_ENABLED_KEY = 'oblivion_instant_translate_enabled';
const MAX_CACHED_CHAPTERS = 40;
const CLIENT_REQUEST_TIMEOUT_MS = 45_000;

const memoryCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<InstantChapterTranslation>>();
const forcedOriginalChapters = new Set<string>();

const enabledListeners = new Set<(enabled: boolean) => void>();
const forcedOriginalListeners = new Set<
  (event: { bookId: string; chapterIndex: number; active: boolean }) => void
>();

function makeCacheKey(bookId: string, chapterIndex: number, forceFromOriginal: boolean): string {
  return `${bookId}:${chapterIndex}:${forceFromOriginal ? 'orig' : 'cur'}`;
}

function makeForcedKey(bookId: string, chapterIndex: number): string {
  return `${bookId}:${chapterIndex}`;
}

export function isInstantTranslateEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(INSTANT_TRANSLATE_ENABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function getInstantTranslateEnabled(): boolean {
  return isInstantTranslateEnabled();
}

export function setInstantTranslateEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  const prev = isInstantTranslateEnabled();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(INSTANT_TRANSLATE_ENABLED_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore storage write errors
    }
  }
  if (prev !== next) {
    for (const listener of enabledListeners) {
      try {
        listener(next);
      } catch {
        // Isolate listener failures
      }
    }
  }
}

export function subscribeInstantTranslate(listener: (enabled: boolean) => void): () => void {
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
  };
}

export function isChapterForcedOriginalMode(bookId: string, chapterIndex: number): boolean {
  if (!bookId || !Number.isFinite(chapterIndex)) return false;
  return forcedOriginalChapters.has(makeForcedKey(bookId, chapterIndex));
}

export function setChapterForcedOriginalMode(
  bookId: string,
  chapterIndex: number,
  active: boolean
): void {
  if (!bookId || !Number.isFinite(chapterIndex)) return;
  const key = makeForcedKey(bookId, chapterIndex);
  const next = Boolean(active);
  const prev = forcedOriginalChapters.has(key);
  if (next) {
    forcedOriginalChapters.add(key);
  } else {
    forcedOriginalChapters.delete(key);
  }
  if (prev !== next) {
    for (const listener of forcedOriginalListeners) {
      try {
        listener({ bookId, chapterIndex, active: next });
      } catch {
        // Isolate listener failures
      }
    }
  }
}

export function subscribeForcedOriginalMode(
  listener: (event: { bookId: string; chapterIndex: number; active: boolean }) => void
): () => void {
  forcedOriginalListeners.add(listener);
  return () => {
    forcedOriginalListeners.delete(listener);
  };
}

export function isChapterPermanentlyTranslated(
  chapter:
    | Pick<ChapterContent, 'isTranslated' | 'status' | 'translationStatus'>
    | Pick<ChapterMeta, 'isTranslated' | 'status' | 'translationStatus'>
    | null
    | undefined
): boolean {
  if (!chapter) return false;
  return Boolean(
    chapter.isTranslated ||
      chapter.status === 'translated' ||
      chapter.translationStatus === 'translated'
  );
}

function readCacheEntry(cacheKey: string): CacheEntry | null {
  const found = memoryCache.get(cacheKey);
  if (!found) return null;
  // Refresh LRU recency
  memoryCache.delete(cacheKey);
  memoryCache.set(cacheKey, found);
  return found;
}

function writeCacheEntry(cacheKey: string, entry: CacheEntry): void {
  memoryCache.delete(cacheKey);
  memoryCache.set(cacheKey, entry);
  while (memoryCache.size > MAX_CACHED_CHAPTERS) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryCache.delete(oldestKey);
  }
}

export function getCachedInstantTranslationForChapter(
  bookId: string,
  chapterIndex: number,
  forceFromOriginal = false
): InstantChapterTranslation | null {
  const key = makeCacheKey(bookId, chapterIndex, forceFromOriginal);
  const entry = readCacheEntry(key);
  if (!entry) return null;
  return {
    bookId: entry.bookId,
    chapterIndex: entry.chapterIndex,
    translatedTitle: entry.translatedTitle,
    translatedParagraphs: entry.translatedParagraphs,
    translatedHtml: entry.translatedHtml,
    provider: entry.provider,
    fromCache: true,
    fromOriginal: entry.fromOriginal,
    isPermanent: false
  };
}

export function clearInstantTranslationCacheForChapter(
  bookId: string,
  chapterIndex: number
): void {
  if (!bookId || !Number.isFinite(chapterIndex)) return;
  memoryCache.delete(makeCacheKey(bookId, chapterIndex, false));
  memoryCache.delete(makeCacheKey(bookId, chapterIndex, true));
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractChapterStructure(contentHtmlOrText: string): {
  tokens: ChapterStructureToken[];
  paragraphs: string[];
} {
  const raw = typeof contentHtmlOrText === 'string' ? contentHtmlOrText.trim() : '';
  const tokens: ChapterStructureToken[] = [];
  const paragraphs: string[] = [];

  if (!raw) {
    return { tokens, paragraphs };
  }

  const sanitized = sanitizeChapterHtml(raw, {
    allowInternalImageRefs: true,
    allowLocalBlobUrls: false
  });

  if (typeof DOMParser !== 'undefined' && /<[a-z][\s\S]*>/i.test(sanitized)) {
    try {
      const doc = new DOMParser().parseFromString(`<div>${sanitized}</div>`, 'text/html');
      const container = doc.body.firstElementChild as HTMLElement | null;
      if (container) {
        const candidates = Array.from(
          container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote, img')
        ).filter((node) => {
          if (node.tagName === 'IMG') return true;
          if (node.parentElement?.closest('blockquote, li') && node.tagName === 'P') {
            return false;
          }
          return (node.textContent || '').trim().length > 0;
        });

        for (const node of candidates) {
          if (node.tagName === 'IMG') {
            tokens.push({ kind: 'img', imgHtml: node.outerHTML });
            continue;
          }
          const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          const textIndex = paragraphs.length;
          paragraphs.push(text);
          const safeTag = /^(H[1-4]|BLOCKQUOTE)$/.test(node.tagName)
            ? node.tagName.toLowerCase()
            : 'p';
          tokens.push({ kind: 'text', text, textIndex, tagName: safeTag });
        }

        if (paragraphs.length > 0 || tokens.length > 0) {
          return { tokens, paragraphs };
        }
      }
    } catch {
      // Fall back to plain-text splitting below
    }
  }

  const plainLines = raw
    .replace(/<\/(?:p|div|h[1-6]|blockquote|li)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .split(/\n{2,}/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  for (const line of plainLines) {
    const textIndex = paragraphs.length;
    paragraphs.push(line);
    tokens.push({ kind: 'text', text: line, textIndex, tagName: 'p' });
  }

  return { tokens, paragraphs };
}

function buildSafeTranslatedHtml(
  tokens: ChapterStructureToken[],
  translatedParagraphs: string[]
): string {
  const parts: string[] = [];

  for (const token of tokens) {
    if (token.kind === 'img') {
      parts.push(`<p>${token.imgHtml}</p>`);
      continue;
    }
    const translated = (translatedParagraphs[token.textIndex] ?? token.text).trim();
    if (!translated) continue;
    const tag = token.tagName;
    parts.push(`<${tag}>${escapeHtml(translated)}</${tag}>`);
  }

  return sanitizeChapterHtml(parts.join('\n'), {
    allowInternalImageRefs: true,
    allowLocalBlobUrls: false
  });
}

function normalizeProvider(raw: unknown): Exclude<InstantTranslateProvider, 'permanent'> {
  if (raw === 'google-mobile') return 'google-mobile';
  if (raw === 'mymemory') return 'mymemory';
  return 'google-post';
}

function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export async function getInstantTranslationForChapter(
  bookId: string,
  chapter: ChapterContent,
  options?: GetInstantTranslationOptions
): Promise<InstantChapterTranslation> {
  const forceFromOriginal = Boolean(options?.forceFromOriginal);
  const chapterIndex = chapter.index;
  const isPerm = isChapterPermanentlyTranslated(chapter);

  // Normal mode on permanently AI-translated chapters: return existing Turkish text directly, zero network calls
  if (!forceFromOriginal && isPerm) {
    const { paragraphs } = extractChapterStructure(chapter.content || '');
    const safeHtml = sanitizeChapterHtml(chapter.content || '', {
      allowInternalImageRefs: true,
      allowLocalBlobUrls: false
    });
    return {
      bookId,
      chapterIndex,
      translatedTitle: (chapter.title || '').trim(),
      translatedParagraphs: paragraphs,
      translatedHtml: safeHtml,
      provider: 'permanent',
      fromCache: true,
      fromOriginal: false,
      isPermanent: true
    };
  }

  const cacheKey = makeCacheKey(bookId, chapterIndex, forceFromOriginal);
  const cached = getCachedInstantTranslationForChapter(bookId, chapterIndex, forceFromOriginal);
  if (cached) {
    return cached;
  }

  // Deduplicate concurrent requests across ReaderScreen, GlobalTts, and Prefetch
  const existing = inFlightRequests.get(cacheKey);
  if (existing) {
    return raceWithAbortSignal(existing, options?.signal);
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Anlık çeviri için internet bağlantısı gerekir.');
  }

  const sharedPromise = (async (): Promise<InstantChapterTranslation> => {
    let sourceTitle = (chapter.title || '').trim();
    let sourceContent = chapter.content || '';

    if (forceFromOriginal) {
      // Strictly read-only DB access — NEVER modifies IndexedDB isTranslated or chapter content
      const origRecord = await FenrirDB.getChapterOriginal(bookId, chapterIndex);
      if (!origRecord || !origRecord.originalContent?.trim()) {
        throw new Error('Bu bölüm için kayıtlı orijinal metin bulunamadı.');
      }
      sourceTitle = (origRecord.originalTitle || chapter.title || '').trim();
      sourceContent = origRecord.originalContent;
    }

    const { tokens, paragraphs } = extractChapterStructure(sourceContent);

    if (paragraphs.length === 0 && !sourceTitle) {
      return {
        bookId,
        chapterIndex,
        translatedTitle: sourceTitle,
        translatedParagraphs: [],
        translatedHtml: sanitizeChapterHtml(sourceContent, {
          allowInternalImageRefs: true,
          allowLocalBlobUrls: false
        }),
        provider: 'google-post',
        fromCache: false,
        fromOriginal: forceFromOriginal,
        isPermanent: false
      };
    }

    const controller = new AbortController();
    const timeoutId =
      typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), CLIENT_REQUEST_TIMEOUT_MS)
        : null;

    try {
      const res = await apiFetch('/api/v2/translate/instant', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ...(sourceTitle ? { title: sourceTitle } : {}),
          paragraphs,
          targetLang: options?.targetLang || 'tr'
        }),
        signal: controller.signal
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        translatedTitle?: string | null;
        translatedParagraphs?: unknown;
        provider?: unknown;
        error?: string;
        detail?: string;
      };

      if (!res.ok || !data.ok || !Array.isArray(data.translatedParagraphs)) {
        const message = data.error || `Anlık çeviri alınamadı (HTTP ${res.status}).`;
        throw new Error(message);
      }

      const translatedParagraphs = paragraphs.map((orig, idx) => {
        const candidate = (data.translatedParagraphs as unknown[])[idx];
        return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : orig;
      });

      const translatedTitle =
        typeof data.translatedTitle === 'string' && data.translatedTitle.trim()
          ? data.translatedTitle.trim()
          : sourceTitle;

      const provider = normalizeProvider(data.provider);
      const translatedHtml = buildSafeTranslatedHtml(tokens, translatedParagraphs);

      writeCacheEntry(cacheKey, {
        bookId,
        chapterIndex,
        translatedTitle,
        translatedParagraphs,
        translatedHtml,
        provider,
        fromOriginal: forceFromOriginal,
        cachedAt: Date.now()
      });

      return {
        bookId,
        chapterIndex,
        translatedTitle,
        translatedParagraphs,
        translatedHtml,
        provider,
        fromCache: false,
        fromOriginal: forceFromOriginal,
        isPermanent: false
      };
    } catch (err) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Anlık çeviri için internet bağlantısı gerekir.');
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Anlık çeviri isteği zaman aşımına uğradı.');
      }
      throw err instanceof Error ? err : new Error('Anlık çeviri yapılamadı.');
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    }
  })();

  inFlightRequests.set(cacheKey, sharedPromise);
  sharedPromise
    .finally(() => {
      if (inFlightRequests.get(cacheKey) === sharedPromise) {
        inFlightRequests.delete(cacheKey);
      }
    })
    .catch(() => {
      // Prevent unhandled rejection when caller aborts before shared promise settles
    });

  return raceWithAbortSignal(sharedPromise, options?.signal);
}

export async function prefetchInstantTranslation(
  bookId: string,
  nextChapter: ChapterContent | null | undefined
): Promise<void> {
  if (!bookId || !nextChapter) return;
  if (!isInstantTranslateEnabled()) return;
  if (isChapterPermanentlyTranslated(nextChapter)) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const cacheKey = makeCacheKey(bookId, nextChapter.index, false);
  if (memoryCache.has(cacheKey) || inFlightRequests.has(cacheKey)) {
    return;
  }

  try {
    await getInstantTranslationForChapter(bookId, nextChapter, {
      forceFromOriginal: false
    });
  } catch {
    // Best-effort silent background prefetch
  }
}
