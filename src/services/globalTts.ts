import type { SleepTimerMode } from '../components/TtsPlayerSheet';
import type { Book, ChapterMeta, PitchProfileId, TtsStatus } from '../types';
import { extractParagraphsFromChapterHtml } from '../utils/chapterParagraphs';
import * as FenrirDB from './db';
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
  FenrirTTS,
  loadTtsChapterProgress,
  saveTtsChapterProgress,
  type SpeechSentence
} from './tts';

const CHAPTER_END_SLEEP_CHECK_KEY = 'oblivion_tts_chapter_end_sleep_check';
const CHAPTER_END_CHIME_KEY = 'oblivion_tts_chapter_end_chime';
const WAKE_CHECK_DURATION_MS = 20_000;
const DEFAULT_WORD_SEEK_STEP = 12;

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
  elapsedSec: number;
  totalSec: number;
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

let sharedWakeAudioCtx: AudioContext | null = null;

function getOrCreateWakeAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedWakeAudioCtx || sharedWakeAudioCtx.state === 'closed') {
    sharedWakeAudioCtx = new AudioCtx();
  }
  return sharedWakeAudioCtx;
}

function primeWakeAudioContext(): void {
  try {
    const ctx = getOrCreateWakeAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    // Play a 1-sample zero-gain buffer on user gesture so OscillatorNode stays unlocked when screen locks
    const silentBuffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.buffer = silentBuffer;
    source.connect(gain);
    gain.connect(ctx.destination);
    source.start(0);
  } catch {
    // Ignore audio context errors in restricted environments
  }
}

function suspendWakeAudioContext(): void {
  try {
    if (sharedWakeAudioCtx && sharedWakeAudioCtx.state === 'running') {
      void sharedWakeAudioCtx.suspend().catch(() => {});
    }
  } catch {
    // Ignore
  }
}

async function playSoftWakeCheckChime(): Promise<void> {
  try {
    const ctx = getOrCreateWakeAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (ctx.state !== 'running') return;

    const startOffsetBase = 0.02;
    const now = ctx.currentTime + startOffsetBase;
    const playTone = (freq: number, startOffset: number, duration: number, peakGain: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);

      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.035);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    // Soft, sleep-friendly two-tone chime (C5 -> E5)
    playTone(523.25, 0.0, 0.28, 0.085);
    playTone(659.25, 0.22, 0.44, 0.095);
  } catch {
    // Ignore audio context errors in restricted environments
  }
}

