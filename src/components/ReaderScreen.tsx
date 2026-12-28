import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react';
import {
  AlignJustify,
  AlignLeft,
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Headphones,
  History,
  Languages,
  List,
  Loader2,
  Minus,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows2,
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
  subscribeGlobalTtsChapterAutoAdvanced,
  type GlobalTtsSnapshot
} from '../services/globalTts';
import { countWordsInText } from '../services/bookSearch';
import {
  clearInstantTranslationCacheForChapter,
  getCachedInstantTranslationForChapter,
  getInstantTranslationForChapter,
  isChapterForcedOriginalMode,
  isChapterPermanentlyTranslated,
  isInstantTranslateEnabled,
  prefetchInstantTranslation,
  setChapterForcedOriginalMode,
  setInstantTranslateEnabled,
  subscribeForcedOriginalMode,
  subscribeInstantTranslate,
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
import {
  addReadingSeconds,
  recordChapterRead
} from '../services/readingStats';
import * as FenrirDB from '../services/db';
import type {
  Book,
  BookHighlight,
  ChapterContent,
  ChapterMeta,
  HighlightColor,
  ProgressHistoryEntry,
  ReadingProgressRecord,
  TtsStatus
} from '../types';
import { useBackHistory } from '../utils/backHistory';
import { sanitizeChapterHtml } from '../utils/htmlSanitizer';
import {
  formatTypographyDecimalTr,
  getReaderMarginClasses,
  isDefaultReaderTypography,
  READER_LINE_HEIGHT_MAX,
  READER_LINE_HEIGHT_MIN,
  READER_LINE_HEIGHT_STEP,
  READER_PARAGRAPH_GAP_MAX,
  READER_PARAGRAPH_GAP_MIN,
  READER_PARAGRAPH_GAP_STEP,
  resetReaderTypography,
  updateReaderTypography,
  useReaderTypography,
  type ReaderMarginPreset
} from '../utils/readerTypography';
import { useBookCoverPalette } from '../utils/bookPalette';
import {
  decorateSystemBoxesInHtml,
  setSystemBoxEnabled,
  useSystemBoxEnabled
} from '../utils/systemBox';
import { useAppTheme, type AppTheme } from '../utils/theme';
import { useBookCoverUrl } from '../utils/useBookCoverUrl';
import { BookSearchModal } from './BookSearchModal';
import { ChaptersDrawer } from './ChaptersDrawer';
import { HighlightPickerModal } from './HighlightPickerModal';
import { ProgressHistoryModal } from './ProgressHistoryModal';
import { QuoteCardModal } from './QuoteCardModal';

export interface ReaderJumpTarget {
  chapterIndex: number;
  paragraphIndex: number;
  scrollPercent?: number;
  flash?: boolean;
}

export interface ReaderBackSlideState {
  active: boolean;
  progress: number;
  transition: string;
}

interface ReaderScreenProps {
  book: Book;
  chaptersList: ChapterMeta[];
  initialTarget?: ReaderJumpTarget | null;
  fontSize: number;
  onChangeFontSize: (delta: number) => void;
  onBackToLibrary: () => void;
  onOpenBookDetail?: () => void;
  onBackSlideUpdate?: (state: ReaderBackSlideState) => void;
  onOpenEditor: () => void;
  onBookReadChaptersChange: (readChapters: number[]) => void;
  onBookHighlightsChange?: (highlights: BookHighlight[]) => void;
  onChaptersListUpdated?: (chapters: ChapterMeta[]) => void;
  onBarsHiddenChange?: (hidden: boolean) => void;
  onThemeChange?: (isOled: boolean) => void;
  onShowToast: (message: string, isError?: boolean) => void;
}

const FONT_FAMILY_KEY = 'fenrir_reader_font_family';
const PARALLEL_TRANSLATE_VIEW_KEY = 'oblivion_parallel_translate_view';

const PARALLEL_BLOCK_BASE_CLASS =
  'mt-2 mb-[1.35rem] pl-3 border-l-2 opacity-70 leading-[1.65] font-normal select-text break-words';

const PARALLEL_BLOCK_THEME_CLASSES: Record<AppTheme, string> = {
  oblivion: 'text-[#94A3B8] border-[#8B5CF6]/55',
  oled: 'text-[#94A3B8] border-[#A855F7]/50',
  cream: 'text-[#6B6056] border-[#7C3AED]/45',
  'neon-green': 'text-[#8AA696] border-[#00E676]/50'
};

function normalizeComparableText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function extractParagraphTextsFromHtml(rawHtml: string): string[] {
  if (!rawHtml || !rawHtml.trim() || typeof document === 'undefined') return [];

  const sanitized = sanitizeChapterHtml(rawHtml, {
    allowInternalImageRefs: false,
    allowLocalBlobUrls: false
  });
  const template = document.createElement('template');
  template.innerHTML = sanitized;

  const candidates = Array.from(
    template.content.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote')
  ).filter((node) => {
    if (node.parentElement?.closest('blockquote, li') && node.tagName === 'P') {
      return false;
    }
    return (node.textContent || '').trim().length > 0;
  });

  if (candidates.length > 0) {
    return candidates
      .map((node) => normalizeComparableText(node.textContent || ''))
      .filter((t) => t.length > 0);
  }

  const plainText = (template.content.textContent || '').trim();
  if (!plainText) return [];
  return plainText
    .split(/\r?\n+/)
    .map((line) => normalizeComparableText(line))
    .filter((line) => line.length > 0);
}

function formatEstimatedTime(minutesExact: number, remainingWords: number): string {
  if (remainingWords <= 0) return 'Bölüm sonu';
  if (minutesExact < 1) return '< 1 dk';
  const rounded = Math.round(minutesExact);
  if (rounded < 60) return `~${rounded} dk`;
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `~${hours} sa ${mins} dk` : `~${hours} sa`;
}

async function resolveHtmlWithInternalImages(
  rawHtml: string
): Promise<{ html: string; blobUrls: string[] }> {
  let resolvedHtml = rawHtml || '';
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

  const html = sanitizeChapterHtml(resolvedHtml, {
    allowInternalImageRefs: false,
    allowLocalBlobUrls: true,
    allowedBlobUrls: new Set(createdBlobUrls)
  });

  return { html, blobUrls: createdBlobUrls };
}

interface ReaderTtsUiState {
  playerVisible: boolean;
  playerExpanded: boolean;
  rate: number;
  voiceURI: string;
  wakeCheckActive: boolean;
  sessionBookId: string | null;
  sessionChapterIndex: number;
  sessionStatus: TtsStatus;
}

function pickReaderTtsUiState(snap: GlobalTtsSnapshot): ReaderTtsUiState {
  return {
    playerVisible: snap.playerVisible,
    playerExpanded: snap.playerExpanded,
    rate: snap.rate,
    voiceURI: snap.voiceURI,
    wakeCheckActive: snap.wakeCheckActive,
    sessionBookId: snap.session?.bookId ?? null,
    sessionChapterIndex: snap.session?.chapterIndex ?? -1,
    sessionStatus: snap.session?.status ?? 'stopped'
  };
}

function isSameReaderTtsUiState(a: ReaderTtsUiState, b: ReaderTtsUiState): boolean {
  return (
    a.playerVisible === b.playerVisible &&
    a.playerExpanded === b.playerExpanded &&
    a.rate === b.rate &&
    a.voiceURI === b.voiceURI &&
    a.wakeCheckActive === b.wakeCheckActive &&
    a.sessionBookId === b.sessionBookId &&
    a.sessionChapterIndex === b.sessionChapterIndex &&
    a.sessionStatus === b.sessionStatus
  );
}

const ReaderSleepTimerBadge = memo(function ReaderSleepTimerBadge() {
  const [sleepState, setSleepState] = useState(() => {
    const snap = getGlobalTtsSnapshot();
    return {
      mode: snap.sleepTimerMode,
      remainingSec: snap.sleepRemainingSec
    };
  });

  useEffect(() => {
    const sync = () => {
      const snap = getGlobalTtsSnapshot();
      setSleepState((prev) =>
        prev.mode === snap.sleepTimerMode && prev.remainingSec === snap.sleepRemainingSec
          ? prev
          : { mode: snap.sleepTimerMode, remainingSec: snap.sleepRemainingSec }
      );
    };
    sync();
    return subscribeGlobalTts(sync);
  }, []);

  if (sleepState.mode === 'off') return null;

  return (
    <button
      type="button"
      onClick={() => GlobalTts.setPlayerExpanded(true)}
      title="Uyku zamanlayıcısı aktif"
      className="min-h-[28px] px-2 py-0.5 rounded-md bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 text-[11px] font-medium text-[#C4B5FD] inline-flex items-center gap-1 tabular-nums shrink-0"
    >
      <Moon className="w-3 h-3" />
      <span>
        {sleepState.mode === 'chapter'
          ? 'Bölüm sonu'
          : `${String(Math.floor(sleepState.remainingSec / 60)).padStart(2, '0')}:${String(
              sleepState.remainingSec % 60
            ).padStart(2, '0')}`}
      </span>
    </button>
  );
});

export function ReaderScreen({
  book,
  chaptersList,
  initialTarget = null,
  fontSize,
  onChangeFontSize,
  onBackToLibrary,
  onOpenBookDetail,
  onBackSlideUpdate,
  onOpenEditor,
  onBookReadChaptersChange,
  onBookHighlightsChange,
  onChaptersListUpdated,
  onBarsHiddenChange,
  onThemeChange,
  onShowToast
}: ReaderScreenProps) {
  const resolvedCoverUrl = useBookCoverUrl(book);
  const [ttsUiState, setTtsUiState] = useState<ReaderTtsUiState>(() =>
    pickReaderTtsUiState(getGlobalTtsSnapshot())
  );

  const [currentChapterIndex, setCurrentChapterIndex] = useState(() => {
    const initialSnap = getGlobalTtsSnapshot();
    const initialActiveSession =
      initialSnap.session &&
      initialSnap.session.bookId === book.id &&
      (initialSnap.session.status === 'playing' ||
        initialSnap.session.status === 'paused' ||
        initialSnap.wakeCheckActive)
        ? initialSnap.session
        : null;
    const raw =
      initialTarget && typeof initialTarget.chapterIndex === 'number'
        ? initialTarget.chapterIndex
        : initialActiveSession
        ? initialActiveSession.chapterIndex
        : book.currentChapterIndex || 0;
    return Math.max(0, Math.min(chaptersList.length - 1, raw));
  });
  const [chapterTitle, setChapterTitle] = useState('');
  const [chapterHtml, setChapterHtml] = useState('');
  const [chapterHasOriginal, setChapterHasOriginal] = useState(false);
  const [currentChapterMetaIndex, setCurrentChapterMetaIndex] = useState<number | null>(null);
  const [chapterLoadNonce, setChapterLoadNonce] = useState(0);
  const [chapterOriginalContent, setChapterOriginalContent] = useState<string | null>(null);
  const [chapterOriginalLoading, setChapterOriginalLoading] = useState(false);
  const [chapterIsPermanentlyTranslated, setChapterIsPermanentlyTranslated] = useState(false);
  const [retranslatingChapter, setRetranslatingChapter] = useState(false);
  const [retranslateStatusText, setRetranslateStatusText] = useState<string | null>(null);
  const [retranslateError, setRetranslateError] = useState<string | null>(null);
  const [forcedOriginalInstantActive, setForcedOriginalInstantActive] = useState(false);
  const activeChapterBlobUrlsRef = useRef<Set<string>>(new Set());
  const adjacentChapterCacheRef = useRef<
    Map<number, NonNullable<Awaited<ReturnType<typeof FenrirDB.getChapter>>>>
  >(new Map());

  // Instant Translation ("Bu Sayfayı Çevir") ephemeral mode — never mutates IndexedDB isTranslated
  const [instantTranslateEnabled, setInstantTranslateEnabledState] = useState<boolean>(() =>
    isInstantTranslateEnabled()
  );
  const [parallelViewEnabled, setParallelViewEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PARALLEL_TRANSLATE_VIEW_KEY) === 'true';
    } catch {
      return false;
    }
  });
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
  const [translateMenuOpen, setTranslateMenuOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [readerTheme, setAppTheme] = useAppTheme();
  const typography = useReaderTypography();
  const isTypographyDefault = isDefaultReaderTypography(typography);
  const systemBoxEnabled = useSystemBoxEnabled();
  const systemBoxPalette = useBookCoverPalette(resolvedCoverUrl, readerTheme, {
    enabled: systemBoxEnabled,
    seedTitle: book.title
  });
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
  const [quoteCardText, setQuoteCardText] = useState<string | null>(null);

  // 24h+ Recap Intro ("Önceki Bölümde Neler Oldu?") state — computed strictly once on mount
  const [recapCheck] = useState<{ eligible: boolean; gapLabel: string }>(() => {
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
  });
  const [recapIntroVisible, setRecapIntroVisible] = useState<boolean>(recapCheck.eligible);
  const [recapIntroLoading, setRecapIntroLoading] = useState(false);
  const [recapIntroPlaying, setRecapIntroPlaying] = useState(false);
  const [recapIntroData, setRecapIntroData] = useState<RecapIntroResult | null>(null);
  const [recapIntroError, setRecapIntroError] = useState<string | null>(null);

  const readerSectionRef = useRef<HTMLElement>(null);
  const readerBodySlideRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const isExitingToDetailRef = useRef(false);
  const isSlideAnimatingRef = useRef(false);
  const snapBackTimerRef = useRef<number | null>(null);
  const exitSlideTimerRef = useRef<number | null>(null);
  const onBackSlideUpdateRef = useRef(onBackSlideUpdate);
  onBackSlideUpdateRef.current = onBackSlideUpdate;
  const onOpenBookDetailRef = useRef(onOpenBookDetail);
  onOpenBookDetailRef.current = onOpenBookDetail;
  const onBackToLibraryRef = useRef(onBackToLibrary);
  onBackToLibraryRef.current = onBackToLibrary;
  const isOverlayOpenRef = useRef(false);
  const cancelLongPressRef = useRef<() => void>(() => {});
  const triggerSlideToBookDetailRef = useRef<(fromActiveDrag?: boolean) => void>(() => {});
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
  const bookRef = useRef(book);
  bookRef.current = book;
  const initialTargetRef = useRef(initialTarget);
  initialTargetRef.current = initialTarget;
  const initializedRef = useRef(false);
  const lastInitializedKeyRef = useRef<string | null>(null);
  const unmountedRef = useRef(false);
  const warnedBrowserBgRef = useRef(false);
  const loadChapterTokenRef = useRef(0);
  const lastAppliedChapterLoadTokenRef = useRef(-1);
  const loadChapterAppliedInstantKeyRef = useRef<string | null>(null);
  const instantRetryNonceRef = useRef(instantRetryNonce);
  instantRetryNonceRef.current = instantRetryNonce;
  const instantTranslateEnabledRef = useRef(instantTranslateEnabled);
  const chapterIsPermanentlyTranslatedRef = useRef(false);
  const loadedChapterRef = useRef<ChapterContent | null>(null);
  const currentChapterMetaIndexRef = useRef(0);
  const instantAbortRef = useRef<AbortController | null>(null);
  const retranslateAbortRef = useRef<AbortController | null>(null);
  const retranslateTargetMetaIndexRef = useRef<number | null>(null);

  useEffect(() => {
    instantTranslateEnabledRef.current = instantTranslateEnabled;
  }, [instantTranslateEnabled]);

  useEffect(() => {
    const unsubEnabled = subscribeInstantTranslate((enabled) => {
      instantTranslateEnabledRef.current = enabled;
      setInstantTranslateEnabledState(enabled);
    });
    const unsubForced = subscribeForcedOriginalMode((event) => {
      if (
        event.bookId === book.id &&
        event.chapterIndex === currentChapterMetaIndexRef.current
      ) {
        setForcedOriginalInstantActive(event.active);
      }
    });
    return () => {
      unsubEnabled();
      unsubForced();
    };
  }, [book.id]);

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
    const incoming = book.readChapters || [];
    setReadChapters((prev) => {
      if (
        prev.length === incoming.length &&
        prev.every((val, idx) => val === incoming[idx])
      ) {
        return prev;
      }
      readChaptersRef.current = incoming;
      return incoming;
    });
  }, [book.id, book.readChapters]);

  useEffect(() => {
    const incoming = book.highlights || [];
    setHighlights((prev) => {
      if (
        prev.length === incoming.length &&
        prev.every(
          (hl, idx) =>
            hl.id === incoming[idx].id &&
            hl.color === incoming[idx].color &&
            hl.note === incoming[idx].note &&
            hl.chapterIndex === incoming[idx].chapterIndex &&
            hl.paragraphIndex === incoming[idx].paragraphIndex
        )
      ) {
        return prev;
      }
      highlightsRef.current = incoming;
      return incoming;
    });
  }, [book.id, book.highlights]);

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

  const replaceActiveChapterBlobUrls = useCallback((nextUrls: string[]) => {
    const nextSet = new Set(nextUrls);
    for (const oldUrl of activeChapterBlobUrlsRef.current) {
      if (!nextSet.has(oldUrl)) {
        try {
          URL.revokeObjectURL(oldUrl);
        } catch {
          // Ignore already-revoked URL
        }
      }
    }
    activeChapterBlobUrlsRef.current = nextSet;
  }, []);

  const appendActiveChapterBlobUrls = useCallback((extraUrls: string[]) => {
    if (!extraUrls.length) return;
    for (const url of extraUrls) {
      activeChapterBlobUrlsRef.current.add(url);
    }
  }, []);

  const pruneAdjacentChapterCache = useCallback((activeListIdx: number) => {
    const list = chaptersListRef.current;
    const allowedMetaIndices = new Set<number>();
    const prevMeta = list[activeListIdx - 1];
    const currMeta = list[activeListIdx];
    const nextMeta = list[activeListIdx + 1];
    if (prevMeta) allowedMetaIndices.add(prevMeta.index);
    if (currMeta) allowedMetaIndices.add(currMeta.index);
    if (nextMeta) allowedMetaIndices.add(nextMeta.index);

    for (const cachedMetaIdx of Array.from(adjacentChapterCacheRef.current.keys())) {
      if (!allowedMetaIndices.has(cachedMetaIdx)) {
        adjacentChapterCacheRef.current.delete(cachedMetaIdx);
      }
    }
  }, []);

  useEffect(() => {
    adjacentChapterCacheRef.current.clear();
  }, [book.id, chaptersList]);

  useEffect(() => {
    return () => {
      retranslateAbortRef.current?.abort();
      retranslateAbortRef.current = null;
      instantAbortRef.current?.abort();
      instantAbortRef.current = null;
      adjacentChapterCacheRef.current.clear();
      loadedChapterRef.current = null;
      for (const url of activeChapterBlobUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
      }
      activeChapterBlobUrlsRef.current.clear();
      onBarsHiddenChange?.(false);
    };
  }, [onBarsHiddenChange]);

  // Passive 30s visual reading duration tracker (TTS listening duration is tracked globally by GlobalTts)
  useEffect(() => {
    if (book.isHidden) return;
    const TICK_SECONDS = 30;
    const intervalId = window.setInterval(() => {
      const snap = GlobalTts.getSnapshot();
      const isTtsPlaying = snap.session?.status === 'playing';
      if (!isTtsPlaying && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        addReadingSeconds(TICK_SECONDS);
      }
    }, TICK_SECONDS * 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [book.id, book.isHidden]);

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
        if (isRead && !book.isHidden) {
          const chMeta = chaptersListRef.current[indexToMark];
          recordChapterRead(book.id, chMeta?.id || indexToMark);
        }
      } catch (err) {
        console.warn('Bölüm okundu durumu kaydedilemedi:', err);
      }
    },
    [book.id, book.isHidden, onBookReadChaptersChange]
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
      } else if (!node.classList.contains('tts-active-paragraph')) {
        node.classList.add('tts-active-paragraph');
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

    // Ensure any visual-only parallel original blocks are excluded before extracting pure TTS/highlight paragraphs
    container.querySelectorAll('[data-oblivion-parallel-original="true"]').forEach((node) => {
      node.remove();
    });
    container.querySelectorAll<HTMLElement>('[data-parallel-tightened="true"]').forEach((node) => {
      node.style.removeProperty('margin-bottom');
      delete node.dataset.parallelTightened;
    });

    const candidates = Array.from(
      container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote')
    ).filter((node) => {
      if (node.hasAttribute('data-oblivion-parallel-original')) {
        return false;
      }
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
      let chapterData: Awaited<ReturnType<typeof FenrirDB.getChapter>> | undefined =
        adjacentChapterCacheRef.current.get(chapterMeta.index);

      if (!chapterData) {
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
      }
      if (loadToken !== loadChapterTokenRef.current || unmountedRef.current) return;
      if (!chapterData) {
        onShowToast('Bölüm içeriği yüklenemedi.', true);
        return;
      }

      adjacentChapterCacheRef.current.set(chapterMeta.index, chapterData);
      pruneAdjacentChapterCache(chapterIndex);

      const { html: sanitizedForRender, blobUrls: createdBlobUrls } =
        await resolveHtmlWithInternalImages(chapterData.content);

      if (unmountedRef.current || loadToken !== loadChapterTokenRef.current) {
        createdBlobUrls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }

      const isPermTranslated = isChapterPermanentlyTranslated(chapterData);
      const isForcedOrig = isChapterForcedOriginalMode(book.id, chapterMeta.index);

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
      loadedChapterRef.current = chapterData;
      chapterIsPermanentlyTranslatedRef.current = isPermTranslated;

      if (instantAbortRef.current) {
        instantAbortRef.current.abort();
        instantAbortRef.current = null;
      }
      if (
        retranslateTargetMetaIndexRef.current !== null &&
        retranslateTargetMetaIndexRef.current !== chapterMeta.index
      ) {
        retranslateAbortRef.current?.abort();
        retranslateAbortRef.current = null;
        retranslateTargetMetaIndexRef.current = null;
      }

      setForcedOriginalInstantActive(isForcedOrig);
      setRetranslateError(null);
      setViewOriginalWhileInstantOn(false);
      setInstantError(null);

      const shouldUseInstantNow =
        isForcedOrig || (instantTranslateEnabledRef.current && !isPermTranslated);

      if (shouldUseInstantNow) {
        const cachedInstant = getCachedInstantTranslationForChapter(
          book.id,
          chapterMeta.index,
          isForcedOrig
        );
        if (cachedInstant) {
          let cachedRenderHtml = cachedInstant.translatedHtml;
          if (cachedRenderHtml.includes('oblivion-img://')) {
            const resolvedCached = await resolveHtmlWithInternalImages(cachedRenderHtml);
            if (unmountedRef.current || loadToken !== loadChapterTokenRef.current) {
              createdBlobUrls.forEach((url) => URL.revokeObjectURL(url));
              resolvedCached.blobUrls.forEach((url) => URL.revokeObjectURL(url));
              return;
            }
            for (const url of resolvedCached.blobUrls) {
              createdBlobUrls.push(url);
            }
            cachedRenderHtml = resolvedCached.html;
          } else {
            cachedRenderHtml = sanitizeChapterHtml(cachedRenderHtml, {
              allowInternalImageRefs: false,
              allowLocalBlobUrls: false
            });
          }
          loadChapterAppliedInstantKeyRef.current = `${book.id}:${chapterMeta.index}:${
            isForcedOrig ? '1' : '0'
          }:${loadToken}:${instantRetryNonceRef.current}`;
          setInstantTitle(cachedInstant.translatedTitle);
          setInstantHtml(cachedRenderHtml);
          setInstantProvider(cachedInstant.provider);
          setInstantStatus('ready');
        } else {
          loadChapterAppliedInstantKeyRef.current = null;
          setInstantTitle(null);
          setInstantHtml(null);
          setInstantProvider(null);
          setInstantStatus('idle');
        }
      } else {
        loadChapterAppliedInstantKeyRef.current = null;
        setInstantTitle(null);
        setInstantHtml(null);
        setInstantProvider(null);
        setInstantStatus('idle');
      }

      setCurrentChapterIndex(chapterIndex);
      setCurrentChapterMetaIndex(chapterMeta.index);
      setChapterLoadNonce((n) => n + 1);
      setChapterOriginalContent(null);
      setChapterOriginalLoading(false);
      setChapterTitle(chapterData.title);
      setChapterHasOriginal(Boolean(chapterData.hasOriginalContent));
      setChapterIsPermanentlyTranslated(isPermTranslated);
      replaceActiveChapterBlobUrls(createdBlobUrls);
      setChapterHtml(sanitizedForRender);
      setScrollRatioState(restoreScrollRatio);
    },
    [book.id, onShowToast, pruneAdjacentChapterCache, replaceActiveChapterBlobUrls]
  );

  const loadChapterRef = useRef(loadChapter);
  loadChapterRef.current = loadChapter;

  const isInstantModeApplicable =
    (instantTranslateEnabled && !chapterIsPermanentlyTranslated) ||
    forcedOriginalInstantActive;

  const showInstantTranslation =
    isInstantModeApplicable &&
    !viewOriginalWhileInstantOn &&
    Boolean(instantHtml);

  const displayedTitle =
    showInstantTranslation && instantTitle ? instantTitle : chapterTitle;

  const rawRenderedChapterHtml =
    showInstantTranslation && instantHtml ? instantHtml : chapterHtml;

  const renderedChapterHtml = useMemo(
    () =>
      systemBoxEnabled
        ? decorateSystemBoxesInHtml(rawRenderedChapterHtml)
        : rawRenderedChapterHtml,
    [rawRenderedChapterHtml, systemBoxEnabled]
  );

  const renderedChapterHtmlObj = useMemo(
    () => ({ __html: renderedChapterHtml }),
    [renderedChapterHtml]
  );

  const readerArticleStyle = useMemo<CSSProperties>(() => {
    const styleObj: Record<string, string> = {
      fontSize: `${fontSize}px`
    };
    if (systemBoxEnabled && systemBoxPalette) {
      styleObj['--sys-rgb'] = systemBoxPalette.vividPrimaryRgb;
      styleObj['--sys-rgb-2'] = systemBoxPalette.vividSecondaryRgb;
      styleObj['--sys-accent'] = systemBoxPalette.accentHex;
      styleObj['--sys-text'] = systemBoxPalette.sysTextHex;
    }
    return styleObj as CSSProperties;
  }, [fontSize, systemBoxEnabled, systemBoxPalette]);

  const shouldComputeParallel = parallelViewEnabled || translateMenuOpen;
  const needsSavedOriginal =
    shouldComputeParallel &&
    chapterHasOriginal &&
    currentChapterMetaIndex !== null &&
    (chapterIsPermanentlyTranslated || forcedOriginalInstantActive);

  // Lazily fetch saved original chapter text (read-only) when parallel view is enabled or translation menu is opened
  useEffect(() => {
    if (!needsSavedOriginal || currentChapterMetaIndex === null) {
      setChapterOriginalLoading(false);
      return;
    }

    let cancelled = false;
    setChapterOriginalLoading(true);

    void FenrirDB.getChapterOriginal(book.id, currentChapterMetaIndex)
      .then((record) => {
        if (cancelled || unmountedRef.current) return;
        const raw = typeof record?.originalContent === 'string' ? record.originalContent : '';
        setChapterOriginalContent(raw.trim() ? raw : null);
      })
      .catch(() => {
        if (cancelled || unmountedRef.current) return;
        setChapterOriginalContent(null);
      })
      .finally(() => {
        if (cancelled || unmountedRef.current) return;
        setChapterOriginalLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [book.id, chapterLoadNonce, currentChapterMetaIndex, needsSavedOriginal]);

  const parallelOriginalHtml = useMemo<string | null>(() => {
    if (!shouldComputeParallel || !renderedChapterHtml) return null;
    if (showInstantTranslation) {
      if (forcedOriginalInstantActive) {
        return chapterOriginalContent;
      }
      return chapterHtml || null;
    }
    if (chapterIsPermanentlyTranslated && chapterHasOriginal) {
      return chapterOriginalContent;
    }
    return null;
  }, [
    chapterHasOriginal,
    chapterHtml,
    chapterIsPermanentlyTranslated,
    chapterOriginalContent,
    forcedOriginalInstantActive,
    renderedChapterHtml,
    shouldComputeParallel,
    showInstantTranslation
  ]);

  const originalParagraphsForParallel = useMemo<string[]>(() => {
    if (!parallelOriginalHtml) return [];
    return extractParagraphTextsFromHtml(parallelOriginalHtml);
  }, [parallelOriginalHtml]);

  const hasParallelTranslationPair = useMemo<boolean>(() => {
    if (!originalParagraphsForParallel.length || !renderedChapterHtml) return false;
    const displayedParagraphs = extractParagraphTextsFromHtml(renderedChapterHtml);
    const maxLen = Math.min(displayedParagraphs.length, originalParagraphsForParallel.length);
    for (let i = 0; i < maxLen; i++) {
      const orig = normalizeComparableText(originalParagraphsForParallel[i]);
      const disp = normalizeComparableText(displayedParagraphs[i]);
      if (orig && orig !== disp) {
        return true;
      }
    }
    return false;
  }, [originalParagraphsForParallel, renderedChapterHtml]);

  const currentRenderTranslationMode: 'default' | 'instant' | 'forced-original' =
    showInstantTranslation
      ? forcedOriginalInstantActive
        ? 'forced-original'
        : 'instant'
      : 'default';

  // Unified AI-free instant translation effect (normal untranslated mode + per-chapter forced-original mode)
  useEffect(() => {
    if (instantAbortRef.current) {
      instantAbortRef.current.abort();
      instantAbortRef.current = null;
    }

    const chapterData = loadedChapterRef.current;
    const shouldTranslate =
      forcedOriginalInstantActive ||
      (instantTranslateEnabled && !chapterIsPermanentlyTranslated);

    if (!shouldTranslate || !chapterHtml || !chapterData) {
      loadChapterAppliedInstantKeyRef.current = null;
      setInstantStatus('idle');
      setInstantError(null);
      setInstantTitle(null);
      setInstantHtml(null);
      setInstantProvider(null);
      return;
    }

    const forceFromOriginal = forcedOriginalInstantActive;
    const appliedKey = `${book.id}:${chapterData.index}:${
      forceFromOriginal ? '1' : '0'
    }:${loadChapterTokenRef.current}:${instantRetryNonce}`;
    if (loadChapterAppliedInstantKeyRef.current === appliedKey) {
      return;
    }

    const controller = new AbortController();
    instantAbortRef.current = controller;

    const applyTranslationResult = async (res: Awaited<ReturnType<typeof getInstantTranslationForChapter>>) => {
      let renderHtml = res.translatedHtml;
      if (renderHtml.includes('oblivion-img://')) {
        const resolved = await resolveHtmlWithInternalImages(renderHtml);
        if (controller.signal.aborted || unmountedRef.current) {
          resolved.blobUrls.forEach((url) => URL.revokeObjectURL(url));
          return;
        }
        if (resolved.blobUrls.length > 0) {
          appendActiveChapterBlobUrls(resolved.blobUrls);
        }
        renderHtml = resolved.html;
      } else {
        renderHtml = sanitizeChapterHtml(renderHtml, {
          allowInternalImageRefs: false,
          allowLocalBlobUrls: false
        });
      }
      if (controller.signal.aborted || unmountedRef.current) return;
      loadChapterAppliedInstantKeyRef.current = appliedKey;
      setInstantTitle(res.translatedTitle);
      setInstantHtml(renderHtml);
      setInstantProvider(res.provider);
      setInstantStatus('ready');
      setInstantError(null);
    };

    const cached = getCachedInstantTranslationForChapter(
      book.id,
      chapterData.index,
      forceFromOriginal
    );
    if (cached) {
      void applyTranslationResult(cached);
      return () => {
        controller.abort();
      };
    }

    setInstantStatus('loading');
    setInstantError(null);

    void getInstantTranslationForChapter(book.id, chapterData, {
      forceFromOriginal,
      signal: controller.signal
    })
      .then((res) => applyTranslationResult(res))
      .catch((err) => {
        if (controller.signal.aborted || unmountedRef.current) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Anlık çeviri yapılamadı.';
        setInstantStatus('error');
        setInstantError(msg);
        if (forceFromOriginal || msg.includes('internet bağlantısı')) {
          onShowToast(msg, true);
        }
      });

    return () => {
      controller.abort();
    };
  }, [
    appendActiveChapterBlobUrls,
    book.id,
    chapterHtml,
    chapterIsPermanentlyTranslated,
    currentChapterIndex,
    forcedOriginalInstantActive,
    instantRetryNonce,
    instantTranslateEnabled,
    onShowToast
  ]);

  // Lightly prefetch only the next adjacent chapter body (max 1 prev + current + 1 next in RAM)
  useEffect(() => {
    if (!chapterHtml) return;
    const nextIdx = currentChapterIndex + 1;
    const nextMeta = chaptersListRef.current[nextIdx];
    if (!nextMeta || adjacentChapterCacheRef.current.has(nextMeta.index)) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || unmountedRef.current) return;
      void FenrirDB.getChapter(book.id, nextMeta.index)
        .then((nextChapter) => {
          if (cancelled || unmountedRef.current || !nextChapter) return;
          adjacentChapterCacheRef.current.set(nextMeta.index, nextChapter);
          pruneAdjacentChapterCache(currentChapterIndexRef.current);
        })
        .catch(() => {
          // Best-effort silent adjacent prefetch
        });
    }, 650);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [book.id, chapterHtml, currentChapterIndex, pruneAdjacentChapterCache]);

  // Pre-warm the next untranslated chapter in memory cache so next-chapter navigation & TTS switch seamlessly
  useEffect(() => {
    if (!instantTranslateEnabled || !chapterHtml) return;
    if (!chapterIsPermanentlyTranslated && instantStatus !== 'ready') return;

    const nextIdx = currentChapterIndex + 1;
    const nextMeta = chaptersListRef.current[nextIdx];
    if (!nextMeta || isChapterPermanentlyTranslated(nextMeta)) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || unmountedRef.current) return;
      void (async () => {
        try {
          const nextChapter =
            adjacentChapterCacheRef.current.get(nextMeta.index) ||
            (await FenrirDB.getChapter(book.id, nextMeta.index));
          if (cancelled || unmountedRef.current || !nextChapter) return;
          await prefetchInstantTranslation(book.id, nextChapter);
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

    const currentGlobal = GlobalTts.getSnapshot().session;
    const isPlayingThisChapter = Boolean(
      currentGlobal &&
        currentGlobal.bookId === book.id &&
        currentGlobal.chapterIndex === currentChapterIndexRef.current &&
        (currentGlobal.status === 'playing' || currentGlobal.status === 'paused')
    );

    if (!isNewChapterLoad) {
      // Same chapter swapped between Original and Instant Translation — preserve scroll position.
      // Active (playing/paused) GlobalTts sessions already auto-refresh via subscribeInstantTranslate / subscribeForcedOriginalMode.
      if (!currentGlobal || currentGlobal.status === 'stopped') {
        GlobalTts.syncViewChapterForActiveBook({
          book,
          chaptersList: chaptersListRef.current,
          chapterIndex: currentChapterIndexRef.current,
          chapterTitle: displayedTitle,
          paragraphs: paragraphTextsRef.current,
          startParagraphIndex: getFirstVisibleParagraphIndex(),
          coverSrc: resolvedCoverUrl,
          translationMode: currentRenderTranslationMode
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
      const readyForTts = !isInstantModeApplicable || showInstantTranslation;
      void GlobalTts.openOrStartBookChapter({
        book,
        chaptersList: chaptersListRef.current,
        chapterIndex: currentChapterIndexRef.current,
        chapterTitle: readyForTts ? displayedTitle : undefined,
        paragraphs: readyForTts ? paragraphTextsRef.current : undefined,
        translationMode: readyForTts ? currentRenderTranslationMode : undefined,
        startSentenceIndex: 0,
        startParagraphIndex: 0,
        coverSrc: resolvedCoverUrl,
        autoPlay: true
      });
    } else if (!isPlayingThisChapter) {
      GlobalTts.syncViewChapterForActiveBook({
        book,
        chaptersList: chaptersListRef.current,
        chapterIndex: currentChapterIndexRef.current,
        chapterTitle: displayedTitle,
        paragraphs: paragraphTextsRef.current,
        startSentenceIndex: resetTts ? 0 : null,
        startParagraphIndex: initialParagraphIdx,
        coverSrc: resolvedCoverUrl,
        translationMode: currentRenderTranslationMode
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

  // Visual-only Parallel Translation View injection (TR + Original stacked).
  // Completely isolated from chapter.content, TTS paragraphTextsRef, word stats, and long-press highlight/quote picker.
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;

    const cleanupParallelBlocks = () => {
      container.querySelectorAll('[data-oblivion-parallel-original="true"]').forEach((node) => {
        node.remove();
      });
      container.querySelectorAll<HTMLElement>('[data-parallel-tightened="true"]').forEach((node) => {
        node.style.removeProperty('margin-bottom');
        delete node.dataset.parallelTightened;
      });
    };

    cleanupParallelBlocks();

    if (
      !parallelViewEnabled ||
      !hasParallelTranslationPair ||
      originalParagraphsForParallel.length === 0
    ) {
      return cleanupParallelBlocks;
    }

    const elements = paragraphElementsRef.current;
    const trTexts = paragraphTextsRef.current;
    const maxLen = Math.min(elements.length, originalParagraphsForParallel.length);
    const themeClasses = PARALLEL_BLOCK_THEME_CLASSES[readerTheme];

    for (let i = 0; i < maxLen; i++) {
      const el = elements[i];
      if (!el || el === container || !container.contains(el)) continue;

      const origText = originalParagraphsForParallel[i];
      if (!origText) continue;

      const trText = trTexts[i] || '';
      if (normalizeComparableText(origText) === normalizeComparableText(trText)) {
        continue;
      }

      const isListItem = el.tagName === 'LI';
      const origNode = document.createElement(isListItem ? 'li' : 'div');
      origNode.setAttribute('data-oblivion-parallel-original', 'true');
      origNode.setAttribute('aria-label', 'Orijinal metin');
      origNode.className = `${PARALLEL_BLOCK_BASE_CLASS} ${isListItem ? 'list-none ' : ''}${themeClasses}`;
      origNode.style.fontSize = '0.84em';
      origNode.style.textIndent = '0';
      origNode.textContent = origText;

      el.dataset.parallelTightened = 'true';
      el.style.marginBottom = isListItem ? '0.25rem' : '0.35rem';
      el.insertAdjacentElement('afterend', origNode);
    }

    return cleanupParallelBlocks;
  }, [
    hasParallelTranslationPair,
    originalParagraphsForParallel,
    parallelViewEnabled,
    readerTheme,
    renderedChapterHtml
  ]);

  useEffect(() => {
    applySavedHighlightsToDom(currentChapterIndex, highlights);
  }, [applySavedHighlightsToDom, currentChapterIndex, highlights]);

  const initialTargetKey = initialTarget
    ? `${initialTarget.chapterIndex}:${initialTarget.paragraphIndex ?? ''}:${
        initialTarget.scrollPercent ?? ''
      }:${initialTarget.flash ? 1 : 0}`
    : 'none';

  // Initial chapter load gated on independent readingProgress store + localStorage mirror.
  // Only re-runs when book.id or an explicit initialTarget changes (never when background book
  // metadata like readChapters, lastReadAt, or scrollProgress updates in place).
  useEffect(() => {
    const initKey = `${book.id}|${initialTargetKey}`;
    if (lastInitializedKeyRef.current === initKey) return;
    lastInitializedKeyRef.current = initKey;
    initializedRef.current = true;
    isProgressLoadedRef.current = false;
    let cancelled = false;

    void (async () => {
      const currentBook = bookRef.current;
      const currentTarget = initialTargetRef.current;
      const currentChaptersList = chaptersListRef.current;

      let storedProgress: ReadingProgressRecord | null = null;
      try {
        storedProgress = await FenrirDB.getReadingProgress(currentBook.id);
      } catch {
        storedProgress = FenrirDB.readReadingProgressMirror(currentBook.id);
      }
      if (cancelled || unmountedRef.current) return;
      authoritativeProgressRef.current = storedProgress;
      FenrirDB.touchBookActivity(currentBook.id);

      const snap = GlobalTts.getSnapshot();
      const activeSameBook =
        !currentTarget &&
        snap.session &&
        snap.session.bookId === currentBook.id &&
        (snap.session.status === 'playing' ||
          snap.session.status === 'paused' ||
          snap.wakeCheckActive)
          ? snap.session
          : null;

      const maxChapterIdx = Math.max(0, currentChaptersList.length - 1);
      const savedIndex =
        currentTarget && typeof currentTarget.chapterIndex === 'number'
          ? Math.max(0, Math.min(maxChapterIdx, currentTarget.chapterIndex))
          : activeSameBook
          ? Math.max(0, Math.min(maxChapterIdx, activeSameBook.chapterIndex))
          : storedProgress
          ? Math.max(0, Math.min(maxChapterIdx, storedProgress.chapterIndex))
          : Math.max(0, Math.min(maxChapterIdx, currentBook.currentChapterIndex || 0));

      const savedScroll = currentTarget
        ? currentTarget.scrollPercent ?? 0
        : activeSameBook
        ? 0
        : storedProgress
        ? storedProgress.scrollPercent
        : currentBook.scrollProgress || 0;

      const savedParagraph =
        currentTarget && typeof currentTarget.paragraphIndex === 'number'
          ? currentTarget.paragraphIndex
          : activeSameBook
          ? activeSameBook.currentParagraphIndex
          : storedProgress
          ? storedProgress.paragraphIndex
          : typeof currentBook.lastParagraphIndex === 'number'
          ? currentBook.lastParagraphIndex
          : null;

      await loadChapterRef.current(
        savedIndex,
        savedScroll,
        savedParagraph,
        false,
        Boolean(currentTarget?.flash),
        Boolean(currentTarget),
        true
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [book.id, initialTargetKey]);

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

  // Selective GlobalTts subscription: ignores 1s sleep/wake countdowns and intra-paragraph sentence ticks
  useEffect(() => {
    const syncFromGlobalTts = () => {
      const snap = getGlobalTtsSnapshot();
      const nextUi = pickReaderTtsUiState(snap);
      setTtsUiState((prev) => (isSameReaderTtsUiState(prev, nextUi) ? prev : nextUi));

      const isBound = Boolean(
        snap.session &&
          snap.session.bookId === book.id &&
          snap.session.chapterIndex === currentChapterIndexRef.current &&
          (snap.session.status === 'playing' ||
            snap.session.status === 'paused' ||
            snap.wakeCheckActive)
      );
      if (!isBound) {
        if (activeParagraphIndexRef.current !== -1) {
          clearParagraphHighlight();
        }
        return;
      }
      const nextPIdx = snap.session?.currentParagraphIndex ?? -1;
      if (nextPIdx < 0) {
        if (activeParagraphIndexRef.current !== -1) {
          clearParagraphHighlight();
        }
      } else if (nextPIdx !== activeParagraphIndexRef.current) {
        highlightParagraph(nextPIdx, true);
      }
    };

    syncFromGlobalTts();
    return subscribeGlobalTts(syncFromGlobalTts);
  }, [book.id, clearParagraphHighlight, highlightParagraph]);

  // Sync paragraph highlight in ReaderScreen with GlobalTts session when viewing the playing book/chapter
  const isCurrentChapterBoundToTts = Boolean(
    ttsUiState.sessionBookId === book.id &&
      ttsUiState.sessionChapterIndex === currentChapterIndex &&
      (ttsUiState.sessionStatus === 'playing' ||
        ttsUiState.sessionStatus === 'paused' ||
        ttsUiState.wakeCheckActive)
  );

  useEffect(() => {
    if (!isCurrentChapterBoundToTts) {
      clearParagraphHighlight();
      return;
    }
    const boundParagraphIdx = getGlobalTtsSnapshot().session?.currentParagraphIndex ?? -1;
    if (boundParagraphIdx < 0) {
      clearParagraphHighlight();
      return;
    }
    highlightParagraph(boundParagraphIdx, true);
  }, [renderedChapterHtml, clearParagraphHighlight, highlightParagraph, isCurrentChapterBoundToTts]);

  // Scroll listener + instant save on visibilitychange (hidden), pagehide, beforeunload
  useEffect(() => {
    let scrollRafId: number | null = null;
    let lastScrollUiCommitAt = 0;
    let lastCommittedScrollRatio = -1;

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
          const now = Date.now();
          if (
            now - lastScrollUiCommitAt >= 350 &&
            Math.abs(ratio - lastCommittedScrollRatio) >= 0.01
          ) {
            lastScrollUiCommitAt = now;
            lastCommittedScrollRatio = ratio;
            setScrollRatioState(ratio);
          }
          FenrirDB.touchBookActivity(book.id, { throttleMs: 4000 });
          if (ratio >= 0.72) {
            void markChapterAsRead(currentChapterIndexRef.current, true);
          }
        });
      }

      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = window.setTimeout(() => {
        scrollSaveTimerRef.current = null;
        if (!isRestoringScrollRef.current && isProgressLoadedRef.current && !unmountedRef.current) {
          const settledRatio = getCurrentScrollRatio();
          if (
            Math.abs(settledRatio - lastCommittedScrollRatio) >= 0.005 ||
            settledRatio === 0 ||
            settledRatio === 1
          ) {
            lastScrollUiCommitAt = Date.now();
            lastCommittedScrollRatio = settledRatio;
            setScrollRatioState(settledRatio);
          }
        }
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

  const applyReaderSlideVisual = useCallback((offsetPx: number, transitionCss: string) => {
    const bodyEl = readerBodySlideRef.current;
    const headerEl = headerRef.current;
    const footerEl = footerRef.current;
    const clampedPx = Math.max(0, offsetPx);

    if (bodyEl) {
      bodyEl.style.transition = transitionCss;
      bodyEl.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
      bodyEl.style.boxShadow =
        clampedPx > 0 ? '-14px 0 36px rgba(0, 0, 0, 0.34)' : '';
    }
    if (headerEl) {
      headerEl.style.transition = transitionCss;
      headerEl.style.transform = `translate3d(${clampedPx}px, ${barsHiddenRef.current ? '-100%' : '0px'}, 0)`;
    }
    if (footerEl) {
      footerEl.style.transition = transitionCss;
      footerEl.style.transform = `translate3d(${clampedPx}px, ${barsHiddenRef.current ? '100%' : '0px'}, 0)`;
    }
  }, []);

  const clearReaderSlideVisual = useCallback(() => {
    const bodyEl = readerBodySlideRef.current;
    const headerEl = headerRef.current;
    const footerEl = footerRef.current;
    if (bodyEl) {
      bodyEl.style.transition = '';
      bodyEl.style.transform = '';
      bodyEl.style.boxShadow = '';
    }
    if (headerEl) {
      headerEl.style.transition = '';
      headerEl.style.transform = '';
    }
    if (footerEl) {
      footerEl.style.transition = '';
      footerEl.style.transform = '';
    }
  }, []);

  const triggerSlideToBookDetail = useCallback(
    (fromActiveDrag = false) => {
      if (isExitingToDetailRef.current) return;
      isExitingToDetailRef.current = true;
      isSlideAnimatingRef.current = true;
      if (snapBackTimerRef.current) {
        window.clearTimeout(snapBackTimerRef.current);
        snapBackTimerRef.current = null;
      }
      if (exitSlideTimerRef.current) {
        window.clearTimeout(exitSlideTimerRef.current);
        exitSlideTimerRef.current = null;
      }

      setThemeMenuOpen(false);
      setTranslateMenuOpen(false);
      if (scrollSaveTimerRef.current) {
        window.clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = null;
      }
      FenrirTTS.cancelPreview();
      setRecapIntroPlaying(false);
      clearParagraphHighlight();
      const savePromise = saveCurrentProgress();

      const reduced =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      const viewportW = window.innerWidth || document.documentElement.clientWidth || 390;
      const SLIDE_TRANSITION = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';

      let finished = false;
      const bodyEl = readerBodySlideRef.current;
      const finishNavigation = () => {
        if (finished) return;
        finished = true;
        if (exitSlideTimerRef.current) {
          window.clearTimeout(exitSlideTimerRef.current);
          exitSlideTimerRef.current = null;
        }
        if (bodyEl) {
          bodyEl.removeEventListener('transitionend', onTransitionEnd);
        }
        void savePromise.finally(() => {
          isSlideAnimatingRef.current = false;
          onBackSlideUpdateRef.current?.({ active: false, progress: 0, transition: 'none' });
          if (onOpenBookDetailRef.current) {
            onOpenBookDetailRef.current();
          } else {
            onBackToLibraryRef.current();
          }
        });
      };

      const onTransitionEnd = (ev: TransitionEvent) => {
        if (ev.target !== bodyEl || ev.propertyName !== 'transform') return;
        finishNavigation();
      };

      if (reduced) {
        finishNavigation();
        return;
      }

      const startExitSlide = () => {
        if (bodyEl) {
          bodyEl.addEventListener('transitionend', onTransitionEnd);
        }
        applyReaderSlideVisual(viewportW, SLIDE_TRANSITION);
        onBackSlideUpdateRef.current?.({
          active: true,
          progress: 1,
          transition: SLIDE_TRANSITION
        });
        // Safety fallback (360ms max) in case transitionend never fires
        exitSlideTimerRef.current = window.setTimeout(finishNavigation, 360);
      };

      if (fromActiveDrag) {
        startExitSlide();
      } else {
        onBackSlideUpdateRef.current?.({ active: true, progress: 0, transition: 'none' });
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(startExitSlide);
        });
      }
    },
    [applyReaderSlideVisual, clearParagraphHighlight, saveCurrentProgress]
  );

  triggerSlideToBookDetailRef.current = triggerSlideToBookDetail;

  // History API Back Navigation layers for reader screen and its menus/modals
  useBackHistory('reader-screen', true, () => {
    triggerSlideToBookDetail(false);
  });
  useBackHistory('reader-theme-menu', themeMenuOpen, () => setThemeMenuOpen(false));
  useBackHistory('reader-translate-menu', translateMenuOpen, () => setTranslateMenuOpen(false));
  useBackHistory('reader-history', historyModalOpen, () => setHistoryModalOpen(false));
  useBackHistory('reader-drawer', drawerOpen, () => setDrawerOpen(false));
  useBackHistory('reader-search', searchOpen, () => setSearchOpen(false));
  useBackHistory('reader-highlight-picker', Boolean(highlightPickerTarget), () =>
    setHighlightPickerTarget(null)
  );
  useBackHistory('reader-quote-card', Boolean(quoteCardText), () => setQuoteCardText(null));

  const handleNextChapter = useCallback(async () => {
    if (currentChapterIndex >= chaptersList.length - 1) return;
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
    const nextIdx = currentChapterIndex + 1;
    const snap = GlobalTts.getSnapshot();
    const isActiveTtsForBook = Boolean(
      snap.session &&
        snap.session.bookId === book.id &&
        (snap.session.status === 'playing' ||
          snap.wakeCheckActive ||
          FenrirTTS.isChapterTransitionInFlight())
    );
    const finishedMeta = chaptersListRef.current[currentChapterIndex];
    if (!book.isHidden) {
      recordChapterRead(book.id, finishedMeta?.id || currentChapterIndex);
    }
    FenrirDB.touchBookActivity(book.id);

    if (isActiveTtsForBook && snap.session) {
      // Route through GlobalTts bridge + transition shield + lookahead cache;
      // subscribeGlobalTtsChapterAutoAdvanced syncs ReaderScreen view automatically.
      void markChapterAsRead(currentChapterIndex, true);
      if (snap.session.chapterIndex === currentChapterIndex) {
        await GlobalTts.goToChapterOffset(1);
      } else {
        await GlobalTts.goToChapterIndex(nextIdx, 1);
      }
      return;
    }

    await markChapterAsRead(currentChapterIndex, true);
    void saveCurrentProgress(0, 0, {
      chapterIndexOverride: nextIdx,
      chapterTitleOverride: chaptersListRef.current[nextIdx]?.title || `Bölüm ${nextIdx + 1}`
    });
    await loadChapter(nextIdx, 0, 0, false, false, true, false);
  }, [book.id, book.isHidden, chaptersList.length, currentChapterIndex, loadChapter, markChapterAsRead, saveCurrentProgress]);

  const handlePrevChapter = useCallback(async () => {
    if (currentChapterIndex <= 0) return;
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
    const prevIdx = currentChapterIndex - 1;
    const snap = GlobalTts.getSnapshot();
    const isActiveTtsForBook = Boolean(
      snap.session &&
        snap.session.bookId === book.id &&
        (snap.session.status === 'playing' ||
          snap.wakeCheckActive ||
          FenrirTTS.isChapterTransitionInFlight())
    );
    FenrirDB.touchBookActivity(book.id);

    if (isActiveTtsForBook && snap.session) {
      if (snap.session.chapterIndex === currentChapterIndex) {
        await GlobalTts.goToChapterOffset(-1);
      } else {
        await GlobalTts.goToChapterIndex(prevIdx, -1);
      }
      return;
    }

    void saveCurrentProgress(0, 0, {
      chapterIndexOverride: prevIdx,
      chapterTitleOverride: chaptersListRef.current[prevIdx]?.title || `Bölüm ${prevIdx + 1}`,
      explicitReset: prevIdx === 0
    });
    await loadChapter(prevIdx, 0, 0, false, false, true, false);
  }, [book.id, currentChapterIndex, loadChapter, saveCurrentProgress]);

  // Keyboard navigation (guarded against editable inputs and external modals)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const isEditableEl = (el: HTMLElement | null) =>
        Boolean(
          el &&
            (el.tagName === 'INPUT' ||
              el.tagName === 'TEXTAREA' ||
              el.tagName === 'SELECT' ||
              el.isContentEditable)
        );
      if (isEditableEl(targetEl) || isEditableEl(activeEl)) {
        return;
      }

      const readerRoot = readerSectionRef.current;
      const openDialogs = document.querySelectorAll(
        '[role="dialog"][aria-modal="true"]:not([aria-hidden="true"]), [role="alertdialog"][aria-modal="true"]:not([aria-hidden="true"])'
      );
      for (const dialog of Array.from(openDialogs)) {
        if (!readerRoot || !readerRoot.contains(dialog)) {
          return;
        }
      }

      if (e.key === 'Escape') {
        if (quoteCardText !== null) {
          setQuoteCardText(null);
        } else if (highlightPickerTarget) {
          setHighlightPickerTarget(null);
        } else if (historyModalOpen) {
          setHistoryModalOpen(false);
        } else if (searchOpen) {
          setSearchOpen(false);
        } else if (translateMenuOpen) {
          setTranslateMenuOpen(false);
        } else if (themeMenuOpen) {
          setThemeMenuOpen(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (ttsUiState.playerExpanded) {
          GlobalTts.setPlayerExpanded(false);
        } else {
          triggerSlideToBookDetail(false);
        }
      } else if (
        e.key === 'ArrowLeft' &&
        currentChapterIndex > 0 &&
        !drawerOpen &&
        !searchOpen &&
        !historyModalOpen &&
        !themeMenuOpen &&
        !translateMenuOpen &&
        !highlightPickerTarget &&
        quoteCardText === null &&
        !ttsUiState.playerExpanded
      ) {
        void handlePrevChapter();
      } else if (
        e.key === 'ArrowRight' &&
        currentChapterIndex < chaptersList.length - 1 &&
        !drawerOpen &&
        !searchOpen &&
        !historyModalOpen &&
        !themeMenuOpen &&
        !translateMenuOpen &&
        !highlightPickerTarget &&
        quoteCardText === null &&
        !ttsUiState.playerExpanded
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
    handleNextChapter,
    handlePrevChapter,
    highlightPickerTarget,
    historyModalOpen,
    quoteCardText,
    searchOpen,
    themeMenuOpen,
    translateMenuOpen,
    triggerSlideToBookDetail,
    ttsUiState.playerExpanded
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

      const readyForTts = !isInstantModeApplicable || showInstantTranslation;
      void GlobalTts.openOrStartBookChapter({
        book,
        chaptersList: chaptersListRef.current,
        chapterIndex: currentChapterIndexRef.current,
        chapterTitle: readyForTts ? displayedTitle : undefined,
        paragraphs: readyForTts ? paragraphs : undefined,
        translationMode: readyForTts ? currentRenderTranslationMode : undefined,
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
        onShowToast('Anlık Çeviri açıldı (çevrilmemiş bölümlerde ve sesli okumada otomatik devreye girer).');
      } else {
        onShowToast('Anlık Çeviri açıldı — okuma ve sesli okuma otomatik Türkçeye çevriliyor.');
      }
    } else {
      onShowToast('Anlık Çeviri kapatıldı.');
    }
  };

  const handleToggleParallelView = () => {
    setParallelViewEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(PARALLEL_TRANSLATE_VIEW_KEY, next ? 'true' : 'false');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleToggleForcedOriginalInstant = () => {
    const chapterMeta = chaptersListRef.current[currentChapterIndexRef.current];
    if (!chapterMeta) return;
    const next = !forcedOriginalInstantActive;
    setRetranslateError(null);
    setViewOriginalWhileInstantOn(false);
    setChapterForcedOriginalMode(book.id, chapterMeta.index, next);
    setForcedOriginalInstantActive(next);
    setTranslateMenuOpen(false);
    if (next) {
      onShowToast('Orijinal metin Google ile anlık çevriliyor (bu bölüm için).');
    } else {
      onShowToast('Kayıtlı kalıcı çeviriye dönüldü.');
    }
  };

  const handleSelectFontFamily = (serif: boolean) => {
    setUseSerif(serif);
    try {
      localStorage.setItem(FONT_FAMILY_KEY, serif ? 'serif' : 'sans');
    } catch {
      // Ignore
    }
  };

  const handleSelectReaderTheme = (nextTheme: AppTheme) => {
    setAppTheme(nextTheme);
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

      // Clear any stale Google Instant Translation cache & forced-original flag for this chapter
      loadChapterAppliedInstantKeyRef.current = null;
      clearInstantTranslationCacheForChapter(book.id, chapterMeta.index);
      setChapterForcedOriginalMode(book.id, chapterMeta.index, false);
      setForcedOriginalInstantActive(false);
      setInstantTitle(null);
      setInstantHtml(null);
      setInstantProvider(null);
      setInstantStatus('idle');
      setInstantError(null);

      // Invalidate bounded adjacent cache so fresh retranslated content loads from IndexedDB
      adjacentChapterCacheRef.current.delete(chapterMeta.index);

      const updatedList = await FenrirDB.getBookChapterSummaries(book.id);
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

      setTranslateMenuOpen(false);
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

  const isOled = readerTheme === 'oled';
  const isCream = readerTheme === 'cream';
  const isNeonGreen = readerTheme === 'neon-green';
  const ttsRate = ttsUiState.rate;
  const ttsVoiceURI = ttsUiState.voiceURI;
  const ttsStatus = ttsUiState.sessionStatus;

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

  isOverlayOpenRef.current =
    drawerOpen ||
    searchOpen ||
    themeMenuOpen ||
    translateMenuOpen ||
    historyModalOpen ||
    Boolean(highlightPickerTarget) ||
    quoteCardText !== null ||
    ttsUiState.playerExpanded;
  cancelLongPressRef.current = cancelLongPress;

  // Conflict-safe horizontal gestures (stable deps so parent re-renders NEVER interrupt an active drag):
  // - Right drag: 1:1 finger-tracking slide ("a efekti") directly back to full Book Details screen
  // - Left swipe: open right Chapters drawer cleanly (100% preserved)
  useEffect(() => {
    const container = readerSectionRef.current;
    if (!container) return;

    const SLIDE_TRANSITION = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
    const DIRECTION_LOCK_PX = 12;

    let mode: 'idle' | 'undecided' | 'vertical' | 'right-slide' | 'left-drawer' = 'idle';
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lockOffsetX = 0;
    let lastRightPx = 0;
    let lastLeftDx = 0;
    let lastLeftDy = 0;
    let viewportW = 0;
    let activeSnapEndHandler: ((ev: TransitionEvent) => void) | null = null;

    const hasActiveTextSelection = () => {
      const sel = window.getSelection();
      return Boolean(sel && sel.toString().trim().length > 0);
    };

    const hasOpenModalDialog = () =>
      Boolean(
        document.querySelector(
          '[role="dialog"][aria-modal="true"]:not([aria-hidden="true"]), [role="alertdialog"][aria-modal="true"]:not([aria-hidden="true"])'
        )
      );

    const isInsideHorizontalScrollable = (target: HTMLElement | null): boolean => {
      let node: HTMLElement | null = target;
      while (node && node !== container && node !== document.body) {
        if (node.scrollWidth > node.clientWidth + 4) {
          const style = window.getComputedStyle(node);
          if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
            return true;
          }
        }
        node = node.parentElement;
      }
      return false;
    };

    const clearPendingSnapBack = () => {
      if (snapBackTimerRef.current) {
        window.clearTimeout(snapBackTimerRef.current);
        snapBackTimerRef.current = null;
      }
      const bodyEl = readerBodySlideRef.current;
      if (bodyEl && activeSnapEndHandler) {
        bodyEl.removeEventListener('transitionend', activeSnapEndHandler);
        activeSnapEndHandler = null;
      }
    };

    const snapBackRightSlide = () => {
      clearPendingSnapBack();
      isSlideAnimatingRef.current = true;
      lastRightPx = 0;

      const reduced =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      const trans = reduced ? 'none' : SLIDE_TRANSITION;
      const bodyEl = readerBodySlideRef.current;

      let settled = false;
      const settleSnapBack = () => {
        if (settled) return;
        settled = true;
        clearPendingSnapBack();
        isSlideAnimatingRef.current = false;
        if (!isExitingToDetailRef.current) {
          clearReaderSlideVisual();
          onBackSlideUpdateRef.current?.({ active: false, progress: 0, transition: 'none' });
        }
      };

      if (reduced || !bodyEl) {
        settleSnapBack();
        return;
      }

      activeSnapEndHandler = (ev: TransitionEvent) => {
        if (ev.target !== bodyEl || ev.propertyName !== 'transform') return;
        settleSnapBack();
      };
      bodyEl.addEventListener('transitionend', activeSnapEndHandler);

      applyReaderSlideVisual(0, trans);
      onBackSlideUpdateRef.current?.({ active: true, progress: 0, transition: trans });

      // Safety fallback (360ms max) guarantees animation lock & inline styles always clear
      snapBackTimerRef.current = window.setTimeout(settleSnapBack, 360);
    };

    const forceCancelActiveDrag = () => {
      if (mode === 'right-slide') {
        mode = 'idle';
        snapBackRightSlide();
        return;
      }
      mode = 'idle';
    };

    const onTouchStart = (e: TouchEvent) => {
      mode = 'idle';
      if (isExitingToDetailRef.current || isSlideAnimatingRef.current) return;
      if (e.touches.length !== 1) return;
      if (isOverlayOpenRef.current || hasOpenModalDialog()) return;
      if (hasActiveTextSelection()) return;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], button, a, [role="slider"], [role="menu"], header, footer, [data-swipe-ignore="true"]'
        )
      ) {
        return;
      }
      if (isInsideHorizontalScrollable(target)) {
        return;
      }

      const touch = e.touches[0];
      viewportW = window.innerWidth || document.documentElement.clientWidth || 0;
      if (viewportW <= 0) return;
      // Edge guard: keep Android system back-edge gesture free
      if (touch.clientX < 18 || touch.clientX > viewportW - 18) {
        return;
      }

      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      lockOffsetX = 0;
      lastRightPx = 0;
      lastLeftDx = 0;
      lastLeftDy = 0;
      mode = 'undecided';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'vertical') return;
      if (isExitingToDetailRef.current || e.touches.length !== 1) {
        forceCancelActiveDrag();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (mode === 'undecided') {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < DIRECTION_LOCK_PX && absY < DIRECTION_LOCK_PX) {
          return;
        }

        // Strict vertical-first lock so chapter reading scroll stays 100% native
        if (absY >= absX) {
          mode = 'vertical';
          return;
        }

        // Horizontal gesture confirmed: cancel any pending paragraph long-press
        cancelLongPressRef.current();

        if (dx > 0) {
          clearPendingSnapBack();
          mode = 'right-slide';
          lockOffsetX = dx;
          onBackSlideUpdateRef.current?.({ active: true, progress: 0, transition: 'none' });
        } else {
          mode = 'left-drawer';
          lastLeftDx = dx;
          lastLeftDy = dy;
        }
      }

      if (mode === 'right-slide') {
        if (e.cancelable) {
          e.preventDefault();
        }
        const dragPx = Math.max(0, Math.min(viewportW, dx - lockOffsetX));
        lastRightPx = dragPx;
        applyReaderSlideVisual(dragPx, 'none');
        onBackSlideUpdateRef.current?.({
          active: true,
          progress: dragPx / viewportW,
          transition: 'none'
        });
      } else if (mode === 'left-drawer') {
        lastLeftDx = dx;
        lastLeftDy = dy;
        if (Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(dx)) {
          mode = 'vertical';
        }
      }
    };

    const finishTouch = (cancelled: boolean) => {
      const currentMode = mode;
      mode = 'idle';

      if (currentMode === 'right-slide') {
        const elapsedMs = Math.max(1, Date.now() - startTime);
        const distanceThreshold = Math.min(70, Math.round(viewportW * 0.2));
        const isQuickFlick = lastRightPx >= 38 && elapsedMs < 260;

        if (
          !cancelled &&
          !isOverlayOpenRef.current &&
          !hasOpenModalDialog() &&
          !hasActiveTextSelection() &&
          (lastRightPx >= distanceThreshold || isQuickFlick)
        ) {
          cancelLongPressRef.current();
          triggerSlideToBookDetailRef.current(true);
        } else {
          snapBackRightSlide();
        }
        return;
      }

      if (currentMode === 'left-drawer' && !cancelled) {
        if (isOverlayOpenRef.current || hasOpenModalDialog() || hasActiveTextSelection()) return;
        if (lastLeftDx <= -65 && Math.abs(lastLeftDx) > Math.abs(lastLeftDy) * 1.6) {
          cancelLongPressRef.current();
          setThemeMenuOpen(false);
          setTranslateMenuOpen(false);
          setDrawerOpen(true);
        }
      }
    };

    const onTouchEnd = () => finishTouch(false);
    const onTouchCancel = () => finishTouch(true);
    const onPointerCancel = () => forceCancelActiveDrag();
    const onWindowBlur = () => forceCancelActiveDrag();
    const onVisibilityChange = () => {
      if (document.hidden) forceCancelActiveDrag();
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('touchcancel', onTouchCancel, { passive: true });
    window.addEventListener('pointercancel', onPointerCancel, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchCancel);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearPendingSnapBack();
      if (exitSlideTimerRef.current) {
        window.clearTimeout(exitSlideTimerRef.current);
        exitSlideTimerRef.current = null;
      }
      isSlideAnimatingRef.current = false;
    };
  }, [applyReaderSlideVisual, clearReaderSlideVisual]);

  const handleArticlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('a')) return;
    if (target.closest('[data-oblivion-parallel-original="true"]')) return;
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
      ref={readerSectionRef}
      className="relative min-h-dvh flex flex-col select-text"
      aria-label="Okuma Ekranı"
    >
      {/* Top Reader Nav */}
      <header
        ref={headerRef}
        className={`fixed top-0 left-0 right-0 z-30 h-[calc(56px+var(--safe-top))] pt-[var(--safe-top)] backdrop-blur-xl border-b px-2 sm:px-4 flex items-center gap-2 transition-transform duration-250 ${
          isOled
            ? 'bg-black/95 border-[#1E1A2D]'
            : isCream
            ? 'bg-[#FBF7F0]/95 border-[#E2D8C8]'
            : 'bg-[#09080E]/90 border-[#2A2442]'
        } ${
          barsHidden ? '-translate-y-full pointer-events-none' : 'translate-y-0'
        }`}
      >
        <button
          type="button"
          onClick={() => triggerSlideToBookDetail(false)}
          aria-label="Kitap detaylarına dön"
          title="Kitap detaylarına dön"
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
            onClick={() => {
              setThemeMenuOpen(false);
              setTranslateMenuOpen((prev) => !prev);
            }}
            aria-expanded={translateMenuOpen}
            aria-haspopup="menu"
            aria-label="Çeviri menüsü"
            title={
              instantTranslateEnabled || forcedOriginalInstantActive || parallelViewEnabled
                ? `Çeviri Menüsü${
                    instantTranslateEnabled || forcedOriginalInstantActive
                      ? ' · Anlık Çeviri Açık'
                      : ''
                  }${parallelViewEnabled ? ' · Paralel Görünüm Açık' : ''}`
                : 'Çeviri Menüsü'
            }
            className={`relative min-h-[40px] px-2 sm:px-2.5 rounded-full inline-flex items-center justify-center gap-1.5 text-xs font-medium transition-colors ${
              instantTranslateEnabled ||
              forcedOriginalInstantActive ||
              parallelViewEnabled ||
              translateMenuOpen ||
              retranslatingChapter
                ? 'text-[#E9D5FF] bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 shadow-[0_0_10px_rgba(139,92,246,0.28)]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] border border-transparent'
            }`}
          >
            {retranslatingChapter || (isInstantModeApplicable && instantStatus === 'loading') ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#C4B5FD] shrink-0" aria-hidden="true" />
            ) : (
              <Languages className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden md:inline whitespace-nowrap">Çeviri</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setThemeMenuOpen(false);
              setTranslateMenuOpen(false);
              setSearchOpen(true);
            }}
            aria-label="Kitap içinde ara"
            title="Kitap İçi Arama"
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setTranslateMenuOpen(false);
              setThemeMenuOpen((prev) => !prev);
            }}
            aria-expanded={themeMenuOpen}
            aria-haspopup="menu"
            aria-label="Görünüm ve tema menüsü"
            title={
              isCream
                ? 'Görünüm & Tema · Krem / Kağıt'
                : isOled
                ? 'Görünüm & Tema · Tam Siyah (OLED)'
                : isNeonGreen
                ? 'Görünüm & Tema · Neon Yeşil'
                : 'Görünüm & Tema · Oblivion Mor'
            }
            className={`relative min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center transition-colors ${
              themeMenuOpen || isOled || isCream || isNeonGreen
                ? 'text-[#A855F7] cream:text-[#7C3AED] bg-[#8B5CF6]/15 cream:bg-[#7C3AED]/12'
                : 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B]'
            }`}
          >
            <Sparkles className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setThemeMenuOpen(false);
              setTranslateMenuOpen(false);
              const snap = GlobalTts.getSnapshot();
              const activeSession = snap.session;
              if (activeSession && activeSession.bookId === book.id) {
                if (!snap.playerVisible) {
                  GlobalTts.setPlayerExpanded(true);
                } else {
                  GlobalTts.setPlayerExpanded(!snap.playerExpanded);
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
                coverSrc: resolvedCoverUrl,
                translationMode: currentRenderTranslationMode
              });
              GlobalTts.setPlayerExpanded(true);
            }}
            aria-label="Sesli Okuma"
            title="Sesli Okuma"
            className={`min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center transition-colors ${
              ttsUiState.playerVisible || ttsStatus === 'playing'
                ? 'text-[#A855F7] bg-[#8B5CF6]/20 shadow-[0_0_12px_rgba(139,92,246,0.3)]'
                : 'text-[#E2E8F0] hover:bg-[#1A172B]'
            }`}
          >
            <Headphones className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            onClick={() => {
              setThemeMenuOpen(false);
              setTranslateMenuOpen(false);
              setDrawerOpen(true);
            }}
            aria-label="Bölümler listesi"
            title="Bölümler"
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            <List className="w-5 h-5" />
          </button>

          {translateMenuOpen && (
            <div
              role="menu"
              aria-label="Çeviri Menüsü"
              className="fixed right-2 sm:right-4 top-[calc(56px+var(--safe-top)+6px)] w-[min(304px,calc(100vw-16px))] max-h-[calc(100dvh-76px-var(--safe-top))] overflow-y-auto rounded-2xl bg-[#12101E]/96 cream:bg-[#FBF7F0]/98 neon-green:bg-[#0E1713]/96 backdrop-blur-xl border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/28 shadow-[0_14px_40px_rgba(0,0,0,0.72)] cream:shadow-[0_14px_34px_rgba(36,30,26,0.16)] p-2 z-40 space-y-1.5"
            >
              <div className="px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Çeviri
              </div>

              {/* 1. Anlık Çeviri (Google) — persistent toggle switch */}
              <button
                type="button"
                role="switch"
                aria-checked={instantTranslateEnabled}
                onClick={handleToggleInstantTranslate}
                className={`w-full px-2.5 py-2.5 rounded-xl flex items-start justify-between gap-3 text-left transition-colors ${
                  instantTranslateEnabled
                    ? 'bg-[#8B5CF6]/20 border border-[#8B5CF6]/50 text-[#F3E8FF]'
                    : 'border border-transparent text-[#E2E8F0] hover:bg-[#1A172B]'
                }`}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <Languages className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span>Anlık Çeviri (Google)</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-snug">
                    Çevrilmemiş bölümleri ve sesli okumayı otomatik Türkçeye çevirir.
                  </p>
                </div>
                <span
                  aria-hidden="true"
                  className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    instantTranslateEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                      instantTranslateEnabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </span>
              </button>

              {/* 2. Paralel Görünüm (TR + Orijinal) — persistent localStorage toggle */}
              <div className="space-y-1">
                <button
                  type="button"
                  role="switch"
                  aria-checked={parallelViewEnabled}
                  onClick={handleToggleParallelView}
                  className={`w-full px-2.5 py-2.5 rounded-xl flex items-start justify-between gap-3 text-left transition-colors ${
                    parallelViewEnabled
                      ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 neon-green:bg-[#00E676]/14 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/45 neon-green:border-[#00E676]/50 text-[#F3E8FF] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                      : 'border border-transparent text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] hover:bg-[#1A172B] cream:hover:bg-[#EAE0D0] neon-green:hover:bg-[#13201A]'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <Rows2
                        className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                        aria-hidden="true"
                      />
                      <span>Paralel Görünüm (TR + Orijinal)</span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                      Her Türkçe paragrafın altında orijinal metni gösterir
                    </p>
                  </div>
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      parallelViewEnabled
                        ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                        : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#182B22]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform ${
                        parallelViewEnabled
                          ? 'translate-x-[18px] bg-white neon-green:bg-[#04130B]'
                          : 'translate-x-[3px] bg-white neon-green:bg-[#8AA696]'
                      }`}
                    />
                  </span>
                </button>

                {!hasParallelTranslationPair && !chapterOriginalLoading && (
                  <p className="px-2.5 text-[11px] leading-snug text-[#94A3B8]/80 cream:text-[#6B6056]/85 neon-green:text-[#8AA696]/80">
                    Bu bölümde karşılaştırılacak orijinal çeviri çifti bulunmuyor.
                  </p>
                )}
              </div>

              {/* 3. Orijinalden Anlık Çevir (Bu Bölüm) — only when permanently translated & original exists */}
              {chapterIsPermanentlyTranslated && chapterHasOriginal && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={retranslatingChapter}
                  onClick={handleToggleForcedOriginalInstant}
                  className={`w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors disabled:opacity-50 ${
                    forcedOriginalInstantActive
                      ? 'bg-[#8B5CF6]/20 border border-[#8B5CF6]/50 text-[#F3E8FF]'
                      : 'border border-transparent text-[#E2E8F0] hover:bg-[#1A172B]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Languages className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {forcedOriginalInstantActive
                        ? 'Kayıtlı Çeviriye Dön'
                        : 'Orijinalden Anlık Çevir (Bu Bölüm)'}
                    </span>
                  </span>
                </button>
              )}

              <div className="my-0.5 border-t border-[#2A2442]/80" />

              {/* 3. Bu Bölümü Yeniden Çevir (Yapay Zeka) */}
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
                      className="shrink-0 px-2 py-0.5 rounded-md bg-rose-500/20 hover:bg-rose-500/30 cream:bg-[#FEE2E2] cream:hover:bg-[#FECACA] border border-rose-400/40 cream:border-red-400/60 text-[11px] font-medium text-[#FCA5A5] cream:text-[#991B1B] transition-colors"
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
                  onClick={() => void handleRetranslateCurrentChapter()}
                  className="w-full min-h-[42px] px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs font-medium text-[#E2E8F0] hover:bg-[#8B5CF6]/20 border border-transparent hover:border-[#8B5CF6]/45 transition-colors"
                >
                  <RefreshCw className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                  <span>Bu Bölümü Yeniden Çevir (Yapay Zeka)</span>
                </button>
              )}

              {retranslateError && (
                <div
                  role="alert"
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 cream:bg-[#FEE2E2] border border-rose-400/35 cream:border-red-400/55 text-[11px] text-[#FCA5A5] cream:text-[#991B1B] leading-snug"
                >
                  {retranslateError}
                </div>
              )}
            </div>
          )}

          {themeMenuOpen && (
            <div
              role="menu"
              aria-label="Görünüm ve Tema Menüsü"
              data-swipe-ignore="true"
              className="fixed right-2 sm:right-4 top-[calc(56px+var(--safe-top)+6px)] w-[min(296px,calc(100vw-16px))] max-h-[calc(100dvh-76px-var(--safe-top))] overflow-y-auto rounded-2xl bg-[#12101E]/96 cream:bg-[#FBF7F0]/98 neon-green:bg-[#0E1713]/96 backdrop-blur-xl border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 shadow-[0_14px_40px_rgba(0,0,0,0.68)] cream:shadow-[0_14px_34px_rgba(36,30,26,0.16)] p-2.5 z-40 space-y-2.5"
            >
              {/* 1. Okuma Teması */}
              <div className="space-y-1">
                <div className="px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5F55]">
                  Okuma Teması
                </div>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={readerTheme === 'oblivion'}
                  onClick={() => handleSelectReaderTheme('oblivion')}
                  className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                    readerTheme === 'oblivion'
                      ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/55 text-[#E2E8F0] cream:text-[#241E1A]'
                      : 'border border-transparent text-[#CBD5E1] cream:text-[#473D35] hover:bg-[#1A172B] cream:hover:bg-[#EFE7DA]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      className="w-4 h-4 rounded-full bg-gradient-to-br from-[#8B5CF6] to-[#12101E] border border-[#A855F7]/70 shrink-0"
                      aria-hidden="true"
                    />
                    <span>Oblivion Mor</span>
                  </span>
                  {readerTheme === 'oblivion' && (
                    <Check className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={readerTheme === 'oled'}
                  onClick={() => handleSelectReaderTheme('oled')}
                  className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                    readerTheme === 'oled'
                      ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/55 text-[#E2E8F0] cream:text-[#241E1A]'
                      : 'border border-transparent text-[#CBD5E1] cream:text-[#473D35] hover:bg-[#1A172B] cream:hover:bg-[#EFE7DA]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      className="w-4 h-4 rounded-full bg-black border border-[#475569] shrink-0"
                      aria-hidden="true"
                    />
                    <span>Tam Siyah (OLED)</span>
                  </span>
                  {readerTheme === 'oled' && (
                    <Check className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={readerTheme === 'cream'}
                  onClick={() => handleSelectReaderTheme('cream')}
                  className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                    readerTheme === 'cream'
                      ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/55 text-[#E2E8F0] cream:text-[#241E1A]'
                      : 'border border-transparent text-[#CBD5E1] cream:text-[#473D35] hover:bg-[#1A172B] cream:hover:bg-[#EFE7DA]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      className="w-4 h-4 rounded-full bg-[#FBF7F0] border border-[#C8B9A3] shrink-0"
                      aria-hidden="true"
                    />
                    <span>Krem / Kağıt</span>
                  </span>
                  {readerTheme === 'cream' && (
                    <Check className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={readerTheme === 'neon-green'}
                  onClick={() => handleSelectReaderTheme('neon-green')}
                  className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-medium transition-colors ${
                    readerTheme === 'neon-green'
                      ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/55 text-[#E2E8F0] cream:text-[#241E1A]'
                      : 'border border-transparent text-[#CBD5E1] cream:text-[#473D35] hover:bg-[#1A172B] cream:hover:bg-[#EFE7DA]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      className="w-4 h-4 rounded-full bg-gradient-to-br from-[#00E676] via-[#2DD4BF] to-[#070C0A] border border-[#00E676]/80 shrink-0"
                      aria-hidden="true"
                    />
                    <span>Neon Yeşil</span>
                  </span>
                  {readerTheme === 'neon-green' && (
                    <Check className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" />
                  )}
                </button>
              </div>

              <div className="border-t border-[#2A2442]/80 cream:border-[#E2D8C8]" />

              {/* 2. Yazı Boyutu */}
              <div className="space-y-1.5">
                <div className="px-2 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5F55]">
                  Yazı Boyutu
                </div>
                <div className="flex items-center gap-1.5 rounded-xl bg-[#0B0A12] cream:bg-[#F3ECE0] border border-[#2A2442] cream:border-[#E2D8C8] p-1">
                  <button
                    type="button"
                    onClick={() => onChangeFontSize(-1)}
                    disabled={fontSize <= 14}
                    aria-label="Yazıyı küçült"
                    title="Yazıyı küçült"
                    className="flex-1 min-h-[36px] rounded-lg text-xs font-bold text-[#E2E8F0] cream:text-[#241E1A] hover:bg-[#1A172B] cream:hover:bg-[#E7DDD0] disabled:opacity-40 transition-colors"
                  >
                    A-
                  </button>
                  <span className="px-2.5 text-xs font-semibold tabular-nums text-[#C4B5FD] cream:text-[#6D28D9]">
                    {fontSize} px
                  </span>
                  <button
                    type="button"
                    onClick={() => onChangeFontSize(1)}
                    disabled={fontSize >= 32}
                    aria-label="Yazıyı büyüt"
                    title="Yazıyı büyüt"
                    className="flex-1 min-h-[36px] rounded-lg text-xs font-bold text-[#E2E8F0] cream:text-[#241E1A] hover:bg-[#1A172B] cream:hover:bg-[#E7DDD0] disabled:opacity-40 transition-colors"
                  >
                    A+
                  </button>
                </div>
              </div>

              {/* 3. Yazı Tipi */}
              <div className="space-y-1.5">
                <div className="px-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5F55]">
                  <Type className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                  <span>Yazı Tipi</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={useSerif}
                    onClick={() => handleSelectFontFamily(true)}
                    className={`min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center justify-center gap-1.5 text-xs font-medium transition-colors ${
                      useSerif
                        ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border border-[#8B5CF6]/55 cream:border-[#7C3AED]/55 text-[#F3E8FF] cream:text-[#241E1A]'
                        : 'bg-[#0B0A12] cream:bg-[#F3ECE0] border border-[#2A2442] cream:border-[#E2D8C8] text-[#94A3B8] cream:text-[#6B5F55] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
                    }`}
                  >
                    <span className="font-serif text-sm leading-none">Aa</span>
                    <span>Kitap</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!useSerif}
                    onClick={() => handleSelectFontFamily(false)}
                    className={`min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center justify-center gap-1.5 text-xs font-medium transition-colors ${
                      !useSerif
                        ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border border-[#8B5CF6]/55 cream:border-[#7C3AED]/55 text-[#F3E8FF] cream:text-[#241E1A]'
                        : 'bg-[#0B0A12] cream:bg-[#F3ECE0] border border-[#2A2442] cream:border-[#E2D8C8] text-[#94A3B8] cream:text-[#6B5F55] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
                    }`}
                  >
                    <span className="font-sans text-sm leading-none">Aa</span>
                    <span>Düz</span>
                  </button>
                </div>
              </div>

              <div className="border-t border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20" />

              {/* 4. Tipografi ve Düzen */}
              <div className="space-y-2.5" data-swipe-ignore="true">
                <div className="px-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5F55] neon-green:text-[#8AA696]">
                    Tipografi ve Düzen
                  </span>
                  {!isTypographyDefault && (
                    <button
                      type="button"
                      data-swipe-ignore="true"
                      onClick={() => resetReaderTypography()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/40 text-[#C4B5FD] cream:bg-[#7C3AED]/10 cream:hover:bg-[#7C3AED]/18 cream:border-[#7C3AED]/35 cream:text-[#6D28D9] neon-green:bg-[#00E676]/12 neon-green:hover:bg-[#00E676]/22 neon-green:border-[#00E676]/40 neon-green:text-[#00E676] transition-colors"
                    >
                      <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                      <span>Sıfırla</span>
                    </button>
                  )}
                </div>

                {/* Satır Aralığı */}
                <div className="rounded-xl bg-[#0B0A12] cream:bg-[#F3ECE0] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#CBD5E1] cream:text-[#3A3028] neon-green:text-[#D6E9DD]">
                      Satır Aralığı
                    </span>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        data-swipe-ignore="true"
                        aria-label="Satır aralığını azalt"
                        disabled={typography.lineHeight <= READER_LINE_HEIGHT_MIN}
                        onClick={() =>
                          updateReaderTypography({
                            lineHeight:
                              Math.round((typography.lineHeight - READER_LINE_HEIGHT_STEP) * 10) /
                              10
                          })
                        }
                        className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#12101E] hover:bg-[#1A172B] cream:bg-[#FFFFFF] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                      >
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <span className="min-w-[34px] text-center text-xs font-semibold tabular-nums text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                        {formatTypographyDecimalTr(typography.lineHeight)}
                      </span>
                      <button
                        type="button"
                        data-swipe-ignore="true"
                        aria-label="Satır aralığını artır"
                        disabled={typography.lineHeight >= READER_LINE_HEIGHT_MAX}
                        onClick={() =>
                          updateReaderTypography({
                            lineHeight:
                              Math.round((typography.lineHeight + READER_LINE_HEIGHT_STEP) * 10) /
                              10
                          })
                        }
                        className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#12101E] hover:bg-[#1A172B] cream:bg-[#FFFFFF] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={READER_LINE_HEIGHT_MIN}
                    max={READER_LINE_HEIGHT_MAX}
                    step={READER_LINE_HEIGHT_STEP}
                    value={typography.lineHeight}
                    aria-label="Satır aralığı"
                    data-swipe-ignore="true"
                    onChange={(e) =>
                      updateReaderTypography({ lineHeight: parseFloat(e.target.value) })
                    }
                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-[#231E3A] cream:bg-[#DDD0BC] neon-green:bg-[#172A21] accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                  />
                </div>

                {/* Paragraf Boşluğu */}
                <div className="rounded-xl bg-[#0B0A12] cream:bg-[#F3ECE0] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#CBD5E1] cream:text-[#3A3028] neon-green:text-[#D6E9DD]">
                      Paragraf Boşluğu
                    </span>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        data-swipe-ignore="true"
                        aria-label="Paragraf boşluğunu azalt"
                        disabled={typography.paragraphGapRem <= READER_PARAGRAPH_GAP_MIN}
                        onClick={() =>
                          updateReaderTypography({
                            paragraphGapRem:
                              Math.round(
                                (typography.paragraphGapRem - READER_PARAGRAPH_GAP_STEP) * 5
                              ) / 5
                          })
                        }
                        className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#12101E] hover:bg-[#1A172B] cream:bg-[#FFFFFF] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                      >
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <span className="min-w-[34px] text-center text-xs font-semibold tabular-nums text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                        {formatTypographyDecimalTr(typography.paragraphGapRem)}
                      </span>
                      <button
                        type="button"
                        data-swipe-ignore="true"
                        aria-label="Paragraf boşluğunu artır"
                        disabled={typography.paragraphGapRem >= READER_PARAGRAPH_GAP_MAX}
                        onClick={() =>
                          updateReaderTypography({
                            paragraphGapRem:
                              Math.round(
                                (typography.paragraphGapRem + READER_PARAGRAPH_GAP_STEP) * 5
                              ) / 5
                          })
                        }
                        className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#12101E] hover:bg-[#1A172B] cream:bg-[#FFFFFF] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={READER_PARAGRAPH_GAP_MIN}
                    max={READER_PARAGRAPH_GAP_MAX}
                    step={READER_PARAGRAPH_GAP_STEP}
                    value={typography.paragraphGapRem}
                    aria-label="Paragraf boşluğu"
                    data-swipe-ignore="true"
                    onChange={(e) =>
                      updateReaderTypography({ paragraphGapRem: parseFloat(e.target.value) })
                    }
                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-[#231E3A] cream:bg-[#DDD0BC] neon-green:bg-[#172A21] accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                  />
                </div>

                {/* Kenar Boşluğu */}
                <div className="space-y-1">
                  <div className="px-1 text-[11px] font-medium text-[#94A3B8] cream:text-[#6B5F55] neon-green:text-[#8AA696]">
                    Kenar Boşluğu
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#0B0A12] cream:bg-[#F3ECE0] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-1">
                    {(
                      [
                        { id: 'narrow', label: 'Dar' },
                        { id: 'normal', label: 'Normal' },
                        { id: 'wide', label: 'Geniş' }
                      ] as Array<{ id: ReaderMarginPreset; label: string }>
                    ).map((opt) => {
                      const active = typography.marginPreset === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          data-swipe-ignore="true"
                          onClick={() => updateReaderTypography({ marginPreset: opt.id })}
                          className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                            active
                              ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#F3E8FF] cream:bg-[#7C3AED]/15 cream:border-[#7C3AED]/55 cream:text-[#4C1D95] neon-green:bg-[#00E676]/20 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                              : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B5F55] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Metin Hizalama */}
                <div className="space-y-1">
                  <div className="px-1 text-[11px] font-medium text-[#94A3B8] cream:text-[#6B5F55] neon-green:text-[#8AA696]">
                    Metin Hizalama
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#0B0A12] cream:bg-[#F3ECE0] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-1">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={typography.textAlign === 'left'}
                      data-swipe-ignore="true"
                      onClick={() => updateReaderTypography({ textAlign: 'left' })}
                      className={`min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        typography.textAlign === 'left'
                          ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#F3E8FF] cream:bg-[#7C3AED]/15 cream:border-[#7C3AED]/55 cream:text-[#4C1D95] neon-green:bg-[#00E676]/20 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                          : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B5F55] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                      }`}
                    >
                      <AlignLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Sola Yaslı</span>
                    </button>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={typography.textAlign === 'justify'}
                      data-swipe-ignore="true"
                      onClick={() => updateReaderTypography({ textAlign: 'justify' })}
                      className={`min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        typography.textAlign === 'justify'
                          ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#F3E8FF] cream:bg-[#7C3AED]/15 cream:border-[#7C3AED]/55 cream:text-[#4C1D95] neon-green:bg-[#00E676]/20 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                          : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B5F55] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                      }`}
                    >
                      <AlignJustify className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>İki Yana Yaslı</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="border-t border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20" />

              {/* 4.5 Sistem Kutusu Görselleştirme */}
              <div className="space-y-1" data-swipe-ignore="true">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={systemBoxEnabled}
                  data-swipe-ignore="true"
                  onClick={() => setSystemBoxEnabled(!systemBoxEnabled)}
                  className="w-full min-h-[48px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-2.5 text-left bg-[#0B0A12] cream:bg-[#F3ECE0] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 hover:border-[#8B5CF6]/50 cream:hover:border-[#7C3AED]/45 neon-green:hover:border-[#00E676]/50 transition-colors"
                >
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                      Sistem Kutusu Görselleştirme
                    </span>
                    <span className="block text-[10.5px] leading-snug text-[#94A3B8] cream:text-[#6B5F55] neon-green:text-[#8AA696]">
                      LitRPG [Sistem] ve durum pencerelerini keskin HUD kartlarına dönüştürür.
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                      systemBoxEnabled
                        ? 'bg-[#8B5CF6] border-[#A855F7] cream:bg-[#7C3AED] cream:border-[#6D28D9] neon-green:bg-[#00E676] neon-green:border-[#00E676]'
                        : 'bg-[#1A172B] border-[#332C50] cream:bg-[#DDD0BC] cream:border-[#C8B9A3] neon-green:bg-[#13201A] neon-green:border-[#1E362B]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform ${
                        systemBoxEnabled
                          ? 'translate-x-4 bg-white neon-green:bg-[#04130B]'
                          : 'translate-x-0.5 bg-white neon-green:bg-[#8AA696]'
                      }`}
                    />
                  </span>
                </button>
              </div>

              <div className="border-t border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20" />

              {/* 5. İlerleme & Kurtarma */}
              <div className="space-y-1">
                <div className="px-2 text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5F55]">
                  İlerleme & Kurtarma
                </div>
                <button
                  type="button"
                  role="menuitem"
                  data-swipe-ignore="true"
                  onClick={() => {
                    setThemeMenuOpen(false);
                    setHistoryModalOpen(true);
                  }}
                  className="w-full min-h-[40px] px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] hover:bg-[#8B5CF6]/20 cream:hover:bg-[#7C3AED]/12 border border-transparent hover:border-[#8B5CF6]/45 transition-colors"
                >
                  <History className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] shrink-0" aria-hidden="true" />
                  <span>Son Okuma Konumları / Kurtar</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Main Content Sliding Surface */}
      <div
        ref={readerBodySlideRef}
        className={`relative z-20 min-h-dvh flex-1 flex flex-col will-change-transform transition-colors duration-200 ${
          isOled ? 'bg-black' : isCream ? 'bg-[#FBF7F0] text-[#241E1A]' : 'oblivion-backdrop'
        }`}
      >
      <main
        onClick={(e) => {
          if (themeMenuOpen || translateMenuOpen) {
            setThemeMenuOpen(false);
            setTranslateMenuOpen(false);
            return;
          }
          handleContentClick(e);
        }}
        className={`flex-1 w-full mx-auto ${getReaderMarginClasses(typography.marginPreset)} pt-[calc(56px+var(--safe-top)+28px)] ${
          ttsUiState.playerVisible && !ttsUiState.playerExpanded
            ? 'pb-[calc(148px+var(--safe-bottom)+48px)]'
            : 'pb-[calc(76px+var(--safe-bottom)+48px)]'
        }`}
      >
        <div
          className={`mb-6 pb-3.5 border-b space-y-2 ${
            isOled ? 'border-[#1E1A2D]' : isCream ? 'border-[#E2D8C8]' : 'border-[#2A2442]'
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
                        : instantProvider === 'mymemory'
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
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#FDE68A] cream:text-[#78350F]">
                  <span>{instantError || 'Anlık çeviri yapılamadı.'}</span>
                  <button
                    type="button"
                    onClick={() => setInstantRetryNonce((n) => n + 1)}
                    className="min-h-[26px] px-2 py-0.5 rounded-md bg-amber-500/18 hover:bg-amber-500/28 cream:bg-[#FEF3C7] cream:hover:bg-[#FDE68A] border border-amber-400/40 cream:border-amber-500/50 text-[11px] font-medium text-[#FDE68A] cream:text-[#78350F] transition-colors"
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
                : isCream
                ? 'bg-[#F3EDE2]/95 border-[#E2D8C8] shadow-sm'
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
                      {recapCheck.gapLabel}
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
          lang="tr"
          data-align={typography.textAlign}
          style={readerArticleStyle}
          onPointerDown={handleArticlePointerDown}
          onPointerMove={handleArticlePointerMove}
          onPointerUp={cancelLongPress}
          onPointerCancel={cancelLongPress}
          className={`reader-content ${useSerif ? 'font-reader-serif' : 'font-reader-sans'}`}
          dangerouslySetInnerHTML={renderedChapterHtmlObj}
        />

        {/* Bölüm Sonu "Sıradaki Bölüm" / Kitap Sonu Kartı */}
        {chaptersList.length > 0 && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-10 sm:mt-12 pt-6 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20"
          >
            {currentChapterIndex < chaptersList.length - 1 ? (
              <button
                type="button"
                onClick={() => void handleNextChapter()}
                aria-label={`Sıradaki bölüme geç: ${
                  chaptersList[currentChapterIndex + 1]?.title ||
                  `Bölüm ${currentChapterIndex + 2}`
                }`}
                className={`group w-full min-h-[92px] text-left rounded-2xl border p-5 sm:p-6 flex items-center justify-between gap-4 transition-all active:scale-[0.985] cursor-pointer ${
                  isOled
                    ? 'bg-[#0B0A12] hover:bg-[#131120] border-[#2A2442] hover:border-[#8B5CF6]/70 shadow-[0_8px_28px_rgba(0,0,0,0.65)]'
                    : isCream
                    ? 'bg-[#F5F0FF] hover:bg-[#EDE4FF] border-[#7C3AED]/28 hover:border-[#7C3AED]/55 shadow-[0_8px_24px_rgba(124,58,237,0.08)]'
                    : isNeonGreen
                    ? 'bg-[#0E1713] hover:bg-[#13201A] border-[#00E676]/32 hover:border-[#00E676]/70 shadow-[0_8px_28px_rgba(0,0,0,0.55),0_0_22px_rgba(0,230,118,0.1)]'
                    : 'bg-[#12101E]/92 hover:bg-[#1A172B] border-[#8B5CF6]/40 hover:border-[#A855F7]/75 shadow-[0_8px_28px_rgba(0,0,0,0.45),0_0_22px_rgba(139,92,246,0.16)]'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div
                    className={`text-[11px] font-bold tracking-[0.08em] uppercase tabular-nums ${
                      isCream
                        ? 'text-[#6D28D9]'
                        : isNeonGreen
                        ? 'text-[#00E676]'
                        : 'text-[#C4B5FD]'
                    }`}
                  >
                    Sıradaki Bölüm · Bölüm {currentChapterIndex + 2}
                  </div>
                  <div
                    className={`font-brand-gothic text-base sm:text-lg font-bold leading-snug line-clamp-2 ${
                      isCream
                        ? 'text-[#1A1512]'
                        : isNeonGreen
                        ? 'text-[#E8F3EC]'
                        : 'text-[#F1F5F9]'
                    }`}
                  >
                    {chaptersList[currentChapterIndex + 1]?.title ||
                      `Bölüm ${currentChapterIndex + 2}`}
                  </div>
                </div>

                <span
                  aria-hidden="true"
                  className={`w-11 h-11 rounded-full shrink-0 inline-flex items-center justify-center border transition-transform duration-200 group-hover:translate-x-0.5 ${
                    isCream
                      ? 'bg-[#7C3AED] border-[#6D28D9] text-white shadow-[0_4px_14px_rgba(124,58,237,0.28)]'
                      : isNeonGreen
                      ? 'bg-[#00E676] border-[#2DD4BF]/60 text-[#04130B] shadow-[0_0_16px_rgba(0,230,118,0.38)]'
                      : 'bg-gradient-to-br from-[#8B5CF6] to-[#A855F7] border-[#C4B5FD]/40 text-white shadow-[0_0_16px_rgba(139,92,246,0.45)]'
                  }`}
                >
                  <ArrowRight className="w-5 h-5" />
                </span>
              </button>
            ) : (
              <div
                className={`w-full rounded-2xl border p-5 sm:p-6 space-y-4 ${
                  isOled
                    ? 'bg-[#0B0A12] border-[#2A2442]'
                    : isCream
                    ? 'bg-[#F3EDE2] border-[#E2D8C8] shadow-[0_6px_20px_rgba(36,30,26,0.06)]'
                    : isNeonGreen
                    ? 'bg-[#0E1713] border-[#00E676]/28 shadow-[0_8px_24px_rgba(0,0,0,0.45)]'
                    : 'bg-[#12101E]/90 border-[#2A2442] shadow-[0_8px_24px_rgba(0,0,0,0.38)]'
                }`}
              >
                <div className="space-y-1">
                  <div
                    className={`text-[11px] font-bold tracking-[0.08em] uppercase tabular-nums ${
                      isCream
                        ? 'text-[#6D28D9]'
                        : isNeonGreen
                        ? 'text-[#00E676]'
                        : 'text-[#C4B5FD]'
                    }`}
                  >
                    Kitabın Son Bölümü · {chaptersList.length}/{chaptersList.length}
                  </div>
                  <h2
                    className={`font-brand-gothic text-base sm:text-lg font-bold leading-snug ${
                      isCream
                        ? 'text-[#1A1512]'
                        : isNeonGreen
                        ? 'text-[#E8F3EC]'
                        : 'text-[#F1F5F9]'
                    }`}
                  >
                    Mevcut son bölümü tamamladınız
                  </h2>
                  <p
                    className={`text-xs leading-relaxed ${
                      isCream
                        ? 'text-[#6B6056]'
                        : isNeonGreen
                        ? 'text-[#8AA696]'
                        : 'text-[#94A3B8]'
                    }`}
                  >
                    {book.title} için yeni bölümleri kontrol etmek veya kitap detaylarına dönmek için
                    aşağıdan devam edebilirsiniz.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => triggerSlideToBookDetail(false)}
                    className={`min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap ${
                      isNeonGreen
                        ? 'bg-gradient-to-r from-[#00E676] to-[#2DD4BF] text-[#04130B] shadow-[0_0_16px_rgba(0,230,118,0.35)]'
                        : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white shadow-[0_0_16px_rgba(139,92,246,0.32)]'
                    }`}
                  >
                    <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Kitap Detaylarına Dön</span>
                  </button>

                  {book.sourceUrl && (
                    <button
                      type="button"
                      onClick={() => triggerSlideToBookDetail(false)}
                      className={`min-h-[42px] px-4 py-2 rounded-xl border text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                        isCream
                          ? 'bg-[#FFFFFF] hover:bg-[#EAE0D0] border-[#D8CCB8] text-[#241E1A]'
                          : isNeonGreen
                          ? 'bg-[#0A110E] hover:bg-[#13201A] border-[#00E676]/30 text-[#E8F3EC]'
                          : 'bg-[#09080E]/85 hover:bg-[#1A172B] border-[#2A2442] text-[#E2E8F0]'
                      }`}
                    >
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Yeni Bölümleri Kontrol Et</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>
      </div>

      {/* Bottom Footer */}
      <footer
        ref={footerRef}
        className={`fixed bottom-0 left-0 right-0 z-30 min-h-[calc(58px+var(--safe-bottom))] px-4 pt-2 pb-[calc(10px+var(--safe-bottom))] backdrop-blur-xl border-t flex flex-col gap-2 transition-transform duration-250 ${
          isOled
            ? 'bg-black/95 border-[#1E1A2D]'
            : isCream
            ? 'bg-[#FBF7F0]/95 border-[#E2D8C8]'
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

            <ReaderSleepTimerBadge />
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
        onCreateQuoteCard={() => {
          if (!highlightPickerTarget) return;
          const selectedStr =
            typeof window !== 'undefined' ? window.getSelection()?.toString().trim() || '' : '';
          const quoteSource = selectedStr || highlightPickerTarget.text;
          setHighlightPickerTarget(null);
          setQuoteCardText(quoteSource);
        }}
        onClose={() => setHighlightPickerTarget(null)}
      />

      <QuoteCardModal
        open={quoteCardText !== null}
        initialQuote={quoteCardText || ''}
        bookTitle={book.title}
        bookAuthor={book.author}
        chapterTitle={displayedTitle || `Bölüm ${currentChapterIndex + 1}`}
        coverUrl={resolvedCoverUrl}
        onClose={() => setQuoteCardText(null)}
        onShowToast={onShowToast}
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
