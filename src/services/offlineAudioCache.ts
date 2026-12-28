import type { ChapterContent, ChapterMeta, PitchProfileId } from '../types';
import { apiFetch } from '../utils/apiAuth';
import { extractParagraphsFromChapterHtml } from '../utils/chapterParagraphs';
import * as FenrirDB from './db';
import {
  getCachedInstantTranslationForChapter,
  getInstantTranslationForChapter,
  isChapterForcedOriginalMode,
  isChapterPermanentlyTranslated,
  isInstantTranslateEnabled
} from './instantTranslate';
import { planCanonicalChapterBatches } from './tts';

export const OFFLINE_AUDIO_CACHE_NAME = 'oblivion-tts-audio-v1';
export const OFFLINE_AUDIO_META_STORAGE_KEY = 'oblivion_offline_audio_meta_v1';
export const OFFLINE_AUDIO_MAX_BYTES = 250 * 1024 * 1024; // 250 MB LRU cap
const INTER_CHUNK_DELAY_MS = 250;
const CHUNK_FETCH_TIMEOUT_MS = 15_000;
const CHUNK_FETCH_MAX_RETRIES = 1;

const FREE_CLOUD_VOICE_ID = 'cloud:free-tr';

export interface AudioCacheKeyParams {
  voice: string;
  pitch?: string;
  /** Ignored intentionally: playback speed is applied client-side via audio.playbackRate */
  rate?: number;
  text: string;
}

export interface OfflineAudioChapterMeta {
  bookId: string;
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  keys: string[];
  byteSize: number;
  updatedAt: number;
}

interface LooseAudioEntryMeta {
  byteSize: number;
  updatedAt: number;
}

interface OfflineAudioMetaStore {
  version: 1;
  chapters: Record<string, OfflineAudioChapterMeta>;
  looseEntries: Record<string, LooseAudioEntryMeta>;
  /** Maps text-only fallback virtual URL -> exact Cache API virtual URL (zero Blob duplication) */
  textFallbacks: Record<string, string>;
}

export interface OfflineAudioStats {
  supported: boolean;
  readyChapters: number;
  bookReadyChapters: number;
  totalChunks: number;
  totalBytes: number;
  maxBytes: number;
}

export interface CachedChapterListItem {
  bookId: string;
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  byteSize: number;
  updatedAt: number;
}

export interface CachedChaptersListResult {
  bookChapters: CachedChapterListItem[];
  otherBooksCount: number;
  totalChapters: number;
}

export interface OfflineVoiceSettings {
  voiceURI: string;
  pitchProfile: PitchProfileId;
  dialogueSeparation: boolean;
  dialogueVoiceURI: string;
}

export interface AutoCacheNext3Status {
  active: boolean;
  currentChapterTitle: string | null;
  doneCount: number;
  targetCount: number;
  readyAheadCount: number;
}

export interface OfflineDownloadProgress {
  running: boolean;
  bookId: string | null;
  totalChapters: number;
  completedChapters: number;
  currentChapterNumber: number;
  currentChapterTitle: string;
  currentChunk: number;
  totalChunksInChapter: number;
  downloadedChunks: number;
  skippedChunks: number;
  failedChunks: number;
  statusMessage: string;
  error: string | null;
}

export interface DownloadChaptersAudioParams {
  bookId: string;
  chapters: ChapterMeta[];
  startChapterIndex?: number;
  maxCount: number;
  voiceSettings: OfflineVoiceSettings;
  onProgress?: (progress: OfflineDownloadProgress) => void;
  signal?: AbortSignal;
}

const cacheListeners = new Set<() => void>();
const downloadListeners = new Set<() => void>();

