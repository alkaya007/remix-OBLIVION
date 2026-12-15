import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  ChevronLeft,
  Download,
  FilePlus2,
  History,
  ImagePlus,
  Languages,
  ListOrdered,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Wrench,
  X
} from 'lucide-react';
import {
  buildAndDownloadBookEpub,
  type BackgroundDownloadJob
} from '../services/backgroundScraper';
import {
  verifyBookFullyTranslated,
  type TranslationJob
} from '../services/bookTranslator';
import { generateAutoCoverDataUrl } from '../services/coverGenerator';
import * as FenrirDB from '../services/db';
import {
  computeRecapChapterRange,
  generateBookRecap,
  type RecapResult
} from '../services/recapService';
import {
  DEFAULT_TRANSLATION_STYLE,
  getTranslationStyleProfile,
  TRANSLATION_STYLE_PROFILES
} from '../services/translationStyles';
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
import { useBookCoverState } from '../utils/useBookCoverUrl';
import { BackgroundDownloadBanner } from './BackgroundDownloadBanner';
import { BookSearchModal } from './BookSearchModal';
import { ProgressHistoryModal } from './ProgressHistoryModal';
import { RecapModal } from './RecapModal';
import type { ReaderJumpTarget } from './ReaderScreen';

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

interface BookDetailScreenProps {
  book: Book;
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
    options?: { autoDownloadTranslatedEpub?: boolean }
  ) => void;
  onPauseTranslation: () => void;
  onResumeTranslation: (bookId: string) => void;
  onBack: () => void;
  onDelete: (book: Book) => void;
  onUpdateDetails: (updates: {
    title?: string;
    coverImage?: string | null;
    coverBlob?: Blob | null;
    rating?: number;
    notes?: string;
    shelfStatus?: ReadingShelfStatus;
    translationStyle?: TranslationStyleId;
    autoDownloadTranslatedEpub?: boolean;
  }) => Promise<void>;
  onAppendFile: (file: File) => void;
  onCheckNewChapters?: () => void;
  onDownloadPendingUpdates?: () => void;
  onScanAndRepairTranslations?: () => Promise<void>;
  onOpenEditor: () => void;
  onContinueReading: () => void;
  onJumpToReaderTarget: (target: ReaderJumpTarget) => void;
  onProgressUpdated?: (progress: ReadingProgressRecord | null) => void;
  onRemoveHighlight: (chapterIndex: number, paragraphIndex: number) => Promise<void>;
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
  onScanAndRepairTranslations,
  onOpenEditor,
  onContinueReading,
  onJumpToReaderTarget,
  onProgressUpdated,
  onRemoveHighlight,
  onShowToast
}: BookDetailScreenProps) {
  const [title, setTitle] = useState(book.title);
  const [notes, setNotes] = useState(book.notes || '');
  const [rating, setRating] = useState(book.rating || 0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyCount, setHistoryCount] = useState(0);
  const [recapOpen, setRecapOpen] = useState(false);
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapData, setRecapData] = useState<RecapResult | null>(null);
  const [recapError, setRecapError] = useState<string | null>(null);
  const [repairScanning, setRepairScanning] = useState(false);
  const [exportingTurkishEpub, setExportingTurkishEpub] = useState(false);
  const [autoDownloadAfterTrans, setAutoDownloadAfterTrans] = useState<boolean>(
    Boolean(book.autoDownloadTranslatedEpub)
  );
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

  const coverInputRef = useRef<HTMLInputElement>(null);
  const appendInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const chaptersContainerRef = useRef<HTMLDivElement>(null);
  const chapterRowRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  useBackHistory('detail-search', searchOpen, () => setSearchOpen(false));
  useBackHistory('detail-history', historyModalOpen, () => setHistoryModalOpen(false));
  useBackHistory('detail-recap', recapOpen, () => setRecapOpen(false));

  useEffect(() => {
    setTitle(book.title);
    setNotes(book.notes || '');
    setRating(book.rating || 0);
    setAutoDownloadAfterTrans(Boolean(book.autoDownloadTranslatedEpub));
    setRecapData(null);
    setRecapError(null);
  }, [book.id, book.title, book.notes, book.rating, book.autoDownloadTranslatedEpub]);

  useEffect(() => {
    let active = true;
    void FenrirDB.getProgressHistory(book.id).then((list) => {
      if (active) setHistoryCount(list.length);
    });
    return () => {
      active = false;
    };
  }, [book.id, book.currentChapterIndex, book.lastParagraphIndex, book.scrollProgress, historyModalOpen]);

  useEffect(() => {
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
  }, [book.id, book.totalChapters, translationJob?.done, translationJob?.status]);

  useEffect(() => {
    let active = true;
    void FenrirDB.getBookMissingDownloadSummary(book.id).then((summary) => {
      if (active) setMissingSummary(summary);
    });
    return () => {
      active = false;
    };
  }, [book.id, book.totalChapters, backgroundJob, backgroundJobs, interruptedJobs]);

  useEffect(() => {
    let active = true;
    setChaptersLoading((prev) => (chaptersList.length === 0 ? true : prev));
    void FenrirDB.getBookChaptersList(book.id)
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
    book.id,
    book.totalChapters,
    translationJob?.done,
    translationJob?.status,
    backgroundJob,
    backgroundJobs,
    interruptedJobs
  ]);

  useEffect(() => {
    setChapterSearchQuery('');
    chapterRowRefs.current.clear();
    FenrirDB.touchBookActivity(book.id);
  }, [book.id]);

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
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void onUpdateDetails({ title: nextTitle, notes: nextNotes });
    }, 350);
  };

  const handleBack = async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await onUpdateDetails({ title, notes });
    }
    onBack();
  };

  const handleContinue = async () => {
    FenrirDB.touchBookActivity(book.id);
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await onUpdateDetails({ title, notes });
    }
    onContinueReading();
  };

  const handleOpenChapterFromList = async (listIndex: number) => {
    FenrirDB.touchBookActivity(book.id);
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await onUpdateDetails({ title, notes });
    }
    onJumpToReaderTarget({
      chapterIndex: listIndex,
      paragraphIndex: 0
    });
  };

  const scrollChapterRowIntoContainer = (targetListIndex: number) => {
    if (chapterSearchQuery.trim()) {
      setChapterSearchQuery('');
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const container = chaptersContainerRef.current;
        const rowEl = chapterRowRefs.current.get(targetListIndex);
        if (!container || !rowEl) return;
        const containerRect = container.getBoundingClientRect();
        const rowRect = rowEl.getBoundingClientRect();
        const relativeTop = rowRect.top - containerRect.top + container.scrollTop;
        const nextTop = Math.max(
          0,
          relativeTop - container.clientHeight / 2 + rowEl.clientHeight / 2
        );
        container.scrollTo({ top: nextTop, behavior: 'smooth' });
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

  const handleDownloadVerifiedTurkishEpub = async () => {
    if (exportingTurkishEpub) return;
    setExportingTurkishEpub(true);
    try {
      const verification = await verifyBookFullyTranslated(book.id);
      if (!verification.verified) {
        onShowToast?.(
          verification.reason ||
            'Tüm bölümler eksiksiz Türkçeye çevrilmeden EPUB oluşturulamaz.',
          true
        );
        return;
      }
      const filename = await buildAndDownloadBookEpub(book.id);
      onShowToast?.(`"${filename}" Türkçe EPUB cihazınıza indirildi.`);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Türkçe EPUB oluşturulamadı.',
        true
      );
    } finally {
      setExportingTurkishEpub(false);
    }
  };

  const { coverUrl, isLoading: coverLoading, handleImageError } = useBookCoverState(book);
  const coverSrc =
    coverUrl ||
    (!coverLoading
      ? generateAutoCoverDataUrl(title || book.title, book.author || 'Bilinmeyen Yazar')
      : null);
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
  const activeChapterPos = Math.min(
    Math.max(0, chaptersList.length - 1),
    Math.max(0, book.currentChapterIndex || 0)
  );
  const filteredChapters = useMemo(() => {
    const trimmed = chapterSearchQuery.trim().toLocaleLowerCase('tr');
    const items = chaptersList.map((ch, listIndex) => ({ ch, listIndex }));
    if (!trimmed) return items;
    const numericQuery = trimmed.replace(/^#/, '');
    return items.filter(({ ch, listIndex }) => {
      const displayNo = String(listIndex + 1);
      const rawNo = String(ch.index + 1);
      const titleLower = (ch.title || '').toLocaleLowerCase('tr');
      return (
        displayNo.includes(numericQuery) ||
        rawNo.includes(numericQuery) ||
        titleLower.includes(trimmed)
      );
    });
  }, [chapterSearchQuery, chaptersList]);

  return (
    <section
      className="min-h-dvh w-full flex flex-col oblivion-backdrop"
      aria-label="Kitap Detayları"
    >
      <header className="sticky top-0 z-20 h-[calc(52px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 backdrop-blur-xl border-b border-[#2A2442] px-3 sm:px-6 flex items-center justify-between gap-2 shrink-0">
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

      <main className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-5 pb-[calc(88px+var(--safe-bottom))] md:pb-8 grid grid-cols-1 md:grid-cols-[200px_1fr] gap-5 md:gap-6 items-start">
        <div className="flex md:flex-col items-center gap-4 md:gap-3">
          <div className="w-24 sm:w-32 md:w-full aspect-[2/3] rounded-2xl bg-[#12101E] border border-[#2A2442] overflow-hidden flex items-center justify-center shadow-[0_8px_28px_rgba(0,0,0,0.55)] shrink-0">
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
              <BookOpen className="w-10 h-10 md:w-12 md:h-12 text-[#8B5CF6]/60" aria-hidden="true" />
            )}
          </div>

          <div className="flex-1 md:w-full flex flex-col gap-2">
            <div className="md:hidden font-brand-gothic text-sm font-semibold text-[#E2E8F0] line-clamp-2">
              {title || book.title}
            </div>
            <div className="md:hidden text-xs text-[#94A3B8] tabular-nums">
              Bölüm {current}/{total} · {readCount} okundu · %{pct}
            </div>
            <button
              type="button"
              onClick={() => coverInputRef.current?.click()}
              className="min-h-[40px] md:min-h-[44px] w-fit md:w-full px-3.5 md:px-4 py-2 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-xs sm:text-sm font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <ImagePlus className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
              <span>Kapak Seç</span>
            </button>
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
        </div>

        <div className="flex flex-col gap-4 md:gap-5">
          <div className="flex flex-col gap-2">
            <label htmlFor="detail-title-input" className="text-xs font-semibold text-[#94A3B8]">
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
              className="w-full min-h-[44px] bg-[#12101E]/85 text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm outline-none transition-colors"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="detail-shelf-select" className="text-xs font-semibold text-[#94A3B8]">
              Kütüphane Raf Durumu
            </label>
            <select
              id="detail-shelf-select"
              value={shelfStatus}
              onChange={(e) =>
                void onUpdateDetails({ shelfStatus: e.target.value as ReadingShelfStatus })
              }
              className="w-full min-h-[42px] bg-[#12101E]/85 text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2 text-sm outline-none transition-colors"
            >
              <option value="reading">Okunuyor</option>
              <option value="awaiting_update">Güncel Bekliyor</option>
              <option value="completed">Bitti</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[#94A3B8]">Puanım</span>
            <div className="flex items-center gap-1" role="radiogroup" aria-label="Kitap puanı">
              {[1, 2, 3, 4, 5].map((val) => {
                const active = val <= rating;
                return (
                  <button
                    key={val}
                    type="button"
                    aria-label={`${val} yıldız`}
                    aria-checked={val === rating}
                    onClick={() => {
                      setRating(val);
                      void onUpdateDetails({ rating: val });
                    }}
                    className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center hover:bg-[#1A172B] active:scale-110 transition-all"
                  >
                    <Star
                      className={`w-6 h-6 ${
                        active ? 'fill-amber-400 text-amber-400' : 'text-[#475569]'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="detail-notes-input" className="text-xs font-semibold text-[#94A3B8]">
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
              className="w-full bg-[#12101E]/85 text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed outline-none transition-colors resize-y min-h-[92px]"
            />
          </div>

          <div className="flex flex-col gap-3 pt-1">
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
                      className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-60 border border-amber-500/45 text-sm font-semibold text-amber-200 inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      {retryingMissing ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-amber-300" aria-hidden="true" />
                          <span>Eksik Bölümler Kuyruğa Alınıyor...</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="w-4 h-4 text-amber-300" aria-hidden="true" />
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
                      <span>Yeni Bölümleri İndir (+{book.pendingNewCount} Yeni)</span>
                    </button>
                  )}

                  {book.sourceUrl && onCheckNewChapters && (
                    <button
                      type="button"
                      disabled={checkingUpdates || isThisBookDownloading}
                      onClick={onCheckNewChapters}
                      className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 disabled:opacity-60 border border-[#8B5CF6]/45 text-sm font-semibold text-[#E2E8F0] inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      {checkingUpdates ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" aria-hidden="true" />
                          <span>Yeni Bölümler Kontrol Ediliyor...</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
                          <span>Yeni Bölümleri Kontrol Et</span>
                        </>
                      )}
                    </button>
                  )}
                </>
              );
            })()}

            {/* Automatic Turkish Translation Card */}
            {(() => {
              const isThisTranslating =
                translationJob?.status === 'translating' && translationJob.bookId === book.id;
              const isThisQueued =
                translationJob?.status === 'translating' &&
                translationJob.queuedBookIds.includes(book.id);
              const isThisPausedJob =
                translationJob?.status === 'paused' && translationJob.bookId === book.id;

              const doneCount = isThisTranslating
                ? translationJob.done
                : translationProgress.done;
              const totalCount = isThisTranslating
                ? translationJob.total
                : translationProgress.total || total;
              const transPct =
                totalCount > 0 ? Math.min(100, Math.round((doneCount / totalCount) * 100)) : 0;

              const isComplete = totalCount > 0 && doneCount >= totalCount;
              const isPaused =
                !isThisTranslating &&
                (isThisPausedJob ||
                  (book.translationState?.status === 'paused' && !isComplete));
              const hasPartialProgress = doneCount > 0 && doneCount < totalCount;
              const pauseErrorMsg =
                (isThisPausedJob ? translationJob.errorMessage : null) ||
                book.translationState?.lastError;

              return (
                <div className="rounded-xl bg-[#12101E]/85 border border-[#2A2442] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Languages className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                      <span className="text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                        Otomatik Türkçe Çeviri (Paketli)
                      </span>
                    </div>
                    <span className="text-xs font-medium text-[#C4B5FD] tabular-nums">
                      Çevrildi: {doneCount}/{totalCount} bölüm
                    </span>
                  </div>

                  <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-[#2A2442]/60 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        isPaused
                          ? 'bg-amber-400'
                          : isComplete
                          ? 'bg-emerald-500'
                          : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] shadow-[0_0_10px_rgba(168,85,247,0.55)]'
                      }`}
                      style={{ width: `${Math.max(doneCount > 0 ? transPct : 0, 0)}%` }}
                    />
                  </div>

                  {isThisTranslating && (
                    <div className="text-[11px] text-[#94A3B8] truncate">
                      Aktif: {translationJob.currentChapterTitle || `Bölüm ${translationJob.currentChapterIndex + 1}`}
                    </div>
                  )}

                  {isPaused && (
                    <div className="text-[11px] text-amber-300/90 leading-snug">
                      Duraklatıldı ({doneCount}/{totalCount} bölüm tamamlandı)
                      {pauseErrorMsg ? ` · ${pauseErrorMsg}` : ''}
                    </div>
                  )}

                  {translationProgress.faulty > 0 && (
                    <div className="rounded-lg bg-amber-500/12 border border-amber-500/35 px-2.5 py-1.5 text-[11px] text-amber-200 flex items-center gap-1.5 leading-snug">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                      <span>
                        {translationProgress.faulty} bölüm eksik veya İngilizce kalmış olarak
                        etiketlendi — onarım kuyruğuna hazır.
                      </span>
                    </div>
                  )}

                  {(book.termDictionary?.length ?? 0) > 0 && !isComplete && (
                    <div className="text-[11px] text-[#94A3B8]">
                      Kayıtlı {book.termDictionary!.length} terim sözlüğü kuralı çeviride birebir
                      uygulanacaktır.
                    </div>
                  )}

                  {(() => {
                    const activeStyle: TranslationStyleId =
                      book.translationStyle || DEFAULT_TRANSLATION_STYLE;
                    const activeProfile = getTranslationStyleProfile(activeStyle);
                    return (
                      !isComplete && (
                        <div className="space-y-1 pt-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label
                              htmlFor="detail-translation-style"
                              className="text-[11px] font-semibold text-[#94A3B8]"
                            >
                              Çeviri Üslubu
                            </label>
                            <select
                              id="detail-translation-style"
                              value={activeStyle}
                              disabled={isThisTranslating}
                              onChange={(e) =>
                                void onUpdateDetails({
                                  translationStyle: e.target.value as TranslationStyleId
                                })
                              }
                              className="min-h-[34px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2.5 py-1 text-xs outline-none disabled:opacity-60"
                            >
                              {TRANSLATION_STYLE_PROFILES.map((profile) => (
                                <option key={profile.id} value={profile.id}>
                                  {profile.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <p className="text-[11px] text-[#94A3B8] leading-snug">
                            {activeProfile.description}
                          </p>
                          <label className="pt-1 flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={autoDownloadAfterTrans}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setAutoDownloadAfterTrans(checked);
                                void onUpdateDetails({ autoDownloadTranslatedEpub: checked });
                              }}
                              className="w-4 h-4 rounded accent-[#8B5CF6]"
                            />
                            <span>Çeviri tamamen bitince Türkçe EPUB indir</span>
                          </label>
                        </div>
                      )
                    );
                  })()}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {isThisTranslating ? (
                      <button
                        type="button"
                        onClick={onPauseTranslation}
                        className="min-h-[40px] flex-1 px-4 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-xs sm:text-sm font-semibold text-amber-200 inline-flex items-center justify-center gap-2 transition-colors"
                      >
                        <Pause className="w-4 h-4" />
                        <span>Çeviriyi Duraklat</span>
                      </button>
                    ) : isThisQueued ? (
                      <div className="min-h-[40px] flex-1 px-4 py-2 rounded-xl bg-[#8B5CF6]/15 border border-[#8B5CF6]/35 text-xs font-medium text-[#C4B5FD] inline-flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Çeviri Sırasında Bekliyor...</span>
                      </div>
                    ) : isComplete ? (
                      <div className="w-full space-y-2">
                        <div className="min-h-[38px] w-full px-3 py-1.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs font-semibold text-emerald-300 text-center flex items-center justify-center">
                          Tüm bölümler Türkçeye çevrildi
                        </div>
                        <button
                          type="button"
                          disabled={exportingTurkishEpub}
                          onClick={() => void handleDownloadVerifiedTurkishEpub()}
                          className="min-h-[40px] w-full px-4 py-2 rounded-xl bg-emerald-600/25 hover:bg-emerald-600/35 disabled:opacity-55 border border-emerald-500/50 text-xs sm:text-sm font-semibold text-emerald-200 inline-flex items-center justify-center gap-2 transition-colors"
                        >
                          {exportingTurkishEpub ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>EPUB Hazırlanıyor...</span>
                            </>
                          ) : (
                            <>
                              <Download className="w-4 h-4" />
                              <span>Türkçe EPUB İndir</span>
                            </>
                          )}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          hasPartialProgress || isPaused
                            ? onResumeTranslation(book.id)
                            : onStartTranslation(
                                book.id,
                                book.translationStyle || DEFAULT_TRANSLATION_STYLE,
                                { autoDownloadTranslatedEpub: autoDownloadAfterTrans }
                              )
                        }
                        className="min-h-[42px] flex-1 px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6]/25 to-[#A855F7]/25 hover:from-[#8B5CF6]/35 hover:to-[#A855F7]/35 border border-[#8B5CF6]/55 text-xs sm:text-sm font-semibold text-[#F3E8FF] inline-flex items-center justify-center gap-2 shadow-[0_0_14px_rgba(139,92,246,0.2)] transition-all"
                      >
                        <Play className="w-3.5 h-3.5 fill-current text-[#C4B5FD]" />
                        <span>
                          {hasPartialProgress || isPaused
                            ? 'Çeviriye Devam Et'
                            : 'Kitabı Türkçeye Çevir'}
                        </span>
                      </button>
                    )}
                  </div>

                  {onScanAndRepairTranslations && (doneCount > 0 || translationProgress.faulty > 0) && (
                    <button
                      type="button"
                      disabled={repairScanning || isThisTranslating}
                      onClick={() => {
                        setRepairScanning(true);
                        void onScanAndRepairTranslations().finally(() => {
                          setRepairScanning(false);
                        });
                      }}
                      className="min-h-[38px] w-full px-3 py-1.5 rounded-xl bg-[#0D0B16]/90 hover:bg-[#1A172B] disabled:opacity-55 border border-[#2A2442] text-xs font-medium text-[#CBD5E1] inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      {repairScanning ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A855F7]" />
                          <span>Çeviriler Taranıyor...</span>
                        </>
                      ) : (
                        <>
                          <Wrench className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                          <span>Bozuk/Eksik Çevirileri Tara ve Onar</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              );
            })()}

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
              onClick={() => appendInputRef.current?.click()}
              className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-sm font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <FilePlus2 className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
              <span>Yeni Bölüm Ekle (.epub / .txt / .json)</span>
            </button>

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
              className="hidden md:flex min-h-[56px] w-full px-5 py-3 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.99] text-white flex-col items-center justify-center gap-0.5 shadow-[0_0_20px_rgba(139,92,246,0.4)] transition-all"
            >
              <span className="text-base font-bold">Devam Et</span>
              <span className="text-xs text-purple-100/90 tabular-nums">
                Bölüm {current}/{total} · {readCount} okundu · %{pct}
              </span>
            </button>
          </div>

          {/* Direct Chapter List Section */}
          <div className="pt-1 space-y-2.5">
            <div className="rounded-xl bg-[#12101E]/85 border border-[#2A2442] overflow-hidden">
              <div className="px-3.5 py-3 border-b border-[#2A2442] bg-[#0D0B16]/75 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                    <ListOrdered className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span>Bölümler</span>
                  </div>
                  <span className="text-xs text-[#C4B5FD] font-medium tabular-nums">
                    {chaptersList.length > 0 ? chaptersList.length : total} bölüm · {readCount} okundu
                  </span>
                </div>

                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={chapterSearchQuery}
                    onChange={(e) => setChapterSearchQuery(e.target.value)}
                    placeholder="Bölüm no veya başlık ara..."
                    aria-label="Bölüm listesinde ara"
                    className="w-full min-h-[38px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg pl-8 pr-8 py-1.5 text-xs outline-none transition-colors"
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
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/40 text-[11px] font-semibold text-[#C4B5FD] truncate transition-colors"
                    >
                      Kaldığım Yere Git (Bölüm {activeChapterPos + 1})
                    </button>
                    <button
                      type="button"
                      onClick={() => scrollChapterRowIntoContainer(chaptersList.length - 1)}
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#1A172B]/80 hover:bg-[#241F3A] border border-[#2A2442] text-[11px] font-semibold text-[#CBD5E1] truncate transition-colors"
                    >
                      En Sona Git (Bölüm {chaptersList.length})
                    </button>
                  </div>
                )}
              </div>

              <div
                ref={chaptersContainerRef}
                className="max-h-[380px] overflow-y-auto divide-y divide-[#2A2442]/60"
              >
                {chaptersLoading && chaptersList.length === 0 ? (
                  <div className="px-4 py-8 flex items-center justify-center gap-2 text-xs text-[#94A3B8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" aria-hidden="true" />
                    <span>Bölüm listesi yükleniyor...</span>
                  </div>
                ) : filteredChapters.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-[#94A3B8]">
                    {chapterSearchQuery.trim()
                      ? `"${chapterSearchQuery.trim()}" ile eşleşen bölüm bulunamadı.`
                      : 'Bu kitapta henüz bölüm bulunmuyor.'}
                  </div>
                ) : (
                  filteredChapters.map(({ ch, listIndex }) => {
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
                            ? 'bg-[#8B5CF6]/18 hover:bg-[#8B5CF6]/25 border-l-2 border-l-[#A855F7]'
                            : 'hover:bg-[#1A172B]/70'
                        }`}
                      >
                        <div className="min-w-0 flex-1 flex items-center gap-2.5">
                          <span
                            className={`min-w-[44px] h-7 px-1.5 rounded-lg text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0 border ${
                              isActive
                                ? 'bg-[#8B5CF6]/25 border-[#A855F7]/60 text-[#F3E8FF]'
                                : isRead
                                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                                : 'bg-[#09080E]/80 border-[#2A2442] text-[#94A3B8]'
                            }`}
                          >
                            {listIndex + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-xs sm:text-[13px] font-medium truncate ${
                                isActive
                                  ? 'text-[#F3E8FF] font-semibold'
                                  : isRead
                                  ? 'text-[#CBD5E1]'
                                  : 'text-[#E2E8F0]'
                              }`}
                            >
                              {ch.title || `Bölüm ${listIndex + 1}`}
                            </div>
                            {isActive && (
                              <div className="text-[10px] font-medium text-[#C4B5FD]">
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
                                : 'bg-[#09080E]/80 border-[#2A2442] text-[#94A3B8]'
                            }`}
                          >
                            {isTranslated ? 'Çevrildi' : isFaulty ? 'Sorunlu' : 'Bekliyor'}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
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
        </div>
      </main>

      {/* Mobile Fixed Bottom CTA */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#09080E]/92 backdrop-blur-xl border-t border-[#2A2442] px-4 py-2 pb-[calc(8px+var(--safe-bottom))]">
        <button
          type="button"
          onClick={handleContinue}
          className="h-12 w-full px-4 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.99] text-white flex items-center justify-between gap-2 shadow-[0_0_18px_rgba(139,92,246,0.4)] transition-all"
        >
          <span className="text-sm font-bold whitespace-nowrap">Okumaya Devam Et</span>
          <span className="text-xs text-purple-100/90 tabular-nums whitespace-nowrap">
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
    </section>
  );
}
