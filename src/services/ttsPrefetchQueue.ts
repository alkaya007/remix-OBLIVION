import type { ChapterMeta, PitchProfileId } from '../types';
import { apiFetch } from '../utils/apiAuth';
import { extractParagraphsFromChapterHtml } from '../utils/chapterParagraphs';
import * as FenrirDB from './db';
import {
  getCachedInstantTranslationForChapter,
  isChapterForcedOriginalMode,
  isChapterPermanentlyTranslated,
  isInstantTranslateEnabled
} from './instantTranslate';
import { applyPronunciationRules, hasSpeakableSpeechText, sanitizeSpeechText } from './pronunciation';
import {
  AI_TURKISH_VOICES,
  FREE_CLOUD_VOICE_ID,
  isAiVoiceId,
  isFreeCloudVoiceId,
  isPersistentAudioVoiceId,
  splitParagraphsIntoSentences
} from './tts';
import {
  buildTtsCacheUrl,
  hasCachedAudioBlob,
  isLiveTtsBusy,
  putCachedAudioBlob
} from './ttsAudioCache';

export type TtsPrefetchDepth = 0 | 1 | 3 | 10;

export interface TtsQueueSettings {
  prefetchDepth: TtsPrefetchDepth;
}

export interface PrefetchVoiceSettings {
  voiceURI: string;
  pitchProfile: PitchProfileId;
  dialogueSeparation: boolean;
  dialogueVoiceURI: string;
}

export interface BatchPrefetchProgress {
  active: boolean;
  bookId: string | null;
  currentChapter: number;
  totalChapters: number;
  currentChapterTitle: string;
  completedChapters: number;
  cachedChunks: number;
  totalChunks: number;
  message: string;
  stoppedOffline?: boolean;
}

export interface StartBatchPrefetchParams {
  bookId: string;
  chapters: ChapterMeta[];
  startChapterIndex?: number;
  voiceSettings: PrefetchVoiceSettings;
  onProgress?: (progress: BatchPrefetchProgress) => void;
}

export interface AutoPrefetchSessionParams {
  bookId: string;
  chaptersList: ChapterMeta[];
  currentChapterIndex: number;
  voiceSettings: PrefetchVoiceSettings;
}

const QUEUE_SETTINGS_STORAGE_KEY = 'oblivion_tts_queue_settings_v1';
const PREFETCH_INTER_CHUNK_DELAY_MS = 350;
const LIVE_PLAYBACK_YIELD_POLL_MS = 220;
const PREFETCH_FETCH_TIMEOUT_MS = 18_000;
const MAX_BATCH_CHAPTERS = 10;

// Must match FenrirTTSEngine block chunking parameters 1:1 so cache keys hit 100% identically
const BLOCK_TARGET_MIN_CHARS = 1400;
const BLOCK_TARGET_MAX_CHARS = 1800;
const BLOCK_HARD_MAX_CHARS = 1950;
const SERVER_MAX_TTS_CHARS = 3900;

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

// Queue settings persistence
const settingsListeners = new Set<() => void>();

function normalizeDepth(raw: unknown): TtsPrefetchDepth {
  if (raw === 0 || raw === 1 || raw === 3 || raw === 10) return raw;
  return 1;
}

export function getTtsQueueSettings(): TtsQueueSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { prefetchDepth: 1 };
    }
    const raw = window.localStorage.getItem(QUEUE_SETTINGS_STORAGE_KEY);
    if (!raw) return { prefetchDepth: 1 };
    const parsed = JSON.parse(raw) as Partial<TtsQueueSettings>;
    return { prefetchDepth: normalizeDepth(parsed?.prefetchDepth) };
  } catch {
    return { prefetchDepth: 1 };
  }
}

export function setTtsPrefetchDepth(depth: TtsPrefetchDepth): TtsQueueSettings {
  const next: TtsQueueSettings = { prefetchDepth: normalizeDepth(depth) };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(QUEUE_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage errors
  }
  if (next.prefetchDepth === 0) {
    stopAutoPrefetch();
  }
  settingsListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore
    }
  });
  return next;
}