function emitCacheChange(): void {
  for (const listener of cacheListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

function emitDownloadChange(): void {
  for (const listener of downloadListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function isOfflineAudioCacheSupported(): boolean {
  try {
    return typeof window !== 'undefined' && 'caches' in window && Boolean(window.caches);
  } catch {
    return false;
  }
}

export function isCloudVoiceForOfflineCache(voiceURI: string): boolean {
  return voiceURI === FREE_CLOUD_VOICE_ID || voiceURI.startsWith('ai:');
}

export function normalizeTextForAudioCache(text: string): string {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashCanonicalString(canonical: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const code = canonical.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  const lenHex = canonical.length.toString(16);
  return `${hex1}${hex2}-${lenHex}`;
}

/**
 * Deterministic rate-independent exact Cache API key: (voice + pitch + normalizedText).
 * Rate is intentionally omitted because playback speed is applied dynamically via audio.playbackRate.
 * Pitch is normalized to empty string for cloud:free-tr since /api/tts/free ignores pitch.
 */
export function buildAudioCacheKey(params: AudioCacheKeyParams): string {
  const voice = String(params.voice || '').trim();
  const normalizedPitch = voice === FREE_CLOUD_VOICE_ID ? '' : String(params.pitch || 'vadi').trim();
  const normalizedText = normalizeTextForAudioCache(params.text);
  const canonical = `v2|exact|${voice}|${normalizedPitch}|${normalizedText}`;
  return `https://oblivion.local/tts-audio/exact-${hashCanonicalString(canonical)}`;
}

/**
 * Text-only fallback key (independent of voice, pitch, and playbackRate).
 * Allows offline playback to recover cached audio even if voice/pitch settings changed later.
 */
export function buildTextFallbackAudioCacheKey(text: string): string {
  const normalizedText = normalizeTextForAudioCache(text);
  const canonical = `v2|text|${normalizedText}`;
  return `https://oblivion.local/tts-audio/text-${hashCanonicalString(canonical)}`;
}

function createEmptyMetaStore(): OfflineAudioMetaStore {
  return {
    version: 1,
    chapters: {},
    looseEntries: {},
    textFallbacks: {}
  };
}

function readMetaStore(): OfflineAudioMetaStore {
  try {
    if (typeof localStorage === 'undefined') return createEmptyMetaStore();
    const raw = localStorage.getItem(OFFLINE_AUDIO_META_STORAGE_KEY);
    if (!raw) return createEmptyMetaStore();
    const parsed = JSON.parse(raw) as Partial<OfflineAudioMetaStore>;
    if (!parsed || typeof parsed !== 'object') return createEmptyMetaStore();
    return {
      version: 1,
      chapters: parsed.chapters && typeof parsed.chapters === 'object' ? parsed.chapters : {},
      looseEntries:
        parsed.looseEntries && typeof parsed.looseEntries === 'object' ? parsed.looseEntries : {},
      textFallbacks:
        parsed.textFallbacks && typeof parsed.textFallbacks === 'object' ? parsed.textFallbacks : {}
    };
  } catch {
    return createEmptyMetaStore();
  }
}

let metaWriteChain: Promise<void> = Promise.resolve();

function enqueueMetaMutation<T>(task: () => Promise<T> | T): Promise<T> {
  const run = metaWriteChain.then(() => task());
  metaWriteChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function writeMetaStore(store: OfflineAudioMetaStore): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(OFFLINE_AUDIO_META_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore localStorage quota / private browsing errors
  }
}

function calculateStoreTotalBytes(store: OfflineAudioMetaStore): number {
  let total = 0;
  for (const ch of Object.values(store.chapters)) {
    total += Math.max(0, Number(ch.byteSize) || 0);
  }
  for (const entry of Object.values(store.looseEntries)) {
    total += Math.max(0, Number(entry.byteSize) || 0);
  }
  return total;
}

function buildReferencedChapterKeySet(store: OfflineAudioMetaStore): Set<string> {
  const keys = new Set<string>();
  for (const ch of Object.values(store.chapters)) {
    for (const k of ch.keys) {
      keys.add(k);
    }
  }
  return keys;
}

function pruneTextFallbacksForDeletedKeys(
  store: OfflineAudioMetaStore,
  deletedUrls: Set<string>
): void {
  if (deletedUrls.size === 0) return;
  for (const [fallbackKey, targetUrl] of Object.entries(store.textFallbacks)) {
    if (deletedUrls.has(targetUrl)) {
      delete store.textFallbacks[fallbackKey];
    }
  }
}

async function evictLruEntries(
  cache: Cache,
  store: OfflineAudioMetaStore,
  targetMaxBytes: number,
  protectedUrls?: Set<string>
): Promise<boolean> {
  try {
    let totalBytes = calculateStoreTotalBytes(store);
    if (totalBytes <= targetMaxBytes) return false;

    const deletedUrls = new Set<string>();
    let mutated = false;

    // 1. Evict oldest loose entries first
    const looseList = Object.entries(store.looseEntries).sort(
      (a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0)
    );
    const chapterKeySet = buildReferencedChapterKeySet(store);

    for (const [url, meta] of looseList) {
      if (totalBytes <= targetMaxBytes) break;
      if (protectedUrls?.has(url)) continue;
      delete store.looseEntries[url];
      mutated = true;
      totalBytes -= Math.max(0, meta.byteSize || 0);
      if (!chapterKeySet.has(url)) {
        deletedUrls.add(url);
        await cache.delete(url).catch(() => {});
      }
    }

    if (totalBytes <= targetMaxBytes) {
      pruneTextFallbacksForDeletedKeys(store, deletedUrls);
      return mutated;
    }

    // 2. Evict oldest cached chapters (LRU)
    const chapterList = Object.entries(store.chapters).sort(
      (a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0)
    );

    for (const [chapterId, chMeta] of chapterList) {
      if (totalBytes <= targetMaxBytes) break;
      delete store.chapters[chapterId];
      mutated = true;
      totalBytes -= Math.max(0, chMeta.byteSize || 0);

      const remainingKeys = buildReferencedChapterKeySet(store);
      for (const key of chMeta.keys) {
        if (!remainingKeys.has(key) && !store.looseEntries[key] && !protectedUrls?.has(key)) {
          deletedUrls.add(key);
          await cache.delete(key).catch(() => {});
        }
      }
    }

    pruneTextFallbacksForDeletedKeys(store, deletedUrls);
    return mutated;
  } catch {
    // Eviction is best-effort and must never throw
    return false;
  }
}

export async function getCachedAudioBlob(cacheUrl: string): Promise<Blob | null> {
  if (!cacheUrl || !isOfflineAudioCacheSupported()) return null;
  try {
    const cache = await window.caches.open(OFFLINE_AUDIO_CACHE_NAME);
    const response = await cache.match(cacheUrl);
    if (!response) return null;
    const blob = await response.blob();
    if (!blob || blob.size === 0) return null;
    return blob;
  } catch {
    return null;
  }
}

export async function getCachedAudioBlobByFallback(
  textFallbackUrl: string
): Promise<Blob | null> {
  if (!textFallbackUrl || !isOfflineAudioCacheSupported()) return null;
  try {
    const store = readMetaStore();
    const mappedExactUrl = store.textFallbacks[textFallbackUrl];
    if (mappedExactUrl) {
      const mappedBlob = await getCachedAudioBlob(mappedExactUrl);
      if (mappedBlob && mappedBlob.size > 0) {
        return mappedBlob;
      }
    }
    return await getCachedAudioBlob(textFallbackUrl);
  } catch {
    return null;
  }
}

export async function putCachedAudioBlob(
  cacheUrl: string,
  blob: Blob,
  options?: { trackAsLoose?: boolean; fallbackUrl?: string }
): Promise<boolean> {
  if (!cacheUrl || !blob || blob.size <= 0 || !isOfflineAudioCacheSupported()) {
    return false;
  }

  const trackAsLoose = options?.trackAsLoose !== false;

  try {
    const cache = await window.caches.open(OFFLINE_AUDIO_CACHE_NAME);
    const blobSize = blob.size;

    // Pre-evict if adding this blob would exceed our LRU cap (serialized under mutex)
    await enqueueMetaMutation(async () => {
      const store = readMetaStore();
      const currentBytes = calculateStoreTotalBytes(store);
      if (currentBytes + blobSize > OFFLINE_AUDIO_MAX_BYTES) {
        const evicted = await evictLruEntries(
          cache,
          store,
          Math.max(0, OFFLINE_AUDIO_MAX_BYTES - blobSize)
        );
        if (evicted) {
          writeMetaStore(store);
          emitCacheChange();
        }
      }
    });

    const buildResponse = () =>
      new Response(blob, {
        status: 200,
        headers: {
          'Content-Type': blob.type || 'audio/mpeg',
          'Content-Length': String(blobSize),
          'X-Oblivion-Cached-At': String(Date.now())
        }
      });

    try {
      await cache.put(cacheUrl, buildResponse());
    } catch {
      // Handle QuotaExceededError by aggressively trimming oldest 35% under mutex and retrying once
      await enqueueMetaMutation(async () => {
        const store = readMetaStore();
        const reducedTarget = Math.floor(calculateStoreTotalBytes(store) * 0.65);
        await evictLruEntries(
          cache,
          store,
          Math.min(reducedTarget, Math.max(0, OFFLINE_AUDIO_MAX_BYTES - blobSize))
        );
        writeMetaStore(store);
        emitCacheChange();
      });
      try {
        await cache.put(cacheUrl, buildResponse());
      } catch {
        return false;
      }
    }

    // Re-read fresh metadata inside the mutex after cache.put completes so concurrent writers never clobber each other
    await enqueueMetaMutation(async () => {
      const store = readMetaStore();
      let metaDirty = false;

      if (options?.fallbackUrl) {
        store.textFallbacks[options.fallbackUrl] = cacheUrl;
        metaDirty = true;
      }

      if (trackAsLoose) {
        const referencedByChapter = buildReferencedChapterKeySet(store).has(cacheUrl);
        if (!referencedByChapter) {
          store.looseEntries[cacheUrl] = {
            byteSize: blobSize,
            updatedAt: Date.now()
          };
          metaDirty = true;
        }
      }

      if (calculateStoreTotalBytes(store) > OFFLINE_AUDIO_MAX_BYTES) {
        const evicted = await evictLruEntries(
          cache,
          store,
          OFFLINE_AUDIO_MAX_BYTES,
          new Set([cacheUrl])
        );
        if (evicted) {
          metaDirty = true;
        }
      }

      if (metaDirty) {
        writeMetaStore(store);
        emitCacheChange();
      }
    });

    return true;
  } catch {
    return false;
  }
}

async function recordCachedChapterMeta(
  meta: OfflineAudioChapterMeta,
  fallbackPairs?: Array<{ fallbackUrl: string; exactUrl: string }>
): Promise<void> {
  await enqueueMetaMutation(() => {
    try {
      const store = readMetaStore();
      for (const key of meta.keys) {
        if (store.looseEntries[key]) {
          delete store.looseEntries[key];
        }
      }
      if (fallbackPairs) {
        for (const pair of fallbackPairs) {
          store.textFallbacks[pair.fallbackUrl] = pair.exactUrl;
        }
      }
      store.chapters[meta.chapterId] = meta;
      writeMetaStore(store);
      emitCacheChange();
    } catch {
      // Ignore metadata persistence failures
    }
  });
}

export function getOfflineAudioStats(bookId?: string | null): OfflineAudioStats {
  const supported = isOfflineAudioCacheSupported();
  if (!supported) {
    return {
      supported: false,
      readyChapters: 0,
      bookReadyChapters: 0,
      totalChunks: 0,
      totalBytes: 0,
      maxBytes: OFFLINE_AUDIO_MAX_BYTES
    };
  }

  const store = readMetaStore();
  const chaptersList = Object.values(store.chapters);
  const readyChapters = chaptersList.length;
  const bookReadyChapters = bookId
    ? chaptersList.filter((ch) => ch.bookId === bookId).length
    : readyChapters;

  const uniqueKeys = new Set<string>();
  for (const ch of chaptersList) {
    for (const k of ch.keys) uniqueKeys.add(k);
  }
  for (const k of Object.keys(store.looseEntries)) {
    uniqueKeys.add(k);
  }

  return {
    supported: true,
    readyChapters,
    bookReadyChapters,
    totalChunks: uniqueKeys.size,
    totalBytes: calculateStoreTotalBytes(store),
    maxBytes: OFFLINE_AUDIO_MAX_BYTES
  };
}

export function getCachedChaptersList(bookId?: string | null): CachedChaptersListResult {
  if (!isOfflineAudioCacheSupported()) {
    return {
      bookChapters: [],
      otherBooksCount: 0,
      totalChapters: 0
    };
  }

  const store = readMetaStore();
  const allChapters = Object.values(store.chapters);

  const bookChapters: CachedChapterListItem[] = [];
  let otherBooksCount = 0;

  for (const ch of allChapters) {
    if (bookId && ch.bookId === bookId) {
      bookChapters.push({
        bookId: ch.bookId,
        chapterId: ch.chapterId,
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.chapterTitle || `Bölüm ${ch.chapterIndex + 1}`,
        byteSize: Math.max(0, Number(ch.byteSize) || 0),
        updatedAt: Number(ch.updatedAt) || 0
      });
    } else if (bookId) {
      otherBooksCount += 1;
    } else {
      bookChapters.push({
        bookId: ch.bookId,
        chapterId: ch.chapterId,
        chapterIndex: ch.chapterIndex,
        chapterTitle: ch.chapterTitle || `Bölüm ${ch.chapterIndex + 1}`,
        byteSize: Math.max(0, Number(ch.byteSize) || 0),
        updatedAt: Number(ch.updatedAt) || 0
      });
    }
  }

  bookChapters.sort((a, b) => {
    if (a.chapterIndex !== b.chapterIndex) {
      return a.chapterIndex - b.chapterIndex;
    }
    return a.chapterTitle.localeCompare(b.chapterTitle, 'tr');
  });

  return {
    bookChapters,
    otherBooksCount,
    totalChapters: allChapters.length
  };
}

export async function removeCachedChapter(
  bookId: string,
  chapterId: string
): Promise<boolean> {
  if (!chapterId || !isOfflineAudioCacheSupported()) return false;
  return enqueueMetaMutation(async () => {
    try {
      const store = readMetaStore();
      const target = store.chapters[chapterId];
      if (!target || (bookId && target.bookId !== bookId)) {
        return false;
      }

      delete store.chapters[chapterId];
      const remainingKeys = buildReferencedChapterKeySet(store);
      const deletedUrls = new Set<string>();

      const cache = await window.caches.open(OFFLINE_AUDIO_CACHE_NAME).catch(() => null);
      for (const key of target.keys) {
        if (!remainingKeys.has(key) && !store.looseEntries[key]) {
          deletedUrls.add(key);
          if (cache) {
            await cache.delete(key).catch(() => {});
          }
        }
      }

      pruneTextFallbacksForDeletedKeys(store, deletedUrls);
      writeMetaStore(store);
      emitCacheChange();
      return true;
    } catch {
      return false;
    }
  });
}

export async function removeCachedBookAudio(bookId: string): Promise<void> {
  if (!bookId || !isOfflineAudioCacheSupported()) return;
  await enqueueMetaMutation(async () => {
    try {
      const store = readMetaStore();
      const matchingEntries = Object.entries(store.chapters).filter(
        ([, ch]) => ch.bookId === bookId
      );
      if (matchingEntries.length === 0) return;

      const candidateKeys = new Set<string>();
      for (const [chapterId, ch] of matchingEntries) {
        for (const key of ch.keys) {
          candidateKeys.add(key);
        }
        delete store.chapters[chapterId];
      }

      const remainingKeys = buildReferencedChapterKeySet(store);
      const deletedUrls = new Set<string>();
      const cache = await window.caches.open(OFFLINE_AUDIO_CACHE_NAME).catch(() => null);

      for (const key of candidateKeys) {
        if (!remainingKeys.has(key) && !store.looseEntries[key]) {
          deletedUrls.add(key);
          if (cache) {
            await cache.delete(key).catch(() => {});
          }
        }
      }

      pruneTextFallbacksForDeletedKeys(store, deletedUrls);
      writeMetaStore(store);
      emitCacheChange();
    } catch {
      // Best-effort cleanup when deleting a book
    }
  });
}

export async function clearOfflineAudioCache(): Promise<void> {
  await enqueueMetaMutation(async () => {
    try {
      if (isOfflineAudioCacheSupported()) {
        await window.caches.delete(OFFLINE_AUDIO_CACHE_NAME).catch(() => {});
      }
    } catch {
      // Ignore
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(OFFLINE_AUDIO_META_STORAGE_KEY);
      }
    } catch {
      // Ignore
    }
    emitCacheChange();
  });
}

export function subscribeOfflineAudioCache(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Chapter text resolution & standalone sequential cloud audio downloader
// Uses shared planCanonicalChapterBatches from src/services/tts.ts for 100% key parity
// ---------------------------------------------------------------------------

async function resolveChapterParagraphsForOffline(
  bookId: string,
  chapterData: ChapterContent,
  options?: { strictInstantTranslate?: boolean; signal?: AbortSignal }
): Promise<string[] | null> {
  const strictInstant = Boolean(options?.strictInstantTranslate);
  try {
    const forcedOriginal = isChapterForcedOriginalMode(bookId, chapterData.index);
    const shouldUseInstant =
      forcedOriginal ||
      (isInstantTranslateEnabled() && !isChapterPermanentlyTranslated(chapterData));

    if (!shouldUseInstant) {
      return extractParagraphsFromChapterHtml(chapterData.content);
    }

    const cached = getCachedInstantTranslationForChapter(bookId, chapterData.index, forcedOriginal);
    if (cached && cached.translatedParagraphs.length > 0) {
      return cached.translatedParagraphs;
    }

    const instant = await getInstantTranslationForChapter(bookId, chapterData, {
      forceFromOriginal: forcedOriginal,
      signal: options?.signal
    });
    if (instant.translatedParagraphs.length > 0) {
      return instant.translatedParagraphs;
    }
    if (instant.translatedHtml) {
      const extracted = extractParagraphsFromChapterHtml(instant.translatedHtml);
      if (extracted.length > 0) return extracted;
    }
    return strictInstant ? null : extractParagraphsFromChapterHtml(chapterData.content);
  } catch {
    if (strictInstant) {
      return null;
    }
    return extractParagraphsFromChapterHtml(chapterData.content);
  }
}

class OfflineAudioHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'OfflineAudioHttpError';
    this.status = status;
  }
}

class OfflineAudioTimeoutError extends Error {
  constructor() {
    super('Ses parçası 15 saniye içinde yüklenemedi.');
    this.name = 'OfflineAudioTimeoutError';
  }
}

function isRetryableOfflineNetworkOrTimeoutError(err: unknown): boolean {
  if (err instanceof OfflineAudioTimeoutError) return true;
  if (err instanceof OfflineAudioHttpError) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return false;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('network') ||
      msg.includes('load failed') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('connection')
    );
  }
  return false;
}

async function fetchCloudAudioBlobOnce(
  text: string,
  voiceName: string,
  pitchProfile: PitchProfileId,
  externalSignal?: AbortSignal
): Promise<Blob> {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutId =
    typeof window !== 'undefined'
      ? window.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, CHUNK_FETCH_TIMEOUT_MS)
      : null;

  try {
    const isFreeCloud = voiceName === FREE_CLOUD_VOICE_ID;
    const res = await apiFetch(isFreeCloud ? '/api/tts/free' : '/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        isFreeCloud
          ? { text, tl: 'tr' }
          : {
              text,
              voiceName,
              pitchProfile
            }
      ),
      signal: controller.signal
    });

    if (!res.ok) {
      const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
      throw new OfflineAudioHttpError(
        errPayload.error ||
          (isFreeCloud
            ? 'Ücretsiz bulut ses verisi alınamadı.'
            : 'Yapay zeka ses verisi alınamadı.'),
        res.status
      );
    }

    const rawBlob = await res.blob();
    if (!rawBlob || rawBlob.size === 0) {
      throw new Error('Boş ses yanıtı alındı.');
    }

    const responseMime = (res.headers.get('content-type') || rawBlob.type || 'audio/mpeg')
      .split(';')[0]
      .trim()
      .toLowerCase();
    return rawBlob.type && rawBlob.type.startsWith('audio/')
      ? rawBlob
      : new Blob([rawBlob], {
          type: responseMime.startsWith('audio/') ? responseMime : 'audio/mpeg'
        });
  } catch (err) {
    if (timedOut && !externalSignal?.aborted) {
      throw new OfflineAudioTimeoutError();
    }
    throw err;
  } finally {
    if (timeoutId !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function fetchCloudAudioBlobStandalone(
  text: string,
  voiceName: string,
  pitchProfile: PitchProfileId,
  externalSignal?: AbortSignal
): Promise<Blob> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= CHUNK_FETCH_MAX_RETRIES; attempt++) {
    if (externalSignal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      return await fetchCloudAudioBlobOnce(text, voiceName, pitchProfile, externalSignal);
    } catch (err) {
      lastError = err;
      if (externalSignal?.aborted) {
        throw err;
      }
      if (attempt >= CHUNK_FETCH_MAX_RETRIES || !isRetryableOfflineNetworkOrTimeoutError(err)) {
        throw err;
      }
      await abortableDelay(450, externalSignal);
    }
  }
  throw lastError instanceof Error ? lastError : new OfflineAudioTimeoutError();
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Independent, sequential (concurrency=1) batch downloader for up to 25 chapters.
 * Shares tts.ts's exact canonical batch planner so every cached audio chunk matches live playback 100%.
 * Never touches live HTMLAudioElement, globalTts, or MediaSession.
 */
export async function downloadChaptersAudio(
  params: DownloadChaptersAudioParams
): Promise<{
  completedChapters: number;
  downloadedChunks: number;
  skippedChunks: number;
  failedChunks: number;
  aborted: boolean;
}> {
  const { bookId, chapters, voiceSettings, onProgress, signal } = params;
  const startIdx = Math.max(0, params.startChapterIndex ?? 0);
  const safeMaxCount = Math.max(1, Math.min(25, Math.round(params.maxCount || 10)));
  const slice = chapters.slice(startIdx, startIdx + safeMaxCount);

  const progress: OfflineDownloadProgress = {
    running: true,
    bookId,
    totalChapters: slice.length,
    completedChapters: 0,
    currentChapterNumber: 0,
    currentChapterTitle: '',
    currentChunk: 0,
    totalChunksInChapter: 0,
    downloadedChunks: 0,
    skippedChunks: 0,
    failedChunks: 0,
    statusMessage: '',
    error: null
  };

  const notify = () => {
    onProgress?.({ ...progress });
  };

  if (!isOfflineAudioCacheSupported()) {
    progress.running = false;
    progress.error = 'Bu tarayıcı çevrimdışı ses önbelleğini (Cache API) desteklemiyor.';
    notify();
    return {
      completedChapters: 0,
      downloadedChunks: 0,
      skippedChunks: 0,
      failedChunks: 0,
      aborted: false
    };
  }

  if (!isCloudVoiceForOfflineCache(voiceSettings.voiceURI)) {
    progress.running = false;
    progress.error = 'Çevrimdışı ses hazırlamak için Bulut veya Yapay Zeka sesi seçmelisiniz.';
    notify();
    return {
      completedChapters: 0,
      downloadedChunks: 0,
      skippedChunks: 0,
      failedChunks: 0,
      aborted: false
    };
  }

  if (slice.length === 0) {
    progress.running = false;
    progress.error = 'İndirilecek uygun bölüm bulunamadı.';
    notify();
    return {
      completedChapters: 0,
      downloadedChunks: 0,
      skippedChunks: 0,
      failedChunks: 0,
      aborted: false
    };
  }

  notify();

  for (let i = 0; i < slice.length; i++) {
    if (signal?.aborted) break;

    const meta = slice[i];
    progress.currentChapterNumber = i + 1;
    progress.currentChapterTitle = meta.title || `Bölüm ${meta.index + 1}`;
    progress.currentChunk = 0;
    progress.totalChunksInChapter = 0;
    progress.statusMessage = `Bölüm ${i + 1}/${slice.length} hazırlanıyor…`;
    notify();

    let chapterData: ChapterContent | null = null;
    try {
      chapterData = (await FenrirDB.getChapter(bookId, meta.index)) ?? null;
    } catch {
      chapterData = null;
    }

    if (signal?.aborted) break;
    if (!chapterData) {
      progress.failedChunks += 1;
      continue;
    }

    const paragraphs =
      (await resolveChapterParagraphsForOffline(bookId, chapterData, { signal })) ?? [];
    if (signal?.aborted) break;

    // Share tts.ts's exact canonical batch planner (100% identical sentence splitting,
    // pronunciation normalization, dialogue voice selection, and chunk boundaries)
    const batches = planCanonicalChapterBatches(paragraphs, {
      bookId,
      voiceURI: voiceSettings.voiceURI,
      pitchProfile: voiceSettings.pitchProfile,
      dialogueSeparationEnabled: voiceSettings.dialogueSeparation,
      dialogueVoiceURI: voiceSettings.dialogueVoiceURI
    });

    progress.totalChunksInChapter = batches.length;
    notify();

    if (batches.length === 0) {
      progress.completedChapters += 1;
      notify();
      continue;
    }

    const chapterKeys: string[] = [];
    const chapterFallbackPairs: Array<{ fallbackUrl: string; exactUrl: string }> = [];
    let chapterBytes = 0;
    let chapterHadFailure = false;

    for (let c = 0; c < batches.length; c++) {
      if (signal?.aborted) break;

      const batch = batches[c];
      const exactCacheUrl = buildAudioCacheKey({
        voice: batch.voiceName,
        pitch: batch.voiceName === FREE_CLOUD_VOICE_ID ? '' : voiceSettings.pitchProfile,
        text: batch.spokenText
      });
      const fallbackCacheUrl = buildTextFallbackAudioCacheKey(batch.spokenText);

      progress.currentChunk = c + 1;
      progress.statusMessage = `Bölüm ${i + 1}/${slice.length} · Parça ${c + 1}/${batches.length}`;
      notify();

      try {
        const existingBlob = await getCachedAudioBlob(exactCacheUrl);
        if (existingBlob && existingBlob.size > 0) {
          chapterKeys.push(exactCacheUrl);
          chapterFallbackPairs.push({ fallbackUrl: fallbackCacheUrl, exactUrl: exactCacheUrl });
          chapterBytes += existingBlob.size;
          progress.skippedChunks += 1;
          notify();
          continue;
        }

        const blob = await fetchCloudAudioBlobStandalone(
          batch.spokenText,
          batch.voiceName,
          voiceSettings.pitchProfile,
          signal
        );

        if (signal?.aborted) break;

        const stored = await putCachedAudioBlob(exactCacheUrl, blob, {
          trackAsLoose: true,
          fallbackUrl: fallbackCacheUrl
        });
        if (stored) {
          chapterKeys.push(exactCacheUrl);
          chapterFallbackPairs.push({ fallbackUrl: fallbackCacheUrl, exactUrl: exactCacheUrl });
          chapterBytes += blob.size;
          progress.downloadedChunks += 1;
        } else {
          chapterHadFailure = true;
          progress.failedChunks += 1;
        }
      } catch {
        if (signal?.aborted) break;
        chapterHadFailure = true;
        progress.failedChunks += 1;
      }

      notify();

      if (c + 1 < batches.length && !signal?.aborted) {
        await abortableDelay(INTER_CHUNK_DELAY_MS, signal);
      }
    }

    if (signal?.aborted) break;

    if (!chapterHadFailure && chapterKeys.length === batches.length) {
      await recordCachedChapterMeta(
        {
          bookId,
          chapterId: `${bookId}:${meta.index}`,
          chapterIndex: meta.index,
          chapterTitle: meta.title || `Bölüm ${meta.index + 1}`,
          keys: chapterKeys,
          byteSize: chapterBytes,
          updatedAt: Date.now()
        },
        chapterFallbackPairs
      );
      progress.completedChapters += 1;
    }

    notify();
  }

  const wasAborted = Boolean(signal?.aborted);
  progress.running = false;
  progress.statusMessage = wasAborted
    ? `Durduruldu (${progress.completedChapters}/${slice.length} bölüm hazırlandı).`
    : progress.failedChunks > 0
      ? `Tamamlandı (${progress.completedChapters}/${slice.length} bölüm hazır, ${progress.failedChunks} parça atlandı).`
      : `${progress.completedChapters} bölüm çevrimdışı dinleme için hazır.`;
  notify();

  return {
    completedChapters: progress.completedChapters,
    downloadedChunks: progress.downloadedChunks,
    skippedChunks: progress.skippedChunks,
    failedChunks: progress.failedChunks,
    aborted: wasAborted
  };
}

// ---------------------------------------------------------------------------
// Singleton download manager so progress persists across modal open/close
// ---------------------------------------------------------------------------

let activeAbortController: AbortController | null = null;
let downloadSnapshot: OfflineDownloadProgress = {
  running: false,
  bookId: null,
  totalChapters: 0,
  completedChapters: 0,
  currentChapterNumber: 0,
  currentChapterTitle: '',
  currentChunk: 0,
  totalChunksInChapter: 0,
  downloadedChunks: 0,
  skippedChunks: 0,
  failedChunks: 0,
  statusMessage: '',
  error: null
};

export function getOfflineDownloadSnapshot(): OfflineDownloadProgress {
  return downloadSnapshot;
}

export function subscribeOfflineDownload(listener: () => void): () => void {
  downloadListeners.add(listener);
  return () => {
    downloadListeners.delete(listener);
  };
}

export function stopOfflineChaptersDownload(): void {
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore
    }
  }
}

