import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DatabaseBackup,
  Languages,
  Loader2,
  Plus,
  Radar,
  Settings,
  Trash2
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
import { LibraryThemeRatingBadge } from './SealRating';
import { TranslationBanner } from './TranslationBanner';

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

const SHELF_BADGE_STYLES: Record<ReadingShelfStatus, string> = {
  reading: 'bg-[#8B5CF6]/20 border-[#8B5CF6]/45 text-[#C4B5FD]',
  awaiting_update: 'bg-amber-500/15 border-amber-500/40 text-amber-300',
  completed: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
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
  onOpenBackup: () => void;
  onOpenSettings: () => void;
  swipeDisabled?: boolean;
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
  onOpenBackup,
  onOpenSettings,
  swipeDisabled = false
}: LibraryScreenProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const swipeStateRef = useRef<{ startX: number; startY: number; active: boolean } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>('all');
  const dragDepthRef = useRef(0);

  // Passive swipe-left gesture on Library screen to open "Web'den Ekle" tab
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;

    const hasOpenModal = () =>
      Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not([aria-hidden="true"])'));

    const onTouchStart = (e: TouchEvent) => {
      swipeStateRef.current = null;
      if (swipeDisabled || activeTab !== 'library') return;
      if (e.touches.length !== 1) return;
      if (hasOpenModal()) return;
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, button, a, [role="dialog"], [role="menu"], [data-swipe-ignore="true"]'
        )
      ) {
        return;
      }

      const touch = e.touches[0];
      const viewportW = window.innerWidth || document.documentElement.clientWidth || 0;
      if (touch.clientX < 18 || (viewportW > 0 && touch.clientX > viewportW - 18)) {
        return;
      }

      swipeStateRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        active: true
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const state = swipeStateRef.current;
      if (!state || !state.active) return;
      if (e.touches.length !== 1) {
        state.active = false;
        return;
      }
      const touch = e.touches[0];
      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      if (Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(dx)) {
        state.active = false;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const state = swipeStateRef.current;
      swipeStateRef.current = null;
      if (!state || !state.active || swipeDisabled || activeTab !== 'library') return;
      if (hasOpenModal()) return;
      const touch = e.changedTouches[0];
      if (!touch) return;

      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      if (dx < -75 && Math.abs(dx) > Math.abs(dy) * 1.7) {
        onChangeTab('scraper');
      }
    };

    const onTouchCancel = () => {
      swipeStateRef.current = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [activeTab, onChangeTab, swipeDisabled]);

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

  const filteredBooks = useMemo(() => {
    const base =
      shelfFilter === 'all'
        ? books
        : books.filter((b) => (b.shelfStatus || 'reading') === shelfFilter);

    return [...base].sort(
      (a, b) =>
        (b.lastActivityAt || b.lastReadAt || b.addedAt || 0) -
        (a.lastActivityAt || a.lastReadAt || a.addedAt || 0)
    );
  }, [books, shelfFilter]);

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
      ref={sectionRef}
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
          accept=".epub,.txt,.json"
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
                {shelfFilter !== 'all' ? ` / ${books.length}` : ''} kitap
              </span>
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
          <div className="rounded-2xl bg-[#12101E]/65 border border-[#2A2442] py-14 px-4 text-center space-y-2">
            <p className="font-brand-gothic text-sm font-semibold text-[#E2E8F0]">
              Bu rafta henüz kitap yok
            </p>
            <p className="text-xs text-[#94A3B8]">
              Kitap kartlarının üzerindeki durum menüsünden kitapları bu rafa taşıyabilirsin.
            </p>
          </div>
        ) : (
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
                  className="group min-w-0 w-full bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] hover:border-[#8B5CF6]/70 hover:shadow-[0_0_22px_rgba(139,92,246,0.22)] rounded-2xl overflow-hidden flex flex-col cursor-pointer transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
                >
                  <div className="relative w-full aspect-[2/3] bg-[#0D0B16] overflow-hidden">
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
                      <div className="absolute bottom-1.5 left-1.5 right-1.5 px-2 py-1 rounded-lg bg-[#12101E]/92 border border-[#8B5CF6]/50 text-[10px] font-medium text-[#E2E8F0] tabular-nums truncate shadow-[0_0_12px_rgba(139,92,246,0.35)]">
                        İndiriliyor {backgroundJob.done}/{backgroundJob.total}
                      </div>
                    )}

                    {translationJob?.status === 'translating' &&
                      translationJob.bookId === book.id && (
                        <div className="absolute bottom-1.5 left-1.5 right-1.5 px-2 py-0.5 rounded-lg bg-[#12101E]/92 border border-[#8B5CF6]/60 text-[10px] font-semibold text-[#E2E8F0] tabular-nums truncate shadow-[0_0_12px_rgba(139,92,246,0.4)]">
                          Çevriliyor {translationJob.done}/{translationJob.total}
                        </div>
                      )}
                  </div>

                  <div className="p-2.5 sm:p-3 flex flex-col gap-1.5 flex-1 min-w-0 border-t border-[#2A2442]/60">
                    <h2 className="text-sm font-semibold text-[#E2E8F0] truncate">{book.title}</h2>
                    <p className="text-xs text-[#94A3B8] truncate">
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
                      <div className="flex items-center justify-between gap-1.5 text-[11px] text-[#94A3B8] tabular-nums min-w-0">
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
                      <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-[#2A2442]/50 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full shadow-[0_0_8px_rgba(168,85,247,0.6)] transition-all"
                          style={{
                            width: `${Math.max(
                              readCount > 0
                                ? Math.round((readCount / totalChapters) * 100)
                                : pct,
                              2
                            )}%`
                          }}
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
        <div className="fixed inset-3 z-50 rounded-2xl bg-[#09080E]/92 backdrop-blur-md border-2 border-dashed border-[#8B5CF6] shadow-[0_0_32px_rgba(139,92,246,0.3)] flex items-center justify-center pointer-events-none">
          <p className="font-brand-gothic text-base font-semibold text-[#E2E8F0]">
            Kitap eklemek için dosyayı bırakın (.epub / .txt)
          </p>
        </div>
      )}
    </section>
  );
}