export function subscribeTtsQueueSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

// Speech chunk builder matching FenrirTTSEngine.buildAiBatchStartingAt 1:1
interface PrefetchAudioChunk {
  spokenText: string;
  voiceName: string;
  pitchProfile: PitchProfileId;
  cacheUrl: string;
}

function resolveEffectiveVoiceName(
  isDialogue: boolean,
  voiceSettings: PrefetchVoiceSettings
): string {
  const { voiceURI, dialogueSeparation, dialogueVoiceURI } = voiceSettings;
  if (dialogueSeparation && isDialogue) {
    if (isFreeCloudVoiceId(dialogueVoiceURI)) {
      return FREE_CLOUD_VOICE_ID;
    }
    if (dialogueVoiceURI && isAiVoiceId(dialogueVoiceURI)) {
      const chosen = AI_TURKISH_VOICES.find((v) => v.id === dialogueVoiceURI);
      if (chosen) return chosen.voiceName;
    }
    if (isAiVoiceId(voiceURI)) {
      const pairedId = COMPLEMENTARY_AI_VOICE[voiceURI];
      if (pairedId) {
        const paired = AI_TURKISH_VOICES.find((v) => v.id === pairedId);
        if (paired) return paired.voiceName;
      }
    }
  }

  if (isFreeCloudVoiceId(voiceURI)) {
    return FREE_CLOUD_VOICE_ID;
  }

  const found = AI_TURKISH_VOICES.find((v) => v.id === voiceURI) || AI_TURKISH_VOICES[0];
  return found.voiceName;
}

function formatTextForPrefetch(rawText: string, bookId: string): string {
  const withRules = applyPronunciationRules(rawText, bookId);
  const cleaned = sanitizeSpeechText(withRules);
  return hasSpeakableSpeechText(cleaned) ? cleaned : '';
}