export function startOfflineChaptersDownload(
  params: Omit<DownloadChaptersAudioParams, 'onProgress' | 'signal'>
): void {
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore
    }
  }
  const controller = new AbortController();
  activeAbortController = controller;

  void downloadChaptersAudio({
    ...params,
    signal: controller.signal,
    onProgress: (next) => {
      if (activeAbortController !== controller) return;
      downloadSnapshot = next;
      emitDownloadChange();
    }
  }).finally(() => {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  });
}

// ---------------------------------------------------------------------------
// Low-priority silent auto-caching helpers for upcoming chapters while listening
// Shares the exact same Cache API keys, batch planner, and enqueueMetaMutation mutex.
// ---------------------------------------------------------------------------

export type AutoCacheChapterOutcome =
  | 'cached'
  | 'already_cached'
  | 'skipped'
  | 'stopped_quota_or_error'
  | 'aborted';

async function isChapterFullyCachedPassive(
  bookId: string,
  chapterMeta: ChapterMeta,
  voiceSettings: OfflineVoiceSettings,
  cache: Cache,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) return false;
  let chapterData: ChapterContent | null = null;
  try {
    chapterData = (await FenrirDB.getChapter(bookId, chapterMeta.index)) ?? null;
  } catch {
    return false;
  }
  if (!chapterData || signal?.aborted) return false;

  const forcedOriginal = isChapterForcedOriginalMode(bookId, chapterData.index);
  const shouldUseInstant =
    forcedOriginal ||
    (isInstantTranslateEnabled() && !isChapterPermanentlyTranslated(chapterData));

  let paragraphs: string[];
  if (shouldUseInstant) {
    const cachedInstant = getCachedInstantTranslationForChapter(
      bookId,
      chapterData.index,
      forcedOriginal
    );
    if (!cachedInstant || cachedInstant.translatedParagraphs.length === 0) {
      return false;
    }
    paragraphs = cachedInstant.translatedParagraphs;
  } else {
    paragraphs = extractParagraphsFromChapterHtml(chapterData.content);
  }

  const batches = planCanonicalChapterBatches(paragraphs, {
    bookId,
    voiceURI: voiceSettings.voiceURI,
    pitchProfile: voiceSettings.pitchProfile,
    dialogueSeparationEnabled: voiceSettings.dialogueSeparation,
    dialogueVoiceURI: voiceSettings.dialogueVoiceURI
  });

  if (batches.length === 0) return true;

  for (let c = 0; c < batches.length; c++) {
    if (signal?.aborted) return false;
    const batch = batches[c];
    const exactCacheUrl = buildAudioCacheKey({
      voice: batch.voiceName,
      pitch: batch.voiceName === FREE_CLOUD_VOICE_ID ? '' : voiceSettings.pitchProfile,
      text: batch.spokenText
    });
    const match = await cache.match(exactCacheUrl).catch(() => undefined);
    if (!match) return false;
  }

  return true;
}

