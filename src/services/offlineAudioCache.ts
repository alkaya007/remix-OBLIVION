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
import { applyPronunciationRules, hasSpeakableSpeechText, sanitizeSpeechText } from './pronunciation';

export const OFFLINE_AUDIO_CACHE_NAME = 'oblivion-tts-audio-v1';
export const OFFLINE_AUDIO_META_STORAGE_KEY = 'oblivion_offline_audio_meta_v1';
export const OFFLINE_AUDIO_MAX_BYTES = 250 * 1024 * 1024; // 250 MB LRU cap
const INTER_CHUNK_DELAY_MS = 250;
const CHUNK_FETCH_TIMEOUT_MS = 20_000;

const FREE_CLOUD_VOICE_ID = 'cloud:free-tr';

const AI_VOICE_ID_TO_NAME: Record<string, string> = {
  'ai:Fenrir': 'Fenrir',
  'ai:Kore': 'Kore',
  'ai:Charon': 'Charon',
  'ai:Aoede': 'Aoede',
  'ai:Puck': 'Puck',
  'ai:Zephyr': 'Zephyr',
  'ai:Orus': 'Orus',
  'ai:Leda': 'Leda'
};

const COMPLEMENTARY_AI_VOICE: Record<string, string> = {
  'ai:Fenrir': 'ai:Kore',
  'ai:Kore': 'ai:Fenrir',
  'ai:Charon': 'ai:Aoede',
  'ai:Aoede': 'ai:Charon',
  'ai:Puck': 'ai:Zephyr',
  'ai:Zephyr': 'ai:Puck',
  'ai:Orus': 'ai:Leda',
  'ai:Leda': 'ai:Orus'
};

// Must stay 1:1 with src/services/tts.ts batching thresholds so cache keys match 100%
const BLOCK_TARGET_MIN_CHARS = 1400;
const BLOCK_TARGET_MAX_CHARS = 1800;
const BLOCK_HARD_MAX_CHARS = 1950;
const SERVER_MAX_TTS_CHARS = 3900;

const ABBREVIATIONS = new Set([
  'dr',
  'prof',
  'av',
  'alb',
  'yzb',
  'bkz',
  'vb',
  'vs',
  'yy',
  'örn',
  'orn',
  'sn',
  'dk',
  'sa',
  'mr',
  'mrs',
  'ms',
  'st',
  'no',
  'ing',
  'sf',
  'bl',
  'mad'
]);

export interface AudioCacheKeyParams {
  voice: string;
  pitch?: string;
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
}

export interface OfflineAudioStats {
  supported: boolean;
  readyChapters: number;
  bookReadyChapters: number;
  totalChunks: number;
  totalBytes: number;
  maxBytes: number;
}