function buildPrefetchChunksForParagraphs(
  paragraphs: string[],
  bookId: string,
  voiceSettings: PrefetchVoiceSettings
): PrefetchAudioChunk[] {
  const sentences = splitParagraphsIntoSentences(paragraphs, 150);
  if (sentences.length === 0) return [];

  const chunks: PrefetchAudioChunk[] = [];
  let cursor = 0;

  while (cursor < sentences.length) {
    // Advance to next speakable sentence
    let startIndex = -1;
    for (let i = cursor; i < sentences.length; i++) {
      if (hasSpeakableSpeechText(formatTextForPrefetch(sentences[i].text, bookId))) {
        startIndex = i;
        break;
      }
    }
    if (startIndex === -1) break;

    const first = sentences[startIndex];
    const firstSpoken = formatTextForPrefetch(first.text, bookId);
    const firstVoiceName = resolveEffectiveVoiceName(first.isDialogue, voiceSettings);

    const picked: Array<{ paragraphIndex: number; spoken: string }> = [
      { paragraphIndex: first.paragraphIndex, spoken: firstSpoken }
    ];
    let combinedLength = firstSpoken.length;
    let lastParagraphIdx = first.paragraphIndex;
    let endIndex = startIndex;

    for (let idx = startIndex + 1; idx < sentences.length; idx++) {
      const candidate = sentences[idx];
      if (!candidate) break;
      const spoken = formatTextForPrefetch(candidate.text, bookId);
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

      picked.push({ paragraphIndex: candidate.paragraphIndex, spoken });
      combinedLength = projectedLen;
      lastParagraphIdx = candidate.paragraphIndex;
      endIndex = idx;
      if (combinedLength >= BLOCK_TARGET_MAX_CHARS) break;
    }

    const formattedSegments = picked.map((item, idx) => {
      let segmentText = item.spoken.trim();
      const nextItem = picked[idx + 1];
      const isParagraphBreak = Boolean(nextItem && nextItem.paragraphIndex !== item.paragraphIndex);
      if (isParagraphBreak && !/[.!?…,:;]["”»'’)]*$/u.test(segmentText)) {
        segmentText = `${segmentText}.`;
      }
      return segmentText;
    });

    const combinedText = formattedSegments.join(' ').slice(0, SERVER_MAX_TTS_CHARS);
    const cacheUrl = buildTtsCacheUrl({
      voice: firstVoiceName,
      pitch: firstVoiceName === FREE_CLOUD_VOICE_ID ? '' : voiceSettings.pitchProfile,
      rate: 1,
      text: combinedText
    });

    chunks.push({
      spokenText: combinedText,
      voiceName: firstVoiceName,
      pitchProfile: voiceSettings.pitchProfile,
      cacheUrl
    });

    cursor = endIndex + 1;
  }

  return chunks;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/wav' });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    if (typeof window === 'undefined') {
      resolve(true);
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitWhileLiveTtsBusy(signal: AbortSignal): Promise<boolean> {
  while (isLiveTtsBusy()) {
    if (signal.aborted) return false;
    const ok = await sleepAbortable(LIVE_PLAYBACK_YIELD_POLL_MS, signal);
    if (!ok) return false;
  }
  return !signal.aborted;
}

async function fetchSingleAudioBlobForPrefetch(
  chunk: PrefetchAudioChunk,
  parentSignal: AbortSignal
): Promise<Blob | null> {
  if (parentSignal.aborted) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), PREFETCH_FETCH_TIMEOUT_MS)
      : null;

  try {
    if (chunk.voiceName === FREE_CLOUD_VOICE_ID) {
      const res = await apiFetch('/api/tts/free', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunk.spokenText, tl: 'tr' }),
        signal: controller.signal
      });
      if (!res.ok) return null;
      const rawBlob = await res.blob();
      if (!rawBlob || rawBlob.size === 0) return null;
      return rawBlob.type && rawBlob.type.includes('audio/')
        ? rawBlob
        : new Blob([rawBlob], { type: 'audio/mpeg' });
    }

    const res = await apiFetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: chunk.spokenText,
        voiceName: chunk.voiceName,
        pitchProfile: chunk.pitchProfile
      }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const payload = (await res.json().catch(() => ({}))) as {
      audioBase64?: string;
      mimeType?: string;
    };
    if (!payload.audioBase64) return null;
    return base64ToBlob(payload.audioBase64, payload.mimeType || 'audio/wav');
  } catch {
    return null;
  } finally {
    if (timer !== null && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function loadChapterParagraphsReadOnly(
  bookId: string,
  chapterMeta: ChapterMeta
): Promise<{ title: string; paragraphs: string[] } | null> {
  try {
    const ch = await FenrirDB.getChapter(bookId, chapterMeta.index);
    if (!ch) return null;

    // Respect cached instant translation if active (strictly read-only, never burns extra API calls)
    const forcedOrig = isChapterForcedOriginalMode(bookId, ch.index);
    const wantsInstant =
      forcedOrig || (isInstantTranslateEnabled() && !isChapterPermanentlyTranslated(ch));

    if (wantsInstant) {
      const cachedInstant = getCachedInstantTranslationForChapter(bookId, ch.index, forcedOrig);
      if (cachedInstant && cachedInstant.translatedParagraphs.length > 0) {
        return {
          title: cachedInstant.translatedTitle || ch.title || chapterMeta.title || `Bölüm ${ch.index + 1}`,
          paragraphs: cachedInstant.translatedParagraphs
        };
      }
    }

    return {
      title: ch.title || chapterMeta.title || `Bölüm ${ch.index + 1}`,
      paragraphs: extractParagraphsFromChapterHtml(ch.content)
    };
  } catch {
    return null;
  }
}

// ============================================================
// 1. Background Auto-Prefetch (Gapless Handoff)
// ============================================================
let autoAbortController: AbortController | null = null;
let autoRunId = 0;

export function stopAutoPrefetch(): void {
  autoRunId += 1;
  if (autoAbortController) {
    autoAbortController.abort();
    autoAbortController = null;
  }
}

/**
 * Low-priority background prefetch triggered lightly during active TTS playback.
 * Pre-warms the first 5 chunks of the next chapter first (for <5ms gapless handoff),
 * then completes upcoming chapters up to user's configured prefetchDepth (1, 3, or 10).
 */
export function scheduleAutoPrefetchForSession(params: AutoPrefetchSessionParams): void {
  try {
    const { prefetchDepth } = getTtsQueueSettings();
    if (prefetchDepth <= 0) {
      stopAutoPrefetch();
      return;
    }
    if (!isPersistentAudioVoiceId(params.voiceSettings.voiceURI)) {
      stopAutoPrefetch();
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      stopAutoPrefetch();
      return;
    }
    if (batchProgress.active) {
      // Manual batch prefetch is already running; don't compete for bandwidth
      return;
    }

    const upcomingChapters = params.chaptersList.slice(
      params.currentChapterIndex + 1,
      params.currentChapterIndex + 1 + prefetchDepth
    );
    if (upcomingChapters.length === 0) {
      stopAutoPrefetch();
      return;
    }

    stopAutoPrefetch();
    const runId = ++autoRunId;
    const controller = new AbortController();
    autoAbortController = controller;
    const signal = controller.signal;

    void (async () => {
      try {
        // Give live playback initial headroom before starting background prefetch
        const ready = await sleepAbortable(1200, signal);
        if (!ready || runId !== autoRunId) return;

        for (let chPos = 0; chPos < upcomingChapters.length; chPos++) {
          if (signal.aborted || runId !== autoRunId || batchProgress.active) return;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

          const chapterMeta = upcomingChapters[chPos];
          const loaded = await loadChapterParagraphsReadOnly(params.bookId, chapterMeta);
          if (!loaded || signal.aborted || runId !== autoRunId) continue;

          const chunks = buildPrefetchChunksForParagraphs(
            loaded.paragraphs,
            params.bookId,
            params.voiceSettings
          );
          if (chunks.length === 0) continue;

          const chapterId = `${params.bookId}_${chapterMeta.index}`;
          const totalChunks = chunks.length;

          // Prioritize first 5 chunks of next chapter immediately, then finish remaining chunks
          for (let i = 0; i < chunks.length; i++) {
            if (signal.aborted || runId !== autoRunId || batchProgress.active) return;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

            const chunk = chunks[i];
            const already = await hasCachedAudioBlob(chunk.cacheUrl);
            if (already) continue;

            const canProceed = await waitWhileLiveTtsBusy(signal);
            if (!canProceed || runId !== autoRunId || batchProgress.active) return;

            const blob = await fetchSingleAudioBlobForPrefetch(chunk, signal);
            if (signal.aborted || runId !== autoRunId) return;

            if (blob) {
              await putCachedAudioBlob(chunk.cacheUrl, blob, {
                bookId: params.bookId,
                chapterId,
                chapterTitle: loaded.title,
                totalChunks
              });
            } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              // Offline mid-prefetch -> stop silently
              return;
            }

            // Gentle ~350ms pacing between sequential background chunks
            const keptAlive = await sleepAbortable(PREFETCH_INTER_CHUNK_DELAY_MS, signal);
            if (!keptAlive || runId !== autoRunId) return;
          }
        }
      } catch {
        // Auto-prefetch must never surface errors
      } finally {
        if (autoAbortController === controller) {
          autoAbortController = null;
        }
      }
    })();
  } catch {
    // Fault isolation
  }
}

// ============================================================
// 2. Manual Batch Prefetch ("Sonraki 10 Bölümü Çevrimdışı Hazırla")
// ============================================================
let batchAbortController: AbortController | null = null;
let batchProgress: BatchPrefetchProgress = {
  active: false,
  bookId: null,
  currentChapter: 0,
  totalChapters: 0,
  currentChapterTitle: '',
  completedChapters: 0,
  cachedChunks: 0,
  totalChunks: 0,
  message: ''
};

const batchListeners = new Set<() => void>();

function updateBatchProgress(
  next: BatchPrefetchProgress,
  onProgress?: (p: BatchPrefetchProgress) => void
): void {
  batchProgress = next;
  try {
    onProgress?.(next);
  } catch {
    // Ignore
  }
  batchListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore
    }
  });
}