/**
 * Passively inspects which upcoming chapters (zero network requests) already have all chunks
 * cached for the exact current voice, pitch, dialogue, and instant-translation settings.
 */
export async function inspectAheadChaptersCacheReadiness(params: {
  bookId: string;
  chapters: ChapterMeta[];
  voiceSettings: OfflineVoiceSettings;
  signal?: AbortSignal;
}): Promise<{ readyIndices: Set<number>; readyCount: number; targetCount: number }> {
  const readyIndices = new Set<number>();
  const targetCount = params.chapters.length;
  if (
    targetCount === 0 ||
    !isOfflineAudioCacheSupported() ||
    !isCloudVoiceForOfflineCache(params.voiceSettings.voiceURI) ||
    params.signal?.aborted
  ) {
    return { readyIndices, readyCount: 0, targetCount };
  }

  let cache: Cache;
  try {
    cache = await window.caches.open(OFFLINE_AUDIO_CACHE_NAME);
  } catch {
    return { readyIndices, readyCount: 0, targetCount };
  }

  for (const chMeta of params.chapters) {
    if (params.signal?.aborted) break;
    const isReady = await isChapterFullyCachedPassive(
      params.bookId,
      chMeta,
      params.voiceSettings,
      cache,
      params.signal
    );
    if (isReady) {
      readyIndices.add(chMeta.index);
    }
  }

  return {
    readyIndices,
    readyCount: readyIndices.size,
    targetCount
  };
}

