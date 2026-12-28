import type { SleepTimerMode } from '../components/TtsPlayerSheet';
import type { Book, ChapterContent, ChapterMeta, PitchProfileId, TtsStatus } from '../types';
import { extractParagraphsFromChapterHtml } from '../utils/chapterParagraphs';
import * as FenrirDB from './db';
import {
  getCachedInstantTranslationForChapter,
  getInstantTranslationForChapter,
  isChapterForcedOriginalMode,
  isChapterPermanentlyTranslated,
  isInstantTranslateEnabled,
  prefetchInstantTranslation,
  subscribeForcedOriginalMode,
  subscribeInstantTranslate
} from './instantTranslate';
import { FenrirMediaSession } from './mediaSession';
import {
  closeNotificationPanel,
  isNotificationApiSupported,
  isNotificationPanelEnabled,
  requestNotificationPanelEnable,
  setNotificationPanelEnabled as persistNotificationPanelEnabled,
  subscribeNotificationPanelCommands,
  syncNotificationPanel
} from './notificationPanel';
import {
  autoCacheSingleChapterSilent,
  getOfflineDownloadSnapshot,
  inspectAheadChaptersCacheReadiness,
  isCloudVoiceForOfflineCache,
  isOfflineAudioCacheSupported,
  subscribeOfflineAudioCache,
  subscribeOfflineDownload,
  type AutoCacheNext3Status,
  type OfflineVoiceSettings
} from './offlineAudioCache';
import { addListeningSeconds } from './readingStats';
import {
  getShakeSettings,
  startShakeListener,
  stopShakeListener,
  subscribeShakeSettings
} from './shakeDetector';
import {
  FenrirTTS,
  formatTextForSpeech,
  loadTtsChapterProgress,
  saveTtsChapterProgress,
  splitParagraphsIntoSentences,
  type SpeechSentence
} from './tts';

export type { AutoCacheNext3Status };

const CHAPTER_END_SLEEP_CHECK_KEY = 'oblivion_tts_chapter_end_sleep_check';
const CHAPTER_END_CHIME_KEY = 'oblivion_tts_chapter_end_chime';
const AUTO_CACHE_NEXT3_KEY = 'oblivion_tts_auto_cache_next3';
const WAKE_CHECK_DURATION_MS = 20_000;
const WAKE_CONFIRM_DOUBLE_SKIP_GUARD_MS = 1400;
const DEFAULT_WORD_SEEK_STEP = 12;
const LISTENING_FLUSH_INTERVAL_SEC = 30;
const MAX_LISTENING_FLUSH_SEC = 600;
const AUTO_CACHE_START_DELAY_MS = 6000;
const AUTO_CACHE_INTER_CHUNK_DELAY_MS = 1100;
const MAX_CONSECUTIVE_EMPTY_CHAPTER_SKIPS = 5;
const INSTANT_TRANSLATE_RETRY_DELAYS_MS = [1200, 2500] as const;

export interface TtsSession {
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  coverSrc: string | null;
  chapterIndex: number;
  chapterMetaIndex: number;
  chapterTitle: string;
  totalChapters: number;
  chaptersList: ChapterMeta[];
  sentences: SpeechSentence[];
  currentSentenceIndex: number;
  currentParagraphIndex: number;
  status: TtsStatus;
  translationMode?: 'default' | 'instant' | 'forced-original';
  sentencesVersionKey?: string;
  isHidden?: boolean;
}

export interface GlobalTtsSnapshot {
  session: TtsSession | null;
  playerVisible: boolean;
  playerExpanded: boolean;
  rate: number;
  pitch: PitchProfileId;
  voiceURI: string;
  voices: SpeechSynthesisVoice[];
  dialogueSeparation: boolean;
  dialogueVoiceURI: string;
  headphoneProtect: boolean;
  volumeNormalize: boolean;
  notificationPanelEnabled: boolean;
  notificationApiSupported: boolean;
  sleepTimerMode: SleepTimerMode;
  sleepRemainingSec: number;
  chapterEndSleepCheckEnabled: boolean;
  chapterEndChimeEnabled: boolean;
  wakeCheckActive: boolean;
  wakeCheckRemainingSec: number;
  wakeCheckNextChapterTitle: string | null;
  autoCacheNext3Enabled: boolean;
  autoCacheStatus: AutoCacheNext3Status;
  elapsedSec: number;
  totalSec: number;
  currentSentenceText: string;
}

export interface StartTtsChapterParams {
  book: Book;
  chaptersList?: ChapterMeta[];
  chapterIndex: number;
  chapterTitle?: string;
  paragraphs?: string[];
  startSentenceIndex?: number | null;
  startParagraphIndex?: number | null;
  coverSrc?: string | null;
  expandPlayer?: boolean;
  autoPlay?: boolean;
  translationMode?: 'default' | 'instant' | 'forced-original';
}

export interface GlobalTtsUiHooks {
  onShowToast?: (message: string, isError?: boolean) => void;
  onChapterReadUpdated?: (bookId: string, readChapters: number[]) => void;
  onBookProgressUpdated?: (bookId: string) => void;
}

function loadChapterEndSleepCheckEnabled(): boolean {
  try {
    return localStorage.getItem(CHAPTER_END_SLEEP_CHECK_KEY) === 'true';
  } catch {
    return false;
  }
}