export function getBatchPrefetchSnapshot(): BatchPrefetchProgress {
  return batchProgress;
}

export function subscribeBatchPrefetch(listener: () => void): () => void {
  batchListeners.add(listener);
  return () => {
    batchListeners.delete(listener);
  };
}

export function stopBatchPrefetch(): void {
  if (batchAbortController) {
    batchAbortController.abort();
    batchAbortController = null;
  }
  if (batchProgress.active) {
    updateBatchProgress({
      ...batchProgress,
      active: false,
      message: 'Ön-hazırlama durduruldu.'
    });
  }
}

export async function startBatchPrefetch(
  params: StartBatchPrefetchParams
): Promise<BatchPrefetchProgress> {
  stopBatchPrefetch();
  stopAutoPrefetch();

  if (!isPersistentAudioVoiceId(params.voiceSettings.voiceURI)) {
    const idle: BatchPrefetchProgress = {
      active: false,
      bookId: params.bookId,
      currentChapter: 0,
      totalChapters: 0,
      currentChapterTitle: '',
      completedChapters: 0,
      cachedChunks: 0,
      totalChunks: 0,
      message: 'Önbelleğe hazırlama için bulut veya yapay zeka sesi seçili olmalıdır.'
    };
    updateBatchProgress(idle, params.onProgress);
    return idle;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineState: BatchPrefetchProgress = {
      active: false,
      bookId: params.bookId,
      currentChapter: 0,
      totalChapters: 0,
      currentChapterTitle: '',
      completedChapters: 0,
      cachedChunks: 0,
      totalChunks: 0,
      message: 'İnternet bağlantısı yok — çevrimdışı hazırlama başlatılamadı.',
      stoppedOffline: true
    };
    updateBatchProgress(offlineState, params.onProgress);
    return offlineState;
  }

  const startIdx = Math.max(0, params.startChapterIndex ?? 0);
  const targets = params.chapters.slice(startIdx, startIdx + MAX_BATCH_CHAPTERS);

  if (targets.length === 0) {
    const emptyState: BatchPrefetchProgress = {
      active: false,
      bookId: params.bookId,
      currentChapter: 0,
      totalChapters: 0,
      currentChapterTitle: '',
      completedChapters: 0,
      cachedChunks: 0,
      totalChunks: 0,
      message: 'Hazırlanacak bölüm bulunamadı.'
    };
    updateBatchProgress(emptyState, params.onProgress);
    return emptyState;
  }

  const controller = new AbortController();
  batchAbortController = controller;
  const signal = controller.signal;

  let completedChapters = 0;
  let totalCachedChunks = 0;
  let totalPlannedChunks = 0;

  updateBatchProgress(
    {
      active: true,
      bookId: params.bookId,
      currentChapter: 1,
      totalChapters: targets.length,
      currentChapterTitle: targets[0]?.title || `Bölüm ${startIdx + 1}`,
      completedChapters: 0,
      cachedChunks: 0,
      totalChunks: 0,
      message: `Bölüm 1/${targets.length} hazırlanıyor...`
    },
    params.onProgress
  );

  try {
    for (let idx = 0; idx < targets.length; idx++) {
      if (signal.aborted) break;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const offlineStop: BatchPrefetchProgress = {
          active: false,
          bookId: params.bookId,
          currentChapter: idx + 1,
          totalChapters: targets.length,
          currentChapterTitle: targets[idx]?.title || '',
          completedChapters,
          cachedChunks: totalCachedChunks,
          totalChunks: totalPlannedChunks,
          message: 'Bağlantı kesildi — hazırlanan bölümler çevrimdışı için korundu.',
          stoppedOffline: true
        };
        updateBatchProgress(offlineStop, params.onProgress);
        return offlineStop;
      }

      const chapterMeta = targets[idx];
      const loaded = await loadChapterParagraphsReadOnly(params.bookId, chapterMeta);
      if (signal.aborted) break;
      if (!loaded) continue;

      const chunks = buildPrefetchChunksForParagraphs(
        loaded.paragraphs,
        params.bookId,
        params.voiceSettings
      );
      const chapterId = `${params.bookId}_${chapterMeta.index}`;
      totalPlannedChunks += chunks.length;

      updateBatchProgress(
        {
          active: true,
          bookId: params.bookId,
          currentChapter: idx + 1,
          totalChapters: targets.length,
          currentChapterTitle: loaded.title,
          completedChapters,
          cachedChunks: totalCachedChunks,
          totalChunks: totalPlannedChunks,
          message: `Bölüm ${idx + 1}/${targets.length} hazırlanıyor...`
        },
        params.onProgress
      );

      let chapterFailures = 0;
      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        if (signal.aborted) break;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;

        const chunk = chunks[cIdx];
        const already = await hasCachedAudioBlob(chunk.cacheUrl);
        if (already) {
          totalCachedChunks += 1;
          continue;
        }

        const canGo = await waitWhileLiveTtsBusy(signal);
        if (!canGo) break;

        const blob = await fetchSingleAudioBlobForPrefetch(chunk, signal);
        if (signal.aborted) break;

        if (blob) {
          await putCachedAudioBlob(chunk.cacheUrl, blob, {
            bookId: params.bookId,
            chapterId,
            chapterTitle: loaded.title,
            totalChunks: chunks.length
          });
          totalCachedChunks += 1;
        } else {
          chapterFailures += 1;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
        }

        updateBatchProgress(
          {
            active: true,
            bookId: params.bookId,
            currentChapter: idx + 1,
            totalChapters: targets.length,
            currentChapterTitle: loaded.title,
            completedChapters,
            cachedChunks: totalCachedChunks,
            totalChunks: totalPlannedChunks,
            message: `Bölüm ${idx + 1}/${targets.length} hazırlanıyor... (${cIdx + 1}/${chunks.length})`
          },
          params.onProgress
        );

        const keptAlive = await sleepAbortable(PREFETCH_INTER_CHUNK_DELAY_MS, signal);
        if (!keptAlive) break;
      }

      if (signal.aborted) break;
      if (chapterFailures === 0) {
        completedChapters += 1;
      }
    }

    const doneState: BatchPrefetchProgress = {
      active: false,
      bookId: params.bookId,
      currentChapter: targets.length,
      totalChapters: targets.length,
      currentChapterTitle: '',
      completedChapters,
      cachedChunks: totalCachedChunks,
      totalChunks: totalPlannedChunks,
      message: signal.aborted
        ? `Durduruldu (${completedChapters} bölüm çevrimdışı hazır).`
        : completedChapters > 0
        ? `${completedChapters} bölüm çevrimdışı dinleme için hazırlandı.`
        : 'Bölümler zaten önbellekte veya hazırlanamadı.'
    };
    updateBatchProgress(doneState, params.onProgress);
    return doneState;
  } catch {
    const safeStop: BatchPrefetchProgress = {
      active: false,
      bookId: params.bookId,
      currentChapter: completedChapters,
      totalChapters: targets.length,
      currentChapterTitle: '',
      completedChapters,
      cachedChunks: totalCachedChunks,
      totalChunks: totalPlannedChunks,
      message: 'Ön-hazırlama tamamlanamadı.'
    };
    updateBatchProgress(safeStop, params.onProgress);
    return safeStop;
  } finally {
    if (batchAbortController === controller) {
      batchAbortController = null;
    }
  }
}
