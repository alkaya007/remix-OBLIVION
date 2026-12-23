import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as FenrirDB from './services/db';
import {
  cancelDownloadIfBookMatches,
  clearSecretInspectorDraft,
  clearStaleDownloadJobsForBook,
  dismissBackgroundJobBanner,
  dismissBackgroundJobById,
  dismissInterruptedDownloadJob,
  getAllBackgroundJobsSnapshot,
  getBackgroundJobSnapshot,
  getInterruptedDownloadJobsSnapshot,
  initializeDownloadQueue,
  resumeInterruptedDownloadJob,
  retryBookMissingChapters,
  startBackgroundAppendDownload,
  stopBackgroundDownload,
  stopDownloadJobById,
  subscribeBackgroundChapters,
  subscribeBackgroundCompletion,
  subscribeBackgroundJob
} from './services/backgroundScraper';
import {
  cancelTranslationIfBookMatches,
  dismissTranslationBanner,
  getTranslationJobSnapshot,
  pauseBookTranslation,
  resumeBookTranslation,
  startBookTranslation,
  subscribeBookTranslated,
  subscribeTranslationJob,
  type StartTranslationOptions
} from './services/translationEngine';
import { subscribeLocalKeyPool } from './services/localKeyPool';
import {
  GlobalTts,
  getGlobalTtsSnapshot,
  subscribeGlobalTts
} from './services/globalTts';
import { FenrirTTS } from './services/tts';
import { parseEpubFile } from './services/parsers/epubParser';
import { parseTxtFile } from './services/parsers/txtParser';
import {
  applyBackupRestoreFromFile,
  inspectBackupFile,
  type InspectedBackupFile
} from './services/libraryBackup';
import {
  commitStagedImportToLibrary,
  parseBookmarkletJsonPackage,
  parseBookmarkletPayloadObject,
  parseFileToStagedImport,
  type ImportedPackageResult,
  type StagedImportPackage
} from './services/packageImporter';
import { deleteBookGlossary } from './services/autoGlossary';
import { removeCachedBookAudio } from './services/offlineAudioCache';
import {
  checkRecapAvailability,
  clearBookRecapCaches,
  loadRecapSettingEnabled
} from './services/recapService';
import { createSampleNovel } from './services/sampleNovel';
import { DEFAULT_TRANSLATION_STYLE } from './services/translationStyles';
import {
  clearBookPendingUpdates,
  getRadarSnapshot,
  loadAutoRadarOnStartupEnabled,
  resolveNewChaptersForBook,
  runUpdateRadarScan,
  subscribeRadarSnapshot
} from './services/updateRadar';
import {
  detectMissingChaptersAgainstToc,
  inspectNovelUrl,
  type DiscoveredLink
} from './services/webScraper';
import type { Book, ChapterMeta, ParsedBookResult, ReadingShelfStatus, TranslationStyleId } from './types';
import { ChevronLeft } from 'lucide-react';
import { LibraryScreen } from './components/LibraryScreen';
import { MainTabPager } from './components/MainTabPager';
import {
  BookDetailScreen,
  type DetailToReaderSlideState
} from './components/BookDetailScreen';
import {
  ReaderScreen,
  type ReaderBackSlideState,
  type ReaderJumpTarget
} from './components/ReaderScreen';
import { ConfirmModal } from './components/ConfirmModal';
import { ImportChapterConfirmModal } from './components/ImportChapterConfirmModal';
import { LibraryBackupModal } from './components/LibraryBackupModal';
import { ReadingStatsModal } from './components/ReadingStatsModal';
import { MobileBottomTabBar, type MainTab } from './components/MainTabBar';
import { WebScraperScreen } from './components/WebScraperScreen';
import { BookEditorScreen } from './components/BookEditorScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SettingsModal } from './components/SettingsModal';
import { AccessPinModal } from './components/AccessPinModal';
import { OfflineIndicator } from './components/PWAInstallButton';
import { TtsPlayerSheet } from './components/TtsPlayerSheet';
import { PronunciationRulesModal } from './components/PronunciationRulesModal';
import { SecretEntranceCurtain, SecretPullReveal } from './components/SecretPullReveal';
import { SecretVaultLibrary } from './components/SecretVaultLibrary';
import { SecretModeWatermark } from './components/SecretModeWatermark';
import { resolveAccessPinPrompt, subscribeAccessPinPrompt } from './utils/apiAuth';
import { useBackHistory } from './utils/backHistory';
import { consumeShareTargetFromLocation } from './utils/shareTarget';
import { smartMergeChaptersIntoBook } from './utils/chapterNumbering';
import { useAppTheme } from './utils/theme';

const FONT_SIZE_KEY = 'fenrir_reader_font_size';
const MIN_FONT_SIZE = 14;
const MAX_FONT_SIZE = 26;
const DEFAULT_FONT_SIZE = 18;

type ActiveScreen = 'library' | 'detail' | 'reader' | 'editor';

function getTtsMiniVisibleSnapshot(): boolean {
  const snap = getGlobalTtsSnapshot();
  return snap.playerVisible && !snap.playerExpanded && Boolean(snap.session);
}

function getTtsPlayerExpandedSnapshot(): boolean {
  return getGlobalTtsSnapshot().playerExpanded;
}

function getTtsSessionHiddenSnapshot(): boolean {
  return Boolean(getGlobalTtsSnapshot().session?.isHidden);
}

interface GlobalTtsHostProps {
  screen: ActiveScreen;
  secretMode: boolean;
  readerBarsHidden: boolean;
  readerIsOled: boolean;
  appTheme: string;
  readerBook: Book | null;
  readerChaptersList: ChapterMeta[] | null;
  onOpenReader: (bookId: string, target?: ReaderJumpTarget | null) => Promise<void>;
  onShowToast: (message: string, isError?: boolean) => void;
}

const GlobalTtsHost = memo(function GlobalTtsHost({
  screen,
  secretMode,
  readerBarsHidden,
  readerIsOled,
  appTheme,
  readerBook,
  readerChaptersList,
  onOpenReader,
  onShowToast
}: GlobalTtsHostProps) {
  const ttsSnapshot = useSyncExternalStore(
    subscribeGlobalTts,
    getGlobalTtsSnapshot,
    getGlobalTtsSnapshot
  );
  const [pronunciationModalOpen, setPronunciationModalOpen] = useState(false);

  const rawTtsSession = ttsSnapshot.session;
  const activeTtsSession =
    rawTtsSession && (secretMode || !rawTtsSession.isHidden) ? rawTtsSession : null;

  useBackHistory(
    'modal-pronunciation',
    pronunciationModalOpen && Boolean(activeTtsSession),
    () => {
      setPronunciationModalOpen(false);
    }
  );

  if (!activeTtsSession) {
    return null;
  }

  const ttsMiniVisible =
    ttsSnapshot.playerVisible && !ttsSnapshot.playerExpanded && Boolean(activeTtsSession);
  const ttsBottomOffsetClass =
    screen === 'reader'
      ? 'bottom-[calc(64px+var(--safe-bottom))]'
      : screen === 'detail'
      ? 'bottom-[calc(70px+var(--safe-bottom))] md:bottom-[calc(16px+var(--safe-bottom))]'
      : screen === 'editor'
      ? 'bottom-[calc(72px+var(--safe-bottom))]'
      : secretMode
      ? 'bottom-[calc(16px+var(--safe-bottom))]'
      : 'bottom-[calc(64px+var(--safe-bottom))] md:bottom-[calc(16px+var(--safe-bottom))]';

  return (
    <>
      {/* Bottom spacer when Global TTS Mini Player is docked outside ReaderScreen & MainTabPager */}
      {ttsMiniVisible && screen !== 'reader' && screen !== 'library' && (
        <div className="h-[78px]" aria-hidden="true" />
      )}

      {/* App-Wide Persistent TTS Mini & Expanded Player */}
      {activeTtsSession && (
        <TtsPlayerSheet
          visible={ttsSnapshot.playerVisible}
          expanded={ttsSnapshot.playerExpanded}
          barsHidden={screen === 'reader' ? readerBarsHidden : false}
          bottomOffsetClass={ttsBottomOffsetClass}
          isOled={screen === 'reader' ? readerIsOled : appTheme === 'oled'}
          coverSrc={activeTtsSession.coverSrc}
          bookTitle={activeTtsSession.bookTitle}
          chapterTitle={activeTtsSession.chapterTitle}
          ttsStatus={activeTtsSession.status}
          currentSentenceIndex={activeTtsSession.currentSentenceIndex}
          currentSentenceText={ttsSnapshot.currentSentenceText}
          totalSentences={activeTtsSession.sentences.length}
          elapsedSec={ttsSnapshot.elapsedSec}
          totalSec={ttsSnapshot.totalSec}
          ttsRate={ttsSnapshot.rate}
          ttsPitch={ttsSnapshot.pitch}
          ttsVoiceURI={ttsSnapshot.voiceURI}
          ttsVoices={ttsSnapshot.voices}
          dialogueSeparation={ttsSnapshot.dialogueSeparation}
          dialogueVoiceURI={ttsSnapshot.dialogueVoiceURI}
          headphoneProtect={ttsSnapshot.headphoneProtect}
          volumeNormalize={ttsSnapshot.volumeNormalize}
          notificationPanelEnabled={ttsSnapshot.notificationPanelEnabled}
          notificationApiSupported={ttsSnapshot.notificationApiSupported}
          sleepTimerMode={ttsSnapshot.sleepTimerMode}
          sleepRemainingSec={ttsSnapshot.sleepRemainingSec}
          chapterEndSleepCheckEnabled={ttsSnapshot.chapterEndSleepCheckEnabled}
          chapterEndChimeEnabled={ttsSnapshot.chapterEndChimeEnabled}
          wakeCheckActive={ttsSnapshot.wakeCheckActive}
          wakeCheckRemainingSec={ttsSnapshot.wakeCheckRemainingSec}
          wakeCheckNextChapterTitle={ttsSnapshot.wakeCheckNextChapterTitle}
          autoCacheNext3Enabled={ttsSnapshot.autoCacheNext3Enabled}
          autoCacheStatus={ttsSnapshot.autoCacheStatus}
          canPrevChapter={activeTtsSession.chapterIndex > 0}
          canNextChapter={activeTtsSession.chapterIndex < activeTtsSession.totalChapters - 1}
          canOpenActiveBook={
            screen !== 'reader' || readerBook?.id !== activeTtsSession.bookId
          }
          viewingBookTitle={
            screen === 'reader' &&
            readerBook &&
            readerBook.id !== activeTtsSession.bookId
              ? readerBook.title
              : null
          }
          onExpand={() => GlobalTts.setPlayerExpanded(true)}
          onCollapse={() => GlobalTts.setPlayerExpanded(false)}
          onCloseMini={() => GlobalTts.hideMiniPlayer()}
          onTogglePlay={() => GlobalTts.togglePlay()}
          onStop={() => GlobalTts.stop()}
          onSeekToSentence={(idx) => GlobalTts.seekToSentence(idx)}
          onSeekByWords={(deltaWords) => GlobalTts.seekByWords(deltaWords)}
          onPrevChapter={() => void GlobalTts.goToChapterOffset(-1)}
          onNextChapter={() => void GlobalTts.goToChapterOffset(1)}
          onChangeRate={(rate) => GlobalTts.setRate(rate)}
          onChangePitch={(pitch) => GlobalTts.setPitchProfile(pitch)}
          onChangeVoice={(uri) => GlobalTts.setVoice(uri)}
          onToggleDialogueSeparation={() => GlobalTts.toggleDialogueSeparation()}
          onChangeDialogueVoice={(uri) => GlobalTts.setDialogueVoiceURI(uri)}
          onToggleHeadphoneProtect={() => GlobalTts.toggleHeadphoneProtect()}
          onToggleVolumeNormalize={() => GlobalTts.toggleVolumeNormalize()}
          onToggleNotificationPanel={() => GlobalTts.toggleNotificationPanel()}
          onChangeSleepTimer={(mode) => GlobalTts.setSleepTimerMode(mode)}
          onToggleChapterEndSleepCheck={() => GlobalTts.toggleChapterEndSleepCheck()}
          onToggleChapterEndChime={() => GlobalTts.toggleChapterEndChime()}
          onToggleAutoCacheNext3={() => GlobalTts.toggleAutoCacheNext3()}
          onConfirmWakeCheck={() => GlobalTts.confirmWakeCheckAndContinue()}
          onCancelWakeCheck={() => GlobalTts.cancelWakeCheckAndStop()}
          onOpenActiveBook={() => {
            void onOpenReader(activeTtsSession.bookId, {
              chapterIndex: activeTtsSession.chapterIndex,
              paragraphIndex: activeTtsSession.currentParagraphIndex
            });
          }}
          onSwitchToViewingBook={
            screen === 'reader' &&
            readerBook &&
            readerChaptersList &&
            readerBook.id !== activeTtsSession.bookId
              ? () => {
                  const targetBook = readerBook;
                  const targetChapters = readerChaptersList;
                  FenrirTTS.primePlayback();
                  void FenrirDB.getBook(targetBook.id).then((freshBook) => {
                    const effectiveBook = freshBook || targetBook;
                    void GlobalTts.openOrStartBookChapter({
                      book: effectiveBook,
                      chaptersList: targetChapters,
                      chapterIndex: effectiveBook.currentChapterIndex || 0,
                      startParagraphIndex: effectiveBook.lastParagraphIndex ?? null,
                      expandPlayer: true,
                      autoPlay: true
                    });
                  });
                }
              : undefined
          }
          onOpenPronunciationRules={() => setPronunciationModalOpen(true)}
        />
      )}

      {/* Global Pronunciation Rules Modal for Active TTS Session */}
      {activeTtsSession && (
        <PronunciationRulesModal
          open={pronunciationModalOpen}
          bookId={activeTtsSession.bookId}
          bookTitle={activeTtsSession.bookTitle}
          onClose={() => setPronunciationModalOpen(false)}
          onShowToast={onShowToast}
        />
      )}
    </>
  );
});

