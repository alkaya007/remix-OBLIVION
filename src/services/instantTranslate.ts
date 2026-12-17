import { apiFetch } from '../utils/apiAuth';
import { sanitizeChapterHtml } from '../utils/htmlSanitizer';

export type InstantTranslateProvider = 'google-translate' | 'fallback';

export interface InstantChapterTranslation {
  chapterId: string;
  translatedTitle: string | null;
  translatedParagraphs: string[];
  translatedHtml: string;
  provider: InstantTranslateProvider;
  fromCache: boolean;
}

interface StoredCacheEntry {
  chapterId: string;
  translatedTitle: string | null;
  translatedParagraphs: string[];
  provider: InstantTranslateProvider;
  cachedAt: number;
}

const INSTANT_TRANSLATE_ENABLED_KEY = 'oblivion_instant_translate_enabled';
const INSTANT_TRANSLATE_CACHE_KEY = 'oblivion_instant_translate_cache_v1';
const MAX_CACHED_CHAPTERS = 30;
const CLIENT_INSTANT_TIMEOUT_MS = 30_000;

const memoryCache = new Map<string, StoredCacheEntry>();
const inFlightRequests = new Map<string, Promise<InstantChapterTranslation>>();
let sessionHydrated = false;

export function getInstantTranslateEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(INSTANT_TRANSLATE_ENABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setInstantTranslateEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(INSTANT_TRANSLATE_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage write errors
  }
}

function hydrateSessionCache(): void {
  if (sessionHydrated || typeof window === 'undefined') return;
  sessionHydrated = true;
  try {
    const raw = window.sessionStorage.getItem(INSTANT_TRANSLATE_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed.slice(-MAX_CACHED_CHAPTERS)) {
      if (
        item &&
        typeof item === 'object' &&
        typeof item.chapterId === 'string' &&
        Array.isArray(item.translatedParagraphs)
      ) {
        const entry: StoredCacheEntry = {
          chapterId: item.chapterId,
          translatedTitle: typeof item.translatedTitle === 'string' ? item.translatedTitle : null,
          translatedParagraphs: item.translatedParagraphs.filter(
            (p: unknown): p is string => typeof p === 'string'
          ),
          provider: item.provider === 'fallback' ? 'fallback' : 'google-translate',
          cachedAt: typeof item.cachedAt === 'number' ? item.cachedAt : Date.now(),
        };
        memoryCache.set(entry.chapterId, entry);
      }
    }
  } catch {
    // Ignore corrupt sessionStorage
  }
}

function persistSessionCache(): void {
  if (typeof window === 'undefined') return;
  const entries = Array.from(memoryCache.values()).slice(-MAX_CACHED_CHAPTERS);
  try {
    window.sessionStorage.setItem(INSTANT_TRANSLATE_CACHE_KEY, JSON.stringify(entries));
  } catch {
    // Trim aggressively if sessionStorage quota is tight
    try {
      window.sessionStorage.setItem(
        INSTANT_TRANSLATE_CACHE_KEY,
        JSON.stringify(entries.slice(-10))
      );
    } catch {
      // Memory cache still works seamlessly
    }
  }
}

function readCacheEntry(cacheKey: string): StoredCacheEntry | null {
  hydrateSessionCache();
  const found = memoryCache.get(cacheKey);
  if (!found) return null;
  // Refresh LRU recency
  memoryCache.delete(cacheKey);
  memoryCache.set(cacheKey, found);
  return found;
}

function writeCacheEntry(entry: StoredCacheEntry): void {
  hydrateSessionCache();
  memoryCache.delete(entry.chapterId);
  memoryCache.set(entry.chapterId, entry);
  while (memoryCache.size > MAX_CACHED_CHAPTERS) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryCache.delete(oldestKey);
  }
  persistSessionCache();
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type ChapterStructureToken =
  | { kind: 'text'; text: string; textIndex: number; tagName: string }
  | { kind: 'img'; imgHtml: string };

