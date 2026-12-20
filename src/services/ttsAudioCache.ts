const TTS_CACHE_NAME = 'oblivion-tts-audio-v1';
const TTS_CACHE_INDEX_KEY = 'oblivion_tts_cache_index_v1';
const MAX_CACHE_BYTES = 120 * 1024 * 1024; // 120 MB LRU hard cap
const TARGET_AFTER_EVICT_BYTES = 104 * 1024 * 1024; // Leave ~16 MB headroom after LRU eviction
const MAX_ORPHAN_ENTRIES = 120;

export interface CachedChapterMeta {
  bookId: string;
  chapterId: string;
  chapterTitle: string;
  chunkKeys: string[];
  totalChunks: number;
  cachedChunks: number;
  byteSize: number;
  updatedAt: number;
}

interface OrphanAudioEntry {
  key: string;
  byteSize: number;
  updatedAt: number;
}

interface TtsCacheIndexStore {
  version: 1;
  chapters: Record<string, CachedChapterMeta>;
  orphans: Record<string, OrphanAudioEntry>;
}

export interface TtsCachePutMeta {
  bookId?: string;
  chapterId?: string;
  chapterTitle?: string;
  totalChunks?: number;
}

export interface TtsCacheStats {
  totalBytes: number;
  totalMb: number;
  maxMb: number;
  cachedChapters: number;
  partialChapters: number;
  totalChunks: number;
  supported: boolean;
}

// Live playback priority tracker (kept in leaf module to prevent circular imports)
const LIVE_TTS_PRIORITY_COOLDOWN_MS = 380;
let liveTtsFetchCount = 0;
let lastLiveTtsFetchEndedAt = 0;

export function notifyLiveTtsFetchStart(): void {
  liveTtsFetchCount += 1;
}

export function notifyLiveTtsFetchEnd(): void {
  liveTtsFetchCount = Math.max(0, liveTtsFetchCount - 1);
  lastLiveTtsFetchEndedAt = Date.now();
}

export function isLiveTtsBusy(): boolean {
  if (liveTtsFetchCount > 0) return true;
  return Date.now() - lastLiveTtsFetchEndedAt < LIVE_TTS_PRIORITY_COOLDOWN_MS;
}

type CacheListener = () => void;
const cacheListeners = new Set<CacheListener>();

function emitCacheChange(): void {
  cacheListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Never propagate subscriber errors
    }
  });
}

export function subscribeTtsAudioCache(listener: CacheListener): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

export function isTtsAudioCacheSupported(): boolean {
  try {
    return typeof window !== 'undefined' && 'caches' in window && typeof caches.open === 'function';
  } catch {
    return false;
  }
}

/**
 * Deterministic 64-bit FNV-1a (two independent 32-bit hashes) + length hex fingerprint.
 * Pure synchronous JS — works identically across HTTP/HTTPS/offline contexts.
 */
function hashStringDeterministic(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  const lenHex = input.length.toString(16);
  return `${part1}${part2}_${lenHex}`;
}

/**
 * Builds a deterministic virtual Cache API URL for a given voice, pitch, and text chunk.
 * Note: playback rate is applied client-side via HTMLAudioElement.playbackRate so audio bytes
 * remain identical across speed changes (0.75x..4x).
 */
export function buildTtsCacheUrl(params: {
  voice: string;
  pitch?: string;
  rate?: number;
  text: string;
}): string {
  const voice = String(params.voice || '').trim();
  const normalizedPitch = voice === 'cloud:free-tr' ? '' : String(params.pitch || 'vadi').trim();
  const normalizedText = String(params.text || '').replace(/\s+/g, ' ').trim();
  // Keep optional rate parameter accepted in signature while reusing identical audio bytes across playbackRate
  const rateTag = typeof params.rate === 'number' && Number.isFinite(params.rate) ? 'r1' : 'r1';
  const fingerprint = hashStringDeterministic(`${voice}|${normalizedPitch}|${rateTag}|${normalizedText}`);
  return `https://oblivion.local/tts-cache/${fingerprint}`;
}