/**
 * Silently caches a single upcoming chapter sequentially (concurrency=1) with polite inter-chunk pacing.
 * - Immediately yields ('aborted') if manual download starts or signal aborts.
 * - Strictly refuses to cache untranslated foreign original text if Instant Translate is enabled and fails.
 * - Respects the 250 MB quota limit and stops silently on 429/network errors without affecting active playback.
 */
export async function autoCacheSingleChapterSilent(params: {
  bookId: string;
  chapterMeta: ChapterMeta;
  voiceSettings: OfflineVoiceSettings;
  interChunkDelayMs?: number;
  signal: AbortSignal;
  shouldYieldForLivePlayback?: () => boolean;
}): Promise<AutoCacheChapterOutcome> {
  const { bookId, chapterMeta, voiceSettings, signal, shouldYieldForLivePlayback } = params;
  const interChunkDelayMs = params.interChunkDelayMs ?? 1100;

  const isAbortedOrSuperseded = () => signal.aborted || downloadSnapshot.running;

  if (
    isAbortedOrSuperseded() ||
    !isOfflineAudioCacheSupported() ||
    !isCloudVoiceForOfflineCache(voiceSettings.voiceURI)
  ) {
    return 'aborted';
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'stopped_quota_or_error';
  }

  let chapterData: ChapterContent | null = null;
  try {
    chapterData = (await FenrirDB.getChapter(bookId, chapterMeta.index)) ?? null;
  } catch {
    chapterData = null;
  }

  if (isAbortedOrSuperseded()) return 'aborted';
  if (!chapterData) return 'skipped';

  if (shouldYieldForLivePlayback) {
    while (shouldYieldForLivePlayback()) {
      await abortableDelay(1500, signal);
      if (isAbortedOrSuperseded()) return 'aborted';
    }
  }

  const paragraphs = await resolveChapterParagraphsForOffline(bookId, chapterData, {
    strictInstantTranslate: true,
    signal
  });

  if (isAbortedOrSuperseded()) return 'aborted';
  if (!paragraphs) {
    // Instant translation was required and failed — never cache foreign original text with Turkish TTS
    return 'skipped';
  }

  const batches = planCanonicalChapterBatches(paragraphs, {
    bookId,
    voiceURI: voiceSettings.voiceURI,
    pitchProfile: voiceSettings.pitchProfile,
    dialogueSeparationEnabled: voiceSettings.dialogueSeparation,
    dialogueVoiceURI: voiceSettings.dialogueVoiceURI
  });

  if (batches.length === 0) {
    return 'already_cached';
  }

  const chapterKeys: string[] = [];
  const chapterFallbackPairs: Array<{ fallbackUrl: string; exactUrl: string }> = [];
  let chapterBytes = 0;
  let downloadedAny = false;

  for (let c = 0; c < batches.length; c++) {
    if (isAbortedOrSuperseded()) return 'aborted';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'stopped_quota_or_error';
    }

    const batch = batches[c];
    const exactCacheUrl = buildAudioCacheKey({
      voice: batch.voiceName,
      pitch: batch.voiceName === FREE_CLOUD_VOICE_ID ? '' : voiceSettings.pitchProfile,
      text: batch.spokenText
    });
    const fallbackCacheUrl = buildTextFallbackAudioCacheKey(batch.spokenText);

    const existingBlob = await getCachedAudioBlob(exactCacheUrl);
    if (isAbortedOrSuperseded()) return 'aborted';

    if (existingBlob && existingBlob.size > 0) {
      chapterKeys.push(exactCacheUrl);
      chapterFallbackPairs.push({ fallbackUrl: fallbackCacheUrl, exactUrl: exactCacheUrl });
      chapterBytes += existingBlob.size;
      continue;
    }

    // Respect the 250 MB cap strictly in silent mode so auto-cache never evicts manual downloads
    if (calculateStoreTotalBytes(readMetaStore()) >= OFFLINE_AUDIO_MAX_BYTES) {
      return 'stopped_quota_or_error';
    }

    // Always yield network priority to live playback, chapter transitions, and next-chapter lookahead.
    // Wait respectfully in 1.5s intervals until the live engine is idle or this task is aborted/superseded.
    let didYield = false;
    if (shouldYieldForLivePlayback) {
      while (shouldYieldForLivePlayback()) {
        didYield = true;
        await abortableDelay(1500, signal);
        if (isAbortedOrSuperseded()) return 'aborted';
      }
    }

    // Re-check Cache API after yielding so if live lookahead just cached this exact block, we never refetch it
    if (didYield) {
      const freshlyCachedBlob = await getCachedAudioBlob(exactCacheUrl);
      if (isAbortedOrSuperseded()) return 'aborted';
      if (freshlyCachedBlob && freshlyCachedBlob.size > 0) {
        chapterKeys.push(exactCacheUrl);
        chapterFallbackPairs.push({ fallbackUrl: fallbackCacheUrl, exactUrl: exactCacheUrl });
        chapterBytes += freshlyCachedBlob.size;
        continue;
      }
    }

    let blob: Blob;
    try {
      blob = await fetchCloudAudioBlobOnce(
        batch.spokenText,
        batch.voiceName,
        voiceSettings.pitchProfile,
        signal
      );
    } catch {
      if (isAbortedOrSuperseded()) return 'aborted';
      return 'stopped_quota_or_error';
    }

    if (isAbortedOrSuperseded()) return 'aborted';

    if (calculateStoreTotalBytes(readMetaStore()) + blob.size > OFFLINE_AUDIO_MAX_BYTES) {
      return 'stopped_quota_or_error';
    }

    const stored = await putCachedAudioBlob(exactCacheUrl, blob, {
      trackAsLoose: true,
      fallbackUrl: fallbackCacheUrl
    });

    if (isAbortedOrSuperseded()) return 'aborted';
    if (!stored) {
      return 'stopped_quota_or_error';
    }

    downloadedAny = true;
    chapterKeys.push(exactCacheUrl);
    chapterFallbackPairs.push({ fallbackUrl: fallbackCacheUrl, exactUrl: exactCacheUrl });
    chapterBytes += blob.size;

    if (c + 1 < batches.length) {
      await abortableDelay(interChunkDelayMs, signal);
      if (isAbortedOrSuperseded()) return 'aborted';
    }
  }

  if (isAbortedOrSuperseded()) return 'aborted';

  if (chapterKeys.length === batches.length) {
    await recordCachedChapterMeta(
      {
        bookId,
        chapterId: `${bookId}:${chapterMeta.index}`,
        chapterIndex: chapterMeta.index,
        chapterTitle: chapterMeta.title || `Bölüm ${chapterMeta.index + 1}`,
        keys: chapterKeys,
        byteSize: chapterBytes,
        updatedAt: Date.now()
      },
      chapterFallbackPairs
    );
  }

  return downloadedAny ? 'cached' : 'already_cached';
}
