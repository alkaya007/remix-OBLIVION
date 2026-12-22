import { useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BarChart3,
  DatabaseBackup,
  Languages,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  Radar,
  Search,
  Settings,
  Trash2,
  X
} from 'lucide-react';
import type { BackgroundDownloadJob } from '../services/backgroundScraper';
import type { TranslationJob } from '../services/translationEngine';
import { generateAutoCoverDataUrl } from '../services/coverGenerator';
import { TRANSLATION_STYLE_PROFILES } from '../services/translationStyles';
import type { RadarScanSnapshot } from '../services/updateRadar';
import type {
  Book,
  DownloadJobRecord,
  ReadingShelfStatus,
  TranslationStyleId
} from '../types';
import { useBookCoverState } from '../utils/useBookCoverUrl';
import { BackgroundDownloadBanner } from './BackgroundDownloadBanner';
import { DesktopTopTabs, type MainTab } from './MainTabBar';
import { PWAInstallButton } from './PWAInstallButton';
import { LibraryThemeRatingBadge, formatRatingScore } from './SealRating';
import { TranslationBanner } from './TranslationBanner';

type LibraryViewMode = 'grid' | 'list';
const LIBRARY_VIEW_MODE_KEY = 'oblivion_library_view_mode';

export type LibrarySortMode =
  | 'recent'
  | 'rating_desc'
  | 'title_asc'
  | 'added_desc'
  | 'unread_desc';

const LIBRARY_SORT_MODE_KEY = 'oblivion_library_sort_v1';

const LIBRARY_SORT_OPTIONS: Array<{ id: LibrarySortMode; label: string }> = [
  { id: 'recent', label: 'Son Etkinlik' },
  { id: 'rating_desc', label: 'Puana Göre' },
  { id: 'title_asc', label: 'Alfabetik (A → Z)' },
  { id: 'added_desc', label: 'En Yeni Eklenen' },
  { id: 'unread_desc', label: 'En Çok Okunmamış' }
];