function createEmptyIndex(): TtsCacheIndexStore {
  return { version: 1, chapters: {}, orphans: {} };
}

function makeChapterCompositeKey(bookId: string, chapterId: string): string {
  return `${bookId}::${chapterId}`;
}

function readIndex(): TtsCacheIndexStore {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return createEmptyIndex();
    }
    const raw = window.localStorage.getItem(TTS_CACHE_INDEX_KEY);
    if (!raw) return createEmptyIndex();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return createEmptyIndex();
    const obj = parsed as Partial<TtsCacheIndexStore>;
    return {
      version: 1,
      chapters: obj.chapters && typeof obj.chapters === 'object' ? obj.chapters : {},
      orphans: obj.orphans && typeof obj.orphans === 'object' ? obj.orphans : {}
    };
  } catch {
    return createEmptyIndex();
  }
}

function writeIndex(store: TtsCacheIndexStore): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(TTS_CACHE_INDEX_KEY, JSON.stringify(store));
  } catch {
    // Ignore localStorage quota / private mode failures
  }
}

function computeTotalBytes(store: TtsCacheIndexStore): number {
  let total = 0;
  for (const ch of Object.values(store.chapters)) {
    if (ch && typeof ch.byteSize === 'number' && Number.isFinite(ch.byteSize)) {
      total += Math.max(0, ch.byteSize);
    }
  }
  for (const orph of Object.values(store.orphans)) {
    if (orph && typeof orph.byteSize === 'number' && Number.isFinite(orph.byteSize)) {
      total += Math.max(0, orph.byteSize);
    }
  }
  return total;
}

async function openAudioCache(): Promise<Cache | null> {
  try {
    if (!isTtsAudioCacheSupported()) return null;
    return await caches.open(TTS_CACHE_NAME);
  } catch {
    return null;
  }
}

export async function hasCachedAudioBlob(cacheUrl: string): Promise<boolean> {
  try {
    if (!cacheUrl) return false;
    const cache = await openAudioCache();
    if (!cache) return false;
    const match = await cache.match(cacheUrl);
    return Boolean(match);
  } catch {
    return false;
  }
}

export async function getCachedAudioBlob(cacheUrl: string): Promise<Blob | null> {
  try {
    if (!cacheUrl) return null;
    const cache = await openAudioCache();
    if (!cache) return null;
    const res = await cache.match(cacheUrl);
    if (!res) return null;
    const blob = await res.blob();
    if (!blob || blob.size === 0) return null;

    // Lightweight LRU touch on hit
    try {
      const store = readIndex();
      let touched = false;
      const now = Date.now();
      for (const ch of Object.values(store.chapters)) {
        if (ch && Array.isArray(ch.chunkKeys) && ch.chunkKeys.includes(cacheUrl)) {
          if (now - (ch.updatedAt || 0) > 15_000) {
            ch.updatedAt = now;
            touched = true;
          }
          break;
        }
      }
      if (!touched && store.orphans[cacheUrl] && now - store.orphans[cacheUrl].updatedAt > 15_000) {
        store.orphans[cacheUrl].updatedAt = now;
        touched = true;
      }
      if (touched) {
        writeIndex(store);
      }
    } catch {
      // LRU touch failure must never affect playback
    }

    return blob;
  } catch {
    return null;
  }
}

