import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Headphones,
  History,
  Languages,
  List,
  Loader2,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Type,
  Volume2,
  X
} from 'lucide-react';
import { FenrirTTS, isPersistentAudioVoiceId } from '../services/tts';
import {
  GlobalTts,
  getGlobalTtsSnapshot,
  subscribeGlobalTts,
  subscribeGlobalTtsChapterAutoAdvanced
} from '../services/globalTts';
import { countWordsInText } from '../services/bookSearch';
import {
  clearInstantTranslationCacheForChapter,
  getCachedInstantTranslation,
  getInstantTranslateEnabled,
  instantTranslateChapter,
  setInstantTranslateEnabled,
  type InstantTranslateProvider
} from '../services/instantTranslate';
import {
  isAnyTranslationRunning,
  retranslateSingleChapter
} from '../services/translationEngine';
import {
  generateRecapIntro,
  loadRecapIntroEnabled,
  type RecapIntroResult
} from '../services/recapService';
import * as FenrirDB from '../services/db';
import type {
  Book,
  BookHighlight,
  ChapterMeta,
  HighlightColor,
  ProgressHistoryEntry,
  ReadingProgressRecord
} from '../types';
import { useBackHistory } from '../utils/backHistory';
import { sanitizeChapterHtml } from '../utils/htmlSanitizer';
import { useBookCoverUrl } from '../utils/useBookCoverUrl';
import { BookSearchModal } from './BookSearchModal';
import { ChaptersDrawer } from './ChaptersDrawer';
import { HighlightPickerModal } from './HighlightPickerModal';
import { ProgressHistoryModal } from './ProgressHistoryModal';

export interface ReaderJumpTarget {
  chapterIndex: number;
  paragraphIndex: number;
  scrollPercent?: number;
  flash?: boolean;
}

interface ReaderScreenProps {
  book: Book;
  chaptersList: ChapterMeta[];
  initialTarget?: ReaderJumpTarget | null;
  fontSize: number;
  onChangeFontSize: (delta: number) => void;
  onBackToLibrary: () => void;
  onOpenEditor: () => void;
  onBookReadChaptersChange: (readChapters: number[]) => void;
  onBookHighlightsChange?: (highlights: BookHighlight[]) => void;
  onChaptersListUpdated?: (chapters: ChapterMeta[]) => void;
  onBarsHiddenChange?: (hidden: boolean) => void;
  onThemeChange?: (isOled: boolean) => void;
  onShowToast: (message: string, isError?: boolean) => void;
}

const FONT_FAMILY_KEY = 'fenrir_reader_font_family';
const READER_THEME_KEY = 'oblivion_reader_theme';

type ReaderTheme = 'oblivion' | 'oled';

function formatEstimatedTime(minutesExact: number, remainingWords: number): string {
  if (remainingWords <= 0) return 'Bölüm sonu';
  if (minutesExact < 1) return '< 1 dk';
  const rounded = Math.round(minutesExact);
  if (rounded < 60) return `~${rounded} dk`;
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `~${hours} sa ${mins} dk` : `~${hours} sa`;
}

