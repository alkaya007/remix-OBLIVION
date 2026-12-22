import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  BookA,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FilePlus2,
  Globe,
  History,
  ImagePlus,
  ListOrdered,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import type { BackgroundDownloadJob } from '../services/backgroundScraper';
import type { StartTranslationOptions, TranslationJob } from '../services/translationEngine';
import { generateAutoCoverDataUrl } from '../services/coverGenerator';
import * as FenrirDB from '../services/db';
import { exportSingleBookBackupZipBlob } from '../services/libraryBackup';
import {
  computeRecapChapterRange,
  generateBookRecap,
  type RecapResult
} from '../services/recapService';
import type {
  Book,
  BookMissingDownloadSummary,
  ChapterMeta,
  DownloadJobRecord,
  HighlightColor,
  ProgressHistoryEntry,
  ReadingProgressRecord,
  ReadingShelfStatus,
  TranslationStyleId
} from '../types';
import { useBackHistory } from '../utils/backHistory';
import {
  useBookCoverPalette,
  useDynamicAtmosphereEnabled
} from '../utils/bookPalette';
import {
  formatSourceDomain,
  resolveBookSourceUrl,
  sanitizeHttpUrl
} from '../utils/bookSourceUrl';
import { useAppTheme } from '../utils/theme';
import { useBookCoverState } from '../utils/useBookCoverUrl';
import { triggerJsonDownload } from '../utils/chapterEditorUtils';
import { getBookGlossary, subscribeBookGlossary } from '../services/autoGlossary';
import { AutoGlossaryModal } from './AutoGlossaryModal';
import { BackgroundDownloadBanner } from './BackgroundDownloadBanner';
import { BookSearchModal } from './BookSearchModal';
import { ProgressHistoryModal } from './ProgressHistoryModal';
import { RecapModal } from './RecapModal';
import { FullWidthThemeRatingBar } from './SealRating';
import { TranslationPanel } from './TranslationPanel';
import type { ReaderJumpTarget } from './ReaderScreen';

const CHAPTERS_PER_PAGE = 100;

const HIGHLIGHT_BORDER_COLORS: Record<HighlightColor, string> = {
  purple: 'border-l-[#8B5CF6]',
  amber: 'border-l-amber-500',
  crimson: 'border-l-red-500',
  emerald: 'border-l-emerald-500'
};

const HIGHLIGHT_DOT_COLORS: Record<HighlightColor, string> = {
  purple: 'bg-[#8B5CF6]',
  amber: 'bg-amber-500',
  crimson: 'bg-red-500',
  emerald: 'bg-emerald-500'
};

export interface DetailToReaderSlideState {
  active: boolean;
  progress: number;
  transition: string;
  previewChapterIndex?: number | null;
}

interface BookDetailScreenProps {
  book: Book;
  isUnderlay?: boolean;
  checkingUpdates?: boolean;
  recapAvailable?: boolean;
  backgroundJob?: BackgroundDownloadJob | null;
  backgroundJobs?: BackgroundDownloadJob[];
  interruptedJobs?: DownloadJobRecord[];
  translationJob?: TranslationJob | null;
  onStopBackgroundDownload?: () => void;
  onDismissBackgroundJob?: () => void;
  onStopDownloadJob?: (jobId: string) => void;
  onDismissDownloadJob?: (jobId: string) => void;
  onResumeInterruptedJob?: (jobId: string) => void;
  onDismissInterruptedJob?: (jobId: string) => void;
  onRetryMissingChapters?: (bookId: string) => Promise<void> | void;
  onStartTranslation: (
    bookId: string,
    translationStyle?: TranslationStyleId,
    options?: StartTranslationOptions
  ) => void;
  onPauseTranslation: () => void;
  onResumeTranslation: (bookId: string, options?: StartTranslationOptions) => void;
  onBack: () => void;
  onDelete: (book: Book) => void;
  onUpdateDetails: (updates: {
    title?: string;
    coverImage?: string | null;
    coverBlob?: Blob | null;
    rating?: number;
    notes?: string;
    sourceUrl?: string | null;
    shelfStatus?: ReadingShelfStatus;
    translationStyle?: TranslationStyleId;
    autoDownloadTranslatedEpub?: boolean;
  }) => Promise<void>;
  onAppendFile: (file: File) => void;
  onCheckNewChapters?: () => void;
  onDownloadPendingUpdates?: () => void;
  onOpenEditor: () => void;
  onContinueReading: () => void;
  onJumpToReaderTarget: (target: ReaderJumpTarget) => void;
  onReaderSlideUpdate?: (state: DetailToReaderSlideState) => void;
  onProgressUpdated?: (progress: ReadingProgressRecord | null) => void;
  onRemoveHighlight: (chapterIndex: number, paragraphIndex: number) => Promise<void>;
  onBeginFilePicker?: () => void;
  onBeforeFilePicker?: () => void;
  onShowToast?: (message: string, isError?: boolean) => void;
}

function resizeImageToBlob(file: File, maxWidth = 400, quality = 0.8): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let width = img.width;
      let height = img.height;
      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas bağlamı oluşturulamadı.'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Görsel dönüştürülemedi.'));
          }
        },
        'image/jpeg',
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Görsel yüklenemedi.'));
    };
    img.src = objectUrl;
  });
}