async function playSoftWakeConfirmChime(): Promise<void> {
  try {
    const ctx = getOrCreateWakeAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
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

    // Crisp, gentle confirmation tick (A5 -> C6)
    playTone(880.0, 0.0, 0.08, 0.065);
    playTone(1046.5, 0.065, 0.14, 0.075);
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
  private wakeCheckDeadline: number | null = null;
  private wakeCheckRemainingSec = 0;
  private wakeCheckNextChapterIndex: number | null = null;
  private wakeCheckNextChapterTitle: string | null = null;
  private wakeCheckStartedAt = 0;
  private wakeCheckIntervalId: number | null = null;
  private wakeCheckTimeoutId: number | null = null;
  private wakeCheckBridgeReleaseTimer: number | null = null;
  private wakeActivityCleanup: (() => void) | null = null;

  private notificationPanelEnabled = isNotificationPanelEnabled();
  private readonly notificationApiSupported = isNotificationApiSupported();

  private static readonly PROGRESS_SYNC_THROTTLE_MS = 2500;
  private listeners = new Set<() => void>();
  private chapterAdvanceListeners = new Set<ChapterAdvanceListener>();
  private uiHooks: GlobalTtsUiHooks = {};
  private initialized = false;
  private chapterLoadCounter = 0;
  private lastIdbSaveAt = 0;
  private lastNotificationSyncAt = 0;
  private cachedSnapshot: GlobalTtsSnapshot;

  constructor() {
    this.cachedSnapshot = this.buildSnapshot();
    this.ensureInitialized();
  }

  private buildSnapshot(): GlobalTtsSnapshot {
    const timing = FenrirTTS.getEstimatedTiming(this.session?.currentSentenceIndex ?? 0);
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
      elapsedSec: timing.elapsedSec,
      totalSec: timing.totalSec
    };
  }

  private emit(options?: { throttleNotification?: boolean }): void {
    this.cachedSnapshot = this.buildSnapshot();
    this.syncNotification(!options?.throttleNotification);
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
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
        if (this.session) {
          this.session = { ...this.session, status };
        }
        this.emit();
      },
      onSentenceChange: (sentenceIdx, paragraphIdx) => {
        if (this.checkSleepDeadlineExpired()) return;
        if (!this.session) return;

        this.session = {
          ...this.session,
          currentSentenceIndex: sentenceIdx,
          currentParagraphIndex: paragraphIdx
        };

        saveTtsChapterProgress(
          this.session.bookId,
          this.session.chapterIndex,
          sentenceIdx,
          paragraphIdx
        );

        const now = Date.now();
        if (now - this.lastIdbSaveAt >= GlobalTtsController.PROGRESS_SYNC_THROTTLE_MS) {
          this.lastIdbSaveAt = now;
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

        this.emit({ throttleNotification: true });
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
      }
    });

    FenrirMediaSession.addKeepAliveTickListener(() => {
      this.checkSleepDeadlineExpired();
      this.checkWakeDeadlineTick();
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
          if (Date.now() - this.wakeCheckStartedAt < 1200) {
            this.confirmWakeCheckAndContinue();
            return;
          }
          this.cancelWakeCheckAndStop();
          return;
        }
        this.pause();
      },
      onStop: () => {
        this.stop();
      },
      onNextTrack: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        void this.goToChapterOffset(1);
      },
      onPreviousTrack: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        void this.goToChapterOffset(-1);
      },
      onSeekForward: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        this.seekByWords(DEFAULT_WORD_SEEK_STEP);
      },
      onSeekBackward: () => {
        if (this.wakeCheckActive) {
          this.confirmWakeCheckAndContinue();
          return;
        }
        this.seekByWords(-DEFAULT_WORD_SEEK_STEP);
      },
      onSeekTo: (seekTimeSec) => {
        this.seekToSeconds(seekTimeSec);
      }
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
        this.stop();
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (this.wakeCheckActive) {
          this.checkWakeDeadlineTick();
        }
        if (document.visibilityState === 'hidden' && this.session && this.session.status === 'playing') {
          this.persistCurrentSessionProgress();
        }
      });
    }
    window.addEventListener('pagehide', () => {
      if (this.session && this.session.status !== 'stopped') {
        this.persistCurrentSessionProgress();
      }
    });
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
    if (!this.notificationPanelEnabled || !this.session) {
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

  async openOrStartBookChapter(params: StartTtsChapterParams): Promise<void> {
    this.ensureInitialized();
    const shouldAutoPlay = params.autoPlay !== false;
    if (shouldAutoPlay) {
      primeWakeAudioContext();
      FenrirTTS.primePlayback();
    }

    const loadToken = ++this.chapterLoadCounter;
    this.clearWakeCheckState();

    const chaptersList =
      params.chaptersList && params.chaptersList.length > 0
        ? params.chaptersList
        : await this.readChaptersListWithRetry(params.book.id);

    if (loadToken !== this.chapterLoadCounter) return;
    if (chaptersList.length === 0) {
      if (shouldAutoPlay) FenrirTTS.stop();
      this.uiHooks.onShowToast?.('Bölüm listesi yüklenemedi.', true);
      return;
    }

    const safeIdx = Math.max(0, Math.min(chaptersList.length - 1, params.chapterIndex));
    const chapterMeta = chaptersList[safeIdx];
    let paragraphs = params.paragraphs;
    let resolvedChapterTitle = params.chapterTitle || chapterMeta.title || `Bölüm ${safeIdx + 1}`;

    if (!paragraphs || paragraphs.length === 0) {
      const chapterData = await this.readChapterWithRetry(params.book.id, chapterMeta.index);
      if (loadToken !== this.chapterLoadCounter) return;
      if (!chapterData) {
        if (shouldAutoPlay) FenrirTTS.stop();
        this.uiHooks.onShowToast?.('Bölüm içeriği veritabanından yüklenemedi.', true);
        return;
      }
      resolvedChapterTitle = chapterData.title || resolvedChapterTitle;
      paragraphs = extractParagraphsFromChapterHtml(chapterData.content);
    }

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

    FenrirTTS.setActiveBookId(params.book.id);
    const builtSentences = FenrirTTS.setChapterParagraphs(
      paragraphs,
      typeof params.startSentenceIndex === 'number'
        ? params.startSentenceIndex
        : savedTts?.sentenceIndex ?? null,
      fallbackParagraphIdx
    );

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
      currentSentenceIndex: startSentenceIdx,
      currentParagraphIndex: startParagraphIdx,
      status: shouldAutoPlay ? FenrirTTS.getStatus() : 'stopped'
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

    this.emit();
  }

  private async loadChapterIntoActiveSession(
    targetChapterIndex: number,
    autoPlay: boolean,
    notifyReader: boolean
  ): Promise<boolean> {
    if (!this.session) return false;
    const { bookId, chaptersList } = this.session;
    if (targetChapterIndex < 0 || targetChapterIndex >= chaptersList.length) {
      return false;
    }

    const loadToken = ++this.chapterLoadCounter;
    const chapterMeta = chaptersList[targetChapterIndex];
    const chapterData = await this.readChapterWithRetry(bookId, chapterMeta.index);

    if (loadToken !== this.chapterLoadCounter || !this.session || this.session.bookId !== bookId) {
      return false;
    }
    if (!chapterData) {
      if (autoPlay) FenrirTTS.stop();
      this.uiHooks.onShowToast?.('Sonraki bölüm içeriği yüklenemedi.', true);
      return false;
    }

    const paragraphs = extractParagraphsFromChapterHtml(chapterData.content);
    FenrirTTS.setActiveBookId(bookId);
    const builtSentences = FenrirTTS.setChapterParagraphs(paragraphs, 0, 0);
    const firstParagraphIdx = builtSentences[0]?.paragraphIndex ?? 0;

    const nextChapterTitle =
      chapterData.title || chapterMeta.title || `Bölüm ${targetChapterIndex + 1}`;
    const isExplicitFirstChapterReset = targetChapterIndex === 0;
    this.lastIdbSaveAt = Date.now();
    saveTtsChapterProgress(bookId, targetChapterIndex, 0, firstParagraphIdx, {
      explicitReset: isExplicitFirstChapterReset
    });
    void FenrirDB.saveReadingProgress(
      {
        bookId,
        chapterIndex: targetChapterIndex,
        chapterId: `${bookId}_${targetChapterIndex}`,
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

    this.session = {
      ...this.session,
      chapterIndex: targetChapterIndex,
      chapterMetaIndex: chapterMeta.index,
      chapterTitle: nextChapterTitle,
      sentences: builtSentences,
      currentSentenceIndex: 0,
      currentParagraphIndex: firstParagraphIdx,
      status: autoPlay ? 'playing' : 'stopped'
    };

    this.updateMediaSessionMetadata(this.session);

    if (notifyReader) {
      this.emitChapterAdvanced(bookId, targetChapterIndex, firstParagraphIdx);
    }

    if (autoPlay) {
      FenrirTTS.playFromSentence(0);
    }

    this.emit();
    return true;
  }

  private async handleEngineChapterEnd(): Promise<void> {
    if (!this.session) return;
    const active = this.session;

    try {
      const updatedRead = await FenrirDB.markChapterRead(
        active.bookId,
        active.chapterMetaIndex,
        true
      );
      this.uiHooks.onChapterReadUpdated?.(active.bookId, updatedRead);
    } catch {
      // Non-blocking
    }

    if (this.sleepTimerMode === 'chapter') {
      FenrirTTS.stop();
      this.sleepTimerMode = 'off';
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.stopSleepInterval();
      this.persistCurrentSessionProgress(1);
      this.uiHooks.onShowToast?.('Bölüm tamamlandı, uyku zamanlayıcısı sesli okumayı durdurdu.');
      this.emit();
      return;
    }

    const nextIdx = active.chapterIndex + 1;
    if (nextIdx >= active.totalChapters) {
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

    FenrirMediaSession.beginChapterTransition();
    await this.loadChapterIntoActiveSession(nextIdx, true, true);
  }

  private clearWakeCheckState(): void {
    this.wakeCheckActive = false;
    this.wakeCheckDeadline = null;
    this.wakeCheckRemainingSec = 0;
    this.wakeCheckNextChapterIndex = null;
    this.wakeCheckNextChapterTitle = null;
    if (this.wakeCheckIntervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.wakeCheckIntervalId);
      this.wakeCheckIntervalId = null;
    }
    if (this.wakeCheckTimeoutId !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.wakeCheckTimeoutId);
      this.wakeCheckTimeoutId = null;
    }
    if (this.wakeCheckBridgeReleaseTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.wakeCheckBridgeReleaseTimer);
      this.wakeCheckBridgeReleaseTimer = null;
    }
    if (this.wakeActivityCleanup) {
      this.wakeActivityCleanup();
      this.wakeActivityCleanup = null;
    }
  }

  private beginEndOfChapterWakeCheck(nextChapterIndex: number): void {
    if (!this.session) return;
    this.clearWakeCheckState();

    const activeSession = this.session;
    const nextMeta = activeSession.chaptersList[nextChapterIndex];
    this.wakeCheckActive = true;
    this.wakeCheckStartedAt = Date.now();
    this.wakeCheckDeadline = this.wakeCheckStartedAt + WAKE_CHECK_DURATION_MS;
    this.wakeCheckRemainingSec = 20;
    this.wakeCheckNextChapterIndex = nextChapterIndex;
    this.wakeCheckNextChapterTitle = nextMeta?.title || `Bölüm ${nextChapterIndex + 1}`;
    this.playerVisible = true;

    FenrirMediaSession.updateMetadata({
      title: `Uyanık mısınız? · ${this.wakeCheckNextChapterTitle}`,
      artist: `${activeSession.bookTitle} · Devam: Oynat / Sonraki`,
      album: activeSession.bookAuthor || 'OBLIVION',
      coverSrc: activeSession.coverSrc
    });

    if (this.chapterEndChimeEnabled) {
      // Play soft two-tone Web Audio chime while the silent bridge still holds Android audio focus active
      void playSoftWakeCheckChime();
    }

    const finalizePausedWakeState = () => {
      if (!this.wakeCheckActive) return;
      FenrirTTS.pause();
      // Transition MediaSession directly to 'paused' without passing through 'none' so lock-screen controls stay mounted
      FenrirMediaSession.setPlaybackState('paused');
    };

    if (this.chapterEndChimeEnabled && typeof window !== 'undefined') {
      this.wakeCheckBridgeReleaseTimer = window.setTimeout(() => {
        this.wakeCheckBridgeReleaseTimer = null;
        finalizePausedWakeState();
      }, 780);
    } else {
      finalizePausedWakeState();
    }

    if (typeof window !== 'undefined') {
      const onUserActivity = (event: Event) => {
        if (!this.wakeCheckActive) return;
        // Brief grace period right when chime plays so a trailing click doesn't misfire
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

      this.wakeCheckIntervalId = window.setInterval(() => {
        this.checkWakeDeadlineTick();
      }, 500);

      this.wakeCheckTimeoutId = window.setTimeout(() => {
        this.wakeCheckTimeoutId = null;
        this.checkWakeDeadlineTick();
      }, WAKE_CHECK_DURATION_MS + 150);
    }

    this.emit();
  }

  private checkWakeDeadlineTick(): void {
    if (!this.wakeCheckActive || !this.wakeCheckDeadline) return;
    const remainingMs = this.wakeCheckDeadline - Date.now();
    if (remainingMs <= 0) {
      this.expireWakeCheckAndSleep();
      return;
    }
    const nextSec = Math.ceil(remainingMs / 1000);
    if (nextSec !== this.wakeCheckRemainingSec) {
      this.wakeCheckRemainingSec = nextSec;
      this.emit();
    }
  }

  confirmWakeCheckAndContinue(): void {
    if (!this.wakeCheckActive || this.wakeCheckNextChapterIndex === null) return;
    const nextIdx = this.wakeCheckNextChapterIndex;
    this.clearWakeCheckState();
    primeWakeAudioContext();
    void playSoftWakeConfirmChime();
    FenrirTTS.primePlayback();
    FenrirMediaSession.beginChapterTransition();
    this.uiHooks.onShowToast?.('Devam ediliyor, sonraki bölüme geçildi.');
    this.emit();
    void this.loadChapterIntoActiveSession(nextIdx, true, true);
  }

  cancelWakeCheckAndStop(): void {
    if (!this.wakeCheckActive) return;
    this.chapterLoadCounter++;
    this.clearWakeCheckState();
    this.persistCurrentSessionProgress(1);
    FenrirTTS.stop();
    suspendWakeAudioContext();
    if (this.session) {
      this.session = { ...this.session, status: 'stopped' };
      this.updateMediaSessionMetadata(this.session);
    }
    void closeNotificationPanel();
    this.emit();
  }

  private expireWakeCheckAndSleep(): void {
    if (!this.wakeCheckActive) return;
    this.clearWakeCheckState();
    this.persistCurrentSessionProgress(1);
    FenrirTTS.stop();
    suspendWakeAudioContext();
    if (this.session) {
      this.session = { ...this.session, status: 'stopped' };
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
    primeWakeAudioContext();
    if (this.wakeCheckActive) {
      this.confirmWakeCheckAndContinue();
      return;
    }
    if (!this.session) return;
    if (this.session.status === 'playing') return;

    FenrirTTS.primePlayback();
    FenrirTTS.setActiveBookId(this.session.bookId);

    // Ensure FenrirTTS currently holds this session's exact sentences & paragraph mapping
    if (FenrirTTS.getSentences() !== this.session.sentences) {
      FenrirTTS.restoreSentences(
        this.session.sentences,
        this.session.currentSentenceIndex
      );
    }

    FenrirTTS.playFromSentence(this.session.currentSentenceIndex);
  }

  pause(): void {
    this.chapterLoadCounter++;
    this.clearWakeCheckState();
    const wasSessionPlaying = this.session?.status === 'playing';
    FenrirTTS.pause();
    const engineStatus = FenrirTTS.getStatus();
    if (wasSessionPlaying && engineStatus !== 'paused') {
      FenrirMediaSession.endChapterTransition(false);
      FenrirMediaSession.setPlaybackState('paused');
    }
    if (this.session) {
      this.session = {
        ...this.session,
        status: engineStatus === 'playing' ? 'paused' : wasSessionPlaying && engineStatus === 'stopped' ? 'paused' : engineStatus
      };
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
      this.pause();
    } else {
      this.playOrResume();
    }
  }

  stop(): void {
    this.chapterLoadCounter++;
    this.clearWakeCheckState();
    this.persistCurrentSessionProgress();
    FenrirTTS.cancelPreview();
    FenrirTTS.stop();
    suspendWakeAudioContext();
    if (this.session) {
      this.session = { ...this.session, status: 'stopped' };
    }
    void closeNotificationPanel();
    this.emit();
  }

  stopIfBookMatches(bookId: string): void {
    if (this.session && this.session.bookId === bookId) {
      this.stop();
      this.session = null;
      this.playerVisible = false;
      this.playerExpanded = false;
      this.emit();
    }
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

  private ensureSessionSentencesSynced(): void {
    if (!this.session) return;
    FenrirTTS.setActiveBookId(this.session.bookId);
    if (FenrirTTS.getSentences() !== this.session.sentences) {
      FenrirTTS.restoreSentences(
        this.session.sentences,
        this.session.currentSentenceIndex
      );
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
    this.clearWakeCheckState();

    const targetIdx = this.session.chapterIndex + delta;
    if (targetIdx < 0 || targetIdx >= this.session.totalChapters) return;

    const keepPlaying = this.session.status === 'playing';
    if (delta > 0) {
      try {
        const updatedRead = await FenrirDB.markChapterRead(
          this.session.bookId,
          this.session.chapterMetaIndex,
          true
        );
        this.uiHooks.onChapterReadUpdated?.(this.session.bookId, updatedRead);
      } catch {
        // Non-blocking
      }
    }

    if (keepPlaying) {
      FenrirTTS.primePlayback();
      FenrirMediaSession.beginChapterTransition();
    } else {
      FenrirTTS.stop();
    }

    await this.loadChapterIntoActiveSession(targetIdx, keepPlaying, true);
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
  }): void {
    this.ensureInitialized();
    // Never hijack another playing/paused book just because user opened a different book
    if (this.session && this.session.bookId !== params.book.id && this.session.status !== 'stopped') {
      return;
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

    FenrirTTS.setActiveBookId(params.book.id);
    const builtSentences = FenrirTTS.setChapterParagraphs(
      params.paragraphs,
      typeof params.startSentenceIndex === 'number'
        ? params.startSentenceIndex
        : savedTts?.sentenceIndex ?? null,
      fallbackP
    );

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
      currentSentenceIndex: sentenceIdx,
      currentParagraphIndex: paragraphIdx,
      status: 'stopped'
    };
    this.updateMediaSessionMetadata(this.session);
    this.emit();
  }

  setRate(rate: number): number {
    const next = FenrirTTS.setRate(rate);
    this.emit();
    return next;
  }

  setPitchProfile(pitch: PitchProfileId): PitchProfileId {
    const next = FenrirTTS.setPitchProfile(pitch);
    this.emit();
    return next;
  }

  setVoice(uri: string): string {
    const next = FenrirTTS.setVoice(uri);
    this.emit();
    return next;
  }

  toggleDialogueSeparation(): boolean {
    const next = FenrirTTS.setDialogueSeparationEnabled(
      !FenrirTTS.getDialogueSeparationEnabled()
    );
    this.uiHooks.onShowToast?.(
      next ? 'Diyalog sesi ayrımı açıldı.' : 'Diyalog sesi ayrımı kapatıldı.'
    );
    this.emit();
    return next;
  }

  setDialogueVoiceURI(uri: string): string {
    const next = FenrirTTS.setDialogueVoiceURI(uri);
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
      primeWakeAudioContext();
      playSoftWakeConfirmChime();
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
      this.sleepTimerMode = 'off';
      this.sleepDeadline = null;
      this.sleepRemainingSec = 0;
      this.stopSleepInterval();
      FenrirTTS.pause();
      this.persistCurrentSessionProgress();
      if (this.session) {
        this.session = { ...this.session, status: FenrirTTS.getStatus() };
      }
      this.uiHooks.onShowToast?.('Uyku zamanlayıcısı doldu, sesli okuma durduruldu.');
      this.emit();
      return true;
    }

    const nextSec = Math.ceil(remainingMs / 1000);
    if (nextSec !== this.sleepRemainingSec) {
      this.sleepRemainingSec = nextSec;
      this.emit();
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