async function enforceLruBudget(
  cache: Cache,
  store: TtsCacheIndexStore,
  protectedCompositeKey?: string
): Promise<boolean> {
  try {
    let totalBytes = computeTotalBytes(store);
    if (totalBytes <= MAX_CACHE_BYTES) return false;

    let changed = false;

    // 1. Evict oldest orphan entries first
    const orphanEntries = Object.values(store.orphans).sort((a, b) => a.updatedAt - b.updatedAt);
    for (const orph of orphanEntries) {
      if (totalBytes <= TARGET_AFTER_EVICT_BYTES) break;
      try {
        await cache.delete(orph.key);
      } catch {
        // Ignore single delete error
      }
      totalBytes -= Math.max(0, orph.byteSize);
      delete store.orphans[orph.key];
      changed = true;
    }

    // 2. Evict oldest chapters (LRU)
    if (totalBytes > TARGET_AFTER_EVICT_BYTES) {
      const chapterEntries = Object.entries(store.chapters)
        .filter(([compKey]) => compKey !== protectedCompositeKey)
        .sort((a, b) => (a[1]?.updatedAt || 0) - (b[1]?.updatedAt || 0));

      for (const [compKey, chapter] of chapterEntries) {
        if (totalBytes <= TARGET_AFTER_EVICT_BYTES) break;
        const keys = Array.isArray(chapter?.chunkKeys) ? chapter.chunkKeys : [];
        for (const chunkUrl of keys) {
          try {
            await cache.delete(chunkUrl);
          } catch {
            // Ignore single delete error
          }
        }
        totalBytes -= Math.max(0, chapter?.byteSize || 0);
        delete store.chapters[compKey];
        changed = true;
      }
    }

    return changed;
  } catch {
    return false;
  }
}

export async function putCachedAudioBlob(
  cacheUrl: string,
  blob: Blob,
  meta?: TtsCachePutMeta
): Promise<boolean> {
  try {
    if (!cacheUrl || !blob || blob.size === 0) return false;
    const cache = await openAudioCache();
    if (!cache) return false;

    const protectedKey =
      meta?.bookId && meta?.chapterId
        ? makeChapterCompositeKey(meta.bookId, meta.chapterId)
        : undefined;

    const writeResponse = async (): Promise<void> => {
      const headers = new Headers({
        'Content-Type': blob.type || 'audio/mpeg',
        'Content-Length': String(blob.size)
      });
      await cache.put(cacheUrl, new Response(blob, { status: 200, headers }));
    };

    try {
      await writeResponse();
    } catch (err) {
      // Handle QuotaExceededError cleanly by evicting old chapters and retrying once
      const storeForEvict = readIndex();
      const chapterCount = Object.keys(storeForEvict.chapters).length;
      if (chapterCount > 1) {
        await evictOldChapters(Math.max(1, Math.floor(chapterCount / 2)));
      } else {
        await enforceLruBudget(cache, storeForEvict, protectedKey);
        writeIndex(storeForEvict);
      }
      try {
        await writeResponse();
      } catch {
        // Still out of quota — fail silently without ever throwing
        void err;
        return false;
      }
    }

    // Update lightweight metadata index in localStorage
    const store = readIndex();
    const now = Date.now();
    const size = Math.max(0, blob.size);

    if (meta?.bookId && meta?.chapterId) {
      const compKey = makeChapterCompositeKey(meta.bookId, meta.chapterId);
      const existing = store.chapters[compKey];
      const chunkKeys = existing && Array.isArray(existing.chunkKeys) ? [...existing.chunkKeys] : [];
      const alreadyTracked = chunkKeys.includes(cacheUrl);

      if (!alreadyTracked) {
        chunkKeys.push(cacheUrl);
      }

      // If this chunk was previously tracked as an orphan, migrate it to this chapter
      if (store.orphans[cacheUrl]) {
        delete store.orphans[cacheUrl];
      }

      const nextTotalChunks = Math.max(
        chunkKeys.length,
        meta.totalChunks || 0,
        existing?.totalChunks || 0
      );

      store.chapters[compKey] = {
        bookId: meta.bookId,
        chapterId: meta.chapterId,
        chapterTitle: meta.chapterTitle || existing?.chapterTitle || 'Bölüm',
        chunkKeys,
        totalChunks: nextTotalChunks,
        cachedChunks: chunkKeys.length,
        byteSize: alreadyTracked ? existing?.byteSize || size : (existing?.byteSize || 0) + size,
        updatedAt: now
      };
    } else {
      store.orphans[cacheUrl] = {
        key: cacheUrl,
        byteSize: size,
        updatedAt: now
      };
      // Keep orphan map bounded
      const orphanKeys = Object.keys(store.orphans);
      if (orphanKeys.length > MAX_ORPHAN_ENTRIES) {
        const oldest = Object.values(store.orphans)
          .sort((a, b) => a.updatedAt - b.updatedAt)
          .slice(0, orphanKeys.length - MAX_ORPHAN_ENTRIES);
        for (const item of oldest) {
          try {
            await cache.delete(item.key);
          } catch {
            // Ignore
          }
          delete store.orphans[item.key];
        }
      }
    }

    await enforceLruBudget(cache, store, protectedKey);
    writeIndex(store);
    emitCacheChange();
    return true;
  } catch {
    return false;
  }
}