function loadSavedReaderTheme(): ReaderTheme {
  try {
    const saved = localStorage.getItem(READER_THEME_KEY);
    if (saved === 'oled' || saved === 'oblivion') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'oblivion';
}

export function ReaderScreen({
  book,
  chaptersList,
  initialTarget = null,
  fontSize,
  onChangeFontSize,
  onBackToLibrary,
  onOpenEditor,
  onBookReadChaptersChange,
  onBookHighlightsChange,
  onChaptersListUpdated,
  onBarsHiddenChange,
  onThemeChange,
  onShowToast
}: ReaderScreenProps) {
  const resolvedCoverUrl = useBookCoverUrl(book);
  const ttsSnapshot = useSyncExternalStore(
    subscribeGlobalTts,
    getGlobalTtsSnapshot,
    getGlobalTtsSnapshot
  );

  const activeBookTtsSession =
    ttsSnapshot.session &&
    ttsSnapshot.session.bookId === book.id &&
    (ttsSnapshot.session.status === 'playing' ||
      ttsSnapshot.session.status === 'paused' ||
      ttsSnapshot.wakeCheckActive)
      ? ttsSnapshot.session
      : null;

  const [currentChapterIndex, setCurrentChapterIndex] = useState(() => {
    const raw =
      initialTarget && typeof initialTarget.chapterIndex === 'number'
        ? initialTarget.chapterIndex
        : activeBookTtsSession
        ? activeBookTtsSession.chapterIndex
        : book.currentChapterIndex || 0;
    return Math.max(0, Math.min(chaptersList.length - 1, raw));
  });
  const [chapterTitle, setChapterTitle] = useState('');
  const [chapterHtml, setChapterHtml] = useState('');
  const [chapterHasOriginal, setChapterHasOriginal] = useState(false);
  const [chapterIsPermanentlyTranslated, setChapterIsPermanentlyTranslated] = useState(false);
  const [revertingOriginal, setRevertingOriginal] = useState(false);
  const [retranslatingChapter, setRetranslatingChapter] = useState(false);
  const [retranslateStatusText, setRetranslateStatusText] = useState<string | null>(null);
  const [retranslateError, setRetranslateError] = useState<string | null>(null);
  const [forcedOriginalInstantActive, setForcedOriginalInstantActive] = useState(false);
  const [chapterBlobUrls, setChapterBlobUrls] = useState<string[]>([]);

  // Instant Translation ("Bu Sayfayı Çevir") ephemeral mode — never mutates IndexedDB isTranslated
  const [instantTranslateEnabled, setInstantTranslateEnabledState] = useState<boolean>(() =>
    getInstantTranslateEnabled()
  );
  const [viewOriginalWhileInstantOn, setViewOriginalWhileInstantOn] = useState(false);
  const [instantStatus, setInstantStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle'
  );
  const [instantProvider, setInstantProvider] = useState<InstantTranslateProvider | null>(null);
  const [instantError, setInstantError] = useState<string | null>(null);
  const [instantTitle, setInstantTitle] = useState<string | null>(null);
  const [instantHtml, setInstantHtml] = useState<string | null>(null);
  const [instantRetryNonce, setInstantRetryNonce] = useState(0);
  const [readChapters, setReadChapters] = useState<number[]>(book.readChapters || []);
  const [highlights, setHighlights] = useState<BookHighlight[]>(book.highlights || []);
  const [barsHidden, setBarsHidden] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [readerTheme, setReaderTheme] = useState<ReaderTheme>(() => loadSavedReaderTheme());
  const [useSerif, setUseSerif] = useState<boolean>(() => {
    try {
      return localStorage.getItem(FONT_FAMILY_KEY) !== 'sans';
    } catch {
      return true;
    }
  });

  // Reading stats & highlight picker
  const [chapterWordStats, setChapterWordStats] = useState<{
    totalWords: number;
    paragraphCounts: number[];
  }>({ totalWords: 0, paragraphCounts: [] });
  const [scrollRatioState, setScrollRatioState] = useState<number>(book.scrollProgress || 0);
  const [ttsActiveIdx, setTtsActiveIdx] = useState<number>(-1);
  const [highlightPickerTarget, setHighlightPickerTarget] = useState<{
    paragraphIndex: number;
    text: string;
  } | null>(null);

  // 24h+ Recap Intro ("Önceki Bölümde Neler Oldu?") state
  const recapCheckRef = useRef<{ eligible: boolean; gapLabel: string }>((() => {
    const lastTs = book.lastReadAt || book.lastReadTime || 0;
    const gapMs = lastTs > 0 ? Date.now() - lastTs : 0;
    const hasProgress =
      (book.currentChapterIndex || 0) > 0 ||
      (book.scrollProgress || 0) >= 0.02 ||
      (book.lastParagraphIndex || 0) > 0 ||
      (book.readChapters?.length || 0) > 0;
    const eligible =
      !initialTarget &&
      loadRecapIntroEnabled() &&
      hasProgress &&
      gapMs > 24 * 60 * 60 * 1000;
    const days = Math.floor(gapMs / (24 * 60 * 60 * 1000));
    const gapLabel = days >= 2 ? `${days} gün ara verildi` : '24+ saat ara verildi';
    return { eligible, gapLabel };
  })());
  const [recapIntroVisible, setRecapIntroVisible] = useState<boolean>(
    recapCheckRef.current.eligible
  );
  const [recapIntroLoading, setRecapIntroLoading] = useState(false);
  const [recapIntroPlaying, setRecapIntroPlaying] = useState(false);
  const [recapIntroData, setRecapIntroData] = useState<RecapIntroResult | null>(null);
  const [recapIntroError, setRecapIntroError] = useState<string | null>(null);

  const contentRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const paragraphElementsRef = useRef<HTMLElement[]>([]);
  const paragraphTextsRef = useRef<string[]>([]);
  const activeParagraphIndexRef = useRef<number>(-1);
  const currentChapterIndexRef = useRef<number>(currentChapterIndex);
  const chapterTitleRef = useRef<string>(chapterTitle);
  const chaptersListRef = useRef<ChapterMeta[]>(chaptersList);
  const readChaptersRef = useRef<number[]>(readChapters);
  const highlightsRef = useRef<BookHighlight[]>(highlights);
  const barsHiddenRef = useRef<boolean>(barsHidden);
  const isRestoringScrollRef = useRef(false);
  const isProgressLoadedRef = useRef(false);
  const authoritativeProgressRef = useRef<ReadingProgressRecord | null>(null);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const shortChapterTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number; paragraphIndex: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const initializedRef = useRef(false);
  const unmountedRef = useRef(false);
  const warnedBrowserBgRef = useRef(false);
  const loadChapterTokenRef = useRef(0);
  const lastAppliedChapterLoadTokenRef = useRef(-1);
  const instantTranslateEnabledRef = useRef(instantTranslateEnabled);
  const chapterIsPermanentlyTranslatedRef = useRef(false);
  const chapterOriginalTitleRef = useRef('');
  const chapterSanitizedHtmlRef = useRef('');
  const currentChapterMetaIndexRef = useRef(0);
  const instantAbortRef = useRef<AbortController | null>(null);
  const forcedInstantAbortRef = useRef<AbortController | null>(null);
  const retranslateAbortRef = useRef<AbortController | null>(null);
  const retranslateTargetMetaIndexRef = useRef<number | null>(null);
  const ttsSyncedRenderKeyRef = useRef('');

  useEffect(() => {
    instantTranslateEnabledRef.current = instantTranslateEnabled;
  }, [instantTranslateEnabled]);

  useEffect(() => {
    currentChapterIndexRef.current = currentChapterIndex;
  }, [currentChapterIndex]);

  useEffect(() => {
    chapterTitleRef.current = chapterTitle;
  }, [chapterTitle]);

  useEffect(() => {
    chaptersListRef.current = chaptersList;
  }, [chaptersList]);

  useEffect(() => {
    readChaptersRef.current = readChapters;
  }, [readChapters]);

  useEffect(() => {
    highlightsRef.current = highlights;
  }, [highlights]);

  useEffect(() => {
    barsHiddenRef.current = barsHidden;
    onBarsHiddenChange?.(barsHidden);
  }, [barsHidden, onBarsHiddenChange]);

  useEffect(() => {
    onThemeChange?.(readerTheme === 'oled');
  }, [onThemeChange, readerTheme]);

  useEffect(() => {
    return () => {
      retranslateAbortRef.current?.abort();
      retranslateAbortRef.current = null;
      forcedInstantAbortRef.current?.abort();
      forcedInstantAbortRef.current = null;
      onBarsHiddenChange?.(false);
    };
  }, [onBarsHiddenChange]);

  // Revoke any Blob ObjectURLs created for chapter images when chapter changes or component unmounts
  useEffect(() => {
    return () => {
      chapterBlobUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [chapterBlobUrls]);

  const markChapterAsRead = useCallback(
    async (indexToMark: number, isRead = true) => {
      if (indexToMark < 0 || indexToMark >= chaptersListRef.current.length) return;
      const alreadyRead = readChaptersRef.current.includes(indexToMark);
      if (isRead && alreadyRead) return;
      if (!isRead && !alreadyRead) return;

      try {
        const updated = await FenrirDB.markChapterRead(book.id, indexToMark, isRead);
        readChaptersRef.current = updated;
        setReadChapters(updated);
        onBookReadChaptersChange(updated);
      } catch (err) {
        console.warn('Bölüm okundu durumu kaydedilemedi:', err);
      }
    },
    [book.id, onBookReadChaptersChange]
  );

  const handleMarkPreviousRead = useCallback(
    async (upToIndex: number) => {
      if (upToIndex < 0) return;
      try {
        const updated = await FenrirDB.markChaptersReadUpTo(book.id, upToIndex);
        readChaptersRef.current = updated;
        setReadChapters(updated);
        onBookReadChaptersChange(updated);
        onShowToast('Önceki bölümler okundu olarak işaretlendi.');
      } catch {
        onShowToast('Bölümler güncellenemedi.', true);
      }
    },
    [book.id, onBookReadChaptersChange, onShowToast]
  );

  const clearParagraphHighlight = useCallback(() => {
    const prevIdx = activeParagraphIndexRef.current;
    if (prevIdx >= 0) {
      paragraphElementsRef.current[prevIdx]?.classList.remove('tts-active-paragraph');
    } else {
      contentRef.current?.querySelectorAll('.tts-active-paragraph').forEach((node) => {
        node.classList.remove('tts-active-paragraph');
      });
    }
    if (prevIdx !== -1) {
      activeParagraphIndexRef.current = -1;
      setTtsActiveIdx(-1);
    }
  }, []);

  const highlightParagraph = useCallback(
    (index: number, shouldScroll = true) => {
      const node = paragraphElementsRef.current[index];
      if (!node) {
        clearParagraphHighlight();
        return;
      }
      const prevIdx = activeParagraphIndexRef.current;
      if (prevIdx !== index) {
        if (prevIdx >= 0) {
          paragraphElementsRef.current[prevIdx]?.classList.remove('tts-active-paragraph');
        }
        node.classList.add('tts-active-paragraph');
        activeParagraphIndexRef.current = index;
        setTtsActiveIdx(index);
      }
      if (shouldScroll) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    },
    [clearParagraphHighlight]
  );

  const flashParagraphElement = useCallback((index: number) => {
    const node = paragraphElementsRef.current[index];
    if (!node) return;
    node.classList.remove('oblivion-jump-flash');
    void node.offsetWidth;
    node.classList.add('oblivion-jump-flash');
    window.setTimeout(() => {
      node.classList.remove('oblivion-jump-flash');
    }, 1800);
  }, []);

  const applySavedHighlightsToDom = useCallback(
    (chapterIdx: number, allHighlights: BookHighlight[]) => {
      const elements = paragraphElementsRef.current;
      elements.forEach((el) => {
        el.classList.remove(
          'oblivion-hl-purple',
          'oblivion-hl-amber',
          'oblivion-hl-crimson',
          'oblivion-hl-emerald'
        );
      });
      allHighlights.forEach((hl) => {
        if (hl.chapterIndex !== chapterIdx) return;
        const el = elements[hl.paragraphIndex];
        if (el) {
          el.classList.add(`oblivion-hl-${hl.color}`);
        }
      });
    },
    []
  );

  const getFirstVisibleParagraphIndex = useCallback(() => {
    const elements = paragraphElementsRef.current;
    if (!elements.length) return 0;
    const navRect = headerRef.current?.getBoundingClientRect();
    const topBoundary = navRect && !barsHiddenRef.current ? navRect.bottom + 4 : 8;

    for (let i = 0; i < elements.length; i++) {
      const rect = elements[i].getBoundingClientRect();
      if (rect.top >= topBoundary - 6 || rect.bottom > topBoundary + 18) {
        return i;
      }
    }
    return elements.length - 1;
  }, []);

  const getCurrentScrollRatio = useCallback(() => {
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    if (maxScroll <= 0) return 0;
    return Math.max(0, Math.min(1, window.scrollY / maxScroll));
  }, []);

  const saveCurrentProgress = useCallback(
    async (
      explicitRatio: number | null = null,
      explicitParagraphIndex: number | null = null,
      options?: {
        explicitReset?: boolean;
        chapterIndexOverride?: number;
        chapterTitleOverride?: string;
        recordHistory?: boolean;
        bypassLoadedCheck?: boolean;
      }
    ) => {
      const explicitReset = Boolean(options?.explicitReset);
      if (!isProgressLoadedRef.current && !options?.bypassLoadedCheck && !explicitReset) {
        return;
      }
      if (isRestoringScrollRef.current && !explicitReset && !options?.bypassLoadedCheck) {
        return;
      }

      const targetChapterIdx =
        typeof options?.chapterIndexOverride === 'number'
          ? options.chapterIndexOverride
          : currentChapterIndexRef.current;

      const ratio = explicitRatio !== null ? explicitRatio : getCurrentScrollRatio();
      const paragraphIndex =
        typeof explicitParagraphIndex === 'number'
          ? explicitParagraphIndex
          : activeParagraphIndexRef.current >= 0
          ? activeParagraphIndexRef.current
          : getFirstVisibleParagraphIndex();

      const knownExisting =
        authoritativeProgressRef.current || FenrirDB.readReadingProgressMirror(book.id);
      if (
        !explicitReset &&
        FenrirDB.isZeroOverwriteAttempt(knownExisting, targetChapterIdx, ratio)
      ) {
        return;
      }

      const meta = chaptersListRef.current[targetChapterIdx];
      const resolvedTitle =
        options?.chapterTitleOverride ||
        (targetChapterIdx === currentChapterIndexRef.current ? chapterTitleRef.current : '') ||
        meta?.title ||
        `Bölüm ${targetChapterIdx + 1}`;

      try {
        const res = await FenrirDB.saveReadingProgress(
          {
            bookId: book.id,
            chapterIndex: targetChapterIdx,
            chapterId: `${book.id}_${targetChapterIdx}`,
            paragraphIndex,
            scrollPercent: Number(ratio.toFixed(4)),
            chapterTitle: resolvedTitle,
            totalChapters: chaptersListRef.current.length
          },
          {
            explicitReset,
            recordHistory: options?.recordHistory
          }
        );
        if (res.progress) {
          authoritativeProgressRef.current = res.progress;
        }
      } catch (err) {
        console.warn('Okuma ilerlemesi kaydedilemedi:', err);
      }
    },
    [book.id, getCurrentScrollRatio, getFirstVisibleParagraphIndex]
  );

  const collectParagraphs = useCallback(() => {
    const container = contentRef.current;
    if (!container) return;

    const candidates = Array.from(
      container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote')
    ).filter((node) => {
      if (node.parentElement?.closest('blockquote, li') && node.tagName === 'P') {
        return false;
      }
      return (node.textContent || '').trim().length > 0;
    });

    const elements =
      candidates.length > 0
        ? candidates
        : (container.textContent || '').trim().length > 0
        ? [container]
        : [];

    paragraphElementsRef.current = elements;
    const texts = elements.map((node) => (node.textContent || '').trim());
    paragraphTextsRef.current = texts;
    activeParagraphIndexRef.current = -1;
    setTtsActiveIdx(-1);

    const paragraphCounts = texts.map(countWordsInText);
    const totalWords = paragraphCounts.reduce((acc, n) => acc + n, 0);
    setChapterWordStats({ totalWords, paragraphCounts });

    elements.forEach((node, idx) => {
      node.dataset.paragraphIndex = String(idx);
    });
  }, []);

  const pendingRestoreRef = useRef<{
    scrollRatio: number;
    paragraphIndex: number | null;
    autoPlayTTS: boolean;
    flashTarget?: boolean;
    resetTts?: boolean;
    isInitialOpen?: boolean;
  }>({
    scrollRatio: initialTarget ? 0 : book.scrollProgress || 0,
    paragraphIndex:
      initialTarget && typeof initialTarget.paragraphIndex === 'number'
        ? initialTarget.paragraphIndex
        : typeof book.lastParagraphIndex === 'number'
        ? book.lastParagraphIndex
        : null,
    autoPlayTTS: false,
    flashTarget: Boolean(initialTarget?.flash),
    resetTts: Boolean(initialTarget),
    isInitialOpen: !initialTarget
  });

  const loadChapter = useCallback(
    async (
      chapterIndex: number,
      restoreScrollRatio = 0,
      restoreParagraphIndex: number | null = null,
      autoPlayTTS = false,
      flashTarget = false,
      resetTts = false,
      isInitialLoad = false
    ) => {
      const list = chaptersListRef.current;
      if (chapterIndex < 0 || chapterIndex >= list.length) return;

      const loadToken = ++loadChapterTokenRef.current;

      if (shortChapterTimerRef.current) {
        window.clearTimeout(shortChapterTimerRef.current);
        shortChapterTimerRef.current = null;
      }

      if (!autoPlayTTS) {
        FenrirTTS.cancelPreview();
        setRecapIntroPlaying(false);
      }

      const chapterMeta = list[chapterIndex];
      let chapterData: Awaited<ReturnType<typeof FenrirDB.getChapter>> | undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          chapterData = await FenrirDB.getChapter(book.id, chapterMeta.index);
          if (chapterData) break;
        } catch {
          // Retry transient busy IndexedDB error
        }
        if (loadToken !== loadChapterTokenRef.current || unmountedRef.current) return;
        if (attempt < 3) {
          await new Promise((resolve) => window.setTimeout(resolve, 120 * (attempt + 1)));
        }
      }
      if (loadToken !== loadChapterTokenRef.current || unmountedRef.current) return;
      if (!chapterData) {
        onShowToast('Bölüm içeriği yüklenemedi.', true);
        return;
      }

      let resolvedHtml = chapterData.content;
      const createdBlobUrls: string[] = [];
      if (resolvedHtml && resolvedHtml.includes('oblivion-img://')) {
        const imgIds: string[] = [];
        resolvedHtml.replace(/oblivion-img:\/\/([a-zA-Z0-9_-]+)/g, (_m, id: string) => {
          imgIds.push(id);
          return '';
        });
        if (imgIds.length > 0) {
          try {
            const blobsMap = await FenrirDB.getImagesByIds(imgIds);
            const urlMap = new Map<string, string>();
            for (const [id, blob] of blobsMap.entries()) {
              const objUrl = URL.createObjectURL(blob);
              urlMap.set(id, objUrl);
              createdBlobUrls.push(objUrl);
            }
            resolvedHtml = resolvedHtml.replace(
              /oblivion-img:\/\/([a-zA-Z0-9_-]+)/g,
              (full, id: string) => urlMap.get(id) || full
            );
          } catch {
            // Leave fallback URI if image blob fetch fails
          }
        }
      }

      if (unmountedRef.current || loadToken !== loadChapterTokenRef.current) {
        createdBlobUrls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }

      const sanitizedForRender = sanitizeChapterHtml(resolvedHtml, {
        allowInternalImageRefs: false,
        allowLocalBlobUrls: true,
        allowedBlobUrls: new Set(createdBlobUrls)
      });

      const isPermTranslated = Boolean(
        chapterData.isTranslated ||
          chapterData.status === 'translated' ||
          chapterData.translationStatus === 'translated'
      );

      pendingRestoreRef.current = {
        scrollRatio: restoreScrollRatio,
        paragraphIndex: restoreParagraphIndex,
        autoPlayTTS,
        flashTarget,
        resetTts,
        isInitialOpen: isInitialLoad
      };

      currentChapterIndexRef.current = chapterIndex;
      currentChapterMetaIndexRef.current = chapterMeta.index;
      chapterTitleRef.current = chapterData.title;
      chapterOriginalTitleRef.current = chapterData.title;
      chapterSanitizedHtmlRef.current = sanitizedForRender;
      chapterIsPermanentlyTranslatedRef.current = isPermTranslated;

      if (instantAbortRef.current) {
        instantAbortRef.current.abort();
        instantAbortRef.current = null;
      }
      if (forcedInstantAbortRef.current) {
        forcedInstantAbortRef.current.abort();
        forcedInstantAbortRef.current = null;
      }
      if (
        retranslateTargetMetaIndexRef.current !== null &&
        retranslateTargetMetaIndexRef.current !== chapterMeta.index
      ) {
        retranslateAbortRef.current?.abort();
        retranslateAbortRef.current = null;
        retranslateTargetMetaIndexRef.current = null;
      }

      setForcedOriginalInstantActive(false);
      setRetranslateError(null);
      setViewOriginalWhileInstantOn(false);
      setInstantError(null);

      if (instantTranslateEnabledRef.current && !isPermTranslated) {
        const cacheId = `${book.id}_${chapterMeta.index}`;
        const cachedInstant = getCachedInstantTranslation(
          cacheId,
          chapterData.title,
          sanitizedForRender
        );
        if (cachedInstant) {
          setInstantTitle(cachedInstant.translatedTitle);
          setInstantHtml(cachedInstant.translatedHtml);
          setInstantProvider(cachedInstant.provider);
          setInstantStatus('ready');
        } else {
          setInstantTitle(null);
          setInstantHtml(null);
          setInstantProvider(null);
          setInstantStatus('idle');
        }
      } else {
        setInstantTitle(null);
        setInstantHtml(null);
        setInstantProvider(null);
        setInstantStatus('idle');
      }

      setCurrentChapterIndex(chapterIndex);
      setChapterTitle(chapterData.title);
      setChapterHasOriginal(Boolean(chapterData.hasOriginalContent));
      setChapterIsPermanentlyTranslated(isPermTranslated);
      setChapterBlobUrls(createdBlobUrls);
      setChapterHtml(sanitizedForRender);
      setScrollRatioState(restoreScrollRatio);
    },
    [book.id, onShowToast]
  );

  const isInstantModeApplicable =
    (instantTranslateEnabled && !chapterIsPermanentlyTranslated) ||
    forcedOriginalInstantActive;

  const showInstantTranslation =
    isInstantModeApplicable &&
    !viewOriginalWhileInstantOn &&
    Boolean(instantHtml);

  const displayedTitle =
    showInstantTranslation && instantTitle ? instantTitle : chapterTitle;

  const renderedChapterHtml =
    showInstantTranslation && instantHtml ? instantHtml : chapterHtml;

  // Trigger AI-free instant translation in background when mode is ON and chapter isn't permanently AI-translated
  useEffect(() => {
    if (forcedOriginalInstantActive) {
      return;
    }

    if (instantAbortRef.current) {
      instantAbortRef.current.abort();
      instantAbortRef.current = null;
    }

    if (!instantTranslateEnabled || chapterIsPermanentlyTranslated || !chapterHtml) {
      if (!instantTranslateEnabled) {
        setInstantStatus('idle');
        setInstantError(null);
      }
      return;
    }

    const cacheId = `${book.id}_${currentChapterMetaIndexRef.current}`;
    const sourceTitle = chapterOriginalTitleRef.current || chapterTitle;
    const sourceHtml = chapterSanitizedHtmlRef.current || chapterHtml;

    const cached = getCachedInstantTranslation(cacheId, sourceTitle, sourceHtml);
    if (cached) {
      setInstantTitle(cached.translatedTitle);
      setInstantHtml(cached.translatedHtml);
      setInstantProvider(cached.provider);
      setInstantStatus('ready');
      setInstantError(null);
      return;
    }

    const controller = new AbortController();
    instantAbortRef.current = controller;
    setInstantStatus('loading');
    setInstantError(null);

    void instantTranslateChapter(cacheId, sourceTitle, sourceHtml, {
      signal: controller.signal
    })
      .then((res) => {
        if (controller.signal.aborted || unmountedRef.current) return;
        setInstantTitle(res.translatedTitle);
        setInstantHtml(res.translatedHtml);
        setInstantProvider(res.provider);
        setInstantStatus('ready');
        setInstantError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted || unmountedRef.current) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Anlık çeviri yapılamadı.';
        setInstantStatus('error');
        setInstantError(msg);
        if (msg.includes('internet bağlantısı')) {
          onShowToast(msg, true);
        }
      });

    return () => {
      controller.abort();
    };
  }, [
    book.id,
    chapterHtml,
    chapterIsPermanentlyTranslated,
    chapterTitle,
    currentChapterIndex,
    forcedOriginalInstantActive,
    instantRetryNonce,
    instantTranslateEnabled,
    onShowToast
  ]);

  // Pre-warm the next untranslated chapter in session cache so next-chapter navigation & TTS sleep-check auto-advance switch seamlessly
  useEffect(() => {
    if (!instantTranslateEnabled || !chapterHtml) return;
    if (!chapterIsPermanentlyTranslated && instantStatus !== 'ready') return;

    const nextIdx = currentChapterIndex + 1;
    const nextMeta = chaptersListRef.current[nextIdx];
    if (!nextMeta) return;
    if (
      nextMeta.isTranslated ||
      nextMeta.status === 'translated' ||
      nextMeta.translationStatus === 'translated'
    ) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || unmountedRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      void (async () => {
        try {
          const nextChapter = await FenrirDB.getChapter(book.id, nextMeta.index);
          if (cancelled || unmountedRef.current || !nextChapter) return;
          if (
            nextChapter.isTranslated ||
            nextChapter.status === 'translated' ||
            nextChapter.translationStatus === 'translated'
          ) {
            return;
          }
          const nextSanitized = sanitizeChapterHtml(nextChapter.content, {
            allowInternalImageRefs: true,
            allowLocalBlobUrls: false
          });
          const nextCacheId = `${book.id}_${nextMeta.index}`;
          if (getCachedInstantTranslation(nextCacheId, nextChapter.title, nextSanitized)) {
            return;
          }
          await instantTranslateChapter(nextCacheId, nextChapter.title, nextSanitized);
        } catch {
          // Best-effort silent background pre-warm
        }
      })();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    book.id,
    chapterHtml,
    chapterIsPermanentlyTranslated,
    currentChapterIndex,
    instantStatus,
    instantTranslateEnabled
  ]);

  // When renderedChapterHtml updates (new chapter OR Original <-> Instant Translation swap),
  // collect paragraphs, sync into GlobalTts, and restore scroll position only on new chapter loads
  useEffect(() => {
    if (!renderedChapterHtml) return;
    collectParagraphs();
    applySavedHighlightsToDom(currentChapterIndexRef.current, highlightsRef.current);

    const isNewChapterLoad = lastAppliedChapterLoadTokenRef.current !== loadChapterTokenRef.current;
    const renderModeKey = `${book.id}:${currentChapterIndexRef.current}:${
      showInstantTranslation ? 'instant' : 'original'
    }:${loadChapterTokenRef.current}`;

    const currentGlobal = GlobalTts.getSnapshot().session;
    const isPlayingThisChapter = Boolean(
      currentGlobal &&
        currentGlobal.bookId === book.id &&
        currentGlobal.chapterIndex === currentChapterIndexRef.current &&
        (currentGlobal.status === 'playing' || currentGlobal.status === 'paused')
    );

    if (!isNewChapterLoad) {
      // Same chapter swapped between Original and Instant Translation — preserve scroll position & keep TTS language in sync!
      if (isPlayingThisChapter && currentGlobal) {
        if (ttsSyncedRenderKeyRef.current !== renderModeKey && paragraphTextsRef.current.length > 0) {
          ttsSyncedRenderKeyRef.current = renderModeKey;
          const clampedPIdx = Math.min(
            Math.max(0, currentGlobal.currentParagraphIndex),
            Math.max(0, paragraphTextsRef.current.length - 1)
          );
          void GlobalTts.openOrStartBookChapter({
            book,
            chaptersList: chaptersListRef.current,
            chapterIndex: currentChapterIndexRef.current,
            chapterTitle: displayedTitle,
            paragraphs: paragraphTextsRef.current,
            startParagraphIndex: clampedPIdx,
            coverSrc: resolvedCoverUrl,
            autoPlay: currentGlobal.status === 'playing'
          });
        }
      } else if (!currentGlobal || currentGlobal.status === 'stopped') {
        ttsSyncedRenderKeyRef.current = renderModeKey;
        GlobalTts.syncViewChapterForActiveBook({
          book,
          chaptersList: chaptersListRef.current,
          chapterIndex: currentChapterIndexRef.current,
          chapterTitle: displayedTitle,
          paragraphs: paragraphTextsRef.current,
          startParagraphIndex: getFirstVisibleParagraphIndex(),
          coverSrc: resolvedCoverUrl
        });
      }
      return;
    }

    lastAppliedChapterLoadTokenRef.current = loadChapterTokenRef.current;

    const { scrollRatio, paragraphIndex, autoPlayTTS, flashTarget, resetTts, isInitialOpen } =
      pendingRestoreRef.current;

    const initialParagraphIdx =
      typeof paragraphIndex === 'number'
        ? paragraphIndex
        : isPlayingThisChapter && currentGlobal
        ? currentGlobal.currentParagraphIndex
        : 0;

    if (autoPlayTTS) {
      ttsSyncedRenderKeyRef.current = renderModeKey;
      void GlobalTts.openOrStartBookChapter({
        book,
        chaptersList: chaptersListRef.current,
        chapterIndex: currentChapterIndexRef.current,
        chapterTitle: displayedTitle,
        paragraphs: paragraphTextsRef.current,
        startSentenceIndex: 0,
        startParagraphIndex: 0,
        coverSrc: resolvedCoverUrl,
        autoPlay: true
      });
    } else if (isPlayingThisChapter && showInstantTranslation && currentGlobal) {
      // GlobalTts just auto-advanced (e.g. chapter end or wake-check) with original DB text,
      // while Instant Translation is already ready in cache -> seamlessly switch TTS to Turkish!
      if (ttsSyncedRenderKeyRef.current !== renderModeKey && paragraphTextsRef.current.length > 0) {
        ttsSyncedRenderKeyRef.current = renderModeKey;
        const clampedPIdx = Math.min(
          Math.max(0, currentGlobal.currentParagraphIndex),
          Math.max(0, paragraphTextsRef.current.length - 1)
        );
        void GlobalTts.openOrStartBookChapter({
          book,
          chaptersList: chaptersListRef.current,
          chapterIndex: currentChapterIndexRef.current,
          chapterTitle: displayedTitle,
          paragraphs: paragraphTextsRef.current,
          startParagraphIndex: clampedPIdx,
          coverSrc: resolvedCoverUrl,
          autoPlay: currentGlobal.status === 'playing'
        });
      }
    } else if (!isPlayingThisChapter) {
      ttsSyncedRenderKeyRef.current = renderModeKey;
      GlobalTts.syncViewChapterForActiveBook({
        book,
        chaptersList: chaptersListRef.current,
        chapterIndex: currentChapterIndexRef.current,
        chapterTitle: displayedTitle,
        paragraphs: paragraphTextsRef.current,
        startSentenceIndex: resetTts ? 0 : null,
        startParagraphIndex: initialParagraphIdx,
        coverSrc: resolvedCoverUrl
      });
    }

    const elements = paragraphElementsRef.current;
    const hasSpecificParagraph =
      typeof paragraphIndex === 'number' &&
      paragraphIndex >= 0 &&
      paragraphIndex < elements.length &&
      (paragraphIndex > 0 || scrollRatio <= 0.01 || Boolean(flashTarget));
    const targetParagraphForScroll = hasSpecificParagraph
      ? paragraphIndex
      : isPlayingThisChapter &&
        currentGlobal &&
        currentGlobal.currentParagraphIndex >= 0 &&
        currentGlobal.currentParagraphIndex < elements.length
      ? currentGlobal.currentParagraphIndex
      : null;

    isRestoringScrollRef.current = true;
    requestAnimationFrame(() => {
      if (targetParagraphForScroll !== null && elements[targetParagraphForScroll]) {
        elements[targetParagraphForScroll].scrollIntoView({ behavior: 'instant', block: 'start' });
        const navHeight = headerRef.current?.getBoundingClientRect().height || 56;
        window.scrollBy({ top: -(navHeight + 12), behavior: 'instant' });
        if (flashTarget) {
          flashParagraphElement(targetParagraphForScroll);
        }
      } else {
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const targetY = scrollRatio > 0 ? Math.round(maxScroll * scrollRatio) : 0;
        window.scrollTo({ top: targetY, behavior: 'instant' });
      }

      setScrollRatioState(getCurrentScrollRatio());

      window.setTimeout(() => {
        isRestoringScrollRef.current = false;
        const justFinishedInitialLoad = !isProgressLoadedRef.current;
        if (justFinishedInitialLoad) {
          isProgressLoadedRef.current = true;
        }

        if (!isInitialOpen && !justFinishedInitialLoad) {
          void saveCurrentProgress(
            getCurrentScrollRatio(),
            targetParagraphForScroll !== null
              ? targetParagraphForScroll
              : getFirstVisibleParagraphIndex(),
            { bypassLoadedCheck: true }
          );
        }

        // If chapter fits completely in viewport without scrolling, mark it read after 1.5s
        const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
        if (maxScroll <= 48) {
          shortChapterTimerRef.current = window.setTimeout(() => {
            void markChapterAsRead(currentChapterIndexRef.current, true);
          }, 1500);
        }
      }, 60);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderedChapterHtml]);

  useEffect(() => {
    applySavedHighlightsToDom(currentChapterIndex, highlights);
  }, [applySavedHighlightsToDom, currentChapterIndex, highlights]);

  // Initial chapter load gated on independent readingProgress store + localStorage mirror
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    isProgressLoadedRef.current = false;
    let cancelled = false;

    void (async () => {
      let storedProgress: ReadingProgressRecord | null = null;
      try {
        storedProgress = await FenrirDB.getReadingProgress(book.id);
      } catch {
        storedProgress = FenrirDB.readReadingProgressMirror(book.id);
      }
      if (cancelled || unmountedRef.current) return;
      authoritativeProgressRef.current = storedProgress;
      FenrirDB.touchBookActivity(book.id);

      const snap = GlobalTts.getSnapshot();
      const activeSameBook =
        !initialTarget &&
        snap.session &&
        snap.session.bookId === book.id &&
        (snap.session.status === 'playing' ||
          snap.session.status === 'paused' ||
          snap.wakeCheckActive)
          ? snap.session
          : null;

      const maxChapterIdx = Math.max(0, chaptersList.length - 1);
      const savedIndex =
        initialTarget && typeof initialTarget.chapterIndex === 'number'
          ? Math.max(0, Math.min(maxChapterIdx, initialTarget.chapterIndex))
          : activeSameBook
          ? Math.max(0, Math.min(maxChapterIdx, activeSameBook.chapterIndex))
          : storedProgress
          ? Math.max(0, Math.min(maxChapterIdx, storedProgress.chapterIndex))
          : Math.max(0, Math.min(maxChapterIdx, book.currentChapterIndex || 0));

      const savedScroll = initialTarget
        ? initialTarget.scrollPercent ?? 0
        : activeSameBook
        ? 0
        : storedProgress
        ? storedProgress.scrollPercent
        : book.scrollProgress || 0;

      const savedParagraph =
        initialTarget && typeof initialTarget.paragraphIndex === 'number'
          ? initialTarget.paragraphIndex
          : activeSameBook
          ? activeSameBook.currentParagraphIndex
          : storedProgress
          ? storedProgress.paragraphIndex
          : typeof book.lastParagraphIndex === 'number'
          ? book.lastParagraphIndex
          : null;

      await loadChapter(
        savedIndex,
        savedScroll,
        savedParagraph,
        false,
        Boolean(initialTarget?.flash),
        Boolean(initialTarget),
        true
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [
    book.currentChapterIndex,
    book.id,
    book.lastParagraphIndex,
    book.scrollProgress,
    chaptersList.length,
    initialTarget,
    loadChapter
  ]);

  // Keep Recap Intro preview cleanup on unmount WITHOUT stopping GlobalTts playback
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      FenrirTTS.cancelPreview();
    };
  }, []);

  // Sync ReaderScreen chapter view when GlobalTts auto-advances chapters for this book
  useEffect(() => {
    return subscribeGlobalTtsChapterAutoAdvanced((event) => {
      if (event.bookId !== book.id) return;
      if (event.chapterIndex === currentChapterIndexRef.current) return;
      void loadChapter(event.chapterIndex, 0, event.paragraphIndex, false, false, false);
    });
  }, [book.id, loadChapter]);

  // Sync paragraph highlight in ReaderScreen with GlobalTts session when viewing the playing book/chapter
  const isCurrentChapterBoundToTts = Boolean(
    ttsSnapshot.session &&
      ttsSnapshot.session.bookId === book.id &&
      ttsSnapshot.session.chapterIndex === currentChapterIndex &&
      (ttsSnapshot.session.status === 'playing' ||
        ttsSnapshot.session.status === 'paused' ||
        ttsSnapshot.wakeCheckActive)
  );
  const boundParagraphIdx = ttsSnapshot.session?.currentParagraphIndex ?? -1;

  useEffect(() => {
    if (!isCurrentChapterBoundToTts || boundParagraphIdx < 0) {
      clearParagraphHighlight();
      return;
    }
    highlightParagraph(boundParagraphIdx, true);
  }, [boundParagraphIdx, renderedChapterHtml, clearParagraphHighlight, highlightParagraph, isCurrentChapterBoundToTts]);

  // Scroll listener + instant save on visibilitychange (hidden), pagehide, beforeunload
  useEffect(() => {
    let scrollRafId: number | null = null;

    const flushImmediateSave = () => {
      if (scrollSaveTimerRef.current) {
        window.clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = null;
      }
      void saveCurrentProgress();
    };

    const onScroll = () => {
      if (isRestoringScrollRef.current || !isProgressLoadedRef.current) return;

      if (scrollRafId === null) {
        scrollRafId = window.requestAnimationFrame(() => {
          scrollRafId = null;
          if (isRestoringScrollRef.current || !isProgressLoadedRef.current || unmountedRef.current) {
            return;
          }
          const ratio = getCurrentScrollRatio();
          setScrollRatioState(ratio);
          FenrirDB.touchBookActivity(book.id, { throttleMs: 4000 });
          if (ratio >= 0.72) {
            void markChapterAsRead(currentChapterIndexRef.current, true);
          }
        });
      }

      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = window.setTimeout(() => {
        scrollSaveTimerRef.current = null;
        void saveCurrentProgress();
      }, 200);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushImmediateSave();
        const snap = GlobalTts.getSnapshot();
        if (
          snap.session?.status === 'playing' &&
          !isPersistentAudioVoiceId(snap.voiceURI) &&
          !warnedBrowserBgRef.current
        ) {
          warnedBrowserBgRef.current = true;
          onShowToast('Arka planda okuma için Gemini sesini seçin', true);
        }
        return;
      }

      const snap = GlobalTts.getSnapshot();
      if (
        snap.session &&
        snap.session.bookId === book.id &&
        snap.session.chapterIndex === currentChapterIndexRef.current &&
        (snap.session.status === 'playing' || snap.session.status === 'paused') &&
        snap.session.currentParagraphIndex >= 0
      ) {
        highlightParagraph(snap.session.currentParagraphIndex, true);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', flushImmediateSave);
    window.addEventListener('beforeunload', flushImmediateSave);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', flushImmediateSave);
      window.removeEventListener('beforeunload', flushImmediateSave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (scrollRafId !== null) window.cancelAnimationFrame(scrollRafId);
      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
      if (shortChapterTimerRef.current) window.clearTimeout(shortChapterTimerRef.current);
      if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
    };
  }, [book.id, getCurrentScrollRatio, highlightParagraph, markChapterAsRead, onShowToast, saveCurrentProgress]);

  const handleBack = useCallback(async () => {
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
    FenrirTTS.cancelPreview();
    setRecapIntroPlaying(false);
    clearParagraphHighlight();
    await saveCurrentProgress();
    onBackToLibrary();
  }, [clearParagraphHighlight, onBackToLibrary, saveCurrentProgress]);

  // History API Back Navigation layers for reader screen and its menus/modals
  useBackHistory('reader-screen', true, () => {
    void handleBack();
  });
  useBackHistory('reader-theme-menu', themeMenuOpen, () => setThemeMenuOpen(false));
  useBackHistory('reader-history', historyModalOpen, () => setHistoryModalOpen(false));
  useBackHistory('reader-drawer', drawerOpen, () => setDrawerOpen(false));
  useBackHistory('reader-search', searchOpen, () => setSearchOpen(false));
  useBackHistory('reader-highlight-picker', Boolean(highlightPickerTarget), () =>
    setHighlightPickerTarget(null)
  );

  const handleNextChapter = useCallback(async () => {
    if (currentChapterIndex >= chaptersList.length - 1) return;
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
    const nextIdx = currentChapterIndex + 1;
    const snap = GlobalTts.getSnapshot();
    const keepPlaying = Boolean(
      snap.session && snap.session.bookId === book.id && snap.session.status === 'playing'
    );
    await markChapterAsRead(currentChapterIndex, true);
    FenrirDB.touchBookActivity(book.id);
    void saveCurrentProgress(0, 0, {
      chapterIndexOverride: nextIdx,
      chapterTitleOverride: chaptersListRef.current[nextIdx]?.title || `Bölüm ${nextIdx + 1}`
    });
    await loadChapter(nextIdx, 0, 0, keepPlaying, false, true, false);
  }, [book.id, chaptersList.length, currentChapterIndex, loadChapter, markChapterAsRead, saveCurrentProgress]);

  const handlePrevChapter = useCallback(async () => {
    if (currentChapterIndex <= 0) return;
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
    const prevIdx = currentChapterIndex - 1;
    const snap = GlobalTts.getSnapshot();
    const keepPlaying = Boolean(
      snap.session && snap.session.bookId === book.id && snap.session.status === 'playing'
    );
    FenrirDB.touchBookActivity(book.id);
    void saveCurrentProgress(0, 0, {
      chapterIndexOverride: prevIdx,
      chapterTitleOverride: chaptersListRef.current[prevIdx]?.title || `Bölüm ${prevIdx + 1}`,
      explicitReset: prevIdx === 0
    });
    await loadChapter(prevIdx, 0, 0, keepPlaying, false, true, false);
  }, [book.id, currentChapterIndex, loadChapter, saveCurrentProgress]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (highlightPickerTarget) {
          setHighlightPickerTarget(null);
        } else if (historyModalOpen) {
          setHistoryModalOpen(false);
        } else if (searchOpen) {
          setSearchOpen(false);
        } else if (themeMenuOpen) {
          setThemeMenuOpen(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (ttsSnapshot.playerExpanded) {
          GlobalTts.setPlayerExpanded(false);
        } else {
          void handleBack();
        }
      } else if (
        e.key === 'ArrowLeft' &&
        currentChapterIndex > 0 &&
        !drawerOpen &&
        !searchOpen &&
        !historyModalOpen &&
        !highlightPickerTarget &&
        !ttsSnapshot.playerExpanded
      ) {
        void handlePrevChapter();
      } else if (
        e.key === 'ArrowRight' &&
        currentChapterIndex < chaptersList.length - 1 &&
        !drawerOpen &&
        !searchOpen &&
        !historyModalOpen &&
        !highlightPickerTarget &&
        !ttsSnapshot.playerExpanded
      ) {
        void handleNextChapter();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    chaptersList.length,
    currentChapterIndex,
    drawerOpen,
    handleBack,
    handleNextChapter,
    handlePrevChapter,
    highlightPickerTarget,
    historyModalOpen,
    searchOpen,
    themeMenuOpen,
    ttsSnapshot.playerExpanded
  ]);

  const handleStopRecapIntro = () => {
    FenrirTTS.cancelPreview();
    setRecapIntroPlaying(false);
  };

  const handleListenRecapIntro = async () => {
    if (recapIntroPlaying) {
      handleStopRecapIntro();
      return;
    }
    if (!FenrirTTS.isSupported()) {
      onShowToast('Bu tarayıcı sesli okumayı desteklemiyor.', true);
      return;
    }
    FenrirTTS.primePlayback();

    setRecapIntroError(null);
    let activeResult = recapIntroData;

    if (!activeResult) {
      setRecapIntroLoading(true);
      try {
        activeResult = await generateRecapIntro(
          book,
          currentChapterIndexRef.current,
          book.lastParagraphIndex
        );
        if (unmountedRef.current) return;
        setRecapIntroData(activeResult);
      } catch (err) {
        if (!unmountedRef.current) {
          const msg = err instanceof Error ? err.message : 'Sesli özet hazırlanamadı.';
          setRecapIntroError(msg);
          onShowToast(msg, true);
        }
        setRecapIntroLoading(false);
        return;
      } finally {
        if (!unmountedRef.current) {
          setRecapIntroLoading(false);
        }
      }
    }

    if (!activeResult || !activeResult.summaryText) return;

    GlobalTts.stop();
    setRecapIntroPlaying(true);

    FenrirTTS.speakPreview(activeResult.summaryText, book.id, () => {
      if (unmountedRef.current) return;
      setRecapIntroPlaying(false);
      setRecapIntroVisible(false);

      const paragraphs = paragraphTextsRef.current;
      if (!paragraphs.length) return;

      const savedChapterIdx = book.currentChapterIndex || 0;
      const resumeParagraphIdx =
        currentChapterIndexRef.current === savedChapterIdx &&
        typeof book.lastParagraphIndex === 'number' &&
        book.lastParagraphIndex >= 0
          ? Math.min(paragraphs.length - 1, book.lastParagraphIndex)
          : getFirstVisibleParagraphIndex();

      void GlobalTts.openOrStartBookChapter({
        book,
        chaptersList: chaptersListRef.current,
        chapterIndex: currentChapterIndexRef.current,
        chapterTitle: displayedTitle,
        paragraphs,
        startParagraphIndex: resumeParagraphIdx,
        coverSrc: resolvedCoverUrl,
        expandPlayer: true,
        autoPlay: true
      });
      onShowToast('Özet tamamlandı, kaldığınız yerden sesli okumaya geçildi.');
    });
  };

  const handleToggleInstantTranslate = () => {
    const next = !instantTranslateEnabled;
    instantTranslateEnabledRef.current = next;
    setInstantTranslateEnabled(next);
    setInstantTranslateEnabledState(next);
    setViewOriginalWhileInstantOn(false);
    if (next) {
      if (chapterIsPermanentlyTranslated) {
        onShowToast('Anlık Çeviri açıldı (bu bölüm zaten kalıcı Türkçe).');
      } else {
        onShowToast('Anlık Çeviri açıldı — çevrilmemiş bölümler anında Türkçeye çevrilecek.');
      }
    } else {
      onShowToast('Anlık Çeviri kapatıldı.');
    }
  };

  const toggleFontFamily = () => {
    const next = !useSerif;
    setUseSerif(next);
    try {
      localStorage.setItem(FONT_FAMILY_KEY, next ? 'serif' : 'sans');
    } catch {
      // Ignore
    }
  };

  const handleSelectReaderTheme = (nextTheme: ReaderTheme) => {
    setReaderTheme(nextTheme);
    setThemeMenuOpen(false);
    try {
      localStorage.setItem(READER_THEME_KEY, nextTheme);
    } catch {
      // Ignore
    }
  };

  const handleRevertToOriginal = async () => {
    if (revertingOriginal || !chapterHasOriginal) return;
    const chapterMeta = chaptersListRef.current[currentChapterIndexRef.current];
    if (!chapterMeta) return;

    setRevertingOriginal(true);
    try {
      if (GlobalTts.getSnapshot().session?.bookId === book.id) {
        GlobalTts.stop();
      }
      const res = await FenrirDB.revertChapterToOriginal(book.id, chapterMeta.index);
      if (!res.reverted) {
        onShowToast('Bu bölüm için kayıtlı orijinal metin bulunamadı.', true);
        return;
      }
      const updatedList = await FenrirDB.getBookChaptersList(book.id);
      if (updatedList.length > 0) {
        chaptersListRef.current = updatedList;
        onChaptersListUpdated?.(updatedList);
      }
      setThemeMenuOpen(false);
      await loadChapter(
        currentChapterIndexRef.current,
        getCurrentScrollRatio(),
        activeParagraphIndexRef.current >= 0
          ? activeParagraphIndexRef.current
          : getFirstVisibleParagraphIndex(),
        false,
        false,
        true
      );
      onShowToast('Bölüm orijinal metne döndürüldü.');
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Orijinal metne dönülemedi.',
        true
      );
    } finally {
      setRevertingOriginal(false);
    }
  };

  const handleCancelRetranslateCurrentChapter = () => {
    retranslateAbortRef.current?.abort();
  };

  const handleRetranslateCurrentChapter = async () => {
    if (retranslatingChapter) return;
    setRetranslateError(null);

    if (isAnyTranslationRunning()) {
      const busyMsg =
        'Arka planda başka bir çeviri işlemi zaten çalışıyor. Çakışmayı önlemek için önce mevcut çeviriyi duraklatın veya bitmesini bekleyin.';
      setRetranslateError(busyMsg);
      onShowToast(busyMsg, true);
      return;
    }

    const chapterIdx = currentChapterIndexRef.current;
    const chapterMeta = chaptersListRef.current[chapterIdx];
    if (!chapterMeta) return;

    const controller = new AbortController();
    retranslateAbortRef.current = controller;
    retranslateTargetMetaIndexRef.current = chapterMeta.index;
    setRetranslatingChapter(true);
    setRetranslateStatusText('Yeniden çevriliyor...');

    try {
      const updatedChapter = await retranslateSingleChapter(book.id, chapterMeta.index, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (controller.signal.aborted || unmountedRef.current) return;
          setRetranslateStatusText(
            progress.statusText || `Parça ${progress.chunkIndex}/${progress.totalChunks}...`
          );
        }
      });

      if (controller.signal.aborted || unmountedRef.current) return;

      // Clear any stale Google Instant Translation cache for this chapter
      clearInstantTranslationCacheForChapter(`${book.id}_${chapterMeta.index}`);
      if (forcedInstantAbortRef.current) {
        forcedInstantAbortRef.current.abort();
        forcedInstantAbortRef.current = null;
      }
      setForcedOriginalInstantActive(false);
      setInstantTitle(null);
      setInstantHtml(null);
      setInstantProvider(null);
      setInstantStatus('idle');
      setInstantError(null);

      const updatedList = await FenrirDB.getBookChaptersList(book.id);
      if (updatedList.length > 0) {
        chaptersListRef.current = updatedList;
        onChaptersListUpdated?.(updatedList);
      }

      if (currentChapterMetaIndexRef.current === chapterMeta.index) {
        await loadChapter(
          currentChapterIndexRef.current,
          getCurrentScrollRatio(),
          activeParagraphIndexRef.current >= 0
            ? activeParagraphIndexRef.current
            : getFirstVisibleParagraphIndex(),
          false,
          false,
          false
        );
      }

      setThemeMenuOpen(false);
      onShowToast(`Bölüm yeniden çevrildi: ${updatedChapter.title}`);
    } catch (err) {
      if (unmountedRef.current) return;
      const isAborted =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === 'UserAbortError' || err.name === 'AbortError'));
      if (isAborted) {
        onShowToast('Bölüm yeniden çevirme iptal edildi.');
        return;
      }
      const msg = err instanceof Error ? err.message : 'Bölüm yeniden çevrilemedi.';
      setRetranslateError(msg);
    } finally {
      if (retranslateAbortRef.current === controller) {
        retranslateAbortRef.current = null;
      }
      if (retranslateTargetMetaIndexRef.current === chapterMeta.index) {
        retranslateTargetMetaIndexRef.current = null;
      }
      if (!unmountedRef.current) {
        setRetranslatingChapter(false);
        setRetranslateStatusText(null);
      }
    }
  };

  const handleInstantTranslateFromOriginal = async () => {
    const chapterMeta = chaptersListRef.current[currentChapterIndexRef.current];
    if (!chapterMeta) return;

    setThemeMenuOpen(false);
    setRetranslateError(null);
    setViewOriginalWhileInstantOn(false);

    if (forcedInstantAbortRef.current) {
      forcedInstantAbortRef.current.abort();
      forcedInstantAbortRef.current = null;
    }

    const controller = new AbortController();
    forcedInstantAbortRef.current = controller;
    setForcedOriginalInstantActive(true);
    setInstantStatus('loading');
    setInstantError(null);

    try {
      const origRecord = await FenrirDB.getChapterOriginal(book.id, chapterMeta.index);
      if (controller.signal.aborted || unmountedRef.current) return;

      if (!origRecord || !origRecord.originalContent?.trim()) {
        setForcedOriginalInstantActive(false);
        setInstantStatus('idle');
        onShowToast('Bu bölüm için kayıtlı orijinal metin bulunamadı.', true);
        return;
      }

      const sourceTitle = (origRecord.originalTitle || chapterTitle).trim();
      let resolvedOrigHtml = origRecord.originalContent;
      const createdBlobUrls: string[] = [];
      if (resolvedOrigHtml.includes('oblivion-img://')) {
        const imgIds: string[] = [];
        resolvedOrigHtml.replace(/oblivion-img:\/\/([a-zA-Z0-9_-]+)/g, (_m, id: string) => {
          imgIds.push(id);
          return '';
        });
        if (imgIds.length > 0) {
          try {
            const blobsMap = await FenrirDB.getImagesByIds(imgIds);
            const urlMap = new Map<string, string>();
            for (const [id, blob] of blobsMap.entries()) {
              const objUrl = URL.createObjectURL(blob);
              urlMap.set(id, objUrl);
              createdBlobUrls.push(objUrl);
            }
            resolvedOrigHtml = resolvedOrigHtml.replace(
              /oblivion-img:\/\/([a-zA-Z0-9_-]+)/g,
              (full, id: string) => urlMap.get(id) || full
            );
          } catch {
            // Keep fallback URI if image blob fetch fails
          }
        }
      }
      if (controller.signal.aborted || unmountedRef.current) {
        createdBlobUrls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      if (createdBlobUrls.length > 0) {
        setChapterBlobUrls((prev) => [...prev, ...createdBlobUrls]);
      }

      const sanitizedOrigHtml = sanitizeChapterHtml(resolvedOrigHtml, {
        allowInternalImageRefs: false,
        allowLocalBlobUrls: true,
        allowedBlobUrls: new Set(createdBlobUrls)
      });
      const cacheId = `${book.id}_${chapterMeta.index}_orig`;

      const res = await instantTranslateChapter(cacheId, sourceTitle, sanitizedOrigHtml, {
        signal: controller.signal
      });

      if (controller.signal.aborted || unmountedRef.current) return;

      setInstantTitle(res.translatedTitle);
      setInstantHtml(res.translatedHtml);
      setInstantProvider(res.provider);
      setInstantStatus('ready');
      setInstantError(null);
      onShowToast('Orijinal metin Google ile anlık çevrildi (bu oturum için).');
    } catch (err) {
      if (controller.signal.aborted || unmountedRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Anlık çeviri yapılamadı.';
      setInstantStatus('error');
      setInstantError(msg);
      onShowToast(msg, true);
    } finally {
      if (forcedInstantAbortRef.current === controller) {
        forcedInstantAbortRef.current = null;
      }
    }
  };

  const isOled = readerTheme === 'oled';
  const ttsRate = ttsSnapshot.rate;
  const ttsVoiceURI = ttsSnapshot.voiceURI;
  const ttsStatus = ttsSnapshot.session?.status ?? 'stopped';

  const readingEstimate = useMemo(() => {
    const { totalWords, paragraphCounts } = chapterWordStats;
    if (totalWords <= 0) {
      return { totalWords: 0, remainingWords: 0, label: null as string | null };
    }

    let remainingWords: number;
    if (isCurrentChapterBoundToTts && ttsActiveIdx >= 0) {
      remainingWords = paragraphCounts
        .slice(ttsActiveIdx)
        .reduce((acc, count) => acc + count, 0);
    } else {
      remainingWords = Math.max(0, Math.round(totalWords * (1 - scrollRatioState)));
    }

    const isCloudOrAiVoice =
      ttsVoiceURI.startsWith('ai:') || ttsVoiceURI === 'cloud:free-tr';
    const baseWpm = isCloudOrAiVoice ? 150 : 165;
    const effectiveWpm = Math.max(60, baseWpm * (ttsRate || 1));
    const minutesExact = remainingWords / effectiveWpm;

    return {
      totalWords,
      remainingWords,
      label: formatEstimatedTime(minutesExact, remainingWords)
    };
  }, [chapterWordStats, isCurrentChapterBoundToTts, scrollRatioState, ttsActiveIdx, ttsRate, ttsVoiceURI]);

  const currentChapterHighlightCount = useMemo(
    () => highlights.filter((hl) => hl.chapterIndex === currentChapterIndex).length,
    [currentChapterIndex, highlights]
  );

  const selectedParagraphHighlight = useMemo(() => {
    if (!highlightPickerTarget) return null;
    return (
      highlights.find(
        (hl) =>
          hl.chapterIndex === currentChapterIndex &&
          hl.paragraphIndex === highlightPickerTarget.paragraphIndex
      ) || null
    );
  }, [currentChapterIndex, highlightPickerTarget, highlights]);

  const handleJumpToChapterParagraph = useCallback(
    (targetChapterIndex: number, targetParagraphIndex: number) => {
      FenrirDB.touchBookActivity(book.id);
      if (targetChapterIndex === currentChapterIndex) {
        const el = paragraphElementsRef.current[targetParagraphIndex];
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          flashParagraphElement(targetParagraphIndex);
          void saveCurrentProgress(null, targetParagraphIndex);
          return;
        }
      }
      void loadChapter(targetChapterIndex, 0, targetParagraphIndex, false, true, true);
    },
    [book.id, currentChapterIndex, flashParagraphElement, loadChapter, saveCurrentProgress]
  );

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  }, []);

  const handleArticlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('a')) return;
    const pNode = target.closest<HTMLElement>('[data-paragraph-index]');
    if (!pNode) return;
    const pIdx = Number(pNode.dataset.paragraphIndex);
    if (!Number.isInteger(pIdx) || pIdx < 0) return;

    cancelLongPress();
    longPressStartRef.current = { x: e.clientX, y: e.clientY, paragraphIndex: pIdx };

    longPressTimerRef.current = window.setTimeout(() => {
      const startInfo = longPressStartRef.current;
      cancelLongPress();
      if (!startInfo) return;
      const selection = window.getSelection();
      if (selection && selection.toString().trim().length > 0) return;
      const text = paragraphTextsRef.current[startInfo.paragraphIndex] || '';
      if (!text) return;
      suppressNextClickRef.current = true;
      setHighlightPickerTarget({ paragraphIndex: startInfo.paragraphIndex, text });
    }, 460);
  };

  const handleArticlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const startInfo = longPressStartRef.current;
    if (!startInfo) return;
    const dx = Math.abs(e.clientX - startInfo.x);
    const dy = Math.abs(e.clientY - startInfo.y);
    if (dx > 10 || dy > 10) {
      cancelLongPress();
    }
  };

  const handleSaveHighlight = async (color: HighlightColor, note: string) => {
    if (!highlightPickerTarget) return;
    const { paragraphIndex, text } = highlightPickerTarget;
    try {
      const updated = await FenrirDB.upsertBookHighlight(book.id, {
        chapterIndex: currentChapterIndex,
        chapterTitle: chapterTitle || `Bölüm ${currentChapterIndex + 1}`,
        paragraphIndex,
        excerpt: text.slice(0, 320),
        color,
        note: note || undefined
      });
      setHighlights(updated);
      onBookHighlightsChange?.(updated);
      setHighlightPickerTarget(null);
      onShowToast('Paragraf yer imi kaydedildi.');
    } catch {
      onShowToast('Yer imi kaydedilemedi.', true);
    }
  };

  const handleRemoveHighlight = async () => {
    if (!highlightPickerTarget) return;
    const { paragraphIndex } = highlightPickerTarget;
    try {
      const updated = await FenrirDB.removeBookHighlight(
        book.id,
        currentChapterIndex,
        paragraphIndex
      );
      setHighlights(updated);
      onBookHighlightsChange?.(updated);
      setHighlightPickerTarget(null);
      onShowToast('Yer imi kaldırıldı.');
    } catch {
      onShowToast('Yer imi kaldırılamadı.', true);
    }
  };

  const handleContentClick = (e: React.MouseEvent<HTMLElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }

    const target = e.target as HTMLElement;
    const link = target.closest('a');
    if (link) {
      const href = link.getAttribute('href') || '';
      if (href.startsWith('#') && contentRef.current) {
        const anchorTarget = contentRef.current.querySelector(`[id="${CSS.escape(href.slice(1))}"]`);
        if (anchorTarget) {
          e.preventDefault();
          anchorTarget.scrollIntoView({ behavior: 'smooth' });
        }
        return;
      }
      if (href.startsWith('http://') || href.startsWith('https://')) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
        return;
      }
      e.preventDefault();
      return;
    }

    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      return;
    }
    setBarsHidden((prev) => !prev);
  };

  return (
    <section
      className={`min-h-dvh flex flex-col select-text transition-colors duration-200 ${
        isOled ? 'bg-black' : 'oblivion-backdrop'
      }`}
      aria-label="Okuma Ekranı"
    >
      {/* Top Reader Nav */}
      <header
        ref={headerRef}
        className={`fixed top-0 left-0 right-0 z-30 h-[calc(56px+var(--safe-top))] pt-[var(--safe-top)] backdrop-blur-xl border-b px-2 sm:px-4 flex items-center gap-2 transition-transform duration-250 ${
          isOled
            ? 'bg-black/95 border-[#1E1A2D]'
            : 'bg-[#09080E]/90 border-[#2A2442]'
        } ${
          barsHidden ? '-translate-y-full pointer-events-none' : 'translate-y-0'
        }`}
      >
        <button
          type="button"
          onClick={() => void handleBack()}
          aria-label="Kütüphaneye dön"
          title="Kütüphaneye dön"
          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#E2E8F0] hover:bg-[#1A172B] transition-colors shrink-0"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div className="flex-1 min-w-0">
          <div className="text-[11px] text-[#94A3B8] truncate">{book.title}</div>
          <div className="font-brand-gothic text-sm font-semibold text-[#E2E8F0] truncate">
            {displayedTitle}
          </div>
        </div>

        <div className="relative flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleInstantTranslate}
            aria-pressed={instantTranslateEnabled}
            aria-label="Anlık Çeviri"
            title={
              instantTranslateEnabled
                ? 'Anlık Çeviri Açık (Kapatmak için dokunun)'
                : 'Anlık Çeviri (Çevrilmemiş bölümleri Google ile anında Türkçeye çevir)'
            }
            className={`relative min-h-[40px] px-2 sm:px-2.5 rounded-full inline-flex items-center justify-center gap-1.5 text-xs font-medium transition-colors ${
              instantTranslateEnabled
                ? 'text-[#E9D5FF] bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 shadow-[0_0_10px_rgba(139,92,246,0.28)]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] border border-transparent'
            }`}
          >
            {instantTranslateEnabled && instantStatus === 'loading' ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#C4B5FD] shrink-0" aria-hidden="true" />
            ) : (
              <Languages className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden md:inline whitespace-nowrap">Anlık Çeviri</span>
          </button>

          <button
            type="button"
            onClick={toggleFontFamily}
            aria-label="Yazı tipini değiştir"
            title={useSerif ? 'Düz yazı tipine geç' : 'Kitap yazı tipine geç'}
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            <Type className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onChangeFontSize(-1)}
            aria-label="Yazıyı küçült"
            title="Yazıyı küçült"
            className="min-h-[40px] min-w-[36px] rounded-full text-xs font-bold text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            A-
          </button>

          <button
            type="button"
            onClick={() => onChangeFontSize(1)}
            aria-label="Yazıyı büyüt"
            title="Yazıyı büyüt"
            className="min-h-[40px] min-w-[36px] rounded-full text-xs font-bold text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            A+
          </button>

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Kitap içinde ara"
            title="Kitap İçi Arama"
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setThemeMenuOpen((prev) => !prev)}
            aria-expanded={themeMenuOpen}
            aria-label="Okuyucu menüsü"
            title={isOled ? 'Okuyucu Menüsü · Tam Siyah (OLED)' : 'Okuyucu Menüsü · Oblivion Mor'}
            className={`relative min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center transition-colors ${
              themeMenuOpen || isOled || retranslatingChapter
                ? 'text-[#A855F7] bg-[#8B5CF6]/15'
                : 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B]'
            }`}
          >
            {retranslatingChapter ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#C4B5FD]" />
            ) : isOled ? (
              <Moon className="w-4 h-4" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            {chapterHasOriginal && !retranslatingChapter && (
              <span
                className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#A855F7]"
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              const activeSession = ttsSnapshot.session;
              if (activeSession && activeSession.bookId === book.id) {
                if (!ttsSnapshot.playerVisible) {
                  GlobalTts.setPlayerExpanded(true);
                } else {
                  GlobalTts.setPlayerExpanded(!ttsSnapshot.playerExpanded);
                }
                return;
              }
              if (activeSession && activeSession.status !== 'stopped') {
                // Keep another playing/paused book uninterrupted and expand its player
                GlobalTts.setPlayerExpanded(true);
                return;
              }
              GlobalTts.syncViewChapterForActiveBook({
                book,
                chaptersList: chaptersListRef.current,
                chapterIndex: currentChapterIndexRef.current,
                chapterTitle: displayedTitle,
                paragraphs: paragraphTextsRef.current,
                startParagraphIndex: getFirstVisibleParagraphIndex(),
                coverSrc: resolvedCoverUrl
              });
              GlobalTts.setPlayerExpanded(true);
            }}
            aria-label="Sesli Okuma"
            title="Sesli Okuma"
            className={`min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center transition-colors ${
              ttsSnapshot.playerVisible || ttsStatus === 'playing'
                ? 'text-[#A855F7] bg-[#8B5CF6]/20 shadow-[0_0_12px_rgba(139,92,246,0.3)]'
                : 'text-[#E2E8F0] hover:bg-[#1A172B]'
            }`}
          >
            <Headphones className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Bölümler listesi"
            title="Bölümler"
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            <List className="w-5 h-5" />
          </button>

          {themeMenuOpen && (
            <div
              role="menu"
              aria-label="Okuyucu Menüsü"
              className="absolute right-0 top-[calc(100%+8px)] w-64 rounded-2xl bg-[#12101E]/96 backdrop-blur-xl border border-[#2A2442] shadow-[0_12px_36px_rgba(0,0,0,0.65)] p-1.5 z-40 space-y-1"
            >
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Okuma Teması
              </div>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={readerTheme === 'oblivion'}
                onClick={() => handleSelectReaderTheme('oblivion')}
                className={`w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                  readerTheme === 'oblivion'
                    ? 'bg-[#8B5CF6]/20 border border-[#8B5CF6]/50 text-[#E2E8F0]'
                    : 'border border-transparent text-[#CBD5E1] hover:bg-[#1A172B]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <span
                    className="w-4 h-4 rounded-full bg-gradient-to-br from-[#8B5CF6] to-[#12101E] border border-[#A855F7]/70 shrink-0"
                    aria-hidden="true"
                  />
                  <span>Oblivion Mor</span>
                </span>
                {readerTheme === 'oblivion' && <Check className="w-3.5 h-3.5 text-[#A855F7]" />}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={readerTheme === 'oled'}
                onClick={() => handleSelectReaderTheme('oled')}
                className={`w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                  readerTheme === 'oled'
                    ? 'bg-[#8B5CF6]/20 border border-[#8B5CF6]/50 text-[#E2E8F0]'
                    : 'border border-transparent text-[#CBD5E1] hover:bg-[#1A172B]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <span
                    className="w-4 h-4 rounded-full bg-black border border-[#475569] shrink-0"
                    aria-hidden="true"
                  />
                  <span>Tam Siyah (OLED)</span>
                </span>
                {readerTheme === 'oled' && <Check className="w-3.5 h-3.5 text-[#A855F7]" />}
              </button>

              <div className="my-1 border-t border-[#2A2442]/80" />
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                İlerleme & Kurtarma
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setThemeMenuOpen(false);
                  setHistoryModalOpen(true);
                }}
                className="w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs font-medium text-[#E2E8F0] hover:bg-[#8B5CF6]/20 border border-transparent hover:border-[#8B5CF6]/45 transition-colors"
              >
                <History className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                <span>Son Okuma Konumları / Kurtar</span>
              </button>

              <div className="my-1 border-t border-[#2A2442]/80" />
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Çeviri
              </div>

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={instantTranslateEnabled}
                onClick={() => {
                  handleToggleInstantTranslate();
                  setThemeMenuOpen(false);
                }}
                className={`w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                  instantTranslateEnabled
                    ? 'bg-[#8B5CF6]/20 border border-[#8B5CF6]/50 text-[#E2E8F0]'
                    : 'border border-transparent text-[#CBD5E1] hover:bg-[#1A172B]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Languages className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                  <span>Anlık Çeviri (Google)</span>
                </span>
                <span
                  className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${
                    instantTranslateEnabled
                      ? 'bg-[#8B5CF6]/30 text-[#E9D5FF]'
                      : 'bg-[#1A172B] text-[#94A3B8]'
                  }`}
                >
                  {instantTranslateEnabled ? 'Açık' : 'Kapalı'}
                </span>
              </button>

              {retranslatingChapter ? (
                <div className="rounded-xl bg-[#8B5CF6]/15 border border-[#8B5CF6]/45 px-2.5 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-[#E9D5FF] min-w-0">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A855F7] shrink-0" aria-hidden="true" />
                      <span className="truncate">Yeniden çevriliyor...</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelRetranslateCurrentChapter}
                      className="shrink-0 px-2 py-0.5 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-[11px] font-medium text-rose-200 transition-colors"
                    >
                      İptal
                    </button>
                  </div>
                  {retranslateStatusText && retranslateStatusText !== 'Yeniden çevriliyor...' && (
                    <div className="text-[11px] text-[#C4B5FD] leading-snug">
                      {retranslateStatusText}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  disabled={revertingOriginal}
                  onClick={() => void handleRetranslateCurrentChapter()}
                  className="w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs font-medium text-[#E2E8F0] hover:bg-[#8B5CF6]/20 border border-transparent hover:border-[#8B5CF6]/45 disabled:opacity-60 transition-colors"
                >
                  <RefreshCw className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                  <span>Bu Bölümü Yeniden Çevir</span>
                </button>
              )}

              {retranslateError && (
                <div
                  role="alert"
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-400/35 text-[11px] text-rose-200 leading-snug"
                >
                  {retranslateError}
                </div>
              )}

              {chapterIsPermanentlyTranslated && chapterHasOriginal && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={retranslatingChapter || (forcedOriginalInstantActive && instantStatus === 'loading')}
                  onClick={() => void handleInstantTranslateFromOriginal()}
                  className="w-full min-h-[34px] px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-left text-[11px] font-medium text-[#C4B5FD] hover:text-[#F3E8FF] hover:bg-[#1A172B] disabled:opacity-50 transition-colors"
                >
                  <Languages className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                  <span>Orijinalden Google ile Çevir (Anlık)</span>
                </button>
              )}

              {chapterHasOriginal && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={revertingOriginal || retranslatingChapter}
                  onClick={() => void handleRevertToOriginal()}
                  className="w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs font-medium text-[#E2E8F0] hover:bg-[#8B5CF6]/20 border border-transparent hover:border-[#8B5CF6]/45 disabled:opacity-60 transition-colors"
                >
                  <RotateCcw
                    className={`w-4 h-4 text-[#A855F7] shrink-0 ${
                      revertingOriginal ? 'animate-spin' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>Orijinal Metne Dön</span>
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main
        onClick={(e) => {
          if (themeMenuOpen) setThemeMenuOpen(false);
          handleContentClick(e);
        }}
        className={`flex-1 w-full max-w-[720px] mx-auto px-5 sm:px-8 pt-[calc(56px+var(--safe-top)+28px)] ${
          ttsSnapshot.playerVisible && !ttsSnapshot.playerExpanded
            ? 'pb-[calc(148px+var(--safe-bottom)+48px)]'
            : 'pb-[calc(76px+var(--safe-bottom)+48px)]'
        }`}
      >
        <div
          className={`mb-6 pb-3.5 border-b space-y-2 ${
            isOled ? 'border-[#1E1A2D]' : 'border-[#2A2442]'
          }`}
        >
          <h1 className="font-brand-gothic text-xl sm:text-2xl font-bold text-[#E2E8F0] leading-snug">
            {displayedTitle}
          </h1>

          {/* Non-intrusive Instant Translation Status / One-Tap Original-Translated Toggle */}
          {isInstantModeApplicable && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex flex-wrap items-center justify-between gap-2 pt-0.5"
            >
              {instantStatus === 'loading' ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#C4B5FD]">
                  <Loader2 className="w-3 h-3 animate-spin text-[#A855F7]" aria-hidden="true" />
                  <span>
                    {forcedOriginalInstantActive
                      ? 'Orijinalden anlık çevriliyor (Google)...'
                      : 'Anlık çevriliyor (Google)...'}
                  </span>
                </span>
              ) : instantStatus === 'ready' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8]">
                    <Languages className="w-3 h-3 text-[#A855F7]" aria-hidden="true" />
                    <span>
                      {forcedOriginalInstantActive
                        ? 'Orijinalden Google (Anlık)'
                        : instantProvider === 'fallback'
                        ? 'Anlık Çeviri (Yedek)'
                        : 'Anlık Çeviri (Google)'}
                    </span>
                  </span>
                  <div className="inline-flex items-center rounded-lg bg-[#0D0B16] border border-[#2A2442] p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewOriginalWhileInstantOn(true)}
                      className={`min-h-[26px] px-2.5 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                        viewOriginalWhileInstantOn
                          ? 'bg-[#8B5CF6]/25 text-[#F3E8FF] border border-[#8B5CF6]/45'
                          : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                      }`}
                    >
                      {forcedOriginalInstantActive ? 'Kayıtlı Çeviri' : 'Orijinal'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewOriginalWhileInstantOn(false)}
                      className={`min-h-[26px] px-2.5 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                        !viewOriginalWhileInstantOn
                          ? 'bg-[#8B5CF6]/25 text-[#F3E8FF] border border-[#8B5CF6]/45'
                          : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                      }`}
                    >
                      Anlık Çeviri
                    </button>
                  </div>
                </div>
              ) : instantStatus === 'error' ? (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-200">
                  <span>{instantError || 'Anlık çeviri yapılamadı.'}</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (forcedOriginalInstantActive) {
                        void handleInstantTranslateFromOriginal();
                      } else {
                        setInstantRetryNonce((n) => n + 1);
                      }
                    }}
                    className="min-h-[26px] px-2 py-0.5 rounded-md bg-amber-500/18 hover:bg-amber-500/28 border border-amber-400/40 text-[11px] font-medium text-amber-100 transition-colors"
                  >
                    Tekrar Dene
                  </button>
                </div>
              ) : null}
            </div>
          )}

          {readingEstimate.label && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] sm:text-xs text-[#94A3B8] tabular-nums">
              <span className="inline-flex items-center gap-1.5 text-[#CBD5E1]">
                <Clock className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                <span>
                  {readingEstimate.totalWords.toLocaleString('tr-TR')} kelime · {ttsRate}x hızda
                  kalan: <strong className="text-[#E2E8F0]">{readingEstimate.label}</strong>
                </span>
              </span>
              <span className="inline-flex items-center gap-1 text-[#94A3B8]/85">
                <Bookmark className="w-3 h-3 text-[#8B5CF6]" aria-hidden="true" />
                <span>
                  Paragrafa basılı tutarak yer imi ekle
                  {currentChapterHighlightCount > 0
                    ? ` (${currentChapterHighlightCount} yer imi)`
                    : ''}
                </span>
              </span>
            </div>
          )}
        </div>

        {/* 24h+ Pause Series-Style Audio Recap Card */}
        {recapIntroVisible && (
          <div
            onClick={(e) => e.stopPropagation()}
            className={`mb-6 rounded-2xl border p-4 space-y-3 backdrop-blur-md transition-all ${
              isOled
                ? 'bg-[#09080E]/95 border-[#8B5CF6]/45'
                : 'bg-[#12101E]/88 border-[#8B5CF6]/45 shadow-[0_0_24px_rgba(139,92,246,0.2)]'
            }`}
            role="region"
            aria-label="Önceki Bölümde Neler Oldu Sesli Özeti"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#8B5CF6]/30 to-[#A855F7]/20 border border-[#8B5CF6]/45 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4 text-[#C4B5FD]" aria-hidden="true" />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-brand-gothic text-sm font-bold text-[#E2E8F0]">
                      Önceki Bölümde Neler Oldu? (Sesli Özet)
                    </h2>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 text-[#C4B5FD]">
                      {recapCheckRef.current.gapLabel}
                    </span>
                  </div>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    {recapIntroPlaying
                      ? 'Sesli özet oynatılıyor — bitince kaldığınız yerden normal sesli okumaya geçilecek.'
                      : 'Uzun aranın ardından olay örgüsünü 3 cümlede dinleyip kaldığınız yerden devam edin.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                aria-label="Özet kartını kapat"
                onClick={() => {
                  handleStopRecapIntro();
                  setRecapIntroVisible(false);
                }}
                className="min-h-[34px] min-w-[34px] rounded-lg text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] inline-flex items-center justify-center shrink-0 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {recapIntroData && (
              <div className="rounded-xl bg-[#09080E]/80 border border-[#2A2442] px-3.5 py-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-[#C4B5FD]">
                  {recapIntroData.chapterLabel}
                </div>
                <p className="text-xs text-[#CBD5E1] leading-relaxed">
                  {recapIntroData.summaryText}
                </p>
              </div>
            )}

            {recapIntroError && (
              <div className="text-xs text-red-300">{recapIntroError}</div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={recapIntroLoading}
                onClick={() => void handleListenRecapIntro()}
                className={`min-h-[40px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-white inline-flex items-center gap-2 transition-all ${
                  recapIntroPlaying
                    ? 'bg-amber-600/85 hover:bg-amber-600 shadow-[0_0_16px_rgba(245,158,11,0.3)]'
                    : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] shadow-[0_0_18px_rgba(139,92,246,0.35)]'
                } disabled:opacity-60`}
              >
                {recapIntroLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Özet Hazırlanıyor...</span>
                  </>
                ) : recapIntroPlaying ? (
                  <>
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>Özeti Durdur</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4" />
                    <span>Özeti Dinle</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  handleStopRecapIntro();
                  setRecapIntroVisible(false);
                }}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B]/80 hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#CBD5E1] transition-colors"
              >
                Atla ve Oku
              </button>
            </div>
          </div>
        )}

        <article
          ref={contentRef}
          style={{ fontSize: `${fontSize}px` }}
          onPointerDown={handleArticlePointerDown}
          onPointerMove={handleArticlePointerMove}
          onPointerUp={cancelLongPress}
          onPointerCancel={cancelLongPress}
          className={`reader-content ${useSerif ? 'font-reader-serif' : 'font-reader-sans'}`}
          dangerouslySetInnerHTML={{
            __html: renderedChapterHtml
          }}
        />
      </main>

      {/* Bottom Footer */}
      <footer
        className={`fixed bottom-0 left-0 right-0 z-30 min-h-[calc(58px+var(--safe-bottom))] px-4 pt-2 pb-[calc(10px+var(--safe-bottom))] backdrop-blur-xl border-t flex flex-col gap-2 transition-transform duration-250 ${
          isOled
            ? 'bg-black/95 border-[#1E1A2D]'
            : 'bg-[#09080E]/92 border-[#2A2442]'
        } ${
          barsHidden ? 'translate-y-full pointer-events-none' : 'translate-y-0'
        }`}
      >
        <div className="w-full max-w-[720px] mx-auto flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 min-w-0">
            <button
              type="button"
              disabled={currentChapterIndex === 0}
              onClick={() => void handlePrevChapter()}
              className="min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-lg bg-[#12101E] hover:bg-[#1A172B] border border-[#2A2442] disabled:opacity-35 disabled:cursor-not-allowed text-xs sm:text-sm font-medium text-[#E2E8F0] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Önceki</span>
            </button>

            <button
              type="button"
              disabled={currentChapterIndex >= chaptersList.length - 1}
              onClick={() => void handleNextChapter()}
              className="min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-lg bg-[#12101E] hover:bg-[#1A172B] border border-[#2A2442] disabled:opacity-35 disabled:cursor-not-allowed text-xs sm:text-sm font-medium text-[#E2E8F0] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
            >
              <span>Sonraki</span>
              <ChevronRight className="w-4 h-4" />
            </button>

            <span className="text-xs sm:text-sm text-[#94A3B8] tabular-nums ml-0.5 truncate">
              {currentChapterIndex + 1} / {chaptersList.length}
            </span>

            {readingEstimate.label && (
              <span
                title={`Aktif bölüm (${readingEstimate.totalWords} kelime, ${ttsRate}x hız) tahmini kalan süre`}
                className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium text-[#C4B5FD] tabular-nums whitespace-nowrap px-2 py-0.5 rounded-md bg-[#8B5CF6]/12 border border-[#8B5CF6]/25"
              >
                <Clock className="w-3 h-3 text-[#A855F7]" aria-hidden="true" />
                <span>{readingEstimate.label}</span>
              </span>
            )}

            {ttsSnapshot.sleepTimerMode !== 'off' && (
              <button
                type="button"
                onClick={() => GlobalTts.setPlayerExpanded(true)}
                title="Uyku zamanlayıcısı aktif"
                className="min-h-[28px] px-2 py-0.5 rounded-md bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 text-[11px] font-medium text-[#C4B5FD] inline-flex items-center gap-1 tabular-nums shrink-0"
              >
                <Moon className="w-3 h-3" />
                <span>
                  {ttsSnapshot.sleepTimerMode === 'chapter'
                    ? 'Bölüm sonu'
                    : `${String(Math.floor(ttsSnapshot.sleepRemainingSec / 60)).padStart(2, '0')}:${String(
                        ttsSnapshot.sleepRemainingSec % 60
                      ).padStart(2, '0')}`}
                </span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              void saveCurrentProgress().finally(() => onOpenEditor());
            }}
            aria-label="Kitap ve terim editörünü aç"
            title="Bölüm ve Terim Editörü"
            className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#12101E] hover:bg-[#1A172B] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#A855F7]" />
            <span>Editör</span>
          </button>
        </div>
      </footer>

      <ChaptersDrawer
        open={drawerOpen}
        chapters={chaptersList}
        currentChapterIndex={currentChapterIndex}
        readChapters={readChapters}
        onClose={() => setDrawerOpen(false)}
        onSelectChapter={(idx) => {
          if (scrollSaveTimerRef.current) {
            window.clearTimeout(scrollSaveTimerRef.current);
            scrollSaveTimerRef.current = null;
          }
          const snap = GlobalTts.getSnapshot();
          const keepPlaying = Boolean(
            snap.session && snap.session.bookId === book.id && snap.session.status === 'playing'
          );
          FenrirDB.touchBookActivity(book.id);
          void saveCurrentProgress(0, 0, {
            chapterIndexOverride: idx,
            chapterTitleOverride: chaptersListRef.current[idx]?.title || `Bölüm ${idx + 1}`,
            explicitReset: idx === 0
          });
          void loadChapter(idx, 0, 0, keepPlaying, false, true, false);
        }}
        onToggleChapterRead={(idx, nextRead) => void markChapterAsRead(idx, nextRead)}
        onMarkPreviousRead={(upToIdx) => void handleMarkPreviousRead(upToIdx)}
      />

      <BookSearchModal
        open={searchOpen}
        bookId={book.id}
        bookTitle={book.title}
        totalChapters={chaptersList.length}
        onClose={() => setSearchOpen(false)}
        onJumpToMatch={(chIdx, pIdx) => handleJumpToChapterParagraph(chIdx, pIdx)}
      />

      <HighlightPickerModal
        open={Boolean(highlightPickerTarget)}
        paragraphText={highlightPickerTarget?.text || ''}
        existingHighlight={selectedParagraphHighlight}
        onSave={(color, note) => void handleSaveHighlight(color, note)}
        onRemove={() => void handleRemoveHighlight()}
        onPlayFromHere={() => {
          if (!highlightPickerTarget) return;
          const idx = highlightPickerTarget.paragraphIndex;
          setHighlightPickerTarget(null);
          if (!FenrirTTS.isSupported()) {
            onShowToast('Bu tarayıcı sesli okumayı desteklemiyor.', true);
            return;
          }
          void GlobalTts.openOrStartBookChapter({
            book,
            chaptersList: chaptersListRef.current,
            chapterIndex: currentChapterIndexRef.current,
            chapterTitle: displayedTitle,
            paragraphs: paragraphTextsRef.current,
            startParagraphIndex: idx,
            coverSrc: resolvedCoverUrl,
            expandPlayer: true,
            autoPlay: true
          });
        }}
        onClose={() => setHighlightPickerTarget(null)}
      />

      <ProgressHistoryModal
        open={historyModalOpen}
        bookId={book.id}
        bookTitle={book.title}
        totalChapters={chaptersList.length}
        currentChapterIndex={currentChapterIndex}
        currentScrollPercent={scrollRatioState}
        currentParagraphIndex={
          activeParagraphIndexRef.current >= 0
            ? activeParagraphIndexRef.current
            : getFirstVisibleParagraphIndex()
        }
        onSelectEntry={async (entry: ProgressHistoryEntry) => {
          if (scrollSaveTimerRef.current) {
            window.clearTimeout(scrollSaveTimerRef.current);
            scrollSaveTimerRef.current = null;
          }
          const restored = await FenrirDB.restoreProgressFromHistoryEntry(book.id, entry.id);
          if (restored) {
            authoritativeProgressRef.current = restored;
          }
          setHistoryModalOpen(false);
          if (GlobalTts.getSnapshot().session?.bookId === book.id) {
            GlobalTts.stop();
          }
          await loadChapter(
            entry.chapterIndex,
            entry.scrollPercent,
            entry.paragraphIndex,
            false,
            true,
            true,
            true
          );
          onShowToast(
            `Okuma konumu kurtarıldı: Bölüm ${entry.chapterIndex + 1} · Paragraf ${entry.paragraphIndex + 1}`
          );
        }}
        onResetProgress={async () => {
          if (scrollSaveTimerRef.current) {
            window.clearTimeout(scrollSaveTimerRef.current);
            scrollSaveTimerRef.current = null;
          }
          const firstTitle = chaptersListRef.current[0]?.title || 'Bölüm 1';
          const resetRec = await FenrirDB.resetReadingProgress(book.id, firstTitle);
          authoritativeProgressRef.current = resetRec;
          setHistoryModalOpen(false);
          if (GlobalTts.getSnapshot().session?.bookId === book.id) {
            GlobalTts.stop();
          }
          await loadChapter(0, 0, 0, false, false, true, true);
          onShowToast('Okuma ilerlemesi 1. bölüme sıfırlandı.');
        }}
        onClose={() => setHistoryModalOpen(false)}
      />
    </section>
  );
}