export function BookDetailScreen({
  book,
  isUnderlay = false,
  checkingUpdates = false,
  recapAvailable = false,
  backgroundJob = null,
  backgroundJobs,
  interruptedJobs = [],
  translationJob = null,
  onStopBackgroundDownload,
  onDismissBackgroundJob,
  onStopDownloadJob,
  onDismissDownloadJob,
  onResumeInterruptedJob,
  onDismissInterruptedJob,
  onRetryMissingChapters,
  onStartTranslation,
  onPauseTranslation,
  onResumeTranslation,
  onBack,
  onDelete,
  onUpdateDetails,
  onAppendFile,
  onCheckNewChapters,
  onDownloadPendingUpdates,
  onOpenEditor,
  onContinueReading,
  onJumpToReaderTarget,
  onReaderSlideUpdate,
  onProgressUpdated,
  onRemoveHighlight,
  onBeginFilePicker,
  onBeforeFilePicker,
  onShowToast
}: BookDetailScreenProps) {
  const [title, setTitle] = useState(book.title);
  const [notes, setNotes] = useState(book.notes || '');
  const [rating, setRating] = useState(book.rating || 0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyCount, setHistoryCount] = useState(0);
  const [autoGlossaryOpen, setAutoGlossaryOpen] = useState(false);
  const [autoGlossaryCount, setAutoGlossaryCount] = useState(
    () => getBookGlossary(book.id).entries.length
  );
  const [recapOpen, setRecapOpen] = useState(false);
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapData, setRecapData] = useState<RecapResult | null>(null);
  const [recapError, setRecapError] = useState<string | null>(null);
  const [translationProgress, setTranslationProgress] = useState<{
    done: number;
    total: number;
    faulty: number;
  }>({ done: 0, total: book.totalChapters || 0, faulty: 0 });
  const [missingSummary, setMissingSummary] = useState<BookMissingDownloadSummary | null>(null);
  const [retryingMissing, setRetryingMissing] = useState(false);
  const [chaptersList, setChaptersList] = useState<ChapterMeta[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(true);
  const [chapterSearchQuery, setChapterSearchQuery] = useState('');
  const [chapterPage, setChapterPage] = useState<number>(() =>
    Math.floor(Math.max(0, book.currentChapterIndex || 0) / CHAPTERS_PER_PAGE)
  );
  const [searchVisibleLimit, setSearchVisibleLimit] = useState<number>(CHAPTERS_PER_PAGE);
  const [sourceEditorOpen, setSourceEditorOpen] = useState(false);
  const [sourceDraft, setSourceDraft] = useState('');
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [savingSource, setSavingSource] = useState(false);
  const [exportingBookBackup, setExportingBookBackup] = useState(false);
  const [exportBookBackupProgress, setExportBookBackupProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  const handleExportSingleBookBackup = useCallback(async () => {
    if (exportingBookBackup) return;
    setExportingBookBackup(true);
    setExportBookBackupProgress({ done: 0, total: Math.max(1, book.totalChapters || 1) });
    try {
      const result = await exportSingleBookBackupZipBlob(book.id, (done, total) => {
        setExportBookBackupProgress({ done, total });
      });
      triggerJsonDownload(result.blob, result.filename);
      onShowToast?.(`"${book.title}" tam kitap yedeği (.oblivion-book.zip) indirildi.`);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Tam kitap yedeği oluşturulamadı.',
        true
      );
    } finally {
      setExportingBookBackup(false);
      setExportBookBackupProgress(null);
    }
  }, [book.id, book.title, book.totalChapters, exportingBookBackup, onShowToast]);

  const detailSectionRef = useRef<HTMLElement>(null);
  const detailSlideBodyRef = useRef<HTMLDivElement>(null);
  const detailBottomCtaRef = useRef<HTMLDivElement>(null);
  const isExitingToReaderRef = useRef(false);
  const isSlideAnimatingRef = useRef(false);
  const snapBackTimerRef = useRef<number | null>(null);
  const exitSlideTimerRef = useRef<number | null>(null);
  const onReaderSlideUpdateRef = useRef(onReaderSlideUpdate);
  onReaderSlideUpdateRef.current = onReaderSlideUpdate;
  const onContinueReadingRef = useRef(onContinueReading);
  onContinueReadingRef.current = onContinueReading;
  const onJumpToReaderTargetRef = useRef(onJumpToReaderTarget);
  onJumpToReaderTargetRef.current = onJumpToReaderTarget;
  const canSwipeToReaderRef = useRef(false);
  const isOverlayOpenRef = useRef(false);
  const triggerSlideToReaderRef = useRef<
    (target?: ReaderJumpTarget | null, fromActiveDrag?: boolean) => void
  >(() => {});

  const coverInputRef = useRef<HTMLInputElement>(null);
  const appendInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const latestTitleRef = useRef(title);
  latestTitleRef.current = title;
  const latestNotesRef = useRef(notes);
  latestNotesRef.current = notes;
  const hasPendingTextSaveRef = useRef(false);
  const chaptersContainerRef = useRef<HTMLDivElement>(null);
  const settingsSectionRef = useRef<HTMLElement>(null);
  const chapterRowRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const matchingBookJobKey = useMemo(() => {
    const allJobs =
      backgroundJobs && backgroundJobs.length > 0
        ? backgroundJobs
        : backgroundJob
        ? [backgroundJob]
        : [];
    return allJobs
      .filter((j) => j.bookId === book.id)
      .map((j) => `${j.id}:${j.status}:${j.savedCount}`)
      .join('|');
  }, [backgroundJob, backgroundJobs, book.id]);

  const matchingBookInterruptedKey = useMemo(
    () =>
      interruptedJobs
        .filter((j) => j.bookId === book.id)
        .map((j) => `${j.id}:${j.status}`)
        .join('|'),
    [book.id, interruptedJobs]
  );

  useBackHistory('detail-search', !isUnderlay && searchOpen, () => setSearchOpen(false));
  useBackHistory('detail-history', !isUnderlay && historyModalOpen, () => setHistoryModalOpen(false));
  useBackHistory('detail-auto-glossary', !isUnderlay && autoGlossaryOpen, () =>
    setAutoGlossaryOpen(false)
  );
  useBackHistory('detail-recap', !isUnderlay && recapOpen, () => setRecapOpen(false));

  useEffect(() => {
    setAutoGlossaryCount(getBookGlossary(book.id).entries.length);
    return subscribeBookGlossary((changedBookId) => {
      if (!changedBookId || changedBookId === book.id) {
        setAutoGlossaryCount(getBookGlossary(book.id).entries.length);
      }
    });
  }, [book.id]);

  useEffect(() => {
    const activeBookId = book.id;
    setTitle(book.title);
    setNotes(book.notes || '');
    setRating(book.rating || 0);
    latestTitleRef.current = book.title;
    latestNotesRef.current = book.notes || '';
    hasPendingTextSaveRef.current = false;
    setRecapData(null);
    setRecapError(null);

    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (hasPendingTextSaveRef.current && activeBookId) {
          hasPendingTextSaveRef.current = false;
          void FenrirDB.updateBookPartial(activeBookId, {
            title: latestTitleRef.current,
            notes: latestNotesRef.current
          });
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  useEffect(() => {
    setRating(book.rating || 0);
  }, [book.rating]);

  useEffect(() => {
    setSourceEditorOpen(false);
    setSourceError(null);
  }, [book.id]);

  useEffect(() => {
    if (isUnderlay) return;
    let active = true;
    void FenrirDB.getProgressHistory(book.id).then((list) => {
      if (active) setHistoryCount(list.length);
    });
    return () => {
      active = false;
    };
  }, [
    isUnderlay,
    book.id,
    book.currentChapterIndex,
    book.lastParagraphIndex,
    book.scrollProgress,
    historyModalOpen
  ]);

  useEffect(() => {
    if (isUnderlay) return;
    let active = true;
    void FenrirDB.getBookTranslationProgress(book.id).then((prog) => {
      if (!active) return;
      setTranslationProgress({
        done: prog.translatedCount,
        total: prog.total,
        faulty: prog.faultyCount
      });
    });
    return () => {
      active = false;
    };
  }, [isUnderlay, book.id, book.totalChapters, translationJob?.done, translationJob?.status]);

  useEffect(() => {
    if (isUnderlay) return;
    let active = true;
    void FenrirDB.getBookMissingDownloadSummary(book.id).then((summary) => {
      if (active) setMissingSummary(summary);
    });
    return () => {
      active = false;
    };
  }, [isUnderlay, book.id, book.totalChapters, matchingBookJobKey, matchingBookInterruptedKey]);

  useEffect(() => {
    if (isUnderlay) return;
    let active = true;
    setChaptersLoading((prev) => (chaptersList.length === 0 ? true : prev));
    void FenrirDB.getBookChapterSummaries(book.id)
      .then((list) => {
        if (active) {
          setChaptersList(list);
          setChaptersLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setChaptersLoading(false);
        }
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isUnderlay,
    book.id,
    book.totalChapters,
    translationJob?.done,
    translationJob?.status,
    matchingBookJobKey,
    matchingBookInterruptedKey
  ]);

  useEffect(() => {
    setChapterSearchQuery('');
    setSearchVisibleLimit(CHAPTERS_PER_PAGE);
    setChapterPage(Math.floor(Math.max(0, book.currentChapterIndex || 0) / CHAPTERS_PER_PAGE));
    chapterRowRefs.current.clear();
    if (!isUnderlay) {
      FenrirDB.touchBookActivity(book.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, isUnderlay]);

  useEffect(() => {
    setSearchVisibleLimit(CHAPTERS_PER_PAGE);
  }, [chapterSearchQuery]);

  const applyDetailSlideVisual = useCallback((offsetPx: number, transitionCss: string) => {
    const bodyEl = detailSlideBodyRef.current;
    const ctaEl = detailBottomCtaRef.current;
    const clampedPx = Math.min(0, offsetPx);

    if (bodyEl) {
      bodyEl.style.transition = transitionCss;
      bodyEl.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
    }
    if (ctaEl) {
      ctaEl.style.transition = transitionCss;
      ctaEl.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
    }
  }, []);

  const clearDetailSlideVisual = useCallback(() => {
    const bodyEl = detailSlideBodyRef.current;
    const ctaEl = detailBottomCtaRef.current;
    if (bodyEl) {
      bodyEl.style.transition = '';
      bodyEl.style.transform = '';
    }
    if (ctaEl) {
      ctaEl.style.transition = '';
      ctaEl.style.transform = '';
    }
  }, []);

  const flushPendingDetailSave = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      hasPendingTextSaveRef.current = false;
      await onUpdateDetails({
        title: latestTitleRef.current,
        notes: latestNotesRef.current
      });
    }
  }, [onUpdateDetails]);

  const triggerSlideToReader = useCallback(
    (target: ReaderJumpTarget | null = null, fromActiveDrag = false) => {
      if (isUnderlay || isExitingToReaderRef.current) return;
      isExitingToReaderRef.current = true;
      isSlideAnimatingRef.current = true;
      if (snapBackTimerRef.current) {
        window.clearTimeout(snapBackTimerRef.current);
        snapBackTimerRef.current = null;
      }
      if (exitSlideTimerRef.current) {
        window.clearTimeout(exitSlideTimerRef.current);
        exitSlideTimerRef.current = null;
      }

      FenrirDB.touchBookActivity(book.id);
      const savePromise = flushPendingDetailSave();
      const previewChapterIndex =
        typeof target?.chapterIndex === 'number'
          ? target.chapterIndex
          : book.currentChapterIndex || 0;

      const reduced =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      const viewportW = window.innerWidth || document.documentElement.clientWidth || 390;
      const SLIDE_TRANSITION = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
      const bodyEl = detailSlideBodyRef.current;

      let finished = false;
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
          isExitingToReaderRef.current = false;
          if (target) {
            onJumpToReaderTargetRef.current(target);
          } else {
            onContinueReadingRef.current();
          }
        });
      };

      const onTransitionEnd = (ev: TransitionEvent) => {
        if (ev.target !== bodyEl || ev.propertyName !== 'transform') return;
        finishNavigation();
      };

      if (reduced || !onReaderSlideUpdateRef.current) {
        finishNavigation();
        return;
      }

      const startExitSlide = () => {
        if (bodyEl) {
          bodyEl.addEventListener('transitionend', onTransitionEnd);
        }
        applyDetailSlideVisual(-viewportW, SLIDE_TRANSITION);
        onReaderSlideUpdateRef.current?.({
          active: true,
          progress: 1,
          transition: SLIDE_TRANSITION,
          previewChapterIndex
        });
        // Safety fallback (360ms max) in case transitionend never fires
        exitSlideTimerRef.current = window.setTimeout(finishNavigation, 360);
      };

      if (fromActiveDrag) {
        startExitSlide();
      } else {
        onReaderSlideUpdateRef.current?.({
          active: true,
          progress: 0,
          transition: 'none',
          previewChapterIndex
        });
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(startExitSlide);
        });
      }
    },
    [applyDetailSlideVisual, book.currentChapterIndex, book.id, flushPendingDetailSave, isUnderlay]
  );

  triggerSlideToReaderRef.current = triggerSlideToReader;
  canSwipeToReaderRef.current =
    !isUnderlay && ((book.totalChapters || 0) > 0 || chaptersList.length > 0);
  isOverlayOpenRef.current = searchOpen || historyModalOpen || recapOpen || autoGlossaryOpen;

  // Stuck-proof left-swipe gesture ("a efekti") from Book Details -> Last Read Chapter in Reader
  useEffect(() => {
    if (isUnderlay) return;
    const container = detailSectionRef.current;
    if (!container) return;

    const SLIDE_TRANSITION = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
    const DIRECTION_LOCK_PX = 12;

    let mode: 'idle' | 'undecided' | 'vertical' | 'left-slide' = 'idle';
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lockOffsetX = 0;
    let lastLeftPx = 0;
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
      const bodyEl = detailSlideBodyRef.current;
      if (bodyEl && activeSnapEndHandler) {
        bodyEl.removeEventListener('transitionend', activeSnapEndHandler);
        activeSnapEndHandler = null;
      }
    };

    const snapBackLeftSlide = () => {
      clearPendingSnapBack();
      isSlideAnimatingRef.current = true;
      lastLeftPx = 0;

      const reduced =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      const trans = reduced ? 'none' : SLIDE_TRANSITION;
      const bodyEl = detailSlideBodyRef.current;

      let settled = false;
      const settleSnapBack = () => {
        if (settled) return;
        settled = true;
        clearPendingSnapBack();
        isSlideAnimatingRef.current = false;
        if (!isExitingToReaderRef.current) {
          clearDetailSlideVisual();
          onReaderSlideUpdateRef.current?.({
            active: false,
            progress: 0,
            transition: 'none'
          });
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

      applyDetailSlideVisual(0, trans);
      onReaderSlideUpdateRef.current?.({ active: true, progress: 0, transition: trans });

      // Safety fallback (360ms max) guarantees animation lock & inline styles always clear
      snapBackTimerRef.current = window.setTimeout(settleSnapBack, 360);
    };

    const forceCancelActiveDrag = () => {
      if (mode === 'left-slide') {
        mode = 'idle';
        snapBackLeftSlide();
        return;
      }
      mode = 'idle';
    };

    const onTouchStart = (e: TouchEvent) => {
      mode = 'idle';
      if (
        !canSwipeToReaderRef.current ||
        isExitingToReaderRef.current ||
        isSlideAnimatingRef.current
      ) {
        return;
      }
      if (e.touches.length !== 1) return;
      if (isOverlayOpenRef.current || hasOpenModalDialog()) return;
      if (hasActiveTextSelection()) return;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="slider"], [role="menu"], [data-swipe-ignore="true"]'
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
      if (touch.clientX < 16 || touch.clientX > viewportW - 16) {
        return;
      }

      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      lockOffsetX = 0;
      lastLeftPx = 0;
      mode = 'undecided';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'vertical') return;
      if (isExitingToReaderRef.current || e.touches.length !== 1) {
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
        // Strict vertical-first lock so scrolling Book Details & chapter list never stutters
        if (absY >= absX) {
          mode = 'vertical';
          return;
        }
        // Only left swipe (dx < 0) slides into the Reader
        if (dx >= 0) {
          mode = 'vertical';
          return;
        }

        clearPendingSnapBack();
        mode = 'left-slide';
        lockOffsetX = dx;
        onReaderSlideUpdateRef.current?.({
          active: true,
          progress: 0,
          transition: 'none'
        });
      }

      if (mode === 'left-slide') {
        if (e.cancelable) {
          e.preventDefault();
        }
        const dragPx = Math.max(-viewportW, Math.min(0, dx - lockOffsetX));
        lastLeftPx = Math.abs(dragPx);
        applyDetailSlideVisual(dragPx, 'none');
        onReaderSlideUpdateRef.current?.({
          active: true,
          progress: lastLeftPx / viewportW,
          transition: 'none'
        });
      }
    };

    const finishTouch = (cancelled: boolean) => {
      const currentMode = mode;
      mode = 'idle';
      if (currentMode !== 'left-slide') return;

      const elapsedMs = Math.max(1, Date.now() - startTime);
      const distanceThreshold = Math.min(70, Math.round(viewportW * 0.2));
      const isQuickFlick = lastLeftPx >= 38 && elapsedMs < 260;

      if (
        !cancelled &&
        canSwipeToReaderRef.current &&
        !isOverlayOpenRef.current &&
        !hasOpenModalDialog() &&
        !hasActiveTextSelection() &&
        (lastLeftPx >= distanceThreshold || isQuickFlick)
      ) {
        triggerSlideToReaderRef.current(null, true);
      } else {
        snapBackLeftSlide();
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
  }, [applyDetailSlideVisual, clearDetailSlideVisual, isUnderlay]);

  const handleOpenRecap = async (forceRefresh = false) => {
    setRecapOpen(true);
    setRecapLoading(true);
    setRecapError(null);
    try {
      const result = await generateBookRecap(book, forceRefresh);
      setRecapData(result);
    } catch (err: unknown) {
      setRecapError(err instanceof Error ? err.message : 'Bölüm özeti oluşturulamadı.');
    } finally {
      setRecapLoading(false);
    }
  };

  const scheduleSave = (nextTitle: string, nextNotes: string) => {
    latestTitleRef.current = nextTitle;
    latestNotesRef.current = nextNotes;
    hasPendingTextSaveRef.current = true;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      hasPendingTextSaveRef.current = false;
      void onUpdateDetails({
        title: latestTitleRef.current,
        notes: latestNotesRef.current
      });
    }, 350);
  };

  const handleBack = async () => {
    await flushPendingDetailSave();
    onBack();
  };

  const handleContinue = () => {
    triggerSlideToReader(null, false);
  };

  const handleOpenChapterFromList = (listIndex: number) => {
    triggerSlideToReader(
      {
        chapterIndex: listIndex,
        paragraphIndex: 0
      },
      false
    );
  };

  const scrollChapterRowIntoContainer = (targetListIndex: number) => {
    const safeTarget = Math.max(0, Math.min(Math.max(0, chaptersList.length - 1), targetListIndex));
    if (chapterSearchQuery.trim()) {
      setChapterSearchQuery('');
    }
    const targetPage = Math.floor(safeTarget / CHAPTERS_PER_PAGE);
    setChapterPage(targetPage);

    const scrollNow = () => {
      const container = chaptersContainerRef.current;
      const rowEl = chapterRowRefs.current.get(safeTarget);
      if (!container || !rowEl) return false;
      const containerRect = container.getBoundingClientRect();
      const rowRect = rowEl.getBoundingClientRect();
      const relativeTop = rowRect.top - containerRect.top + container.scrollTop;
      const nextTop = Math.max(
        0,
        relativeTop - container.clientHeight / 2 + rowEl.clientHeight / 2
      );
      container.scrollTo({ top: nextTop, behavior: 'smooth' });
      return true;
    };

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!scrollNow()) {
          window.setTimeout(() => {
            scrollNow();
          }, 50);
        }
      });
    });
  };

  const handleCoverSelect = async (file: File) => {
    try {
      const blob = await resizeImageToBlob(file, 400, 0.8);
      await onUpdateDetails({ coverBlob: blob });
    } catch {
      // Parent handles errors if needed
    }
  };

  const refreshTranslationStateFromDb = useCallback(() => {
    void Promise.all([
      FenrirDB.getBookTranslationProgress(book.id),
      FenrirDB.getBookChapterSummaries(book.id)
    ]).then(([prog, list]) => {
      setTranslationProgress({
        done: prog.translatedCount,
        total: prog.total,
        faulty: prog.faultyCount
      });
      setChaptersList(list);
    });
  }, [book.id]);

  const [appTheme] = useAppTheme();
  const dynamicAtmosphereEnabled = useDynamicAtmosphereEnabled();
  const { coverUrl, isLoading: coverLoading, handleImageError } = useBookCoverState(book);
  const coverSrc =
    coverUrl ||
    (!coverLoading
      ? generateAutoCoverDataUrl(title || book.title, book.author || 'Bilinmeyen Yazar')
      : null);
  const coverPalette = useBookCoverPalette(coverSrc, appTheme, {
    enabled: dynamicAtmosphereEnabled,
    seedTitle: title || book.title,
    cacheOnly: isUnderlay
  });
  const detailHaloOpacities = useMemo(() => {
    switch (appTheme) {
      case 'oled':
        return { primary: 0.30, secondary: 0.18 };
      case 'cream':
        return { primary: 0.24, secondary: 0.15 };
      case 'neon-green':
        return { primary: 0.34, secondary: 0.22 };
      case 'oblivion':
      default:
        return { primary: 0.42, secondary: 0.26 };
    }
  }, [appTheme]);
  const summaryCardGlowAlphas = useMemo(() => {
    switch (appTheme) {
      case 'oled':
        return { alpha1: 0.14, alpha2: 0.06 };
      case 'cream':
        return { alpha1: 0.13, alpha2: 0.06 };
      case 'neon-green':
        return { alpha1: 0.15, alpha2: 0.07 };
      case 'oblivion':
      default:
        return { alpha1: 0.18, alpha2: 0.08 };
    }
  }, [appTheme]);
  const ctaAmbientShadow = useMemo(
    () =>
      coverPalette
        ? {
            boxShadow: `0 10px 28px -4px rgba(${coverPalette.primaryRgb}, ${
              appTheme === 'cream' ? 0.38 : 0.56
            }), 0 0 22px rgba(${coverPalette.secondaryRgb}, ${
              appTheme === 'cream' ? 0.20 : 0.32
            })`
          }
        : undefined,
    [appTheme, coverPalette]
  );
  const shelfStatus: ReadingShelfStatus = book.shelfStatus || 'reading';
  const total = Math.max(1, book.totalChapters || chaptersList.length || 1);
  const current = Math.min(total, (book.currentChapterIndex || 0) + 1);
  const readCount = book.readChapters?.length ?? 0;
  const highlights = book.highlights || [];
  const recapRange = computeRecapChapterRange(book);
  const pct = Math.min(
    100,
    Math.max(
      0,
      Math.round(((book.currentChapterIndex || 0) + (book.scrollProgress || 0)) / total * 100)
    )
  );
  const readChapterSet = useMemo(() => new Set(book.readChapters || []), [book.readChapters]);
  const resolvedSourceUrl = useMemo(
    () => resolveBookSourceUrl(book, chaptersList),
    [book, chaptersList]
  );
  const resolvedSourceDomain = useMemo(
    () => (resolvedSourceUrl ? formatSourceDomain(resolvedSourceUrl) : ''),
    [resolvedSourceUrl]
  );

  const handleOpenSourceEditor = () => {
    setSourceDraft(book.sourceUrl || resolvedSourceUrl || '');
    setSourceError(null);
    setSourceEditorOpen(true);
  };

  const handleSaveSourceUrl = async () => {
    if (savingSource) return;
    const trimmed = sourceDraft.trim();
    if (!trimmed) {
      setSavingSource(true);
      try {
        await onUpdateDetails({ sourceUrl: null });
        setSourceEditorOpen(false);
        setSourceError(null);
      } finally {
        setSavingSource(false);
      }
      return;
    }

    const validUrl = sanitizeHttpUrl(trimmed);
    if (!validUrl) {
      setSourceError('Lütfen geçerli bir http:// veya https:// bağlantısı girin.');
      return;
    }

    setSavingSource(true);
    try {
      await onUpdateDetails({ sourceUrl: validUrl });
      setSourceEditorOpen(false);
      setSourceError(null);
    } finally {
      setSavingSource(false);
    }
  };

  const activeChapterPos = Math.min(
    Math.max(0, chaptersList.length - 1),
    Math.max(0, book.currentChapterIndex || 0)
  );
  const activeChapterPageIndex = Math.floor(activeChapterPos / CHAPTERS_PER_PAGE);
  const totalChapterPages = Math.max(1, Math.ceil(chaptersList.length / CHAPTERS_PER_PAGE));
  const safeChapterPage = Math.max(0, Math.min(chapterPage, totalChapterPages - 1));
  const isChapterSearchActive = chapterSearchQuery.trim().length > 0;

  const filteredSearchChapters = useMemo(() => {
    const trimmed = chapterSearchQuery.trim().toLocaleLowerCase('tr');
    if (!trimmed) return [] as Array<{ ch: ChapterMeta; listIndex: number }>;
    const numericQuery = trimmed.replace(/^#/, '');
    const matches: Array<{ ch: ChapterMeta; listIndex: number }> = [];
    for (let listIndex = 0; listIndex < chaptersList.length; listIndex++) {
      const ch = chaptersList[listIndex];
      const displayNo = String(listIndex + 1);
      const rawNo = String(ch.index + 1);
      const titleLower = (ch.title || '').toLocaleLowerCase('tr');
      if (
        displayNo.includes(numericQuery) ||
        rawNo.includes(numericQuery) ||
        titleLower.includes(trimmed)
      ) {
        matches.push({ ch, listIndex });
      }
    }
    return matches;
  }, [chapterSearchQuery, chaptersList]);

  const visibleChapters = useMemo(() => {
    if (isChapterSearchActive) {
      return filteredSearchChapters.slice(0, searchVisibleLimit);
    }
    const start = safeChapterPage * CHAPTERS_PER_PAGE;
    const end = Math.min(chaptersList.length, start + CHAPTERS_PER_PAGE);
    const slice: Array<{ ch: ChapterMeta; listIndex: number }> = [];
    for (let listIndex = start; listIndex < end; listIndex++) {
      slice.push({ ch: chaptersList[listIndex], listIndex });
    }
    return slice;
  }, [
    chaptersList,
    filteredSearchChapters,
    isChapterSearchActive,
    safeChapterPage,
    searchVisibleLimit
  ]);

  const handleSelectChapterPage = (nextPage: number) => {
    const clamped = Math.max(0, Math.min(totalChapterPages - 1, nextPage));
    setChapterPage(clamped);
    if (chaptersContainerRef.current) {
      chaptersContainerRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  const renderChapterPagerBar = (position: 'top' | 'bottom') => {
    if (isChapterSearchActive || totalChapterPages <= 1) return null;
    return (
      <div
        className={`flex items-center justify-between gap-2 ${
          position === 'bottom'
            ? 'px-3.5 py-2.5 border-t border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 bg-[#0D0B16]/75 cream:bg-[#EFE7D9] neon-green:bg-[#0A110E]'
            : 'pt-0.5'
        }`}
      >
        <button
          type="button"
          disabled={safeChapterPage <= 0}
          onClick={() => handleSelectChapterPage(safeChapterPage - 1)}
          aria-label="Önceki bölüm sayfası"
          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#1A172B]/90 cream:bg-[#FFFFFF] neon-green:bg-[#13201A] hover:bg-[#241F3A] cream:hover:bg-[#FBF7F0] neon-green:hover:bg-[#1A2B23] disabled:opacity-35 border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[11px] font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1 transition-colors shrink-0"
        >
          <ChevronLeft className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
          <span>Önceki</span>
        </button>

        <select
          aria-label="Bölüm aralığı seçin"
          value={safeChapterPage}
          onChange={(e) => handleSelectChapterPage(Number(e.target.value))}
          className="min-h-[34px] flex-1 min-w-0 max-w-[200px] px-2.5 py-1 rounded-lg bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/30 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-[11px] font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] text-center tabular-nums outline-none"
        >
          {Array.from({ length: totalChapterPages }, (_, pageIdx) => {
            const fromNo = pageIdx * CHAPTERS_PER_PAGE + 1;
            const toNo = Math.min(chaptersList.length, (pageIdx + 1) * CHAPTERS_PER_PAGE);
            const hasActive = pageIdx === activeChapterPageIndex;
            return (
              <option key={pageIdx} value={pageIdx}>
                {fromNo}–{toNo}
                {hasActive ? ' ★' : ''}
              </option>
            );
          })}
        </select>

        <button
          type="button"
          disabled={safeChapterPage >= totalChapterPages - 1}
          onClick={() => handleSelectChapterPage(safeChapterPage + 1)}
          aria-label="Sonraki bölüm sayfası"
          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#1A172B]/90 cream:bg-[#FFFFFF] neon-green:bg-[#13201A] hover:bg-[#241F3A] cream:hover:bg-[#FBF7F0] neon-green:hover:bg-[#1A2B23] disabled:opacity-35 border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[11px] font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1 transition-colors shrink-0"
        >
          <span>Sonraki</span>
          <ChevronRight className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
        </button>
      </div>
    );
  };

  return (
    <section
      ref={detailSectionRef}
      className="min-h-dvh w-full flex flex-col oblivion-backdrop touch-pan-y"
      aria-label="Kitap Detayları"
    >
      <div ref={detailSlideBodyRef} className="relative flex-1 flex flex-col will-change-transform">
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-[480px] oled:h-[420px] z-0 overflow-hidden transition-opacity duration-500 ease-out motion-reduce:transition-none ${
          coverPalette ? 'opacity-100' : 'opacity-0'
        }`}
        style={
          coverPalette
            ? {
                backgroundImage: `radial-gradient(ellipse 84% 62% at 22% 8%, rgba(${coverPalette.primaryRgb}, ${detailHaloOpacities.primary}), transparent 78%), radial-gradient(ellipse 70% 54% at 82% 18%, rgba(${coverPalette.secondaryRgb}, ${detailHaloOpacities.secondary}), transparent 78%)`
              }
            : undefined
        }
      />
      <header
        className="sticky top-0 z-20 h-[calc(52px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 backdrop-blur-xl border-b border-[#2A2442] px-3 sm:px-6 flex items-center justify-between gap-2 shrink-0"
        style={
          coverPalette
            ? {
                borderBottomColor: `rgba(${coverPalette.primaryRgb}, 0.38)`
              }
            : undefined
        }
      >
        <button
          type="button"
          onClick={handleBack}
          aria-label="Kütüphaneye dön"
          title="Kütüphaneye dön"
          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <span className="font-brand-gothic text-base font-bold text-[#E2E8F0] truncate">
          Kitap Detayları
        </span>

        <button
          type="button"
          onClick={() => onDelete(book)}
          aria-label="Kitabı sil"
          title="Kitabı sil"
          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-red-400 hover:bg-red-500/15 transition-colors"
        >
          <Trash2 className="w-5 h-5" />
        </button>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-4 sm:py-5 pb-[calc(88px+var(--safe-bottom))] md:pb-10 flex flex-col gap-5">
        {/* 1. Compact Top Book Header: Cover + Title + Progress + Cover Pick + Full-Width Rating Bar */}
        <section
          aria-label="Kitap Özeti"
          className="relative overflow-hidden rounded-2xl bg-[#12101E]/85 cream:bg-[#F3EDE2] border border-[#2A2442] cream:border-[#E2D8C8] p-3.5 sm:p-4 flex flex-col gap-3.5 shadow-[0_8px_28px_rgba(0,0,0,0.28)] cream:shadow-xs"
          style={
            coverPalette
              ? {
                  borderColor: `rgba(${coverPalette.primaryRgb}, 0.44)`
                }
              : undefined
          }
        >
          {/* Subtle inner corner cover-color reflection (never blocks card legibility) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-0 transition-opacity duration-500 ease-out motion-reduce:transition-none ${
              coverPalette ? 'opacity-100' : 'opacity-0'
            }`}
            style={
              coverPalette
                ? {
                    backgroundImage: `linear-gradient(135deg, rgba(${coverPalette.primaryRgb}, ${summaryCardGlowAlphas.alpha1}) 0%, rgba(${coverPalette.secondaryRgb}, ${summaryCardGlowAlphas.alpha2}) 42%, transparent 78%)`
                  }
                : undefined
            }
          />
          <div className="relative z-10 flex items-stretch gap-3.5 sm:gap-5">
            <div
              className="w-[92px] sm:w-[116px] aspect-[2/3] rounded-xl sm:rounded-2xl bg-[#0D0B16] cream:bg-[#EFE7D9] border border-[#2A2442] cream:border-[#E2D8C8] overflow-hidden flex items-center justify-center shadow-[0_6px_20px_rgba(0,0,0,0.45)] cream:shadow-sm shrink-0 self-start"
              style={
                coverPalette
                  ? {
                      borderColor: `rgba(${coverPalette.primaryRgb}, ${
                        appTheme === 'cream' ? 0.38 : 0.48
                      })`,
                      boxShadow:
                        appTheme === 'cream'
                          ? `0 12px 28px -5px rgba(${coverPalette.primaryRgb}, 0.44), 0 4px 10px rgba(36, 30, 26, 0.14)`
                          : `0 14px 36px -5px rgba(${coverPalette.primaryRgb}, 0.54), 0 4px 12px rgba(0, 0, 0, 0.44)`
                    }
                  : undefined
              }
            >
              {coverSrc ? (
                <img
                  src={coverSrc}
                  alt={book.title}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    handleImageError();
                  }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <BookOpen className="w-9 h-9 sm:w-11 sm:h-11 text-[#8B5CF6]/60" aria-hidden="true" />
              )}
            </div>

            <div className="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
              <div className="space-y-1 min-w-0">
                <h1 className="font-brand-gothic text-base sm:text-xl font-bold text-[#E2E8F0] cream:text-[#241E1A] leading-snug line-clamp-2">
                  {title || book.title}
                </h1>
                {book.author && (
                  <p className="text-xs text-[#94A3B8] cream:text-[#6B6056] truncate">
                    {book.author}
                  </p>
                )}
                <div
                  className="text-xs text-[#C4B5FD] cream:text-[#6D28D9] font-medium tabular-nums"
                  style={coverPalette ? { color: coverPalette.softTextHex } : undefined}
                >
                  Bölüm {current}/{total} · {readCount} okundu · %{pct}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (book.isHidden) (onBeforeFilePicker ?? onBeginFilePicker)?.();
                    coverInputRef.current?.click();
                  }}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#0D0B16]/85 cream:bg-[#FFFFFF] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9] border border-[#2A2442] cream:border-[#E2D8C8] text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <ImagePlus className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                  <span>Kapak Seç</span>
                </button>

                <button
                  type="button"
                  onClick={handleContinue}
                  style={ctaAmbientShadow}
                  className="hidden md:inline-flex min-h-[40px] ml-auto px-4 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.98] text-white text-xs font-bold items-center gap-1.5 shadow-[0_0_16px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap"
                >
                  <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Okumaya Devam Et</span>
                </button>
              </div>
            </div>
          </div>

          <div className="relative z-10">
            <FullWidthThemeRatingBar
              rating={rating}
              onCommitRating={(nextVal) => {
                setRating(nextVal);
                void onUpdateDetails({ rating: nextVal });
              }}
            />
          </div>

          <input
            ref={coverInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleCoverSelect(file);
              e.target.value = '';
            }}
          />
        </section>

        {/* 2. Book Info & Updates (Above Chapters List) */}
        <section aria-label="Kitap Bilgileri ve Güncelleme" className="space-y-3">
          <div className="rounded-2xl bg-[#12101E]/80 cream:bg-[#F3EDE2] border border-[#2A2442] cream:border-[#E2D8C8] p-3.5 sm:p-4 space-y-3.5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="detail-title-input" className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B6056]">
                Kitap Adı
              </label>
              <input
                id="detail-title-input"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  scheduleSave(e.target.value, notes);
                }}
                placeholder="Kitap adını düzenle"
                className="w-full min-h-[44px] bg-[#0D0B16]/85 cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A] border border-[#2A2442] cream:border-[#E2D8C8] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm outline-none transition-colors"
              />
            </div>

            {!book.isHidden && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="detail-shelf-select" className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B6056]">
                  Kütüphane Raf Durumu
                </label>
                <select
                  id="detail-shelf-select"
                  value={shelfStatus}
                  onChange={(e) =>
                    void onUpdateDetails({ shelfStatus: e.target.value as ReadingShelfStatus })
                  }
                  className="w-full min-h-[42px] bg-[#0D0B16]/85 cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A] border border-[#2A2442] cream:border-[#E2D8C8] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2 text-sm outline-none transition-colors"
                >
                  <option value="reading">Okunuyor</option>
                  <option value="awaiting_update">Askıda</option>
                  <option value="completed">Bitti</option>
                </select>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor="detail-notes-input" className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B6056]">
                Kitap Hakkında Notlarım
              </label>
              <textarea
                id="detail-notes-input"
                rows={3}
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                  scheduleSave(title, e.target.value);
                }}
                placeholder="Kitapla ilgili notlarını buraya yazabilirsin..."
                className="w-full bg-[#0D0B16]/85 cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A] border border-[#2A2442] cream:border-[#E2D8C8] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed outline-none transition-colors resize-y min-h-[88px]"
              />
            </div>
          </div>

          {(() => {
            const allJobs =
              backgroundJobs && backgroundJobs.length > 0
                ? backgroundJobs
                : backgroundJob
                ? [backgroundJob]
                : [];
            const bookJobs = allJobs.filter((j) => j.bookId === book.id);
            const bookInterrupted = interruptedJobs.filter((j) => j.bookId === book.id);
            const isThisBookDownloading = bookJobs.some(
              (j) => j.status === 'running' || j.status === 'queued'
            );
            const showRetryMissing = Boolean(
              missingSummary &&
                missingSummary.failedCount > 0 &&
                !missingSummary.hasActiveJob &&
                !isThisBookDownloading &&
                onRetryMissingChapters
            );

            return (
              <>
                {(bookJobs.length > 0 || bookInterrupted.length > 0) &&
                  onStopBackgroundDownload &&
                  onDismissBackgroundJob && (
                    <BackgroundDownloadBanner
                      jobs={bookJobs}
                      interruptedJobs={bookInterrupted}
                      onStop={onStopBackgroundDownload}
                      onDismiss={onDismissBackgroundJob}
                      onStopJob={onStopDownloadJob}
                      onDismissJob={onDismissDownloadJob}
                      onResumeInterrupted={onResumeInterruptedJob}
                      onDismissInterrupted={onDismissInterruptedJob}
                      onShowToast={onShowToast}
                    />
                  )}

                {showRetryMissing && missingSummary && onRetryMissingChapters && (
                  <button
                    type="button"
                    disabled={retryingMissing}
                    onClick={() => {
                      setRetryingMissing(true);
                      void Promise.resolve(onRetryMissingChapters(book.id)).finally(() => {
                        setRetryingMissing(false);
                      });
                    }}
                    className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 cream:bg-[#FEF3C7] cream:hover:bg-[#FDE68A] disabled:opacity-60 border border-amber-500/45 cream:border-amber-500/50 text-sm font-semibold text-[#FDE68A] cream:text-[#78350F] inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    {retryingMissing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-amber-300 cream:text-[#B45309]" aria-hidden="true" />
                        <span>Eksik Bölümler Kuyruğa Alınıyor...</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-4 h-4 text-amber-300 cream:text-[#B45309]" aria-hidden="true" />
                        <span>{missingSummary.failedCount} Eksik Bölümü Yeniden Dene</span>
                      </>
                    )}
                  </button>
                )}

                {book.sourceUrl && (book.pendingNewCount || 0) > 0 && onDownloadPendingUpdates && (
                  <button
                    type="button"
                    disabled={isThisBookDownloading || checkingUpdates}
                    onClick={onDownloadPendingUpdates}
                    className="min-h-[46px] w-full px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(168,85,247,0.45)] transition-all"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    <span>+{book.pendingNewCount} Eksik/Yeni Bölüm İndir</span>
                  </button>
                )}

                {book.sourceUrl && onCheckNewChapters && (
                  <button
                    type="button"
                    disabled={checkingUpdates || isThisBookDownloading}
                    onClick={onCheckNewChapters}
                    className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 cream:bg-[#7C3AED]/10 cream:hover:bg-[#7C3AED]/18 disabled:opacity-60 border border-[#8B5CF6]/45 cream:border-[#7C3AED]/40 text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    {checkingUpdates ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                        <span>Eksik / Yeni Bölümler Taranıyor...</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                        <span>Eksik / Yeni Bölümleri Kontrol Et</span>
                      </>
                    )}
                  </button>
                )}
              </>
            );
          })()}
        </section>

        {/* 3. Chapters List */}
        <section aria-label="Bölümler Listesi" className="space-y-2.5">
          <div className="rounded-2xl bg-[#12101E]/85 cream:bg-[#F3EDE2] border border-[#2A2442] cream:border-[#E2D8C8] overflow-hidden">
            <div className="px-3.5 py-3 border-b border-[#2A2442] cream:border-[#E2D8C8] bg-[#0D0B16]/75 cream:bg-[#EFE7D9] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A]">
                  <ListOrdered className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] shrink-0" aria-hidden="true" />
                  <span>Bölümler</span>
                  <span className="text-xs text-[#C4B5FD] cream:text-[#6D28D9] font-medium tabular-nums ml-1">
                    ({chaptersList.length > 0 ? chaptersList.length : total} · {readCount} okundu)
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    settingsSectionRef.current?.scrollIntoView({
                      behavior: 'smooth',
                      block: 'start'
                    })
                  }
                  className="min-h-[30px] px-2.5 py-1 rounded-lg bg-[#1A172B]/80 cream:bg-[#FFFFFF] hover:bg-[#241F3A] cream:hover:bg-[#FBF7F0] border border-[#2A2442] cream:border-[#E2D8C8] text-[11px] font-medium text-[#CBD5E1] cream:text-[#463C34] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                >
                  <span>Çeviri ve Araçlar</span>
                  <ChevronDown className="w-3 h-3 text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                </button>
              </div>

              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-[#64748B] cream:text-[#8C7F73] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={chapterSearchQuery}
                  onChange={(e) => setChapterSearchQuery(e.target.value)}
                  placeholder="Bölüm no veya başlık ara..."
                  aria-label="Bölüm listesinde ara"
                  className="w-full min-h-[38px] bg-[#09080E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] border border-[#2A2442] cream:border-[#E2D8C8] focus:border-[#8B5CF6] rounded-lg pl-8 pr-8 py-1.5 text-xs outline-none transition-colors"
                />
                {chapterSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setChapterSearchQuery('')}
                    aria-label="Bölüm aramasını temizle"
                    className="w-7 h-7 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] absolute right-1 top-1/2 -translate-y-1/2 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {chaptersList.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => scrollChapterRowIntoContainer(activeChapterPos)}
                    className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#8B5CF6]/15 cream:bg-[#7C3AED]/12 neon-green:bg-[#00E676]/14 hover:bg-[#8B5CF6]/25 cream:hover:bg-[#7C3AED]/18 neon-green:hover:bg-[#00E676]/22 border border-[#8B5CF6]/40 cream:border-[#7C3AED]/35 neon-green:border-[#00E676]/35 text-[11px] font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] truncate transition-colors"
                  >
                    Kaldığım Yere Git (Bölüm {activeChapterPos + 1})
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollChapterRowIntoContainer(chaptersList.length - 1)}
                    className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#1A172B]/80 cream:bg-[#FFFFFF] neon-green:bg-[#13201A] hover:bg-[#241F3A] cream:hover:bg-[#FBF7F0] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[11px] font-semibold text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#E8F3EC] truncate transition-colors"
                  >
                    En Sona Git (Bölüm {chaptersList.length})
                  </button>
                </div>
              )}

              {renderChapterPagerBar('top')}

              {isChapterSearchActive && (
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums">
                  <span>
                    {filteredSearchChapters.length.toLocaleString('tr-TR')} eşleşme bulundu
                    {filteredSearchChapters.length > visibleChapters.length
                      ? ` (ilk ${visibleChapters.length} gösteriliyor)`
                      : ''}
                  </span>
                </div>
              )}
            </div>

            <div
              ref={chaptersContainerRef}
              className="max-h-[420px] sm:max-h-[460px] overflow-y-auto divide-y divide-[#2A2442]/60"
            >
              {chaptersLoading && chaptersList.length === 0 ? (
                <div className="px-4 py-8 flex items-center justify-center gap-2 text-xs text-[#94A3B8]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" aria-hidden="true" />
                  <span>Bölüm listesi yükleniyor...</span>
                </div>
              ) : visibleChapters.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-[#94A3B8]">
                  {isChapterSearchActive
                    ? `"${chapterSearchQuery.trim()}" ile eşleşen bölüm bulunamadı.`
                    : 'Bu kitapta henüz bölüm bulunmuyor.'}
                </div>
              ) : (
                <>
                  {visibleChapters.map(({ ch, listIndex }) => {
                    const isActive = listIndex === activeChapterPos;
                    const isRead = readChapterSet.has(listIndex) || readChapterSet.has(ch.index);
                    const status = ch.status || ch.translationStatus;
                    const isTranslated = status === 'translated' || ch.isTranslated;
                    const isFaulty = status === 'faulty';

                    return (
                      <button
                        key={ch.id || `${book.id}_${listIndex}`}
                        ref={(el) => {
                          if (el) {
                            chapterRowRefs.current.set(listIndex, el);
                          } else {
                            chapterRowRefs.current.delete(listIndex);
                          }
                        }}
                        type="button"
                        onClick={() => void handleOpenChapterFromList(listIndex)}
                        className={`w-full min-h-[48px] px-3.5 py-2.5 text-left flex items-center justify-between gap-2.5 transition-colors ${
                          isActive
                            ? 'bg-[#8B5CF6]/18 cream:bg-[#7C3AED]/12 neon-green:bg-[#00E676]/14 hover:bg-[#8B5CF6]/25 cream:hover:bg-[#7C3AED]/16 neon-green:hover:bg-[#00E676]/20 border-l-2 border-l-[#A855F7] cream:border-l-[#7C3AED] neon-green:border-l-[#00E676]'
                            : 'hover:bg-[#1A172B]/70 cream:hover:bg-[#EFE7D9] neon-green:hover:bg-[#13201A]'
                        }`}
                      >
                        <div className="min-w-0 flex-1 flex items-center gap-2.5">
                          <span
                            className={`min-w-[44px] h-7 px-1.5 rounded-lg text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0 border ${
                              isActive
                                ? 'bg-[#8B5CF6]/25 cream:bg-[#7C3AED]/16 neon-green:bg-[#00E676]/18 border-[#A855F7]/60 cream:border-[#7C3AED]/45 neon-green:border-[#00E676]/55 text-[#F3E8FF] cream:text-[#5B21B6] neon-green:text-[#00E676]'
                                : isRead
                                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                                : 'bg-[#09080E]/80 cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]'
                            }`}
                          >
                            {listIndex + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-xs sm:text-[13px] font-medium truncate ${
                                isActive
                                  ? 'text-[#F3E8FF] cream:text-[#5B21B6] neon-green:text-[#00E676] font-semibold'
                                  : isRead
                                  ? 'text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#C4DDD0]'
                                  : 'text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                              }`}
                            >
                              {ch.title || `Bölüm ${listIndex + 1}`}
                            </div>
                            {isActive && (
                              <div className="text-[10px] font-medium text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF]">
                                Kaldığın bölüm
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isRead && (
                            <span
                              title="Okundu"
                              aria-label="Okundu"
                              className="w-5 h-5 rounded-md bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400"
                            >
                              <Check className="w-3 h-3" aria-hidden="true" />
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                              isTranslated
                                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                                : isFaulty
                                ? 'bg-amber-500/12 border-amber-500/40 text-amber-300'
                                : 'bg-[#09080E]/80 cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]'
                            }`}
                          >
                            {isTranslated ? 'Çevrildi' : isFaulty ? 'Sorunlu' : 'Bekliyor'}
                          </span>
                        </div>
                      </button>
                    );
                  })}

                  {isChapterSearchActive &&
                    filteredSearchChapters.length > visibleChapters.length && (
                      <div className="p-3 bg-[#0D0B16]/70 cream:bg-[#EFE7D9] neon-green:bg-[#0A110E] flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSearchVisibleLimit((prev) => prev + CHAPTERS_PER_PAGE)
                          }
                          className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 cream:bg-[#7C3AED]/14 cream:hover:bg-[#7C3AED]/22 neon-green:bg-[#00E676]/16 neon-green:hover:bg-[#00E676]/24 border border-[#8B5CF6]/45 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/35 text-xs font-semibold text-[#E2E8F0] cream:text-[#5B21B6] neon-green:text-[#00E676] transition-colors tabular-nums"
                        >
                          Daha Fazla Göster (+{CHAPTERS_PER_PAGE} · Kalan{' '}
                          {(filteredSearchChapters.length - visibleChapters.length).toLocaleString(
                            'tr-TR'
                          )}
                          )
                        </button>
                        <button
                          type="button"
                          onClick={() => setSearchVisibleLimit(filteredSearchChapters.length)}
                          className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#1A172B]/85 hover:bg-[#241F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#FBF7F0] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-xs font-medium text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#E8F3EC] transition-colors"
                        >
                          Tümünü Göster
                        </button>
                      </div>
                    )}
                </>
              )}
            </div>

            {renderChapterPagerBar('bottom')}
          </div>
        </section>

        {/* 4. Translation & Other Tools (Below Chapters List) */}
        <section
          ref={settingsSectionRef}
          id="book-settings-section"
          aria-label="Çeviri ve Diğer Araçlar"
          className="pt-2 space-y-4 scroll-mt-[calc(64px+var(--safe-top))]"
        >
          <div className="flex items-center gap-2 pb-1 border-b border-[#2A2442] cream:border-[#E2D8C8]">
            <Settings2 className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] shrink-0" aria-hidden="true" />
            <h2 className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] cream:text-[#241E1A]">
              Çeviri ve Diğer Araçlar
            </h2>
          </div>

          {/* AI Translation & Reader Tools */}
          <div className="flex flex-col gap-3">
            {/* Smart Turkish Translation Engine v2 Panel */}
            <TranslationPanel
              book={book}
              totalChaptersFallback={total}
              translationProgress={translationProgress}
              translationJob={translationJob}
              onStartTranslation={onStartTranslation}
              onStopTranslation={onPauseTranslation}
              onResumeTranslation={onResumeTranslation}
              onUpdateDetails={onUpdateDetails}
              onAfterScan={() => {
                refreshTranslationStateFromDb();
              }}
              onShowToast={onShowToast}
            />

            <button
              type="button"
              onClick={() => setAutoGlossaryOpen(true)}
              className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] hover:border-[#8B5CF6]/55 cream:bg-[#F3EDE2] cream:hover:bg-[#EBE2D3] cream:border-[#E2D8C8] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:hover:bg-[#14221C] neon-green:border-[#00E676]/25 neon-green:hover:border-[#00E676]/55 text-sm font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#ECFDF5] flex items-center justify-between gap-2 transition-colors"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <BookA
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
                <span className="truncate">Otomatik Terim Sözlüğü</span>
              </span>
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold tabular-nums shrink-0 bg-[#8B5CF6]/18 text-[#C4B5FD] cream:bg-[#7C3AED]/12 cream:text-[#6D28D9] neon-green:bg-[#00E676]/14 neon-green:text-[#00E676]">
                {autoGlossaryCount} terim
              </span>
            </button>

            {recapAvailable && (
              <button
                type="button"
                onClick={() => void handleOpenRecap(false)}
                className="min-h-[46px] w-full px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6]/20 to-[#A855F7]/20 hover:from-[#8B5CF6]/30 hover:to-[#A855F7]/30 border border-[#8B5CF6]/55 text-sm font-semibold text-[#F3E8FF] flex items-center justify-between gap-2 shadow-[0_0_16px_rgba(139,92,246,0.2)] transition-all"
              >
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#C4B5FD] shrink-0" aria-hidden="true" />
                  <span>Son {recapRange.indices.length} Bölümü Özetle</span>
                </span>
                <span className="text-[11px] font-medium text-[#C4B5FD] tabular-nums">
                  {recapRange.rangeLabel}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setHistoryModalOpen(true)}
              className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] hover:border-[#8B5CF6]/55 text-sm font-medium text-[#E2E8F0] flex items-center justify-between gap-2 transition-colors"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <History className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                <span className="truncate">Son Okuma Konumları / İlerlemeyi Kurtar</span>
              </span>
              {historyCount > 0 && (
                <span className="text-[11px] font-medium text-[#C4B5FD] tabular-nums shrink-0">
                  {historyCount} konum
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-sm font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Search className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
              <span>Kitap İçi Tam Metin Ara</span>
            </button>

            <button
              type="button"
              onClick={onOpenEditor}
              className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-sm font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <SlidersHorizontal className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
              <span>Bölüm ve Terim Editörü (Sesli Testli)</span>
            </button>

            <button
              type="button"
              disabled={exportingBookBackup}
              onClick={() => void handleExportSingleBookBackup()}
              className="min-h-[54px] w-full px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] hover:border-[#8B5CF6]/55 cream:bg-[#F3EDE2] cream:hover:bg-[#EBE2D3] cream:border-[#E2D8C8] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:hover:bg-[#14221C] neon-green:border-[#00E676]/25 neon-green:hover:border-[#00E676]/55 disabled:opacity-60 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#ECFDF5] inline-flex items-center justify-center gap-2.5 transition-colors"
            >
              {exportingBookBackup ? (
                <Loader2
                  className="w-4 h-4 animate-spin text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
              ) : (
                <Archive
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex flex-col items-start text-left leading-tight">
                <span className="text-sm font-medium truncate max-w-full">
                  {exportingBookBackup
                    ? exportBookBackupProgress && exportBookBackupProgress.total > 0
                      ? `Hazırlanıyor (${exportBookBackupProgress.done}/${exportBookBackupProgress.total})...`
                      : 'Hazırlanıyor...'
                    : 'Bu Kitabı Yedekle / Dışa Aktar (.zip)'}
                </span>
                <span className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate max-w-full">
                  Bölümler, çeviriler, görseller, notlar, yer imleri ve sözlük dahil
                </span>
              </span>
            </button>

            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2 items-stretch">
                <button
                  type="button"
                  onClick={() => {
                    if (book.isHidden) (onBeforeFilePicker ?? onBeginFilePicker)?.();
                    appendInputRef.current?.click();
                  }}
                  className="min-h-[48px] min-w-0 px-3 py-2 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] hover:border-[#8B5CF6]/55 cream:bg-[#F3EDE2] cream:hover:bg-[#EBE2D3] cream:border-[#E2D8C8] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:hover:bg-[#14221C] neon-green:border-[#00E676]/25 neon-green:hover:border-[#00E676]/55 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#ECFDF5] inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <FilePlus2
                    className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex flex-col items-start leading-tight text-left">
                    <span className="text-xs sm:text-sm font-medium truncate max-w-full">
                      Bölüm Ekle
                    </span>
                    <span className="text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#86EFAC]/75 truncate max-w-full">
                      .epub / .txt / .json
                    </span>
                  </span>
                </button>

                {resolvedSourceUrl ? (
                  <div className="min-w-0 flex items-stretch gap-1.5">
                    <a
                      href={resolvedSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={resolvedSourceUrl}
                      className="flex-1 min-w-0 min-h-[48px] px-2.5 sm:px-3 py-2 rounded-xl bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/45 hover:border-[#A855F7]/70 cream:bg-[#7C3AED]/10 cream:hover:bg-[#7C3AED]/18 cream:border-[#7C3AED]/40 neon-green:bg-[#00E676]/12 neon-green:hover:bg-[#00E676]/20 neon-green:border-[#00E676]/40 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#ECFDF5] inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <ExternalLink
                        className="w-4 h-4 text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex flex-col items-start leading-tight text-left">
                        <span className="text-xs sm:text-sm font-semibold truncate max-w-full">
                          Kaynağa Git
                        </span>
                        {resolvedSourceDomain && (
                          <span className="text-[10px] text-[#C4B5FD]/85 cream:text-[#6D28D9] neon-green:text-[#86EFAC] truncate max-w-full">
                            {resolvedSourceDomain}
                          </span>
                        )}
                      </span>
                    </a>
                    <button
                      type="button"
                      onClick={handleOpenSourceEditor}
                      aria-label="Kaynak linkini düzenle"
                      title="Kaynak linkini düzenle"
                      className="w-10 shrink-0 min-h-[48px] rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] hover:border-[#8B5CF6]/55 cream:bg-[#F3EDE2] cream:hover:bg-[#EBE2D3] cream:border-[#E2D8C8] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:hover:bg-[#14221C] neon-green:border-[#00E676]/25 neon-green:hover:border-[#00E676]/55 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#86EFAC] inline-flex items-center justify-center transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenSourceEditor}
                    className="min-h-[48px] min-w-0 px-3 py-2 rounded-xl bg-[#12101E]/75 hover:bg-[#1A172B] border border-[#2A2442] hover:border-[#8B5CF6]/55 cream:bg-[#F3EDE2] cream:hover:bg-[#EBE2D3] cream:border-[#E2D8C8] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:hover:bg-[#14221C] neon-green:border-[#00E676]/25 neon-green:hover:border-[#00E676]/55 text-xs sm:text-sm font-medium text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#ECFDF5] inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Globe
                      className="w-4 h-4 text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#00E676] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">Kaynak Linki Ekle</span>
                  </button>
                )}
              </div>

              {sourceEditorOpen && (
                <div className="rounded-xl bg-[#12101E]/90 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/30 p-3 space-y-2">
                  <label
                    htmlFor="detail-source-url-input"
                    className="block text-[11px] font-semibold text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#86EFAC]"
                  >
                    Roman Kaynak Bağlantısı (http:// veya https://)
                  </label>
                  <input
                    id="detail-source-url-input"
                    type="url"
                    inputMode="url"
                    value={sourceDraft}
                    onChange={(e) => {
                      setSourceDraft(e.target.value);
                      if (sourceError) setSourceError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSaveSourceUrl();
                      } else if (e.key === 'Escape') {
                        setSourceEditorOpen(false);
                        setSourceError(null);
                      }
                    }}
                    placeholder="https://site.com/novel/kitap-adi"
                    className="w-full min-h-[40px] bg-[#0D0B16] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#ECFDF5] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/30 focus:border-[#8B5CF6] neon-green:focus:border-[#00E676] rounded-lg px-3 py-2 text-xs sm:text-sm outline-none transition-colors"
                  />
                  {sourceError && (
                    <p className="text-[11px] text-red-400 cream:text-red-600">{sourceError}</p>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={savingSource}
                      onClick={() => {
                        setSourceEditorOpen(false);
                        setSourceError(null);
                      }}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#1A172B] hover:bg-[#241F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EBE2D3] neon-green:bg-[#14221C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-xs font-medium text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#ECFDF5] transition-colors"
                    >
                      İptal
                    </button>
                    <button
                      type="button"
                      disabled={savingSource}
                      onClick={() => void handleSaveSourceUrl()}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] neon-green:bg-[#00E676] neon-green:hover:bg-[#00C853] disabled:opacity-60 text-xs font-semibold text-white neon-green:text-[#04130B] transition-colors"
                    >
                      {savingSource ? 'Kaydediliyor...' : 'Kaydet'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <input
              ref={appendInputRef}
              type="file"
              accept=".epub,.txt,.json,application/json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onAppendFile(file);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={handleContinue}
              style={ctaAmbientShadow}
              className="hidden md:flex min-h-[56px] w-full px-5 py-3 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.99] text-white flex-col items-center justify-center gap-0.5 shadow-[0_0_20px_rgba(139,92,246,0.4)] transition-all"
            >
              <span className="text-base font-bold">Devam Et</span>
              <span className="text-xs text-purple-100/90 tabular-nums">
                Bölüm {current}/{total} · {readCount} okundu · %{pct}
              </span>
            </button>
          </div>

          {/* Paragraph Highlights Section */}
          <div className="pt-2 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#94A3B8]">
                <Bookmark className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                <span>Paragraf Yer İmleri (Highlights)</span>
              </div>
              <span className="text-xs text-[#94A3B8] tabular-nums">{highlights.length} kayıt</span>
            </div>

            {highlights.length === 0 ? (
              <div className="rounded-xl bg-[#12101E]/60 border border-[#2A2442] px-3.5 py-3 text-xs text-[#94A3B8] leading-relaxed">
                Önemli dövüş sahnelerini veya dönüm noktalarını işaretlemek için okuma ekranında
                herhangi bir paragrafa basılı tutabilirsin.
              </div>
            ) : (
              <ul className="space-y-2">
                {highlights.map((hl) => (
                  <li
                    key={hl.id}
                    className={`rounded-xl bg-[#12101E]/85 border border-[#2A2442] border-l-4 ${HIGHLIGHT_BORDER_COLORS[hl.color]} hover:border-[#8B5CF6]/60 transition-colors flex items-stretch overflow-hidden`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onJumpToReaderTarget({
                          chapterIndex: hl.chapterIndex,
                          paragraphIndex: hl.paragraphIndex,
                          flash: true
                        })
                      }
                      className="flex-1 min-w-0 px-3.5 py-2.5 text-left space-y-1 hover:bg-[#1A172B]/55 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#C4B5FD] truncate">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${HIGHLIGHT_DOT_COLORS[hl.color]}`}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            Bölüm {hl.chapterIndex + 1} · {hl.chapterTitle}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-[#A855F7] shrink-0">
                          <span>Sahneye Git</span>
                          <ArrowRight className="w-3 h-3" aria-hidden="true" />
                        </span>
                      </div>

                      {hl.note && (
                        <div className="text-xs font-semibold text-[#E2E8F0]">{hl.note}</div>
                      )}

                      <p className="text-xs text-[#CBD5E1] line-clamp-2 italic leading-relaxed">
                        “{hl.excerpt}”
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => void onRemoveHighlight(hl.chapterIndex, hl.paragraphIndex)}
                      aria-label="Yer imini kaldır"
                      title="Yer imini kaldır"
                      className="min-w-[40px] px-2.5 flex items-center justify-center text-[#64748B] hover:text-red-400 hover:bg-red-500/10 border-l border-[#2A2442]/60 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </main>
      </div>

      {/* Mobile Fixed Bottom CTA */}
      <div
        ref={detailBottomCtaRef}
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#09080E]/92 cream:bg-[#FBF7F0]/95 backdrop-blur-xl border-t border-[#2A2442] cream:border-[#E2D8C8] px-4 py-2 pb-[calc(8px+var(--safe-bottom))] will-change-transform"
        style={
          coverPalette
            ? {
                borderTopColor: `rgba(${coverPalette.primaryRgb}, ${
                  appTheme === 'cream' ? 0.22 : 0.28
                })`
              }
            : undefined
        }
      >
        <button
          type="button"
          onClick={handleContinue}
          style={ctaAmbientShadow}
          className="h-12 w-full px-4 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.99] text-white flex items-center justify-between gap-2 shadow-[0_0_18px_rgba(139,92,246,0.4)] transition-all"
        >
          <span className="text-sm font-bold whitespace-nowrap">Okumaya Devam Et</span>
          <span className="text-xs text-purple-100/90 neon-green:text-[#04130B]/85 tabular-nums whitespace-nowrap">
            Bölüm {current}/{total} · %{pct}
          </span>
        </button>
      </div>
      <BookSearchModal
        open={searchOpen}
        bookId={book.id}
        bookTitle={book.title}
        totalChapters={total}
        onClose={() => setSearchOpen(false)}
        onJumpToMatch={(chapterIndex, paragraphIndex) =>
          onJumpToReaderTarget({ chapterIndex, paragraphIndex, flash: true })
        }
      />

      <RecapModal
        open={recapOpen}
        bookTitle={book.title}
        loading={recapLoading}
        recap={recapData}
        errorMessage={recapError}
        onClose={() => setRecapOpen(false)}
        onRefresh={() => void handleOpenRecap(true)}
        onContinueReading={() => void handleContinue()}
      />

      <ProgressHistoryModal
        open={historyModalOpen}
        bookId={book.id}
        bookTitle={title || book.title}
        totalChapters={total}
        currentChapterIndex={book.currentChapterIndex || 0}
        currentScrollPercent={book.scrollProgress || 0}
        currentParagraphIndex={book.lastParagraphIndex || 0}
        onSelectEntry={async (entry: ProgressHistoryEntry) => {
          const restored = await FenrirDB.restoreProgressFromHistoryEntry(book.id, entry.id);
          onProgressUpdated?.(restored);
          setHistoryModalOpen(false);
          onShowToast?.(
            `Okuma konumu kurtarıldı: Bölüm ${entry.chapterIndex + 1} · Paragraf ${entry.paragraphIndex + 1}`
          );
          onJumpToReaderTarget({
            chapterIndex: entry.chapterIndex,
            paragraphIndex: entry.paragraphIndex,
            scrollPercent: entry.scrollPercent,
            flash: true
          });
        }}
        onResetProgress={async () => {
          const resetRec = await FenrirDB.resetReadingProgress(book.id);
          onProgressUpdated?.(resetRec);
          setHistoryModalOpen(false);
          onShowToast?.('Okuma ilerlemesi 1. bölüme sıfırlandı.');
        }}
        onClose={() => setHistoryModalOpen(false)}
      />

      <AutoGlossaryModal
        open={autoGlossaryOpen}
        bookId={book.id}
        bookTitle={title || book.title}
        chapters={chaptersList}
        onClose={() => setAutoGlossaryOpen(false)}
        onShowToast={onShowToast}
      />
    </section>
  );
}