export function getCacheStats(): TtsCacheStats {
  try {
    const supported = isTtsAudioCacheSupported();
    const store = readIndex();
    const totalBytes = computeTotalBytes(store);
    let cachedChapters = 0;
    let partialChapters = 0;
    let totalChunks = Object.keys(store.orphans).length;

    for (const ch of Object.values(store.chapters)) {
      if (!ch || !Array.isArray(ch.chunkKeys) || ch.chunkKeys.length === 0) continue;
      totalChunks += ch.chunkKeys.length;
      if (ch.totalChunks > 0 && ch.cachedChunks >= ch.totalChunks) {
        cachedChapters += 1;
      } else {
        partialChapters += 1;
      }
    }

    return {
      totalBytes,
      totalMb: Number((totalBytes / (1024 * 1024)).toFixed(1)),
      maxMb: Math.round(MAX_CACHE_BYTES / (1024 * 1024)),
      cachedChapters,
      partialChapters,
      totalChunks,
      supported
    };
  } catch {
    return {
      totalBytes: 0,
      totalMb: 0,
      maxMb: 120,
      cachedChapters: 0,
      partialChapters: 0,
      totalChunks: 0,
      supported: false
    };
  }
}

export function isChapterCached(bookId: string, chapterId: string): boolean {
  try {
    if (!bookId || !chapterId) return false;
    const store = readIndex();
    const entry = store.chapters[makeChapterCompositeKey(bookId, chapterId)];
    if (!entry) return false;
    return entry.cachedChunks > 0 && entry.totalChunks > 0 && entry.cachedChunks >= entry.totalChunks;
  } catch {
    return false;
  }
}

export async function evictOldChapters(keepCount: number): Promise<number> {
  try {
    const safeKeep = Math.max(0, Math.floor(keepCount));
    const store = readIndex();
    const entries = Object.entries(store.chapters).sort(
      (a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0)
    );

    if (entries.length <= safeKeep) return 0;

    const toEvict = entries.slice(safeKeep);
    const cache = await openAudioCache();

    let evicted = 0;
    for (const [compKey, chapter] of toEvict) {
      if (cache && Array.isArray(chapter?.chunkKeys)) {
        for (const key of chapter.chunkKeys) {
          try {
            await cache.delete(key);
          } catch {
            // Ignore single delete error
          }
        }
      }
      delete store.chapters[compKey];
      evicted += 1;
    }

    writeIndex(store);
    emitCacheChange();
    return evicted;
  } catch {
    return 0;
  }
}

export async function clearAllTtsCache(): Promise<boolean> {
  try {
    if (isTtsAudioCacheSupported()) {
      await caches.delete(TTS_CACHE_NAME);
    }
    writeIndex(createEmptyIndex());
    emitCacheChange();
    return true;
  } catch {
    try {
      writeIndex(createEmptyIndex());
      emitCacheChange();
    } catch {
      // Ignore
    }
    return false;
  }
}