export interface OfflineVoiceSettings {
  voiceURI: string;
  pitchProfile: PitchProfileId;
  dialogueSeparation: boolean;
  dialogueVoiceURI: string;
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

/**
 * Deterministic 64-bit FNV-1a dual-lane hash -> stable virtual URL for Cache API.
 * Rate is intentionally normalized to 1 because cloud audio is always fetched at 1x
 * and scaled dynamically via HTMLAudioElement.playbackRate.
 * Pitch is normalized to empty string for cloud:free-tr since /api/tts/free ignores pitch.
 */
export function buildAudioCacheKey(params: AudioCacheKeyParams): string {
  const voice = String(params.voice || '').trim();
  const normalizedPitch = voice === FREE_CLOUD_VOICE_ID ? '' : String(params.pitch || 'vadi').trim();
  const normalizedRate = params.rate ? 1 : 1;
  const text = String(params.text || '');
  const canonical = `v1|${voice}|${normalizedPitch}|${normalizedRate}|${text}`;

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
  return `https://oblivion.local/tts-audio/${hex1}${hex2}-${lenHex}`;
}

function createEmptyMetaStore(): OfflineAudioMetaStore {
  return {
    version: 1,
    chapters: {},
    looseEntries: {}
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
        parsed.looseEntries && typeof parsed.looseEntries === 'object' ? parsed.looseEntries : {}
    };
  } catch {
    return createEmptyMetaStore();
  }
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

async function evictLruEntries(
  cache: Cache,
  store: OfflineAudioMetaStore,
  targetMaxBytes: number
): Promise<void> {
  try {
    let totalBytes = calculateStoreTotalBytes(store);
    if (totalBytes <= targetMaxBytes) return;

    // 1. Evict oldest loose entries first
    const looseList = Object.entries(store.looseEntries).sort(
      (a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0)
    );
    const chapterKeySet = buildReferencedChapterKeySet(store);

    for (const [url, meta] of looseList) {
      if (totalBytes <= targetMaxBytes) break;
      delete store.looseEntries[url];
      totalBytes -= Math.max(0, meta.byteSize || 0);
      if (!chapterKeySet.has(url)) {
        await cache.delete(url).catch(() => {});
      }
    }

    if (totalBytes <= targetMaxBytes) return;

    // 2. Evict oldest cached chapters (LRU)
    const chapterList = Object.entries(store.chapters).sort(
      (a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0)
    );

    for (const [chapterId, chMeta] of chapterList) {
      if (totalBytes <= targetMaxBytes) break;
      delete store.chapters[chapterId];
      totalBytes -= Math.max(0, chMeta.byteSize || 0);

      const remainingKeys = buildReferencedChapterKeySet(store);
      for (const key of chMeta.keys) {
        if (!remainingKeys.has(key) && !store.looseEntries[key]) {
          await cache.delete(key).catch(() => {});
        }
      }
    }
  } catch {
    // Eviction is best-effort and must never throw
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

export async function putCachedAudioBlob(
  cacheUrl: string,
  blob: Blob,
  options?: { trackAsLoose?: boolean }
): Promise<boolean> {
  if (!cacheUrl || !blob || blob.size <= 0 || !isOfflineAudioCacheSupported()) {
    return false;
  }

  const trackAsLoose = options?.trackAsLoose !== false;

  try {
    const cache = await window.caches.open(OFFLINE_AUDIO_CACHE_NAME);
    const store = readMetaStore();
    const blobSize = blob.size;

    const currentBytes = calculateStoreTotalBytes(store);
    if (currentBytes + blobSize > OFFLINE_AUDIO_MAX_BYTES) {
      await evictLruEntries(
        cache,
        store,
        Math.max(0, OFFLINE_AUDIO_MAX_BYTES - blobSize)
      );
    }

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
      // Handle QuotaExceededError by aggressively trimming oldest 35% and retrying once
      const reducedTarget = Math.floor(calculateStoreTotalBytes(store) * 0.65);
      await evictLruEntries(cache, store, Math.min(reducedTarget, OFFLINE_AUDIO_MAX_BYTES - blobSize));
      writeMetaStore(store);
      try {
        await cache.put(cacheUrl, buildResponse());
      } catch {
        return false;
      }
    }

    if (trackAsLoose) {
      const referencedByChapter = buildReferencedChapterKeySet(store).has(cacheUrl);
      if (!referencedByChapter) {
        store.looseEntries[cacheUrl] = {
          byteSize: blobSize,
          updatedAt: Date.now()
        };
      }
      writeMetaStore(store);
      emitCacheChange();
    }

    return true;
  } catch {
    return false;
  }
}

function recordCachedChapterMeta(meta: OfflineAudioChapterMeta): void {
  try {
    const store = readMetaStore();
    // Promote any loose entries belonging to this chapter into the chapter record to avoid double-counting
    for (const key of meta.keys) {
      if (store.looseEntries[key]) {
        delete store.looseEntries[key];
      }
    }
    store.chapters[meta.chapterId] = meta;
    writeMetaStore(store);
    emitCacheChange();
  } catch {
    // Ignore metadata persistence failures
  }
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

export async function clearOfflineAudioCache(): Promise<void> {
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
}

export function subscribeOfflineAudioCache(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// 1:1 Text Chunking & Voice Resolution matching src/services/tts.ts
// ---------------------------------------------------------------------------

interface PlannerSentence {
  index: number;
  paragraphIndex: number;
  text: string;
  isDialogue: boolean;
}

interface PlannedAudioChunk {
  voiceName: string;
  spokenText: string;
  cacheUrl: string;
}

function isLikelyDialogueSegment(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^[“"«'‘—–-]/.test(trimmed)) return true;
  if (/[”"»]$/.test(trimmed) && !/[“"«]/.test(trimmed.slice(0, -1))) return true;
  const quoteMatch = trimmed.match(/[“"][^”"]{3,}[”"]|«[^»]{3,}»/);
  return Boolean(quoteMatch && quoteMatch[0].length >= trimmed.length * 0.45);
}

function splitSingleParagraphIntoSentences(rawParagraph: string): string[] {
  const cleaned = rawParagraph.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= 75) return [cleaned];

  const out: string[] = [];
  let start = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;

    let end = i;
    while (
      end + 1 < cleaned.length &&
      (cleaned[end + 1] === '.' ||
        cleaned[end + 1] === '!' ||
        cleaned[end + 1] === '?' ||
        cleaned[end + 1] === '…')
    ) {
      end++;
    }

    while (
      end + 1 < cleaned.length &&
      (cleaned[end + 1] === '"' ||
        cleaned[end + 1] === '”' ||
        cleaned[end + 1] === '»' ||
        cleaned[end + 1] === "'" ||
        cleaned[end + 1] === '’' ||
        cleaned[end + 1] === ')')
    ) {
      end++;
    }

    const nextChar = cleaned[end + 1];
    if (nextChar !== ' ') {
      i = end;
      continue;
    }

    if (ch === '.') {
      const before = cleaned.slice(start, i);
      const tokenMatch = before.match(/([A-Za-zÇĞİÖŞÜçğıöşü0-9]+)$/);
      const token = tokenMatch ? tokenMatch[1].toLowerCase() : '';
      if (/^\d+$/.test(token) || (token.length <= 4 && ABBREVIATIONS.has(token))) {
        i = end;
        continue;
      }
    }

    const candidate = cleaned.slice(start, end + 1).trim();
    if (candidate) {
      out.push(candidate);
    }
    start = end + 2;
    i = end + 1;
  }

  const tail = cleaned.slice(start).trim();
  if (tail) {
    out.push(tail);
  }

  const bounded: string[] = [];
  for (const piece of out) {
    if (piece.length <= 360) {
      bounded.push(piece);
      continue;
    }
    let cursor = 0;
    while (cursor < piece.length) {
      const remaining = piece.length - cursor;
      if (remaining <= 360) {
        const chunk = piece.slice(cursor).trim();
        if (chunk) bounded.push(chunk);
        break;
      }
      const slice = piece.slice(cursor, cursor + 360);
      let splitAt = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(': '), slice.lastIndexOf(', '));
      if (splitAt < 140) {
        splitAt = slice.lastIndexOf(' ');
      }
      if (splitAt < 80) {
        splitAt = 320;
      }
      const chunk = piece.slice(cursor, cursor + splitAt + 1).trim();
      if (chunk) bounded.push(chunk);
      cursor += splitAt + 1;
    }
  }

  return bounded.length > 0 ? bounded : [cleaned];
}

function splitParagraphsForPlanner(paragraphs: string[]): PlannerSentence[] {
  const sentences: PlannerSentence[] = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const raw = String(paragraphs[pIdx] || '').trim();
    if (!raw) continue;
    const parts = splitSingleParagraphIntoSentences(raw);
    for (const part of parts) {
      sentences.push({
        index: sentences.length,
        paragraphIndex: pIdx,
        text: part,
        isDialogue: isLikelyDialogueSegment(part)
      });
    }
  }
  return sentences;
}

function formatSentenceForSpeech(rawText: string, bookId: string): string {
  const withRules = applyPronunciationRules(rawText, bookId);
  const cleaned = sanitizeSpeechText(withRules);
  return hasSpeakableSpeechText(cleaned) ? cleaned : '';
}

function resolveEffectiveVoiceName(isDialogue: boolean, voiceSettings: OfflineVoiceSettings): string {
  const { voiceURI, dialogueSeparation, dialogueVoiceURI } = voiceSettings;
  if (dialogueSeparation && isDialogue) {
    if (dialogueVoiceURI === FREE_CLOUD_VOICE_ID) {
      return FREE_CLOUD_VOICE_ID;
    }
    if (dialogueVoiceURI && AI_VOICE_ID_TO_NAME[dialogueVoiceURI]) {
      return AI_VOICE_ID_TO_NAME[dialogueVoiceURI];
    }
    if (AI_VOICE_ID_TO_NAME[voiceURI]) {
      const pairedId = COMPLEMENTARY_AI_VOICE[voiceURI];
      if (pairedId && AI_VOICE_ID_TO_NAME[pairedId]) {
        return AI_VOICE_ID_TO_NAME[pairedId];
      }
    }
  }
  if (voiceURI === FREE_CLOUD_VOICE_ID) {
    return FREE_CLOUD_VOICE_ID;
  }
  return AI_VOICE_ID_TO_NAME[voiceURI] || 'Fenrir';
}

function planChapterAudioChunks(
  paragraphs: string[],
  bookId: string,
  voiceSettings: OfflineVoiceSettings
): PlannedAudioChunk[] {
  const sentences = splitParagraphsForPlanner(paragraphs);
  const chunks: PlannedAudioChunk[] = [];

  const findNextNonEmpty = (from: number): number => {
    for (let i = Math.max(0, from); i < sentences.length; i++) {
      const cand = sentences[i];
      if (!cand) continue;
      if (hasSpeakableSpeechText(formatSentenceForSpeech(cand.text, bookId))) {
        return i;
      }
    }
    return -1;
  };

  let cursor = findNextNonEmpty(0);
  while (cursor !== -1 && cursor < sentences.length) {
    const first = sentences[cursor];
    const firstSpoken = formatSentenceForSpeech(first.text, bookId);
    const firstVoiceName = resolveEffectiveVoiceName(first.isDialogue, voiceSettings);

    if (!firstSpoken) {
      cursor = findNextNonEmpty(cursor + 1);
      continue;
    }

    const picked: Array<{ sentence: PlannerSentence; spoken: string }> = [
      { sentence: first, spoken: firstSpoken }
    ];
    let combinedLength = firstSpoken.length;
    let lastParagraphIdx = first.paragraphIndex;

    for (let idx = cursor + 1; idx < sentences.length; idx++) {
      const candidate = sentences[idx];
      if (!candidate) break;
      const spoken = formatSentenceForSpeech(candidate.text, bookId);
      if (!spoken) continue;

      const candidateVoiceName = resolveEffectiveVoiceName(candidate.isDialogue, voiceSettings);
      if (candidateVoiceName !== firstVoiceName) break;

      const isParagraphTransition = candidate.paragraphIndex !== lastParagraphIdx;
      const prevPiece = picked[picked.length - 1].spoken;
      const needsNaturalStop =
        isParagraphTransition && !/[.!?…,:;]["”»'’)]*$/u.test(prevPiece);
      const separatorOverhead = needsNaturalStop ? 2 : 1;
      const projectedLen = combinedLength + separatorOverhead + spoken.length;

      if (projectedLen > SERVER_MAX_TTS_CHARS || projectedLen > BLOCK_HARD_MAX_CHARS) break;
      if (combinedLength >= BLOCK_TARGET_MIN_CHARS && projectedLen > BLOCK_TARGET_MAX_CHARS) {
        break;
      }

      picked.push({ sentence: candidate, spoken });
      combinedLength = projectedLen;
      lastParagraphIdx = candidate.paragraphIndex;
      if (combinedLength >= BLOCK_TARGET_MAX_CHARS) break;
    }

    const formattedSegments = picked.map((item, idx) => {
      let segmentText = item.spoken.trim();
      const nextItem = picked[idx + 1];
      const isParagraphBreak = Boolean(
        nextItem && nextItem.sentence.paragraphIndex !== item.sentence.paragraphIndex
      );
      if (isParagraphBreak && !/[.!?…,:;]["”»'’)]*$/u.test(segmentText)) {
        segmentText = `${segmentText}.`;
      }
      return segmentText;
    });

    const combinedText = formattedSegments.join(' ').slice(0, SERVER_MAX_TTS_CHARS);
    const lastSentence = picked[picked.length - 1].sentence;
    const cacheUrl = buildAudioCacheKey({
      voice: firstVoiceName,
      pitch: firstVoiceName === FREE_CLOUD_VOICE_ID ? '' : voiceSettings.pitchProfile,
      rate: 1,
      text: combinedText
    });

    chunks.push({
      voiceName: firstVoiceName,
      spokenText: combinedText,
      cacheUrl
    });

    cursor = findNextNonEmpty(lastSentence.index + 1);
  }

  return chunks;
}

async function resolveChapterParagraphsForOffline(
  bookId: string,
  chapterData: ChapterContent
): Promise<string[]> {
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
      forceFromOriginal: forcedOriginal
    });
    if (instant.translatedParagraphs.length > 0) {
      return instant.translatedParagraphs;
    }
    return extractParagraphsFromChapterHtml(instant.translatedHtml || chapterData.content);
  } catch {
    return extractParagraphsFromChapterHtml(chapterData.content);
  }
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/wav' });
}

async function fetchCloudAudioBlobStandalone(
  text: string,
  voiceName: string,
  pitchProfile: PitchProfileId,
  externalSignal?: AbortSignal
): Promise<Blob> {
  const controller = new AbortController();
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
      ? window.setTimeout(() => controller.abort(), CHUNK_FETCH_TIMEOUT_MS)
      : null;

  try {
    if (voiceName === FREE_CLOUD_VOICE_ID) {
      const res = await apiFetch('/api/tts/free', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, tl: 'tr' }),
        signal: controller.signal
      });
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errPayload.error || 'Ücretsiz bulut ses verisi alınamadı.');
      }
      const rawBlob = await res.blob();
      if (!rawBlob || rawBlob.size === 0) {
        throw new Error('Boş ses yanıtı alındı.');
      }
      return rawBlob.type && rawBlob.type.includes('audio/')
        ? rawBlob
        : new Blob([rawBlob], { type: 'audio/mpeg' });
    }

    const res = await apiFetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        voiceName,
        pitchProfile
      }),
      signal: controller.signal
    });
    const payload = (await res.json().catch(() => ({}))) as {
      audioBase64?: string;
      mimeType?: string;
      error?: string;
    };
    if (!res.ok || !payload.audioBase64) {
      throw new Error(payload.error || 'Yapay zeka ses verisi alınamadı.');
    }
    return base64ToBlob(payload.audioBase64, payload.mimeType || 'audio/wav');
  } finally {
    if (timeoutId !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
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

    const paragraphs = await resolveChapterParagraphsForOffline(bookId, chapterData);
    if (signal?.aborted) break;

    const chunks = planChapterAudioChunks(paragraphs, bookId, voiceSettings);
    progress.totalChunksInChapter = chunks.length;
    notify();

    if (chunks.length === 0) {
      progress.completedChapters += 1;
      notify();
      continue;
    }

    const chapterKeys: string[] = [];
    let chapterBytes = 0;
    let chapterHadFailure = false;

    for (let c = 0; c < chunks.length; c++) {
      if (signal?.aborted) break;

      const chunk = chunks[c];
      progress.currentChunk = c + 1;
      progress.statusMessage = `Bölüm ${i + 1}/${slice.length} · Parça ${c + 1}/${chunks.length}`;
      notify();

      try {
        const existingBlob = await getCachedAudioBlob(chunk.cacheUrl);
        if (existingBlob && existingBlob.size > 0) {
          chapterKeys.push(chunk.cacheUrl);
          chapterBytes += existingBlob.size;
          progress.skippedChunks += 1;
          notify();
          continue;
        }

        const blob = await fetchCloudAudioBlobStandalone(
          chunk.spokenText,
          chunk.voiceName,
          voiceSettings.pitchProfile,
          signal
        );

        if (signal?.aborted) break;

        const stored = await putCachedAudioBlob(chunk.cacheUrl, blob, { trackAsLoose: true });
        if (stored) {
          chapterKeys.push(chunk.cacheUrl);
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

      if (c + 1 < chunks.length && !signal?.aborted) {
        await abortableDelay(INTER_CHUNK_DELAY_MS, signal);
      }
    }

    if (signal?.aborted) break;

    if (!chapterHadFailure && chapterKeys.length === chunks.length) {
      recordCachedChapterMeta({
        bookId,
        chapterId: `${bookId}:${meta.index}`,
        chapterIndex: meta.index,
        chapterTitle: meta.title || `Bölüm ${meta.index + 1}`,
        keys: chapterKeys,
        byteSize: chapterBytes,
        updatedAt: Date.now()
      });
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
    activeAbortController = null;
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
      downloadSnapshot = next;
      emitDownloadChange();
    }
  }).finally(() => {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  });
}