function extractChapterStructure(contentHtmlOrText: string): {
  tokens: ChapterStructureToken[];
  paragraphs: string[];
  allowedBlobUrls: Set<string>;
} {
  const raw = typeof contentHtmlOrText === 'string' ? contentHtmlOrText.trim() : '';
  const allowedBlobUrls = new Set<string>();
  const tokens: ChapterStructureToken[] = [];
  const paragraphs: string[] = [];

  if (!raw) {
    return { tokens, paragraphs, allowedBlobUrls };
  }

  const blobMatches = raw.match(/blob:https?:\/\/[^\s"'<>]+/gi);
  if (blobMatches) {
    blobMatches.forEach((url) => allowedBlobUrls.add(url));
  }

  const sanitized = sanitizeChapterHtml(raw, {
    allowInternalImageRefs: true,
    allowLocalBlobUrls: true,
    allowedBlobUrls,
  });

  if (typeof DOMParser !== 'undefined' && /<[a-z][\s\S]*>/i.test(sanitized)) {
    try {
      const doc = new DOMParser().parseFromString(`<div>${sanitized}</div>`, 'text/html');
      const container = doc.body.firstElementChild as HTMLElement | null;
      if (container) {
        const candidates = Array.from(
          container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote, img')
        ).filter((node) => {
          if (node.tagName === 'IMG') {
            return true;
          }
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
          return { tokens, paragraphs, allowedBlobUrls };
        }
      }
    } catch {
      // Fallback to plain text splitting below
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

  return { tokens, paragraphs, allowedBlobUrls };
}

function buildSafeTranslatedHtml(
  tokens: ChapterStructureToken[],
  translatedParagraphs: string[],
  allowedBlobUrls: Set<string>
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
    allowInternalImageRefs: false,
    allowLocalBlobUrls: true,
    allowedBlobUrls,
  });
}

function computeContentFingerprint(title: string, content: string): string {
  const sample = `${title.length}:${content.length}:${content.slice(0, 64)}:${content.slice(-64)}`;
  let hash = 5381;
  for (let i = 0; i < sample.length; i++) {
    hash = ((hash << 5) + hash + sample.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

export function buildInstantTranslationCacheKey(
  chapterId: string,
  title: string,
  contentHtmlOrText: string
): string {
  return `${chapterId}#${computeContentFingerprint(title || '', contentHtmlOrText || '')}`;
}

export function getCachedInstantTranslation(
  chapterId: string,
  title: string,
  contentHtmlOrText: string
): InstantChapterTranslation | null {
  const cacheKey = buildInstantTranslationCacheKey(chapterId, title, contentHtmlOrText);
  const entry = readCacheEntry(cacheKey);
  if (!entry) return null;

  const { tokens, allowedBlobUrls } = extractChapterStructure(contentHtmlOrText);
  const translatedHtml = buildSafeTranslatedHtml(
    tokens,
    entry.translatedParagraphs,
    allowedBlobUrls
  );

  return {
    chapterId,
    translatedTitle: entry.translatedTitle,
    translatedParagraphs: entry.translatedParagraphs,
    translatedHtml,
    provider: entry.provider,
    fromCache: true,
  };
}

export async function instantTranslateChapter(
  chapterId: string,
  title: string,
  contentHtmlOrText: string,
  options?: { signal?: AbortSignal; targetLang?: string }
): Promise<InstantChapterTranslation> {
  const cacheKey = buildInstantTranslationCacheKey(chapterId, title, contentHtmlOrText);
  const cached = getCachedInstantTranslation(chapterId, title, contentHtmlOrText);
  if (cached) {
    return cached;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Anlık çeviri için internet bağlantısı gerekir.');
  }

  const existing = inFlightRequests.get(cacheKey);
  if (existing) {
    return existing;
  }

  const runPromise = (async (): Promise<InstantChapterTranslation> => {
    const { tokens, paragraphs, allowedBlobUrls } = extractChapterStructure(contentHtmlOrText);
    const cleanTitle = (title || '').trim();

    if (paragraphs.length === 0 && !cleanTitle) {
      return {
        chapterId,
        translatedTitle: cleanTitle || null,
        translatedParagraphs: [],
        translatedHtml: sanitizeChapterHtml(contentHtmlOrText, {
          allowInternalImageRefs: false,
          allowLocalBlobUrls: true,
          allowedBlobUrls,
        }),
        provider: 'google-translate',
        fromCache: false,
      };
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = window.setTimeout(() => controller.abort(), CLIENT_INSTANT_TIMEOUT_MS);

    try {
      const res = await apiFetch('/api/v2/translate/instant', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...(cleanTitle ? { title: cleanTitle } : {}),
          paragraphs,
          targetLang: options?.targetLang || 'tr',
        }),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        translatedTitle?: string | null;
        translatedParagraphs?: unknown;
        provider?: InstantTranslateProvider;
        error?: string;
      };

      if (!res.ok || !data.ok || !Array.isArray(data.translatedParagraphs)) {
        throw new Error(
          data.error || `Anlık çeviri alınamadı (HTTP ${res.status}).`
        );
      }

      const translatedParagraphs = paragraphs.map((orig, idx) => {
        const candidate = (data.translatedParagraphs as unknown[])[idx];
        return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : orig;
      });

      const translatedTitle =
        typeof data.translatedTitle === 'string' && data.translatedTitle.trim()
          ? data.translatedTitle.trim()
          : cleanTitle || null;

      const provider: InstantTranslateProvider =
        data.provider === 'fallback' ? 'fallback' : 'google-translate';

      writeCacheEntry({
        chapterId: cacheKey,
        translatedTitle,
        translatedParagraphs,
        provider,
        cachedAt: Date.now(),
      });

      const translatedHtml = buildSafeTranslatedHtml(
        tokens,
        translatedParagraphs,
        allowedBlobUrls
      );

      return {
        chapterId,
        translatedTitle,
        translatedParagraphs,
        translatedHtml,
        provider,
        fromCache: false,
      };
    } catch (err) {
      if (options?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Anlık çeviri için internet bağlantısı gerekir.');
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Anlık çeviri isteği zaman aşımına uğradı.');
      }
      throw err instanceof Error ? err : new Error('Anlık çeviri yapılamadı.');
    } finally {
      window.clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onExternalAbort);
    }
  })();

  inFlightRequests.set(cacheKey, runPromise);
  try {
    return await runPromise;
  } finally {
    if (inFlightRequests.get(cacheKey) === runPromise) {
      inFlightRequests.delete(cacheKey);
    }
  }
}

export function clearInstantTranslationCacheForChapter(chapterId: string): void {
  if (!chapterId) return;
  hydrateSessionCache();
  const exactPrefix = `${chapterId}#`;
  const origPrefix = `${chapterId}_orig#`;
  let removed = false;
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(exactPrefix) || key.startsWith(origPrefix)) {
      memoryCache.delete(key);
      removed = true;
    }
  }
  if (removed) {
    persistSessionCache();
  }
}