function loadSavedFontSize(): number {
  try {
    const saved = parseInt(localStorage.getItem(FONT_SIZE_KEY) || '', 10);
    if (!Number.isNaN(saved)) {
      return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, saved));
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_FONT_SIZE;
}

function extractReaderPreviewParagraphs(
  html: string,
  startParagraphIndex = 0,
  maxParagraphs = 12
): string[] {
  if (!html) return [];
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const blocks = Array.from(doc.body.querySelectorAll('p, div, h1, h2, h3, h4, blockquote, li'))
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
      .filter((txt) => txt.length > 0);
    const list =
      blocks.length > 0
        ? blocks
        : (doc.body.textContent || '')
            .split(/\n+/)
            .map((s) => s.trim())
            .filter(Boolean);
    const safeStart = Math.max(0, Math.min(Math.max(0, list.length - 4), startParagraphIndex));
    return list.slice(safeStart, safeStart + maxParagraphs);
  } catch {
    return [];
  }
}

export default function App() {
  const [screen, setScreen] = useState<ActiveScreen>('library');
  const [mainTab, setMainTab] = useState<MainTab>('library');
  const [books, setBooks] = useState<Book[]>([]);
  const [detailBook, setDetailBook] = useState<Book | null>(null);
  const [editorBook, setEditorBook] = useState<Book | null>(null);
  const [editorReturnTo, setEditorReturnTo] = useState<'detail' | 'reader'>('detail');
  const [readerRevision, setReaderRevision] = useState(0);
  const [readerData, setReaderData] = useState<{
    book: Book;
    chaptersList: ChapterMeta[];
    initialTarget?: ReaderJumpTarget | null;
  } | null>(null);

  const [fontSize, setFontSize] = useState<number>(() => loadSavedFontSize());
  const [loadingMessage, setLoadingMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; isError: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Book | null>(null);
  const [statsModalOpen, setStatsModalOpen] = useState(false);
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [pendingBackupForModal, setPendingBackupForModal] =
    useState<InspectedBackupFile | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsResetVersion, setSettingsResetVersion] = useState(0);
  const [accessPinModalOpen, setAccessPinModalOpen] = useState(false);
  const [readerBarsHidden, setReaderBarsHidden] = useState(false);
  const [readerIsOled, setReaderIsOled] = useState(false);
  const [appTheme] = useAppTheme();
  const [sharedTarget, setSharedTarget] = useState<{ url: string; nonce: number } | null>(null);
  const [recapServerAvailable, setRecapServerAvailable] = useState(false);
  const [recapSettingEnabled, setRecapSettingEnabled] = useState<boolean>(() =>
    loadRecapSettingEnabled()
  );
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateCheckPrompt, setUpdateCheckPrompt] = useState<{
    book: Book;
    newLinks: DiscoveredLink[];
    tocLinks: DiscoveredLink[];
    missingMiddleCount: number;
    newTailCount: number;
    emptyCount: number;
    usedRelay: boolean;
  } | null>(null);

  const [downloadSnapshots, setDownloadSnapshots] = useState(() => ({
    backgroundJob: getBackgroundJobSnapshot(),
    backgroundJobs: getAllBackgroundJobsSnapshot(),
    interruptedJobs: getInterruptedDownloadJobsSnapshot()
  }));

  useEffect(() => {
    const sync = () => {
      const nextJob = getBackgroundJobSnapshot();
      const nextJobs = getAllBackgroundJobsSnapshot();
      const nextInterrupted = getInterruptedDownloadJobsSnapshot();
      setDownloadSnapshots((prev) =>
        prev.backgroundJob === nextJob &&
        prev.backgroundJobs === nextJobs &&
        prev.interruptedJobs === nextInterrupted
          ? prev
          : {
              backgroundJob: nextJob,
              backgroundJobs: nextJobs,
              interruptedJobs: nextInterrupted
            }
      );
    };
    sync();
    return subscribeBackgroundJob(sync);
  }, []);

  const { backgroundJob, backgroundJobs, interruptedJobs } = downloadSnapshots;

  const translationJob = useSyncExternalStore(
    subscribeTranslationJob,
    getTranslationJobSnapshot,
    getTranslationJobSnapshot
  );

  const radarSnapshot = useSyncExternalStore(
    subscribeRadarSnapshot,
    getRadarSnapshot,
    getRadarSnapshot
  );

  const ttsMiniVisible = useSyncExternalStore(
    subscribeGlobalTts,
    getTtsMiniVisibleSnapshot,
    getTtsMiniVisibleSnapshot
  );

  const ttsPlayerExpanded = useSyncExternalStore(
    subscribeGlobalTts,
    getTtsPlayerExpandedSnapshot,
    getTtsPlayerExpandedSnapshot
  );

  const ttsSessionIsHidden = useSyncExternalStore(
    subscribeGlobalTts,
    getTtsSessionHiddenSnapshot,
    getTtsSessionHiddenSnapshot
  );

  // Secret Shelf (Private Library) core state & privacy guards
  const [secretMode, setSecretMode] = useState(false);
  const [secretTab, setSecretTab] = useState<'library' | 'scraper'>('library');
  const [secretEntranceNonce, setSecretEntranceNonce] = useState(0);
  const secretModeRef = useRef(secretMode);
  secretModeRef.current = secretMode;
  const filePickerPendingRef = useRef(false);
  const filePickerSafetyTimerRef = useRef<number | null>(null);
  const filePickerFocusResetTimerRef = useRef<number | null>(null);
  const openBookIsHiddenRef = useRef(false);
  openBookIsHiddenRef.current = Boolean(
    readerData?.book.isHidden || detailBook?.isHidden || editorBook?.isHidden
  );

  const visibleBooks = useMemo(() => books.filter((b) => !b.isHidden), [books]);
  const hiddenBooks = useMemo(() => books.filter((b) => Boolean(b.isHidden)), [books]);
  const hiddenBookIds = useMemo(() => new Set(hiddenBooks.map((b) => b.id)), [hiddenBooks]);
  const hiddenBookIdsRef = useRef<Set<string>>(hiddenBookIds);
  hiddenBookIdsRef.current = hiddenBookIds;

  // Strictly partitioned normal vs secret job streams (zero cross-shelf leakage)
  const normalBackgroundJobs = useMemo(
    () =>
      backgroundJobs.filter(
        (j) => !j.isHidden && !(j.bookId && hiddenBookIds.has(j.bookId))
      ),
    [backgroundJobs, hiddenBookIds]
  );
  const normalBackgroundJob = useMemo(
    () =>
      backgroundJob &&
      !backgroundJob.isHidden &&
      !(backgroundJob.bookId && hiddenBookIds.has(backgroundJob.bookId))
        ? backgroundJob
        : normalBackgroundJobs[0] ?? null,
    [backgroundJob, hiddenBookIds, normalBackgroundJobs]
  );
  const normalInterruptedJobs = useMemo(
    () =>
      interruptedJobs.filter(
        (j) => !j.isHidden && !(j.bookId && hiddenBookIds.has(j.bookId))
      ),
    [hiddenBookIds, interruptedJobs]
  );
  const normalTranslationJob = useMemo(
    () =>
      translationJob &&
      !translationJob.isHidden &&
      !(translationJob.bookId && hiddenBookIds.has(translationJob.bookId))
        ? translationJob
        : null,
    [hiddenBookIds, translationJob]
  );

  const secretBackgroundJobs = useMemo(
    () =>
      backgroundJobs.filter(
        (j) => Boolean(j.isHidden || (j.bookId && hiddenBookIds.has(j.bookId)))
      ),
    [backgroundJobs, hiddenBookIds]
  );
  const secretBackgroundJob = useMemo(
    () =>
      backgroundJob &&
      (backgroundJob.isHidden || (backgroundJob.bookId && hiddenBookIds.has(backgroundJob.bookId)))
        ? backgroundJob
        : secretBackgroundJobs[0] ?? null,
    [backgroundJob, hiddenBookIds, secretBackgroundJobs]
  );
  const secretInterruptedJobs = useMemo(
    () =>
      interruptedJobs.filter(
        (j) => Boolean(j.isHidden || (j.bookId && hiddenBookIds.has(j.bookId)))
      ),
    [hiddenBookIds, interruptedJobs]
  );
  const secretTranslationJob = useMemo(
    () =>
      translationJob &&
      (translationJob.isHidden ||
        (translationJob.bookId && hiddenBookIds.has(translationJob.bookId)))
        ? translationJob
        : null,
    [hiddenBookIds, translationJob]
  );

  const stopNormalBackgroundDownload = useCallback(() => {
    stopBackgroundDownload({ isHidden: false });
  }, []);
  const dismissNormalBackgroundJob = useCallback(() => {
    dismissBackgroundJobBanner({ isHidden: false });
  }, []);
  const stopSecretBackgroundDownload = useCallback(() => {
    stopBackgroundDownload({ isHidden: true });
  }, []);
  const dismissSecretBackgroundJob = useCallback(() => {
    dismissBackgroundJobBanner({ isHidden: true });
  }, []);

  const effectiveTtsMiniVisible = ttsMiniVisible && (secretMode || !ttsSessionIsHidden);
  const effectiveTtsPlayerExpanded = ttsPlayerExpanded && (secretMode || !ttsSessionIsHidden);

  const startupRadarTriggeredRef = useRef(false);
  const [stagedImport, setStagedImport] = useState<{
    staged: StagedImportPackage;
    autoTranslate?: boolean;
    translationStyle?: TranslationStyleId;
    autoDownloadTranslatedEpub?: boolean;
    isHidden?: boolean;
    onCommitted?: (result: ImportedPackageResult) => void;
  } | null>(null);
  const [committingStagedImport, setCommittingStagedImport] = useState(false);
  const [readerDetailUnderlayOpen, setReaderDetailUnderlayOpen] = useState(false);
  const readerUnderlayRef = useRef<HTMLDivElement>(null);
  const readerUnderlayScrimRef = useRef<HTMLDivElement>(null);
  const pendingReaderUnderlayStateRef = useRef<ReaderBackSlideState | null>(null);

  const [detailToReaderSlideOpen, setDetailToReaderSlideOpen] = useState(false);
  const [detailSlidePreviewChapterIdx, setDetailSlidePreviewChapterIdx] = useState<number | null>(
    null
  );
  const detailReaderOverlayRef = useRef<HTMLDivElement>(null);
  const pendingDetailSlideStateRef = useRef<DetailToReaderSlideState | null>(null);
  const detailReaderPrefetchRef = useRef<{
    bookId: string;
    book: Book;
    chaptersList: ChapterMeta[];
    chapterIndex: number;
    chapterTitle: string;
    paragraphs: string[];
  } | null>(null);
  const [detailReaderPreview, setDetailReaderPreview] = useState<{
    bookId: string;
    chapterIndex: number;
    chapterTitle: string;
    totalChapters: number;
    paragraphs: string[];
  } | null>(null);

  const applyReaderUnderlayTransform = useCallback((state: ReaderBackSlideState) => {
    const clamped = Math.max(0, Math.min(1, state.progress));
    if (readerUnderlayRef.current) {
      readerUnderlayRef.current.style.transition = state.transition;
      // 1:1 edge-to-edge phone home-screen slide ("a efekti")
      readerUnderlayRef.current.style.transform = `translate3d(${(clamped - 1) * 100}%, 0, 0)`;
    }
    if (readerUnderlayScrimRef.current) {
      readerUnderlayScrimRef.current.style.transition =
        state.transition === 'none'
          ? 'none'
          : 'opacity 320ms cubic-bezier(0.22, 1, 0.36, 1)';
      readerUnderlayScrimRef.current.style.opacity = String(0.16 * (1 - clamped));
    }
  }, []);

  const handleReaderBackSlideUpdate = useCallback(
    (state: ReaderBackSlideState) => {
      if (state.active) {
        pendingReaderUnderlayStateRef.current = state;
        setReaderDetailUnderlayOpen((prev) => (prev ? prev : true));
        applyReaderUnderlayTransform(state);
      } else {
        pendingReaderUnderlayStateRef.current = null;
        setReaderDetailUnderlayOpen(false);
      }
    },
    [applyReaderUnderlayTransform]
  );

  useEffect(() => {
    if (readerDetailUnderlayOpen && pendingReaderUnderlayStateRef.current) {
      applyReaderUnderlayTransform(pendingReaderUnderlayStateRef.current);
    }
  }, [applyReaderUnderlayTransform, readerDetailUnderlayOpen]);

  const applyDetailReaderOverlayTransform = useCallback((state: DetailToReaderSlideState) => {
    const clamped = Math.max(0, Math.min(1, state.progress));
    if (detailReaderOverlayRef.current) {
      detailReaderOverlayRef.current.style.transition = state.transition;
      detailReaderOverlayRef.current.style.transform = `translate3d(${(1 - clamped) * 100}%, 0, 0)`;
    }
  }, []);

  const handleDetailToReaderSlideUpdate = useCallback(
    (state: DetailToReaderSlideState) => {
      if (state.active) {
        pendingDetailSlideStateRef.current = state;
        if (typeof state.previewChapterIndex === 'number') {
          setDetailSlidePreviewChapterIdx(state.previewChapterIndex);
        } else {
          setDetailSlidePreviewChapterIdx(null);
        }
        setDetailToReaderSlideOpen((prev) => (prev ? prev : true));
        applyDetailReaderOverlayTransform(state);
      } else {
        pendingDetailSlideStateRef.current = null;
        setDetailSlidePreviewChapterIdx(null);
        setDetailToReaderSlideOpen(false);
      }
    },
    [applyDetailReaderOverlayTransform]
  );

  useEffect(() => {
    if (detailToReaderSlideOpen && pendingDetailSlideStateRef.current) {
      applyDetailReaderOverlayTransform(pendingDetailSlideStateRef.current);
    }
  }, [applyDetailReaderOverlayTransform, detailToReaderSlideOpen]);

  // Silently prefetch chapters metadata & current chapter preview while viewing BookDetailScreen
  // so left-swipe / "Okumaya Devam Et" renders real chapter text immediately and hands off with zero flash
  useEffect(() => {
    if (screen === 'library') {
      detailReaderPrefetchRef.current = null;
      setDetailReaderPreview(null);
      return;
    }
    if (screen !== 'detail' || !detailBook) {
      return;
    }
    let cancelled = false;
    const bookSnapshot = detailBook;

    void (async () => {
      try {
        const chaptersList = await FenrirDB.getBookChapterSummaries(bookSnapshot.id);
        if (cancelled || chaptersList.length === 0) return;

        const targetIdx = Math.min(
          chaptersList.length - 1,
          Math.max(0, bookSnapshot.currentChapterIndex || 0)
        );
        const chapterMeta = chaptersList[targetIdx];
        const chapter = await FenrirDB.getChapter(bookSnapshot.id, chapterMeta?.index ?? targetIdx);
        if (cancelled) return;

        const paragraphs = chapter?.content
          ? extractReaderPreviewParagraphs(
              chapter.content,
              Math.max(0, (bookSnapshot.lastParagraphIndex || 0) - 1),
              12
            )
          : [];
        const chapterTitle =
          chapter?.title || chapterMeta?.title || `Bölüm ${targetIdx + 1}`;

        detailReaderPrefetchRef.current = {
          bookId: bookSnapshot.id,
          book: bookSnapshot,
          chaptersList,
          chapterIndex: targetIdx,
          chapterTitle,
          paragraphs
        };
        setDetailReaderPreview({
          bookId: bookSnapshot.id,
          chapterIndex: targetIdx,
          chapterTitle,
          totalChapters: chaptersList.length,
          paragraphs
        });
      } catch {
        // Non-fatal prefetch error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    detailBook,
    detailBook?.currentChapterIndex,
    detailBook?.id,
    detailBook?.lastParagraphIndex,
    detailBook?.totalChapters,
    screen
  ]);

  const [autoTranslateOnImport, setAutoTranslateOnImport] = useState(false);
  const [autoDownloadTranslatedEpubOnImport, setAutoDownloadTranslatedEpubOnImport] =
    useState(false);
  const [importTranslationStyle, setImportTranslationStyle] = useState<TranslationStyleId>(
    DEFAULT_TRANSLATION_STYLE
  );

  const showToast = useCallback((message: string, isError = false) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ message, isError });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3400);
  }, []);

  const loadLibrary = useCallback(async () => {
    try {
      const list = await FenrirDB.getBooksMetadata();
      setBooks(list);
      return list;
    } catch (err) {
      console.error('Kütüphane yüklenemedi:', err);
      showToast('Kütüphane yüklenirken hata oluştu.', true);
      return [] as Book[];
    }
  }, [showToast]);

  useEffect(() => {
    const isOfflineStartup =
      typeof navigator !== 'undefined' && navigator.onLine === false;

    void FenrirDB.requestPersistentStorage().catch(() => false);
    void initializeDownloadQueue().catch(() => {});
    void loadLibrary()
      .then((list) => {
        if (
          !isOfflineStartup &&
          !startupRadarTriggeredRef.current &&
          loadAutoRadarOnStartupEnabled()
        ) {
          startupRadarTriggeredRef.current = true;
          void runUpdateRadarScan({
            books: list.filter((b) => !b.isHidden),
            onBookUpdated: () => {
              void loadLibrary();
            }
          }).catch(() => {});
        }
      })
      .catch(() => {});

    if (!isOfflineStartup) {
      void checkRecapAvailability()
        .then((available) => {
          setRecapServerAvailable(available);
        })
        .catch(() => {});
    }

    const shareResolution = consumeShareTargetFromLocation();
    if (shareResolution.sharedUrl) {
      setScreen('library');
      setMainTab('scraper');
      setSharedTarget({ url: shareResolution.sharedUrl, nonce: Date.now() });
    } else if (shareResolution.rejectedInvalidShare) {
      showToast('Paylaşılan bağlantı geçersiz veya yalnızca http/https adresleri destekleniyor.', true);
    }

    const unsubPinPrompt = subscribeAccessPinPrompt((open) => {
      setAccessPinModalOpen(open);
    });
    const unsubKeyPool = subscribeLocalKeyPool(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void checkRecapAvailability()
        .then((available) => {
          setRecapServerAvailable(available);
        })
        .catch(() => {});
    });
    const unsubProgress = FenrirDB.subscribeReadingProgressChanges((bookId, progress) => {
      if (!progress) return;
      const patchBook = (b: Book): Book => ({
        ...b,
        currentChapterIndex: progress.chapterIndex,
        scrollProgress: progress.scrollPercent,
        lastParagraphIndex: progress.paragraphIndex,
        lastReadTime: Math.max(b.lastReadTime || 0, progress.updatedAt),
        lastReadAt: Math.max(b.lastReadAt || 0, progress.updatedAt)
      });
      setBooks((prev) => prev.map((b) => (b.id === bookId ? patchBook(b) : b)));
      setDetailBook((prev) => (prev && prev.id === bookId ? patchBook(prev) : prev));
    });
    const unsubActivity = FenrirDB.subscribeBookActivityChanges((bookId, lastActivityAt) => {
      const patchActivity = (b: Book): Book => ({
        ...b,
        lastActivityAt: Math.max(b.lastActivityAt || 0, lastActivityAt)
      });
      setBooks((prev) => prev.map((b) => (b.id === bookId ? patchActivity(b) : b)));
      setDetailBook((prev) => (prev && prev.id === bookId ? patchActivity(prev) : prev));
    });
    return () => {
      unsubPinPrompt();
      unsubKeyPool();
      unsubProgress();
      unsubActivity();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, [loadLibrary, showToast]);

  useEffect(() => {
    const PREWAKE_INTERVAL_MS = 10 * 60 * 1000;
    let lastWakePingAt = 0;

    const wakeServerSilently = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      lastWakePingAt = Date.now();
      void fetch('/api/health', { method: 'GET', cache: 'no-store' }).catch(() => {
        // Silent background wake-up: ignore offline/network errors without disturbing the UI
      });
    };

    wakeServerSilently();

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastWakePingAt >= PREWAKE_INTERVAL_MS
      ) {
        wakeServerSilently();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, []);

  const clearFilePickerPending = useCallback(() => {
    filePickerPendingRef.current = false;
    if (filePickerSafetyTimerRef.current !== null) {
      window.clearTimeout(filePickerSafetyTimerRef.current);
      filePickerSafetyTimerRef.current = null;
    }
    if (filePickerFocusResetTimerRef.current !== null) {
      window.clearTimeout(filePickerFocusResetTimerRef.current);
      filePickerFocusResetTimerRef.current = null;
    }
  }, []);

  const beginSecretFilePicker = useCallback(() => {
    clearFilePickerPending();
    filePickerPendingRef.current = true;
    filePickerSafetyTimerRef.current = window.setTimeout(() => {
      filePickerPendingRef.current = false;
      filePickerSafetyTimerRef.current = null;
    }, 90_000);
  }, [clearFilePickerPending]);

  const enterSecretMode = useCallback(() => {
    setSecretMode(true);
    setSecretTab('library');
    setMainTab('library');
    setScreen('library');
  }, []);

  const triggerSecretEntrance = useCallback(() => {
    setSecretEntranceNonce((prev) => prev + 1);
  }, []);

  const exitSecretMode = useCallback(() => {
    clearFilePickerPending();
    clearSecretInspectorDraft();
    GlobalTts.stopAndClearHiddenSession();
    detailReaderPrefetchRef.current = null;
    pendingReaderUnderlayStateRef.current = null;
    pendingDetailSlideStateRef.current = null;
    setDetailReaderPreview(null);
    setReaderDetailUnderlayOpen(false);
    setDetailToReaderSlideOpen(false);
    setDetailSlidePreviewChapterIdx(null);
    setReaderData(null);
    setDetailBook(null);
    setEditorBook(null);
    setStagedImport(null);
    setDeleteTarget(null);
    setStatsModalOpen(false);
    setBackupModalOpen(false);
    setPendingBackupForModal(null);
    setSettingsModalOpen(false);
    setUpdateCheckPrompt(null);
    setScreen('library');
    setMainTab('library');
    setSecretTab('library');
    setSecretMode(false);
  }, [clearFilePickerPending]);

  // Automatic background lock for Secret Shelf & hidden books (never interrupts normal mode / lockscreen TTS)
  useEffect(() => {
    const handleBackgroundAutoLock = () => {
      if (filePickerPendingRef.current) return;
      if (secretModeRef.current || openBookIsHiddenRef.current) {
        exitSecretMode();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleBackgroundAutoLock();
      }
    };

    const handleWindowFocus = () => {
      if (!filePickerPendingRef.current) return;
      if (filePickerFocusResetTimerRef.current !== null) {
        window.clearTimeout(filePickerFocusResetTimerRef.current);
      }
      filePickerFocusResetTimerRef.current = window.setTimeout(() => {
        filePickerPendingRef.current = false;
        filePickerFocusResetTimerRef.current = null;
        if (filePickerSafetyTimerRef.current !== null) {
          window.clearTimeout(filePickerSafetyTimerRef.current);
          filePickerSafetyTimerRef.current = null;
        }
      }, 800);
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handleBackgroundAutoLock);
      window.addEventListener('focus', handleWindowFocus);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handleBackgroundAutoLock);
        window.removeEventListener('focus', handleWindowFocus);
      }
      clearFilePickerPending();
    };
  }, [clearFilePickerPending, exitSecretMode]);

  useEffect(() => {
    GlobalTts.setUiHooks({
      onShowToast: (message, isError) => {
        if (!secretModeRef.current && getGlobalTtsSnapshot().session?.isHidden) {
          return;
        }
        showToast(message, isError);
      },
      onChapterReadUpdated: (bookId, nextRead) => {
        setBooks((prev) =>
          prev.map((b) => (b.id === bookId ? { ...b, readChapters: nextRead } : b))
        );
        setDetailBook((prev) =>
          prev && prev.id === bookId ? { ...prev, readChapters: nextRead } : prev
        );
        setReaderData((prev) =>
          prev && prev.book.id === bookId
            ? { ...prev, book: { ...prev.book, readChapters: nextRead } }
            : prev
        );
      },
      onBookProgressUpdated: (bookId) => {
        void FenrirDB.getBook(bookId).then((fresh) => {
          if (!fresh) return;
          setBooks((prev) => prev.map((b) => (b.id === bookId ? fresh : b)));
          setDetailBook((prev) => (prev && prev.id === bookId ? fresh : prev));
        });
      }
    });
  }, [showToast]);

  useEffect(() => {
    const unsubChapters = subscribeBackgroundChapters((event) => {
      if (event.created) {
        void loadLibrary();
      }

      void Promise.all([
        FenrirDB.getBook(event.bookId),
        event.reordered ? FenrirDB.getBookChapterSummaries(event.bookId) : Promise.resolve(null)
      ]).then(([freshBook, freshChaptersList]) => {
        if (!freshBook) return;
        setBooks((prev) =>
          prev.some((b) => b.id === event.bookId)
            ? prev.map((b) => (b.id === event.bookId ? freshBook : b))
            : [freshBook, ...prev]
        );
        setDetailBook((prev) => (prev && prev.id === event.bookId ? freshBook : prev));

        if (event.reordered && freshChaptersList) {
          setReaderData((prev) => {
            if (!prev || prev.book.id !== event.bookId) return prev;
            return {
              ...prev,
              book: freshBook,
              chaptersList: freshChaptersList
            };
          });
        }
      });

      if (!event.reordered) {
        setReaderData((prev) => {
          if (!prev || prev.book.id !== event.bookId) return prev;
          const existingIndices = new Set(prev.chaptersList.map((c) => c.index));
          const newMetas = event.addedMetas.filter((m) => !existingIndices.has(m.index));
          if (newMetas.length === 0 && prev.book.totalChapters === event.totalChapters) {
            return prev;
          }
          const mergedList = [...prev.chaptersList, ...newMetas].sort((a, b) => a.index - b.index);
          return {
            ...prev,
            book: { ...prev.book, totalChapters: Math.max(prev.book.totalChapters || 0, event.totalChapters) },
            chaptersList: mergedList
          };
        });
      }
    });

    const unsubCompletion = subscribeBackgroundCompletion((job) => {
      void loadLibrary();
      if (job.bookId) {
        void FenrirDB.getBook(job.bookId).then((freshBook) => {
          if (!freshBook) return;
          setDetailBook((prev) => (prev && prev.id === freshBook.id ? freshBook : prev));
        });
      }
      const isHiddenJob = Boolean(
        job.isHidden || (job.bookId && hiddenBookIdsRef.current.has(job.bookId))
      );
      const notifyCompletion = (message: string, isError = false) => {
        if (secretModeRef.current || !isHiddenJob) {
          showToast(message, isError);
        }
      };

      if (job.status === 'error') {
        notifyCompletion(job.errorMessage || 'İndirme sırasında hata oluştu.', true);
      } else if (job.status === 'paused') {
        notifyCompletion(
          job.errorMessage ||
            (job.blockedByCloudflare
              ? 'Cloudflare (403/503) koruması algılandı. İndirme duraklatıldı; Tarayıcı Yer İmi (Bookmarklet) ile devam edebilirsiniz.'
              : `"${job.bookTitle}" indirmesi duraklatıldı.`),
          true
        );
      } else if (job.status === 'stopped') {
        if (job.savedCount > 0) {
          notifyCompletion(
            `İndirme durduruldu. ${job.savedCount} bölüm "${job.bookTitle}" kitabında korundu.`
          );
        } else {
          notifyCompletion('İndirme iptal edildi.');
        }
      } else if (job.status === 'completed') {
        if (job.failedCount > 0) {
          notifyCompletion(
            job.savedCount > 0
              ? `"${job.bookTitle}" için ${job.savedCount} bölüm indirildi; ${job.failedCount} bölüm indirilemedi, tekrar dene.`
              : `"${job.bookTitle}" için ${job.failedCount} bölüm indirilemedi, tekrar dene.`,
            true
          );
        } else {
          notifyCompletion(
            job.mode === 'append'
              ? `"${job.bookTitle}" için ${job.savedCount} eksik/yeni bölüm sırasıyla eklendi.`
              : job.mode === 'retry'
              ? `"${job.bookTitle}" için ${job.savedCount} eksik bölüm onarıldı.`
              : `"${job.bookTitle}" (${job.savedCount} bölüm) indirme tamamlandı.`
          );
        }
        if (job.mode === 'new' && job.autoTranslate && job.bookId && job.savedCount > 0) {
          const outcome = startBookTranslation(job.bookId, job.translationStyle, {
            autoDownloadTranslatedEpub: job.autoDownloadTranslatedEpub
          });
          if (outcome === 'started') {
            notifyCompletion(`"${job.bookTitle}" için otomatik Türkçe çeviri başlatıldı.`);
          } else if (outcome === 'queued') {
            notifyCompletion(`"${job.bookTitle}" Türkçe çeviri sırasına eklendi.`);
          }
        } else if (job.mode === 'append' && job.bookId && job.savedCount > 0) {
          const bookId = job.bookId;
          void FenrirDB.getBook(bookId).then((freshBook) => {
            if (!freshBook) return;
            const shouldAutoTranslate =
              Boolean(freshBook.autoTranslateNewChapters) ||
              Boolean(freshBook.metadataTranslated) ||
              freshBook.translationState?.status === 'translating' ||
              freshBook.translationState?.status === 'completed';
            if (!shouldAutoTranslate) return;

            const outcome = startBookTranslation(bookId, freshBook.translationStyle);
            if (secretModeRef.current || !freshBook.isHidden) {
              if (outcome === 'started') {
                showToast(
                  `"${freshBook.title}" için eklenen yeni bölümler otomatik Türkçeye çevriliyor.`
                );
              } else if (outcome === 'queued') {
                showToast(`"${freshBook.title}" yeni bölümleri çeviri sırasına eklendi.`);
              }
            }
          });
        }
      }
    });

    const unsubTranslated = subscribeBookTranslated((event) => {
      const isHiddenTranslated = Boolean(
        event.isHidden || hiddenBookIdsRef.current.has(event.bookId)
      );
      if (secretModeRef.current || !isHiddenTranslated) {
        if (event.epubDownloadedFilename) {
          showToast(`"${event.epubDownloadedFilename}" Türkçe EPUB cihazınıza indirildi.`);
        } else if (event.epubBlockedReason) {
          showToast(event.epubBlockedReason, true);
        }
      }
      void Promise.all([
        FenrirDB.getBook(event.bookId),
        FenrirDB.getBookChapterSummaries(event.bookId)
      ]).then(([freshBook, freshChapters]) => {
        if (!freshBook) return;
        if (freshBook.translationState?.status === 'completed') {
          void loadLibrary();
        } else {
          setBooks((prev) =>
            prev.some((b) => b.id === event.bookId)
              ? prev.map((b) => (b.id === event.bookId ? freshBook : b))
              : prev
          );
        }
        setDetailBook((prev) => (prev && prev.id === event.bookId ? freshBook : prev));
        setReaderData((prev) =>
          prev && prev.book.id === event.bookId
            ? {
                ...prev,
                book: freshBook,
                chaptersList: freshChapters.length > 0 ? freshChapters : prev.chaptersList
              }
            : prev
        );
      });
    });

    return () => {
      unsubChapters();
      unsubCompletion();
      unsubTranslated();
    };
  }, [loadLibrary, showToast]);

  useEffect(() => {
    document.documentElement.style.setProperty('--reader-font-size', `${fontSize}px`);
  }, [fontSize]);

  const handleChangeFontSize = useCallback((delta: number) => {
    setFontSize((prev) => {
      const next = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, prev + delta));
      try {
        localStorage.setItem(FONT_SIZE_KEY, String(next));
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  const handleImportFiles = useCallback(
    async (fileList: FileList | File[]) => {
      clearFilePickerPending();
      const files = Array.from(fileList || []);
      if (files.length === 0) return;

      const isSecretImport = secretModeRef.current;
      let addedCount = 0;
      const importedBookIds: string[] = [];
      const importWarnings: string[] = [];
      let lastError: string | null = null;

      // Route single .json bookmarklet/package files through the Quick Confirmation Modal
      // so the user can append to an existing book or edit the book title before saving.
      if (files.length === 1 && files[0].name.toLowerCase().endsWith('.json')) {
        setLoadingMessage(`Paket hazırlanıyor: ${files[0].name}`);
        try {
          const staged = await parseFileToStagedImport(files[0]);
          setStagedImport({
            staged,
            autoTranslate: autoTranslateOnImport,
            translationStyle: importTranslationStyle,
            autoDownloadTranslatedEpub: autoDownloadTranslatedEpubOnImport,
            isHidden: isSecretImport
          });
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Paket dosyası okunamadı.', true);
        } finally {
          setLoadingMessage(null);
        }
        return;
      }

      // Route single .zip (.oblivion-book.zip / .oblivion.zip) backups:
      // - New single-book backup -> import directly with all notes, progress & glossary
      // - Conflicting book or multi-book backup -> open LibraryBackupModal for Keep/Update decision
      if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) {
        setLoadingMessage(`Yedek inceleniyor: ${files[0].name}`);
        try {
          const scopeBooks = isSecretImport ? hiddenBooks : visibleBooks;
          const inspected = await inspectBackupFile(files[0], scopeBooks, (label) => {
            setLoadingMessage(label);
          });
          if (isSecretImport) {
            if (
              inspected.kind === 'oblivion-zip' &&
              inspected.isSingleBookZip &&
              inspected.zipBackup &&
              inspected.zipBackup.booksMeta.length > 0
            ) {
              const singleMeta = inspected.zipBackup.booksMeta[0];
              singleMeta.book.isHidden = true;
              await applyBackupRestoreFromFile(inspected, hiddenBooks, 'update', (prog) => {
                setLoadingMessage(prog.label);
              });
              await loadLibrary();
              showToast(
                `"${singleMeta.book.title || 'Kitap'}" (tüm notlar, ilerleme ve sözlüğüyle) Özel Rafa aktarıldı.`
              );
            } else {
              showToast(
                'Tam kütüphane yedekleri normal kütüphanedeki Yedekle / Geri Yükle bölümünden aktarılır.',
                true
              );
            }
          } else if (
            inspected.kind === 'oblivion-zip' &&
            inspected.isSingleBookZip &&
            inspected.totalBooks > 0 &&
            inspected.conflictBookCount === 0
          ) {
            await applyBackupRestoreFromFile(inspected, visibleBooks, 'skip', (prog) => {
              setLoadingMessage(prog.label);
            });
            await loadLibrary();
            showToast(
              `"${inspected.singleBookTitle || 'Kitap'}" (tüm notlar, ilerleme ve sözlüğüyle) kütüphaneye aktarıldı.`
            );
          } else {
            setPendingBackupForModal(inspected);
            setBackupModalOpen(true);
          }
        } catch (err) {
          showToast(
            err instanceof Error
              ? err.message
              : 'Bu ZIP dosyası geçerli bir OBLIVION yedeği değil. EPUB kitapları için .epub uzantılı dosya seçin.',
            true
          );
        } finally {
          setLoadingMessage(null);
        }
        return;
      }

      setLoadingMessage(files.length > 1 ? `${files.length} kitap işleniyor...` : 'Kitap hazırlanıyor...');
      let deferredBackupModal: InspectedBackupFile | null = null;

      try {
        for (const file of files) {
          const ext = file.name.split('.').pop()?.toLowerCase() || '';
          try {
            if (ext === 'zip') {
              setLoadingMessage(`Yedek inceleniyor: ${file.name}`);
              const scopeBooks = isSecretImport ? hiddenBooks : visibleBooks;
              const inspected = await inspectBackupFile(file, scopeBooks, (label) => {
                setLoadingMessage(label);
              });
              if (isSecretImport) {
                if (
                  inspected.kind === 'oblivion-zip' &&
                  inspected.isSingleBookZip &&
                  inspected.zipBackup &&
                  inspected.zipBackup.booksMeta.length > 0
                ) {
                  inspected.zipBackup.booksMeta[0].book.isHidden = true;
                  await applyBackupRestoreFromFile(inspected, hiddenBooks, 'update', (prog) => {
                    setLoadingMessage(prog.label);
                  });
                  addedCount++;
                } else {
                  lastError =
                    'Tam kütüphane yedekleri normal kütüphanedeki Yedekle / Geri Yükle bölümünden aktarılır.';
                }
              } else if (
                inspected.kind === 'oblivion-zip' &&
                inspected.isSingleBookZip &&
                inspected.totalBooks > 0 &&
                inspected.conflictBookCount === 0
              ) {
                await applyBackupRestoreFromFile(inspected, visibleBooks, 'skip', (prog) => {
                  setLoadingMessage(prog.label);
                });
                addedCount++;
              } else {
                deferredBackupModal = inspected;
              }
              continue;
            }

            let parsed: ParsedBookResult;
            if (ext === 'epub') {
              setLoadingMessage(`EPUB ayrıştırılıyor: ${file.name}`);
              parsed = await parseEpubFile(file);
            } else if (ext === 'txt') {
              setLoadingMessage(`Metin hazırlanıyor: ${file.name}`);
              parsed = await parseTxtFile(file);
            } else if (ext === 'json') {
              setLoadingMessage(`Paket içe aktarılıyor: ${file.name}`);
              parsed = await parseBookmarkletJsonPackage(file);
            } else {
              throw new Error(`Desteklenmeyen dosya biçimi: .${ext}`);
            }

            if (isSecretImport) {
              parsed.book.isHidden = true;
            }
            if (autoTranslateOnImport) {
              parsed.book.translationStyle = importTranslationStyle;
              parsed.book.autoDownloadTranslatedEpub = autoDownloadTranslatedEpubOnImport;
            }
            if (Array.isArray(parsed.warnings) && parsed.warnings.length > 0) {
              for (const warning of parsed.warnings) {
                importWarnings.push(warning);
              }
            }
            const savedId = await FenrirDB.saveBook(parsed.book, parsed.chapters, {
              coverBlob: parsed.coverBlob,
              embeddedImages: parsed.embeddedImages
            });
            importedBookIds.push(savedId);
            addedCount++;
          } catch (err) {
            console.error(`Dosya içe aktarılamadı (${file.name}):`, err);
            lastError = err instanceof Error ? err.message : 'Dosya okunamadı.';
          }
        }
      } finally {
        setLoadingMessage(null);
      }

      await loadLibrary();

      if (deferredBackupModal) {
        setPendingBackupForModal(deferredBackupModal);
        setBackupModalOpen(true);
      }

      if (addedCount > 0 && !lastError) {
        if (importWarnings.length > 0) {
          showToast(importWarnings[0], true);
        } else {
          showToast(
            isSecretImport
              ? addedCount === 1
                ? 'Kitap Özel Rafa eklendi.'
                : `${addedCount} kitap Özel Rafa eklendi.`
              : addedCount === 1
              ? 'Kitap kütüphaneye eklendi.'
              : `${addedCount} kitap kütüphaneye eklendi.`
          );
        }
      } else if (addedCount > 0 && lastError) {
        showToast(`${addedCount} kitap eklendi, bir dosyada hata: ${lastError}`, true);
      } else if (lastError) {
        showToast(lastError, true);
      }

      if (autoTranslateOnImport && importedBookIds.length > 0) {
        for (const id of importedBookIds) {
          startBookTranslation(id, importTranslationStyle, {
            autoDownloadTranslatedEpub: autoDownloadTranslatedEpubOnImport
          });
        }
        showToast('Otomatik Türkçe çeviri başlatıldı.');
      }
    },
    [
      autoDownloadTranslatedEpubOnImport,
      autoTranslateOnImport,
      clearFilePickerPending,
      hiddenBooks,
      importTranslationStyle,
      loadLibrary,
      showToast,
      visibleBooks
    ]
  );

  const isBmImportRef = useRef(false);
  const autoTranslateOnImportRef = useRef(autoTranslateOnImport);
  autoTranslateOnImportRef.current = autoTranslateOnImport;
  const importTranslationStyleRef = useRef(importTranslationStyle);
  importTranslationStyleRef.current = importTranslationStyle;
  const autoDownloadTranslatedEpubOnImportRef = useRef(autoDownloadTranslatedEpubOnImport);
  autoDownloadTranslatedEpubOnImportRef.current = autoDownloadTranslatedEpubOnImport;

  // Bookmarklet safe postMessage bridge (?bm_import=1) — zero URL length truncation
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const currentUrl = new URL(window.location.href);
      if (currentUrl.searchParams.get('bm_import') === '1') {
        isBmImportRef.current = true;
        currentUrl.searchParams.delete('bm_import');
        const cleanUrl = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}` || '/';
        window.history.replaceState(window.history.state, '', cleanUrl);
      }
    } catch {
      // Ignore URL parse error
    }

    const handleBookmarkletMessage = (event: MessageEvent) => {
      if (!isBmImportRef.current || !window.opener || event.source !== window.opener) return;
      if (!event.data || typeof event.data !== 'object') return;
      const msg = event.data as { type?: unknown; payload?: unknown };
      if (msg.type !== 'OBLIVION_BM_PAYLOAD') return;

      try {
        const staged = parseBookmarkletPayloadObject(msg.payload, 'Web Romanı', 'bookmarklet');
        if (event.source && typeof (event.source as Window).postMessage === 'function') {
          try {
            (event.source as Window).postMessage(
              { type: 'OBLIVION_BM_ACK' },
              event.origin && event.origin !== 'null' ? event.origin : '*'
            );
          } catch {
            // Ignore cross-origin ack errors
          }
        }
        setScreen('library');
        setStagedImport({
          staged,
          autoTranslate: autoTranslateOnImportRef.current,
          translationStyle: importTranslationStyleRef.current,
          autoDownloadTranslatedEpub: autoDownloadTranslatedEpubOnImportRef.current,
          isHidden: secretModeRef.current
        });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Yer iminden gelen bölüm verisi okunamadı.',
          true
        );
      }
    };

    window.addEventListener('message', handleBookmarkletMessage);

    if (isBmImportRef.current && window.opener) {
      const pingOpener = () => {
        try {
          (window.opener as Window).postMessage({ type: 'OBLIVION_BM_READY' }, '*');
        } catch {
          // Ignore opener postMessage error
        }
      };
      pingOpener();
      const t1 = window.setTimeout(pingOpener, 400);
      const t2 = window.setTimeout(pingOpener, 1200);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
        window.removeEventListener('message', handleBookmarkletMessage);
      };
    }

    return () => {
      window.removeEventListener('message', handleBookmarkletMessage);
    };
  }, [showToast]);

  const handleStageImportPackage = useCallback(
    (
      staged: StagedImportPackage,
      options?: {
        autoTranslate?: boolean;
        translationStyle?: TranslationStyleId;
        autoDownloadTranslatedEpub?: boolean;
        isHidden?: boolean;
        onCommitted?: (result: ImportedPackageResult) => void;
      }
    ) => {
      setStagedImport({
        staged,
        autoTranslate: options?.autoTranslate,
        translationStyle: options?.translationStyle,
        autoDownloadTranslatedEpub: options?.autoDownloadTranslatedEpub,
        isHidden: options?.isHidden ?? secretModeRef.current,
        onCommitted: options?.onCommitted
      });
    },
    []
  );

  const handleConfirmStagedImport = useCallback(
    async (decision: {
      targetBookId: string | null;
      bookTitle: string;
      singleChapterTitle?: string;
      renameExistingBook: boolean;
    }) => {
      if (!stagedImport || committingStagedImport) return;
      setCommittingStagedImport(true);
      try {
        const result = await commitStagedImportToLibrary({
          staged: stagedImport.staged,
          targetBookId: decision.targetBookId,
          bookTitle: decision.bookTitle,
          singleChapterTitle: decision.singleChapterTitle,
          renameExistingBook: decision.renameExistingBook,
          isHidden: Boolean(stagedImport.isHidden || secretModeRef.current)
        });

        await loadLibrary();
        if (detailBook?.id === result.bookId) {
          const refreshed = await FenrirDB.getBook(result.bookId);
          if (refreshed) setDetailBook(refreshed);
        }

        stagedImport.onCommitted?.({
          bookId: result.bookId,
          title: result.title,
          chapterCount: result.isNewBook ? result.addedCount : result.addedCount + result.updatedCount
        });

        if (result.isNewBook) {
          showToast(
            Boolean(stagedImport.isHidden || secretModeRef.current)
              ? `"${result.title}" (${result.addedCount} bölüm) Özel Rafa eklendi.`
              : `"${result.title}" (${result.addedCount} bölüm) kütüphaneye eklendi.`
          );
        } else {
          const msgParts: string[] = [];
          if (result.addedCount > 0) msgParts.push(`${result.addedCount} yeni bölüm eklendi`);
          if (result.updatedCount > 0) msgParts.push(`${result.updatedCount} boş bölüm güncellendi`);
          if (result.skippedCount > 0) msgParts.push(`${result.skippedCount} mükerrer atlandı`);
          showToast(
            msgParts.length > 0
              ? `"${result.title}": ${msgParts.join(', ')}.`
              : `"${result.title}" kitabında tüm bölümler zaten mevcut.`
          );
        }

        if (stagedImport.autoTranslate && (result.addedCount > 0 || result.updatedCount > 0)) {
          startBookTranslation(
            result.bookId,
            stagedImport.translationStyle || importTranslationStyle,
            {
              autoDownloadTranslatedEpub: Boolean(stagedImport.autoDownloadTranslatedEpub)
            }
          );
        }

        setStagedImport(null);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Bölümler kaydedilirken hata oluştu.',
          true
        );
      } finally {
        setCommittingStagedImport(false);
      }
    },
    [
      committingStagedImport,
      detailBook?.id,
      importTranslationStyle,
      loadLibrary,
      showToast,
      stagedImport
    ]
  );

  const handleLoadSample = useCallback(async () => {
    setLoadingMessage('Örnek novel hazırlanıyor...');
    try {
      const sample = createSampleNovel();
      await FenrirDB.saveBook(sample.book, sample.chapters);
      await loadLibrary();
      showToast('Örnek novel kütüphaneye eklendi.');
    } catch {
      showToast('Örnek novel yüklenemedi.', true);
    } finally {
      setLoadingMessage(null);
    }
  }, [loadLibrary, showToast]);

  const handleSelectBook = useCallback(
    async (bookId: string) => {
      try {
        const book = await FenrirDB.getBook(bookId);
        if (!book) {
          showToast('Kitap bulunamadı.', true);
          return;
        }
        setDetailBook(book);
        setScreen('detail');
        window.scrollTo({ top: 0, behavior: 'instant' });
      } catch {
        showToast('Kitap detayları yüklenemedi.', true);
      }
    },
    [showToast]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.id;
    setDeleteTarget(null);
    cancelDownloadIfBookMatches(targetId);
    cancelTranslationIfBookMatches(targetId);
    GlobalTts.stopIfBookMatches(targetId);
    try {
      await FenrirDB.deleteBook(targetId);
      deleteBookGlossary(targetId);
      clearBookRecapCaches(targetId);
      void clearBookPendingUpdates(targetId).catch(() => {});
      void removeCachedBookAudio(targetId).catch(() => {});

      if (detailReaderPrefetchRef.current?.bookId === targetId) {
        detailReaderPrefetchRef.current = null;
      }
      setDetailReaderPreview((prev) => (prev && prev.bookId === targetId ? null : prev));

      if (detailBook?.id === targetId) {
        setDetailBook(null);
        setScreen('library');
      }
      if (readerData?.book.id === targetId) {
        setReaderData(null);
        setScreen('library');
      }
      if (editorBook?.id === targetId) {
        setEditorBook(null);
        setScreen('library');
      }
      showToast('Kitap silindi.');
      await loadLibrary();
    } catch {
      showToast('Kitap silinemedi.', true);
    }
  }, [deleteTarget, detailBook?.id, editorBook?.id, loadLibrary, readerData?.book.id, showToast]);

  const handleChangeShelfStatus = useCallback(
    async (bookId: string, shelfStatus: ReadingShelfStatus) => {
      try {
        const updated = await FenrirDB.updateBookPartial(bookId, { shelfStatus });
        if (updated) {
          setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));
          setDetailBook((prev) => (prev && prev.id === bookId ? updated : prev));
        }
      } catch {
        showToast('Raf durumu güncellenemedi.', true);
      }
    },
    [showToast]
  );

  const handleStartTranslation = useCallback(
    (
      bookId: string,
      styleOverride?: TranslationStyleId,
      options?: StartTranslationOptions
    ) => {
      const outcome = startBookTranslation(bookId, styleOverride, options);
      if (outcome === 'started') {
        showToast(
          options?.scope === 'next10'
            ? 'Sıradaki +10 bölüm Türkçeye çevrilmeye başlandı.'
            : 'Kitap Türkçeye çevrilmeye başlandı.'
        );
      } else if (outcome === 'queued') {
        showToast('Kitap çeviri sırasına eklendi.');
      }
    },
    [showToast]
  );

  const handleResumeTranslation = useCallback(
    (bookId: string, options?: StartTranslationOptions) => {
      resumeBookTranslation(bookId, options);
      showToast('Çeviri kaldığı bölümden devam ediyor.');
    },
    [showToast]
  );

  const handleUpdateBookDetails = useCallback(
    async (updates: {
      title?: string;
      coverImage?: string | null;
      coverBlob?: Blob | null;
      rating?: number;
      notes?: string;
      sourceUrl?: string | null;
      shelfStatus?: ReadingShelfStatus;
      translationStyle?: TranslationStyleId;
      autoDownloadTranslatedEpub?: boolean;
      isHidden?: boolean;
    }) => {
      if (!detailBook) return;
      try {
        const updated = await FenrirDB.updateBookPartial(detailBook.id, updates);
        if (updated) {
          setDetailBook(updated);
          setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
          if (updates.coverImage !== undefined || updates.coverBlob !== undefined) {
            showToast('Kapak fotoğrafı güncellendi.');
          } else if (updates.sourceUrl !== undefined) {
            showToast(
              updates.sourceUrl ? 'Kaynak bağlantısı kaydedildi.' : 'Kaynak bağlantısı temizlendi.'
            );
          }
        }
      } catch {
        showToast('Değişiklikler kaydedilemedi.', true);
      }
    },
    [detailBook, showToast]
  );

  const executeAppendChapters = useCallback(
    async (
      bookId: string,
      chaptersToAppend: Array<{
        title: string;
        content: string;
        sourceUrl?: string | null;
        chapterNumber?: number | null;
      }>,
      embeddedImages?: Array<{ id: string; blob: Blob; mimeType: string }>,
      lastScrapedChapterUrl?: string | null,
      bookSourceUrl?: string | null
    ) => {
      if (chaptersToAppend.length === 0) {
        showToast('Eklenecek yeni bölüm bulunamadı.');
        return;
      }
      setLoadingMessage('Bölümler sırayla birleştiriliyor...');
      try {
        const res = await smartMergeChaptersIntoBook({
          bookId,
          incomingChapters: chaptersToAppend,
          embeddedImages,
          lastScrapedChapterUrl,
          bookSourceUrl
        });
        setDetailBook((prev) => (prev && prev.id === bookId ? res.book : prev));
        void loadLibrary();

        const msgParts: string[] = [];
        if (res.addedCount > 0) msgParts.push(`${res.addedCount} yeni bölüm eklendi`);
        if (res.updatedCount > 0) msgParts.push(`${res.updatedCount} boş bölüm güncellendi`);
        if (res.skippedCount > 0) msgParts.push(`${res.skippedCount} mükerrer atlandı`);
        showToast(
          msgParts.length > 0
            ? `${msgParts.join(', ')}.`
            : 'Tüm bölümler zaten kitapta mevcut.'
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Bölümler eklenemedi.', true);
      } finally {
        setLoadingMessage(null);
      }
    },
    [loadLibrary, showToast]
  );

  const handleAppendFile = useCallback(
    async (file: File) => {
      if (!detailBook) return;
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      setLoadingMessage('Yeni bölümler ayrıştırılıyor...');
      try {
        let incomingChapters: Array<{
          title: string;
          content: string;
          sourceUrl?: string | null;
          chapterNumber?: number | null;
        }> = [];
        let embeddedImages: Array<{ id: string; blob: Blob; mimeType: string }> | undefined;
        let lastScrapedChapterUrl: string | null = null;
        let bookSourceUrl: string | null = null;

        if (ext === 'epub') {
          const parsed = await parseEpubFile(file);
          incomingChapters = parsed.chapters;
          embeddedImages = parsed.embeddedImages;
          lastScrapedChapterUrl = parsed.book.lastScrapedChapterUrl || null;
          bookSourceUrl = parsed.book.sourceUrl || null;
        } else if (ext === 'txt') {
          const parsed = await parseTxtFile(file);
          incomingChapters = parsed.chapters;
          lastScrapedChapterUrl = parsed.book.lastScrapedChapterUrl || null;
          bookSourceUrl = parsed.book.sourceUrl || null;
        } else if (ext === 'json' || file.type === 'application/json') {
          const staged = await parseFileToStagedImport(file);
          incomingChapters = staged.chapters.map((ch) => ({
            title: ch.title,
            content: ch.content,
            sourceUrl: ch.sourceUrl || null,
            chapterNumber: ch.chapterNumber
          }));
          lastScrapedChapterUrl = staged.lastScrapedChapterUrl || null;
          bookSourceUrl = staged.sourceUrl || null;
        } else {
          throw new Error(
            `Desteklenmeyen dosya biçimi: .${ext || '?'} (.epub, .txt veya .json seçin)`
          );
        }

        if (!incomingChapters || incomingChapters.length === 0) {
          throw new Error('Dosyada eklenecek bölüm bulunamadı.');
        }

        await executeAppendChapters(
          detailBook.id,
          incomingChapters,
          embeddedImages,
          lastScrapedChapterUrl,
          bookSourceUrl
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Bölümler eklenemedi.', true);
      } finally {
        setLoadingMessage(null);
      }
    },
    [detailBook, executeAppendChapters, showToast]
  );

  const handleCheckForNewChapters = useCallback(async () => {
    if (!detailBook?.sourceUrl || checkingUpdates) return;
    setCheckingUpdates(true);
    try {
      await clearStaleDownloadJobsForBook(detailBook.id).catch(() => {});
      const [inspectData, audit] = await Promise.all([
        inspectNovelUrl(detailBook.sourceUrl),
        FenrirDB.getBookChapterAuditList(detailBook.id)
      ]);
      const detection = detectMissingChaptersAgainstToc(inspectData, audit.chapters, {
        emptyChapterIndices: audit.emptyIndices
      });

      await FenrirDB.updateBookPartial(detailBook.id, {
        pendingNewCount: detection.newLinks.length,
        lastUpdateCheckAt: Date.now()
      });
      setDetailBook((prev) =>
        prev && prev.id === detailBook.id
          ? { ...prev, pendingNewCount: detection.newLinks.length }
          : prev
      );
      void loadLibrary();

      if (detection.newLinks.length === 0) {
        showToast('Kitap güncel. Kaynakta eksik veya yeni bölüm bulunamadı.');
        return;
      }

      setUpdateCheckPrompt({
        book: detailBook,
        newLinks: detection.newLinks,
        tocLinks: detection.candidateLinks,
        missingMiddleCount: detection.missingMiddleCount,
        newTailCount: detection.newTailCount,
        emptyCount: detection.emptyCount,
        usedRelay: Boolean(inspectData.usedRelay)
      });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Eksik ve yeni bölümler kontrol edilemedi.',
        true
      );
    } finally {
      setCheckingUpdates(false);
    }
  }, [checkingUpdates, detailBook, loadLibrary, showToast]);

  const handleConfirmDownloadNewChapters = useCallback(() => {
    if (!updateCheckPrompt) return;
    const { book, newLinks, tocLinks, usedRelay } = updateCheckPrompt;
    setUpdateCheckPrompt(null);

    showToast(
      `${newLinks.length} eksik/yeni bölüm arka planda sırasıyla indirilmeye başlandı.`
    );

    void startBackgroundAppendDownload({
      book,
      newLinks,
      tocLinks,
      initialUsedRelay: usedRelay
    }).catch((err) => {
      showToast(
        err instanceof Error ? err.message : 'Bölüm indirmesi başlatılamadı.',
        true
      );
    });
  }, [showToast, updateCheckPrompt]);

  const handleCheckAllUpdates = useCallback(async () => {
    if (radarSnapshot.running) return;
    const summary = await runUpdateRadarScan({
      books: visibleBooks,
      onBookUpdated: () => {
        void loadLibrary();
      }
    });
    await loadLibrary();

    if (summary.eligibleCount === 0) {
      showToast('Web kaynak adresi kayıtlı aktif seri bulunamadı.');
    } else if (summary.totalNewChapters > 0) {
      showToast(
        `${summary.updatedBooksCount} kitap için toplam ${summary.totalNewChapters} eksik/yeni bölüm bulundu!`
      );
    } else if (summary.failedCount > 0 && summary.scannedCount === 0) {
      showToast('Kaynak sitelere şu an erişilemedi.', true);
    } else {
      showToast('Tüm aktif seriler güncel.');
    }
  }, [loadLibrary, radarSnapshot.running, showToast, visibleBooks]);

  const handleDownloadBookUpdates = useCallback(
    async (targetBook: Book) => {
      if (!targetBook.sourceUrl) {
        showToast('Bu kitap için kayıtlı web kaynak adresi yok.', true);
        return;
      }

      setCheckingUpdates(true);
      try {
        await clearStaleDownloadJobsForBook(targetBook.id).catch(() => {});
        const { newLinks, tocLinks, usedRelay } = await resolveNewChaptersForBook(targetBook);
        if (newLinks.length === 0) {
          await clearBookPendingUpdates(targetBook.id);
          await loadLibrary();
          setDetailBook((prev) =>
            prev && prev.id === targetBook.id ? { ...prev, pendingNewCount: 0 } : prev
          );
          showToast('Bu seri zaten güncel, eksik veya yeni bölüm bulunamadı.');
          return;
        }

        showToast(
          `"${targetBook.title}" için ${newLinks.length} eksik/yeni bölüm sırasıyla indiriliyor.`
        );

        void startBackgroundAppendDownload({
          book: targetBook,
          newLinks,
          tocLinks,
          initialUsedRelay: usedRelay
        }).catch((err) => {
          showToast(
            err instanceof Error ? err.message : 'Bölüm indirmesi başlatılamadı.',
            true
          );
        });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Eksik/yeni bölümler indirilemedi.',
          true
        );
      } finally {
        setCheckingUpdates(false);
      }
    },
    [loadLibrary, showToast]
  );

  const handleResumeInterruptedJob = useCallback(
    (jobId: string) => {
      void resumeInterruptedDownloadJob(jobId)
        .then(() => {
          showToast('Yarım kalan indirme kaldığı yerden sürdürülüyor.');
        })
        .catch((err) => {
          showToast(
            err instanceof Error ? err.message : 'İndirme devam ettirilemedi.',
            true
          );
        });
    },
    [showToast]
  );

  const handleDismissInterruptedJob = useCallback((jobId: string) => {
    void dismissInterruptedDownloadJob(jobId);
  }, []);

  const handleRetryMissingChapters = useCallback(
    async (bookId: string) => {
      try {
        const count = await retryBookMissingChapters(bookId);
        showToast(`${count} eksik bölüm yeniden indirme sırasına eklendi.`);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Eksik bölümler yeniden denenemedi.',
          true
        );
      }
    },
    [showToast]
  );

  const handleOpenReader = useCallback(
    async (
      bookId: string,
      initialTarget: ReaderJumpTarget | null = null,
      options?: { forceReload?: boolean }
    ) => {
      const cached = detailReaderPrefetchRef.current;
      if (
        !options?.forceReload &&
        cached &&
        cached.bookId === bookId &&
        cached.chaptersList.length > 0
      ) {
        // Instant zero-flash handoff from Book Details slide animation directly into ReaderScreen
        const latestBook =
          detailBook && detailBook.id === bookId ? detailBook : cached.book;
        if (initialTarget) {
          setReaderRevision((prev) => prev + 1);
        }
        setDetailToReaderSlideOpen(false);
        setDetailSlidePreviewChapterIdx(null);
        setReaderData({
          book: latestBook,
          chaptersList: cached.chaptersList,
          initialTarget
        });
        setScreen('reader');
        // Refresh fresh IndexedDB metadata silently in background
        void Promise.all([
          FenrirDB.getBook(bookId),
          FenrirDB.getBookChapterSummaries(bookId)
        ])
          .then(([freshBook, freshChapters]) => {
            if (freshBook && freshChapters && freshChapters.length > 0) {
              setReaderData((prev) =>
                prev && prev.book.id === bookId
                  ? { ...prev, book: freshBook, chaptersList: freshChapters }
                  : prev
              );
            }
          })
          .catch(() => {});
        return;
      }

      setDetailToReaderSlideOpen(false);
      setDetailSlidePreviewChapterIdx(null);
      setLoadingMessage('Kitap açılıyor...');
      try {
        let book: Book | undefined;
        let chaptersList: ChapterMeta[] = [];
        let lastErr: unknown = null;

        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const [fetchedBook, fetchedChapters] = await Promise.all([
              FenrirDB.getBook(bookId),
              FenrirDB.getBookChapterSummaries(bookId)
            ]);
            if (fetchedBook && fetchedChapters && fetchedChapters.length > 0) {
              book = fetchedBook;
              chaptersList = fetchedChapters;
              break;
            }
            book = fetchedBook;
            chaptersList = fetchedChapters || [];
          } catch (err) {
            lastErr = err;
          }
          if (attempt < 3) {
            await new Promise((resolve) => window.setTimeout(resolve, 120 * (attempt + 1)));
          }
        }

        if (!book || !chaptersList || chaptersList.length === 0) {
          if (lastErr instanceof Error) {
            throw lastErr;
          }
          throw new Error('Kitap verisi bulunamadı.');
        }

        if (initialTarget || options?.forceReload) {
          setReaderRevision((prev) => prev + 1);
        }
        setReaderData({ book, chaptersList, initialTarget });
        setScreen('reader');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Kitap açılamadı.', true);
      } finally {
        setLoadingMessage(null);
      }
    },
    [detailBook, showToast]
  );

  const handleRemoveDetailHighlight = useCallback(
    async (chapterIndex: number, paragraphIndex: number) => {
      if (!detailBook) return;
      try {
        const nextHighlights = await FenrirDB.removeBookHighlight(
          detailBook.id,
          chapterIndex,
          paragraphIndex
        );
        setDetailBook((prev) =>
          prev && prev.id === detailBook.id ? { ...prev, highlights: nextHighlights } : prev
        );
        showToast('Yer imi kaldırıldı.');
      } catch {
        showToast('Yer imi kaldırılamadı.', true);
      }
    },
    [detailBook, showToast]
  );

  const handleBackFromReader = useCallback(async () => {
    setReaderData(null);
    setScreen('library');
    window.scrollTo({ top: 0, behavior: 'instant' });
    await loadLibrary();
  }, [loadLibrary]);

  const handleOpenBookDetailFromReader = useCallback(async () => {
    const fallbackBook = readerData?.book ?? null;
    const targetBookId = fallbackBook?.id;
    setReaderDetailUnderlayOpen(false);
    if (fallbackBook) {
      setDetailBook((prev) => (prev && prev.id === fallbackBook.id ? prev : fallbackBook));
      setScreen('detail');
      setReaderData(null);
      window.scrollTo({ top: 0, behavior: 'instant' });
      const fresh = await FenrirDB.getBook(fallbackBook.id).catch(() => undefined);
      if (fresh) {
        setDetailBook(fresh);
      }
      void loadLibrary();
      return;
    }
    setReaderData(null);
    if (targetBookId) {
      await handleSelectBook(targetBookId);
      void loadLibrary();
      return;
    }
    setScreen('library');
    await loadLibrary();
  }, [handleSelectBook, loadLibrary, readerData?.book]);

  const handleBackFromDetail = useCallback(async () => {
    setDetailBook(null);
    setScreen('library');
    window.scrollTo({ top: 0, behavior: 'instant' });
    await loadLibrary();
  }, [loadLibrary]);

  const handleOpenEditorFromDetail = useCallback(() => {
    if (!detailBook) return;
    setEditorBook(detailBook);
    setEditorReturnTo('detail');
    setScreen('editor');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [detailBook]);

  const handleOpenEditorFromReader = useCallback(async () => {
    if (!readerData) return;
    const latestBook = (await FenrirDB.getBook(readerData.book.id)) || readerData.book;
    setEditorBook(latestBook);
    setEditorReturnTo('reader');
    setScreen('editor');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [readerData]);

  const handleOpenEditorForBookId = useCallback(
    async (bookId: string) => {
      const book = await FenrirDB.getBook(bookId);
      if (!book) {
        showToast('Kitap bulunamadı.', true);
        return;
      }
      setDetailBook(book);
      setEditorBook(book);
      setEditorReturnTo('detail');
      setScreen('editor');
      window.scrollTo({ top: 0, behavior: 'instant' });
    },
    [showToast]
  );

  const handleBackFromEditor = useCallback(async () => {
    const targetBookId = editorBook?.id;
    const returnTo = editorReturnTo;
    setEditorBook(null);

    if (returnTo === 'reader' && targetBookId) {
      await handleOpenReader(targetBookId, null, { forceReload: true });
      return;
    }

    if (targetBookId) {
      const fresh = await FenrirDB.getBook(targetBookId);
      if (fresh) {
        setDetailBook(fresh);
        setScreen('detail');
        window.scrollTo({ top: 0, behavior: 'instant' });
        await loadLibrary();
        return;
      }
    }

    setScreen('library');
    await loadLibrary();
  }, [editorBook?.id, editorReturnTo, handleOpenReader, loadLibrary]);

  // History API Back Navigation layers for top-level tabs, screens, and global modals
  useBackHistory('secret-vault', secretMode, () => {
    exitSecretMode();
  });
  useBackHistory(
    'secret-scraper',
    secretMode && screen === 'library' && secretTab === 'scraper',
    () => {
      setSecretTab('library');
    }
  );
  useBackHistory('tab-scraper', !secretMode && screen === 'library' && mainTab === 'scraper', () => {
    setMainTab('library');
  });
  useBackHistory('screen-detail', screen === 'detail' && Boolean(detailBook), () => {
    void handleBackFromDetail();
  });
  useBackHistory('screen-editor', screen === 'editor' && Boolean(editorBook), () => {
    void handleBackFromEditor();
  });
  useBackHistory('modal-settings', settingsModalOpen, () => {
    setSettingsModalOpen(false);
  });
  useBackHistory('modal-stats', statsModalOpen, () => {
    setStatsModalOpen(false);
  });
  useBackHistory('modal-backup', backupModalOpen, () => {
    setBackupModalOpen(false);
    setPendingBackupForModal(null);
  });
  useBackHistory('modal-confirm-delete', Boolean(deleteTarget), () => {
    setDeleteTarget(null);
  });
  useBackHistory('modal-confirm-update', Boolean(updateCheckPrompt), () => {
    setUpdateCheckPrompt(null);
  });
  useBackHistory('modal-access-pin', accessPinModalOpen, () => {
    resolveAccessPinPrompt(false);
  });

  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-clip oblivion-backdrop text-[#E2E8F0] cream:text-[#241E1A] transition-colors duration-200">
      {screen === 'library' && secretMode && secretTab === 'library' && (
        <SecretVaultLibrary
          books={hiddenBooks}
          ttsMiniVisible={effectiveTtsMiniVisible}
          backgroundJobs={secretBackgroundJobs}
          interruptedJobs={secretInterruptedJobs}
          translationJob={secretTranslationJob}
          onOpenWebScraper={() => setSecretTab('scraper')}
          onBeginFilePicker={beginSecretFilePicker}
          onImportFiles={(files) => void handleImportFiles(files)}
          onOpenBookInReader={(id) => void handleOpenReader(id)}
          onSelectBook={(id) => void handleSelectBook(id)}
          onDeleteBook={(book) => setDeleteTarget(book)}
          onStopBackgroundDownload={stopSecretBackgroundDownload}
          onDismissBackgroundJob={dismissSecretBackgroundJob}
          onStopDownloadJob={stopDownloadJobById}
          onDismissDownloadJob={dismissBackgroundJobById}
          onResumeInterruptedJob={handleResumeInterruptedJob}
          onDismissInterruptedJob={handleDismissInterruptedJob}
          onPauseTranslation={pauseBookTranslation}
          onResumeTranslation={handleResumeTranslation}
          onDismissTranslation={dismissTranslationBanner}
          onShowToast={showToast}
        />
      )}

      {screen === 'library' && secretMode && secretTab === 'scraper' && (
        <WebScraperScreen
          key="secret-scraper"
          isSecretMode={true}
          onBeforeFilePicker={beginSecretFilePicker}
          activeTab="scraper"
          onChangeTab={(tab) => setSecretTab(tab)}
          backgroundJob={secretBackgroundJob}
          backgroundJobs={secretBackgroundJobs}
          interruptedJobs={secretInterruptedJobs}
          translationJob={secretTranslationJob}
          onStopBackgroundDownload={stopSecretBackgroundDownload}
          onDismissBackgroundJob={dismissSecretBackgroundJob}
          onStopDownloadJob={stopDownloadJobById}
          onDismissDownloadJob={dismissBackgroundJobById}
          onResumeInterruptedJob={handleResumeInterruptedJob}
          onDismissInterruptedJob={handleDismissInterruptedJob}
          onStartBookTranslation={handleStartTranslation}
          onPauseTranslation={pauseBookTranslation}
          onResumeTranslation={handleResumeTranslation}
          onDismissTranslation={dismissTranslationBanner}
          onOpenBookInLibrary={(id) => {
            setSecretTab('library');
            void handleOpenReader(id);
          }}
          onOpenBookEditor={(id) => {
            setSecretTab('library');
            void handleOpenEditorForBookId(id);
          }}
          onLibraryRefresh={() => void loadLibrary()}
          onShowToast={showToast}
          onStageImportPackage={handleStageImportPackage}
        />
      )}

      {screen === 'library' && !secretMode && (
        <MainTabPager
          activeTab={mainTab}
          onChangeTab={setMainTab}
          bottomSpacerHeight={effectiveTtsMiniVisible ? 78 : 0}
          disabled={Boolean(
            deleteTarget ||
              statsModalOpen ||
              backupModalOpen ||
              settingsModalOpen ||
              accessPinModalOpen ||
              updateCheckPrompt ||
              stagedImport ||
              loadingMessage ||
              effectiveTtsPlayerExpanded
          )}
          libraryPanel={
            <SecretPullReveal
              enabled={
                !secretMode &&
                screen === 'library' &&
                mainTab === 'library' &&
                !loadingMessage &&
                !effectiveTtsPlayerExpanded
              }
              onReveal={triggerSecretEntrance}
              onRefresh={() => void loadLibrary()}
            >
              <LibraryScreen
                activeTab={mainTab}
                onChangeTab={setMainTab}
                books={visibleBooks}
                backgroundJob={normalBackgroundJob}
                backgroundJobs={normalBackgroundJobs}
                interruptedJobs={normalInterruptedJobs}
                translationJob={normalTranslationJob}
                radarSnapshot={radarSnapshot}
                autoTranslateOnImport={autoTranslateOnImport}
                onChangeAutoTranslateOnImport={setAutoTranslateOnImport}
                autoDownloadTranslatedEpubOnImport={autoDownloadTranslatedEpubOnImport}
                onChangeAutoDownloadTranslatedEpubOnImport={setAutoDownloadTranslatedEpubOnImport}
                importTranslationStyle={importTranslationStyle}
                onChangeImportTranslationStyle={setImportTranslationStyle}
                onCheckAllUpdates={() => void handleCheckAllUpdates()}
                onDownloadBookUpdates={(book) => void handleDownloadBookUpdates(book)}
                onOpenBookInReader={(id) => void handleOpenReader(id)}
                onStopBackgroundDownload={stopNormalBackgroundDownload}
                onDismissBackgroundJob={dismissNormalBackgroundJob}
                onStopDownloadJob={stopDownloadJobById}
                onDismissDownloadJob={dismissBackgroundJobById}
                onResumeInterruptedJob={handleResumeInterruptedJob}
                onDismissInterruptedJob={handleDismissInterruptedJob}
                onShowToast={showToast}
                onPauseTranslation={pauseBookTranslation}
                onResumeTranslation={handleResumeTranslation}
                onDismissTranslation={dismissTranslationBanner}
                onImportFiles={(files) => void handleImportFiles(files)}
                onLoadSample={() => void handleLoadSample()}
                onSelectBook={(id) => void handleSelectBook(id)}
                onDeleteBook={(book) => setDeleteTarget(book)}
                onChangeShelfStatus={(id, status) => void handleChangeShelfStatus(id, status)}
                onOpenStats={() => setStatsModalOpen(true)}
                onOpenBackup={() => setBackupModalOpen(true)}
                onOpenSettings={() => setSettingsModalOpen(true)}
              />
            </SecretPullReveal>
          }
          scraperPanel={
            <WebScraperScreen
              key="normal-scraper"
              activeTab={mainTab}
              onChangeTab={setMainTab}
              backgroundJob={normalBackgroundJob}
              backgroundJobs={normalBackgroundJobs}
              interruptedJobs={normalInterruptedJobs}
              translationJob={normalTranslationJob}
              onStopBackgroundDownload={stopNormalBackgroundDownload}
              onDismissBackgroundJob={dismissNormalBackgroundJob}
              onStopDownloadJob={stopDownloadJobById}
              onDismissDownloadJob={dismissBackgroundJobById}
              onResumeInterruptedJob={handleResumeInterruptedJob}
              onDismissInterruptedJob={handleDismissInterruptedJob}
              onStartBookTranslation={handleStartTranslation}
              onPauseTranslation={pauseBookTranslation}
              onResumeTranslation={handleResumeTranslation}
              onDismissTranslation={dismissTranslationBanner}
              onOpenBookInLibrary={(id) => {
                setMainTab('library');
                void handleOpenReader(id);
              }}
              onOpenBookEditor={(id) => {
                setMainTab('library');
                void handleOpenEditorForBookId(id);
              }}
              onLibraryRefresh={() => void loadLibrary()}
              onShowToast={showToast}
              onStageImportPackage={handleStageImportPackage}
              sharedTarget={sharedTarget}
            />
          }
        />
      )}

      {screen === 'library' && !secretMode && (
        <MobileBottomTabBar
          activeTab={mainTab}
          onChangeTab={setMainTab}
          isDownloading={normalBackgroundJobs.some(
            (j) => j.status === 'running' || j.status === 'queued'
          )}
        />
      )}

      {screen === 'detail' && detailBook && (
        <>
          <BookDetailScreen
            book={detailBook}
            checkingUpdates={checkingUpdates}
            recapAvailable={recapServerAvailable && recapSettingEnabled}
            backgroundJob={detailBook.isHidden ? secretBackgroundJob : normalBackgroundJob}
            backgroundJobs={detailBook.isHidden ? secretBackgroundJobs : normalBackgroundJobs}
            interruptedJobs={
              detailBook.isHidden ? secretInterruptedJobs : normalInterruptedJobs
            }
            translationJob={detailBook.isHidden ? secretTranslationJob : normalTranslationJob}
            onStopBackgroundDownload={
              detailBook.isHidden ? stopSecretBackgroundDownload : stopNormalBackgroundDownload
            }
            onDismissBackgroundJob={
              detailBook.isHidden ? dismissSecretBackgroundJob : dismissNormalBackgroundJob
            }
            onStopDownloadJob={stopDownloadJobById}
            onDismissDownloadJob={dismissBackgroundJobById}
            onResumeInterruptedJob={handleResumeInterruptedJob}
            onDismissInterruptedJob={handleDismissInterruptedJob}
            onRetryMissingChapters={handleRetryMissingChapters}
            onStartTranslation={handleStartTranslation}
            onPauseTranslation={pauseBookTranslation}
            onResumeTranslation={handleResumeTranslation}
            onBack={() => void handleBackFromDetail()}
            onDelete={(book) => setDeleteTarget(book)}
            onUpdateDetails={handleUpdateBookDetails}
            onAppendFile={(file) => void handleAppendFile(file)}
            onCheckNewChapters={() => void handleCheckForNewChapters()}
            onDownloadPendingUpdates={() => void handleDownloadBookUpdates(detailBook)}
            onOpenEditor={handleOpenEditorFromDetail}
            onContinueReading={() => void handleOpenReader(detailBook.id)}
            onJumpToReaderTarget={(target) => void handleOpenReader(detailBook.id, target)}
            onReaderSlideUpdate={handleDetailToReaderSlideUpdate}
            onProgressUpdated={(progress) => {
              if (!progress) return;
              setDetailBook((prev) =>
                prev && prev.id === progress.bookId
                  ? {
                      ...prev,
                      currentChapterIndex: progress.chapterIndex,
                      scrollProgress: progress.scrollPercent,
                      lastParagraphIndex: progress.paragraphIndex,
                      lastReadTime: progress.updatedAt,
                      lastReadAt: progress.updatedAt
                    }
                  : prev
              );
              setBooks((prev) =>
                prev.map((b) =>
                  b.id === progress.bookId
                    ? {
                        ...b,
                        currentChapterIndex: progress.chapterIndex,
                        scrollProgress: progress.scrollPercent,
                        lastParagraphIndex: progress.paragraphIndex,
                        lastReadTime: progress.updatedAt,
                        lastReadAt: progress.updatedAt
                      }
                    : b
                )
              );
            }}
            onRemoveHighlight={handleRemoveDetailHighlight}
            onBeginFilePicker={beginSecretFilePicker}
            onBeforeFilePicker={detailBook.isHidden ? beginSecretFilePicker : undefined}
            onShowToast={showToast}
          />

          {detailToReaderSlideOpen && (() => {
            const prefetched =
              detailReaderPreview && detailReaderPreview.bookId === detailBook.id
                ? detailReaderPreview
                : null;
            const totalCh = Math.max(
              1,
              prefetched?.totalChapters || detailBook.totalChapters || 1
            );
            const activeChIdx =
              typeof detailSlidePreviewChapterIdx === 'number'
                ? detailSlidePreviewChapterIdx
                : prefetched?.chapterIndex ?? (detailBook.currentChapterIndex || 0);
            const previewMeta =
              detailReaderPrefetchRef.current?.bookId === detailBook.id
                ? detailReaderPrefetchRef.current.chaptersList[activeChIdx]
                : null;
            const showParagraphs =
              prefetched && activeChIdx === prefetched.chapterIndex
                ? prefetched.paragraphs
                : [];
            const previewHeading =
              previewMeta?.title ||
              (prefetched && activeChIdx === prefetched.chapterIndex
                ? prefetched.chapterTitle
                : `Bölüm ${activeChIdx + 1}`);

            return (
              <div
                ref={detailReaderOverlayRef}
                aria-hidden="true"
                className="fixed inset-0 z-[35] overflow-hidden oblivion-backdrop pointer-events-none select-none will-change-transform shadow-[-14px_0_36px_rgba(0,0,0,0.34)]"
                style={{ transform: 'translate3d(100%, 0, 0)' }}
              >
                <div className="h-[calc(52px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 cream:bg-[#FBF7F0]/92 neon-green:bg-[#070C0A]/90 backdrop-blur-xl border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 px-2 sm:px-4 flex items-center gap-2">
                  <div className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                    <ChevronLeft className="w-5 h-5" />
                  </div>
                  <span className="font-brand-gothic text-sm font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                    {detailBook.title}
                  </span>
                </div>

                <div className="max-w-[700px] mx-auto px-5 sm:px-8 pt-6 pb-20 space-y-5">
                  <div className="space-y-1.5 border-b border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/18 pb-4">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] tabular-nums">
                      Bölüm {activeChIdx + 1} / {totalCh}
                    </div>
                    <h2 className="font-brand-gothic text-lg sm:text-xl font-bold text-[#E2E8F0] cream:text-[#1A1512] neon-green:text-[#F4FBF6] leading-snug">
                      {previewHeading}
                    </h2>
                  </div>

                  <div className="reader-content font-reader-serif">
                    {showParagraphs.length > 0 ? (
                      showParagraphs.map((para, idx) => <p key={idx}>{para}</p>)
                    ) : (
                      <div className="space-y-3 pt-2 opacity-40">
                        <div className="h-4 w-11/12 rounded bg-[#2A2442] cream:bg-[#E2D8C8] neon-green:bg-[#13201A]" />
                        <div className="h-4 w-full rounded bg-[#2A2442] cream:bg-[#E2D8C8] neon-green:bg-[#13201A]" />
                        <div className="h-4 w-4/5 rounded bg-[#2A2442] cream:bg-[#E2D8C8] neon-green:bg-[#13201A]" />
                        <div className="h-4 w-10/12 rounded bg-[#2A2442] cream:bg-[#E2D8C8] neon-green:bg-[#13201A]" />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
        </>
      )}

      {screen === 'editor' && editorBook && (
        <BookEditorScreen
          book={editorBook}
          isDownloadingBook={backgroundJobs.some(
            (j) =>
              j.bookId === editorBook.id &&
              (j.status === 'running' || j.status === 'queued')
          )}
          onStopBackgroundDownload={() => {
            const match = backgroundJobs.find(
              (j) =>
                j.bookId === editorBook.id &&
                (j.status === 'running' || j.status === 'queued')
            );
            if (match) {
              stopDownloadJobById(match.id);
            } else {
              stopBackgroundDownload();
            }
          }}
          onBack={() => void handleBackFromEditor()}
          onBookUpdated={(updated) => {
            setEditorBook(updated);
            if (detailBook?.id === updated.id) {
              setDetailBook(updated);
            }
            const currentTtsSession = getGlobalTtsSnapshot().session;
            if (
              currentTtsSession &&
              currentTtsSession.bookId === updated.id &&
              updated.totalChapters <= currentTtsSession.chapterIndex
            ) {
              GlobalTts.stopIfBookMatches(updated.id);
            }
            void loadLibrary();
          }}
          onShowToast={showToast}
        />
      )}

      {screen === 'reader' && readerData && (
        <>
          {readerDetailUnderlayOpen && (
            <div
              className="fixed inset-0 z-[15] overflow-hidden pointer-events-none select-none"
              aria-hidden="true"
            >
              <div
                ref={readerUnderlayRef}
                className="w-full h-full overflow-hidden will-change-transform"
                style={{ transform: 'translate3d(-100%, 0, 0)' }}
              >
                <BookDetailScreen
                  isUnderlay
                  book={
                    detailBook && detailBook.id === readerData.book.id
                      ? detailBook
                      : readerData.book
                  }
                  checkingUpdates={checkingUpdates}
                  recapAvailable={recapServerAvailable && recapSettingEnabled}
                  backgroundJob={
                    readerData.book.isHidden ? secretBackgroundJob : normalBackgroundJob
                  }
                  backgroundJobs={
                    readerData.book.isHidden ? secretBackgroundJobs : normalBackgroundJobs
                  }
                  interruptedJobs={
                    readerData.book.isHidden
                      ? secretInterruptedJobs
                      : normalInterruptedJobs
                  }
                  translationJob={
                    readerData.book.isHidden ? secretTranslationJob : normalTranslationJob
                  }
                  onStopBackgroundDownload={
                    readerData.book.isHidden
                      ? stopSecretBackgroundDownload
                      : stopNormalBackgroundDownload
                  }
                  onDismissBackgroundJob={
                    readerData.book.isHidden
                      ? dismissSecretBackgroundJob
                      : dismissNormalBackgroundJob
                  }
                  onStopDownloadJob={stopDownloadJobById}
                  onDismissDownloadJob={dismissBackgroundJobById}
                  onResumeInterruptedJob={handleResumeInterruptedJob}
                  onDismissInterruptedJob={handleDismissInterruptedJob}
                  onRetryMissingChapters={handleRetryMissingChapters}
                  onStartTranslation={handleStartTranslation}
                  onPauseTranslation={pauseBookTranslation}
                  onResumeTranslation={handleResumeTranslation}
                  onBack={() => {}}
                  onDelete={() => {}}
                  onUpdateDetails={async () => {}}
                  onAppendFile={() => {}}
                  onCheckNewChapters={() => {}}
                  onDownloadPendingUpdates={() => {}}
                  onOpenEditor={() => {}}
                  onContinueReading={() => {}}
                  onJumpToReaderTarget={() => {}}
                  onProgressUpdated={() => {}}
                  onRemoveHighlight={async () => {}}
                  onShowToast={() => {}}
                />
              </div>
              <div
                ref={readerUnderlayScrimRef}
                className="fixed inset-0 bg-black pointer-events-none"
                style={{ opacity: 0.16 }}
              />
            </div>
          )}

          <ReaderScreen
            key={`${readerData.book.id}_${readerRevision}`}
            book={readerData.book}
            chaptersList={readerData.chaptersList}
            initialTarget={readerData.initialTarget}
            fontSize={fontSize}
            onChangeFontSize={handleChangeFontSize}
            onBackToLibrary={() => void handleBackFromReader()}
            onOpenBookDetail={() => void handleOpenBookDetailFromReader()}
            onBackSlideUpdate={handleReaderBackSlideUpdate}
            onOpenEditor={() => void handleOpenEditorFromReader()}
            onBookReadChaptersChange={(nextRead) => {
              setReaderData((prev) =>
                prev ? { ...prev, book: { ...prev.book, readChapters: nextRead } } : prev
              );
            }}
            onBookHighlightsChange={(nextHighlights) => {
              setReaderData((prev) =>
                prev ? { ...prev, book: { ...prev.book, highlights: nextHighlights } } : prev
              );
              setDetailBook((prev) =>
                prev && prev.id === readerData.book.id
                  ? { ...prev, highlights: nextHighlights }
                  : prev
              );
            }}
            onChaptersListUpdated={(nextChapters) => {
              setReaderData((prev) =>
                prev ? { ...prev, chaptersList: nextChapters } : prev
              );
            }}
            onBarsHiddenChange={setReaderBarsHidden}
            onThemeChange={setReaderIsOled}
            onShowToast={showToast}
          />
        </>
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Kitabı Sil"
        description={
          deleteTarget
            ? `"${deleteTarget.title}" kütüphaneden kalıcı olarak silinsin mi?`
            : ''
        }
        confirmLabel="Sil"
        destructive
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Quick Import Confirmation Modal (Bookmarklet / Package / HTML -> Append or Create New) */}
      <ImportChapterConfirmModal
        open={Boolean(stagedImport)}
        staged={stagedImport?.staged || null}
        existingBooks={secretMode ? hiddenBooks : visibleBooks}
        saving={committingStagedImport}
        onConfirm={(decision) => void handleConfirmStagedImport(decision)}
        onCancel={() => {
          if (!committingStagedImport) setStagedImport(null);
        }}
      />

      {/* Missing & New Chapters Update Confirmation Modal */}
      <ConfirmModal
        open={Boolean(updateCheckPrompt)}
        title={
          updateCheckPrompt
            ? updateCheckPrompt.missingMiddleCount > 0 && updateCheckPrompt.newTailCount > 0
              ? 'Eksik ve Yeni Bölümler Bulundu'
              : updateCheckPrompt.missingMiddleCount > 0 || updateCheckPrompt.emptyCount > 0
              ? 'Eksik Bölümler Bulundu'
              : 'Yeni Bölümler Bulundu'
            : 'Bölümler Bulundu'
        }
        description={
          updateCheckPrompt
            ? (() => {
                const { book, newLinks, missingMiddleCount, newTailCount, emptyCount } =
                  updateCheckPrompt;
                const total = newLinks.length;
                const summaryLine =
                  missingMiddleCount > 0 && newTailCount > 0
                    ? `"${book.title}" için ${missingMiddleCount} eksik ve ${newTailCount} yeni bölüm (toplam ${total}) bulundu.`
                    : missingMiddleCount > 0 || emptyCount > 0
                    ? `"${book.title}" için ${total} eksik bölüm bulundu.`
                    : `"${book.title}" için ${total} yeni bölüm bulundu.`;
                const emptyNote =
                  emptyCount > 0
                    ? `\n(${emptyCount} boş/bozuk bölüm içeriği yeniden indirilerek onarılacak.)`
                    : '';
                const termNote =
                  book.termDictionary && book.termDictionary.length > 0
                    ? `\n\nKayıtlı ${book.termDictionary.length} terim kuralı otomatik uygulanacak; mevcut bölümleriniz, çevirileriniz ve okuma yeriniz korunarak tam sırasıyla eklenecektir.`
                    : '\n\nMevcut bölümleriniz, çevirileriniz ve okuma yeriniz korunarak tam sırasıyla eklenecektir.';
                return `${summaryLine}${emptyNote}\n\nİlk bölüm: ${newLinks[0]?.title || '-'}\nSon bölüm: ${newLinks[newLinks.length - 1]?.title || '-'}${termNote}`;
              })()
            : ''
        }
        confirmLabel={
          updateCheckPrompt
            ? updateCheckPrompt.missingMiddleCount > 0 && updateCheckPrompt.newTailCount === 0
              ? `+${updateCheckPrompt.newLinks.length} Eksik Bölümü İndir`
              : `+${updateCheckPrompt.newLinks.length} Eksik/Yeni Bölümü İndir`
            : 'Bölümleri İndir'
        }
        onConfirm={() => void handleConfirmDownloadNewChapters()}
        onCancel={() => setUpdateCheckPrompt(null)}
      />

      {/* Reading Statistics & Activity Heatmap Modal */}
      <ReadingStatsModal
        open={statsModalOpen}
        books={visibleBooks}
        onClose={() => setStatsModalOpen(false)}
        onShowToast={showToast}
      />

      {/* Library Backup / Restore Modal */}
      <LibraryBackupModal
        open={backupModalOpen}
        existingBooks={visibleBooks}
        initialInspectedBackup={pendingBackupForModal}
        onClose={() => {
          setBackupModalOpen(false);
          setPendingBackupForModal(null);
        }}
        onRestoreCompleted={async () => {
          await loadLibrary();
        }}
        onShowToast={showToast}
      />

      {/* Settings Modal with ErrorBoundary Protection */}
      <ErrorBoundary
        variant="modal"
        title="Ayarlar Açılamadı"
        description="Ayarlar ekranı açılırken beklenmeyen bir hata oluştu. Kütüphaneye dönebilir veya ayarları sıfırlayıp tekrar deneyebilirsiniz."
        resetKey={`${settingsModalOpen}-${settingsResetVersion}`}
        onReturnToLibrary={() => {
          setSettingsModalOpen(false);
          setScreen('library');
          setMainTab('library');
        }}
        onResetSettings={() => {
          setFontSize(DEFAULT_FONT_SIZE);
          setRecapSettingEnabled(true);
          setSettingsResetVersion((prev) => prev + 1);
          showToast('Ayarlar varsayılan değerlere sıfırlandı.');
        }}
      >
        <SettingsModal
          key={settingsResetVersion}
          open={settingsModalOpen}
          fontSize={fontSize}
          recapServerAvailable={recapServerAvailable}
          translationJob={normalTranslationJob}
          onResumeTranslation={handleResumeTranslation}
          onOpenBackup={() => setBackupModalOpen(true)}
          onShowToast={showToast}
          onChangeFontSize={handleChangeFontSize}
          onRecapSettingChange={setRecapSettingEnabled}
          onClose={() => setSettingsModalOpen(false)}
        />
      </ErrorBoundary>

      {/* Optional Server Access PIN Modal */}
      <AccessPinModal
        open={accessPinModalOpen}
        onSuccess={() => {
          resolveAccessPinPrompt(true);
          void checkRecapAvailability().then((available) => {
            setRecapServerAvailable(available);
          });
        }}
        onCancel={() => resolveAccessPinPrompt(false)}
      />

      {/* Loading Overlay */}
      {loadingMessage && (
        <div
          className="fixed inset-0 z-50 bg-[#09080E]/88 cream:bg-[#FBF7F0]/90 backdrop-blur-md flex flex-col items-center justify-center gap-4"
          role="status"
          aria-live="polite"
        >
          <div
            className="w-11 h-11 rounded-full border-3 border-[#2A2442] cream:border-[#E2D8C8] border-t-[#A855F7] cream:border-t-[#7C3AED] shadow-[0_0_16px_rgba(139,92,246,0.45)] animate-spin"
            aria-hidden="true"
          />
          <p className="text-sm font-medium text-[#E2E8F0] cream:text-[#241E1A]">{loadingMessage}</p>
        </div>
      )}

      <GlobalTtsHost
        screen={screen}
        secretMode={secretMode}
        readerBarsHidden={readerBarsHidden}
        readerIsOled={readerIsOled}
        appTheme={appTheme}
        readerBook={readerData?.book ?? null}
        readerChaptersList={readerData?.chaptersList ?? null}
        onOpenReader={handleOpenReader}
        onShowToast={showToast}
      />

      {/* Secret Shelf Entrance Veil & Hold-to-Exit Watermark */}
      <SecretEntranceCurtain triggerNonce={secretEntranceNonce} onPeak={enterSecretMode} />
      <SecretModeWatermark
        visible={secretMode && screen === 'library'}
        ttsMiniVisible={effectiveTtsMiniVisible}
        onExitSecretMode={exitSecretMode}
      />

      {/* Offline Mode Indicator */}
      <OfflineIndicator />

      {/* Toast */}
      {toast && (
        <div
          role="alert"
          aria-live="assertive"
          className={`fixed left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl text-sm font-medium shadow-2xl border backdrop-blur-md max-w-[calc(100vw-32px)] text-center ${
            effectiveTtsMiniVisible
              ? screen === 'library' || screen === 'detail'
                ? 'bottom-[calc(140px+var(--safe-bottom))] md:bottom-[calc(92px+var(--safe-bottom))]'
                : 'bottom-[calc(140px+var(--safe-bottom))]'
              : screen === 'library' || screen === 'detail'
              ? 'bottom-[calc(74px+var(--safe-bottom))] md:bottom-[calc(24px+var(--safe-bottom))]'
              : 'bottom-[calc(24px+var(--safe-bottom))]'
          } ${
            toast.isError
              ? 'bg-[#2c121b]/95 cream:bg-[#FEE2E2]/98 neon-green:bg-[#241016]/95 border-red-500/70 cream:border-red-400/70 text-[#FCA5A5] cream:text-[#991B1B]'
              : 'bg-[#12101E]/95 cream:bg-[#FBF7F0]/98 neon-green:bg-[#0E1713]/95 border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/35 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] shadow-[0_0_24px_rgba(139,92,246,0.22)] cream:shadow-lg neon-green:shadow-[0_0_22px_rgba(0,230,118,0.18)]'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