function loadLibraryViewMode(): LibraryViewMode {
  try {
    const saved = localStorage.getItem(LIBRARY_VIEW_MODE_KEY);
    return saved === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function loadLibrarySortMode(): LibrarySortMode {
  try {
    const saved = localStorage.getItem(LIBRARY_SORT_MODE_KEY);
    if (
      saved === 'recent' ||
      saved === 'rating_desc' ||
      saved === 'title_asc' ||
      saved === 'added_desc' ||
      saved === 'unread_desc'
    ) {
      return saved;
    }
    return 'recent';
  } catch {
    return 'recent';
  }
}

function normalizeSearchText(raw: string): string {
  return (raw || '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .trim();
}

function matchesBookSearch(book: Book, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if (normalizeSearchText(book.title || '').includes(normalizedQuery)) return true;
  if (normalizeSearchText(book.author || '').includes(normalizedQuery)) return true;
  if (normalizeSearchText(book.notes || '').includes(normalizedQuery)) return true;
  return false;
}

function getBookRecentTimestamp(book: Book): number {
  return book.lastActivityAt || book.lastReadAt || book.addedAt || 0;
}

function getBookUnreadCount(book: Book): number {
  return Math.max(0, (book.totalChapters || 0) - (book.readChapters?.length || 0));
}

function LibraryBookCover({ book }: { book: Book }) {
  const { coverUrl, isLoading, handleImageError } = useBookCoverState(book);
  const fallbackCanvasCover = useMemo(() => {
    if (coverUrl || isLoading) return null;
    return generateAutoCoverDataUrl(book.title, book.author || 'Bilinmeyen Yazar');
  }, [book.author, book.title, coverUrl, isLoading]);

  const coverSrc = coverUrl || fallbackCanvasCover;

  if (coverSrc) {
    return (
      <img
        src={coverSrc}
        alt={book.title}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => {
          handleImageError();
        }}
        className="w-full h-full object-cover"
      />
    );
  }

  return (
    <div className="w-full h-full p-4 flex flex-col justify-between bg-gradient-to-br from-[#1C1630] via-[#12101E] to-[#09080E]">
      <div className="font-brand-gothic text-sm font-semibold leading-snug text-[#E2E8F0] cream:text-[#F8FAFC] line-clamp-4">
        {book.title}
      </div>
      <div className="text-xs text-[#94A3B8] cream:text-[#CBD5E1] truncate">
        {book.author || 'Bilinmeyen Yazar'}
      </div>
    </div>
  );
}

type ShelfFilter = 'all' | ReadingShelfStatus;

const SHELF_SECONDARY_TABS: Array<{ id: ReadingShelfStatus; label: string }> = [
  { id: 'reading', label: 'Okunuyor' },
  { id: 'awaiting_update', label: 'Askıda' },
  { id: 'completed', label: 'Bitti' }
];

const SHELF_LABELS: Record<ReadingShelfStatus, string> = {
  reading: 'Okunuyor',
  awaiting_update: 'Askıda',
  completed: 'Bitti'
};

const SHELF_BADGE_STYLES: Record<ReadingShelfStatus, string> = {
  reading:
    'bg-[#8B5CF6]/20 border-[#8B5CF6]/45 text-[#C4B5FD] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/35 cream:text-[#6D28D9] neon-green:bg-[#00E676]/14 neon-green:border-[#00E676]/40 neon-green:text-[#00E676]',
  awaiting_update:
    'bg-amber-500/15 border-amber-500/40 text-amber-300 cream:bg-[#FEF3C7] cream:border-amber-500/45 cream:text-[#92400E]',
  completed:
    'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 cream:bg-[#DCFCE7] cream:border-emerald-500/45 cream:text-[#166534]'
};

interface LibraryScreenProps {
  activeTab: MainTab;
  onChangeTab: (tab: MainTab) => void;
  books: Book[];
  backgroundJob: BackgroundDownloadJob | null;
  backgroundJobs?: BackgroundDownloadJob[];
  interruptedJobs?: DownloadJobRecord[];
  translationJob: TranslationJob | null;
  radarSnapshot: RadarScanSnapshot;
  autoTranslateOnImport: boolean;
  onChangeAutoTranslateOnImport: (enabled: boolean) => void;
  autoDownloadTranslatedEpubOnImport: boolean;
  onChangeAutoDownloadTranslatedEpubOnImport: (enabled: boolean) => void;
  importTranslationStyle: TranslationStyleId;
  onChangeImportTranslationStyle: (style: TranslationStyleId) => void;
  onCheckAllUpdates: () => void;
  onDownloadBookUpdates: (book: Book) => void;
  onOpenBookInReader: (bookId: string) => void;
  onStopBackgroundDownload: () => void;
  onDismissBackgroundJob: () => void;
  onStopDownloadJob?: (jobId: string) => void;
  onDismissDownloadJob?: (jobId: string) => void;
  onResumeInterruptedJob?: (jobId: string) => void;
  onDismissInterruptedJob?: (jobId: string) => void;
  onShowToast?: (message: string, isError?: boolean) => void;
  onPauseTranslation: () => void;
  onResumeTranslation: (bookId: string) => void;
  onDismissTranslation: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onLoadSample: () => void;
  onSelectBook: (bookId: string) => void;
  onDeleteBook: (book: Book) => void;
  onChangeShelfStatus: (bookId: string, status: ReadingShelfStatus) => void;
  onOpenStats: () => void;
  onOpenBackup: () => void;
  onOpenSettings: () => void;
}

export function LibraryScreen({
  activeTab,
  onChangeTab,
  books,
  backgroundJob,
  backgroundJobs,
  interruptedJobs = [],
  translationJob,
  radarSnapshot,
  autoTranslateOnImport,
  onChangeAutoTranslateOnImport,
  autoDownloadTranslatedEpubOnImport,
  onChangeAutoDownloadTranslatedEpubOnImport,
  importTranslationStyle,
  onChangeImportTranslationStyle,
  onCheckAllUpdates,
  onDownloadBookUpdates,
  onOpenBookInReader,
  onStopBackgroundDownload,
  onDismissBackgroundJob,
  onStopDownloadJob,
  onDismissDownloadJob,
  onResumeInterruptedJob,
  onDismissInterruptedJob,
  onShowToast,
  onPauseTranslation,
  onResumeTranslation,
  onDismissTranslation,
  onImportFiles,
  onLoadSample,
  onSelectBook,
  onDeleteBook,
  onChangeShelfStatus,
  onOpenStats,
  onOpenBackup,
  onOpenSettings
}: LibraryScreenProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<LibrarySortMode>(() => loadLibrarySortMode());
  const [viewMode, setViewMode] = useState<LibraryViewMode>(() => loadLibraryViewMode());
  const dragDepthRef = useRef(0);

  const handleChangeViewMode = (nextMode: LibraryViewMode) => {
    setViewMode(nextMode);
    try {
      localStorage.setItem(LIBRARY_VIEW_MODE_KEY, nextMode);
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleChangeSortMode = (nextSort: LibrarySortMode) => {
    setSortMode(nextSort);
    try {
      localStorage.setItem(LIBRARY_SORT_MODE_KEY, nextSort);
    } catch {
      // Ignore storage quota errors
    }
  };

  const normalizedSearch = useMemo(() => normalizeSearchText(searchQuery), [searchQuery]);

  const shelfCounts = useMemo(() => {
    const counts: Record<ShelfFilter, number> = {
      all: books.length,
      reading: 0,
      awaiting_update: 0,
      completed: 0
    };
    books.forEach((b) => {
      const s = b.shelfStatus || 'reading';
      if (s === 'reading' || s === 'awaiting_update' || s === 'completed') {
        counts[s]++;
      } else {
        counts.reading++;
      }
    });
    return counts;
  }, [books]);

  const allShelvesSearchMatchCount = useMemo(() => {
    if (!normalizedSearch) return books.length;
    let count = 0;
    for (let i = 0; i < books.length; i++) {
      if (matchesBookSearch(books[i], normalizedSearch)) {
        count++;
      }
    }
    return count;
  }, [books, normalizedSearch]);

  const filteredBooks = useMemo(() => {
    const byShelf =
      shelfFilter === 'all'
        ? books
        : books.filter((b) => (b.shelfStatus || 'reading') === shelfFilter);

    const bySearch = normalizedSearch
      ? byShelf.filter((b) => matchesBookSearch(b, normalizedSearch))
      : byShelf;

    return [...bySearch].sort((a, b) => {
      switch (sortMode) {
        case 'rating_desc': {
          const ra = a.rating > 0 ? a.rating : -1;
          const rb = b.rating > 0 ? b.rating : -1;
          if (rb !== ra) return rb - ra;
          return getBookRecentTimestamp(b) - getBookRecentTimestamp(a);
        }
        case 'title_asc':
          return (a.title || '').localeCompare(b.title || '', 'tr', { sensitivity: 'base' });
        case 'added_desc':
          return (b.addedAt || b.createdAt || 0) - (a.addedAt || a.createdAt || 0);
        case 'unread_desc': {
          const ua = getBookUnreadCount(a);
          const ub = getBookUnreadCount(b);
          if (ub !== ua) return ub - ua;
          return getBookRecentTimestamp(b) - getBookRecentTimestamp(a);
        }
        case 'recent':
        default:
          return getBookRecentTimestamp(b) - getBookRecentTimestamp(a);
      }
    });
  }, [books, normalizedSearch, shelfFilter, sortMode]);

  const handleDragEnter = (e: React.DragEvent) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      dragDepthRef.current++;
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
    }
  };

  const handleDragLeave = () => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      onImportFiles(e.dataTransfer.files);
    }
  };

  return (
    <section
      className="min-h-dvh w-full max-w-full overflow-x-clip flex flex-col oblivion-backdrop pb-[calc(82px+var(--safe-bottom))] md:pb-8"
      aria-label="Kütüphane"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header className="sticky top-0 z-20 w-full h-[calc(56px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 backdrop-blur-xl border-b border-[#2A2442] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 whitespace-nowrap shrink-0">
          <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl overflow-hidden border border-[#2A2442] shadow-[0_0_14px_rgba(139,92,246,0.4)] bg-[#12101E] shrink-0">
            <img
              src="/icon-192.png"
              alt="OBLIVION"
              className="w-full h-full object-cover"
            />
          </div>
          <span className="font-brand-gothic text-base sm:text-lg font-bold tracking-[0.1em] sm:tracking-[0.12em] text-[#E2E8F0]">
            OBLIVION
          </span>
        </div>

        {(() => {
          const allJobs =
            backgroundJobs && backgroundJobs.length > 0
              ? backgroundJobs
              : backgroundJob
              ? [backgroundJob]
              : [];
          const activeJobs = allJobs.filter(
            (j) => j.status === 'running' || j.status === 'queued'
          );
          const running = activeJobs.filter((j) => j.status === 'running');
          return (
            <DesktopTopTabs
              activeTab={activeTab}
              onChangeTab={onChangeTab}
              isDownloading={activeJobs.length > 0}
              downloadLabel={
                running.length > 1
                  ? `${running.length} kitap`
                  : running[0]
                  ? `${running[0].done}/${running[0].total}`
                  : activeJobs.length > 0
                  ? 'Sırada'
                  : undefined
              }
            />
          );
        })()}

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <PWAInstallButton variant="header" />

          <button
            type="button"
            disabled={radarSnapshot.running}
            onClick={onCheckAllUpdates}
            aria-label="Tümünü Denetle"
            title="Okunuyor ve Askıda serilerinde yeni bölüm ara"
            className="min-h-[40px] min-w-[40px] sm:min-h-[42px] sm:px-3 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] disabled:opacity-75 border border-[#2A2442] hover:border-[#8B5CF6]/55 text-[#E2E8F0] text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            {radarSnapshot.running ? (
              <>
                <Loader2 className="w-4 h-4 text-[#A855F7] animate-spin" aria-hidden="true" />
                <span className="hidden sm:inline tabular-nums">
                  {radarSnapshot.done}/{radarSnapshot.total}
                </span>
              </>
            ) : (
              <>
                <Radar className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
                <span className="hidden sm:inline">Tümünü Denetle</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenStats}
            aria-label="Okuma İstatistikleri"
            title="Okuma İstatistikleri"
            className="min-h-[40px] min-w-[40px] sm:min-h-[42px] sm:min-w-[42px] rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-[#E2E8F0] inline-flex items-center justify-center transition-colors shrink-0"
          >
            <BarChart3 className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onOpenBackup}
            aria-label="Yedekle ve Geri Yükle"
            title="Yedekle / Geri Yükle"
            className="min-h-[40px] min-w-[40px] sm:min-h-[42px] sm:px-3 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-[#E2E8F0] text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <DatabaseBackup className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
            <span className="hidden lg:inline">Yedekle / Geri Yükle</span>
            <span className="hidden sm:inline lg:hidden">Yedekle</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Ayarlar"
            title="Ayarlar"
            className="min-h-[40px] min-w-[40px] sm:min-h-[42px] sm:min-w-[42px] rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-[#E2E8F0] inline-flex items-center justify-center transition-colors shrink-0"
          >
            <Settings className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".epub,.txt,.json,.zip"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) {
              onImportFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-5 space-y-4">
        <BackgroundDownloadBanner
          job={backgroundJob}
          jobs={backgroundJobs}
          interruptedJobs={interruptedJobs}
          onOpenBook={onOpenBookInReader}
          onOpenScraper={
            (backgroundJobs?.[0] || backgroundJob)?.mode === 'new'
              ? () => onChangeTab('scraper')
              : undefined
          }
          onStop={onStopBackgroundDownload}
          onDismiss={onDismissBackgroundJob}
          onStopJob={onStopDownloadJob}
          onDismissJob={onDismissDownloadJob}
          onResumeInterrupted={onResumeInterruptedJob}
          onDismissInterrupted={onDismissInterruptedJob}
          onShowToast={onShowToast}
        />

        <TranslationBanner
          job={translationJob}
          onOpenBook={onSelectBook}
          onPause={onPauseTranslation}
          onResume={onResumeTranslation}
          onDismiss={onDismissTranslation}
        />

        {radarSnapshot.running && (
          <div className="rounded-xl bg-[#12101E]/90 border border-[#8B5CF6]/45 px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-[0_0_18px_rgba(139,92,246,0.2)]">
            <div className="flex items-center gap-2 min-w-0">
              <Radar className="w-4 h-4 text-[#A855F7] animate-pulse shrink-0" aria-hidden="true" />
              <span className="text-xs text-[#E2E8F0] truncate">
                Güncelleme Radarı taranıyor:{' '}
                <strong className="text-[#C4B5FD]">
                  {radarSnapshot.currentBookTitle || 'Hazırlanıyor...'}
                </strong>
              </span>
            </div>
            <span className="text-xs font-semibold text-[#C4B5FD] tabular-nums shrink-0">
              {radarSnapshot.done}/{radarSnapshot.total}
            </span>
          </div>
        )}

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1 className="font-brand-gothic text-base sm:text-lg font-bold tracking-wide text-[#E2E8F0] truncate">
                Kütüphanem
              </h1>
              <span className="text-xs sm:text-sm text-[#94A3B8] tabular-nums shrink-0">
                {filteredBooks.length}
                {shelfFilter !== 'all' || normalizedSearch ? ` / ${books.length}` : ''} kitap
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div
                role="group"
                aria-label="Kütüphane görünüm modu"
                className="inline-flex items-center p-0.5 rounded-xl bg-[#12101E]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => handleChangeViewMode('grid')}
                  aria-label="Kapak rafı (ızgara) görünümü"
                  aria-pressed={viewMode === 'grid'}
                  title="Kapak Rafı (Izgara)"
                  className={`min-h-[36px] min-w-[36px] sm:min-h-[38px] sm:min-w-[38px] rounded-[10px] inline-flex items-center justify-center transition-all ${
                    viewMode === 'grid'
                      ? 'bg-[#8B5CF6]/25 cream:bg-[#7C3AED] neon-green:bg-[#00E676] text-[#F3E8FF] cream:text-white neon-green:text-[#04130B] shadow-xs'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                  }`}
                >
                  <LayoutGrid className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeViewMode('list')}
                  aria-label="Liste görünümü"
                  aria-pressed={viewMode === 'list'}
                  title="Liste Görünümü"
                  className={`min-h-[36px] min-w-[36px] sm:min-h-[38px] sm:min-w-[38px] rounded-[10px] inline-flex items-center justify-center transition-all ${
                    viewMode === 'list'
                      ? 'bg-[#8B5CF6]/25 cream:bg-[#7C3AED] neon-green:bg-[#00E676] text-[#F3E8FF] cream:text-white neon-green:text-[#04130B] shadow-xs'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                  }`}
                >
                  <List className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] sm:min-h-[42px] px-3.5 sm:px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.98] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-[0_0_18px_rgba(139,92,246,0.38)] transition-all whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Kitap Ekle</span>
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 w-full max-w-full">
            {books.length > 0 && (
              <div
                role="tablist"
                aria-label="Kütüphane Rafları"
                className="w-full p-1.5 rounded-2xl bg-[#09080E]/90 border border-[#2A2442] space-y-2"
              >
                {/* 1. Satır: Tam Genişlikte Tümü */}
                <button
                  type="button"
                  role="tab"
                  aria-selected={shelfFilter === 'all'}
                  onClick={() => setShelfFilter('all')}
                  className={`w-full min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
                    shelfFilter === 'all'
                      ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.22)]'
                      : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B]/55'
                  }`}
                >
                  <span>Tümü</span>
                  <span className="text-[11px] opacity-80 tabular-nums">({shelfCounts.all})</span>
                </button>

                {/* 2. Satır: Eşit 3 Sütun (Okunuyor / Askıda / Bitti) */}
                <div className="grid grid-cols-3 gap-2">
                  {SHELF_SECONDARY_TABS.map((tab) => {
                    const active = shelfFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setShelfFilter(tab.id)}
                        className={`w-full min-h-[38px] px-1.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1 transition-all whitespace-nowrap overflow-hidden ${
                          active
                            ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.22)]'
                            : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B]/55'
                        }`}
                      >
                        <span className="truncate">{tab.label}</span>
                        <span className="text-[10px] opacity-80 tabular-nums shrink-0">
                          ({shelfCounts[tab.id]})
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {books.length > 0 && (
              <div
                data-swipe-ignore="true"
                className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full"
              >
                {/* Search Input */}
                <div className="relative flex-1 min-w-0">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    data-swipe-ignore="true"
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && searchQuery) {
                        e.preventDefault();
                        setSearchQuery('');
                      }
                    }}
                    placeholder="Kitap adı, yazar veya notlarda ara..."
                    aria-label="Kütüphanede ara"
                    className="w-full min-h-[40px] pl-9 pr-9 py-2 rounded-xl bg-[#12101E]/85 cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-xs sm:text-sm text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] neon-green:placeholder:text-[#6B8C7B] outline-none transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      data-swipe-ignore="true"
                      aria-label="Aramayı temizle"
                      title="Aramayı temizle"
                      onClick={() => {
                        setSearchQuery('');
                        searchInputRef.current?.focus();
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] cream:text-[#6B6056] cream:hover:text-[#241E1A] cream:hover:bg-[#EAE0D0] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] neon-green:hover:bg-[#14231C] transition-colors"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {/* Sort Select */}
                <div className="relative sm:w-auto sm:min-w-[192px] shrink-0">
                  <ArrowUpDown
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]"
                    aria-hidden="true"
                  />
                  <select
                    value={sortMode}
                    data-swipe-ignore="true"
                    aria-label="Kitapları sırala"
                    onChange={(e) => handleChangeSortMode(e.target.value as LibrarySortMode)}
                    className="w-full min-h-[40px] pl-8.5 pr-3 py-2 rounded-xl bg-[#12101E]/85 cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-xs sm:text-sm font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] outline-none cursor-pointer transition-colors"
                  >
                    {LIBRARY_SORT_OPTIONS.map((opt) => (
                      <option
                        key={opt.id}
                        value={opt.id}
                        className="bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]"
                      >
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 max-w-full">
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#12101E]/80 border border-[#2A2442] text-xs text-[#CBD5E1] cursor-pointer hover:border-[#8B5CF6]/55 transition-colors max-w-full">
                <input
                  type="checkbox"
                  checked={autoTranslateOnImport}
                  onChange={(e) => onChangeAutoTranslateOnImport(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-[#8B5CF6] shrink-0"
                />
                <Languages className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                <span className="leading-snug">Yükleme bitince paketli çeviriyi otomatik başlat</span>
              </label>

              {autoTranslateOnImport && (
                <>
                  <select
                    value={importTranslationStyle}
                    onChange={(e) =>
                      onChangeImportTranslationStyle(e.target.value as TranslationStyleId)
                    }
                    aria-label="İçe aktarma çeviri üslubu"
                    className="min-h-[34px] px-2.5 py-1 rounded-xl bg-[#12101E]/85 border border-[#2A2442] focus:border-[#8B5CF6] text-xs text-[#E2E8F0] outline-none max-w-full"
                  >
                    {TRANSLATION_STYLE_PROFILES.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        Üslup: {profile.shortLabel}
                      </option>
                    ))}
                  </select>

                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#12101E]/80 border border-[#2A2442] text-xs text-[#CBD5E1] cursor-pointer hover:border-[#8B5CF6]/55 transition-colors max-w-full">
                    <input
                      type="checkbox"
                      checked={autoDownloadTranslatedEpubOnImport}
                      onChange={(e) => onChangeAutoDownloadTranslatedEpubOnImport(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-[#8B5CF6] shrink-0"
                    />
                    <span className="leading-snug">Çeviri tamamen bitince Türkçe EPUB indir</span>
                  </label>
                </>
              )}
            </div>
          </div>
        </div>

        {books.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center py-16 px-4 gap-5">
            <div className="w-20 h-20 rounded-2xl overflow-hidden border border-[#2A2442] bg-[#12101E]/85 shadow-[0_0_24px_rgba(139,92,246,0.28)] flex items-center justify-center">
              <img
                src="/icon-192.png"
                alt="OBLIVION"
                className="w-full h-full object-cover opacity-90"
              />
            </div>
            <div className="space-y-2 max-w-sm">
              <p className="font-brand-gothic text-base font-bold text-[#E2E8F0]">
                Kütüphanen henüz boş
              </p>
              <p className="text-sm text-[#94A3B8] leading-relaxed">
                Cihazından bir .epub veya .txt dosyası seçerek hemen okumaya başla.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-sm font-semibold shadow-[0_0_18px_rgba(139,92,246,0.38)] transition-all whitespace-nowrap"
              >
                İlk Kitabını Ekle
              </button>
              <button
                type="button"
                onClick={onLoadSample}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-[#E2E8F0] text-sm font-medium transition-colors whitespace-nowrap"
              >
                Örnek Novel ile Dene
              </button>
            </div>
          </div>
        ) : filteredBooks.length === 0 ? (
          normalizedSearch ? (
            <div className="rounded-2xl bg-[#12101E]/65 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 py-12 px-4 text-center space-y-3.5">
              <div className="space-y-1.5">
                <p className="font-brand-gothic text-sm sm:text-base font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] break-words">
                  &ldquo;{searchQuery.trim()}&rdquo; ile eşleşen kitap bulunamadı
                </p>
                <p className="text-xs text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                  {shelfFilter !== 'all' && allShelvesSearchMatchCount > 0
                    ? `Bu rafta eşleşme yok, ancak diğer raflarda ${allShelvesSearchMatchCount} sonuç bulundu.`
                    : 'Farklı bir kitap adı, yazar veya not anahtar kelimesi deneyebilirsin.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  data-swipe-ignore="true"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EAE0D0] neon-green:bg-[#13201A] neon-green:hover:bg-[#192B23] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/30 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] transition-colors"
                >
                  Aramayı Temizle
                </button>
                {shelfFilter !== 'all' && allShelvesSearchMatchCount > 0 && (
                  <button
                    type="button"
                    data-swipe-ignore="true"
                    onClick={() => setShelfFilter('all')}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold shadow-[0_0_14px_rgba(139,92,246,0.3)] transition-all"
                  >
                    Tüm Raflarda Göster ({allShelvesSearchMatchCount} sonuç)
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl bg-[#12101E]/65 border border-[#2A2442] py-14 px-4 text-center space-y-2">
              <p className="font-brand-gothic text-sm font-semibold text-[#E2E8F0]">
                Bu rafta henüz kitap yok
              </p>
              <p className="text-xs text-[#94A3B8]">
                Kitap kartlarının üzerindeki durum menüsünden kitapları bu rafa taşıyabilirsin.
              </p>
            </div>
          )
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-5 w-full">
            {filteredBooks.map((book) => {
              const shelfStatus: ReadingShelfStatus = book.shelfStatus || 'reading';
              const totalChapters = Math.max(1, book.totalChapters || 1);
              const currentChapter = Math.min(totalChapters, (book.currentChapterIndex || 0) + 1);
              const readCount = book.readChapters?.length ?? 0;
              const pct = Math.min(
                100,
                Math.max(
                  0,
                  Math.round(
                    ((book.currentChapterIndex || 0) + (book.scrollProgress || 0)) /
                      totalChapters *
                      100
                  )
                )
              );
              const barPct = Math.min(
                100,
                Math.max(readCount > 0 ? Math.round((readCount / totalChapters) * 100) : pct, 0)
              );

              return (
                <article
                  key={book.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`${book.title} kitabını aç`}
                  onClick={() => onSelectBook(book.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectBook(book.id);
                    }
                  }}
                  className="group min-w-0 w-full bg-[#12101E]/80 cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] backdrop-blur-md border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 hover:border-[#8B5CF6]/70 cream:hover:border-[#7C3AED]/55 neon-green:hover:border-[#00E676]/60 hover:shadow-[0_0_22px_rgba(139,92,246,0.22)] cream:hover:shadow-[0_8px_22px_rgba(36,30,26,0.08)] neon-green:hover:shadow-[0_0_22px_rgba(0,230,118,0.16)] rounded-2xl overflow-hidden flex flex-col cursor-pointer transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] neon-green:focus-visible:ring-[#00E676]"
                >
                  <div className="relative w-full aspect-[2/3] bg-[#0D0B16] cream:bg-[#EAE0D0] neon-green:bg-[#0A110E] overflow-hidden">
                    <LibraryBookCover book={book} />

                    <button
                      type="button"
                      title="Kitabı sil"
                      aria-label={`${book.title} kitabını sil`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteBook(book);
                      }}
                      className="absolute top-1.5 left-1.5 w-9 h-9 rounded-full bg-[#09080E]/75 cream:bg-[#241E1A]/75 border border-[#2A2442]/80 cream:border-white/25 hover:bg-red-600/85 hover:border-red-400/50 text-red-400 cream:text-red-200 hover:text-white flex items-center justify-center opacity-85 group-hover:opacity-100 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>

                    {(book.pendingNewCount || 0) > 0 && (
                      <button
                        type="button"
                        title={`${book.pendingNewCount} yeni bölümü indir`}
                        aria-label={`${book.title} için ${book.pendingNewCount} yeni bölümü indir`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadBookUpdates(book);
                        }}
                        className="absolute top-1.5 right-1.5 z-10 min-h-[28px] px-2.5 py-1 rounded-lg bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] border border-[#DDD6FE]/50 text-white text-[11px] font-bold tabular-nums shadow-[0_0_16px_rgba(168,85,247,0.82)] transition-all active:scale-95"
                      >
                        +{book.pendingNewCount} Yeni
                      </button>
                    )}

                    {backgroundJob?.status === 'running' && backgroundJob.bookId === book.id && (
                      <div className="absolute bottom-2 left-1.5 right-1.5 px-2 py-1 rounded-lg bg-[#12101E]/92 cream:bg-[#FBF7F0]/95 neon-green:bg-[#0E1713]/95 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/45 text-[10px] font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums truncate shadow-[0_0_12px_rgba(139,92,246,0.35)]">
                        İndiriliyor {backgroundJob.done}/{backgroundJob.total}
                      </div>
                    )}

                    {translationJob?.status === 'translating' &&
                      translationJob.bookId === book.id && (
                        <div className="absolute bottom-2 left-1.5 right-1.5 px-2 py-0.5 rounded-lg bg-[#12101E]/92 cream:bg-[#FBF7F0]/95 neon-green:bg-[#0E1713]/95 border border-[#8B5CF6]/60 cream:border-[#7C3AED]/45 neon-green:border-[#00E676]/50 text-[10px] font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums truncate shadow-[0_0_12px_rgba(139,92,246,0.4)]">
                          Çevriliyor {translationJob.done}/{translationJob.total}
                        </div>
                      )}

                    {/* Cover bottom-edge subtle theme-colored reading progress strip */}
                    <div
                      aria-hidden="true"
                      className="absolute bottom-0 left-0 right-0 h-[3px] bg-black/45 cream:bg-black/20"
                    >
                      <div
                        className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] transition-all"
                        style={{ width: `${Math.max(barPct, barPct > 0 ? 4 : 0)}%` }}
                      />
                    </div>
                  </div>

                  <div className="p-2.5 sm:p-3 flex flex-col gap-1.5 flex-1 min-w-0 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/15">
                    <h2 className="text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                      {book.title}
                    </h2>
                    <p className="text-xs text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                      {(book.format || 'txt').toUpperCase()} · {book.author || 'Bilinmeyen Yazar'}
                    </p>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      className="pt-0.5"
                    >
                      <select
                        value={shelfStatus}
                        aria-label={`${book.title} raf durumu`}
                        onChange={(e) =>
                          onChangeShelfStatus(book.id, e.target.value as ReadingShelfStatus)
                        }
                        className={`w-full min-h-[28px] px-2 py-0.5 rounded-lg border text-[11px] font-medium outline-none cursor-pointer transition-colors ${SHELF_BADGE_STYLES[shelfStatus]}`}
                      >
                        <option value="reading" className="bg-[#12101E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A]">
                          Okunuyor
                        </option>
                        <option value="awaiting_update" className="bg-[#12101E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A]">
                          Askıda
                        </option>
                        <option value="completed" className="bg-[#12101E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A]">
                          Bitti
                        </option>
                      </select>
                    </div>

                    <div className="mt-auto pt-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums min-w-0">
                        <span className="truncate">
                          Bölüm {currentChapter}/{totalChapters}
                        </span>
                        <span className="inline-flex items-center gap-1 shrink-0">
                          {book.rating > 0 && (
                            <>
                              <LibraryThemeRatingBadge rating={book.rating} />
                              <span aria-hidden="true" className="opacity-60">·</span>
                            </>
                          )}
                          <span>{readCount > 0 ? `${readCount} okundu` : `%${pct}`}</span>
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#EAE0D0] neon-green:bg-[#0A110E] border border-[#2A2442]/50 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full shadow-[0_0_8px_rgba(168,85,247,0.6)] cream:shadow-none neon-green:shadow-[0_0_8px_rgba(0,230,118,0.45)] transition-all"
                          style={{
                            width: `${Math.max(barPct, 2)}%`
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5 w-full">
            {filteredBooks.map((book) => {
              const shelfStatus: ReadingShelfStatus = book.shelfStatus || 'reading';
              const totalChapters = Math.max(1, book.totalChapters || 1);
              const currentChapter = Math.min(totalChapters, (book.currentChapterIndex || 0) + 1);
              const readCount = book.readChapters?.length ?? 0;
              const pct = Math.min(
                100,
                Math.max(
                  0,
                  Math.round(
                    ((book.currentChapterIndex || 0) + (book.scrollProgress || 0)) /
                      totalChapters *
                      100
                  )
                )
              );
              const effectivePct =
                readCount > 0 ? Math.min(100, Math.round((readCount / totalChapters) * 100)) : pct;
              const isDownloadingThis =
                backgroundJob?.status === 'running' && backgroundJob.bookId === book.id;
              const isTranslatingThis =
                translationJob?.status === 'translating' && translationJob.bookId === book.id;

              return (
                <article
                  key={book.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`${book.title} kitabını aç`}
                  onClick={() => onSelectBook(book.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectBook(book.id);
                    }
                  }}
                  className="group w-full min-w-0 p-2.5 sm:p-3 rounded-2xl bg-[#12101E]/82 cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] backdrop-blur-md border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 hover:border-[#8B5CF6]/70 cream:hover:border-[#7C3AED]/50 neon-green:hover:border-[#00E676]/55 hover:shadow-[0_0_20px_rgba(139,92,246,0.18)] cream:hover:shadow-[0_6px_18px_rgba(36,30,26,0.08)] neon-green:hover:shadow-[0_0_20px_rgba(0,230,118,0.14)] flex items-stretch gap-3 sm:gap-4 cursor-pointer transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] neon-green:focus-visible:ring-[#00E676]"
                >
                  {/* Left: Compact Cover Thumbnail */}
                  <div className="relative w-[62px] sm:w-[72px] aspect-[2/3] rounded-xl overflow-hidden bg-[#0D0B16] cream:bg-[#EAE0D0] neon-green:bg-[#0A110E] border border-[#2A2442]/70 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 shrink-0 self-center">
                    <LibraryBookCover book={book} />
                    <div
                      aria-hidden="true"
                      className="absolute bottom-0 left-0 right-0 h-[3px] bg-black/45 cream:bg-black/20"
                    >
                      <div
                        className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] neon-green:from-[#00E676] neon-green:to-[#2DD4BF]"
                        style={{ width: `${Math.max(effectivePct, effectivePct > 0 ? 4 : 0)}%` }}
                      />
                    </div>
                  </div>

                  {/* Right: Details, Status, Score & Progress */}
                  <div className="flex-1 min-w-0 flex flex-col justify-between gap-2 py-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <h2 className="text-sm sm:text-[15px] font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] leading-snug line-clamp-1">
                          {book.title}
                        </h2>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] min-w-0">
                          <span className="truncate max-w-[160px] sm:max-w-[240px]">
                            {book.author || 'Bilinmeyen Yazar'}
                          </span>
                          <span aria-hidden="true" className="opacity-50">·</span>
                          <span className="font-medium text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#B8D2C3]">
                            {SHELF_LABELS[shelfStatus]}
                          </span>
                          {book.rating > 0 && (
                            <>
                              <span aria-hidden="true" className="opacity-50">·</span>
                              <span className="font-semibold tabular-nums text-[var(--rating-accent-text)]">
                                {formatRatingScore(book.rating)} /10
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-1.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        {(book.pendingNewCount || 0) > 0 && (
                          <button
                            type="button"
                            title={`${book.pendingNewCount} yeni bölümü indir`}
                            aria-label={`${book.title} için ${book.pendingNewCount} yeni bölümü indir`}
                            onClick={() => onDownloadBookUpdates(book)}
                            className="min-h-[30px] px-2.5 py-1 rounded-lg bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] border border-[#DDD6FE]/50 text-white text-[11px] font-bold tabular-nums shadow-[0_0_12px_rgba(168,85,247,0.55)] cream:shadow-xs transition-all active:scale-95 whitespace-nowrap"
                          >
                            +{book.pendingNewCount} Yeni
                          </button>
                        )}

                        <button
                          type="button"
                          title="Kitabı sil"
                          aria-label={`${book.title} kitabını sil`}
                          onClick={() => onDeleteBook(book)}
                          className="w-8 h-8 rounded-lg bg-[#09080E]/60 hover:bg-red-600/85 cream:bg-[#F3EDE2] cream:hover:bg-red-600 neon-green:bg-[#0A110E] neon-green:hover:bg-red-600/85 border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 hover:border-red-400/50 text-red-400 cream:text-red-700 hover:text-white cream:hover:text-white flex items-center justify-center transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {(isDownloadingThis || isTranslatingThis) && (
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium tabular-nums text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                        {isDownloadingThis && backgroundJob && (
                          <span>İndiriliyor {backgroundJob.done}/{backgroundJob.total}</span>
                        )}
                        {isTranslatingThis && translationJob && (
                          <span>Çevriliyor {translationJob.done}/{translationJob.total}</span>
                        )}
                      </div>
                    )}

                    {/* Bottom Row: Shelf Select + Chapter/Percent + Progress Bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums">
                        <div
                          className="flex items-center gap-2 min-w-0"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <select
                            value={shelfStatus}
                            aria-label={`${book.title} raf durumu`}
                            onChange={(e) =>
                              onChangeShelfStatus(book.id, e.target.value as ReadingShelfStatus)
                            }
                            className={`min-h-[26px] px-2 py-0.5 rounded-lg border text-[11px] font-medium outline-none cursor-pointer transition-colors ${SHELF_BADGE_STYLES[shelfStatus]}`}
                          >
                            <option value="reading" className="bg-[#12101E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A]">
                              Okunuyor
                            </option>
                            <option value="awaiting_update" className="bg-[#12101E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A]">
                              Askıda
                            </option>
                            <option value="completed" className="bg-[#12101E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A]">
                              Bitti
                            </option>
                          </select>
                          <span className="truncate">
                            Bölüm {currentChapter}/{totalChapters}
                          </span>
                        </div>

                        <span className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] shrink-0">
                          %{effectivePct}
                        </span>
                      </div>

                      <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#EAE0D0] neon-green:bg-[#0A110E] border border-[#2A2442]/50 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full shadow-[0_0_8px_rgba(168,85,247,0.55)] cream:shadow-none neon-green:shadow-[0_0_8px_rgba(0,230,118,0.45)] transition-all"
                          style={{ width: `${Math.max(effectivePct, 2)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {isDragging && (
        <div className="fixed inset-3 z-50 rounded-2xl bg-[#09080E]/92 cream:bg-[#FBF7F0]/94 neon-green:bg-[#070C0A]/94 backdrop-blur-md border-2 border-dashed border-[#8B5CF6] cream:border-[#7C3AED] neon-green:border-[#00E676] shadow-[0_0_32px_rgba(139,92,246,0.3)] cream:shadow-[0_12px_32px_rgba(36,30,26,0.16)] neon-green:shadow-[0_0_32px_rgba(0,230,118,0.28)] flex items-center justify-center pointer-events-none px-4 text-center">
          <p className="font-brand-gothic text-base font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
            Kitap eklemek için dosyayı bırakın (.epub / .txt / .json / .zip)
          </p>
        </div>
      )}
    </section>
  );
}