function loadChapterEndChimeEnabled(): boolean {
  try {
    const raw = localStorage.getItem(CHAPTER_END_CHIME_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

function loadAutoCacheNext3Enabled(): boolean {
  try {
    return localStorage.getItem(AUTO_CACHE_NEXT3_KEY) === 'true';
  } catch {
    return false;
  }
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

let previewChimeAudioCtx: AudioContext | null = null;

function playChimeTogglePreview(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!previewChimeAudioCtx || previewChimeAudioCtx.state === 'closed') {
      previewChimeAudioCtx = new AudioCtx();
    }
    const ctx = previewChimeAudioCtx;
    const play = () => {
      if (ctx.state !== 'running') return;
      const now = ctx.currentTime + 0.01;
      const playTone = (freq: number, startOffset: number, duration: number, peakGain: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.02);
      };
      playTone(523.25, 0.0, 0.16, 0.06);
      playTone(659.25, 0.13, 0.22, 0.07);
    };
    if (ctx.state === 'suspended') {
      void ctx.resume().then(play).catch(() => {});
    } else {
      play();
    }
  } catch {
    // Ignore audio context errors in restricted environments
  }
}

type ChapterAdvanceListener = (event: {
  bookId: string;
  chapterIndex: number;
  paragraphIndex: number;
}) => void;

class GlobalTtsController {
  private session: TtsSession | null = null;
  private playerVisible = false;
  private playerExpanded = false;

  private sleepTimerMode: SleepTimerMode = 'off';
  private sleepDeadline: number | null = null;
  private sleepRemainingSec = 0;
  private sleepIntervalId: number | null = null;

  private chapterEndSleepCheckEnabled = loadChapterEndSleepCheckEnabled();
  private chapterEndChimeEnabled = loadChapterEndChimeEnabled();
  private wakeCheckActive = false;
  private wakeCheckRemainingSec = 0;
  private wakeCheckNextChapterIndex: number | null = null;
  private wakeCheckNextChapterTitle: string | null = null;
  private wakeCheckStartedAt = 0;
  private wakeCheckEpoch = 0;
  private wakeCheckFallbackTimerId: number | null = null;
  private wakeActivityCleanup: (() => void) | null = null;
  private shakeListenerReason: 'wake_check' | 'sleep_timer' | null = null;

  private notificationPanelEnabled = isNotificationPanelEnabled();
  private readonly notificationApiSupported = isNotificationApiSupported();

  private lastListeningFlushAt: number | null = null;
  private autoCacheNext3Enabled = loadAutoCacheNext3Enabled();
  private autoCacheStatus: AutoCacheNext3Status = {
    active: false,
    currentChapterTitle: null,
    doneCount: 0,
    targetCount: 0,
    readyAheadCount: 0
  };
  private autoCacheAbortController: AbortController | null = null;
  private autoCacheRunId = 0;
  private autoCacheLastContextKey: string | null = null;
  private autoCachePassiveCheckId = 0;

  private static readonly PROGRESS_SYNC_THROTTLE_MS = 2500;
  private listeners = new Set<() => void>();
  private chapterAdvanceListeners = new Set<ChapterAdvanceListener>();
  private uiHooks: GlobalTtsUiHooks = {};
  private initialized = false;
  private playbackEpoch = 0;
  private chapterLoadCounter = 0;
  private lastPauseCommandAt = 0;
  private lastPlayCommandAt = 0;
  private lastWakeConfirmAt = 0;
  private lastIdbSaveAt = 0;
  private lastNotificationSyncAt = 0;
  private prefetchedInstantKey: string | null = null;
  private nextChapterPreloadCache: {
    bookId: string;
    chapterIndex: number;
    chapterMetaIndex: number;
    settingsKey: string;
    resolved: {
      title: string;
      paragraphs: string[];
      translationMode: 'default' | 'instant' | 'forced-original';
    };
    cachedAt: number;
  } | null = null;
  private nextChapterPrewarmInFlightKey: string | null = null;
  private nextChapterPrewarmAbortController: AbortController | null = null;
  private isEmitting = false;
  private pendingEmit = false;
  private pendingEmitThrottle = true;
  private cachedSnapshot: GlobalTtsSnapshot;

  constructor() {
    this.cachedSnapshot = this.buildSnapshot();
    this.ensureInitialized();
  }

  private buildSnapshot(): GlobalTtsSnapshot {
    const timing = FenrirTTS.getEstimatedTiming(this.session?.currentSentenceIndex ?? 0);
    const rawSentence =
      this.session &&
      this.session.sentences.length > 0 &&
      this.session.currentSentenceIndex >= 0 &&
      this.session.currentSentenceIndex < this.session.sentences.length
        ? this.session.sentences[this.session.currentSentenceIndex]?.text ?? ''
        : '';
    const cleanedSentence = rawSentence.replace(/\s+/g, ' ').trim();
    const currentSentenceText =
      cleanedSentence.length > 220
        ? `${cleanedSentence.slice(0, 217).trimEnd()}…`
        : cleanedSentence;

    return {
      session: this.session,
      playerVisible: this.playerVisible,
      playerExpanded: this.playerExpanded,
      rate: FenrirTTS.getRate(),
      pitch: FenrirTTS.getPitchProfile(),
      voiceURI: FenrirTTS.getVoiceURI(),
      voices: FenrirTTS.getVoices(),
      dialogueSeparation: FenrirTTS.getDialogueSeparationEnabled(),
      dialogueVoiceURI: FenrirTTS.getDialogueVoiceURI(),
      headphoneProtect: FenrirTTS.getHeadphoneProtectEnabled(),
      volumeNormalize: FenrirTTS.getVolumeNormalizeEnabled(),
      notificationPanelEnabled: this.notificationPanelEnabled,
      notificationApiSupported: this.notificationApiSupported,
      sleepTimerMode: this.sleepTimerMode,
      sleepRemainingSec: this.sleepRemainingSec,
      chapterEndSleepCheckEnabled: this.chapterEndSleepCheckEnabled,
      chapterEndChimeEnabled: this.chapterEndChimeEnabled,
      wakeCheckActive: this.wakeCheckActive,
      wakeCheckRemainingSec: this.wakeCheckRemainingSec,
      wakeCheckNextChapterTitle: this.wakeCheckNextChapterTitle,
      autoCacheNext3Enabled: this.autoCacheNext3Enabled,
      autoCacheStatus: { ...this.autoCacheStatus },
      elapsedSec: timing.elapsedSec,
      totalSec: timing.totalSec,
      currentSentenceText
    };
  }

  private emit(options?: { throttleNotification?: boolean }): void {
    const throttle = Boolean(options?.throttleNotification);
    if (this.isEmitting) {
      this.pendingEmit = true;
      this.pendingEmitThrottle = this.pendingEmitThrottle && throttle;
      return;
    }

    this.isEmitting = true;
    let nextThrottle = throttle;
    let passes = 0;
    try {
      do {
        this.pendingEmit = false;
        this.pendingEmitThrottle = true;
        this.cachedSnapshot = this.buildSnapshot();
        this.syncNotification(!nextThrottle);
        for (const listener of this.listeners) {
          try {
            listener();
          } catch {
            // Ignore subscriber errors
          }
        }
        nextThrottle = this.pendingEmitThrottle;
        passes += 1;
      } while (this.pendingEmit && passes < 4);
    } finally {
      this.isEmitting = false;
      this.pendingEmit = false;
      this.pendingEmitThrottle = true;
    }
  }

  private emitChapterAdvanced(bookId: string, chapterIndex: number, paragraphIndex: number): void {
    for (const listener of this.chapterAdvanceListeners) {
      try {
        listener({ bookId, chapterIndex, paragraphIndex });
      } catch {
        // Ignore
      }
    }
  }

  private ensureInitialized(): void {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;

    FenrirTTS.setCallbacks({
      onVoicesChanged: () => {
        this.emit();
      },
      onStateChange: (status) => {
        if (status !== 'playing') {
          this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
        }
        if (this.session) {
          const engineSentenceIdx = FenrirTTS.getCurrentSentenceIndex();
          const hasValidEngineIdx =
            engineSentenceIdx >= 0 && engineSentenceIdx < this.session.sentences.length;
          const nextSentenceIdx = hasValidEngineIdx
            ? engineSentenceIdx
            : this.session.currentSentenceIndex;
          const nextParagraphIdx =
            this.session.sentences[nextSentenceIdx]?.paragraphIndex ??
            this.session.currentParagraphIndex;
          this.session = {
            ...this.session,
            currentSentenceIndex: nextSentenceIdx,
            currentParagraphIndex: nextParagraphIdx,
            status
          };
          if (status === 'paused') {
            this.persistCurrentSessionProgress();
          }
        }
        this.syncListeningTimerState();
        this.scheduleAutoCacheEvaluation();
        this.emit();
      },
      onSentenceChange: (sentenceIdx, paragraphIdx, isBatchTransition) => {
        if (this.checkSleepDeadlineExpired()) return;
        if (!this.session) return;
        if (this.isActivelyListeningForStats()) {
          this.flushListeningDuration({
            minSeconds: LISTENING_FLUSH_INTERVAL_SEC,
            keepTracking: true
          });
        }

        this.session = {
          ...this.session,
          currentSentenceIndex: sentenceIdx,
          currentParagraphIndex: paragraphIdx
        };

        const isHidden = typeof document !== 'undefined' && document.hidden;

        // Only persist progress to storage/IndexedDB on chunk transitions (or seek/screen-wake),
        // avoiding periodic background disk writes during active audio decoding.
        if (isBatchTransition) {
          saveTtsChapterProgress(
            this.session.bookId,
            this.session.chapterIndex,
            sentenceIdx,
            paragraphIdx
          );

          this.lastIdbSaveAt = Date.now();
          const activeBookId = this.session.bookId;
          const totalSentences = this.session.sentences.length;
          const estimatedScroll =
            totalSentences > 1
              ? Number(Math.max(0, Math.min(1, sentenceIdx / (totalSentences - 1))).toFixed(4))
              : 0;

          void FenrirDB.saveReadingProgress({
            bookId: activeBookId,
            chapterIndex: this.session.chapterIndex,
            chapterId: `${activeBookId}_${this.session.chapterIndex}`,
            paragraphIndex: paragraphIdx,
            scrollPercent: estimatedScroll,
            chapterTitle: this.session.chapterTitle,
            totalChapters: this.session.totalChapters
          }).catch(() => {});
        }

        // Pre-warm next untranslated chapter via Instant Translation and pre-warm next chapter's
        // text + first speech batch into RAM audioCache once playback reaches the final ~25% / 2 blocks.
        this.maybePrefetchNextInstantChapter(this.session, sentenceIdx);
        this.maybePrewarmNextChapterForTransition(this.session, sentenceIdx);

        // Skip React UI re-renders while the screen is off to save background CPU
        if (!isHidden) {
          this.emit({ throttleNotification: true });
        }
      },
      onChapterEnd: () => {
        void this.handleEngineChapterEnd();
      },
      onError: (err) => {
        this.uiHooks.onShowToast?.(err.message || 'Sesli okuma başlatılamadı.', true);
      },
      onHeadphoneDisconnect: () => {
        if (this.session) {
          this.persistCurrentSessionProgress();
        }
        this.uiHooks.onShowToast?.('Kulaklık bağlantısı kesildi, okuma duraklatıldı', true);
      },
      onExternalPause: () => {
        if (this.wakeCheckActive) {
          this.cancelWakeCheckAndStop();
          return;
        }
        const now = Date.now();
        if (
          this.session?.status === 'paused' &&
          !FenrirTTS.isEffectivelyPlaying() &&
          now - this.lastPauseCommandAt < 120
        ) {
          return;
        }
        this.lastPauseCommandAt = now;
        this.playbackEpoch++;
        this.chapterLoadCounter++;
        this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
        this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
        if (this.session) {
          this.session = { ...this.session, status: 'paused' };
          this.updateMediaSessionMetadata(this.session);
          FenrirMediaSession.setPlaybackState('paused');
        }
        this.persistCurrentSessionProgress();
        this.emit();
      },
      onExternalPlay: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        if (!this.session) return;
        if (FenrirTTS.isEffectivelyPlaying()) {
          this.session = { ...this.session, status: 'playing' };
          this.syncListeningTimerState();
          this.updateMediaSessionMetadata(this.session);
          FenrirMediaSession.setPlaybackState('playing');
          this.scheduleAutoCacheEvaluation();
          this.emit();
          return;
        }
        this.playOrResume();
      }
    });

    FenrirMediaSession.addKeepAliveTickListener(() => {
      if (this.checkSleepDeadlineExpired()) return;
      this.checkWakeCheckWallClockExpired();
      if (this.isActivelyListeningForStats()) {
        this.flushListeningDuration({
          minSeconds: LISTENING_FLUSH_INTERVAL_SEC,
          keepTracking: true
        });
      }
    });

    FenrirMediaSession.setHandlers({
      onPlay: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        this.playOrResume();
      },
      onPause: () => {
        if (this.wakeCheckActive) {
          this.cancelWakeCheckAndStop();
          return;
        }
        this.pause();
      },
      onStop: () => {
        if (this.wakeCheckActive) {
          this.cancelWakeCheckAndStop();
          return;
        }
        // Android Chrome / OS screen-off audio focus transitions can emit spurious MediaSession 'stop'.
        // Safely pause instead of destroying the session so lock-screen resume & progress remain intact;
        // explicit UI Stop / notification panel Stop still invoke GlobalTts.stop() directly.
        this.pause();
      },
      onNextTrack: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        if (Date.now() - this.lastWakeConfirmAt < WAKE_CONFIRM_DOUBLE_SKIP_GUARD_MS) {
          return;
        }
        void this.goToChapterOffset(1);
      },
      onPreviousTrack: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        if (Date.now() - this.lastWakeConfirmAt < WAKE_CONFIRM_DOUBLE_SKIP_GUARD_MS) {
          return;
        }
        void this.goToChapterOffset(-1);
      },
      onSeekForward: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        if (Date.now() - this.lastWakeConfirmAt < WAKE_CONFIRM_DOUBLE_SKIP_GUARD_MS) {
          return;
        }
        this.seekByWords(DEFAULT_WORD_SEEK_STEP);
      },
      onSeekBackward: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        if (Date.now() - this.lastWakeConfirmAt < WAKE_CONFIRM_DOUBLE_SKIP_GUARD_MS) {
          return;
        }
        this.seekByWords(-DEFAULT_WORD_SEEK_STEP);
      },
      onSeekTo: (seekTimeSec) => {
        if (this.wakeCheckActive) {
          return;
        }
        this.seekToSeconds(seekTimeSec);
      },
      isCurrentlyPlaying: () =>
        Boolean(
          this.wakeCheckActive ||
            (this.session?.status === 'playing' && FenrirTTS.isEffectivelyPlaying())
        )
    });

    subscribeNotificationPanelCommands((cmd) => {
      if (cmd === 'continue_wake_check') {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
        } else {
          this.playOrResume();
        }
        return;
      }
      if (cmd === 'focus') {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
        }
        return;
      }
      if (cmd === 'toggle') {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        this.togglePlay();
        return;
      }
      if (cmd === 'next') {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        this.seekByWords(DEFAULT_WORD_SEEK_STEP);
        return;
      }
      if (cmd === 'prev') {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        this.seekByWords(-DEFAULT_WORD_SEEK_STEP);
        return;
      }
      if (cmd === 'stop') {
        if (this.wakeCheckActive) {
          this.cancelWakeCheckAndStop();
          return;
        }
        this.stop();
      }
    });

    subscribeInstantTranslate(() => {
      this.clearNextChapterPreloadCache();
      void this.refreshActiveChapterLanguage(false);
      this.scheduleAutoCacheEvaluation({ forceRestart: true });
    });

    subscribeForcedOriginalMode((event) => {
      this.clearNextChapterPreloadCache();
      if (
        this.session &&
        this.session.bookId === event.bookId &&
        this.session.chapterMetaIndex === event.chapterIndex
      ) {
        void this.refreshActiveChapterLanguage(false);
      }
      if (this.session && this.session.bookId === event.bookId) {
        this.scheduleAutoCacheEvaluation({ forceRestart: true });
      }
    });

    subscribeOfflineDownload(() => {
      if (getOfflineDownloadSnapshot().running) {
        this.cancelAutoCacheNext3({ resetStatus: false });
      } else {
        this.scheduleAutoCacheEvaluation();
      }
    });

    subscribeOfflineAudioCache(() => {
      if (this.autoCacheNext3Enabled && this.session && !this.autoCacheStatus.active) {
        void this.refreshAutoCacheReadinessPassive();
      }
    });

    window.addEventListener('offline', () => {
      this.cancelAutoCacheNext3({ resetStatus: false });
    });

    window.addEventListener('online', () => {
      this.scheduleAutoCacheEvaluation({ forceRestart: true });
    });

    subscribeShakeSettings(() => {
      try {
        if (!getShakeSettings().enabled) {
          this.stopManagedShakeListener();
        } else if (this.wakeCheckActive && this.shakeListenerReason !== 'wake_check') {
          const currentEpoch = this.playbackEpoch;
          this.shakeListenerReason = 'wake_check';
          startShakeListener(() => {
            if (!this.wakeCheckActive || currentEpoch !== this.playbackEpoch) {
              this.stopManagedShakeListener('wake_check');
              return;
            }
            if (Date.now() - this.wakeCheckStartedAt < 350) return;
            this.confirmWakeCheckAndContinue();
          });
        } else if (
          !this.wakeCheckActive &&
          this.sleepDeadline &&
          this.sleepRemainingSec > 0 &&
          this.sleepRemainingSec <= 60 &&
          this.shakeListenerReason !== 'sleep_timer'
        ) {
          this.activateSleepTimerShakeWindow();
        }
      } catch {
        // Shake settings sync must never impact TTS
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (this.isActivelyListeningForStats()) {
            this.flushListeningDuration({ minSeconds: 1, keepTracking: true });
          }
          if (this.session && this.session.status === 'playing') {
            this.persistCurrentSessionProgress();
          }
          return;
        }
        // Screen turned back on: enforce any elapsed sleep/wake-check deadlines, flush progress & listening time, and sync UI once
        if (this.checkSleepDeadlineExpired()) return;
        if (this.checkWakeCheckWallClockExpired()) return;
        if (this.isActivelyListeningForStats()) {
          this.flushListeningDuration({
            minSeconds: LISTENING_FLUSH_INTERVAL_SEC,
            keepTracking: true
          });
        }
        if (this.session) {
          const engineSentenceIdx = FenrirTTS.getCurrentSentenceIndex();
          if (
            engineSentenceIdx >= 0 &&
            engineSentenceIdx < this.session.sentences.length &&
            engineSentenceIdx !== this.session.currentSentenceIndex
          ) {
            this.session = {
              ...this.session,
              currentSentenceIndex: engineSentenceIdx,
              currentParagraphIndex:
                this.session.sentences[engineSentenceIdx]?.paragraphIndex ??
                this.session.currentParagraphIndex
            };
          }
          if (Date.now() - this.lastIdbSaveAt > 500) {
            this.persistCurrentSessionProgress();
          }
          this.emit();
        }
      });
    }
    window.addEventListener('pagehide', () => {
      this.flushListeningDuration({
        minSeconds: 1,
        keepTracking: this.isActivelyListeningForStats()
      });
      if (this.session && this.session.status !== 'stopped') {
        this.persistCurrentSessionProgress();
      }
    });
    window.addEventListener('beforeunload', () => {
      this.flushListeningDuration({
        minSeconds: 1,
        keepTracking: this.isActivelyListeningForStats()
      });
    });
  }

  // -------------------------------------------------------------------------
  // Wall-clock listening duration tracker (works across all screens & lock screen)
  // -------------------------------------------------------------------------

  private isActivelyListeningForStats(): boolean {
    return Boolean(
      this.session &&
        !this.session.isHidden &&
        this.session.status === 'playing' &&
        !this.wakeCheckActive
    );
  }

  private flushListeningDuration(options?: {
    minSeconds?: number;
    keepTracking?: boolean;
  }): void {
    const keepTracking = options?.keepTracking ?? false;
    const minSeconds = options?.minSeconds ?? 1;

    if (this.session?.isHidden) {
      this.lastListeningFlushAt = null;
      return;
    }

    if (this.lastListeningFlushAt === null) {
      if (keepTracking && this.isActivelyListeningForStats()) {
        this.lastListeningFlushAt = Date.now();
      }
      return;
    }

    const now = Date.now();
    const elapsedMs = Math.max(0, now - this.lastListeningFlushAt);
    const wholeSeconds = Math.floor(elapsedMs / 1000);

    if (wholeSeconds >= minSeconds) {
      addListeningSeconds(Math.min(wholeSeconds, MAX_LISTENING_FLUSH_SEC));
      if (keepTracking && this.isActivelyListeningForStats()) {
        this.lastListeningFlushAt =
          wholeSeconds > MAX_LISTENING_FLUSH_SEC
            ? now
            : this.lastListeningFlushAt + wholeSeconds * 1000;
      } else {
        this.lastListeningFlushAt = null;
      }
    } else if (!keepTracking || !this.isActivelyListeningForStats()) {
      this.lastListeningFlushAt = null;
    }
  }

  private syncListeningTimerState(): void {
    if (this.isActivelyListeningForStats()) {
      if (this.lastListeningFlushAt === null) {
        this.lastListeningFlushAt = Date.now();
      }
    } else {
      this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
    }
  }

  // -------------------------------------------------------------------------
  // Auto-cache next 3 chapters while listening (low-priority, silent, conflict-free)
  // -------------------------------------------------------------------------

  private getCurrentOfflineVoiceSettings(): OfflineVoiceSettings {
    return {
      voiceURI: FenrirTTS.getVoiceURI(),
      pitchProfile: FenrirTTS.getPitchProfile(),
      dialogueSeparation: FenrirTTS.getDialogueSeparationEnabled(),
      dialogueVoiceURI: FenrirTTS.getDialogueVoiceURI()
    };
  }

  private getNextThreeChapters(session: TtsSession | null): ChapterMeta[] {
    if (!session || !Array.isArray(session.chaptersList) || session.chaptersList.length === 0) {
      return [];
    }
    const start = session.chapterIndex + 1;
    if (start >= session.chaptersList.length) return [];
    return session.chaptersList.slice(start, start + 3);
  }

  private getAutoCacheContextKey(): string | null {
    if (!this.session) return null;
    const voice = this.getCurrentOfflineVoiceSettings();
    return [
      this.session.bookId,
      this.session.chapterIndex,
      this.session.chaptersList.length,
      voice.voiceURI,
      voice.pitchProfile,
      voice.dialogueSeparation ? '1' : '0',
      voice.dialogueVoiceURI,
      isInstantTranslateEnabled() ? '1' : '0'
    ].join('|');
  }

  private canRunAutoCacheNow(): boolean {
    if (!this.autoCacheNext3Enabled) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (!isOfflineAudioCacheSupported()) return false;
    if (!isCloudVoiceForOfflineCache(FenrirTTS.getVoiceURI())) return false;
    if (!this.session || this.session.status !== 'playing' || this.wakeCheckActive) return false;
    if (getOfflineDownloadSnapshot().running) return false;
    return this.getNextThreeChapters(this.session).length > 0;
  }

  private updateAutoCacheStatus(next: AutoCacheNext3Status, silentEmit = false): void {
    const prev = this.autoCacheStatus;
    if (
      prev.active === next.active &&
      prev.currentChapterTitle === next.currentChapterTitle &&
      prev.doneCount === next.doneCount &&
      prev.targetCount === next.targetCount &&
      prev.readyAheadCount === next.readyAheadCount
    ) {
      return;
    }
    this.autoCacheStatus = next;
    if (!silentEmit) {
      this.emit({ throttleNotification: true });
    }
  }

  private cancelAutoCacheNext3(options?: {
    resetStatus?: boolean;
    silentEmit?: boolean;
  }): void {
    this.autoCacheRunId++;
    if (this.autoCacheAbortController) {
      try {
        this.autoCacheAbortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.autoCacheAbortController = null;
    }
    if (options?.resetStatus) {
      this.autoCacheLastContextKey = null;
      this.updateAutoCacheStatus(
        {
          active: false,
          currentChapterTitle: null,
          doneCount: 0,
          targetCount: 0,
          readyAheadCount: 0
        },
        Boolean(options.silentEmit)
      );
    } else if (this.autoCacheStatus.active || this.autoCacheStatus.currentChapterTitle !== null) {
      this.updateAutoCacheStatus(
        {
          ...this.autoCacheStatus,
          active: false,
          currentChapterTitle: null
        },
        Boolean(options?.silentEmit)
      );
    }
  }

  private async refreshAutoCacheReadinessPassive(): Promise<void> {
    if (!this.autoCacheNext3Enabled || !this.session) return;
    const voiceSettings = this.getCurrentOfflineVoiceSettings();
    if (!isCloudVoiceForOfflineCache(voiceSettings.voiceURI)) {
      this.updateAutoCacheStatus({
        active: false,
        currentChapterTitle: null,
        doneCount: 0,
        targetCount: 0,
        readyAheadCount: 0
      });
      return;
    }
    const nextChapters = this.getNextThreeChapters(this.session);
    const contextKey = this.getAutoCacheContextKey();
    const checkId = ++this.autoCachePassiveCheckId;
    const bookId = this.session.bookId;

    const readiness = await inspectAheadChaptersCacheReadiness({
      bookId,
      chapters: nextChapters,
      voiceSettings
    });

    if (
      checkId !== this.autoCachePassiveCheckId ||
      this.autoCacheStatus.active ||
      !this.autoCacheNext3Enabled ||
      this.getAutoCacheContextKey() !== contextKey
    ) {
      return;
    }

    this.autoCacheLastContextKey = contextKey;
    this.updateAutoCacheStatus({
      active: false,
      currentChapterTitle: null,
      doneCount: readiness.readyCount,
      targetCount: readiness.targetCount,
      readyAheadCount: readiness.readyCount
    });
  }

  private scheduleAutoCacheEvaluation(options?: {
    forceRestart?: boolean;
    skipStartDelay?: boolean;
  }): void {
    const contextKey = this.getAutoCacheContextKey();

    if (
      !this.autoCacheNext3Enabled ||
      !this.session ||
      !isOfflineAudioCacheSupported() ||
      !isCloudVoiceForOfflineCache(FenrirTTS.getVoiceURI())
    ) {
      this.cancelAutoCacheNext3({ resetStatus: true });
      return;
    }

    const nextChapters = this.getNextThreeChapters(this.session);
    if (nextChapters.length === 0) {
      this.cancelAutoCacheNext3({ resetStatus: true });
      return;
    }

    if (!this.canRunAutoCacheNow()) {
      const contextChanged = contextKey !== this.autoCacheLastContextKey;
      this.cancelAutoCacheNext3({ resetStatus: contextChanged });
      if (contextChanged) {
        void this.refreshAutoCacheReadinessPassive();
      }
      return;
    }

    if (
      !options?.forceRestart &&
      contextKey === this.autoCacheLastContextKey &&
      this.autoCacheAbortController &&
      !this.autoCacheAbortController.signal.aborted
    ) {
      return;
    }

    this.cancelAutoCacheNext3({
      resetStatus: contextKey !== this.autoCacheLastContextKey,
      silentEmit: true
    });

    const runId = ++this.autoCacheRunId;
    const controller = new AbortController();
    this.autoCacheAbortController = controller;
    this.autoCacheLastContextKey = contextKey;

    const bookId = this.session.bookId;
    const voiceSettings = this.getCurrentOfflineVoiceSettings();

    void this.runAutoCacheNext3Loop({
      runId,
      controller,
      bookId,
      nextChapters,
      voiceSettings,
      skipStartDelay: Boolean(options?.skipStartDelay)
    });
  }

  private async runAutoCacheNext3Loop(params: {
    runId: number;
    controller: AbortController;
    bookId: string;
    nextChapters: ChapterMeta[];
    voiceSettings: OfflineVoiceSettings;
    skipStartDelay: boolean;
  }): Promise<void> {
    const { runId, controller, bookId, nextChapters, voiceSettings, skipStartDelay } = params;
    const { signal } = controller;

    const isStillValid = () =>
      runId === this.autoCacheRunId && !signal.aborted && this.canRunAutoCacheNow();

    let readyCount = 0;
    let doneCount = 0;
    const targetCount = nextChapters.length;

    try {
      const readiness = await inspectAheadChaptersCacheReadiness({
        bookId,
        chapters: nextChapters,
        voiceSettings,
        signal
      });
      if (!isStillValid()) return;

      readyCount = readiness.readyCount;
      doneCount = readiness.readyCount;
      this.updateAutoCacheStatus({
        active: false,
        currentChapterTitle: null,
        doneCount,
        targetCount,
        readyAheadCount: readyCount
      });

      const missingChapters = nextChapters.filter((ch) => !readiness.readyIndices.has(ch.index));
      if (missingChapters.length === 0) {
        return;
      }

      if (!skipStartDelay) {
        await waitAbortable(AUTO_CACHE_START_DELAY_MS, signal);
        if (!isStillValid()) return;
      }

      for (const chMeta of missingChapters) {
        if (!isStillValid()) break;

        const chapterTitle = chMeta.title || `Bölüm ${chMeta.index + 1}`;
        this.updateAutoCacheStatus({
          active: true,
          currentChapterTitle: chapterTitle,
          doneCount,
          targetCount,
          readyAheadCount: readyCount
        });

        const outcome = await autoCacheSingleChapterSilent({
          bookId,
          chapterMeta: chMeta,
          voiceSettings,
          interChunkDelayMs: AUTO_CACHE_INTER_CHUNK_DELAY_MS,
          signal,
          shouldYieldForLivePlayback: () =>
            FenrirTTS.isLiveNetworkBusy() ||
            this.nextChapterPrewarmInFlightKey !== null ||
            (this.session?.bookId === bookId &&
              this.session.chapterMetaIndex === chMeta.index &&
              this.session.status === 'playing')
        });

        if (runId !== this.autoCacheRunId || signal.aborted) {
          break;
        }

        if (outcome === 'cached' || outcome === 'already_cached') {
          readyCount = Math.min(targetCount, readyCount + 1);
          doneCount = Math.min(targetCount, doneCount + 1);
          this.updateAutoCacheStatus({
            active: true,
            currentChapterTitle: chapterTitle,
            doneCount,
            targetCount,
            readyAheadCount: readyCount
          });
        } else if (outcome === 'skipped') {
          // Instant translation failed or empty chapter — silently skip without caching foreign text
          continue;
        } else {
          // 'stopped_quota_or_error' or 'aborted' — silently stop without affecting live playback
          break;
        }
      }
    } catch {
      // Background auto-cache must NEVER disrupt live TTS or surface noisy errors
    } finally {
      if (this.autoCacheAbortController === controller) {
        this.autoCacheAbortController = null;
      }
      if (runId === this.autoCacheRunId) {
        this.updateAutoCacheStatus({
          active: false,
          currentChapterTitle: null,
          doneCount,
          targetCount,
          readyAheadCount: readyCount
        });
      }
    }
  }

  setUiHooks(hooks: GlobalTtsUiHooks): void {
    this.uiHooks = { ...this.uiHooks, ...hooks };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GlobalTtsSnapshot => {
    return this.cachedSnapshot;
  };

  subscribeChapterAutoAdvanced(listener: ChapterAdvanceListener): () => void {
    this.chapterAdvanceListeners.add(listener);
    return () => {
      this.chapterAdvanceListeners.delete(listener);
    };
  }

  private syncNotification(force = true): void {
    if (!this.notificationApiSupported) return;
    if (!this.notificationPanelEnabled || !this.session || this.session.isHidden) {
      void closeNotificationPanel();
      return;
    }
    if (this.session.status === 'stopped' && !this.wakeCheckActive) {
      void closeNotificationPanel();
      return;
    }

    const now = Date.now();
    if (
      !force &&
      !this.wakeCheckActive &&
      this.session.status === 'playing' &&
      now - this.lastNotificationSyncAt < GlobalTtsController.PROGRESS_SYNC_THROTTLE_MS
    ) {
      return;
    }
    this.lastNotificationSyncAt = now;

    void syncNotificationPanel({
      bookTitle: this.session.bookTitle,
      chapterTitle: this.session.chapterTitle,
      status: this.session.status,
      sentenceIndex: this.session.currentSentenceIndex,
      totalSentences: this.session.sentences.length,
      rate: FenrirTTS.getRate(),
      wakeCheckActive: this.wakeCheckActive,
      wakeCheckRemainingSec: this.wakeCheckRemainingSec,
      wakeCheckNextChapterTitle: this.wakeCheckNextChapterTitle
    });
  }

  private updateMediaSessionMetadata(session: TtsSession): void {
    if (session.isHidden) {
      FenrirMediaSession.updateMetadata({
        title: 'OBLIVION',
        artist: 'Sesli Okuma',
        album: '',
        coverSrc: null,
        suppressArtwork: true
      });
      return;
    }
    FenrirMediaSession.updateMetadata({
      title: session.chapterTitle || session.bookTitle,
      artist: session.bookTitle,
      album: session.bookAuthor || 'OBLIVION',
      coverSrc: session.coverSrc
    });
  }

  private persistCurrentSessionProgress(scrollOverride?: number): void {
    if (!this.session) return;
    const activeBookId = this.session.bookId;
    const totalSentences = this.session.sentences.length;
    const fallbackScroll =
      totalSentences > 1
        ? Number(
            Math.max(
              0,
              Math.min(1, this.session.currentSentenceIndex / (totalSentences - 1))
            ).toFixed(4)
          )
        : 0;
    const scrollPercent =
      typeof scrollOverride === 'number' ? scrollOverride : fallbackScroll;

    this.lastIdbSaveAt = Date.now();
    saveTtsChapterProgress(
      activeBookId,
      this.session.chapterIndex,
      this.session.currentSentenceIndex,
      this.session.currentParagraphIndex
    );
    void FenrirDB.saveReadingProgress({
      bookId: activeBookId,
      chapterIndex: this.session.chapterIndex,
      chapterId: `${activeBookId}_${this.session.chapterIndex}`,
      paragraphIndex: this.session.currentParagraphIndex,
      scrollPercent,
      chapterTitle: this.session.chapterTitle,
      totalChapters: this.session.totalChapters
    })
      .then(() => {
        if (this.session && this.session.bookId === activeBookId) {
          this.uiHooks.onBookProgressUpdated?.(activeBookId);
        }
      })
      .catch(() => {});
  }

  private async resolveCoverUrl(book: Book, fallbackCover?: string | null): Promise<string | null> {
    if (fallbackCover) return fallbackCover;
    try {
      return await FenrirDB.resolveBookCoverDataUrl(book);
    } catch {
      return book.coverImage || book.cover || null;
    }
  }

  private async readChaptersListWithRetry(bookId: string): Promise<ChapterMeta[]> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const list = await FenrirDB.getBookChaptersList(bookId);
        if (list.length > 0) return list;
      } catch {
        // Retry busy IDB read
      }
      if (attempt < 3) {
        await new Promise((resolve) => window.setTimeout(resolve, 110 * (attempt + 1)));
      }
    }
    return [];
  }

  private async readChapterWithRetry(
    bookId: string,
    index: number
  ): Promise<Awaited<ReturnType<typeof FenrirDB.getChapter>> | undefined> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const ch = await FenrirDB.getChapter(bookId, index);
        if (ch) return ch;
      } catch {
        // Retry busy IDB read
      }
      if (attempt < 3) {
        await new Promise((resolve) => window.setTimeout(resolve, 110 * (attempt + 1)));
      }
    }
    return undefined;
  }

  private getDesiredTranslationMode(
    bookId: string,
    chapterMetaOrData: Pick<ChapterMeta, 'index' | 'isTranslated' | 'status' | 'translationStatus'>
  ): 'default' | 'instant' | 'forced-original' {
    if (isChapterForcedOriginalMode(bookId, chapterMetaOrData.index)) {
      return 'forced-original';
    }
    if (isInstantTranslateEnabled() && !isChapterPermanentlyTranslated(chapterMetaOrData)) {
      return 'instant';
    }
    return 'default';
  }

  private async resolveChapterForTts(
    bookId: string,
    chapterData: ChapterContent,
    fallbackTitle: string
  ): Promise<{
    title: string;
    paragraphs: string[];
    translationMode: 'default' | 'instant' | 'forced-original';
  }> {
    const mode = this.getDesiredTranslationMode(bookId, chapterData);
    if (mode === 'default') {
      return {
        title: chapterData.title || fallbackTitle,
        paragraphs: extractParagraphsFromChapterHtml(chapterData.content),
        translationMode: 'default'
      };
    }

    const forceFromOriginal = mode === 'forced-original';
    const instant = await getInstantTranslationForChapter(bookId, chapterData, {
      forceFromOriginal
    });
    const paragraphs =
      instant.translatedParagraphs.length > 0
        ? instant.translatedParagraphs
        : extractParagraphsFromChapterHtml(instant.translatedHtml || chapterData.content);

    return {
      title: instant.translatedTitle || chapterData.title || fallbackTitle,
      paragraphs,
      translationMode: mode
    };
  }

  private maybePrefetchNextInstantChapter(activeSession: TtsSession, sentenceIdx: number): void {
    if (!isInstantTranslateEnabled()) return;
    const totalSentences = activeSession.sentences.length;
    if (totalSentences <= 0) return;

    const ratio = totalSentences > 1 ? sentenceIdx / (totalSentences - 1) : 1;
    if (ratio < 0.75) return;

    const nextIdx = activeSession.chapterIndex + 1;
    const nextMeta = activeSession.chaptersList[nextIdx];
    if (!nextMeta || isChapterPermanentlyTranslated(nextMeta)) return;

    const key = `${activeSession.bookId}:${nextMeta.index}`;
    if (this.prefetchedInstantKey === key) return;
    this.prefetchedInstantKey = key;

    void this.readChapterWithRetry(activeSession.bookId, nextMeta.index)
      .then((nextChapter) => {
        if (!nextChapter) return;
        return prefetchInstantTranslation(activeSession.bookId, nextChapter);
      })
      .catch(() => {
        // Best-effort silent prefetch
      });
  }

  private buildNextChapterPreloadSettingsKey(bookId: string, chapterMetaIndex: number): string {
    return [
      isInstantTranslateEnabled() ? '1' : '0',
      isChapterForcedOriginalMode(bookId, chapterMetaIndex) ? '1' : '0',
      FenrirTTS.getVoiceURI(),
      FenrirTTS.getPitchProfile(),
      FenrirTTS.getDialogueSeparationEnabled() ? '1' : '0',
      FenrirTTS.getDialogueVoiceURI()
    ].join('|');
  }

  private clearNextChapterPreloadCache(): void {
    this.nextChapterPreloadCache = null;
    this.nextChapterPrewarmInFlightKey = null;
    if (this.nextChapterPrewarmAbortController) {
      try {
        this.nextChapterPrewarmAbortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.nextChapterPrewarmAbortController = null;
    }
  }

  private hasSpeakableParagraphs(paragraphs: string[], bookId: string): boolean {
    if (!Array.isArray(paragraphs) || paragraphs.length === 0) return false;
    const sentences = splitParagraphsIntoSentences(paragraphs);
    for (const sentence of sentences) {
      if (formatTextForSpeech(sentence.text, bookId)) {
        return true;
      }
    }
    return false;
  }

  private maybePrewarmNextChapterForTransition(
    activeSession: TtsSession,
    sentenceIdx: number,
    force = false
  ): void {
    if (!force && (activeSession.status !== 'playing' || this.wakeCheckActive)) return;
    const totalSentences = activeSession.sentences.length;
    if (!force) {
      if (totalSentences <= 0) return;
      const ratio = totalSentences > 1 ? sentenceIdx / (totalSentences - 1) : 1;
      const nearEnd = totalSentences - 1 - sentenceIdx <= 12 || ratio >= 0.72;
      if (!nearEnd) return;
    }

    const nextIdx = activeSession.chapterIndex + 1;
    const nextMeta = activeSession.chaptersList[nextIdx];
    if (!nextMeta) return;

    const bookId = activeSession.bookId;
    const settingsKey = this.buildNextChapterPreloadSettingsKey(bookId, nextMeta.index);
    const preloadKey = `${bookId}:${nextIdx}:${nextMeta.index}:${settingsKey}`;

    if (
      this.nextChapterPreloadCache &&
      this.nextChapterPreloadCache.bookId === bookId &&
      this.nextChapterPreloadCache.chapterIndex === nextIdx &&
      this.nextChapterPreloadCache.chapterMetaIndex === nextMeta.index &&
      this.nextChapterPreloadCache.settingsKey === settingsKey
    ) {
      return;
    }
    if (this.nextChapterPrewarmInFlightKey === preloadKey) {
      return;
    }

    if (this.nextChapterPrewarmAbortController) {
      try {
        this.nextChapterPrewarmAbortController.abort();
      } catch {
        // Ignore
      }
    }
    const controller = new AbortController();
    this.nextChapterPrewarmAbortController = controller;
    this.nextChapterPrewarmInFlightKey = preloadKey;

    void (async () => {
      try {
        const chapterData = await this.readChapterWithRetry(bookId, nextMeta.index);
        if (controller.signal.aborted || !chapterData) return;
        if (!this.session || this.session.bookId !== bookId) return;

        const fallbackTitle = chapterData.title || nextMeta.title || `Bölüm ${nextIdx + 1}`;
        const resolved = await this.resolveChapterForTts(bookId, chapterData, fallbackTitle);
        if (controller.signal.aborted) return;
        if (!this.session || this.session.bookId !== bookId) return;
        if (this.buildNextChapterPreloadSettingsKey(bookId, nextMeta.index) !== settingsKey) {
          return;
        }

        // Pre-warm Chapter N+1's canonical first speech batch directly into FenrirTTS RAM audioCache
        // so chapter transition starts in <15ms with zero network/IDB dead-air.
        if (this.hasSpeakableParagraphs(resolved.paragraphs, bookId)) {
          await FenrirTTS.prewarmChapterFirstBatchToMemoryCache(resolved.paragraphs, bookId, {
            signal: controller.signal
          });
        }
        if (controller.signal.aborted) return;
        if (!this.session || this.session.bookId !== bookId) return;
        if (this.buildNextChapterPreloadSettingsKey(bookId, nextMeta.index) !== settingsKey) {
          return;
        }

        this.nextChapterPreloadCache = {
          bookId,
          chapterIndex: nextIdx,
          chapterMetaIndex: nextMeta.index,
          settingsKey,
          resolved,
          cachedAt: Date.now()
        };
      } catch {
        // Silent background lookahead: NEVER impact active live playback
      } finally {
        if (this.nextChapterPrewarmInFlightKey === preloadKey) {
          this.nextChapterPrewarmInFlightKey = null;
        }
        if (this.nextChapterPrewarmAbortController === controller) {
          this.nextChapterPrewarmAbortController = null;
        }
      }
    })();
  }

  private async resolveChapterForTtsWithRetry(
    bookId: string,
    chapterData: ChapterContent,
    fallbackTitle: string,
    options: {
      allowRetry: boolean;
      loadToken: number;
      epoch: number;
    }
  ): Promise<{
    title: string;
    paragraphs: string[];
    translationMode: 'default' | 'instant' | 'forced-original';
  }> {
    const maxRetries = options.allowRetry ? INSTANT_TRANSLATE_RETRY_DELAYS_MS.length : 0;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (
        options.loadToken !== this.chapterLoadCounter ||
        options.epoch !== this.playbackEpoch ||
        !this.session ||
        this.session.bookId !== bookId
      ) {
        throw new DOMException('Aborted', 'AbortError');
      }

      try {
        return await this.resolveChapterForTts(bookId, chapterData, fallbackTitle);
      } catch (err) {
        lastError = err;
        if (
          attempt >= maxRetries ||
          options.loadToken !== this.chapterLoadCounter ||
          options.epoch !== this.playbackEpoch ||
          !this.session ||
          this.session.bookId !== bookId
        ) {
          throw err;
        }

        // Keep the silent bridge active across transient Instant Translate retry delays
        FenrirTTS.keepAliveBridgeForTransition();
        const delayMs = INSTANT_TRANSLATE_RETRY_DELAYS_MS[attempt] ?? 2500;
        await new Promise<void>((resolve) => {
          if (typeof window === 'undefined') {
            resolve();
            return;
          }
          window.setTimeout(resolve, delayMs);
        });
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Sonraki bölüm anlık çevrilemedi, sesli okuma duraklatıldı.');
  }

  private async refreshActiveChapterLanguage(forceStartPlay: boolean): Promise<void> {
    if (!this.session || this.wakeCheckActive) return;

    const active = this.session;
    const targetBookId = active.bookId;
    const targetChapterIdx = active.chapterIndex;
    const targetMetaIdx = active.chapterMetaIndex;
    const savedParagraphIdx = active.currentParagraphIndex;
    const wasPlaying = forceStartPlay || active.status === 'playing';
    const fallbackTitle =
      active.chaptersList[targetChapterIdx]?.title ||
      active.chapterTitle ||
      `Bölüm ${targetChapterIdx + 1}`;

    const loadToken = ++this.chapterLoadCounter;
    const epoch = ++this.playbackEpoch;

    if (wasPlaying) {
      this.lastPlayCommandAt = Date.now();
      FenrirTTS.keepAliveBridgeForTransition();
    }

    const chapterData = await this.readChapterWithRetry(targetBookId, targetMetaIdx);
    if (
      loadToken !== this.chapterLoadCounter ||
      epoch !== this.playbackEpoch ||
      !this.session ||
      this.session.bookId !== targetBookId ||
      this.session.chapterIndex !== targetChapterIdx
    ) {
      return;
    }
    if (!chapterData) return;

    const desiredMode = this.getDesiredTranslationMode(targetBookId, chapterData);
    if (!forceStartPlay && this.session.translationMode === desiredMode) {
      return;
    }

    let resolved: {
      title: string;
      paragraphs: string[];
      translationMode: 'default' | 'instant' | 'forced-original';
    };
    try {
      resolved = await this.resolveChapterForTts(targetBookId, chapterData, fallbackTitle);
    } catch (err) {
      if (
        loadToken !== this.chapterLoadCounter ||
        epoch !== this.playbackEpoch ||
        !this.session ||
        this.session.bookId !== targetBookId
      ) {
        return;
      }
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Anlık çeviri alınamadı, sesli okuma duraklatıldı.';
      this.uiHooks.onShowToast?.(msg, true);
      if (wasPlaying) {
        FenrirTTS.pause();
        this.session = { ...this.session, status: 'paused' };
        this.emit();
      }
      return;
    }

    if (
      loadToken !== this.chapterLoadCounter ||
      epoch !== this.playbackEpoch ||
      !this.session ||
      this.session.bookId !== targetBookId ||
      this.session.chapterIndex !== targetChapterIdx
    ) {
      return;
    }

    const clampedParagraphIdx = Math.min(
      Math.max(0, savedParagraphIdx),
      Math.max(0, resolved.paragraphs.length - 1)
    );

    const chapterKey = this.buildSessionChapterKey(
      targetBookId,
      targetMetaIdx,
      resolved.translationMode
    );
    FenrirTTS.setActiveBookId(targetBookId);
    const builtSentences = FenrirTTS.setChapterParagraphs(
      resolved.paragraphs,
      null,
      clampedParagraphIdx,
      chapterKey
    );
    const sentencesVersionKey = FenrirTTS.getSentencesIdentity().versionKey;
    const nextSentenceIdx = FenrirTTS.getCurrentSentenceIndex();
    const nextParagraphIdx = builtSentences[nextSentenceIdx]?.paragraphIndex ?? clampedParagraphIdx;

    this.session = {
      ...this.session,
      chapterTitle: resolved.title,
      sentences: builtSentences,
      sentencesVersionKey,
      currentSentenceIndex: nextSentenceIdx,
      currentParagraphIndex: nextParagraphIdx,
      translationMode: resolved.translationMode,
      status: wasPlaying ? 'playing' : this.session.status
    };

    this.updateMediaSessionMetadata(this.session);

    if (wasPlaying) {
      FenrirTTS.playFromSentence(nextSentenceIdx);
      if (this.session) {
        this.session = { ...this.session, status: FenrirTTS.getStatus() };
      }
    }

    this.syncListeningTimerState();
    this.scheduleAutoCacheEvaluation({ forceRestart: true });
    this.emit();
  }

  async openOrStartBookChapter(params: StartTtsChapterParams): Promise<void> {
    this.ensureInitialized();
    if (this.session && this.session.bookId !== params.book.id) {
      this.clearNextChapterPreloadCache();
    }
    this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
    this.cancelAutoCacheNext3({ resetStatus: true, silentEmit: true });
    const shouldAutoPlay = params.autoPlay !== false;
    const epoch = ++this.playbackEpoch;
    if (shouldAutoPlay) {
      this.lastPlayCommandAt = Date.now();
      FenrirTTS.primePlayback();
    }

    const loadToken = ++this.chapterLoadCounter;
    this.clearWakeCheckState();
    // Clear any already-expired sleep timer left over from an earlier paused/stopped session
    if (this.sleepDeadline !== null && this.sleepDeadline <= Date.now()) {
      this.sleepTimerMode = 'off';
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.stopSleepInterval();
    }
    this.prefetchedInstantKey = null;

    const chaptersList =
      params.chaptersList && params.chaptersList.length > 0
        ? params.chaptersList
        : await this.readChaptersListWithRetry(params.book.id);

    if (loadToken !== this.chapterLoadCounter || epoch !== this.playbackEpoch) return;
    if (chaptersList.length === 0) {
      if (shouldAutoPlay) FenrirTTS.stop();
      this.uiHooks.onShowToast?.('Bölüm listesi yüklenemedi.', true);
      return;
    }

    const safeIdx = Math.max(0, Math.min(chaptersList.length - 1, params.chapterIndex));
    const chapterMeta = chaptersList[safeIdx];
    const desiredMode = this.getDesiredTranslationMode(params.book.id, chapterMeta);
    let paragraphs = params.paragraphs;
    let resolvedChapterTitle = params.chapterTitle || chapterMeta.title || `Bölüm ${safeIdx + 1}`;
    let resolvedTranslationMode: 'default' | 'instant' | 'forced-original' =
      params.translationMode ?? 'default';

    // If caller didn't supply already-translated paragraphs matching desiredMode, resolve via DB + Instant Translate
    const callerMatchesDesired =
      Boolean(paragraphs && paragraphs.length > 0) &&
      (params.translationMode !== undefined
        ? params.translationMode === desiredMode
        : desiredMode === 'default');

    if (!callerMatchesDesired) {
      if (
        shouldAutoPlay &&
        desiredMode !== 'default' &&
        !getCachedInstantTranslationForChapter(
          params.book.id,
          chapterMeta.index,
          desiredMode === 'forced-original'
        )
      ) {
        FenrirTTS.keepAliveBridgeForTransition();
      }

      const chapterData = await this.readChapterWithRetry(params.book.id, chapterMeta.index);
      if (loadToken !== this.chapterLoadCounter || epoch !== this.playbackEpoch) return;
      if (!chapterData) {
        if (shouldAutoPlay) FenrirTTS.stop();
        this.uiHooks.onShowToast?.('Bölüm içeriği veritabanından yüklenemedi.', true);
        return;
      }

      try {
        const resolved = await this.resolveChapterForTts(
          params.book.id,
          chapterData,
          resolvedChapterTitle
        );
        if (loadToken !== this.chapterLoadCounter || epoch !== this.playbackEpoch) return;
        resolvedChapterTitle = resolved.title;
        paragraphs = resolved.paragraphs;
        resolvedTranslationMode = resolved.translationMode;
      } catch (err) {
        if (loadToken !== this.chapterLoadCounter || epoch !== this.playbackEpoch) return;
        if (shouldAutoPlay) FenrirTTS.stop();
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Anlık çeviri alınamadığı için sesli okuma başlatılamadı.';
        this.uiHooks.onShowToast?.(msg, true);
        return;
      }
    }

    const finalParagraphs = paragraphs || [];
    const savedTts =
      params.startSentenceIndex === undefined && params.startParagraphIndex === undefined
        ? loadTtsChapterProgress(params.book.id, safeIdx)
        : null;

    const fallbackParagraphIdx =
      typeof params.startParagraphIndex === 'number' && params.startParagraphIndex >= 0
        ? params.startParagraphIndex
        : savedTts
        ? savedTts.paragraphIndex
        : 0;

    const chapterKey = this.buildSessionChapterKey(
      params.book.id,
      chapterMeta.index,
      resolvedTranslationMode
    );
    FenrirTTS.setActiveBookId(params.book.id);
    const builtSentences = FenrirTTS.setChapterParagraphs(
      finalParagraphs,
      typeof params.startSentenceIndex === 'number'
        ? params.startSentenceIndex
        : savedTts?.sentenceIndex ?? null,
      fallbackParagraphIdx,
      chapterKey
    );
    const sentencesVersionKey = FenrirTTS.getSentencesIdentity().versionKey;

    const startSentenceIdx = FenrirTTS.getCurrentSentenceIndex();
    const startParagraphIdx = builtSentences[startSentenceIdx]?.paragraphIndex ?? fallbackParagraphIdx;

    const coverSrc =
      params.coverSrc !== undefined
        ? params.coverSrc
        : params.book.coverImage || params.book.cover || null;

    const nextSession: TtsSession = {
      bookId: params.book.id,
      bookTitle: params.book.title,
      bookAuthor: params.book.author || 'OBLIVION',
      coverSrc,
      chapterIndex: safeIdx,
      chapterMetaIndex: chapterMeta.index,
      chapterTitle: resolvedChapterTitle,
      totalChapters: chaptersList.length,
      chaptersList,
      sentences: builtSentences,
      sentencesVersionKey,
      currentSentenceIndex: startSentenceIdx,
      currentParagraphIndex: startParagraphIdx,
      status: shouldAutoPlay ? FenrirTTS.getStatus() : 'stopped',
      translationMode: resolvedTranslationMode,
      isHidden: Boolean(params.book.isHidden)
    };

    this.session = nextSession;
    this.playerVisible = true;
    if (params.expandPlayer !== undefined) {
      this.playerExpanded = params.expandPlayer;
    }

    this.updateMediaSessionMetadata(nextSession);

    if (!coverSrc && params.book.coverImageId) {
      void this.resolveCoverUrl(params.book).then((resolved) => {
        if (!resolved || !this.session || this.session.bookId !== params.book.id) return;
        this.session = { ...this.session, coverSrc: resolved };
        this.updateMediaSessionMetadata(this.session);
        this.emit();
      });
    }

    if (shouldAutoPlay) {
      FenrirTTS.playFromSentence(startSentenceIdx);
      if (this.session) {
        this.session = { ...this.session, status: FenrirTTS.getStatus() };
      }
    }

    this.syncListeningTimerState();
    this.scheduleAutoCacheEvaluation({ forceRestart: true });
    this.emit();
  }

  private async loadChapterIntoActiveSession(
    targetChapterIndex: number,
    autoPlay: boolean,
    notifyReader: boolean,
    options?: {
      waitBeforeAudioPlay?: Promise<void>;
      direction?: -1 | 1;
      preservePausedMediaSession?: boolean;
    }
  ): Promise<boolean> {
    if (!this.session) return false;
    const { bookId, chaptersList } = this.session;
    if (targetChapterIndex < 0 || targetChapterIndex >= chaptersList.length) {
      return false;
    }

    this.flushListeningDuration({ minSeconds: 1, keepTracking: autoPlay });
    this.cancelAutoCacheNext3({ resetStatus: true, silentEmit: true });
    this.clearWakeCheckState();

    const loadToken = ++this.chapterLoadCounter;
    const epoch = this.playbackEpoch;
    this.prefetchedInstantKey = null;
    const step = options?.direction === -1 ? -1 : 1;
    let handedOffToSpeech = false;

    if (autoPlay) {
      FenrirTTS.setChapterTransitionInFlight(true);
      FenrirMediaSession.beginChapterTransition();
    }

    const isStale = () =>
      loadToken !== this.chapterLoadCounter ||
      epoch !== this.playbackEpoch ||
      !this.session ||
      this.session.bookId !== bookId;

    try {
      let cursorIdx = targetChapterIndex;
      let emptySkippedCount = 0;
      let resolvedChapterMeta: ChapterMeta | null = null;
      let resolved: {
        title: string;
        paragraphs: string[];
        translationMode: 'default' | 'instant' | 'forced-original';
      } | null = null;

      while (cursorIdx >= 0 && cursorIdx < chaptersList.length) {
        if (isStale()) return false;

        const chapterMeta = chaptersList[cursorIdx];
        const settingsKey = this.buildNextChapterPreloadSettingsKey(bookId, chapterMeta.index);

        let candidateResolved: {
          title: string;
          paragraphs: string[];
          translationMode: 'default' | 'instant' | 'forced-original';
        } | null = null;

        // Fast-path: consume prewarmed next-chapter text & RAM audio cache without IDB/translation wait
        if (
          this.nextChapterPreloadCache &&
          this.nextChapterPreloadCache.bookId === bookId &&
          this.nextChapterPreloadCache.chapterIndex === cursorIdx &&
          this.nextChapterPreloadCache.chapterMetaIndex === chapterMeta.index &&
          this.nextChapterPreloadCache.settingsKey === settingsKey
        ) {
          candidateResolved = this.nextChapterPreloadCache.resolved;
          this.nextChapterPreloadCache = null;
        } else {
          const chapterData = await this.readChapterWithRetry(bookId, chapterMeta.index);
          if (isStale()) return false;

          if (!chapterData) {
            if (autoPlay) FenrirTTS.stop();
            this.uiHooks.onShowToast?.('Sonraki bölüm içeriği yüklenemedi.', true);
            return false;
          }

          const fallbackTitle =
            chapterData.title || chapterMeta.title || `Bölüm ${cursorIdx + 1}`;
          try {
            candidateResolved = await this.resolveChapterForTtsWithRetry(
              bookId,
              chapterData,
              fallbackTitle,
              {
                allowRetry: autoPlay,
                loadToken,
                epoch
              }
            );
          } catch (err) {
            if (isStale()) return false;
            const msg =
              err instanceof Error && err.message
                ? err.message
                : 'Sonraki bölüm anlık çevrilemedi, sesli okuma duraklatıldı.';
            this.uiHooks.onShowToast?.(msg, true);
            if (autoPlay) {
              FenrirTTS.pause();
            }
            this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
            this.session = {
              ...this.session,
              status: autoPlay || options?.preservePausedMediaSession ? 'paused' : 'stopped'
            };
            if (autoPlay || options?.preservePausedMediaSession) {
              this.updateMediaSessionMetadata(this.session);
              FenrirMediaSession.setPlaybackState('paused');
            }
            this.emit();
            return false;
          }
        }

        if (isStale()) return false;

        // Skip empty / image-only chapters cleanly while playing without triggering playFromSentence(0)
        // or spurious end-of-chapter wake checks (bounded to 5 consecutive empty chapters).
        if (autoPlay && !this.hasSpeakableParagraphs(candidateResolved.paragraphs, bookId)) {
          emptySkippedCount += 1;
          const nextCursor = cursorIdx + step;
          if (nextCursor >= chaptersList.length) {
            this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
            this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
            FenrirTTS.stop();
            this.persistCurrentSessionProgress(1);
            this.uiHooks.onShowToast?.('Kitabın sonuna ulaşıldı.');
            this.emit();
            return false;
          }
          if (nextCursor < 0 || emptySkippedCount > MAX_CONSECUTIVE_EMPTY_CHAPTER_SKIPS) {
            FenrirTTS.pause();
            this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
            this.session = { ...this.session, status: 'paused' };
            this.updateMediaSessionMetadata(this.session);
            FenrirMediaSession.setPlaybackState('paused');
            this.uiHooks.onShowToast?.('Ardışık boş bölümler atlandı, okuma duraklatıldı.');
            this.emit();
            return false;
          }
          FenrirTTS.keepAliveBridgeForTransition();
          cursorIdx = nextCursor;
          continue;
        }

        resolvedChapterMeta = chapterMeta;
        resolved = candidateResolved;
        break;
      }

      if (!resolved || !resolvedChapterMeta || isStale()) {
        return false;
      }

      const finalChapterIndex = cursorIdx;
      const chapterKey = this.buildSessionChapterKey(
        bookId,
        resolvedChapterMeta.index,
        resolved.translationMode
      );
      FenrirTTS.setActiveBookId(bookId);
      const builtSentences = FenrirTTS.setChapterParagraphs(
        resolved.paragraphs,
        0,
        0,
        chapterKey
      );
      const sentencesVersionKey = FenrirTTS.getSentencesIdentity().versionKey;
      const firstParagraphIdx = builtSentences[0]?.paragraphIndex ?? 0;

      // If a wake-confirmation chime is currently playing (~320 ms), warm Block 1 from RAM/Cache API/cloud
      // in parallel, then wait for the chime to finish right before committing & playing speech audio.
      if (autoPlay && options?.waitBeforeAudioPlay) {
        FenrirTTS.prefetchSentenceAudio(0);
        await options.waitBeforeAudioPlay;
        if (isStale()) return false;
      }

      const nextChapterTitle = resolved.title;
      const isExplicitFirstChapterReset = finalChapterIndex === 0;
      this.lastIdbSaveAt = Date.now();
      saveTtsChapterProgress(bookId, finalChapterIndex, 0, firstParagraphIdx, {
        explicitReset: isExplicitFirstChapterReset
      });
      void FenrirDB.saveReadingProgress(
        {
          bookId,
          chapterIndex: finalChapterIndex,
          chapterId: `${bookId}_${finalChapterIndex}`,
          paragraphIndex: firstParagraphIdx,
          scrollPercent: 0,
          chapterTitle: nextChapterTitle,
          totalChapters: this.session.totalChapters
        },
        { explicitReset: isExplicitFirstChapterReset }
      )
        .then(() => {
          this.uiHooks.onBookProgressUpdated?.(bookId);
        })
        .catch(() => {});

      const nextStatus: TtsStatus = autoPlay
        ? 'playing'
        : options?.preservePausedMediaSession
        ? 'paused'
        : 'stopped';

      this.session = {
        ...this.session,
        chapterIndex: finalChapterIndex,
        chapterMetaIndex: resolvedChapterMeta.index,
        chapterTitle: nextChapterTitle,
        sentences: builtSentences,
        sentencesVersionKey,
        currentSentenceIndex: 0,
        currentParagraphIndex: firstParagraphIdx,
        status: nextStatus,
        translationMode: resolved.translationMode
      };

      this.updateMediaSessionMetadata(this.session);

      if (notifyReader) {
        this.emitChapterAdvanced(bookId, finalChapterIndex, firstParagraphIdx);
      }

      if (autoPlay) {
        handedOffToSpeech = true;
        FenrirTTS.playFromSentence(0);
      } else if (options?.preservePausedMediaSession) {
        const timing = FenrirTTS.getEstimatedTiming(0);
        FenrirMediaSession.setPlaybackState('paused');
        FenrirMediaSession.updatePositionState({
          duration: timing.totalSec,
          position: timing.elapsedSec,
          playbackRate: 1
        });
      }

      this.syncListeningTimerState();
      this.scheduleAutoCacheEvaluation({ forceRestart: true });
      this.emit();
      return true;
    } finally {
      if (autoPlay && !handedOffToSpeech && loadToken === this.chapterLoadCounter) {
        FenrirTTS.setChapterTransitionInFlight(false);
      }
    }
  }

  private async handleEngineChapterEnd(): Promise<void> {
    if (!this.session) return;
    this.flushListeningDuration({ minSeconds: 1, keepTracking: true });
    const active = this.session;
    const epoch = this.playbackEpoch;

    // Fire-and-forget IDB read marking so IndexedDB write latency NEVER introduces dead-air
    // on the lock screen before Chapter N+1 begins.
    void FenrirDB.markChapterRead(active.bookId, active.chapterMetaIndex, true)
      .then((updatedRead) => {
        this.uiHooks.onChapterReadUpdated?.(active.bookId, updatedRead);
      })
      .catch(() => {
        // Non-blocking
      });

    if (epoch !== this.playbackEpoch || !this.session || this.session.bookId !== active.bookId) {
      return;
    }

    if (this.sleepTimerMode === 'chapter') {
      this.playbackEpoch++;
      this.chapterLoadCounter++;
      this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
      this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
      this.clearWakeCheckState();
      FenrirTTS.stop();
      this.sleepTimerMode = 'off';
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.stopSleepInterval();
      this.persistCurrentSessionProgress(1);
      void closeNotificationPanel();
      this.uiHooks.onShowToast?.('Bölüm tamamlandı, uyku zamanlayıcısı sesli okumayı durdurdu.');
      this.emit();
      return;
    }

    const nextIdx = active.chapterIndex + 1;
    if (nextIdx >= active.totalChapters) {
      this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
      this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
      FenrirTTS.stop();
      this.persistCurrentSessionProgress(1);
      this.uiHooks.onShowToast?.('Kitabın sonuna ulaşıldı.');
      this.emit();
      return;
    }

    if (this.chapterEndSleepCheckEnabled) {
      this.beginEndOfChapterWakeCheck(nextIdx);
      return;
    }

    FenrirTTS.setChapterTransitionInFlight(true);
    FenrirTTS.keepAliveBridgeForTransition();
    FenrirMediaSession.beginChapterTransition();
    await this.loadChapterIntoActiveSession(nextIdx, true, true, { direction: 1 });
  }

  private stopManagedShakeListener(reason?: 'wake_check' | 'sleep_timer'): void {
    try {
      if (reason && this.shakeListenerReason !== reason) return;
      stopShakeListener();
      this.shakeListenerReason = null;
    } catch {
      this.shakeListenerReason = null;
    }
  }

  private activateSleepTimerShakeWindow(): void {
    try {
      if (this.wakeCheckActive) return;
      if (!getShakeSettings().enabled) return;
      if (this.shakeListenerReason === 'sleep_timer') return;
      this.shakeListenerReason = 'sleep_timer';
      const started = startShakeListener(() => {
        this.extendSleepTimerBy15MinFromShake();
      });
      if (!started) {
        this.shakeListenerReason = null;
      }
    } catch {
      this.shakeListenerReason = null;
    }
  }

  private extendSleepTimerBy15MinFromShake(): void {
    if (
      (this.sleepTimerMode !== '15' &&
        this.sleepTimerMode !== '30' &&
        this.sleepTimerMode !== '45') ||
      !this.sleepDeadline
    ) {
      this.stopManagedShakeListener('sleep_timer');
      return;
    }

    const extensionMs = 15 * 60 * 1000;
    this.sleepDeadline = Math.max(Date.now(), this.sleepDeadline) + extensionMs;
    this.sleepRemainingSec = Math.ceil((this.sleepDeadline - Date.now()) / 1000);
    this.stopManagedShakeListener('sleep_timer');
    this.uiHooks.onShowToast?.('Uyku zamanlayıcısı +15 dk uzatıldı');
    this.emit();
  }

  private clearWakeCheckState(): void {
    this.wakeCheckActive = false;
    this.wakeCheckRemainingSec = 0;
    this.wakeCheckNextChapterIndex = null;
    this.wakeCheckNextChapterTitle = null;
    this.wakeCheckStartedAt = 0;
    this.wakeCheckEpoch = 0;
    if (this.wakeCheckFallbackTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.wakeCheckFallbackTimerId);
      this.wakeCheckFallbackTimerId = null;
    }
    FenrirTTS.clearWakeCheck();
    this.stopManagedShakeListener('wake_check');
    if (this.wakeActivityCleanup) {
      this.wakeActivityCleanup();
      this.wakeActivityCleanup = null;
    }
  }

  private checkWakeCheckWallClockExpired(): boolean {
    if (
      !this.wakeCheckActive ||
      this.wakeCheckStartedAt <= 0 ||
      this.wakeCheckEpoch !== this.playbackEpoch
    ) {
      return false;
    }
    const elapsedMs = Date.now() - this.wakeCheckStartedAt;
    if (elapsedMs >= WAKE_CHECK_DURATION_MS) {
      this.expireWakeCheckAndSleep();
      return true;
    }
    const wallSecLeft = Math.max(0, Math.ceil((WAKE_CHECK_DURATION_MS - elapsedMs) / 1000));
    if (wallSecLeft < this.wakeCheckRemainingSec) {
      this.wakeCheckRemainingSec = wallSecLeft;
      this.emit();
    }
    return false;
  }

  private beginEndOfChapterWakeCheck(nextChapterIndex: number): void {
    if (!this.session) return;
    // Flush trailing listening seconds BEFORE entering wake-check countdown (wake-check never counts)
    this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
    this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
    this.clearWakeCheckState();

    const activeSession = this.session;
    const wakeEpoch = ++this.playbackEpoch;
    const nextMeta = activeSession.chaptersList[nextChapterIndex];
    const durationSec = Math.round(WAKE_CHECK_DURATION_MS / 1000);

    this.wakeCheckActive = true;
    this.wakeCheckEpoch = wakeEpoch;
    this.wakeCheckStartedAt = Date.now();
    this.wakeCheckRemainingSec = durationSec;
    this.wakeCheckNextChapterIndex = nextChapterIndex;
    this.wakeCheckNextChapterTitle = nextMeta?.title || `Bölüm ${nextChapterIndex + 1}`;
    this.playerVisible = true;
    // Ensure Chapter N+1 text & first audio batch are prewarmed into RAM during the 20s wait
    this.maybePrewarmNextChapterForTransition(activeSession, activeSession.currentSentenceIndex, true);

    // Update lock-screen & Bluetooth AVRCP metadata without ever pausing or clearing MediaSession
    if (activeSession.isHidden) {
      FenrirMediaSession.updateMetadata({
        title: 'OBLIVION',
        artist: 'Sesli Okuma',
        album: '',
        coverSrc: null,
        suppressArtwork: true
      });
    } else {
      FenrirMediaSession.updateMetadata({
        title: "Uyku Kontrolü · Devam için İleri'ye bas",
        artist: activeSession.bookTitle,
        album: `Sonraki bölüm bekleniyor (${durationSec} sn)`,
        coverSrc: activeSession.coverSrc
      });
    }
    FenrirMediaSession.setPlaybackState('playing');
    FenrirMediaSession.updatePositionState({
      duration: durationSec,
      position: 0,
      playbackRate: 1
    });

    // Play the real-duration 20s chime+dither WAV directly on the single persistent <audio> element.
    // No separate Web Audio API chime (avoids audio focus conflicts); native <audio> timeupdate & ended
    // drive the countdown and exact sleep timeout even when Android freezes timers with screen off.
    FenrirTTS.playWakeCheckTrack(
      (secLeft) => {
        if (!this.wakeCheckActive || wakeEpoch !== this.playbackEpoch) return;
        if (secLeft !== this.wakeCheckRemainingSec) {
          this.wakeCheckRemainingSec = secLeft;
          this.emit();
        }
      },
      () => {
        if (!this.wakeCheckActive || wakeEpoch !== this.playbackEpoch) return;
        this.expireWakeCheckAndSleep();
      },
      {
        durationSec,
        includeChime: this.chapterEndChimeEnabled
      }
    );

    // Wall-clock setTimeout fallback in case autoplay/audio-focus is rejected with screen off
    if (typeof window !== 'undefined') {
      this.wakeCheckFallbackTimerId = window.setTimeout(() => {
        this.wakeCheckFallbackTimerId = null;
        if (!this.wakeCheckActive || wakeEpoch !== this.playbackEpoch) return;
        this.expireWakeCheckAndSleep();
      }, WAKE_CHECK_DURATION_MS + 200);
    }

    if (typeof window !== 'undefined') {
      const onUserActivity = (event: Event) => {
        if (!this.wakeCheckActive || wakeEpoch !== this.playbackEpoch) return;
        // Brief grace period right when chime plays so a trailing tap doesn't misfire
        if (Date.now() - this.wakeCheckStartedAt < 350) return;

        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.closest('[data-wake-stop="true"]') ||
            target.closest('[data-wake-confirm="true"]'))
        ) {
          return;
        }
        this.confirmWakeCheckAndContinue();
      };

      window.addEventListener('pointerdown', onUserActivity, { capture: true, passive: true });
      window.addEventListener('keydown', onUserActivity, { capture: true });

      this.wakeActivityCleanup = () => {
        window.removeEventListener('pointerdown', onUserActivity, { capture: true });
        window.removeEventListener('keydown', onUserActivity, { capture: true });
      };
    }

    // Parallel shake-to-confirm trigger alongside existing screen & Bluetooth AVRCP controls
    try {
      if (getShakeSettings().enabled) {
        this.shakeListenerReason = 'wake_check';
        const started = startShakeListener(() => {
          if (!this.wakeCheckActive || wakeEpoch !== this.playbackEpoch) {
            this.stopManagedShakeListener('wake_check');
            return;
          }
          if (Date.now() - this.wakeCheckStartedAt < 350) return;
          this.confirmWakeCheckAndContinue();
        });
        if (!started) {
          this.shakeListenerReason = null;
        }
      }
    } catch {
      this.shakeListenerReason = null;
    }

    this.emit();
  }

  confirmWakeCheckAndContinue(): void {
    if (!this.wakeCheckActive || this.wakeCheckNextChapterIndex === null) return;
    const nextIdx = this.wakeCheckNextChapterIndex;

    // 1. Synchronously disarm 20s wake-check state & timers FIRST so approval at 19.8s can never sleep
    this.clearWakeCheckState();
    this.playbackEpoch++;
    const now = Date.now();
    this.lastPlayCommandAt = now;
    this.lastWakeConfirmAt = now;

    // 2. Engage transition lock + MediaSession shield and immediately play the 1.0x soft PCM WAV chime
    FenrirTTS.setChapterTransitionInFlight(true);
    FenrirMediaSession.beginChapterTransition();
    const chimePromise = FenrirTTS.playWakeConfirmChime();

    this.uiHooks.onShowToast?.('Devam ediliyor, sonraki bölüme geçildi.');
    this.emit();

    // 3. Load next chapter (using nextChapterPreloadCache fast-path when ready) IN PARALLEL while
    //    the chime plays, then begin speech immediately at the user's speed once chime finishes
    void this.loadChapterIntoActiveSession(nextIdx, true, true, {
      waitBeforeAudioPlay: chimePromise,
      direction: 1
    });
  }

  cancelWakeCheckAndStop(): void {
    if (!this.wakeCheckActive) return;
    this.playbackEpoch++;
    this.chapterLoadCounter++;
    this.lastPauseCommandAt = Date.now();
    this.clearWakeCheckState();
    this.persistCurrentSessionProgress(1);
    FenrirTTS.pauseForWakeCheckEnd();
    if (this.session) {
      this.session = { ...this.session, status: 'paused' };
      this.updateMediaSessionMetadata(this.session);
    }
    void closeNotificationPanel();
    this.emit();
  }

  private expireWakeCheckAndSleep(): void {
    if (!this.wakeCheckActive) return;
    this.playbackEpoch++;
    this.chapterLoadCounter++;
    this.lastPauseCommandAt = Date.now();
    this.clearWakeCheckState();
    this.persistCurrentSessionProgress(1);
    FenrirTTS.pauseForWakeCheckEnd();
    if (this.session) {
      this.session = { ...this.session, status: 'paused' };
      this.updateMediaSessionMetadata(this.session);
    }
    void closeNotificationPanel();
    this.uiHooks.onShowToast?.(
      'Tepki alınamadığı için uyku modu devreye girdi, kaldığınız yer kaydedildi.'
    );
    this.emit();
  }

  playOrResume(): void {
    this.ensureInitialized();
    if (this.wakeCheckActive) {
      this.confirmWakeCheckAndContinue();
      return;
    }
    if (!this.session) return;
    const now = Date.now();
    // Only skip if both session AND underlying audio engine are genuinely playing
    if (this.session.status === 'playing' && FenrirTTS.isEffectivelyPlaying()) {
      return;
    }
    // Only deduplicate rapid duplicate 'play' commands while already transitioning into playing;
    // NEVER block the first 'play' signal arriving while paused or stopped.
    if (this.session.status === 'playing' && now - this.lastPlayCommandAt < 120) {
      return;
    }
    const currentMeta = this.session.chaptersList[this.session.chapterIndex];
    const desiredMode = currentMeta
      ? this.getDesiredTranslationMode(this.session.bookId, currentMeta)
      : 'default';
    if (this.session.translationMode && this.session.translationMode !== desiredMode) {
      this.lastPlayCommandAt = now;
      FenrirTTS.primePlayback();
      void this.refreshActiveChapterLanguage(true);
      return;
    }

    this.lastPlayCommandAt = now;
    this.playbackEpoch++;
    this.clearWakeCheckState();

    // Ensure FenrirTTS currently holds this session's exact sentences & paragraph mapping
    this.ensureSessionSentencesSynced();

    // CRITICAL: invoke FenrirTTS.resume() SYNCHRONOUSLY BEFORE metadata/UI updates so Android Chrome
    // consumes the Bluetooth AVRCP user-activation gesture directly inside audio.play() on the first tap.
    FenrirTTS.resume(this.session.currentSentenceIndex);

    this.session = {
      ...this.session,
      status: 'playing'
    };
    this.syncListeningTimerState();
    this.updateMediaSessionMetadata(this.session);
    FenrirMediaSession.setPlaybackState('playing');
    this.scheduleAutoCacheEvaluation();
    this.emit();
  }

  pause(): void {
    if (this.wakeCheckActive) {
      this.cancelWakeCheckAndStop();
      return;
    }
    const now = Date.now();
    if (
      this.session?.status === 'paused' &&
      !FenrirTTS.isEffectivelyPlaying() &&
      now - this.lastPauseCommandAt < 120
    ) {
      return;
    }
    this.lastPauseCommandAt = now;
    this.playbackEpoch++;
    this.chapterLoadCounter++;
    this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
    this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
    this.clearWakeCheckState();

    FenrirTTS.pause();
    if (this.session) {
      const engineSentenceIdx = FenrirTTS.getCurrentSentenceIndex();
      const safeSentenceIdx =
        engineSentenceIdx >= 0 && engineSentenceIdx < this.session.sentences.length
          ? engineSentenceIdx
          : this.session.currentSentenceIndex;
      const safeParagraphIdx =
        this.session.sentences[safeSentenceIdx]?.paragraphIndex ??
        this.session.currentParagraphIndex;
      this.session = {
        ...this.session,
        currentSentenceIndex: safeSentenceIdx,
        currentParagraphIndex: safeParagraphIdx,
        status: 'paused'
      };
      // Keep active MediaSession metadata + 'paused' state (NEVER 'none') so headset Play stays bound
      this.updateMediaSessionMetadata(this.session);
      FenrirMediaSession.setPlaybackState('paused');
    }
    this.persistCurrentSessionProgress();
    this.emit();
  }

  togglePlay(): void {
    if (this.wakeCheckActive) {
      this.confirmWakeCheckAndContinue();
      return;
    }
    if (!this.session) return;
    if (this.session.status === 'playing') {
      // Self-heal zombie 'playing' state in 1 tap instead of requiring Pause then Play
      if (!FenrirTTS.isEffectivelyPlaying()) {
        const engineSentenceIdx = FenrirTTS.getCurrentSentenceIndex();
        if (
          engineSentenceIdx >= 0 &&
          engineSentenceIdx < this.session.sentences.length &&
          engineSentenceIdx !== this.session.currentSentenceIndex
        ) {
          this.session = {
            ...this.session,
            currentSentenceIndex: engineSentenceIdx,
            currentParagraphIndex:
              this.session.sentences[engineSentenceIdx]?.paragraphIndex ??
              this.session.currentParagraphIndex
          };
        }
        this.playOrResume();
        return;
      }
      this.pause();
    } else {
      this.playOrResume();
    }
  }

  stop(): void {
    this.playbackEpoch++;
    this.chapterLoadCounter++;
    this.lastPauseCommandAt = Date.now();
    this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
    this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
    this.clearNextChapterPreloadCache();
    this.clearWakeCheckState();
    this.sleepTimerMode = 'off';
    this.sleepDeadline = null;
    this.sleepRemainingSec = 0;
    this.stopSleepInterval();
    this.stopManagedShakeListener();
    this.persistCurrentSessionProgress();
    FenrirTTS.cancelPreview();
    FenrirTTS.stop();
    if (this.session) {
      this.session = { ...this.session, status: 'stopped' };
    }
    void closeNotificationPanel();
    this.emit();
  }

  stopIfBookMatches(bookId: string): void {
    if (this.session && this.session.bookId === bookId) {
      this.stop();
      this.cancelAutoCacheNext3({ resetStatus: true, silentEmit: true });
      this.clearNextChapterPreloadCache();
      this.session = null;
      this.playerVisible = false;
      this.playerExpanded = false;
      this.emit();
    }
  }

  stopAndClearHiddenSession(): void {
    if (!this.session?.isHidden) return;
    this.stop();
    this.cancelAutoCacheNext3({ resetStatus: true, silentEmit: true });
    this.clearNextChapterPreloadCache();
    this.session = null;
    this.playerVisible = false;
    this.playerExpanded = false;
    FenrirMediaSession.setPlaybackState('none');
    this.emit();
  }

  hideMiniPlayer(): void {
    if (this.session?.status === 'playing' || this.wakeCheckActive) return;
    this.playerVisible = false;
    this.playerExpanded = false;
    this.emit();
  }

  setPlayerExpanded(expanded: boolean): void {
    if (expanded && !this.session) return;
    this.playerVisible = true;
    this.playerExpanded = expanded;
    this.emit();
  }

  private buildSessionChapterKey(
    bookId: string,
    chapterMetaIndex: number,
    translationMode?: 'default' | 'instant' | 'forced-original'
  ): string {
    return `${bookId}:${chapterMetaIndex}:${translationMode ?? 'default'}`;
  }

  private ensureSessionSentencesSynced(): void {
    if (!this.session) return;
    FenrirTTS.setActiveBookId(this.session.bookId);
    const chapterKey = this.buildSessionChapterKey(
      this.session.bookId,
      this.session.chapterMetaIndex,
      this.session.translationMode
    );
    const engineMatches = FenrirTTS.matchesSentencesIdentity(
      this.session.sentences,
      chapterKey,
      this.session.sentencesVersionKey ?? null
    );
    if (!engineMatches) {
      FenrirTTS.restoreSentences(
        this.session.sentences,
        this.session.currentSentenceIndex,
        chapterKey
      );
      this.session = {
        ...this.session,
        sentences: FenrirTTS.getSentences(),
        sentencesVersionKey: FenrirTTS.getSentencesIdentity().versionKey
      };
    } else if (FenrirTTS.getSentences() !== this.session.sentences) {
      // Align reference to engine array without discarding cached batches or pausedResumeSnapshot
      this.session = {
        ...this.session,
        sentences: FenrirTTS.getSentences(),
        sentencesVersionKey: FenrirTTS.getSentencesIdentity().versionKey
      };
    }
  }

  seekToSentence(sentenceIndex: number): void {
    if (!this.session) return;
    this.ensureSessionSentencesSynced();
    const clamped = FenrirTTS.seekToSentence(sentenceIndex);
    const target = this.session.sentences[clamped];
    const paragraphIdx = target?.paragraphIndex ?? this.session.currentParagraphIndex;
    this.session = {
      ...this.session,
      currentSentenceIndex: clamped,
      currentParagraphIndex: paragraphIdx
    };
    this.persistCurrentSessionProgress();
    this.emit();
  }

  seekByWords(deltaWords = DEFAULT_WORD_SEEK_STEP): void {
    if (!this.session) return;
    this.ensureSessionSentencesSynced();
    const targetIdx = FenrirTTS.seekByWords(deltaWords);
    const target = this.session.sentences[targetIdx];
    const paragraphIdx = target?.paragraphIndex ?? this.session.currentParagraphIndex;
    this.session = {
      ...this.session,
      currentSentenceIndex: targetIdx,
      currentParagraphIndex: paragraphIdx
    };
    this.persistCurrentSessionProgress();
    this.emit();
  }

  seekToSeconds(seekTimeSec: number): void {
    if (!this.session) return;
    this.ensureSessionSentencesSynced();
    const targetIdx = FenrirTTS.seekToSeconds(seekTimeSec);
    const target = this.session.sentences[targetIdx];
    const paragraphIdx = target?.paragraphIndex ?? this.session.currentParagraphIndex;
    this.session = {
      ...this.session,
      currentSentenceIndex: targetIdx,
      currentParagraphIndex: paragraphIdx
    };
    this.persistCurrentSessionProgress();
    this.emit();
  }

  async goToChapterOffset(delta: -1 | 1): Promise<void> {
    if (!this.session) return;
    if (Date.now() - this.lastWakeConfirmAt < WAKE_CONFIRM_DOUBLE_SKIP_GUARD_MS) {
      return;
    }
    const targetIdx = this.session.chapterIndex + delta;
    await this.goToChapterIndex(targetIdx, delta);
  }

  async goToChapterIndex(targetIdx: number, direction: -1 | 1 = 1): Promise<void> {
    if (!this.session) return;
    if (targetIdx < 0 || targetIdx >= this.session.totalChapters) return;
    this.clearWakeCheckState();

    const activeBookId = this.session.bookId;
    const prevChapterMetaIndex = this.session.chapterMetaIndex;
    const epoch = ++this.playbackEpoch;
    const keepPlaying = this.session.status === 'playing' || FenrirTTS.isChapterTransitionInFlight();
    this.flushListeningDuration({ minSeconds: 1, keepTracking: keepPlaying });

    if (keepPlaying) {
      FenrirTTS.setChapterTransitionInFlight(true);
      FenrirTTS.keepAliveBridgeForTransition();
      FenrirMediaSession.beginChapterTransition();
    } else {
      // Preserve MediaSession in 'paused' state (NEVER stop -> 'none') so lock screen & headset stay bound
      FenrirTTS.pause();
    }

    if (direction > 0) {
      // Fire-and-forget IDB read marking so chapter transition never stalls on IndexedDB writes
      void FenrirDB.markChapterRead(activeBookId, prevChapterMetaIndex, true)
        .then((updatedRead) => {
          this.uiHooks.onChapterReadUpdated?.(activeBookId, updatedRead);
        })
        .catch(() => {
          // Non-blocking
        });
    }

    if (epoch !== this.playbackEpoch || !this.session) return;

    await this.loadChapterIntoActiveSession(targetIdx, keepPlaying, true, {
      direction,
      preservePausedMediaSession: !keepPlaying
    });
  }

  syncViewChapterForActiveBook(params: {
    book: Book;
    chaptersList: ChapterMeta[];
    chapterIndex: number;
    chapterTitle: string;
    paragraphs: string[];
    startSentenceIndex?: number | null;
    startParagraphIndex?: number | null;
    coverSrc?: string | null;
    translationMode?: 'default' | 'instant' | 'forced-original';
  }): void {
    this.ensureInitialized();
    // Never hijack another playing/paused book just because user opened a different book
    if (this.session && this.session.bookId !== params.book.id && this.session.status !== 'stopped') {
      return;
    }
    if (this.session && this.session.bookId !== params.book.id) {
      this.clearNextChapterPreloadCache();
    }
    // Never overwrite an active/paused/wake-check session of the same book when browsing another chapter
    if (
      this.session &&
      this.session.bookId === params.book.id &&
      (this.session.status === 'playing' || this.session.status === 'paused' || this.wakeCheckActive)
    ) {
      return;
    }

    const safeIdx = Math.max(0, Math.min(params.chaptersList.length - 1, params.chapterIndex));
    const chapterMeta = params.chaptersList[safeIdx];
    const savedTts =
      params.startSentenceIndex === undefined || params.startSentenceIndex === null
        ? loadTtsChapterProgress(params.book.id, safeIdx)
        : null;

    const fallbackP =
      typeof params.startParagraphIndex === 'number' && params.startParagraphIndex >= 0
        ? params.startParagraphIndex
        : savedTts?.paragraphIndex ?? 0;

    const chapterKey = this.buildSessionChapterKey(
      params.book.id,
      chapterMeta?.index ?? safeIdx,
      params.translationMode ?? 'default'
    );
    FenrirTTS.setActiveBookId(params.book.id);
    const builtSentences = FenrirTTS.setChapterParagraphs(
      params.paragraphs,
      typeof params.startSentenceIndex === 'number'
        ? params.startSentenceIndex
        : savedTts?.sentenceIndex ?? null,
      fallbackP,
      chapterKey
    );
    const sentencesVersionKey = FenrirTTS.getSentencesIdentity().versionKey;

    const sentenceIdx = FenrirTTS.getCurrentSentenceIndex();
    const paragraphIdx = builtSentences[sentenceIdx]?.paragraphIndex ?? fallbackP;

    this.session = {
      bookId: params.book.id,
      bookTitle: params.book.title,
      bookAuthor: params.book.author || 'OBLIVION',
      coverSrc:
        params.coverSrc !== undefined
          ? params.coverSrc
          : params.book.coverImage || params.book.cover || null,
      chapterIndex: safeIdx,
      chapterMetaIndex: chapterMeta?.index ?? safeIdx,
      chapterTitle: params.chapterTitle || chapterMeta?.title || `Bölüm ${safeIdx + 1}`,
      totalChapters: params.chaptersList.length,
      chaptersList: params.chaptersList,
      sentences: builtSentences,
      sentencesVersionKey,
      currentSentenceIndex: sentenceIdx,
      currentParagraphIndex: paragraphIdx,
      status: 'stopped',
      translationMode: params.translationMode ?? 'default',
      isHidden: Boolean(params.book.isHidden)
    };
    this.updateMediaSessionMetadata(this.session);
    this.scheduleAutoCacheEvaluation();
    this.emit();
  }

  setRate(rate: number): number {
    const next = FenrirTTS.setRate(rate);
    this.emit();
    return next;
  }

  setPitchProfile(pitch: PitchProfileId): PitchProfileId {
    const next = FenrirTTS.setPitchProfile(pitch);
    this.clearNextChapterPreloadCache();
    this.scheduleAutoCacheEvaluation({ forceRestart: true });
    this.emit();
    return next;
  }

  setVoice(uri: string): string {
    const next = FenrirTTS.setVoice(uri);
    this.clearNextChapterPreloadCache();
    this.scheduleAutoCacheEvaluation({ forceRestart: true });
    this.emit();
    return next;
  }

  toggleDialogueSeparation(): boolean {
    const next = FenrirTTS.setDialogueSeparationEnabled(
      !FenrirTTS.getDialogueSeparationEnabled()
    );
    this.clearNextChapterPreloadCache();
    this.uiHooks.onShowToast?.(
      next ? 'Diyalog sesi ayrımı açıldı.' : 'Diyalog sesi ayrımı kapatıldı.'
    );
    this.scheduleAutoCacheEvaluation({ forceRestart: true });
    this.emit();
    return next;
  }

  setDialogueVoiceURI(uri: string): string {
    const next = FenrirTTS.setDialogueVoiceURI(uri);
    this.clearNextChapterPreloadCache();
    this.scheduleAutoCacheEvaluation({ forceRestart: true });
    this.emit();
    return next;
  }

  toggleAutoCacheNext3(): boolean {
    const next = !this.autoCacheNext3Enabled;
    this.autoCacheNext3Enabled = next;
    try {
      localStorage.setItem(AUTO_CACHE_NEXT3_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore storage write errors
    }
    if (next) {
      this.scheduleAutoCacheEvaluation({ forceRestart: true, skipStartDelay: true });
    } else {
      this.cancelAutoCacheNext3({ resetStatus: true, silentEmit: true });
    }
    this.emit();
    return next;
  }

  toggleHeadphoneProtect(): boolean {
    const next = FenrirTTS.setHeadphoneProtectEnabled(!FenrirTTS.getHeadphoneProtectEnabled());
    this.uiHooks.onShowToast?.(
      next
        ? 'Kulaklık çıkarılınca otomatik duraklatma açıldı.'
        : 'Kulaklık koruma duraklatması kapatıldı.'
    );
    this.emit();
    return next;
  }

  toggleVolumeNormalize(): boolean {
    const next = FenrirTTS.setVolumeNormalizeEnabled(!FenrirTTS.getVolumeNormalizeEnabled());
    this.uiHooks.onShowToast?.(
      next ? 'Otomatik ses dengeleme açıldı.' : 'Otomatik ses dengeleme kapatıldı.'
    );
    this.emit();
    return next;
  }

  toggleNotificationPanel(): void {
    if (this.notificationPanelEnabled) {
      persistNotificationPanelEnabled(false);
      this.notificationPanelEnabled = false;
      void closeNotificationPanel();
      this.uiHooks.onShowToast?.('Ek bildirim paneli kartı kapatıldı.');
      this.emit();
      return;
    }

    void requestNotificationPanelEnable().then((res) => {
      this.notificationPanelEnabled = res.enabled;
      if (res.enabled) {
        this.uiHooks.onShowToast?.('Bildirim paneli kontrol kartı etkinleştirildi.');
      } else if (res.permission === 'denied') {
        this.uiHooks.onShowToast?.(
          'Bildirim izni engelli. Tarayıcı site ayarlarından bildirimlere izin verin.',
          true
        );
      } else {
        this.uiHooks.onShowToast?.('Bildirim izni onaylanmadı.', true);
      }
      this.emit();
    });
  }

  toggleChapterEndSleepCheck(): boolean {
    const next = !this.chapterEndSleepCheckEnabled;
    this.chapterEndSleepCheckEnabled = next;
    try {
      localStorage.setItem(CHAPTER_END_SLEEP_CHECK_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore
    }
    this.uiHooks.onShowToast?.(
      next
        ? 'Bölüm sonu akıllı uyku kontrolü açıldı (20 sn bekleme).'
        : 'Bölüm sonu uyku kontrolü kapatıldı.'
    );
    this.emit();
    return next;
  }

  toggleChapterEndChime(): boolean {
    const next = !this.chapterEndChimeEnabled;
    this.chapterEndChimeEnabled = next;
    try {
      localStorage.setItem(CHAPTER_END_CHIME_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore
    }
    if (next) {
      playChimeTogglePreview();
    }
    this.uiHooks.onShowToast?.(
      next
        ? 'Bölüm sonu uyarı sesi açıldı.'
        : 'Bölüm sonu uyarı sesi kapatıldı.'
    );
    this.emit();
    return next;
  }

  private stopSleepInterval(): void {
    if (this.sleepIntervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.sleepIntervalId);
      this.sleepIntervalId = null;
    }
    this.stopManagedShakeListener('sleep_timer');
  }

  private checkSleepDeadlineExpired(): boolean {
    if (
      this.sleepTimerMode !== '15' &&
      this.sleepTimerMode !== '30' &&
      this.sleepTimerMode !== '45'
    ) {
      return false;
    }
    if (!this.sleepDeadline) return false;

    const remainingMs = this.sleepDeadline - Date.now();
    if (remainingMs <= 0) {
      const wasWakeCheckActive = this.wakeCheckActive;
      this.flushListeningDuration({ minSeconds: 1, keepTracking: false });
      this.cancelAutoCacheNext3({ resetStatus: false, silentEmit: true });
      this.sleepTimerMode = 'off';
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.stopSleepInterval();
      this.playbackEpoch++;
      this.chapterLoadCounter++;
      this.lastPauseCommandAt = Date.now();
      this.clearWakeCheckState();
      if (wasWakeCheckActive) {
        FenrirTTS.pauseForWakeCheckEnd();
      } else {
        FenrirTTS.pause();
      }
      if (this.session) {
        this.session = { ...this.session, status: 'paused' };
        this.updateMediaSessionMetadata(this.session);
        FenrirMediaSession.setPlaybackState('paused');
      }
      this.persistCurrentSessionProgress(wasWakeCheckActive ? 1 : undefined);
      void closeNotificationPanel();
      this.uiHooks.onShowToast?.('Uyku zamanlayıcısı doldu, sesli okuma durduruldu.');
      this.emit();
      return true;
    }

    const nextSec = Math.ceil(remainingMs / 1000);
    if (nextSec <= 60) {
      this.activateSleepTimerShakeWindow();
    } else if (this.shakeListenerReason === 'sleep_timer') {
      this.stopManagedShakeListener('sleep_timer');
    }

    if (nextSec !== this.sleepRemainingSec) {
      this.sleepRemainingSec = nextSec;
      if (!(typeof document !== 'undefined' && document.hidden)) {
        this.emit();
      }
    }
    return false;
  }

  setSleepTimerMode(mode: SleepTimerMode): void {
    this.sleepTimerMode = mode;
    this.stopSleepInterval();

    if (mode === '15' || mode === '30' || mode === '45') {
      const totalSec = Number(mode) * 60;
      this.sleepDeadline = Date.now() + totalSec * 1000;
      this.sleepRemainingSec = totalSec;
      if (typeof window !== 'undefined') {
        this.sleepIntervalId = window.setInterval(() => {
          this.checkSleepDeadlineExpired();
        }, 1000);
      }
      this.uiHooks.onShowToast?.(`Uyku zamanlayıcısı: ${mode} dakika ayarlandı.`);
    } else if (mode === 'chapter') {
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.uiHooks.onShowToast?.('Uyku zamanlayıcısı: Bu bölüm bitince duracak.');
    } else {
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.uiHooks.onShowToast?.('Uyku zamanlayıcısı kapatıldı.');
    }

    this.emit();
  }
}

export const GlobalTts = new GlobalTtsController();

export function subscribeGlobalTts(listener: () => void): () => void {
  return GlobalTts.subscribe(listener);
}

export function getGlobalTtsSnapshot(): GlobalTtsSnapshot {
  return GlobalTts.getSnapshot();
}

export function subscribeGlobalTtsChapterAutoAdvanced(listener: ChapterAdvanceListener): () => void {
  return GlobalTts.subscribeChapterAutoAdvanced(listener);
}
